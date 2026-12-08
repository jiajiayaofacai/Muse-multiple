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
  const session = blankSession;
  let quota = unknownQuota('timeout');
  let sent = false;
  const report = () => {
    if (sent) return;
    sent = true;
    clearTimeout(timer);
    controller.abort();
    if (location.origin !== origin) return;
    const fields = full ? { ...session, ...(session.auth === 'reauthRequired' ? unknownQuota('reauth') : quota) } : quota;
    location.href = `muse-${full ? 'status' : 'quota'}://result/${nonce}?${new URLSearchParams(fields)}`;
  };
  const timer = setTimeout(report, 12000);

  const profileName = value => {
    if (typeof value !== 'string') return '';
    const name = value.trim();
    return name && Array.from(name).length <= 80 && !/[@\u0000-\u001f\u007f-\u009f]/u.test(name) ? name : '';
  };
  function readProfile(body) {
    for (const root of [body, body?.data]) {
      if (!root || typeof root !== 'object') continue;
      // Never search linked/saved accounts or arbitrary nested content for a profile.
      for (const profile of [root.muse_profile, root.museProfile, root.viewer, root.user, root.profile, root.account?.muse_profile, root.account?.user, root]) {
        if (!profile || Array.isArray(profile) || typeof profile !== 'object') continue;
        const url = [profile.profile_picture_url, profile.profile_pic_url, profile.profilePictureUrl, profile.avatar_url, profile.avatarUrl, profile.picture].find(value => typeof value === 'string');
        const name = [profile.display_name, profile.displayName, profile.full_name, profile.fullName,
          profile !== root || url || profile.user_id || profile.userId ? profile.name : undefined].map(profileName).find(Boolean) || '';
        if ((name || url) && (profile !== root || profile.user_id || profile.userId || (name && url))) return { name, url };
      }
    }
    return { name: '', url: undefined };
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
    if (image?.complete) {
      try { const png = thumbnail(image); if (png) return png; } catch (_) { /* May be cross-origin. */ }
    }
    if (!url || url.length > 3000) return '';
    let bitmap;
    try {
      const target = new URL(url, origin);
      const host = target.hostname;
      if (target.protocol !== 'https:' || target.username || target.password || target.port ||
          !(host === 'muse.ai' || host.endsWith('.fbcdn.net') || host.endsWith('.cdninstagram.com') || host.endsWith('.fbsbx.com'))) return '';
      const response = await request(target, { credentials: 'omit', referrerPolicy: 'no-referrer' });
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
    let profile = {};
    try {
      const response = await request('/api/session');
      if (response.status === 401) { session.auth = 'reauthRequired'; report(); return; }
      session.auth = 'unavailable';
      if (response.ok) {
        const body = await response.json();
        if (body?.status === 'assigned') {
          session.auth = 'confirmed';
          session.workspace = 'assigned';
          if (['RUNNING', 'STOPPED', 'DISABLED'].includes(body.vm_state)) session.vm = body.vm_state;
          profile = readProfile(body);
          session.name = profile.name;
        }
      }
    } catch (_) { session.auth = 'error'; }
    if (!profile.name || !profile.url) {
      try {
        // Same read-only status request used by the Muse page; it does not change login state.
        const response = await request('/api/auth/check', { method: 'POST', headers: { Accept: 'application/json' } });
        if (response.ok) {
          const body = await response.json();
          if (body?.ok === true) {
            const details = readProfile(body);
            profile = { name: profile.name || details.name, url: profile.url || details.url };
            session.name = profile.name;
          }
        }
      } catch (_) { /* Quota and session results remain independent. */ }
    }
    session.name = profile.name || '';
    const accountMenu = document.querySelector('[data-testid="account-menu-button"], [data-testid="profile-menu-trigger"], button[aria-label="Account"], button[aria-label="Account menu"], button[aria-label="Profile"], button[aria-label="账号菜单"], button[aria-label="个人资料"]');
    const image = session.auth === 'confirmed' ? accountMenu?.querySelector('img') : null;
    if (!session.name && session.auth === 'confirmed') session.name = profileName(accountMenu?.querySelector('[data-testid="account-name"]')?.textContent);
    session.avatar = await readAvatar(profile.url || image?.currentSrc || image?.src, profile.url ? null : image);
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
