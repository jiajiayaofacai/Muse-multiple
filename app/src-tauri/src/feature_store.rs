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
const GROUP_HISTORY_DIR: &str = "group-history";
const GROUP_HISTORY_MAX_MESSAGES: usize = 2_000;
const GROUP_HISTORY_MAX_BYTES: usize = 2 * 1024 * 1024;
const GROUP_HISTORY_MAX_TEXT_CHARS: usize = 12_000;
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
    #[serde(default)]
    merged_pools: Vec<MergedPool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MergedPool {
    pub id: String,
    pub name: String,
    pub member_ids: Vec<String>,
    pub strategy: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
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
    #[serde(default)]
    pub stage: String,
    #[serde(default)]
    pub tunnel_verified: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyEnvDiagnostics {
    pub env_proxy_vars: Vec<String>,
    pub startup_proxy_enabled: bool,
    pub startup_proxy_port: Option<u16>,
    pub local_auth_relay_active: bool,
    pub http_port_80_nodes: usize,
    pub wininet_proxy_enabled: bool,
    pub wininet_proxy_redacted: Option<String>,
    pub tun_adapters: Vec<String>,
    pub tun_conflict_hint: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GroupHistoryMessage {
    pub id: String,
    pub kind: String,
    pub created_at: u64,
    pub text: String,
    pub account_id: Option<String>,
    pub tab_id: Option<String>,
    pub author_name: Option<String>,
    pub status: Option<String>,
    pub media_count: Option<u32>,
    pub media_kinds: Vec<String>,
    pub interactive_card: Option<String>,
    pub card_summary: Option<String>,
    pub has_popup: bool,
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
    let outcome: Result<(), (&'static str, &'static str)> = (|| {
        let address = resolve_proxy(&node)
            .map_err(|_| ("connect_failed", "代理地址解析失败或节点格式无效。"))?;
        let mut stream = TcpStream::connect_timeout(
            &address,
            probe_remaining(deadline).map_err(|_| ("connect_timeout", "代理连接超时。"))?,
        )
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::TimedOut {
                ("connect_timeout", "连接代理端口超时。")
            } else {
                ("connect_failed", "无法连接到代理端口。")
            }
        })?;
        stream
            .set_write_timeout(Some(
                probe_remaining(deadline).map_err(|_| ("connect_timeout", "代理握手超时。"))?,
            ))
            .map_err(|_| ("handshake_failed", "无法设置代理超时参数。"))?;
        if node.scheme == "http" {
            stream
                .write_all(b"CONNECT muse.ai:443 HTTP/1.1\r\nHost: muse.ai:443\r\nProxy-Connection: close\r\n\r\n")
                .map_err(|_| ("handshake_failed", "发送 HTTP CONNECT 握手失败。"))?;
            let status = read_http_status(&mut stream, deadline)
                .map_err(|_| ("handshake_failed", "读取代理 CONNECT 响应失败或超时。"))?;
            if status.contains(" 407 ") || status.ends_with(" 407") {
                return Err((
                    "auth_required",
                    "代理返回 407 需要认证；请在设置中配置本地认证代理中继（内存模式）。",
                ));
            }
            if !(status.starts_with("HTTP/1.0 2") || status.starts_with("HTTP/1.1 2")) {
                return Err(("handshake_failed", "代理拒绝建立 Muse HTTPS 隧道。"));
            }
        } else {
            stream
                .write_all(&[5, 1, 0])
                .map_err(|_| ("handshake_failed", "发送 SOCKS5 问候失败。"))?;
            let mut greeting = [0; 2];
            read_probe_bytes(&mut stream, &mut greeting, deadline)
                .map_err(|_| ("handshake_failed", "读取 SOCKS5 响应失败或超时。"))?;
            if greeting[0] == 5 && greeting[1] == 2 {
                return Err((
                    "auth_required",
                    "SOCKS5 代理要求用户名密码认证；请在设置中配置本地认证代理中继（内存模式）。",
                ));
            }
            if greeting != [5, 0] {
                return Err(("handshake_failed", "SOCKS5 无认证握手被拒绝。"));
            }
            let host = b"muse.ai";
            let mut request = vec![5, 1, 0, 3, host.len() as u8];
            request.extend_from_slice(host);
            request.extend_from_slice(&443u16.to_be_bytes());
            stream
                .set_write_timeout(Some(
                    probe_remaining(deadline)
                        .map_err(|_| ("connect_timeout", "SOCKS5 隧道请求超时。"))?,
                ))
                .map_err(|_| ("handshake_failed", "无法设置 SOCKS5 超时参数。"))?;
            stream
                .write_all(&request)
                .map_err(|_| ("handshake_failed", "发送 SOCKS5 CONNECT 请求失败。"))?;
            let mut response = [0; 4];
            read_probe_bytes(&mut stream, &mut response, deadline)
                .map_err(|_| ("handshake_failed", "读取 SOCKS5 CONNECT 响应失败或超时。"))?;
            if response[0] != 5
                || response[1] != 0
                || response[2] != 0
                || !matches!(response[3], 1 | 3 | 4)
            {
                return Err(("handshake_failed", "SOCKS5 代理未能建立 Muse HTTPS 隧道。"));
            }
        }
        Ok(())
    })();
    match outcome {
        Ok(()) => ProxyNodeResult {
            node_id: node.id,
            reachable: true,
            latency_ms: Some(start.elapsed().as_millis() as u64),
            message: "代理已建立到 Muse HTTPS 端口的隧道；未验证最终出口或登录状态。".into(),
            stage: "tunnel_ready".into(),
            tunnel_verified: true,
        },
        Err((stage, msg)) => ProxyNodeResult {
            node_id: node.id,
            reachable: false,
            latency_ms: None,
            message: msg.into(),
            stage: stage.into(),
            tunnel_verified: false,
        },
    }
}

