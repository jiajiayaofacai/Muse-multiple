//! Dependency-free validation, also runnable with `rustc --test logic.rs`.

pub(crate) fn account_name(input: &str) -> Result<String, &'static str> {
    let name = input.trim();
    if name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("账号名称最多 80 个字符，且不能含控制字符");
    }
    Ok(name.to_owned())
}

pub(crate) fn account_note(input: &str) -> Result<String, &'static str> {
    let note = input.trim();
    if note.chars().count() > 2000
        || note
            .chars()
            .any(|c| c == '\0' || (c.is_control() && !matches!(c, '\n' | '\r' | '\t')))
    {
        return Err("账号备注最多 2000 个字符，且不能含控制字符");
    }
    Ok(note.to_owned())
}

pub(super) fn account_identifier(input: &str) -> Result<Option<String>, &'static str> {
    let identifier = input.trim();
    if identifier.is_empty() {
        return Ok(None);
    }
    if identifier.chars().count() > 254 || identifier.chars().any(char::is_control) {
        return Err("账号标识最多 254 个字符，且不能含控制字符");
    }
    Ok(Some(identifier.to_owned()))
}

pub(super) fn initial_account_identifier(name: &str) -> Option<String> {
    let name = name.trim();
    let (local, domain) = name.split_once('@')?;
    if local.is_empty()
        || local.len() > 64
        || local.contains('@')
        || !local
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'+' | b'-'))
    {
        return None;
    }
    let labels = domain.split('.').collect::<Vec<_>>();
    if labels.len() < 2
        || labels.iter().any(|label| {
            label.is_empty()
                || label.len() > 63
                || !label.as_bytes()[0].is_ascii_alphanumeric()
                || !label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                || !label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
        || name.len() > 254
    {
        return None;
    }
    Some(name.to_owned())
}

// Only an omitted update field may fall back to stored data; null is not a string.
pub(super) fn supplied_account_identifier<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    <String as serde::Deserialize>::deserialize(deserializer).map(Some)
}

const MISSING_ACCOUNT_IDENTIFIER: &str = "请填写账号，不能只输入空格";

pub(super) fn updated_account_identifier(
    old_name: &str,
    old_identifier: Option<&str>,
    requested: Option<&str>,
) -> Result<String, &'static str> {
    if let Some(identifier) = requested.or(old_identifier) {
        return required_account_identifier(identifier);
    }
    initial_account_identifier(old_name).ok_or(MISSING_ACCOUNT_IDENTIFIER)
}

pub(super) fn required_account_identifier(input: &str) -> Result<String, &'static str> {
    account_identifier(input)?.ok_or(MISSING_ACCOUNT_IDENTIFIER)
}

pub(crate) fn canonical_id(input: &str) -> bool {
    let bytes = input.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                *c == b'-'
            } else {
                c.is_ascii_digit() || (b'a'..=b'f').contains(c)
            }
        })
        && bytes[14] == b'4'
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b')
}

pub(crate) fn owned_tab(account: &str, owner: &str, tab: &str) -> bool {
    canonical_id(account) && canonical_id(tab) && account == owner
}

// This is a conservative preflight. Native callers additionally parse with tauri::Url.
pub(crate) fn allowed_url(input: &str) -> bool {
    if input.len() > 16384
        || input
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return false;
    }
    if input == "about:blank" {
        return true;
    }
    let lower = input.to_ascii_lowercase();
    if ["%00", "%0a", "%0d"].iter().any(|s| lower.contains(s)) {
        return false;
    }
    let Some((scheme, rest)) = input.split_once("://") else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    !authority.is_empty() && !authority.contains('@') && !authority.contains('%')
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum LayoutStep<'a> {
    SetActiveBounds(&'a str),
    ShowActive(&'a str),
    Hide(&'a str),
}

pub(crate) fn layout_steps<'a>(
    tabs: &'a [String],
    active: Option<&'a str>,
) -> impl Iterator<Item = LayoutStep<'a>> {
    let active = active.filter(|active| tabs.iter().any(|tab| tab == active));
    active
        .into_iter()
        .flat_map(|active| {
            [
                LayoutStep::SetActiveBounds(active),
                LayoutStep::ShowActive(active),
            ]
        })
        .chain(inactive_tabs(tabs, active).map(LayoutStep::Hide))
}

pub(crate) fn inactive_tabs<'a>(
    tabs: &'a [String],
    active: Option<&str>,
) -> impl Iterator<Item = &'a str> {
    tabs.iter()
        .filter(move |id| Some(id.as_str()) != active)
        .map(String::as_str)
}

pub(crate) fn clipped_layout_bounds(
    values: [f64; 4],
    window: [f64; 2],
    seq: u64,
    previous: Option<u64>,
) -> Option<[f64; 4]> {
    if !values
        .iter()
        .chain(window.iter())
        .all(|value| value.is_finite() && *value >= 0.)
        || previous.is_some_and(|old| seq <= old)
        || seq > 9_007_199_254_740_991
    {
        return None;
    }
    let [x, y, width, height] = values;
    let x = x.min(window[0]);
    let y = y.min(window[1]);
    Some([x, y, width.min(window[0] - x), height.min(window[1] - y)])
}

pub(crate) fn valid_bounds(
    values: [f64; 4],
    window: [f64; 2],
    seq: u64,
    previous: Option<u64>,
) -> bool {
    let [x, y, width, height] = values;
    values
        .iter()
        .chain(window.iter())
        .all(|v| v.is_finite() && *v >= 0.)
        && previous.is_none_or(|old| seq > old)
        && seq <= 9_007_199_254_740_991
        && x + width <= window[0]
        && y + height <= window[1]
}

