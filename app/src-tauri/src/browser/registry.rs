use super::{logic, model::*};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const LOGIN_VERIFICATION_PENDING: &str = "原页登录待验收：电话/邮箱、验证码及可选两步验证在原页完成；外部授权使用来源账号内的新标签，保留原生窗口关系；登录与应用连接结果须分别人工验收。";

pub(super) struct BrowserState {
    pub root: PathBuf,
    // Keep environment options consistent for all tabs sharing a profile until restart.
    #[cfg(windows)]
    pub startup_proxy: ProxySettings,
    pub _instance_lock: std::fs::File,
    pub registry: Mutex<Registry>,
    // Never hold the registry mutex while entering a native API (callbacks may reenter).
    pub operation: Mutex<()>,
    pub feature_store: Mutex<()>,
    pub api_diagnostic: Mutex<ApiDiagnostic>,
    pub(super) audit: Mutex<Option<super::audit::AuditLog>>,
    pub(super) video_cooldown: Mutex<super::video_cooldown::VideoCooldownStore>,
    pub(super) proxy_relay: Mutex<Option<super::proxy_relay::RelayHandle>>,
}

struct PendingAgentProfile {
    nonce: String,
    tab: String,
    previous_name: String,
    profile: MuseProfile,
}

pub(super) struct Registry {
    pub snapshot: Snapshot,
    pub opened: HashSet<String>,
    pub bounds: Option<ContentBounds>,
    pending_popups: HashSet<String>,
    pending_session_probes: HashMap<String, (String, String)>,
    pending_profile_probes: HashMap<String, (String, String, String)>,
    pending_quota_probes: HashMap<String, (String, String, Option<AccountQuota>)>,
    pending_agent_profiles: HashMap<String, PendingAgentProfile>,
    navigation_versions: HashMap<String, u64>,
    closing: HashSet<String>,
    diagnostic_seq: u64,
    background_since: HashMap<String, u64>,
    pub shared_subscription_action_id: Option<String>,
}

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|v| v.as_millis() as u64)
        .unwrap_or_default()
}

pub(super) fn lock(app: &AppHandle) -> Result<MutexGuard<'_, Registry>, AppError> {
    let state = app
        .try_state::<BrowserState>()
        .ok_or_else(|| AppError::new("not_installed", "原生浏览模块未安装"))?;
    // State::inner has the application's lifetime, unlike the temporary State wrapper.
    state
        .inner()
        .registry
        .lock()
        .map_err(|_| AppError::new("state_unavailable", "浏览状态锁不可用，请重启应用"))
}

impl Registry {
    #[cfg(test)]
    pub fn new(accounts: Vec<Account>) -> Self {
        Self::with_settings(accounts, Settings::default())
    }

    pub fn with_settings(accounts: Vec<Account>, settings: Settings) -> Self {
        let runtimes = accounts
            .iter()
            .map(|a| Runtime {
                account_id: a.id.clone(),
                lifecycle: "unopened",
                session_status: "unknown",
                session_source: None,
                probe_message: None,
                session_checked_at: None,
                workspace_status: "unknown",
                vm_state: "unknown",
                active_tab_id: None,
                protection_reasons: Vec::new(),
                quota: a
                    .last_quota_summary
                    .as_ref()
                    .map(AccountQuota::from_summary),
                muse_profile: None,
                profile_status: "unknown",
                profile_message: None,
                page_health: None,
                health_message: None,
                video_cooldown: None,
            })
            .collect();
        let mut registry = Self {
            snapshot: Snapshot {
                revision: 1,
                accounts,
                tabs: Vec::new(),
                runtimes,
                settings,
                diagnostics: Vec::new(),
                active_account_id: None,
                gate_status: LOGIN_VERIFICATION_PENDING.into(),
            },
            opened: HashSet::new(),
            bounds: None,
            pending_popups: HashSet::new(),
            pending_session_probes: HashMap::new(),
            pending_profile_probes: HashMap::new(),
            pending_quota_probes: HashMap::new(),
            pending_agent_profiles: HashMap::new(),
            navigation_versions: HashMap::new(),
            closing: HashSet::new(),
            diagnostic_seq: 0,
            background_since: HashMap::new(),
            shared_subscription_action_id: None,
        };
        registry.diagnostic(
            None,
            "login_verification_pending",
            LOGIN_VERIFICATION_PENDING,
        );
        registry.diagnostic(
            None,
            "history_state_unknown",
            "历史导航请求可提交，但引擎没有可靠历史状态回调；按钮不代表前进或后退一定可用",
        );
        registry
    }

    pub fn account(&self, id: &str) -> Result<usize, AppError> {
        if !logic::canonical_id(id) {
            return Err(AppError::new("invalid_account_id", "账号 ID 非法"));
        }
        self.snapshot
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or_else(|| AppError::new("account_not_found", "账号不存在"))
    }

    pub fn tab(&self, account: &str, tab: &str) -> Result<usize, AppError> {
        let index = self.owned_tab(account, tab)?;
        if self.closing.contains(tab) {
            return Err(AppError::new("tab_closing", "标签正在关闭"));
        }
        Ok(index)
    }

    fn runtime_mut(&mut self, account: &str) -> Result<&mut Runtime, AppError> {
        self.snapshot
            .runtimes
            .iter_mut()
            .find(|runtime| runtime.account_id == account)
            .ok_or_else(|| AppError::new("account_not_found", "账号不存在"))
    }

    // Session, profile and quota probes are independent: each kind only blocks itself.
    pub(super) fn session_probing(&self, account: &str) -> bool {
        self.pending_session_probes
            .values()
            .any(|owner| owner.0 == account)
    }

    pub(super) fn profile_probing(&self, account: &str) -> bool {
        self.pending_profile_probes
            .values()
            .any(|owner| owner.0 == account)
    }

    pub(super) fn quota_probing(&self, account: &str) -> bool {
        self.pending_quota_probes
            .values()
            .any(|owner| owner.0 == account)
    }
    /// The profile is written off the WebView thread; its tab must stay open until that settles.
    pub(super) fn agent_profile_pending(&self, account: &str) -> bool {
        self.pending_agent_profiles.contains_key(account)
    }

    pub fn begin_session_probe(
        &mut self,
        account: &str,
        tab: &str,
        nonce: &str,
    ) -> Result<(), AppError> {
        self.tab(account, tab)?;
        if !logic::canonical_id(nonce) || self.session_probing(account) {
            return Err(AppError::new(
                "session_probe_busy",
                "此账号已有会话检查进行中",
            ));
        }
        let runtime = self.runtime_mut(account)?;
        runtime.session_status = "checking";
        runtime.probe_message = None;
        runtime.session_source = None;
        runtime.session_checked_at = None;
        runtime.workspace_status = "unknown";
        runtime.vm_state = "unknown";
        self.pending_session_probes
            .insert(nonce.to_owned(), (account.to_owned(), tab.to_owned()));
        self.changed();
        Ok(())
    }

    pub fn complete_session_probe(
        &mut self,
        account: &str,
        tab: &str,
        result: logic::SessionProbeResult,
    ) -> bool {
        let Some((owner_account, owner_tab)) =
            self.pending_session_probes.get(&result.nonce).cloned()
        else {
            return false;
        };
        if owner_account != account || owner_tab != tab || self.tab(account, tab).is_err() {
            return false;
        }
        self.pending_session_probes.remove(&result.nonce);
        if result.session_status == "reauthRequired" {
            self.pending_quota_probes
                .retain(|_, owner| owner.0 != account);
        }
        if let Ok(runtime) = self.runtime_mut(account) {
            runtime.session_status = result.session_status;
            runtime.session_source = Some("Muse /api/session（参考项目接口，非官方文档）");
            runtime.session_checked_at = Some(now());
            runtime.workspace_status = result.workspace_status;
            runtime.vm_state = result.vm_state;
            runtime.probe_message = result.probe_message;
            runtime.page_health = result.page_health;
            runtime.health_message = result.health_message;
            // Only a confirmed logout invalidates a known quota reading; every other outcome leaves quota and profile untouched.
            if result.session_status == "reauthRequired" {
                runtime.quota = Some(super::quota::unknown("reauth"));
            }
            if let Ok(tab_index) = self.tab(account, tab) {
                match result.session_status {
                    "confirmed" => {
                        self.snapshot.tabs[tab_index].load_stage = Some("ready");
                        self.snapshot.tabs[tab_index].load_error_code = None;
                    }
                    "reauthRequired" => {
                        self.snapshot.tabs[tab_index].load_stage = Some("error");
                        self.snapshot.tabs[tab_index].load_error_code = Some("session_reauth");
                    }
                    _ => {}
                }
            }
            self.changed();
            true
        } else {
            false
        }
    }

    pub fn fail_session_probe(
        &mut self,
        account: &str,
        tab: &str,
        nonce: &str,
        code: &str,
    ) -> bool {
        if self
            .pending_session_probes
            .get(nonce)
            .is_none_or(|owner| owner.0 != account || owner.1 != tab)
        {
            return false;
        }
        self.pending_session_probes.remove(nonce);
        if let Ok(runtime) = self.runtime_mut(account) {
            runtime.session_status = "error";
            runtime.probe_message = Some(if code == "timeout" {
                "探测超时或回执未通过校验；请确认原页就绪后重试。"
            } else {
                "探测执行或页面导航失败；不据此认定账号已退出。"
            });
            runtime.session_source = Some("Muse /api/session（参考项目接口，非官方文档）");
            runtime.session_checked_at = Some(now());
            runtime.workspace_status = "unknown";
            runtime.vm_state = "unknown";
            self.changed();
            true
        } else {
            false
        }
    }

