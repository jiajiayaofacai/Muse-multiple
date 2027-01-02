use super::{
    activity, logic,
    model::{AppError, LoadState},
    registry::{self, BrowserState},
};
use std::time::Instant;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewBuilder,
    WebviewUrl,
    webview::{NewWindowResponse, PageLoadEvent},
};

// A completed probe publishes its result; an attributable agent profile is then persisted off the WebView thread.
fn finish_probe(app: &AppHandle, account: &str, completed: bool, save_nonce: Option<String>) {
    if !completed {
        return;
    }
    let Some(nonce) = save_nonce else {
        let _ = emit(app);
        return;
    };
    let app = app.clone();
    let account = account.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<BrowserState>();
        if state.save_agent_profile(&account, &nonce).is_err()
            && let Ok(mut r) = registry::lock(&app)
        {
            r.diagnostic(
                Some(&account),
                "agent_profile_save_failed",
                "智能体资料未能保存；原账号档案未更改，请重新检查。",
            );
            r.changed();
        }
        let _ = emit(&app);
    });
}

pub(super) fn label(tab: &str) -> String {
    format!("remote-{tab}")
}

pub(super) fn url(input: &str) -> Result<Url, AppError> {
    if !logic::allowed_url(input) {
        return Err(AppError::new(
            "navigation_denied",
            "只允许无凭据的 http、https 或 about:blank 地址",
        ));
    }
    let parsed = Url::parse(input).map_err(|_| AppError::new("invalid_url", "地址格式无效"))?;
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || (parsed.scheme() != "about" && parsed.host_str().is_none())
    {
        return Err(AppError::new(
            "navigation_denied",
            "禁止带凭据或缺少主机的地址",
        ));
    }
    Ok(parsed)
}

pub(super) fn display_url(url: &Url) -> String {
    // Even path segments may carry credentials; expose only the origin in M0.
    if url.as_str() == "about:blank" {
        "about:blank".into()
    } else {
        url.origin().ascii_serialization()
    }
}

pub(super) fn emit(app: &AppHandle) -> Result<(), AppError> {
    let snapshot = registry::lock(app)?.snapshot.clone();
    app.emit_to("shell", "workspace_changed", snapshot)
        .map_err(AppError::native)
}

fn update(
    app: &AppHandle,
    account: &str,
    tab: &str,
    change: impl FnOnce(&mut super::registry::Registry, usize),
) -> bool {
    let result = (|| {
        let mut r = registry::lock(app)?;
        let Ok(index) = r.tab(account, tab) else {
            return Ok::<_, AppError>(false);
        };
        change(&mut r, index);
        r.changed();
        Ok(true)
    })();
    if matches!(result, Ok(true)) {
        let _ = emit(app);
        true
    } else {
        false
    }
}

pub(super) fn close(app: &AppHandle, account: &str, tab: &str) -> Result<(), AppError> {
    close_inner(app, account, tab, false)
}

pub(super) fn discard(app: &AppHandle, account: &str, tab: &str) {
    let _ = close_inner(app, account, tab, true);
}

/// Keep the exact sampled handles attached to their owning account through teardown.
pub(super) struct ReservedTabs<'a> {
    account: &'a str,
    tabs: Vec<activity::CheckedTab>,
}

impl<'a> ReservedTabs<'a> {
    pub(super) fn new(
        r: &mut registry::Registry,
        account: &'a str,
        tabs: Vec<activity::CheckedTab>,
    ) -> Result<Self, activity::Blocked> {
        let ids: Vec<_> = tabs.iter().map(|tab| tab.id.as_str()).collect();
        activity::reserve(r, account, &ids)?;
        Ok(Self { account, tabs })
    }

    pub(super) fn close(self, app: &AppHandle, deadline: Instant) -> Result<(), AppError> {
        let mut closed = 0;
        let result = self.tabs.iter().try_for_each(|tab| {
            tab.verify_route(deadline)
                .map_err(activity::Blocked::error)?;
            tab.view.close().map_err(AppError::native)?;
            closed += 1;
            Ok(())
        });
        let mut r = registry::lock(app)?;
        for tab in &self.tabs[closed..] {
            r.cancel_close(self.account, &tab.id);
        }
        for tab in &self.tabs[..closed] {
            r.forget_tab(self.account, &tab.id);
        }
        if closed != 0 {
            r.changed();
        }
        drop(r);
        if closed != 0 && result.is_err() {
            let _ = emit(app);
        }
        result
    }
}

