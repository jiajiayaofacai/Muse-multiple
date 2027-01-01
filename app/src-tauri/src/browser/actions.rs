use super::{
    activity,
    model::*,
    probe, quota,
    registry::{self, BrowserState},
    storage, views,
};
use std::{collections::HashSet, time::Instant};
use tauri::{AppHandle, Manager};
use uuid::Uuid;
pub(super) const PREWARM_PURPOSE: &str = "prewarm";
// 2/5/10-account WebView2 measurements showed near-linear private-memory growth.
const MAX_IDLE_PREWARMS: usize = 2;

pub(super) fn run(app: &AppHandle, action: Action) -> Result<(), AppError> {
    match action {
        Action::CreateAccount {
            name,
            note,
            account_identifier,
        } => create_account(app, name, note, account_identifier).map(|_| ()),
        Action::UpdateAccount {
            account_id,
            name,
            note,
            account_identifier,
        } => update_account(app, &account_id, name, note, account_identifier),
        Action::UpdateAccountOrganization { entries } => update_account_organization(app, entries),
        Action::UpdateSettings { settings, .. } => update_settings(app, settings),
        Action::DeleteAccount { account_id } => delete_account(app, &account_id),
        Action::ActivateAccount { account_id } => activate_account(app, &account_id),
        Action::PrewarmAccount { account_id } => prewarm_account(app, &account_id),
        Action::CreateTab { account_id, url } => create_tab(app, &account_id, &url),
        Action::OpenGroupTab {
            group_id,
            account_id,
            url,
        } => open_group_tab(app, &group_id, &account_id, &url),
        Action::ResetGroupTab {
            group_id,
            account_id,
            url,
        } => reset_group_tab(app, &group_id, &account_id, &url),
        Action::CloseGroupTab {
            group_id,
            account_id,
        } => close_group_tab(app, &group_id, &account_id),
        Action::RetryProfileCleanup => retry_profile_cleanup(app),
        Action::ActivateTab { account_id, tab_id } => {
            let is_prewarm = {
                let r = registry::lock(app)?;
                r.snapshot.tabs[r.tab(&account_id, &tab_id)?].purpose == PREWARM_PURPOSE
            };
            if is_prewarm {
                return activate_account(app, &account_id);
            }
            views::get(app, &account_id, &tab_id)?;
            registry::lock(app)?.select(&account_id, Some(tab_id));
            Ok(())
        }
        Action::SleepAccount {
            account_id,
            automatic,
        } => sleep_account(app, &account_id, automatic),
        Action::SetKeepAwake {
            account_id,
            enabled,
        } => registry::lock(app)?.set_keep_awake(&account_id, enabled),
        Action::SetAccountHibernated {
            account_id,
            hibernated,
        } => set_account_hibernated(app, &account_id, hibernated),
        Action::ClearVideoCooldown { account_id } => clear_video_cooldown(app, &account_id),
        Action::CloseAllTabs { account_id } => close_all_tabs(app, &account_id),
        Action::CloseTab { account_id, tab_id } => views::close(app, &account_id, &tab_id),
        Action::Navigate {
            account_id,
            tab_id,
            url,
        } => navigate(app, &account_id, &tab_id, &url),
        Action::Reload { account_id, tab_id } => {
            let view = views::get(app, &account_id, &tab_id)?;
            loading(app, &account_id, &tab_id, LoadState::Loading)?;
            if let Err(error) = view.reload() {
                loading(app, &account_id, &tab_id, LoadState::Error)?;
                return Err(AppError::native(error));
            }
            Ok(())
        }
        Action::Stop { account_id, tab_id } => {
            views::get(app, &account_id, &tab_id)?
                .eval("window.stop();")
                .map_err(AppError::native)?;
            registry::lock(app)?.diagnostic(
                Some(&account_id),
                "stop_requested",
                "停止脚本已提交；没有原生停止确认回调，不推断页面加载成功",
            );
            Ok(())
        }
        Action::Back { account_id, tab_id } => views::get(app, &account_id, &tab_id)?
            .eval("history.back();")
            .map_err(AppError::native),
        Action::Forward { account_id, tab_id } => views::get(app, &account_id, &tab_id)?
            .eval("history.forward();")
            .map_err(AppError::native),
        Action::CheckAccountSession { account_id, tab_id } => {
            probe::probe(app, &account_id, &tab_id, probe::Probe::Session)
        }
        Action::KeepAliveSession { account_id, tab_id } => {
            probe::probe(app, &account_id, &tab_id, probe::Probe::KeepAlive)
        }
        Action::DetectAccountProfile { account_id, tab_id } => {
            probe::probe(app, &account_id, &tab_id, probe::Probe::Profile)
        }
        Action::SyncMuseProfile { account_id, tab_id } => {
            probe::probe(app, &account_id, &tab_id, probe::Probe::SyncProfile)
        }
        Action::WakeAccountVm { account_id, tab_id } => {
            probe::probe(app, &account_id, &tab_id, probe::Probe::Wake)
        }
        Action::TriggerOneTapRenewal { account_id, tab_id } => {
            let enabled = registry::lock(app)?
                .snapshot
                .settings
                .one_tap_renewal_enabled;
            if !enabled {
                return Err(AppError::new(
                    "one_tap_disabled",
                    "请先在设置中显式启用 One-Tap 静默续期开关",
                ));
            }
            probe::probe(app, &account_id, &tab_id, probe::Probe::OneTap)
        }
        Action::ReconnectAccount { account_id } => reconnect_account(app, &account_id),
        Action::ClearAccountProxyAndReconnect { account_id } => {
            clear_account_proxy_and_reconnect(app, &account_id)
        }
        Action::RefreshQuota { account_id, tab_id } => {
            probe::probe(app, &account_id, &tab_id, probe::Probe::Quota)
        }
        Action::SwitchHighestQuotaAccount => quota::switch_highest(app),
        Action::OpenProjectLink { kind } => open_project_link(kind),
    }
}