    pub fn begin_profile_probe(
        &mut self,
        account: &str,
        tab: &str,
        nonce: &str,
    ) -> Result<(), AppError> {
        self.tab(account, tab)?;
        if !logic::canonical_id(nonce) || self.profile_probing(account) {
            return Err(AppError::new(
                "profile_probe_busy",
                "此账号已有资料读取进行中",
            ));
        }
        let previous_name = self.snapshot.accounts[self.account(account)?].name.clone();
        let runtime = self.runtime_mut(account)?;
        runtime.profile_status = "checking";
        runtime.profile_message = None;
        self.pending_profile_probes.insert(
            nonce.to_owned(),
            (account.to_owned(), tab.to_owned(), previous_name),
        );
        self.changed();
        Ok(())
    }

    pub fn complete_profile_probe(
        &mut self,
        account: &str,
        tab: &str,
        result: logic::ProfileProbeResult,
    ) -> bool {
        let Some((owner_account, owner_tab, previous_name)) =
            self.pending_profile_probes.get(&result.nonce).cloned()
        else {
            return false;
        };
        if owner_account != account || owner_tab != tab || self.tab(account, tab).is_err() {
            return false;
        }
        self.pending_profile_probes.remove(&result.nonce);
        if result.agent_profile
            && let Some(profile) = &result.profile
        {
            self.pending_agent_profiles.insert(
                account.into(),
                PendingAgentProfile {
                    nonce: result.nonce,
                    tab: tab.into(),
                    previous_name,
                    profile: profile.clone(),
                },
            );
        }
        if let Ok(runtime) = self.runtime_mut(account) {
            // A missing or unreadable result never clears what was already known for this account.
            if result.profile.is_some() {
                runtime.muse_profile = result.profile;
            }
            runtime.profile_status = result.status;
            runtime.profile_message = result.profile_message;
            self.changed();
            true
        } else {
            false
        }
    }

    pub fn fail_profile_probe(
        &mut self,
        account: &str,
        tab: &str,
        nonce: &str,
        code: &str,
    ) -> bool {
        if self
            .pending_profile_probes
            .get(nonce)
            .is_none_or(|owner| owner.0 != account || owner.1 != tab)
        {
            return false;
        }
        self.pending_profile_probes.remove(nonce);
        if let Ok(runtime) = self.runtime_mut(account) {
            runtime.profile_status = "unavailable";
            runtime.profile_message = Some(if code == "timeout" {
                "未在规定时间内读到智能体资料；原资料未更改。"
            } else {
                "资料读取未能执行；原资料未更改。"
            });
            self.changed();
            true
        } else {
            false
        }
    }

    pub(super) fn navigation_version(&self, tab: &str) -> u64 {
        self.navigation_versions.get(tab).copied().unwrap_or(0)
    }

    pub(super) fn navigated(&mut self, tab: &str) {
        let version = self.navigation_versions.entry(tab.into()).or_default();
        *version = version.saturating_add(1);
    }

    pub fn cancel_probes(&mut self, account: &str, tab: &str) {
        if self
            .pending_agent_profiles
            .get(account)
            .is_some_and(|pending| pending.tab == tab)
        {
            self.pending_agent_profiles.remove(account);
        }
        if let Some(nonce) = self
            .pending_session_probes
            .iter()
            .find(|(_, owner)| owner.0 == account && owner.1 == tab)
            .map(|(nonce, _)| nonce.clone())
        {
            self.fail_session_probe(account, tab, &nonce, "network");
        }
        if let Some(nonce) = self
            .pending_profile_probes
            .iter()
            .find(|(_, owner)| owner.0 == account && owner.1 == tab)
            .map(|(nonce, _)| nonce.clone())
        {
            self.fail_profile_probe(account, tab, &nonce, "network");
        }
        if let Some(nonce) = self
            .pending_quota_probes
            .iter()
            .find(|(_, owner)| owner.0 == account && owner.1 == tab)
            .map(|(nonce, _)| nonce.clone())
        {
            self.fail_quota_probe(account, tab, &nonce, "network");
        }
    }

    pub fn begin_quota_probe(
        &mut self,
        account: &str,
        tab: &str,
        nonce: &str,
    ) -> Result<(), AppError> {
        self.tab(account, tab)?;
        if !logic::canonical_id(nonce) || self.quota_probing(account) {
            return Err(AppError::new(
                "quota_probe_busy",
                "此账号已有额度刷新正在进行",
            ));
        }
        let runtime = self.runtime_mut(account)?;
        let previous = runtime.quota.take();
        runtime.quota = Some(super::quota::checking());
        self.pending_quota_probes.insert(
            nonce.to_owned(),
            (account.to_owned(), tab.to_owned(), previous),
        );
        self.changed();
        Ok(())
    }

    pub fn complete_quota_probe(
        &mut self,
        account: &str,
        tab: &str,
        result: super::quota::QuotaProbeResult,
    ) -> bool {
        let Some((owner_account, owner_tab, previous)) =
            self.pending_quota_probes.get(&result.nonce).cloned()
        else {
            return false;
        };
        if owner_account != account || owner_tab != tab || self.tab(account, tab).is_err() {
            return false;
        }
        self.pending_quota_probes.remove(&result.nonce);
        if let Some(action_id) = result.discovered_action_id.as_ref() {
            self.shared_subscription_action_id = Some(action_id.clone());
        }
        let next = AccountQuota {
            state: result.state,
            remaining_percent: result.remaining_percent,
            checked_at: Some(now()),
            safe_message: result.safe_message,
            plan_label: result.plan_label,
            used_percent: result.used_percent,
            weekly_reset: result.weekly_reset,
            weekly_reset_at: None,
            extra_state: result.extra_state,
            extra_remaining_percent: result.extra_remaining_percent,
            extra_label: result.extra_label,
            extra_balance: result.extra_balance,
            extra_total: result.extra_total,
            quota_tier: result.quota_tier,
            extra_stale: false,
            stale: false,
        };
        let mut summary_to_store = None;
        if let Ok(runtime) = self.runtime_mut(account) {
            let settled = Self::settle_quota(previous, next);
            if !settled.stale && matches!(settled.state, "available" | "unlimited" | "depleted") {
                summary_to_store = Some(settled.to_summary());
            }
            runtime.quota = Some(settled);
            if let Some(summary) = summary_to_store
                && let Ok(index) = self.account(account)
            {
                self.snapshot.accounts[index].last_quota_summary = Some(summary);
            }
            self.changed();
            true
        } else {
            false
        }
    }

    pub fn fail_quota_probe(
        &mut self,
        account: &str,
        tab: &str,
        nonce: &str,
        message: &str,
    ) -> bool {
        let Some((owner_account, owner_tab, previous)) =
            self.pending_quota_probes.get(nonce).cloned()
        else {
            return false;
        };
        if owner_account != account || owner_tab != tab {
            return false;
        }
        self.pending_quota_probes.remove(nonce);
        if let Ok(runtime) = self.runtime_mut(account) {
            runtime.quota = Some(Self::settle_quota(previous, super::quota::unknown(message)));
            self.changed();
            true
        } else {
            false
        }
    }

    // A failed refresh never overwrites a known reading; a partial weekly refresh keeps prior extra tokens marked stale.
    // Older checked_at timestamps or degraded empty available readings never overwrite newer valid readings.
    fn settle_quota(previous: Option<AccountQuota>, mut next: AccountQuota) -> AccountQuota {
        match previous {
            Some(known)
                if next.state == "unknown" && !matches!(known.state, "unknown" | "checking") =>
            {
                AccountQuota {
                    safe_message: next.safe_message,
                    ..known
                }
            }
            Some(known)
                if matches!(known.state, "available" | "unlimited" | "depleted")
                    && matches!(next.state, "available" | "unlimited" | "depleted")
                    && known
                        .checked_at
                        .zip(next.checked_at)
                        .is_some_and(|(prev_ts, next_ts)| next_ts < prev_ts) =>
            {
                AccountQuota {
                    stale: true,
                    ..known
                }
            }
            Some(known)
                if known.remaining_percent.is_some()
                    && next.state == "available"
                    && next.remaining_percent.is_none() =>
            {
                next.remaining_percent = known.remaining_percent;
                next.used_percent = known.used_percent;
                next.stale = true;
                next
            }
            Some(known)
                if matches!(next.state, "available" | "depleted")
                    && next.extra_label.is_none()
                    && next.extra_balance.is_none()
                    && next.extra_state.is_none()
                    && known.extra_state != Some("depleted")
                    && (known.extra_label.is_some() || known.extra_balance.is_some()) =>
            {
                next.extra_state = known.extra_state;
                next.extra_remaining_percent = known.extra_remaining_percent;
                next.extra_label = known.extra_label;
                next.extra_balance = known.extra_balance;
                next.extra_total = known.extra_total;
                next.extra_stale = true;
                next.quota_tier = Some(super::quota::compute_tier(
                    next.state,
                    next.remaining_percent,
                    next.extra_state,
                    next.extra_remaining_percent,
                    next.extra_balance,
                ));
                next
            }
            _ => next,
        }
    }

    fn owned_tab(&self, account: &str, tab: &str) -> Result<usize, AppError> {
        self.account(account)?;
        self.snapshot
            .tabs
            .iter()
            .position(|t| t.id == tab && logic::owned_tab(account, &t.account_id, tab))
            .ok_or_else(|| AppError::new("tab_not_found", "标签不存在或不属于此账号"))
    }

    pub fn set_keep_awake(&mut self, account: &str, enabled: bool) -> Result<(), AppError> {
        self.account(account)?;
        let runtime = self
            .snapshot
            .runtimes
            .iter_mut()
            .find(|r| r.account_id == account)
            .ok_or_else(|| AppError::new("account_not_found", "账号不存在"))?;
        runtime
            .protection_reasons
            .retain(|reason| reason != "manual");
        if enabled {
            runtime.protection_reasons.push("manual".into());
        }
        self.changed();
        Ok(())
    }

