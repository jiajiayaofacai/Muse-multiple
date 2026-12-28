use super::{
    AppError,
    model::AccountQuota,
    registry::{self, Registry},
};
use std::collections::HashMap;
use tauri::AppHandle;

const QUOTA_MAX_AGE_MS: u64 = 5 * 60_000;

pub(super) struct QuotaProbeResult {
    pub nonce: String,
    pub state: &'static str,
    pub remaining_percent: Option<u8>,
    pub used_percent: Option<u8>,
    pub safe_message: Option<String>,
    pub plan_label: Option<String>,
    pub weekly_reset: Option<String>,
    pub extra_state: Option<&'static str>,
    pub extra_remaining_percent: Option<u8>,
    pub extra_label: Option<String>,
    pub extra_balance: Option<u64>,
    pub extra_total: Option<u64>,
    pub quota_tier: Option<&'static str>,
    pub discovered_action_id: Option<String>,
}

pub(super) fn complete(registry: &mut Registry, account: &str, tab: &str, input: &str) -> bool {
    let Some(result) = parse(input) else {
        return false;
    };
    registry.complete_quota_probe(account, tab, result)
}

fn clean_opt(fields: &HashMap<String, String>, key: &str, max_chars: usize) -> Option<String> {
    let raw = fields.get(key)?.trim();
    if raw.is_empty() || raw.chars().count() > max_chars || raw.chars().any(char::is_control) {
        return None;
    }
    Some(raw.to_owned())
}

fn valid_action_id(value: &str) -> bool {
    (32..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn parse(input: &str) -> Option<QuotaProbeResult> {
    let (nonce, fields) = super::logic::probe_fields_range(input, "muse-quota", 3, 14)?;
    const ALLOWED_KEYS: &[&str] = &[
        "state",
        "remaining",
        "code",
        "used",
        "plan",
        "reset",
        "extraState",
        "extraRemaining",
        "extraLabel",
        "extraBalance",
        "extraTotal",
        "tier",
        "actionId",
    ];
    if !fields.keys().all(|k| ALLOWED_KEYS.contains(&k.as_str())) {
        return None;
    }
    let quota = parse_fields(
        fields.get("state")?,
        fields.get("remaining")?,
        fields.get("code")?,
    )?;
    let used_percent = fields
        .get("used")
        .filter(|v| !v.is_empty())
        .and_then(|v| v.parse::<u8>().ok())
        .filter(|v| *v <= 100)
        .or_else(|| {
            quota
                .remaining_percent
                .map(|rem| 100_u8.saturating_sub(rem))
        });
    let extra_state = fields.get("extraState").and_then(|s| match s.as_str() {
        "available" => Some("available"),
        "depleted" => Some("depleted"),
        "unlimited" => Some("unlimited"),
        "unknown" => Some("unknown"),
        _ => None,
    });
    let extra_remaining_percent = fields
        .get("extraRemaining")
        .filter(|v| !v.is_empty())
        .and_then(|v| v.parse::<u8>().ok())
        .filter(|v| *v <= 100);
    let extra_balance = fields
        .get("extraBalance")
        .filter(|v| !v.is_empty())
        .and_then(|v| v.parse::<u64>().ok());
    let extra_total = fields
        .get("extraTotal")
        .filter(|v| !v.is_empty())
        .and_then(|v| v.parse::<u64>().ok());
    let extra_label = clean_opt(&fields, "extraLabel", 48);
    let plan_label = clean_opt(&fields, "plan", 48);
    let weekly_reset = clean_opt(&fields, "reset", 48);
    let explicit_tier = fields.get("tier").and_then(|s| match s.as_str() {
        "normal" => Some("normal"),
        "extra" => Some("extra"),
        "low" => Some("low"),
        "depleted" => Some("depleted"),
        "unknown" => Some("unknown"),
        _ => None,
    });
    let quota_tier = explicit_tier.or_else(|| {
        Some(compute_tier(
            quota.state,
            quota.remaining_percent,
            extra_state,
            extra_remaining_percent,
            extra_balance,
        ))
    });
    let discovered_action_id = fields
        .get("actionId")
        .filter(|id| valid_action_id(id))
        .cloned();
    Some(QuotaProbeResult {
        nonce,
        state: quota.state,
        remaining_percent: quota.remaining_percent,
        used_percent,
        safe_message: quota.safe_message,
        plan_label,
        weekly_reset,
        extra_state,
        extra_remaining_percent,
        extra_label,
        extra_balance,
        extra_total,
        quota_tier,
        discovered_action_id,
    })
}

pub(super) fn compute_tier(
    state: &str,
    remaining_percent: Option<u8>,
    extra_state: Option<&str>,
    extra_remaining_percent: Option<u8>,
    extra_balance: Option<u64>,
) -> &'static str {
    let extra_usable = matches!(extra_state, Some("available" | "unlimited"))
        || extra_remaining_percent.is_some_and(|v| v > 0)
        || extra_balance.is_some_and(|v| v > 0);
    match state {
        "unlimited" => "normal",
        "depleted" => {
            if extra_usable {
                "extra"
            } else {
                "depleted"
            }
        }
        "available" => match remaining_percent {
            Some(rem) if rem <= 15 => "low",
            _ => "normal",
        },
        _ => {
            if extra_usable {
                "extra"
            } else {
                "unknown"
            }
        }
    }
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
            "timeout" | "native_timeout" | "reauth" | "unsupported" | "network" | "quota"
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
        extra_stale: false,
        stale: false,
    })
}