fn collect_env_proxy_var_names() -> Vec<String> {
    const CANDIDATES: &[&str] = &[
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
    ];
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for key in CANDIDATES {
        if std::env::var_os(key).is_some_and(|val| !val.is_empty()) {
            let canonical = key.to_ascii_uppercase();
            if seen.insert(canonical.clone()) {
                found.push(canonical);
            }
        }
    }
    found
}

pub(crate) fn parse_wininet_reg_output(output: &str) -> (bool, Option<String>) {
    let mut enabled = false;
    let mut server: Option<String> = None;
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("ProxyEnable") && trimmed.contains("REG_DWORD") {
            if let Some(val) = trimmed.split_whitespace().last() {
                enabled = val != "0x0" && val != "0";
            }
        } else if trimmed.starts_with("ProxyServer")
            && trimmed.contains("REG_SZ")
            && let Some((_, rest)) = trimmed.split_once("REG_SZ")
        {
            let raw = rest.trim();
            if !raw.is_empty() {
                // Redact any embedded credentials or query strings.
                let first = raw.split(';').next().unwrap_or(raw).trim();
                let no_scheme = first.split("://").nth(1).unwrap_or(first);
                let after_at = no_scheme.rsplit('@').next().unwrap_or(no_scheme);
                let host_port = after_at.split('/').next().unwrap_or(after_at).trim();
                if !host_port.is_empty() {
                    server = Some(host_port.chars().take(64).collect());
                }
            }
        }
    }
    (enabled, server)
}

pub(crate) fn detect_tun_adapters(output: &str) -> Vec<String> {
    const KEYWORDS: &[&str] = &[
        "clash",
        "mihomo",
        "meta",
        "sing-box",
        "wintun",
        "tailscale",
        "wireguard",
    ];
    let mut found = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        let active = !lower.contains("disconnected") && !lower.contains("已断开");
        if active && KEYWORDS.iter().any(|kw| lower.contains(kw)) {
            let name = trimmed
                .split_whitespace()
                .skip(3)
                .collect::<Vec<_>>()
                .join(" ");
            let label = if name.is_empty() {
                trimmed.chars().take(48).collect()
            } else {
                name.chars().take(48).collect()
            };
            if !found.contains(&label) {
                found.push(label);
            }
        }
    }
    found
}

pub(crate) fn build_tun_conflict_hint(
    tun_adapters: &[String],
    any_port_proxy: bool,
) -> Option<String> {
    if !tun_adapters.is_empty() && any_port_proxy {
        Some(format!(
            "检测到 TUN 虚拟网卡（{}）与端口代理并存，若出现断连或超时请关闭其一后重试。",
            tun_adapters.join(" / ")
        ))
    } else {
        None
    }
}