fn close_inner(app: &AppHandle, account: &str, tab: &str, discard: bool) -> Result<(), AppError> {
    let fresh = registry::lock(app)?.begin_close(account, tab)?;
    // Mark first, then release the mutex before native destruction can reenter.
    if let Some(view) = app.get_webview(&label(tab))
        && let Err(error) = view.close()
    {
        let mut r = registry::lock(app)?;
        if !discard && fresh {
            r.cancel_close(account, tab);
        }
        r.diagnostic(
            Some(account),
            "native_close_failed",
            "原生标签关闭未完成；未更改登录或应用连接状态",
        );
        r.changed();
        drop(r);
        let _ = emit(app);
        return Err(AppError::native(error));
    }
    {
        let mut r = registry::lock(app)?;
        if r.forget_tab(account, tab) {
            r.changed();
        }
    }
    let layout = apply_layout(app);
    let event = emit(app);
    layout?;
    event
}

fn blocked_popup(app: &AppHandle, account: &str, opener: &str, detail: Option<&str>) {
    let recorded = registry::lock(app)
        .is_ok_and(|mut r| r.record_new_window_blocked_with_detail(account, opener, detail));
    if recorded {
        let _ = emit(app);
    }
}

fn redacted_popup_block_reason(target: &Url) -> &'static str {
    if !target.username().is_empty() || target.password().is_some() {
        "credentials_denied"
    } else if !matches!(target.scheme(), "http" | "https" | "about") {
        "scheme_denied"
    } else {
        "invalid_target"
    }
}

#[cfg(windows)]
fn connector_child(
    app: &AppHandle,
    account: &str,
    opener: &str,
    target: Url,
    features: tauri::webview::NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    // The requested URL is only validated, never navigated by us. WebView2 owns
    // navigation and the real WindowProxy/opener relationship after takeover.
    if url(target.as_str()).is_err() {
        blocked_popup(
            app,
            account,
            opener,
            Some(redacted_popup_block_reason(&target)),
        );
        return NewWindowResponse::Deny;
    }
    if get(app, account, opener).is_err() {
        blocked_popup(app, account, opener, Some("opener_missing"));
        return NewWindowResponse::Deny;
    }
    let Ok(blank) = url("about:blank") else {
        return NewWindowResponse::Deny;
    };
    let id = uuid::Uuid::new_v4().to_string();
    let registered = registry::lock(app)
        .and_then(|mut r| r.register_popup(account, opener, &id, display_url(&target)));
    if registered.is_err() {
        blocked_popup(app, account, opener, Some("invalid_target"));
        return NewWindowResponse::Deny;
    }
    let child = match build_with_features(app, account, &id, blank, Some(features), false) {
        Ok(child) => child,
        Err(_) => {
            // Roll back this UUID only; never restore a stale selection or opener.
            let _ = close_inner(app, account, &id, true);
            blocked_popup(app, account, opener, Some("invalid_target"));
            return NewWindowResponse::Deny;
        }
    };
    let complete_app = app.clone();
    let complete_account = account.to_owned();
    NewWindowResponse::CreateWebview {
        webview: child,
        on_complete: Box::new(move |result| {
            if result.is_err() {
                // Ignore raw COM/runtime error strings, including their stage text.
                update(&complete_app, &complete_account, &id, |r, _| {
                    r.diagnostic(
                        Some(&complete_account),
                        "new_window_failed",
                        "新窗口原生接管未完成；未确认登录或应用连接结果",
                    );
                });
                let _ = close_inner(&complete_app, &complete_account, &id, true);
                return;
            }
            let completed = registry::lock(&complete_app)
                .is_ok_and(|mut r| r.complete_popup(&complete_account, &id));
            if completed {
                // Completion means native handoff only, not page/session success.
                let _ = apply_layout(&complete_app);
                let _ = emit(&complete_app);
            }
        }),
    }
}

pub(super) fn build(
    app: &AppHandle,
    account: &str,
    tab: &str,
    target: Url,
) -> Result<Webview, AppError> {
    build_with_features(app, account, tab, target, None, false)
}