pub(crate) fn clipped_slots(
    slots: &[super::model::SlotBounds],
    window: [f64; 2],
    seq: u64,
    previous: Option<u64>,
) -> Option<Vec<super::model::SlotBounds>> {
    if slots.len() > 6
        || !window.iter().all(|v| v.is_finite() && *v >= 0.)
        || previous.is_some_and(|old| seq <= old)
        || seq > 9_007_199_254_740_991
    {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<super::model::SlotBounds> = Vec::with_capacity(slots.len());
    for slot in slots {
        if !canonical_id(&slot.tab_id) || !seen.insert(slot.tab_id.as_str()) {
            return None;
        }
        let values = [slot.x, slot.y, slot.width, slot.height];
        if !values.iter().all(|v| v.is_finite() && *v >= 0.) {
            return None;
        }
        let x = slot.x.min(window[0]);
        let y = slot.y.min(window[1]);
        let width = slot.width.min(window[0] - x);
        let height = slot.height.min(window[1] - y);
        if width <= 0. || height <= 0. {
            continue;
        }
        for prev in &out {
            let overlap_x = x < prev.x + prev.width && x + width > prev.x;
            let overlap_y = y < prev.y + prev.height && y + height > prev.y;
            if overlap_x && overlap_y {
                return None;
            }
        }
        out.push(super::model::SlotBounds {
            tab_id: slot.tab_id.clone(),
            x,
            y,
            width,
            height,
        });
    }
    Some(out)
}

#[cfg(test)]
mod slot_tests {
    use super::*;
    use crate::browser::model::SlotBounds;

    const T1: &str = "11111111-1111-4111-8111-111111111111";
    const T2: &str = "22222222-2222-4222-8222-222222222222";
    const T3: &str = "33333333-3333-4333-8333-333333333333";

    fn slot(tab_id: &str, x: f64, y: f64, width: f64, height: f64) -> SlotBounds {
        SlotBounds {
            tab_id: tab_id.into(),
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn clipped_slots_accepts_non_overlapping_and_clips_edges() {
        let input = vec![slot(T1, 0., 0., 400., 600.), slot(T2, 408., 0., 500., 600.)];
        let out = clipped_slots(&input, [800., 600.], 2, Some(1)).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[1].width, 392.);
    }

    #[test]
    fn clipped_slots_rejects_overlap_duplicate_bad_id_and_over_cap() {
        let overlap = vec![slot(T1, 0., 0., 410., 600.), slot(T2, 400., 0., 400., 600.)];
        assert!(clipped_slots(&overlap, [1000., 600.], 2, Some(1)).is_none());
        let dup = vec![slot(T1, 0., 0., 200., 200.), slot(T1, 300., 0., 200., 200.)];
        assert!(clipped_slots(&dup, [1000., 600.], 2, Some(1)).is_none());
        let bad_id = vec![slot("bad", 0., 0., 200., 200.)];
        assert!(clipped_slots(&bad_id, [1000., 600.], 2, Some(1)).is_none());
        let seven = (0..7)
            .map(|i| {
                let id = format!("{i}1111111-1111-4111-8111-111111111111");
                slot(&id, i as f64 * 100., 0., 90., 90.)
            })
            .collect::<Vec<_>>();
        assert!(clipped_slots(&seven, [1000., 600.], 2, Some(1)).is_none());
        let ok3 = vec![
            slot(T1, 0., 0., 300., 500.),
            slot(T2, 310., 0., 300., 500.),
            slot(T3, 620., 0., 300., 500.),
        ];
        assert_eq!(
            clipped_slots(&ok3, [1000., 600.], 2, Some(1))
                .unwrap()
                .len(),
            3
        );
    }
}

pub(crate) fn valid_settings(settings: &super::model::Settings) -> bool {
    matches!(settings.close_behavior.as_str(), "exit" | "tray")
        && matches!(settings.theme.as_str(), "system" | "light" | "dark")
        && (75..=200).contains(&settings.ui_zoom_percent)
        && settings.ui_zoom_percent.is_multiple_of(5)
        && (50..=200).contains(&settings.web_zoom_percent)
        && settings.web_zoom_percent.is_multiple_of(5)
        && matches!(settings.auto_sleep_minutes, 0 | 5 | 15 | 30)
        && matches!(settings.quota_poll_minutes, 0 | 15 | 30 | 60)
        && matches!(settings.session_keep_alive_hours, 0 | 6)
        && settings.auto_approve_level <= 3
        && match settings.download_directory {
            super::model::DownloadDirectory::Downloads
            | super::model::DownloadDirectory::Documents => {
                settings.custom_download_folder.is_none()
            }
            super::model::DownloadDirectory::Custom => settings
                .custom_download_folder
                .as_ref()
                .is_some_and(|path| path.is_absolute()),
        }
        && ((!settings.proxy.enabled
            && settings.proxy.host.is_empty()
            && settings.proxy.port == 0
            && matches!(settings.proxy.scheme.as_str(), "http" | "https" | "socks5"))
            || proxy_server(&settings.proxy).is_some())
}

pub(crate) fn proxy_server(proxy: &super::model::ProxySettings) -> Option<String> {
    use std::net::IpAddr;
    if !matches!(proxy.scheme.as_str(), "http" | "https" | "socks5") || proxy.port == 0 {
        return None;
    }
    let host = if let Ok(address) = proxy.host.parse::<IpAddr>() {
        match address {
            IpAddr::V4(_) => proxy.host.clone(),
            IpAddr::V6(_) => format!("[{}]", proxy.host),
        }
    } else {
        let host = proxy.host.strip_suffix('.').unwrap_or(&proxy.host);
        if host.is_empty()
            || host.len() > 253
            || !host.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && label.as_bytes()[0].is_ascii_alphanumeric()
                    && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                    && label
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            })
        {
            return None;
        }
        host.to_owned()
    };
    Some(format_proxy_endpoint(&proxy.scheme, &host, proxy.port))
}

