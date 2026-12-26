use crate::{
    authorize,
    browser::{AppError, studio},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{AppHandle, Manager, State, Webview, async_runtime};
use uuid::Uuid;

mod media;
mod recovery;
mod worker;
pub(crate) use media::preview;
#[cfg(test)]
mod tests;

const MAX_ACTIVE: usize = 2;
const MAX_TASKS: usize = 24;
const MAX_CACHE_BYTES: usize = 256 * 1024 * 1024;
const MAX_VIDEO_FAILOVERS: usize = 3;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BriefOptions {
    #[serde(default)]
    pub camera: Option<String>,
    #[serde(default)]
    pub beats: Option<String>,
    #[serde(default)]
    pub audio: Option<String>,
    #[serde(default)]
    pub preserve: Option<String>,
    #[serde(default)]
    pub avoid: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GenerateOptions {
    #[serde(default)]
    pub duration: Option<u16>,
    #[serde(default)]
    pub video_mode: Option<String>,
    #[serde(default)]
    pub references: Option<Vec<media::ReferenceInput>>,
    #[serde(default)]
    pub brief: Option<BriefOptions>,
    #[serde(default)]
    pub strategy: Option<String>,
    #[serde(default)]
    pub auto_failover: Option<bool>,
}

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
    fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Video => "video",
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
    stage: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    safe_message: Option<String>,
    can_cancel: bool,
}
struct Entry {
    id: Uuid,
    owner: String,
    mode: Mode,
    stage: &'static str,
    cancel: Arc<AtomicBool>,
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
        let progress = match self.stage {
            "preparing" => 10,
            "attaching" => 20,
            "submitting" => 35,
            "generating" => 65,
            "extracting" => 90,
            "completed" => 100,
            _ => 0,
        };
        Ok(CreativeTask {
            id: self.id,
            mode: self.mode,
            status: if media.is_some() {
                "completed"
            } else {
                "processing"
            },
            progress: if media.is_some() { 100 } else { progress },
            media_url: media.map(|m| m.preview_url(self.id)),
            stage: if media.is_some() {
                "completed"
            } else {
                self.stage
            },
            account_id: Some(self.owner.clone()),
            error_code: None,
            safe_message: None,
            can_cancel: self.live && self.result.is_none(),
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

fn finish_worker(
    app: &AppHandle,
    id: Uuid,
    view: &Webview,
    result: Result<media::Media, AppError>,
) {
    let closed = view.close().is_ok();
    let status = if closed && result.is_ok() {
        "completed"
    } else if matches!(&result, Err(e) if e.code == "creative_cancelled") {
        "failed"
    } else {
        "unknown"
    };
    let final_stage = if status == "completed" {
        "completed"
    } else if matches!(&result, Err(e) if e.code == "creative_cancelled") {
        "cancelled"
    } else {
        "failed"
    };
    let message = if closed {
        result
            .as_ref()
            .err()
            .map(|failure| failure.safe_message.as_str())
    } else {
        Some("无法确认任务视图已关闭；请在对应账号检查结果，不会自动重新提交")
    };
    let _ = crate::browser::product_store::finish_creative(app, &id.to_string(), status, message);
    if let Ok(mut jobs) = app.state::<StudioState>().lock()
        && let Some(job) = jobs.iter_mut().find(|entry| entry.id == id)
    {
        job.live = !closed;
        job.stage = final_stage;
        job.result = Some(if closed {
            result.map(Arc::new)
        } else {
            Err(close_error())
        });
        prune_cache(&mut jobs);
    }
}
fn prune_cache(jobs: &mut VecDeque<Entry>) {
    let mut cached_bytes: usize = jobs
        .iter()
        .filter_map(|j| j.result.as_ref()?.as_ref().ok().map(|m| m.byte_len()))
        .sum();
    while jobs.len() > MAX_TASKS || cached_bytes > MAX_CACHE_BYTES {
        let Some(idx) = jobs.iter().position(|j| !j.live) else {
            break;
        };
        if let Some(removed) = jobs.remove(idx)
            && let Some(Ok(m)) = removed.result
        {
            cached_bytes = cached_bytes.saturating_sub(m.byte_len());
        }
    }
}
fn set_stage(app: &AppHandle, id: Uuid, stage: &'static str) {
    if let Ok(mut jobs) = app.state::<StudioState>().lock()
        && let Some(job) = jobs.iter_mut().find(|entry| entry.id == id)
    {
        job.stage = stage;
    }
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
        // Pick first caller-ordered owner when deterministic, or random fallback.
        let owner = owners.swap_remove(0);
        if jobs.len() >= MAX_TASKS
            && let Some(i) = jobs.iter().position(|j| !j.live)
        {
            jobs.remove(i);
        }
        jobs.push_back(Entry {
            id,
            owner: owner.clone(),
            mode,
            stage: "preparing",
            cancel: Arc::new(AtomicBool::new(false)),
            result: None,
            live: true,
        });
        Ok(owner)
    }
    // False joins an existing workflow or reuses media already held for this task.
    fn reserve_recovery(&self, owner: &str, id: Uuid, mode: Mode) -> Result<bool, AppError> {
        let mut jobs = self.lock()?;
        if let Some(entry) = jobs.iter().find(|entry| entry.id == id) {
            if entry.owner != owner || entry.mode != mode {
                return Err(error(
                    "creative_recovery_mismatch",
                    "本机任务的原账号或类型不匹配，未启动恢复。",
                    false,
                ));
            }
            if entry.live {
                if let Some(Err(failure)) = &entry.result {
                    return Err(failure.clone());
                }
                return Ok(false);
            }
            if entry.result.as_ref().is_some_and(Result::is_ok) {
                return Ok(false);
            }
        }
        if jobs.iter().any(|entry| entry.live && entry.owner == owner)
            || jobs.iter().filter(|entry| entry.live).count() >= MAX_ACTIVE
        {
            return Err(error(
                "creative_busy",
                "原账号或创意任务名额正被占用，请稍后手动恢复。",
                true,
            ));
        }
        if let Some(entry) = jobs.iter_mut().find(|entry| entry.id == id) {
            entry.result = None;
            entry.stage = "preparing";
            entry.cancel.store(false, Ordering::Release);
            entry.live = true;
        } else {
            if jobs.len() >= MAX_TASKS
                && let Some(index) = jobs.iter().position(|entry| !entry.live)
            {
                jobs.remove(index);
            }
            jobs.push_back(Entry {
                id,
                owner: owner.into(),
                mode,
                stage: "preparing",
                cancel: Arc::new(AtomicBool::new(false)),
                result: None,
                live: true,
            });
        }
        Ok(true)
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

#[cfg(test)]
fn request(
    mode: Mode,
    prompt: &str,
    option: &str,
    reference: Option<&str>,
) -> Result<String, AppError> {
    let refs = reference
        .map(|data| {
            vec![media::ReferenceInput {
                kind: "image".into(),
                data_url: data.to_owned(),
                file_name: None,
            }]
        })
        .unwrap_or_default();
    request_v2(mode, prompt, option, &refs, &GenerateOptions::default()).map(|(p, _)| p)
}

fn request_v2(
    mode: Mode,
    prompt: &str,
    option: &str,
    references: &[media::ReferenceInput],
    options: &GenerateOptions,
) -> Result<(String, Vec<Vec<u8>>), AppError> {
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
        (
            Mode::Image,
            "1024x1024" | "1536x1024" | "1024x1536" | "21:9" | "16:9" | "4:3" | "1:1" | "3:4"
            | "9:16" | "3:2" | "2:3",
        ) => "图片",
        (Mode::Video, "21:9" | "16:9" | "4:3" | "1:1" | "3:4" | "9:16") => "视频",
        _ => return Err(error("invalid_creative_options", "生成规格无效。", false)),
    };
    let duration = options.duration.unwrap_or(8);
    if mode == Mode::Video && !(4..=30).contains(&duration) {
        return Err(error(
            "invalid_creative_options",
            "视频时长需在 4 到 30 秒之间。",
            false,
        ));
    }
    let video_mode = options.video_mode.as_deref().unwrap_or("standard");
    if !matches!(video_mode, "standard" | "edit" | "extend") {
        return Err(error("invalid_creative_options", "视频模式无效。", false));
    }
    let digests = media::validate_references(references)?;
    let mut parts = Vec::new();
    if mode == Mode::Video {
        parts.push(format!("请生成{kind}（{option}，时长约 {duration} 秒）。"));
        if video_mode == "edit" {
            parts.push("Edit @Video1, do not continue it.".into());
        } else if video_mode == "extend" {
            parts.push("Extend @Video1 seamlessly.".into());
        }
    } else {
        parts.push(format!("请生成{kind}（{option}）。"));
    }
    if !references.is_empty() {
        let mut img_i = 0;
        let mut vid_i = 0;
        let mut aud_i = 0;
        let mut legend = Vec::new();
        for item in references {
            match item.kind.as_str() {
                "image" => {
                    img_i += 1;
                    legend.push(format!("@Image{img_i}[图{img_i}]"));
                }
                "video" => {
                    vid_i += 1;
                    legend.push(format!("@Video{vid_i}[视频{vid_i}]"));
                }
                "audio" => {
                    aud_i += 1;
                    legend.push(format!("@Audio{aud_i}[音频{aud_i}]"));
                }
                _ => {}
            }
        }
        parts.push(format!(
            "请使用本条消息附加的参考图/素材：{}。",
            legend.join("、")
        ));
    }
    if let Some(brief) = &options.brief {
        for (label, val) in [
            ("镜头", brief.camera.as_deref()),
            ("节奏分镜", brief.beats.as_deref()),
            ("音频氛围", brief.audio.as_deref()),
            ("保持不变", brief.preserve.as_deref()),
            ("避免元素", brief.avoid.as_deref()),
        ] {
            if let Some(v) = val.map(str::trim).filter(|s| !s.is_empty()) {
                parts.push(format!("{label}：{v}"));
            }
        }
    }
    parts.push(prompt.to_owned());
    Ok((parts.join("\n"), digests))
}
fn generation_candidates(
    owners: Vec<String>,
    target: Option<&str>,
) -> Result<Vec<String>, AppError> {
    let Some(target) = target else {
        return Ok(owners);
    };
    if !owners.iter().any(|owner| owner == target) {
        return Err(error(
            "creative_account_not_found",
            "固定目标账号不存在；没有提交生成任务。",
            false,
        ));
    }
    Ok(vec![target.to_owned()])
}

fn rank_candidates(
    app: &AppHandle,
    mut eligible: Vec<String>,
    mode: Mode,
    strategy: &str,
) -> Vec<String> {
    if eligible.len() <= 1 || strategy == "fixed" {
        return eligible;
    }
    if strategy == "random" {
        let bytes = Uuid::new_v4().into_bytes();
        let idx =
            u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize % eligible.len();
        eligible.swap(0, idx);
        return eligible;
    }
    let Ok(snap) = crate::browser::snapshot(app) else {
        return eligible;
    };
    let now = crate::browser::now();
    eligible.sort_by(|a, b| {
        let rt_a = snap.runtimes.iter().find(|r| r.account_id == *a);
        let rt_b = snap.runtimes.iter().find(|r| r.account_id == *b);
        let score = |rt: Option<&crate::browser::Runtime>| {
            rt.and_then(|r| r.quota.as_ref())
                .and_then(|q| crate::browser::quota::is_switchable_score(q, now))
                .unwrap_or(0)
        };
        if strategy == "videoReady" && mode == Mode::Video {
            let count = |rt: Option<&crate::browser::Runtime>| {
                rt.and_then(|r| r.video_cooldown.as_ref())
                    .map_or(0, |vc| vc.count24h)
            };
            count(rt_a)
                .cmp(&count(rt_b))
                .then_with(|| score(rt_b).cmp(&score(rt_a)))
        } else {
            score(rt_b).cmp(&score(rt_a))
        }
    });
    eligible
}

fn collect_references(
    reference: Option<String>,
    options: &GenerateOptions,
) -> Vec<media::ReferenceInput> {
    let mut refs = options.references.clone().unwrap_or_default();
    if refs.is_empty()
        && let Some(data_url) = reference
    {
        refs.push(media::ReferenceInput {
            kind: "image".into(),
            data_url,
            file_name: None,
        });
    }
    if options.video_mode.as_deref() == Some("edit") {
        refs.sort_by_key(|r| if r.kind == "video" { 0 } else { 1 });
    }
    refs
}

fn generate(
    app: AppHandle,
    mode: Mode,
    prompt: String,
    option: String,
    reference: Option<String>,
    target_account: Option<String>,
    options: GenerateOptions,
) -> Result<CreativeTask, AppError> {
    let references = collect_references(reference, &options);
    let (prompt, ref_digests) = request_v2(mode, &prompt, &option, &references, &options)?;
    let strategy = if target_account.is_some() {
        "fixed"
    } else {
        options.strategy.as_deref().unwrap_or("videoReady")
    };
    let id = Uuid::new_v4();
    let (view, owner, cancel_flag, failover_enabled, fallback_pool) =
        studio::with_accounts(&app, |owners| {
            let owners = generation_candidates(owners, target_account.as_deref())?;
            let snap = crate::browser::snapshot(&app)?;
            let now = crate::browser::now();
            let failover = options
                .auto_failover
                .unwrap_or(snap.settings.video_quota_auto_failover)
                && strategy != "fixed"
                && mode == Mode::Video;
            let hibernated: std::collections::HashSet<_> = snap
                .accounts
                .iter()
                .filter(|a| a.hibernated)
                .map(|a| a.id.clone())
                .collect();
            let explicitly_invalid: std::collections::HashSet<_> = snap
                .runtimes
                .iter()
                .filter(|runtime| {
                    session_explicitly_invalid(
                        runtime.session_status,
                        runtime.session_source,
                        runtime.session_checked_at,
                        now,
                    )
                })
                .map(|runtime| runtime.account_id.clone())
                .collect();
            let mut eligible = Vec::new();
            let mut cooling = Vec::new();
            for owner in owners {
                if hibernated.contains(&owner) || explicitly_invalid.contains(&owner) {
                    continue;
                }
                if mode == Mode::Video
                    && strategy != "fixed"
                    && crate::browser::is_video_cooling(&app, &owner)
                {
                    cooling.push(owner);
                    continue;
                }
                match crate::feature_store::proxy_url_for_account(&app, &owner, None) {
                    Ok(_) => eligible.push(owner),
                    Err(error) if error.code == "proxy_route_unavailable" => {}
                    Err(error) => return Err(error),
                }
            }
            if eligible.is_empty() && !cooling.is_empty() {
                let earliest = crate::browser::earliest_video_recovery(&app, &cooling)
                    .map(|ts| format!("（预计最早恢复时间戳：{ts}）"))
                    .unwrap_or_default();
                return Err(error(
                    "video_all_cooling",
                    &format!("所有可用账号的视频通道均在冷却中{earliest}。"),
                    true,
                ));
            }
            let ranked = rank_candidates(&app, eligible, mode, strategy);
            let state = app.state::<StudioState>();
            let owner = state.reserve(ranked.clone(), id, mode)?;
            let cancel_flag = state
                .lock()?
                .iter()
                .find(|e| e.id == id)
                .map(|e| Arc::clone(&e.cancel))
                .unwrap_or_else(|| Arc::new(AtomicBool::new(false)));
            if let Err(failure) = crate::browser::product_store::start_creative(
                &app,
                &id.to_string(),
                &owner,
                mode.as_str(),
            ) {
                state.lock()?.retain(|entry| entry.id != id);
                return Err(failure);
            }
            let view = studio::open(&app, &owner, &label(id)).inspect_err(|failure| {
                if let Ok(mut jobs) = state.lock() {
                    jobs.retain(|entry| entry.id != id);
                }
                let _ = crate::browser::product_store::finish_creative(
                    &app,
                    &id.to_string(),
                    "unknown",
                    Some(&failure.safe_message),
                );
            })?;
            let remaining = ranked
                .into_iter()
                .filter(|id_item| id_item != &owner)
                .collect::<Vec<_>>();
            Ok((view, owner, cancel_flag, failover, remaining))
        })?;
    let _ =
        crate::browser::product_store::finish_creative(&app, &id.to_string(), "processing", None);
    let worker_app = app.clone();
    let owner_ret = owner.clone();
    async_runtime::spawn_blocking(move || {
        let mut current_view = view;
        let mut current_owner = owner;
        let mut pool = fallback_pool;
        let mut attempts = 0usize;
        let result = loop {
            let attempt_owner = current_owner.clone();
            let res = worker::run(
                &current_view,
                mode,
                &prompt,
                &references,
                &ref_digests,
                &cancel_flag,
                |thread_id| {
                    crate::browser::product_store::capture_creative_thread(
                        &worker_app,
                        &id.to_string(),
                        &attempt_owner,
                        mode.as_str(),
                        thread_id,
                    )
                },
                |stage| set_stage(&worker_app, id, stage),
            );
            let cooldown_kind = match &res {
                Err(e) if e.code == "video_weekly_limit" => Some("weekly"),
                Err(e) if e.code == "video_24h_limit" => Some("rolling24h"),
                Err(e) if e.code == "video_region_limit" => Some("region"),
                _ => None,
            };
            if let Some(kind) = cooldown_kind {
                let reason = res
                    .as_ref()
                    .err()
                    .map_or("video limit", |e| e.safe_message.as_str());
                crate::browser::record_video_cooldown(
                    &worker_app,
                    &current_owner,
                    kind,
                    reason,
                    None,
                );
                if failover_enabled && attempts < MAX_VIDEO_FAILOVERS && !pool.is_empty() {
                    let next_owner = pool.remove(0);
                    let _ = current_view.close();
                    if let Ok(next_view) = studio::open(&worker_app, &next_owner, &label(id)) {
                        attempts += 1;
                        current_owner = next_owner;
                        current_view = next_view;
                        continue;
                    }
                }
            } else if res.is_ok() && mode == Mode::Video {
                crate::browser::record_video_success(&worker_app, &current_owner);
            }
            break res;
        };
        finish_worker(&worker_app, id, &current_view, result);
    });
    Ok(CreativeTask {
        id,
        mode,
        status: "processing",
        progress: 10,
        media_url: None,
        stage: "preparing",
        account_id: Some(owner_ret),
        error_code: None,
        safe_message: None,
        can_cancel: true,
    })
}

#[tauri::command]
pub(super) async fn creative_generate_image(
    webview: Webview,
    app: AppHandle,
    prompt: String,
    size: String,
    reference_image: Option<String>,
    options: Option<GenerateOptions>,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    async_runtime::spawn_blocking(move || {
        generate(
            app,
            Mode::Image,
            prompt,
            size,
            reference_image,
            None,
            options.unwrap_or_default(),
        )
    })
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
    options: Option<GenerateOptions>,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    async_runtime::spawn_blocking(move || {
        generate(
            app,
            Mode::Video,
            prompt,
            aspect_ratio,
            reference_image,
            None,
            options.unwrap_or_default(),
        )
    })
    .await
    .map_err(|_| error("creative_worker_unavailable", "无法启动生成任务。", false))?
}
#[tauri::command]
pub(super) async fn creative_generate_image_for_account(
    webview: Webview,
    app: AppHandle,
    account_id: String,
    prompt: String,
    size: String,
    reference_image: Option<String>,
    options: Option<GenerateOptions>,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    async_runtime::spawn_blocking(move || {
        generate(
            app,
            Mode::Image,
            prompt,
            size,
            reference_image,
            Some(account_id),
            options.unwrap_or_default(),
        )
    })
    .await
    .map_err(|_| error("creative_worker_unavailable", "无法启动生成任务。", false))?
}
#[tauri::command]
pub(super) async fn creative_generate_video_for_account(
    webview: Webview,
    app: AppHandle,
    account_id: String,
    prompt: String,
    aspect_ratio: String,
    reference_image: Option<String>,
    options: Option<GenerateOptions>,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    async_runtime::spawn_blocking(move || {
        generate(
            app,
            Mode::Video,
            prompt,
            aspect_ratio,
            reference_image,
            Some(account_id),
            options.unwrap_or_default(),
        )
    })
    .await
    .map_err(|_| error("creative_worker_unavailable", "无法启动生成任务。", false))?
}
#[tauri::command]
pub(super) async fn creative_cancel_task(
    webview: Webview,
    app: AppHandle,
    mode: String,
    task_id: String,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    let mode = Mode::parse(&mode)?;
    let id = Uuid::try_parse(&task_id).map_err(|_| not_found())?;
    let owner = {
        let state = app.state::<StudioState>();
        let mut jobs = state.lock()?;
        let job = jobs
            .iter_mut()
            .find(|e| e.id == id && e.mode == mode)
            .ok_or_else(not_found)?;
        job.cancel.store(true, Ordering::Release);
        job.stage = "cancelled";
        job.owner.clone()
    };
    if let Some(view) = app.get_webview(&label(id)) {
        let _ = view.close();
    }
    let _ = crate::browser::product_store::finish_creative(
        &app,
        &id.to_string(),
        "failed",
        Some("任务已取消"),
    );
    Ok(CreativeTask {
        id,
        mode,
        status: "failed",
        progress: 0,
        media_url: None,
        stage: "cancelled",
        account_id: Some(owner),
        error_code: Some("creative_cancelled".into()),
        safe_message: Some("任务已取消。".into()),
        can_cancel: false,
    })
}
#[tauri::command]
pub(super) async fn creative_get_task(
    webview: Webview,
    app: AppHandle,
    mode: String,
    task_id: String,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    let mode = Mode::parse(&mode)?;
    let id = Uuid::try_parse(&task_id).map_err(|_| not_found())?;
    async_runtime::spawn_blocking(move || recovery::query(&app, mode, id))
        .await
        .map_err(|_| error("creative_worker_unavailable", "无法读取本机任务。", false))?
}

#[tauri::command]
pub(super) async fn creative_recover_task(
    webview: Webview,
    app: AppHandle,
    mode: String,
    task_id: String,
) -> Result<CreativeTask, AppError> {
    authorize(&webview)?;
    let mode = Mode::parse(&mode)?;
    let id = Uuid::try_parse(&task_id).map_err(|_| not_found())?;
    async_runtime::spawn_blocking(move || recovery::start(app, mode, id))
        .await
        .map_err(|_| error("creative_worker_unavailable", "无法启动只读恢复。", false))?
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
    let media = media::from_local_data_url(&data_url)?;
    let directory = crate::browser::download_folder(&app)?;
    async_runtime::spawn_blocking(move || media.save(&directory))
        .await
        .map_err(|_| media::file_error())?
}

#[derive(Clone, Debug)]
pub(crate) struct LiveTaskSnapshot {
    pub id: Uuid,
    pub status: &'static str,
    pub stage: &'static str,
    pub account_id: Option<String>,
    pub error_code: Option<String>,
    pub safe_message: Option<String>,
}

impl From<CreativeTask> for LiveTaskSnapshot {
    fn from(task: CreativeTask) -> Self {
        Self {
            id: task.id,
            status: task.status,
            stage: task.stage,
            account_id: task.account_id,
            error_code: task.error_code,
            safe_message: task.safe_message,
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_live_generate(
    app: AppHandle,
    mode: &str,
    prompt: String,
    option: String,
    target_account: Option<String>,
    references: Vec<(String, String, Option<String>)>,
    strategy: Option<String>,
    auto_failover: Option<bool>,
    duration: Option<u16>,
) -> Result<LiveTaskSnapshot, AppError> {
    let mode = Mode::parse(mode)?;
    let refs = references
        .into_iter()
        .map(|(kind, data_url, file_name)| media::ReferenceInput {
            kind,
            data_url,
            file_name,
        })
        .collect();
    let options = GenerateOptions {
        duration,
        video_mode: None,
        references: Some(refs),
        brief: None,
        strategy,
        auto_failover,
    };
    generate(app, mode, prompt, option, None, target_account, options).map(Into::into)
}

pub(crate) fn poll_live_task(
    app: &AppHandle,
    mode: &str,
    task_id: Uuid,
) -> Result<LiveTaskSnapshot, AppError> {
    let mode = Mode::parse(mode)?;
    recovery::query(app, mode, task_id).map(Into::into)
}

pub(crate) fn run_live_recover(
    app: AppHandle,
    mode: &str,
    task_id: Uuid,
) -> Result<LiveTaskSnapshot, AppError> {
    let mode = Mode::parse(mode)?;
    recovery::start(app.clone(), mode, task_id).map(Into::into)
}

pub(crate) fn task_media_bytes(app: &AppHandle, mode: &str, task_id: Uuid) -> Option<usize> {
    let mode = Mode::parse(mode).ok()?;
    let state = app.state::<StudioState>();
    let jobs = state.lock().ok()?;
    jobs.iter()
        .find(|entry| entry.id == task_id && entry.mode == mode)
        .and_then(|entry| entry.result.as_ref())
        .and_then(|res| res.as_ref().ok())
        .map(|media| media.byte_len())
}

pub(crate) fn live_view_diag(app: &AppHandle, task_id: Uuid) -> Option<String> {
    let view = app.get_webview(&label(task_id))?;
    let expr = r#"(()=>{try{
if(location.origin!=='https://muse.ai')return 'non-muse';
const clean=(v,max)=>String(v||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,max);
const clsOf=(el,max)=>{const rx=/hatch|img|load|spin|skel|err|fail|thumb|btn|video|play|blur|hid|opac|card|widget|attach|media|avatar|bg|wall/i;const out=String(el.className||'').split(/\s+/).filter(t=>rx.test(t)).map(t=>clean(t,28)).filter(Boolean).slice(0,max);return out.length?out:undefined;};
const rectOf=el=>{const r=el.getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height);};
const protoOf=s=>{if(!s)return 'none';if(s.startsWith('blob:https://muse.ai/'))return 'blob:same';if(s.startsWith('blob:'))return 'blob:other';try{const u=new URL(s);return ['https:','data:','http:'].includes(u.protocol)?u.protocol:'other';}catch(_){return 'other';}};
const users=[...document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"][class*="chat-user-bubble"]')];
const user=users.length===1?users[0]:null;
const excl='form,aside,nav,[class*="group/msg"]';
const rawAtts=[...document.querySelectorAll('[data-testid^="hatch-chat-attachment-presentation-"]')];
const afterOk=el=>Boolean(user&&!el.closest(excl)&&!user.contains(el)&&(user.compareDocumentPosition(el)&4));
const allImgs=[...document.querySelectorAll('img')];
const allVids=[...document.querySelectorAll('video')];
const allCanvas=[...document.querySelectorAll('canvas')];
const afterImgs=allImgs.filter(afterOk);
const afterVids=allVids.filter(afterOk);
const wraps=[...document.querySelectorAll('[data-hatch-video-wrapper]')];
const walk=(root)=>{const nodes=[];const stack=[{el:root,d:0}];while(stack.length&&nodes.length<12){const {el,d}=stack.shift();const dis=Boolean(el.disabled||el.getAttribute('aria-disabled')==='true');nodes.push({d,t:el.tagName,tid:clean(el.getAttribute('data-testid'),48)||undefined,role:clean(el.getAttribute('role'),24)||undefined,dis:dis||undefined,sh:Boolean(el.shadowRoot)||undefined,r:rectOf(el),c:clsOf(el,3)});for(const ch of [...el.children])stack.push({el:ch,d:d+1});}return nodes;};
const ancChain=(el,lim)=>{const out=[];let cur=el.parentElement;for(let i=0;i<lim&&cur;i++,cur=cur.parentElement){out.push({t:cur.tagName,tid:clean(cur.getAttribute('data-testid'),40)||undefined,c:clsOf(cur,2)});}return out;};
const sharedDepth=(a,b)=>{if(!a||!b)return -1;const set=[];let c=a;for(let i=0;i<8&&c;i++,c=c.parentElement)set.push(c);let d=b;for(let j=0;j<8&&d;j++,d=d.parentElement){if(set.includes(d))return j;}return -1;};
const mediaDetail=[...afterImgs,...afterVids].slice(0,4).map(el=>({t:el.tagName,proto:protoOf(el.currentSrc||el.src||''),r:rectOf(el),nw:Number(el.naturalWidth||0),nh:Number(el.naturalHeight||0),vw:Number(el.videoWidth||0),vh:Number(el.videoHeight||0),inAgent:Boolean(el.closest('div[class*="hatch-agent-bubble-bg"]')),sharedAnc:sharedDepth(rawAtts[0],el),anc:ancChain(el,5)}));
const otherImgs=allImgs.filter(el=>!afterOk(el)).slice(0,3).map(el=>({proto:protoOf(el.currentSrc||el.src||''),r:rectOf(el),nw:Number(el.naturalWidth||0),nh:Number(el.naturalHeight||0),inUser:Boolean(user&&user.contains(el)),inExcl:Boolean(el.closest(excl)),beforeUser:Boolean(user&&(user.compareDocumentPosition(el)&2))}));
return JSON.stringify({vis:document.visibilityState,hidden:document.hidden,vp:window.innerWidth+'x'+window.innerHeight,counts:{totalImg:allImgs.length,totalVid:allVids.length,totalCanvas:allCanvas.length,afterUserImg:afterImgs.length,afterUserVid:afterVids.length,userBubbles:users.length,agentBubbles:document.querySelectorAll('div[class*="hatch-agent-bubble-bg"]').length,attCount:rawAtts.length,wrapCount:wraps.length},attTree:rawAtts.slice(0,2).map(walk),mediaDetail,otherImgs});
}catch(_){return 'diag-err';}})()"#;
    let (send, recv) = std::sync::mpsc::sync_channel(1);
    view.eval_with_callback(expr, move |raw| {
        let _ = send.try_send(raw);
    })
    .ok()?;
    let raw = recv.recv_timeout(std::time::Duration::from_secs(3)).ok()?;
    let parsed: String = serde_json::from_str(&raw).unwrap_or(raw);
    Some(parsed.chars().take(3072).collect())
}

pub(crate) fn cancel_live_task(app: &AppHandle, mode: &str, task_id: Uuid) {
    let Ok(mode) = Mode::parse(mode) else {
        return;
    };
    if let Ok(mut jobs) = app.state::<StudioState>().lock()
        && let Some(job) = jobs.iter_mut().find(|e| e.id == task_id && e.mode == mode)
    {
        job.cancel.store(true, Ordering::Release);
        job.stage = "cancelled";
    }
    if let Some(view) = app.get_webview(&label(task_id)) {
        let _ = view.close();
    }
}
