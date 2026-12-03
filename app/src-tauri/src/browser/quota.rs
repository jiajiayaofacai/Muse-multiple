use super::{
    AppError,
    model::AccountQuota,
    registry::{self, Registry},
    views,
};
use std::{collections::HashMap, thread, time::Duration};
use tauri::AppHandle;
use uuid::Uuid;

const QUOTA_MAX_AGE_MS: u64 = 5 * 60_000;
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) struct QuotaProbeResult {
    pub nonce: String,
    pub state: &'static str,
    pub remaining_percent: Option<u8>,
    pub safe_message: Option<String>,
}

const SCRIPT: &str = r#"(()=>{const nonce='__NONCE__';let done=false;let timer;const report=(state,remaining='',code='')=>{if(done)return;done=true;clearTimeout(timer);location.href='muse-quota://result/'+nonce+'?'+new URLSearchParams({state,remaining,code})};timer=setTimeout(()=>report('unknown','','timeout'),12000);const parse=(body)=>{for(const line of body.split(/\n/)){const at=line.search(/[\[{]/);if(at<0)continue;try{const root=JSON.parse(line.slice(at));const visit=(v,d=0)=>{if(!v||d>5)return null;if(Array.isArray(v)){for(const x of v){const r=visit(x,d+1);if(r)return r}return null}if(typeof v==='object'){const s=v.subscription&&v.subscription.usage?v.subscription:v;const u=s.usage;if(u&&typeof u==='object'&&('percentUsed'in u||'percent_used'in u||'state'in u||'quotaStatus'in u||'quota_status'in u)){const state=String(u.state||'');const status=String(u.quotaStatus||u.quota_status||'');if(state==='UNLIMITED')return {state:'unlimited',remaining:''};const raw=u.percentUsed??u.percent_used;if(raw!==null&&raw!==undefined&&raw!==''&&Number.isFinite(Number(raw)))return {state:Number(raw)>=100||status==='DEPLETED'?'depleted':'available',remaining:String(Math.max(0,Math.min(100,Math.round(100-Number(raw)))))};if(status==='DEPLETED')return {state:'depleted',remaining:'0'};if(status==='LOW'||status==='NORMAL')return {state:'available',remaining:''}}for(const x of Object.values(v)){const r=visit(x,d+1);if(r)return r}}return null};const found=visit(root);if(found)return found}catch(_){}}return null};(async()=>{try{const home=await fetch('/',{credentials:'include',cache:'no-store',redirect:'error'});if(home.status===401){report('unknown','','reauth');return}if(!home.ok)throw Error();const html=await home.text();const paths=[...new Set(html.match(/\/_next\/static\/[^"' ]+\.js/g)||[])].slice(0,12);let action=null;for(const path of paths){const r=await fetch(path,{credentials:'include',cache:'force-cache',redirect:'error'});if(!r.ok)continue;const js=await r.text();const pos=js.indexOf('fetchSubscriptionAction');if(pos<0)continue;const chunk=js.slice(Math.max(0,pos-260),pos);const maker=chunk.lastIndexOf('createServerReference');if(maker<0)continue;const ids=chunk.slice(maker).match(/["']([a-f0-9]{32,64})["']/g);if(ids?.length){action=ids[ids.length-1].slice(1,-1);break}}if(!action){report('unknown','','unsupported');return}const response=await fetch('/',{method:'POST',credentials:'include',redirect:'error',headers:{'Accept':'text/x-component','Content-Type':'text/plain;charset=UTF-8','Next-Action':action},body:'[{"includeAgreement":true}]'});if(response.status===401){report('unknown','','reauth');return}if(!response.ok)throw Error();const found=parse(await response.text());if(!found){report('unknown','','unsupported');return}report(found.state,found.remaining)}catch(_){report('unknown','','network')}})()})();"#;

