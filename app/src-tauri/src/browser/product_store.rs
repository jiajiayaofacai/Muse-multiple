use super::{AppError, storage};
use crate::authorize;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::PathBuf, process::Command};
use tauri::{AppHandle, Webview};
use uuid::Uuid;

const VERSION: u32 = 1;
const MAX_RECORDS: usize = 500;
const MAX_NAME: usize = 255;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadHistoryView {
    pub id: String,
    pub account_id: String,
    pub file_name: String,
    pub state: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountOrganizationEntry {
    pub account_id: String,
    pub tags: Vec<String>,
    pub group_name: Option<String>,
    pub pinned: bool,
    pub sort_order: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountOrganizationSnapshot {
    pub revision: u64,
    pub entries: Vec<AccountOrganizationEntry>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreativeHistoryView {
    pub id: String,
    pub account_id: String,
    pub mode: String,
    pub status: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub file_name: Option<String>,
    pub safe_message: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskHistorySnapshot {
    pub revision: u64,
    pub downloads: Vec<DownloadHistoryView>,
    pub creative_tasks: Vec<CreativeHistoryView>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredDownload {
    id: String,
    account_id: String,
    file_name: String,
    state: String,
    created_at: u64,
    updated_at: u64,
    #[serde(default)]
    path: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredCreativeTask {
    id: String,
    account_id: String,
    mode: String,
    status: String,
    created_at: u64,
    updated_at: u64,
    file_name: Option<String>,
    safe_message: Option<String>,
    #[serde(default)]
    path: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProductHistory {
    version: u32,
    revision: u64,
    #[serde(default)]
    downloads: Vec<StoredDownload>,
    #[serde(default)]
    creative_tasks: Vec<StoredCreativeTask>,
}

impl Default for ProductHistory {
    fn default() -> Self {
        Self {
            version: VERSION,
            revision: 0,
            downloads: Vec::new(),
            creative_tasks: Vec::new(),
        }
    }
}

fn error(code: &'static str, message: &'static str) -> AppError {
    AppError {
        code,
        safe_message: message.into(),
        retryable: false,
    }
}

fn read(app: &AppHandle) -> Result<ProductHistory, AppError> {
    let root = super::feature_root(app)?;
    let Some(bytes) = storage::load_product_history(&root)? else {
        return Ok(ProductHistory::default());
    };
    let data: ProductHistory = serde_json::from_slice(&bytes).map_err(|_| {
        error(
            "product_history_invalid",
            "本机任务历史格式无效；已保留原文件",
        )
    })?;
    if data.version != VERSION
        || data.downloads.len() > MAX_RECORDS
        || data.creative_tasks.len() > MAX_RECORDS
        || !valid(&data)
    {
        return Err(error(
            "product_history_invalid",
            "本机任务历史版本或内容无效；已保留原文件",
        ));
    }
    Ok(data)
}

fn valid(data: &ProductHistory) -> bool {
    data.downloads.iter().all(|item| {
        Uuid::parse_str(&item.id).is_ok()
            && super::valid_uuid(&item.account_id)
            && safe_name(&item.file_name)
            && matches!(
                item.state.as_str(),
                "started" | "saved" | "failed" | "unknown"
            )
            && item.created_at <= 9_007_199_254_740_991
            && item.updated_at <= 9_007_199_254_740_991
    }) && data.creative_tasks.iter().all(|item| {
        Uuid::parse_str(&item.id).is_ok()
            && super::valid_uuid(&item.account_id)
            && matches!(item.mode.as_str(), "image" | "video")
            && matches!(
                item.status.as_str(),
                "submitting" | "processing" | "completed" | "failed" | "unknown" | "saved"
            )
            && item.created_at <= 9_007_199_254_740_991
            && item.updated_at <= 9_007_199_254_740_991
            && item.file_name.as_deref().is_none_or(safe_name)
            && item
                .safe_message
                .as_ref()
                .is_none_or(|message| message.chars().count() <= 200)
            && item.path.as_ref().is_none_or(|path| path.is_absolute())
    })
}

fn safe_name(value: &str) -> bool {
    !value.is_empty()
        && value.chars().count() <= MAX_NAME
        && value
            == PathBuf::from(value)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("")
        && !value
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
}

fn save(app: &AppHandle, data: &mut ProductHistory) -> Result<(), AppError> {
    if !valid(data) || data.downloads.len() > MAX_RECORDS || data.creative_tasks.len() > MAX_RECORDS
    {
        return Err(error(
            "product_history_invalid",
            "本机任务历史内容无效，未保存",
        ));
    }
    data.version = VERSION;
    data.revision = data.revision.saturating_add(1);
    let bytes = serde_json::to_vec(data)
        .map_err(|_| error("product_history_io", "无法保存本机任务历史"))?;
    storage::save_product_history(&super::feature_root(app)?, &bytes)
}
#[tauri::command]
pub(crate) async fn account_organization_snapshot(
    webview: Webview,
    app: AppHandle,
) -> Result<AccountOrganizationSnapshot, AppError> {
    authorize(&webview)?;
    let _guard = super::feature_operation(&app)?;
    let snapshot = super::snapshot(&app)?;
    Ok(AccountOrganizationSnapshot {
        revision: snapshot.revision,
        entries: snapshot
            .accounts
            .into_iter()
            .map(|account| AccountOrganizationEntry {
                account_id: account.id,
                tags: account.tags,
                group_name: account.group_name,
                pinned: account.pinned,
                sort_order: account.sort_order,
            })
            .collect(),
    })
}

fn with_history<T>(
    app: &AppHandle,
    f: impl FnOnce(&mut ProductHistory) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let _guard = super::feature_operation(app)?;
    let mut data = read(app)?;
    let output = f(&mut data)?;
    save(app, &mut data)?;
    Ok(output)
}

fn now() -> u64 {
    super::now()
}
fn trim_downloads(data: &mut ProductHistory) {
    while data.downloads.len() > MAX_RECORDS {
        let Some(index) = data
            .downloads
            .iter()
            .position(|item| item.state != "started")
        else {
            break;
        };
        data.downloads.remove(index);
    }
}
fn trim_tasks(data: &mut ProductHistory) {
    while data.creative_tasks.len() > MAX_RECORDS {
        let Some(index) = data
            .creative_tasks
            .iter()
            .position(|item| !matches!(item.status.as_str(), "submitting" | "processing"))
        else {
            break;
        };
        data.creative_tasks.remove(index);
    }
}

pub(crate) fn recover(
    root: &std::path::Path,
    active_accounts: &HashSet<String>,
) -> Result<(), AppError> {
    let Some(bytes) = storage::load_product_history(root)? else {
        return Ok(());
    };
    let mut data: ProductHistory = serde_json::from_slice(&bytes).map_err(|_| {
        error(
            "product_history_invalid",
            "本机任务历史格式无效；已保留原文件",
        )
    })?;
    if data.version != VERSION
        || data.downloads.len() > MAX_RECORDS
        || data.creative_tasks.len() > MAX_RECORDS
        || !valid(&data)
    {
        return Err(error(
            "product_history_invalid",
            "本机任务历史版本或内容无效；已保留原文件",
        ));
    }
    let previous_counts = (data.downloads.len(), data.creative_tasks.len());
    data.downloads
        .retain(|item| active_accounts.contains(&item.account_id));
    data.creative_tasks
        .retain(|item| active_accounts.contains(&item.account_id));
    let mut changed = previous_counts != (data.downloads.len(), data.creative_tasks.len());
    let timestamp = now();
    for download in &mut data.downloads {
        if download.state == "started" {
            download.state = "unknown".into();
            download.updated_at = timestamp;
            changed = true;
        }
    }
    for task in &mut data.creative_tasks {
        if matches!(task.status.as_str(), "submitting" | "processing") {
            task.status = "unknown".into();
            task.safe_message =
                Some("应用上次关闭时任务状态未确认；不会自动重新提交。请在对应账号检查结果".into());
            task.updated_at = timestamp;
            changed = true;
        }
    }
    if changed {
        data.revision = data.revision.saturating_add(1);
        let bytes = serde_json::to_vec(&data)
            .map_err(|_| error("product_history_io", "无法恢复本机任务历史"))?;
        storage::save_product_history(root, &bytes)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn task_history_snapshot(
    webview: Webview,
    app: AppHandle,
) -> Result<TaskHistorySnapshot, AppError> {
    authorize(&webview)?;
    let _guard = super::feature_operation(&app)?;
    let data = read(&app)?;
    Ok(TaskHistorySnapshot {
        revision: data.revision,
        downloads: data
            .downloads
            .iter()
            .rev()
            .map(|item| DownloadHistoryView {
                id: item.id.clone(),
                account_id: item.account_id.clone(),
                file_name: item.file_name.clone(),
                state: item.state.clone(),
                created_at: item.created_at,
                updated_at: item.updated_at,
            })
            .collect(),
        creative_tasks: data
            .creative_tasks
            .iter()
            .rev()
            .map(|item| CreativeHistoryView {
                id: item.id.clone(),
                account_id: item.account_id.clone(),
                mode: item.mode.clone(),
                status: item.status.clone(),
                created_at: item.created_at,
                updated_at: item.updated_at,
                file_name: item.file_name.clone(),
                safe_message: item.safe_message.clone(),
            })
            .collect(),
    })
}

#[tauri::command]
pub(crate) async fn open_download_location(
    webview: Webview,
    app: AppHandle,
    id: String,
) -> Result<(), AppError> {
    authorize(&webview)?;
    let path = {
        let _guard = super::feature_operation(&app)?;
        let data = read(&app)?;
        data.downloads
            .iter()
            .find(|item| item.id == id && item.state == "saved")
            .and_then(|item| item.path.clone())
            .or_else(|| {
                data.creative_tasks
                    .iter()
                    .find(|item| item.id == id && item.status == "saved")
                    .and_then(|item| item.path.clone())
            })
            .ok_or_else(|| {
                error(
                    "download_history_not_found",
                    "已保存记录不存在可打开的本机文件",
                )
            })?
    };
    let root = super::download_folder(&app)?;
    let canonical_root = root
        .canonicalize()
        .map_err(|_| error("download_history_not_found", "下载目录不可用"))?;
    let canonical_file = path
        .canonicalize()
        .map_err(|_| error("download_history_not_found", "文件已不存在或无法访问"))?;
    if !canonical_file.starts_with(&canonical_root) || !canonical_file.is_file() {
        return Err(error(
            "download_history_not_found",
            "记录的文件不在受信下载目录中",
        ));
    }
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .args(["/select,", canonical_file.to_string_lossy().as_ref()])
            .spawn()
            .map(|_| ())
            .map_err(|_| error("open_download_location_failed", "无法打开下载文件所在位置"))
    }
    #[cfg(not(windows))]
    {
        let _ = canonical_file;
        Err(error(
            "open_download_location_unsupported",
            "当前平台暂不支持打开文件所在位置",
        ))
    }
}

pub(crate) fn start_download(
    app: &AppHandle,
    id: &str,
    account_id: &str,
    file_name: &str,
) -> Result<(), AppError> {
    if !super::valid_uuid(id) || !super::valid_uuid(account_id) || !safe_name(file_name) {
        return Err(error("invalid_download_history", "下载记录参数无效"));
    }
    with_history(app, |data| {
        if let Some(item) = data.downloads.iter().find(|item| item.id == id) {
            return if item.account_id == account_id {
                Ok(())
            } else {
                Err(error("invalid_download_history", "下载记录归属不匹配"))
            };
        }
        let timestamp = now();
        data.downloads.push(StoredDownload {
            id: id.into(),
            account_id: account_id.into(),
            file_name: file_name.into(),
            state: "started".into(),
            created_at: timestamp,
            updated_at: timestamp,
            path: None,
        });
        trim_downloads(data);
        Ok(())
    })
}

pub(crate) fn finish_download(
    app: &AppHandle,
    id: &str,
    saved_path: Option<PathBuf>,
    state: &str,
) -> Result<(), AppError> {
    if !matches!(state, "saved" | "failed" | "unknown") {
        return Err(error("invalid_download_history", "下载状态无效"));
    }
    with_history(app, |data| {
        let item = data
            .downloads
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| error("download_history_not_found", "下载记录不存在"))?;
        item.state = state.into();
        item.updated_at = now();
        if let Some(path) = saved_path {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| error("invalid_download_history", "下载文件名无效"))?;
            if !safe_name(name) {
                return Err(error("invalid_download_history", "下载文件名无效"));
            }
            item.file_name = name.into();
            item.path = Some(path);
        }
        Ok(())
    })
}

pub(crate) fn start_creative(
    app: &AppHandle,
    id: &str,
    account_id: &str,
    mode: &str,
) -> Result<(), AppError> {
    if !super::valid_uuid(id)
        || !super::valid_uuid(account_id)
        || !matches!(mode, "image" | "video")
    {
        return Err(error("invalid_creative_history", "创意任务记录参数无效"));
    }
    with_history(app, |data| {
        let timestamp = now();
        data.creative_tasks.push(StoredCreativeTask {
            id: id.into(),
            account_id: account_id.into(),
            mode: mode.into(),
            status: "submitting".into(),
            created_at: timestamp,
            updated_at: timestamp,
            file_name: None,
            safe_message: None,
            path: None,
        });
        trim_tasks(data);
        Ok(())
    })
}
pub(crate) fn finish_creative(
    app: &AppHandle,
    id: &str,
    status: &str,
    safe_message: Option<&str>,
) -> Result<(), AppError> {
    if !matches!(status, "processing" | "completed" | "failed" | "unknown") {
        return Err(error("invalid_creative_history", "创意任务状态无效"));
    }
    let result = with_history(app, |data| {
        let item = data
            .creative_tasks
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| error("creative_history_not_found", "创意任务记录不存在"))?;
        item.status = status.into();
        item.updated_at = now();
        item.safe_message = safe_message.map(|message| message.chars().take(200).collect());
        Ok(())
    });
    if result.is_err()
        && let Ok(mut registry) = super::registry::lock(app)
    {
        registry.diagnostic(
            None,
            "creative_history_update_failed",
            "创意任务运行状态已更新，但本机历史写入失败；重启后可能显示未知，请不要据此重新提交",
        );
        registry.changed();
    }
    result
}
pub(crate) fn mark_creative_saved(
    app: &AppHandle,
    id: &str,
    file_name: &str,
    path: PathBuf,
) -> Result<(), AppError> {
    if !safe_name(file_name) || !path.is_absolute() {
        return Err(error("invalid_creative_history", "创意结果文件信息无效"));
    }
    with_history(app, |data| {
        let item = data
            .creative_tasks
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| error("creative_history_not_found", "创意任务记录不存在"))?;
        item.status = "saved".into();
        item.file_name = Some(file_name.into());
        item.path = Some(path);
        item.updated_at = now();
        Ok(())
    })
}
pub(crate) fn remove_account(app: &AppHandle, account_id: &str) -> Result<(), AppError> {
    with_history(app, |data| {
        data.downloads.retain(|item| item.account_id != account_id);
        data.creative_tasks
            .retain(|item| item.account_id != account_id);
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn file_names_reject_paths_and_control_characters() {
        assert!(safe_name("result.mp4"));
        assert!(!safe_name("../result.mp4"));
        assert!(!safe_name("C:\\result.mp4"));
        assert!(!safe_name("bad\nname"));
    }
    #[test]
    fn invalid_history_states_are_rejected() {
        let data = ProductHistory {
            version: VERSION,
            revision: 0,
            downloads: vec![StoredDownload {
                id: Uuid::new_v4().to_string(),
                account_id: Uuid::new_v4().to_string(),
                file_name: "a".into(),
                state: "cancelled".into(),
                created_at: 0,
                updated_at: 0,
                path: None,
            }],
            creative_tasks: Vec::new(),
        };
        assert!(!valid(&data));
    }
    #[test]
    fn retention_never_evicts_inflight_records() {
        let mut history = ProductHistory {
            version: VERSION,
            revision: 0,
            downloads: (0..=MAX_RECORDS)
                .map(|_| StoredDownload {
                    id: String::new(),
                    account_id: String::new(),
                    file_name: "active.mp4".into(),
                    state: "started".into(),
                    created_at: 0,
                    updated_at: 0,
                    path: None,
                })
                .collect(),
            creative_tasks: (0..=MAX_RECORDS)
                .map(|_| StoredCreativeTask {
                    id: String::new(),
                    account_id: String::new(),
                    mode: "video".into(),
                    status: "processing".into(),
                    created_at: 0,
                    updated_at: 0,
                    file_name: None,
                    safe_message: None,
                    path: None,
                })
                .collect(),
        };
        trim_downloads(&mut history);
        assert_eq!(history.downloads.len(), MAX_RECORDS + 1);
        trim_tasks(&mut history);
        assert_eq!(history.creative_tasks.len(), MAX_RECORDS + 1);
        trim_tasks(&mut history);
        assert_eq!(history.creative_tasks.len(), MAX_RECORDS + 1);
    }
    #[test]
    fn recovery_marks_inflight_records_unknown_without_resubmitting() {
        let root = std::env::temp_dir().join(format!("muse-history-{}", Uuid::new_v4()));
        let account_id = Uuid::new_v4().to_string();
        let task_id = Uuid::new_v4().to_string();
        let history = ProductHistory {
            version: VERSION,
            revision: 4,
            downloads: vec![StoredDownload {
                id: Uuid::new_v4().to_string(),
                account_id: account_id.clone(),
                file_name: "download.mp4".into(),
                state: "started".into(),
                created_at: 1,
                updated_at: 1,
                path: None,
            }],
            creative_tasks: vec![StoredCreativeTask {
                id: task_id.clone(),
                account_id,
                mode: "video".into(),
                status: "processing".into(),
                created_at: 1,
                updated_at: 1,
                file_name: None,
                safe_message: None,
                path: None,
            }],
        };
        let original = serde_json::to_vec(&history).unwrap();
        storage::save_product_history(&root, &original).unwrap();

        recover(
            &root,
            &HashSet::from([history.downloads[0].account_id.clone()]),
        )
        .unwrap();

        let recovered: ProductHistory =
            serde_json::from_slice(&storage::load_product_history(&root).unwrap().unwrap())
                .unwrap();
        assert_eq!(recovered.downloads.len(), 1);
        assert_eq!(recovered.downloads[0].state, "unknown");
        assert_eq!(recovered.creative_tasks.len(), 1);
        assert_eq!(recovered.creative_tasks[0].id, task_id);
        assert_eq!(recovered.creative_tasks[0].status, "unknown");
        assert!(
            recovered.creative_tasks[0]
                .safe_message
                .as_deref()
                .is_some_and(|message| message.contains("不会自动重新提交"))
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn recovery_removes_history_for_deleted_accounts() {
        let root = std::env::temp_dir().join(format!("muse-history-deleted-{}", Uuid::new_v4()));
        let account_id = Uuid::new_v4().to_string();
        let history = ProductHistory {
            version: VERSION,
            revision: 0,
            downloads: vec![StoredDownload {
                id: Uuid::new_v4().to_string(),
                account_id: account_id.clone(),
                file_name: "download.mp4".into(),
                state: "saved".into(),
                created_at: 1,
                updated_at: 1,
                path: None,
            }],
            creative_tasks: vec![StoredCreativeTask {
                id: Uuid::new_v4().to_string(),
                account_id,
                mode: "video".into(),
                status: "completed".into(),
                created_at: 1,
                updated_at: 1,
                file_name: None,
                safe_message: None,
                path: None,
            }],
        };
        storage::save_product_history(&root, &serde_json::to_vec(&history).unwrap()).unwrap();

        recover(&root, &HashSet::new()).unwrap();

        let recovered: ProductHistory =
            serde_json::from_slice(&storage::load_product_history(&root).unwrap().unwrap())
                .unwrap();
        assert!(recovered.downloads.is_empty());
        assert!(recovered.creative_tasks.is_empty());
        let _ = std::fs::remove_dir_all(root);
    }
    #[test]
    fn recovery_rejects_oversized_record_counts_without_rewriting_file() {
        let root = std::env::temp_dir().join(format!("muse-history-limit-{}", Uuid::new_v4()));
        let account_id = Uuid::new_v4().to_string();
        let history = ProductHistory {
            version: VERSION,
            revision: 0,
            downloads: (0..=MAX_RECORDS)
                .map(|_| StoredDownload {
                    id: Uuid::new_v4().to_string(),
                    account_id: account_id.clone(),
                    file_name: "download.mp4".into(),
                    state: "unknown".into(),
                    created_at: 1,
                    updated_at: 1,
                    path: None,
                })
                .collect(),
            creative_tasks: Vec::new(),
        };
        let original = serde_json::to_vec(&history).unwrap();
        storage::save_product_history(&root, &original).unwrap();

        assert!(recover(&root, &HashSet::from([account_id.clone()])).is_err());
        assert_eq!(
            storage::load_product_history(&root).unwrap().unwrap(),
            original
        );
        let _ = std::fs::remove_dir_all(root);
    }
}
