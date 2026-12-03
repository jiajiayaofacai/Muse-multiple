fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "workspace_snapshot",
            "workspace_action",
            "workspace_layout",
            "workspace_layout_begin",
            "creative_generate_image",
            "creative_generate_video",
            "creative_get_task",
            "creative_save_result",
            "creative_save_local_result",
            "proxy_pool_snapshot",
            "proxy_pool_save",
            "proxy_pool_delete",
            "proxy_pool_bind",
            "proxy_pool_unbind",
            "proxy_pool_test",
            "proxy_pool_refresh_route",
            "groups_snapshot",
            "group_save",
            "group_delete",
            "group_prepare_messages",
        ]),
    ))
    .expect("Tauri build configuration must be valid");
}
