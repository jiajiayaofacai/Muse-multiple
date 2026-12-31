//! On-demand, read-only WebView2 memory attribution for the current app process tree.
use super::{AppError, registry};
use crate::authorize;
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use tauri::{AppHandle, Webview};

#[cfg(windows)]
const QUERY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const BYTES_PER_MIB: u64 = 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMemoryMetric {
    pub account_id: String,
    pub process_count: usize,
    #[serde(rename = "privateMiB")]
    pub private_mib: u64,
    #[serde(rename = "workingSetMiB")]
    pub working_set_mib: u64,
    pub is_active: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryMetricsSnapshot {
    pub sampled_at: u64,
    pub available: bool,
    pub total_process_count: usize,
    #[serde(rename = "totalPrivateMiB")]
    pub total_private_mib: u64,
    #[serde(rename = "totalWorkingSetMiB")]
    pub total_working_set_mib: u64,
    pub accounts: Vec<AccountMemoryMetric>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub safe_message: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RawProcessRow {
    pub pid: u32,
    pub parent_pid: u32,
    pub name: String,
    pub working_set_bytes: u64,
    pub private_bytes: u64,
    pub command_line: Option<String>,
}

fn bytes_to_mib(bytes: u64) -> u64 {
    (bytes.saturating_add(BYTES_PER_MIB / 2)) / BYTES_PER_MIB
}

pub(crate) fn extract_profile_account_id(
    command_line: &str,
    known_accounts: &HashSet<String>,
) -> Option<String> {
    let lower = command_line.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut offset = 0;
    while offset < bytes.len() {
        let rest = &lower[offset..];
        let pos = rest
            .find("profiles\\")
            .into_iter()
            .chain(rest.find("profiles/"))
            .min()?;
        let start = offset + pos + "profiles/".len();
        let candidate = &lower[start..];
        let len = candidate
            .bytes()
            .take_while(|b| b.is_ascii_hexdigit() || *b == b'-')
            .count();
        if len >= 36 {
            let id = &candidate[..36];
            if known_accounts.contains(id) {
                return Some(id.to_owned());
            }
        }
        offset = start;
    }
    None
}

pub(crate) fn aggregate_memory_metrics(
    root_pid: u32,
    rows: &[RawProcessRow],
    known_accounts: &[String],
    active_account_id: Option<&str>,
    sampled_at: u64,
) -> MemoryMetricsSnapshot {
    let known_set: HashSet<String> = known_accounts
        .iter()
        .map(|id| id.to_ascii_lowercase())
        .collect();
    let by_pid: HashMap<u32, &RawProcessRow> = rows.iter().map(|row| (row.pid, row)).collect();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for row in rows {
        children.entry(row.parent_pid).or_default().push(row.pid);
    }

    // BFS from the host app PID with cycle guard so only this app's process tree is inspected.
    let mut queue = VecDeque::from([root_pid]);
    let mut visited = HashSet::from([root_pid]);
    let mut per_account: HashMap<String, (usize, u64, u64)> = HashMap::new();
    let mut total_process_count = 0_usize;
    let mut total_private_bytes = 0_u64;
    let mut total_working_set_bytes = 0_u64;

    while let Some(pid) = queue.pop_front() {
        let Some(kids) = children.get(&pid) else {
            continue;
        };
        for &kid in kids {
            if !visited.insert(kid) {
                continue;
            }
            queue.push_back(kid);
            let Some(row) = by_pid.get(&kid) else {
                continue;
            };
            if !row.name.eq_ignore_ascii_case("msedgewebview2.exe") {
                continue;
            }
            total_process_count += 1;
            total_private_bytes = total_private_bytes.saturating_add(row.private_bytes);
            total_working_set_bytes = total_working_set_bytes.saturating_add(row.working_set_bytes);

            // Walk upward toward root_pid to attribute child renderer/gpu/utility processes.
            let mut cursor = Some(kid);
            let mut guard = HashSet::new();
            let mut matched = None;
            while let Some(cur) = cursor {
                if cur == root_pid || !guard.insert(cur) {
                    break;
                }
                let Some(cur_row) = by_pid.get(&cur) else {
                    break;
                };
                if let Some(cmd) = cur_row.command_line.as_deref()
                    && let Some(id) = extract_profile_account_id(cmd, &known_set)
                {
                    matched = Some(id);
                    break;
                }
                cursor = Some(cur_row.parent_pid);
            }
            if let Some(account_id) = matched {
                let entry = per_account.entry(account_id).or_insert((0, 0, 0));
                entry.0 += 1;
                entry.1 = entry.1.saturating_add(row.private_bytes);
                entry.2 = entry.2.saturating_add(row.working_set_bytes);
            }
        }
    }

    let mut accounts: Vec<AccountMemoryMetric> = per_account
        .into_iter()
        .map(|(account_id, (process_count, priv_bytes, ws_bytes))| {
            let is_active =
                active_account_id.is_some_and(|active| active.eq_ignore_ascii_case(&account_id));
            AccountMemoryMetric {
                account_id,
                process_count,
                private_mib: bytes_to_mib(priv_bytes),
                working_set_mib: bytes_to_mib(ws_bytes),
                is_active,
            }
        })
        .collect();
    accounts.sort_by(|a, b| {
        b.private_mib
            .cmp(&a.private_mib)
            .then_with(|| b.working_set_mib.cmp(&a.working_set_mib))
            .then_with(|| a.account_id.cmp(&b.account_id))
    });

    MemoryMetricsSnapshot {
        sampled_at,
        available: true,
        total_process_count,
        total_private_mib: bytes_to_mib(total_private_bytes),
        total_working_set_mib: bytes_to_mib(total_working_set_bytes),
        accounts,
        safe_message: None,
    }
}

fn unavailable(sampled_at: u64, message: &str) -> MemoryMetricsSnapshot {
    MemoryMetricsSnapshot {
        sampled_at,
        available: false,
        total_process_count: 0,
        total_private_mib: 0,
        total_working_set_mib: 0,
        accounts: Vec::new(),
        safe_message: Some(message.to_owned()),
    }
}

#[cfg(windows)]
fn parse_windows_process_json(stdout: &[u8]) -> Result<Vec<RawProcessRow>, ()> {
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct WinProc {
        process_id: u32,
        parent_process_id: u32,
        name: Option<String>,
        working_set_size: Option<u64>,
        page_file_usage: Option<u64>,
        command_line: Option<String>,
    }

    let trimmed = stdout.trim_ascii();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let parsed: Vec<WinProc> = if trimmed.starts_with(b"[") {
        serde_json::from_slice(trimmed).map_err(|_| ())?
    } else {
        vec![serde_json::from_slice(trimmed).map_err(|_| ())?]
    };
    Ok(parsed
        .into_iter()
        .map(|row| RawProcessRow {
            pid: row.process_id,
            parent_pid: row.parent_process_id,
            name: row.name.unwrap_or_default(),
            working_set_bytes: row.working_set_size.unwrap_or(0),
            // Win32_Process.PageFileUsage is reported in KiB.
            private_bytes: row.page_file_usage.unwrap_or(0).saturating_mul(1024),
            command_line: row.command_line,
        })
        .collect())
}

#[cfg(windows)]
fn sample_windows_processes() -> Result<Vec<RawProcessRow>, &'static str> {
    use std::{
        io::Read,
        os::windows::process::CommandExt,
        process::{Command, Stdio},
        thread,
        time::Instant,
    };

    const SCRIPT: &str = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,PageFileUsage,CommandLine | ConvertTo-Json -Compress -Depth 2";
    let mut child = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            SCRIPT,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动只读进程采样命令。")?;

    let mut stdout = child.stdout.take().ok_or("无法读取只读进程采样输出。")?;
    let reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });

    let deadline = Instant::now() + QUERY_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                thread::sleep(std::time::Duration::from_millis(25))
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err("内存采样超时（已超过 3 秒），已安全跳过。");
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err("内存采样失败，请稍后重试。");
            }
        }
    };
    let output = reader.join().map_err(|_| "内存采样输出读取失败。")?;
    if !status.success() {
        return Err("内存采样命令未成功完成。");
    }
    parse_windows_process_json(&output).map_err(|_| "内存采样结果解析失败。")
}

