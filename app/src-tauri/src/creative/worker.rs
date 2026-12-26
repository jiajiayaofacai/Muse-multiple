use super::{AppError, Mode, error, media};
use crate::browser::studio;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::Webview;

fn composer_error() -> AppError {
    error(
        "creative_composer_unavailable",
        "未能确认 Muse 新会话或发送控件。请检查账号登录和验证状态；本任务不会自动重发。",
        false,
    )
}
fn timeout() -> AppError {
    error(
        "creative_timeout",
        "等待 Muse 返回本次任务的媒体超时。请在账号中检查结果，避免重复提交。",
        false,
    )
}
fn cancelled_error() -> AppError {
    error("creative_cancelled", "任务已取消。", false)
}
fn eval(view: &Webview, expression: &str, max: usize, until: Instant) -> Result<String, AppError> {
    let remaining = until
        .checked_duration_since(Instant::now())
        .ok_or_else(timeout)?;
    // Re-check origin in the same evaluation as every access; a navigation invalidates the worker.
    let script = format!(
        "(()=>{{if(location.origin!=='https://muse.ai')return 'unavailable';try{{const v=({expression});return typeof v==='string' && v.length<={max}?v:'unavailable';}}catch{{return 'unavailable';}}}})()"
    );
    let (send, recv) = mpsc::sync_channel(1);
    view.eval_with_callback(script, move |json| {
        let _ = send.try_send(json);
    })
    .map_err(|_| composer_error())?;
    let raw = recv
        .recv_timeout(remaining.min(Duration::from_secs(10)))
        .map_err(|_| timeout())?;
    if raw.len() > max * 6 + 2 {
        return Err(composer_error());
    }
    serde_json::from_str(&raw).map_err(|_| composer_error())
}
fn pause() {
    thread::sleep(Duration::from_millis(500));
}
fn status_error(s: &str) -> AppError {
    match s {
        "attachment" => error(
            "creative_attachment_unconfirmed",
            "网页未确认附加参考素材，未发送生成请求。",
            false,
        ),
        "attach_reject" => error(
            "creative_attachment_rejected",
            "网页提示参考素材过大或格式不支持，请压缩或更换素材。",
            false,
        ),
        "video_weekly_limit" => error(
            "video_weekly_limit",
            "此账号已达 7 天周视频生成上限。",
            true,
        ),
        "video_24h_limit" => error("video_24h_limit", "此账号已达 24 小时视频生成上限。", true),
        "video_region_limit" => error("video_region_limit", "当前线路地区暂不支持视频生成。", true),
        "refusal" => error(
            "creative_refusal",
            "Muse 拒绝了本次生成请求，请调整提示词后重试。",
            false,
        ),
        "undelivered" => error(
            "creative_undelivered",
            "消息未能送达 Muse 服务器，请检查网络与账号状态。",
            false,
        ),
        "source" => error(
            "creative_media_origin",
            "媒体不属于允许的 Muse 来源，未获取结果。",
            false,
        ),
        "large" => media::too_large(),
        "media" => media::invalid(),
        _ => composer_error(),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run(
    view: &Webview,
    mode: Mode,
    prompt: &str,
    references: &[media::ReferenceInput],
    ref_digests: &[Vec<u8>],
    cancel: &AtomicBool,
    mut capture_thread: impl FnMut(&str) -> Result<(), AppError>,
    mut on_stage: impl FnMut(&'static str),
) -> Result<media::Media, AppError> {
    let end = Instant::now() + Duration::from_secs(300);
    let ready = Instant::now() + Duration::from_secs(40);
    on_stage("preparing");
    loop {
        if cancel.load(Ordering::Acquire) {
            return Err(cancelled_error());
        }
        if Instant::now() >= ready {
            return Err(composer_error());
        }
        if eval(
            view,
            "location.pathname==='/thread/new' && document.querySelector('textarea:not(:disabled)')?'ready':'waiting'",
            16,
            ready,
        )? == "ready"
        {
            break;
        }
        pause();
    }
    let first_ref = references.first().map(|r| r.data_url.as_str());
    let args = serde_json::json!({
        "mode": mode,
        "prompt": prompt,
        "reference": first_ref,
        "references": references,
        "limit": media::MAX_MEDIA,
    });
    if !references.is_empty() {
        on_stage("attaching");
    }
    let start = format!("{}({args})", include_str!("composer.js"));
    let status = eval(view, &start, 32, end)?;
    if status != "started" {
        return Err(status_error(&status));
    }
    let mut thread_id: Option<String> = None;
    let mut submitted = false;
    on_stage("submitting");
    let size = loop {
        if cancel.load(Ordering::Acquire) {
            return Err(cancelled_error());
        }
        let args = serde_json::json!({"threadId":thread_id,"prompt":prompt,"submitted":submitted});
        let expression = format!("{}({args})", include_str!("capture.js"));
        let s = eval(view, &expression, 160, end)?;
        if s == "submitted" {
            submitted = true;
            on_stage("generating");
            continue;
        }
        if let Some(id) = s.strip_prefix("thread:") {
            if !studio::valid_thread_id(id) {
                return Err(composer_error());
            }
            if let Some(previous) = &thread_id {
                if previous != id {
                    return Err(composer_error());
                }
            } else {
                let capture_until = (Instant::now() + Duration::from_secs(10)).min(end);
                loop {
                    match capture_thread(id) {
                        Err(failure)
                            if failure.code == "workspace_busy"
                                && Instant::now() < capture_until =>
                        {
                            pause();
                        }
                        result => {
                            result?;
                            break;
                        }
                    }
                }
                thread_id = Some(id.to_owned());
                on_stage("generating");
            }
            continue;
        }
        if let Some(n) = s
            .strip_prefix("ready:")
            .and_then(|v| v.parse::<usize>().ok())
        {
            if thread_id.is_none() {
                return Err(composer_error());
            }
            break n;
        }
        if s != "waiting" {
            return Err(status_error(&s));
        }
        pause();
    };
    if size == 0 {
        return Err(media::invalid());
    }
    if size > media::MAX_MEDIA {
        return Err(media::too_large());
    }
    on_stage("extracting");
    let thread_id = thread_id.ok_or_else(composer_error)?;
    let mut bytes = Vec::with_capacity(size);
    while bytes.len() < size {
        if cancel.load(Ordering::Acquire) {
            return Err(cancelled_error());
        }
        let offset = bytes.len();
        let n = (size - offset).min(48 * 1024);
        let encoded_len = n.div_ceil(3) * 4;
        let b64 = eval(
            view,
            &format!(
                "location.pathname==='/thread/{thread_id}'?window.__museStudioRead({offset},{n}):'unavailable'"
            ),
            encoded_len,
            end,
        )?;
        if b64.len() != encoded_len {
            return Err(media::invalid());
        }
        let chunk = STANDARD.decode(b64).map_err(|_| media::invalid())?;
        if chunk.len() != n {
            return Err(media::invalid());
        }
        bytes.extend_from_slice(&chunk);
    }
    media::Media::new_with_digests(mode, bytes, ref_digests)
}

fn recovery_error(message: &str) -> AppError {
    error("creative_recovery_unknown", message, false)
}
fn recovery_timeout() -> AppError {
    recovery_error("原 Muse 线程未在限定时间内返回可确认媒体；任务状态未知，未重新提交。")
}
fn recovery_status_error(status: &str) -> AppError {
    match status {
        "source" => error(
            "creative_media_origin",
            "媒体不属于允许的 Muse 来源；原任务状态仍未知，未重新提交。",
            false,
        ),
        "large" => media::too_large(),
        "media" => media::invalid(),
        "ambiguous" | "composer" => {
            recovery_error("原线程已导航、过期，或消息/媒体归属不明确；恢复状态未知，未重新提交。")
        }
        _ => recovery_error("原线程没有可安全确认的结果；任务状态未知，未重新提交。"),
    }
}
fn eval_recovery(
    view: &Webview,
    expression: &str,
    max: usize,
    until: Instant,
    invalidated: &AtomicBool,
) -> Result<String, AppError> {
    if invalidated.load(Ordering::Acquire) {
        return Err(recovery_status_error("composer"));
    }
    let result = eval(view, expression, max, until).map_err(|_| recovery_timeout())?;
    if invalidated.load(Ordering::Acquire) {
        return Err(recovery_status_error("composer"));
    }
    Ok(result)
}

pub(super) fn recover(
    view: &Webview,
    mode: Mode,
    thread_id: &str,
    invalidated: &AtomicBool,
) -> Result<media::Media, AppError> {
    if !studio::valid_thread_id(thread_id) {
        return Err(recovery_status_error("composer"));
    }
    let end = Instant::now() + Duration::from_secs(300);
    let ready = Instant::now() + Duration::from_secs(40);
    let thread_path = format!("/thread/{thread_id}");
    let ready_expression = format!(
        "window.top===window && location.origin==='https://muse.ai' && location.pathname==='{thread_path}'?(()=>{{const n=document.querySelectorAll('div[class*=\"hatch-chat-groupable-bubble\"][class*=\"chat-user-bubble\"]').length;return n===0?'waiting':n===1?'ready':'ambiguous';}})():'composer'"
    );
    loop {
        if Instant::now() >= ready {
            return Err(recovery_timeout());
        }
        match eval_recovery(view, &ready_expression, 32, ready, invalidated)?.as_str() {
            "ready" => break,
            "waiting" | "unavailable" => pause(),
            other => return Err(recovery_status_error(other)),
        }
    }

    let args = serde_json::json!({"threadId":thread_id,"mode":mode,"limit":media::MAX_MEDIA});
    let start = format!("{}({args})", include_str!("recovery.js"));
    let status = eval_recovery(view, &start, 32, end, invalidated)?;
    if status != "started" {
        return Err(recovery_status_error(&status));
    }
    let poll = format!("location.pathname==='{thread_path}'?window.__museStudioPoll():'composer'");
    let size = loop {
        let status = eval_recovery(view, &poll, 32, end, invalidated)?;
        if let Some(size) = status
            .strip_prefix("ready:")
            .and_then(|value| value.parse::<usize>().ok())
        {
            break size;
        }
        if status != "waiting" {
            return Err(recovery_status_error(&status));
        }
        pause();
    };
    if size == 0 {
        return Err(media::invalid());
    }
    if size > media::MAX_MEDIA {
        return Err(media::too_large());
    }
    let mut bytes = Vec::with_capacity(size);
    while bytes.len() < size {
        let offset = bytes.len();
        let n = (size - offset).min(48 * 1024);
        let encoded_len = n.div_ceil(3) * 4;
        let expression = format!(
            "location.pathname==='{thread_path}'?window.__museStudioRead({offset},{n}):'composer'"
        );
        let b64 = eval_recovery(view, &expression, encoded_len, end, invalidated)?;
        if b64.len() != encoded_len {
            return Err(recovery_status_error("composer"));
        }
        let chunk = STANDARD.decode(b64).map_err(|_| media::invalid())?;
        if chunk.len() != n {
            return Err(media::invalid());
        }
        bytes.extend_from_slice(&chunk);
    }
    if eval_recovery(view, &poll, 32, end, invalidated)? != format!("ready:{size}") {
        return Err(recovery_status_error("composer"));
    }
    media::Media::new(mode, bytes, None)
}
