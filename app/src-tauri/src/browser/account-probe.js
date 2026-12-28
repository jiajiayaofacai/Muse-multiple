(async (nonce, mode, cachedActionId = '') => {
  const origin = 'https://muse.ai';
  if (location.origin !== origin || !['session', 'keepalive', 'profile', 'quota', 'wake', 'onetap', 'diagnose'].includes(mode)) return;
  const controller = new AbortController();
  const request = (path, options = {}) => fetch(new URL(path, origin), {
    credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal, ...options,
  });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const norm = value => (typeof value === 'string' ? value.normalize('NFKC').trim() : '');
  const visible = el => el.getClientRects().length > 0 && el.checkVisibility?.({ visibilityProperty: true }) !== false;
  const emptyProfile = detail => ({ detail, name: '', avatar: '', agentName: '', agentAvatar: '' });
  const unknownQuota = code => ({ state: 'unknown', remaining: '', code });
  const knownQuota = (state, remaining = '', extra = {}) => ({ state, remaining, code: '', ...extra });
  const validActionId = value => typeof value === 'string' && /^[a-f0-9]{32,64}$/.test(value);
  const ACTION_RE = /\bcreateServerReference\)?\(\s*["']([a-f0-9]{32,64})["'][^);\r\n]{0,240}?["']fetchSubscriptionAction["']\s*\)/;
  const USAGE_MASK_ID = 'muse-probe-usage-mask';

  // Panel ownership lives outside send() so cleanup runs deterministically even if another path wins first.
  let probeOpenedPanel = false;
  let probePrevFocus = null;
  function removeUsageMask() {
    try { document.getElementById?.(USAGE_MASK_ID)?.remove(); } catch (_) {}
  }
  function closeOwnedPanel() {
    if (!probeOpenedPanel) { removeUsageMask(); return; }
    probeOpenedPanel = false;
    try {
      const dialog = panelDialogs().at(-1);
      const close = dialog && Array.from(dialog.querySelectorAll('button'))
        .find(el => /close|关闭/i.test(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`));
      if (close) close.click();
      if (panelDialogs().length || Array.from(document.querySelectorAll('[role="menu"]')).some(visible)) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      }
    } catch (_) {}
    removeUsageMask();
    try {
      if (probePrevFocus && typeof probePrevFocus.focus === 'function' && document.contains?.(probePrevFocus)) {
        probePrevFocus.focus();
      }
    } catch (_) {}
  }

  // Each mode answers exactly once, on its own scheme, before its own deadline.
  let sent = false;
  const send = (scheme, fields) => {
    if (sent) return;
    sent = true;
    clearTimeout(timer);
    controller.abort();
    closeOwnedPanel();
    if (location.origin !== origin) return;
    const filtered = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined && v !== null) filtered[k] = String(v);
    }
    location.href = `${scheme}://result/${nonce}?${new URLSearchParams(filtered)}`;
  };
  const timer = setTimeout(() => {
    if (mode === 'session' || mode === 'keepalive' || mode === 'wake' || mode === 'onetap') {
      send('muse-status', { auth: 'error', workspace: 'unknown', vm: 'unknown', detail: 'session-timeout' });
    } else if (mode === 'profile') send('muse-profile', emptyProfile('profile-timeout'));
    else if (mode === 'diagnose') send('muse-diag', { paths: '', keys: '', hook: '0' });
    else send('muse-quota', unknownQuota('timeout'));
  }, { session: 10000, keepalive: 14000, profile: 18000, quota: 20000, wake: 15000, onetap: 18000, diagnose: 8000 }[mode]);

  if (mode === 'diagnose') {
    const diag = (typeof window !== 'undefined' && window.__museAccountDiagnostic) || { paths: [], keys: [] };
    const clean = list => (Array.isArray(list) ? list : []).filter(v => typeof v === 'string' && /^[A-Za-z0-9_./-]{1,64}$/.test(v)).slice(0, 40).join(',');
    const hook = typeof window !== 'undefined' && window.__museAccountIdentityHook ? '1' : '0';
    send('muse-diag', { paths: clean(diag.paths), keys: clean(diag.keys), hook });
    return;
  }

  function profilePage() {
    return location.origin === origin && !/(?:^|\/)(?:log-?in|sign-?in|sign-?up|log-?out|auth|oauth2?)(?:\/|$)/i.test(location.pathname) &&
      !document.querySelector('[data-testid="login-page"], [data-testid="login-form"], form[action="/login"], input[type="password"], input[autocomplete="one-time-code"]');
  }

  function pageHealth() {
    if (/\/blocked(?:\/|$)/i.test(location.pathname)) return 'blocked';
    const text = (document.body?.textContent || '').slice(0, 4000);
    if (/(?:Application Error|Something went wrong|出错了|加载失败)/i.test(text) && !document.querySelector('textarea')) return 'error';
    return 'ok';
  }

  // Session: /api/session only. A profile or quota result never changes it.
  async function readSession() {
    const session = { auth: 'unavailable', workspace: 'unknown', vm: 'unknown', detail: 'session-unavailable' };
    const health = pageHealth();
    if (health === 'blocked') return send('muse-status', { ...session, detail: 'session-forbidden', health: 'blocked' });
    if (!profilePage()) return send('muse-status', { ...session, detail: 'login-surface' });
    try {
      const response = await request('/api/session');
      if (response.status === 401) { session.auth = 'reauthRequired'; session.detail = 'session-unauthorized'; }
      else if (response.status === 403) session.detail = 'session-forbidden';
      else if (response.status === 429) session.detail = 'session-rate-limited';
      else if (!response.ok) session.detail = 'session-unavailable';
      else {
        let body = null;
        try { body = await response.json(); } catch (_) { body = null; }
        if (!body || typeof body !== 'object' || Array.isArray(body)) session.detail = 'session-unavailable';
        else if (body.status === 'assigned') {
          session.auth = 'confirmed';
          session.workspace = 'assigned';
          if (['RUNNING', 'STOPPED', 'DISABLED'].includes(body.vm_state)) session.vm = body.vm_state;
          session.detail = 'session-confirmed';
        } else {
          session.workspace = 'notAssigned';
          session.detail = 'session-unassigned';
        }
      }
    } catch (_) { session.auth = 'error'; session.detail = 'session-network'; }
    if (health === 'error' && session.auth !== 'reauthRequired') session.health = 'error';
    send('muse-status', session);
  }

  // Low-frequency keepalive: GET /api/session, then POST /api/auth/check to refresh hatch_sess/hatch_gw.
  // Only HTTP 401 reports reauthRequired; transient 403/429/5xx/network errors preserve confirmed session.
  async function keepAliveSession() {
    const session = { auth: 'unavailable', workspace: 'unknown', vm: 'unknown', detail: 'session-unavailable' };
    const health = pageHealth();
    if (health === 'blocked') return send('muse-status', { ...session, detail: 'session-forbidden', health: 'blocked' });
    if (!profilePage()) return send('muse-status', { ...session, detail: 'login-surface' });
    try {
      const response = await request('/api/session');
      if (response.status === 401) { session.auth = 'reauthRequired'; session.detail = 'session-unauthorized'; }
      else if (response.status === 403) session.detail = 'session-forbidden';
      else if (response.status === 429) session.detail = 'session-rate-limited';
      else if (!response.ok) session.detail = 'session-unavailable';
      else {
        let body = null;
        try { body = await response.json(); } catch (_) { body = null; }
        if (!body || typeof body !== 'object' || Array.isArray(body)) session.detail = 'session-unavailable';
        else if (body.status === 'assigned') {
          session.auth = 'confirmed';
          session.workspace = 'assigned';
          if (['RUNNING', 'STOPPED', 'DISABLED'].includes(body.vm_state)) session.vm = body.vm_state;
          session.detail = 'session-confirmed';
          try {
            const check = await request('/api/auth/check', { method: 'POST', headers: { Accept: 'application/json' } });
            if (check.status === 401) {
              session.auth = 'reauthRequired';
              session.detail = 'session-unauthorized';
            }
          } catch (_) { /* Keep confirmed /api/session on transient auth/check failure. */ }
        } else {
          session.workspace = 'notAssigned';
          session.detail = 'session-unassigned';
        }
      }
    } catch (_) { session.auth = 'error'; session.detail = 'session-network'; }
    if (health === 'error' && session.auth !== 'reauthRequired') session.health = 'error';
    send('muse-status', session);
  }

  // Explicit VM wake: GET /api/session -> POST /api/hatch/vm/wake -> verify RUNNING.
  async function wakeVm() {
    const session = { auth: 'unavailable', workspace: 'unknown', vm: 'unknown', detail: 'session-unavailable' };
    if (!profilePage()) return send('muse-status', { ...session, detail: 'login-surface' });
    try {
      const initial = await request('/api/session');
      if (initial.status === 401) return send('muse-status', { ...session, auth: 'reauthRequired', detail: 'session-unauthorized' });
      if (initial.status === 403) return send('muse-status', { ...session, detail: 'session-forbidden' });
      if (initial.status === 429) return send('muse-status', { ...session, detail: 'session-rate-limited' });
      if (!initial.ok) return send('muse-status', session);
      const body = await initial.json().catch(() => null);
      if (!body || typeof body !== 'object') return send('muse-status', session);
      if (body.status !== 'assigned') return send('muse-status', { ...session, workspace: 'notAssigned', detail: 'session-unassigned' });
      const vmId = typeof body.vm_id === 'string' ? body.vm_id : '';
      if (vmId && body.vm_state !== 'DISABLED' && body.vm_state !== 'RUNNING') {
        const wakeResp = await request('/api/hatch/vm/wake', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vm_id: vmId, retry_count: 0, connect_attempt_id: crypto?.randomUUID?.() || nonce }),
        });
        if (wakeResp.status === 401) return send('muse-status', { ...session, auth: 'reauthRequired', detail: 'session-unauthorized' });
      }
      const verified = await request('/api/session');
      if (verified.ok) {
        const vBody = await verified.json().catch(() => null);
        if (vBody && vBody.status === 'assigned') {
          session.auth = 'confirmed';
          session.workspace = 'assigned';
          if (['RUNNING', 'STOPPED', 'DISABLED'].includes(vBody.vm_state)) session.vm = vBody.vm_state;
          session.detail = 'session-confirmed';
          return send('muse-status', session);
        }
      }
      session.auth = 'confirmed';
      session.workspace = 'assigned';
      if (['RUNNING', 'STOPPED', 'DISABLED'].includes(body.vm_state)) session.vm = body.vm_state;
      session.detail = 'session-confirmed';
    } catch (_) {
      session.auth = 'error';
      session.detail = 'session-network';
    }
    send('muse-status', session);
  }

  // Optional One-Tap silent renewal (never bypasses 2FA or security challenges).
  async function runOneTap() {
    const out = { auth: 'unavailable', workspace: 'unknown', vm: 'unknown', detail: 'session-unavailable' };
    try {
      const r1 = await request('/api/auth/native/restart', { method: 'POST', headers: { Accept: 'application/json' } });
      if (!r1.ok) return send('muse-status', { ...out, detail: r1.status === 401 ? 'session-unauthorized' : 'session-unavailable', auth: r1.status === 401 ? 'reauthRequired' : 'unavailable' });
      const csrf = r1.headers?.get?.('x-csrf-token') || '';
      const r2 = await request('/api/auth/native/saved-accounts', { method: 'GET', headers: { Accept: 'application/json' } });
      if (!r2.ok) return send('muse-status', out);
      const saved = await r2.json().catch(() => null);
      const list = Array.isArray(saved) ? saved : Array.isArray(saved?.accounts) ? saved.accounts : [];
      const candidate = list.find(a => a && typeof a.saved_account_id === 'string' && a.saved_account_id);
      if (!candidate) return send('muse-status', { ...out, auth: 'reauthRequired', detail: 'session-unauthorized' });
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (csrf) headers['x-csrf-token'] = csrf;
      const r3 = await request('/api/auth/native/one-tap-login', {
        method: 'POST',
        headers,
        body: JSON.stringify({ saved_account_id: candidate.saved_account_id, security_key_related_origins: false }),
      });
      if (!r3.ok) return send('muse-status', { ...out, auth: r3.status === 401 ? 'reauthRequired' : 'unavailable', detail: r3.status === 401 ? 'session-unauthorized' : 'session-unavailable' });
      const j3 = await r3.json().catch(() => ({}));
      if (j3?.one_tap === 'unavailable' || j3?.registration_state === 'two_factor_required') {
        return send('muse-status', { ...out, auth: 'reauthRequired', detail: 'login-surface' });
      }
      await readSession();
      return;
    } catch (_) {
      return send('muse-status', { ...out, auth: 'error', detail: 'session-network' });
    }
  }

  const PLACEHOLDER_AVATAR_RE = /(?:虚拟形象|虛擬形象|虚拟替身|虛擬替身|agent\s*avatar|virtual\s*avatar|companion\s*avatar)/iu;
  const GENERIC_COMPANION_NAMES = /^(?:muse|meta|muse\s*ai|聊天|对话|對話|资源库|資源庫|设置|設定|更多|首页|首頁|主页|主頁|我的|账号|帳號|账户|帳戶|个人资料|個人資料|资料|資料|头像|頭像|虚拟形象|虛擬形象|智能体虚拟形象|智能體虛擬形象|我的虚拟形象|代理虚拟替身|代理虛擬替身|虚拟替身|虛擬替身|智能体|智能體|助手|登录|登入|chat|chats|library|settings|more|home|profile|account|avatar|agent\s*avatar|companion\s*avatar|virtual\s*avatar|agent|assistant|companion|login|sign\s*in)$/iu;
  const profileName = value => {
    if (typeof value !== 'string') return '';
    const name = value.trim();
    const normalized = name.normalize('NFKC');
    if (!name || Array.from(name).length > 80 || /[@\u0000-\u001f\u007f-\u009f]/u.test(normalized) ||
        /^(?:https?:\/\/|data:|blob:|tel:|mailto:)/i.test(normalized) ||
        (/\p{Nd}/u.test(normalized) && /^[\p{Nd}\s+().*#x•…\p{Pd}]+$/iu.test(normalized)) ||
        PLACEHOLDER_AVATAR_RE.test(normalized) || /^(?:头像|頭像|avatar)$/iu.test(normalized)) return '';
    return name;
  };
  const stripCompanionStatus = raw => {
    let text = String(raw || '').normalize('NFKC').trim();
    text = text.replace(/\s*[·|•-]?\s*(?:空闲中|正在预热|已连接|在线|离线|忙碌|思考中|生成中|idle|warming\s*up|connected|online|offline|busy|thinking)\s*$/iu, '').trim();
    text = text.replace(/\s*(?:\(your\s+muse\)|（你的\s*muse）)\s*$/iu, '').trim();
    const possessive = text.match(/^(.+?)(?:的\s*(?:智能体|智能體|代理)?(?:虚拟形象|虛擬形象|虚拟替身|虛擬替身|头像|頭像)|'s\s+(?:agent\s+|virtual\s+|companion\s+)?avatar)\s*$/iu);
    if (possessive) text = possessive[1].trim();
    const cleaned = profileName(text);
    return cleaned && !GENERIC_COMPANION_NAMES.test(cleaned) ? cleaned : '';
  };
  function avatarSource(value, loaded = false) {
    if (typeof value !== 'string' || !value.trim()) return '';
    if (loaded && value.length <= 10000 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return value;
    if (value.length > 3000) return '';
    try {
      const url = new URL(value, origin);
      if (loaded && url.protocol === 'blob:' && url.origin === origin) return url.href;
      const host = url.hostname;
      return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        (host === 'muse.ai' || host.endsWith('.fbcdn.net') || host.endsWith('.cdninstagram.com') || host.endsWith('.fbsbx.com')) ? url.href : '';
    } catch (_) { return ''; }
  }
  const agentId = value => typeof value === 'string' && value.trim() ? value.trim() : Number.isSafeInteger(value) ? String(value) : '';
  function profileFromBody(body) {
    const roots = [body, body?.data].filter(root => root && typeof root === 'object' && !Array.isArray(root));
    const expected = roots.map(root => agentId(root.current_agent_id ?? root.currentAgentId)).find(Boolean);
    function record(p, siteOnly = false) {
      if (!p || typeof p !== 'object' || Array.isArray(p) || p.is_current === false || p.isCurrent === false ||
          [p.type, p.kind, p.role].some(tag => typeof tag === 'string' && /^(?:human|user|viewer|member)$/i.test(tag))) return null;
      const id = agentId(p.agent_id ?? p.agentId ?? p.id);
      if (expected && id && expected !== id) return null;
      const name = [p.display_name, p.displayName, p.public_name, p.publicName, p.name].map(profileName).find(Boolean) || '';
      const url = [p.avatar_url, p.avatarUrl, p.profile_picture_url, p.profilePictureUrl, p.profile_pic_url, p.picture]
        .map(value => avatarSource(value)).find(Boolean) || '';
      return { name, url, id, siteOnly };
    }
    for (const key of ['current_agent', 'currentAgent', 'assigned_agent', 'assignedAgent', 'muse_agent', 'museAgent', 'agent_profile', 'agentProfile', 'agent']) {
      for (const root of roots) {
        const agent = record(root[key] ?? root.account?.[key]);
        if (agent) return agent;
      }
    }
    if (expected) return { name: '', url: '', id: expected, siteOnly: false };
    if (roots.some(root => root.viewer || root.user || root.account?.user)) return null;
    for (const root of roots) {
      const site = record(root.muse_profile ?? root.museProfile ?? root.account?.muse_profile, true);
      if (site) return site;
    }
    return null;
  }
  function accountAgentControl() {
    const tagged = '[data-testid="account-menu-button"], [data-testid="profile-menu-trigger"], [data-testid="account-agent-profile"], [data-testid="current-agent-profile"]';
    const selfLabel = /^(.+?)\s*(?:\(your Muse\)|（你的\s*Muse）)$/iu;
    const ownerLabels = '[aria-label$="(your Muse)" i], [aria-label$="（你的 Muse）"], [title$="(your Muse)" i], [title$="（你的 Muse）"]';
    const controls = `${tagged}, ${ownerLabels}`;
    const excluded = '[hidden], [inert], [aria-hidden="true"], [data-message-role], [role="log"], [role="listbox"], [role="option"], [data-testid="group-member"], [data-testid="group-members"], [data-testid="hatch-side-chats-panel-shell"], [class*="hatch-chat-groupable-bubble"]';
    const shown = el => !el.closest(excluded) && el.getClientRects().length > 0 && el.checkVisibility?.({ visibilityProperty: true }) !== false;
    const shell = document.querySelector(SHELL);
    let found = null;
    for (const control of document.querySelectorAll(controls)) {
      if ((shell && !control.closest(SHELL)) || !shown(control)) continue;
      const inNavigation = control.closest('header, nav, [role="banner"], [role="toolbar"], [role="navigation"]');
      const ownName = inNavigation && control.matches('button, a, [role="button"], [role="link"]')
        ? [control.getAttribute('aria-label'), control.getAttribute('title')].map(s => profileName(s?.trim().match(selfLabel)?.[1])).find(Boolean) : '';
      if (!ownName && !control.matches(tagged)) continue;
      const fields = selector => Array.from(control.querySelectorAll(selector)).filter(el => el.closest(controls) === control && shown(el));
      const names = fields('[data-testid="agent-name"], [data-agent-name]');
      const imageSelector = 'img[data-testid="agent-avatar"], img[data-agent-avatar], [data-testid="agent-avatar"] > img';
      const images = fields(ownName ? `${imageSelector}, img[alt="Agent avatar" i], img[alt="智能体虚拟形象"], img[alt="代理虛擬替身"]` : imageSelector);
      if (names.length > 1 || images.length > 1) return null;
      const label = names[0];
      const name = ownName || profileName(control.getAttribute('data-agent-name')) || profileName(label?.getAttribute('data-agent-name')) ||
        (label?.childElementCount === 0 ? profileName(label.textContent) : '');
      const image = images[0];
      const url = avatarSource(image?.currentSrc || image?.src, image?.complete);
      if (!name && !url) continue;
      if (found) return null;
      found = { name, url, image, control, id: agentId(control.getAttribute('data-agent-id')), siteOnly: false };
    }
    return found;
  }
  function combine(first, other) {
    if (!first || !other) return first || other;
    if (first.siteOnly !== other.siteOnly) return first.siteOnly ? other : first;
    const bothIds = first.id && other.id;
    const bothNames = first.name && other.name;
    if ((bothIds && first.id !== other.id) || (bothNames && first.name !== other.name)) return first;
    const sameURL = first.url && first.url === other.url;
    const sameControl = bothNames && first.control && first.control === other.control;
    if (!bothIds && !sameURL && !sameControl) return first.name || first.url || first.id ? first : other;
    const url = first.url || other.url;
    const image = first.image || ((bothIds || url === other.url) && other.url ? other.image : null);
    return { ...first, name: first.name || other.name, id: first.id || other.id, url, image };
  }
  function thumbnail(image) {
    const width = image.naturalWidth ?? image.videoWidth ?? image.width;
    const height = image.naturalHeight ?? image.videoHeight ?? image.height;
    if (!width || !height) return '';
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 40;
    const side = Math.min(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, 40, 40);
    const png = canvas.toDataURL('image/png');
    return png.length <= 10000 && png.startsWith('data:image/png;base64,') ? png : '';
  }
  async function readAvatar(url, image) {
    if (image && (image.tagName === 'CANVAS' || (image.tagName === 'VIDEO' && image.readyState >= 2) || (image.complete && avatarSource(image.currentSrc || image.src, true)))) {
      try { const png = thumbnail(image); if (png) return png; } catch (_) { /* May be cross-origin. */ }
    }
    if (!url || !url.startsWith('https://')) return '';
    let bitmap;
    try {
      const response = await request(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      const type = response.headers.get('content-type')?.split(';')[0]?.toLowerCase();
      if (!response.ok || !['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(type) ||
          Number(response.headers.get('content-length')) > 1048576) return '';
      const reader = response.body?.getReader();
      if (!reader) return '';
      const chunks = [];
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 1048576) { await reader.cancel(); return ''; }
        chunks.push(chunk.value);
      }
      bitmap = await createImageBitmap(new Blob(chunks, { type }));
      return thumbnail(bitmap);
    } catch (_) { return ''; }
    finally { bitmap?.close(); }
  }

  const IDENTITY_NAME_KEYS = ['display_name', 'displayName', 'full_name', 'fullName', 'username', 'user_name', 'userName', 'preferred_username'];
  const IDENTITY_AVATAR_KEYS = ['avatar_url', 'avatarUrl', 'picture', 'profile_picture_url', 'profilePictureUrl', 'profile_pic_url'];
  const IDENTITY_SKIP_KEYS = new Set([
    'messages', 'message', 'conversation', 'conversations', 'turns', 'history', 'content', 'contents',
    'prompt', 'prompts', 'choices', 'parts', 'examples', 'samples', 'suggestions', 'tool_calls', 'toolCalls', 'delta', 'deltas',
    'integrations', 'integration', 'connectors', 'connector', 'connected_accounts', 'connectedAccounts',
    'linked_accounts', 'linkedAccounts', 'third_party_accounts', 'thirdPartyAccounts',
    'oauth_accounts', 'oauthAccounts', 'external_accounts', 'externalAccounts',
    'mailboxes', 'mailbox', 'mail_accounts', 'mailAccounts', 'gmail', 'smtp', 'imap',
    'connections', 'connection', 'apps', 'tools', 'plugins', 'mcp', 'mcp_servers', 'mcpServers',
    'channels', 'channel', 'webhooks', 'recipients', 'senders', 'emails', 'from', 'to', 'cc', 'bcc',
    'members', 'member', 'participants', 'group_members', 'groupMembers', 'chat', 'chats', 'saved_accounts', 'savedAccounts', 'agents',
  ]);
  const INTEGRATION_VALUE = /gmail|outlook|imap|smtp|oauth|connector|integration|mcp|calendar|drive|slack|notion|github|discord|telegram|whatsapp|mailbox|mail_account|email_tool/i;
  function integrationNode(node) {
    if ('provider' in node || 'provider_id' in node || 'providerId' in node || 'connector_id' in node || 'connectorId' in node ||
        'integration_id' in node || 'integrationId' in node || 'oauth_provider' in node || 'oauthProvider' in node ||
        'scopes' in node || 'smtp_host' in node || 'imap_host' in node || 'mailbox_id' in node || 'mailboxId' in node ||
        'mcp_server' in node || 'mcpServer' in node || 'connection_id' in node || 'connectionId' in node) return true;
    for (const key of ['type', 'kind', 'service', 'app', 'source', 'tool', 'tool_name', 'toolName', 'connector', 'integration']) {
      if (typeof node[key] === 'string' && INTEGRATION_VALUE.test(node[key])) return true;
    }
    return false;
  }
  function accountNode(node) {
    return 'user_id' in node || 'userId' in node || 'viewer_id' in node || 'viewerId' in node ||
      'subscription' in node || 'subscriptionType' in node || 'subscription_type' in node ||
      'is_authenticated' in node || 'authenticated' in node;
  }
  function collectIdentity(node, depth, found) {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) { for (let i = 0; i < node.length && i < 20; i++) collectIdentity(node[i], depth + 1, found); return; }
    if (integrationNode(node)) return;
    if (accountNode(node)) {
      if (!found.name) for (const key of IDENTITY_NAME_KEYS) { const value = profileName(node[key]); if (value) { found.name = value; break; } }
      if (!found.url) for (const key of IDENTITY_AVATAR_KEYS) { const value = avatarSource(node[key]); if (value) { found.url = value; break; } }
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length && i < 40; i++) {
      const key = keys[i];
      if (IDENTITY_SKIP_KEYS.has(key)) continue;
      const value = node[key];
      if (value && typeof value === 'object') collectIdentity(value, depth + 1, found);
    }
  }
  function collectIdentityFromText(text, found) {
    if (typeof text !== 'string' || text.length < 2 || text.length > 180000) return;
    try { collectIdentity(JSON.parse(text), 0, found); return; } catch (_) {}
    for (const line of text.split('\n').slice(0, 400)) {
      const start = line.search(/[[{]/);
      if (start < 0) continue;
      try { collectIdentity(JSON.parse(line.slice(start)), 0, found); } catch (_) {}
    }
  }
  const IDENTITY_CHAT_PATH = /^\/api\/(?:chat|messages|conversations|threads|upload|files)\b/i;
  function watchAccountResponses(found) {
    const root = typeof window !== 'undefined' ? window : globalThis;
    const original = root && root.fetch;
    if (typeof original !== 'function') return () => {};
    const wrapped = function (...args) {
      const result = original.apply(this, args);
      try {
        const input = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        const url = new URL(input || '', location.origin);
        if (url.origin === location.origin && url.pathname.startsWith('/api/') && !IDENTITY_CHAT_PATH.test(url.pathname)) {
          Promise.resolve(result).then(response => {
            const type = response.headers?.get?.('content-type') || '';
            if (!response.ok || !type.includes('json')) return;
            response.clone().text().then(text => collectIdentityFromText(text, found)).catch(() => {});
          }).catch(() => {});
        }
      } catch (_) {}
      return result;
    };
    root.fetch = wrapped;
    return () => { try { if (root.fetch === wrapped) root.fetch = original; } catch (_) {} };
  }

  const AVATAR_SELECTORS = [
    '[data-hatch-media-owner="avatar-layer"]',
    '[data-hatch-avatar-host]:not([data-hatch-avatar-host-hidden="true"]) img',
    '[data-hatch-avatar-host]:not([data-hatch-avatar-host-hidden="true"]) video',
    '[data-hatch-avatar-host]:not([data-hatch-avatar-host-hidden="true"]) canvas',
    '[data-hatch-avatar-media-static] img',
    '[data-hatch-avatar-media-static] video',
    '[class*="hatch-avatar"] img',
    '[class*="hatch-avatar"] video',
    '[data-avatar-parity-side] img',
    '[data-testid*="avatar" i] img',
    '[class*="group/status-avatar"] video',
    '[class*="group/status-avatar"] img',
    'header [class*="avatar" i] img',
    'nav [class*="avatar" i] img',
    'button[aria-label*="Profile" i] img',
    'button[aria-label*="Account" i] img',
  ];
  const AVATAR_EXCLUDED = '[hidden], [inert], [aria-hidden="true"], [data-message-role], [role="log"], [role="listbox"], [role="option"], [data-testid="group-member"], [data-testid="group-members"], [data-testid="hatch-side-chats-panel-shell"], [class*="hatch-chat-groupable-bubble"], .landing-rebus-avatar-slot';
  function domAccountControl(root = document) {
    const all = [];
    for (const selector of AVATAR_SELECTORS) {
      for (const el of root.querySelectorAll(selector)) {
        if (el.closest(AVATAR_EXCLUDED)) continue;
        const rect = el.getBoundingClientRect?.() || { width: 0, height: 0 };
        const measured = rect.width > 0 || rect.height > 0;
        if (measured && (rect.width < 16 || rect.height < 16 || rect.width > 520 || Math.abs(rect.width - rect.height) > 64)) continue;
        if (!measured && !(el.getClientRects?.().length > 0)) continue;
        const trusted = avatarSource(el.currentSrc || el.src, false);
        const ready = el.tagName === 'IMG' ? (trusted || (el.complete && el.naturalWidth > 0))
          : el.tagName === 'VIDEO' ? el.readyState >= 2 && el.videoWidth > 0
          : el.tagName === 'CANVAS' ? el.width > 0 && el.height > 0 : false;
        if (ready && !all.includes(el)) all.push(el);
      }
    }
    const records = all.map(image => {
      const control = image.closest('button, a, [role="button"], [role="link"], header, nav') || image.parentElement;
      const rawLabel = control
        ? [control.getAttribute?.('aria-label'), control.getAttribute?.('title'), control.textContent].map(value => companionNameFromValue(value)).find(Boolean) || ''
        : '';
      const label = rawLabel;
      return { name: label, url: avatarSource(image.currentSrc || image.src, image.complete), id: '', image, control, siteOnly: false };
    }).filter(record => record.name || record.url);
    if (!records.length) return null;
    const named = records.filter(record => record.name);
    const pool = named.length ? named : records;
    if (pool.length !== 1) return null;
    return pool[0];
  }
  function companionNameFromValue(raw) {
    return stripCompanionStatus(raw);
  }
  function mediaReady(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect?.() || { width: 0, height: 0 };
    const measured = rect.width > 0 || rect.height > 0;
    if (measured && (rect.width < 16 || rect.height < 16 || rect.width > 520 || Math.abs(rect.width - rect.height) > 64)) return false;
    if (!measured && !(el.getClientRects?.().length > 0)) return false;
    if (el.tagName === 'IMG') return Boolean(avatarSource(el.currentSrc || el.src, false) || (el.complete && el.naturalWidth > 0));
    if (el.tagName === 'VIDEO') return el.readyState >= 2 && el.videoWidth > 0;
    if (el.tagName === 'CANVAS') return el.width > 0 && el.height > 0;
    return false;
  }
  function companionStatusControl(root = document) {
    const hosts = Array.from(root.querySelectorAll?.('[class*="group/status-avatar"]') || [])
      .filter(el => !el.closest?.(AVATAR_EXCLUDED) && el.getClientRects?.().length > 0 && el.checkVisibility?.({ visibilityProperty: true }) !== false);
    const names = [];
    let control = null;
    let image = null;
    for (const host of hosts) {
      for (const btn of host.querySelectorAll?.('[role="button"], button, a') || []) {
        if (btn.closest?.(AVATAR_EXCLUDED) || !(btn.getClientRects?.().length > 0) || btn.checkVisibility?.({ visibilityProperty: true }) === false) continue;
        const candidate = [btn.getAttribute?.('aria-label'), btn.getAttribute?.('title'), btn.textContent]
          .map(companionNameFromValue).find(Boolean) || '';
        if (candidate) {
          if (!names.includes(candidate)) names.push(candidate);
          if (!control) control = btn;
        }
      }
      if (!image) {
        const media = Array.from(host.querySelectorAll?.('video, img, canvas') || [])
          .find(el => !el.closest?.(AVATAR_EXCLUDED) && mediaReady(el));
        if (media) {
          image = media;
          if (!control) control = media.closest?.('button, a, [role="button"], [role="link"]') || host;
        }
      }
    }
    if (names.length > 1) return null;
    let name = names[0] || '';
    if (!name) {
      const dockNames = [];
      for (const link of root.querySelectorAll?.('a[href="/"], a[href="https://muse.ai/"]') || []) {
        if (link.closest?.(AVATAR_EXCLUDED) || !(link.getClientRects?.().length > 0) || link.checkVisibility?.({ visibilityProperty: true }) === false) continue;
        const aria = String(link.getAttribute?.('aria-label') || '').trim();
        const match = aria.match(/^打开与(.+?)的完整聊天$/u)
          || aria.match(/^開啟與(.+?)的完整聊天$/u)
          || aria.match(/^Open full chat with (.+?)$/iu);
        const candidate = match ? companionNameFromValue(match[1]) : '';
        if (candidate && !dockNames.includes(candidate)) {
          dockNames.push(candidate);
          if (!control) control = link;
        }
      }
      if (dockNames.length > 1) return null;
      if (dockNames.length === 1) name = dockNames[0];
    }
    if (!name && root === document && profilePage()) {
      const title = typeof document.title === 'string' ? document.title.trim() : '';
      const match = title.match(/^(?:聊天|资源库|資源庫|对话|對話|Chat|Library)\s*[—–\-|]\s*(.+)$/u)
        || title.match(/^(.+?)\s*[—–\-|]\s*(?:Muse|Muse\s*AI)$/iu);
      const candidate = match ? companionNameFromValue(match[1]) : '';
      if (candidate) name = candidate;
    }
    if (!name && !image) return null;
    const url = image ? avatarSource(image.currentSrc || image.src, image.complete) : '';
    return { name, url, id: '', image, control, siteOnly: false };
  }

  async function waitForHydration() {
    for (let i = 0; i < 8 && !sent; i++) {
      const marker = document.querySelector('[data-hatch-shell-hydration-state]');
      if (!marker || marker.getAttribute('data-hatch-shell-hydration-state') === 'hydrated') return;
      await sleep(250);
    }
  }

  async function readProfile() {
    if (!profilePage()) return send('muse-profile', emptyProfile('login-surface'));
    const identity = { name: '', url: '' };
    const seeded = (typeof window !== 'undefined' && window.__museAccountIdentity) || null;
    if (seeded) { identity.name = profileName(seeded.name); identity.url = avatarSource(seeded.url); }
    const stopWatching = watchAccountResponses(identity);
    let assigned = null;
    let network = false;
    try {
      const response = await request('/api/session');
      if (response.status === 401) { stopWatching(); return send('muse-profile', emptyProfile('profile-unauthorized')); }
      if (response.ok) {
        try { assigned = await response.json(); } catch (_) { assigned = null; }
        if (assigned) collectIdentity(assigned, 0, identity);
      }
    } catch (_) { network = true; }
    if (sent) { stopWatching(); return; }
    const fromSession = assigned && profileFromBody(assigned);
    const apiRecord = () => (identity.name || identity.url
      ? { name: identity.name, url: identity.url, id: '', image: null, control: null, siteOnly: false } : null);
    await waitForHydration();
    let control = accountAgentControl();
    let profile = null;
    let currentAgent = false;
    let avatarExpected = false;
    let avatarTask;
    let name = '';
    let avatar = '';
    function use(next) {
      if (!next) return;
      const previous = profile;
      profile = next;
      currentAgent = next.siteOnly === false;
      avatarExpected = Boolean(next.url);
      name = next.name;
      if (next.url === previous?.url && (!next.image || next.image === previous.image || avatar)) return;
      if (next.url !== previous?.url) avatar = '';
      if (next.url || next.image?.tagName === 'CANVAS') avatarTask = readAvatar(next.url, next.image).then(png => {
        if (!sent && profile.url === next.url && png) avatar = png;
      });
    }
    function applyApiIdentity() {
      const api = apiRecord();
      if (!api) return;
      if (!profile || profile.siteOnly !== false) { use(api); return; }
      if (!profile.name || !profile.url) use({ ...profile, name: profile.name || api.name, url: profile.url || api.url });
    }
    function applyDomIdentity() {
      const dom = domAccountControl();
      const status = companionStatusControl();
      const combined = dom && status
        ? {
            ...dom,
            name: status.name || dom.name,
            url: dom.url || status.url,
            image: dom.image || status.image,
            control: status.control || dom.control,
            siteOnly: false,
          }
        : status || dom;
      if (!combined) return;
      if (!profile || profile.siteOnly !== false) { use(combined); return; }
      if (!profile.name || !profile.url) use({ ...profile, name: profile.name || combined.name, url: profile.url || combined.url, image: profile.image || combined.image });
    }
    use(combine(fromSession, control));
    applyApiIdentity();
    applyDomIdentity();
    if (!profile?.name || !profile.url) {
      const response = await Promise.race([
        request('/api/auth/check', { method: 'POST', headers: { Accept: 'application/json' } }).catch(() => null),
        sleep(3000).then(() => null),
      ]);
      if (response?.status === 401) { stopWatching(); return send('muse-profile', emptyProfile('profile-unauthorized')); }
      if (response?.ok) {
        try {
          const body = await response.json();
          if (body && typeof body === 'object') collectIdentity(body, 0, identity);
          if (body?.ok === true && !sent && profilePage()) {
            const checked = combine(combine(fromSession, profileFromBody(body)), control || accountAgentControl());
            if (checked?.name || checked?.url) use(checked);
          }
        } catch (_) {}
      }
      applyApiIdentity();
      applyDomIdentity();
    }
    if (!sent && (!profile?.name || !profile.url) && await openPanel(false)) {
      const dialog = panelDialogs().at(-1);
      for (let i = 0; i < 8 && !sent && (!profile?.name || !profile.url); i++) {
        const panelIdentity = dialog ? domAccountControl(dialog) : null;
        if (panelIdentity) { use(panelIdentity); break; }
        use(combine(profile, accountAgentControl()));
        await sleep(300);
      }
      closeOwnedPanel();
    }
    for (let i = 0; i < 20 && !sent && (!currentAgent || !profile?.name || !profile.url); i++) {
      await sleep(150);
      if (sent || !profilePage()) break;
      use(combine(profile, accountAgentControl()));
      applyApiIdentity();
      applyDomIdentity();
    }
    await avatarTask;
    if (sent) return;
    if (!profilePage()) { stopWatching(); return send('muse-profile', emptyProfile('login-surface')); }
    const detail = !currentAgent && (name || avatar) ? 'site-only' : avatarExpected && !avatar ? 'avatar-unreadable'
      : !name && !avatar ? (network ? 'profile-network' : 'profile-missing') : !name || !avatar ? 'profile-partial' : 'complete';
    const agent = currentAgent && (name || avatar);
    stopWatching();
    send('muse-profile', { detail, name: agent ? '' : name, avatar: agent ? '' : avatar, agentName: agent ? name : '', agentAvatar: agent ? avatar : '' });
  }

  // Quota: 3-path fusion (shared/captured Server Action -> invisible React Fiber/DOM -> chunk scan fallback).
  const USAGE_TITLES = new Set(['使用情况', '用量', '使用量', 'Usage']);
  const GENERAL_LABELS = ['通用', '一般', 'General'];
  const SETTINGS_LABELS = ['设置', 'Settings', '設定'];
  const SETTINGS_ENTRY_LABELS = [...SETTINGS_LABELS, '更多'];
  const SHELL = '[data-hatch-boot-surface], [data-hatch-shell-hydration-state]';
  const panelDialogs = () => Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"], [data-slot="dialog-content"]')).filter(visible);

  function formatExtraB(label, balance) {
    if (typeof label === 'string') {
      const mYi = label.match(/(?:剩余|remaining\s*:?)?\s*(\d+(?:[.,]\d+)?)\s*亿/i);
      if (mYi) {
        const num = Number(mYi[1].replace(',', ''));
        if (Number.isFinite(num) && num >= 0) return `${Number((num / 10).toFixed(1))}B`.replace(/\.0B$/, 'B');
      }
      const mB = label.match(/(\d+(?:[.,]\d+)?)\s*(?:B|billion)\b/i);
      if (mB) {
        const num = Number(mB[1].replace(',', ''));
        if (Number.isFinite(num) && num >= 0) return `${Number(num.toFixed(1))}B`.replace(/\.0B$/, 'B');
      }
      const mM = label.match(/(\d+(?:[.,]\d+)?)\s*(?:M|million)\b/i);
      if (mM) {
        const num = Number(mM[1].replace(',', ''));
        if (Number.isFinite(num) && num >= 0) return `${Number(num.toFixed(1))}M`.replace(/\.0M$/, 'M');
      }
      const mRaw = label.match(/(?:剩余|remaining)?\s*(\d[\d,]{6,})\s*(?:个?词元|tokens?)?/i);
      if (mRaw) {
        const num = Number(mRaw[1].replace(/,/g, ''));
        if (Number.isFinite(num) && num >= 1e9) return `${Number((num / 1e9).toFixed(1))}B`.replace(/\.0B$/, 'B');
      }
    }
    if (typeof balance === 'number' && Number.isFinite(balance) && balance >= 0) {
      if (balance >= 1e9) return `${Number((balance / 1e9).toFixed(1))}B`.replace(/\.0B$/, 'B');
      if (balance >= 1e6) return `${Number((balance / 1e6).toFixed(1))}M`.replace(/\.0M$/, 'M');
    }
    return '';
  }

  function cleanQuotaText(value, maxLen = 80) {
    if (typeof value !== 'string') return '';
    const cleaned = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
    return cleaned && cleaned.length <= maxLen ? cleaned : cleaned.slice(0, maxLen);
  }

  function usageTitle() {
    for (const root of [...panelDialogs().reverse(), document.body].filter(Boolean)) {
      const title = Array.from(root.querySelectorAll('*')).find(el => el.children.length === 0 && visible(el) && USAGE_TITLES.has(norm(el.textContent)));
      if (title) return title;
    }
    return null;
  }
  function usageBox(title) {
    let el = title;
    for (let i = 0; i < 6 && el; i++) {
      el = el.parentElement;
      if (el?.querySelector('[role="progressbar"]')) return el;
    }
    return null;
  }
  function quotaFromUsed(used, extra = {}) {
    if (!Number.isFinite(used) || used < 0 || used > 100) return null;
    const rounded = Math.round(used);
    return used >= 100
      ? knownQuota('depleted', '0', { ...extra, used: String(rounded) })
      : knownQuota('available', String(Math.max(1, Math.round(100 - used))), { ...extra, used: String(rounded) });
  }
  function readFiberQuota(box) {
    try {
      const bar = box.querySelector('[role="progressbar"]');
      if (!bar) return null;
      const fkey = Object.keys(bar).find(k => k.startsWith('__reactFiber$'));
      if (!fkey) return null;
      let f = bar[fkey];
      for (let i = 0; i < 16 && f; i++) {
        const p = f.memoizedProps;
        const mu = p && p.monthlyUsage;
        const pu = p && p.purchasedUsage;
        if (mu && typeof mu === 'object' && typeof mu.usedPercent === 'number') {
          const extra = {};
          const sub = typeof p.subtext === 'string' ? p.subtext : '';
          const resetMatch = sub.match(/重置时[间間][：:]\s*(.+)$/) || sub.match(/将在\s*(.+?)\s*重置/) || sub.match(/resets?\s+on\s+(.+)$/i);
          if (resetMatch) extra.reset = cleanQuotaText(resetMatch[1], 48);
          if (pu && typeof pu === 'object') {
            const vl = typeof pu.valueLabel === 'string' ? pu.valueLabel : '';
            const pm = vl.match(/已(?:使)?用\s*(\d+(?:\.\d+)?)\s*%/) || vl.match(/(\d+(?:\.\d+)?)\s*%\s*used/i);
            if (pm) {
              const eUsed = Number(pm[1]);
              extra.extraState = eUsed >= 100 ? 'depleted' : 'available';
              extra.extraRemaining = String(Math.max(0, Math.min(100, Math.round(100 - eUsed))));
            }
            const lbl = formatExtraB(vl, pu.balance);
            if (lbl) extra.extraLabel = lbl;
            if (Number.isSafeInteger(pu.balance) && pu.balance >= 0) extra.extraBalance = String(pu.balance);
            if (Number.isSafeInteger(pu.total) && pu.total >= 0) extra.extraTotal = String(pu.total);
            if (!extra.extraState && (lbl || (typeof pu.balance === 'number' && pu.balance > 0))) extra.extraState = 'available';
          }
          return quotaFromUsed(mu.usedPercent, extra);
        }
        f = f.return;
      }
    } catch (_) {}
    return null;
  }
  function parseTrilingualUsageText(raw) {
    const normalized = (raw || '').normalize('NFKC');
    const lines = normalized.split('\n').map(s => s.trim()).filter(Boolean);
    const start = lines.findIndex(ln => /^(?:usage|使用情况|用量|使用量)$/i.test(ln));
    const sliced = start >= 0 ? lines.slice(start + 1) : lines;
    const end = sliced.findIndex(ln => /^(?:language|语言|語言)$/i.test(ln));
    const body = end >= 0 ? sliced.slice(0, end) : sliced;
    const text = body.join('\n');
    const extra = {};
    for (const ln of body) {
      if (/^(?:.{1,60}?(?:\s+plan|計劃|计划|方案)|.{0,60}?(?:免费版|免費版|专业版|專業版|高级版|高級版|进阶版|進階版))$/i.test(ln)) { extra.plan = cleanQuotaText(ln, 48); break; }
    }
    const reset = text.match(/Weekly limit resets? on ([^\n]+)/i)
      || text.match(/(?:每(?:週|周|星期)|週|周)(?:上限|限額|限额|額度|额度)(?:會|会|將|将)?(?:於|于|在)\s*([^\n]+?)\s*(?:重設|重置)/)
      || text.match(/周限[额額]重置[时時][间間][：:]\s*([^\n]+)/)
      || text.match(/将在\s*(.+?)\s*重置/);
    if (reset) extra.reset = cleanQuotaText(reset[1], 48);
    const extraIdx = body.findIndex(ln => /^(?:(?:Additional|Extra|Purchased|Permanent)\s+(?:tokens|usage|credits|balance)|(?:額外|额外|永久)(?:的)?(?:使用(?:額度|额度)|(?:額度|额度)|符元|符記|代幣|代币|令牌|憑證|凭证|词元|tokens))/i.test(ln));
    const weeklyLines = extraIdx >= 0 ? body.slice(0, extraIdx) : body;
    const extraLines = extraIdx >= 0 ? body.slice(extraIdx) : [];
    const pctFromLines = list => {
      for (const ln of list) {
        const m = ln.match(/(\d+(?:\.\d+)?)\s*%\s*(?:used\b|已(?:使)?用)/i) || ln.match(/已(?:使)?用\s*(\d+(?:\.\d+)?)\s*%/);
        if (m) {
          const val = Number(m[1]);
          if (Number.isFinite(val) && val >= 0 && val <= 100) return val;
        }
      }
      return null;
    };
    const extraPct = pctFromLines(extraLines);
    const extraText = extraLines.join(' ');
    const extraLbl = formatExtraB(extraText, undefined);
    if (extraPct !== null) {
      extra.extraState = extraPct >= 100 ? 'depleted' : 'available';
      extra.extraRemaining = String(Math.max(0, Math.min(100, Math.round(100 - extraPct))));
    }
    if (extraLbl) {
      extra.extraLabel = extraLbl;
      if (!extra.extraState) extra.extraState = 'available';
    }
    const weeklyPct = pctFromLines(weeklyLines);
    return { weeklyPct, extra };
  }
  function readUsageBox(box) {
    const fiber = readFiberQuota(box);
    if (fiber) return fiber;
    const bars = Array.from(box.querySelectorAll('[role="progressbar"]'));
    const text = norm(box.innerText || box.textContent);
    const parsed = parseTrilingualUsageText(text);
    const firstVal = norm(bars[0]?.getAttribute('aria-valuenow') ?? '');
    const secondVal = norm(bars[1]?.getAttribute('aria-valuenow') ?? '');
    if (/^\d+(?:\.\d+)?$/.test(secondVal) && !parsed.extra.extraState) {
      const ev = Number(secondVal);
      if (Number.isFinite(ev) && ev >= 0 && ev <= 100) {
        parsed.extra.extraState = ev >= 100 ? 'depleted' : 'available';
        parsed.extra.extraRemaining = String(Math.max(0, Math.min(100, Math.round(100 - ev))));
      }
    }
    if (/^\d+(?:\.\d+)?$/.test(firstVal)) {
      const quota = quotaFromUsed(Number(firstVal), parsed.extra);
      if (quota) return quota;
    }
    if (parsed.weeklyPct !== null) {
      const quota = quotaFromUsed(parsed.weeklyPct, parsed.extra);
      if (quota) return quota;
    }
    return /无限|unlimited/i.test(text) ? knownQuota('unlimited', '', parsed.extra) : null;
  }
  function settingsEntry() {
    const dock = Array.from(document.querySelectorAll('[data-testid="hatch-dock-more"]')).find(visible);
    if (dock) return dock;
    return Array.from(document.querySelectorAll('button, [role="button"]')).find(el => visible(el) &&
      SETTINGS_ENTRY_LABELS.includes(norm(el.getAttribute('aria-label') || el.getAttribute('title') || '')));
  }
  function settingsMenuItem() {
    const exact = el => SETTINGS_LABELS.includes(norm(el.textContent));
    return Array.from(document.querySelectorAll('[role="menuitem"]')).find(el => visible(el) && (exact(el) || Array.from(el.querySelectorAll('span, div')).some(exact)))
      || Array.from(document.querySelectorAll('[role="menu"] button, [role="menu"] span, [role="menu"] div')).find(el => visible(el) && exact(el));
  }
  async function waitForShell() {
    if (!document.body) return false;
    for (let i = 0; i < 8 && !sent; i++) {
      const marker = document.querySelector('[data-hatch-shell-hydration-state]');
      if (marker && marker.getAttribute('data-hatch-shell-hydration-state') !== 'hydrated') { await sleep(250); continue; }
      if (document.querySelector('textarea') || settingsEntry() || marker) return true;
      await sleep(250);
    }
    return false;
  }
  function pressSettingsShortcut() {
    if (typeof KeyboardEvent !== 'function' || typeof document.dispatchEvent !== 'function') return false;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', bubbles: true, cancelable: true, metaKey: true, ctrlKey: true }));
    return true;
  }
  function installUsageMask() {
    try {
      if (document.getElementById?.(USAGE_MASK_ID) || typeof document.createElement !== 'function') return;
      const head = document.head || document.documentElement;
      if (!head || typeof head.appendChild !== 'function') return;
      const style = document.createElement('style');
      style.id = USAGE_MASK_ID;
      style.textContent = '[role="dialog"],[data-slot="dialog-content"]{opacity:0 !important;pointer-events:none !important}';
      head.appendChild(style);
    } catch (_) {}
  }

  async function openPanel(invisibleMask = true) {
    await waitForShell();
    if (sent) return false;
    probePrevFocus = document.activeElement || null;
    if (invisibleMask) installUsageMask();
    const entry = settingsEntry();
    if (entry) entry.click();
    else if (!pressSettingsShortcut()) { removeUsageMask(); return false; }
    for (let i = 0; i < 8 && !sent && !panelDialogs().length; i++) {
      await sleep(250);
      if (sent) return false;
      const item = settingsMenuItem();
      if (item) item.click();
    }
    const opened = panelDialogs().length > 0;
    if (opened) probeOpenedPanel = true;
    else removeUsageMask();
    return opened;
  }

  async function openSettings() {
    await waitForShell();
    if (sent) return false;
    probePrevFocus = document.activeElement || null;
    installUsageMask();
    const entry = settingsEntry();
    if (entry) entry.click();
    else if (!pressSettingsShortcut()) { removeUsageMask(); return false; }
    for (let i = 0; i < 40 && !sent && !usageTitle(); i++) {
      await sleep(250);
      if (sent) return false;
      const item = settingsMenuItem();
      if (item) item.click();
      const dialog = panelDialogs().at(-1);
      if (dialog) probeOpenedPanel = true;
      const general = dialog && Array.from(dialog.querySelectorAll('button, a, li, [role="menuitem"], [role="tab"]'))
        .find(el => visible(el) && GENERAL_LABELS.includes(norm(el.textContent)));
      if (general) general.click();
    }
    const ok = !!usageTitle();
    if (ok) probeOpenedPanel = true;
    return ok;
  }

  async function readUsagePanel() {
    const wasOpen = !!usageTitle();
    try {
      if (!wasOpen && !(await openSettings())) return null;
      let box = null;
      for (let i = 0; i < 20 && !sent && !box; i++) {
        const title = usageTitle();
        box = title && usageBox(title);
        if (!box) await sleep(250);
      }
      return box ? readUsageBox(box) : null;
    } finally {
      if (!wasOpen) closeOwnedPanel();
    }
  }

  function quotaFromResponse(body, discoveredAction = '') {
    function find(value, depth = 0) {
      if (!value || typeof value !== 'object' || depth > 5) return null;
      const sub = value.subscription && typeof value.subscription === 'object' ? value.subscription : value;
      const usage = sub.usage;
      if (usage && typeof usage === 'object') {
        const extra = {};
        if (validActionId(discoveredAction)) extra.actionId = discoveredAction;
        const plan = cleanQuotaText(sub.tier?.name || sub.subscriptionType || sub.subscription_type || '', 48);
        if (plan) extra.plan = plan;
        const resetsAt = usage.resetsAt ?? usage.resets_at;
        if (typeof resetsAt === 'string' && resetsAt.trim()) extra.reset = cleanQuotaText(resetsAt, 48);
        else if (typeof usage.usageRowFooter === 'string' && usage.usageRowFooter.trim()) extra.reset = cleanQuotaText(usage.usageRowFooter, 48);
        const topupLabel = typeof sub.topupRowValueLabel === 'string' ? sub.topupRowValueLabel : '';
        const topupBal = typeof sub.topupBalance === 'number' ? sub.topupBalance : undefined;
        const topupTotal = typeof sub.topupTotal === 'number' ? sub.topupTotal : undefined;
        const extraB = formatExtraB(topupLabel, topupBal);
        if (extraB) extra.extraLabel = extraB;
        if (typeof topupBal === 'number' && Number.isSafeInteger(topupBal) && topupBal >= 0) extra.extraBalance = String(topupBal);
        if (typeof topupTotal === 'number' && Number.isSafeInteger(topupTotal) && topupTotal >= 0) extra.extraTotal = String(topupTotal);
        if (topupLabel) {
          const pm = topupLabel.match(/已(?:使)?用\s*(\d+(?:\.\d+)?)\s*%/) || topupLabel.match(/(\d+(?:\.\d+)?)\s*%\s*used/i);
          if (pm) {
            const eu = Number(pm[1]);
            extra.extraState = eu >= 100 ? 'depleted' : 'available';
            extra.extraRemaining = String(Math.max(0, Math.min(100, Math.round(100 - eu))));
          }
        }
        if (!extra.extraState && (extraB || (typeof topupBal === 'number' && topupBal > 0))) extra.extraState = 'available';

        const status = usage.quotaStatus ?? usage.quota_status;
        if (usage.state === 'UNLIMITED') return knownQuota('unlimited', '', extra);
        if (status === 'DEPLETED') return knownQuota('depleted', '0', { ...extra, used: '100' });
        const raw = usage.percentUsed ?? usage.percent_used;
        const used = typeof raw === 'number' || (typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw)) ? Number(raw) : NaN;
        if (Number.isFinite(used) && used >= 0) {
          return quotaFromUsed(used, extra);
        }
        if (status === 'LOW' || status === 'NORMAL') {
          return knownQuota('available', '', { ...extra, tier: status === 'LOW' ? 'low' : 'normal' });
        }
      }
      for (const child of Object.values(value)) {
        const result = find(child, depth + 1);
        if (result) return result;
      }
      return null;
    }
    for (const line of body.split('\n')) {
      const start = line.search(/[\[{]/);
      if (start < 0) continue;
      try { const result = find(JSON.parse(line.slice(start))); if (result) return result; } catch (_) {}
    }
    return unknownQuota('unsupported');
  }

  async function callSubscriptionAction(actionId) {
    const response = await request('/', {
      method: 'POST',
      headers: { Accept: 'text/x-component', 'Content-Type': 'text/plain;charset=UTF-8', 'Next-Action': actionId },
      body: '[{"includeAgreement":true}]',
    });
    if (response.status === 401) return unknownQuota('reauth');
    if (!response.ok) return unknownQuota('network');
    return quotaFromResponse(await response.text(), actionId);
  }

  async function readQuotaAction() {
    try {
      const seeded = validActionId(cachedActionId) ? cachedActionId
        : (typeof window !== 'undefined' && validActionId(window.__museSubActionId) ? window.__museSubActionId : '');
      if (seeded) {
        const direct = await callSubscriptionAction(seeded).catch(() => null);
        if (direct && (direct.state !== 'unknown' || direct.code === 'reauth')) return direct;
      }
      const home = await request('/');
      if (home.status === 401) return unknownQuota('reauth');
      if (!home.ok) return unknownQuota('network');
      const html = await home.text();
      const paths = new Set();
      for (const src of [...performance.getEntriesByType('resource').slice(-150).reverse().map(item => item.name),
        ...Array.from(document.scripts, tag => tag.src), ...(html.match(/\/_next\/static\/[\w./~-]+\.js/g) || [])]) {
        if (!src || !URL.canParse(src, origin)) continue;
        const asset = new URL(src, origin);
        if (asset.origin === origin && /^\/_next\/static\/[\w./~-]+\.js$/.test(asset.pathname)) paths.add(asset.pathname);
        if (paths.size === 36) break;
      }
      const assets = Array.from(paths);
      for (let i = 0; i < assets.length; i += 6) {
        const actions = await Promise.all(assets.slice(i, i + 6).map(async path => {
          try {
            const response = await request(path, { cache: 'force-cache' });
            if (!response.ok) return '';
            const js = await response.text();
            return js.match(ACTION_RE)?.[1] || '';
          } catch (_) { return ''; }
        }));
        const action = actions.find(Boolean);
        if (!action) continue;
        if (typeof window !== 'undefined') window.__museSubActionId = action;
        if (controller.signal.aborted) return unknownQuota('timeout');
        return await callSubscriptionAction(action);
      }
      return unknownQuota('unsupported');
    } catch (_) { return unknownQuota('network'); }
  }

  async function readQuota() {
    const fastActionId = validActionId(cachedActionId) ? cachedActionId
      : (typeof window !== 'undefined' && validActionId(window.__museSubActionId) ? window.__museSubActionId : '');
    if (fastActionId) {
      const direct = await callSubscriptionAction(fastActionId).catch(() => null);
      if (direct && (direct.state !== 'unknown' || direct.code === 'reauth')) {
        send('muse-quota', direct);
        return;
      }
    }
    const panel = Promise.resolve().then(() => readUsagePanel()).catch(() => null);
    const primary = await Promise.race([panel, sleep(2500).then(() => null)]);
    if (primary?.state !== 'unknown' && primary) {
      send('muse-quota', primary);
      return;
    }
    const action = readQuotaAction();
    const known = promise => promise.then(result => result && result.state !== 'unknown' ? result : new Promise(() => {}));
    const fallback = Promise.all([panel, action]).then(([panelResult, actionResult]) => panelResult ?? actionResult ?? unknownQuota('unsupported'));
    send('muse-quota', await Promise.race([known(panel), known(action), fallback]));
  }

  try {
    if (mode === 'session') await readSession();
    else if (mode === 'keepalive') await keepAliveSession();
    else if (mode === 'wake') await wakeVm();
    else if (mode === 'onetap') await runOneTap();
    else if (mode === 'profile') await readProfile();
    else await readQuota();
  } catch (_) {
    if (mode === 'session' || mode === 'wake' || mode === 'onetap') send('muse-status', { auth: 'error', workspace: 'unknown', vm: 'unknown', detail: 'session-network' });
    else if (mode === 'profile') send('muse-profile', emptyProfile('profile-network'));
    else send('muse-quota', unknownQuota('network'));
  }
})
