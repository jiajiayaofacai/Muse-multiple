//! Serial background probe for every account: hidden views, no UI, redacted report.
use super::{
    Action, AppError,
    model::{ApiDiagnostic, LoadState, Runtime, Tab},
    probe,
    registry::{self, BrowserState, Registry},
    views,
};
use serde::Serialize;
use std::{
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

pub(crate) const FLAG: &str = "--probe-all";
pub(crate) const SINGLE_FLAG: &str = "--probe-account";
pub(crate) const REPORT_FILE: &str = "background-probe-report.json";
pub(super) const PURPOSE: &str = "background-probe";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProbeTarget {
    All,
    Single(usize),
}

const HOME: &str = "https://muse.ai/";
const SHELL_ROUTE: &str = "https://muse.ai/thread/new";
const MUSE_ORIGIN: &str = "https://muse.ai";
const TAB_LIMIT: usize = 100;
const LOAD_WAIT: Duration = Duration::from_secs(45);
const SETTLE: Duration = Duration::from_secs(5);
const RETRY_WAIT: Duration = Duration::from_secs(4);
const PROFILE_ATTEMPTS: u32 = 3;
const QUOTA_ATTEMPTS: u32 = 3;
const SESSION_WAIT: Duration = Duration::from_secs(20);
const PROFILE_WAIT: Duration = Duration::from_secs(35);
const SAVE_WAIT: Duration = Duration::from_secs(10);
const QUOTA_WAIT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(200);

/// One account of a background run. Only the position and probe outcomes are ever published.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountReport {
    pub index: usize,
    pub session: &'static str,
    pub workspace: &'static str,
    pub vm: &'static str,
    pub profile: &'static str,
    pub quota: &'static str,
    pub quota_remaining_percent: Option<u8>,
    pub plan_label: Option<String>,
    pub weekly_reset: Option<String>,
    pub extra_label: Option<String>,
    pub page_health: Option<&'static str>,
    pub video_cooldown: Option<String>,
    pub session_message: Option<&'static str>,
    pub profile_message: Option<&'static str>,
    pub quota_message: Option<String>,
    pub api_paths: Vec<String>,
    pub json_keys: Vec<String>,
    pub identity_hook: bool,
    pub ok: bool,
    pub failure: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub total: usize,
    pub succeeded: usize,
    pub accounts: Vec<AccountReport>,
}

pub(crate) fn parse_mode<I, S>(args: I) -> Option<ProbeTarget>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args.into_iter().map(|s| s.as_ref().to_owned()).collect();
    if items.iter().any(|arg| arg == FLAG) {
        return Some(ProbeTarget::All);
    }
    if let Some(pos) = items.iter().position(|arg| arg == SINGLE_FLAG)
        && let Some(raw) = items.get(pos + 1)
        && let Ok(index) = raw.parse::<usize>()
        && index >= 1
    {
        return Some(ProbeTarget::Single(index));
    }
    None
}

#[allow(dead_code)]
pub(crate) fn requested<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    parse_mode(args).is_some()
}

/// Only a confirmed logout stops the remaining reads; every other session outcome is independent.
pub(super) fn continue_after_session(session: &str) -> bool {
    session != "reauthRequired"
}

pub(super) fn known_quota(state: &str) -> bool {
    matches!(state, "available" | "unlimited" | "depleted")
}

pub(super) fn failure_code(session: &str, profile: &str, quota: &str) -> Option<&'static str> {
    if session != "confirmed" {
        Some("session_not_confirmed")
    } else if profile != "available" {
        Some("profile_unavailable")
    } else if !known_quota(quota) {
        Some("quota_unknown")
    } else {
        None
    }
}