#[cfg(windows)]
fn read_windows_wininet_and_tun() -> (bool, Option<String>, Vec<String>) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let reg_out = std::process::Command::new("reg.exe")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let (wininet_enabled, wininet_server) = parse_wininet_reg_output(&reg_out);
    let netsh_out = std::process::Command::new("netsh.exe")
        .args(["interface", "show", "interface"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let tun_adapters = detect_tun_adapters(&netsh_out);
    (wininet_enabled, wininet_server, tun_adapters)
}

#[cfg(not(windows))]
fn read_windows_wininet_and_tun() -> (bool, Option<String>, Vec<String>) {
    (false, None, Vec::new())
}

#[tauri::command]
pub async fn proxy_env_diagnostics(
    webview: Webview,
    app: AppHandle,
) -> Result<ProxyEnvDiagnostics, AppError> {
    shell(&webview)?;
    let (startup_proxy_enabled, startup_proxy_port, startup_http_80) =
        browser::startup_proxy_info(&app);
    let local_auth_relay_active = browser::proxy_relay_active(&app);
    let store = load(&app).unwrap_or_default();
    let pool_http_80 = store
        .proxy_pools
        .iter()
        .flat_map(|pool| pool.nodes.iter())
        .filter(|node| node.scheme == "http" && node.port == 80)
        .count();
    let (wininet_proxy_enabled, wininet_proxy_redacted, tun_adapters) =
        tauri::async_runtime::spawn_blocking(read_windows_wininet_and_tun)
            .await
            .unwrap_or((false, None, Vec::new()));
    let any_port_proxy = startup_proxy_enabled || local_auth_relay_active || wininet_proxy_enabled;
    let tun_conflict_hint = build_tun_conflict_hint(&tun_adapters, any_port_proxy);
    Ok(ProxyEnvDiagnostics {
        env_proxy_vars: collect_env_proxy_var_names(),
        startup_proxy_enabled,
        startup_proxy_port,
        local_auth_relay_active,
        http_port_80_nodes: pool_http_80 + usize::from(startup_http_80),
        wininet_proxy_enabled,
        wininet_proxy_redacted,
        tun_adapters,
        tun_conflict_hint,
    })
}
#[tauri::command]
pub fn merged_pools_snapshot(
    webview: Webview,
    app: AppHandle,
) -> Result<Vec<MergedPool>, AppError> {
    shell(&webview)?;
    Ok(load(&app)?.merged_pools)
}

#[tauri::command]
pub fn merged_pool_save(
    webview: Webview,
    app: AppHandle,
    mut pool: MergedPool,
) -> Result<Vec<MergedPool>, AppError> {
    shell(&webview)?;
    if !browser::valid_uuid(&pool.id)
        || !valid_text(&pool.name, 64)
        || !matches!(pool.strategy.as_str(), "highestQuota" | "videoReady")
    {
        return Err(error("merged_pool_invalid", "联合工作组资料无效。", false));
    }
    let mut seen = HashSet::new();
    let mut deduped = Vec::new();
    for member_id in &pool.member_ids {
        if !browser::valid_uuid(member_id) || !account_exists(&app, member_id)? {
            return Err(error(
                "merged_pool_member_invalid",
                "联合工作组成员无效；请仅选择本机已添加账号。",
                false,
            ));
        }
        if seen.insert(member_id.clone()) {
            deduped.push(member_id.clone());
        }
    }
    if !(2..=30).contains(&deduped.len()) {
        return Err(error(
            "merged_pool_invalid",
            "联合工作组至少需要 2 个不同账号（最多 30 个）。",
            false,
        ));
    }
    pool.member_ids = deduped;
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    let mut store = load(&app)?;
    let now = browser::now();
    pool.updated_at = now;
    if let Some(previous) = store
        .merged_pools
        .iter_mut()
        .find(|item| item.id == pool.id)
    {
        pool.created_at = previous.created_at;
        *previous = pool;
    } else {
        pool.created_at = now;
        store.merged_pools.push(pool);
    }
    save(&app, &mut store)?;
    Ok(store.merged_pools)
}

#[tauri::command]
pub fn merged_pool_delete(
    webview: Webview,
    app: AppHandle,
    pool_id: String,
) -> Result<Vec<MergedPool>, AppError> {
    shell(&webview)?;
    if !browser::valid_uuid(&pool_id) {
        return Err(error("merged_pool_invalid", "联合工作组编号无效。", false));
    }
    let (_workspace, _operation) = browser::feature_change_operation(&app)?;
    let mut store = load(&app)?;
    store.merged_pools.retain(|item| item.id != pool_id);
    save(&app, &mut store)?;
    Ok(store.merged_pools)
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
fn group_history_path(
    root: &std::path::Path,
    group_id: &str,
) -> Result<std::path::PathBuf, AppError> {
    if !browser::valid_uuid(group_id) {
        return Err(error("group_id_invalid", "群聊编号无效。", false));
    }
    Ok(root
        .join(GROUP_HISTORY_DIR)
        .join(format!("{group_id}.json")))
}

fn reject_reparse_if_exists(path: &std::path::Path) -> Result<(), AppError> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    return Err(error("group_history_path", "群聊历史路径不受支持。", false));
                }
            }
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(error("group_history_path", "群聊历史文件无效。", false));
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(error("group_history_io", "无法访问群聊历史文件。", true)),
    }
}

