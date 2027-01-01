use super::super::model::{Account, Tab};
use super::*;
use std::path::PathBuf;
const A: &str = "10000000-0000-4000-8000-000000000001";
const B: &str = "10000000-0000-4000-8000-000000000002";
const T: &str = "20000000-0000-4000-8000-000000000001";
fn fixture() -> (Registry, Pending) {
    let mut r = Registry::new(
        [A, B]
            .map(|id| Account {
                id: id.into(),
                name: "合成账号".into(),
                note: String::new(),
                account_identifier: None,
                avatar_data_url: None,
                last_used_at: 0,
                tags: vec![],
                group_name: None,
                pinned: false,
                sort_order: 0,
                hibernated: false,
                last_quota_summary: None,
            })
            .to_vec(),
    );
    r.snapshot.tabs.push(Tab {
        id: T.into(),
        account_id: A.into(),
        opener_tab_id: None,
        purpose: "normal",
        group_id: None,
        title: String::new(),
        display_url: "https://muse.ai".into(),
        load_state: LoadState::Ready,
        load_started_at: None,
        load_stage: None,
        load_error_code: None,
        can_go_back: false,
        can_go_forward: false,
    });
    r.snapshot
        .runtimes
        .iter_mut()
        .find(|rt| rt.account_id == A)
        .unwrap()
        .active_tab_id = Some(T.into());
    let pending = Pending {
        id: Uuid::new_v4().to_string(),
        group_id: Uuid::new_v4().to_string(),
        account_id: A.into(),
        account_name: "合成账号".into(),
        tab_id: T.into(),
        path: "/thread/synthetic".into(),
        navigation_version: 0,
        message: "synthetic message".into(),
        prompt: "synthetic full prompt".into(),
        expires_at: 2000,
    };
    (r, pending)
}
#[test]
fn delivery_binds_original_account_current_tab_navigation_version_and_expiry() {
    let (mut r, mut pending) = fixture();
    assert!(verify(&r, &pending, 1999).is_ok());
    assert!(verify(&r, &pending, 2000).is_err());
    pending.account_id = B.into();
    assert!(verify(&r, &pending, 1000).is_err());
    pending.account_id = A.into();
    r.navigated(T);
    assert!(
        verify(&r, &pending, 1000).is_err(),
        "Even same-URL reload invalidates the preview"
    );
    pending.navigation_version = r.navigation_version(T);
    assert!(verify(&r, &pending, 1000).is_ok());
    r.begin_close(A, T).unwrap();
    assert!(verify(&r, &pending, 1000).is_err());
}
#[test]
fn delivery_rejects_authentication_popups_loading_and_reauthentication() {
    for mutation in 0..4 {
        let (mut r, pending) = fixture();
        match mutation {
            0 => r.snapshot.tabs[0].purpose = "authentication",
            1 => r.snapshot.tabs[0].opener_tab_id = Some(Uuid::new_v4().to_string()),
            2 => r.snapshot.tabs[0].load_state = LoadState::Loading,
            _ => {
                r.snapshot
                    .runtimes
                    .iter_mut()
                    .find(|rt| rt.account_id == A)
                    .unwrap()
                    .session_status = "reauthRequired"
            }
        }
        assert!(verify(&r, &pending, 1000).is_err());
    }
    for url in ["https://muse.ai/thread/a", "https://muse.ai/thread/new"] {
        assert!(route(&Url::parse(url).unwrap()));
    }
    for url in [
        "https://muse.ai/",
        "https://muse.ai/thread/a?code=x",
        "https://muse.ai/thread/a#other",
        "https://example.com/thread/a",
    ] {
        assert!(!route(&Url::parse(url).unwrap()));
    }
}
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("muse-delivery-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn attempted_delivery_is_durably_claimed_before_page_actions_without_prompt_or_account_data() {
    let root = Temp::new();
    let (_, pending) = fixture();
    claim(&root.0, &pending.id, 1000).unwrap();
    assert!(claim(&root.0, &pending.id, 1001).is_err());
    let text = fs::read_to_string(root.0.join(LEDGER)).unwrap();
    assert!(!text.contains(&pending.prompt));
    assert!(!text.contains(A));
    assert!(!text.contains(&pending.path));
    let ledger: Ledger = serde_json::from_str(&text).unwrap();
    assert_eq!(ledger.attempts.len(), 1);
    fs::write(root.0.join(LEDGER), "invalid existing record").unwrap();
    assert!(claim(&root.0, &Uuid::new_v4().to_string(), 1002).is_err());
    assert_eq!(
        fs::read_to_string(root.0.join(LEDGER)).unwrap(),
        "invalid existing record"
    );
}

#[test]
fn group_attachments_enforce_mime_count_and_prefix_limits() {
    let ok = GroupRoomAttachmentInput {
        name: "../../photo.png".into(),
        mime_type: "image/png".into(),
        data_url: "data:image/png;base64,iVBORw0KGgo=".into(),
    };
    let sanitized = validate_group_attachments(std::slice::from_ref(&ok)).unwrap();
    assert_eq!(sanitized[0].0, "photo.png");
    assert_eq!(sanitized[0].1, "image/png");

    let bad_mime = GroupRoomAttachmentInput {
        name: "a.svg".into(),
        mime_type: "image/svg+xml".into(),
        data_url: "data:image/svg+xml;base64,PHN2Zz4=".into(),
    };
    assert!(validate_group_attachments(&[bad_mime]).is_err());

    let bad_prefix = GroupRoomAttachmentInput {
        name: "a.png".into(),
        mime_type: "image/png".into(),
        data_url: "data:image/jpeg;base64,iVBORw0KGgo=".into(),
    };
    assert!(validate_group_attachments(&[bad_prefix]).is_err());

    let five = vec![ok.clone(), ok.clone(), ok.clone(), ok.clone(), ok];
    assert!(validate_group_attachments(&five).is_err());
}
