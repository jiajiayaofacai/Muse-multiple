use super::{AppError, Mode, StudioState, error};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ring::digest;
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};
use tauri::{
    Manager, UriSchemeContext, Wry,
    http::{Method, Request, Response, StatusCode},
};
use uuid::Uuid;

pub(super) const MAX_MEDIA: usize = 32 * 1024 * 1024;
const MAX_REFERENCE_IMAGE: usize = 8 * 1024 * 1024;
const MAX_REFERENCE_VIDEO: usize = 24 * 1024 * 1024;
const MAX_REFERENCE_AUDIO: usize = 12 * 1024 * 1024;
const MAX_REFERENCES: usize = 5;
const MAX_VIDEO_DURATION_SECS: f64 = 120.0;
const MAX_INLINE: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReferenceInput {
    pub kind: String,
    pub data_url: String,
    #[serde(default)]
    pub file_name: Option<String>,
}

pub(super) struct Media {
    bytes: Vec<u8>,
    mime: &'static str,
    extension: &'static str,
}

pub(super) fn invalid() -> AppError {
    error(
        "creative_invalid_media",
        "结果不是支持的 PNG、JPEG、WebP 或含视频轨道的 MP4 文件。",
        false,
    )
}
pub(super) fn too_large() -> AppError {
    error(
        "creative_media_too_large",
        "结果超过 32 MiB，未预览或保存。",
        false,
    )
}
pub(super) fn file_error() -> AppError {
    error("creative_save_failed", "无法保存到系统下载目录。", true)
}