fn sanitize_group_text(value: &str, max_chars: usize) -> String {
    value
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\r' | '\t'))
        .take(max_chars)
        .collect()
}

fn normalize_group_history(
    messages: Vec<GroupHistoryMessage>,
) -> Result<Vec<GroupHistoryMessage>, AppError> {
    let start = messages.len().saturating_sub(GROUP_HISTORY_MAX_MESSAGES);
    let mut out = Vec::with_capacity(messages.len() - start);
    for msg in messages.into_iter().skip(start) {
        if msg.id.trim().is_empty()
            || msg.id.chars().count() > 128
            || !matches!(msg.kind.as_str(), "user" | "member" | "notice")
        {
            return Err(error(
                "group_history_invalid",
                "群聊历史消息格式无效。",
                false,
            ));
        }
        let media_kinds = msg
            .media_kinds
            .into_iter()
            .filter(|k| matches!(k.as_str(), "image" | "video"))
            .take(8)
            .collect();
        out.push(GroupHistoryMessage {
            id: sanitize_group_text(&msg.id, 128),
            kind: msg.kind,
            created_at: msg.created_at,
            text: sanitize_group_text(&msg.text, GROUP_HISTORY_MAX_TEXT_CHARS),
            account_id: msg.account_id.filter(|id| id.chars().count() <= 64),
            tab_id: msg.tab_id.filter(|id| id.chars().count() <= 64),
            author_name: msg.author_name.map(|n| sanitize_group_text(&n, 120)),
            status: msg.status.filter(|s| {
                matches!(
                    s.as_str(),
                    "streaming" | "done" | "skipped" | "error" | "timeout"
                )
            }),
            media_count: msg.media_count.map(|c| c.min(16)),
            media_kinds,
            interactive_card: msg
                .interactive_card
                .filter(|c| matches!(c.as_str(), "approval" | "security" | "connector")),
            card_summary: msg.card_summary.map(|s| sanitize_group_text(&s, 200)),
            has_popup: msg.has_popup,
        });
    }
    Ok(out)
}

fn load_group_history_from(
    root: &std::path::Path,
    group_id: &str,
) -> Result<Vec<GroupHistoryMessage>, AppError> {
    let path = group_history_path(root, group_id)?;
    reject_reparse_if_exists(&path)?;
    let file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(error("group_history_io", "无法读取群聊历史记录。", true)),
    };
    let mut bytes = Vec::new();
    file.take((GROUP_HISTORY_MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| error("group_history_io", "无法读取群聊历史记录。", true))?;
    if bytes.len() > GROUP_HISTORY_MAX_BYTES {
        return Err(error(
            "group_history_limit",
            "群聊历史文件超过容量上限。",
            false,
        ));
    }
    let decoded: Vec<GroupHistoryMessage> = serde_json::from_slice(&bytes)
        .map_err(|_| error("group_history_invalid", "群聊历史记录格式无效。", false))?;
    normalize_group_history(decoded)
}

