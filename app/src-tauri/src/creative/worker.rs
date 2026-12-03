use super::{AppError, Mode, error, media};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{
    sync::mpsc,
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
            "网页未确认附加参考图，未发送生成请求。",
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
pub(super) fn run(
    view: &Webview,
    mode: Mode,
    prompt: &str,
    reference: Option<&str>,
) -> Result<media::Media, AppError> {
    let end = Instant::now() + Duration::from_secs(300);
    let ready = Instant::now() + Duration::from_secs(40);
    loop {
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
    let args = serde_json::json!({"mode":mode,"prompt":prompt,"reference":reference,"limit":media::MAX_MEDIA});
    let start = format!("{}({args})", include_str!("composer.js"));
    let status = eval(view, &start, 32, end)?;
    if status != "started" {
        return Err(status_error(&status));
    }
    let size = loop {
        let s = eval(view, "window.__museStudioPoll()", 32, end)?;
        if let Some(n) = s
            .strip_prefix("ready:")
            .and_then(|v| v.parse::<usize>().ok())
        {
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
    let mut bytes = Vec::with_capacity(size);
    while bytes.len() < size {
        let offset = bytes.len();
        let n = (size - offset).min(48 * 1024);
        let encoded_len = n.div_ceil(3) * 4;
        let b64 = eval(
            view,
            &format!("window.__museStudioRead({offset},{n})"),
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
    media::Media::new(mode, bytes, reference)
}
