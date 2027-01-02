//! Windows-first M0 browser verification. Real authentication remains unverified.
mod actions;
mod activity;
mod audit;
pub(crate) mod background;
pub(crate) mod collaboration;
pub(crate) mod credential_vault;
mod download_folder;
#[cfg(windows)]
mod downloads;
mod logic;
pub(crate) mod memory;
mod model;
mod probe;
pub(crate) mod product_store;
mod proxy_relay;
pub(crate) mod quota;
mod registry;
mod storage;
pub(crate) mod studio;
pub(crate) mod video_cooldown;
pub(crate) mod views;
pub(crate) mod workdata_transfer;

pub use audit::{AuditOutcome, AuditRecord, AuditRequest, AuditSnapshot};
pub(crate) use download_folder::{download_folder, prepare_download_picker};
pub(crate) use model::Runtime;
pub use model::{Action, AppError, ContentBounds, Snapshot};
use registry::{BrowserState, Registry};
use std::{
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};
static TRAY_FIRST_HIDE: AtomicBool = AtomicBool::new(true);

/// Install once during setup. Cold start reads metadata but creates no remote view.
pub fn install(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    if app.try_state::<BrowserState>().is_some() {
        return Err(AppError::new("already_installed", "浏览模块已安装").into());
    }
    let default_root = app.path().app_data_dir()?.join("m0-verification");
    // Trusted process-only override for synthetic tests; never exposed through IPC.
    let root = if cfg!(debug_assertions) {
        std::env::var_os("MUSE_MULTIPLE_M0_DATA_DIR")
            .map(std::path::PathBuf::from)
            .unwrap_or(default_root)
    } else {
        default_root
    };
    let instance_lock = storage::acquire_instance_lock(&root)?;
    let accounts = storage::load(&root)?;
    let pending_deletions = storage::recover_pending_profile_deletions(&root, &accounts);
    let settings = storage::load_settings(&root)?;
    let active_accounts = accounts.iter().map(|account| account.id.clone()).collect();
    let history_recovery_failed = product_store::recover(&root, &active_accounts).is_err();
    let (audit_log, audit_error) = match audit::AuditLog::load(&root) {
        Ok(log) => (Some(log), None),
        Err(error) => (None, Some(error.code)),
    };
    #[cfg(windows)]
    let startup_proxy = settings.proxy.clone();
    let mut registry = Registry::with_settings(accounts, settings);
    let cooldown_store = video_cooldown::VideoCooldownStore::load(&root);
    registry.hydrate_video_cooldowns(&cooldown_store);
    if let Some(code) = audit_error {
        registry.diagnostic(
            None,
            code,
            "本机操作审计不可用；后续操作会在界面报告，原审计文件已保留",
        );
    }

    if pending_deletions > 0 {
        registry.diagnostic(
            None,
            "profile_cleanup_pending",
            "部分旧浏览资料仍被系统占用；关闭相关程序后可重启重试",
        );
    }
    if history_recovery_failed {
        registry.diagnostic(
            None,
            "product_history_unavailable",
            "本机任务历史无法恢复；原文件已保留，历史操作可能不可用",
        );
    }
    app.manage(BrowserState {
        _instance_lock: instance_lock,
        root,
        #[cfg(windows)]
        startup_proxy,
        registry: Mutex::new(registry),
        operation: Mutex::new(()),
        feature_store: Mutex::new(()),
        api_diagnostic: Mutex::new(model::ApiDiagnostic::default()),
        audit: Mutex::new(audit_log),
        video_cooldown: Mutex::new(cooldown_store),
        proxy_relay: Mutex::new(None),
    });
    let window = app
        .get_window("shell")
        .ok_or_else(|| AppError::new("shell_missing", "工作台窗口不存在"))?;
    let event_handle = app.handle().clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            let _ = record_audit_action(
                &event_handle,
                AuditRequest {
                    action: "ui:window-close".into(),
                    outcome: AuditOutcome::Requested,
                    error_code: None,
                    account_index: None,
                },
            );
            let to_tray = registry::lock(&event_handle)
                .is_ok_and(|r| r.snapshot.settings.close_behavior == "tray");
            if to_tray
                && let Some(tray) = event_handle.tray_by_id("muse-multiple-tray")
                && let Some(window) = event_handle.get_window("shell")
                && window.hide().is_ok()
            {
                api.prevent_close();
                let _ = record_audit_action(
                    &event_handle,
                    AuditRequest {
                        action: "ui:window-hide-to-tray".into(),
                        outcome: AuditOutcome::Succeeded,
                        error_code: None,
                        account_index: None,
                    },
                );
                if TRAY_FIRST_HIDE.swap(false, Ordering::Relaxed) {
                    let _ = tray.set_tooltip(Some("已隐藏到托盘；点击图标可恢复 Muse-multiple"));
                }
            }
        }
        if matches!(
            event,
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
        ) {
            let state = event_handle.state::<BrowserState>();
            if let Ok(_operation) = state.operation.try_lock() {
                let _ = views::apply_layout(&event_handle);
            }
        }
    });
    let timer_handle = app.handle().clone();
    thread::spawn(move || {
        loop {
            thread::sleep(Duration::from_secs(30));
            if timer_handle.get_window("shell").is_none() {
                break;
            }
            let sleeping = {
                let state = timer_handle.state::<BrowserState>();
                let Ok(registry) = state.registry.lock() else {
                    continue;
                };
                registry
                    .snapshot
                    .accounts
                    .iter()
                    .filter(|account| registry.can_auto_sleep(&account.id, registry::now()))
                    .map(|account| account.id.clone())
                    .collect::<Vec<_>>()
            };
            for account_id in sleeping {
                let _ = dispatch(
                    &timer_handle,
                    Action::SleepAccount {
                        account_id,
                        automatic: true,
                    },
                );
            }
        }
    });
    Ok(())
}