pub(super) fn checking() -> AccountQuota {
    AccountQuota {
        state: "checking",
        remaining_percent: None,
        checked_at: None,
        safe_message: None,
        plan_label: None,
        used_percent: None,
        weekly_reset: None,
        weekly_reset_at: None,
        extra_state: None,
        extra_remaining_percent: None,
        extra_label: None,
        extra_balance: None,
        extra_total: None,
        quota_tier: None,
        extra_stale: false,
        stale: false,
    }
}

pub(crate) fn is_switchable_score(quota: &AccountQuota, now: u64) -> Option<u16> {
    if quota.state == "checking"
        || quota.stale
        || quota
            .checked_at
            .is_none_or(|checked| checked > now || now - checked > QUOTA_MAX_AGE_MS)
    {
        return None;
    }
    match quota.state {
        "unlimited" => Some(300),
        "available" => {
            let rem = quota.remaining_percent.unwrap_or(50);
            if rem == 0 {
                None
            } else {
                Some(100 + u16::from(rem))
            }
        }
        "depleted" => {
            let extra_usable = matches!(quota.extra_state, Some("available" | "unlimited"))
                || quota.extra_remaining_percent.is_some_and(|v| v > 0)
                || quota.extra_balance.is_some_and(|v| v > 0);
            extra_usable.then_some(50)
        }
        _ => None,
    }
}

#[cfg(test)]
fn known_remaining(quota: &AccountQuota, now: u64) -> Option<u8> {
    if quota.state == "checking"
        || quota.stale
        || quota
            .checked_at
            .is_none_or(|checked| checked > now || now - checked > QUOTA_MAX_AGE_MS)
    {
        return None;
    }
    match quota.state {
        "unlimited" => Some(101),
        "available" => quota.remaining_percent.filter(|value| *value > 0),
        "depleted" => {
            let extra_usable = matches!(quota.extra_state, Some("available" | "unlimited"))
                || quota.extra_remaining_percent.is_some_and(|v| v > 0)
                || quota.extra_balance.is_some_and(|v| v > 0);
            extra_usable.then_some(1)
        }
        _ => None,
    }
}