pub(super) fn refresh(app: &AppHandle, account: &str, tab: &str) -> Result<(), AppError> {
    let view = views::get(app, account, tab)?;
    let current = view.url().map_err(AppError::native)?;
    if current.scheme() != "https" || current.host_str() != Some("muse.ai") {
        return Err(AppError::new(
            "quota_probe_wrong_page",
            "额度检查仅支持当前 Muse 主站标签",
        ));
    }
    let nonce = Uuid::new_v4().to_string();
    registry::lock(app)?.begin_quota_probe(account, tab, &nonce)?;
    if let Err(error) = view.eval(SCRIPT.replace("__NONCE__", &nonce)) {
        if let Ok(mut registry) = registry::lock(app) {
            registry.fail_quota_probe(account, tab, &nonce, "network");
        }
        return Err(AppError::native(error));
    }
    let timeout_app = app.clone();
    let timeout_account = account.to_owned();
    let timeout_tab = tab.to_owned();
    thread::spawn(move || {
        thread::sleep(PROBE_TIMEOUT);
        let completed = registry::lock(&timeout_app).is_ok_and(|mut registry| {
            registry.fail_quota_probe(&timeout_account, &timeout_tab, &nonce, "timeout")
        });
        if completed {
            let _ = views::emit(&timeout_app);
        }
    });
    Ok(())
}
pub(super) fn complete(registry: &mut Registry, account: &str, tab: &str, input: &str) -> bool {
    let Some(result) = parse(input) else {
        return false;
    };
    registry.complete_quota_probe(account, tab, result)
}

fn parse(input: &str) -> Option<QuotaProbeResult> {
    let url = tauri::Url::parse(input).ok()?;
    if url.scheme() != "muse-quota"
        || url.host_str() != Some("result")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let nonce = url.path_segments()?.collect::<Vec<_>>();
    if nonce.len() != 1 || !super::logic::canonical_id(nonce[0]) {
        return None;
    }
    let pairs = url.query_pairs().collect::<Vec<_>>();
    if pairs.len() != 3 {
        return None;
    }
    let mut values = HashMap::new();
    for (key, value) in pairs {
        if values
            .insert(key.into_owned(), value.into_owned())
            .is_some()
        {
            return None;
        }
    }
    let state = match values.get("state")?.as_str() {
        "available" => "available",
        "unlimited" => "unlimited",
        "depleted" => "depleted",
        "unknown" => "unknown",
        _ => return None,
    };
    let raw_remaining = values.get("remaining")?;
    let remaining_percent = if raw_remaining.is_empty() {
        None
    } else {
        let value = raw_remaining.parse::<u8>().ok()?;
        (value <= 100).then_some(value)
    };
    if state == "available" && remaining_percent == Some(0)
        || state == "depleted" && remaining_percent != Some(0)
        || state == "unlimited" && remaining_percent.is_some()
        || state == "unknown" && remaining_percent.is_some()
    {
        return None;
    }
    let safe_message = match values.get("code")?.as_str() {
        "" => None,
        "timeout" => Some("额度查询超时；不会据此判断账号已退出".to_owned()),
        "reauth" => Some("Muse 要求重新认证；请在该账号页面完成登录".to_owned()),
        "unsupported" => Some("当前 Muse 页面没有可识别的额度数据".to_owned()),
        "network" | "quota" => Some("额度查询失败；网络错误不代表账号已退出".to_owned()),
        _ => return None,
    };
    Some(QuotaProbeResult {
        nonce: nonce[0].to_owned(),
        state,
        remaining_percent,
        safe_message,
    })
}

fn known_remaining(quota: &AccountQuota, now: u64) -> Option<u8> {
    if quota.state == "checking"
        || quota
            .checked_at
            .is_none_or(|checked| now.saturating_sub(checked) > QUOTA_MAX_AGE_MS)
    {
        return None;
    }
    match quota.state {
        "unlimited" => Some(101),
        "available" => quota.remaining_percent.filter(|value| *value > 0),
        _ => None,
    }
}

