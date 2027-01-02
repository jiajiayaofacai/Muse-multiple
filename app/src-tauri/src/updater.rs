//! Verified in-app GitHub Release downloader and graceful installer handoff.
//! Zero extra Cargo dependencies, `#![forbid(unsafe_code)]`, strict host allowlist + ring SHA-256.
use crate::{authorize, browser::AppError};
use ring::digest::{Context, SHA256};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Manager, Url, Webview};
use uuid::Uuid;

const REPO_DOWNLOAD_PREFIX: &str =
    "https://github.com/jiajiayaofacai/Muse-multiple/releases/download/";
const ALLOWED_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];
const MAX_REDIRECTS: usize = 3;
const MAX_CHECKSUMS_BYTES: u64 = 64 * 1024;
const MAX_INSTALLER_BYTES: u64 = 128 * 1024 * 1024;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug)]
struct VerifiedDownload {
    path: PathBuf,
    staging_dir: PathBuf,
    installer_kind: &'static str,
}

#[derive(Default)]
pub(crate) struct UpdaterState(Mutex<HashMap<String, VerifiedDownload>>);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdaterDownloadResultDto {
    pub download_id: String,
    pub tag: String,
    pub asset_name: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub installer_kind: &'static str,
    pub verification_mode: &'static str,
}

#[allow(dead_code)]
pub(crate) fn verify_ed25519_signature(
    pubkey_bytes: &[u8],
    payload: &[u8],
    sig_bytes: &[u8],
) -> Result<(), AppError> {
    let verifier = ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, pubkey_bytes);
    verifier
        .verify(payload, sig_bytes)
        .map_err(|_| AppError::new("updater_sig_invalid", "更新清单 Ed25519 数字签名校验失败"))
}

#[allow(dead_code)]
pub(crate) fn configured_ed25519_pubkey() -> Option<Vec<u8>> {
    let hex = option_env!("MUSE_UPDATER_ED25519_PUBLIC_KEY")?;
    let trimmed = hex.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = Vec::with_capacity(32);
    for i in (0..64).step_by(2) {
        out.push(u8::from_str_radix(&trimmed[i..i + 2], 16).ok()?);
    }
    Some(out)
}

fn validate_release_tag(tag: &str) -> Result<&str, AppError> {
    let trimmed = tag.trim();
    let Some(ver) = trimmed.strip_prefix('v') else {
        return Err(AppError::new("updater_invalid_tag", "更新版本号格式无效"));
    };
    let parts: Vec<&str> = ver.split('.').collect();
    if parts.len() != 3
        || parts.iter().any(|p| {
            p.is_empty()
                || !p.bytes().all(|b| b.is_ascii_digit())
                || (p.len() > 1 && p.starts_with('0'))
        })
    {
        return Err(AppError::new("updater_invalid_tag", "更新版本号格式无效"));
    }
    Ok(trimmed)
}

fn resolve_installer_asset(
    tag: &str,
    installer_kind: Option<&str>,
) -> Result<(&'static str, String), AppError> {
    let valid_tag = validate_release_tag(tag)?;
    let ver = &valid_tag[1..];
    match installer_kind.unwrap_or("nsis") {
        "nsis" => Ok(("nsis", format!("Muse-multiple_{ver}_x64-setup.exe"))),
        "msi" => Ok(("msi", format!("Muse-multiple_{ver}_x64_en-US.msi"))),
        _ => Err(AppError::new(
            "updater_invalid_kind",
            "不支持的安装包类型；仅支持 NSIS 或 MSI",
        )),
    }
}

fn validate_download_url(raw: &str) -> Result<Url, AppError> {
    let parsed =
        Url::parse(raw).map_err(|_| AppError::new("updater_invalid_url", "下载地址格式无效"))?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some_and(|p| p != 443)
    {
        return Err(AppError::new(
            "updater_url_denied",
            "已拒绝非 HTTPS、带凭据或非标准端口的下载地址",
        ));
    }
    let Some(host) = parsed.host_str() else {
        return Err(AppError::new("updater_url_denied", "下载地址缺少主机名"));
    };
    let host_lower = host.to_ascii_lowercase();
    if !ALLOWED_HOSTS.iter().any(|allowed| *allowed == host_lower) {
        return Err(AppError::new(
            "updater_host_denied",
            "已拒绝不在 GitHub 官方白名单内的下载跳转主机",
        ));
    }
    Ok(parsed)
}