fn sleep_result<T>(
    checked: Result<T, activity::Blocked>,
    automatic: bool,
) -> Result<Option<T>, AppError> {
    match checked {
        Ok(tabs) => Ok(Some(tabs)),
        Err(_) if automatic => Ok(None),
        Err(reason) => Err(reason.error()),
    }
}

fn sleep_account(app: &AppHandle, account: &str, automatic: bool) -> Result<(), AppError> {
    let deadline = Instant::now() + activity::BUDGET;
    {
        let r = registry::lock(app)?;
        r.account(account)?;
        if automatic && !r.can_auto_sleep(account, registry::now()) {
            return Ok(());
        }
    }
    let checked = activity::check(app, account, deadline, |r, tabs| {
        if automatic && !r.can_auto_sleep(account, registry::now()) {
            return Err(activity::Blocked::Unknown);
        }
        views::ReservedTabs::new(r, account, tabs)
    });
    let Some(tabs) = sleep_result(checked, automatic)? else {
        return Ok(());
    };
    tabs.close(app, deadline)?;
    if !registry::lock(app)?.mark_sleeping(account) {
        return Err(AppError::new(
            "sleep_cancelled",
            "账号状态已变化；未执行休眠",
        ));
    }
    Ok(())
}

fn delete_account(app: &AppHandle, account: &str) -> Result<(), AppError> {
    let state = app.state::<BrowserState>();
    let root = state.root.clone();
    let (tabs, accounts) = {
        let r = registry::lock(app)?;
        r.account(account)?;
        (
            r.snapshot
                .tabs
                .iter()
                .filter(|tab| tab.account_id == account)
                .map(|tab| tab.id.clone())
                .collect::<Vec<_>>(),
            r.snapshot
                .accounts
                .iter()
                .filter(|entry| entry.id != account)
                .cloned()
                .collect::<Vec<_>>(),
        )
    };
    for tab in tabs {
        views::close(app, account, &tab)?;
    }
    crate::creative::before_delete_account(app, account)?;
    let staged = storage::stage_profile_for_deletion(&root, account)?;
    if let Err(error) = storage::save(&root, &accounts) {
        if let Some(path) = &staged {
            storage::restore_staged_profile(&root, account, path)?;
        }
        return Err(error);
    }
    registry::lock(app)?.forget_account(account)?;
    let feature_cleanup_failed =
        crate::feature_store::remove_account_references(app, account).is_err();
    let history_cleanup_failed =
        crate::browser::product_store::remove_account(app, account).is_err();
    if let Ok(mut store) = state.video_cooldown.lock() {
        store.remove_account(account);
        let _ = store.save(&root);
    }
    if feature_cleanup_failed || history_cleanup_failed {
        let mut registry = registry::lock(app)?;
        registry.diagnostic(
            None,
            "feature_cleanup_pending",
            "账号已删除，但部分非浏览资料清理未完成；其他账号数据未受影响",
        );
        registry.changed();
    }
    if let Some(path) = staged
        && storage::finish_staged_profile_deletion(&path).is_err()
    {
        registry::lock(app)?.diagnostic(
            None,
            "profile_cleanup_pending",
            "账号已从列表移除；部分旧浏览资料待本机清理",
        );
    }
    Ok(())
}

