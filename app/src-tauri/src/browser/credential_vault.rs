//! Explicit user-confirmed cookie import and password-encrypted .musecred vault.
//! Zero plaintext cookie logging, strict .muse.ai/.meta.com domain allowlist, requires hatch_sess.
use super::{AppError, registry, views};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ring::{
    aead, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, num::NonZeroU32};
use tauri::{AppHandle, Webview, webview::Cookie};
use zeroize::Zeroizing;

const FORMAT_ID: &str = "musecred-v1";
const PBKDF2_ROUNDS: u32 = 120_000;
const MAX_COOKIE_INPUT_BYTES: usize = 512 * 1024;
const MAX_COOKIES: usize = 200;
const MIN_PASSWORD_CHARS: usize = 8;
const MAX_PASSWORD_CHARS: usize = 256;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VaultCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    #[serde(default = "default_path")]
    pub path: String,
    #[serde(default = "default_true")]
    pub secure: bool,
    #[serde(default)]
    pub http_only: bool,
    #[serde(default)]
    pub same_site: Option<String>,
    #[serde(default)]
    pub expiration_date: Option<f64>,
}

fn default_path() -> String {
    "/".into()
}
fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MuseCredEnvelope {
    format: String,
    kdf: String,
    iterations: u32,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieImportResult {
    pub imported_count: usize,
    pub domains: Vec<String>,
    pub has_hatch_sess: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialExportResult {
    pub cookie_count: usize,
    pub payload: String,
}

fn allowed_domain(raw: &str) -> Option<String> {
    let domain = raw.trim().to_ascii_lowercase();
    let bare = domain.strip_prefix('.').unwrap_or(&domain);
    if bare == "muse.ai"
        || bare.ends_with(".muse.ai")
        || bare == "meta.com"
        || bare.ends_with(".meta.com")
    {
        Some(domain)
    } else {
        None
    }
}

fn valid_cookie_pair(name: &str, value: &str) -> bool {
    !name.is_empty()
        && name.len() <= 256
        && !name
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || matches!(b, b';' | b'=' | b','))
        && value.len() <= 16_384
        && !value.bytes().any(|b| b < 0x20 || b == 0x7f || b == b';')
}

pub(crate) fn parse_cookies(raw: &str) -> Result<Vec<VaultCookie>, AppError> {
    if raw.len() > MAX_COOKIE_INPUT_BYTES {
        return Err(AppError::new(
            "cookie_input_too_large",
            "Cookie 输入过大（上限 512 KiB）",
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::new("cookie_input_empty", "Cookie 内容为空"));
    }
    let parsed = if trimmed.starts_with('[') {
        parse_json_cookies(trimmed)?
    } else if trimmed.lines().any(|line| line.split('\t').count() >= 7) {
        parse_netscape_cookies(trimmed)?
    } else {
        parse_header_cookies(trimmed)?
    };
    let mut result = Vec::new();
    for mut item in parsed {
        let Some(domain) = allowed_domain(&item.domain) else {
            continue;
        };
        item.domain = domain;
        item.name = item.name.trim().to_owned();
        item.value = item.value.trim().to_owned();
        if !valid_cookie_pair(&item.name, &item.value) {
            continue;
        }
        if !item.path.starts_with('/') {
            item.path = "/".into();
        }
        result.push(item);
        if result.len() > MAX_COOKIES {
            return Err(AppError::new(
                "cookie_limit",
                "Cookie 数量超过上限（200 条）",
            ));
        }
    }
    if result.is_empty() {
        return Err(AppError::new(
            "cookie_no_allowed_entries",
            "未解析到任何属于 .muse.ai 或 .meta.com 的有效 Cookie",
        ));
    }
    if !result
        .iter()
        .any(|c| c.name == "hatch_sess" && !c.value.is_empty())
    {
        return Err(AppError::new(
            "cookie_missing_hatch_sess",
            "缺少必需的 hatch_sess 会话 Cookie，已拒绝导入",
        ));
    }
    Ok(result)
}

#[derive(Deserialize)]
struct RawJsonCookie {
    name: String,
    value: String,
    #[serde(default)]
    domain: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    secure: Option<bool>,
    #[serde(rename = "httpOnly", default)]
    http_only: Option<bool>,
    #[serde(rename = "sameSite", default)]
    same_site: Option<String>,
    #[serde(rename = "expirationDate", default)]
    expiration_date: Option<f64>,
}

fn parse_json_cookies(input: &str) -> Result<Vec<VaultCookie>, AppError> {
    let items: Vec<RawJsonCookie> = serde_json::from_str(input)
        .map_err(|_| AppError::new("cookie_parse_failed", "JSON Cookie 格式无法解析"))?;
    Ok(items
        .into_iter()
        .map(|c| VaultCookie {
            name: c.name,
            value: c.value,
            domain: c.domain.unwrap_or_else(|| ".muse.ai".into()),
            path: c.path.unwrap_or_else(|| "/".into()),
            secure: c.secure.unwrap_or(true),
            http_only: c.http_only.unwrap_or(false),
            same_site: c.same_site,
            expiration_date: c.expiration_date,
        })
        .collect())
}

fn parse_netscape_cookies(input: &str) -> Result<Vec<VaultCookie>, AppError> {
    let mut out = Vec::new();
    for line in input.lines() {
        let clean = line.trim();
        if clean.is_empty() {
            continue;
        }
        let content = clean.strip_prefix("#HttpOnly_").unwrap_or(clean);
        let http_only = clean.starts_with("#HttpOnly_");
        if content.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = content.split('\t').collect();
        if cols.len() < 7 {
            continue;
        }
        let exp = cols[4].parse::<f64>().ok().filter(|v| *v > 0.0);
        out.push(VaultCookie {
            domain: cols[0].to_owned(),
            path: cols[2].to_owned(),
            secure: cols[3].eq_ignore_ascii_case("true"),
            expiration_date: exp,
            name: cols[5].to_owned(),
            value: cols[6].to_owned(),
            http_only,
            same_site: None,
        });
    }
    Ok(out)
}

fn parse_header_cookies(input: &str) -> Result<Vec<VaultCookie>, AppError> {
    let body = input
        .strip_prefix("Cookie:")
        .or_else(|| input.strip_prefix("cookie:"))
        .unwrap_or(input);
    let mut out = Vec::new();
    for part in body.split(';') {
        let Some((name, value)) = part.trim().split_once('=') else {
            continue;
        };
        out.push(VaultCookie {
            name: name.trim().to_owned(),
            value: value.trim().to_owned(),
            domain: ".muse.ai".into(),
            path: "/".into(),
            secure: true,
            http_only: false,
            same_site: None,
            expiration_date: None,
        });
    }
    Ok(out)
}

fn validate_password(password: &str) -> Result<(), AppError> {
    let len = password.chars().count();
    if !(MIN_PASSWORD_CHARS..=MAX_PASSWORD_CHARS).contains(&len) {
        return Err(AppError::new(
            "credential_password_invalid",
            "加密口令长度需在 8 到 256 个字符之间",
        ));
    }
    Ok(())
}

fn derive_key(password: &str, salt: &[u8]) -> Result<Zeroizing<[u8; 32]>, AppError> {
    let rounds = NonZeroU32::new(PBKDF2_ROUNDS)
        .ok_or_else(|| AppError::new("credential_kdf_error", "KDF 参数无效"))?;
    let mut key = Zeroizing::new([0u8; 32]);
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        rounds,
        salt,
        password.as_bytes(),
        &mut key[..],
    );
    Ok(key)
}

pub(crate) fn encrypt_cookies(cookies: &[VaultCookie], password: &str) -> Result<String, AppError> {
    validate_password(password)?;
    let rng = SystemRandom::new();
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rng.fill(&mut salt)
        .and_then(|_| rng.fill(&mut nonce_bytes))
        .map_err(|_| AppError::new("credential_rng_failed", "无法生成加密随机参数"))?;
    let key_bytes = derive_key(password, &salt)?;
    let unbound = aead::UnboundKey::new(&aead::AES_256_GCM, &*key_bytes)
        .map_err(|_| AppError::new("credential_encrypt_failed", "无法初始化加密密钥"))?;
    let key = aead::LessSafeKey::new(unbound);
    let mut plaintext = Zeroizing::new(
        serde_json::to_vec(cookies)
            .map_err(|_| AppError::new("credential_encode_failed", "凭据序列化失败"))?,
    );
    let nonce = aead::Nonce::assume_unique_for_key(nonce_bytes);
    key.seal_in_place_append_tag(
        nonce,
        aead::Aad::from(FORMAT_ID.as_bytes()),
        &mut *plaintext,
    )
    .map_err(|_| AppError::new("credential_encrypt_failed", "凭据加密失败"))?;
    let env = MuseCredEnvelope {
        format: FORMAT_ID.into(),
        kdf: "pbkdf2-hmac-sha256".into(),
        iterations: PBKDF2_ROUNDS,
        salt_b64: STANDARD.encode(salt),
        nonce_b64: STANDARD.encode(nonce_bytes),
        ciphertext_b64: STANDARD.encode(&*plaintext),
    };
    serde_json::to_string_pretty(&env)
        .map_err(|_| AppError::new("credential_encode_failed", "加密包序列化失败"))
}

pub(crate) fn decrypt_cookies(payload: &str, password: &str) -> Result<Vec<VaultCookie>, AppError> {
    validate_password(password)?;
    if payload.len() > MAX_COOKIE_INPUT_BYTES * 2 {
        return Err(AppError::new(
            "credential_payload_invalid",
            "加密凭据文件过大",
        ));
    }
    let env: MuseCredEnvelope = serde_json::from_str(payload)
        .map_err(|_| AppError::new("credential_payload_invalid", "加密凭据文件格式无效"))?;
    if env.format != FORMAT_ID || env.kdf != "pbkdf2-hmac-sha256" || env.iterations != PBKDF2_ROUNDS
    {
        return Err(AppError::new(
            "credential_payload_invalid",
            "不支持的加密凭据版本或算法",
        ));
    }
    let salt = STANDARD
        .decode(env.salt_b64)
        .map_err(|_| AppError::new("credential_payload_invalid", "盐值编码无效"))?;
    let nonce_bytes = STANDARD
        .decode(env.nonce_b64)
        .map_err(|_| AppError::new("credential_payload_invalid", "Nonce 编码无效"))?;
    if salt.len() != 16 || nonce_bytes.len() != 12 {
        return Err(AppError::new(
            "credential_payload_invalid",
            "加密参数长度无效",
        ));
    }
    let mut ciphertext = Zeroizing::new(
        STANDARD
            .decode(env.ciphertext_b64)
            .map_err(|_| AppError::new("credential_payload_invalid", "密文编码无效"))?,
    );
    let key_bytes = derive_key(password, &salt)?;
    let unbound = aead::UnboundKey::new(&aead::AES_256_GCM, &*key_bytes)
        .map_err(|_| AppError::new("credential_decrypt_failed", "解密初始化失败"))?;
    let key = aead::LessSafeKey::new(unbound);
    let nonce_arr: [u8; 12] = nonce_bytes
        .try_into()
        .map_err(|_| AppError::new("credential_payload_invalid", "Nonce 无效"))?;
    let plaintext = key
        .open_in_place(
            aead::Nonce::assume_unique_for_key(nonce_arr),
            aead::Aad::from(FORMAT_ID.as_bytes()),
            &mut ciphertext,
        )
        .map_err(|_| AppError::new("credential_decrypt_failed", "口令错误或凭据文件已损坏"))?;
    let cookies: Vec<VaultCookie> = serde_json::from_slice(plaintext)
        .map_err(|_| AppError::new("credential_decrypt_failed", "解密后的 Cookie 数据无效"))?;
    if cookies.is_empty()
        || cookies
            .iter()
            .any(|c| allowed_domain(&c.domain).is_none() || !valid_cookie_pair(&c.name, &c.value))
    {
        return Err(AppError::new(
            "credential_decrypt_failed",
            "解密后的 Cookie 域或格式不合法",
        ));
    }
    Ok(cookies)
}

fn find_account_view(app: &AppHandle, account_id: &str) -> Result<Webview, AppError> {
    let tab_id = {
        let r = registry::lock(app)?;
        r.account(account_id)?;
        let active = r
            .snapshot
            .runtimes
            .iter()
            .find(|rt| rt.account_id == account_id)
            .and_then(|rt| rt.active_tab_id.clone());
        active
            .filter(|id| r.tab(account_id, id).is_ok())
            .or_else(|| {
                r.snapshot
                    .tabs
                    .iter()
                    .find(|t| t.account_id == account_id && t.purpose != "prewarm")
                    .map(|t| t.id.clone())
            })
            .ok_or_else(|| {
                AppError::new(
                    "account_view_required",
                    "请先打开该账号标签页后再执行 Cookie 操作",
                )
            })?
    };
    views::get(app, account_id, &tab_id)
}

fn apply_cookies_to_view(
    view: &Webview,
    cookies: &[VaultCookie],
) -> Result<CookieImportResult, AppError> {
    let mut domains = BTreeSet::new();
    let mut imported = 0usize;
    let mut has_hatch_sess = false;
    for item in cookies {
        let Some(domain) = allowed_domain(&item.domain) else {
            continue;
        };
        if item.name == "hatch_sess" && !item.value.is_empty() {
            has_hatch_sess = true;
        }
        let mut builder = Cookie::build((item.name.clone(), item.value.clone()))
            .domain(domain.clone())
            .path(if item.path.starts_with('/') {
                item.path.clone()
            } else {
                "/".into()
            })
            .secure(item.secure)
            .http_only(item.http_only);
        if let Some(same_site) = item.same_site.as_deref() {
            match same_site.to_ascii_lowercase().as_str() {
                "strict" => builder = builder.same_site(tauri::webview::cookie::SameSite::Strict),
                "lax" => builder = builder.same_site(tauri::webview::cookie::SameSite::Lax),
                "none" | "no_restriction" => {
                    builder = builder.same_site(tauri::webview::cookie::SameSite::None)
                }
                _ => {}
            }
        }
        if let Some(exp) = item.expiration_date.filter(|v| v.is_finite() && *v > 0.0)
            && let Ok(dt) =
                tauri::webview::cookie::time::OffsetDateTime::from_unix_timestamp(exp as i64)
        {
            builder = builder.expires(dt);
        }
        view.set_cookie(builder.build()).map_err(|_| {
            AppError::new(
                "cookie_apply_failed",
                "写入账号 Cookie 失败；未记录凭据内容",
            )
        })?;
        domains.insert(domain);
        imported += 1;
    }
    Ok(CookieImportResult {
        imported_count: imported,
        domains: domains.into_iter().collect(),
        has_hatch_sess,
    })
}

#[tauri::command]
pub async fn account_import_cookies(
    app: AppHandle,
    webview: Webview,
    account_id: String,
    raw_cookies: String,
    confirmed: bool,
) -> Result<CookieImportResult, AppError> {
    crate::authorize(&webview)?;
    if !confirmed {
        return Err(AppError::new(
            "cookie_confirm_required",
            "请先明确确认 Cookie 导入风险",
        ));
    }
    let parsed = parse_cookies(&raw_cookies)?;
    let view = find_account_view(&app, &account_id)?;
    let result = apply_cookies_to_view(&view, &parsed)?;
    let _ = view.reload();
    Ok(result)
}

#[tauri::command]
pub async fn credential_export_encrypted(
    app: AppHandle,
    webview: Webview,
    account_id: String,
    password: String,
) -> Result<CredentialExportResult, AppError> {
    crate::authorize(&webview)?;
    validate_password(&password)?;
    let view = find_account_view(&app, &account_id)?;
    let muse_url = tauri::Url::parse("https://muse.ai/")
        .map_err(|_| AppError::new("invalid_url", "URL 无效"))?;
    let cookies = view
        .cookies_for_url(muse_url)
        .map_err(|_| AppError::new("cookie_read_failed", "无法读取该账号当前 Cookie"))?;
    let entries: Vec<VaultCookie> = cookies
        .into_iter()
        .filter_map(|c| {
            let domain = c.domain().unwrap_or(".muse.ai");
            let allowed = allowed_domain(domain)?;
            Some(VaultCookie {
                name: c.name().to_owned(),
                value: c.value().to_owned(),
                domain: allowed,
                path: c.path().unwrap_or("/").to_owned(),
                secure: c.secure().unwrap_or(true),
                http_only: c.http_only().unwrap_or(false),
                same_site: c.same_site().map(|s| format!("{s:?}")),
                expiration_date: c.expires_datetime().map(|dt| dt.unix_timestamp() as f64),
            })
        })
        .collect();
    if entries.is_empty() {
        return Err(AppError::new(
            "cookie_empty",
            "当前账号未找到可导出的 Muse Cookie",
        ));
    }
    let payload = encrypt_cookies(&entries, &password)?;
    Ok(CredentialExportResult {
        cookie_count: entries.len(),
        payload,
    })
}

#[tauri::command]
pub async fn credential_import_encrypted(
    app: AppHandle,
    webview: Webview,
    account_id: String,
    payload: String,
    password: String,
    confirmed: bool,
) -> Result<CookieImportResult, AppError> {
    crate::authorize(&webview)?;
    if !confirmed {
        return Err(AppError::new(
            "cookie_confirm_required",
            "请先明确确认导入加密凭据",
        ));
    }
    let cookies = decrypt_cookies(&payload, &password)?;
    if !cookies
        .iter()
        .any(|c| c.name == "hatch_sess" && !c.value.is_empty())
    {
        return Err(AppError::new(
            "cookie_missing_hatch_sess",
            "加密凭据中缺少 hatch_sess，已拒绝导入",
        ));
    }
    let view = find_account_view(&app, &account_id)?;
    let result = apply_cookies_to_view(&view, &cookies)?;
    let _ = view.reload();
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_cookies_supports_json_netscape_and_header_and_blocks_foreign_domains() {
        let json = r#"[
            {"name":"hatch_sess","value":"abc123","domain":".muse.ai","path":"/","secure":true,"httpOnly":true},
            {"name":"evil","value":"x","domain":".evil.example","path":"/"}
        ]"#;
        let parsed = parse_cookies(json).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "hatch_sess");

        let netscape = "#HttpOnly_.muse.ai\tTRUE\t/\tTRUE\t1900000000\thatch_sess\tsess_val\n.evil.example\tTRUE\t/\tTRUE\t0\tx\ty";
        let p2 = parse_cookies(netscape).unwrap();
        assert_eq!(p2.len(), 1);
        assert!(p2[0].http_only);

        let header = "Cookie: hatch_sess=hdr123; theme=dark";
        let p3 = parse_cookies(header).unwrap();
        assert_eq!(p3.len(), 2);

        assert!(parse_cookies("theme=dark").is_err());
    }

    #[test]
    fn musecred_round_trip_and_wrong_password_rejection() {
        let cookies = vec![VaultCookie {
            name: "hatch_sess".into(),
            value: "synthetic_only".into(),
            domain: ".muse.ai".into(),
            path: "/".into(),
            secure: true,
            http_only: true,
            same_site: Some("Lax".into()),
            expiration_date: Some(1_900_000_000.0),
        }];
        let encrypted = encrypt_cookies(&cookies, "Str0ngPass!").unwrap();
        assert!(!encrypted.contains("synthetic_only"));
        let decrypted = decrypt_cookies(&encrypted, "Str0ngPass!").unwrap();
        assert_eq!(decrypted.len(), 1);
        assert_eq!(decrypted[0].value, "synthetic_only");
        assert!(decrypt_cookies(&encrypted, "WrongPass!").is_err());
        assert!(encrypt_cookies(&cookies, "short").is_err());
    }
}