pub(super) fn switch_highest(app: &AppHandle) -> Result<(), AppError> {
    let runtimes = registry::lock(app)?.snapshot.runtimes.clone();
    let mut highest: Option<(String, u8)> = None;
    for runtime in runtimes {
        if crate::creative::account_busy(app, &runtime.account_id)? {
            continue;
        }
        let Some(quota) = runtime.quota else {
            continue;
        };
        let Some(remaining) = known_remaining(&quota, registry::now()) else {
            continue;
        };
        if highest.as_ref().is_none_or(|(_, best)| remaining > *best) {
            highest = Some((runtime.account_id, remaining));
        }
    }
    let target = highest.map(|(account, _)| account).ok_or_else(|| {
        AppError::new(
            "quota_unavailable",
            "没有未过期、已知且可切换的额度；先刷新额度",
        )
    })?;
    super::actions::activate_for_quota(app, &target)
}

pub(super) fn unknown(code: &str) -> AccountQuota {
    let safe_message = match code {
        "timeout" => "额度查询超时；不会据此判断账号已退出",
        "reauth" => "Muse 要求重新认证；请在该账号页面完成登录",
        "unsupported" => "当前 Muse 页面没有可识别的额度数据",
        _ => "额度查询失败；网络错误不代表账号已退出",
    };
    AccountQuota {
        state: "unknown",
        remaining_percent: None,
        checked_at: Some(registry::now()),
        safe_message: Some(safe_message.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quota_result_requires_valid_nonce_state_and_remaining_value() {
        let nonce = Uuid::new_v4().to_string();
        let valid = parse(&format!(
            "muse-quota://result/{nonce}?state=available&remaining=42&code="
        ))
        .expect("valid synthetic quota result");
        assert_eq!(valid.nonce, nonce);
        assert_eq!(valid.remaining_percent, Some(42));
        assert!(
            parse(&format!(
                "muse-quota://result/{nonce}?state=available&remaining=0&code="
            ))
            .is_none()
        );
        assert!(
            parse(&format!(
                "muse-quota://result/{nonce}?state=depleted&remaining=20&code="
            ))
            .is_none()
        );
        assert!(
            parse(&format!(
                "muse-quota://result/{nonce}?state=unknown&remaining=20&code="
            ))
            .is_none()
        );
        assert!(parse("https://muse.ai/result?state=available&remaining=42&code=").is_none());
        assert!(
            parse("muse-quota://result/not-a-uuid?state=available&remaining=42&code=").is_none()
        );
    }

    #[test]
    fn quota_failures_remain_unknown_and_do_not_imply_logout() {
        let quota = unknown("timeout");
        assert_eq!(quota.state, "unknown");
        assert_eq!(quota.remaining_percent, None);
        assert!(
            quota
                .safe_message
                .as_deref()
                .is_some_and(|message| message.contains("不会据此判断账号已退出"))
        );
    }
    #[test]
    fn only_fresh_known_positive_or_unlimited_quota_is_switchable() {
        let now = QUOTA_MAX_AGE_MS + 10;
        let quota = |state, remaining_percent, checked_at| AccountQuota {
            state,
            remaining_percent,
            checked_at,
            safe_message: None,
        };
        assert_eq!(
            known_remaining(&quota("available", Some(42), Some(now)), now),
            Some(42)
        );
        assert_eq!(
            known_remaining(
                &quota("available", Some(20), Some(now - QUOTA_MAX_AGE_MS)),
                now
            ),
            Some(20)
        );
        assert_eq!(
            known_remaining(&quota("unlimited", None, Some(now)), now),
            Some(101)
        );
        assert_eq!(
            known_remaining(&quota("available", Some(0), Some(now)), now),
            None
        );
        assert_eq!(
            known_remaining(&quota("depleted", Some(0), Some(now)), now),
            None
        );
        assert_eq!(
            known_remaining(&quota("unknown", None, Some(now)), now),
            None
        );
        assert_eq!(known_remaining(&quota("checking", None, None), now), None);
        assert_eq!(
            known_remaining(
                &quota("available", Some(80), Some(now - QUOTA_MAX_AGE_MS - 1)),
                now
            ),
            None
        );
        assert_eq!(
            known_remaining(&quota("available", Some(80), None), now),
            None
        );
    }
}
