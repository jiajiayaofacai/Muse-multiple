use super::{AppError, Mode, StudioState, error};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{fs, io::Write, path::Path};
use tauri::{
    Manager, UriSchemeContext, Wry,
    http::{Method, Request, Response, StatusCode},
};
use uuid::Uuid;

pub(super) const MAX_MEDIA: usize = 32 * 1024 * 1024;
const MAX_REFERENCE: usize = 8 * 1024 * 1024;
const MAX_INLINE: usize = 2 * 1024 * 1024;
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

pub(super) fn validate_reference(data: &str) -> Result<(), AppError> {
    let bad = || {
        error(
            "invalid_creative_reference",
            "请选择与文件头一致的 PNG、JPEG 或 WebP 参考图。",
            false,
        )
    };
    let large = || {
        error(
            "creative_reference_too_large",
            "参考图不能超过 8 MiB。",
            false,
        )
    };
    if data.len() > MAX_REFERENCE.div_ceil(3) * 4 + 23 {
        return Err(large());
    }
    let (prefix, payload) = data.split_once(',').ok_or_else(bad)?;
    let mime = prefix
        .strip_prefix("data:")
        .and_then(|x| x.strip_suffix(";base64"))
        .ok_or_else(bad)?;
    let bytes = STANDARD.decode(payload).map_err(|_| bad())?;
    if bytes.len() > MAX_REFERENCE {
        return Err(large());
    }
    if image_format(&bytes).is_none_or(|(m, _)| m != mime) {
        return Err(bad());
    }
    Ok(())
}
pub(super) fn from_video_data_url(data: &str) -> Result<Media, AppError> {
    if data.len() > MAX_MEDIA.div_ceil(3) * 4 + 32 {
        return Err(too_large());
    }
    let (header, payload) = data.split_once(',').ok_or_else(invalid)?;
    if header != "data:video/mp4;base64" {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(payload).map_err(|_| invalid())?;
    Media::new(Mode::Video, bytes, None)
}
impl Media {
    pub(super) fn new(
        mode: Mode,
        bytes: Vec<u8>,
        reference: Option<&str>,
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
        if let Some((_, r)) = reference.and_then(|r| r.split_once(','))
            && r.len() == bytes.len().div_ceil(3) * 4
            && STANDARD.encode(&bytes) == r
        {
            return Err(error(
                "creative_reference_echo",
                "结果与参考图相同，未作为生成结果返回。",
                false,
            ));
        }
        Ok(Self {
            bytes,
            mime,
            extension,
        })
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
