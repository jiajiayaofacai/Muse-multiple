// One synchronous top-document sample. Nothing is installed on the page.
(() => {
  try {
    if (window.top !== window || window.opener !== null || location.origin !== 'https://muse.ai' ||
        !/^\/thread\/[A-Za-z0-9_-]{1,128}$/.test(location.pathname) || location.search.length !== 0 ||
        location.hash.length !== 0 || document.readyState !== 'complete') return null;

    // An auth overlay, frame or unrelated text input makes the document ambiguous.
    if (document.querySelector('iframe,dialog[open],[role="dialog"],[aria-modal="true"],' +
        'input:not([type="file" i]):not([type="hidden" i]):not([type="submit" i]):not([type="button" i]):not([type="checkbox" i]):not([type="radio" i]),' +
        '[type="password" i],[autocomplete]:not([autocomplete="on" i]):not([autocomplete="off" i]),' +
        '[inputmode="numeric" i],[name*="otp" i],[id*="otp" i],[name*="password" i],[id*="password" i]')) return null;

    const stop = 'button[data-testid="hatch-composer-stop-button"],button[data-testid="composer-stop-button"]';
    const controls = document.querySelectorAll('button[data-testid="hatch-composer-send-button"],button[data-testid="composer-send-button"],' + stop);
    const editors = document.querySelectorAll('textarea,[contenteditable]:not([contenteditable="false" i])');
    if (controls.length !== 1 || editors.length !== 1) return null;
    const scope = 'form,[data-testid="hatch-composer"],[data-testid="composer"]';
    const root = controls[0].closest(scope);
    const field = editors[0];
    const excluded = '[hidden],[inert],[aria-hidden="true"],article,[role="log"],[class*="chat-user-bubble"],[class*="hatch-agent-bubble"],[class*="group/msg"]';
    const visible = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    if (!root || field.closest(scope) !== root || field.closest(excluded) || controls[0].closest(excluded) ||
        !visible(field) || !visible(controls[0]) ||
        field.matches(':disabled,[readonly],[type],[aria-disabled="true"],[aria-readonly="true"]')) return null;

    const count = n => Number.isSafeInteger(n) && n >= 0;
    let draft = false;
    if (field.matches('textarea')) {
      const n = field.textLength;
      if (!count(n)) return null;
      draft = n > 0;
    } else {
      if (!field.matches('[contenteditable="true" i],[contenteditable="plaintext-only" i],[contenteditable=""]')) return null;
      // Accept plain text nodes and the browser's single empty <br> placeholder only.
      const nodes = field.childNodes;
      if (nodes.length > 32) return null;
      for (const node of nodes) {
        if (node.nodeType === 1 && node.nodeName === 'BR' && nodes.length === 1) continue;
        if (node.nodeType !== 3) return null;
        const n = node.length;
        if (!count(n)) return null;
        draft ||= n > 0;
      }
    }

    let upload = !!root.querySelector('[data-testid="hatch-composer-attachment"],[data-testid="composer-attachment"],' +
      'button[aria-label="Remove attachment" i],button[aria-label="移除附件"],button[aria-label="删除附件"]');
    const files = document.querySelectorAll('input[type="file" i]');
    if (files.length > 16) return null;
    for (const input of files) {
      if (input.closest(scope) !== root) return null;
      const n = input.files?.length;
      if (!count(n)) return null;
      upload ||= n > 0;
    }
    const generating = !!document.querySelector(stop + ',[aria-busy="true" i],[role="progressbar"],progress,' +
      'button[aria-label="Stop generating" i],[data-generating="true" i]');
    // An enabled send control on an apparently empty composer can mean an unrecognized attachment.
    if (!draft && !upload && !generating &&
        (!controls[0].matches(':disabled,[aria-disabled="true" i]') || root.querySelector('img,video,audio,canvas'))) return null;
    return { __proto__: null, draft, upload, generating };
  } catch {
    return null;
  }
})()
