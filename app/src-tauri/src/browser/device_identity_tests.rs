use super::*;

const PASSWORD: &str = "synthetic-device-unlock-password";

#[test]
fn device_private_key_is_wrapped_and_wrong_unlock_never_signs() {
    let device = uuid::Uuid::new_v4().to_string();
    let identity = identity::create(&device, PASSWORD).unwrap();
    let stored = serde_json::to_string(&identity).unwrap();
    assert!(!stored.contains(PASSWORD));
    assert!(!stored.contains("PRIVATE KEY"));
    let signed =
        identity::sign(&identity, &device, PASSWORD, "synthetic encrypted payload").unwrap();
    assert_eq!(
        identity::verify(&identity.public_key, &signed).unwrap(),
        "synthetic encrypted payload"
    );
    assert!(identity::sign(&identity, &device, "wrong synthetic password", "payload").is_err());
    let other = uuid::Uuid::new_v4().to_string();
    assert!(identity::sign(&identity, &other, PASSWORD, "payload").is_err());
}

#[test]
fn device_signature_cannot_be_replaced_by_knowledge_of_transfer_password() {
    let source_id = uuid::Uuid::new_v4().to_string();
    let source = identity::create(&source_id, PASSWORD).unwrap();
    let attacker_id = uuid::Uuid::new_v4().to_string();
    let attacker = identity::create(&attacker_id, PASSWORD).unwrap();
    let forged = identity::sign(
        &attacker,
        &attacker_id,
        PASSWORD,
        "encrypted-with-a-known-transfer-password",
    )
    .unwrap();
    assert!(identity::verify(&source.public_key, &forged).is_err());
    let original = identity::sign(&source, &source_id, PASSWORD, "ciphertext").unwrap();
    let mut tampered: serde_json::Value = serde_json::from_str(&original).unwrap();
    tampered["envelope"] = "different ciphertext".into();
    assert!(identity::verify(&source.public_key, &tampered.to_string()).is_err());
    assert!(identity::verify(&source.public_key, "{\"envelope\":\"ciphertext\"}").is_err());
    assert!(identity::verify(&source.public_key, "ciphertext").is_err());
}

#[test]
fn pairing_code_binds_exact_device_and_public_key() {
    let id = uuid::Uuid::new_v4().to_string();
    let device = identity::create(&id, PASSWORD).unwrap();
    let code = identity::pairing_code(&id, &device, PASSWORD).unwrap();
    let (parsed_id, key) = identity::parse_code(&code).unwrap();
    assert_eq!(parsed_id, id);
    assert_eq!(key, device.public_key);
    let mut tampered = code.clone();
    tampered.push('x');
    assert!(identity::parse_code(&tampered).is_err());
    for bad in [
        code.to_uppercase(),
        format!("{code} "),
        format!("{code}:extra"),
        "muse-device-v1:not-a-uuid:AAAA:AAAA:AAAA".into(),
    ] {
        assert!(identity::parse_code(&bad).is_err());
    }
    let other = identity::create(&parsed_id, PASSWORD).unwrap();
    let changed_key = identity::pairing_code(&parsed_id, &other, PASSWORD).unwrap();
    assert_ne!(
        pairing_fingerprint(&code, &changed_key),
        pairing_fingerprint(&code, &code)
    );
    assert_eq!(
        pairing_fingerprint(&code, &changed_key),
        pairing_fingerprint(&changed_key, &code)
    );
}

#[test]
fn wrapped_key_rejects_tampered_parameters_and_plaintext_key_fields() {
    let id = uuid::Uuid::new_v4().to_string();
    let device = identity::create(&id, PASSWORD).unwrap();
    let mut value = serde_json::to_value(&device).unwrap();
    value["protectedKey"]["salt"] = "AAAA".into();
    let tampered: identity::Identity = serde_json::from_value(value).unwrap();
    assert!(identity::sign(&tampered, &id, PASSWORD, "ciphertext").is_err());
    let mut value = serde_json::to_value(&device).unwrap();
    value["privateKey"] = "forbidden plaintext".into();
    assert!(serde_json::from_value::<identity::Identity>(value).is_err());
}
