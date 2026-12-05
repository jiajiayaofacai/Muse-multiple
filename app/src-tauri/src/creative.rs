use crate::{
    authorize,
    browser::{AppError, studio},
};
use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{AppHandle, Manager, State, Webview, async_runtime};
use uuid::Uuid;

mod media;
mod worker;
pub(crate) use media::preview;
#[cfg(test)]
mod tests;

const MAX_ACTIVE: usize = 2;
const MAX_TASKS: usize = 6;

#[derive(Default)]
pub(super) struct StudioState(Mutex<VecDeque<Entry>>);

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Image,
    Video,
}
impl Mode {
    fn parse(s: &str) -> Result<Self, AppError> {
        match s {
            "image" => Ok(Self::Image),
            "video" => Ok(Self::Video),
            _ => Err(not_found()),
        }
    }
}
fn session_explicitly_invalid(
    status: &str,
    source: Option<&str>,
    checked_at: Option<u64>,
    now: u64,
) -> bool {
    status == "reauthRequired"
        && source == Some("Muse /api/session（参考项目接口，非官方文档）")
        && checked_at.is_some_and(|checked| checked <= now && now - checked <= 5 * 60_000)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CreativeTask {
    id: Uuid,
    mode: Mode,
    status: &'static str,
    progress: u8,
    media_url: Option<String>,
}
struct Entry {
    id: Uuid,
    owner: String,
    mode: Mode,
    result: Option<Result<Arc<media::Media>, AppError>>,
    // A failed close must not silently release this lease or evict the label needed for cleanup.
    live: bool,
}
impl Entry {
    fn task(&self) -> Result<CreativeTask, AppError> {
        let media = self
            .result
            .as_ref()
            .map(Result::as_ref)
            .transpose()
            .map_err(Clone::clone)?;
        Ok(CreativeTask {
            id: self.id,
            mode: self.mode,
            status: if media.is_some() {
                "completed"
            } else {
                "processing"
            },
            progress: if media.is_some() { 100 } else { 0 },
            media_url: media.map(|m| m.preview_url(self.id)),
        })
    }
}
fn error(code: &'static str, message: &str, retryable: bool) -> AppError {
    AppError {
        code,
        safe_message: message.into(),
        retryable,
    }
}
fn not_found() -> AppError {
    error(
        "creative_task_not_found",
        "任务不存在、类型不匹配，或结果已清理。",
        false,
    )
}
fn close_error() -> AppError {
    error(
        "creative_close_failed",
        "任务视图未能关闭，请重试删除账号或重新启动工作台。",
        false,
    )
}
fn label(id: Uuid) -> String {
    format!("studio-{id}")
}
impl StudioState {
    fn lock(&self) -> Result<MutexGuard<'_, VecDeque<Entry>>, AppError> {
        self.0.lock().map_err(|_| {
            error(
                "creative_state_unavailable",
                "无法读取创意任务状态。",
                false,
            )
        })
    }
    fn reserve(&self, mut owners: Vec<String>, id: Uuid, mode: Mode) -> Result<String, AppError> {
        if owners.is_empty() {
            return Err(error(
                "creative_no_accounts",
                "请先添加账号并在账号页登录 Muse。",
                false,
            ));
        }
        let mut jobs = self.lock()?;
        owners.retain(|o| !jobs.iter().any(|j| j.live && &j.owner == o));
        if owners.is_empty() || jobs.iter().filter(|j| j.live).count() >= MAX_ACTIVE {
            return Err(error(
                "creative_busy",
                "创意任务正在占用账号，请稍后再试。",
                true,
            ));
        }
        // UUID v4 starts with four random bytes (outside the version/variant fields).
        let bytes = Uuid::new_v4().into_bytes();
        let index =
            u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize % owners.len();
        let owner = owners.swap_remove(index);
        if jobs.len() >= MAX_TASKS
            && let Some(i) = jobs.iter().position(|j| !j.live)
        {
            jobs.remove(i);
        }
        jobs.push_back(Entry {
            id,
            owner: owner.clone(),
            mode,
            result: None,
            live: true,
        });
        Ok(owner)
    }
}
fn lookup<'a>(jobs: &'a VecDeque<Entry>, mode: &str, id: &str) -> Result<&'a Entry, AppError> {
    let mode = Mode::parse(mode)?;
    let id = Uuid::try_parse(id).map_err(|_| not_found())?;
    jobs.iter()
        .find(|e| e.id == id && e.mode == mode)
        .ok_or_else(not_found)
}

