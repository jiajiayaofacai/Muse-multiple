//! Serial background probe for every account: hidden views, no UI, redacted report.
use super::{
    Action, AppError,
    model::{ApiDiagnostic, LoadState, Runtime, Tab},
    probe,
    registry::{self, BrowserState, Registry},
    views,
};
use serde::Serialize;
use std::{
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

pub(crate) const FLAG: &str = "--probe-all";
pub(crate) const SINGLE_FLAG: &str = "--probe-account";
pub(crate) const SWITCH_FLAG: &str = "--verify-switch";
pub(crate) const CREATIVE_FLAG: &str = "--verify-creative";
pub(crate) const RECOVER_FLAG: &str = "--verify-recover";
pub(crate) const LOAD_WAIT_FLAG: &str = "--load-wait-secs";
pub(crate) const REPORT_FILE: &str = "background-probe-report.json";
pub(crate) const LIVE_REPORT_FILE: &str = "live-verify-report.json";
pub(super) const PURPOSE: &str = "background-probe";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProbeTarget {
    All,
    Single(usize),
    Switch(usize, usize),
    Creative {
        mode: String,
        index: usize,
        multi_ref: bool,
        cool_skip: Option<usize>,
    },
    Recover {
        mode: String,
        task_id: String,
    },
}

const HOME: &str = "https://muse.ai/";
const SHELL_ROUTE: &str = "https://muse.ai/thread/new";
const MUSE_ORIGIN: &str = "https://muse.ai";
const TAB_LIMIT: usize = 100;
const DEFAULT_LOAD_WAIT_SECS: u64 = 60;
const MIN_LOAD_WAIT_SECS: u64 = 15;
const MAX_LOAD_WAIT_SECS: u64 = 120;
const SETTLE: Duration = Duration::from_secs(5);
const RETRY_WAIT: Duration = Duration::from_secs(4);
const PROFILE_ATTEMPTS: u32 = 3;
const QUOTA_ATTEMPTS: u32 = 3;
const SESSION_WAIT: Duration = Duration::from_secs(20);
const PROFILE_WAIT: Duration = Duration::from_secs(35);
const SAVE_WAIT: Duration = Duration::from_secs(10);
const QUOTA_WAIT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(200);

/// One account of a background run. Only the position and probe outcomes are ever published.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountReport {
    pub index: usize,
    pub session: &'static str,
    pub workspace: &'static str,
    pub vm: &'static str,
    pub profile: &'static str,
    pub quota: &'static str,
    pub quota_remaining_percent: Option<u8>,
    pub plan_label: Option<String>,
    pub weekly_reset: Option<String>,
    pub extra_label: Option<String>,
    pub page_health: Option<&'static str>,
    pub video_cooldown: Option<String>,
    pub session_message: Option<&'static str>,
    pub profile_message: Option<&'static str>,
    pub quota_message: Option<String>,
    pub api_paths: Vec<String>,
    pub json_keys: Vec<String>,
    pub identity_hook: bool,
    pub ok: bool,
    pub failure: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub total: usize,
    pub succeeded: usize,
    pub accounts: Vec<AccountReport>,
}

