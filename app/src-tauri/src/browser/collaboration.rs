//! Explicit single-recipient delivery. Unknown attempts are never retried automatically.
use super::{
    AppError, activity,
    model::LoadState,
    registry::{self, Registry},
    storage, studio, views,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::Path,
    sync::{Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Url, Webview};
use uuid::Uuid;

const TTL: u64 = 120_000;
const LEDGER: &str = "collaboration-attempts.json";
const MAX_LEDGER: usize = 512;
#[derive(Default)]
pub(crate) struct DeliveryState(Mutex<HashMap<String, Pending>>);
#[derive(Clone)]
struct Pending {
    id: String,
    group_id: String,
    account_id: String,
    account_name: String,
    tab_id: String,
    path: String,
    navigation_version: u64,
    message: String,
    prompt: String,
    expires_at: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeliveryPreview {
    id: String,
    account_id: String,
    account_name: String,
    tab_id: String,
    destination: String,
    prompt: String,
    expires_at: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeliveryResult {
    id: String,
    status: &'static str,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Attempt {
    id: String,
    at: u64,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ledger {
    version: u32,
    attempts: Vec<Attempt>,
}
fn stale() -> AppError {
    AppError::new(
        "group_delivery_stale",
        "账号、标签、页面或预览已变化／过期；没有重新投递。",
    )
}
fn unknown() -> AppError {
    AppError::new(
        "group_delivery_unknown",
        "本次投递结果未知，请到原账号核对；不会自动重发。",
    )
}
fn route(url: &Url) -> bool {
    studio::thread_url(url) && url.query().is_none() && url.fragment().is_none()
}
fn eligible(r: &Registry, account: &str, tab: &str) -> Result<(), AppError> {
    r.account(account)?;
    let page = &r.snapshot.tabs[r.tab(account, tab)?];
    let runtime = r
        .snapshot
        .runtimes
        .iter()
        .find(|item| item.account_id == account)
        .ok_or_else(stale)?;
    if page.purpose != "normal"
        || page.opener_tab_id.is_some()
        || !matches!(page.load_state, LoadState::Ready)
        || runtime.active_tab_id.as_deref() != Some(tab)
        || runtime.session_status == "reauthRequired"
        || page.display_url != "https://muse.ai"
    {
        return Err(stale());
    }
    Ok(())
}
fn verify(r: &Registry, pending: &Pending, clock: u64) -> Result<(), AppError> {
    eligible(r, &pending.account_id, &pending.tab_id)?;
    if clock >= pending.expires_at
        || r.navigation_version(&pending.tab_id) != pending.navigation_version
    {
        return Err(stale());
    }
    Ok(())
}
fn claim(root: &Path, id: &str, clock: u64) -> Result<(), AppError> {
    let path = root.join(LEDGER);
    let mut ledger = match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ledger {
            version: 1,
            attempts: vec![],
        },
        Err(_) => return Err(AppError::storage()),
        Ok(metadata) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    return Err(AppError::storage());
                }
            }
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || metadata.len() > 128 * 1024
            {
                return Err(AppError::storage());
            }
            let mut bytes = Vec::new();
            fs::File::open(&path)
                .map_err(|_| AppError::storage())?
                .take(128 * 1024 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| AppError::storage())?;
            if bytes.len() > 128 * 1024 {
                return Err(AppError::storage());
            }
            serde_json::from_slice::<Ledger>(&bytes).map_err(|_| AppError::storage())?
        }
    };
    if ledger.version != 1
        || ledger.attempts.len() > MAX_LEDGER
        || ledger
            .attempts
            .iter()
            .any(|item| !super::valid_uuid(&item.id))
    {
        return Err(AppError::storage());
    }
    if !super::valid_uuid(id) || ledger.attempts.iter().any(|item| item.id == id) {
        return Err(stale());
    }
    // Removed attempts cannot be replayed: their pending data was consumed and is not persisted.
    if ledger.attempts.len() == MAX_LEDGER {
        ledger.attempts.remove(0);
    }
    ledger.attempts.push(Attempt {
        id: id.into(),
        at: clock,
    });
    storage::save_atomic(
        root,
        LEDGER,
        &serde_json::to_vec(&ledger).map_err(|_| AppError::storage())?,
    )
}
fn eval(view: &Webview, script: String, deadline: Instant) -> Result<String, AppError> {
    let budget = deadline
        .checked_duration_since(Instant::now())
        .ok_or_else(unknown)?;
    let (tx, rx) = mpsc::sync_channel(1);
    view.eval_with_callback(script, move |raw| {
        let value = (raw.len() <= 128)
            .then(|| serde_json::from_str::<String>(&raw).ok())
            .flatten();
        let _ = tx.try_send(value);
    })
    .map_err(|_| unknown())?;
    rx.recv_timeout(budget.min(Duration::from_secs(2)))
        .ok()
        .flatten()
        .ok_or_else(unknown)
}
#[tauri::command]
pub(crate) async fn group_delivery_prepare(
    webview: Webview,
    app: AppHandle,
    group_id: String,
    account_id: String,
    message: String,
    expected_prompt: String,
) -> Result<DeliveryPreview, AppError> {
    crate::authorize(&webview)?;
    if expected_prompt.len() > 64 * 1024 {
        return Err(stale());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (_workspace, _features) = super::feature_change_operation(&app)?;
        let content = crate::feature_store::checked_group_message(
            &app,
            &group_id,
            &account_id,
            &message,
            &expected_prompt,
        )?;
        let (tab_id, version) = {
            let r = registry::lock(&app)?;
            let tab = r
                .snapshot
                .runtimes
                .iter()
                .find(|item| item.account_id == account_id)
                .and_then(|item| item.active_tab_id.clone())
                .ok_or_else(stale)?;
            eligible(&r, &account_id, &tab)?;
            let version = r.navigation_version(&tab);
            (tab, version)
        };
        if crate::creative::account_busy(&app, &account_id)? {
            return Err(stale());
        }
        let view = views::get(&app, &account_id, &tab_id)?;
        let url = activity::current_url(&view, Instant::now() + activity::BUDGET, route)
            .map_err(|_| stale())?;
        let pending = Pending {
            id: Uuid::new_v4().to_string(),
            group_id,
            account_id,
            account_name: content.account_name,
            tab_id,
            path: url.path().into(),
            navigation_version: version,
            message,
            prompt: content.prompt,
            expires_at: super::now().saturating_add(TTL),
        };
        verify(&*registry::lock(&app)?, &pending, super::now())?;
        let result = DeliveryPreview {
            id: pending.id.clone(),
            account_id: pending.account_id.clone(),
            account_name: pending.account_name.clone(),
            tab_id: pending.tab_id.clone(),
            destination: format!("https://muse.ai{}", pending.path),
            prompt: pending.prompt.clone(),
            expires_at: pending.expires_at,
        };
        let state = app.state::<DeliveryState>();
        let mut waiting = state.0.lock().map_err(|_| stale())?;
        waiting.retain(|_, item| item.expires_at > super::now());
        if waiting.len() >= 60 {
            return Err(stale());
        }
        waiting.insert(pending.id.clone(), pending);
        Ok(result)
    })
    .await
    .map_err(|_| unknown())?
}
#[tauri::command]
pub(crate) async fn group_delivery_send(
    webview: Webview,
    app: AppHandle,
    delivery_id: String,
    confirmed: bool,
) -> Result<DeliveryResult, AppError> {
    crate::authorize(&webview)?;
    if !confirmed || !super::valid_uuid(&delivery_id) {
        return Err(stale());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (_workspace, _features) = super::feature_change_operation(&app)?;
        // Taking the pending value prevents a second sender, even when a later check rejects it.
        let pending = app
            .state::<DeliveryState>()
            .0
            .lock()
            .map_err(|_| stale())?
            .remove(&delivery_id)
            .ok_or_else(stale)?;
        let content = crate::feature_store::checked_group_message(
            &app,
            &pending.group_id,
            &pending.account_id,
            &pending.message,
            &pending.prompt,
        )?;
        if content.account_name != pending.account_name
            || crate::creative::account_busy(&app, &pending.account_id)?
        {
            return Err(stale());
        }
        verify(&*registry::lock(&app)?, &pending, super::now())?;
        let view = views::get(&app, &pending.account_id, &pending.tab_id)?;
        let deadline = Instant::now() + Duration::from_secs(2);
        let url = activity::current_url(&view, deadline, route).map_err(|_| stale())?;
        if url.path() != pending.path {
            return Err(stale());
        }
        claim(&super::feature_root(&app)?, &delivery_id, super::now())?;
        verify(&*registry::lock(&app)?, &pending, super::now())?;
        let remaining = deadline.checked_duration_since(Instant::now()).ok_or_else(unknown)?;
        let expires_at = super::now().saturating_add(remaining.as_millis() as u64).min(pending.expires_at);
        let args = serde_json::json!({"nonce":delivery_id,"path":pending.path,"prompt":pending.prompt,"expiresAt":expires_at});
        let start = format!("({})({args})", include_str!("group-delivery.js"));
        let mut status = eval(&view, start, deadline)?;
        if status != "prepared" {
            return Ok(DeliveryResult {
                id: delivery_id,
                status: "blocked",
            });
        }
        let poll = format!(
            "window.__museGroupDelivery ? window.__museGroupDelivery.poll({}) : 'unknown'",
            serde_json::to_string(&delivery_id).map_err(|_| unknown())?
        );
        while Instant::now() < deadline {
            verify(&*registry::lock(&app)?, &pending, super::now())?;
            status = eval(&view, poll.clone(), deadline)?;
            if status == "dispatched" || status == "blocked" {
                break;
            }
            if status != "waiting" {
                return Err(unknown());
            }
            thread::sleep(Duration::from_millis(100));
        }
        let status = match status.as_str() {
            "dispatched" => "dispatched",
            "blocked" => "blocked",
            _ => return Err(unknown()),
        };
        Ok(DeliveryResult {
            id: delivery_id,
            status,
        })
    })
    .await
    .map_err(|_| unknown())?
}

#[cfg(test)]
#[path = "collaboration_tests.rs"]
mod tests;