    pub fn set_hibernated(
        &mut self,
        account: &str,
        hibernated: bool,
    ) -> Result<Vec<Account>, AppError> {
        let index = self.account(account)?;
        self.snapshot.accounts[index].hibernated = hibernated;
        if hibernated {
            self.opened.remove(account);
            self.background_since.remove(account);
            if self.snapshot.active_account_id.as_deref() == Some(account) {
                self.snapshot.active_account_id = None;
            }
            if let Ok(runtime) = self.runtime_mut(account) {
                runtime.lifecycle = "sleeping";
                runtime.active_tab_id = None;
                runtime.protection_reasons.clear();
            }
        }
        self.changed();
        Ok(self.snapshot.accounts.clone())
    }

    pub fn hydrate_video_cooldowns(&mut self, store: &super::video_cooldown::VideoCooldownStore) {
        let now = now();
        for runtime in &mut self.snapshot.runtimes {
            runtime.video_cooldown = Some(store.view(&runtime.account_id, now));
        }
    }

    pub fn set_video_cooldown_view(&mut self, account: &str, view: VideoCooldown) {
        if let Ok(runtime) = self.runtime_mut(account) {
            runtime.video_cooldown = Some(view);
            self.changed();
        }
    }

    pub fn can_auto_sleep(&self, account: &str, now: u64) -> bool {
        if self.account(account).is_err() {
            return false;
        }
        let Some(runtime) = self
            .snapshot
            .runtimes
            .iter()
            .find(|runtime| runtime.account_id == account)
        else {
            return false;
        };
        let minutes = self.snapshot.settings.auto_sleep_minutes;
        runtime.lifecycle == "background"
            && self.snapshot.active_account_id.as_deref() != Some(account)
            && minutes > 0
            && runtime.protection_reasons.is_empty()
            && self
                .background_since
                .get(account)
                .is_some_and(|started| now.saturating_sub(*started) >= u64::from(minutes) * 60_000)
            && self
                .snapshot
                .tabs
                .iter()
                .all(|tab| tab.account_id != account)
    }

    pub fn mark_sleeping(&mut self, account: &str) -> bool {
        if self.account(account).is_err()
            || self.snapshot.active_account_id.as_deref() == Some(account)
            || self
                .snapshot
                .tabs
                .iter()
                .any(|tab| tab.account_id == account)
        {
            return false;
        }
        self.opened.remove(account);
        self.background_since.remove(account);
        if let Some(runtime) = self
            .snapshot
            .runtimes
            .iter_mut()
            .find(|runtime| runtime.account_id == account)
        {
            runtime.lifecycle = "sleeping";
            runtime.active_tab_id = None;
            runtime.protection_reasons.clear();
        }
        self.changed();
        true
    }

    pub fn select(&mut self, account: &str, tab: Option<String>) {
        if self.account(account).is_err()
            || tab
                .as_deref()
                .is_some_and(|id| self.tab(account, id).is_err())
        {
            return;
        }
        let now = now();
        if let Some(previous) = self.snapshot.active_account_id.clone()
            && previous != account
            && self.opened.contains(&previous)
        {
            self.background_since.insert(previous, now);
        }
        self.background_since.remove(account);
        self.snapshot.active_account_id = Some(account.into());
        let group_accounts: std::collections::HashSet<String> = self
            .snapshot
            .tabs
            .iter()
            .filter(|t| t.purpose == "group")
            .map(|t| t.account_id.clone())
            .collect();
        for runtime in &mut self.snapshot.runtimes {
            if runtime.account_id == account {
                runtime.active_tab_id = tab.clone();
            }
            runtime.lifecycle = if !self.opened.contains(&runtime.account_id) {
                if group_accounts.contains(&runtime.account_id) {
                    "background"
                } else {
                    "unopened"
                }
            } else if runtime.account_id == account {
                "active"
            } else {
                "background"
            };
        }
    }

    pub fn forget_tab(&mut self, account: &str, tab: &str) -> bool {
        let Ok(index) = self.owned_tab(account, tab) else {
            return false;
        };
        let removed = self.snapshot.tabs.remove(index);
        self.pending_popups.remove(tab);
        self.cancel_probes(account, tab);
        self.navigation_versions.remove(tab);
        self.closing.remove(tab);
        let replacement = removed
            .opener_tab_id
            .filter(|opener| {
                self.tab(account, opener).is_ok() && !self.pending_popups.contains(opener)
            })
            .or_else(|| {
                self.snapshot
                    .tabs
                    .iter()
                    .rev()
                    .find(|t| {
                        t.account_id == account
                            && !self.closing.contains(&t.id)
                            && !self.pending_popups.contains(&t.id)
                    })
                    .map(|t| t.id.clone())
            });
        if let Some(runtime) = self
            .snapshot
            .runtimes
            .iter_mut()
            .find(|r| r.account_id == account)
            && runtime.active_tab_id.as_deref() == Some(tab)
        {
            runtime.active_tab_id = replacement;
        }
        // `opened` deliberately remains set even when the last tab closes.
        true
    }

    pub fn forget_account(&mut self, account: &str) -> Result<(), AppError> {
        let index = self.account(account)?;
        if self
            .snapshot
            .tabs
            .iter()
            .any(|tab| tab.account_id == account)
        {
            return Err(AppError::new(
                "account_has_tabs",
                "账号仍有网页标签，未删除资料",
            ));
        }
        self.pending_session_probes
            .retain(|_, owner| owner.0 != account);
        self.pending_profile_probes
            .retain(|_, owner| owner.0 != account);
        self.pending_quota_probes
            .retain(|_, owner| owner.0 != account);
        self.pending_agent_profiles.remove(account);
        self.snapshot.accounts.remove(index);
        self.snapshot
            .runtimes
            .retain(|runtime| runtime.account_id != account);
        self.opened.remove(account);
        self.background_since.remove(account);
        self.snapshot
            .diagnostics
            .retain(|diagnostic| diagnostic.account_id.as_deref() != Some(account));
        if self.snapshot.active_account_id.as_deref() == Some(account) {
            self.snapshot.active_account_id = None;
            let group_accounts: std::collections::HashSet<String> = self
                .snapshot
                .tabs
                .iter()
                .filter(|t| t.purpose == "group")
                .map(|t| t.account_id.clone())
                .collect();
            for runtime in &mut self.snapshot.runtimes {
                runtime.lifecycle = if self.opened.contains(&runtime.account_id)
                    || group_accounts.contains(&runtime.account_id)
                {
                    "background"
                } else {
                    "unopened"
                };
            }
        }
        self.changed();
        Ok(())
    }

    pub fn begin_close(&mut self, account: &str, tab: &str) -> Result<bool, AppError> {
        self.owned_tab(account, tab)?;
        // A failed discard remains unauthorized, but explicit close may retry cleanup.
        Ok(self.closing.insert(tab.into()))
    }

    pub fn cancel_close(&mut self, account: &str, tab: &str) {
        if self.owned_tab(account, tab).is_ok() {
            self.closing.remove(tab);
        }
    }

    pub fn register_popup(
        &mut self,
        account: &str,
        opener: &str,
        id: &str,
        display_url: String,
    ) -> Result<(), AppError> {
        self.tab(account, opener)?;
        if !logic::canonical_id(id) || self.snapshot.tabs.iter().any(|t| t.id == id) {
            return Err(AppError::new("invalid_tab_id", "标签 ID 非法或已存在"));
        }
        if self.snapshot.tabs.len() >= 100 {
            return Err(AppError::new("tab_limit", "M0 同时打开标签上限为 100"));
        }
        let group_id = self
            .snapshot
            .tabs
            .iter()
            .find(|t| t.account_id == account && t.id == opener)
            .and_then(|t| t.group_id.clone());
        self.snapshot.tabs.push(Tab {
            id: id.into(),
            account_id: account.into(),
            opener_tab_id: Some(opener.into()),
            purpose: "normal",
            group_id,
            title: String::new(),
            display_url,
            load_state: LoadState::Loading,
            load_started_at: Some(now()),
            load_stage: Some("page"),
            load_error_code: None,
            can_go_back: false,
            can_go_forward: false,
        });
        self.pending_popups.insert(id.into());
        self.changed();
        Ok(())
    }

    pub fn complete_popup(&mut self, account: &str, tab: &str) -> bool {
        let Ok(index) = self.tab(account, tab) else {
            return false;
        };
        if !self.pending_popups.remove(tab) {
            return false;
        }
        let opener = self.snapshot.tabs[index].opener_tab_id.clone();
        let is_group_popup = self.snapshot.tabs[index].group_id.is_some();
        // Never select the global account, or overwrite a newer tab selection.
        // Group popups stay routed inside their owning group column without altering single-view active tab.
        if !is_group_popup
            && let Some(runtime) = self
                .snapshot
                .runtimes
                .iter_mut()
                .find(|r| r.account_id == account)
            && (runtime.active_tab_id == opener || runtime.active_tab_id.is_none())
        {
            runtime.active_tab_id = Some(tab.into());
        }
        self.changed();
        true
    }

    pub(super) fn register_group_tab(
        &mut self,
        account: &str,
        id: &str,
        group_id: &str,
        display_url: String,
    ) -> Result<(), AppError> {
        self.account(account)?;
        if !logic::canonical_id(id)
            || !logic::canonical_id(group_id)
            || self.snapshot.tabs.iter().any(|t| t.id == id)
        {
            return Err(AppError::new("invalid_tab_id", "群聊标签 ID 非法或已存在"));
        }
        if self.snapshot.tabs.len() >= 100 {
            return Err(AppError::new("tab_limit", "M0 同时打开标签上限为 100"));
        }
        self.snapshot.tabs.push(Tab {
            id: id.into(),
            account_id: account.into(),
            opener_tab_id: None,
            purpose: "group",
            group_id: Some(group_id.into()),
            title: String::new(),
            display_url,
            load_state: LoadState::Loading,
            load_started_at: Some(now()),
            load_stage: Some("page"),
            load_error_code: None,
            can_go_back: false,
            can_go_forward: false,
        });
        if let Ok(runtime) = self.runtime_mut(account)
            && matches!(runtime.lifecycle, "unopened" | "sleeping")
        {
            runtime.lifecycle = "background";
        }
        // Keep single-view `opened` untouched so opening the account in "对话" still creates its main tab.
        self.changed();
        Ok(())
    }

