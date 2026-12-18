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
    pub title: String,
    pub display_url: String,
    pub load_state: LoadState,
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
    DetectAccountProfile {
        account_id: String,
        tab_id: String,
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
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContentBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub visible: bool,
    pub layout_seq: u64,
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
        // Native errors may contain full URLs or disk paths; never send their text.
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
        assert!(
            serde_json::from_str::<ProxySettings>(
                r#"{"enabled":true,"scheme":"http","host":"localhost","port":80,"bypass":"*"}"#
            )
            .is_err()
        );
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
        let mut account = account;
        account.account_identifier = Some("owner@example.test".into());
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
        account.avatar_data_url = Some(png.into());
        let serialized = serde_json::to_value(account).unwrap();
        assert_eq!(serialized["accountIdentifier"], "owner@example.test");
        assert_eq!(serialized["avatarDataUrl"], png);
    }
}