pub(super) fn entry(index: usize, runtime: &Runtime, step: Option<&'static str>) -> AccountReport {
    let quota = runtime.quota.as_ref();
    let state = quota.map_or("unknown", |quota| quota.state);
    let failure =
        step.or_else(|| failure_code(runtime.session_status, runtime.profile_status, state));
    AccountReport {
        index,
        session: runtime.session_status,
        workspace: runtime.workspace_status,
        vm: runtime.vm_state,
        profile: runtime.profile_status,
        quota: state,
        quota_remaining_percent: quota.and_then(|quota| quota.remaining_percent),
        plan_label: quota.and_then(|quota| quota.plan_label.clone()),
        weekly_reset: quota.and_then(|quota| quota.weekly_reset.clone()),
        extra_label: quota.and_then(|quota| quota.extra_label.clone()),
        page_health: runtime.page_health,
        video_cooldown: runtime
            .video_cooldown
            .as_ref()
            .filter(|vc| vc.active)
            .map(|vc| vc.kind.clone()),
        // Fixed product sentences only; they explain an outcome without carrying any page or account content.
        session_message: runtime.probe_message,
        profile_message: runtime.profile_message,
        quota_message: quota.and_then(|quota| quota.safe_message.clone()),
        api_paths: Vec::new(),
        json_keys: Vec::new(),
        identity_hook: false,
        ok: failure.is_none(),
        failure,
    }
}

impl Report {
    pub(super) fn from_entries(accounts: Vec<AccountReport>) -> Self {
        let succeeded = accounts.iter().filter(|entry| entry.ok).count();
        Self {
            total: accounts.len(),
            succeeded,
            accounts,
        }
    }

    pub(crate) fn exit_code(&self) -> i32 {
        if self.total > 0 && self.succeeded == self.total {
            0
        } else {
            1
        }
    }
}