pub(crate) fn parse_mode<I, S>(args: I) -> Result<Option<ProbeTarget>, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args.into_iter().map(|s| s.as_ref().to_owned()).collect();
    let usage = "用法：--probe-all | --probe-account <N> | --verify-switch <A> <B> | --probe-switch <A>,<B> | --verify-creative <image|video> <N> | --verify-recover <image|video> <UUID> [--load-wait-secs 15..=120]";
    if items.iter().any(|arg| arg == FLAG) {
        return Ok(Some(ProbeTarget::All));
    }
    if let Some(pos) = items.iter().position(|arg| arg == SINGLE_FLAG) {
        let Some(raw) = items.get(pos + 1) else {
            return Err(format!("{SINGLE_FLAG} 缺少账号序号。\n{usage}"));
        };
        let Ok(index) = raw.parse::<usize>() else {
            return Err(format!("{SINGLE_FLAG} 账号序号无效。\n{usage}"));
        };
        if index < 1 {
            return Err(format!("{SINGLE_FLAG} 账号序号必须 >= 1。\n{usage}"));
        }
        return Ok(Some(ProbeTarget::Single(index)));
    }
    if let Some(pos) = items.iter().position(|arg| arg == "--probe-switch") {
        let Some(first) = items.get(pos + 1) else {
            return Err(format!(
                "--probe-switch 缺少账号序号（示例：--probe-switch 2,6）。\n{usage}"
            ));
        };
        let (idx_a, idx_b) = if let Some((a, b)) = first.split_once(',') {
            let (Ok(a), Ok(b)) = (a.trim().parse::<usize>(), b.trim().parse::<usize>()) else {
                return Err(format!(
                    "--probe-switch 参数无效（示例：--probe-switch 2,6）。\n{usage}"
                ));
            };
            (a, b)
        } else {
            let Some(second) = items.get(pos + 2) else {
                return Err(format!(
                    "--probe-switch 需要两个不同账号序号（示例：--probe-switch 2,6）。\n{usage}"
                ));
            };
            let (Ok(a), Ok(b)) = (first.parse::<usize>(), second.parse::<usize>()) else {
                return Err(format!(
                    "--probe-switch 参数无效（示例：--probe-switch 2,6）。\n{usage}"
                ));
            };
            (a, b)
        };
        if idx_a < 1 || idx_b < 1 || idx_a == idx_b {
            return Err(format!(
                "--probe-switch 需要两个不同的正整数账号序号。\n{usage}"
            ));
        }
        return Ok(Some(ProbeTarget::Switch(idx_a, idx_b)));
    }
    if let Some(pos) = items.iter().position(|arg| arg == SWITCH_FLAG) {
        let (Some(a), Some(b)) = (items.get(pos + 1), items.get(pos + 2)) else {
            return Err(format!("{SWITCH_FLAG} 需要两个不同账号序号。\n{usage}"));
        };
        let (Ok(idx_a), Ok(idx_b)) = (a.parse::<usize>(), b.parse::<usize>()) else {
            return Err(format!("{SWITCH_FLAG} 参数无效。\n{usage}"));
        };
        if idx_a < 1 || idx_b < 1 || idx_a == idx_b {
            return Err(format!(
                "{SWITCH_FLAG} 需要两个不同的正整数账号序号。\n{usage}"
            ));
        }
        return Ok(Some(ProbeTarget::Switch(idx_a, idx_b)));
    }
    if let Some(pos) = items.iter().position(|arg| arg == CREATIVE_FLAG) {
        let (Some(mode), Some(raw_idx)) = (items.get(pos + 1), items.get(pos + 2)) else {
            return Err(format!("{CREATIVE_FLAG} 参数不完整。\n{usage}"));
        };
        if !matches!(mode.as_str(), "image" | "video") {
            return Err(format!(
                "{CREATIVE_FLAG} 模式仅支持 image 或 video。\n{usage}"
            ));
        }
        let Ok(index) = raw_idx.parse::<usize>() else {
            return Err(format!("{CREATIVE_FLAG} 账号序号无效。\n{usage}"));
        };
        if index < 1 {
            return Err(format!("{CREATIVE_FLAG} 账号序号必须 >= 1。\n{usage}"));
        }
        let multi_ref = items.iter().any(|arg| arg == "--multi-ref");
        let cool_skip = items
            .iter()
            .position(|arg| arg == "--cool-skip")
            .and_then(|p| items.get(p + 1))
            .and_then(|s| s.parse::<usize>().ok())
            .filter(|&n| n >= 1);
        return Ok(Some(ProbeTarget::Creative {
            mode: mode.clone(),
            index,
            multi_ref,
            cool_skip,
        }));
    }
    if let Some(pos) = items.iter().position(|arg| arg == RECOVER_FLAG) {
        let (Some(mode), Some(task_id)) = (items.get(pos + 1), items.get(pos + 2)) else {
            return Err(format!("{RECOVER_FLAG} 参数不完整。\n{usage}"));
        };
        if !matches!(mode.as_str(), "image" | "video") || uuid::Uuid::try_parse(task_id).is_err() {
            return Err(format!("{RECOVER_FLAG} 参数无效。\n{usage}"));
        }
        return Ok(Some(ProbeTarget::Recover {
            mode: mode.clone(),
            task_id: task_id.clone(),
        }));
    }
    if let Some(unknown) = items
        .iter()
        .find(|arg| arg.starts_with("--probe-") || arg.starts_with("--verify-"))
    {
        return Err(format!("未知探测参数：{unknown}\n{usage}"));
    }
    Ok(None)
}

pub(crate) fn parse_load_wait<I, S>(args: I) -> Result<Duration, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args.into_iter().map(|s| s.as_ref().to_owned()).collect();
    let Some(pos) = items.iter().position(|arg| arg == LOAD_WAIT_FLAG) else {
        return Ok(Duration::from_secs(DEFAULT_LOAD_WAIT_SECS));
    };
    let Some(raw) = items.get(pos + 1) else {
        return Err(format!(
            "{LOAD_WAIT_FLAG} 缺少秒数参数（允许范围 {MIN_LOAD_WAIT_SECS}..={MAX_LOAD_WAIT_SECS}）。"
        ));
    };
    let secs = raw.parse::<u64>().map_err(|_| {
        format!(
            "{LOAD_WAIT_FLAG} 参数无效（允许范围 {MIN_LOAD_WAIT_SECS}..={MAX_LOAD_WAIT_SECS} 的整数秒）。"
        )
    })?;
    if !(MIN_LOAD_WAIT_SECS..=MAX_LOAD_WAIT_SECS).contains(&secs) {
        return Err(format!(
            "{LOAD_WAIT_FLAG} 超出允许范围（{MIN_LOAD_WAIT_SECS}..={MAX_LOAD_WAIT_SECS} 秒）。"
        ));
    }
    Ok(Duration::from_secs(secs))
}

#[allow(dead_code)]
pub(crate) fn requested<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    matches!(parse_mode(args), Ok(Some(_)))
}

/// Only a confirmed logout stops the remaining reads; every other session outcome is independent.
pub(super) fn continue_after_session(session: &str) -> bool {
    session != "reauthRequired"
}

pub(super) fn known_quota(state: &str) -> bool {
    matches!(state, "available" | "unlimited" | "depleted")
}

pub(super) fn failure_code(session: &str, profile: &str, quota: &str) -> Option<&'static str> {
    if session != "confirmed" {
        Some("session_not_confirmed")
    } else if profile != "available" {
        Some("profile_unavailable")
    } else if !known_quota(quota) {
        Some("quota_unknown")
    } else {
        None
    }
}