pub(super) struct SessionProbeResult {
    pub nonce: String,
    pub session_status: &'static str,
    pub workspace_status: &'static str,
    pub vm_state: &'static str,
    pub probe_message: Option<&'static str>,
    pub page_health: Option<&'static str>,
    pub health_message: Option<&'static str>,
}

pub(super) struct ProfileProbeResult {
    pub nonce: String,
    pub profile: Option<super::model::MuseProfile>,
    pub agent_profile: bool,
    pub status: &'static str,
    pub profile_message: Option<&'static str>,
}

pub(super) fn probe_fields(
    input: &str,
    scheme: &str,
    count: usize,
) -> Option<(String, std::collections::HashMap<String, String>)> {
    probe_fields_range(input, scheme, count, count)
}

pub(super) fn probe_fields_range(
    input: &str,
    scheme: &str,
    min_count: usize,
    max_count: usize,
) -> Option<(String, std::collections::HashMap<String, String>)> {
    if input.len() > 32_768 {
        return None;
    }
    let url = tauri::Url::parse(input).ok()?;
    if url.scheme() != scheme
        || url.host_str() != Some("result")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let nonce = url.path().strip_prefix('/')?;
    if !canonical_id(nonce) {
        return None;
    }
    let mut values = std::collections::HashMap::new();
    for (key, value) in url.query_pairs() {
        if values.len() >= max_count
            || values
                .insert(key.into_owned(), value.into_owned())
                .is_some()
        {
            return None;
        }
    }
    (values.len() >= min_count && values.len() <= max_count).then(|| (nonce.to_owned(), values))
}

pub(super) fn parse_session_probe_url(input: &str) -> Option<SessionProbeResult> {
    let (nonce, values) = probe_fields_range(input, "muse-status", 4, 5)?;
    const ALLOWED_KEYS: &[&str] = &["auth", "workspace", "vm", "detail", "health"];
    if !values.keys().all(|k| ALLOWED_KEYS.contains(&k.as_str())) {
        return None;
    }
    let probe_message = match values.get("detail")?.as_str() {
        "session-confirmed" => Some("Muse /api/session 报告会话有效并已分配工作区。"),
        "session-unauthorized" => Some("会话接口要求重新认证（401）。"),
        "session-forbidden" => Some("站点拒绝访问（403），请在原页查看访问或安全验证提示。"),
        "session-rate-limited" => Some("站点限制查询频率（429），请稍后再试。"),
        "session-unassigned" => Some("站点未报告已分配的工作区，请检查原页状态。"),
        "session-unavailable" => Some("会话接口不可用或返回的数据无法解析。"),
        "login-surface" => Some("当前页面正在登录或等待安全验证，请在原页完成后重试。"),
        "session-network" => Some("会话请求未完成（网络错误或被重定向），请检查网络后重试。"),
        "session-timeout" => Some("未在规定时间内收到会话响应。"),
        _ => return None,
    };
    let session_status = match values.get("auth")?.as_str() {
        "confirmed" => "confirmed",
        "reauthRequired" => "reauthRequired",
        "unavailable" => "unavailable",
        "error" => "error",
        _ => return None,
    };
    let workspace_status = match values.get("workspace")?.as_str() {
        "assigned" => "assigned",
        "notAssigned" => "notAssigned",
        "unknown" => "unknown",
        _ => return None,
    };
    let vm_state = match values.get("vm")?.as_str() {
        "RUNNING" => "RUNNING",
        "STOPPED" => "STOPPED",
        "DISABLED" => "DISABLED",
        "unknown" => "unknown",
        _ => return None,
    };
    let (page_health, health_message) = match values.get("health").map(String::as_str) {
        Some("blocked") => (
            Some("blocked"),
            Some("检测到站点拦截页面（/blocked），请切换线路或人工检查原页。"),
        ),
        Some("error") => (
            Some("error"),
            Some("检测到页面异常提示（Application Error / 加载失败），可尝试刷新。"),
        ),
        Some("ok") => (Some("ok"), None),
        Some("unknown") | None => (None, None),
        Some(_) => return None,
    };
    Some(SessionProbeResult {
        nonce,
        session_status,
        workspace_status,
        vm_state,
        probe_message,
        page_health,
        health_message,
    })
}