    pub(super) fn group_tab_id(&self, group_id: &str, account: &str) -> Option<String> {
        self.snapshot
            .tabs
            .iter()
            .find(|t| {
                t.account_id == account
                    && t.purpose == "group"
                    && t.group_id.as_deref() == Some(group_id)
                    && !self.closing.contains(&t.id)
            })
            .map(|t| t.id.clone())
    }

    pub(super) fn active_popup_for_opener(&self, opener: &str) -> Option<String> {
        let mut current = opener.to_owned();
        let mut last_popup: Option<String> = None;
        let mut visited = std::collections::HashSet::new();
        visited.insert(current.clone());
        for _ in 0..8 {
            let next = self
                .snapshot
                .tabs
                .iter()
                .rev()
                .find(|t| {
                    t.opener_tab_id.as_deref() == Some(current.as_str())
                        && !self.closing.contains(&t.id)
                        && !self.pending_popups.contains(&t.id)
                        && !visited.contains(&t.id)
                })
                .map(|t| t.id.clone());
            let Some(popup_id) = next else {
                break;
            };
            visited.insert(popup_id.clone());
            current = popup_id.clone();
            last_popup = Some(popup_id);
        }
        last_popup
    }

    #[cfg(test)]
    pub fn record_new_window_blocked(&mut self, account: &str, tab: &str) -> bool {
        self.record_new_window_blocked_with_detail(account, tab, None)
    }

    pub fn record_new_window_blocked_with_detail(
        &mut self,
        account: &str,
        tab: &str,
        detail: Option<&str>,
    ) -> bool {
        // Attribute only to the live source, never to whichever account is active now.
        if self.tab(account, tab).is_err() {
            return false;
        }
        let message = match detail {
            Some("scheme_denied") => {
                "本次新窗口请求受限：协议不在允许范围（仅支持 http/https/about:blank），未打开替代窗口。"
            }
            Some("credentials_denied") => {
                "本次新窗口请求受限：拒绝含账号密码凭据的 URL，未打开替代窗口。"
            }
            Some("opener_missing") => {
                "本次新窗口请求受限：来源标签已关闭或不可用，未打开替代窗口。"
            }
            _ => {
                "本次新窗口请求受限：未建立安全的来源标签，未打开替代窗口；原页登录独立，登录与应用连接结果须分别验收。"
            }
        };
        self.diagnostic(Some(account), "new_window_blocked", message);
        self.changed();
        true
    }

    pub fn changed(&mut self) {
        self.snapshot.revision += 1;
    }

    pub fn diagnostic(&mut self, account: Option<&str>, code: &'static str, message: &'static str) {
        self.diagnostic_seq += 1;
        self.snapshot.diagnostics.push(Diagnostic {
            id: self.diagnostic_seq,
            timestamp: now(),
            level: "warn",
            account_id: account.map(str::to_owned),
            code,
            safe_message: message,
        });
        if self.snapshot.diagnostics.len() > 100 {
            self.snapshot.diagnostics.remove(0);
        }
    }
}

impl BrowserState {
    // Off the WebView thread. All workspace account writers take operation before registry.
    pub(super) fn save_agent_profile(&self, account: &str, nonce: &str) -> Result<(), AppError> {
        let _writer = self.operation.lock().map_err(|_| super::busy())?;
        let lock = || self.registry.lock().map_err(|_| super::busy());
        let (accounts, index) = {
            let mut r = lock()?;
            if !r
                .pending_agent_profiles
                .get(account)
                .is_some_and(|p| p.nonce == nonce)
            {
                return Ok(());
            }
            let Some(pending) = r.pending_agent_profiles.remove(account) else {
                return Ok(());
            };
            if r.tab(account, &pending.tab).is_err() {
                return Ok(());
            }
            let index = r.account(account)?;
            let current = &r.snapshot.accounts[index];
            let name = pending
                .profile
                .display_name
                .filter(|name| current.name == pending.previous_name && name != &current.name);
            let avatar = pending
                .profile
                .avatar_data_url
                .filter(|url| current.avatar_data_url.as_ref() != Some(url));
            if name.is_none() && avatar.is_none() {
                return Ok(());
            }
            let mut accounts = r.snapshot.accounts.clone();
            let entry = &mut accounts[index];
            if let Some(name) = name {
                if entry.account_identifier.is_none() {
                    entry.account_identifier = logic::initial_account_identifier(&entry.name);
                }
                entry.name = name;
            }
            if let Some(avatar) = avatar {
                entry.avatar_data_url = Some(avatar);
            }
            (accounts, index)
        };
        super::storage::save(&self.root, &accounts)?;
        let mut r = lock()?;
        let target = r.account(account)?;
        let saved = &accounts[index];
        let entry = &mut r.snapshot.accounts[target];
        entry.name.clone_from(&saved.name);
        entry
            .account_identifier
            .clone_from(&saved.account_identifier);
        entry.avatar_data_url.clone_from(&saved.avatar_data_url);
        r.changed();
        Ok(())
    }

    pub(super) fn persist_accounts_quota_summary(&self, account: &str) -> Result<(), AppError> {
        let _writer = self.operation.lock().map_err(|_| super::busy())?;
        let accounts = {
            let r = self.registry.lock().map_err(|_| super::busy())?;
            if r.account(account).is_err() {
                return Ok(());
            }
            r.snapshot.accounts.clone()
        };
        super::storage::save(&self.root, &accounts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const A: &str = "6ee7080e-e0ba-4a70-bd01-df306c2d351f";
    const T: &str = "194b5aa2-c1f4-45c3-9e00-ab0637999e4e";
    const B: &str = "95466371-b57c-4df9-81ca-f59065276a0b";
    const U: &str = "f7e5b760-6ace-4235-b80c-d066dc2d4d95";

    fn two_accounts_with_tabs() -> Registry {
        let mut r = Registry::new(
            [A, B]
                .into_iter()
                .map(|id| Account {
                    id: id.into(),
                    name: "合成账号".into(),
                    note: String::new(),
                    account_identifier: None,
                    avatar_data_url: None,
                    last_used_at: 0,
                    tags: Vec::new(),
                    group_name: None,
                    pinned: false,
                    sort_order: 0,
                    hibernated: false,
                    last_quota_summary: None,
                })
                .collect(),
        );
        for (account, tab) in [(A, T), (B, U)] {
            r.opened.insert(account.into());
            r.snapshot.tabs.push(Tab {
                id: tab.into(),
                account_id: account.into(),
                opener_tab_id: None,
                purpose: "normal",
                group_id: None,
                title: String::new(),
                display_url: "about:blank".into(),
                load_state: LoadState::Loading,
                load_started_at: Some(now()),
                load_stage: Some("page"),
                load_error_code: None,
                can_go_back: false,
                can_go_forward: false,
            });
            r.select(account, Some(tab.into()));
        }
        r
    }

    fn profile_state() -> BrowserState {
        let root = std::env::temp_dir().join(format!("muse-agent-{}", uuid::Uuid::new_v4()));
        let mut r = two_accounts_with_tabs();
        r.snapshot.accounts[0].name = "old@example.test".into();
        BrowserState {
            _instance_lock: super::super::storage::acquire_instance_lock(&root).unwrap(),
            root,
            #[cfg(windows)]
            startup_proxy: ProxySettings::default(),
            registry: Mutex::new(r),
            operation: Mutex::new(()),
            feature_store: Mutex::new(()),
            api_diagnostic: Mutex::new(ApiDiagnostic::default()),
            audit: Mutex::new(None),
            video_cooldown: Mutex::new(super::super::video_cooldown::VideoCooldownStore::default()),
            proxy_relay: Mutex::new(None),
        }
    }

    const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

    fn session_receipt(nonce: &str, auth: &str, detail: &str) -> logic::SessionProbeResult {
        logic::parse_session_probe_url(&format!(
            "muse-status://result/{nonce}?auth={auth}&workspace=unknown&vm=unknown&detail={detail}"
        ))
        .unwrap()
    }

    fn profile_receipt(
        nonce: &str,
        detail: &str,
        name: &str,
        avatar: &str,
    ) -> logic::ProfileProbeResult {
        let mut url = tauri::Url::parse(&format!("muse-profile://result/{nonce}")).unwrap();
        url.query_pairs_mut().extend_pairs([
            ("detail", detail),
            ("name", ""),
            ("avatar", ""),
            ("agentName", name),
            ("agentAvatar", avatar),
        ]);
        logic::parse_profile_probe_url(url.as_str()).unwrap()
    }

    fn site_receipt(nonce: &str, name: &str) -> logic::ProfileProbeResult {
        let mut url = tauri::Url::parse(&format!("muse-profile://result/{nonce}")).unwrap();
        url.query_pairs_mut().extend_pairs([
            ("detail", "site-only"),
            ("name", name),
            ("avatar", ""),
            ("agentName", ""),
            ("agentAvatar", ""),
        ]);
        logic::parse_profile_probe_url(url.as_str()).unwrap()
    }

    fn known_quota() -> AccountQuota {
        AccountQuota {
            state: "available",
            remaining_percent: Some(37),
            checked_at: Some(now()),
            safe_message: None,
            plan_label: None,
            used_percent: Some(63),
            weekly_reset: None,
            weekly_reset_at: None,
            extra_state: None,
            extra_remaining_percent: None,
            extra_label: None,
            extra_balance: None,
            extra_total: None,
            quota_tier: Some("normal"),
            extra_stale: false,
            stale: false,
        }
    }

    fn failed_quota(nonce: &str) -> crate::browser::quota::QuotaProbeResult {
        crate::browser::quota::QuotaProbeResult {
            nonce: nonce.into(),
            state: "unknown",
            remaining_percent: None,
            used_percent: None,
            safe_message: Some("额度查询超时；不会据此判断账号已退出".into()),
            plan_label: None,
            weekly_reset: None,
            extra_state: None,
            extra_remaining_percent: None,
            extra_label: None,
            extra_balance: None,
            extra_total: None,
            quota_tier: Some("unknown"),
            discovered_action_id: None,
        }
    }

    fn runtime<'a>(registry: &'a Registry, account: &str) -> &'a Runtime {
        registry
            .snapshot
            .runtimes
            .iter()
            .find(|runtime| runtime.account_id == account)
            .unwrap()
    }