fn retry_profile_cleanup(app: &AppHandle) -> Result<(), AppError> {
    let root = app.state::<BrowserState>().root.clone();
    storage::retry_all_staged_profile_deletions(&root)?;
    registry::lock(app)?.diagnostic(
        None,
        "profile_cleanup_completed",
        "待清理的旧账号资料已按已提交元数据安全重试",
    );
    Ok(())
}

fn set_account_hibernated(
    app: &AppHandle,
    account: &str,
    hibernated: bool,
) -> Result<(), AppError> {
    if hibernated {
        close_all_tabs(app, account)?;
    }
    let state = app.state::<BrowserState>();
    let accounts = registry::lock(app)?.set_hibernated(account, hibernated)?;
    storage::save(&state.root, &accounts)
}

fn clear_video_cooldown(app: &AppHandle, account: &str) -> Result<(), AppError> {
    let state = app.state::<BrowserState>();
    registry::lock(app)?.account(account)?;
    let now = registry::now();
    let view = {
        let mut store = state
            .video_cooldown
            .lock()
            .map_err(|_| AppError::new("state_unavailable", "冷却状态锁不可用"))?;
        store.clear(account);
        let _ = store.save(&state.root);
        store.view(account, now)
    };
    registry::lock(app)?.set_video_cooldown_view(account, view);
    Ok(())
}

fn reconnect_account(app: &AppHandle, account: &str) -> Result<(), AppError> {
    let normal_tabs = {
        let r = registry::lock(app)?;
        r.account(account)?;
        r.snapshot
            .tabs
            .iter()
            .filter(|tab| tab.account_id == account && tab.purpose == "normal")
            .map(|tab| tab.id.clone())
            .collect::<Vec<_>>()
    };
    for tab in normal_tabs {
        views::close(app, account, &tab)?;
    }
    create_tab(app, account, "https://muse.ai")?;
    registry::lock(app)?.diagnostic(
        Some(account),
        "account_reconnected",
        "已重建该账号视图并重新连接；未清除登录资料",
    );
    Ok(())
}

fn clear_account_proxy_and_reconnect(app: &AppHandle, account: &str) -> Result<(), AppError> {
    registry::lock(app)?.account(account)?;
    let unbound = crate::feature_store::clear_account_proxy_route(app, account)?;
    if !unbound {
        let mut settings = registry::lock(app)?.snapshot.settings.clone();
        if settings.proxy.enabled {
            settings.proxy.enabled = false;
            settings.proxy.host.clear();
            settings.proxy.port = 0;
            settings.proxy.username = None;
            settings.proxy.has_password = false;
            let state = app.state::<BrowserState>();
            if let Ok(mut slot) = state.proxy_relay.lock()
                && let Some(handle) = slot.take()
            {
                handle.stop();
            }
            let _ = storage::save_settings(&state.root, &settings);
            registry::lock(app)?.snapshot.settings = settings;
        }
    }
    reconnect_account(app, account)?;
    registry::lock(app)?.diagnostic(
        Some(account),
        "proxy_cleared_reconnected",
        "已清空代理设置并重新连接；未清除登录资料",
    );
    Ok(())
}

