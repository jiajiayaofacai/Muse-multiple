use super::{AppError, storage};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const FILE_NAME: &str = "action-audit.json";
const VERSION: u32 = 1;
const MAX_RECORDS: usize = 5_000;
const MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuditOutcome {
    Requested,
    Started,
    Succeeded,
    Failed,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditRecord {
    pub sequence: u64,
    pub timestamp: u64,
    pub action: String,
    pub outcome: AuditOutcome,
    pub error_code: Option<String>,
    pub account_index: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditRequest {
    pub action: String,
    pub outcome: AuditOutcome,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub account_index: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditSnapshot {
    pub available: bool,
    pub records: Vec<AuditRecord>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AuditFile {
    version: u32,
    records: Vec<AuditRecord>,
}

pub(super) struct AuditLog {
    records: Vec<AuditRecord>,
    next_sequence: u64,
}

impl AuditLog {
    pub(super) fn load(root: &Path) -> Result<Self, AppError> {
        storage::ensure_directory(root)?;
        let path = root.join(FILE_NAME);
        storage::reject_reparse(&path)?;
        let file = match fs::File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self {
                    records: Vec::new(),
                    next_sequence: 1,
                });
            }
            Err(_) => return Err(audit_unavailable()),
        };
        let mut bytes = Vec::new();
        file.take((MAX_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| audit_unavailable())?;
        let data: AuditFile = serde_json::from_slice(&bytes).map_err(|_| audit_invalid())?;
        if bytes.len() > MAX_BYTES
            || data.version != VERSION
            || data.records.len() > MAX_RECORDS
            || data
                .records
                .windows(2)
                .any(|pair| pair[0].sequence >= pair[1].sequence)
            || data.records.iter().any(|record| !valid_record(record))
        {
            return Err(audit_invalid());
        }
        let next_sequence = data
            .records
            .last()
            .map_or(1, |record| record.sequence.saturating_add(1));
        Ok(Self {
            records: data.records,
            next_sequence,
        })
    }

    pub(super) fn snapshot(&self) -> AuditSnapshot {
        AuditSnapshot {
            available: true,
            records: self.records.clone(),
        }
    }

    pub(super) fn append(
        &mut self,
        root: &Path,
        request: AuditRequest,
    ) -> Result<AuditRecord, AppError> {
        if !valid_action(&request.action)
            || request
                .error_code
                .as_deref()
                .is_some_and(|code| !valid_error_code(code))
            || request
                .account_index
                .is_some_and(|index| index == 0 || index > 1000)
        {
            return Err(AppError::new(
                "audit_event_invalid",
                "操作审计记录无效；未写入操作参数",
            ));
        }
        let record = AuditRecord {
            sequence: self.next_sequence,
            timestamp: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_millis().min(u128::from(u64::MAX)) as u64)
                .unwrap_or_default(),
            action: request.action,
            outcome: request.outcome,
            error_code: request.error_code,
            account_index: request.account_index,
        };
        let mut records = self.records.clone();
        records.push(record.clone());
        trim_records(&mut records);
        let bytes = loop {
            let bytes = serde_json::to_vec(&AuditFile {
                version: VERSION,
                records: records.clone(),
            })
            .map_err(|_| audit_unavailable())?;
            if bytes.len() <= MAX_BYTES {
                break bytes;
            }
            if records.len() <= 1 {
                return Err(AppError::new(
                    "audit_log_limit",
                    "操作审计空间达到限制；未覆盖旧记录",
                ));
            }
            records.remove(0);
        };
        storage::save_atomic(root, FILE_NAME, &bytes).map_err(|_| audit_unavailable())?;
        self.records = records;
        self.next_sequence = record.sequence.saturating_add(1);
        Ok(record)
    }

    pub(super) fn clear(&mut self, root: &Path) -> Result<(), AppError> {
        let bytes = serde_json::to_vec(&AuditFile {
            version: VERSION,
            records: Vec::new(),
        })
        .map_err(|_| audit_unavailable())?;
        storage::save_atomic(root, FILE_NAME, &bytes).map_err(|_| audit_unavailable())?;
        self.records.clear();
        self.next_sequence = 1;
        Ok(())
    }
}

fn trim_records(records: &mut Vec<AuditRecord>) {
    if records.len() > MAX_RECORDS {
        let remove = records.len() - MAX_RECORDS;
        records.drain(..remove);
    }
}

fn valid_action(action: &str) -> bool {
    !action.is_empty()
        && action.len() <= 96
        && action.is_ascii()
        && action
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b':' | b'_' | b'-'))
}