/// A background probe view: same profile and probe handlers, hidden, with a real offscreen viewport.
pub(super) fn build_background(
    app: &AppHandle,
    account: &str,
    tab: &str,
    target: Url,
) -> Result<Webview, AppError> {
    let view = build_with_features(app, account, tab, target, None, true)?;
    // The view keeps a real viewport and stays visible inside the hidden window so the app hydrates and renders;
    // the parent window is never shown, so nothing appears on screen.
    let bounds = Rect {
        position: LogicalPosition::new(0., 0.).into(),
        size: LogicalSize::new(1280., 800.).into(),
    };
    for result in [view.set_bounds(bounds), view.show()] {
        if let Err(error) = result {
            let _ = close_inner(app, account, tab, true);
            return Err(AppError::native(error));
        }
    }
    Ok(view)
}

fn build_with_features(
    app: &AppHandle,
    account: &str,
    tab: &str,
    target: Url,
    features: Option<tauri::webview::NewWindowFeatures>,
    background: bool,
) -> Result<Webview, AppError> {
    registry::lock(app)?.tab(account, tab)?;
    let state = app.state::<BrowserState>();
    let directory = super::storage::profile(&state.root, account)?;
    let navigation_app = app.clone();
    let navigation_account = account.to_owned();
    let navigation_tab = tab.to_owned();
    let popup_app = app.clone();
    let popup_account = account.to_owned();
    let popup_tab = tab.to_owned();
    let title_account = account.to_owned();
    let title_tab = tab.to_owned();
    let load_account = account.to_owned();
    let load_tab = tab.to_owned();
    let builder = WebviewBuilder::new(label(tab), WebviewUrl::External(target))
        .data_directory(directory)
        .focused(false)
        .disable_drag_drop_handler();
    // Record account identity and the Turbopack subscription Server Action ID on all views.
    let builder = builder.initialization_script(include_str!("account-identity.js"));
    let account_proxy = crate::feature_store::proxy_url_for_account(app, account, Some(tab))?;
    let has_account_proxy = account_proxy.is_some();
    let builder = match account_proxy {
        Some(proxy) => builder.proxy_url(proxy),
        None => builder,
    };
    #[cfg(windows)]
    let builder = builder.on_download(super::downloads::handler(
        account.to_owned(),
        tab.to_owned(),
    ));
    #[cfg(not(windows))]
    let builder = builder.on_download(|_, _| false);
    let builder = builder
        .on_navigation(move |target| {
            if target.scheme() == "muse-status" {
                let completed =
                    logic::parse_session_probe_url(target.as_str()).is_some_and(|result| {
                        if let Some(health) = result.page_health
                            && matches!(health, "blocked" | "error")
                        {
                            let diag_root = navigation_app.state::<BrowserState>().root.clone();
                            super::append_page_error_diag(
                                &diag_root,
                                health,
                                result.session_status,
                            );
                        }
                        registry::lock(&navigation_app).is_ok_and(|mut r| {
                            r.complete_session_probe(&navigation_account, &navigation_tab, result)
                        })
                    });
                finish_probe(&navigation_app, &navigation_account, completed, None);
                return false;
            }
            if target.scheme() == "muse-profile" {
                let mut save_nonce = None;
                let completed =
                    logic::parse_profile_probe_url(target.as_str()).is_some_and(|result| {
                        save_nonce = result.agent_profile.then(|| result.nonce.clone());
                        registry::lock(&navigation_app).is_ok_and(|mut r| {
                            r.complete_profile_probe(&navigation_account, &navigation_tab, result)
                        })
                    });
                finish_probe(&navigation_app, &navigation_account, completed, save_nonce);
                return false;
            }
            if target.scheme() == "muse-quota" {
                let completed = registry::lock(&navigation_app).is_ok_and(|mut state| {
                    super::quota::complete(
                        &mut state,
                        &navigation_account,
                        &navigation_tab,
                        target.as_str(),
                    )
                });
                if completed {
                    let _ = emit(&navigation_app);
                    let app_save = navigation_app.clone();
                    let account_save = navigation_account.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let state = app_save.state::<BrowserState>();
                        let _ = state.persist_accounts_quota_summary(&account_save);
                    });
                }
                return false;
            }
            if target.scheme() == "muse-diag" {
                if let Some(result) = logic::parse_diag_url(target.as_str())
                    && let Ok(mut slot) =
                        navigation_app.state::<BrowserState>().api_diagnostic.lock()
                {
                    slot.paths = result.paths;
                    slot.keys = result.keys;
                    slot.hook = result.hook;
                }
                return false;
            }
            let mut allowed = url(target.as_str()).is_ok();
            let mut group_thread_to_record: Option<(String, String)> = None;
            update(
                &navigation_app,
                &navigation_account,
                &navigation_tab,
                |r, i| {
                    if r.snapshot.tabs[i].purpose == super::actions::PREWARM_PURPOSE
                        && target.as_str() != "about:blank"
                    {
                        allowed = false;
                    }
                    if allowed {
                        r.cancel_probes(&navigation_account, &navigation_tab);
                        r.navigated(&navigation_tab);
                        r.snapshot.tabs[i].display_url = display_url(target);
                        r.snapshot.tabs[i].load_state = LoadState::Loading;
                        r.snapshot.tabs[i].load_started_at = Some(registry::now());
                        r.snapshot.tabs[i].load_stage =
                            Some(if has_account_proxy { "proxy" } else { "page" });
                        r.snapshot.tabs[i].load_error_code = None;
                        if let Some(group_id) = r.snapshot.tabs[i].group_id.clone()
                            && r.snapshot.tabs[i].purpose == "group"
                            && target.origin().ascii_serialization() == "https://muse.ai"
                            && target.query().is_none()
                            && target.fragment().is_none()
                            && crate::feature_store::valid_thread_path(target.path())
                        {
                            group_thread_to_record = Some((group_id, target.path().to_owned()));
                        }
                    } else {
                        r.diagnostic(
                            Some(&navigation_account),
                            "navigation_denied",
                            "已拒绝不允许的导航协议或凭据 URL",
                        );
                    }
                },
            ) && {
                if let Some((group_id, path)) = group_thread_to_record {
                    let app_save = navigation_app.clone();
                    let acc_save = navigation_account.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        crate::feature_store::record_group_member_thread(
                            &app_save, &group_id, &acc_save, &path,
                        );
                    });
                }
                allowed
            }
        })
        .on_new_window(move |target, features| {
            #[cfg(windows)]
            {
                connector_child(&popup_app, &popup_account, &popup_tab, target, features)
            }
            #[cfg(not(windows))]
            {
                let _ = (target, features);
                blocked_popup(&popup_app, &popup_account, &popup_tab, None);
                NewWindowResponse::Deny
            }
        })
        .on_document_title_changed(move |view, title| {
            update(view.app_handle(), &title_account, &title_tab, |r, i| {
                // UI-only transient title. Never persisted or included in diagnostics.
                r.snapshot.tabs[i].title = title
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(200)
                    .collect();
            });
        })
        .on_page_load(move |view, payload| {
            update(view.app_handle(), &load_account, &load_tab, |r, i| {
                if matches!(payload.event(), PageLoadEvent::Started) {
                    r.navigated(&load_tab);
                }
                r.snapshot.tabs[i].display_url = display_url(payload.url());
                r.snapshot.tabs[i].load_state = match payload.event() {
                    PageLoadEvent::Started => LoadState::Loading,
                    PageLoadEvent::Finished => LoadState::Ready,
                };
                r.snapshot.tabs[i].load_started_at = match payload.event() {
                    PageLoadEvent::Started => Some(registry::now()),
                    PageLoadEvent::Finished => None,
                };
                r.snapshot.tabs[i].load_stage = match payload.event() {
                    PageLoadEvent::Started => {
                        Some(if has_account_proxy { "proxy" } else { "page" })
                    }
                    PageLoadEvent::Finished => {
                        let confirmed = r.snapshot.runtimes.iter().any(|rt| {
                            rt.account_id == load_account && rt.session_status == "confirmed"
                        });
                        Some(if confirmed { "ready" } else { "session" })
                    }
                };
                if matches!(payload.event(), PageLoadEvent::Started) {
                    r.snapshot.tabs[i].load_error_code = None;
                }
                // No inference about session validity or HTTP/network success.
            });
            if matches!(payload.event(), PageLoadEvent::Finished)
                && payload.url().origin().ascii_serialization() == "https://muse.ai"
                && !super::probe::is_auth_or_challenge_path(payload.url().path())
            {
                let level = super::auto_approve_level(view.app_handle());
                if level > 0 {
                    super::probe::apply_auto_approve(
                        view.app_handle(),
                        &load_account,
                        &load_tab,
                        level,
                    );
                }
            }
        });
    #[cfg(windows)]
    let builder = {
        let debug =
            cfg!(debug_assertions) && std::env::var("MUSE_MULTIPLE_M0_DEBUG").as_deref() == Ok("1");
        let has_relay = state
            .proxy_relay
            .lock()
            .ok()
            .and_then(|slot| slot.as_ref().map(|h| h.local_url()));
        let proxy_active = has_account_proxy || has_relay.is_some() || state.startup_proxy.enabled;
        let base = if has_account_proxy {
            Some(logic::base_browser_args(debug))
        } else if let Some(relay_url) = has_relay {
            let mut relay_args = logic::base_browser_args(false);
            relay_args.push_str(" --proxy-server=");
            relay_args.push_str(&relay_url);
            if debug {
                relay_args.push_str(" --remote-debugging-port=0");
            }
            Some(relay_args)
        } else {
            logic::browser_args(&state.startup_proxy, debug)
        };
        let (disable_gpu, keep_active, h264_compat) = registry::lock(app)
            .map(|r| {
                (
                    r.snapshot.settings.disable_hardware_acceleration,
                    !r.snapshot.settings.background_power_save,
                    r.snapshot.settings.cloud_browser_h264_compat,
                )
            })
            .unwrap_or((false, true, false));
        let args = logic::with_gpu_compat(
            logic::with_webrtc_proxy_guard(
                logic::with_background_keep_active(
                    logic::with_background_probe(base, background),
                    keep_active,
                ),
                proxy_active,
            ),
            disable_gpu,
        );
        let builder = match args {
            Some(args) => builder.additional_browser_args(&args),
            None => builder,
        };
        match logic::cloud_browser_h264_compat_script(h264_compat) {
            Some(script) => builder.initialization_script(script),
            None => builder,
        }
    };
    let builder = {
        let close_account = account.to_owned();
        let close_tab = tab.to_owned();
        let builder = builder.on_close_requested(move |view| {
            // The patched runtime queues this outside WebView2's COM callback.
            if registry::lock(view.app_handle())
                .is_ok_and(|r| r.tab(&close_account, &close_tab).is_ok())
            {
                let _ = close(view.app_handle(), &close_account, &close_tab);
            }
        });
        if let Some(features) = features {
            builder.with_environment(features.opener().environment.clone())
        } else {
            builder
        }
    };
    #[cfg(not(windows))]
    let _ = (features, background);
    let window = app
        .get_window("shell")
        .ok_or_else(|| AppError::new("shell_missing", "工作台窗口不存在"))?;
    // Create offscreen to avoid a remote child briefly covering local dialogs before hide().
    let view = window
        .add_child(
            builder,
            LogicalPosition::new(-10000., -10000.),
            LogicalSize::new(1., 1.),
        )
        .map_err(AppError::native)?;
    let zoom = registry::lock(app)?.snapshot.settings.web_zoom_percent;
    if let Err(error) = view.set_zoom(f64::from(zoom) / 100.) {
        let _ = close_inner(app, account, tab, true);
        return Err(AppError::native(error));
    }
    if let Err(error) = view.hide() {
        let _ = close_inner(app, account, tab, true);
        return Err(AppError::native(error));
    }
    if registry::lock(app)?.tab(account, tab).is_err() {
        let _ = view.close();
        return Err(AppError::new("tab_not_found", "标签已关闭；未重新打开页面"));
    }
    Ok(view)
}