fn close_all_tabs(app: &AppHandle, account: &str) -> Result<(), AppError> {
    let tabs = {
        let r = registry::lock(app)?;
        r.account(account)?;
        r.snapshot
            .tabs
            .iter()
            .filter(|tab| tab.account_id == account)
            .map(|tab| tab.id.clone())
            .collect::<Vec<_>>()
    };
    for tab in tabs {
        views::close(app, account, &tab)?;
    }
    Ok(())
}

fn update_settings(app: &AppHandle, mut settings: Settings) -> Result<(), AppError> {
    if settings.download_directory == DownloadDirectory::Custom {
        if settings.custom_download_folder.is_none() {
            settings.custom_download_folder = registry::lock(app)?
                .snapshot
                .settings
                .custom_download_folder
                .clone();
        }
    } else {
        settings.custom_download_folder = None;
    }
    if settings.download_directory == DownloadDirectory::Custom
        && settings.custom_download_folder.is_none()
    {
        return Err(AppError::new(
            "download_folder_missing",
            "请先选择自定义下载文件夹",
        ));
    }
    if !super::logic::valid_settings(&settings) {
        return Err(AppError::new("invalid_settings", "设置值无效，未保存"));
    }
    let previous_zoom = registry::lock(app)?.snapshot.settings.web_zoom_percent;
    if let Err(error) = views::set_web_zoom(app, settings.web_zoom_percent) {
        let _ = views::set_web_zoom(app, previous_zoom);
        return Err(error);
    }
    if let Err(error) = storage::save_settings(&app.state::<BrowserState>().root, &settings) {
        let _ = views::set_web_zoom(app, previous_zoom);
        return Err(error);
    }
    registry::lock(app)?.snapshot.settings = settings;
    Ok(())
}

#[cfg(windows)]
fn open_project_link(kind: ProjectLink) -> Result<(), AppError> {
    let url = match kind {
        ProjectLink::Github => "https://github.com/jiajiayaofacai/Muse-multiple",
        ProjectLink::Docs => {
            "https://github.com/jiajiayaofacai/Muse-multiple/blob/main/app/README.md"
        }
        ProjectLink::Releases => "https://github.com/jiajiayaofacai/Muse-multiple/releases",
    };
    std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn()
        .map(|_| ())
        .map_err(|_| AppError::new("project_link_failed", "无法打开固定项目链接"))
}

#[cfg(not(windows))]
fn open_project_link(_kind: ProjectLink) -> Result<(), AppError> {
    Err(AppError::new(
        "project_link_unsupported",
        "当前平台暂不支持打开项目链接",
    ))
}