    #[test]
    fn confirmed_agent_fields_merge_independently_and_reload_without_reauthenticating() {
        let state = profile_state();
        {
            let mut r = state.registry.lock().unwrap();
            r.begin_profile_probe(A, T, T).unwrap();
            assert!(!r.complete_profile_probe(
                B,
                T,
                profile_receipt(T, "complete", "Wrong account", PNG)
            ));
            r.cancel_probes(A, T);
            r.begin_profile_probe(A, T, U).unwrap();
            assert!(!r.complete_profile_probe(
                B,
                U,
                profile_receipt(U, "complete", "Wrong owner", PNG)
            ));
            assert!(r.complete_profile_probe(
                A,
                T,
                profile_receipt(
                    U,
                    "complete",
                    "  Agent One  ",
                    "https://example.test/avatar"
                )
            ));
            r.snapshot.accounts[0].note = "edited after receipt".into();
            r.snapshot.accounts[1].name = "Other account".into();
        }
        state.save_agent_profile(A, B).unwrap();
        assert!(!state.root.join("accounts.json").exists());
        state.save_agent_profile(A, U).unwrap();
        {
            let mut r = state.registry.lock().unwrap();
            assert_eq!(r.snapshot.accounts[0].name, "Agent One");
            assert!(r.snapshot.accounts[0].avatar_data_url.is_none());
            r.begin_profile_probe(A, T, B).unwrap();
            assert!(r.complete_profile_probe(
                A,
                T,
                profile_receipt(B, "profile-partial", " ", PNG)
            ));
        }
        state.save_agent_profile(A, B).unwrap();
        let cold = Registry::new(super::super::storage::load(&state.root).unwrap());
        let saved = &cold.snapshot.accounts[0];
        assert_eq!(saved.name, "Agent One");
        assert_eq!(saved.note, "edited after receipt");
        assert_eq!(
            saved.account_identifier.as_deref(),
            Some("old@example.test")
        );
        assert_eq!(saved.avatar_data_url.as_deref(), Some(PNG));
        assert_eq!(cold.snapshot.accounts[1].name, "Other account");
        assert_eq!(cold.snapshot.runtimes[0].session_status, "unknown");
        assert_eq!(cold.snapshot.runtimes[0].profile_status, "unknown");
        let root = state.root.clone();
        drop(state);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn manual_rename_during_probe_keeps_manual_account_fields_and_updates_avatar() {
        let state = profile_state();
        {
            let mut r = state.registry.lock().unwrap();
            r.begin_profile_probe(A, T, U).unwrap();
            let account = &mut r.snapshot.accounts[0];
            account.name = "手工名称".into();
            account.note = "探测中保存的备注".into();
            account.account_identifier = Some("manual@example.test".into());
            super::super::storage::save(&state.root, &r.snapshot.accounts).unwrap();
            assert!(r.complete_profile_probe(
                A,
                T,
                profile_receipt(U, "complete", "探测名称", PNG)
            ));
        }
        state.save_agent_profile(A, U).unwrap();

        let accounts = super::super::storage::load(&state.root).unwrap();
        assert_eq!(accounts[0].name, "手工名称");
        assert_eq!(accounts[0].note, "探测中保存的备注");
        assert_eq!(
            accounts[0].account_identifier.as_deref(),
            Some("manual@example.test")
        );
        assert_eq!(accounts[0].avatar_data_url.as_deref(), Some(PNG));
        assert_eq!(accounts[1].name, "合成账号");

        let root = state.root.clone();
        drop(state);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_or_deleted_profile_write_never_publishes_an_unsaved_account() {
        let state = profile_state();
        let path = state.root.join("accounts.json");
        std::fs::write(&path, b"malformed synthetic metadata").unwrap();
        {
            let mut r = state.registry.lock().unwrap();
            r.begin_profile_probe(A, T, U).unwrap();
            assert!(r.complete_profile_probe(
                A,
                T,
                profile_receipt(U, "complete", "Agent One", "")
            ));
        }
        assert!(state.save_agent_profile(A, U).is_err());
        assert_eq!(
            std::fs::read(&path).unwrap(),
            b"malformed synthetic metadata"
        );
        {
            let mut r = state.registry.lock().unwrap();
            assert_eq!(r.snapshot.accounts[0].name, "old@example.test");
            assert!(r.snapshot.accounts[0].account_identifier.is_none());
            r.begin_profile_probe(A, T, B).unwrap();
            assert!(r.complete_profile_probe(A, T, profile_receipt(B, "complete", "Late", "")));
            assert!(r.forget_tab(A, T));
            r.forget_account(A).unwrap();
        }
        state.save_agent_profile(A, B).unwrap();
        assert!(state.registry.lock().unwrap().account(A).is_err());
        assert_eq!(
            std::fs::read(&path).unwrap(),
            b"malformed synthetic metadata"
        );
        let root = state.root.clone();
        drop(state);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn manual_protection_is_account_scoped_and_blocks_automatic_sleep_until_released() {
        let mut r = two_accounts_with_tabs();
        r.snapshot.tabs.clear();
        r.select(B, None);
        r.background_since.insert(A.into(), 1);
        assert!(r.can_auto_sleep(A, 20 * 60_000));
        r.set_keep_awake(A, true).unwrap();
        assert!(!r.can_auto_sleep(A, 20 * 60_000));
        assert_eq!(r.snapshot.runtimes[0].protection_reasons, ["manual"]);
        assert!(r.snapshot.runtimes[1].protection_reasons.is_empty());
        assert!(r.set_keep_awake("invalid", false).is_err());
        r.set_keep_awake(A, true).unwrap();
        assert_eq!(r.snapshot.runtimes[0].protection_reasons.len(), 1);
        r.set_keep_awake(A, false).unwrap();
        assert!(r.can_auto_sleep(A, 20 * 60_000));
    }

    #[test]
    fn quota_probe_is_account_tab_scoped_and_closed_tabs_ignore_late_callbacks() {
        let mut registry = two_accounts_with_tabs();
        registry.begin_quota_probe(A, T, U).unwrap();
        assert_eq!(
            runtime(&registry, A).quota.as_ref().unwrap().state,
            "checking"
        );
        assert!(runtime(&registry, B).quota.is_none());
        let result = || crate::browser::quota::QuotaProbeResult {
            nonce: U.into(),
            state: "available",
            remaining_percent: Some(37),
            used_percent: Some(63),
            safe_message: None,
            plan_label: None,
            weekly_reset: None,
            extra_state: None,
            extra_remaining_percent: None,
            extra_label: None,
            extra_balance: None,
            extra_total: None,
            quota_tier: Some("normal"),
            discovered_action_id: None,
        };
        assert!(!registry.complete_quota_probe(B, U, result()));
        assert!(registry.complete_quota_probe(A, T, result()));
        assert_eq!(
            runtime(&registry, A)
                .quota
                .as_ref()
                .unwrap()
                .remaining_percent,
            Some(37)
        );
        assert!(!registry.complete_quota_probe(A, T, result()));

        registry.begin_quota_probe(A, T, U).unwrap();
        assert!(registry.forget_tab(A, T));
        assert!(!registry.complete_quota_probe(A, T, result()));
        let kept = runtime(&registry, A).quota.as_ref().unwrap();
        assert_eq!(kept.state, "available");
        assert_eq!(kept.remaining_percent, Some(37));
        assert!(kept.safe_message.is_some());
    }

    #[test]
    fn session_probe_is_account_tab_scoped_and_stale_callbacks_are_ignored() {
        let mut registry = two_accounts_with_tabs();
        registry.begin_session_probe(A, T, U).unwrap();
        assert_eq!(registry.snapshot.runtimes[0].session_status, "checking");
        assert!(registry.begin_session_probe(A, T, B).is_err());
        assert!(registry.complete_session_probe(
            A,
            T,
            session_receipt(U, "confirmed", "session-confirmed")
        ));
        assert_eq!(registry.snapshot.runtimes[0].session_status, "confirmed");
        assert_eq!(registry.snapshot.runtimes[1].session_status, "unknown");
        assert!(!registry.complete_session_probe(
            A,
            T,
            session_receipt(U, "reauthRequired", "session-unauthorized")
        ));
    }

    #[test]
    fn session_probe_never_touches_quota_or_profile_state() {
        let mut registry = two_accounts_with_tabs();
        registry.snapshot.runtimes[0].quota = Some(known_quota());
        registry.snapshot.runtimes[0].muse_profile = Some(MuseProfile {
            display_name: Some("旧名".into()),
            avatar_data_url: Some(PNG.into()),
        });
        registry.begin_session_probe(A, T, U).unwrap();
        assert_eq!(
            runtime(&registry, A).quota.as_ref().unwrap().state,
            "available"
        );
        assert!(runtime(&registry, A).muse_profile.is_some());
        // End the in-flight check so each loop iteration starts its own.
        registry.cancel_probes(A, T);
        for (auth, detail) in [
            ("unavailable", "session-forbidden"),
            ("unavailable", "session-rate-limited"),
            ("unavailable", "session-unavailable"),
            ("error", "session-network"),
            ("error", "session-timeout"),
            ("confirmed", "session-confirmed"),
        ] {
            registry.begin_session_probe(A, T, U).unwrap();
            assert!(registry.complete_session_probe(A, T, session_receipt(U, auth, detail)));
            let state = runtime(&registry, A);
            assert_eq!(state.session_status, auth);
            assert_eq!(state.quota.as_ref().unwrap().remaining_percent, Some(37));
            assert_eq!(
                state
                    .muse_profile
                    .as_ref()
                    .and_then(|profile| profile.display_name.as_deref()),
                Some("旧名")
            );
        }
    }

    #[test]
    fn probes_of_different_kinds_do_not_block_each_other() {
        let mut registry = two_accounts_with_tabs();
        registry.begin_session_probe(A, T, U).unwrap();
        assert!(registry.begin_quota_probe(A, T, B).is_ok());
        assert!(registry.begin_profile_probe(A, T, T).is_ok());
        assert!(registry.begin_session_probe(A, T, B).is_err());
        assert!(registry.begin_quota_probe(A, T, U).is_err());
        assert!(registry.begin_profile_probe(A, T, U).is_err());
        assert_eq!(runtime(&registry, A).session_status, "checking");
        assert_eq!(
            runtime(&registry, A).quota.as_ref().unwrap().state,
            "checking"
        );
        assert_eq!(runtime(&registry, A).profile_status, "checking");
    }

    #[test]
    fn quota_failure_keeps_the_last_known_reading_and_only_records_the_reason() {
        let mut registry = two_accounts_with_tabs();
        registry.snapshot.runtimes[0].quota = Some(known_quota());
        registry.begin_quota_probe(A, T, U).unwrap();
        assert!(registry.complete_quota_probe(A, T, failed_quota(U)));
        let quota = runtime(&registry, A).quota.as_ref().unwrap();
        assert_eq!(quota.state, "available");
        assert_eq!(quota.remaining_percent, Some(37));
        assert!(
            quota
                .safe_message
                .as_deref()
                .is_some_and(|m| m.contains("超时"))
        );

        registry.begin_quota_probe(A, T, B).unwrap();
        assert!(registry.fail_quota_probe(A, T, B, "timeout"));
        let quota = runtime(&registry, A).quota.as_ref().unwrap();
        assert_eq!(quota.state, "available");
        assert!(
            quota
                .safe_message
                .as_deref()
                .is_some_and(|m| m.contains("超时"))
        );

        // Without a previous reading a failure stays unknown.
        registry.begin_quota_probe(B, U, T).unwrap();
        assert!(registry.complete_quota_probe(B, U, failed_quota(T)));
        assert_eq!(
            runtime(&registry, B).quota.as_ref().unwrap().state,
            "unknown"
        );
    }

    #[test]
    fn confirmed_logout_clears_stale_quota_but_keeps_profile_and_account_fields() {
        let mut registry = two_accounts_with_tabs();
        registry.snapshot.accounts[0].name = "owner@example.test".into();
        registry.snapshot.accounts[0].account_identifier = Some("owner@example.test".into());
        registry.snapshot.accounts[0].avatar_data_url = Some(PNG.into());
        registry.snapshot.runtimes[0].quota = Some(known_quota());
        registry.snapshot.runtimes[0].muse_profile = Some(MuseProfile {
            display_name: Some("旧名".into()),
            avatar_data_url: Some(PNG.into()),
        });
        registry.begin_quota_probe(A, T, B).unwrap();
        let account_before = serde_json::to_value(&registry.snapshot.accounts[0]).unwrap();
        registry.begin_session_probe(A, T, U).unwrap();
        assert!(registry.complete_session_probe(
            A,
            T,
            session_receipt(U, "reauthRequired", "session-unauthorized")
        ));
        assert!(!registry.complete_quota_probe(
            A,
            T,
            crate::browser::quota::QuotaProbeResult {
                nonce: B.into(),
                state: "available",
                remaining_percent: Some(37),
                used_percent: Some(63),
                safe_message: None,
                plan_label: None,
                weekly_reset: None,
                extra_state: None,
                extra_remaining_percent: None,
                extra_label: None,
                extra_balance: None,
                extra_total: None,
                quota_tier: Some("normal"),
                discovered_action_id: None,
            }
        ));
        let state = runtime(&registry, A);
        assert_eq!(state.session_status, "reauthRequired");
        let quota = state.quota.as_ref().unwrap();
        assert_eq!(quota.state, "unknown");
        assert_eq!(quota.remaining_percent, None);
        assert!(
            quota
                .safe_message
                .as_deref()
                .is_some_and(|m| m.contains("重新认证"))
        );
        assert!(state.muse_profile.is_some());
        assert_eq!(
            serde_json::to_value(&registry.snapshot.accounts[0]).unwrap(),
            account_before
        );
    }

    #[test]
    fn viewer_profile_stays_transient_and_never_renames_or_cross_updates_accounts() {
        let mut registry = two_accounts_with_tabs();
        registry.snapshot.accounts[0].name = "owner@example.test".into();
        registry.snapshot.accounts[0].note = "manual note".into();
        registry.snapshot.accounts[0].avatar_data_url = Some(PNG.into());
        registry.snapshot.accounts[1].account_identifier = Some("other@example.test".into());
        let other_before = serde_json::to_value(&registry.snapshot.accounts[1]).unwrap();
        registry.begin_profile_probe(A, T, U).unwrap();
        assert!(!registry.complete_profile_probe(B, U, site_receipt(U, "Muse User")));
        assert!(registry.complete_profile_probe(A, T, site_receipt(U, "Muse User")));
        let data = serde_json::to_value(&registry.snapshot).unwrap();
        assert_eq!(
            data["runtimes"][0]["museProfile"]["displayName"],
            "Muse User"
        );
        assert_eq!(data["runtimes"][0]["profileStatus"], "unavailable");
        assert!(data["runtimes"][1].get("museProfile").is_none());
        assert!(data["runtimes"][1].get("quota").is_none());
        assert_eq!(registry.snapshot.accounts[0].name, "owner@example.test");
        assert_eq!(registry.snapshot.accounts[0].note, "manual note");
        assert!(registry.snapshot.accounts[0].account_identifier.is_none());
        assert_eq!(
            serde_json::to_value(&registry.snapshot.accounts[1]).unwrap(),
            other_before
        );
        assert!(!registry.complete_profile_probe(A, T, site_receipt(U, "Muse User")));
    }

    #[test]
    fn a_tab_cancelled_or_closed_mid_probe_cannot_apply_a_delayed_result() {
        let mut registry = two_accounts_with_tabs();
        registry.begin_session_probe(A, T, U).unwrap();
        registry.begin_quota_probe(A, T, B).unwrap();
        registry.begin_profile_probe(A, T, T).unwrap();
        registry.cancel_probes(B, T);
        assert_eq!(registry.snapshot.runtimes[0].session_status, "checking");
        assert_eq!(registry.snapshot.runtimes[0].profile_status, "checking");
        registry.cancel_probes(A, T);
        assert_eq!(registry.snapshot.runtimes[0].session_status, "error");
        assert_eq!(registry.snapshot.runtimes[0].profile_status, "unavailable");
        assert_eq!(
            runtime(&registry, A).quota.as_ref().unwrap().state,
            "unknown"
        );
        assert!(!registry.complete_session_probe(
            A,
            T,
            session_receipt(U, "confirmed", "session-confirmed")
        ));
        assert!(!registry.complete_profile_probe(
            A,
            T,
            profile_receipt(T, "complete", "Late", PNG)
        ));
        registry.begin_profile_probe(A, T, U).unwrap();
        assert!(registry.forget_tab(A, T));
        assert!(!registry.fail_profile_probe(A, T, U, "timeout"));
    }

    #[test]
    fn startup_reports_pending_in_page_login_without_claiming_an_outcome() {
        let r = Registry::new(vec![Account {
            id: A.into(),
            name: "合成账号".into(),
            note: String::new(),
            account_identifier: None,
            avatar_data_url: None,
            last_used_at: 0,
            tags: Vec::new(),
            group_name: None,
            pinned: false,
            sort_order: 0,
            hibernated: false,
            last_quota_summary: None,
        }]);
        assert_eq!(r.snapshot.runtimes[0].session_status, "unknown");
        assert!(r.snapshot.active_account_id.is_none());
        assert!(r.snapshot.tabs.is_empty());
        assert!(r.opened.is_empty());
        assert!(r.snapshot.gate_status.contains("原页登录待验收"));
        assert!(r.snapshot.gate_status.contains("来源账号内的新标签"));
        for unsupported_claim in ["BLOCKED", "已登录", "已连接", "登录失败"] {
            assert!(!r.snapshot.gate_status.contains(unsupported_claim));
        }
        assert_eq!(r.snapshot.diagnostics[0].code, "login_verification_pending");
        assert_eq!(
            r.snapshot.diagnostics[0].safe_message,
            r.snapshot.gate_status
        );
        assert!(r.snapshot.diagnostics[0].account_id.is_none());
        assert!(
            r.snapshot
                .diagnostics
                .iter()
                .all(|d| d.code != "authentication_gate_blocked")
        );
        assert!(serde_json::to_value(&r.snapshot).unwrap()["gateStatus"].is_string());
    }

    #[test]
    fn diagnostics_keep_the_latest_hundred_with_monotonic_ids() {
        let mut r = Registry::new(Vec::new());
        let initial_id = r.snapshot.diagnostics.last().unwrap().id;
        for _ in 0..105 {
            r.diagnostic(Some(A), "synthetic_event", "合成固定脱敏诊断");
        }
        assert_eq!(r.snapshot.diagnostics.len(), 100);
        assert_eq!(r.snapshot.diagnostics[0].id, initial_id + 6);
        assert_eq!(r.snapshot.diagnostics[99].id, initial_id + 105);
        assert!(
            r.snapshot
                .diagnostics
                .windows(2)
                .all(|pair| pair[0].id + 1 == pair[1].id)
        );
        assert!(r.snapshot.diagnostics.iter().all(|d| {
            d.account_id.as_deref() == Some(A)
                && d.code == "synthetic_event"
                && d.safe_message == "合成固定脱敏诊断"
        }));
    }

    #[test]
    fn popup_from_a_while_b_is_active_changes_only_a_diagnostic_and_revision() {
        let mut r = two_accounts_with_tabs();
        assert_eq!(r.snapshot.active_account_id.as_deref(), Some(B));
        let mut expected = r.snapshot.clone();
        let opened = r.opened.clone();

        assert!(r.record_new_window_blocked(A, T));

        let diagnostic = r.snapshot.diagnostics.last().unwrap();
        assert_eq!(diagnostic.account_id.as_deref(), Some(A));
        assert_eq!(diagnostic.code, "new_window_blocked");
        assert!(diagnostic.safe_message.contains("本次新窗口请求受限"));
        assert!(diagnostic.safe_message.contains("原页登录独立"));
        expected.diagnostics.push(diagnostic.clone());
        expected.revision += 1;
        assert_eq!(
            serde_json::to_value(&r.snapshot).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
        assert_eq!(r.opened, opened);
    }

    #[test]
    fn closed_source_has_no_late_diagnostic_or_resurrected_tab() {
        let mut r = two_accounts_with_tabs();
        r.forget_tab(A, T);
        let before = serde_json::to_value(&r.snapshot).unwrap();
        let opened = r.opened.clone();
        let diagnostic_seq = r.diagnostic_seq;

        assert!(!r.record_new_window_blocked(A, T));

        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        assert_eq!(r.opened, opened);
        assert_eq!(r.diagnostic_seq, diagnostic_seq);
        assert!(r.tab(A, T).is_err());
    }

    #[test]
    fn wrong_or_missing_source_has_no_diagnostic_or_state_change() {
        let mut r = two_accounts_with_tabs();
        let before = serde_json::to_value(&r.snapshot).unwrap();
        let diagnostic_seq = r.diagnostic_seq;
        for (account, tab) in [
            (B, T),
            (A, U),
            (A, B),
            (T, T),
            ("../account", T),
            (A, "../tab"),
        ] {
            assert!(!r.record_new_window_blocked(account, tab));
        }
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        assert_eq!(r.diagnostic_seq, diagnostic_seq);

        // Even a lingering tab cannot authorize an event after its account is removed.
        r.snapshot.accounts.retain(|a| a.id != A);
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(!r.record_new_window_blocked(A, T));
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        assert_eq!(r.diagnostic_seq, diagnostic_seq);
    }

    #[test]
    fn popup_diagnostics_are_fixed_and_exclude_page_data() {
        let mut r = two_accounts_with_tabs();
        r.snapshot.accounts[0].name = "synthetic-private-name".into();
        r.snapshot.tabs[0].title = "synthetic-private-title".into();
        r.snapshot.tabs[0].display_url =
            "https://example.test/synthetic-private-path?code=synthetic#token=synthetic".into();
        assert!(r.record_new_window_blocked(A, T));
        assert!(r.record_new_window_blocked(B, U));
        let events = &r.snapshot.diagnostics[r.snapshot.diagnostics.len() - 2..];
        assert_eq!(events[0].safe_message, events[1].safe_message);
        for event in events {
            let serialized = serde_json::to_string(event).unwrap();
            for excluded in ["synthetic", "example.test", "https://", "code=", "token="] {
                assert!(!serialized.contains(excluded));
            }
            assert_eq!(event.code, "new_window_blocked");
        }
    }

    const CHILD: &str = "7317c426-74c0-4bee-b80f-2c378d61ea63";
    const NESTED: &str = "d51e672a-cb63-4d24-bf8e-094793996491";

    fn popup(r: &mut Registry, account: &str, opener: &str, id: &str) {
        r.register_popup(account, opener, id, "about:blank".into())
            .unwrap();
    }

    #[test]
    fn background_popup_keeps_global_account_and_unknown_session() {
        let mut r = two_accounts_with_tabs();
        let diagnostics = r.snapshot.diagnostics.len();
        popup(&mut r, A, T, CHILD);
        let child = &r.snapshot.tabs[r.tab(A, CHILD).unwrap()];
        assert_eq!(child.opener_tab_id.as_deref(), Some(T));
        assert_eq!(child.purpose, "normal");
        assert_eq!(r.snapshot.active_account_id.as_deref(), Some(B));
        assert!(r.complete_popup(A, CHILD));
        assert_eq!(r.snapshot.active_account_id.as_deref(), Some(B));
        assert_eq!(r.snapshot.runtimes[0].active_tab_id.as_deref(), Some(CHILD));
        assert_eq!(r.snapshot.runtimes[1].active_tab_id.as_deref(), Some(U));
        assert_eq!(r.snapshot.diagnostics.len(), diagnostics);
        assert!(
            r.snapshot
                .runtimes
                .iter()
                .all(|rt| rt.session_status == "unknown")
        );
        assert!(matches!(
            r.snapshot.tabs[r.tab(A, CHILD).unwrap()].load_state,
            LoadState::Loading
        ));
    }

    #[test]
    fn popup_rejects_wrong_missing_closed_or_closing_source_without_changes() {
        for (account, opener) in [(B, T), (A, U), (A, CHILD), (T, T)] {
            let mut r = two_accounts_with_tabs();
            let before = serde_json::to_value(&r.snapshot).unwrap();
            assert!(
                r.register_popup(account, opener, CHILD, "about:blank".into())
                    .is_err()
            );
            assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
            assert!(r.pending_popups.is_empty());
        }
        let mut r = two_accounts_with_tabs();
        r.begin_close(A, T).unwrap();
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(r.register_popup(A, T, CHILD, "about:blank".into()).is_err());
        assert!(!r.record_new_window_blocked(A, T));
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        r.forget_tab(A, T);
        assert!(r.register_popup(A, T, CHILD, "about:blank".into()).is_err());
        r.snapshot.accounts.retain(|a| a.id != B);
        assert!(r.register_popup(B, U, CHILD, "about:blank".into()).is_err());
    }

    #[test]
    fn popup_id_validation_and_limit_do_not_mutate_registry() {
        let mut r = two_accounts_with_tabs();
        for id in [T, U, "../tab"] {
            let before = serde_json::to_value(&r.snapshot).unwrap();
            assert!(r.register_popup(A, T, id, "about:blank".into()).is_err());
            assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        }
        for _ in 2..100 {
            let id = uuid::Uuid::new_v4().to_string();
            popup(&mut r, A, T, &id);
        }
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(r.register_popup(A, T, CHILD, "about:blank".into()).is_err());
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
    }

    #[test]
    fn wrong_account_cannot_forget_or_close_another_accounts_tab() {
        let mut r = two_accounts_with_tabs();
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(!r.forget_tab(B, T));
        assert!(r.begin_close(B, T).is_err());
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        assert!(r.closing.is_empty());
    }

    #[test]
    fn child_completes_after_source_close_without_reviving_source() {
        let mut r = two_accounts_with_tabs();
        popup(&mut r, A, T, CHILD);
        r.begin_close(A, T).unwrap();
        r.forget_tab(A, T);
        assert!(r.snapshot.runtimes[0].active_tab_id.is_none());
        assert!(r.complete_popup(A, CHILD));
        assert!(r.tab(A, T).is_err());
        assert_eq!(r.snapshot.runtimes[0].active_tab_id.as_deref(), Some(CHILD));
        assert_eq!(r.snapshot.active_account_id.as_deref(), Some(B));
        r.begin_close(A, CHILD).unwrap();
        r.forget_tab(A, CHILD);
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(!r.complete_popup(A, CHILD));
        assert!(!r.record_new_window_blocked(A, CHILD));
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        assert!(r.snapshot.runtimes[0].active_tab_id.is_none());
        assert!(r.opened.contains(A));
    }

    #[test]
    fn native_close_prefers_live_opener_and_never_changes_global_account() {
        let mut r = two_accounts_with_tabs();
        popup(&mut r, A, T, CHILD);
        assert!(r.complete_popup(A, CHILD));
        popup(&mut r, A, T, NESTED);
        assert!(r.complete_popup(A, NESTED));
        // A newer sibling exists; closing CHILD must prefer its real opener.
        r.snapshot.runtimes[0].active_tab_id = Some(CHILD.into());
        r.begin_close(A, CHILD).unwrap();
        r.forget_tab(A, CHILD);
        assert_eq!(r.snapshot.runtimes[0].active_tab_id.as_deref(), Some(T));
        assert_eq!(r.snapshot.active_account_id.as_deref(), Some(B));
        assert!(r.tab(A, NESTED).is_ok());
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(!r.forget_tab(A, CHILD));
        assert!(!r.complete_popup(A, CHILD));
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
    }

    #[test]
    fn late_completion_and_rollback_do_not_overwrite_newer_selection() {
        let mut r = two_accounts_with_tabs();
        popup(&mut r, A, T, CHILD);
        popup(&mut r, A, T, NESTED);
        assert!(r.complete_popup(A, NESTED));
        r.select(A, Some(NESTED.into()));
        assert!(r.complete_popup(A, CHILD));
        assert_eq!(
            r.snapshot.runtimes[0].active_tab_id.as_deref(),
            Some(NESTED)
        );
        assert!(r.forget_tab(A, CHILD));
        assert_eq!(
            r.snapshot.runtimes[0].active_tab_id.as_deref(),
            Some(NESTED)
        );
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(!r.complete_popup(A, CHILD));
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
    }

    #[test]
    fn nested_child_retains_exact_source_and_survives_its_close() {
        let mut r = two_accounts_with_tabs();
        popup(&mut r, A, T, CHILD);
        assert!(r.complete_popup(A, CHILD));
        popup(&mut r, A, CHILD, NESTED);
        r.forget_tab(A, CHILD);
        assert!(r.complete_popup(A, NESTED));
        let nested = &r.snapshot.tabs[r.tab(A, NESTED).unwrap()];
        assert_eq!(nested.opener_tab_id.as_deref(), Some(CHILD));
        assert_eq!(nested.purpose, "normal");
        assert!(r.tab(A, CHILD).is_err());
        assert!(r.tab(A, T).is_ok());
    }

    #[test]
    fn closing_child_rejects_late_events_and_allows_exact_cleanup_retry() {
        let mut r = two_accounts_with_tabs();
        popup(&mut r, A, T, CHILD);
        assert!(r.begin_close(A, CHILD).unwrap());
        let before = serde_json::to_value(&r.snapshot).unwrap();
        assert!(!r.complete_popup(A, CHILD));
        assert!(!r.record_new_window_blocked(A, CHILD));
        assert!(
            r.register_popup(A, CHILD, NESTED, "about:blank".into())
                .is_err()
        );
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        assert!(!r.begin_close(A, CHILD).unwrap());
        assert!(r.forget_tab(A, CHILD));
        assert!(r.pending_popups.is_empty());
        assert!(r.closing.is_empty());
        assert_eq!(r.snapshot.runtimes[0].active_tab_id.as_deref(), Some(T));
    }

    #[test]
    fn failed_close_rollback_preserves_newer_selection() {
        let mut r = two_accounts_with_tabs();
        popup(&mut r, A, T, CHILD);
        r.complete_popup(A, CHILD);
        r.begin_close(A, CHILD).unwrap();
        r.select(A, Some(T.into()));
        r.cancel_close(A, CHILD);
        assert!(r.tab(A, CHILD).is_ok());
        assert_eq!(r.snapshot.runtimes[0].active_tab_id.as_deref(), Some(T));
        assert_eq!(r.snapshot.active_account_id.as_deref(), Some(A));
        assert!(
            r.snapshot
                .runtimes
                .iter()
                .all(|rt| rt.session_status == "unknown")
        );
    }

    #[test]
    fn stale_selection_cannot_restore_closed_or_foreign_tabs() {
        let mut r = two_accounts_with_tabs();
        r.forget_tab(A, T);
        let before = serde_json::to_value(&r.snapshot).unwrap();
        for (account, tab) in [(A, T), (A, U), (B, T), (T, T)] {
            r.select(account, Some(tab.into()));
        }
        assert_eq!(serde_json::to_value(&r.snapshot).unwrap(), before);
        assert_eq!(r.snapshot.active_account_id.as_deref(), Some(B));
    }

    #[test]
    fn cold_start_and_last_tab_stay_empty() {
        let mut r = Registry::new(vec![Account {
            id: A.into(),
            name: "合成账号".into(),
            note: String::new(),
            account_identifier: None,
            avatar_data_url: None,
            last_used_at: 0,
            tags: Vec::new(),
            group_name: None,
            pinned: false,
            sort_order: 0,
            hibernated: false,
            last_quota_summary: None,
        }]);
        assert!(r.snapshot.tabs.is_empty());
        assert!(r.snapshot.active_account_id.is_none());
        assert_eq!(r.snapshot.runtimes[0].session_status, "unknown");
        r.opened.insert(A.into());
        r.snapshot.tabs.push(Tab {
            id: T.into(),
            account_id: A.into(),
            opener_tab_id: None,
            purpose: "normal",
            group_id: None,
            title: String::new(),
            display_url: "about:blank".into(),
            load_state: LoadState::Loading,
            load_started_at: Some(now()),
            load_stage: Some("page"),
            load_error_code: None,
            can_go_back: false,
            can_go_forward: false,
        });
        r.select(A, Some(T.into()));
        r.forget_tab(A, T);
        r.select(A, None);
        assert!(r.opened.contains(A));
        assert!(r.snapshot.tabs.is_empty());
        assert!(r.snapshot.runtimes[0].active_tab_id.is_none());
        assert!(r.tab(A, T).is_err());
    }
    #[test]
    fn automatic_sleep_waits_for_background_idle_and_never_sleeps_active_account() {
        let mut r = Registry::new(
            [A, B]
                .into_iter()
                .map(|id| Account {
                    id: id.into(),
                    name: "合成账号".into(),
                    note: String::new(),
                    account_identifier: None,
                    avatar_data_url: None,
                    last_used_at: 0,
                    tags: Vec::new(),
                    group_name: None,
                    pinned: false,
                    sort_order: 0,
                    hibernated: false,
                    last_quota_summary: None,
                })
                .collect(),
        );
        r.opened.insert(A.into());
        r.select(A, None);
        let switched_at = now();
        r.select(B, None);
        assert!(!r.can_auto_sleep(A, switched_at + 14 * 60_000 + 59_999));
        assert!(r.can_auto_sleep(A, switched_at + 15 * 60_000));
        assert!(r.mark_sleeping(A));
        assert_eq!(r.snapshot.runtimes[0].lifecycle, "sleeping");
        r.select(A, None);
        assert!(!r.mark_sleeping(A));
    }

    #[test]
    fn group_tab_and_its_popup_stay_isolated_from_single_view_active_tab() {
        let mut r = two_accounts_with_tabs();
        let group_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let group_tab = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let popup_tab = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        r.register_group_tab(A, group_tab, group_id, "https://muse.ai".into())
            .unwrap();
        assert_eq!(r.group_tab_id(group_id, A).as_deref(), Some(group_tab));
        assert_eq!(r.snapshot.runtimes[0].active_tab_id.as_deref(), Some(T));

        r.register_popup(A, group_tab, popup_tab, "https://oauth.example".into())
            .unwrap();
        assert_eq!(
            r.snapshot
                .tabs
                .iter()
                .find(|t| t.id == popup_tab)
                .and_then(|t| t.group_id.as_deref()),
            Some(group_id)
        );
        assert!(r.active_popup_for_opener(group_tab).is_none());
        assert!(r.complete_popup(A, popup_tab));
        assert_eq!(
            r.active_popup_for_opener(group_tab).as_deref(),
            Some(popup_tab)
        );
        assert_eq!(r.snapshot.runtimes[0].active_tab_id.as_deref(), Some(T));
    }

    #[test]
    fn group_tab_keeps_single_view_unopened_so_dialog_activation_creates_tab() {
        let mut r = Registry::new(
            [A, B]
                .into_iter()
                .map(|id| Account {
                    id: id.into(),
                    name: "合成账号".into(),
                    note: String::new(),
                    account_identifier: None,
                    avatar_data_url: None,
                    last_used_at: 0,
                    tags: Vec::new(),
                    group_name: None,
                    pinned: false,
                    sort_order: 0,
                    hibernated: false,
                    last_quota_summary: None,
                })
                .collect(),
        );
        let group_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let group_tab = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        r.register_group_tab(A, group_tab, group_id, "https://muse.ai".into())
            .unwrap();
        assert!(!r.opened.contains(A));
        assert_eq!(r.snapshot.runtimes[0].lifecycle, "background");
        r.select(B, None);
        assert_eq!(r.snapshot.runtimes[0].lifecycle, "background");
    }

    #[test]
    fn settle_quota_preserves_extra_label_as_stale_when_weekly_refreshes_without_extra() {
        let mut r = two_accounts_with_tabs();
        r.begin_quota_probe(A, T, U).unwrap();
        let initial = crate::browser::quota::QuotaProbeResult {
            nonce: U.into(),
            state: "available",
            remaining_percent: Some(80),
            used_percent: Some(20),
            safe_message: None,
            plan_label: Some("Pro".into()),
            weekly_reset: Some("Dec 29".into()),
            extra_state: Some("available"),
            extra_remaining_percent: Some(75),
            extra_label: Some("31B".into()),
            extra_balance: Some(31_000_000_000),
            extra_total: Some(40_000_000_000),
            quota_tier: Some("normal"),
            discovered_action_id: None,
        };
        assert!(r.complete_quota_probe(A, T, initial));

        let n2 = "30000000-0000-4000-8000-000000000002";
        r.begin_quota_probe(A, T, n2).unwrap();
        let weekly_only = crate::browser::quota::QuotaProbeResult {
            nonce: n2.into(),
            state: "available",
            remaining_percent: Some(60),
            used_percent: Some(40),
            safe_message: None,
            plan_label: Some("Pro".into()),
            weekly_reset: Some("Dec 29".into()),
            extra_state: None,
            extra_remaining_percent: None,
            extra_label: None,
            extra_balance: None,
            extra_total: None,
            quota_tier: Some("normal"),
            discovered_action_id: None,
        };
        assert!(r.complete_quota_probe(A, T, weekly_only));
        let q = runtime(&r, A).quota.as_ref().unwrap();
        assert_eq!(q.remaining_percent, Some(60));
        assert_eq!(q.extra_label.as_deref(), Some("31B"));
        assert!(q.extra_stale);
    }

    #[test]
    fn nested_oauth_popups_route_to_leaf_and_fall_back_on_close() {
        let mut r = two_accounts_with_tabs();
        let p1 = "40000000-0000-4000-8000-000000000001";
        let p2 = "40000000-0000-4000-8000-000000000002";
        r.register_popup(A, T, p1, "https://github.com".into())
            .unwrap();
        assert!(r.complete_popup(A, p1));
        r.register_popup(A, p1, p2, "https://accounts.google.com".into())
            .unwrap();
        assert!(r.complete_popup(A, p2));
        assert_eq!(r.active_popup_for_opener(T).as_deref(), Some(p2));
        r.forget_tab(A, p2);
        assert_eq!(r.active_popup_for_opener(T).as_deref(), Some(p1));
        assert!(r.record_new_window_blocked_with_detail(A, T, Some("scheme_denied")));
        let last = r.snapshot.diagnostics.last().unwrap();
        assert_eq!(last.code, "new_window_blocked");
        assert!(last.safe_message.contains("协议"));
    }
}
