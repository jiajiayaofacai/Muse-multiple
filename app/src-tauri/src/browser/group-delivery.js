// A confirmed local task only. No history reads, network calls or remote-to-native IPC.
(function prepare({ nonce, path, prompt, expiresAt }) {
  try {
    const timely = () => Number.isSafeInteger(expiresAt) && Date.now() < expiresAt;
    const route = () => window.top === window && window.opener === null && location.origin === 'https://muse.ai'
      && /^\/thread\/[A-Za-z0-9_-]{1,128}$/.test(path) && location.pathname === path
      && !location.search && !location.hash && document.readyState === 'complete' && timely();
    const unsafePage = () => !!document.querySelector('iframe,dialog[open],[role="dialog"],[aria-modal="true"],[aria-busy="true"],[role="progressbar"],progress,' +
      'input:not([type="file" i]):not([type="hidden" i]):not([type="submit" i]):not([type="button" i]):not([type="checkbox" i]):not([type="radio" i]),' +
      '[type="password" i],[autocomplete="one-time-code" i],[data-testid="composer-stop-button"],[data-testid="hatch-composer-stop-button"]');
    if (!route() || typeof nonce !== 'string' || !nonce || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 40000 || unsafePage()) return 'blocked';
    const fields = document.querySelectorAll('textarea,[contenteditable]:not([contenteditable="false" i])');
    const buttons = document.querySelectorAll('button[data-testid="hatch-composer-send-button"],button[data-testid="composer-send-button"],button[data-testid="send-button"]');
    if (fields.length !== 1 || buttons.length !== 1) return 'blocked';
    const field = fields[0], button = buttons[0];
    const scope = 'form,[data-testid="hatch-composer"],[data-testid="composer"]';
    const root = field.closest(scope);
    const visible = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const usable = () => field.isConnected && button.isConnected && field.matches('textarea:not(:disabled):not([readonly])')
      && root && button.closest(scope) === root && !field.closest('[inert],[hidden],[aria-hidden="true"],article,aside,nav,[role="log"]')
      && !button.closest('[inert],[hidden],[aria-hidden="true"]') && visible(field) && visible(button);
    const attached = () => {
      if (root.querySelector('[data-testid="hatch-composer-attachment"],[data-testid="composer-attachment"],button[aria-label="Remove attachment" i],button[aria-label="移除附件"],button[aria-label="删除附件"]')) return true;
      for (const input of document.querySelectorAll('input[type="file" i]')) {
        if (input.closest(scope) !== root || !input.files || input.files.length > 0) return true;
      }
      return false;
    };
    if (!usable() || field.value || attached()) return 'blocked';
    let dispatched = false;
    window.__museGroupDelivery = {
      poll(value) {
        try {
          if (value !== nonce) return 'blocked';
          if (dispatched) return 'dispatched';
          if (!route() || unsafePage() || !usable() || attached() || field.value !== prompt) return 'blocked';
          if (button.disabled || button.getAttribute('aria-disabled') === 'true') return 'waiting';
          dispatched = true; // Set before click; exceptions or repeated polling never click twice.
          button.click();
          return 'dispatched';
        } catch { return 'unknown'; }
      },
    };
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, prompt);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return 'prepared';
  } catch { return 'blocked'; }
})