pub(super) fn create_account(
    app: &AppHandle,
    name: String,
    note: String,
    requested_identifier: String,
) -> Result<String, AppError> {
    let name = super::logic::account_name(&name)
        .map_err(|message| AppError::new("invalid_name", message))?;
    let note = super::logic::account_note(&note)
        .map_err(|message| AppError::new("invalid_note", message))?;
    let identifier = super::logic::required_account_identifier(&requested_identifier)
        .map_err(|message| AppError::new("invalid_account_identifier", message))?;
    let state = app.state::<BrowserState>();
    let mut accounts = registry::lock(app)?.snapshot.accounts.clone();
    if accounts.len() >= 1000 {
        return Err(AppError::new("account_limit", "M0 账号数量上限为 1000"));
    }
    let id = Uuid::new_v4().to_string();
    let duplicate = !name.is_empty() && accounts.iter().any(|a| a.name == name);
    accounts.push(Account {
        id: id.clone(),
        account_identifier: Some(identifier),
        avatar_data_url: None,
        name,
        note,
        last_used_at: 0,
        tags: Vec::new(),
        group_name: None,
        pinned: false,
        sort_order: 0,
        hibernated: false,
        last_quota_summary: None,
    });
    storage::save(&state.root, &accounts)?;
    let mut r = registry::lock(app)?;
    r.snapshot.accounts = accounts;
    r.snapshot.runtimes.push(Runtime {
        account_id: id.clone(),
        lifecycle: "unopened",
        session_status: "unknown",
        session_source: None,
        probe_message: None,
        session_checked_at: None,
        workspace_status: "unknown",
        vm_state: "unknown",
        protection_reasons: Vec::new(),
        active_tab_id: None,
        quota: None,
        muse_profile: None,
        profile_status: "unknown",
        profile_message: None,
        page_health: None,
        health_message: None,
        video_cooldown: None,
    });
    if duplicate {
        r.diagnostic(
            None,
            "duplicate_name",
            "同名账号已创建；浏览资料仍按稳定 ID 独立存储",
        );
    }
    // Creation saves metadata only. The user explicitly activates the account to load Muse.
    Ok(id)
}
fn update_account(
    app: &AppHandle,
    account: &str,
    name: String,
    note: String,
    requested_identifier: Option<String>,
) -> Result<(), AppError> {
    let name = super::logic::account_name(&name)
        .map_err(|message| AppError::new("invalid_name", message))?;
    let note = super::logic::account_note(&note)
        .map_err(|message| AppError::new("invalid_note", message))?;
    let state = app.state::<BrowserState>();
    let (accounts, duplicate) = {
        let r = registry::lock(app)?;
        let index = r.account(account)?;
        let account_identifier = super::logic::updated_account_identifier(
            &r.snapshot.accounts[index].name,
            r.snapshot.accounts[index].account_identifier.as_deref(),
            requested_identifier.as_deref(),
        )
        .map_err(|message| AppError::new("invalid_account_identifier", message))?;
        let mut accounts = r.snapshot.accounts.clone();
        let duplicate = !name.is_empty()
            && accounts
                .iter()
                .any(|entry| entry.id != account && entry.name == name);
        accounts[index].name = name;
        accounts[index].note = note;
        accounts[index].account_identifier = Some(account_identifier);
        (accounts, duplicate)
    };
    storage::save(&state.root, &accounts)?;
    let mut r = registry::lock(app)?;
    r.snapshot.accounts = accounts;
    if duplicate {
        r.diagnostic(
            None,
            "duplicate_name",
            "同名账号已保存；浏览资料仍按稳定 ID 独立存储",
        );
    }
    Ok(())
}

fn update_account_organization(
    app: &AppHandle,
    entries: Vec<AccountOrganizationUpdate>,
) -> Result<(), AppError> {
    let state = app.state::<BrowserState>();
    let (mut accounts, root) = {
        let registry = registry::lock(app)?;
        (registry.snapshot.accounts.clone(), state.root.clone())
    };
    if entries.len() != accounts.len() || entries.len() > 1000 {
        return Err(AppError::new(
            "invalid_account_organization",
            "账号组织清单不完整或超出限制",
        ));
    }
    let mut seen: HashSet<String> = HashSet::with_capacity(entries.len());
    for entry in entries {
        let Some(index) = accounts
            .iter()
            .position(|account| account.id == entry.account_id)
        else {
            return Err(AppError::new(
                "invalid_account_organization",
                "账号组织清单含未知账号",
            ));
        };
        if !seen.insert(entry.account_id.clone())
            || entry.tags.len() > 20
            || entry.tags.iter().any(|tag| {
                tag.trim() != tag
                    || tag.is_empty()
                    || tag.chars().count() > 32
                    || tag.chars().any(char::is_control)
            })
            || entry.tags.iter().collect::<HashSet<_>>().len() != entry.tags.len()
            || entry.sort_order < 0
            || entry.sort_order > 100_000
        {
            return Err(AppError::new(
                "invalid_account_organization",
                "标签、排序或账号组织数据无效",
            ));
        }
        let group_name = entry
            .group_name
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        if group_name
            .as_ref()
            .is_some_and(|value| value.chars().count() > 64 || value.chars().any(char::is_control))
        {
            return Err(AppError::new(
                "invalid_account_organization",
                "分组名称最多 64 个字符",
            ));
        }
        accounts[index].tags = entry.tags;
        accounts[index].group_name = group_name;
        accounts[index].pinned = entry.pinned;
        accounts[index].sort_order = entry.sort_order;
    }
    storage::save(&root, &accounts)?;
    registry::lock(app)?.snapshot.accounts = accounts;
    Ok(())
}

