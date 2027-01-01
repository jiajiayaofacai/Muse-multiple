//! Native-only, one-shot activity checks. Never cache an idle result in the UI or registry.
use super::{
    model::{AppError, LoadState},
    registry::{self, Registry},
    studio, views,
};
use serde::Deserialize;
use std::{
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Url, Webview};

pub(super) const BUDGET: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Blocked {
    Manual,
    Studio,
    NotBackground,
    PageActive,
    Unknown,
}

impl Blocked {
    pub(super) fn error(self) -> AppError {
        let (code, message) = match self {
            Self::Manual => ("account_protected", "此账号已保持活动，请先解除保护再休眠"),
            Self::Studio => (
                "sleep_creative_task_active",
                "账号仍有创意任务运行；任务结束或状态确认前不会休眠",
            ),
            Self::NotBackground => (
                "sleep_unavailable",
                "只有后台账号可休眠；请先切换到其他账号",
            ),
            Self::PageActive => (
                "sleep_page_active",
                "网页中有草稿、附件或正在进行的工作，未休眠",
            ),
            Self::Unknown => (
                "sleep_activity_unknown",
                "无法确认所有网页均空闲，已停止休眠",
            ),
        };
        AppError::new(code, message)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signals {
    draft: bool,
    upload: bool,
    generating: bool,
}

fn receipt(raw: &str) -> Result<bool, Blocked> {
    if raw.len() > 96 || !raw.trim_start().starts_with('{') {
        return Err(Blocked::Unknown);
    }
    let bits: Signals = serde_json::from_str(raw).map_err(|_| Blocked::Unknown)?;
    Ok(bits.draft || bits.upload || bits.generating)
}

fn remaining(deadline: Instant) -> Result<Duration, Blocked> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|time| !time.is_zero())
        .ok_or(Blocked::Unknown)
}

fn sample(view: &Webview, deadline: Instant) -> Result<bool, Blocked> {
    remaining(deadline)?;
    let (tx, rx) = mpsc::sync_channel(1);
    view.eval_with_callback(include_str!("activity.js"), move |raw| {
        // Never queue the page's string, block the native callback, or accept a late result.
        let _ = tx.try_send(receipt(&raw));
    })
    .map_err(|_| Blocked::Unknown)?;
    rx.recv_timeout(remaining(deadline)?)
        .map_err(|_| Blocked::Unknown)?
}

fn allowed_route(url: &Url) -> bool {
    studio::thread_url(url) && url.query().is_none() && url.fragment().is_none()
}

pub(super) fn current_url(
    view: &Webview,
    deadline: Instant,
    allowed: fn(&Url) -> bool,
) -> Result<Url, Blocked> {
    // Wry's worker-side URL getter uses recv() without a deadline. Post only the native
    // getter to its owning thread; never wait for the worker or renderer on the UI thread.
    remaining(deadline)?;
    let (tx, rx) = mpsc::sync_channel(1);
    let handle = view.clone();
    view.run_on_main_thread(move || {
        if Instant::now() < deadline {
            let _ = tx.try_send(handle.url().ok().filter(allowed));
        }
    })
    .map_err(|_| Blocked::Unknown)?;
    let route = rx
        .recv_timeout(remaining(deadline)?)
        .ok()
        .flatten()
        .ok_or(Blocked::Unknown)?;
    remaining(deadline)?;
    Ok(route)
}

pub(super) fn confirms_blank(view: &Webview, deadline: Instant) -> bool {
    current_url(view, deadline, |url| url.as_str() == "about:blank").is_ok()
}

fn owned_tabs(r: &Registry, account: &str) -> Result<Vec<String>, Blocked> {
    r.account(account).map_err(|_| Blocked::Unknown)?;
    let rt = r
        .snapshot
        .runtimes
        .iter()
        .find(|rt| rt.account_id == account)
        .ok_or(Blocked::Unknown)?;
    if rt
        .protection_reasons
        .iter()
        .any(|reason| reason == "manual")
    {
        return Err(Blocked::Manual);
    }
    if !rt.protection_reasons.is_empty() {
        return Err(Blocked::Unknown);
    }
    if rt.lifecycle != "background" || r.snapshot.active_account_id.as_deref() == Some(account) {
        return Err(Blocked::NotBackground);
    }
    r.snapshot
        .tabs
        .iter()
        .filter(|tab| tab.account_id == account)
        .map(|tab| {
            if tab.opener_tab_id.is_some()
                || tab.purpose != "normal"
                || !matches!(tab.load_state, LoadState::Ready)
                || tab.display_url != "https://muse.ai"
                || r.tab(account, &tab.id).is_err()
                || r.snapshot
                    .tabs
                    .iter()
                    .filter(|other| other.id == tab.id)
                    .count()
                    != 1
            {
                Err(Blocked::Unknown)
            } else {
                Ok(tab.id.clone())
            }
        })
        .collect()
}

fn check_studio(app: &AppHandle, account: &str) -> Result<(), Blocked> {
    match crate::creative::account_busy(app, account) {
        Ok(false) => Ok(()),
        Ok(true) => Err(Blocked::Studio),
        Err(_) => Err(Blocked::Unknown),
    }
}