// Called under BrowserState.operation, before metadata or profile files are removed.
pub(crate) fn before_delete_account(app: &AppHandle, owner: &str) -> Result<(), AppError> {
    let state = app.state::<StudioState>();
    let ids: Vec<_> = state
        .lock()?
        .iter()
        .filter(|j| j.owner == owner && j.live)
        .map(|j| j.id)
        .collect();
    for id in ids {
        if let Some(v) = app.get_webview(&label(id)) {
            v.close().map_err(|_| close_error())?;
        }
    }
    state.lock()?.retain(|j| j.owner != owner);
    Ok(())
}
pub(crate) fn account_busy(app: &AppHandle, owner: &str) -> Result<bool, AppError> {
    let jobs = app.state::<StudioState>();
    Ok(jobs
        .lock()?
        .iter()
        .any(|job| job.owner == owner && job.live))
}

fn request(
    mode: Mode,
    prompt: &str,
    option: &str,
    reference: Option<&str>,
) -> Result<String, AppError> {
    let prompt = prompt.trim();
    if prompt.is_empty()
        || prompt.chars().count() > 4000
        || prompt
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(error(
            "invalid_creative_prompt",
            "请输入有效提示词，最多 4000 字。",
            false,
        ));
    }
    let kind = match (mode, option) {
        (Mode::Image, "1024x1024" | "1536x1024" | "1024x1536") => "图片",
        (Mode::Video, "16:9" | "1:1" | "9:16") => "视频",
        _ => return Err(error("invalid_creative_options", "生成规格无效。", false)),
    };
    if let Some(r) = reference {
        media::validate_reference(r)?;
    }
    let instruction = if reference.is_some() {
        "请使用本条消息附加的参考图。"
    } else {
        ""
    };
    Ok(format!("请生成{kind}（{option}）。{instruction}\n{prompt}"))
}
fn generate(
    app: AppHandle,
    mode: Mode,
    prompt: String,
    option: String,
    reference: Option<String>,
) -> Result<CreativeTask, AppError> {
    let prompt = request(mode, &prompt, &option, reference.as_deref())?;
    let id = Uuid::new_v4();
    let (view, owner) = studio::with_accounts(&app, |owners| {
        let state = app.state::<StudioState>();
        let now = crate::browser::now();
        let explicitly_invalid = crate::browser::snapshot(&app)?
            .runtimes
            .into_iter()
            .filter(|runtime| {
                session_explicitly_invalid(
                    runtime.session_status,
                    runtime.session_source,
                    runtime.session_checked_at,
                    now,
                )
            })
            .map(|runtime| runtime.account_id)
            .collect::<std::collections::HashSet<_>>();
        let mut eligible = Vec::new();
        for owner in owners {
            if explicitly_invalid.contains(&owner) {
                continue;
            }
            match crate::feature_store::proxy_url_for_account(&app, &owner, None) {
                Ok(_) => eligible.push(owner),
                Err(error) if error.code == "proxy_route_unavailable" => {}
                Err(error) => return Err(error),
            }
        }
        let owner = state.reserve(eligible, id, mode)?;
        let view = studio::open(&app, &owner, &label(id)).inspect_err(|_| {
            if let Ok(mut jobs) = state.lock() {
                jobs.retain(|entry| entry.id != id);
            }
        })?;
        Ok((view, owner))
    })?;
    if let Err(error) = crate::browser::product_store::start_creative(
        &app,
        &id.to_string(),
        &owner,
        if mode == Mode::Image {
            "image"
        } else {
            "video"
        },
    ) {
        let _ = view.close();
        if let Ok(mut jobs) = app.state::<StudioState>().lock() {
            jobs.retain(|entry| entry.id != id);
        }
        return Err(error);
    }
    let _ =
        crate::browser::product_store::finish_creative(&app, &id.to_string(), "processing", None);
    let worker_app = app.clone();
    async_runtime::spawn_blocking(move || {
        let result = worker::run(&view, mode, &prompt, reference.as_deref());
        let closed = view.close().is_ok();
        let status = if closed && result.is_ok() {
            "completed"
        } else {
            "unknown"
        };
        let message = if closed {
            result
                .as_ref()
                .err()
                .map(|failure| failure.safe_message.as_str())
        } else {
            Some("无法确认任务视图已关闭；请在对应账号检查结果，不会自动重新提交")
        };
        let _ = crate::browser::product_store::finish_creative(
            &worker_app,
            &id.to_string(),
            status,
            message,
        );
        if let Ok(mut jobs) = worker_app.state::<StudioState>().lock()
            && let Some(job) = jobs.iter_mut().find(|entry| entry.id == id)
        {
            job.live = !closed;
            job.result = Some(if closed {
                result.map(Arc::new)
            } else {
                Err(close_error())
            });
        }
    });
    Ok(CreativeTask {
        id,
        mode,
        status: "processing",
        progress: 0,
        media_url: None,
    })
}