pub fn tray_unavailable(app: &AppHandle) {
    let Some(state) = app.try_state::<BrowserState>() else {
        return;
    };
    let mut settings = match registry::lock(app) {
        Ok(registry) => registry.snapshot.settings.clone(),
        Err(_) => return,
    };
    settings.close_behavior = "exit".into();
    let saved = storage::save_settings(&state.root, &settings).is_ok();
    if let Ok(mut registry) = registry::lock(app) {
        registry.snapshot.settings = settings;
        registry.diagnostic(
            None,
            "tray_unavailable",
            if saved {
                "托盘初始化失败；已回退为关闭退出"
            } else {
                "托盘不可用；本次运行已回退为关闭退出，设置未能持久保存"
            },
        );
        registry.changed();
    }
}

pub fn snapshot(app: &AppHandle) -> Result<Snapshot, AppError> {
    Ok(registry::lock(app)?.snapshot.clone())
}
pub(crate) fn feature_root(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    Ok(app.state::<BrowserState>().root.clone())
}

pub(crate) fn now() -> u64 {
    registry::now()
}

pub(crate) fn valid_uuid(value: &str) -> bool {
    logic::canonical_id(value)
}

pub(crate) fn save_feature_store(app: &AppHandle, bytes: &[u8]) -> Result<(), AppError> {
    storage::save_feature_data(&app.state::<BrowserState>().root, bytes)
}

pub(crate) fn feature_operation<'a>(app: &'a AppHandle) -> Result<MutexGuard<'a, ()>, AppError> {
    let state = app
        .try_state::<BrowserState>()
        .ok_or_else(|| AppError::new("not_installed", "浏览模块未安装"))?;
    state.inner().feature_store.try_lock().map_err(|_| busy())
}

pub(crate) fn feature_change_operation<'a>(
    app: &'a AppHandle,
) -> Result<(MutexGuard<'a, ()>, MutexGuard<'a, ()>), AppError> {
    let state = app
        .try_state::<BrowserState>()
        .ok_or_else(|| AppError::new("not_installed", "浏览模块未安装"))?;
    let inner = state.inner();
    let operation = inner.operation.try_lock().map_err(|_| busy())?;
    let feature_store = inner.feature_store.try_lock().map_err(|_| busy())?;
    Ok((operation, feature_store))
}

pub(crate) fn account_has_views(app: &AppHandle, account: &str) -> Result<bool, AppError> {
    let registry = registry::lock(app)?;
    registry.account(account)?;
    Ok(registry
        .snapshot
        .tabs
        .iter()
        .any(|tab| tab.account_id == account))
}

