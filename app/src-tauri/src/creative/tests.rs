use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tm0YAAAAASUVORK5CYII=";
fn png() -> Vec<u8> {
    STANDARD.decode(PNG.split_once(',').unwrap().1).unwrap()
}

#[test]
fn reservations_never_share_live_owners_or_exceed_cap() {
    let state = StudioState::default();
    assert_eq!(
        state
            .reserve(vec![], Uuid::new_v4(), Mode::Image)
            .unwrap_err()
            .code,
        "creative_no_accounts"
    );
    let owners = || vec!["a".into(), "b".into()];
    let a = state
        .reserve(owners(), Uuid::new_v4(), Mode::Video)
        .unwrap();
    let b = state
        .reserve(owners(), Uuid::new_v4(), Mode::Image)
        .unwrap();
    assert_ne!(a, b);
    assert_eq!(
        state
            .reserve(vec!["c".into()], Uuid::new_v4(), Mode::Image)
            .unwrap_err()
            .code,
        "creative_busy"
    );
    state.lock().unwrap().front_mut().unwrap().live = false;
    assert_eq!(
        state
            .reserve(owners(), Uuid::new_v4(), Mode::Image)
            .unwrap(),
        a
    );
}
#[test]
fn retention_never_evicts_a_live_owner_and_lookup_binds_mode() {
    let state = StudioState::default();
    let id = Uuid::new_v4();
    state
        .reserve(vec!["active".into()], id, Mode::Video)
        .unwrap();
    for _ in 0..MAX_TASKS * 2 {
        state
            .reserve(vec!["free".into()], Uuid::new_v4(), Mode::Image)
            .unwrap();
        state.lock().unwrap().back_mut().unwrap().live = false;
    }
    let j = state.lock().unwrap();
    assert_eq!(j.len(), MAX_TASKS);
    assert_eq!(
        lookup(&j, "video", &id.to_string())
            .unwrap()
            .task()
            .unwrap()
            .status,
        "processing"
    );
    assert!(lookup(&j, "image", &id.to_string()).is_err());
    assert!(lookup(&j, "video", "../id").is_err());
}
#[test]
fn thread_origin_and_fixed_route_are_strict() {
    for (url, expected) in [
        ("https://muse.ai/thread/new", true),
        ("https://muse.ai/thread/abcd-1", true),
        ("https://muse.ai.evil.invalid/thread/new", false),
        ("https://user@muse.ai/thread/new", false),
        ("https://muse.ai:81/thread/new", false),
        ("http://muse.ai/thread/new", false),
        ("https://muse.ai/thread/%2Fetc", false),
        ("https://muse.ai/settings", false),
    ] {
        assert_eq!(
            studio::thread_url(&tauri::Url::parse(url).unwrap()),
            expected
        );
    }
}
#[test]
fn prompts_options_and_references_validate_independently() {
    assert!(
        request(Mode::Video, "猫", "16:9", Some(PNG))
            .unwrap()
            .contains("参考图")
    );
    assert!(request(Mode::Video, "猫", "1024x1024", None).is_err());
    assert!(request(Mode::Image, "\0", "1024x1024", None).is_err());
    assert!(media::validate_reference(&PNG.replace("image/png", "image/jpeg")).is_err());
    assert!(media::validate_reference("https://muse.ai/image.png").is_err());
    assert!(media::validate_reference("data:image/svg+xml;base64,PHN2Zz4=").is_err());
}
#[test]
fn previews_and_saves_use_the_validated_bytes_not_page_paths() {
    let media = media::Media::new(Mode::Image, png(), None).unwrap();
    assert_eq!(media.preview_url(Uuid::new_v4()), PNG);
    assert!(media::Media::new(Mode::Image, png(), Some(PNG)).is_err());
    assert!(media::Media::new(Mode::Video, png(), None).is_err());
    assert!(media::Media::new(Mode::Image, b"<html></html>".to_vec(), None).is_err());
    let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
    let a = media.save(&dir).unwrap();
    let b = media.save(&dir).unwrap();
    assert_ne!(a, b);
    assert!(a.ends_with(".png"));
    assert_eq!(std::fs::read(dir.join(a)).unwrap(), png());
    std::fs::remove_dir_all(dir).unwrap();
}
fn atom(name: &[u8; 4], bytes: &[u8]) -> Vec<u8> {
    let mut out = ((bytes.len() + 8) as u32).to_be_bytes().to_vec();
    out.extend_from_slice(name);
    out.extend_from_slice(bytes);
    out
}
#[test]
fn mp4_requires_video_handler_and_nonempty_media_data() {
    let movie = |kind: &[u8], payload: &[u8]| {
        let mut h = vec![0; 8];
        h.extend_from_slice(kind);
        let metadata = atom(b"moov", &atom(b"trak", &atom(b"mdia", &atom(b"hdlr", &h))));
        [
            atom(b"ftyp", b"isom\0\0\0\0"),
            metadata,
            atom(b"mdat", payload),
        ]
        .concat()
    };
    assert!(media::Media::new(Mode::Video, movie(b"soun", b"vide"), None).is_err());
    assert!(media::Media::new(Mode::Video, movie(b"vide", b""), None).is_err());
    let large =
        media::Media::new(Mode::Video, movie(b"vide", &vec![0; 2 * 1024 * 1024]), None).unwrap();
    let id = Uuid::new_v4();
    assert_eq!(
        large.preview_url(id),
        format!("http://studio-media.localhost/{id}")
    );
    assert!(media::Media::new(Mode::Video, vec![0; media::MAX_MEDIA + 1], None).is_err());
}

#[test]
fn only_recent_explicit_reauthentication_failure_from_probe_is_excluded_from_random_pool() {
    let now = 10_000_000;
    let trusted_source = "Muse /api/session（参考项目接口，非官方文档）";
    assert!(session_explicitly_invalid(
        "reauthRequired",
        Some(trusted_source),
        Some(now),
        now
    ));
    assert!(session_explicitly_invalid(
        "reauthRequired",
        Some(trusted_source),
        Some(now - 5 * 60_000),
        now
    ));
    assert!(!session_explicitly_invalid(
        "reauthRequired",
        Some(trusted_source),
        None,
        now
    ));
    assert!(!session_explicitly_invalid(
        "reauthRequired",
        Some(trusted_source),
        Some(now - 5 * 60_000 - 1),
        now
    ));
    assert!(!session_explicitly_invalid(
        "reauthRequired",
        Some(trusted_source),
        Some(now + 1),
        now
    ));
    assert!(!session_explicitly_invalid(
        "reauthRequired",
        None,
        Some(now),
        now
    ));
    assert!(!session_explicitly_invalid(
        "reauthRequired",
        Some("other-source"),
        Some(now),
        now
    ));
    assert!(!session_explicitly_invalid(
        "unknown",
        Some(trusted_source),
        Some(now),
        now
    ));
    assert!(!session_explicitly_invalid(
        "unavailable",
        Some(trusted_source),
        Some(now),
        now
    ));
}
