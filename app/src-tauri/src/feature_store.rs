use crate::{
    authorize,
    browser::{self, AppError},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Webview};

const VERSION: u32 = 1;
const MAX_BYTES: usize = 65_536;
const PROBE_TIMEOUT: Duration = Duration::from_millis(1200);
const PROXY_ROUTE_TTL_MILLIS: u64 = 120_000;
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FeatureStore {
    version: u32,
    #[serde(default)]
    revision: u64,
    #[serde(default)]
    proxy_pools: Vec<ProxyPool>,
    #[serde(default)]
    proxy_routes: Vec<AccountProxyRoute>,
    #[serde(default)]
    groups: Vec<CollaborationGroup>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyNode {
    pub id: String,
    pub label: String,
    pub scheme: String,
    pub host: String,
    pub port: u16,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyPool {
    pub id: String,
    pub name: String,
    pub nodes: Vec<ProxyNode>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountProxyRoute {
    pub account_id: String,
    pub pool_id: Option<String>,
    pub selected_node_id: Option<String>,
    pub state: String,
    pub checked_at: Option<u64>,
    pub safe_message: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyPoolSnapshot {
    pub revision: u64,
    pub pools: Vec<ProxyPool>,
    pub routes: Vec<AccountProxyRoute>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyNodeResult {
    pub node_id: String,
    pub reachable: bool,
    pub latency_ms: Option<u64>,
    pub message: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CollaborationMember {
    pub account_id: String,
    pub role: String,
}
fn default_group_columns() -> u8 {
    2
}

pub(crate) fn valid_thread_path(path: &str) -> bool {
    let Some(id) = path.strip_prefix("/thread/") else {
        return false;
    };
    !id.is_empty()
        && id.len() <= 128
        && !id.eq_ignore_ascii_case("new")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CollaborationGroup {
    pub id: String,
    pub name: String,
    pub members: Vec<CollaborationMember>,
    pub shared_context: String,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub member_threads: HashMap<String, String>,
    #[serde(default = "default_group_columns")]
    pub columns: u8,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMessagePreview {
    pub account_id: String,
    pub account_name: String,
    pub role: String,
    pub prompt: String,
}

fn error(code: &'static str, message: impl Into<String>, retryable: bool) -> AppError {
    AppError {
        code,
        safe_message: message.into(),
        retryable,
    }
}
fn load(app: &AppHandle) -> Result<FeatureStore, AppError> {
    let root = browser::feature_root(app)?;
    let path = root.join("feature-store.json");
    let bytes = match std::fs::symlink_metadata(&path) {
        Ok(metadata) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    return Err(error(
                        "feature_store_path",
                        "本机功能数据路径不受支持。",
                        false,
                    ));
                }
            }
            if metadata.file_type().is_symlink()
                || !metadata.is_file()
                || metadata.len() > MAX_BYTES as u64
            {
                return Err(error(
                    "feature_store_path",
                    "本机功能数据文件无效；未覆盖。",
                    false,
                ));
            }
            let file = std::fs::File::open(path)
                .map_err(|_| error("feature_store_io", "无法读取本机功能数据。", true))?;
            let mut bytes = Vec::new();
            file.take((MAX_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
                .map_err(|_| error("feature_store_io", "无法读取本机功能数据。", true))?;
            if bytes.len() > MAX_BYTES {
                return Err(error(
                    "feature_store_limit",
                    "本机功能数据超过大小限制；未覆盖。",
                    false,
                ));
            }
            bytes
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(FeatureStore {
                version: VERSION,
                ..FeatureStore::default()
            });
        }
        Err(_) => return Err(error("feature_store_io", "无法读取本机功能数据。", true)),
    };
    let store: FeatureStore = serde_json::from_slice(&bytes).map_err(|_| {
        error(
            "feature_store_invalid",
            "本机功能数据格式无效；未覆盖。",
            false,
        )
    })?;
    if store.version != VERSION {
        return Err(error(
            "feature_store_version",
            "本机功能数据版本不受支持；未覆盖。",
            false,
        ));
    }
    Ok(store)
}
fn save(app: &AppHandle, store: &mut FeatureStore) -> Result<(), AppError> {
    store.version = VERSION;
    store.revision = store.revision.saturating_add(1);
    let bytes = serde_json::to_vec(store)
        .map_err(|_| error("feature_store_encode", "无法保存本机功能数据。", true))?;
    if bytes.len() > MAX_BYTES {
        return Err(error(
            "feature_store_limit",
            "本机功能数据超过大小限制。",
            false,
        ));
    }
    browser::save_feature_store(app, &bytes)
}
fn snapshot(store: FeatureStore) -> ProxyPoolSnapshot {
    ProxyPoolSnapshot {
        revision: store.revision,
        pools: store.proxy_pools,
        routes: store.proxy_routes,
    }
}
fn shell(webview: &Webview) -> Result<(), AppError> {
    authorize(webview)
}
fn valid_text(value: &str, max: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= max
        && !value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}
fn account_exists(app: &AppHandle, id: &str) -> Result<bool, AppError> {
    Ok(browser::snapshot(app)?
        .accounts
        .iter()
        .any(|account| account.id == id))
}
fn account_has_views(app: &AppHandle, id: &str) -> Result<bool, AppError> {
    browser::account_has_views(app, id)
}
fn ensure_no_views(app: &AppHandle, id: &str) -> Result<(), AppError> {
    if account_has_views(app, id)? || crate::creative::account_busy(app, id)? {
        return Err(error(
            "proxy_route_has_views",
            "此账号仍有网页或创意任务；为避免同一账号使用不同线路，请先等待任务结束并手动关闭全部标签。",
            false,
        ));
    }
    Ok(())
}
fn validate_node(node: &ProxyNode) -> bool {
    if !browser::valid_uuid(&node.id)
        || !valid_text(&node.label, 48)
        || !valid_text(&node.host, 253)
        || node.host.chars().any(char::is_whitespace)
        || node
            .host
            .chars()
            .any(|c| matches!(c, '/' | '\\' | '@' | '?' | '#' | '%'))
        || node.port == 0
        || !matches!(node.scheme.as_str(), "http" | "socks5")
    {
        return false;
    }
    let host = if node.host.contains(':') {
        format!("[{}]", node.host)
    } else {
        node.host.clone()
    };
    tauri::Url::parse(&format!("http://{host}:{}/", node.port)).is_ok_and(|url| {
        url.host_str().is_some() && url.username().is_empty() && url.password().is_none()
    })
}
fn rotate_nodes<'a>(
    nodes: &'a [ProxyNode],
    previous: Option<&str>,
) -> impl Iterator<Item = &'a ProxyNode> {
    let start = previous
        .and_then(|id| nodes.iter().position(|node| node.id == id))
        .map_or(0, |index| (index + 1) % nodes.len());
    (0..nodes.len()).map(move |offset| &nodes[(start + offset) % nodes.len()])
}

pub(crate) fn proxy_url_for_account(
    app: &AppHandle,
    account_id: &str,
    creating_tab: Option<&str>,
) -> Result<Option<tauri::Url>, AppError> {
    let _operation = browser::feature_operation(app)?;
    let mut store = load(app)?;
    let Some(route_index) = store
        .proxy_routes
        .iter()
        .position(|route| route.account_id == account_id)
    else {
        return Ok(None);
    };
    let route = store.proxy_routes[route_index].clone();
    let pool_id = route.pool_id.as_deref().ok_or_else(|| {
        error(
            "proxy_route_unavailable",
            "账号代理绑定无效；新网页已阻止直连。",
            false,
        )
    })?;
    let pool = store
        .proxy_pools
        .iter()
        .find(|pool| pool.id == pool_id)
        .cloned()
        .ok_or_else(|| {
            error(
                "proxy_route_unavailable",
                "账号代理池不存在；新网页已阻止直连。",
                false,
            )
        })?;
    if pool.nodes.is_empty()
        || pool.nodes.len() > 8
        || pool.nodes.iter().any(|node| !validate_node(node))
    {
        return Err(error(
            "proxy_route_unavailable",
            "账号代理池无有效线路；新网页已阻止直连。",
            false,
        ));
    }
    let fresh = route.state == "ready"
        && route.checked_at.is_some_and(|checked| {
            browser::now().saturating_sub(checked) <= PROXY_ROUTE_TTL_MILLIS
        });
    if !fresh {
        let has_other_views = browser::snapshot(app)?
            .tabs
            .iter()
            .any(|tab| tab.account_id == account_id && Some(tab.id.as_str()) != creating_tab);
        if has_other_views || crate::creative::account_busy(app, account_id)? {
            return Err(error(
                "proxy_route_unavailable",
                "账号线路检查已过期或不可用；为避免同账号混用线路，新网页已阻止直连。请先等待任务结束并关闭该账号其它标签，再检查线路。",
                true,
            ));
        }
        let ordered = rotate_nodes(&pool.nodes, route.selected_node_id.as_deref());
        let mut selected = None;
        for node in ordered {
            if probe_node(node.clone()).reachable {
                selected = Some(node.clone());
                break;
            }
        }
        let Some(node) = selected else {
            store.proxy_routes[route_index].selected_node_id = None;
            store.proxy_routes[route_index].state = "unavailable".into();
            store.proxy_routes[route_index].checked_at = Some(browser::now());
            store.proxy_routes[route_index].safe_message =
                Some("代理池全部线路不可用；新网页已阻止直连。".into());
            save(app, &mut store)?;
            return Err(error(
                "proxy_route_unavailable",
                "代理池全部线路不可用；新网页已阻止直连。",
                true,
            ));
        };
        store.proxy_routes[route_index].selected_node_id = Some(node.id.clone());
        store.proxy_routes[route_index].state = "ready".into();
        store.proxy_routes[route_index].checked_at = Some(browser::now());
        store.proxy_routes[route_index].safe_message =
            Some("创建新网页前已自动选择可用代理隧道；不证明最终出口或 Muse 登录。".into());
        save(app, &mut store)?;
    }
    let selected_id = store.proxy_routes[route_index]
        .selected_node_id
        .as_deref()
        .ok_or_else(|| {
            error(
                "proxy_route_unavailable",
                "账号代理节点未选定；新网页已阻止直连。",
                false,
            )
        })?;
    let node = pool
        .nodes
        .iter()
        .find(|node| node.id == selected_id && validate_node(node))
        .ok_or_else(|| {
            error(
                "proxy_route_unavailable",
                "账号代理节点无效；新网页已阻止直连。",
                false,
            )
        })?;
    let host = if node.host.contains(':') {
        format!("[{}]", node.host)
    } else {
        node.host.clone()
    };
    let url =
        tauri::Url::parse(&format!("{}://{}:{}", node.scheme, host, node.port)).map_err(|_| {
            error(
                "proxy_route_unavailable",
                "账号代理地址无效；新网页已阻止直连。",
                false,
            )
        })?;
    Ok(Some(url))
}

#[tauri::command]
pub async fn proxy_pool_snapshot(
    webview: Webview,
    app: AppHandle,
) -> Result<ProxyPoolSnapshot, AppError> {
    shell(&webview)?;
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    Ok(snapshot(load(&app)?))
}
#[tauri::command]
pub async fn proxy_pool_save(
    webview: Webview,
    app: AppHandle,
    pool: ProxyPool,
) -> Result<ProxyPoolSnapshot, AppError> {
    shell(&webview)?;
    if !browser::valid_uuid(&pool.id)
        || !valid_text(&pool.name, 48)
        || pool.nodes.is_empty()
        || pool.nodes.len() > 8
    {
        return Err(error(
            "proxy_pool_invalid",
            "代理池名称、编号或节点数量无效。",
            false,
        ));
    }
    let mut seen = HashSet::new();
    if pool
        .nodes
        .iter()
        .any(|node| !validate_node(node) || !seen.insert(node.id.as_str()))
    {
        return Err(error(
            "proxy_node_invalid",
            "代理节点格式无效；仅支持不含账号密码的 HTTP 或 SOCKS5 地址。",
            false,
        ));
    }
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    let mut store = load(&app)?;
    let changed = store
        .proxy_pools
        .iter()
        .find(|item| item.id == pool.id)
        .is_some_and(|existing| existing != &pool);
    if changed {
        for route in store
            .proxy_routes
            .iter()
            .filter(|route| route.pool_id.as_deref() == Some(pool.id.as_str()))
        {
            ensure_no_views(&app, &route.account_id)?;
        }
        for route in store
            .proxy_routes
            .iter_mut()
            .filter(|route| route.pool_id.as_deref() == Some(pool.id.as_str()))
        {
            route.selected_node_id = None;
            route.state = "unassigned".into();
            route.checked_at = None;
            route.safe_message =
                Some("代理池内容已更改，需要重新检查线路；新网页已阻止直连。".into());
        }
    }
    if let Some(existing) = store.proxy_pools.iter_mut().find(|item| item.id == pool.id) {
        *existing = pool;
    } else {
        store.proxy_pools.push(pool);
    }
    save(&app, &mut store)?;
    Ok(snapshot(store))
}
#[tauri::command]
pub async fn proxy_pool_delete(
    webview: Webview,
    app: AppHandle,
    pool_id: String,
) -> Result<ProxyPoolSnapshot, AppError> {
    shell(&webview)?;
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    let mut store = load(&app)?;
    if store
        .proxy_routes
        .iter()
        .any(|route| route.pool_id.as_deref() == Some(pool_id.as_str()))
    {
        return Err(error(
            "proxy_pool_bound",
            "此代理池仍绑定账号；请先明确解除账号绑定，再删除代理池。",
            false,
        ));
    }
    store.proxy_pools.retain(|pool| pool.id != pool_id);
    save(&app, &mut store)?;
    Ok(snapshot(store))
}
#[tauri::command]
pub async fn proxy_pool_bind(
    webview: Webview,
    app: AppHandle,
    account_id: String,
    pool_id: String,
) -> Result<ProxyPoolSnapshot, AppError> {
    shell(&webview)?;
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    if !account_exists(&app, &account_id)? {
        return Err(error("account_not_found", "账号不存在。", false));
    }
    ensure_no_views(&app, &account_id)?;
    let mut store = load(&app)?;
    if !store.proxy_pools.iter().any(|pool| pool.id == pool_id) {
        return Err(error("proxy_pool_not_found", "代理池不存在。", false));
    }
    if let Some(route) = store
        .proxy_routes
        .iter_mut()
        .find(|route| route.account_id == account_id)
    {
        route.pool_id = Some(pool_id);
        route.selected_node_id = None;
        route.state = "unassigned".into();
        route.checked_at = None;
        route.safe_message = Some("尚未检查代理线路；新网页将阻止直连。".into());
    } else {
        store.proxy_routes.push(AccountProxyRoute {
            account_id: account_id.clone(),
            pool_id: Some(pool_id),
            selected_node_id: None,
            state: "unassigned".into(),
            checked_at: None,
            safe_message: Some("尚未检查代理线路；新网页将阻止直连。".into()),
        });
    }
    save(&app, &mut store)?;
    browser::clear_region_cooldown_for_account(&app, &account_id);
    Ok(snapshot(store))
}
#[tauri::command]
pub async fn proxy_pool_unbind(
    webview: Webview,
    app: AppHandle,
    account_id: String,
) -> Result<ProxyPoolSnapshot, AppError> {
    shell(&webview)?;
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    if !account_exists(&app, &account_id)? {
        return Err(error("account_not_found", "账号不存在。", false));
    }
    ensure_no_views(&app, &account_id)?;
    let mut store = load(&app)?;
    store
        .proxy_routes
        .retain(|route| route.account_id != account_id);
    save(&app, &mut store)?;
    browser::clear_region_cooldown_for_account(&app, &account_id);
    Ok(snapshot(store))
}

fn resolve_proxy(node: &ProxyNode) -> Result<SocketAddr, ()> {
    if !validate_node(node) {
        return Err(());
    }
    format!(
        "{}:{}",
        if node.host.contains(':') {
            format!("[{}]", node.host)
        } else {
            node.host.clone()
        },
        node.port
    )
    .to_socket_addrs()
    .map_err(|_| ())?
    .next()
    .ok_or(())
}
fn probe_remaining(deadline: Instant) -> Result<Duration, ()> {
    let remaining = deadline.checked_duration_since(Instant::now()).ok_or(())?;
    if remaining.is_zero() {
        Err(())
    } else {
        Ok(remaining)
    }
}
fn read_probe_bytes(
    stream: &mut TcpStream,
    mut buffer: &mut [u8],
    deadline: Instant,
) -> Result<(), ()> {
    while !buffer.is_empty() {
        stream
            .set_read_timeout(Some(probe_remaining(deadline)?))
            .map_err(|_| ())?;
        match stream.read(buffer) {
            Ok(0) => return Err(()),
            Ok(read) => buffer = &mut buffer[read..],
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(()),
        }
    }
    Ok(())
}
fn read_http_status(stream: &mut TcpStream, deadline: Instant) -> Result<String, ()> {
    let mut status = Vec::with_capacity(64);
    while status.len() < 128 {
        let mut byte = [0; 1];
        read_probe_bytes(stream, &mut byte, deadline)?;
        if byte[0] == b'\n' {
            return String::from_utf8(status).map_err(|_| ());
        }
        if byte[0] != b'\r' {
            status.push(byte[0]);
        }
    }
    Err(())
}
fn probe_node(node: ProxyNode) -> ProxyNodeResult {
    let start = Instant::now();
    let deadline = start + PROBE_TIMEOUT;
    let result = (|| {
        let address = resolve_proxy(&node)?;
        let mut stream =
            TcpStream::connect_timeout(&address, probe_remaining(deadline)?).map_err(|_| ())?;
        stream
            .set_write_timeout(Some(probe_remaining(deadline)?))
            .map_err(|_| ())?;
        if node.scheme == "http" {
            stream.write_all(b"CONNECT muse.ai:443 HTTP/1.1\r\nHost: muse.ai:443\r\nProxy-Connection: close\r\n\r\n").map_err(|_| ())?;
            let status = read_http_status(&mut stream, deadline)?;
            if !(status.starts_with("HTTP/1.0 2") || status.starts_with("HTTP/1.1 2")) {
                return Err(());
            }
        } else {
            stream
                .set_write_timeout(Some(probe_remaining(deadline)?))
                .map_err(|_| ())?;
            stream.write_all(&[5, 1, 0]).map_err(|_| ())?;
            let mut greeting = [0; 2];
            read_probe_bytes(&mut stream, &mut greeting, deadline)?;
            if greeting != [5, 0] {
                return Err(());
            }
            let host = b"muse.ai";
            let mut request = vec![5, 1, 0, 3, host.len() as u8];
            request.extend_from_slice(host);
            request.extend_from_slice(&443u16.to_be_bytes());
            stream
                .set_write_timeout(Some(probe_remaining(deadline)?))
                .map_err(|_| ())?;
            stream.write_all(&request).map_err(|_| ())?;
            let mut response = [0; 4];
            read_probe_bytes(&mut stream, &mut response, deadline)?;
            if response[0] != 5
                || response[1] != 0
                || response[2] != 0
                || !matches!(response[3], 1 | 3 | 4)
            {
                return Err(());
            }
        }
        Ok(())
    })();
    let reachable = result.is_ok();
    ProxyNodeResult {
        node_id: node.id,
        reachable,
        latency_ms: reachable.then(|| start.elapsed().as_millis() as u64),
        message: if reachable {
            "代理已建立到 Muse HTTPS 端口的隧道；未验证最终出口或登录状态。"
        } else {
            "代理端口、协议握手或 Muse HTTPS 隧道不可用。"
        }
        .into(),
    }
}
#[tauri::command]
pub async fn proxy_pool_test(
    webview: Webview,
    nodes: Vec<ProxyNode>,
) -> Result<Vec<ProxyNodeResult>, AppError> {
    shell(&webview)?;
    if nodes.len() > 8 || nodes.iter().any(|node| !validate_node(node)) {
        return Err(error(
            "proxy_pool_limit",
            "节点格式无效；一次最多检查 8 个不含账号密码的节点。",
            false,
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        nodes.into_iter().map(probe_node).collect::<Vec<_>>()
    })
    .await
    .map_err(|_| error("proxy_test_failed", "代理检查未完成。", true))
}
#[tauri::command]
pub async fn proxy_pool_refresh_route(
    webview: Webview,
    app: AppHandle,
    account_id: String,
) -> Result<ProxyPoolSnapshot, AppError> {
    shell(&webview)?;
    let (revision, pool, previous_node) = {
        let _operation = browser::feature_operation(&app)?;
        if !account_exists(&app, &account_id)? {
            return Err(error("account_not_found", "账号不存在。", false));
        }
        ensure_no_views(&app, &account_id)?;
        let store = load(&app)?;
        let route = store
            .proxy_routes
            .iter()
            .find(|route| route.account_id == account_id)
            .ok_or_else(|| error("proxy_route_unassigned", "请先为账号绑定代理池。", false))?;
        let pool_id = route
            .pool_id
            .as_deref()
            .ok_or_else(|| error("proxy_route_unassigned", "请先为账号绑定代理池。", false))?;
        let pool = store
            .proxy_pools
            .iter()
            .find(|pool| pool.id == pool_id)
            .cloned()
            .ok_or_else(|| error("proxy_pool_not_found", "代理池不存在。", false))?;
        if pool.nodes.is_empty()
            || pool.nodes.len() > 8
            || pool.nodes.iter().any(|node| !validate_node(node))
        {
            return Err(error(
                "proxy_pool_invalid",
                "代理池节点无效；未执行选路。",
                false,
            ));
        }
        (store.revision, pool, route.selected_node_id.clone())
    };
    let nodes = pool.nodes.clone();
    let checked = tauri::async_runtime::spawn_blocking(move || {
        nodes.into_iter().map(probe_node).collect::<Vec<_>>()
    })
    .await
    .map_err(|_| error("proxy_test_failed", "代理检查未完成。", true))?;
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    ensure_no_views(&app, &account_id)?;
    let mut store = load(&app)?;
    if store.revision != revision {
        return Err(error(
            "proxy_route_changed",
            "代理池在检查期间已更新；请重新检查。",
            true,
        ));
    }
    let checked_at = browser::now();
    let next = rotate_nodes(&pool.nodes, previous_node.as_deref()).find(|node| {
        checked
            .iter()
            .any(|result| result.node_id == node.id && result.reachable)
    });
    let route = store
        .proxy_routes
        .iter_mut()
        .find(|route| route.account_id == account_id)
        .ok_or_else(|| {
            error(
                "proxy_route_changed",
                "账号代理绑定已变化；请重新检查。",
                true,
            )
        })?;
    route.selected_node_id = next.map(|node| node.id.clone());
    route.state = if next.is_some() {
        "ready"
    } else {
        "unavailable"
    }
    .into();
    route.checked_at = Some(checked_at);
    route.safe_message = Some(if next.is_some() {
        "已选用通过 Muse HTTPS 隧道检查的线路；不代表最终出口或登录状态已确认。".into()
    } else {
        "代理池全部线路不可用；新网页将阻止直连。".into()
    });
    save(&app, &mut store)?;
    Ok(snapshot(store))
}

#[tauri::command]
pub async fn groups_snapshot(
    webview: Webview,
    app: AppHandle,
) -> Result<Vec<CollaborationGroup>, AppError> {
    shell(&webview)?;
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    Ok(load(&app)?.groups)
}
#[tauri::command]
pub async fn group_save(
    webview: Webview,
    app: AppHandle,
    mut group: CollaborationGroup,
) -> Result<Vec<CollaborationGroup>, AppError> {
    shell(&webview)?;
    if !browser::valid_uuid(&group.id)
        || !valid_text(&group.name, 64)
        || group.shared_context.chars().count() > 8000
        || group
            .shared_context
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || group.members.is_empty()
        || group.members.len() > 30
    {
        return Err(error("group_invalid", "协作组资料无效。", false));
    }
    let mut ids = HashSet::new();
    for member in &group.members {
        if !browser::valid_uuid(&member.account_id)
            || !account_exists(&app, &member.account_id)?
            || !ids.insert(member.account_id.as_str())
            || member.role.chars().count() > 120
            || member
                .role
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        {
            return Err(error(
                "group_member_invalid",
                "协作组成员无效；请仅选择本机已添加账号。",
                false,
            ));
        }
    }
    if !matches!(group.columns, 2 | 3) {
        return Err(error("group_invalid", "群聊列数仅支持 2 或 3。", false));
    }
    if group.member_threads.len() > 30
        || group
            .member_threads
            .iter()
            .any(|(acc_id, path)| !ids.contains(acc_id.as_str()) || !valid_thread_path(path))
    {
        return Err(error(
            "group_invalid",
            "群聊成员线程映射无效；仅允许保存本群成员的 Muse 旁聊路径。",
            false,
        ));
    }
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    for member in &group.members {
        if !account_exists(&app, &member.account_id)? {
            return Err(error("account_not_found", "协作组成员已被移除。", false));
        }
    }
    let mut store = load(&app)?;
    let now = browser::now();
    group.updated_at = now;
    if let Some(previous) = store.groups.iter_mut().find(|item| item.id == group.id) {
        group.created_at = previous.created_at;
        *previous = group;
    } else {
        group.created_at = now;
        store.groups.push(group);
    }
    save(&app, &mut store)?;
    Ok(store.groups)
}

pub(crate) fn record_group_member_thread(
    app: &AppHandle,
    group_id: &str,
    account_id: &str,
    path: &str,
) {
    if !browser::valid_uuid(group_id)
        || !browser::valid_uuid(account_id)
        || !valid_thread_path(path)
    {
        return;
    }
    let Ok(_operation) = browser::feature_operation(app) else {
        return;
    };
    let Ok(mut store) = load(app) else {
        return;
    };
    let Some(group) = store.groups.iter_mut().find(|g| g.id == group_id) else {
        return;
    };
    if !group.members.iter().any(|m| m.account_id == account_id) {
        return;
    }
    if group.member_threads.get(account_id).map(String::as_str) == Some(path) {
        return;
    }
    group
        .member_threads
        .insert(account_id.to_owned(), path.to_owned());
    group.updated_at = browser::now();
    let _ = save(app, &mut store);
}

pub(crate) fn clear_group_member_thread(app: &AppHandle, group_id: &str, account_id: &str) {
    if !browser::valid_uuid(group_id) || !browser::valid_uuid(account_id) {
        return;
    }
    let Ok(_operation) = browser::feature_operation(app) else {
        return;
    };
    let Ok(mut store) = load(app) else {
        return;
    };
    let Some(group) = store.groups.iter_mut().find(|g| g.id == group_id) else {
        return;
    };
    if group.member_threads.remove(account_id).is_some() {
        group.updated_at = browser::now();
        let _ = save(app, &mut store);
    }
}
#[tauri::command]
pub async fn group_delete(
    webview: Webview,
    app: AppHandle,
    group_id: String,
) -> Result<Vec<CollaborationGroup>, AppError> {
    shell(&webview)?;
    let _operation = browser::feature_operation(&app)?;
    let mut store = load(&app)?;
    store.groups.retain(|group| group.id != group_id);
    save(&app, &mut store)?;
    Ok(store.groups)
}
#[tauri::command]
fn prepare_group_messages(
    group: &CollaborationGroup,
    account_names: &HashMap<String, String>,
    message: &str,
    recipients: &[String],
) -> Result<Vec<GroupMessagePreview>, AppError> {
    let mut seen = HashSet::new();
    let mut result = Vec::with_capacity(recipients.len());
    for id in recipients {
        if !seen.insert(id.as_str()) {
            return Err(error("group_recipient_invalid", "接收成员重复。", false));
        }
        let member = group
            .members
            .iter()
            .find(|member| member.account_id == *id)
            .ok_or_else(|| error("group_recipient_invalid", "所选成员不属于此协作组。", false))?;
        let account_name = account_names
            .get(id)
            .ok_or_else(|| error("account_not_found", "协作组成员已被移除。", false))?;
        let mut prompt = String::new();
        if !group.shared_context.trim().is_empty() {
            prompt.push_str("共同背景：\n");
            prompt.push_str(group.shared_context.trim());
            prompt.push_str("\n\n");
        }
        if !member.role.trim().is_empty() {
            prompt.push_str("本轮分工：");
            prompt.push_str(member.role.trim());
            prompt.push_str("\n\n");
        }
        prompt.push_str("请按以上背景和分工回答：\n");
        prompt.push_str(message.trim());
        result.push(GroupMessagePreview {
            account_id: id.clone(),
            account_name: account_name.clone(),
            role: member.role.trim().to_owned(),
            prompt,
        });
    }
    Ok(result)
}

#[tauri::command]
pub async fn group_prepare_messages(
    webview: Webview,
    app: AppHandle,
    group_id: String,
    message: String,
    recipients: Vec<String>,
) -> Result<Vec<GroupMessagePreview>, AppError> {
    shell(&webview)?;
    if !valid_text(&message, 4000)
        || message
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || recipients.is_empty()
        || recipients.len() > 30
    {
        return Err(error(
            "group_message_invalid",
            "请输入有效消息并选择接收成员。",
            false,
        ));
    }
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    let store = load(&app)?;
    let group = store
        .groups
        .iter()
        .find(|item| item.id == group_id)
        .ok_or_else(|| error("group_not_found", "协作组不存在。", false))?;
    let state = browser::snapshot(&app)?;
    let account_names = state
        .accounts
        .into_iter()
        .map(|account| (account.id, account.name))
        .collect();
    prepare_group_messages(group, &account_names, &message, &recipients)
}
// Caller holds both browser feature-change locks. Rebuild from saved data, not the UI preview.
pub(crate) fn checked_group_message(
    app: &AppHandle,
    group_id: &str,
    account_id: &str,
    message: &str,
    expected_prompt: &str,
) -> Result<GroupMessagePreview, AppError> {
    if !browser::valid_uuid(group_id)
        || !browser::valid_uuid(account_id)
        || !valid_text(message, 4000)
        || message
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(error(
            "group_message_invalid",
            "消息或接收账号无效；没有投递。",
            false,
        ));
    }
    let store = load(app)?;
    let group = store
        .groups
        .iter()
        .find(|item| item.id == group_id)
        .ok_or_else(|| error("group_not_found", "协作组不存在。", false))?;
    let names = browser::snapshot(app)?
        .accounts
        .into_iter()
        .map(|account| (account.id, account.name))
        .collect();
    let mut messages = prepare_group_messages(group, &names, message, &[account_id.into()])?;
    let preview = messages
        .pop()
        .ok_or_else(|| error("group_recipient_invalid", "接收成员不存在。", false))?;
    if preview.prompt != expected_prompt {
        return Err(error(
            "group_preview_changed",
            "协作组内容已变化；请重新预览，没有投递。",
            false,
        ));
    }
    Ok(preview)
}

pub(crate) fn remove_account_references(app: &AppHandle, account_id: &str) -> Result<(), AppError> {
    if !browser::valid_uuid(account_id) {
        return Err(error("account_not_found", "账号 ID 无效。", false));
    }
    let _operation = browser::feature_operation(app)?;
    let mut store = load(app)?;
    let old_routes = store.proxy_routes.len();
    let old_groups = store.groups.len();
    let old_members = store
        .groups
        .iter()
        .map(|group| group.members.len())
        .sum::<usize>();
    store
        .proxy_routes
        .retain(|route| route.account_id != account_id);
    for group in &mut store.groups {
        group
            .members
            .retain(|member| member.account_id != account_id);
    }
    store.groups.retain(|group| !group.members.is_empty());
    let new_members = store
        .groups
        .iter()
        .map(|group| group.members.len())
        .sum::<usize>();
    if old_routes != store.proxy_routes.len()
        || old_groups != store.groups.len()
        || old_members != new_members
    {
        save(app, &mut store)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(scheme: &str, host: &str, port: u16) -> ProxyNode {
        ProxyNode {
            id: uuid::Uuid::new_v4().to_string(),
            label: "节点".into(),
            scheme: scheme.into(),
            host: host.into(),
            port,
        }
    }

    #[test]
    fn proxy_nodes_allow_only_credential_free_http_or_socks5_endpoints() {
        assert!(validate_node(&node("http", "127.0.0.1", 8080)));
        assert!(validate_node(&node("socks5", "proxy.example", 1080)));
        assert!(validate_node(&node("http", "::1", 8080)));
        assert!(!validate_node(&node("https", "127.0.0.1", 8080)));
        assert!(!validate_node(&node("http", "user@proxy.example", 8080)));
        assert!(!validate_node(&node("socks5", "proxy.example/path", 1080)));
        assert!(!validate_node(&node("http", "127.0.0.1", 0)));
        let mut invalid_id = node("http", "127.0.0.1", 8080);
        invalid_id.id = "../id".into();
        assert!(!validate_node(&invalid_id));
    }
    #[test]
    fn proxy_rotation_starts_after_previous_and_wraps() {
        let nodes = ["a", "b", "c"].map(|id| ProxyNode {
            id: id.into(),
            label: id.into(),
            scheme: "http".into(),
            host: "127.0.0.1".into(),
            port: 8080,
        });
        assert_eq!(
            rotate_nodes(&nodes, Some("b"))
                .map(|node| node.id.as_str())
                .collect::<Vec<_>>(),
            vec!["c", "a", "b"]
        );
        assert_eq!(
            rotate_nodes(&nodes, Some("missing"))
                .map(|node| node.id.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "b", "c"]
        );
        assert!(rotate_nodes(&[], None).next().is_none());
    }
    #[test]
    fn proxy_probe_checks_http_connect_and_socks5_handshakes_locally() {
        use std::{
            io::{Read as _, Write as _},
            net::TcpListener,
        };

        let http = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let http_port = http.local_addr().unwrap().port();
        let http_server = std::thread::spawn(move || {
            let (mut stream, _) = http.accept().unwrap();
            let mut request = Vec::new();
            while request.len() < 512 && !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0; 1];
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            assert!(request.starts_with(b"CONNECT muse.ai:443 HTTP/1.1\r\n"));
            stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .unwrap();
        });
        assert!(probe_node(node("http", "127.0.0.1", http_port)).reachable);
        http_server.join().unwrap();

        let socks = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let socks_port = socks.local_addr().unwrap().port();
        let socks_server = std::thread::spawn(move || {
            let (mut stream, _) = socks.accept().unwrap();
            let mut greeting = [0; 3];
            stream.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [5, 1, 0]);
            stream.write_all(&[5, 0]).unwrap();
            let mut header = [0; 5];
            stream.read_exact(&mut header).unwrap();
            assert_eq!(&header[..4], &[5, 1, 0, 3]);
            let mut tail = vec![0; usize::from(header[4]) + 2];
            stream.read_exact(&mut tail).unwrap();
            assert_eq!(&tail[..7], b"muse.ai");
            assert_eq!(&tail[7..], &[1, 187]);
            stream
                .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 1, 187])
                .unwrap();
        });
        assert!(probe_node(node("socks5", "127.0.0.1", socks_port)).reachable);
        socks_server.join().unwrap();
    }
    #[test]
    fn group_previews_include_only_saved_context_role_and_message_for_members() {
        let group = CollaborationGroup {
            id: "group".into(),
            name: "合成组".into(),
            members: vec![
                CollaborationMember {
                    account_id: "a".into(),
                    role: " 审查风险 ".into(),
                },
                CollaborationMember {
                    account_id: "b".into(),
                    role: String::new(),
                },
            ],
            shared_context: "  只用于本轮  ".into(),
            created_at: 1,
            updated_at: 1,
            member_threads: HashMap::new(),
            columns: 2,
        };
        let names = HashMap::from([("a".into(), "Alpha".into()), ("b".into(), "Beta".into())]);
        let recipients = vec!["a".into(), "b".into()];
        let previews = prepare_group_messages(&group, &names, "  检查方案  ", &recipients).unwrap();
        assert_eq!(previews.len(), 2);
        assert_eq!(previews[0].account_name, "Alpha");
        assert_eq!(previews[0].role, "审查风险");
        assert_eq!(
            previews[0].prompt,
            "共同背景：\n只用于本轮\n\n本轮分工：审查风险\n\n请按以上背景和分工回答：\n检查方案"
        );
        assert_eq!(
            previews[1].prompt,
            "共同背景：\n只用于本轮\n\n请按以上背景和分工回答：\n检查方案"
        );
    }

    #[test]
    fn group_previews_reject_nonmembers_duplicates_and_removed_accounts() {
        let group = CollaborationGroup {
            id: "group".into(),
            name: "合成组".into(),
            members: vec![CollaborationMember {
                account_id: "a".into(),
                role: String::new(),
            }],
            shared_context: String::new(),
            created_at: 1,
            updated_at: 1,
            member_threads: HashMap::new(),
            columns: 2,
        };
        let names = HashMap::from([("a".into(), "Alpha".into())]);
        assert_eq!(
            prepare_group_messages(&group, &names, "问题", &["b".into()])
                .unwrap_err()
                .code,
            "group_recipient_invalid"
        );
        assert_eq!(
            prepare_group_messages(&group, &names, "问题", &["a".into(), "a".into()])
                .unwrap_err()
                .code,
            "group_recipient_invalid"
        );
        assert_eq!(
            prepare_group_messages(&group, &HashMap::new(), "问题", &["a".into()])
                .unwrap_err()
                .code,
            "account_not_found"
        );
    }
}