#[tauri::command]
pub(super) async fn creative_generate_image(
    webview: Webview,
    app: AppHandle,
    prompt: String,
    size: String,
    reference_image: Option<String>,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    async_runtime::spawn_blocking(move || generate(app, Mode::Image, prompt, size, reference_image))
        .await
        .map_err(|_| error("creative_worker_unavailable", "无法启动生成任务。", false))?
}
#[tauri::command]
pub(super) async fn creative_generate_video(
    webview: Webview,
    app: AppHandle,
    prompt: String,
    aspect_ratio: String,
    reference_image: Option<String>,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    async_runtime::spawn_blocking(move || {
        generate(app, Mode::Video, prompt, aspect_ratio, reference_image)
    })
    .await
    .map_err(|_| error("creative_worker_unavailable", "无法启动生成任务。", false))?
}
#[tauri::command]
pub(super) async fn creative_get_task(
    webview: Webview,
    state: State<'_, StudioState>,
    mode: String,
    task_id: String,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    let jobs = state.lock()?;
    lookup(&jobs, &mode, &task_id)?.task()
}
#[tauri::command]
pub(super) async fn creative_save_result(
    webview: Webview,
    app: AppHandle,
    state: State<'_, StudioState>,
    mode: String,
    task_id: String,
) -> Result<String, AppError> {
    authorize(&webview)?;
    let media = {
        let jobs = state.lock()?;
        lookup(&jobs, &mode, &task_id)?
            .result
            .clone()
            .ok_or_else(|| error("creative_task_not_completed", "任务尚未完成。", false))??
    };
    let directory = crate::browser::download_folder(&app)?;
    let history_directory = directory.clone();
    let saved_name = async_runtime::spawn_blocking(move || media.save(&directory))
        .await
        .map_err(|_| media::file_error())??;
    let saved_path = history_directory.join(&saved_name);
    if let Err(mut history_error) = crate::browser::product_store::mark_creative_saved(
        &app,
        &task_id,
        &saved_name,
        saved_path.clone(),
    ) {
        let cleanup_path = saved_path;
        let rolled_back =
            async_runtime::spawn_blocking(move || std::fs::remove_file(cleanup_path).is_ok())
                .await
                .unwrap_or(false);
        if !rolled_back {
            history_error.safe_message =
                "结果文件已写入下载目录，但本机历史更新失败且无法清理文件；请先检查下载目录，避免重复保存".into();
        }
        return Err(history_error);
    }
    Ok(saved_name)
}
#[tauri::command]
pub(super) async fn creative_save_local_result(
    webview: Webview,
    app: AppHandle,
    data_url: String,
) -> Result<String, AppError> {
    authorize(&webview)?;
    let media = media::from_video_data_url(&data_url)?;
    let directory = crate::browser::download_folder(&app)?;
    async_runtime::spawn_blocking(move || media.save(&directory))
        .await
        .map_err(|_| media::file_error())?
}
