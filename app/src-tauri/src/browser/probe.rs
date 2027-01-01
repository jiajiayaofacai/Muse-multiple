use super::{
    AppError,
    registry::{self, Registry},
    views,
};
use std::{thread, time::Duration};
use tauri::AppHandle;
use uuid::Uuid;

const SCRIPT: &str = include_str!("account-probe.js");
const AUTO_APPROVE_SCRIPT: &str = include_str!("auto-approve.js");

/// Session, profile, quota, wake, onetap and profile sync probes.
#[derive(Clone, Copy)]
pub(super) enum Probe {
    Session,
    KeepAlive,
    Profile,
    Quota,
    Wake,
    OneTap,
    SyncProfile,
}

impl Probe {
    fn mode(self) -> &'static str {
        match self {
            Probe::Session => "session",
            Probe::KeepAlive => "keepalive",
            Probe::Profile | Probe::SyncProfile => "profile",
            Probe::Quota => "quota",
            Probe::Wake => "wake",
            Probe::OneTap => "onetap",
        }
    }

    /// The page script answers before this; the native deadline only covers a page that never answers.
    fn timeout(self) -> Duration {
        match self {
            Probe::Session => Duration::from_secs(15),
            Probe::KeepAlive => Duration::from_secs(18),
            Probe::Profile | Probe::SyncProfile => Duration::from_secs(20),
            Probe::Quota => Duration::from_secs(25),
            Probe::Wake => Duration::from_secs(20),
            Probe::OneTap => Duration::from_secs(22),
        }
    }
}

pub(super) fn is_auth_or_challenge_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    const AUTH_PREFIXES: &[&str] = &[
        "/login",
        "/auth",
        "/signin",
        "/sign-in",
        "/verify",
        "/checkpoint",
        "/oauth",
        "/challenge",
        "/sso",
    ];
    lower.split('/').filter(|seg| !seg.is_empty()).any(|seg| {
        let candidate = format!("/{seg}");
        AUTH_PREFIXES
            .iter()
            .any(|prefix| candidate == *prefix || candidate.starts_with(&format!("{prefix}-")))
    })
}

pub(super) fn probe(
    app: &AppHandle,
    account: &str,
    tab: &str,
    kind: Probe,
) -> Result<(), AppError> {
    let view = views::get(app, account, tab)?;
    let current = view.url().map_err(AppError::native)?;
    if current.origin().ascii_serialization() != "https://muse.ai"
        || !current.username().is_empty()
        || current.password().is_some()
    {
        return Err(AppError::new(
            "probe_wrong_page",
            "请先在该账号打开 Muse 主站标签",
        ));
    }
    if matches!(
        kind,
        Probe::Quota
            | Probe::KeepAlive
            | Probe::Profile
            | Probe::SyncProfile
            | Probe::Wake
            | Probe::OneTap
    ) && is_auth_or_challenge_path(current.path())
    {
        return Err(AppError::new(
            "probe_auth_page",
            "当前处于登录或安全验证页面，已暂停自动探测以减少风控干扰",
        ));
    }
    let nonce = Uuid::new_v4().to_string();
    {
        let mut registry = registry::lock(app)?;
        match kind {
            Probe::Session | Probe::KeepAlive | Probe::Wake | Probe::OneTap => {
                registry.begin_session_probe(account, tab, &nonce)?
            }
            Probe::Profile | Probe::SyncProfile => {
                registry.begin_profile_probe(account, tab, &nonce)?
            }
            Probe::Quota => registry.begin_quota_probe(account, tab, &nonce)?,
        }
    }
    let fail = move |r: &mut Registry, account: &str, tab: &str, nonce: &str, code| match kind {
        Probe::Session | Probe::KeepAlive | Probe::Wake | Probe::OneTap => {
            r.fail_session_probe(account, tab, nonce, code)
        }
        Probe::Profile | Probe::SyncProfile => r.fail_profile_probe(account, tab, nonce, code),
        Probe::Quota => r.fail_quota_probe(account, tab, nonce, code),
    };
    let cached = if matches!(kind, Probe::Quota) {
        let candidate = super::shared_action_id(app);
        if (32..=64).contains(&candidate.len())
            && candidate
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            candidate
        } else {
            String::new()
        }
    } else {
        String::new()
    };
    if let Err(error) = view.eval(format!(
        "{SCRIPT}('{nonce}', '{}', '{cached}');",
        kind.mode()
    )) {
        if let Ok(mut registry) = registry::lock(app) {
            fail(&mut registry, account, tab, &nonce, "network");
        }
        return Err(AppError::native(error));
    }
    let (app, account, tab) = (app.clone(), account.to_owned(), tab.to_owned());
    let timeout_code = if matches!(kind, Probe::Quota) {
        "native_timeout"
    } else {
        "timeout"
    };
    thread::spawn(move || {
        thread::sleep(kind.timeout());
        if registry::lock(&app)
            .is_ok_and(|mut r| fail(&mut r, &account, &tab, &nonce, timeout_code))
        {
            let _ = views::emit(&app);
        }
    });
    Ok(())
}

pub(super) fn apply_auto_approve(app: &AppHandle, account: &str, tab: &str, level: u8) {
    let clamped = level.min(3);
    if clamped == 0 {
        return;
    }
    if let Ok(view) = views::get(app, account, tab) {
        let _ = view.eval(format!("{AUTO_APPROVE_SCRIPT}({clamped});"));
    }
}

/// A structural diagnostic of what the page itself requested: path names and key names only.
pub(super) fn diagnose(app: &AppHandle, account: &str, tab: &str) -> Result<(), AppError> {
    let view = views::get(app, account, tab)?;
    let current = view.url().map_err(AppError::native)?;
    if current.origin().ascii_serialization() != "https://muse.ai" {
        return Err(AppError::new(
            "probe_wrong_page",
            "请先在该账号打开 Muse 主站标签",
        ));
    }
    let nonce = Uuid::new_v4().to_string();
    view.eval(format!("{SCRIPT}('{nonce}', 'diagnose');"))
        .map_err(AppError::native)
}

#[cfg(test)]
mod tests {
    use super::is_auth_or_challenge_path;

    #[test]
    fn auth_or_challenge_path_matches_sensitive_routes_only() {
        for path in [
            "/login",
            "/auth/callback",
            "/signin",
            "/sign-in",
            "/verify/code",
            "/checkpoint",
            "/oauth/start",
            "/challenge",
            "/sso/meta",
            "/LOGIN/step",
        ] {
            assert!(
                is_auth_or_challenge_path(path),
                "expected auth match: {path}"
            );
        }
        for path in [
            "/",
            "/thread/new",
            "/thread/abc-123",
            "/author/profile",
            "/billing",
        ] {
            assert!(
                !is_auth_or_challenge_path(path),
                "unexpected auth match: {path}"
            );
        }
    }
}
