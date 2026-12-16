//! Serial background probe for every account: hidden views, no UI, redacted report.
use super::model::{AccountQuota, Runtime};
use serde::Serialize;

pub(crate) const FLAG: &str = "--probe-all";
pub(crate) const REPORT_FILE: &str = "background-probe-report.json";
pub(super) const PURPOSE: &str = "background-probe";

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

pub(crate) fn requested<I, S>(_args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    unimplemented!("RED: background probe flag detection")
}

pub(super) fn continue_after_session(_session: &str) -> bool {
    unimplemented!("RED: session gate for profile and quota reads")
}

pub(super) fn known_quota(_state: &str) -> bool {
    unimplemented!("RED: known quota states")
}

pub(super) fn failure_code(_session: &str, _profile: &str, _quota: &str) -> Option<&'static str> {
    unimplemented!("RED: status derived failure reason")
}

pub(super) fn entry(
    _index: usize,
    _runtime: &Runtime,
    _step: Option<&'static str>,
) -> AccountReport {
    unimplemented!("RED: redacted account report entry")
}

impl Report {
    pub(super) fn from_entries(_accounts: Vec<AccountReport>) -> Self {
        unimplemented!("RED: report aggregation")
    }

    pub(crate) fn exit_code(&self) -> i32 {
        unimplemented!("RED: exit code")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runtime(session: &'static str, profile: &'static str, quota: Option<AccountQuota>) -> Runtime {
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
        }
    }

    fn quota(state: &'static str, remaining_percent: Option<u8>) -> AccountQuota {
        AccountQuota {
            state,
            remaining_percent,
            checked_at: Some(1),
            safe_message: None,
        }
    }

    #[test]
    fn only_the_exact_flag_starts_a_background_probe() {
        assert!(requested(["--probe-all"]));
        assert!(requested(["muse-multiple.exe", "--probe-all"]));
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
            let report = entry(1, &runtime(session, profile, Some(quota(state, None))), None);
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
        let bad = runtime("reauthRequired", "unavailable", Some(quota("unknown", None)));
        let report = Report::from_entries(vec![entry(1, &good, None), entry(2, &bad, None)]);
        assert_eq!(report.total, 2);
        assert_eq!(report.succeeded, 1);
        assert_eq!(report.exit_code(), 1);
        assert_eq!(Report::from_entries(vec![entry(1, &good, None)]).exit_code(), 0);
        assert_eq!(Report::from_entries(Vec::new()).exit_code(), 1);
        let json = serde_json::to_string(&report).unwrap();
        for secret in [good.account_id.as_str(), "合成账号", "data:image/png"] {
            assert!(!json.contains(secret), "{secret}");
        }
        assert!(json.contains("\"index\":1") && json.contains("\"index\":2"));
        assert!(json.contains("\"quotaRemainingPercent\":42"));
    }
}
