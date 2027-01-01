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

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GroupRoomAttachmentInput {
    pub name: String,
    pub mime_type: String,
    pub data_url: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SanitizedAttachment {
    name: String,
    mime_type: &'static str,
    base64: String,
}

const MAX_GROUP_ATTACHMENTS: usize = 4;
const MAX_GROUP_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
const MAX_GROUP_ATTACHMENTS_TOTAL_BYTES: usize = 24 * 1024 * 1024;

pub(crate) fn validate_group_attachments(
    items: &[GroupRoomAttachmentInput],
) -> Result<Vec<(String, &'static str, String)>, AppError> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    if items.len() > MAX_GROUP_ATTACHMENTS {
        return Err(AppError::new(
            "group_send_invalid",
            "群聊单次最多发送 4 张图片。",
        ));
    }
    let mut total = 0usize;
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let mime: &'static str = match item.mime_type.as_str() {
            "image/png" => "image/png",
            "image/jpeg" => "image/jpeg",
            "image/webp" => "image/webp",
            _ => {
                return Err(AppError::new(
                    "group_send_invalid",
                    "群聊图片仅支持 PNG / JPEG / WebP 格式。",
                ));
            }
        };
        let prefix = format!("data:{mime};base64,");
        let Some(b64) = item.data_url.strip_prefix(&prefix) else {
            return Err(AppError::new(
                "group_send_invalid",
                "群聊图片编码格式无效。",
            ));
        };
        let decoded = STANDARD
            .decode(b64)
            .map_err(|_| AppError::new("group_send_invalid", "群聊图片 Base64 数据无效。"))?;
        if decoded.is_empty() || decoded.len() > MAX_GROUP_ATTACHMENT_BYTES {
            return Err(AppError::new(
                "group_send_invalid",
                "单张群聊图片须在 1 字节至 10 MiB 之间。",
            ));
        }
        total = total.saturating_add(decoded.len());
        if total > MAX_GROUP_ATTACHMENTS_TOTAL_BYTES {
            return Err(AppError::new(
                "group_send_invalid",
                "群聊图片总大小超出 24 MiB 上限。",
            ));
        }
        let raw_name = item
            .name
            .trim()
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("image")
            .chars()
            .filter(|c| !c.is_control())
            .take(120)
            .collect::<String>();
        let clean_name = if raw_name.is_empty() {
            "image.png".to_owned()
        } else {
            raw_name
        };
        out.push((clean_name, mime, b64.to_owned()));
    }
    Ok(out)
}

