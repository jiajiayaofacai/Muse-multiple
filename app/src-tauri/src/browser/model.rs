use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Account {
    pub id: String,
    pub name: String,
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_identifier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_data_url: Option<String>,
    pub last_used_at: u64,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub group_name: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub sort_order: i32,
    #[serde(default)]
    pub hibernated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_quota_summary: Option<StoredQuotaSummary>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredQuotaSummary {
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remaining_percent: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_percent: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weekly_reset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_remaining_percent: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_balance: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_total: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota_tier: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LoadState {
    Loading,
    Ready,
    Error,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pub id: String,
    pub account_id: String,
    pub opener_tab_id: Option<String>,
    pub purpose: &'static str,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    pub title: String,
    pub display_url: String,
    pub load_state: LoadState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_started_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_stage: Option<&'static str>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_error_code: Option<&'static str>,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountQuota {
    pub state: &'static str,
    pub remaining_percent: Option<u8>,
    pub checked_at: Option<u64>,
    pub safe_message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekly_reset: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weekly_reset_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_state: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_remaining_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_balance: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota_tier: Option<&'static str>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub extra_stale: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stale: bool,
}

impl AccountQuota {
    pub(crate) fn to_summary(&self) -> StoredQuotaSummary {
        StoredQuotaSummary {
            state: self.state.to_owned(),
            remaining_percent: self.remaining_percent,
            used_percent: self.used_percent,
            checked_at: self.checked_at,
            plan_label: self.plan_label.clone(),
            weekly_reset: self.weekly_reset.clone(),
            extra_state: self.extra_state.map(str::to_owned),
            extra_remaining_percent: self.extra_remaining_percent,
            extra_label: self.extra_label.clone(),
            extra_balance: self.extra_balance,
            extra_total: self.extra_total,
            quota_tier: self.quota_tier.map(str::to_owned),
        }
    }

    pub(crate) fn from_summary(summary: &StoredQuotaSummary) -> Self {
        let state = match summary.state.as_str() {
            "available" => "available",
            "unlimited" => "unlimited",
            "depleted" => "depleted",
            _ => "unknown",
        };
        let extra_state = summary.extra_state.as_deref().and_then(|s| match s {
            "available" => Some("available"),
            "depleted" => Some("depleted"),
            "unlimited" => Some("unlimited"),
            "unknown" => Some("unknown"),
            _ => None,
        });
        let quota_tier = summary.quota_tier.as_deref().and_then(|s| match s {
            "normal" => Some("normal"),
            "extra" => Some("extra"),
            "low" => Some("low"),
            "depleted" => Some("depleted"),
            "unknown" => Some("unknown"),
            _ => None,
        });
        Self {
            state,
            remaining_percent: summary.remaining_percent,
            checked_at: summary.checked_at,
            safe_message: Some("历史读数（重启前缓存），刷新以获取最新额度".into()),
            plan_label: summary.plan_label.clone(),
            used_percent: summary.used_percent,
            weekly_reset: summary.weekly_reset.clone(),
            weekly_reset_at: None,
            extra_state,
            extra_remaining_percent: summary.extra_remaining_percent,
            extra_label: summary.extra_label.clone(),
            extra_balance: summary.extra_balance,
            extra_total: summary.extra_total,
            quota_tier,
            extra_stale: false,
            stale: true,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoCooldown {
    pub active: bool,
    pub until: Option<u64>,
    pub reason: Option<String>,
    pub kind: String,
    pub count24h: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MuseProfile {
    pub display_name: Option<String>,
    pub avatar_data_url: Option<String>,
}

/// Structural diagnostic of one probe view: API path names and JSON key names only, never values.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiDiagnostic {
    pub paths: Vec<String>,
    pub keys: Vec<String>,
    pub hook: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub account_id: String,
    pub lifecycle: &'static str,
    pub session_status: &'static str,
    pub session_source: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub probe_message: Option<&'static str>,
    pub session_checked_at: Option<u64>,
    pub workspace_status: &'static str,
    pub vm_state: &'static str,
    pub active_tab_id: Option<String>,
    pub protection_reasons: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota: Option<AccountQuota>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muse_profile: Option<MuseProfile>,
    pub profile_status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_message: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_health: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub health_message: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_cooldown: Option<VideoCooldown>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxySettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_proxy_scheme")]
    pub scheme: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_password: bool,
}

fn default_proxy_scheme() -> String {
    "http".into()
}

impl Default for ProxySettings {
    fn default() -> Self {
        Self {
            enabled: false,
            scheme: default_proxy_scheme(),
            host: String::new(),
            port: 0,
            username: None,
            has_password: false,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DownloadDirectory {
    #[default]
    Downloads,
    Documents,
    Custom,
}

fn default_true() -> bool {
    true
}

fn default_language() -> String {
    "zh-CN".into()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub close_behavior: String,
    pub theme: String,
    pub ui_zoom_percent: u16,
    pub web_zoom_percent: u16,
    pub auto_sleep_minutes: u16,
    #[serde(default)]
    pub download_directory: DownloadDirectory,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_download_folder: Option<std::path::PathBuf>,
    #[serde(default)]
    pub proxy: ProxySettings,
    #[serde(default)]
    pub quota_poll_minutes: u16,
    #[serde(default = "default_true")]
    pub isolate_same_proxy_keep_alive: bool,
    #[serde(default)]
    pub session_keep_alive_hours: u16,
    #[serde(default)]
    pub one_tap_renewal_enabled: bool,
    #[serde(default)]
    pub auto_approve_level: u8,
    #[serde(default = "default_true")]
    pub video_quota_auto_failover: bool,
    #[serde(default = "default_true")]
    pub group_notifications_enabled: bool,
    #[serde(default)]
    pub disable_hardware_acceleration: bool,
    #[serde(default)]
    pub background_power_save: bool,
    #[serde(default)]
    pub cloud_browser_h264_compat: bool,
    #[serde(default = "default_language")]
    pub language: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            close_behavior: "exit".into(),
            theme: "system".into(),
            ui_zoom_percent: 100,
            web_zoom_percent: 100,
            auto_sleep_minutes: 15,
            download_directory: DownloadDirectory::default(),
            custom_download_folder: None,
            proxy: ProxySettings::default(),
            quota_poll_minutes: 0,
            isolate_same_proxy_keep_alive: true,
            session_keep_alive_hours: 0,
            one_tap_renewal_enabled: false,
            auto_approve_level: 0,
            video_quota_auto_failover: true,
            group_notifications_enabled: true,
            disable_hardware_acceleration: false,
            background_power_save: false,
            cloud_browser_h264_compat: false,
            language: default_language(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub id: u64,
    pub timestamp: u64,
    pub level: &'static str,
    pub account_id: Option<String>,
    pub code: &'static str,
    pub safe_message: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub revision: u64,
    pub accounts: Vec<Account>,
    pub tabs: Vec<Tab>,
    pub runtimes: Vec<Runtime>,
    pub settings: Settings,
    pub diagnostics: Vec<Diagnostic>,
    pub active_account_id: Option<String>,
    pub gate_status: String,
}

// Custom filesystem paths can only be selected natively, never supplied by shell IPC.
fn shell_settings<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Settings, D::Error> {
    let settings = Settings::deserialize(deserializer)?;
    if settings.custom_download_folder.is_some() {
        return Err(serde::de::Error::custom(
            "download folder must be selected natively",
        ));
    }
    Ok(settings)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountOrganizationUpdate {
    pub account_id: String,
    pub tags: Vec<String>,
    pub group_name: Option<String>,
    pub pinned: bool,
    pub sort_order: i32,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    CreateAccount {
        account_identifier: String,
        #[serde(default)]
        name: String,
        #[serde(default)]
        note: String,
    },
    UpdateAccount {
        account_id: String,
        name: String,
        note: String,
        #[serde(
            default,
            deserialize_with = "super::logic::supplied_account_identifier"
        )]
        account_identifier: Option<String>,
    },
    UpdateAccountOrganization {
        entries: Vec<AccountOrganizationUpdate>,
    },
    DeleteAccount {
        account_id: String,
    },
    RetryProfileCleanup,
    UpdateSettings {
        #[serde(deserialize_with = "shell_settings")]
        settings: Settings,
        #[serde(default)]
        choose_folder: bool,
    },
    ActivateAccount {
        account_id: String,
    },
    PrewarmAccount {
        account_id: String,
    },
    CreateTab {
        account_id: String,
        url: String,
    },
    OpenGroupTab {
        group_id: String,
        account_id: String,
        url: String,
    },
    ResetGroupTab {
        group_id: String,
        account_id: String,
        url: String,
    },
    CloseGroupTab {
        group_id: String,
        account_id: String,
    },
    ActivateTab {
        account_id: String,
        tab_id: String,
    },
    CloseTab {
        account_id: String,
        tab_id: String,
    },
    RefreshQuota {
        account_id: String,
        tab_id: String,
    },
    SwitchHighestQuotaAccount,
    CloseAllTabs {
        account_id: String,
    },
    SleepAccount {
        account_id: String,
        #[serde(default)]
        automatic: bool,
    },
    SetKeepAwake {
        account_id: String,
        enabled: bool,
    },
    SetAccountHibernated {
        account_id: String,
        hibernated: bool,
    },
    ClearVideoCooldown {
        account_id: String,
    },
    Back {
        account_id: String,
        tab_id: String,
    },
    Forward {
        account_id: String,
        tab_id: String,
    },
    OpenProjectLink {
        kind: ProjectLink,
    },
    CheckAccountSession {
        account_id: String,
        tab_id: String,
    },
    KeepAliveSession {
        account_id: String,
        tab_id: String,
    },
    DetectAccountProfile {
        account_id: String,
        tab_id: String,
    },
    SyncMuseProfile {
        account_id: String,
        tab_id: String,
    },
    WakeAccountVm {
        account_id: String,
        tab_id: String,
    },
    TriggerOneTapRenewal {
        account_id: String,
        tab_id: String,
    },
    ReconnectAccount {
        account_id: String,
    },
    ClearAccountProxyAndReconnect {
        account_id: String,
    },
    Reload {
        account_id: String,
        tab_id: String,
    },
    Stop {
        account_id: String,
        tab_id: String,
    },
    Navigate {
        account_id: String,
        tab_id: String,
        url: String,
    },
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectLink {
    Github,
    Docs,
    Releases,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SlotBounds {
    pub tab_id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContentBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub visible: bool,
    pub layout_seq: u64,
    #[serde(default)]
    pub slots: Vec<SlotBounds>,
    #[serde(default)]
    pub active_group_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: &'static str,
    pub safe_message: String,
    pub retryable: bool,
}

impl AppError {
    pub(crate) fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            safe_message: message.into(),
            retryable: false,
        }
    }
    pub(super) fn native(_error: tauri::Error) -> Self {
        Self {
            code: "native_operation_failed",
            safe_message: "原生视图操作失败；可重试，尚未证明操作完成".into(),
            retryable: true,
        }
    }
    pub(super) fn storage() -> Self {
        Self {
            code: "metadata_io_failed",
            safe_message: "账号元数据读写失败；未清理任何浏览资料".into(),
            retryable: true,
        }
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.safe_message)
    }
}
impl std::error::Error for AppError {}

#[cfg(test)]
mod proxy_compat_tests {
    use super::*;

    #[test]
    fn settings_without_proxy_migrate_to_disabled_proxy_defaults() {
        let settings: Settings = serde_json::from_str(
            r#"{"closeBehavior":"exit","theme":"system","uiZoomPercent":100,"webZoomPercent":100,"autoSleepMinutes":15}"#,
        )
        .unwrap();
        assert!(!settings.proxy.enabled);
        assert_eq!(settings.proxy.scheme, "http");
        assert!(settings.proxy.host.is_empty());
        assert_eq!(settings.proxy.port, 0);
        assert_eq!(settings.quota_poll_minutes, 0);
        assert!(settings.isolate_same_proxy_keep_alive);
        assert_eq!(settings.auto_approve_level, 0);
        assert!(!settings.one_tap_renewal_enabled);
        assert!(settings.video_quota_auto_failover);
        assert!(!settings.disable_hardware_acceleration);
        assert!(
            serde_json::from_str::<ProxySettings>(
                r#"{"enabled":true,"scheme":"http","host":"localhost","port":80,"bypass":"*"}"#
            )
            .is_err()
        );
    }

    #[test]
    fn content_bounds_defaults_active_group_id_to_none() {
        let bounds: ContentBounds = serde_json::from_str(
            r#"{"x":0,"y":0,"width":800,"height":600,"visible":true,"layoutSeq":1}"#,
        )
        .unwrap();
        assert_eq!(bounds.active_group_id, None);
        assert!(bounds.slots.is_empty());
    }
}

#[cfg(test)]
mod account_identity_compat_tests {
    use super::*;

    #[test]
    fn create_account_never_uses_the_name_as_an_identifier() {
        for name in ["Agent", "owner@example.test"] {
            let request = serde_json::json!({ "type": "createAccount", "name": name });
            assert!(serde_json::from_value::<Action>(request).is_err());
        }
    }

    #[test]
    fn create_account_accepts_only_an_identifier_and_defaults_metadata_to_empty() {
        let action: Action =
            serde_json::from_str(r#"{"type":"createAccount","accountIdentifier":"local-42"}"#)
                .unwrap();
        assert!(matches!(
            action,
            Action::CreateAccount { account_identifier, name, note }
                if account_identifier == "local-42" && name.is_empty() && note.is_empty()
        ));
    }

    #[test]
    fn update_account_does_not_treat_explicit_null_as_legacy_omission() {
        let request = serde_json::json!({
            "type": "updateAccount", "accountId": "6ee7080e-e0ba-4a70-bd01-df306c2d351f",
            "name": "", "note": "kept", "accountIdentifier": null
        });
        assert!(serde_json::from_value::<Action>(request).is_err());
    }

    #[test]
    fn update_account_accepts_legacy_omission_and_exposes_identity_fields_in_camel_case() {
        let legacy: Action = serde_json::from_str(
            r#"{"type":"updateAccount","accountId":"6ee7080e-e0ba-4a70-bd01-df306c2d351f","name":"Agent","note":"kept"}"#,
        )
        .unwrap();
        assert!(matches!(
            legacy,
            Action::UpdateAccount {
                account_identifier: None,
                ..
            }
        ));

        let updated: Action = serde_json::from_str(
            r#"{"type":"updateAccount","accountId":"6ee7080e-e0ba-4a70-bd01-df306c2d351f","name":"Agent","note":"kept","accountIdentifier":"owner@example.test"}"#,
        )
        .unwrap();
        assert!(matches!(
            updated,
            Action::UpdateAccount { account_identifier: Some(ref value), .. }
                if value == "owner@example.test"
        ));

        let account: Account = serde_json::from_str(
            r#"{"id":"6ee7080e-e0ba-4a70-bd01-df306c2d351f","name":"Agent","note":"kept","lastUsedAt":0,"tags":[],"groupName":null,"pinned":false,"sortOrder":0}"#,
        )
        .unwrap();
        assert!(account.account_identifier.is_none());
        assert!(account.avatar_data_url.is_none());
        assert!(!account.hibernated);
        let mut account = account;
        account.account_identifier = Some("owner@example.test".into());
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
        account.avatar_data_url = Some(png.into());
        let serialized = serde_json::to_value(account).unwrap();
        assert_eq!(serialized["accountIdentifier"], "owner@example.test");
        assert_eq!(serialized["avatarDataUrl"], png);
    }
}
