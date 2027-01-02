#![forbid(unsafe_code)]

use tauri::Manager;

mod browser;
mod creative;
mod feature_store;
#[cfg(windows)]
mod single_instance;
mod updater;

fn trusted_shell(label: &str, url: &tauri::Url) -> bool {
    if label != "shell" {
        return false;
    }
    let bundled = (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"));
    let dev = cfg!(debug_assertions)
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(1420);
    bundled || dev
}

fn authorize(webview: &tauri::Webview) -> Result<(), browser::AppError> {
    let trusted = webview
        .url()
        .is_ok_and(|url| trusted_shell(webview.label(), &url));
    if trusted {
        Ok(())
    } else {
        // This guard complements the capability ACL; remote content must never manage views.
        Err(browser::AppError {
            code: "forbidden",
            safe_message: "远程网页无权管理工作台".into(),
            retryable: false,
        })
    }
}

#[tauri::command]
async fn workspace_snapshot(
    app: tauri::AppHandle,
    webview: tauri::Webview,
) -> Result<browser::Snapshot, browser::AppError> {
    authorize(&webview)?;
    browser::snapshot(&app)
}

#[tauri::command]
async fn workspace_action(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    mut action: browser::Action,
) -> Result<browser::Snapshot, browser::AppError> {
    authorize(&webview)?;
    browser::prepare_download_picker(&app, &mut action).await?;
    // Dispatch may create WebViews and perform bounded proxy probes; keep blocking work off the async executor.
    tauri::async_runtime::spawn_blocking(move || browser::dispatch(&app, action))
        .await
        .map_err(|_| {
            browser::AppError::new("workspace_worker_unavailable", "无法执行工作区操作。")
        })?
}

#[tauri::command]
async fn workspace_layout(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    bounds: browser::ContentBounds,
) -> Result<(), browser::AppError> {
    authorize(&webview)?;
    browser::layout(&app, bounds)
}

#[tauri::command]
async fn workspace_layout_begin(
    app: tauri::AppHandle,
    webview: tauri::Webview,
) -> Result<u64, browser::AppError> {
    authorize(&webview)?;
    browser::begin_layout(&app)
}

#[tauri::command]
async fn audit_user_action(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    request: browser::AuditRequest,
) -> Result<browser::AuditRecord, browser::AppError> {
    authorize(&webview)?;
    tauri::async_runtime::spawn_blocking(move || browser::record_audit_action(&app, request))
        .await
        .map_err(|_| browser::AppError::new("audit_worker_unavailable", "无法写入本机操作审计"))?
}

#[tauri::command]
async fn audit_snapshot(
    app: tauri::AppHandle,
    webview: tauri::Webview,
) -> Result<browser::AuditSnapshot, browser::AppError> {
    authorize(&webview)?;
    Ok(browser::audit_snapshot(&app))
}

#[tauri::command]
async fn audit_clear(
    app: tauri::AppHandle,
    webview: tauri::Webview,
) -> Result<browser::AuditSnapshot, browser::AppError> {
    authorize(&webview)?;
    tauri::async_runtime::spawn_blocking(move || browser::clear_audit(&app))
        .await
        .map_err(|_| browser::AppError::new("audit_worker_unavailable", "无法删除本机操作审计"))?
}

fn restore_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_window("shell") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn install_tray(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::{
        menu::{Menu, MenuItem},
        tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    };
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or("application icon is unavailable")?;
    let show = MenuItem::with_id(app, "show", "显示工作台", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &exit])?;
    TrayIconBuilder::with_id("muse-multiple-tray")
        .icon(icon)
        .tooltip("Muse-multiple")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => restore_window(app),
            "exit" => {
                let _ = browser::record_audit_action(
                    app,
                    browser::AuditRequest {
                        action: "ui:tray-exit".into(),
                        outcome: browser::AuditOutcome::Requested,
                        error_code: None,
                        account_index: None,
                    },
                );
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    ..
                }
            ) {
                restore_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    let context = tauri::generate_context!();
    let probe_target = match browser::background::parse_mode(std::env::args()) {
        Ok(target) => target,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(2);
        }
    };
    let background = probe_target.is_some();
    let probe_load_wait = if background {
        match browser::background::parse_load_wait(std::env::args()) {
            Ok(wait) => wait,
            Err(message) => {
                eprintln!("{message}");
                std::process::exit(2);
            }
        }
    } else {
        std::time::Duration::from_secs(60)
    };
    #[cfg(not(windows))]
    if background {
        eprintln!("后台探测仅支持 Windows。");
        std::process::exit(2);
    }
    #[cfg(windows)]
    let (_instance_owner, wake) = match if background {
        single_instance::claim_quiet(&context.config().identifier)
    } else {
        single_instance::claim(&context.config().identifier)
    } {
        Ok(Some(events)) => events,
        Ok(None) => {
            if background {
                // Never wake or disturb the workspace the user already has open.
                eprintln!("已有工作台在运行；后台探测已退出。");
                std::process::exit(2);
            }
            return;
        }
        Err(error) => {
            eprintln!("无法检查已有工作台：{error}");
            std::process::exit(1);
        }
    };
    let result = tauri::Builder::default()
        .manage(creative::StudioState::default())
        .manage(browser::workdata_transfer::WorkdataState::default())
        .manage(browser::collaboration::DeliveryState::default())
        .manage(updater::UpdaterState::default())
        .register_uri_scheme_protocol("studio-media", creative::preview)
        .setup(move |app| {
            if let Some(target) = probe_target {
                // No frontend, no tray, no wake listener and never shown: only a hidden container for the probe views.
                tauri::window::WindowBuilder::new(app, "shell")
                    .visible(false)
                    .build()?;
                if browser::install(app).is_err() {
                    eprintln!("后台探测初始化失败；未创建任何账号视图。");
                    std::process::exit(2);
                }
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let exit_code = browser::background::run_cli(&handle, target, probe_load_wait);
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    std::process::exit(exit_code);
                });
                return Ok(());
            }
            let config = &app.config().app.windows[0];
            let mut window = tauri::WebviewWindowBuilder::from_config(app, config)?;
            if cfg!(debug_assertions)
                && std::env::var("MUSE_MULTIPLE_M0_DEBUG").as_deref() == Ok("1")
            {
                window = window.additional_browser_args("--remote-debugging-port=9224");
                if let Some(root) = std::env::var_os("MUSE_MULTIPLE_M0_DATA_DIR") {
                    window =
                        window.data_directory(std::path::PathBuf::from(root).join("shell-webview"));
                }
            }
            if let Some(icon) = app.default_window_icon() {
                window = window.icon(icon.clone())?;
            }
            // Do not expose an interactive HWND while WebView2 and the close handler are starting.
            let shell = window.visible(false).build()?;
            browser::install(app)?;
            if install_tray(app.handle()).is_err() {
                browser::tray_unavailable(app.handle());
            }
            #[cfg(windows)]
            single_instance::listen(wake, app.handle().clone())?;
            shell.show()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workspace_snapshot,
            audit_user_action,
            audit_snapshot,
            audit_clear,
            workspace_action,
            workspace_layout,
            workspace_layout_begin,
            browser::memory::memory_metrics_snapshot,
            creative::creative_generate_image,
            creative::creative_generate_video,
            creative::creative_generate_image_for_account,
            creative::creative_generate_video_for_account,
            creative::creative_get_task,
            creative::creative_recover_task,
            creative::creative_cancel_task,
            creative::creative_save_result,
            creative::creative_save_local_result,
            feature_store::proxy_pool_snapshot,
            feature_store::proxy_pool_save,
            feature_store::proxy_pool_delete,
            feature_store::proxy_pool_bind,
            feature_store::proxy_pool_unbind,
            feature_store::proxy_pool_test,
            feature_store::proxy_pool_refresh_route,
            feature_store::proxy_env_diagnostics,
            feature_store::merged_pools_snapshot,
            feature_store::merged_pool_save,
            feature_store::merged_pool_delete,
            feature_store::groups_snapshot,
            feature_store::group_save,
            feature_store::group_delete,
            feature_store::group_prepare_messages,
            feature_store::group_history_load,
            feature_store::group_history_save,
            feature_store::group_history_clear,
            feature_store::group_history_export_bundle,
            feature_store::group_history_open_export,
            browser::collaboration::group_delivery_prepare,
            browser::collaboration::group_delivery_send,
            browser::collaboration::group_room_send,
            browser::collaboration::group_room_observe,
            browser::product_store::account_organization_snapshot,
            browser::product_store::task_history_snapshot,
            browser::product_store::open_download_location,
            browser::product_store::export_redacted_diagnostics,
            browser::views::account_read_composer_draft,
            browser::workdata_transfer::workdata_device_summary,
            browser::workdata_transfer::workdata_pair,
            browser::workdata_transfer::workdata_revoke,
            browser::workdata_transfer::workdata_export,
            browser::workdata_transfer::workdata_preview,
            browser::workdata_transfer::workdata_import_confirm,
            browser::workdata_transfer::workdata_import_commit,
            browser::credential_vault::account_import_cookies,
            browser::credential_vault::credential_export_encrypted,
            browser::credential_vault::credential_import_encrypted,
            browser::proxy_configure_auth,
            updater::updater_download_verified,
            updater::updater_install_and_exit,
        ])
        .run(context);
    if let Err(error) = result {
        eprintln!("无法启动 Muse-multiple：{error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_views_cannot_manage_workspace_even_with_a_similar_label() {
        let remote = tauri::Url::parse("https://muse.ai/").unwrap();
        assert!(!trusted_shell("shell", &remote));
        assert!(!trusted_shell("tab-1", &remote));
        let bundled = tauri::Url::parse("http://tauri.localhost/").unwrap();
        assert!(!trusted_shell("tab-1", &bundled));
        assert!(trusted_shell("shell", &bundled));
    }

    #[test]
    fn arbitrary_local_origins_are_not_the_shell() {
        for url in [
            "http://localhost:1420/",
            "http://127.0.0.1:4317/",
            "http://tauri.localhost.attacker.example/",
        ] {
            assert!(!trusted_shell("shell", &tauri::Url::parse(url).unwrap()));
        }
    }
}