pub(super) fn parse_profile_probe_url(input: &str) -> Option<ProfileProbeResult> {
    let (nonce, values) = probe_fields(input, "muse-profile", 5)?;
    let detail = values.get("detail")?.as_str();
    let profile_message = match detail {
        "complete" => Some("已读取当前智能体的名称和头像。"),
        "profile-partial" => Some("只读取到部分智能体资料；缺失字段保持原值。"),
        "profile-missing" => Some("未识别到当前智能体的名称或头像，原资料未更改。"),
        "site-only" => Some("只读到页面资料，未确认属于当前智能体，未写入账号。"),
        "avatar-unreadable" => Some("已找到头像，但图片读取或缩略图转换失败；保留原头像。"),
        "login-surface" => Some("当前页面正在登录或等待安全验证，请在原页完成后重试。"),
        "profile-unauthorized" => Some("会话接口要求重新认证（401）；未读取资料。"),
        "profile-network" => Some("资料请求未完成，请检查网络后重试；原资料未更改。"),
        "profile-timeout" => Some("未在规定时间内读到智能体资料；原资料未更改。"),
        _ => return None,
    };
    let failed = matches!(
        detail,
        "login-surface" | "profile-unauthorized" | "profile-network" | "profile-timeout"
    );
    // The receipt carries both identity pairs; the detail decides which one is authoritative and the other must be empty.
    let agent_fields = detail != "site-only";
    let (name_key, avatar_key, other_name_key, other_avatar_key) = if agent_fields {
        ("agentName", "agentAvatar", "name", "avatar")
    } else {
        ("name", "avatar", "agentName", "agentAvatar")
    };
    let raw_name = values.get(name_key)?;
    let raw_avatar = values.get(avatar_key)?;
    if !values.get(other_name_key)?.trim().is_empty()
        || !values.get(other_avatar_key)?.trim().is_empty()
    {
        return None;
    }
    if failed && (!raw_name.trim().is_empty() || !raw_avatar.trim().is_empty()) {
        return None;
    }
    let display_name = account_name(raw_name)
        .ok()
        .filter(|name| !name.is_empty() && !name.contains('@'));
    let avatar_data_url = validated_avatar(raw_avatar.trim());
    let profile = (display_name.is_some() || avatar_data_url.is_some()).then_some(
        super::model::MuseProfile {
            display_name,
            avatar_data_url,
        },
    );
    let agent_profile = agent_fields && profile.is_some();
    let status = if failed || !agent_fields {
        "unavailable"
    } else if profile.is_some() {
        "available"
    } else {
        "missing"
    };
    Some(ProfileProbeResult {
        nonce,
        profile,
        agent_profile,
        status,
        profile_message,
    })
}

pub(super) struct DiagResult {
    pub paths: Vec<String>,
    pub keys: Vec<String>,
    pub hook: bool,
}

/// Only API path names and JSON key names may travel through this receipt; nothing else is accepted.
pub(super) fn parse_diag_url(input: &str) -> Option<DiagResult> {
    let (_nonce, values) = probe_fields(input, "muse-diag", 3)?;
    let split = |raw: &str| {
        raw.split(',')
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let paths = split(values.get("paths")?);
    let keys = split(values.get("keys")?);
    let hook = matches!(values.get("hook")?.as_str(), "1");
    if paths.len() > 40 || keys.len() > 40 {
        return None;
    }
    let paths_ok = paths.iter().all(|path| {
        path.len() <= 64
            && path.starts_with("/api/")
            && path
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "/_.-".contains(c))
    });
    let keys_ok = keys
        .iter()
        .all(|key| key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    (paths_ok && keys_ok).then_some(DiagResult { paths, keys, hook })
}

pub(super) fn validated_avatar(input: &str) -> Option<String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    if input.len() > 10_000 {
        return None;
    }
    let png = STANDARD
        .decode(input.strip_prefix("data:image/png;base64,")?)
        .ok()?;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || !png.ends_with(b"\0\0\0\0IEND\xaeB`\x82")
    {
        return None;
    }
    let width = u32::from_be_bytes(png.get(16..20)?.try_into().ok()?);
    let height = u32::from_be_bytes(png.get(20..24)?.try_into().ok()?);
    ((1..=64).contains(&width) && (1..=64).contains(&height)).then(|| input.to_owned())
}

pub(super) fn valid_account_identifier(input: &str) -> bool {
    account_identifier(input).is_ok_and(|value| value.as_deref() == Some(input))
}