/// Probe all accounts (or one 1-based account index for rotating real-account checks), hidden and redacted.
pub(crate) fn run(app: &AppHandle, target: ProbeTarget) -> Report {
    let accounts = registry::lock(app)
        .map(|registry| {
            registry
                .snapshot
                .accounts
                .iter()
                .map(|account| account.id.clone())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let entries = match target {
        ProbeTarget::All => accounts
            .iter()
            .enumerate()
            .map(|(position, account)| probe_account(app, account, position + 1))
            .collect(),
        ProbeTarget::Single(index) => {
            match index.checked_sub(1).and_then(|pos| accounts.get(pos)) {
                Some(account) => vec![probe_account(app, account, index)],
                None => Vec::new(),
            }
        }
    };
    Report::from_entries(entries)
}

pub(crate) fn write(app: &AppHandle, report: &Report) -> Result<(), AppError> {
    let root = app.state::<BrowserState>().root.clone();
    let json = serde_json::to_string_pretty(report)
        .map_err(|_| AppError::new("report_serialize_failed", "后台探测报告无法序列化"))?;
    std::fs::write(root.join(REPORT_FILE), json).map_err(|_| AppError::storage())
}

pub(crate) fn summary(report: &Report) -> String {
    report
        .accounts
        .iter()
        .map(|account| {
            format!(
                "#{} session={} workspace={} vm={} profile={} quota={} remaining={} ok={} failure={}",
                account.index,
                account.session,
                account.workspace,
                account.vm,
                account.profile,
                account.quota,
                account
                    .quota_remaining_percent
                    .map_or_else(|| "-".to_owned(), |value| value.to_string()),
                account.ok,
                account.failure.unwrap_or("-"),
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Every probe view is already closed; give the native teardown a moment, then end with the real outcome.
pub(crate) fn finish(report: &Report) -> ! {
    thread::sleep(Duration::from_secs(2));
    std::process::exit(report.exit_code())
}

fn probe_account(app: &AppHandle, account: &str, index: usize) -> AccountReport {
    let tab = match open_probe_view(app, account) {
        Ok(tab) => tab,
        Err(_) => return entry(index, &runtime(app, account), Some("view_open_failed")),
    };
    if let Ok(mut slot) = app.state::<BrowserState>().api_diagnostic.lock() {
        *slot = ApiDiagnostic::default();
    }
    let mut step = wait_for_page(app, &tab).err();
    if step.is_none() {
        // The single-page app keeps hydrating after the load event; the page script waits for its own controls.
        thread::sleep(SETTLE);
        run_probe(
            app,
            account,
            session_action(account, &tab),
            SESSION_WAIT,
            Registry::session_probing,
        );
        if continue_after_session(runtime(app, account).session_status) {
            read_identity_and_quota(app, account, &tab);
            // A landing page never renders the account area; the app route does, so retry there once.
            let state = runtime(app, account);
            let quota_known = state
                .quota
                .as_ref()
                .is_some_and(|quota| known_quota(quota.state));
            if (state.profile_status != "available" || !quota_known)
                && open_shell_route(app, account, &tab)
            {
                thread::sleep(SETTLE);
                read_identity_and_quota(app, account, &tab);
            }
        }
    }
    let diagnostic = collect_diagnostic(app, account, &tab);
    settle_profile_write(app, account);
    if views::close(app, account, &tab).is_err() {
        step = step.or(Some("view_close_failed"));
    }
    let mut report = entry(index, &runtime(app, account), step);
    report.api_paths = diagnostic.paths;

    fn read_identity_and_quota(app: &AppHandle, account: &str, tab: &str) {
        retry_probe(
            app,
            account,
            || profile_action(account, tab),
            PROFILE_WAIT,
            Registry::profile_probing,
            |runtime| runtime.profile_status == "available",
            PROFILE_ATTEMPTS,
        );
        settle_profile_write(app, account);
        retry_probe(
            app,
            account,
            || quota_action(account, tab),
            QUOTA_WAIT,
            Registry::quota_probing,
            |runtime| {
                runtime
                    .quota
                    .as_ref()
                    .is_some_and(|quota| known_quota(quota.state))
            },
            QUOTA_ATTEMPTS,
        );
    }

    fn open_shell_route(app: &AppHandle, account: &str, tab: &str) -> bool {
        let (Ok(view), Ok(url)) = (views::get(app, account, tab), views::url(SHELL_ROUTE)) else {
            return false;
        };
        view.navigate(url).is_ok() && wait_for_page(app, tab).is_ok()
    }
    report.json_keys = diagnostic.keys;
    report.identity_hook = diagnostic.hook;
    report
}

/// A page that has not finished rendering answers nothing; retry with a pause before giving up.
fn retry_probe(
    app: &AppHandle,
    account: &str,
    action: impl Fn() -> Action,
    limit: Duration,
    pending: fn(&Registry, &str) -> bool,
    acceptable: impl Fn(&Runtime) -> bool,
    attempts: u32,
) {
    for attempt in 0..attempts {
        run_probe(app, account, action(), limit, pending);
        if acceptable(&runtime(app, account)) {
            return;
        }
        if attempt + 1 < attempts {
            thread::sleep(RETRY_WAIT);
        }
    }
}

/// Ask the page which same-origin API paths it used and the key names of their answers; names only.
fn collect_diagnostic(app: &AppHandle, account: &str, tab: &str) -> ApiDiagnostic {
    if probe::diagnose(app, account, tab).is_err() {
        return ApiDiagnostic::default();
    }
    let state = app.state::<BrowserState>();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let current = state
            .api_diagnostic
            .lock()
            .map(|slot| slot.clone())
            .unwrap_or_default();
        if current.hook
            || !current.paths.is_empty()
            || !current.keys.is_empty()
            || Instant::now() >= deadline
        {
            return current;
        }
        thread::sleep(POLL);
    }
}

fn session_action(account: &str, tab: &str) -> Action {
    Action::CheckAccountSession {
        account_id: account.to_owned(),
        tab_id: tab.to_owned(),
    }
}

fn profile_action(account: &str, tab: &str) -> Action {
    Action::DetectAccountProfile {
        account_id: account.to_owned(),
        tab_id: tab.to_owned(),
    }
}

fn quota_action(account: &str, tab: &str) -> Action {
    Action::RefreshQuota {
        account_id: account.to_owned(),
        tab_id: tab.to_owned(),
    }
}

/// A rejected command keeps the recorded status; the remaining probes stay independent.
fn run_probe(
    app: &AppHandle,
    account: &str,
    action: Action,
    limit: Duration,
    pending: fn(&Registry, &str) -> bool,
) {
    wait_for_writer(app, limit);
    let _ = super::dispatch(app, action);
    wait_until(app, limit, |registry| !pending(registry, account));
}

/// A profile write runs off the WebView thread and still needs its tab; wait for the entry and the writer lock.
fn settle_profile_write(app: &AppHandle, account: &str) {
    wait_until(app, SAVE_WAIT, |registry| {
        !registry.agent_profile_pending(account)
    });
    wait_for_writer(app, SAVE_WAIT);
}

/// Dispatching while a background write holds the workspace lock would only report "busy".
fn wait_for_writer(app: &AppHandle, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        let free = app.state::<BrowserState>().operation.try_lock().is_ok();
        if free {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(POLL);
    }
}

fn open_probe_view(app: &AppHandle, account: &str) -> Result<String, AppError> {
    let id = uuid::Uuid::new_v4().to_string();
    let url = views::url(HOME)?;
    {
        let mut registry = registry::lock(app)?;
        registry.account(account)?;
        if registry.snapshot.tabs.len() >= TAB_LIMIT {
            return Err(AppError::new("tab_limit", "后台探测标签已达上限"));
        }
        // Registered before native creation so synchronous and late callbacks can validate ownership.
        registry.snapshot.tabs.push(Tab {
            id: id.clone(),
            account_id: account.to_owned(),
            opener_tab_id: None,
            purpose: PURPOSE,
            title: String::new(),
            display_url: views::display_url(&url),
            load_state: LoadState::Loading,
            can_go_back: false,
            can_go_forward: false,
        });
    }
    // Never selected and never opened: the probe view stays out of the workspace's active account.
    if let Err(error) = views::build_background(app, account, &id, url) {
        views::discard(app, account, &id);
        return Err(error);
    }
    Ok(id)
}

fn wait_for_page(app: &AppHandle, tab: &str) -> Result<(), &'static str> {
    let deadline = Instant::now() + LOAD_WAIT;
    loop {
        let state = registry::lock(app).ok().and_then(|registry| {
            registry
                .snapshot
                .tabs
                .iter()
                .find(|entry| entry.id == tab)
                .map(|entry| {
                    (
                        matches!(entry.load_state, LoadState::Ready),
                        matches!(entry.load_state, LoadState::Error),
                        entry.display_url.clone(),
                    )
                })
        });
        match state {
            Some((true, _, url)) if url == MUSE_ORIGIN => return Ok(()),
            Some((true, _, _)) => return Err("page_not_muse"),
            Some((false, true, _)) => return Err("page_error"),
            _ => {}
        }
        if Instant::now() >= deadline {
            return Err("page_not_ready");
        }
        thread::sleep(POLL);
    }
}

fn wait_until(app: &AppHandle, limit: Duration, done: impl Fn(&Registry) -> bool) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        if registry::lock(app).is_ok_and(|registry| done(&registry)) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(POLL);
    }
}

fn runtime(app: &AppHandle, account: &str) -> Runtime {
    registry::lock(app)
        .ok()
        .and_then(|registry| {
            registry
                .snapshot
                .runtimes
                .iter()
                .find(|runtime| runtime.account_id == account)
                .cloned()
        })
        .unwrap_or_else(|| blank_runtime(account))
}

fn blank_runtime(account: &str) -> Runtime {
    Runtime {
        account_id: account.to_owned(),
        lifecycle: "unopened",
        session_status: "unknown",
        session_source: None,
        probe_message: None,
        session_checked_at: None,
        workspace_status: "unknown",
        vm_state: "unknown",
        active_tab_id: None,
        protection_reasons: Vec::new(),
        quota: None,
        muse_profile: None,
        profile_status: "unknown",
        profile_message: None,
        page_health: None,
        health_message: None,
        video_cooldown: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::model::AccountQuota;

    fn runtime(
        session: &'static str,
        profile: &'static str,
        quota: Option<AccountQuota>,
    ) -> Runtime {
        Runtime {
            account_id: "6ee7080e-e0ba-4a70-bd01-df306c2d351f".into(),
            lifecycle: "unopened",
            session_status: session,
            session_source: None,
            probe_message: None,
            session_checked_at: None,
            workspace_status: "assigned",
            vm_state: "RUNNING",
            active_tab_id: None,
            protection_reasons: Vec::new(),
            quota,
            muse_profile: None,
            profile_status: profile,
            profile_message: None,
            page_health: None,
            health_message: None,
            video_cooldown: None,
        }
    }

    fn quota(state: &'static str, remaining_percent: Option<u8>) -> AccountQuota {
        AccountQuota {
            state,
            remaining_percent,
            checked_at: Some(1),
            safe_message: None,
            plan_label: None,
            used_percent: remaining_percent.map(|r| 100_u8.saturating_sub(r)),
            weekly_reset: None,
            weekly_reset_at: None,
            extra_state: None,
            extra_remaining_percent: None,
            extra_label: None,
            extra_balance: None,
            extra_total: None,
            quota_tier: None,
            stale: false,
        }
    }

    #[test]
    fn only_the_exact_flag_starts_a_background_probe() {
        assert_eq!(parse_mode(["--probe-all"]), Some(ProbeTarget::All));
        assert_eq!(
            parse_mode(["muse-multiple.exe", "--probe-all"]),
            Some(ProbeTarget::All)
        );
        assert_eq!(
            parse_mode(["--probe-account", "2"]),
            Some(ProbeTarget::Single(2))
        );
        assert_eq!(parse_mode(["--probe-account", "0"]), None);
        assert_eq!(parse_mode(["--probe-account", "abc"]), None);
        assert!(requested(["--probe-all"]));
        assert!(requested(["muse-multiple.exe", "--probe-account", "1"]));
        for lookalike in [
            "--probe-all=1",
            "probe-all",
            "--probe-all ",
            "--PROBE-ALL",
            "--probe",
        ] {
            assert!(!requested([lookalike]), "{lookalike}");
        }
    }

    #[test]
    fn only_a_confirmed_logout_stops_the_profile_and_quota_reads() {
        assert!(!continue_after_session("reauthRequired"));
        for other in ["confirmed", "unavailable", "error", "checking", "unknown"] {
            assert!(continue_after_session(other), "{other}");
        }
    }

    #[test]
    fn an_account_succeeds_only_with_a_confirmed_session_a_readable_profile_and_a_known_quota() {
        let ok = runtime("confirmed", "available", Some(quota("available", Some(42))));
        let passed = entry(1, &ok, None);
        assert!(passed.ok);
        assert_eq!(passed.failure, None);
        assert_eq!(passed.quota_remaining_percent, Some(42));
        for (session, profile, state) in [
            ("unavailable", "available", "available"),
            ("confirmed", "missing", "available"),
            ("confirmed", "unavailable", "available"),
            ("confirmed", "available", "unknown"),
            ("confirmed", "available", "checking"),
        ] {
            let report = entry(
                1,
                &runtime(session, profile, Some(quota(state, None))),
                None,
            );
            assert!(!report.ok, "{session}/{profile}/{state}");
            assert!(report.failure.is_some(), "{session}/{profile}/{state}");
        }
        // An explicit step failure wins over any status-derived reason.
        let blocked = entry(1, &ok, Some("page_not_ready"));
        assert_eq!(blocked.failure, Some("page_not_ready"));
        assert!(!blocked.ok);
    }

    #[test]
    fn the_report_counts_successes_and_never_carries_account_identity() {
        let good = runtime("confirmed", "available", Some(quota("available", Some(42))));
        let bad = runtime(
            "reauthRequired",
            "unavailable",
            Some(quota("unknown", None)),
        );
        let report = Report::from_entries(vec![entry(1, &good, None), entry(2, &bad, None)]);
        assert_eq!(report.total, 2);
        assert_eq!(report.succeeded, 1);
        assert_eq!(report.exit_code(), 1);
        assert_eq!(
            Report::from_entries(vec![entry(1, &good, None)]).exit_code(),
            0
        );
        assert_eq!(Report::from_entries(Vec::new()).exit_code(), 1);
        let json = serde_json::to_string(&report).unwrap();
        for secret in [good.account_id.as_str(), "合成账号", "data:image/png"] {
            assert!(!json.contains(secret), "{secret}");
        }
        assert!(json.contains("\"index\":1") && json.contains("\"index\":2"));
        assert!(json.contains("\"quotaRemainingPercent\":42"));
        let lines = summary(&report);
        assert!(lines.contains("#1 session=confirmed"));
        assert!(!lines.contains(good.account_id.as_str()));
    }
}