#[allow(dead_code)]
pub(crate) fn record_video_success(app: &AppHandle, account: &str) {
    let Some(state) = app.try_state::<BrowserState>() else {
        return;
    };
    let now = registry::now();
    let view = if let Ok(mut store) = state.video_cooldown.lock() {
        store.record_success(account, now);
        let _ = store.save(&state.root);
        store.view(account, now)
    } else {
        return;
    };
    if let Ok(mut r) = registry::lock(app) {
        r.set_video_cooldown_view(account, view);
    }
    let _ = views::emit(app);
}

#[allow(dead_code)]
pub(crate) fn record_video_cooldown(
    app: &AppHandle,
    account: &str,
    kind: &str,
    reason: &str,
    weekly_reset_at: Option<u64>,
) -> Option<u64> {
    let state = app.try_state::<BrowserState>()?;
    let now = registry::now();
    let (until, view) = {
        let mut store = state.video_cooldown.lock().ok()?;
        let until = store.mark_cooldown(account, kind, reason, weekly_reset_at, now);
        let _ = store.save(&state.root);
        (until, store.view(account, now))
    };
    if let Ok(mut r) = registry::lock(app) {
        r.set_video_cooldown_view(account, view);
    }
    let _ = views::emit(app);
    Some(until)
}

pub(crate) fn clear_region_cooldown_for_account(app: &AppHandle, account: &str) {
    let Some(state) = app.try_state::<BrowserState>() else {
        return;
    };
    let now = registry::now();
    let view = {
        let Ok(mut store) = state.video_cooldown.lock() else {
            return;
        };
        if !store.clear_region_cooldown(account) {
            return;
        }
        let _ = store.save(&state.root);
        store.view(account, now)
    };
    if let Ok(mut r) = registry::lock(app) {
        r.set_video_cooldown_view(account, view);
    }
    let _ = views::emit(app);
}

#[allow(dead_code)]
pub(crate) fn is_video_cooling(app: &AppHandle, account: &str) -> bool {
    app.try_state::<BrowserState>()
        .and_then(|s| {
            s.video_cooldown
                .lock()
                .ok()
                .map(|st| st.is_cooling(account, registry::now()))
        })
        .unwrap_or(false)
}

#[allow(dead_code)]
pub(crate) fn earliest_video_recovery(app: &AppHandle, account_ids: &[String]) -> Option<u64> {
    app.try_state::<BrowserState>().and_then(|s| {
        s.video_cooldown
            .lock()
            .ok()
            .and_then(|st| st.earliest_recovery(account_ids, registry::now()))
    })
}

pub(crate) fn shared_action_id(app: &AppHandle) -> String {
    registry::lock(app)
        .ok()
        .and_then(|r| r.shared_subscription_action_id.clone())
        .unwrap_or_default()
}

pub(crate) fn proxy_relay_active(app: &AppHandle) -> bool {
    app.state::<BrowserState>()
        .proxy_relay
        .lock()
        .is_ok_and(|slot| slot.is_some())
}

pub(crate) fn startup_proxy_info(app: &AppHandle) -> (bool, Option<u16>, bool) {
    let proxy = &app.state::<BrowserState>().startup_proxy;
    if !proxy.enabled {
        return (false, None, false);
    }
    let is_http_80 = proxy.scheme == "http" && proxy.port == 80;
    (true, (proxy.port > 0).then_some(proxy.port), is_http_80)
}

pub(crate) fn auto_approve_level(app: &AppHandle) -> u8 {
    registry::lock(app)
        .map(|r| r.snapshot.settings.auto_approve_level)
        .unwrap_or(0)
}

pub(crate) fn append_page_error_diag(root: &std::path::Path, health: &str, code: &str) {
    use std::io::Write;
    if !matches!(health, "blocked" | "error") {
        return;
    }
    let safe_code = if code.len() <= 48
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        code
    } else {
        "page_error"
    };
    let path = root.join("page-error-diag.log");
    let rotate =
        std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() >= 256 * 1024);
    if rotate {
        let _ = std::fs::rename(&path, root.join("page-error-diag.log.1"));
    }
    let line = format!("{} health={health} code={safe_code}\n", registry::now());
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = file.write_all(line.as_bytes());
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRelayStatus {
    pub active: bool,
    pub message: String,
}