fn save_group_history_to(
    root: &std::path::Path,
    group_id: &str,
    messages: Vec<GroupHistoryMessage>,
) -> Result<Vec<GroupHistoryMessage>, AppError> {
    let path = group_history_path(root, group_id)?;
    let dir = root.join(GROUP_HISTORY_DIR);
    std::fs::create_dir_all(&dir)
        .map_err(|_| error("group_history_io", "无法创建群聊历史目录。", true))?;
    reject_reparse_if_exists(&path)?;
    let mut normalized = normalize_group_history(messages)?;
    let mut bytes = serde_json::to_vec(&normalized)
        .map_err(|_| error("group_history_encode", "无法编码群聊历史记录。", true))?;
    while bytes.len() > GROUP_HISTORY_MAX_BYTES && !normalized.is_empty() {
        let drop_n = (normalized.len() / 10).max(1);
        normalized.drain(..drop_n);
        bytes = serde_json::to_vec(&normalized)
            .map_err(|_| error("group_history_encode", "无法编码群聊历史记录。", true))?;
    }
    if bytes.len() > GROUP_HISTORY_MAX_BYTES {
        return Err(error(
            "group_history_limit",
            "群聊历史超过容量上限。",
            false,
        ));
    }
    let tmp = dir.join(format!("{group_id}.{}.tmp", uuid::Uuid::new_v4()));
    let write_res = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, &path)?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Err(error("group_history_io", "无法保存群聊历史记录。", true));
    }
    Ok(normalized)
}

fn delete_group_history_from(root: &std::path::Path, group_id: &str) -> Result<(), AppError> {
    let path = group_history_path(root, group_id)?;
    reject_reparse_if_exists(&path)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(error("group_history_io", "无法清理群聊历史记录。", true)),
    }
}

#[tauri::command]
pub async fn group_history_load(
    webview: Webview,
    app: AppHandle,
    group_id: String,
) -> Result<Vec<GroupHistoryMessage>, AppError> {
    shell(&webview)?;
    let _operation = browser::feature_operation(&app)?;
    let root = browser::feature_root(&app)?;
    load_group_history_from(&root, &group_id)
}

#[tauri::command]
pub async fn group_history_save(
    webview: Webview,
    app: AppHandle,
    group_id: String,
    messages: Vec<GroupHistoryMessage>,
) -> Result<Vec<GroupHistoryMessage>, AppError> {
    shell(&webview)?;
    let _operation = browser::feature_operation(&app)?;
    let root = browser::feature_root(&app)?;
    save_group_history_to(&root, &group_id, messages)
}

#[tauri::command]
pub async fn group_history_clear(
    webview: Webview,
    app: AppHandle,
    group_id: String,
) -> Result<(), AppError> {
    shell(&webview)?;
    let _operation = browser::feature_operation(&app)?;
    let root = browser::feature_root(&app)?;
    delete_group_history_from(&root, &group_id)
}

const EXPORT_MAX_MARKDOWN_BYTES: usize = 4 * 1024 * 1024;
const EXPORT_MAX_IMAGES: usize = 64;
const EXPORT_MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const EXPORT_MAX_TOTAL_BYTES: usize = 64 * 1024 * 1024;
const EXPORT_FOLDER_PREFIX: &str = "muse-group-";

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupHistoryExportImage {
    pub slot: String,
    pub data_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupHistoryExportBundleResult {
    pub folder_name: String,
    pub markdown_file: String,
    pub image_count: usize,
    pub skipped_image_count: usize,
    pub total_bytes: usize,
}

fn sanitize_group_slug(raw: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_control()
            || matches!(
                ch,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '.'
            )
            || ch.is_whitespace()
        {
            if !prev_dash && !slug.is_empty() {
                slug.push('-');
                prev_dash = true;
            }
            continue;
        }
        slug.push(ch);
        prev_dash = ch == '-';
        if slug.chars().count() >= 40 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-');
    let upper = trimmed.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit());
    if trimmed.is_empty() || reserved {
        "group".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn valid_export_folder_name(name: &str) -> bool {
    name.starts_with(EXPORT_FOLDER_PREFIX)
        && name.len() <= 120
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
}

fn format_utc_stamp(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;
    // Howard Hinnant civil-from-days algorithm (pure integer, zero deps).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    format!("{year:04}{m:02}{d:02}-{hour:02}{minute:02}{second:02}")
}

fn decode_export_image(data_url: &str) -> Option<(&'static str, Vec<u8>)> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let (ext, b64) = if let Some(rest) = data_url.strip_prefix("data:image/png;base64,") {
        ("png", rest)
    } else if let Some(rest) = data_url.strip_prefix("data:image/jpeg;base64,") {
        ("jpg", rest)
    } else {
        let rest = data_url.strip_prefix("data:image/webp;base64,")?;
        ("webp", rest)
    };
    if b64.len() > (EXPORT_MAX_IMAGE_BYTES * 4) / 3 + 16 {
        return None;
    }
    let bytes = STANDARD.decode(b64).ok()?;
    if bytes.is_empty() || bytes.len() > EXPORT_MAX_IMAGE_BYTES {
        return None;
    }
    let valid_magic = match ext {
        "png" => bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]),
        "jpg" => bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF,
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    };
    valid_magic.then_some((ext, bytes))
}

