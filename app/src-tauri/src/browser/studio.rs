//! Studio views are not tabs: they have no opener, layout slot or shell capability.
use super::{AppError, BrowserState, busy, registry, storage};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewBuilder, WebviewUrl,
    webview::NewWindowResponse,
};

pub(crate) fn valid_thread_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.eq_ignore_ascii_case("new")
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

pub(crate) fn thread_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("muse.ai")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (url.path() == "/thread/new"
            || url
                .path()
                .strip_prefix("/thread/")
                .is_some_and(valid_thread_id))
}

fn recovery_navigation(url: &Url, path: &str, invalidated: &AtomicBool) -> bool {
    if invalidated.load(Ordering::Acquire) {
        return false;
    }
    let accepted =
        thread_url(url) && url.path() == path && url.query().is_none() && url.fragment().is_none();
    if !accepted {
        invalidated.store(true, Ordering::Release);
    }
    accepted
}

// Selection and registration share the operation lock with account deletion.
pub(crate) fn with_accounts<T>(
    app: &AppHandle,
    f: impl FnOnce(Vec<String>) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let state = app.state::<BrowserState>();
    let _operation = state.operation.try_lock().map_err(|_| busy())?;
    let accounts = registry::lock(app)?
        .snapshot
        .accounts
        .iter()
        .map(|a| a.id.clone())
        .collect();
    f(accounts)
}

pub(crate) fn open(app: &AppHandle, owner: &str, label: &str) -> Result<Webview, AppError> {
    let target = Url::parse("https://muse.ai/thread/new")
        .map_err(|_| AppError::new("creative_route", "生成页面地址无效。"))?;
    open_at(app, owner, label, target, thread_url)
}

pub(crate) fn open_thread(
    app: &AppHandle,
    owner: &str,
    label: &str,
    thread_id: &str,
    invalidated: Arc<AtomicBool>,
) -> Result<Webview, AppError> {
    if !valid_thread_id(thread_id) {
        return Err(AppError::new(
            "creative_recovery_unavailable",
            "原 Muse 线程标识无效，无法只读恢复。",
        ));
    }
    let path = format!("/thread/{thread_id}");
    let target = Url::parse(&format!("https://muse.ai{path}"))
        .map_err(|_| AppError::new("creative_route", "原 Muse 线程地址无效。"))?;
    open_at(app, owner, label, target, move |url| {
        recovery_navigation(url, &path, &invalidated)
    })
}

fn open_at(
    app: &AppHandle,
    owner: &str,
    label: &str,
    target: Url,
    allow_navigation: impl Fn(&Url) -> bool + Send + 'static,
) -> Result<Webview, AppError> {
    if !cfg!(windows) {
        return Err(AppError::new(
            "creative_platform",
            "创意台目前仅支持 Windows WebView2。",
        ));
    }
    let state = app.state::<BrowserState>();
    let directory = storage::profile(&state.root, owner)?;
    let builder = WebviewBuilder::new(label, WebviewUrl::External(target))
        .data_directory(directory)
        .focused(false)
        .disable_drag_drop_handler()
        .on_navigation(allow_navigation)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false);
    let account_proxy = crate::feature_store::proxy_url_for_account(app, owner, None)?;
    let has_account_proxy = account_proxy.is_some();
    let builder = match account_proxy {
        Some(proxy) => builder.proxy_url(proxy),
        None => builder,
    };
    #[cfg(windows)]
    let builder = {
        let debug =
            cfg!(debug_assertions) && std::env::var("MUSE_MULTIPLE_M0_DEBUG").as_deref() == Ok("1");
        if has_account_proxy {
            builder
        } else {
            match super::logic::browser_args(&state.startup_proxy, debug) {
                Some(args) => builder.additional_browser_args(&args),
                None => builder,
            }
        }
    };
    let window = app
        .get_window("shell")
        .ok_or_else(|| AppError::new("shell_missing", "工作台窗口不存在。"))?;
    // Keep normal document layout even though this worker is outside the visible client area.
    window
        .add_child(
            builder,
            LogicalPosition::new(-10000., -10000.),
            LogicalSize::new(1000., 750.),
        )
        .map_err(AppError::native)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_navigation_is_exact_and_a_rejected_navigation_invalidates_the_worker() {
        let path = "/thread/thread_a-1";
        let original = Url::parse("https://muse.ai/thread/thread_a-1").unwrap();
        let invalidated = AtomicBool::new(false);
        assert!(recovery_navigation(&original, path, &invalidated));
        for url in [
            "https://muse.ai/thread/new",
            "https://muse.ai/thread/another",
            "https://muse.ai/thread/thread_a-1?other=1",
            "https://muse.ai/thread/thread_a-1#other",
            "https://muse.ai/thread/thread_a-1/",
            "https://muse.ai/login",
            "https://muse.ai.evil.invalid/thread/thread_a-1",
        ] {
            let invalidated = AtomicBool::new(false);
            assert!(!recovery_navigation(
                &Url::parse(url).unwrap(),
                path,
                &invalidated
            ));
            assert!(invalidated.load(Ordering::Acquire));
            assert!(!recovery_navigation(&original, path, &invalidated));
        }
    }
}