pub(super) fn valid_avatar(input: &str) -> bool {
    validated_avatar(input).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    const A: &str = "6ee7080e-e0ba-4a70-bd01-df306c2d351f";
    const B: &str = "194b5aa2-c1f4-45c3-9e00-ab0637999e4e";

    #[test]
    fn session_receipt_is_session_only_and_rejects_combined_or_unknown_fields() {
        let parsed = parse_session_probe_url(&format!(
            "muse-status://result/{A}?auth=confirmed&workspace=assigned&vm=RUNNING&detail=session-confirmed"
        ))
        .expect("session-only receipt");
        assert_eq!(parsed.session_status, "confirmed");
        assert_eq!(parsed.workspace_status, "assigned");
        assert_eq!(parsed.vm_state, "RUNNING");
        assert!(parsed.probe_message.is_some());
        for (auth, detail) in [
            ("reauthRequired", "session-unauthorized"),
            ("unavailable", "session-forbidden"),
            ("unavailable", "session-rate-limited"),
            ("unavailable", "session-unassigned"),
            ("unavailable", "session-unavailable"),
            ("unavailable", "login-surface"),
            ("error", "session-network"),
            ("error", "session-timeout"),
        ] {
            let parsed = parse_session_probe_url(&format!(
                "muse-status://result/{A}?auth={auth}&workspace=unknown&vm=unknown&detail={detail}"
            ))
            .expect("known session outcome");
            assert_eq!(parsed.session_status, auth);
            assert!(parsed.probe_message.is_some());
        }
        // The former combined receipt carried profile and quota fields; it is no longer accepted.
        let legacy = format!(
            "muse-status://result/{A}?auth=unavailable&workspace=unknown&vm=unknown&name=&avatar=&state=available&remaining=37&code="
        );
        assert!(parse_session_probe_url(&legacy).is_none());
        for invalid in [
            "detail=untrusted",
            "detail=complete",
            "detail=profile-missing",
            "auth=confirmed",
            "detail=session-confirmed&detail=session-confirmed",
            "detail=session-confirmed&extra=untrusted",
        ] {
            assert!(
                parse_session_probe_url(&format!(
                    "muse-status://result/{A}?auth=confirmed&workspace=assigned&vm=RUNNING&{invalid}"
                ))
                .is_none()
            );
        }
        assert!(
            parse_session_probe_url(&format!("muse-status://result/{A}?auth=confirmed")).is_none()
        );
        assert!(
            parse_session_probe_url(&format!("muse-status://result/{A}?{}", "a".repeat(33_000)))
                .is_none()
        );
    }

    #[test]
    fn profile_receipt_carries_only_attributable_agent_fields() {
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
        let receipt = |pairs: &[(&str, &str)]| {
            let mut url = tauri::Url::parse(&format!("muse-profile://result/{A}")).unwrap();
            url.query_pairs_mut().extend_pairs(pairs.iter().copied());
            parse_profile_probe_url(url.as_str())
        };
        let agent = receipt(&[
            ("detail", "complete"),
            ("name", ""),
            ("avatar", ""),
            ("agentName", "  Agent One  "),
            ("agentAvatar", png),
        ])
        .expect("attributable agent receipt");
        assert!(agent.agent_profile);
        assert_eq!(agent.status, "available");
        assert!(agent.profile_message.is_some());
        let profile = agent.profile.expect("agent profile");
        assert_eq!(profile.display_name.as_deref(), Some("Agent One"));
        assert_eq!(profile.avatar_data_url.as_deref(), Some(png));

        let site = receipt(&[
            ("detail", "site-only"),
            ("name", "Muse User"),
            ("avatar", ""),
            ("agentName", ""),
            ("agentAvatar", ""),
        ])
        .expect("site-only receipt");
        assert!(!site.agent_profile);
        assert_eq!(site.status, "unavailable");
        assert_eq!(
            site.profile
                .and_then(|profile| profile.display_name)
                .as_deref(),
            Some("Muse User")
        );

        let remote = receipt(&[
            ("detail", "avatar-unreadable"),
            ("name", ""),
            ("avatar", ""),
            ("agentName", "fixture@example.test"),
            ("agentAvatar", "https://muse.ai/avatar.png"),
        ])
        .expect("receipt with unusable fields");
        assert!(!remote.agent_profile);
        assert_eq!(remote.status, "missing");
        assert!(remote.profile.is_none());

        let missing = receipt(&[
            ("detail", "profile-missing"),
            ("name", ""),
            ("avatar", ""),
            ("agentName", ""),
            ("agentAvatar", ""),
        ])
        .expect("empty agent receipt");
        assert_eq!(missing.status, "missing");

        // Exactly one identity pair may be present.
        assert!(
            receipt(&[
                ("detail", "complete"),
                ("name", "x"),
                ("avatar", ""),
                ("agentName", "y"),
                ("agentAvatar", ""),
            ])
            .is_none()
        );
        // Failure outcomes never carry fields.
        for detail in [
            "login-surface",
            "profile-unauthorized",
            "profile-network",
            "profile-timeout",
        ] {
            assert!(
                receipt(&[
                    ("detail", detail),
                    ("name", ""),
                    ("avatar", ""),
                    ("agentName", "Late"),
                    ("agentAvatar", ""),
                ])
                .is_none()
            );
            assert!(
                receipt(&[
                    ("detail", detail),
                    ("name", "Late"),
                    ("avatar", ""),
                    ("agentName", ""),
                    ("agentAvatar", ""),
                ])
                .is_none()
            );
            let empty = receipt(&[
                ("detail", detail),
                ("name", ""),
                ("avatar", ""),
                ("agentName", ""),
                ("agentAvatar", ""),
            ])
            .expect("empty failure receipt");
            assert_eq!(empty.status, "unavailable");
        }
        for invalid in ["untrusted", "session-forbidden", "session-confirmed"] {
            assert!(
                receipt(&[
                    ("detail", invalid),
                    ("name", ""),
                    ("avatar", ""),
                    ("agentName", ""),
                    ("agentAvatar", ""),
                ])
                .is_none()
            );
        }
        assert!(
            parse_profile_probe_url(&format!(
                "muse-status://result/{A}?detail=complete&name=&avatar=&agentName=&agentAvatar="
            ))
            .is_none()
        );
        assert!(
            parse_profile_probe_url(&format!(
                "muse-profile://result/{A}?detail=complete&name=&avatar=&agentName="
            ))
            .is_none()
        );
    }

    #[test]
    fn name_trim_and_unicode() {
        assert_eq!(account_name("  工作账号 A  "), Ok("工作账号 A".into()));
        assert_eq!(account_name(""), Ok(String::new()));
        assert_eq!(account_name(" \t "), Ok(String::new()));
        assert!(account_name("a\nb").is_err());
        assert!(account_name(&"字".repeat(81)).is_err());
        assert!(required_account_identifier("").is_err());
        assert!(required_account_identifier(" \t ").is_err());
        assert_eq!(
            required_account_identifier(" owner@example.test "),
            Ok("owner@example.test".into())
        );
        assert!(required_account_identifier(&"x".repeat(255)).is_err());
        assert!(required_account_identifier("bad\nidentifier").is_err());
    }

    #[test]
    fn account_identifier_is_private_metadata_trimmed_and_migrated_only_from_clear_emails() {
        assert_eq!(
            initial_account_identifier("person+studio@example.test"),
            Some("person+studio@example.test".into())
        );
        for alias in [
            "Team Muse",
            "user@localhost",
            "a@@example.test",
            "name@bad..test",
        ] {
            assert_eq!(initial_account_identifier(alias), None, "{alias}");
        }
        assert_eq!(
            updated_account_identifier("owner@example.test", None, None),
            Ok("owner@example.test".into())
        );
        assert!(updated_account_identifier("My Alias", None, None).is_err());
        assert_eq!(
            updated_account_identifier("old@example.test", Some("saved"), None),
            Ok("saved".into())
        );
        assert_eq!(
            updated_account_identifier("Old name", Some("saved"), Some("  id-42  ")),
            Ok("id-42".into())
        );
        for blank in ["", " \t "] {
            assert!(updated_account_identifier("Old name", Some("saved"), Some(blank)).is_err());
            assert!(updated_account_identifier("old@example.test", None, Some(blank)).is_err());
        }
        assert!(updated_account_identifier("Old name", Some("bad\nid"), None).is_err());
        assert!(account_identifier(&"x".repeat(255)).is_err());
        assert!(account_identifier("bad\nidentifier").is_err());
    }

    #[test]
    fn persisted_avatar_accepts_only_small_png_data_urls() {
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
        assert!(valid_avatar(png));
        for unsafe_avatar in [
            "https://muse.ai/avatar.png",
            "data:image/jpeg;base64,AAAA",
            "",
        ] {
            assert!(!valid_avatar(unsafe_avatar), "{unsafe_avatar}");
        }
        assert!(!valid_avatar(&format!(
            "data:image/png;base64,{}",
            "A".repeat(10_000)
        )));
    }

    #[test]
    fn account_notes_and_settings_are_bounded_and_explicit() {
        assert_eq!(
            account_note("  工作备注\n第二行  "),
            Ok("工作备注\n第二行".into())
        );
        assert!(account_note(&"字".repeat(2001)).is_err());
        assert!(account_note("坏\0备注").is_err());

        let defaults = super::super::model::Settings::default();
        assert!(valid_settings(&defaults));
        let mut invalid = defaults.clone();
        invalid.ui_zoom_percent = 77;
        assert!(!valid_settings(&invalid));
        invalid = defaults;
        invalid.auto_sleep_minutes = 7;
        assert!(!valid_settings(&invalid));
    }

    #[test]
    fn ids_are_canonical_and_ownership_is_checked() {
        assert!(canonical_id(A));
        assert!(!canonical_id("../../profile"));
        assert!(!canonical_id(&A.to_uppercase()));
        assert!(!canonical_id("00000000-0000-0000-0000-000000000000"));
        assert!(owned_tab(A, A, B));
        assert!(!owned_tab(A, B, A));
        assert!(!owned_tab(A, A, "../tab"));
    }

    #[test]
    fn navigation_allows_only_explicit_safe_schemes() {
        for url in [
            "https://muse.ai/",
            "http://127.0.0.1:4311/auth?synthetic=1#x",
            "about:blank",
            "https://[::1]:4311/",
        ] {
            assert!(allowed_url(url), "{url}");
        }
        for url in [
            "javascript:alert(1)",
            "file:///C:/test",
            "data:text/html,hi",
            "about:config",
            "about:blank?x=1",
            "https://user:secret@muse.ai/",
            "https://@muse.ai/",
            "https:///muse.ai",
            "https://muse.ai\\@evil.test/",
            "https://muse.ai/\n",
            "//muse.ai/",
            "https://",
            " https://muse.ai/",
            "https://muse.ai/%0a",
        ] {
            assert!(!allowed_url(url), "{url}");
        }
    }

    #[test]
    fn layout_sets_active_bounds_and_shows_it_before_hiding_siblings() {
        let tabs = vec![A.to_owned(), B.to_owned()];
        assert_eq!(
            layout_steps(&tabs, Some(B)).collect::<Vec<_>>(),
            vec![
                LayoutStep::SetActiveBounds(B),
                LayoutStep::ShowActive(B),
                LayoutStep::Hide(A),
            ]
        );
        assert_eq!(
            layout_steps(&tabs, None).collect::<Vec<_>>(),
            vec![LayoutStep::Hide(A), LayoutStep::Hide(B)]
        );
        assert_eq!(
            layout_steps(&tabs, Some("missing")).collect::<Vec<_>>(),
            vec![LayoutStep::Hide(A), LayoutStep::Hide(B)]
        );
    }

    #[test]
    fn layout_bounds_are_clipped_to_the_native_client_area() {
        assert_eq!(
            clipped_layout_bounds([190., 173., 1000., 530.], [1113., 568.], 3, Some(2)),
            Some([190., 173., 923., 395.])
        );
        assert_eq!(
            clipped_layout_bounds([1200., 0., 100., 1.], [1280., 850.], 3, Some(2)),
            Some([1200., 0., 80., 1.])
        );
        assert_eq!(
            clipped_layout_bounds([0., 0., 1., 1.], [1280., 850.], 1, Some(1)),
            None
        );
        assert_eq!(
            clipped_layout_bounds([-1., 0., 1., 1.], [1280., 850.], 2, Some(1)),
            None
        );
    }
    #[test]
    fn layout_rejects_nonfinite_negative_stale_and_outside_window() {
        assert!(valid_bounds(
            [200., 100., 800., 600.],
            [1280., 850.],
            1,
            None
        ));
        assert!(valid_bounds([0., 0., 0., 0.], [1280., 850.], 2, Some(1)));
        assert!(!valid_bounds(
            [f64::NAN, 0., 1., 1.],
            [1280., 850.],
            2,
            Some(1)
        ));
        assert!(!valid_bounds(
            [0., 0., f64::INFINITY, 1.],
            [1280., 850.],
            2,
            Some(1)
        ));
        assert!(!valid_bounds([-1., 0., 1., 1.], [1280., 850.], 2, Some(1)));
        assert!(!valid_bounds(
            [1200., 0., 100., 1.],
            [1280., 850.],
            2,
            Some(1)
        ));
        assert!(!valid_bounds([0., 0., 1., 1.], [1280., 850.], 1, Some(1)));
        assert!(!valid_bounds([0., 0., 1., 1.], [1280., 850.], 0, Some(1)));
        assert!(!valid_bounds(
            [0., 0., 1., 1.],
            [f64::NAN, 850.],
            2,
            Some(1)
        ));
    }
}