fn export_group_history_bundle_to(
    downloads_root: &std::path::Path,
    group_name: &str,
    markdown: &str,
    images: &[GroupHistoryExportImage],
    unix_secs: u64,
) -> Result<GroupHistoryExportBundleResult, AppError> {
    if markdown.len() > EXPORT_MAX_MARKDOWN_BYTES {
        return Err(AppError::new(
            "group_export_too_large",
            "群聊记录正文过大，请先筛选时间或成员后再导出。",
        ));
    }
    if images.len() > EXPORT_MAX_IMAGES {
        return Err(AppError::new(
            "group_export_too_many_images",
            "单次图文导出最多包含 64 张缓存图片，请先筛选后再导出。",
        ));
    }
    let slug = sanitize_group_slug(group_name);
    let stamp = format_utc_stamp(unix_secs);
    let base_name = format!("{EXPORT_FOLDER_PREFIX}{slug}-{stamp}");
    let mut folder_name = base_name.clone();
    let mut attempt = 2_u32;
    let folder_path = loop {
        let candidate = downloads_root.join(&folder_name);
        if !candidate.exists() {
            break candidate;
        }
        if attempt > 99 {
            return Err(AppError::new(
                "group_export_folder_conflict",
                "下载目录中已有过多同名导出文件夹，请稍后重试。",
            ));
        }
        folder_name = format!("{base_name}-{attempt}");
        attempt += 1;
    };
    std::fs::create_dir_all(&folder_path)
        .map_err(|_| AppError::new("group_export_failed", "无法创建导出目录。"))?;

    let mut content = markdown.to_owned();
    let mut image_count = 0_usize;
    let mut skipped_image_count = 0_usize;
    let mut total_bytes = 0_usize;
    let assets_dir = folder_path.join("assets");

    for img in images {
        let Some((ext, bytes)) = decode_export_image(&img.data_url) else {
            skipped_image_count += 1;
            content = content.replace(&img.slot, "（缓存图片格式不支持或已损坏，未导出）");
            continue;
        };
        if total_bytes.saturating_add(bytes.len()) > EXPORT_MAX_TOTAL_BYTES {
            skipped_image_count += 1;
            content = content.replace(&img.slot, "（超出单次导出大小上限，未导出）");
            continue;
        }
        if image_count == 0 {
            std::fs::create_dir_all(&assets_dir)
                .map_err(|_| AppError::new("group_export_failed", "无法创建导出图片目录。"))?;
        }
        image_count += 1;
        let file_name = format!("img-{image_count:02}.{ext}");
        std::fs::write(assets_dir.join(&file_name), &bytes)
            .map_err(|_| AppError::new("group_export_failed", "写入缓存图片失败。"))?;
        total_bytes = total_bytes.saturating_add(bytes.len());
        content = content.replace(
            &img.slot,
            &format!("![缓存图片 {image_count}](assets/{file_name})"),
        );
    }

    let md_bytes = content.as_bytes();
    total_bytes = total_bytes.saturating_add(md_bytes.len());
    std::fs::write(folder_path.join("chat.md"), md_bytes)
        .map_err(|_| AppError::new("group_export_failed", "写入 Markdown 记录失败。"))?;

    Ok(GroupHistoryExportBundleResult {
        folder_name,
        markdown_file: "chat.md".to_owned(),
        image_count,
        skipped_image_count,
        total_bytes,
    })
}

#[tauri::command]
pub async fn group_history_export_bundle(
    webview: Webview,
    app: AppHandle,
    group_name: String,
    markdown: String,
    images: Vec<GroupHistoryExportImage>,
) -> Result<GroupHistoryExportBundleResult, AppError> {
    shell(&webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = browser::download_folder(&app)?;
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        export_group_history_bundle_to(&root, &group_name, &markdown, &images, secs)
    })
    .await
    .map_err(|_| AppError::new("group_export_worker_unavailable", "无法执行图文导出。"))?
}

