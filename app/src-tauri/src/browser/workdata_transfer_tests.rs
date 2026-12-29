use super::*;
use std::path::PathBuf;

const PASSWORD: &str = "synthetic-workdata-passphrase";
const DEVICE_PASSWORD: &str = "synthetic-device-password";
const SOURCE_ACCOUNT: &str = "10000000-0000-4000-8000-000000000001";
const TARGET_ACCOUNT: &str = "10000000-0000-4000-8000-000000000002";

struct TempRoot(PathBuf);
impl TempRoot {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("workdata-test-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn vault() -> Vault {
    let device_id = Uuid::new_v4().to_string();
    Vault {
        version: 1,
        identity: identity::create(&device_id, DEVICE_PASSWORD).unwrap(),
        device_id,
        peers: vec![],
        used_transfer_ids: vec![],
    }
}
fn payload() -> Payload {
    Payload {
        version: 1,
        accounts: vec![AccountMetadata {
            account_id: SOURCE_ACCOUNT.into(),
            account_name: "合成源账号".into(),
            tags: vec!["演示".into()],
            group_name: Some("本机组".into()),
            pinned: true,
            sort_order: 3,
        }],
        favorites: vec![Favorite {
            id: Uuid::new_v4().to_string(),
            kind: "prompt".into(),
            title: "合成提示".into(),
            prompt: "仅供测试".into(),
            tags: vec![],
            file_name: None,
            mime: None,
            blob_size: 0,
            blob_base64: None,
            created_at: 1,
            updated_at: 1,
        }],
        groups: vec![CollaborationGroup {
            id: Uuid::new_v4().to_string(),
            name: "源组".into(),
            members: vec![CollaborationMember {
                account_id: SOURCE_ACCOUNT.into(),
                role: "审阅".into(),
            }],
            shared_context: "仅合成上下文".into(),
            created_at: 1,
            updated_at: 2,
        }],
        group_histories: vec![],
    }
}
fn binding(source: &str, target: &str) -> Binding {
    Binding {
        source_device_id: source.into(),
        target_device_id: target.into(),
        transfer_id: Uuid::new_v4().to_string(),
        expires_at: 1_000_000 + MAX_TRANSFER_AGE,
    }
}

#[test]
fn encrypted_workdata_authenticates_target_expiry_and_payload() {
    let source = vault();
    let target = vault();
    let data = payload();
    let envelope = seal(
        binding(&source.device_id, &target.device_id),
        &data,
        PASSWORD,
        1_000_000,
    )
    .unwrap();
    let (opened, roundtrip) = open(&envelope, PASSWORD, &target.device_id, 1_000_001).unwrap();
    assert_eq!(opened.source_device_id, source.device_id);
    assert_eq!(roundtrip.accounts[0].account_name, "合成源账号");
    assert!(open(&envelope, PASSWORD, &source.device_id, 1_000_001).is_err());
    assert!(
        open(
            &envelope,
            "different synthetic passphrase",
            &target.device_id,
            1_000_001
        )
        .is_err()
    );
    assert!(open(&envelope, PASSWORD, &target.device_id, opened.expires_at).is_err());
    let mut tampered: serde_json::Value = serde_json::from_str(&envelope).unwrap();
    tampered["ciphertext"] = "AAAA".into();
    assert!(
        open(
            &tampered.to_string(),
            PASSWORD,
            &target.device_id,
            1_000_001
        )
        .is_err()
    );
}

#[test]
fn whitelist_rejects_unknown_fields_duplicate_ids_and_fake_media() {
    let mut duplicate = payload();
    duplicate.accounts.push(duplicate.accounts[0].clone());
    assert!(!valid_payload(&duplicate));
    let mut bad_media = payload();
    bad_media.favorites[0].kind = "image".into();
    bad_media.favorites[0].file_name = Some("fake.png".into());
    bad_media.favorites[0].mime = Some("image/png".into());
    bad_media.favorites[0].blob_size = 4;
    bad_media.favorites[0].blob_base64 = Some(STANDARD.encode("fake"));
    assert!(!valid_payload(&bad_media));
    assert!(
        serde_json::from_str::<Payload>(
            r#"{"version":1,"accounts":[],"favorites":[],"groups":[],"cookie":"not-allowed"}"#
        )
        .is_err()
    );
}

#[test]
fn explicit_account_mapping_only_targets_known_accounts_and_regenerates_ids() {
    let data = payload();
    let known = HashSet::from([TARGET_ACCOUNT.to_owned()]);
    let mapping = vec![AccountMapping {
        source_account_id: SOURCE_ACCOUNT.into(),
        target_account_id: Some(TARGET_ACCOUNT.into()),
    }];
    let transfer_id = Uuid::new_v4().to_string();
    let (mapped, count) = remap_payload(&data, &mapping, &known, &transfer_id).unwrap();
    assert_eq!(count, 1);
    assert_eq!(mapped.accounts[0].account_id, TARGET_ACCOUNT);
    assert_eq!(mapped.groups[0].members[0].account_id, TARGET_ACCOUNT);
    assert_ne!(mapped.groups[0].id, data.groups[0].id);
    assert_ne!(mapped.favorites[0].id, data.favorites[0].id);
    let rejected = vec![AccountMapping {
        source_account_id: SOURCE_ACCOUNT.into(),
        target_account_id: Some("ffffffff-ffff-4fff-8fff-ffffffffffff".into()),
    }];
    assert!(remap_payload(&data, &rejected, &known, &transfer_id).is_err());
    let skipped = vec![AccountMapping {
        source_account_id: SOURCE_ACCOUNT.into(),
        target_account_id: None,
    }];
    let (mapped, count) = remap_payload(&data, &skipped, &known, &transfer_id).unwrap();
    assert_eq!(count, 0);
    assert!(mapped.accounts.is_empty());
    assert!(mapped.groups.is_empty());
}

#[test]
fn device_pairing_requires_matching_fingerprint_and_signatures() {
    let first_root = TempRoot::new();
    let second_root = TempRoot::new();
    let first = vault();
    let second = vault();
    save_vault(&first_root.0, &first).unwrap();
    save_vault(&second_root.0, &second).unwrap();
    let first_code =
        identity::pairing_code(&first.device_id, &first.identity, DEVICE_PASSWORD).unwrap();
    let second_code =
        identity::pairing_code(&second.device_id, &second.identity, DEVICE_PASSWORD).unwrap();
    let fingerprint = pairing_fingerprint(&first_code, &second_code);
    assert_eq!(fingerprint, pairing_fingerprint(&second_code, &first_code));
    assert!(
        pair(
            &first_root.0,
            &first_code,
            &second_code,
            "wrong-fingerprint",
            DEVICE_PASSWORD
        )
        .is_err()
    );
    pair(
        &first_root.0,
        &first_code,
        &second_code,
        &fingerprint,
        DEVICE_PASSWORD,
    )
    .unwrap();
    pair(
        &second_root.0,
        &second_code,
        &first_code,
        &fingerprint,
        DEVICE_PASSWORD,
    )
    .unwrap();
    let refreshed_first =
        identity::pairing_code(&first.device_id, &first.identity, DEVICE_PASSWORD).unwrap();
    let refreshed_second =
        identity::pairing_code(&second.device_id, &second.identity, DEVICE_PASSWORD).unwrap();
    assert_ne!(first_code, refreshed_first);
    assert_eq!(
        fingerprint,
        pairing_fingerprint(&refreshed_first, &refreshed_second),
        "Reopening a page must not change the identity fingerprint"
    );
    pair(
        &first_root.0,
        &refreshed_first,
        &refreshed_second,
        &fingerprint,
        DEVICE_PASSWORD,
    )
    .unwrap();
    assert_eq!(read_vault(&first_root.0).unwrap().unwrap().peers.len(), 1);
    assert_eq!(
        read_vault(&first_root.0).unwrap().unwrap().peers[0].device_id,
        second.device_id
    );
    let envelope = seal(
        binding(&first.device_id, &second.device_id),
        &payload(),
        PASSWORD,
        1_000_000,
    )
    .unwrap();
    let signed = identity::sign(
        &first.identity,
        &first.device_id,
        DEVICE_PASSWORD,
        &envelope,
    )
    .unwrap();
    let paired_key = &read_vault(&second_root.0).unwrap().unwrap().peers[0].public_key;
    let verified = identity::verify(paired_key, &signed).unwrap();
    assert_eq!(
        open(&verified, PASSWORD, &second.device_id, 1_000_001)
            .unwrap()
            .1
            .groups
            .len(),
        1
    );
    assert!(identity::verify(&second.identity.public_key, &signed).is_err());
}
#[test]
fn pending_import_is_stable_until_commit_and_rejects_replay() {
    let root = TempRoot::new();
    let target = vault();
    let source = vault();
    save_vault(&root.0, &target).unwrap();
    let target_code =
        identity::pairing_code(&target.device_id, &target.identity, DEVICE_PASSWORD).unwrap();
    let source_code =
        identity::pairing_code(&source.device_id, &source.identity, DEVICE_PASSWORD).unwrap();
    let fingerprint = pairing_fingerprint(&target_code, &source_code);
    pair(
        &root.0,
        &target_code,
        &source_code,
        &fingerprint,
        DEVICE_PASSWORD,
    )
    .unwrap();
    let transfer = binding(&source.device_id, &target.device_id);
    let id = transfer.transfer_id.clone();
    let state = WorkdataState::default();
    let transfer_data = payload();
    let first_preview =
        queue_pending_preview(&state, transfer.clone(), transfer_data.clone(), 1_000_000).unwrap();
    let resumed_preview =
        queue_pending_preview(&state, transfer.clone(), transfer_data.clone(), 1_000_001).unwrap();
    assert_eq!(first_preview.preview_id, resumed_preview.preview_id);
    let mut conflicting_payload = transfer_data.clone();
    conflicting_payload.accounts[0].account_name = "different payload".into();
    assert!(
        queue_pending_preview(&state, transfer.clone(), conflicting_payload, 1_000_001).is_err()
    );
    let stored = read_vault(&root.0).unwrap().unwrap();
    let mapping = vec![AccountMapping {
        source_account_id: SOURCE_ACCOUNT.into(),
        target_account_id: Some(TARGET_ACCOUNT.into()),
    }];
    let known = HashSet::from([TARGET_ACCOUNT.to_owned()]);
    assert!(commit_pending_import(&root.0, &state, &id, 1_000_001).is_err());
    let first = prepare_pending_import(&state, &stored, &id, &mapping, &known, 1_000_001).unwrap();
    let retry = prepare_pending_import(&state, &stored, &id, &mapping, &known, 1_000_002).unwrap();
    assert_eq!(
        serde_json::to_value(&first).unwrap(),
        serde_json::to_value(&retry).unwrap()
    );
    let restarted = WorkdataState::default();
    queue_pending_preview(&restarted, transfer, transfer_data, 1_000_003).unwrap();
    let after_restart =
        prepare_pending_import(&restarted, &stored, &id, &mapping, &known, 1_000_003).unwrap();
    assert_eq!(
        serde_json::to_value(&first).unwrap(),
        serde_json::to_value(&after_restart).unwrap(),
        "Same confirmed package must not duplicate favorites after an interrupted import and restart"
    );
    assert!(
        !read_vault(&root.0)
            .unwrap()
            .unwrap()
            .used_transfer_ids
            .contains(&id)
    );
    let changed_mapping = vec![AccountMapping {
        source_account_id: SOURCE_ACCOUNT.into(),
        target_account_id: None,
    }];
    assert!(
        prepare_pending_import(&state, &stored, &id, &changed_mapping, &known, 1_000_002).is_err()
    );
    commit_pending_import(&root.0, &state, &id, 1_000_003).unwrap();
    assert!(
        read_vault(&root.0)
            .unwrap()
            .unwrap()
            .used_transfer_ids
            .contains(&id)
    );
    assert!(prepare_pending_import(&state, &stored, &id, &mapping, &known, 1_000_004).is_err());
    commit_pending_import(&root.0, &state, &id, 1_000_004).unwrap();
    assert!(!state.pending.lock().unwrap().contains_key(&id));
}
#[test]
fn revocation_removes_only_the_selected_peer_and_pending_imports() {
    let root = TempRoot::new();
    let target = vault();
    let first = vault();
    let second = vault();
    save_vault(&root.0, &target).unwrap();
    let local_code =
        identity::pairing_code(&target.device_id, &target.identity, DEVICE_PASSWORD).unwrap();
    let first_code =
        identity::pairing_code(&first.device_id, &first.identity, DEVICE_PASSWORD).unwrap();
    let second_code =
        identity::pairing_code(&second.device_id, &second.identity, DEVICE_PASSWORD).unwrap();
    pair(
        &root.0,
        &local_code,
        &first_code,
        &pairing_fingerprint(&local_code, &first_code),
        DEVICE_PASSWORD,
    )
    .unwrap();
    pair(
        &root.0,
        &local_code,
        &second_code,
        &pairing_fingerprint(&local_code, &second_code),
        DEVICE_PASSWORD,
    )
    .unwrap();
    let state = WorkdataState::default();
    let first_binding = binding(&first.device_id, &target.device_id);
    let second_binding = binding(&second.device_id, &target.device_id);
    let first_id = first_binding.transfer_id.clone();
    let second_id = second_binding.transfer_id.clone();
    queue_pending_preview(&state, first_binding, payload(), 1_000_000).unwrap();
    queue_pending_preview(&state, second_binding, payload(), 1_000_000).unwrap();
    assert!(revoke_peer(&root.0, &state, &first.device_id, "wrong-device-password").is_err());
    assert_eq!(read_vault(&root.0).unwrap().unwrap().peers.len(), 2);
    assert_eq!(state.pending.lock().unwrap().len(), 2);
    let revoked = revoke_peer(&root.0, &state, &first.device_id, DEVICE_PASSWORD).unwrap();
    assert_eq!(revoked.peers.len(), 1);
    assert_eq!(revoked.peers[0].device_id, second.device_id);
    let pending = state.pending.lock().unwrap();
    assert!(!pending.contains_key(&first_id));
    assert!(pending.contains_key(&second_id));
}

#[test]
fn export_replaces_blank_names_without_relaxing_transfer_validation() {
    let known = HashSet::from([SOURCE_ACCOUNT.to_owned()]);
    for name in ["", " \t "] {
        let mut data = payload();
        data.accounts[0].account_name = name.into();
        assert!(!valid_payload(&data));
        let exported =
            checked_export_payload(&serde_json::to_string(&data).unwrap(), &known).unwrap();
        assert!(valid_payload(&exported));
        assert_eq!(exported.accounts[0].account_id, SOURCE_ACCOUNT);
        assert_eq!(exported.accounts[0].account_name, "本地账号");
        let serialized = serde_json::to_value(&exported.accounts[0]).unwrap();
        assert!(serialized.get("accountIdentifier").is_none());
    }
}

#[test]
fn export_requires_every_account_to_exist_and_canonical_media_encoding_is_bounded() {
    let mut data = payload();
    let known = HashSet::from([SOURCE_ACCOUNT.to_string()]);
    assert!(checked_export_payload(&serde_json::to_string(&data).unwrap(), &known).is_ok());
    data.accounts.push(AccountMetadata {
        account_id: TARGET_ACCOUNT.into(),
        ..data.accounts[0].clone()
    });
    assert!(checked_export_payload(&serde_json::to_string(&data).unwrap(), &known).is_err());
    let bytes = vec![137; 768];
    assert_eq!(
        decode_bounded(&STANDARD.encode(&bytes), 768).unwrap(),
        bytes
    );
    assert!(decode_bounded(&STANDARD.encode([1; 769]), 768).is_err());
}

#[test]
fn group_histories_are_optional_validated_and_remapped_with_groups_and_accounts() {
    let mut data = payload();
    let group_id = data.groups[0].id.clone();
    // Backward compatibility: legacy JSON without groupHistories still parses cleanly.
    let mut legacy = serde_json::to_value(&data).unwrap();
    legacy.as_object_mut().unwrap().remove("groupHistories");
    let decoded_legacy: Payload = serde_json::from_value(legacy).unwrap();
    assert!(decoded_legacy.group_histories.is_empty());
    assert!(valid_payload(&decoded_legacy));

    // Orphan group history rejected.
    data.group_histories.push(GroupHistoryBundle {
        group_id: Uuid::new_v4().to_string(),
        messages: vec![],
    });
    assert!(!valid_payload(&data));

    // Valid history remaps group_id and account_id, and drops unknown account_id while preserving author_name.
    data.group_histories = vec![GroupHistoryBundle {
        group_id: group_id.clone(),
        messages: vec![
            GroupHistoryMessage {
                id: "m1".into(),
                kind: "member".into(),
                created_at: 10,
                text: "你好".into(),
                account_id: Some(SOURCE_ACCOUNT.into()),
                author_name: Some("成员甲".into()),
                status: Some("done".into()),
                media_count: None,
                media_kinds: vec![],
                interactive_card: None,
                card_summary: None,
                has_popup: false,
            },
            GroupHistoryMessage {
                id: "m2".into(),
                kind: "member".into(),
                created_at: 11,
                text: "历史发言".into(),
                account_id: Some(Uuid::new_v4().to_string()),
                author_name: Some("已移除成员".into()),
                status: Some("done".into()),
                media_count: None,
                media_kinds: vec![],
                interactive_card: None,
                card_summary: None,
                has_popup: false,
            },
        ],
    }];
    assert!(valid_payload(&data));
    let transfer_id = Uuid::new_v4().to_string();
    let known = HashSet::from([TARGET_ACCOUNT.to_owned()]);
    let mapping = vec![AccountMapping {
        source_account_id: SOURCE_ACCOUNT.into(),
        target_account_id: Some(TARGET_ACCOUNT.into()),
    }];
    let (remapped, _) = remap_payload(&data, &mapping, &known, &transfer_id).unwrap();
    assert_eq!(remapped.group_histories.len(), 1);
    assert_eq!(remapped.group_histories[0].group_id, remapped.groups[0].id);
    assert_eq!(
        remapped.group_histories[0].messages[0]
            .account_id
            .as_deref(),
        Some(TARGET_ACCOUNT)
    );
    assert_eq!(remapped.group_histories[0].messages[1].account_id, None);
    assert_eq!(
        remapped.group_histories[0].messages[1]
            .author_name
            .as_deref(),
        Some("已移除成员")
    );
}