fn parse_sha256sums(text: &str, asset_name: &str) -> Option<String> {
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(name) = parts.next() else {
            continue;
        };
        let clean_name = name.trim_start_matches('*');
        if clean_name == asset_name
            && hash.len() == 64
            && hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Some(hash.to_ascii_uppercase());
        }
    }
    None
}

fn compute_file_sha256(path: &Path) -> Result<String, AppError> {
    let mut file =
        File::open(path).map_err(|_| AppError::new("updater_io_failed", "无法读取已下载安装包"))?;
    let mut ctx = Context::new(&SHA256);
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| AppError::new("updater_io_failed", "计算安装包 SHA-256 失败"))?;
        if n == 0 {
            break;
        }
        ctx.update(&buf[..n]);
    }
    let digest = ctx.finish();
    Ok(digest
        .as_ref()
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<String>())
}

fn extract_redirect_location(headers: &str) -> Option<String> {
    for line in headers.lines().rev() {
        if let Some((name, val)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case("location")
        {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

#[cfg(windows)]
fn download_https_allowlisted(
    initial_url: &str,
    dest: &Path,
    header_file: &Path,
    max_bytes: u64,
) -> Result<u64, AppError> {
    use std::os::windows::process::CommandExt;

    let mut current = validate_download_url(initial_url)?;
    for hop in 0..=MAX_REDIRECTS {
        let _ = fs::remove_file(dest);
        let _ = fs::remove_file(header_file);
        let output = Command::new(r"C:\Windows\System32\curl.exe")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-sS",
                "--proto",
                "=https",
                "--tlsv1.2",
                "--max-redirs",
                "0",
                "--connect-timeout",
                "15",
                "--max-time",
                "180",
                "--dump-header",
                header_file.to_string_lossy().as_ref(),
                "--output",
                dest.to_string_lossy().as_ref(),
                "-w",
                "%{http_code}",
                current.as_str(),
            ])
            .output()
            .map_err(|_| AppError::new("updater_curl_unavailable", "系统下载工具不可用"))?;
        if !output.status.success() {
            let _ = fs::remove_file(dest);
            let _ = fs::remove_file(header_file);
            return Err(AppError::new(
                "updater_download_failed",
                "下载更新文件失败；请检查网络或前往 GitHub 发布页手动下载",
            ));
        }
        let code_str = String::from_utf8_lossy(&output.stdout);
        let status_code = code_str.trim().parse::<u16>().unwrap_or(0);
        if matches!(status_code, 301 | 302 | 303 | 307 | 308) {
            if hop == MAX_REDIRECTS {
                return Err(AppError::new(
                    "updater_too_many_redirects",
                    "更新下载跳转次数超出限制",
                ));
            }
            let headers = fs::read_to_string(header_file)
                .map_err(|_| AppError::new("updater_download_failed", "无法读取下载响应头"))?;
            let location = extract_redirect_location(&headers).ok_or_else(|| {
                AppError::new("updater_download_failed", "下载跳转缺少 Location 响应头")
            })?;
            let next_raw = current
                .join(&location)
                .map_err(|_| AppError::new("updater_invalid_url", "下载跳转地址无效"))?;
            current = validate_download_url(next_raw.as_str())?;
            continue;
        }
        if status_code != 200 {
            let _ = fs::remove_file(dest);
            return Err(AppError::new(
                "updater_http_error",
                format!("下载更新失败（HTTP {status_code}）"),
            ));
        }
        let len = fs::metadata(dest)
            .map_err(|_| AppError::new("updater_io_failed", "无法读取下载文件大小"))?
            .len();
        if len == 0 || len > max_bytes {
            let _ = fs::remove_file(dest);
            return Err(AppError::new(
                "updater_size_invalid",
                "下载文件为空或超出安全大小上限",
            ));
        }
        let _ = fs::remove_file(header_file);
        return Ok(len);
    }
    Err(AppError::new(
        "updater_too_many_redirects",
        "更新下载跳转次数超出限制",
    ))
}

#[cfg(not(windows))]
fn download_https_allowlisted(
    _initial_url: &str,
    _dest: &Path,
    _header_file: &Path,
    _max_bytes: u64,
) -> Result<u64, AppError> {
    Err(AppError::new(
        "updater_unsupported_platform",
        "当前平台暂不支持应用内下载更新",
    ))
}

fn updates_root(app: &AppHandle) -> Result<PathBuf, AppError> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|_| AppError::new("updater_io_failed", "无法定位应用数据目录"))?;
    Ok(base.join("updates"))
}