#[tauri::command]
pub async fn group_history_open_export(
    webview: Webview,
    app: AppHandle,
    folder_name: String,
) -> Result<(), AppError> {
    shell(&webview)?;
    if !valid_export_folder_name(&folder_name) {
        return Err(AppError::new(
            "group_export_invalid_folder",
            "导出目录名无效。",
        ));
    }
    let root = browser::download_folder(&app)?;
    let canonical_root = root
        .canonicalize()
        .map_err(|_| AppError::new("download_folder_unavailable", "下载目录不可用。"))?;
    let target = root.join(&folder_name).join("chat.md");
    let canonical_file = target
        .canonicalize()
        .map_err(|_| AppError::new("group_export_not_found", "导出文件已不存在或无法访问。"))?;
    if !canonical_file.starts_with(&canonical_root) || !canonical_file.is_file() {
        return Err(AppError::new(
            "group_export_not_found",
            "导出文件不在受信下载目录中。",
        ));
    }
    #[cfg(windows)]
    {
        let clean = crate::browser::product_store::explorer_select_path(&canonical_file);
        std::process::Command::new("explorer.exe")
            .args(["/select,", clean.as_str()])
            .spawn()
            .map(|_| ())
            .map_err(|_| AppError::new("group_export_open_failed", "无法打开导出目录。"))
    }
    #[cfg(not(windows))]
    {
        let _ = canonical_file;
        Err(AppError::new(
            "group_export_open_unsupported",
            "当前平台暂不支持打开导出目录。",
        ))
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
    if let Ok(root) = browser::feature_root(&app) {
        let _ = delete_group_history_from(&root, &group_id);
    }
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

pub(crate) fn clear_account_proxy_route(
    app: &AppHandle,
    account_id: &str,
) -> Result<bool, AppError> {
    if !browser::valid_uuid(account_id) {
        return Err(error("account_not_found", "账号 ID 无效。", false));
    }
    let _operation = browser::feature_operation(app)?;
    let mut store = load(app)?;
    let before = store.proxy_routes.len();
    store
        .proxy_routes
        .retain(|route| route.account_id != account_id);
    let changed = store.proxy_routes.len() != before;
    if changed {
        save(app, &mut store)?;
    }
    Ok(changed)
}

pub(crate) fn group_member_thread_path(
    app: &AppHandle,
    group_id: &str,
    account_id: &str,
) -> Option<String> {
    if !browser::valid_uuid(group_id) || !browser::valid_uuid(account_id) {
        return None;
    }
    let _operation = browser::feature_operation(app).ok()?;
    let store = load(app).ok()?;
    store
        .groups
        .iter()
        .find(|g| g.id == group_id)
        .and_then(|g| g.member_threads.get(account_id).cloned())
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
mod v100_tests {
    use super::*;

    #[test]
    fn wininet_and_tun_conflict_detection_redacts_and_flags() {
        let reg = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    http://user:pass@127.0.0.1:7897/path\r\n";
        let (enabled, server) = parse_wininet_reg_output(reg);
        assert!(enabled);
        assert_eq!(server.as_deref(), Some("127.0.0.1:7897"));

        let netsh =
            "Enabled Connected Dedicated Clash\r\nEnabled Disconnected Dedicated Wintun\r\n";
        let tuns = detect_tun_adapters(netsh);
        assert_eq!(tuns, vec!["Clash".to_owned()]);
        assert!(build_tun_conflict_hint(&tuns, true).is_some());
        assert!(build_tun_conflict_hint(&tuns, false).is_none());
    }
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
        let ok_http = probe_node(node("http", "127.0.0.1", http_port));
        assert!(ok_http.reachable);
        assert_eq!(ok_http.stage, "tunnel_ready");
        assert!(ok_http.tunnel_verified);
        http_server.join().unwrap();

        let http_407 = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let http_407_port = http_407.local_addr().unwrap().port();
        let http_407_server = std::thread::spawn(move || {
            let (mut stream, _) = http_407.accept().unwrap();
            let mut request = Vec::new();
            while request.len() < 512 && !request.ends_with(b"\r\n\r\n") {
                let mut byte = [0; 1];
                stream.read_exact(&mut byte).unwrap();
                request.push(byte[0]);
            }
            stream
                .write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                .unwrap();
        });
        let res_407 = probe_node(node("http", "127.0.0.1", http_407_port));
        assert!(!res_407.reachable);
        assert_eq!(res_407.stage, "auth_required");
        assert!(!res_407.tunnel_verified);
        http_407_server.join().unwrap();

        let closed_listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let closed_port = closed_listener.local_addr().unwrap().port();
        drop(closed_listener);
        let closed_res = probe_node(node("http", "127.0.0.1", closed_port));
        assert!(!closed_res.reachable);
        assert!(
            matches!(
                closed_res.stage.as_str(),
                "connect_failed" | "connect_timeout"
            ),
            "unexpected stage: {}",
            closed_res.stage
        );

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

    #[test]
    fn group_history_persists_atomically_enforces_uuid_and_cap_and_cleans_up() {
        let root = std::env::temp_dir().join(format!("muse-gh-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let group_id = uuid::Uuid::new_v4().to_string();
        assert!(load_group_history_from(&root, "../evil").is_err());
        assert!(
            load_group_history_from(&root, &group_id)
                .unwrap()
                .is_empty()
        );

        let msg = GroupHistoryMessage {
            id: "m1".into(),
            kind: "user".into(),
            created_at: 100,
            text: "hello\0world".into(),
            account_id: None,
            tab_id: None,
            author_name: Some("用户".into()),
            status: Some("done".into()),
            media_count: Some(1),
            media_kinds: vec!["image".into(), "bogus".into()],
            interactive_card: None,
            card_summary: None,
            has_popup: false,
        };
        let saved = save_group_history_to(&root, &group_id, vec![msg]).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].text, "helloworld");
        assert_eq!(saved[0].media_kinds, vec!["image".to_string()]);
        let loaded = load_group_history_from(&root, &group_id).unwrap();
        assert_eq!(loaded, saved);

        let many: Vec<GroupHistoryMessage> = (0..(GROUP_HISTORY_MAX_MESSAGES + 5))
            .map(|i| GroupHistoryMessage {
                id: format!("m-{i}"),
                kind: "member".into(),
                created_at: i as u64,
                text: "ok".into(),
                ..GroupHistoryMessage::default()
            })
            .collect();
        let capped = save_group_history_to(&root, &group_id, many).unwrap();
        assert_eq!(capped.len(), GROUP_HISTORY_MAX_MESSAGES);
        assert_eq!(capped[0].id, "m-5");

        delete_group_history_from(&root, &group_id).unwrap();
        assert!(
            load_group_history_from(&root, &group_id)
                .unwrap()
                .is_empty()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn group_history_bundle_export_validates_paths_mimes_and_relative_links() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        assert_eq!(sanitize_group_slug("../核心/群:名称*"), "核心-群-名称");
        assert_eq!(sanitize_group_slug("CON"), "group");
        assert_eq!(sanitize_group_slug("///"), "group");
        assert!(valid_export_folder_name("muse-group-demo-20261230-120000"));
        assert!(!valid_export_folder_name("../muse-group-demo"));
        assert!(!valid_export_folder_name("muse-group-demo/../other"));
        assert!(!valid_export_folder_name("other-dir"));

        let root = std::env::temp_dir().join(format!("muse-group-exp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let png = [137_u8, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13];
        let png_url = format!("data:image/png;base64,{}", STANDARD.encode(png));
        let fake_png = format!("data:image/png;base64,{}", STANDARD.encode(b"not-a-png"));
        let md = "# 群聊\n\n[[MUSE_EXPORT_IMG_1]]\n\n[[MUSE_EXPORT_IMG_2]]\n";
        let res = export_group_history_bundle_to(
            &root,
            "核心研发/测试",
            md,
            &[
                GroupHistoryExportImage {
                    slot: "[[MUSE_EXPORT_IMG_1]]".into(),
                    data_url: png_url,
                },
                GroupHistoryExportImage {
                    slot: "[[MUSE_EXPORT_IMG_2]]".into(),
                    data_url: fake_png,
                },
            ],
            1_700_000_000,
        )
        .unwrap();
        assert!(res.folder_name.starts_with("muse-group-"));
        assert_eq!(res.image_count, 1);
        assert_eq!(res.skipped_image_count, 1);
        let written = std::fs::read_to_string(root.join(&res.folder_name).join("chat.md")).unwrap();
        assert!(written.contains("![缓存图片 1](assets/img-01.png)"));
        assert!(written.contains("格式不支持或已损坏"));
        assert!(
            root.join(&res.folder_name)
                .join("assets/img-01.png")
                .is_file()
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