fn valid_error_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= 64
        && code.is_ascii()
        && code
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn valid_record(record: &AuditRecord) -> bool {
    record.sequence > 0
        && record.timestamp > 0
        && valid_action(&record.action)
        && record.error_code.as_deref().is_none_or(valid_error_code)
        && record
            .account_index
            .is_none_or(|index| (1..=1000).contains(&index))
}

fn audit_unavailable() -> AppError {
    AppError::new(
        "audit_log_unavailable",
        "本机操作审计无法写入；未记录输入内容",
    )
}

fn audit_invalid() -> AppError {
    AppError::new("audit_log_invalid", "本机操作审计文件无效；原文件已保留")
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_root() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("muse-audit-{}", Uuid::new_v4()))
    }

    fn event(action: &str) -> AuditRequest {
        AuditRequest {
            action: action.into(),
            outcome: AuditOutcome::Requested,
            error_code: None,
            account_index: None,
        }
    }

    #[test]
    fn audit_round_trip_contains_only_allowlisted_action_fields() {
        let root = temp_root();
        let mut log = AuditLog::load(&root).unwrap();
        let record = log
            .append(
                &root,
                AuditRequest {
                    account_index: Some(2),
                    ..event("ui:dashboard")
                },
            )
            .unwrap();
        assert_eq!(record.sequence, 1);
        assert_eq!(record.account_index, Some(2));
        assert_eq!(
            AuditLog::load(&root).unwrap().snapshot().records,
            vec![record]
        );
        let text = fs::read_to_string(root.join(FILE_NAME)).unwrap();
        assert!(text.contains("ui:dashboard"));
        assert!(!text.contains("password"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_action_or_error_text_is_rejected_without_changing_file() {
        let root = temp_root();
        let mut log = AuditLog::load(&root).unwrap();
        log.append(&root, event("ui:dashboard")).unwrap();
        let before = fs::read(root.join(FILE_NAME)).unwrap();
        for action in ["https://muse.ai/private", "prompt text", "ui:valid\nsecret"] {
            assert!(log.append(&root, event(action)).is_err());
        }
        assert!(
            log.append(
                &root,
                AuditRequest {
                    action: "native:workspace_action".into(),
                    outcome: AuditOutcome::Failed,
                    error_code: Some("C:\\private\\account".into()),
                    account_index: None,
                },
            )
            .is_err()
        );
        assert_eq!(fs::read(root.join(FILE_NAME)).unwrap(), before);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn clear_replaces_only_the_audit_file_and_next_record_starts_a_fresh_sequence() {
        let root = temp_root();
        let mut log = AuditLog::load(&root).unwrap();
        let first = log.append(&root, event("ui:dashboard")).unwrap();
        assert_eq!(first.sequence, 1);
        log.clear(&root).unwrap();
        assert!(log.snapshot().records.is_empty());
        let deletion = log.append(&root, event("ui:audit-delete")).unwrap();
        assert_eq!(deletion.sequence, 1);
        assert_eq!(
            AuditLog::load(&root).unwrap().snapshot().records,
            vec![deletion]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn corrupt_existing_file_is_preserved_and_not_overwritten() {
        let root = temp_root();
        storage::ensure_directory(&root).unwrap();
        let path = root.join(FILE_NAME);
        let original = b"not valid audit json";
        fs::write(&path, original).unwrap();
        assert!(AuditLog::load(&root).is_err());
        assert_eq!(fs::read(path).unwrap(), original);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn log_keeps_the_latest_bounded_number_of_entries() {
        let mut records = (1..=(MAX_RECORDS as u64 + 1))
            .map(|sequence| AuditRecord {
                sequence,
                timestamp: sequence,
                action: "ui:dashboard".into(),
                outcome: AuditOutcome::Requested,
                error_code: None,
                account_index: None,
            })
            .collect::<Vec<_>>();
        trim_records(&mut records);
        assert_eq!(records.len(), MAX_RECORDS);
        assert_eq!(records[0].sequence, 2);
    }
}
