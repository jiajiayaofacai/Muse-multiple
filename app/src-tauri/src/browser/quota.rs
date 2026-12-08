use super::{
    AppError,
    model::AccountQuota,
    registry::{self, Registry},
    views,
};
use std::{thread, time::Duration};
use tauri::AppHandle;
use uuid::Uuid;

const QUOTA_MAX_AGE_MS: u64 = 5 * 60_000;
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) struct QuotaProbeResult {
    pub nonce: String,
    pub state: &'static str,
    pub remaining_percent: Option<u8>,
    pub safe_message: Option<String>,
}

const SCRIPT: &str = include_str!("account-probe.js");

pub(super) enum Probe {
    Account,
    Quota,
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
    let full = matches!(kind, Probe::Account);
    {
        let mut registry = registry::lock(app)?;
        if full {
            registry.begin_session_probe(account, tab, &nonce)?;
        } else {
            registry.begin_quota_probe(account, tab, &nonce)?;
        }
    }
    let fail = move |r: &mut Registry, account: &str, tab: &str, nonce: &str, code| {
        if full {
            r.fail_session_probe(account, tab, nonce, code)
        } else {
            r.fail_quota_probe(account, tab, nonce, code)
        }
    };
    if let Err(error) = view.eval(format!("{SCRIPT}('{nonce}', {full});")) {
        if let Ok(mut registry) = registry::lock(app) {
            fail(&mut registry, account, tab, &nonce, "network");
        }
        return Err(AppError::native(error));
    }
    let (app, account, tab) = (app.clone(), account.to_owned(), tab.to_owned());
    thread::spawn(move || {
        thread::sleep(PROBE_TIMEOUT);
        if registry::lock(&app).is_ok_and(|mut r| fail(&mut r, &account, &tab, &nonce, "timeout")) {
            let _ = views::emit(&app);
        }
    });
    Ok(())
}
pub(super) fn complete(registry: &mut Registry, account: &str, tab: &str, input: &str) -> bool {
    let Some(result) = parse(input) else {
        return false;
    };
    registry.complete_quota_probe(account, tab, result)
}

fn parse(input: &str) -> Option<QuotaProbeResult> {
    let (nonce, fields) = super::logic::probe_fields(input, "muse-quota", 3)?;
    let quota = parse_fields(
        fields.get("state")?,
        fields.get("remaining")?,
        fields.get("code")?,
    )?;
    Some(QuotaProbeResult {
        nonce,
        state: quota.state,
        remaining_percent: quota.remaining_percent,
        safe_message: quota.safe_message,
    })
}

pub(super) fn parse_fields(state: &str, remaining: &str, code: &str) -> Option<AccountQuota> {
    let state = match state {
        "available" => "available",
        "unlimited" => "unlimited",
        "depleted" => "depleted",
        "unknown" => "unknown",
        _ => return None,
    };
    let remaining_percent = if remaining.is_empty() {
        None
    } else {
        let value = remaining.parse::<u8>().ok()?;
        if value > 100 {
            return None;
        }
        Some(value)
    };
    if state == "available" && remaining_percent == Some(0)
        || state == "depleted" && remaining_percent != Some(0)
        || state == "unlimited" && remaining_percent.is_some()
        || state == "unknown" && remaining_percent.is_some()
    {
        return None;
    }
    if !code.is_empty() && state != "unknown" {
        return None;
    }
    let safe_message = if code.is_empty() {
        None
    } else {
        if !matches!(
            code,
            "timeout" | "reauth" | "unsupported" | "network" | "quota"
        ) {
            return None;
        }
        unknown(code).safe_message
    };
    Some(AccountQuota {
        state,
        remaining_percent,
        checked_at: Some(registry::now()),
        safe_message,
    })
}

pub(super) fn checking() -> AccountQuota {
    AccountQuota {
        state: "checking",
        remaining_percent: None,
        checked_at: None,
        safe_message: None,
    }
}

fn known_remaining(quota: &AccountQuota, now: u64) -> Option<u8> {
    if quota.state == "checking"
        || quota
            .checked_at
            .is_none_or(|checked| checked > now || now - checked > QUOTA_MAX_AGE_MS)
    {
        return None;
    }
    match quota.state {
        "unlimited" => Some(101),
        "available" => quota.remaining_percent.filter(|value| *value > 0),
        _ => None,
    }
}