pub(super) fn activate_for_quota(app: &AppHandle, account: &str) -> Result<(), AppError> {
    activate_account(app, account)
}

fn activate_account(app: &AppHandle, account: &str) -> Result<(), AppError> {
    let (needs_initial_tab, selected, mut accounts) = {
        let r = registry::lock(app)?;
        r.account(account)?;
        let runtime = r
            .snapshot
            .runtimes
            .iter()
            .find(|runtime| runtime.account_id == account);
        let selected = runtime.and_then(|runtime| runtime.active_tab_id.clone());
        let needs_initial_tab = !r.opened.contains(account)
            || runtime.is_some_and(|runtime| runtime.lifecycle == "sleeping")
            || r.snapshot
                .tabs
                .iter()
                .any(|tab| tab.account_id == account && tab.purpose == PREWARM_PURPOSE);
        (needs_initial_tab, selected, r.snapshot.accounts.clone())
    };
    if let Some(a) = accounts.iter_mut().find(|a| a.id == account) {
        a.last_used_at = registry::now();
    }
    storage::save(&app.state::<BrowserState>().root, &accounts)?;
    registry::lock(app)?.snapshot.accounts = accounts;
    if needs_initial_tab {
        create_tab(app, account, "https://muse.ai/")
    } else {
        registry::lock(app)?.select(account, selected);
        Ok(())
    }
}

fn create_tab(app: &AppHandle, account: &str, input: &str) -> Result<(), AppError> {
    let url = views::url(input)?;
    let warm = {
        let r = registry::lock(app)?;
        r.snapshot
            .tabs
            .iter()
            .find(|tab| tab.account_id == account && tab.purpose == PREWARM_PURPOSE)
            .map(|tab| tab.id.clone())
    };
    if let Some(id) = warm {
        let view = views::get(app, account, &id)?;
        {
            let mut r = registry::lock(app)?;
            let index = r.tab(account, &id)?;
            r.snapshot.tabs[index].purpose = "normal";
            r.snapshot.tabs[index].load_state = LoadState::Loading;
            r.snapshot.tabs[index].load_started_at = Some(registry::now());
            r.opened.insert(account.into());
            r.select(account, Some(id.clone()));
        }
        if let Err(error) = view.navigate(url) {
            loading(app, account, &id, LoadState::Error)?;
            return Err(AppError::native(error));
        }
        return Ok(());
    }
    open_tab(app, account, url, "normal")
}

