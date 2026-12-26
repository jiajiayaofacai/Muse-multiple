use super::{
    AppError, CreativeTask, Mode, StudioState, error, finish_worker, label, not_found,
    session_explicitly_invalid, worker,
};
use crate::browser::{product_store, studio};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Manager, async_runtime};
use uuid::Uuid;

// The caller supplies a local task ID only. Ownership and the remote route come from local history.
fn locator(
    record: &product_store::CreativeHistoryView,
    mode: Mode,
    accounts: &[String],
) -> Result<String, AppError> {
    if record.mode != mode.as_str() {
        return Err(not_found());
    }
    if !accounts.contains(&record.account_id) {
        return Err(error(
            "creative_recovery_account_missing",
            "原账号已删除，无法只读恢复；不会改用其他账号。",
            false,
        ));
    }
    record
        .thread_id
        .as_deref()
        .filter(|id| studio::valid_thread_id(id))
        .map(str::to_owned)
        .ok_or_else(|| {
            error(
                "creative_recovery_unavailable",
                "本机记录缺少确切的原 Muse 线程标识，无法只读恢复；不会重新提交。",
                false,
            )
        })
}

fn historical_task(
    record: &product_store::CreativeHistoryView,
    mode: Mode,
) -> Result<CreativeTask, AppError> {
    if record.mode != mode.as_str() {
        return Err(not_found());
    }
    // A persisted status is not proof that validated media are still in this process.
    Err(error(
        "creative_task_unknown",
        "本机任务记录存在，但当前没有可预览或保存的内存媒体；状态未知。请手动只读恢复原线程，或检查已保存的本机文件。",
        false,
    ))
}

pub(super) fn query(app: &AppHandle, mode: Mode, id: Uuid) -> Result<CreativeTask, AppError> {
    {
        let state = app.state::<StudioState>();
        let jobs = state.lock()?;
        if let Some(entry) = jobs.iter().find(|entry| entry.id == id) {
            if entry.mode != mode {
                return Err(not_found());
            }
            return entry.task();
        }
    }
    let record = product_store::creative_task_record(app, &id.to_string())?;
    historical_task(&record, mode)
}

pub(super) fn start(app: AppHandle, mode: Mode, id: Uuid) -> Result<CreativeTask, AppError> {
    studio::with_accounts(&app, |accounts| {
        let record = product_store::creative_task_record(&app, &id.to_string())?;
        let thread_id = locator(&record, mode, &accounts)?;
        let state = app.state::<StudioState>();
        if !state.reserve_recovery(&record.account_id, id, mode)? {
            let jobs = state.lock()?;
            return super::lookup(&jobs, mode.as_str(), &id.to_string())?.task();
        }

        let invalidated = Arc::new(AtomicBool::new(false));
        let opened = (|| {
            let now = crate::browser::now();
            if crate::browser::snapshot(&app)?
                .runtimes
                .iter()
                .any(|runtime| {
                    runtime.account_id == record.account_id
                        && session_explicitly_invalid(
                            runtime.session_status,
                            runtime.session_source,
                            runtime.session_checked_at,
                            now,
                        )
                })
            {
                return Err(error(
                    "creative_recovery_reauth_required",
                    "原账号需要重新登录；未启动恢复，也不会改用其他账号。",
                    false,
                ));
            }
            product_store::finish_creative(&app, &id.to_string(), "processing", None)?;
            studio::open_thread(
                &app,
                &record.account_id,
                &label(id),
                &thread_id,
                Arc::clone(&invalidated),
            )
        })();
        let view = match opened {
            Ok(view) => view,
            Err(failure) => {
                let _ = product_store::finish_creative(
                    &app,
                    &id.to_string(),
                    "unknown",
                    Some(&failure.safe_message),
                );
                if let Some(entry) = state.lock()?.iter_mut().find(|entry| entry.id == id) {
                    entry.live = false;
                    entry.result = Some(Err(failure.clone()));
                }
                return Err(failure);
            }
        };
        let worker_app = app.clone();
        async_runtime::spawn_blocking(move || {
            let result = worker::recover(&view, mode, &thread_id, &invalidated).and_then(|media| {
                if invalidated.load(Ordering::Acquire) {
                    Err(error(
                        "creative_recovery_unknown",
                        "原线程在读取结束时发生导航；状态未知，未重新提交。",
                        false,
                    ))
                } else {
                    Ok(media)
                }
            });
            finish_worker(&worker_app, id, &view, result);
        });
        Ok(CreativeTask {
            id,
            mode,
            status: "processing",
            progress: 10,
            media_url: None,
            stage: "preparing",
            account_id: Some(record.account_id),
            error_code: None,
            safe_message: None,
            can_cancel: true,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record() -> product_store::CreativeHistoryView {
        product_store::CreativeHistoryView {
            id: Uuid::new_v4().to_string(),
            account_id: Uuid::new_v4().to_string(),
            mode: "image".into(),
            status: "unknown".into(),
            created_at: 1,
            updated_at: 1,
            file_name: None,
            safe_message: None,
            thread_id: Some("original_thread-1".into()),
        }
    }

    #[test]
    fn locator_uses_only_the_persisted_original_account_and_thread() {
        let mut record = record();
        let accounts = vec![record.account_id.clone(), Uuid::new_v4().to_string()];
        assert_eq!(
            locator(&record, Mode::Image, &accounts).unwrap(),
            "original_thread-1"
        );
        assert_eq!(
            locator(&record, Mode::Video, &accounts).unwrap_err().code,
            "creative_task_not_found"
        );
        assert_eq!(
            locator(&record, Mode::Image, &accounts[1..])
                .unwrap_err()
                .code,
            "creative_recovery_account_missing"
        );
        for id in [None, Some("new"), Some("other/thread"), Some("a?b")] {
            record.thread_id = id.map(str::to_owned);
            assert_eq!(
                locator(&record, Mode::Image, &accounts).unwrap_err().code,
                "creative_recovery_unavailable"
            );
        }
    }

    #[test]
    fn history_without_in_memory_media_never_claims_completed_results() {
        let mut record = record();
        for status in [
            "submitting",
            "processing",
            "completed",
            "failed",
            "unknown",
            "saved",
        ] {
            record.status = status.into();
            assert_eq!(
                historical_task(&record, Mode::Image).err().unwrap().code,
                "creative_task_unknown"
            );
        }
        assert_eq!(
            historical_task(&record, Mode::Video).err().unwrap().code,
            "creative_task_not_found"
        );
    }
}