/// Configure or stop the in-memory authenticating local proxy relay (password is never persisted or logged).
#[tauri::command]
pub async fn proxy_configure_auth(
    app: AppHandle,
    webview: tauri::Webview,
    username: String,
    password: String,
) -> Result<ProxyRelayStatus, AppError> {
    crate::authorize(&webview)?;
    let state = app.state::<BrowserState>();
    let mut slot = state
        .proxy_relay
        .lock()
        .map_err(|_| AppError::new("proxy_relay_unavailable", "代理中继锁不可用"))?;
    if username.trim().is_empty() && password.is_empty() {
        if let Some(old) = slot.take() {
            old.stop();
        }
        return Ok(ProxyRelayStatus {
            active: false,
            message: "已停止本地认证代理中继。".into(),
        });
    }
    let proxy = registry::lock(&app)?.snapshot.settings.proxy.clone();
    if !proxy.enabled || proxy.host.is_empty() || proxy.port == 0 {
        return Err(AppError::new(
            "proxy_not_enabled",
            "请先在设置中启用全局代理并填写主机与端口。",
        ));
    }
    let scheme = match proxy.scheme.as_str() {
        "socks5" => proxy_relay::UpstreamScheme::Socks5,
        "http" | "https" => proxy_relay::UpstreamScheme::Http,
        _ => {
            return Err(AppError::new(
                "proxy_scheme_invalid",
                "本地认证中继仅支持 HTTP 或 SOCKS5 上游代理。",
            ));
        }
    };
    if let Some(old) = slot.take() {
        old.stop();
    }
    let handle = proxy_relay::start(proxy_relay::UpstreamConfig {
        scheme,
        host: proxy.host,
        port: proxy.port,
        username: username.trim().to_owned(),
        password,
    })
    .map_err(|_| AppError::new("proxy_relay_failed", "无法启动本地代理认证中继。"))?;
    *slot = Some(handle);
    Ok(ProxyRelayStatus {
        active: true,
        message: "本地代理认证中继已启动；新建视图将自动通过该中继连接（凭据仅存内存）。".into(),
    })
}
/// Call from an async Tauri command / worker thread, not a synchronous UI-thread command.
/// The command wrapper must verify caller WebView label == shell AND local origin.
pub fn dispatch(app: &AppHandle, action: Action) -> Result<Snapshot, AppError> {
    let state = app
        .try_state::<BrowserState>()
        .ok_or_else(|| AppError::new("not_installed", "浏览模块未安装"))?;
    let _operation = state.operation.try_lock().map_err(|_| busy())?;
    let action_result = actions::run(app, action);
    let layout_result = views::apply_layout(app);
    {
        let mut r = registry::lock(app)?;
        if action_result.is_err() {
            r.diagnostic(
                None,
                "action_failed",
                "操作未完整完成；请查看命令错误，未自动清除或重建浏览资料",
            );
        }
        if layout_result.is_err() {
            r.diagnostic(
                None,
                "layout_failed",
                "原生布局操作失败；请重试布局，不应假定网页已隐藏",
            );
        }
        r.changed();
    }
    let event_result = views::emit(app);
    action_result?;
    layout_result?;
    event_result?;
    snapshot(app)
}

pub fn begin_layout(app: &AppHandle) -> Result<u64, AppError> {
    let state = app.state::<BrowserState>();
    let _operation = state.operation.try_lock().map_err(|_| busy())?;
    let sequence = {
        let mut r = registry::lock(app)?;
        let seq = r.bounds.as_ref().map_or(0, |bounds| bounds.layout_seq);
        r.bounds = Some(ContentBounds {
            x: 0.,
            y: 0.,
            width: 0.,
            height: 0.,
            visible: false,
            layout_seq: seq,
            slots: Vec::new(),
            active_group_id: None,
        });
        seq
    };
    views::apply_layout(app)?;
    Ok(sequence)
}

