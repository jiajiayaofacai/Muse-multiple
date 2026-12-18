// Installed once, on a fresh Muse thread. No remote-to-native IPC or cross-origin fetch.
(function start({ prompt, mode, reference, limit }) {
  if (window.top !== window || location.origin !== 'https://muse.ai' || location.pathname !== '/thread/new') return 'composer';
  const user = 'div[class*="hatch-chat-groupable-bubble"][class*="chat-user-bubble"]';
  const agent = 'div[class*="hatch-agent-bubble-bg"]';
  const field = document.querySelector('textarea:not(:disabled)');
  if (!field || field.value || document.querySelector(`${user},${agent}`)) return 'composer';
  const roots = [];
  for (let el = field.parentElement; el && el !== document.body && roots.length < 5; el = el.parentElement) {
    roots.push(el);
    if (el.tagName === 'FORM') break;
  }
  const local = selector => roots.map(r => r.querySelector(selector)).find(Boolean);
  const attached = () => roots.some(r => [...r.querySelectorAll('button[aria-label]')].some(b => /^(remove attachment|移除附件|删除附件)$/i.test(b.ariaLabel || '')));
  if (attached()) return 'composer';
  if (reference) {
    const input = local('input[type="file"]');
    if (!input) return 'attachment';
    const comma = reference.indexOf(',');
    const mime = reference.slice(5, reference.indexOf(';'));
    const binary = atob(reference.slice(comma + 1));
    const data = new Uint8Array(binary.length);
    for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i);
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], `reference.${mime.split('/')[1]}`, {type: mime}));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setValue.call(field, prompt);
  field.dispatchEvent(new Event('input', {bubbles: true}));
  let sent = false, fetched = false, threadReported = false, status = 'waiting', bytes, size = 0;
  const startTime = performance.now();
  async function readMedia(src) {
    const uri = new URL(src);
    if (uri.origin !== 'https://muse.ai' || !['https:', 'blob:'].includes(uri.protocol) || uri.username || uri.password) { status = 'source'; return; }
    const resp = await fetch(uri, {redirect: 'error', mode: 'same-origin', credentials: 'same-origin'});
    if (resp.status !== 200 || !resp.body || resp.headers.has('Content-Range')) throw Error();
    if (Number(resp.headers.get('Content-Length')) > limit) { status = 'large'; await resp.body.cancel(); return; }
    const reader = resp.body.getReader();
    bytes = new Uint8Array(limit);
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      if (value.length > limit - size) { status = 'large'; await reader.cancel(); return; }
      bytes.set(value, size);
      size += value.length;
    }
    status = size > 0 ? `ready:${size}` : 'media';
  }
  window.__museStudioRead = (offset, length) => btoa(String.fromCharCode(...bytes.subarray(offset, offset + length)));
  window.__museStudioPoll = (expectedThreadId, captureThread = false) => {
    const thread = location.pathname.match(/^\/thread\/([A-Za-z0-9_-]{1,128})$/);
    if (location.origin !== 'https://muse.ai' || (location.pathname !== '/thread/new' && (!thread || thread[1].toLowerCase() === 'new'))) return 'composer';
    if (!sent) {
      if (location.pathname !== '/thread/new' || !field.isConnected || field.value !== prompt) return 'composer';
      if (reference && !attached()) return performance.now() - startTime > 30000 ? 'attachment' : 'waiting';
      const button = local('button[data-testid="hatch-composer-send-button"],button[data-testid="composer-send-button"],button[data-testid="send-button"],button[aria-label="Send" i],button[aria-label="Send message" i],button[aria-label="发送"]');
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return performance.now() - startTime > 30000 ? 'composer' : 'waiting';
      sent = true;
      button.click();
      return captureThread ? 'submitted' : 'waiting';
    }
    if (location.pathname === '/thread/new') return 'waiting';
    if (!thread || (expectedThreadId && thread[1] !== expectedThreadId)) return 'composer';
    if (captureThread && !threadReported) {
      const users = document.querySelectorAll(user);
      if (users.length === 0) return 'waiting';
      const normalize = value => value.replace(/\s+/g, ' ').trim();
      if (users.length !== 1 || !users[0].isConnected || typeof users[0].innerText !== 'string' || normalize(users[0].innerText) !== normalize(prompt)) return 'composer';
      threadReported = true;
      return `thread:${thread[1]}`;
    }
    if (captureThread && !expectedThreadId) return 'waiting';
    if (!fetched) {
      const users = document.querySelectorAll(user);
      const normalize = s => s.replace(/\s+/g, ' ').trim();
      if (users.length !== 1 || !normalize(users[0].innerText).includes(normalize(prompt))) return 'waiting';
      const tag = mode === 'video' ? 'video' : 'img';
      const selector = `[data-testid="hatch-chat-attachment-presentation-${mode}"] ${tag}`;
      const item = [...document.querySelectorAll(selector)].find(el => !el.closest(`form,aside,nav,${user},[class*="group/msg"]`) && (users[0].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && (mode === 'video' ? el.videoWidth > 0 : el.complete && el.naturalWidth > 0));
      if (item?.currentSrc) {
        fetched = true;
        readMedia(item.currentSrc).catch(() => {status = 'media';});
      }
    }
    return status;
  };
  return 'started';
})