pub(super) fn entry(index: usize, runtime: &Runtime, step: Option<&'static str>) -> AccountReport {
    let quota = runtime.quota.as_ref();
    let state = quota.map_or("unknown", |quota| quota.state);
    let failure =
        step.or_else(|| failure_code(runtime.session_status, runtime.profile_status, state));
    AccountReport {
        index,
        session: runtime.session_status,
        workspace: runtime.workspace_status,
        vm: runtime.vm_state,
        profile: runtime.profile_status,
        quota: state,
        quota_remaining_percent: quota.and_then(|quota| quota.remaining_percent),
        plan_label: quota.and_then(|quota| quota.plan_label.clone()),
        weekly_reset: quota.and_then(|quota| quota.weekly_reset.clone()),
        extra_label: quota.and_then(|quota| quota.extra_label.clone()),
        page_health: runtime.page_health,
        video_cooldown: runtime
            .video_cooldown
            .as_ref()
            .filter(|vc| vc.active)
            .map(|vc| vc.kind.clone()),
        // Fixed product sentences only; they explain an outcome without carrying any page or account content.
        session_message: runtime.probe_message,
        profile_message: runtime.profile_message,
        quota_message: quota.and_then(|quota| quota.safe_message.clone()),
        api_paths: Vec::new(),
        json_keys: Vec::new(),
        identity_hook: false,
        ok: failure.is_none(),
        failure,
    }
}

impl Report {
    pub(super) fn from_entries(accounts: Vec<AccountReport>) -> Self {
        let succeeded = accounts.iter().filter(|entry| entry.ok).count();
        Self {
            total: accounts.len(),
            succeeded,
            accounts,
        }
    }

    pub(crate) fn exit_code(&self) -> i32 {
        if self.total > 0 && self.succeeded == self.total {
            0
        } else {
            1
        }
    }
}

/// Probe all accounts (or one 1-based account index for rotating real-account checks), hidden and redacted.
pub(crate) fn run(app: &AppHandle, target: ProbeTarget, load_wait: Duration) -> Report {
    let accounts = account_ids(app);
    let entries = match target {
        ProbeTarget::All => accounts
            .iter()
            .enumerate()
            .map(|(position, account)| probe_account(app, account, position + 1, load_wait))
            .collect(),
        ProbeTarget::Single(index) => {
            match index.checked_sub(1).and_then(|pos| accounts.get(pos)) {
                Some(account) => vec![probe_account(app, account, index, load_wait)],
                None => Vec::new(),
            }
        }
        _ => Vec::new(),
    };
    Report::from_entries(entries)
}