pub fn layout(app: &AppHandle, mut bounds: ContentBounds) -> Result<(), AppError> {
    let state = app
        .try_state::<BrowserState>()
        .ok_or_else(|| AppError::new("not_installed", "浏览模块未安装"))?;
    let _operation = state.operation.try_lock().map_err(|_| busy())?;
    let window = app
        .get_window("shell")
        .ok_or_else(|| AppError::new("shell_missing", "工作台窗口不存在"))?;
    let size = window
        .inner_size()
        .map_err(AppError::native)?
        .to_logical::<f64>(window.scale_factor().map_err(AppError::native)?);
    {
        if let Some(ref gid) = bounds.active_group_id
            && !valid_uuid(gid)
        {
            return Err(AppError::new("invalid_layout", "群聊编号无效"));
        }
        let mut r = registry::lock(app)?;
        let previous_seq = r.bounds.as_ref().map(|b| b.layout_seq);
        if bounds.slots.is_empty() {
            let clipped = logic::clipped_layout_bounds(
                [bounds.x, bounds.y, bounds.width, bounds.height],
                [size.width, size.height],
                bounds.layout_seq,
                previous_seq,
            )
            .ok_or_else(|| AppError::new("invalid_layout", "原生布局请求无效；未读取网页内容"))?;
            [bounds.x, bounds.y, bounds.width, bounds.height] = clipped;
            bounds.visible &= bounds.width > 0. && bounds.height > 0.;
        } else {
            let clipped = logic::clipped_slots(
                &bounds.slots,
                [size.width, size.height],
                bounds.layout_seq,
                previous_seq,
            )
            .ok_or_else(|| AppError::new("invalid_layout", "群聊多视图布局请求无效"))?;
            bounds.slots = clipped;
            bounds.visible &= !bounds.slots.is_empty();
        }
        r.bounds = Some(bounds);
    }
    views::apply_layout(app)
}

fn busy() -> AppError {
    AppError {
        code: "workspace_busy",
        safe_message: "原生操作进行中，请重试；布局请求需保留最新序号".into(),
        retryable: true,
    }
}

pub fn record_audit_action(
    app: &AppHandle,
    request: AuditRequest,
) -> Result<AuditRecord, AppError> {
    let state = app
        .try_state::<BrowserState>()
        .ok_or_else(|| AppError::new("not_installed", "原生浏览模块未安装"))?;
    let state = state.inner();
    let mut log = state
        .audit
        .lock()
        .map_err(|_| AppError::new("audit_log_unavailable", "本机操作审计锁不可用"))?;
    log.as_mut()
        .ok_or_else(|| {
            AppError::new(
                "audit_log_unavailable",
                "本机操作审计不可用；原审计文件已保留",
            )
        })?
        .append(&state.root, request)
}

pub fn audit_snapshot(app: &AppHandle) -> AuditSnapshot {
    let Some(state) = app.try_state::<BrowserState>() else {
        return AuditSnapshot {
            available: false,
            records: Vec::new(),
        };
    };
    let Ok(log) = state.audit.lock() else {
        return AuditSnapshot {
            available: false,
            records: Vec::new(),
        };
    };
    log.as_ref().map_or_else(
        || AuditSnapshot {
            available: false,
            records: Vec::new(),
        },
        |log| log.snapshot(),
    )
}

pub fn clear_audit(app: &AppHandle) -> Result<AuditSnapshot, AppError> {
    let state = app
        .try_state::<BrowserState>()
        .ok_or_else(|| AppError::new("not_installed", "原生浏览模块未安装"))?;
    let state = state.inner();
    let mut log = state
        .audit
        .lock()
        .map_err(|_| AppError::new("audit_log_unavailable", "本机操作审计锁不可用"))?;
    let log = log.as_mut().ok_or_else(|| {
        AppError::new(
            "audit_log_unavailable",
            "本机操作审计不可用；原审计文件已保留",
        )
    })?;
    log.clear(&state.root)?;
    log.append(
        &state.root,
        AuditRequest {
            action: "ui:audit-delete".into(),
            outcome: AuditOutcome::Succeeded,
            error_code: None,
            account_index: None,
        },
    )?;
    Ok(log.snapshot())
}

/// Close child WebView2 views and stop any local proxy relay before handing off to an installer.
pub(crate) fn prepare_for_update_exit(app: &AppHandle) {
    let tabs: Vec<(String, String)> = registry::lock(app)
        .map(|r| {
            r.snapshot
                .tabs
                .iter()
                .map(|t| (t.account_id.clone(), t.id.clone()))
                .collect()
        })
        .unwrap_or_default();
    for (account_id, tab_id) in tabs {
        let _ = views::close(app, &account_id, &tab_id);
    }
    if let Some(state) = app.try_state::<BrowserState>()
        && let Ok(mut slot) = state.proxy_relay.lock()
        && let Some(handle) = slot.take()
    {
        handle.stop();
    }
}
