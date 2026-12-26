use super::*;
use base64::{Engine as _, engine::general_purpose::STANDARD};
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tm0YAAAAASUVORK5CYII=";
fn png() -> Vec<u8> {
    STANDARD.decode(PNG.split_once(',').unwrap().1).unwrap()
}

#[test]
fn fixed_target_cannot_be_replaced_with_another_account() {
    let first = Uuid::new_v4().to_string();
    let second = Uuid::new_v4().to_string();
    let owners = vec![first.clone(), second.clone()];
    assert_eq!(generation_candidates(owners.clone(), None).unwrap(), owners);
    let fixed = generation_candidates(owners.clone(), Some(&first)).unwrap();
    assert_eq!(fixed, vec![first.clone()]);
    assert_eq!(
        generation_candidates(owners, Some("missing"))
            .unwrap_err()
            .code,
        "creative_account_not_found"
    );
    let state = StudioState::default();
    assert_eq!(
        state
            .reserve(fixed.clone(), Uuid::new_v4(), Mode::Image)
            .unwrap(),
        first
    );
    assert_eq!(
        state
            .reserve(fixed, Uuid::new_v4(), Mode::Image)
            .unwrap_err()
            .code,
        "creative_busy"
    );
    assert_eq!(
        state
            .reserve(vec![second.clone()], Uuid::new_v4(), Mode::Image)
            .unwrap(),
        second
    );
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
fn thread_origin_accepts_underscores_in_thread_ids() {
    assert!(studio::thread_url(
        &tauri::Url::parse("https://muse.ai/thread/thread_a-1").unwrap()
    ));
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

    let video_opts = GenerateOptions {
        duration: Some(12),
        video_mode: Some("edit".into()),
        brief: Some(BriefOptions {
            camera: Some("慢速推轨".into()),
            ..BriefOptions::default()
        }),
        ..GenerateOptions::default()
    };
    let (built, _) = request_v2(
        Mode::Video,
        "将背景改为黄昏",
        "21:9",
        &[media::ReferenceInput {
            kind: "image".into(),
            data_url: PNG.into(),
            file_name: Some("ref.png".into()),
        }],
        &video_opts,
    )
    .unwrap();
    assert!(built.contains("时长约 12 秒"));
    assert!(built.contains("Edit @Video1, do not continue it."));
    assert!(built.contains("@Image1[图1]"));
    assert!(built.contains("镜头：慢速推轨"));
    assert!(
        request_v2(
            Mode::Video,
            "超长",
            "16:9",
            &[],
            &GenerateOptions {
                duration: Some(31),
                ..GenerateOptions::default()
            }
        )
        .is_err()
    );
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

#[test]
fn recovery_reserves_the_original_task_and_owner_only_once() {
    let state = Arc::new(StudioState::default());
    let id = Uuid::new_v4();
    let attempts: Vec<_> = (0..8)
        .map(|_| {
            let state = Arc::clone(&state);
            std::thread::spawn(move || state.reserve_recovery("original", id, Mode::Image))
        })
        .collect();
    let started = attempts
        .into_iter()
        .map(|attempt| attempt.join().unwrap().unwrap())
        .filter(|started| *started)
        .count();
    assert_eq!(started, 1);
    assert_eq!(state.lock().unwrap().len(), 1);
    let jobs = state.lock().unwrap();
    let entry = lookup(&jobs, "image", &id.to_string()).unwrap();
    assert_eq!(entry.owner, "original");
    assert!(entry.live);
    drop(jobs);
    assert_eq!(
        state
            .reserve_recovery("another", id, Mode::Image)
            .unwrap_err()
            .code,
        "creative_recovery_mismatch"
    );
    assert_eq!(
        state
            .reserve_recovery("original", id, Mode::Video)
            .unwrap_err()
            .code,
        "creative_recovery_mismatch"
    );
    assert_eq!(
        state
            .reserve_recovery("original", Uuid::new_v4(), Mode::Image)
            .unwrap_err()
            .code,
        "creative_busy"
    );
}

#[test]
fn recovery_keeps_completed_media_and_failed_close_leases() {
    let state = StudioState::default();
    let id = Uuid::new_v4();
    assert!(state.reserve_recovery("original", id, Mode::Image).unwrap());
    {
        let mut jobs = state.lock().unwrap();
        let entry = jobs.front_mut().unwrap();
        entry.result = Some(Err(close_error()));
    }
    assert_eq!(
        state
            .reserve_recovery("original", id, Mode::Image)
            .unwrap_err()
            .code,
        "creative_close_failed"
    );
    {
        let mut jobs = state.lock().unwrap();
        let entry = jobs.front_mut().unwrap();
        entry.live = false;
        entry.result = Some(Ok(Arc::new(
            media::Media::new(Mode::Image, png(), None).unwrap(),
        )));
    }
    assert!(!state.reserve_recovery("original", id, Mode::Image).unwrap());
    let jobs = state.lock().unwrap();
    assert_eq!(
        lookup(&jobs, "image", &id.to_string())
            .unwrap()
            .task()
            .unwrap()
            .status,
        "completed"
    );
}

#[test]
fn thread_id_validation_is_shared_and_rejects_route_fragments() {
    for id in ["thread_a-1", "_id", "-id", "a", &"a".repeat(128)] {
        assert!(studio::valid_thread_id(id));
    }
    for id in [
        "",
        "new",
        "NEW",
        "a/b",
        "a%2Fb",
        "a?b",
        "a#b",
        "a b",
        "线程",
        &"a".repeat(129),
    ] {
        assert!(!studio::valid_thread_id(id), "{id}");
    }
}

#[test]
fn recovery_shares_the_generation_cap_and_never_evicts_live_leases() {
    let state = StudioState::default();
    let first = Uuid::new_v4();
    state
        .reserve(vec!["generating".into()], first, Mode::Video)
        .unwrap();
    let second = Uuid::new_v4();
    assert!(
        state
            .reserve_recovery("recovering", second, Mode::Image)
            .unwrap()
    );
    assert_eq!(
        state
            .reserve_recovery("free", Uuid::new_v4(), Mode::Image)
            .unwrap_err()
            .code,
        "creative_busy"
    );
    assert!(
        !state
            .reserve_recovery("recovering", second, Mode::Image)
            .unwrap()
    );
    assert_eq!(state.lock().unwrap().len(), MAX_ACTIVE);
    assert!(state.lock().unwrap().iter().all(|entry| entry.live));
}