pub(crate) fn format_proxy_endpoint(scheme: &str, host: &str, port: u16) -> String {
    let trimmed = host.trim();
    let wrapped = if trimmed.contains(':') && !trimmed.starts_with('[') {
        format!("[{trimmed}]")
    } else {
        trimmed.to_owned()
    };
    // Always preserve explicit :port (including :80) for Windows WebView2 --proxy-server parsing.
    format!("{scheme}://{wrapped}:{port}")
}

pub(crate) fn base_browser_args(debug: bool) -> String {
    let mut args = String::from(BASE_BROWSER_ARGS);
    if debug {
        args.push_str(" --remote-debugging-port=0");
    }
    args
}

pub(crate) fn browser_args(proxy: &super::model::ProxySettings, debug: bool) -> Option<String> {
    let server = if proxy.enabled {
        Some(proxy_server(proxy)?)
    } else {
        None
    };
    if server.is_none() && !debug {
        return None;
    }
    let mut args = String::from(BASE_BROWSER_ARGS);
    if let Some(server) = server {
        args.push_str(" --proxy-server=");
        args.push_str(&server);
    }
    if debug {
        args.push_str(" --remote-debugging-port=0");
    }
    Some(args)
}

const BASE_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";
const BACKGROUND_PROBE_ARGS: &str = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

