//! Device signing identities. Only encrypted private-key bytes may be persisted.
use super::{
    AppError, MAX_ENVELOPE, STANDARD, decode, derive, invalid, valid_device_id, valid_passphrase,
};
use base64::Engine as _;
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
    signature::{self, KeyPair},
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

const SIGN_PURPOSE: &str = "muse-multiple-device-signature-v1";
const KEY_PURPOSE: &str = "muse-multiple-device-key-v1";
const PAIR_PURPOSE: &str = "muse-multiple-device-pair-v1";
fn encode(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Identity {
    pub public_key: String,
    protected_key: ProtectedKey,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProtectedKey {
    salt: String,
    nonce: String,
    ciphertext: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Signed {
    version: u32,
    source_device_id: String,
    envelope: String,
    signature: String,
}
fn key_aad(id: &str, public_key: &str) -> Vec<u8> {
    format!("{KEY_PURPOSE}\0{id}\0{public_key}").into_bytes()
}
fn signature_input(id: &str, envelope: &str) -> Vec<u8> {
    format!("{SIGN_PURPOSE}\0{id}\0{envelope}").into_bytes()
}
fn pair_input(id: &str, challenge: &str) -> Vec<u8> {
    format!("{PAIR_PURPOSE}\0{id}\0{challenge}").into_bytes()
}
fn key(passphrase: &str, salt: &[u8]) -> Result<aead::LessSafeKey, AppError> {
    let bytes = derive(passphrase, salt)?;
    Ok(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &bytes[..]).map_err(|_| invalid())?,
    ))
}
pub(super) fn create(id: &str, password: &str) -> Result<Identity, AppError> {
    if !valid_device_id(id) || !valid_passphrase(password) {
        return Err(invalid());
    }
    let random = SystemRandom::new();
    let document = signature::Ed25519KeyPair::generate_pkcs8(&random).map_err(|_| invalid())?;
    let pair = signature::Ed25519KeyPair::from_pkcs8(document.as_ref()).map_err(|_| invalid())?;
    let public_key = encode(pair.public_key().as_ref());
    let mut plaintext = Zeroizing::new(document.as_ref().to_vec());
    // Zeroizing wipes our buffers, not ring's opaque key/document internals.
    let mut salt = [0_u8; 16];
    let mut nonce = [0_u8; 12];
    random.fill(&mut salt).map_err(|_| invalid())?;
    random.fill(&mut nonce).map_err(|_| invalid())?;
    key(password, &salt)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(key_aad(id, &public_key)),
            &mut *plaintext,
        )
        .map_err(|_| invalid())?;
    Ok(Identity {
        public_key,
        protected_key: ProtectedKey {
            salt: encode(&salt),
            nonce: encode(&nonce),
            ciphertext: encode(&plaintext),
        },
    })
}
pub(super) fn valid(identity: &Identity) -> bool {
    decode(&identity.public_key, 32).is_ok()
        && decode(&identity.protected_key.salt, 16).is_ok()
        && decode(&identity.protected_key.nonce, 12).is_ok()
        && identity.protected_key.ciphertext.len() <= 256
        && STANDARD
            .decode(&identity.protected_key.ciphertext)
            .is_ok_and(|bytes| {
                (48..=160).contains(&bytes.len())
                    && encode(&bytes) == identity.protected_key.ciphertext
            })
}
fn unlock(identity: &Identity, id: &str, password: &str) -> Result<Zeroizing<Vec<u8>>, AppError> {
    if !valid_device_id(id) || !valid_passphrase(password) || !valid(identity) {
        return Err(invalid());
    }
    let salt = decode(&identity.protected_key.salt, 16)?;
    let nonce = decode(&identity.protected_key.nonce, 12)?;
    let mut plaintext = Zeroizing::new(
        STANDARD
            .decode(&identity.protected_key.ciphertext)
            .map_err(|_| invalid())?,
    );
    let bytes = key(password, &salt)?
        .open_in_place(
            aead::Nonce::try_assume_unique_for_key(&nonce).map_err(|_| invalid())?,
            aead::Aad::from(key_aad(id, &identity.public_key)),
            &mut plaintext,
        )
        .map_err(|_| invalid())?;
    let mut result = Zeroizing::new(bytes.to_vec());
    let pair = signature::Ed25519KeyPair::from_pkcs8(&result).map_err(|_| invalid())?;
    if encode(pair.public_key().as_ref()) != identity.public_key {
        return Err(invalid());
    }
    Ok(std::mem::take(&mut result))
}
pub(super) fn sign(
    identity: &Identity,
    id: &str,
    password: &str,
    envelope: &str,
) -> Result<String, AppError> {
    if envelope.is_empty() || envelope.len() > MAX_ENVELOPE {
        return Err(invalid());
    }
    let private = unlock(identity, id, password)?;
    let pair = signature::Ed25519KeyPair::from_pkcs8(&private).map_err(|_| invalid())?;
    let signature = encode(pair.sign(&signature_input(id, envelope)).as_ref());
    serde_json::to_string(&Signed {
        version: 1,
        source_device_id: id.into(),
        envelope: envelope.into(),
        signature,
    })
    .map_err(|_| invalid())
}
fn read(signed: &str) -> Result<Signed, AppError> {
    if signed.len() > MAX_ENVELOPE * 2 + 4096 {
        return Err(invalid());
    }
    let package: Signed = serde_json::from_str(signed).map_err(|_| invalid())?;
    if package.version != 1
        || !valid_device_id(&package.source_device_id)
        || package.envelope.is_empty()
        || package.envelope.len() > MAX_ENVELOPE
    {
        return Err(invalid());
    }
    Ok(package)
}
/// Untrusted routing hint only. Always verify with the already-paired key before opening.
pub(super) fn source(signed: &str) -> Result<String, AppError> {
    Ok(read(signed)?.source_device_id)
}
pub(super) fn verify(public_key: &str, signed: &str) -> Result<String, AppError> {
    let package = read(signed)?;
    let public = decode(public_key, 32)?;
    let signature = decode(&package.signature, 64)?;
    signature::UnparsedPublicKey::new(&signature::ED25519, public)
        .verify(
            &signature_input(&package.source_device_id, &package.envelope),
            &signature,
        )
        .map_err(|_| invalid())?;
    Ok(package.envelope)
}
pub(super) fn pairing_code(
    id: &str,
    identity: &Identity,
    password: &str,
) -> Result<String, AppError> {
    let random = SystemRandom::new();
    let mut challenge = [0_u8; 16];
    random.fill(&mut challenge).map_err(|_| invalid())?;
    let challenge = encode(&challenge);
    let private = unlock(identity, id, password)?;
    let pair = signature::Ed25519KeyPair::from_pkcs8(&private).map_err(|_| invalid())?;
    let signature = encode(pair.sign(&pair_input(id, &challenge)).as_ref());
    Ok(format!(
        "muse-device-v1:{id}:{}:{challenge}:{signature}",
        identity.public_key
    ))
}
pub(super) fn parse_code(code: &str) -> Result<(String, String), AppError> {
    if code.len() > 300 {
        return Err(invalid());
    }
    let mut parts = code.split(':');
    let prefix = parts.next().ok_or_else(invalid)?;
    let id = parts.next().ok_or_else(invalid)?;
    let public = parts.next().ok_or_else(invalid)?;
    let challenge = parts.next().ok_or_else(invalid)?;
    let signature = parts.next().ok_or_else(invalid)?;
    if prefix != "muse-device-v1" || !valid_device_id(id) || parts.next().is_some() {
        return Err(invalid());
    }
    let public_bytes = decode(public, 32)?;
    let challenge_bytes = decode(challenge, 16)?;
    let signature_bytes = decode(signature, 64)?;
    signature::UnparsedPublicKey::new(&signature::ED25519, public_bytes)
        .verify(&pair_input(id, challenge), &signature_bytes)
        .map_err(|_| invalid())?;
    let _ = challenge_bytes;
    Ok((id.into(), public.into()))
}