fn account_ids(app: &AppHandle) -> Vec<String> {
    registry::lock(app)
        .map(|registry| {
            registry
                .snapshot
                .accounts
                .iter()
                .map(|account| account.id.clone())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

fn write_live_report<T: Serialize>(app: &AppHandle, value: &T) {
    let root = app.state::<BrowserState>().root.clone();
    if let Ok(json) = serde_json::to_string_pretty(value) {
        let _ = std::fs::write(root.join(LIVE_REPORT_FILE), json);
    }
}

fn profile_hash(app: &AppHandle, account_id: &str) -> Option<Vec<u8>> {
    let rt = runtime(app, account_id);
    let profile = rt.muse_profile.as_ref()?;
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    if let Some(name) = &profile.display_name {
        ctx.update(name.as_bytes());
    }
    ctx.update(&[0]);
    if let Some(avatar) = &profile.avatar_data_url {
        ctx.update(avatar.as_bytes());
    }
    Some(ctx.finish().as_ref().to_vec())
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1_u32, 0_u32);
    for &byte in data {
        a = (a + u32::from(byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

fn png_chunk(chunk_type: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    let mut crc_input = Vec::with_capacity(4 + data.len());
    crc_input.extend_from_slice(chunk_type);
    crc_input.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_input).to_be_bytes());
    out
}

/// Zero-dependency 32x32 solid RGBA PNG encoded as a data URL for synthetic multi-ref tests.
pub(super) fn solid_png_data_url(r: u8, g: u8, b: u8) -> String {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let (w, h) = (32_u32, 32_u32);
    let mut row = Vec::with_capacity(w as usize * 4 + 1);
    row.push(0);
    for _ in 0..w {
        row.extend_from_slice(&[r, g, b, 255]);
    }
    let mut raw = Vec::with_capacity(row.len() * h as usize);
    for _ in 0..h {
        raw.extend_from_slice(&row);
    }
    // Single uncompressed DEFLATE block (BTYPE=00, BFINAL=1) inside zlib wrapper.
    let len = raw.len() as u16;
    let mut zlib = Vec::with_capacity(raw.len() + 11);
    zlib.extend_from_slice(&[0x78, 0x01, 0x01]);
    zlib.extend_from_slice(&len.to_le_bytes());
    zlib.extend_from_slice(&(!len).to_le_bytes());
    zlib.extend_from_slice(&raw);
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);

    let mut png = Vec::new();
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
    png.extend_from_slice(&png_chunk(b"IHDR", &ihdr));
    png.extend_from_slice(&png_chunk(b"IDAT", &zlib));
    png.extend_from_slice(&png_chunk(b"IEND", &[]));
    format!("data:image/png;base64,{}", STANDARD.encode(png))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SwitchReport {
    kind: &'static str,
    index_a: usize,
    index_b: usize,
    step_a1: AccountReport,
    step_b: AccountReport,
    step_a2: AccountReport,
    distinct_profile_hash: Option<bool>,
    ok: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreativeLiveReport {
    kind: &'static str,
    mode: String,
    requested_index: usize,
    actual_index: Option<usize>,
    multi_ref: bool,
    cool_skip_index: Option<usize>,
    cool_skip_cleared: Option<bool>,
    task_id: Option<String>,
    status: String,
    stage: String,
    thread_captured: bool,
    media_bytes: Option<usize>,
    elapsed_ms: u64,
    error_code: Option<String>,
    safe_message: Option<String>,
    diag: Option<String>,
    ok: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecoverLiveReport {
    kind: &'static str,
    mode: String,
    task_id: String,
    status: String,
    stage: String,
    media_bytes: Option<usize>,
    elapsed_ms: u64,
    error_code: Option<String>,
    safe_message: Option<String>,
    diag: Option<String>,
    ok: bool,
}

fn run_switch_verify(app: &AppHandle, idx_a: usize, idx_b: usize, load_wait: Duration) -> i32 {
    let ids = account_ids(app);
    let (Some(id_a), Some(id_b)) = (
        idx_a.checked_sub(1).and_then(|i| ids.get(i)).cloned(),
        idx_b.checked_sub(1).and_then(|i| ids.get(i)).cloned(),
    ) else {
        eprintln!("switch indices out of range");
        return 1;
    };
    let step_a1 = probe_account(app, &id_a, idx_a, load_wait);
    let hash_a1 = profile_hash(app, &id_a);
    let step_b = probe_account(app, &id_b, idx_b, load_wait);
    let hash_b = profile_hash(app, &id_b);
    let step_a2 = probe_account(app, &id_a, idx_a, load_wait);
    let distinct = match (hash_a1, hash_b) {
        (Some(ha), Some(hb)) => Some(ha != hb),
        _ => None,
    };
    let ok = step_a1.session == "confirmed"
        && step_b.session == "confirmed"
        && step_a2.session == "confirmed"
        && distinct != Some(false);
    let report = SwitchReport {
        kind: "switch",
        index_a: idx_a,
        index_b: idx_b,
        step_a1,
        step_b,
        step_a2,
        distinct_profile_hash: distinct,
        ok,
    };
    write_live_report(app, &report);
    eprintln!(
        "switch #{}->#{}->#{} distinct={:?} ok={ok}",
        idx_a, idx_b, idx_a, distinct
    );
    if ok { 0 } else { 1 }
}

fn run_creative_verify(
    app: &AppHandle,
    mode: String,
    index: usize,
    multi_ref: bool,
    cool_skip: Option<usize>,
) -> i32 {
    let start = Instant::now();
    let ids = account_ids(app);
    let Some(target_id) = index.checked_sub(1).and_then(|i| ids.get(i)).cloned() else {
        eprintln!("creative account index out of range");
        return 1;
    };
    let cool_id = cool_skip.and_then(|ci| ci.checked_sub(1).and_then(|i| ids.get(i)).cloned());
    if let Some(ref cid) = cool_id {
        super::record_video_cooldown(app, cid, "weekly", "synthetic-cool-skip-test", None);
    }

    let references = if multi_ref {
        vec![
            (
                "image".to_owned(),
                solid_png_data_url(30, 120, 240),
                Some("ref1.png".to_owned()),
            ),
            (
                "image".to_owned(),
                solid_png_data_url(230, 70, 60),
                Some("ref2.png".to_owned()),
            ),
        ]
    } else {
        Vec::new()
    };
    let (prompt, option, duration) = if mode == "image" {
        if multi_ref {
            (
                "Combine the blue tone from @Image1 and the red tone from @Image2 into a minimal geometric glass cube on a white studio background.".to_owned(),
                "1:1".to_owned(),
                None,
            )
        } else {
            (
                "A minimal frosted glass sphere resting on pale stone in soft morning sunlight, clean studio background.".to_owned(),
                "1:1".to_owned(),
                None,
            )
        }
    } else {
        (
            "Slow smooth camera push-in toward a minimal ceramic vase with a single green leaf on a sunlit wooden table.".to_owned(),
            "16:9".to_owned(),
            Some(6),
        )
    };

    let (target_arg, strategy_arg, failover_arg) = if cool_id.is_some() {
        (None, Some("videoReady".to_owned()), Some(true))
    } else {
        (Some(target_id), Some("fixed".to_owned()), Some(false))
    };

    let launched = crate::creative::run_live_generate(
        app.clone(),
        &mode,
        prompt,
        option,
        target_arg,
        references,
        strategy_arg,
        failover_arg,
        duration,
    );

    let mut report = CreativeLiveReport {
        kind: "creative",
        mode: mode.clone(),
        requested_index: index,
        actual_index: None,
        multi_ref,
        cool_skip_index: cool_skip,
        cool_skip_cleared: None,
        task_id: None,
        status: "failed".to_owned(),
        stage: "preparing".to_owned(),
        thread_captured: false,
        media_bytes: None,
        elapsed_ms: 0,
        error_code: None,
        safe_message: None,
        diag: None,
        ok: false,
    };

    match launched {
        Ok(initial) => {
            report.task_id = Some(initial.id.to_string());
            report.actual_index = initial
                .account_id
                .as_deref()
                .and_then(|aid| ids.iter().position(|x| x == aid))
                .map(|p| p + 1);
            let limit = if mode == "video" {
                Duration::from_secs(330)
            } else {
                Duration::from_secs(180)
            };
            let deadline = Instant::now() + limit;
            loop {
                match crate::creative::poll_live_task(app, &mode, initial.id) {
                    Ok(snap) => {
                        report.status = snap.status.to_owned();
                        report.stage = snap.stage.to_owned();
                        if snap.status == "completed" {
                            report.media_bytes =
                                crate::creative::task_media_bytes(app, &mode, initial.id);
                            report.ok = report.media_bytes.is_some_and(|b| b > 0)
                                && cool_skip.is_none_or(|cs| report.actual_index != Some(cs));
                            break;
                        }
                        if snap.status == "failed" {
                            report.error_code = snap.error_code;
                            report.safe_message = snap.safe_message;
                            break;
                        }
                    }
                    Err(err) => {
                        report.status = "failed".to_owned();
                        report.error_code = Some(err.code.to_owned());
                        report.safe_message = Some(err.safe_message);
                        break;
                    }
                }
                if Instant::now() >= deadline {
                    report.diag = crate::creative::live_view_diag(app, initial.id);
                    crate::creative::cancel_live_task(app, &mode, initial.id);
                    report.status = "timeout".to_owned();
                    report.error_code = Some("live_verify_timeout".to_owned());
                    break;
                }
                thread::sleep(Duration::from_secs(2));
            }
            report.thread_captured =
                super::product_store::creative_task_record(app, &initial.id.to_string())
                    .ok()
                    .and_then(|rec| rec.thread_id)
                    .is_some_and(|tid| !tid.trim().is_empty());
        }
        Err(err) => {
            report.error_code = Some(err.code.to_owned());
            report.safe_message = Some(err.safe_message);
        }
    }

    if let Some(ref cid) = cool_id {
        let _ = super::dispatch(
            app,
            Action::ClearVideoCooldown {
                account_id: cid.clone(),
            },
        );
        report.cool_skip_cleared = Some(!super::is_video_cooling(app, cid));
    }
    report.elapsed_ms = start.elapsed().as_millis() as u64;
    write_live_report(app, &report);
    eprintln!(
        "creative mode={} req=#{} actual={:?} status={} stage={} bytes={:?} thread={} ok={}",
        report.mode,
        report.requested_index,
        report.actual_index,
        report.status,
        report.stage,
        report.media_bytes,
        report.thread_captured,
        report.ok
    );
    if report.ok { 0 } else { 1 }
}

fn run_recover_verify(app: &AppHandle, mode: String, task_id: String) -> i32 {
    let start = Instant::now();
    let Ok(uuid) = uuid::Uuid::try_parse(&task_id) else {
        return 1;
    };
    let mut report = RecoverLiveReport {
        kind: "recover",
        mode: mode.clone(),
        task_id: task_id.clone(),
        status: "failed".to_owned(),
        stage: "preparing".to_owned(),
        media_bytes: None,
        elapsed_ms: 0,
        error_code: None,
        safe_message: None,
        diag: None,
        ok: false,
    };
    match crate::creative::run_live_recover(app.clone(), &mode, uuid) {
        Ok(initial) => {
            report.status = initial.status.to_owned();
            report.stage = initial.stage.to_owned();
            let deadline = Instant::now() + Duration::from_secs(60);
            loop {
                match crate::creative::poll_live_task(app, &mode, uuid) {
                    Ok(snap) => {
                        report.status = snap.status.to_owned();
                        report.stage = snap.stage.to_owned();
                        if snap.status == "completed" {
                            report.media_bytes =
                                crate::creative::task_media_bytes(app, &mode, uuid);
                            report.ok = report.media_bytes.is_some_and(|b| b > 0);
                            break;
                        }
                        if snap.status == "failed" {
                            report.error_code = snap.error_code;
                            report.safe_message = snap.safe_message;
                            break;
                        }
                    }
                    Err(err) => {
                        report.status = "failed".to_owned();
                        report.error_code = Some(err.code.to_owned());
                        report.safe_message = Some(err.safe_message);
                        break;
                    }
                }
                if Instant::now() >= deadline {
                    report.diag = crate::creative::live_view_diag(app, uuid);
                    crate::creative::cancel_live_task(app, &mode, uuid);
                    report.status = "timeout".to_owned();
                    report.error_code = Some("live_recover_timeout".to_owned());
                    break;
                }
                thread::sleep(Duration::from_secs(2));
            }
        }
        Err(err) => {
            report.error_code = Some(err.code.to_owned());
            report.safe_message = Some(err.safe_message);
        }
    }
    report.elapsed_ms = start.elapsed().as_millis() as u64;
    write_live_report(app, &report);
    eprintln!(
        "recover mode={} status={} stage={} bytes={:?} ok={}",
        report.mode, report.status, report.stage, report.media_bytes, report.ok
    );
    if report.ok { 0 } else { 1 }
}

pub(crate) fn run_cli(app: &AppHandle, target: ProbeTarget, load_wait: Duration) -> i32 {
    match target {
        ProbeTarget::All | ProbeTarget::Single(_) => {
            let report = run(app, target, load_wait);
            let _ = write(app, &report);
            eprintln!("{}", summary(&report));
            report.exit_code()
        }
        ProbeTarget::Switch(a, b) => run_switch_verify(app, a, b, load_wait),
        ProbeTarget::Creative {
            mode,
            index,
            multi_ref,
            cool_skip,
        } => run_creative_verify(app, mode, index, multi_ref, cool_skip),
        ProbeTarget::Recover { mode, task_id } => run_recover_verify(app, mode, task_id),
    }
}

pub(crate) fn write(app: &AppHandle, report: &Report) -> Result<(), AppError> {
    let root = app.state::<BrowserState>().root.clone();
    let json = serde_json::to_string_pretty(report)
        .map_err(|_| AppError::new("report_serialize_failed", "后台探测报告无法序列化"))?;
    std::fs::write(root.join(REPORT_FILE), json).map_err(|_| AppError::storage())
}

pub(crate) fn summary(report: &Report) -> String {
    report
        .accounts
        .iter()
        .map(|account| {
            format!(
                "#{} session={} workspace={} vm={} profile={} quota={} remaining={} ok={} failure={}",
                account.index,
                account.session,
                account.workspace,
                account.vm,
                account.profile,
                account.quota,
                account
                    .quota_remaining_percent
                    .map_or_else(|| "-".to_owned(), |value| value.to_string()),
                account.ok,
                account.failure.unwrap_or("-"),
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Every probe view is already closed; give the native teardown a moment, then end with the real outcome.
#[allow(dead_code)]
pub(crate) fn finish(report: &Report) -> ! {
    thread::sleep(Duration::from_secs(2));
    std::process::exit(report.exit_code())
}

fn probe_account(
    app: &AppHandle,
    account: &str,
    index: usize,
    load_wait: Duration,
) -> AccountReport {
    let tab = match open_probe_view(app, account) {
        Ok(tab) => tab,
        Err(_) => return entry(index, &runtime(app, account), Some("view_open_failed")),
    };
    if let Ok(mut slot) = app.state::<BrowserState>().api_diagnostic.lock() {
        *slot = ApiDiagnostic::default();
    }
    let mut step = wait_for_page(app, &tab, load_wait).err();
    if step.is_none() {
        // The single-page app keeps hydrating after the load event; the page script waits for its own controls.
        thread::sleep(SETTLE);
        run_probe(
            app,
            account,
            session_action(account, &tab),
            SESSION_WAIT,
            Registry::session_probing,
        );
        if continue_after_session(runtime(app, account).session_status) {
            read_identity_and_quota(app, account, &tab);
            // A landing page never renders the account area; the app route does, so retry there once.
            let state = runtime(app, account);
            let quota_known = state
                .quota
                .as_ref()
                .is_some_and(|quota| known_quota(quota.state));
            if (state.profile_status != "available" || !quota_known)
                && open_shell_route(app, account, &tab, load_wait)
            {
                thread::sleep(SETTLE);
                read_identity_and_quota(app, account, &tab);
            }
        }
    }
    let diagnostic = collect_diagnostic(app, account, &tab);
    settle_profile_write(app, account);
    if views::close(app, account, &tab).is_err() {
        step = step.or(Some("view_close_failed"));
    }
    let mut report = entry(index, &runtime(app, account), step);
    report.api_paths = diagnostic.paths;

    fn read_identity_and_quota(app: &AppHandle, account: &str, tab: &str) {
        retry_probe(
            app,
            account,
            || profile_action(account, tab),
            PROFILE_WAIT,
            Registry::profile_probing,
            |runtime| runtime.profile_status == "available",
            PROFILE_ATTEMPTS,
        );
        settle_profile_write(app, account);
        retry_probe(
            app,
            account,
            || quota_action(account, tab),
            QUOTA_WAIT,
            Registry::quota_probing,
            |runtime| {
                runtime
                    .quota
                    .as_ref()
                    .is_some_and(|quota| known_quota(quota.state))
            },
            QUOTA_ATTEMPTS,
        );
    }

    fn open_shell_route(app: &AppHandle, account: &str, tab: &str, load_wait: Duration) -> bool {
        let (Ok(view), Ok(url)) = (views::get(app, account, tab), views::url(SHELL_ROUTE)) else {
            return false;
        };
        view.navigate(url).is_ok() && wait_for_page(app, tab, load_wait).is_ok()
    }
    report.json_keys = diagnostic.keys;
    report.identity_hook = diagnostic.hook;
    report
}

/// A page that has not finished rendering answers nothing; retry with a pause before giving up.
fn retry_probe(
    app: &AppHandle,
    account: &str,
    action: impl Fn() -> Action,
    limit: Duration,
    pending: fn(&Registry, &str) -> bool,
    acceptable: impl Fn(&Runtime) -> bool,
    attempts: u32,
) {
    for attempt in 0..attempts {
        run_probe(app, account, action(), limit, pending);
        if acceptable(&runtime(app, account)) {
            return;
        }
        if attempt + 1 < attempts {
            thread::sleep(RETRY_WAIT);
        }
    }
}

/// Ask the page which same-origin API paths it used and the key names of their answers; names only.
fn collect_diagnostic(app: &AppHandle, account: &str, tab: &str) -> ApiDiagnostic {
    if probe::diagnose(app, account, tab).is_err() {
        return ApiDiagnostic::default();
    }
    let state = app.state::<BrowserState>();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let current = state
            .api_diagnostic
            .lock()
            .map(|slot| slot.clone())
            .unwrap_or_default();
        if current.hook
            || !current.paths.is_empty()
            || !current.keys.is_empty()
            || Instant::now() >= deadline
        {
            return current;
        }
        thread::sleep(POLL);
    }
}

fn session_action(account: &str, tab: &str) -> Action {
    Action::CheckAccountSession {
        account_id: account.to_owned(),
        tab_id: tab.to_owned(),
    }
}

fn profile_action(account: &str, tab: &str) -> Action {
    Action::DetectAccountProfile {
        account_id: account.to_owned(),
        tab_id: tab.to_owned(),
    }
}

fn quota_action(account: &str, tab: &str) -> Action {
    Action::RefreshQuota {
        account_id: account.to_owned(),
        tab_id: tab.to_owned(),
    }
}

/// A rejected command keeps the recorded status; the remaining probes stay independent.
fn run_probe(
    app: &AppHandle,
    account: &str,
    action: Action,
    limit: Duration,
    pending: fn(&Registry, &str) -> bool,
) {
    wait_for_writer(app, limit);
    let _ = super::dispatch(app, action);
    wait_until(app, limit, |registry| !pending(registry, account));
}

/// A profile write runs off the WebView thread and still needs its tab; wait for the entry and the writer lock.
fn settle_profile_write(app: &AppHandle, account: &str) {
    wait_until(app, SAVE_WAIT, |registry| {
        !registry.agent_profile_pending(account)
    });
    wait_for_writer(app, SAVE_WAIT);
}

/// Dispatching while a background write holds the workspace lock would only report "busy".
fn wait_for_writer(app: &AppHandle, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        let free = app.state::<BrowserState>().operation.try_lock().is_ok();
        if free {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(POLL);
    }
}

fn open_probe_view(app: &AppHandle, account: &str) -> Result<String, AppError> {
    let id = uuid::Uuid::new_v4().to_string();
    let url = views::url(HOME)?;
    {
        let mut registry = registry::lock(app)?;
        registry.account(account)?;
        if registry.snapshot.tabs.len() >= TAB_LIMIT {
            return Err(AppError::new("tab_limit", "后台探测标签已达上限"));
        }
        // Registered before native creation so synchronous and late callbacks can validate ownership.
        registry.snapshot.tabs.push(Tab {
            id: id.clone(),
            account_id: account.to_owned(),
            opener_tab_id: None,
            purpose: PURPOSE,
            group_id: None,
            title: String::new(),
            display_url: views::display_url(&url),
            load_state: LoadState::Loading,
            load_started_at: Some(registry::now()),
            load_stage: Some("page"),
            load_error_code: None,
            can_go_back: false,
            can_go_forward: false,
        });
    }
    // Never selected and never opened: the probe view stays out of the workspace's active account.
    if let Err(error) = views::build_background(app, account, &id, url) {
        views::discard(app, account, &id);
        return Err(error);
    }
    Ok(id)
}

fn wait_for_page(app: &AppHandle, tab: &str, load_wait: Duration) -> Result<(), &'static str> {
    let deadline = Instant::now() + load_wait;
    loop {
        let state = registry::lock(app).ok().and_then(|registry| {
            registry
                .snapshot
                .tabs
                .iter()
                .find(|entry| entry.id == tab)
                .map(|entry| {
                    (
                        matches!(entry.load_state, LoadState::Ready),
                        matches!(entry.load_state, LoadState::Error),
                        entry.display_url.clone(),
                    )
                })
        });
        match state {
            Some((true, _, url)) if url == MUSE_ORIGIN => return Ok(()),
            Some((true, _, _)) => return Err("page_not_muse"),
            Some((false, true, _)) => return Err("navigation_error"),
            _ => {}
        }
        if Instant::now() >= deadline {
            return Err("slow_load_timeout");
        }
        thread::sleep(POLL);
    }
}

fn wait_until(app: &AppHandle, limit: Duration, done: impl Fn(&Registry) -> bool) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        if registry::lock(app).is_ok_and(|registry| done(&registry)) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(POLL);
    }
}

fn runtime(app: &AppHandle, account: &str) -> Runtime {
    registry::lock(app)
        .ok()
        .and_then(|registry| {
            registry
                .snapshot
                .runtimes
                .iter()
                .find(|runtime| runtime.account_id == account)
                .cloned()
        })
        .unwrap_or_else(|| blank_runtime(account))
}

fn blank_runtime(account: &str) -> Runtime {
    Runtime {
        account_id: account.to_owned(),
        lifecycle: "unopened",
        session_status: "unknown",
        session_source: None,
        probe_message: None,
        session_checked_at: None,
        workspace_status: "unknown",
        vm_state: "unknown",
        active_tab_id: None,
        protection_reasons: Vec::new(),
        quota: None,
        muse_profile: None,
        profile_status: "unknown",
        profile_message: None,
        page_health: None,
        health_message: None,
        video_cooldown: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::model::AccountQuota;

    fn runtime(
        session: &'static str,
        profile: &'static str,
        quota: Option<AccountQuota>,
    ) -> Runtime {
        Runtime {
            account_id: "6ee7080e-e0ba-4a70-bd01-df306c2d351f".into(),
            lifecycle: "unopened",
            session_status: session,
            session_source: None,
            probe_message: None,
            session_checked_at: None,
            workspace_status: "assigned",
            vm_state: "RUNNING",
            active_tab_id: None,
            protection_reasons: Vec::new(),
            quota,
            muse_profile: None,
            profile_status: profile,
            profile_message: None,
            page_health: None,
            health_message: None,
            video_cooldown: None,
        }
    }

    fn quota(state: &'static str, remaining_percent: Option<u8>) -> AccountQuota {
        AccountQuota {
            state,
            remaining_percent,
            checked_at: Some(1),
            safe_message: None,
            plan_label: None,
            used_percent: remaining_percent.map(|r| 100_u8.saturating_sub(r)),
            weekly_reset: None,
            weekly_reset_at: None,
            extra_state: None,
            extra_remaining_percent: None,
            extra_label: None,
            extra_balance: None,
            extra_total: None,
            quota_tier: None,
            extra_stale: false,
            stale: false,
        }
    }

    #[test]
    fn only_the_exact_flag_starts_a_background_probe() {
        assert_eq!(parse_mode(["--probe-all"]), Ok(Some(ProbeTarget::All)));
        assert_eq!(
            parse_mode(["muse-multiple.exe", "--probe-all"]),
            Ok(Some(ProbeTarget::All))
        );
        assert_eq!(
            parse_mode(["--probe-account", "2"]),
            Ok(Some(ProbeTarget::Single(2)))
        );
        assert!(parse_mode(["--probe-account", "0"]).is_err());
        assert!(parse_mode(["--probe-account", "abc"]).is_err());
        assert_eq!(
            parse_mode(["--verify-switch", "2", "6"]),
            Ok(Some(ProbeTarget::Switch(2, 6)))
        );
        assert_eq!(
            parse_mode(["--probe-switch", "2,6"]),
            Ok(Some(ProbeTarget::Switch(2, 6)))
        );
        assert_eq!(
            parse_mode(["--probe-switch", "2", "6"]),
            Ok(Some(ProbeTarget::Switch(2, 6)))
        );
        assert!(parse_mode(["--verify-switch", "2", "2"]).is_err());
        assert!(parse_mode(["--probe-switch", "2"]).is_err());
        assert!(parse_mode(["--probe-unknown"]).is_err());
        assert_eq!(
            parse_mode([
                "--verify-creative",
                "image",
                "5",
                "--multi-ref",
                "--cool-skip",
                "1"
            ]),
            Ok(Some(ProbeTarget::Creative {
                mode: "image".into(),
                index: 5,
                multi_ref: true,
                cool_skip: Some(1)
            }))
        );
        let id = "10000000-0000-4000-8000-000000000001";
        assert_eq!(
            parse_mode(["--verify-recover", "image", id]),
            Ok(Some(ProbeTarget::Recover {
                mode: "image".into(),
                task_id: id.into()
            }))
        );
        assert!(parse_mode(["--verify-recover", "image", "bad-id"]).is_err());
        let png = solid_png_data_url(30, 120, 240);
        assert!(png.starts_with("data:image/png;base64,iVBORw0KGgo"));
        assert!(requested(["--probe-all"]));
        assert!(requested(["muse-multiple.exe", "--probe-account", "1"]));
        for lookalike in [
            "--probe-all=1",
            "probe-all",
            "--probe-all ",
            "--PROBE-ALL",
            "--probe",
        ] {
            assert!(!requested([lookalike]), "{lookalike}");
        }
    }

    #[test]
    fn only_a_confirmed_logout_stops_the_profile_and_quota_reads() {
        assert!(!continue_after_session("reauthRequired"));
        for other in ["confirmed", "unavailable", "error", "checking", "unknown"] {
            assert!(continue_after_session(other), "{other}");
        }
    }

    #[test]
    fn an_account_succeeds_only_with_a_confirmed_session_a_readable_profile_and_a_known_quota() {
        let ok = runtime("confirmed", "available", Some(quota("available", Some(42))));
        let passed = entry(1, &ok, None);
        assert!(passed.ok);
        assert_eq!(passed.failure, None);
        assert_eq!(passed.quota_remaining_percent, Some(42));
        for (session, profile, state) in [
            ("unavailable", "available", "available"),
            ("confirmed", "missing", "available"),
            ("confirmed", "unavailable", "available"),
            ("confirmed", "available", "unknown"),
            ("confirmed", "available", "checking"),
        ] {
            let report = entry(
                1,
                &runtime(session, profile, Some(quota(state, None))),
                None,
            );
            assert!(!report.ok, "{session}/{profile}/{state}");
            assert!(report.failure.is_some(), "{session}/{profile}/{state}");
        }
        // An explicit step failure wins over any status-derived reason.
        let blocked = entry(1, &ok, Some("slow_load_timeout"));
        assert_eq!(blocked.failure, Some("slow_load_timeout"));
        assert!(!blocked.ok);
    }

    #[test]
    fn load_wait_flag_is_bounded_and_fails_clearly_on_bad_input() {
        assert_eq!(
            parse_load_wait(["muse-multiple.exe", "--probe-all"]),
            Ok(Duration::from_secs(60))
        );
        assert_eq!(
            parse_load_wait(["--probe-account", "1", "--load-wait-secs", "15"]),
            Ok(Duration::from_secs(15))
        );
        assert_eq!(
            parse_load_wait(["--probe-account", "1", "--load-wait-secs", "120"]),
            Ok(Duration::from_secs(120))
        );
        assert!(parse_load_wait(["--load-wait-secs"]).is_err());
        assert!(parse_load_wait(["--load-wait-secs", "abc"]).is_err());
        assert!(parse_load_wait(["--load-wait-secs", "14"]).is_err());
        assert!(parse_load_wait(["--load-wait-secs", "121"]).is_err());
    }

    #[test]
    fn the_report_counts_successes_and_never_carries_account_identity() {
        let good = runtime("confirmed", "available", Some(quota("available", Some(42))));
        let bad = runtime(
            "reauthRequired",
            "unavailable",
            Some(quota("unknown", None)),
        );
        let report = Report::from_entries(vec![entry(1, &good, None), entry(2, &bad, None)]);
        assert_eq!(report.total, 2);
        assert_eq!(report.succeeded, 1);
        assert_eq!(report.exit_code(), 1);
        assert_eq!(
            Report::from_entries(vec![entry(1, &good, None)]).exit_code(),
            0
        );
        assert_eq!(Report::from_entries(Vec::new()).exit_code(), 1);
        let json = serde_json::to_string(&report).unwrap();
        for secret in [good.account_id.as_str(), "合成账号", "data:image/png"] {
            assert!(!json.contains(secret), "{secret}");
        }
        assert!(json.contains("\"index\":1") && json.contains("\"index\":2"));
        assert!(json.contains("\"quotaRemainingPercent\":42"));
        let lines = summary(&report);
        assert!(lines.contains("#1 session=confirmed"));
        assert!(!lines.contains(good.account_id.as_str()));
    }
}
