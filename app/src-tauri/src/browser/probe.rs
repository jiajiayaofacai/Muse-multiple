use super::{
    AppError,
    registry::{self, Registry},
    views,
};
use std::{thread, time::Duration};
use tauri::AppHandle;
use uuid::Uuid;

const SCRIPT: &str = include_str!("account-probe.js");

/// Session, profile and quota are separate probes: each has its own receipt, deadline and pending entry.
#[derive(Clone, Copy)]
pub(super) enum Probe {
    Session,
    Profile,
    Quota,
}

impl Probe {
    fn mode(self) -> &'static str {
        match self {
            Probe::Session => "session",
            Probe::Profile => "profile",
            Probe::Quota => "quota",
        }
    }

    /// The page script answers before this; the native deadline only covers a page that never answers.
    fn timeout(self) -> Duration {
        match self {
            Probe::Session => Duration::from_secs(15),
            Probe::Profile => Duration::from_secs(20),
            Probe::Quota => Duration::from_secs(25),
        }
    }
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
    let nonce = Uuid::new_v4().to_string();
    {
        let mut registry = registry::lock(app)?;
        match kind {
            Probe::Session => registry.begin_session_probe(account, tab, &nonce)?,
            Probe::Profile => registry.begin_profile_probe(account, tab, &nonce)?,
            Probe::Quota => registry.begin_quota_probe(account, tab, &nonce)?,
        }
    }
    let fail = move |r: &mut Registry, account: &str, tab: &str, nonce: &str, code| match kind {
        Probe::Session => r.fail_session_probe(account, tab, nonce, code),
        Probe::Profile => r.fail_profile_probe(account, tab, nonce, code),
        Probe::Quota => r.fail_quota_probe(account, tab, nonce, code),
    };
    if let Err(error) = view.eval(format!("{SCRIPT}('{nonce}', '{}');", kind.mode())) {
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