pub(super) fn get(app: &AppHandle, account: &str, tab: &str) -> Result<Webview, AppError> {
    registry::lock(app)?.tab(account, tab)?;
    app.get_webview(&label(tab))
        .ok_or_else(|| AppError::new("view_missing", "原生视图不存在；未自动复活已关闭页面"))
}

pub(super) fn apply_layout(app: &AppHandle) -> Result<(), AppError> {
    let (tabs, active_group_tabs, active, bounds, resolved_slots) = {
        let r = registry::lock(app)?;
        let active = r
            .snapshot
            .runtimes
            .iter()
            .find(|rt| Some(&rt.account_id) == r.snapshot.active_account_id.as_ref())
            .and_then(|rt| {
                rt.active_tab_id
                    .as_ref()
                    .filter(|id| r.tab(&rt.account_id, id).is_ok())
                    .cloned()
            });
        let all_tabs = r
            .snapshot
            .tabs
            .iter()
            // A background probe view keeps its own visibility; the workspace layout never touches it.
            .filter(|t| t.purpose != super::background::PURPOSE)
            .map(|t| t.id.clone())
            .collect::<Vec<_>>();
        let active_gid = r.bounds.as_ref().and_then(|b| b.active_group_id.as_deref());
        let active_group_tabs = r
            .snapshot
            .tabs
            .iter()
            .filter(|t| {
                active_gid.is_some() && t.purpose == "group" && t.group_id.as_deref() == active_gid
            })
            .map(|t| t.id.clone())
            .collect::<std::collections::HashSet<_>>();
        let resolved = r.bounds.as_ref().map(|b| {
            b.slots
                .iter()
                .filter_map(|slot| {
                    let exists =
                        r.snapshot.tabs.iter().any(|t| {
                            t.id == slot.tab_id && t.purpose != super::background::PURPOSE
                        });
                    if !exists {
                        return None;
                    }
                    // Connector OAuth popups spawned from a group tab render inside that member's drawer.
                    let render_tab_id = r
                        .active_popup_for_opener(&slot.tab_id)
                        .unwrap_or_else(|| slot.tab_id.clone());
                    Some(super::model::SlotBounds {
                        tab_id: render_tab_id,
                        x: slot.x,
                        y: slot.y,
                        width: slot.width,
                        height: slot.height,
                    })
                })
                .collect::<Vec<_>>()
        });
        (
            all_tabs,
            active_group_tabs,
            active,
            r.bounds.clone(),
            resolved,
        )
    };
    let park_offscreen = |id: &str| -> Result<(), AppError> {
        if let Some(view) = app.get_webview(&label(id)) {
            view.set_bounds(Rect {
                position: LogicalPosition::new(-10000., -10000.).into(),
                size: LogicalSize::new(960., 760.).into(),
            })
            .map_err(AppError::native)?;
            view.show().map_err(AppError::native)?;
        }
        Ok(())
    };
    let in_group_room = bounds.as_ref().is_some_and(|b| b.active_group_id.is_some());
    let Some(bounds) = bounds.filter(|b| b.visible) else {
        for id in &tabs {
            if in_group_room && active_group_tabs.contains(id) {
                park_offscreen(id)?;
            } else if let Some(view) = app.get_webview(&label(id)) {
                view.hide().map_err(AppError::native)?;
            }
        }
        return Ok(());
    };
    let window = app
        .get_window("shell")
        .ok_or_else(|| AppError::new("shell_missing", "工作台窗口不存在"))?;
    let size = window
        .inner_size()
        .map_err(AppError::native)?
        .to_logical::<f64>(window.scale_factor().map_err(AppError::native)?);
    if !bounds.slots.is_empty() {
        let slots = resolved_slots.unwrap_or_default();
        if logic::clipped_slots(&slots, [size.width, size.height], bounds.layout_seq, None)
            .is_none()
        {
            for id in &tabs {
                if in_group_room && active_group_tabs.contains(id) {
                    park_offscreen(id)?;
                } else if let Some(view) = app.get_webview(&label(id)) {
                    view.hide().map_err(AppError::native)?;
                }
            }
            return Ok(());
        }
        let mut shown = std::collections::HashSet::new();
        for slot in &slots {
            shown.insert(slot.tab_id.as_str());
            if let Some(view) = app.get_webview(&label(&slot.tab_id)) {
                view.set_bounds(Rect {
                    position: LogicalPosition::new(slot.x, slot.y).into(),
                    size: LogicalSize::new(slot.width, slot.height).into(),
                })
                .map_err(AppError::native)?;
                view.show().map_err(AppError::native)?;
            }
        }
        for id in &tabs {
            if !shown.contains(id.as_str()) {
                if in_group_room && active_group_tabs.contains(id) {
                    park_offscreen(id)?;
                } else if let Some(view) = app.get_webview(&label(id)) {
                    view.hide().map_err(AppError::native)?;
                }
            }
        }
        return Ok(());
    }
    if in_group_room {
        for id in &tabs {
            if active_group_tabs.contains(id) {
                park_offscreen(id)?;
            } else if let Some(view) = app.get_webview(&label(id)) {
                view.hide().map_err(AppError::native)?;
            }
        }
        return Ok(());
    }
    if bounds.width <= 0.
        || bounds.height <= 0.
        || !logic::valid_bounds(
            [bounds.x, bounds.y, bounds.width, bounds.height],
            [size.width, size.height],
            bounds.layout_seq,
            None,
        )
    {
        // A resize may invalidate the last accepted bounds. Stay hidden until a fresh layout.
        for id in &tabs {
            if let Some(view) = app.get_webview(&label(id)) {
                view.hide().map_err(AppError::native)?;
            }
        }
        return Ok(());
    }
    // Apply the same ordered plan covered by the dependency-free layout regression test.
    for step in logic::layout_steps(&tabs, active.as_deref()) {
        match step {
            logic::LayoutStep::SetActiveBounds(id) => {
                if let Some(view) = app.get_webview(&label(id)) {
                    view.set_bounds(Rect {
                        position: LogicalPosition::new(bounds.x, bounds.y).into(),
                        size: LogicalSize::new(bounds.width, bounds.height).into(),
                    })
                    .map_err(AppError::native)?;
                }
            }
            logic::LayoutStep::ShowActive(id) => {
                if let Some(view) = app.get_webview(&label(id)) {
                    view.show().map_err(AppError::native)?;
                }
            }
            logic::LayoutStep::Hide(id) => {
                if let Some(view) = app.get_webview(&label(id)) {
                    view.hide().map_err(AppError::native)?;
                }
            }
        }
    }
    Ok(())
}

