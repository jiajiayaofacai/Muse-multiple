use super::{
    model::{Action, AppError, DownloadDirectory, Settings},
    registry,
};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn unavailable() -> AppError {
    AppError::new(
        "download_folder_unavailable",
        "下载文件夹不存在或不受支持；请在设置中重新选择本地文件夹",
    )
}

fn custom_folder(path: Option<&Path>) -> Result<PathBuf, AppError> {
    let path = path.ok_or_else(unavailable)?;
    #[cfg(windows)]
    {
        use std::{
            fs,
            os::windows::fs::MetadataExt,
            path::{Component, Prefix},
        };
        if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
            || !path.is_absolute()
            || path.components().any(|c| matches!(c, Component::ParentDir))
            || !path.ancestors().all(|p| {
                fs::symlink_metadata(p)
                    .is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x400 == 0)
            })
        {
            return Err(unavailable());
        }
    }
    if !path.is_absolute() || !path.is_dir() {
        return Err(unavailable());
    }
    Ok(path.to_owned())
}

fn apply_selection(settings: &mut Settings, selected: Option<&Path>) -> Result<(), AppError> {
    let folder = custom_folder(selected)?;
    settings.custom_download_folder = Some(folder);
    settings.download_directory = DownloadDirectory::Custom;
    Ok(())
}

pub(crate) fn download_folder(app: &AppHandle) -> Result<PathBuf, AppError> {
    let (setting, custom) = {
        let r = registry::lock(app)?;
        let s = &r.snapshot.settings;
        (s.download_directory, s.custom_download_folder.clone())
    };
    if setting == DownloadDirectory::Custom {
        return custom_folder(custom.as_deref());
    }
    // In debug probes only, confine known-folder downloads to the synthetic workspace.
    #[cfg(debug_assertions)]
    if std::env::var_os("MUSE_MULTIPLE_M0_DATA_DIR").is_some() {
        let root = &app.state::<registry::BrowserState>().root;
        let folder = root.join(if setting == DownloadDirectory::Documents {
            "fixture-documents"
        } else {
            "fixture-downloads"
        });
        std::fs::create_dir_all(&folder).map_err(|_| unavailable())?;
        return Ok(folder);
    }
    let folder = if setting == DownloadDirectory::Documents {
        app.path().document_dir()
    } else {
        app.path().download_dir()
    };
    folder.ok().filter(|p| p.is_dir()).ok_or_else(unavailable)
}

// Called only after local shell authorization, and before dispatch acquires its operation lock.
pub(crate) async fn prepare_download_picker(
    app: &AppHandle,
    action: &mut Action,
) -> Result<(), AppError> {
    let Action::UpdateSettings {
        settings,
        choose_folder: true,
    } = action
    else {
        return Ok(());
    };
    #[cfg(windows)]
    {
        // Test-only, process-scoped preauthorization for isolated scratch profiles; never available in release builds.
        if cfg!(debug_assertions)
            && std::env::var_os("MUSE_MULTIPLE_M0_DATA_DIR").is_some()
            && let Some(path) = std::env::var_os("MUSE_MULTIPLE_M0_TEST_DOWNLOAD_FOLDER")
        {
            return apply_selection(settings, Some(Path::new(&path)));
        }
        let shell = app
            .get_window("shell")
            .ok_or_else(|| AppError::new("shell_missing", "工作台窗口不存在"))?;
        let selected = rfd::AsyncFileDialog::new()
            .set_parent(&shell)
            .set_title("选择下载文件夹")
            .pick_folder()
            .await;
        apply_selection(settings, selected.as_ref().map(|path| path.path()))
    }
    #[cfg(not(windows))]
    {
        let _ = (app, settings);
        Err(AppError::new(
            "unsupported_platform",
            "当前平台不支持选择下载目录",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_ipc_path_and_missing_custom_folder() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let mut settings = Settings::default();
        assert!(apply_selection(&mut settings, None).is_err());
        assert_eq!(settings.download_directory, DownloadDirectory::Downloads);
        assert!(settings.custom_download_folder.is_none());
        std::fs::create_dir(&dir).unwrap();
        apply_selection(&mut settings, Some(&dir)).unwrap();
        assert_eq!(
            settings.custom_download_folder.as_deref(),
            Some(dir.as_path())
        );
        let json = serde_json::to_value(&settings).unwrap();
        let saved: Settings = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(
            custom_folder(saved.custom_download_folder.as_deref()).unwrap(),
            dir
        );
        assert!(
            serde_json::from_value::<Action>(
                serde_json::json!({"type":"updateSettings", "settings":json})
            )
            .is_err()
        );
        std::fs::remove_dir(&dir).unwrap();
        assert!(custom_folder(Some(&dir)).is_err());
        assert!(custom_folder(None).is_err());
    }
}
