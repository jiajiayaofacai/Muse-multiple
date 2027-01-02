// Installed once, on a fresh Muse thread. No remote-to-native IPC or cross-origin fetch.
(function start({ prompt, mode, reference, references, limit }) {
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

  const refs = Array.isArray(references) && references.length
    ? references.slice(0, 5)
    : reference ? [{ kind: 'image', dataUrl: reference, fileName: 'reference' }] : [];

  let stage = 'preparing';
  window.__museStudioStage = () => stage;

  if (refs.length) {
    stage = 'attaching';
    const input = local('input[type="file"]');
    if (!input) return 'attachment';
    const transfer = new DataTransfer();
    for (let idx = 0; idx < refs.length; idx++) {
      const ref = refs[idx];
      const dataUrl = typeof ref === 'string' ? ref : ref?.dataUrl;
      if (typeof dataUrl !== 'string' || !dataUrl.includes(',')) return 'attachment';
      const comma = dataUrl.indexOf(',');
      const mime = dataUrl.slice(5, dataUrl.indexOf(';'));
      const ext = (mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '');
      const binary = atob(dataUrl.slice(comma + 1));
      const data = new Uint8Array(binary.length);
      for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i);
      const name = (typeof ref === 'object' && ref?.fileName && /^[A-Za-z0-9._-]{1,48}$/.test(ref.fileName))
        ? ref.fileName
        : `ref-${idx + 1}.${ext}`;
      transfer.items.add(new File([data], name, { type: mime }));
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  if (typeof field.focus === 'function') field.focus();
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setValue.call(field, prompt);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));

  const ATTACH_REJECT_RE = /(?:file.*too\s*large|size\s*limit|exceeds.*(?:mb|mib|size)|format\s*not\s*supported|unsupported\s*(?:file|format|type)|文件过大|超出.*大小|格式不支持|上传失败)/i;
  const VIDEO_WEEKLY_RE = /(?:past\s*7\s*days|weekly\s*video\s*limit|video\s*limit.*(?:week|7\s*days)|7\s*天.*视频|每周.*视频.*上限)/i;
  const VIDEO_24H_RE = /(?:24[- ]?hour.*video|daily\s*video\s*limit|video\s*generation\s*limit|reached.*video.*limit|24\s*小时.*视频|今日.*视频.*上限)/i;
  const VIDEO_REGION_RE = /(?:not\s*available\s*in\s*your\s*(?:country|region)|region.*not\s*supported|当前地区.*不支持|所在地区.*不可用)/i;
  const REFUSAL_RE = /(?:i\s*(?:can'?t|cannot|am\s*unable\s*to)\s*(?:generate|create|fulfill)|violates.*policy|against.*guidelines|无法为您生成|无法生成|违反.*政策)/i;
  const UNDELIVERED_RE = /(?:message\s*failed\s*to\s*send|failed\s*to\s*deliver|could\s*not\s*send|发送失败|未能发送)/i;
  const DANGER_RE = /(?:删除|支付|付款|购买|登出|退出|密码|delete|pay\b|purchase|logout|password)/i;
  const CHANNEL_ALLOW_RE = /^(?:确认|继续|允许|使用内置通道|confirm|continue|allow|proceed|generate)$/i;

  let sent = false, fetched = false, threadReported = false, channelClicked = false, viewerOpened = false;
  let status = 'waiting', bytes, size = 0;
  const startTime = performance.now();
  const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
  const promptHead = normalize(prompt).slice(0, 64);

  function closeViewer() {
    if (!viewerOpened) return;
    viewerOpened = false;
    try {
      const dialog = document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]');
      const closeBtn = dialog && [...dialog.querySelectorAll('button')].find(b => /close|关闭/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''}`));
      if (closeBtn) closeBtn.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } catch (_) { /* Best effort viewer cleanup. */ }
  }

  function detectFastFailure(checkMedia = true) {
    const scopeText = normalize(document.body?.innerText || document.body?.textContent || '').slice(0, 8000);
    if (!sent && refs.length && ATTACH_REJECT_RE.test(scopeText)) return 'attach_reject';
    if (!sent || !checkMedia) return null;
    if (mode === 'video') {
      if (VIDEO_WEEKLY_RE.test(scopeText)) return 'video_weekly_limit';
      if (VIDEO_24H_RE.test(scopeText)) return 'video_24h_limit';
      if (VIDEO_REGION_RE.test(scopeText)) return 'video_region_limit';
    }
    const agents = [...document.querySelectorAll(agent)];
    const lastAgent = agents.at(-1);
    const agentText = lastAgent ? normalize(lastAgent.innerText || lastAgent.textContent || '') : '';
    if (UNDELIVERED_RE.test(agentText || scopeText)) return 'undelivered';
    if (agentText && !lastAgent.querySelector('img,video,[data-hatch-video-wrapper]') && REFUSAL_RE.test(agentText)) {
      return 'refusal';
    }
    return null;
  }

  function maybeConfirmBuiltInChannel() {
    if (channelClicked || !sent) return;
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="group"][aria-label*="approval" i], [role="group"][aria-label*="批准"], [role="group"][aria-label*="审批"]')];
    for (const card of dialogs) {
      const text = normalize(card.innerText || card.textContent || '');
      if (!text || DANGER_RE.test(text)) continue;
      if (!/(?:image|video|media|built-?in|通道|生成|生图|视频)/i.test(text)) continue;
      const btn = [...card.querySelectorAll('button:not(:disabled)')].find(b => CHANNEL_ALLOW_RE.test(normalize(b.innerText || b.textContent || b.getAttribute('aria-label') || '')));
      if (btn) {
        channelClicked = true;
        btn.click();
        return;
      }
    }
  }

  async function readMedia(src, fallbackSrc = '') {
    stage = 'extracting';
    const trySrc = async candidate => {
      const uri = new URL(candidate);
      if (uri.origin !== 'https://muse.ai' || !['https:', 'blob:'].includes(uri.protocol) || uri.username || uri.password) {
        return { error: 'source' };
      }
      const resp = await fetch(uri, { redirect: 'error', mode: 'same-origin', credentials: 'same-origin' });
      if (resp.status !== 200 || !resp.body || resp.headers.has('Content-Range')) throw Error('bad-response');
      if (Number(resp.headers.get('Content-Length')) > limit) {
        await resp.body.cancel();
        return { error: 'large' };
      }
      const reader = resp.body.getReader();
      const buf = new Uint8Array(limit);
      let total = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.length > limit - total) {
          await reader.cancel();
          return { error: 'large' };
        }
        buf.set(value, total);
        total += value.length;
      }
      return total > 0 ? { bytes: buf, size: total } : { error: 'media' };
    };
    try {
      let res = await trySrc(src).catch(() => null);
      if ((!res || res.error) && fallbackSrc && fallbackSrc !== src) {
        res = await trySrc(fallbackSrc).catch(() => null);
      }
      if (!res) { status = 'media'; return; }
      if (res.error) { status = res.error; return; }
      bytes = res.bytes;
      size = res.size;
      status = `ready:${size}`;
    } finally {
      closeViewer();
    }
  }

  function findCandidateMedia(userEl) {
    const afterUser = el => !el.closest(`form,aside,nav,${user},[class*="group/msg"]`) && (userEl.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const refSrcs = new Set();
    if (userEl && typeof userEl.querySelectorAll === 'function') {
      for (const el of userEl.querySelectorAll('img')) {
        if (el.currentSrc) refSrcs.add(el.currentSrc);
        if (el.src) refSrcs.add(el.src);
      }
    }
    const isRef = el => Boolean((el.currentSrc && refSrcs.has(el.currentSrc)) || (el.src && refSrcs.has(el.src)));
    if (mode === 'video') {
      const direct = [...document.querySelectorAll('[data-testid="hatch-chat-attachment-presentation-video"] video')].find(el => afterUser(el) && el.videoWidth > 0 && (el.currentSrc || el.src));
      if (direct) return { src: direct.currentSrc || direct.src, fallback: '' };
      const wrapper = [...document.querySelectorAll('[data-hatch-video-wrapper]')].find(el => afterUser(el));
      if (wrapper) {
        const inner = wrapper.querySelector('video');
        if (inner && (inner.currentSrc || inner.src)) return { src: inner.currentSrc || inner.src, fallback: '' };
        if (!viewerOpened && typeof wrapper.click === 'function') {
          viewerOpened = true;
          wrapper.click();
          return null;
        }
        const viewerVideo = document.querySelector('[role="dialog"] video, dialog[open] video');
        if (viewerVideo && (viewerVideo.currentSrc || viewerVideo.src)) {
          return { src: viewerVideo.currentSrc || viewerVideo.src, fallback: '' };
        }
      }
      return null;
    }
    const agentBubbles = [...document.querySelectorAll(agent)].filter(el => afterUser(el));
    const lastAgent = agentBubbles.at(-1);
    const scopedImgs = lastAgent
      ? [...lastAgent.querySelectorAll('[data-testid="hatch-chat-attachment-presentation-image"] img')]
      : [];
    const pool = scopedImgs.length
      ? scopedImgs
      : [...document.querySelectorAll('[data-testid="hatch-chat-attachment-presentation-image"] img')];
    const img = pool.find(el => afterUser(el) && !isRef(el) && el.complete && el.naturalWidth > 0 && (el.currentSrc || el.src));
    if (!img) return null;
    const thumbSrc = img.currentSrc || img.src;
    const longSide = Math.max(img.naturalWidth || 0, img.naturalHeight || 0);
    if (longSide < 1000) {
      if (!viewerOpened && typeof img.click === 'function') {
        viewerOpened = true;
        img.click();
        return null;
      }
      const viewerImg = [...document.querySelectorAll('[role="dialog"] img, dialog[open] img')].find(el => !isRef(el) && el.complete && el.naturalWidth > longSide && (el.currentSrc || el.src));
      if (viewerImg) {
        return { src: viewerImg.currentSrc || viewerImg.src, fallback: thumbSrc };
      }
    }
    return { src: thumbSrc, fallback: '' };
  }

  window.__museStudioRead = (offset, length) => {
    let binary = '';
    const end = Math.min(bytes.length, offset + length);
    for (let i = offset; i < end; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  };

  function scrollChatBottom() {
    try {
      const scrollers = [...document.querySelectorAll('*')].filter(el => {
        if (!el || typeof getComputedStyle !== 'function') return false;
        const st = getComputedStyle(el);
        return (st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 100;
      });
      scrollers.sort((a, b) => b.scrollHeight - a.scrollHeight);
      if (scrollers[0]) scrollers[0].scrollTop = scrollers[0].scrollHeight;
    } catch (_) { /* Best effort scroll. */ }
  }

  function findSendButton() {
    const direct = local('button[data-testid="hatch-composer-send-button"],button[data-testid="composer-send-button"],button[data-testid="send-button"],button[aria-label="Send" i],button[aria-label="Send message" i],button[aria-label="发送"],button[aria-label="发送消息"],button[aria-label="發送"],button[aria-label="送出"]');
    if (direct) return direct;
    const labelRx = /^(?:send(?:\s+message)?|发送(?:消息)?|發送(?:訊息)?|傳送(?:訊息)?|送出)$/i;
    const testIdRx = /^(?:hatch-composer-send-button|composer-send-button|send-button)$/i;
    const excluded = 'aside,nav,[role="navigation"],div[class*="chat-user-bubble"],div[class*="group/msg"],div[class*="hatch-chat-groupable-bubble"]';
    for (const r of roots) {
      const found = [...(r.querySelectorAll?.('button,[role="button"]') || [])].find(b => {
        if (typeof b.closest === 'function' && b.closest(excluded)) return false;
        const aria = (b.getAttribute?.('aria-label') || '').trim();
        const tid = (b.getAttribute?.('data-testid') || '').trim();
        const text = (b.innerText || b.textContent || '').trim();
        return testIdRx.test(tid) || labelRx.test(aria) || labelRx.test(text);
      });
      if (found) return found;
    }
    return null;
  }

  window.__museStudioDiag = () => {
    const p = location.pathname;
    const pathKind = p === '/thread/new' ? 'new' : /^\/thread\/[A-Za-z0-9_-]{1,128}$/.test(p) ? 'thread' : 'other';
    const count = sel => { try { return document.querySelectorAll(sel).length; } catch (_) { return -1; } };
    return JSON.stringify({
      pathKind,
      hasSearch: Boolean(location.search),
      hasHash: Boolean(location.hash),
      sent,
      threadReported,
      fetched,
      channelClicked,
      viewerOpened,
      fieldConnected: Boolean(field.isConnected),
      fieldLen: (field.value || '').length,
      userBubbles: count(user),
      allGroupBubbles: count('div[class*="hatch-chat-groupable-bubble"]'),
      agentBubbles: count(agent),
      stopBtns: count('[data-testid="hatch-composer-stop-button"],button[aria-label*="Stop" i],button[aria-label*="停止"]'),
      imgAtts: count('[data-testid^="hatch-chat-attachment-presentation-image"]'),
      vidAtts: count('[data-testid^="hatch-chat-attachment-presentation-video"],[data-hatch-video-wrapper]'),
      dialogs: count('[role="dialog"],dialog[open]'),
      stage,
      statusKind: String(status).split(':')[0],
    });
  };

  window.__museStudioPoll = (expectedThreadId, captureThread = false) => {
    const thread = location.pathname.match(/^\/thread\/([A-Za-z0-9_-]{1,128})$/);
    if (location.origin !== 'https://muse.ai' || (location.pathname !== '/thread/new' && (!thread || thread[1].toLowerCase() === 'new'))) return 'composer';

    if (!sent) {
      const attachErr = detectFastFailure(false);
      if (attachErr) return attachErr;
      if (location.pathname !== '/thread/new' || !field.isConnected || field.value !== prompt) return 'composer';
      if (refs.length && !attached()) return performance.now() - startTime > 30000 ? 'attachment' : 'waiting';
      const button = findSendButton();
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return performance.now() - startTime > 30000 ? 'composer' : 'waiting';
      stage = 'submitting';
      sent = true;
      button.click();
      return captureThread ? 'submitted' : 'waiting';
    }

    scrollChatBottom();
    if (location.pathname === '/thread/new') return 'waiting';
    if (!thread || (expectedThreadId && thread[1] !== expectedThreadId)) return 'composer';
    if (captureThread && !threadReported) {
      const users = document.querySelectorAll(user);
      if (users.length === 0) return 'waiting';
      const userText = normalize(users[0].innerText);
      if (users.length !== 1 || !users[0].isConnected || typeof users[0].innerText !== 'string' || (!userText.includes(normalize(prompt)) && (!promptHead || !userText.includes(promptHead)))) return 'composer';
      threadReported = true;
      stage = 'generating';
      return `thread:${thread[1]}`;
    }
    if (captureThread && !expectedThreadId) return 'waiting';

    const fastErr = detectFastFailure(true);
    if (fastErr) {
      closeViewer();
      return fastErr;
    }

    maybeConfirmBuiltInChannel();

    if (!fetched) {
      const users = document.querySelectorAll(user);
      if (users.length !== 1) return 'waiting';
      const userText = normalize(users[0].innerText);
      if (!userText.includes(normalize(prompt)) && (!promptHead || !userText.includes(promptHead))) return 'waiting';
      const candidate = findCandidateMedia(users[0]);
      if (candidate?.src) {
        fetched = true;
        readMedia(candidate.src, candidate.fallback).catch(() => { status = 'media'; });
      }
    }
    return status;
  };
  return 'started';
})