// Route equality stays native and transient; neither the route nor a view is in the receipt.
pub(super) struct CheckedTab {
    pub(super) id: String,
    pub(super) view: Webview,
    route: Url,
}

impl CheckedTab {
    pub(super) fn verify_route(&self, deadline: Instant) -> Result<(), Blocked> {
        if current_url(&self.view, deadline, allowed_route)? == self.route {
            Ok(())
        } else {
            Err(Blocked::Unknown)
        }
    }
}

fn same_set<'a>(
    r: &Registry,
    account: &str,
    revision: u64,
    expected: impl Iterator<Item = &'a str>,
) -> Result<(), Blocked> {
    // Includes same-URL reloads and a popup which appeared and disappeared during sampling.
    if r.snapshot.revision != revision
        || !owned_tabs(r, account)?
            .iter()
            .map(String::as_str)
            .eq(expected)
    {
        return Err(Blocked::Unknown);
    }
    Ok(())
}

/// Call on the existing operation worker, under BrowserState.operation, never on the UI thread.
/// `when_idle` may only inspect/change registry state; no native call while that lock is held.
/// A capacity caller can inspect with `|_, _| Ok(())`; this does not rank or evict anything.
pub(super) fn check<T>(
    app: &AppHandle,
    account: &str,
    deadline: Instant,
    when_idle: impl FnOnce(&mut Registry, Vec<CheckedTab>) -> Result<T, Blocked>,
) -> Result<T, Blocked> {
    let deadline = deadline.min(Instant::now() + BUDGET);
    remaining(deadline)?;
    let (revision, ids) = {
        let r = registry::lock(app).map_err(|_| Blocked::Unknown)?;
        (r.snapshot.revision, owned_tabs(&r, account)?)
    };
    check_studio(app, account)?;
    let mut tabs = Vec::with_capacity(ids.len());
    let mut active = false;
    for id in ids {
        remaining(deadline)?;
        let view = views::get(app, account, &id).map_err(|_| Blocked::Unknown)?;
        let route = current_url(&view, deadline, allowed_route)?;
        let current = registry::lock(app)
            .map_err(|_| Blocked::Unknown)?
            .snapshot
            .revision;
        if current != revision {
            return Err(Blocked::Unknown);
        }
        active |= sample(&view, deadline)?;
        tabs.push(CheckedTab { id, view, route });
    }
    // Recheck even the first tab after the *last* receipt (including same-origin SPA moves).
    for tab in &tabs {
        tab.verify_route(deadline)?;
    }
    check_studio(app, account)?;
    let mut r = registry::lock(app).map_err(|_| Blocked::Unknown)?;
    same_set(
        &r,
        account,
        revision,
        tabs.iter().map(|tab| tab.id.as_str()),
    )?;
    remaining(deadline)?;
    if active {
        return Err(Blocked::PageActive);
    }
    when_idle(&mut r, tabs)
}

