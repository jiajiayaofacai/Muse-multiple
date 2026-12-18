//! Account-scoped Windows WebView2 downloads. Remote pages never supply filesystem paths.
use super::{download_folder, registry, views};
use std::{
    collections::HashMap,
    fs,
    hash::{BuildHasher, RandomState},
    io,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, Url, Webview, webview::DownloadEvent};
use uuid::Uuid;

fn allowed_url(url: &Url) -> bool {
    fn network(url: &Url) -> bool {
        matches!(url.scheme(), "http" | "https")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
    }
    network(url)
        || (url.scheme() == "blob" && Url::parse(url.path()).is_ok_and(|origin| network(&origin)))
}

fn filename(suggested: &Path) -> String {
    let leaf = suggested.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let sanitized: String = leaf
        .chars()
        .take(90)
        .map(|c| {
            if c.is_alphanumeric() || "._- ()".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut name = sanitized.trim_matches(['.', ' ']).to_owned();
    let first = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if name.is_empty()
        || matches!(first.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || first.starts_with("COM")
        || first.starts_with("LPT")
    {
        name.insert_str(0, "download-");
    }
    // Do not install shell-active payloads (shortcuts, executables, desktop.ini, etc.) under an active extension.
    let extension = Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "jpg"
            | "jpeg"
            | "png"
            | "webp"
            | "gif"
            | "avif"
            | "mp4"
            | "webm"
            | "mov"
            | "mp3"
            | "wav"
            | "ogg"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
            | "md"
            | "txt"
            | "json"
            | "csv"
            | "zip"
    ) {
        name.push_str(".download");
    }
    name
}

struct Pending {
    id: String,
    stage: PathBuf,
    root: PathBuf,
    name: String,
}

impl Pending {
    fn new(directory: &Path, suggested: &Path) -> io::Result<Self> {
        let id = Uuid::new_v4().to_string();
        let root = directory.canonicalize()?;
        let stage = directory.join(format!(".muse-{id}.part"));
        fs::File::create_new(&stage)?;
        Ok(Self {
            id,
            stage,
            root,
            name: filename(suggested),
        })
    }
    fn expected_root(&self) -> bool {
        self.stage
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .as_ref()
            == Some(&self.root)
    }
    fn publish(&self) -> io::Result<PathBuf> {
        let m = fs::symlink_metadata(&self.stage)?;
        if !self.expected_root() || !m.is_file() || m.len() == 0 || m.file_attributes() & 0x400 != 0
        {
            return Err(io::Error::other("invalid download result"));
        }
        let (stem, ext) = self
            .name
            .rsplit_once('.')
            .ok_or_else(|| io::Error::other("missing extension"))?;
        // hard_link creates the final entry atomically without replacing it and retains Zone.Identifier.
        for n in 0..1000 {
            let name = if n == 0 {
                self.name.clone()
            } else {
                format!("{stem} ({n}).{ext}")
            };
            let target = self.root.join(name);
            match fs::hard_link(&self.stage, &target) {
                Ok(()) => return Ok(target),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::other("no free filename"))
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        if self.expected_root() {
            let _ = fs::remove_file(&self.stage);
        }
    }
}

// Interrupted WebView2 operations report the URL but no result path. For two
// identical URLs, wait for the other completion before discarding unmatched stages.
#[derive(Default)]
struct Batch {
    items: Vec<Pending>,
    interrupted: usize,
}
#[derive(Default)]
struct Transfers {
    by_url: HashMap<u64, Batch>,
}
impl Transfers {
    #[cfg(test)]
    fn start(&mut self, key: u64, root: &Path, destination: &mut PathBuf) -> bool {
        self.start_with_history(None, "", key, root, destination)
    }
    fn start_with_history(
        &mut self,
        app: Option<&tauri::AppHandle>,
        account: &str,
        key: u64,
        root: &Path,
        destination: &mut PathBuf,
    ) -> bool {
        if self
            .by_url
            .values()
            .map(|batch| batch.items.len())
            .sum::<usize>()
            >= 16
        {
            return false;
        }
        let Ok(item) = Pending::new(root, destination) else {
            return false;
        };
        if app.is_some_and(|app| {
            super::product_store::start_download(app, &item.id, account, &item.name).is_err()
        }) {
            return false;
        }
        destination.clone_from(&item.stage);
        self.by_url.entry(key).or_default().items.push(item);
        true
    }
    #[cfg(test)]
    fn finish(&mut self, key: u64, path: Option<&Path>, success: bool) -> bool {
        self.finish_with_history(key, path, success)
            .is_some_and(|updates| updates.iter().any(|(_, state, _)| *state == "saved"))
    }
    fn finish_with_history(
        &mut self,
        key: u64,
        path: Option<&Path>,
        success: bool,
    ) -> Option<Vec<(String, &'static str, Option<PathBuf>)>> {
        let batch = self.by_url.get_mut(&key)?;
        if success {
            let index = batch
                .items
                .iter()
                .position(|item| Some(item.stage.as_path()) == path)?;
            let item = batch.items.swap_remove(index);
            let id = item.id.clone();
            let outcome = item.publish();
            let update = match outcome {
                Ok(path) => (id, "saved", Some(path)),
                Err(_) => (id, "failed", None),
            };
            if batch.items.is_empty() || batch.interrupted >= batch.items.len() {
                self.by_url.remove(&key);
            }
            Some(vec![update])
        } else {
            batch.interrupted += 1;
            let updates = batch
                .items
                .iter()
                .map(|item| (item.id.clone(), "unknown", None))
                .collect();
            if batch.interrupted >= batch.items.len() {
                self.by_url.remove(&key);
            }
            Some(updates)
        }
    }
}
pub(super) fn handler(account: String, tab: String) -> impl Fn(Webview, DownloadEvent<'_>) -> bool {
    let transfers = Mutex::new(Transfers::default());
    let keys = RandomState::new();
    move |view, event| {
        let app = view.app_handle();
        if !registry::lock(app).is_ok_and(|r| r.tab(&account, &tab).is_ok()) {
            return false;
        };
        let (ok, code, message) = match event {
            DownloadEvent::Requested { url, destination } => {
                let ok = allowed_url(&url)
                    && download_folder(app).is_ok_and(|root| {
                        transfers.lock().is_ok_and(|mut transfers| {
                            transfers.start_with_history(
                                Some(app),
                                &account,
                                keys.hash_one(&url),
                                &root,
                                destination,
                            )
                        })
                    });
                if ok {
                    return true;
                }
                (
                    false,
                    "download_denied",
                    "网页下载未开始；请检查来源、下载目录是否存在以及写入权限",
                )
            }
            DownloadEvent::Finished { url, path, success } => {
                let Some(updates) = transfers.lock().ok().and_then(|mut transfers| {
                    transfers.finish_with_history(keys.hash_one(&url), path.as_deref(), success)
                }) else {
                    return false;
                };
                let mut saved = false;
                let mut unknown = false;
                let mut history_failed = false;
                for (id, state, path) in updates {
                    saved |= state == "saved";
                    unknown |= state == "unknown";
                    history_failed |=
                        super::product_store::finish_download(app, &id, path, state).is_err();
                }
                if saved && history_failed {
                    (
                        false,
                        "download_history_unavailable",
                        "文件已保存，但本机历史更新失败；请先检查下载目录，避免重复下载",
                    )
                } else if saved {
                    (true, "download_saved", "网页下载已保存到设置的文件夹")
                } else if unknown {
                    (false, "download_unknown", "下载结果未确认；不会自动重试")
                } else {
                    (
                        false,
                        "download_failed",
                        "下载未完成或无法安全保存；请选择支持硬链接的本地文件夹",
                    )
                }
            }
            _ => return false,
        };
        if let Ok(mut r) = registry::lock(app) {
            r.diagnostic(Some(&account), code, message);
            r.changed();
        }
        let _ = views::emit(app);
        ok
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::{
        model::{DownloadDirectory, Settings},
        storage,
    };

    #[test]
    fn download_scope_and_safe_leaf() {
        for url in ["https://example.test/a", "blob:https://example.test/id"] {
            assert!(allowed_url(&Url::parse(url).unwrap()));
        }
        for url in [
            "file:///C:/x",
            "data:text/plain,x",
            "blob:null/id",
            "https://me:secret@example.test/",
        ] {
            assert!(!allowed_url(&Url::parse(url).unwrap()));
        }
        assert_eq!(
            filename(Path::new(r"C:\untrusted\..\image.png")),
            "image.png"
        );
        assert_eq!(filename(Path::new("NUL.txt")), "download-NUL.txt");
        for name in ["report.docx", "budget.xlsx", "deck.pptx"] {
            assert_eq!(filename(Path::new(name)), name);
        }
        assert_eq!(filename(Path::new("report.exe")), "report.exe.download");
        assert_eq!(filename(Path::new("desktop.ini")), "desktop.ini.download");
        assert_eq!(
            filename(Path::new("image.png:stream")),
            "image.png_stream.download"
        );
    }

    #[test]
    fn validates_staged_completion_and_never_clobbers() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let original = root.join("image.png");
        fs::write(&original, b"existing").unwrap();
        let mut t = Transfers::default();
        let start = |t: &mut Transfers| {
            let mut p = PathBuf::from(r"C:\elsewhere\image.png");
            assert!(t.start(1, &root, &mut p));
            p
        };
        let a = start(&mut t);
        let b = start(&mut t);
        let c = start(&mut t);
        assert_ne!(a, b);
        assert!(!t.finish(1, None, false));
        assert!(!t.finish(1, Some(&original), true));
        assert!(!t.finish(2, Some(&b), true));
        fs::write(&b, b"complete").unwrap();
        assert!(t.finish(1, Some(&b), true));
        assert!(!t.finish(1, Some(&c), true)); // empty
        assert!(!a.exists() && !b.exists() && !c.exists());
        assert_eq!(fs::read(original).unwrap(), b"existing");
        assert_eq!(fs::read(root.join("image (1).png")).unwrap(), b"complete");
        assert!(t.by_url.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn download_directory_round_trip() {
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let settings = Settings {
            download_directory: DownloadDirectory::Documents,
            ..Default::default()
        };
        storage::save_settings(&root, &settings).unwrap();
        assert_eq!(
            storage::load_settings(&root).unwrap().download_directory,
            DownloadDirectory::Documents
        );
        fs::remove_dir_all(root).unwrap();
    }
}
