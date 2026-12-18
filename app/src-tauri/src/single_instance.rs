//! Reuses a live workspace for another launch of the same profile root.
use std::{ffi::OsStr, path::Path, thread};

use winsafe::{HEVENT, SysResult, co, guard::CloseHandleGuard};

type Event = CloseHandleGuard<HEVENT>;

fn instance_name_for_root(identifier: &str, scratch: Option<&OsStr>) -> String {
    let Some(root) = scratch else {
        return identifier.to_owned();
    };
    let normalized = Path::new(root)
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in normalized.bytes() {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{identifier}.scratch.{hash:016x}")
}

pub(super) fn claim(identifier: &str) -> SysResult<Option<(Event, Event)>> {
    claim_for(identifier, true)
}

/// A background run must never wake or disturb a workspace the user already has open.
pub(super) fn claim_quiet(identifier: &str) -> SysResult<Option<(Event, Event)>> {
    claim_for(identifier, false)
}

fn claim_for(identifier: &str, signal: bool) -> SysResult<Option<(Event, Event)>> {
    let scratch = cfg!(debug_assertions)
        .then(|| std::env::var_os("MUSE_MULTIPLE_M0_DATA_DIR"))
        .flatten();
    claim_named_with(
        &instance_name_for_root(identifier, scratch.as_deref()),
        signal,
    )
}

#[cfg(test)]
fn claim_named(identifier: &str) -> SysResult<Option<(Event, Event)>> {
    claim_named_with(identifier, true)
}

fn claim_named_with(identifier: &str, signal: bool) -> SysResult<Option<(Event, Event)>> {
    // Create wake first so a launch during startup can signal before the listener starts.
    let wake = HEVENT::CreateEvent(
        None,
        false,
        false,
        Some(&format!(r"Local\{identifier}.wake")),
    )?;
    // Only the first waiter consumes the initial signal. Keep its handle until exit.
    let owner = HEVENT::CreateEvent(
        None,
        false,
        true,
        Some(&format!(r"Local\{identifier}.owner")),
    )?;
    match owner.WaitForSingleObject(Some(0))? {
        co::WAIT::TIMEOUT => {
            // A background run must leave an already running workspace exactly as it is.
            if signal {
                wake.SetEvent()?;
            }
            // Do not open a second WebView or touch the existing workspace's files.
            Ok(None)
        }
        co::WAIT::OBJECT_0 => Ok(Some((owner, wake))),
        _ => Err(winsafe::co::ERROR::GEN_FAILURE),
    }
}

pub(super) fn listen(wake: Event, app: tauri::AppHandle) -> std::io::Result<()> {
    thread::Builder::new()
        .name("workspace-activation".into())
        .spawn(move || {
            loop {
                if let Err(error) = wake.WaitForSingleObject(None) {
                    eprintln!("无法等待工作台唤醒：{error}");
                    break;
                }
                super::restore_window(&app);
            }
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn early_launch_wakes_only_its_owner_and_exit_allows_relaunch() {
        let id = format!("muse-multiple.test.{}", uuid::Uuid::new_v4());
        let scratch = instance_name_for_root(&id, Some(OsStr::new("X:/scratch/A")));
        let other = instance_name_for_root(&id, Some(OsStr::new("X:/scratch/B")));
        let (_default_owner, default_wake) = claim_named(&id).unwrap().unwrap();
        let (owner, wake) = claim_named(&scratch).unwrap().unwrap();
        let (_other_owner, other_wake) = claim_named(&other).unwrap().unwrap();
        assert!(claim_named(&scratch).unwrap().is_none());
        assert_eq!(
            wake.WaitForSingleObject(Some(0)).unwrap(),
            co::WAIT::OBJECT_0
        );
        for event in [&wake, &default_wake, &other_wake] {
            assert_eq!(
                event.WaitForSingleObject(Some(0)).unwrap(),
                co::WAIT::TIMEOUT
            );
        }
        drop((owner, wake));
        assert!(claim_named(&scratch).unwrap().is_some());
    }

    #[test]
    fn instance_names_are_stable_per_scratch_profile_and_distinct_between_profiles() {
        let id = "io.github.jiajiayaofacai.muse-multiple";
        assert_eq!(instance_name_for_root(id, None), id);
        assert_eq!(
            instance_name_for_root(id, Some(OsStr::new("X:/scratch/A"))),
            instance_name_for_root(id, Some(OsStr::new("x:\\scratch\\a")))
        );
        assert_ne!(
            instance_name_for_root(id, Some(OsStr::new("X:\\scratch\\A"))),
            instance_name_for_root(id, Some(OsStr::new("X:\\scratch\\B")))
        );
    }

    #[test]
    fn a_quiet_claim_refuses_without_waking_the_running_workspace() {
        let id = format!("muse-multiple.quiet.{}", uuid::Uuid::new_v4());
        let (_owner, wake) = claim_named(&id).unwrap().unwrap();
        assert!(claim_named_with(&id, false).unwrap().is_none());
        assert_eq!(
            wake.WaitForSingleObject(Some(0)).unwrap(),
            co::WAIT::TIMEOUT
        );
        // An ordinary duplicate still wakes the owner and still finds it running.
        assert!(claim_named(&id).unwrap().is_none());
        assert_eq!(
            wake.WaitForSingleObject(Some(0)).unwrap(),
            co::WAIT::OBJECT_0
        );
    }
}