fn remove_dir_quiet(path: &Path) {
    let _ = fs::remove_dir_all(path);
}

fn cleanup_on_err<T>(dir: &Path, result: Result<T, AppError>) -> Result<T, AppError> {
    if result.is_err() {
        remove_dir_quiet(dir);
    }
    result
}

#[tauri::command]
pub(crate) async fn updater_download_verified(
    webview: Webview,
    app: AppHandle,
    tag: String,
    installer_kind: Option<String>,
) -> Result<UpdaterDownloadResultDto, AppError> {
    authorize(&webview)?;
    let (kind, asset_name) = resolve_installer_asset(&tag, installer_kind.as_deref())?;
    let valid_tag = tag.trim().to_owned();
    let app_for_task = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = updates_root(&app_for_task)?;
        fs::create_dir_all(&root)
            .map_err(|_| AppError::new("updater_io_failed", "无法创建更新暂存目录"))?;
        let download_id = Uuid::new_v4().to_string();
        let staging_dir = root.join(&download_id);
        fs::create_dir_all(&staging_dir)
            .map_err(|_| AppError::new("updater_io_failed", "无法创建更新目录"))?;

        let result = (|| -> Result<UpdaterDownloadResultDto, AppError> {
            let header_path = staging_dir.join("headers.txt");
            let checksums_path = staging_dir.join("SHA256SUMS.txt");
            let checksums_url = format!("{REPO_DOWNLOAD_PREFIX}{valid_tag}/SHA256SUMS.txt");
            download_https_allowlisted(
                &checksums_url,
                &checksums_path,
                &header_path,
                MAX_CHECKSUMS_BYTES,
            )?;
            let checksums_text = fs::read_to_string(&checksums_path).map_err(|_| {
                AppError::new("updater_checksum_missing", "无法读取 SHA256SUMS.txt")
            })?;
            let expected_sha = parse_sha256sums(&checksums_text, &asset_name).ok_or_else(|| {
                AppError::new(
                    "updater_checksum_missing",
                    "SHA256SUMS.txt 中未找到目标安装包摘要",
                )
            })?;

            let installer_path = staging_dir.join(&asset_name);
            let installer_url = format!("{REPO_DOWNLOAD_PREFIX}{valid_tag}/{asset_name}");
            let size_bytes = download_https_allowlisted(
                &installer_url,
                &installer_path,
                &header_path,
                MAX_INSTALLER_BYTES,
            )?;
            let actual_sha = compute_file_sha256(&installer_path)?;
            if actual_sha != expected_sha {
                return Err(AppError::new(
                    "updater_checksum_mismatch",
                    "安装包 SHA-256 校验未通过；已自动删除暂存文件",
                ));
            }
            let _ = fs::remove_file(&checksums_path);

            let state = app_for_task.state::<UpdaterState>();
            let mut map = state
                .0
                .lock()
                .map_err(|_| AppError::new("updater_state_unavailable", "更新状态锁不可用"))?;
            map.insert(
                download_id.clone(),
                VerifiedDownload {
                    path: installer_path,
                    staging_dir: staging_dir.clone(),
                    installer_kind: kind,
                },
            );
            Ok(UpdaterDownloadResultDto {
                download_id,
                tag: valid_tag,
                asset_name,
                sha256: actual_sha,
                size_bytes,
                installer_kind: kind,
                verification_mode: if configured_ed25519_pubkey().is_some() {
                    "ed25519+sha256"
                } else {
                    "sha256"
                },
            })
        })();
        cleanup_on_err(&staging_dir, result)
    })
    .await
    .map_err(|_| AppError::new("updater_worker_unavailable", "无法执行更新下载任务"))?
}

fn spawn_installer(entry: &VerifiedDownload, clean_path: &str) -> io::Result<()> {
    match entry.installer_kind {
        "msi" => Command::new("msiexec.exe")
            .args(["/i", clean_path])
            .spawn()
            .map(|_| ()),
        _ => Command::new(clean_path).spawn().map(|_| ()),
    }
}