/// A hidden probe view must keep timers and rendering at full rate; every other view is unchanged.
pub(crate) fn with_background_probe(base: Option<String>, background: bool) -> Option<String> {
    if !background {
        return base;
    }
    Some(match base {
        Some(mut args) => {
            args.push(' ');
            args.push_str(BACKGROUND_PROBE_ARGS);
            args
        }
        None => format!("{BASE_BROWSER_ARGS} {BACKGROUND_PROBE_ARGS}"),
    })
}

const GPU_COMPAT_ARGS: &str = "--disable-gpu --disable-gpu-compositing";
const WEBRTC_PROXY_GUARD_ARG: &str = "--force-webrtc-ip-handling-policy=disable_non_proxied_udp";

/// Append software-rendering flags when the user enables dual-GPU/black-screen compatibility mode.
pub(crate) fn with_gpu_compat(base: Option<String>, disable_gpu: bool) -> Option<String> {
    if !disable_gpu {
        return base;
    }
    Some(match base {
        Some(mut args) => {
            args.push(' ');
            args.push_str(GPU_COMPAT_ARGS);
            args
        }
        None => format!("{BASE_BROWSER_ARGS} {GPU_COMPAT_ARGS}"),
    })
}

/// Keep non-hibernated account WebView2 timers and rendering active in the background unless power save is enabled.
pub(crate) fn with_background_keep_active(
    base: Option<String>,
    keep_active: bool,
) -> Option<String> {
    if !keep_active {
        return base;
    }
    Some(match base {
        Some(mut args) => {
            if !args.contains("--disable-background-timer-throttling") {
                args.push(' ');
                args.push_str(BACKGROUND_PROBE_ARGS);
            }
            args
        }
        None => format!("{BASE_BROWSER_ARGS} {BACKGROUND_PROBE_ARGS}"),
    })
}

/// Force WebRTC to avoid non-proxied UDP when an account or global proxy is active.
pub(crate) fn with_webrtc_proxy_guard(base: Option<String>, proxy_active: bool) -> Option<String> {
    if !proxy_active {
        return base;
    }
    Some(match base {
        Some(mut args) => {
            if !args.contains("--force-webrtc-ip-handling-policy=") {
                args.push(' ');
                args.push_str(WEBRTC_PROXY_GUARD_ARG);
            }
            args
        }
        None => format!("{BASE_BROWSER_ARGS} {WEBRTC_PROXY_GUARD_ARG}"),
    })
}

/// Minimal init script to work around faulty hardware H.264 VideoDecoder probing during cloud browser takeover.
pub(crate) fn cloud_browser_h264_compat_script(enabled: bool) -> Option<&'static str> {
    if !enabled {
        return None;
    }
    Some(
        "(function(){try{if(location.origin!=='https://muse.ai'&&!location.hostname.endsWith('.muse.ai'))return;var VD=window.VideoDecoder;if(!VD||typeof VD.isConfigSupported!=='function')return;var orig=VD.isConfigSupported.bind(VD);VD.isConfigSupported=function(cfg){try{if(cfg&&typeof cfg.codec==='string'&&/^avc[13]\\./i.test(cfg.codec)){return Promise.resolve({supported:false,config:Object.assign({},cfg)});}}catch(_){}return orig(cfg);};}catch(_){}})();",
    )
}

#[cfg(test)]
mod proxy_tests {
    use super::*;
    use crate::browser::model::{ProxySettings, Settings};

    fn proxy(host: &str, port: u16) -> ProxySettings {
        ProxySettings {
            enabled: true,
            scheme: "http".into(),
            host: host.into(),
            port,
            username: None,
            has_password: false,
        }
    }