fn valid_preview_data_url(value: &str) -> bool {
    if value.len() > 65_536 {
        return false;
    }
    for prefix in [
        "data:image/jpeg;base64,",
        "data:image/png;base64,",
        "data:image/webp;base64,",
    ] {
        if let Some(rest) = value.strip_prefix(prefix) {
            return !rest.is_empty()
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='));
        }
    }
    false
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GroupRoomSendTarget {
    pub account_id: String,
    pub tab_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupRoomSendResult {
    pub account_id: String,
    pub tab_id: String,
    pub status: &'static str,
    pub message: &'static str,
}

fn send_result(
    account_id: String,
    tab_id: String,
    status: &'static str,
    message: &'static str,
) -> GroupRoomSendResult {
    GroupRoomSendResult {
        account_id,
        tab_id,
        status,
        message,
    }
}

fn send_one_room_target(
    app: &AppHandle,
    group_id: &str,
    target: GroupRoomSendTarget,
    prompt: &str,
    attachments: &[SanitizedAttachment],
) -> GroupRoomSendResult {
    let GroupRoomSendTarget { account_id, tab_id } = target;
    let check = (|| {
        let r = registry::lock(app).map_err(|_| ("not_ready", "工作区正忙，未发送。"))?;
        let acc_idx = r
            .account(&account_id)
            .map_err(|_| ("not_ready", "账号不存在或已被移除，未发送。"))?;
        if r.snapshot.accounts[acc_idx].hibernated {
            return Err(("not_ready", "账号已休眠，不会自动唤醒。"));
        }
        let tab_idx = r
            .tab(&account_id, &tab_id)
            .map_err(|_| ("not_ready", "群聊标签未打开或已关闭。"))?;
        let tab = &r.snapshot.tabs[tab_idx];
        if tab.purpose != "group" || tab.group_id.as_deref() != Some(group_id) {
            return Err(("not_ready", "目标标签不属于此群聊。"));
        }
        if r.active_popup_for_opener(&tab_id).is_some() {
            return Err(("busy_or_modal", "连接器授权窗口打开中，已跳过发送。"));
        }
        if tab.display_url != "https://muse.ai" || !matches!(tab.load_state, LoadState::Ready) {
            return Err(("not_ready", "页面尚未就绪，未发送。"));
        }
        let reauth = r
            .snapshot
            .runtimes
            .iter()
            .any(|rt| rt.account_id == account_id && rt.session_status == "reauthRequired");
        if reauth {
            return Err(("reauth_required", "会话需要重新登录，未发送。"));
        }
        Ok(())
    })();
    if let Err((status, message)) = check {
        return send_result(account_id, tab_id, status, message);
    }
    let Ok(view) = views::get(app, &account_id, &tab_id) else {
        return send_result(account_id, tab_id, "not_ready", "原生视图不可用，未发送。");
    };
    let nonce = Uuid::new_v4().to_string();
    let deadline = Instant::now() + Duration::from_secs(3);
    let expires_at = super::now().saturating_add(3_000);
    let expected_thread =
        crate::feature_store::group_member_thread_path(app, group_id, &account_id)
            .unwrap_or_default();
    let args = serde_json::json!({
        "nonce": nonce,
        "prompt": prompt,
        "expiresAt": expires_at,
        "attachments": attachments,
        "expectedThreadPath": expected_thread,
    });
    let start = format!("({})({args})", include_str!("group-room-send.js"));
    let mut status = match eval(&view, start, deadline) {
        Ok(value) => value,
        Err(_) => {
            return send_result(
                account_id,
                tab_id,
                "unknown",
                "未能确认注入状态，请检查该列原页，未自动重发。",
            );
        }
    };
    if status == "prepared" {
        let Ok(nonce_json) = serde_json::to_string(&nonce) else {
            return send_result(account_id, tab_id, "unknown", "发送校验失败，未重试。");
        };
        let poll = format!(
            "window.__museGroupRoomPoll ? window.__museGroupRoomPoll({nonce_json}) : 'unknown'"
        );
        while Instant::now() < deadline {
            match eval(&view, poll.clone(), deadline) {
                Ok(next) => {
                    status = next;
                    if status != "waiting" {
                        break;
                    }
                }
                Err(_) => {
                    return send_result(
                        account_id,
                        tab_id,
                        "unknown",
                        "发送回执超时，请检查该列原页，未自动重发。",
                    );
                }
            }
            thread::sleep(Duration::from_millis(80));
        }
    }
    match status.as_str() {
        "dispatched" => send_result(account_id, tab_id, "dispatched", "已触发发送"),
        "busy_or_modal" => send_result(
            account_id,
            tab_id,
            "busy_or_modal",
            "存在待处理卡片、弹窗或正在生成，已跳过",
        ),
        "draft_exists" => send_result(
            account_id,
            tab_id,
            "draft_exists",
            "输入框已有草稿或附件，未覆盖",
        ),
        "attachment_rejected" => send_result(
            account_id,
            tab_id,
            "attachment_rejected",
            "Muse 提示附件超限或格式不被支持，未发送",
        ),
        "not_ready" => send_result(account_id, tab_id, "not_ready", "页面尚未就绪，未发送"),
        "thread_mismatch" => send_result(
            account_id,
            tab_id,
            "thread_mismatch",
            "检测到群聊标签已跳转离原线程，已拦截发送以防串发到主对话，请重置该成员群聊标签",
        ),
        _ => send_result(
            account_id,
            tab_id,
            "unknown",
            "发送结果未知，请核对该列原页，未自动重发",
        ),
    }
}

#[tauri::command]
pub(crate) async fn group_room_send(
    webview: Webview,
    app: AppHandle,
    group_id: String,
    targets: Vec<GroupRoomSendTarget>,
    prompt: String,
    attachments: Option<Vec<GroupRoomAttachmentInput>>,
) -> Result<Vec<GroupRoomSendResult>, AppError> {
    crate::authorize(&webview)?;
    let validated_attachments = match attachments.as_deref() {
        Some(items) if !items.is_empty() => validate_group_attachments(items)?
            .into_iter()
            .map(|(name, mime_type, base64)| SanitizedAttachment {
                name,
                mime_type,
                base64,
            })
            .collect::<Vec<_>>(),
        _ => Vec::new(),
    };
    let trimmed = prompt.trim();
    if !super::valid_uuid(&group_id)
        || (trimmed.is_empty() && validated_attachments.is_empty())
        || prompt.chars().count() > 40_000
        || targets.is_empty()
        || targets.len() > 12
    {
        return Err(AppError::new(
            "group_send_invalid",
            "群聊发送参数无效；消息或图片至少其一非空且最多并发 12 个成员。",
        ));
    }
    let mut seen = std::collections::HashSet::new();
    let mut unique = Vec::with_capacity(targets.len());
    for target in targets {
        if !super::valid_uuid(&target.account_id) || !super::valid_uuid(&target.tab_id) {
            return Err(AppError::new(
                "group_send_invalid",
                "目标账号或标签编号无效。",
            ));
        }
        if seen.insert((target.account_id.clone(), target.tab_id.clone())) {
            unique.push(target);
        }
    }
    let text = trimmed.to_owned();
    let att_arc = std::sync::Arc::new(validated_attachments);
    tauri::async_runtime::spawn_blocking(move || {
        let handles = unique
            .into_iter()
            .map(|target| {
                let app_clone = app.clone();
                let group_clone = group_id.clone();
                let text_clone = text.clone();
                let att_clone = std::sync::Arc::clone(&att_arc);
                thread::spawn(move || {
                    send_one_room_target(&app_clone, &group_clone, target, &text_clone, &att_clone)
                })
            })
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|_| unknown())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GroupRoomObserveTarget {
    pub account_id: String,
    pub tab_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupRoomObserveResult {
    pub account_id: String,
    pub tab_id: String,
    pub ready: bool,
    pub generating: bool,
    pub agent_count: usize,
    pub user_count: usize,
    pub latest_text: String,
    pub media_count: usize,
    pub media_kinds: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub media_previews: Vec<String>,
    pub interactive_card: Option<String>,
    pub card_summary: String,
    pub has_popup: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawObservePayload {
    #[serde(default)]
    ready: bool,
    #[serde(default)]
    generating: bool,
    #[serde(default)]
    agent_count: usize,
    #[serde(default)]
    user_count: usize,
    #[serde(default)]
    latest_text: String,
    #[serde(default)]
    media_count: usize,
    #[serde(default)]
    media_kinds: Vec<String>,
    #[serde(default)]
    media_previews: Vec<String>,
    #[serde(default)]
    interactive_card: Option<String>,
    #[serde(default)]
    card_summary: String,
}

fn empty_observe(account_id: String, tab_id: String, has_popup: bool) -> GroupRoomObserveResult {
    let (interactive_card, card_summary) = if has_popup {
        (
            Some("connector".to_owned()),
            "连接器授权窗口已打开，请在右侧原生面板中完成授权".to_owned(),
        )
    } else {
        (None, String::new())
    };
    GroupRoomObserveResult {
        account_id,
        tab_id,
        ready: false,
        generating: false,
        agent_count: 0,
        user_count: 0,
        latest_text: String::new(),
        media_count: 0,
        media_kinds: Vec::new(),
        media_previews: Vec::new(),
        interactive_card,
        card_summary,
        has_popup,
    }
}

fn eval_json(view: &Webview, script: String, deadline: Instant) -> Result<String, AppError> {
    let budget = deadline
        .checked_duration_since(Instant::now())
        .ok_or_else(unknown)?;
    let (tx, rx) = mpsc::sync_channel(1);
    view.eval_with_callback(script, move |raw| {
        let value = (raw.len() <= 128 * 1024)
            .then(|| serde_json::from_str::<String>(&raw).ok())
            .flatten();
        let _ = tx.try_send(value);
    })
    .map_err(|_| unknown())?;
    rx.recv_timeout(budget.min(Duration::from_millis(1500)))
        .ok()
        .flatten()
        .ok_or_else(unknown)
}

fn observe_one_room_target(
    app: &AppHandle,
    group_id: &str,
    target: GroupRoomObserveTarget,
) -> GroupRoomObserveResult {
    let GroupRoomObserveTarget { account_id, tab_id } = target;
    let check = (|| {
        let r = registry::lock(app).ok()?;
        let acc_idx = r.account(&account_id).ok()?;
        if r.snapshot.accounts[acc_idx].hibernated {
            return None;
        }
        let tab_idx = r.tab(&account_id, &tab_id).ok()?;
        let tab = &r.snapshot.tabs[tab_idx];
        if tab.purpose != "group" || tab.group_id.as_deref() != Some(group_id) {
            return None;
        }
        let has_popup = r.active_popup_for_opener(&tab_id).is_some();
        let ready =
            tab.display_url == "https://muse.ai" && matches!(tab.load_state, LoadState::Ready);
        Some((ready, has_popup))
    })();
    let Some((page_ready, has_popup)) = check else {
        return empty_observe(account_id, tab_id, false);
    };
    if !page_ready {
        return empty_observe(account_id, tab_id, has_popup);
    }
    let Ok(view) = views::get(app, &account_id, &tab_id) else {
        return empty_observe(account_id, tab_id, has_popup);
    };
    let deadline = Instant::now() + Duration::from_millis(1500);
    let Ok(json_text) = eval_json(
        &view,
        include_str!("group-room-observe.js").to_owned(),
        deadline,
    ) else {
        return empty_observe(account_id, tab_id, has_popup);
    };
    let Ok(parsed) = serde_json::from_str::<RawObservePayload>(&json_text) else {
        return empty_observe(account_id, tab_id, has_popup);
    };
    let (interactive_card, card_summary) = if has_popup {
        (
            Some("connector".to_owned()),
            "连接器授权窗口已打开，请在右侧原生面板中完成授权".to_owned(),
        )
    } else {
        let valid_card = parsed
            .interactive_card
            .filter(|k| matches!(k.as_str(), "approval" | "security" | "connector"));
        let summary = if valid_card.is_some() {
            parsed.card_summary.chars().take(120).collect()
        } else {
            String::new()
        };
        (valid_card, summary)
    };
    let media_kinds = parsed
        .media_kinds
        .into_iter()
        .filter(|k| k == "image" || k == "video")
        .take(2)
        .collect();
    let media_previews = parsed
        .media_previews
        .into_iter()
        .filter(|p| valid_preview_data_url(p))
        .take(MAX_GROUP_ATTACHMENTS)
        .collect();
    GroupRoomObserveResult {
        account_id,
        tab_id,
        ready: parsed.ready,
        generating: parsed.generating,
        agent_count: parsed.agent_count,
        user_count: parsed.user_count,
        latest_text: parsed.latest_text.chars().take(12_000).collect(),
        media_count: parsed.media_count.min(20),
        media_kinds,
        media_previews,
        interactive_card,
        card_summary,
        has_popup,
    }
}

#[tauri::command]
pub(crate) async fn group_room_observe(
    webview: Webview,
    app: AppHandle,
    group_id: String,
    targets: Vec<GroupRoomObserveTarget>,
) -> Result<Vec<GroupRoomObserveResult>, AppError> {
    crate::authorize(&webview)?;
    if !super::valid_uuid(&group_id) || targets.len() > 12 {
        return Err(AppError::new(
            "group_observe_invalid",
            "群聊状态读取参数无效。",
        ));
    }
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    let mut seen = std::collections::HashSet::new();
    let mut unique = Vec::with_capacity(targets.len());
    for target in targets {
        if !super::valid_uuid(&target.account_id) || !super::valid_uuid(&target.tab_id) {
            return Err(AppError::new(
                "group_observe_invalid",
                "目标账号或标签编号无效。",
            ));
        }
        if seen.insert((target.account_id.clone(), target.tab_id.clone())) {
            unique.push(target);
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let handles = unique
            .into_iter()
            .map(|target| {
                let app_clone = app.clone();
                let group_clone = group_id.clone();
                thread::spawn(move || observe_one_room_target(&app_clone, &group_clone, target))
            })
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|_| unknown())
}

#[cfg(test)]
#[path = "collaboration_tests.rs"]
mod tests;