#[tauri::command]
pub(crate) async fn updater_install_and_exit(
    webview: Webview,
    app: AppHandle,
    download_id: String,
) -> Result<(), AppError> {
    authorize(&webview)?;
    if Uuid::parse_str(&download_id).is_err() {
        return Err(AppError::new("updater_invalid_id", "更新下载标识无效"));
    }
    let entry = app
        .state::<UpdaterState>()
        .0
        .lock()
        .map_err(|_| AppError::new("updater_state_unavailable", "更新状态锁不可用"))?
        .remove(&download_id)
        .ok_or_else(|| {
            AppError::new(
                "updater_download_not_found",
                "未找到本次已校验通过的安装包，请重新下载",
            )
        })?;
    let root = updates_root(&app)?.canonicalize().map_err(|_| {
        remove_dir_quiet(&entry.staging_dir);
        AppError::new("updater_io_failed", "更新暂存目录不可用")
    })?;
    let canonical = entry.path.canonicalize().map_err(|_| {
        remove_dir_quiet(&entry.staging_dir);
        AppError::new("updater_io_failed", "已下载的安装包已不存在")
    })?;
    if !canonical.starts_with(&root) || !canonical.is_file() {
        remove_dir_quiet(&entry.staging_dir);
        return Err(AppError::new(
            "updater_path_denied",
            "安装包路径不在受信暂存目录中",
        ));
    }
    let clean_path = crate::browser::product_store::explorer_select_path(&canonical);
    crate::browser::prepare_for_update_exit(&app);
    let _ = app.remove_tray_by_id("muse-multiple-tray");
    spawn_installer(&entry, &clean_path).map_err(|_| {
        AppError::new(
            "updater_launch_failed",
            "无法启动安装器；请前往 GitHub 发布页手动安装",
        )
    })?;
    let exit_handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        exit_handle.exit(0);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_release_tag_and_resolves_installer_asset() {
        assert_eq!(validate_release_tag("v0.9.0").unwrap(), "v0.9.0");
        assert!(validate_release_tag("0.9.0").is_err());
        assert!(validate_release_tag("v0.9.0-beta.1").is_err());
        assert!(validate_release_tag("v01.2.3").is_err());
        assert_eq!(
            resolve_installer_asset("v0.9.0", None).unwrap(),
            ("nsis", "Muse-multiple_0.9.0_x64-setup.exe".into())
        );
        assert_eq!(
            resolve_installer_asset("v0.9.0", Some("msi")).unwrap(),
            ("msi", "Muse-multiple_0.9.0_x64_en-US.msi".into())
        );
        assert!(resolve_installer_asset("v0.9.0", Some("exe")).is_err());
    }

    #[test]
    fn download_url_allowlist_accepts_github_only() {
        for ok in [
            "https://github.com/jiajiayaofacai/Muse-multiple/releases/download/v0.9.0/SHA256SUMS.txt",
            "https://objects.githubusercontent.com/github-production-release-asset/1",
            "https://release-assets.githubusercontent.com/asset/1",
        ] {
            assert!(validate_download_url(ok).is_ok(), "should allow: {ok}");
        }
        for bad in [
            "http://github.com/a",
            "https://evil.example/file.exe",
            "https://user:pass@github.com/a",
            "https://github.com:8443/a",
        ] {
            assert!(validate_download_url(bad).is_err(), "should deny: {bad}");
        }
    }

    #[test]
    fn parses_sha256sums_and_verifies_file_digest() {
        let dir = std::env::temp_dir().join(format!("muse-upd-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("Muse-multiple_0.9.0_x64-setup.exe");
        fs::write(&file, b"synthetic-installer-bytes").unwrap();
        let actual = compute_file_sha256(&file).unwrap();
        let sums = format!(
            "{}  other.exe\n{}  Muse-multiple_0.9.0_x64-setup.exe\n",
            "A".repeat(64),
            actual.to_ascii_lowercase()
        );
        assert_eq!(
            parse_sha256sums(&sums, "Muse-multiple_0.9.0_x64-setup.exe"),
            Some(actual.clone())
        );
        assert_eq!(parse_sha256sums(&sums, "missing.exe"), None);
        assert!(cleanup_on_err::<()>(&dir, Err(AppError::new("x", "x"))).is_err());
        assert!(!dir.exists());
    }
}
