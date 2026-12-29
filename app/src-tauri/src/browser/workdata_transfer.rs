//! User-confirmed, allowlisted non-sensitive work-data transfer. Never reads browser storage.
#[path = "device_identity.rs"]
mod identity;

use super::{AppError, storage};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ring::{
    aead, digest, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Webview};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

const VAULT_FILE: &str = "workdata-device-vault.json";
const PURPOSE: &str = "muse-multiple-workdata-v1";
const EXPORT_ACCOUNT_PLACEHOLDER: &str = "本地账号";
const MAX_ENVELOPE: usize = 16 * 1024 * 1024;
const MAX_PAYLOAD: usize = 12 * 1024 * 1024;
const MAX_TRANSFER_AGE: u64 = 7 * 24 * 60 * 60 * 1000;
const PREVIEW_AGE: u64 = 10 * 60 * 1000;
const MAX_USED_TRANSFERS: usize = 2_000;
const MAX_PAIRED_DEVICES: usize = 32;
const ROUNDS: u32 = 600_000;
const MAX_AGE: u64 = MAX_TRANSFER_AGE;

fn invalid() -> AppError {
    AppError::new(
        "workdata_transfer_invalid",
        "工作数据包无效、已过期或无法验证；未导入数据",
    )
}
fn busy() -> AppError {
    AppError::new(
        "workdata_transfer_busy",
        "另一项工作数据操作正在进行；未更改数据",
    )
}
fn shell(view: &Webview) -> Result<(), AppError> {
    crate::authorize(view)
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or_default()
}
fn valid_id(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value && id.get_version_num() == 4)
}
fn valid_passphrase(value: &str) -> bool {
    (12..=256).contains(&value.chars().count()) && !value.chars().any(char::is_control)
}
fn valid_device_id(value: &str) -> bool {
    valid_id(value)
}
fn decode(value: &str, expected: usize) -> Result<Vec<u8>, AppError> {
    if value.len() > expected.saturating_mul(2)
        || value.bytes().any(|byte| byte.is_ascii_whitespace())
    {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(value).map_err(|_| invalid())?;
    if bytes.len() != expected || STANDARD.encode(&bytes) != value {
        return Err(invalid());
    }
    Ok(bytes)
}
fn derive(passphrase: &str, salt: &[u8]) -> Result<Zeroizing<[u8; 32]>, AppError> {
    let mut key = Zeroizing::new([0u8; 32]);
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        std::num::NonZeroU32::new(ROUNDS).ok_or_else(invalid)?,
        salt,
        passphrase.as_bytes(),
        &mut key[..],
    );
    Ok(key)
}
fn decode_exact(value: &str, expected: usize) -> Result<Vec<u8>, AppError> {
    if value.len() > expected.saturating_mul(2)
        || value.bytes().any(|byte| byte.is_ascii_whitespace())
    {
        return Err(invalid());
    }
    let decoded = STANDARD.decode(value).map_err(|_| invalid())?;
    if decoded.len() != expected || STANDARD.encode(&decoded) != value {
        return Err(invalid());
    }
    Ok(decoded)
}
fn decode_bounded(value: &str, maximum: usize) -> Result<Vec<u8>, AppError> {
    if value.len() > maximum.div_ceil(3).saturating_mul(4)
        || !value.len().is_multiple_of(4)
        || value.bytes().any(|byte| byte.is_ascii_whitespace())
    {
        return Err(invalid());
    }
    let decoded = STANDARD.decode(value).map_err(|_| invalid())?;
    if decoded.len() > maximum || STANDARD.encode(&decoded) != value {
        return Err(invalid());
    }
    Ok(decoded)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PairedDevice {
    device_id: String,
    public_key: String,
    fingerprint: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Vault {
    version: u32,
    device_id: String,
    identity: identity::Identity,
    peers: Vec<PairedDevice>,
    used_transfer_ids: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountMetadata {
    pub account_id: String,
    pub account_name: String,
    pub tags: Vec<String>,
    pub group_name: Option<String>,
    pub pinned: bool,
    pub sort_order: i32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Favorite {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub prompt: String,
    pub tags: Vec<String>,
    pub file_name: Option<String>,
    pub mime: Option<String>,
    pub blob_size: u64,
    pub blob_base64: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CollaborationMember {
    pub account_id: String,
    pub role: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CollaborationGroup {
    pub id: String,
    pub name: String,
    pub members: Vec<CollaborationMember>,
    pub shared_context: String,
    pub created_at: u64,
    pub updated_at: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupHistoryMessage {
    pub id: String,
    pub kind: String,
    pub created_at: u64,
    pub text: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub author_name: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub media_count: Option<u32>,
    #[serde(default)]
    pub media_kinds: Vec<String>,
    #[serde(default)]
    pub interactive_card: Option<String>,
    #[serde(default)]
    pub card_summary: Option<String>,
    #[serde(default)]
    pub has_popup: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupHistoryBundle {
    pub group_id: String,
    pub messages: Vec<GroupHistoryMessage>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Payload {
    pub version: u32,
    pub accounts: Vec<AccountMetadata>,
    pub favorites: Vec<Favorite>,
    pub groups: Vec<CollaborationGroup>,
    #[serde(default)]
    pub group_histories: Vec<GroupHistoryBundle>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    source_device_id: String,
    target_device_id: String,
    transfer_id: String,
    expires_at: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    version: u32,
    purpose: String,
    binding: Binding,
    salt: String,
    nonce: String,
    ciphertext: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerDto {
    pub device_id: String,
    pub public_key: String,
    pub fingerprint: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSummary {
    pub device_id: String,
    pub pairing_code: String,
    pub peers: Vec<PeerDto>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingResult {
    pub device_id: String,
    pub peer_device_id: String,
    pub fingerprint: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceAccount {
    pub account_id: String,
    pub account_name: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferPreview {
    pub preview_id: String,
    pub source_device_id: String,
    pub accounts: Vec<SourceAccount>,
    pub favorite_count: usize,
    pub group_count: usize,
    #[serde(default)]
    pub group_history_count: usize,
    pub expires_at: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountMapping {
    pub source_account_id: String,
    pub target_account_id: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub payload: Payload,
    pub mapped_accounts: usize,
    pub favorite_count: usize,
    pub group_count: usize,
    #[serde(default)]
    pub group_history_count: usize,
}
#[derive(Default)]
pub struct WorkdataState {
    transaction: Mutex<()>,
    pending: Mutex<HashMap<String, PendingImport>>,
}
struct PendingImport {
    binding: Binding,
    payload: Payload,
    previewed_at: u64,
    prepared_mapping: Option<Vec<AccountMapping>>,
    prepared: Option<ImportResult>,
}

fn read_vault(root: &Path) -> Result<Option<Vault>, AppError> {
    let path = root.join(VAULT_FILE);
    let mut bytes = match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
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
                || metadata.len() > 64 * 1024
            {
                return Err(AppError::storage());
            }
            let mut bytes = Vec::with_capacity(metadata.len() as usize);
            fs::File::open(path)
                .map_err(|_| AppError::storage())?
                .take(64 * 1024 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| AppError::storage())?;
            bytes
        }
    };
    let decoded: Result<Vault, _> = serde_json::from_slice(&bytes);
    bytes.zeroize();
    let vault = decoded.map_err(|_| AppError::storage())?;
    let peers = vault
        .peers
        .iter()
        .map(|peer| &peer.device_id)
        .collect::<HashSet<_>>();
    let used = vault.used_transfer_ids.iter().collect::<HashSet<_>>();
    if vault.version != 1
        || !valid_id(&vault.device_id)
        || !identity::valid(&vault.identity)
        || vault.peers.len() > MAX_PAIRED_DEVICES
        || peers.len() != vault.peers.len()
        || vault.peers.iter().any(|peer| {
            !valid_id(&peer.device_id)
                || peer.device_id == vault.device_id
                || decode_exact(&peer.public_key, 32).is_err()
                || peer.fingerprint.len() != 32
        })
        || vault.used_transfer_ids.len() > MAX_USED_TRANSFERS
        || vault.used_transfer_ids.iter().any(|id| !valid_id(id))
        || used.len() != vault.used_transfer_ids.len()
    {
        return Err(AppError::storage());
    }
    Ok(Some(vault))
}
fn save_vault(root: &Path, vault: &Vault) -> Result<(), AppError> {
    let bytes = serde_json::to_vec(vault).map_err(|_| AppError::storage())?;
    if bytes.len() > 64 * 1024 {
        return Err(AppError::storage());
    }
    storage::save_atomic(root, VAULT_FILE, &bytes)
}
fn ensure_vault(root: &Path, device_password: &str) -> Result<Vault, AppError> {
    if let Some(vault) = read_vault(root)? {
        return Ok(vault);
    }
    if !valid_passphrase(device_password) {
        return Err(invalid());
    }
    let device_id = Uuid::new_v4().to_string();
    let vault = Vault {
        version: 1,
        identity: identity::create(&device_id, device_password)?,
        device_id,
        peers: Vec::new(),
        used_transfer_ids: Vec::new(),
    };
    save_vault(root, &vault)?;
    Ok(vault)
}
fn pairing_fingerprint(first: &str, second: &str) -> String {
    // Fresh signed challenges prove key possession; compare the stable identity on both devices.
    let first = first.split(':').take(3).collect::<Vec<_>>().join(":");
    let second = second.split(':').take(3).collect::<Vec<_>>().join(":");
    let (first, second) = if first <= second {
        (&first, &second)
    } else {
        (&second, &first)
    };
    digest::digest(
        &digest::SHA256,
        format!("workdata-pair-v1\0{first}\0{second}").as_bytes(),
    )
    .as_ref()[..16]
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect()
}
fn media_signature(kind: &str, mime: Option<&str>, bytes: &[u8]) -> bool {
    match (kind, mime) {
        ("image", Some("image/png")) => bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]),
        ("image", Some("image/jpeg")) => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        ("image", Some("image/webp")) => {
            bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
        }
        ("video", Some("video/mp4")) => bytes.len() >= 12 && &bytes[4..8] == b"ftyp",
        _ => false,
    }
}
fn valid_payload(payload: &Payload) -> bool {
    if payload.version != 1
        || payload.accounts.is_empty()
        || payload.accounts.len() > 1000
        || payload.favorites.len() > 500
        || payload.groups.len() > 100
    {
        return false;
    }
    let mut accounts = HashSet::new();
    if payload.accounts.iter().any(|entry| {
        !valid_id(&entry.account_id)
            || !accounts.insert(&entry.account_id)
            || entry.account_name.trim().is_empty()
            || entry.account_name.chars().count() > 80
            || entry.tags.len() > 20
            || entry.tags.iter().any(|tag| {
                tag.trim() != tag
                    || tag.is_empty()
                    || tag.chars().count() > 32
                    || tag.chars().any(char::is_control)
            })
            || entry.group_name.as_ref().is_some_and(|name| {
                name.trim() != name
                    || name.chars().count() > 64
                    || name.chars().any(char::is_control)
            })
            || !(0..=100_000).contains(&entry.sort_order)
    }) {
        return false;
    }
    let mut favorites = HashSet::new();
    let mut total_media = 0u64;
    for favorite in &payload.favorites {
        if !valid_id(&favorite.id)
            || !favorites.insert(&favorite.id)
            || favorite.title.trim().is_empty()
            || favorite.title.chars().count() > 120
            || favorite.prompt.len() > 4000
            || favorite.tags.len() > 20
            || favorite.tags.iter().any(|tag| {
                tag.trim() != tag
                    || tag.is_empty()
                    || tag.chars().count() > 32
                    || tag.chars().any(char::is_control)
            })
        {
            return false;
        }
        match favorite.kind.as_str() {
            "prompt"
                if favorite.file_name.is_none()
                    && favorite.mime.is_none()
                    && favorite.blob_size == 0
                    && favorite.blob_base64.is_none() => {}
            "image" | "video" => {
                let maximum = if favorite.kind == "image" {
                    8 * 1024 * 1024
                } else {
                    32 * 1024 * 1024
                };
                let Some(encoded) = favorite.blob_base64.as_deref() else {
                    return false;
                };
                let Ok(bytes) = decode_bounded(encoded, maximum) else {
                    return false;
                };
                if bytes.len() as u64 != favorite.blob_size
                    || !media_signature(&favorite.kind, favorite.mime.as_deref(), &bytes)
                    || total_media.saturating_add(favorite.blob_size) > MAX_PAYLOAD as u64
                    || favorite.file_name.as_ref().is_none_or(|name| {
                        name.is_empty()
                            || name.chars().count() > 255
                            || name.chars().any(char::is_control)
                    })
                {
                    return false;
                }
                total_media += favorite.blob_size;
            }
            _ => return false,
        }
    }
    let mut groups = HashSet::new();
    let groups_ok = payload.groups.iter().all(|group| {
        valid_id(&group.id)
            && groups.insert(&group.id)
            && !group.name.trim().is_empty()
            && group.name.chars().count() <= 64
            && group.shared_context.len() <= 8000
            && group.members.len() <= 30
            && group.members.iter().all(|member| {
                accounts.contains(&member.account_id) && member.role.chars().count() <= 120
            })
    });
    if !groups_ok {
        return false;
    }
    if payload.group_histories.len() > 100 {
        return false;
    }
    let mut history_groups = HashSet::new();
    let mut total_history_msgs = 0usize;
    let allowed_ctrl = |c: char| !c.is_control() || matches!(c, '\n' | '\r' | '\t');
    payload.group_histories.iter().all(|bundle| {
        if !valid_id(&bundle.group_id)
            || !groups.contains(&bundle.group_id)
            || !history_groups.insert(&bundle.group_id)
            || bundle.messages.len() > 2_000
        {
            return false;
        }
        total_history_msgs = total_history_msgs.saturating_add(bundle.messages.len());
        if total_history_msgs > 5_000 {
            return false;
        }
        bundle.messages.iter().all(|msg| {
            !msg.id.trim().is_empty()
                && msg.id.chars().count() <= 128
                && msg.id.chars().all(allowed_ctrl)
                && matches!(msg.kind.as_str(), "user" | "member" | "notice")
                && msg.text.chars().count() <= 12_000
                && msg.text.chars().all(allowed_ctrl)
                && msg
                    .account_id
                    .as_ref()
                    .is_none_or(|id| id.chars().count() <= 64 && id.chars().all(allowed_ctrl))
                && msg.author_name.as_ref().is_none_or(|name| {
                    name.chars().count() <= 120 && name.chars().all(allowed_ctrl)
                })
                && msg.status.as_ref().is_none_or(|s| {
                    matches!(s.as_str(), "streaming" | "done" | "skipped" | "error")
                })
                && msg.media_count.is_none_or(|c| c <= 16)
                && msg.media_kinds.len() <= 8
                && msg
                    .media_kinds
                    .iter()
                    .all(|k| matches!(k.as_str(), "image" | "video"))
                && msg
                    .interactive_card
                    .as_ref()
                    .is_none_or(|c| matches!(c.as_str(), "approval" | "security" | "connector"))
                && msg
                    .card_summary
                    .as_ref()
                    .is_none_or(|s| s.chars().count() <= 200 && s.chars().all(allowed_ctrl))
        })
    })
}
fn seal(
    binding: Binding,
    payload: &Payload,
    password: &str,
    clock: u64,
) -> Result<String, AppError> {
    if !valid_payload(payload)
        || !valid_id(&binding.source_device_id)
        || !valid_id(&binding.target_device_id)
        || binding.source_device_id == binding.target_device_id
        || !valid_id(&binding.transfer_id)
        || binding.expires_at <= clock
        || binding.expires_at - clock > MAX_TRANSFER_AGE
        || !valid_passphrase(password)
    {
        return Err(invalid());
    }
    let rng = SystemRandom::new();
    let mut salt = [0; 16];
    let mut nonce = [0; 12];
    rng.fill(&mut salt).map_err(|_| invalid())?;
    rng.fill(&mut nonce).map_err(|_| invalid())?;
    let salt = STANDARD.encode(salt);
    let nonce = STANDARD.encode(nonce);
    let mut plaintext = Zeroizing::new(serde_json::to_vec(payload).map_err(|_| invalid())?);
    if plaintext.len() > MAX_PAYLOAD {
        return Err(invalid());
    }
    let aad = serde_json::to_vec(&(&binding, &salt, &nonce)).map_err(|_| invalid())?;
    let key = derive(password, &decode_exact(&salt, 16)?)?;
    aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &key[..]).map_err(|_| invalid())?,
    )
    .seal_in_place_append_tag(
        aead::Nonce::try_assume_unique_for_key(&decode_exact(&nonce, 12)?)
            .map_err(|_| invalid())?,
        aead::Aad::from(aad.as_slice()),
        &mut *plaintext,
    )
    .map_err(|_| invalid())?;
    let envelope = Envelope {
        version: 1,
        purpose: PURPOSE.into(),
        binding,
        salt,
        nonce,
        ciphertext: STANDARD.encode(&plaintext),
    };
    let text = serde_json::to_string(&envelope).map_err(|_| invalid())?;
    if text.len() > MAX_ENVELOPE {
        return Err(invalid());
    }
    Ok(text)
}
fn open(
    text: &str,
    password: &str,
    target: &str,
    clock: u64,
) -> Result<(Binding, Payload), AppError> {
    if text.len() > MAX_ENVELOPE || !valid_passphrase(password) || !valid_id(target) {
        return Err(invalid());
    }
    let envelope: Envelope = serde_json::from_str(text).map_err(|_| invalid())?;
    let binding = &envelope.binding;
    if envelope.version != 1
        || envelope.purpose != PURPOSE
        || binding.target_device_id != target
        || binding.source_device_id == binding.target_device_id
        || binding.expires_at <= clock
        || binding.expires_at - clock > MAX_TRANSFER_AGE
        || !valid_id(&binding.source_device_id)
        || !valid_id(&binding.transfer_id)
    {
        return Err(invalid());
    }
    let mut ciphertext = Zeroizing::new(
        STANDARD
            .decode(&envelope.ciphertext)
            .map_err(|_| invalid())?,
    );
    if ciphertext.len() <= 16
        || ciphertext.len() > MAX_PAYLOAD + 16
        || STANDARD.encode(&ciphertext) != envelope.ciphertext
    {
        return Err(invalid());
    }
    let aad =
        serde_json::to_vec(&(binding, &envelope.salt, &envelope.nonce)).map_err(|_| invalid())?;
    let key = derive(password, &decode_exact(&envelope.salt, 16)?)?;
    let plaintext = aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &key[..]).map_err(|_| invalid())?,
    )
    .open_in_place(
        aead::Nonce::try_assume_unique_for_key(&decode_exact(&envelope.nonce, 12)?)
            .map_err(|_| invalid())?,
        aead::Aad::from(aad.as_slice()),
        &mut ciphertext,
    )
    .map_err(|_| invalid())?;
    let payload: Payload = serde_json::from_slice(plaintext).map_err(|_| invalid())?;
    if !valid_payload(&payload) {
        return Err(invalid());
    }
    Ok((envelope.binding, payload))
}
async fn blocking<T: Send + 'static>(
    app: AppHandle,
    operation: impl FnOnce(&AppHandle, &WorkdataState) -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.try_state::<WorkdataState>().ok_or_else(invalid)?;
        let _guard = state.transaction.try_lock().map_err(|_| busy())?;
        operation(&app, &state)
    })
    .await
    .map_err(|_| invalid())?
}
fn summary(vault: &Vault, device_password: &str) -> Result<DeviceSummary, AppError> {
    Ok(DeviceSummary {
        device_id: vault.device_id.clone(),
        pairing_code: identity::pairing_code(&vault.device_id, &vault.identity, device_password)?,
        peers: vault
            .peers
            .iter()
            .map(|peer| PeerDto {
                device_id: peer.device_id.clone(),
                public_key: peer.public_key.clone(),
                fingerprint: peer.fingerprint.clone(),
            })
            .collect(),
    })
}
fn pair(
    root: &Path,
    local_code: &str,
    peer_code: &str,
    expected: &str,
    password: &str,
) -> Result<PairingResult, AppError> {
    let (local_id, local_key) = identity::parse_code(local_code)?;
    let (peer_id, peer_key) = identity::parse_code(peer_code)?;
    let fingerprint = pairing_fingerprint(local_code, peer_code);
    if local_id == peer_id || fingerprint != expected {
        return Err(invalid());
    }
    let mut vault = read_vault(root)?.ok_or_else(invalid)?;
    if vault.device_id != local_id || vault.identity.public_key != local_key {
        return Err(invalid());
    }
    identity::pairing_code(&vault.device_id, &vault.identity, password)?;
    if let Some(existing) = vault.peers.iter().find(|item| item.device_id == peer_id) {
        if existing.public_key != peer_key || existing.fingerprint != fingerprint {
            return Err(invalid());
        }
    } else {
        if vault.peers.len() >= MAX_PAIRED_DEVICES {
            return Err(invalid());
        }
        vault.peers.push(PairedDevice {
            device_id: peer_id.clone(),
            public_key: peer_key,
            fingerprint: fingerprint.clone(),
        });
        vault.peers.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        save_vault(root, &vault)?;
    }
    Ok(PairingResult {
        device_id: local_id,
        peer_device_id: peer_id,
        fingerprint,
    })
}
// Stable per-package local IDs make interrupted imports idempotent across restarts.
// These are record identifiers, not authentication tokens.
fn import_record_id(transfer: &str, kind: &str, source: &str) -> String {
    let hash = digest::digest(
        &digest::SHA256,
        format!("workdata-record-v1\0{transfer}\0{kind}\0{source}").as_bytes(),
    );
    let mut bytes = [0_u8; 16];
    bytes.copy_from_slice(&hash.as_ref()[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Uuid::from_bytes(bytes).to_string()
}

fn remap_payload(
    payload: &Payload,
    mapping: &[AccountMapping],
    known: &HashSet<String>,
    transfer_id: &str,
) -> Result<(Payload, usize), AppError> {
    let sources = payload
        .accounts
        .iter()
        .map(|item| item.account_id.as_str())
        .collect::<HashSet<_>>();
    if mapping.len() != sources.len()
        || mapping.iter().any(|entry| {
            !sources.contains(entry.source_account_id.as_str())
                || entry
                    .target_account_id
                    .as_ref()
                    .is_some_and(|id| !known.contains(id))
        })
        || mapping
            .iter()
            .map(|entry| entry.source_account_id.as_str())
            .collect::<HashSet<_>>()
            .len()
            != mapping.len()
        || mapping
            .iter()
            .filter_map(|entry| entry.target_account_id.as_ref())
            .collect::<HashSet<_>>()
            .len()
            != mapping
                .iter()
                .filter(|entry| entry.target_account_id.is_some())
                .count()
    {
        return Err(invalid());
    }
    let targets = mapping
        .iter()
        .filter_map(|entry| {
            entry
                .target_account_id
                .as_ref()
                .map(|target| (entry.source_account_id.as_str(), target.clone()))
        })
        .collect::<HashMap<_, _>>();
    let accounts = payload
        .accounts
        .iter()
        .filter_map(|entry| {
            targets
                .get(entry.account_id.as_str())
                .map(|target| AccountMetadata {
                    account_id: target.clone(),
                    ..entry.clone()
                })
        })
        .collect::<Vec<_>>();
    let groups: Vec<CollaborationGroup> = payload
        .groups
        .iter()
        .filter_map(|group| {
            let members = group
                .members
                .iter()
                .filter_map(|member| {
                    targets
                        .get(member.account_id.as_str())
                        .map(|target| CollaborationMember {
                            account_id: target.clone(),
                            role: member.role.clone(),
                        })
                })
                .collect::<Vec<_>>();
            (!members.is_empty()).then(|| CollaborationGroup {
                id: import_record_id(transfer_id, "group", &group.id),
                name: group.name.clone(),
                members,
                shared_context: group.shared_context.clone(),
                created_at: group.created_at,
                updated_at: group.updated_at,
            })
        })
        .collect();
    let kept_group_ids: HashSet<&str> = groups.iter().map(|g| g.id.as_str()).collect();
    let group_histories = payload
        .group_histories
        .iter()
        .filter_map(|bundle| {
            let new_group_id = import_record_id(transfer_id, "group", &bundle.group_id);
            if !kept_group_ids.contains(new_group_id.as_str()) {
                return None;
            }
            let messages = bundle
                .messages
                .iter()
                .map(|msg| GroupHistoryMessage {
                    account_id: msg
                        .account_id
                        .as_deref()
                        .and_then(|id| targets.get(id).cloned()),
                    ..msg.clone()
                })
                .collect();
            Some(GroupHistoryBundle {
                group_id: new_group_id,
                messages,
            })
        })
        .collect();
    let favorites = payload
        .favorites
        .iter()
        .map(|item| Favorite {
            id: import_record_id(transfer_id, "favorite", &item.id),
            ..item.clone()
        })
        .collect();
    Ok((
        Payload {
            version: 1,
            accounts,
            favorites,
            groups,
            group_histories,
        },
        targets.len(),
    ))
}

#[tauri::command]
pub async fn workdata_device_summary(
    webview: Webview,
    app: AppHandle,
    device_passphrase: String,
) -> Result<DeviceSummary, AppError> {
    shell(&webview)?;
    let password = Zeroizing::new(device_passphrase);
    blocking(app, move |app, _| {
        let vault = ensure_vault(&super::feature_root(app)?, &password)?;
        summary(&vault, &password)
    })
    .await
}
#[tauri::command]
pub async fn workdata_pair(
    webview: Webview,
    app: AppHandle,
    local_code: String,
    peer_code: String,
    fingerprint: String,
    device_passphrase: String,
) -> Result<PairingResult, AppError> {
    shell(&webview)?;
    let password = Zeroizing::new(device_passphrase);
    blocking(app, move |app, _| {
        pair(
            &super::feature_root(app)?,
            &local_code,
            &peer_code,
            &fingerprint,
            &password,
        )
    })
    .await
}
fn revoke_peer(
    root: &Path,
    state: &WorkdataState,
    peer_device_id: &str,
    password: &str,
) -> Result<Vault, AppError> {
    if !valid_id(peer_device_id) {
        return Err(invalid());
    }
    let mut vault = read_vault(root)?.ok_or_else(invalid)?;
    identity::pairing_code(&vault.device_id, &vault.identity, password)?;
    vault.peers.retain(|peer| peer.device_id != peer_device_id);
    save_vault(root, &vault)?;
    state
        .pending
        .lock()
        .map_err(|_| invalid())?
        .retain(|_, item| item.binding.source_device_id != peer_device_id);
    Ok(vault)
}
#[tauri::command]
pub async fn workdata_revoke(
    webview: Webview,
    app: AppHandle,
    peer_device_id: String,
    device_passphrase: String,
) -> Result<DeviceSummary, AppError> {
    shell(&webview)?;
    let password = Zeroizing::new(device_passphrase);
    blocking(app, move |app, state| {
        let root = super::feature_root(app)?;
        let vault = revoke_peer(&root, state, &peer_device_id, &password)?;
        summary(&vault, &password)
    })
    .await
}
fn checked_export_payload(text: &str, known: &HashSet<String>) -> Result<Payload, AppError> {
    if text.len() > MAX_PAYLOAD {
        return Err(invalid());
    }
    let mut payload: Payload = serde_json::from_str(text).map_err(|_| invalid())?;
    // Local names are optional, but the transfer format requires a nonempty label.
    for entry in &mut payload.accounts {
        if entry.account_name.trim().is_empty() {
            entry.account_name = EXPORT_ACCOUNT_PLACEHOLDER.into();
        }
    }
    if !valid_payload(&payload)
        || payload
            .accounts
            .iter()
            .any(|entry| !known.contains(&entry.account_id))
    {
        return Err(invalid());
    }
    Ok(payload)
}

#[tauri::command]
pub async fn workdata_export(
    webview: Webview,
    app: AppHandle,
    target_device_id: String,
    payload_json: String,
    passphrase: String,
    device_passphrase: String,
) -> Result<String, AppError> {
    shell(&webview)?;
    let password = Zeroizing::new(passphrase);
    let unlock = Zeroizing::new(device_passphrase);
    blocking(app, move |app, _| {
        let root = super::feature_root(app)?;
        let vault = read_vault(&root)?.ok_or_else(invalid)?;
        if !vault
            .peers
            .iter()
            .any(|peer| peer.device_id == target_device_id)
        {
            return Err(invalid());
        }
        identity::pairing_code(&vault.device_id, &vault.identity, &unlock)?;
        let accounts = super::snapshot(app)?.accounts;
        let known = accounts.iter().map(|account| account.id.clone()).collect();
        let mut payload = checked_export_payload(&payload_json, &known)?;
        // A legacy display label may itself be an email or a private local identifier.
        let private: HashSet<_> = accounts
            .iter()
            .filter_map(|account| account.account_identifier.as_deref())
            .collect();
        for entry in &mut payload.accounts {
            if entry.account_name.contains('@') || private.contains(entry.account_name.trim()) {
                entry.account_name = EXPORT_ACCOUNT_PLACEHOLDER.into();
            }
        }
        let binding = Binding {
            source_device_id: vault.device_id.clone(),
            target_device_id,
            transfer_id: Uuid::new_v4().to_string(),
            expires_at: now().saturating_add(MAX_AGE),
        };
        let envelope = seal(binding, &payload, &password, now())?;
        identity::sign(&vault.identity, &vault.device_id, &unlock, &envelope)
    })
    .await
}
fn queue_pending_preview(
    state: &WorkdataState,
    binding: Binding,
    payload: Payload,
    clock: u64,
) -> Result<TransferPreview, AppError> {
    let preview = TransferPreview {
        preview_id: binding.transfer_id.clone(),
        source_device_id: binding.source_device_id.clone(),
        accounts: payload
            .accounts
            .iter()
            .map(|item| SourceAccount {
                account_id: item.account_id.clone(),
                account_name: item.account_name.clone(),
            })
            .collect(),
        favorite_count: payload.favorites.len(),
        group_count: payload.groups.len(),
        group_history_count: payload
            .group_histories
            .iter()
            .map(|bundle| bundle.messages.len())
            .sum(),
        expires_at: binding.expires_at,
    };
    let mut pending = state.pending.lock().map_err(|_| invalid())?;
    pending.retain(|_, item| {
        item.previewed_at.saturating_add(PREVIEW_AGE) > clock && item.binding.expires_at > clock
    });
    if let Some(existing) = pending.get(&binding.transfer_id) {
        let same_binding = existing.binding.source_device_id == binding.source_device_id
            && existing.binding.target_device_id == binding.target_device_id
            && existing.binding.expires_at == binding.expires_at;
        let same_payload = serde_json::to_vec(&existing.payload).map_err(|_| invalid())?
            == serde_json::to_vec(&payload).map_err(|_| invalid())?;
        if same_binding && same_payload {
            return Ok(preview);
        }
        return Err(invalid());
    }
    if pending.len() >= 5 {
        return Err(invalid());
    }
    pending.insert(
        binding.transfer_id.clone(),
        PendingImport {
            binding,
            payload,
            previewed_at: clock,
            prepared_mapping: None,
            prepared: None,
        },
    );
    Ok(preview)
}
fn preview_import(
    app: &AppHandle,
    state: &WorkdataState,
    signed: &str,
    password: &str,
    clock: u64,
) -> Result<TransferPreview, AppError> {
    let source = identity::source(signed)?;
    let root = super::feature_root(app)?;
    let vault = read_vault(&root)?.ok_or_else(invalid)?;
    let peer = vault
        .peers
        .iter()
        .find(|peer| peer.device_id == source)
        .ok_or_else(invalid)?;
    let envelope = identity::verify(&peer.public_key, signed)?;
    let (binding, payload) = open(&envelope, password, &vault.device_id, clock)?;
    if binding.source_device_id != source || vault.used_transfer_ids.contains(&binding.transfer_id)
    {
        return Err(invalid());
    }
    queue_pending_preview(state, binding, payload, clock)
}
#[tauri::command]
pub async fn workdata_preview(
    webview: Webview,
    app: AppHandle,
    signed_envelope: String,
    passphrase: String,
) -> Result<TransferPreview, AppError> {
    shell(&webview)?;
    let pass = Zeroizing::new(passphrase);
    blocking(app, move |app, state| {
        preview_import(app, state, &signed_envelope, &pass, now())
    })
    .await
}
fn prepare_pending_import(
    state: &WorkdataState,
    vault: &Vault,
    preview_id: &str,
    mapping: &[AccountMapping],
    known: &HashSet<String>,
    clock: u64,
) -> Result<ImportResult, AppError> {
    if vault.used_transfer_ids.contains(&preview_id.to_owned())
        || vault.used_transfer_ids.len() >= MAX_USED_TRANSFERS
    {
        return Err(invalid());
    }
    let mut pending = state.pending.lock().map_err(|_| invalid())?;
    let item = pending.get_mut(preview_id).ok_or_else(invalid)?;
    if item.previewed_at.saturating_add(PREVIEW_AGE) <= clock
        || item.binding.expires_at <= clock
        || item.binding.target_device_id != vault.device_id
        || !vault
            .peers
            .iter()
            .any(|peer| peer.device_id == item.binding.source_device_id)
    {
        return Err(invalid());
    }
    if let Some(prepared) = &item.prepared {
        if item.prepared_mapping.as_deref() != Some(mapping) {
            return Err(invalid());
        }
        return Ok(prepared.clone());
    }
    let (payload, mapped_accounts) =
        remap_payload(&item.payload, mapping, known, &item.binding.transfer_id)?;
    let prepared = ImportResult {
        favorite_count: payload.favorites.len(),
        group_count: payload.groups.len(),
        group_history_count: payload
            .group_histories
            .iter()
            .map(|bundle| bundle.messages.len())
            .sum(),
        payload,
        mapped_accounts,
    };
    item.prepared_mapping = Some(mapping.to_vec());
    item.prepared = Some(prepared.clone());
    Ok(prepared)
}
fn commit_pending_import(
    root: &Path,
    state: &WorkdataState,
    preview_id: &str,
    clock: u64,
) -> Result<(), AppError> {
    let mut vault = read_vault(root)?.ok_or_else(invalid)?;
    if vault.used_transfer_ids.contains(&preview_id.to_owned()) {
        return Ok(());
    }
    if vault.used_transfer_ids.len() >= MAX_USED_TRANSFERS {
        return Err(invalid());
    }
    let mut pending = state.pending.lock().map_err(|_| invalid())?;
    let item = pending.get(preview_id).ok_or_else(invalid)?;
    if item.prepared.is_none()
        || item.previewed_at.saturating_add(PREVIEW_AGE) <= clock
        || item.binding.expires_at <= clock
        || item.binding.target_device_id != vault.device_id
        || !vault
            .peers
            .iter()
            .any(|peer| peer.device_id == item.binding.source_device_id)
    {
        return Err(invalid());
    }
    vault.used_transfer_ids.push(preview_id.to_owned());
    save_vault(root, &vault)?;
    pending.remove(preview_id);
    Ok(())
}
#[tauri::command]
pub async fn workdata_import_confirm(
    webview: Webview,
    app: AppHandle,
    preview_id: String,
    mapping: Vec<AccountMapping>,
    confirmed: bool,
) -> Result<ImportResult, AppError> {
    shell(&webview)?;
    if !confirmed || !valid_id(&preview_id) {
        return Err(invalid());
    }
    blocking(app, move |app, state| {
        let root = super::feature_root(app)?;
        let vault = read_vault(&root)?.ok_or_else(invalid)?;
        let known = super::snapshot(app)?
            .accounts
            .iter()
            .map(|account| account.id.clone())
            .collect::<HashSet<_>>();
        prepare_pending_import(state, &vault, &preview_id, &mapping, &known, now())
    })
    .await
}

#[tauri::command]
pub async fn workdata_import_commit(
    webview: Webview,
    app: AppHandle,
    preview_id: String,
    confirmed: bool,
) -> Result<(), AppError> {
    shell(&webview)?;
    if !confirmed || !valid_id(&preview_id) {
        return Err(invalid());
    }
    blocking(app, move |app, state| {
        let root = super::feature_root(app)?;
        commit_pending_import(&root, state, &preview_id, now())
    })
    .await
}
#[cfg(test)]
#[path = "workdata_transfer_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "device_identity_tests.rs"]
mod identity_tests;