fn sample_snapshot(app: &AppHandle) -> Result<MemoryMetricsSnapshot, AppError> {
    let sampled_at = registry::now();
    let (known_accounts, active_account_id) = {
        let r = registry::lock(app)?;
        let accounts = r
            .snapshot
            .accounts
            .iter()
            .map(|a| a.id.clone())
            .collect::<Vec<_>>();
        (accounts, r.snapshot.active_account_id.clone())
    };
    #[cfg(windows)]
    {
        match sample_windows_processes() {
            Ok(rows) => Ok(aggregate_memory_metrics(
                std::process::id(),
                &rows,
                &known_accounts,
                active_account_id.as_deref(),
                sampled_at,
            )),
            Err(message) => Ok(unavailable(sampled_at, message)),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (known_accounts, active_account_id);
        Ok(unavailable(
            sampled_at,
            "当前平台暂不支持 WebView2 内存采样。",
        ))
    }
}

#[tauri::command]
pub async fn memory_metrics_snapshot(
    app: AppHandle,
    webview: Webview,
) -> Result<MemoryMetricsSnapshot, AppError> {
    authorize(&webview)?;
    tauri::async_runtime::spawn_blocking(move || sample_snapshot(&app))
        .await
        .map_err(|_| AppError::new("memory_worker_unavailable", "无法执行内存采样。"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACC_A: &str = "11111111-1111-4111-8111-111111111111";
    const ACC_B: &str = "22222222-2222-4222-8222-222222222222";
    const UNKNOWN: &str = "33333333-3333-4333-8333-333333333333";

    #[test]
    fn extracts_only_known_profile_uuids_from_command_line() {
        let known = HashSet::from([ACC_A.to_owned(), ACC_B.to_owned()]);
        assert_eq!(
            extract_profile_account_id(
                &format!("msedgewebview2.exe --user-data-dir=\"C:\\data\\profiles\\{ACC_A}\""),
                &known
            ),
            Some(ACC_A.to_owned())
        );
        assert_eq!(
            extract_profile_account_id(
                &format!("msedgewebview2.exe --user-data-dir=/data/profiles/{ACC_B}/EBWebView"),
                &known
            ),
            Some(ACC_B.to_owned())
        );
        assert_eq!(
            extract_profile_account_id(
                &format!("msedgewebview2.exe --user-data-dir=\"C:\\data\\profiles\\{UNKNOWN}\""),
                &known
            ),
            None
        );
        assert_eq!(
            extract_profile_account_id("msedgewebview2.exe", &known),
            None
        );
    }

    #[test]
    fn aggregates_child_tree_attributes_renderers_and_excludes_foreign_processes() {
        let rows = vec![
            RawProcessRow {
                pid: 100,
                parent_pid: 1,
                name: "muse-multiple.exe".into(),
                working_set_bytes: 90 * BYTES_PER_MIB,
                private_bytes: 80 * BYTES_PER_MIB,
                command_line: None,
            },
            RawProcessRow {
                pid: 200,
                parent_pid: 100,
                name: "msedgewebview2.exe".into(),
                working_set_bytes: 120 * BYTES_PER_MIB,
                private_bytes: 100 * BYTES_PER_MIB,
                command_line: Some(format!("--user-data-dir=data\\profiles\\{ACC_A}")),
            },
            RawProcessRow {
                pid: 201,
                parent_pid: 200,
                name: "msedgewebview2.exe".into(),
                working_set_bytes: 400 * BYTES_PER_MIB,
                private_bytes: 380 * BYTES_PER_MIB,
                command_line: Some("--type=renderer".into()),
            },
            RawProcessRow {
                pid: 300,
                parent_pid: 100,
                name: "msedgewebview2.exe".into(),
                working_set_bytes: 160 * BYTES_PER_MIB,
                private_bytes: 140 * BYTES_PER_MIB,
                command_line: Some(format!("--user-data-dir=data/profiles/{ACC_B}")),
            },
            // Unrelated browser outside host process tree must be excluded.
            RawProcessRow {
                pid: 999,
                parent_pid: 888,
                name: "msedgewebview2.exe".into(),
                working_set_bytes: 900 * BYTES_PER_MIB,
                private_bytes: 900 * BYTES_PER_MIB,
                command_line: Some(format!("--user-data-dir=data\\profiles\\{ACC_A}")),
            },
            // Non-webview helper under host tree must be excluded.
            RawProcessRow {
                pid: 400,
                parent_pid: 100,
                name: "conhost.exe".into(),
                working_set_bytes: 10 * BYTES_PER_MIB,
                private_bytes: 10 * BYTES_PER_MIB,
                command_line: None,
            },
        ];

        let snap = aggregate_memory_metrics(
            100,
            &rows,
            &[ACC_A.to_owned(), ACC_B.to_owned()],
            Some(ACC_B),
            12345,
        );
        assert!(snap.available);
        assert_eq!(snap.sampled_at, 12345);
        assert_eq!(snap.total_process_count, 3);
        assert_eq!(snap.total_private_mib, 620);
        assert_eq!(snap.total_working_set_mib, 680);
        assert_eq!(snap.accounts.len(), 2);
        assert_eq!(snap.accounts[0].account_id, ACC_A);
        assert_eq!(snap.accounts[0].process_count, 2);
        assert_eq!(snap.accounts[0].private_mib, 480);
        assert_eq!(snap.accounts[0].working_set_mib, 520);
        assert!(!snap.accounts[0].is_active);
        assert_eq!(snap.accounts[1].account_id, ACC_B);
        assert_eq!(snap.accounts[1].private_mib, 140);
        assert!(snap.accounts[1].is_active);
        let serialized = serde_json::to_string(&snap).unwrap();
        assert!(serialized.contains("\"privateMiB\":480"));
        assert!(serialized.contains("\"totalWorkingSetMiB\":680"));
        assert!(!serialized.contains("commandLine"));
        assert!(!serialized.contains("profiles"));
        assert!(!serialized.contains("999"));
    }

    #[cfg(windows)]
    #[test]
    fn parses_single_and_array_windows_process_json() {
        let single = br#"{"ProcessId":12,"ParentProcessId":4,"Name":"msedgewebview2.exe","WorkingSetSize":2097152,"PageFileUsage":1024,"CommandLine":"--type=gpu"}"#;
        let parsed = parse_windows_process_json(single).unwrap();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].working_set_bytes, 2_097_152);
        assert_eq!(parsed[0].private_bytes, 1_048_576);
        let empty = parse_windows_process_json(b"   ").unwrap();
        assert!(empty.is_empty());
    }
}