pub(super) fn set_web_zoom(app: &AppHandle, percent: u16) -> Result<(), AppError> {
    let tabs = registry::lock(app)?
        .snapshot
        .tabs
        .iter()
        .map(|tab| tab.id.clone())
        .collect::<Vec<_>>();
    for tab in tabs {
        if let Some(view) = app.get_webview(&label(&tab)) {
            view.set_zoom(f64::from(percent) / 100.)
                .map_err(AppError::native)?;
        }
    }
    Ok(())
}

/// Read-only extraction of unsent plain text in the active Muse composer textarea (Decision 2A).
/// Never reads password inputs, OTP fields, cookies, or localStorage; fails closed to Ok(None).
#[tauri::command]
pub(crate) async fn account_read_composer_draft(
    app: AppHandle,
    webview: Webview,
    account_id: String,
) -> Result<Option<String>, AppError> {
    crate::authorize(&webview)?;
    if !super::valid_uuid(&account_id) {
        return Err(AppError::new("invalid_account_id", "账号编号无效。"));
    }
    let tab_id = {
        let r = registry::lock(&app)?;
        let runtime = r
            .snapshot
            .runtimes
            .iter()
            .find(|rt| rt.account_id == account_id);
        let Some(active_id) = runtime.and_then(|rt| rt.active_tab_id.as_deref()) else {
            return Ok(None);
        };
        let is_muse = r.snapshot.tabs.iter().any(|t| {
            t.id == active_id
                && t.account_id == account_id
                && t.purpose == "normal"
                && t.display_url == "https://muse.ai"
        });
        if !is_muse {
            return Ok(None);
        }
        active_id.to_owned()
    };
    let Some(view) = app.get_webview(&label(&tab_id)) else {
        return Ok(None);
    };
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let script = r#"(function(){try{if(window.top!==window||location.origin!=='https://muse.ai')return '';var p=location.pathname||'';if(/\/(login|signin|sign-in|auth|checkpoint|challenge|verify|otp|2fa)/i.test(p))return '';var el=document.querySelector('textarea:not(:disabled)');if(!el||typeof el.value!=='string')return '';return el.value.trim().slice(0,8000);}catch(_){return '';}})()"#;
    if view
        .eval_with_callback(script, move |raw| {
            let _ = tx.send(raw);
        })
        .is_err()
    {
        return Ok(None);
    }
    let Ok(raw) = rx.recv_timeout(std::time::Duration::from_millis(1000)) else {
        return Ok(None);
    };
    let parsed = serde_json::from_str::<String>(&raw).unwrap_or_default();
    let trimmed = parsed.trim();
    if trimmed.is_empty() {
        Ok(None)
    } else {
        Ok(Some(trimmed.chars().take(8000).collect()))
    }
}
