// Read-only recovery from one already persisted Muse thread. Never submit or edit the composer.
(function resume({ threadId, mode, limit } = {}) {
  const MAX_MEDIA = 32 * 1024 * 1024;
  const MAX_READ = 48 * 1024;
  const USER = 'div[class*="hatch-chat-groupable-bubble"][class*="chat-user-bubble"]';
  const AGENT = 'div[class*="hatch-agent-bubble-bg"],[class*="hatch-chat-groupable-bubble"]';
  const EXCLUDED = `form,aside,nav,[class*="group/msg"],${USER}`;

  if (typeof threadId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(threadId) || threadId.toLowerCase() === 'new' ||
      !['image', 'video'].includes(mode) || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_MEDIA) return 'composer';

  const threadPath = `/thread/${threadId}`;
  const routeIsCurrent = () => {
    try {
      return window.top === window && location.origin === 'https://muse.ai' && location.pathname === threadPath && !location.search && !location.hash;
    } catch {
      return false;
    }
  };
  const userBubbles = () => [...document.querySelectorAll(USER)];
  if (!routeIsCurrent()) return 'composer';

  let userBubble;
  try {
    const users = userBubbles();
    if (users.length !== 1 || !users[0].isConnected) return 'composer';
    userBubble = users[0];
  } catch {
    return 'composer';
  }

  const tag = mode === 'video' ? 'video' : 'img';
  const mediaSelector = `[data-testid="hatch-chat-attachment-presentation-${mode}"] ${tag}`;
  const eligibleMedia = () => {
    const found = [];
    for (const item of document.querySelectorAll(mediaSelector)) {
      const agent = item.closest(AGENT);
      if (!agent || !agent.isConnected || !item.isConnected || item.closest(EXCLUDED)) continue;
      if (!(userBubble.compareDocumentPosition(agent) & Node.DOCUMENT_POSITION_FOLLOWING) ||
          !(userBubble.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      found.push(item);
    }
    return found;
  };
  const loaded = item => mode === 'video' ? item.videoWidth > 0 : item.complete && item.naturalWidth > 0;
  const sourceUrl = src => {
    if (typeof src !== 'string' || !src) return null;
    try {
      const uri = new URL(src);
      if (uri.protocol === 'https:') {
        return uri.origin === 'https://muse.ai' && !uri.username && !uri.password ? uri : null;
      }
      if (uri.protocol === 'blob:') {
        return src.startsWith('blob:https://muse.ai/') && uri.origin === 'https://muse.ai' ? uri : null;
      }
      return null;
    } catch {
      return null;
    }
  };

  let state = 'waiting';
  let size = 0;
  let bytes = null;
  let chosen = null;
  let reader = null;
  let body = null;
  let attempted = false;

  const cancel = target => {
    try {
      if (target && typeof target.cancel === 'function') Promise.resolve(target.cancel()).catch(() => {});
    } catch {
      // Cancellation is best-effort; the source is still invalidated locally.
    }
  };
  const invalidate = () => {
    if (state === 'composer') return;
    state = 'composer';
    size = 0;
    bytes = null;
    cancel(reader || body);
  };
  const live = () => {
    if (!routeIsCurrent()) return false;
    try {
      const users = userBubbles();
      if (users.length !== 1 || users[0] !== userBubble || !userBubble.isConnected) return false;
      if (!chosen) return true;
      const candidates = eligibleMedia();
      if (candidates.length !== 1 || candidates[0] !== chosen.item || !loaded(chosen.item)) return false;
      const current = sourceUrl(chosen.item.currentSrc);
      return !!current && current.href === chosen.href;
    } catch {
      return false;
    }
  };

  async function readMedia(uri) {
    const buffer = new Uint8Array(limit);
    let total = 0;
    try {
      const response = await window.fetch(uri.href, {
        redirect: 'error',
        mode: 'same-origin',
        credentials: 'same-origin',
      });
      if (!live()) {
        cancel(response?.body);
        invalidate();
        return;
      }
      if (!response || response.redirected || (response.url && response.url !== uri.href)) {
        state = 'source';
        cancel(response?.body);
        return;
      }
      if (response.status !== 200 || !response.body || response.headers?.has('Content-Range')) {
        state = 'media';
        cancel(response.body);
        return;
      }
      const contentLength = response.headers?.get('Content-Length');
      if (contentLength !== null && contentLength !== undefined && contentLength !== '') {
        if (!/^\d+$/.test(String(contentLength))) {
          state = 'media';
          cancel(response.body);
          return;
        }
        const advertised = Number(contentLength);
        if (!Number.isSafeInteger(advertised)) {
          state = 'media';
          cancel(response.body);
          return;
        }
        if (advertised > limit) {
          state = 'large';
          cancel(response.body);
          return;
        }
      }

      body = response.body;
      reader = body.getReader();
      for (;;) {
        if (!live()) {
          invalidate();
          return;
        }
        const result = await reader.read();
        if (!live()) {
          invalidate();
          return;
        }
        if (!result || typeof result.done !== 'boolean') {
          state = 'media';
          cancel(reader);
          return;
        }
        if (result.done) break;
        const chunk = result.value;
        if (!chunk || !Number.isSafeInteger(chunk.byteLength) || typeof chunk.slice !== 'function') {
          state = 'media';
          cancel(reader);
          return;
        }
        if (chunk.byteLength > limit - total) {
          state = 'large';
          cancel(reader);
          return;
        }
        if (chunk.byteLength) {
          buffer.set(chunk, total);
          total += chunk.byteLength;
        }
      }
      if (!live()) {
        invalidate();
        return;
      }
      if (!total) {
        state = 'media';
        return;
      }
      bytes = buffer.subarray(0, total);
      size = total;
      state = `ready:${total}`;
    } catch {
      if (!live()) invalidate();
      else state = 'media';
      bytes = null;
      size = 0;
    } finally {
      try { reader?.releaseLock?.(); } catch { /* no-op */ }
    }
  }

  const scrollChatBottom = () => {
    try {
      if (typeof getComputedStyle === 'function') {
        const scrollers = [...document.querySelectorAll('*')].filter(el => {
          if (!el) return false;
          const st = getComputedStyle(el);
          return (st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 100;
        });
        scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight);
        if (scrollers[0]) scrollers[0].scrollTop = scrollers[0].scrollHeight;
      }
      const card = document.querySelector(`[data-testid="hatch-chat-attachment-presentation-${mode}"]`);
      if (card && typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    } catch {
      // Read-only scroll helper is best-effort; never fail recovery checks.
    }
  };

  window.__museStudioPoll = () => {
    if (!live()) {
      invalidate();
      return state;
    }
    if (state !== 'waiting' || attempted) return state;
    scrollChatBottom();

    let candidates;
    try {
      candidates = eligibleMedia();
    } catch {
      invalidate();
      return state;
    }
    if (candidates.length > 1) {
      invalidate();
      return state;
    }
    if (!candidates.length) return 'waiting';

    const item = candidates[0];
    if (!loaded(item) || !item.currentSrc) return 'waiting';
    const uri = sourceUrl(item.currentSrc);
    if (!uri) {
      state = 'source';
      return state;
    }
    chosen = { item, href: uri.href };
    attempted = true;
    void readMedia(uri);
    return 'waiting';
  };
  window.__museStudioRead = (offset, length) => {
    if (!live()) invalidate();
    if (!bytes || !state.startsWith('ready:') || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
        offset < 0 || length < 1 || length > MAX_READ || offset > size || length > size - offset) return '';
    let binary = '';
    for (let i = offset; i < offset + length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  };
  return 'started';
})