pub(super) fn switch_highest(app: &AppHandle) -> Result<(), AppError> {
    let runtimes = registry::lock(app)?.snapshot.runtimes.clone();
    let mut highest: Option<(String, u8)> = None;
    for runtime in runtimes {
        if crate::creative::account_busy(app, &runtime.account_id)? {
            continue;
        }
        let Some(quota) = runtime.quota else {
            continue;
        };
        let Some(remaining) = known_remaining(&quota, registry::now()) else {
            continue;
        };
        if highest.as_ref().is_none_or(|(_, best)| remaining > *best) {
            highest = Some((runtime.account_id, remaining));
        }
    }
    let target = highest.map(|(account, _)| account).ok_or_else(|| {
        AppError::new(
            "quota_unavailable",
            "没有未过期、已知且可切换的额度；先刷新额度",
        )
    })?;
    super::actions::activate_for_quota(app, &target)
}

pub(super) fn unknown(code: &str) -> AccountQuota {
    let safe_message = match code {
        "timeout" => "额度查询超时；不会据此判断账号已退出",
        "reauth" => "Muse 要求重新认证；请在该账号页面完成登录",
        "unsupported" => "当前 Muse 页面没有可识别的额度数据",
        _ => "额度查询失败；网络错误不代表账号已退出",
    };
    AccountQuota {
        state: "unknown",
        remaining_percent: None,
        checked_at: Some(registry::now()),
        safe_message: Some(safe_message.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quota_result_requires_valid_nonce_state_and_remaining_value() {
        let nonce = Uuid::new_v4().to_string();
        let valid = parse(&format!(
            "muse-quota://result/{nonce}?state=available&remaining=42&code="
        ))
        .expect("valid synthetic quota result");
        assert_eq!(valid.nonce, nonce);
        assert_eq!(valid.remaining_percent, Some(42));
        assert!(
            parse(&format!(
                "muse-quota://result/{nonce}?state=available&remaining=0&code="
            ))
            .is_none()
        );
        assert!(
            parse(&format!(
                "muse-quota://result/{nonce}?state=depleted&remaining=20&code="
            ))
            .is_none()
        );
        assert!(
            parse(&format!(
                "muse-quota://result/{nonce}?state=unknown&remaining=20&code="
            ))
            .is_none()
        );
        assert!(parse("https://muse.ai/result?state=available&remaining=42&code=").is_none());
        assert!(
            parse("muse-quota://result/not-a-uuid?state=available&remaining=42&code=").is_none()
        );
    }

    #[test]
    fn quota_failures_remain_unknown_and_do_not_imply_logout() {
        let quota = unknown("timeout");
        assert_eq!(quota.state, "unknown");
        assert_eq!(quota.remaining_percent, None);
        assert!(
            quota
                .safe_message
                .as_deref()
                .is_some_and(|message| message.contains("不会据此判断账号已退出"))
        );
    }
    #[test]
    fn only_fresh_known_positive_or_unlimited_quota_is_switchable() {
        let now = QUOTA_MAX_AGE_MS + 10;
        let quota = |state, remaining_percent, checked_at| AccountQuota {
            state,
            remaining_percent,
            checked_at,
            safe_message: None,
        };
        assert_eq!(
            known_remaining(&quota("available", Some(42), Some(now)), now),
            Some(42)
        );
        assert_eq!(
            known_remaining(
                &quota("available", Some(20), Some(now - QUOTA_MAX_AGE_MS)),
                now
            ),
            Some(20)
        );
        assert_eq!(
            known_remaining(&quota("unlimited", None, Some(now)), now),
            Some(101)
        );
        assert_eq!(
            known_remaining(&quota("available", Some(0), Some(now)), now),
            None
        );
        assert_eq!(
            known_remaining(&quota("depleted", Some(0), Some(now)), now),
            None
        );
        assert_eq!(
            known_remaining(&quota("unknown", None, Some(now)), now),
            None
        );
        assert_eq!(known_remaining(&quota("checking", None, None), now), None);
        assert_eq!(
            known_remaining(
                &quota("available", Some(80), Some(now - QUOTA_MAX_AGE_MS - 1)),
                now
            ),
            None
        );
        assert_eq!(
            known_remaining(&quota("available", Some(80), None), now),
            None
        );
    }
}