fn prewarm_account(app: &AppHandle, account: &str) -> Result<(), AppError> {
    let candidates = {
        let r = registry::lock(app)?;
        r.account(account)?;
        if r.snapshot.active_account_id.as_deref() == Some(account) {
            return Err(AppError::new(
                "prewarm_unavailable",
                "只为尚未打开的其他账号预热。",
            ));
        }
        if let Some(existing) = r.snapshot.tabs.iter().find(|tab| tab.account_id == account) {
            return if existing.purpose == PREWARM_PURPOSE {
                Ok(())
            } else {
                Err(AppError::new(
                    "prewarm_unavailable",
                    "此账号已经有打开的网页。",
                ))
            };
        }
        let is_spare = |tab: &&Tab| tab.purpose == PREWARM_PURPOSE;
        (r.snapshot.tabs.iter().filter(is_spare).count() >= MAX_IDLE_PREWARMS).then(|| {
            // Insertion order is oldest first. Only unclaimed blank tabs can be reclaimed.
            r.snapshot
                .tabs
                .iter()
                .filter(is_spare)
                .filter(|tab| {
                    tab.display_url == "about:blank"
                        && tab.opener_tab_id.is_none()
                        && r.tab(&tab.account_id, &tab.id).is_ok()
                        && r.snapshot.active_account_id.as_deref() != Some(&tab.account_id)
                        && r.snapshot.runtimes.iter().any(|rt| {
                            rt.account_id == tab.account_id && rt.protection_reasons.is_empty()
                        })
                })
                .map(|tab| (tab.account_id.clone(), tab.id.clone()))
                .collect::<Vec<_>>()
        })
    };
    if let Some(candidates) = candidates {
        let deadline = Instant::now() + activity::BUDGET;
        let mut reclaim = None;
        for (owner, tab) in candidates {
            if !crate::creative::account_busy(app, &owner)?
                && views::get(app, &owner, &tab)
                    .is_ok_and(|view| activity::confirms_blank(&view, deadline))
            {
                reclaim = Some((owner, tab));
                break;
            }
        }
        let (owner, tab) = reclaim.ok_or_else(|| {
            AppError::new(
                "prewarm_capacity_protected",
                "两个预热槽都无法安全回收。可关闭一个空白预热标签后再试；不会关闭工作页。",
            )
        })?;
        views::close(app, &owner, &tab)?;
    }
    open_tab(app, account, views::url("about:blank")?, PREWARM_PURPOSE)
}

fn validated_group_url(raw: &str) -> Result<tauri::Url, AppError> {
    let parsed = views::url(raw)?;
    if parsed.origin().ascii_serialization() != "https://muse.ai"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(AppError::new(
            "group_url_denied",
            "群聊仅支持打开无参数纯净的 Muse 主站或旁聊地址。",
        ));
    }
    let path = parsed.path();
    let ok = path == "/" || path == "/thread/new" || crate::feature_store::valid_thread_path(path);
    if !ok {
        return Err(AppError::new(
            "group_url_denied",
            "群聊仅支持打开 Muse 主对话（/）或旁聊（/thread/...）。",
        ));
    }
    Ok(parsed)
}

fn open_group_tab(
    app: &AppHandle,
    group_id: &str,
    account: &str,
    raw_url: &str,
) -> Result<(), AppError> {
    if !super::valid_uuid(group_id) || !super::valid_uuid(account) {
        return Err(AppError::new("group_invalid", "群聊或账号编号无效。"));
    }
    let url = validated_group_url(raw_url)?;
    {
        let r = registry::lock(app)?;
        let index = r.account(account)?;
        if r.snapshot.accounts[index].hibernated {
            return Err(AppError::new(
                "account_hibernated",
                "账号当前处于休眠组；群聊不会自动唤醒休眠账号。",
            ));
        }
        if r.group_tab_id(group_id, account).is_some() {
            return Ok(());
        }
    }
    let id = Uuid::new_v4().to_string();
    {
        let mut r = registry::lock(app)?;
        r.register_group_tab(account, &id, group_id, views::display_url(&url))?;
    }
    if let Err(error) = views::build(app, account, &id, url) {
        views::discard(app, account, &id);
        return Err(error);
    }
    Ok(())
}

fn reset_group_tab(
    app: &AppHandle,
    group_id: &str,
    account: &str,
    raw_url: &str,
) -> Result<(), AppError> {
    if !super::valid_uuid(group_id) || !super::valid_uuid(account) {
        return Err(AppError::new("group_invalid", "群聊或账号编号无效。"));
    }
    let url = validated_group_url(raw_url)?;
    let existing = registry::lock(app)?.group_tab_id(group_id, account);
    if url.path() == "/thread/new" || url.path() == "/" {
        crate::feature_store::clear_group_member_thread(app, group_id, account);
    }
    if let Some(tab_id) = existing {
        let view = views::get(app, account, &tab_id)?;
        loading(app, account, &tab_id, LoadState::Loading)?;
        if let Err(error) = view.navigate(url) {
            loading(app, account, &tab_id, LoadState::Error)?;
            return Err(AppError::native(error));
        }
        return Ok(());
    }
    open_group_tab(app, group_id, account, url.as_str())
}