pub(super) fn switch_highest(app: &AppHandle) -> Result<(), AppError> {
    let (runtimes, accounts) = {
        let r = registry::lock(app)?;
        (r.snapshot.runtimes.clone(), r.snapshot.accounts.clone())
    };
    let mut highest: Option<(String, u16)> = None;
    let now = registry::now();
    for runtime in runtimes {
        if accounts
            .iter()
            .any(|a| a.id == runtime.account_id && a.hibernated)
        {
            continue;
        }
        if crate::creative::account_busy(app, &runtime.account_id)? {
            continue;
        }
        let Some(quota) = runtime.quota else {
            continue;
        };
        let Some(score) = is_switchable_score(&quota, now) else {
            continue;
        };
        if highest.as_ref().is_none_or(|(_, best)| score > *best) {
            highest = Some((runtime.account_id, score));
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
        "timeout" => "页面额度探测超时；不会据此判断账号已退出",
        "native_timeout" => "原生 25 秒未收到额度页面回执；不会据此判断账号已退出",
        "reauth" => "Muse 要求重新认证；请在该账号页面完成登录",
        "unsupported" => "当前 Muse 页面没有可识别的额度数据",
        _ => "额度查询失败；网络错误不代表账号已退出",
    };
    AccountQuota {
        state: "unknown",
        remaining_percent: None,
        checked_at: Some(registry::now()),
        safe_message: Some(safe_message.to_owned()),
        plan_label: None,
        used_percent: None,
        weekly_reset: None,
        weekly_reset_at: None,
        extra_state: None,
        extra_remaining_percent: None,
        extra_label: None,
        extra_balance: None,
        extra_total: None,
        quota_tier: Some("unknown"),
        extra_stale: false,
        stale: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn quota_result_requires_valid_nonce_state_and_remaining_value() {
        let nonce = Uuid::new_v4().to_string();
        let valid = parse(&format!(
            "muse-quota://result/{nonce}?state=available&remaining=42&code=&plan=Free+plan&reset=12%E6%9C%8827%E6%97%A5&extraLabel=31B&extraState=available&actionId=fedcba9876543210fedcba9876543210"
        ))
        .expect("valid rich quota result");
        assert_eq!(valid.nonce, nonce);
        assert_eq!(valid.remaining_percent, Some(42));
        assert_eq!(valid.plan_label.as_deref(), Some("Free plan"));
        assert_eq!(valid.weekly_reset.as_deref(), Some("12月27日"));
        assert_eq!(valid.extra_label.as_deref(), Some("31B"));
        assert_eq!(
            valid.discovered_action_id.as_deref(),
            Some("fedcba9876543210fedcba9876543210")
        );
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
        assert!(
            parse(&format!(
                "muse-quota://result/{nonce}?state=available&remaining=42&code=&evil=1"
            ))
            .is_none()
        );
    }

    #[test]
    fn depleted_weekly_with_extra_tokens_is_tier_extra_and_switchable() {
        let now = QUOTA_MAX_AGE_MS + 10;
        let q = AccountQuota {
            state: "depleted",
            remaining_percent: Some(0),
            checked_at: Some(now),
            safe_message: None,
            plan_label: None,
            used_percent: Some(100),
            weekly_reset: None,
            weekly_reset_at: None,
            extra_state: Some("available"),
            extra_remaining_percent: Some(80),
            extra_label: Some("31B".into()),
            extra_balance: None,
            extra_total: None,
            quota_tier: Some("extra"),
            extra_stale: false,
            stale: false,
        };
        assert_eq!(
            compute_tier("depleted", Some(0), Some("available"), Some(80), None),
            "extra"
        );
        assert!(is_switchable_score(&q, now).is_some());
        assert_eq!(known_remaining(&q, now), Some(1));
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
        let native_timeout = unknown("native_timeout");
        assert!(native_timeout.safe_message.unwrap().contains("25 秒"));
    }

    #[test]
    fn only_fresh_known_positive_or_unlimited_quota_is_switchable() {
        let now = QUOTA_MAX_AGE_MS + 10;
        let quota = |state, remaining_percent, checked_at| AccountQuota {
            state,
            remaining_percent,
            checked_at,
            safe_message: None,
            plan_label: None,
            used_percent: None,
            weekly_reset: None,
            weekly_reset_at: None,
            extra_state: None,
            extra_remaining_percent: None,
            extra_label: None,
            extra_balance: None,
            extra_total: None,
            quota_tier: None,
            extra_stale: false,
            stale: false,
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
