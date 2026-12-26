// Opt-in L0-L3 auto-approve assistant for Muse tool permission prompts.
// Hard-blocks dangerous actions (delete/logout/payment/password/card/secretId)
// and strictly ignores approval history and negative buttons.
((level = 0) => {
  if (location.origin !== 'https://muse.ai') return 'wrong-origin';
  const state = (window.__museAutoApprove = window.__museAutoApprove || {
    timer: 0,
    level: 0,
    lastClickAt: 0,
    clicks: 0,
    maxClicks: 6,
  });
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = 0;
  }
  state.level = Number(level) || 0;
  if (state.level <= 0) return 'disabled';

  const DANGER_RE = /(?:删除|注销|清空|移除|退出登录|登出|支付|付款|购买|充值|订阅|扣款|改密|修改密码|银行卡|信用卡|密钥|delete|remove|erase|wipe|destroy|logout|log\s+out|sign\s+out|deactivate|payment|pay\b|purchase|buy\b|subscribe|billing|password|card\s*number|cardfill|secretid|token)/i;
  const HISTORY_RE = /(?:approval\s+history|批准记录|审批记录|历史记录|分钟前|小时前|昨天|minutes?\s+ago|hours?\s+ago)/i;
  const NEGATIVE_RE = /^(?:不发送|拒绝|取消|不允许|deny|decline|cancel|reject|don'?t\s+allow|no\b)/i;
  const SAFE_ALLOW_RE = /^(?:总是允许此站点|始终允许|允许一次|允许|批准|allow\s+once|always\s+allow(?:\s+this\s+site)?|allow|approve)$/i;
  const CARD_SELECTORS = '[role="group"][aria-label*="批准请求"], [role="group"][aria-label*="审批请求"], [role="group"][aria-label*="approval request" i], section[aria-label="需要审核"], section[aria-label*="Needs review" i], [role="dialog"], [role="alertdialog"]';

  const isVisible = el => !el.closest('[hidden], [inert], [aria-hidden="true"]') && el.getClientRects().length > 0 && el.checkVisibility?.({ visibilityProperty: true }) !== false;

  function scanOnce() {
    if (state.level <= 0) return;
    if (state.level === 1 && document.hidden) return;
    const now = Date.now();
    if (now - state.lastClickAt < 1000 || state.clicks >= state.maxClicks) return;
    for (const card of document.querySelectorAll(CARD_SELECTORS)) {
      if (!isVisible(card)) continue;
      const cardText = (card.innerText || card.textContent || '').trim();
      if (!cardText || HISTORY_RE.test(cardText) || DANGER_RE.test(cardText)) continue;
      const buttons = Array.from(card.querySelectorAll('button, [role="button"]')).filter(el => isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
      const target = buttons.find(btn => {
        const label = (btn.innerText || btn.textContent || btn.getAttribute('aria-label') || '').trim();
        if (!label || NEGATIVE_RE.test(label) || DANGER_RE.test(label)) return false;
        return SAFE_ALLOW_RE.test(label);
      });
      if (target) {
        state.lastClickAt = now;
        state.clicks += 1;
        target.click();
        return;
      }
    }
  }

  state.timer = setInterval(() => {
    try { scanOnce(); } catch (_) { /* Never disrupt the page. */ }
  }, 2000);
  scanOnce();
  return 'enabled';
})