/// Reserve the entire checked set in the final registry critical section, before any native close.
pub(super) fn reserve(r: &mut Registry, account: &str, ids: &[&str]) -> Result<(), Blocked> {
    for (i, id) in ids.iter().enumerate() {
        if !matches!(r.begin_close(account, id), Ok(true)) {
            for marked in &ids[..i] {
                r.cancel_close(account, marked);
            }
            return Err(Blocked::Unknown);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::model::{Account, Tab};

    const A: &str = "10000000-0000-4000-8000-000000000001";
    const B: &str = "10000000-0000-4000-8000-000000000002";
    const T: &str = "20000000-0000-4000-8000-000000000001";
    const U: &str = "20000000-0000-4000-8000-000000000002";
    const V: &str = "20000000-0000-4000-8000-000000000003";

    fn fixture() -> Registry {
        let accounts = [A, B]
            .map(|id| Account {
                id: id.into(),
                name: "synthetic".into(),
                note: String::new(),
                last_used_at: 0,
                account_identifier: None,
                avatar_data_url: None,
                tags: vec![],
                group_name: None,
                pinned: false,
                sort_order: 0,
                hibernated: false,
                last_quota_summary: None,
            })
            .into();
        let mut r = Registry::new(accounts);
        for (owner, id) in [(A, T), (A, U), (B, V)] {
            r.snapshot.tabs.push(Tab {
                id: id.into(),
                account_id: owner.into(),
                opener_tab_id: None,
                purpose: "normal",
                group_id: None,
                title: String::new(),
                display_url: "https://muse.ai".into(),
                load_state: LoadState::Ready,
                load_started_at: None,
                load_stage: None,
                load_error_code: None,
                can_go_back: false,
                can_go_forward: false,
            });
            r.opened.insert(owner.into());
            r.select(owner, Some(id.into()));
        }
        r
    }

    #[test]
    fn only_three_boolean_fields_form_a_receipt() {
        let idle = r#"{"draft":false,"upload":false,"generating":false}"#;
        assert_eq!(receipt(idle), Ok(false));
        for flag in ["draft", "upload", "generating"] {
            let raw = idle.replace(&format!("\"{flag}\":false"), &format!("\"{flag}\":true"));
            assert_eq!(receipt(&raw), Ok(true));
        }
        for raw in [
            "null",
            "false",
            r#"[false,false,false]"#,
            r#"{"draft":false,"upload":false}"#,
            r#"{"draft":"synthetic","upload":false,"generating":false}"#,
            r#"{"draft":false,"upload":false,"generating":false,"extra":"synthetic"}"#,
            r#"{"draft":true,"draft":false,"upload":false,"generating":false}"#,
        ] {
            assert_eq!(receipt(raw), Err(Blocked::Unknown));
        }
        assert_eq!(
            receipt(&format!("{}{idle}", " ".repeat(96))),
            Err(Blocked::Unknown)
        );
    }

    #[test]
    fn only_unadorned_native_thread_routes_pass_and_an_expired_budget_never_resets() {
        for target in ["https://muse.ai/thread/new", "https://muse.ai/thread/A_b-1"] {
            assert!(allowed_route(&Url::parse(target).unwrap()));
        }
        for target in [
            "https://muse.ai/",
            "https://muse.ai/auth",
            "https://muse.ai/thread/new/other",
            "https://muse.ai/thread/%2F",
            "https://muse.ai/thread/new?",
            "https://muse.ai/thread/new#synthetic",
            "https://muse.ai:444/thread/new",
            "https://synthetic@muse.ai/thread/new",
            "https://muse.ai.example/thread/new",
            "http://muse.ai/thread/new",
        ] {
            assert!(!allowed_route(&Url::parse(target).unwrap()));
        }
        let end = Instant::now();
        for _ in 0..100 {
            assert_eq!(remaining(end), Err(Blocked::Unknown));
        }
    }

    #[test]
    fn each_owned_tab_must_be_ready_and_unambiguous() {
        let mut r = fixture();
        let revision = r.snapshot.revision;
        assert_eq!(same_set(&r, A, revision, [T, U].into_iter()), Ok(()));
        assert_eq!(
            same_set(&r, A, revision, [T, V].into_iter()),
            Err(Blocked::Unknown)
        );
        assert_eq!(owned_tabs(&r, B), Err(Blocked::NotBackground));
        r.snapshot.tabs[2].opener_tab_id = Some(T.into());
        assert!(owned_tabs(&r, A).is_ok()); // Another account's unknown tab isn't sampled.
        r.snapshot.tabs[1].load_state = LoadState::Loading;
        assert_eq!(owned_tabs(&r, A), Err(Blocked::Unknown));
        r.snapshot.tabs[1].load_state = LoadState::Ready;
        r.snapshot.tabs[1].opener_tab_id = Some(T.into());
        assert_eq!(owned_tabs(&r, A), Err(Blocked::Unknown));
        r.snapshot.tabs[1].opener_tab_id = None;
        r.snapshot.tabs[2].id = T.into();
        assert_eq!(owned_tabs(&r, A), Err(Blocked::Unknown));
    }

    #[test]
    fn reload_pin_or_changed_membership_invalidates_the_checked_set() {
        let mut r = fixture();
        let revision = r.snapshot.revision;
        r.snapshot.tabs[0].account_id = B.into();
        assert_eq!(
            same_set(&r, A, revision, [T, U].into_iter()),
            Err(Blocked::Unknown)
        );
        r.snapshot.tabs[0].account_id = A.into();
        r.changed(); // Native navigation/load callbacks advance revision even for the same URL.
        assert_eq!(
            same_set(&r, A, revision, [T, U].into_iter()),
            Err(Blocked::Unknown)
        );
        r.set_keep_awake(A, true).unwrap();
        assert_eq!(owned_tabs(&r, A), Err(Blocked::Manual));
        r.set_keep_awake(A, false).unwrap();
        assert!(owned_tabs(&r, A).is_ok());
    }

    #[test]
    fn reservation_is_all_or_nothing_and_blocks_late_popups() {
        let mut r = fixture();
        assert_eq!(reserve(&mut r, A, &[T, V]), Err(Blocked::Unknown));
        assert!(r.tab(A, T).is_ok());
        assert!(r.tab(B, V).is_ok());
        r.begin_close(A, U).unwrap();
        assert_eq!(reserve(&mut r, A, &[T, U]), Err(Blocked::Unknown));
        assert!(r.tab(A, T).is_ok());
        assert_eq!(r.tab(A, U).unwrap_err().code, "tab_closing");
        r.cancel_close(A, U);
        reserve(&mut r, A, &[T, U]).unwrap();
        assert_eq!(r.tab(A, T).unwrap_err().code, "tab_closing");
        assert_eq!(r.tab(A, U).unwrap_err().code, "tab_closing");
        const POPUP: &str = "20000000-0000-4000-8000-000000000004";
        let popup = r.register_popup(A, T, POPUP, "about:blank".into());
        assert_eq!(popup.unwrap_err().code, "tab_closing");
        assert!(r.tab(B, V).is_ok());
    }
}