    #[test]
    fn proxy_validation_and_webview2_arguments_are_strict_and_complete() {
        assert_eq!(
            proxy_server(&proxy("proxy.example", 80)).as_deref(),
            Some("http://proxy.example:80")
        );
        assert_eq!(
            proxy_server(&proxy("192.0.2.1", 8080)).as_deref(),
            Some("http://192.0.2.1:8080")
        );
        assert_eq!(
            proxy_server(&proxy("2001:db8::1", 443)).as_deref(),
            Some("http://[2001:db8::1]:443")
        );
        for host in [
            "",
            "-bad.test",
            "bad-.test",
            "bad..test",
            "user@host",
            "host/path",
            "bad_host",
            "2001:db8:::1",
        ] {
            assert!(proxy_server(&proxy(host, 8080)).is_none(), "{host}");
        }
        assert!(proxy_server(&proxy("host.test", 0)).is_none());
        assert!(proxy_server(&proxy("host.test", 65535)).is_some());
        let args = browser_args(&proxy("proxy.example", 80), true).unwrap();
        assert_eq!(
            proxy_server(&ProxySettings {
                scheme: "https".into(),
                ..proxy("secure-proxy.example", 7161)
            })
            .as_deref(),
            Some("https://secure-proxy.example:7161")
        );
        assert_eq!(
            browser_args(
                &ProxySettings {
                    scheme: "https".into(),
                    ..proxy("secure-proxy.example", 7161)
                },
                false
            )
            .as_deref(),
            Some(
                "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --proxy-server=https://secure-proxy.example:7161"
            )
        );
        assert_eq!(
            args,
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --proxy-server=http://proxy.example:80 --remote-debugging-port=0"
        );
        assert!(browser_args(&ProxySettings::default(), false).is_none());
        assert!(browser_args(&proxy("host.test --evil", 80), false).is_none());
        assert_eq!(
            format_proxy_endpoint("http", "proxy.example", 80),
            "http://proxy.example:80"
        );
        assert_eq!(
            format_proxy_endpoint("socks5", "::1", 1080),
            "socks5://[::1]:1080"
        );
        assert_eq!(base_browser_args(false), BASE_BROWSER_ARGS);
        assert!(base_browser_args(true).ends_with(" --remote-debugging-port=0"));

        let invalid = Settings {
            proxy: proxy("host.test", 0),
            ..Settings::default()
        };
        assert!(!valid_settings(&invalid));
        let invalid = Settings {
            auto_sleep_minutes: 7,
            ..Settings::default()
        };
        assert!(!valid_settings(&invalid));
    }
}

#[cfg(test)]
mod background_probe_tests {
    use super::*;

    #[test]
    fn background_probe_arguments_are_added_without_changing_other_views() {
        let proxy = Some("--proxy-server=http://proxy.example:80".to_owned());
        assert_eq!(with_background_probe(proxy.clone(), false), proxy);
        assert_eq!(with_background_probe(None, false), None);
        let hidden = with_background_probe(None, true).unwrap();
        assert!(hidden.starts_with(BASE_BROWSER_ARGS));
        assert!(hidden.ends_with(BACKGROUND_PROBE_ARGS));
        assert_eq!(
            with_background_probe(proxy, true).unwrap(),
            format!("--proxy-server=http://proxy.example:80 {BACKGROUND_PROBE_ARGS}")
        );
    }
}

#[cfg(test)]
mod diag_tests {
    use super::*;

    #[test]
    fn a_diagnostic_receipt_carries_only_path_and_key_names() {
        let nonce = uuid::Uuid::new_v4().to_string();
        let parsed = parse_diag_url(&format!(
            "muse-diag://result/{nonce}?paths=/api/session,/api/auth/check&keys=status,vm_state&hook=1"
        ))
        .unwrap();
        assert_eq!(parsed.paths, vec!["/api/session", "/api/auth/check"]);
        assert_eq!(parsed.keys, vec!["status", "vm_state"]);
        assert!(parsed.hook);
        assert!(
            parse_diag_url(&format!(
                "muse-diag://result/{nonce}?paths=https://evil.test&keys=a&hook=1"
            ))
            .is_none()
        );
        assert!(
            parse_diag_url(&format!(
                "muse-diag://result/{nonce}?paths=/api/session&keys=display name&hook=1"
            ))
            .is_none()
        );
        assert!(
            parse_diag_url("muse-diag://result/not-a-uuid?paths=/api/session&keys=a&hook=1")
                .is_none()
        );
    }

    #[test]
    fn oauth_urls_with_long_pkce_queries_are_allowed_while_credentials_and_bad_schemes_fail() {
        let long_state = "a".repeat(256);
        let oauth = format!(
            "https://github.com/login/oauth/authorize?client_id=test&scope=read:user&state={long_state}&code_challenge=xyz&code_challenge_method=S256"
        );
        assert!(allowed_url(&oauth));
        assert!(allowed_url(
            "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=123"
        ));
        assert!(allowed_url("about:blank"));
        assert!(!allowed_url("https://user:pass@github.com/login"));
        assert!(!allowed_url("javascript:alert(1)"));
        assert!(!allowed_url("file:///etc/passwd"));
        assert!(!allowed_url("data:text/html,<script>alert(1)</script>"));
    }

    #[test]
    fn with_gpu_compat_appends_flags_only_when_enabled() {
        assert_eq!(with_gpu_compat(None, false), None);
        assert_eq!(
            with_gpu_compat(Some("--foo=1".into()), false),
            Some("--foo=1".into())
        );
        assert!(
            with_gpu_compat(None, true)
                .unwrap()
                .contains("--disable-gpu --disable-gpu-compositing")
        );
        assert!(
            with_gpu_compat(Some("--foo=1".into()), true)
                .unwrap()
                .ends_with("--disable-gpu --disable-gpu-compositing")
        );
    }
}
