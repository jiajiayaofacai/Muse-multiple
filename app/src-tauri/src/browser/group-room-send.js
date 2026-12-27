// Group chat room single-shot safe sender. Never overwrites drafts, interrupts modals, or double-clicks.
(function send({ nonce, prompt, expiresAt }) {
  try {
    const timely = () => Number.isSafeInteger(expiresAt) && Date.now() < expiresAt;
    const validRoute = () => {
      const p = location.pathname;
      return window.top === window && location.origin === 'https://muse.ai'
        && (p === '/' || p === '/thread/new' || /^\/thread\/[A-Za-z0-9_-]{1,128}$/.test(p))
        && !location.search && !location.hash && document.readyState === 'complete' && timely();
    };
    if (typeof nonce !== 'string' || !nonce || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 40000) {
      return 'not_ready';
    }
    if (!validRoute()) return 'not_ready';

    const visible = el => {
      if (!el || !el.isConnected) return false;
      if (typeof el.checkVisibility === 'function') {
        try { return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); } catch (_) { /* fallback */ }
      }
      return !(el.closest && el.closest('[hidden],[inert],[aria-hidden="true"]'));
    };

    const busySelector = 'dialog[open],[role="dialog"],[aria-modal="true"],[type="password" i],[autocomplete="one-time-code" i],[data-testid="composer-stop-button"],[data-testid="hatch-composer-stop-button"]';
    for (const blocker of document.querySelectorAll(busySelector)) {
      if (visible(blocker)) return 'busy_or_modal';
    }

    const excluded = 'aside,nav,[role="navigation"],div[class*="chat-user-bubble"],div[class*="group/msg"],div[class*="hatch-chat-groupable-bubble"]';
    const fields = [...document.querySelectorAll('textarea:not(:disabled):not([readonly])')]
      .filter(el => visible(el) && !(typeof el.closest === 'function' && el.closest(excluded)));
    if (fields.length !== 1) return 'not_ready';
    const field = fields[0];

    const roots = [];
    for (let el = field.parentElement; el && el !== document.body && roots.length < 5; el = el.parentElement) {
      roots.push(el);
      if (el.tagName === 'FORM') break;
    }
    const local = selector => roots.map(r => r.querySelector?.(selector)).find(Boolean);

    const hasAttachment = () => roots.some(r => {
      if ([...(r.querySelectorAll?.('button[aria-label]') || [])].some(b => /^(?:remove attachment|移除附件|删除附件)$/i.test(b.getAttribute?.('aria-label') || b.ariaLabel || ''))) return true;
      for (const input of r.querySelectorAll?.('input[type="file" i]') || []) {
        if (input.files && input.files.length > 0) return true;
      }
      return false;
    });
    if ((field.value && field.value.trim().length > 0) || hasAttachment()) return 'draft_exists';

    const findSendButton = () => {
      const direct = local('button[data-testid="hatch-composer-send-button"],button[data-testid="composer-send-button"],button[data-testid="send-button"],button[aria-label="Send" i],button[aria-label="Send message" i],button[aria-label="发送"],button[aria-label="发送消息"],button[aria-label="發送"],button[aria-label="送出"]');
      if (direct && visible(direct)) return direct;
      const labelRx = /^(?:send(?:\s+message)?|发送(?:消息)?|發送(?:訊息)?|傳送(?:訊息)?|送出)$/i;
      const testIdRx = /^(?:hatch-composer-send-button|composer-send-button|send-button)$/i;
      for (const r of roots) {
        const found = [...(r.querySelectorAll?.('button,[role="button"]') || [])].find(b => {
          if (!visible(b) || (typeof b.closest === 'function' && b.closest(excluded))) return false;
          const aria = (b.getAttribute?.('aria-label') || '').trim();
          const tid = (b.getAttribute?.('data-testid') || '').trim();
          const text = (b.innerText || b.textContent || '').trim();
          return testIdRx.test(tid) || labelRx.test(aria) || labelRx.test(text);
        });
        if (found) return found;
      }
      return null;
    };

    let dispatched = false;
    window.__museGroupRoomPoll = value => {
      try {
        if (value !== nonce) return 'not_ready';
        if (dispatched) return 'dispatched';
        if (!validRoute() || !field.isConnected) return 'not_ready';
        for (const blocker of document.querySelectorAll(busySelector)) {
          if (visible(blocker)) return 'busy_or_modal';
        }
        if (field.value !== prompt) return 'draft_exists';
        const button = findSendButton();
        if (!button) return 'waiting';
        if (button.disabled || button.getAttribute?.('aria-disabled') === 'true') return 'waiting';
        dispatched = true;
        button.click();
        return 'dispatched';
      } catch {
        return 'unknown';
      }
    };

    if (typeof field.focus === 'function') field.focus();
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setValue) setValue.call(field, prompt);
    else field.value = prompt;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return 'prepared';
  } catch {
    return 'unknown';
  }
})
