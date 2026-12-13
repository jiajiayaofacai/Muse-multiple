(async (nonce, full) => {
  const origin = 'https://muse.ai';
  if (location.origin !== origin) return;
  const controller = new AbortController();
  const request = (path, options = {}) => fetch(new URL(path, origin), {
    credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal, ...options,
  });
  const blankSession = { auth: 'error', workspace: 'unknown', vm: 'unknown', name: '', avatar: '' };
  const unknownQuota = code => ({ state: 'unknown', remaining: '', code });
  const knownQuota = (state, remaining = '') => ({ state, remaining, code: '' });
  const session = { ...blankSession };
  let currentAgent = false;
  let sessionReason = 'session-timeout';
  let avatarExpected = false;
  let quota = unknownQuota('timeout');
  let sent = false;
  const report = () => {
    if (sent) return;
    sent = true;
    clearTimeout(timer);
    controller.abort();
    if (location.origin !== origin) return;
    if (full && (session.name || session.avatar) && !profilePage()) session.name = session.avatar = '';
    const { name, avatar, ...status } = session;
    const identity = currentAgent && session.auth === 'confirmed' && (name || avatar)
      ? { agentName: name, agentAvatar: avatar } : { name, avatar };
    const fields = full ? { ...status, ...identity, ...(session.auth === 'reauthRequired' ? unknownQuota('reauth') : quota) } : quota;
    if (full) fields.detail = !profilePage() ? 'login-surface' : session.auth === 'reauthRequired' ? 'session-unauthorized'
      : session.auth !== 'confirmed' ? sessionReason : !currentAgent && (name || avatar) ? 'site-only'
      : avatarExpected && !avatar ? 'avatar-unreadable' : !name && !avatar ? 'profile-missing'
      : !name || !avatar ? 'profile-partial' : 'complete';
    location.href = `muse-${full ? 'status' : 'quota'}://result/${nonce}?${new URLSearchParams(fields)}`;
  };
  const timer = setTimeout(report, 12000);

  function profilePage() {
    return location.origin === origin && !/(?:^|\/)(?:log-?in|sign-?in|sign-?up|log-?out|auth|oauth2?)(?:\/|$)/i.test(location.pathname) &&
      !document.querySelector('[data-testid="login-page"], [data-testid="login-form"], form[action="/login"], input[type="password"], input[autocomplete="one-time-code"]');
  }
  const profileName = value => {
    if (typeof value !== 'string') return '';
    const name = value.trim();
    const normalized = name.normalize('NFKC');
    if (!name || Array.from(name).length > 80 || /[@\u0000-\u001f\u007f-\u009f]/u.test(normalized) ||
        /^(?:https?:\/\/|data:|blob:|tel:|mailto:)/i.test(normalized) ||
        (/\p{Nd}/u.test(normalized) && /^[\p{Nd}\s+().*#x•…\p{Pd}]+$/iu.test(normalized))) return '';
    return name;
  };
  function avatarSource(value, loaded = false) {
    if (typeof value !== 'string' || !value.trim()) return '';
    // Local image sources are only for repainting a loaded, owner-scoped element. Never fetch or forward them.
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
  // Used for comparison within this invocation only; IDs are never reported or used to construct requests.
  const agentId = value => typeof value === 'string' && value.trim() ? value.trim() : Number.isSafeInteger(value) ? String(value) : '';
  function readProfile(body) {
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
    // These are singleton slots of the two existing account checks, not a recursive search for people or agents.
    for (const key of ['current_agent', 'currentAgent', 'assigned_agent', 'assignedAgent', 'muse_agent', 'museAgent', 'agent_profile', 'agentProfile', 'agent']) {
      for (const root of roots) {
        const agent = record(root[key] ?? root.account?.[key]);
        if (agent) return agent;
      }
    }
    if (expected) return { name: '', url: '', id: expected, siteOnly: false };
    // Compatibility with the existing explicit Muse site profile. Never use a human profile as its fallback.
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
    let found = null;
    for (const control of document.querySelectorAll(controls)) {
      if (!control.closest('[data-hatch-boot-surface]') || !shown(control)) continue;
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
      if (found) return null; // No first-member/first-visible-profile heuristic.
      found = { name, url, image, control, id: agentId(control.getAttribute('data-agent-id')), siteOnly: false };
    }
    return found;
  }
  function combine(first, other) {
    if (!first || !other) return first || other;
    if (first.siteOnly !== other.siteOnly) return first.siteOnly ? other : first;
    // A name alone cannot override conflicting IDs. With no common key, never splice fields from two records.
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
    const width = image.naturalWidth ?? image.width;
    const height = image.naturalHeight ?? image.height;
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
    if (image?.complete && avatarSource(image.currentSrc || image.src, true)) {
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
  async function readAccount() {
    const reauth = () => { Object.assign(session, blankSession, { auth: 'reauthRequired' }); report(); };
    let assigned = null;
    try {
      const response = await request('/api/session');
      if (response.status === 401) return reauth();
      sessionReason = response.status === 403 ? 'session-forbidden' : response.status === 429 ? 'session-rate-limited'
        : response.ok ? 'session-unassigned' : 'session-unavailable';
      session.auth = 'unavailable';
      if (response.ok) {
        const body = await response.json();
        if (body?.status === 'assigned') {
          session.auth = 'confirmed';
          session.workspace = 'assigned';
          if (['RUNNING', 'STOPPED', 'DISABLED'].includes(body.vm_state)) session.vm = body.vm_state;
          assigned = body;
        }
      }
    } catch (_) { session.auth = 'error'; sessionReason = 'session-network'; }
    if (sent || !profilePage()) return;
    const fromSession = assigned && readProfile(assigned);
    const control = assigned && accountAgentControl();
    let profile = null;
    let avatarTask;
    function use(next) {
      if (!next) return;
      const previous = profile;
      profile = next;
      currentAgent = next.siteOnly === false;
      avatarExpected = Boolean(next.url);
      session.name = next.name;
      if (next.url === previous?.url && (!next.image || next.image === previous.image || session.avatar)) return;
      if (next.url !== previous?.url) session.avatar = '';
      if (next.url) avatarTask = readAvatar(next.url, next.image).then(png => {
        if (!sent && profile.url === next.url && png) session.avatar = png;
      });
    }
    use(combine(fromSession, control));
    if (!profile?.name || !profile.url) {
      try {
        const response = await request('/api/auth/check', { method: 'POST', headers: { Accept: 'application/json' } });
        if (response.status === 401) return reauth();
        if (session.auth !== 'confirmed' && [403, 429].includes(response.status)) sessionReason = response.status === 403 ? 'session-forbidden' : 'session-rate-limited';
        if (response.ok) {
          const body = await response.json();
          if (body?.ok === true && !sent && profilePage()) {
            const checked = combine(combine(fromSession, readProfile(body)), control || accountAgentControl());
            if (checked?.name || checked?.url) {
              // Positive auth check plus current identity; this does not imply an assigned workspace or a VM state.
              session.auth = 'confirmed';
              use(checked);
            }
          }
        }
      } catch (_) { /* Keep independently confirmed fields, including an in-flight thumbnail. */ }
    }
    // Search only owner-scoped controls while the authenticated shell finishes rendering.
    if (session.auth === 'confirmed' && document.querySelector('[data-hatch-boot-surface]')) {
      for (let i = 0; i < 5 && !sent && (!currentAgent || !profile?.name || !profile.url); i++) {
        await new Promise(resolve => setTimeout(resolve, 120));
        if (sent || !profilePage()) break;
        use(combine(profile, accountAgentControl()));
      }
    }
    await avatarTask;
  }
  function quotaFromResponse(body) {
    function find(value, depth = 0) {
      if (!value || typeof value !== 'object' || depth > 5) return null;
      const usage = value.subscription?.usage ?? value.usage;
      if (usage && typeof usage === 'object') {
        const status = usage.quotaStatus ?? usage.quota_status;
        if (usage.state === 'UNLIMITED') return knownQuota('unlimited');
        if (status === 'DEPLETED') return knownQuota('depleted', '0');
        const raw = usage.percentUsed ?? usage.percent_used;
        const used = typeof raw === 'number' || (typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw)) ? Number(raw) : NaN;
        if (Number.isFinite(used) && used >= 0) {
          return used >= 100 ? knownQuota('depleted', '0') : knownQuota('available', String(Math.max(1, Math.round(100 - used))));
        }
        if (status === 'LOW' || status === 'NORMAL') return knownQuota('available');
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
      try { const result = find(JSON.parse(line.slice(start))); if (result) return result; } catch (_) { /* Non-data row. */ }
    }
    return unknownQuota('unsupported');
  }
  async function readQuota() {
    try {
      const home = await request('/');
      if (home.status === 401) return unknownQuota('reauth');
      if (!home.ok) return unknownQuota('network');
      const html = await home.text();
      const paths = new Set();
      // Prefer scripts already loaded by the active Muse page (including lazy chunks), then the site entry page.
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
            return js.match(/\bcreateServerReference\)?\(\s*["']([a-f0-9]{32,64})["'][^);\r\n]{0,240}?["']fetchSubscriptionAction["']\s*\)/)?.[1] || '';
          } catch (_) { return ''; }
        }));
        const action = actions.find(Boolean);
        if (!action) continue;
        if (controller.signal.aborted) return unknownQuota('timeout');
        const response = await request('/', {
          method: 'POST', headers: { Accept: 'text/x-component', 'Content-Type': 'text/plain;charset=UTF-8', 'Next-Action': action },
          body: '[{"includeAgreement":true}]',
        });
        if (response.status === 401) return unknownQuota('reauth');
        if (!response.ok) return unknownQuota('network');
        return quotaFromResponse(await response.text());
      }
      return unknownQuota('unsupported');
    } catch (_) { return unknownQuota('network'); }
  }
  try {
    await Promise.allSettled([readQuota().then(result => { quota = result; }), full ? readAccount() : null]);
  } finally { report(); }
})