fn image_format(b: &[u8]) -> Option<(&'static str, &'static str)> {
    if b.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") && b.ends_with(b"\0\0\0\0IEND\xaeB`\x82") {
        Some(("image/png", "png"))
    } else if b.starts_with(b"\xff\xd8\xff") && b.ends_with(b"\xff\xd9") && b.len() > 6 {
        Some(("image/jpeg", "jpg"))
    } else if b.starts_with(b"RIFF")
        && b.get(8..12) == Some(b"WEBP")
        && matches!(b.get(12..16), Some(b"VP8 " | b"VP8L" | b"VP8X"))
        && b.len() > 20
        && b.get(4..8) == Some(&((b.len() - 8) as u32).to_le_bytes())
    {
        Some(("image/webp", "webp"))
    } else {
        None
    }
}

fn audio_format(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"ID3") || (b.len() >= 2 && b[0] == 0xff && matches!(b[1], 0xfb | 0xf3 | 0xf2))
    {
        Some("audio/mpeg")
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WAVE") {
        Some("audio/wav")
    } else if b.starts_with(b"OggS") {
        Some("audio/ogg")
    } else if b.get(4..8) == Some(b"ftyp") {
        Some("audio/mp4")
    } else {
        None
    }
}

// ISO BMFF: ftyp alone also describes audio and still images. Look inside track metadata.
fn has_box(mut bytes: &[u8], path: &[&[u8; 4]], check: fn(&[u8]) -> bool) -> bool {
    while bytes.len() >= 8 {
        let size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
        let (header, end) = match size {
            0 => (8, bytes.len()),
            1 => {
                let Some(s) = bytes
                    .get(8..16)
                    .and_then(|s| s.try_into().ok())
                    .and_then(|s| usize::try_from(u64::from_be_bytes(s)).ok())
                else {
                    return false;
                };
                (16, s)
            }
            n => (8, n),
        };
        let Some(data) = bytes.get(header..end) else {
            return false;
        };
        if bytes.get(4..8) == Some(path[0])
            && (if path.len() == 1 {
                check(data)
            } else {
                has_box(data, &path[1..], check)
            })
        {
            return true;
        }
        bytes = &bytes[end..];
    }
    false
}

fn mp4_duration_secs(bytes: &[u8]) -> Option<f64> {
    let mut cursor = bytes;
    while cursor.len() >= 8 {
        let size = u32::from_be_bytes([cursor[0], cursor[1], cursor[2], cursor[3]]) as usize;
        if size < 8 || size > cursor.len() {
            return None;
        }
        if cursor.get(4..8) == Some(b"moov") {
            let mut inner = &cursor[8..size];
            while inner.len() >= 8 {
                let s = u32::from_be_bytes([inner[0], inner[1], inner[2], inner[3]]) as usize;
                if s < 8 || s > inner.len() {
                    return None;
                }
                if inner.get(4..8) == Some(b"mvhd") {
                    let body = &inner[8..s];
                    let version = *body.first()?;
                    if version == 0 && body.len() >= 20 {
                        let scale = u32::from_be_bytes(body[12..16].try_into().ok()?);
                        let dur = u32::from_be_bytes(body[16..20].try_into().ok()?);
                        return (scale > 0).then_some(f64::from(dur) / f64::from(scale));
                    }
                    if version == 1 && body.len() >= 32 {
                        let scale = u32::from_be_bytes(body[20..24].try_into().ok()?);
                        let dur = u64::from_be_bytes(body[24..32].try_into().ok()?);
                        return (scale > 0).then_some(dur as f64 / f64::from(scale));
                    }
                }
                inner = &inner[s..];
            }
        }
        cursor = &cursor[size..];
    }
    None
}

fn decode_data_url(data: &str, max_bytes: usize) -> Result<(String, Vec<u8>), AppError> {
    if data.len() > max_bytes.div_ceil(3) * 4 + 40 {
        return Err(error(
            "creative_reference_too_large",
            "参考素材超过允许大小上限。",
            false,
        ));
    }
    let bad = || {
        error(
            "invalid_creative_reference",
            "参考素材格式无效或与文件头不一致。",
            false,
        )
    };
    let (prefix, payload) = data.split_once(',').ok_or_else(bad)?;
    let mime = prefix
        .strip_prefix("data:")
        .and_then(|x| x.strip_suffix(";base64"))
        .ok_or_else(bad)?;
    let bytes = STANDARD.decode(payload).map_err(|_| bad())?;
    if bytes.len() > max_bytes || bytes.is_empty() {
        return Err(error(
            "creative_reference_too_large",
            "参考素材为空或超过允许大小上限。",
            false,
        ));
    }
    Ok((mime.to_ascii_lowercase(), bytes))
}

#[cfg(test)]
pub(super) fn validate_reference(data: &str) -> Result<(), AppError> {
    let bad = || {
        error(
            "invalid_creative_reference",
            "请选择与文件头一致的 PNG、JPEG 或 WebP 参考图。",
            false,
        )
    };
    let (mime, bytes) = decode_data_url(data, MAX_REFERENCE_IMAGE)?;
    if image_format(&bytes).is_none_or(|(m, _)| m != mime) {
        return Err(bad());
    }
    Ok(())
}

pub(super) fn validate_references(refs: &[ReferenceInput]) -> Result<Vec<Vec<u8>>, AppError> {
    if refs.len() > MAX_REFERENCES {
        return Err(error(
            "creative_reference_limit",
            "单次任务最多附加 5 个参考素材。",
            false,
        ));
    }
    let mut digests = Vec::with_capacity(refs.len());
    for item in refs {
        let bytes = match item.kind.as_str() {
            "image" => {
                let (mime, bytes) = decode_data_url(&item.data_url, MAX_REFERENCE_IMAGE)?;
                if image_format(&bytes).is_none_or(|(m, _)| m != mime) {
                    return Err(error(
                        "invalid_creative_reference",
                        "请选择与文件头一致的 PNG、JPEG 或 WebP 参考图。",
                        false,
                    ));
                }
                bytes
            }
            "video" => {
                let (mime, bytes) = decode_data_url(&item.data_url, MAX_REFERENCE_VIDEO)?;
                let is_mp4 = mime == "video/mp4"
                    && bytes.get(4..8) == Some(b"ftyp")
                    && has_box(&bytes, &[b"mdat"], |b| !b.is_empty())
                    && has_box(&bytes, &[b"moov", b"trak", b"mdia", b"hdlr"], |b| {
                        b.get(8..12) == Some(b"vide")
                    });
                let is_webm = mime == "video/webm" && bytes.starts_with(b"\x1a\x45\xdf\xa3");
                if !is_mp4 && !is_webm {
                    return Err(error(
                        "invalid_creative_reference",
                        "参考视频须为有效的 MP4 或 WebM 文件。",
                        false,
                    ));
                }
                if is_mp4
                    && mp4_duration_secs(&bytes).is_some_and(|dur| dur > MAX_VIDEO_DURATION_SECS)
                {
                    return Err(error(
                        "creative_reference_too_long",
                        "参考视频时长不能超过 120 秒。",
                        false,
                    ));
                }
                bytes
            }
            "audio" => {
                let (mime, bytes) = decode_data_url(&item.data_url, MAX_REFERENCE_AUDIO)?;
                let detected = audio_format(&bytes);
                if detected.is_none() || (mime != "audio/mp3" && detected != Some(mime.as_str())) {
                    return Err(error(
                        "invalid_creative_reference",
                        "参考音频须为有效的 MP3、WAV、M4A 或 OGG 文件。",
                        false,
                    ));
                }
                bytes
            }
            _ => {
                return Err(error(
                    "invalid_creative_reference",
                    "不支持的参考素材类型。",
                    false,
                ));
            }
        };
        digests.push(digest::digest(&digest::SHA256, &bytes).as_ref().to_vec());
    }
    Ok(digests)
}

pub(super) fn from_local_data_url(data: &str) -> Result<Media, AppError> {
    if data.len() > MAX_MEDIA.div_ceil(3) * 4 + 32 {
        return Err(too_large());
    }
    let (header, payload) = data.split_once(',').ok_or_else(invalid)?;
    let bytes = STANDARD.decode(payload).map_err(|_| invalid())?;
    let mode = match header {
        "data:video/mp4;base64" => Mode::Video,
        "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64" => {
            Mode::Image
        }
        _ => return Err(invalid()),
    };
    Media::new(mode, bytes, None)
}

impl Media {
    pub(super) fn new(
        mode: Mode,
        bytes: Vec<u8>,
        reference: Option<&str>,
    ) -> Result<Self, AppError> {
        let mut ref_digests = Vec::new();
        if let Some((_, r)) = reference.and_then(|r| r.split_once(','))
            && let Ok(raw) = STANDARD.decode(r)
        {
            ref_digests.push(digest::digest(&digest::SHA256, &raw).as_ref().to_vec());
        }
        Self::new_with_digests(mode, bytes, &ref_digests)
    }

    pub(super) fn new_with_digests(
        mode: Mode,
        bytes: Vec<u8>,
        ref_digests: &[Vec<u8>],
    ) -> Result<Self, AppError> {
        if bytes.len() > MAX_MEDIA {
            return Err(too_large());
        }
        let (mime, extension) = match mode {
            Mode::Image => image_format(&bytes).ok_or_else(invalid)?,
            Mode::Video
                if bytes.get(4..8) == Some(b"ftyp")
                    && has_box(&bytes, &[b"mdat"], |b| !b.is_empty())
                    && has_box(&bytes, &[b"moov", b"trak", b"mdia", b"hdlr"], |b| {
                        b.get(8..12) == Some(b"vide")
                    }) =>
            {
                ("video/mp4", "mp4")
            }
            _ => return Err(invalid()),
        };
        if !ref_digests.is_empty() {
            let result_hash = digest::digest(&digest::SHA256, &bytes);
            if ref_digests
                .iter()
                .any(|d| d.as_slice() == result_hash.as_ref())
            {
                return Err(error(
                    "creative_reference_echo",
                    "结果与参考素材相同，未作为生成结果返回。",
                    false,
                ));
            }
        }
        Ok(Self {
            bytes,
            mime,
            extension,
        })
    }

    pub(super) fn byte_len(&self) -> usize {
        self.bytes.len()
    }

    pub(super) fn preview_url(&self, id: Uuid) -> String {
        if self.bytes.len() <= MAX_INLINE {
            format!("data:{};base64,{}", self.mime, STANDARD.encode(&self.bytes))
        } else {
            format!("http://studio-media.localhost/{id}")
        }
    }

    pub(super) fn save(&self, directory: &Path) -> Result<String, AppError> {
        let name = format!("Muse-{}.{}", Uuid::new_v4(), self.extension);
        fs::create_dir_all(directory).map_err(|_| file_error())?;
        let path = directory.join(&name);
        let mut f = fs::File::create_new(&path).map_err(|_| file_error())?;
        if f.write_all(&self.bytes)
            .and_then(|()| f.sync_all())
            .is_err()
        {
            drop(f);
            fs::remove_file(path).map_err(|_| {
                error(
                    "creative_cleanup_failed",
                    "下载目录中可能存在不完整的结果文件。",
                    false,
                )
            })?;
            return Err(file_error());
        }
        Ok(name)
    }
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
    let mut r = Response::new(Vec::new());
    *r.status_mut() = status;
    r
}
fn range(s: &str, total: usize) -> Option<(usize, usize)> {
    let (a, b) = s.strip_prefix("bytes=")?.split_once('-')?;
    let n = |v: &str| {
        v.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| v.parse::<usize>().ok())
            .flatten()
    };
    if a.is_empty() {
        let suffix = n(b)?;
        return (suffix > 0).then_some((total.saturating_sub(suffix), total));
    }
    let start = n(a)?;
    let end = if b.is_empty() {
        total
    } else {
        n(b)?.saturating_add(1).min(total)
    };
    (start < end).then_some((start, end))
}
fn serve(media: &Media, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let total = media.bytes.len();
    let mut response = Response::builder()
        .header("Content-Type", media.mime)
        .header("Access-Control-Allow-Origin", "*")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .header("Accept-Ranges", "bytes");
    let (start, end) = if let Some(r) = req.headers().get("Range") {
        let Some((s, e)) = r.to_str().ok().and_then(|s| range(s, total)) else {
            return Response::builder()
                .status(416)
                .header("Content-Range", format!("bytes */{total}"))
                .body(Vec::new())
                .unwrap_or_default();
        };
        response = response
            .status(206)
            .header("Content-Range", format!("bytes {}-{}/{total}", s, e - 1));
        (s, e)
    } else {
        (0, total)
    };
    response
        .header("Content-Length", end - start)
        .body(if req.method() == Method::HEAD {
            Vec::new()
        } else {
            media.bytes[start..end].to_vec()
        })
        .unwrap_or_default()
}
pub(crate) fn preview(ctx: UriSchemeContext<'_, Wry>, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    if ctx.webview_label() != "shell"
        || !(req.method() == Method::GET || req.method() == Method::HEAD)
        || req.uri().query().is_some()
    {
        return empty(StatusCode::FORBIDDEN);
    }
    let Some(id) = req
        .uri()
        .path()
        .strip_prefix('/')
        .filter(|p| p.len() == 36)
        .and_then(|p| Uuid::try_parse(p).ok())
    else {
        return empty(StatusCode::NOT_FOUND);
    };
    let state = ctx.app_handle().state::<StudioState>();
    let media = state.lock().ok().and_then(|jobs| {
        jobs.iter()
            .find(|j| j.id == id)?
            .result
            .as_ref()?
            .as_ref()
            .ok()
            .cloned()
    });
    media.map_or_else(|| empty(StatusCode::NOT_FOUND), |m| serve(&m, &req))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn media_range_is_checked_before_slicing() {
        let media = Media {
            bytes: vec![0, 1, 2, 3],
            mime: "video/mp4",
            extension: "mp4",
        };
        for (header, status, body) in [
            ("bytes=1-2", 206, &[1_u8, 2][..]),
            ("bytes=-1", 206, &[3][..]),
            ("bytes=5-", 416, &[][..]),
            ("bytes=1-0", 416, &[][..]),
            ("bytes=0-2,3-4", 416, &[][..]),
        ] {
            let req = Request::builder()
                .header("Range", header)
                .body(Vec::new())
                .unwrap();
            let result = serve(&media, &req);
            assert_eq!(result.status().as_u16(), status);
            assert_eq!(result.body(), body);
        }
        let req = Request::builder().method("HEAD").body(Vec::new()).unwrap();
        let result = serve(&media, &req);
        assert_eq!(result.headers()["Content-Length"], "4");
        assert!(result.body().is_empty());
    }
}