fn close_group_tab(app: &AppHandle, group_id: &str, account: &str) -> Result<(), AppError> {
    if !super::valid_uuid(group_id) || !super::valid_uuid(account) {
        return Err(AppError::new("group_invalid", "群聊或账号编号无效。"));
    }
    let existing = registry::lock(app)?.group_tab_id(group_id, account);
    if let Some(tab_id) = existing {
        views::close(app, account, &tab_id)?;
    }
    Ok(())
}

fn open_tab(
    app: &AppHandle,
    account: &str,
    url: tauri::Url,
    purpose: &'static str,
) -> Result<(), AppError> {
    let id = Uuid::new_v4().to_string();
    {
        let mut r = registry::lock(app)?;
        r.account(account)?;
        if r.snapshot.tabs.len() >= 100 {
            return Err(AppError::new("tab_limit", "M0 同时打开标签上限为 100"));
        }
        r.snapshot.tabs.push(Tab {
            id: id.clone(),
            account_id: account.into(),
            opener_tab_id: None,
            purpose,
            group_id: None,
            title: String::new(),
            display_url: views::display_url(&url),
            load_state: LoadState::Loading,
            load_started_at: Some(registry::now()),
            load_stage: Some("page"),
            load_error_code: None,
            can_go_back: false,
            can_go_forward: false,
        });
    }
    // Register before native creation; synchronous and late callbacks both validate ownership.
    if let Err(error) = views::build(app, account, &id, url) {
        views::discard(app, account, &id);
        return Err(error);
    }
    let mut r = registry::lock(app)?;
    r.tab(account, &id)?;
    if purpose != PREWARM_PURPOSE {
        r.opened.insert(account.into());
        r.select(account, Some(id));
    }
    Ok(())
}

fn loading(app: &AppHandle, account: &str, tab: &str, state: LoadState) -> Result<(), AppError> {
    let mut r = registry::lock(app)?;
    let index = r.tab(account, tab)?;
    r.snapshot.tabs[index].load_started_at = if matches!(state, LoadState::Loading) {
        Some(registry::now())
    } else {
        None
    };
    r.snapshot.tabs[index].load_state = state;
    Ok(())
}

fn navigate(app: &AppHandle, account: &str, tab: &str, input: &str) -> Result<(), AppError> {
    let url = views::url(input)?;
    {
        let r = registry::lock(app)?;
        if r.snapshot.tabs[r.tab(account, tab)?].purpose == PREWARM_PURPOSE {
            return Err(AppError::new(
                "prewarm_not_active",
                "请先打开账号，再导航预热视图。",
            ));
        }
    }
    let view = views::get(app, account, tab)?;
    loading(app, account, tab, LoadState::Loading)?;
    if let Err(error) = view.navigate(url) {
        loading(app, account, tab, LoadState::Error)?;
        return Err(AppError::native(error));
    }
    Ok(())
}

#[cfg(test)]
mod sleep_tests {
    use super::*;

    #[test]
    fn automatic_sleep_skips_and_manual_sleep_reports_each_protection() {
        use activity::Blocked::*;
        for (reason, code) in [
            (Manual, "account_protected"),
            (Studio, "sleep_creative_task_active"),
            (NotBackground, "sleep_unavailable"),
            (PageActive, "sleep_page_active"),
            (Unknown, "sleep_activity_unknown"),
        ] {
            assert_eq!(sleep_result::<()>(Err(reason), true).unwrap(), None);
            assert_eq!(
                sleep_result::<()>(Err(reason), false).unwrap_err().code,
                code
            );
        }
        assert_eq!(sleep_result(Ok(7), false).unwrap(), Some(7));
        assert_eq!(sleep_result(Ok(7), true).unwrap(), Some(7));
    }
}
