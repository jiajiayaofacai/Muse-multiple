// Installed before the page's own scripts to record account identity and the
// subscription Server Action ID from same-origin answers and Turbopack chunks.
// Chat turns, members, saved accounts and third-party integrations are never inspected,
// and no credential or message content is read or stored.
(() => {
  if (location.origin !== 'https://muse.ai' || window.__museAccountIdentityHook) return;
  window.__museAccountIdentityHook = true;
  const found = (window.__museAccountIdentity = { name: '', url: '' });
  // Structural diagnostic: API path names and top-level JSON key names only, never values.
  const diag = (window.__museAccountDiagnostic = { paths: [], keys: [] });
  const note = (list, value) => { if (typeof value === 'string' && value && list.length < 40 && !list.includes(value)) list.push(value); };
  const noteKeys = node => { if (node && typeof node === 'object' && !Array.isArray(node)) for (const key of Object.keys(node).slice(0, 40)) note(diag.keys, key); };
  const NAME_KEYS = ['display_name', 'displayName', 'full_name', 'fullName', 'username', 'user_name', 'userName', 'preferred_username'];
  const AVATAR_KEYS = ['avatar_url', 'avatarUrl', 'picture', 'profile_picture_url', 'profilePictureUrl', 'profile_pic_url'];
  const SKIP_KEYS = new Set([
    'messages', 'message', 'conversation', 'conversations', 'turns', 'history', 'content', 'contents',
    'prompt', 'prompts', 'choices', 'parts', 'examples', 'samples', 'suggestions', 'tool_calls', 'toolCalls', 'delta', 'deltas',
    'integrations', 'integration', 'connectors', 'connector', 'connected_accounts', 'connectedAccounts',
    'linked_accounts', 'linkedAccounts', 'third_party_accounts', 'thirdPartyAccounts',
    'oauth_accounts', 'oauthAccounts', 'external_accounts', 'externalAccounts',
    'mailboxes', 'mailbox', 'mail_accounts', 'mailAccounts', 'gmail', 'smtp', 'imap',
    'connections', 'connection', 'apps', 'tools', 'plugins', 'mcp', 'mcp_servers', 'mcpServers',
    'channels', 'channel', 'webhooks', 'recipients', 'senders', 'emails', 'from', 'to', 'cc', 'bcc',
    'members', 'member', 'participants', 'group_members', 'groupMembers', 'chat', 'chats',
    'saved_accounts', 'savedAccounts', 'agents',
  ]);
  const INTEGRATION_VALUE = /gmail|outlook|imap|smtp|oauth|connector|integration|mcp|calendar|drive|slack|notion|github|discord|telegram|whatsapp|mailbox|mail_account|email_tool/i;
  const CHAT_PATH = /^\/api\/(?:chat|messages|conversations|threads|upload|files)\b/i;
  const ACTION_RE = /\bcreateServerReference\)?\(\s*["']([a-f0-9]{32,64})["'][^);\r\n]{0,240}?["']fetchSubscriptionAction["']\s*\)/;
  const text = value => (typeof value === 'string' ? value.trim() : '');

  function scanChunkForAction(entry) {
    try {
      if (window.__museSubActionId) return;
      const values = Array.isArray(entry) ? entry : [entry];
      for (const item of values) {
        const source = typeof item === 'function' ? Function.prototype.toString.call(item)
          : typeof item === 'string' ? item : '';
        if (!source || !source.includes('fetchSubscriptionAction')) continue;
        const match = source.match(ACTION_RE);
        if (match && /^[a-f0-9]{32,64}$/.test(match[1])) {
          window.__museSubActionId = match[1];
          return;
        }
      }
    } catch (_) { /* Never disturb chunk loading. */ }
  }

  function hookTurbopackArray(arr) {
    if (!arr || typeof arr !== 'object' || arr.__museHooked) return;
    try {
      Object.defineProperty(arr, '__museHooked', { value: true, configurable: true });
      if (Array.isArray(arr)) {
        for (let i = 0; i < Math.min(arr.length, 200); i++) scanChunkForAction(arr[i]);
      }
      const origPush = arr.push;
      if (typeof origPush === 'function') {
        arr.push = function (...items) {
          for (const item of items) scanChunkForAction(item);
          return origPush.apply(this, items);
        };
      }
    } catch (_) { /* Ignore non-extensible globals. */ }
  }

  try {
    let currentTb = globalThis.TURBOPACK;
    if (currentTb) hookTurbopackArray(currentTb);
    else {
      Object.defineProperty(globalThis, 'TURBOPACK', {
        configurable: true,
        enumerable: true,
        get() { return currentTb; },
        set(next) {
          currentTb = next;
          if (next) hookTurbopackArray(next);
        },
      });
    }
  } catch (_) { /* Ignore restricted globals. */ }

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
  function collect(node, depth) {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) { for (let i = 0; i < node.length && i < 20; i++) collect(node[i], depth + 1); return; }
    if (integrationNode(node)) return;
    if (accountNode(node)) {
      if (!found.name) for (const key of NAME_KEYS) { const value = text(node[key]); if (value) { found.name = value; break; } }
      if (!found.url) for (const key of AVATAR_KEYS) { const value = text(node[key]); if (value) { found.url = value; break; } }
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length && i < 40; i++) {
      const key = keys[i];
      if (SKIP_KEYS.has(key)) continue;
      const value = node[key];
      if (value && typeof value === 'object') collect(value, depth + 1);
    }
  }
  function fromText(body) {
    if (typeof body !== 'string' || body.length < 2 || body.length > 180000) return;
    try { const parsed = JSON.parse(body); noteKeys(parsed); collect(parsed, 0); return; } catch (_) { /* Not one JSON document. */ }
    for (const line of body.split('\n').slice(0, 400)) {
      const start = line.search(/[[{]/);
      if (start < 0) continue;
      try { const parsed = JSON.parse(line.slice(start)); noteKeys(parsed); collect(parsed, 0); } catch (_) { /* Non-data row. */ }
    }
  }
  const original = window.fetch;
  if (typeof original !== 'function') return;
  window.fetch = function (...args) {
    const result = original.apply(this, args);
    try {
      const first = args[0];
      const input = typeof first === 'string' ? first : (first && (first.url || first.href)) || '';
      const url = new URL(input || '', location.origin);
      if (url.origin === location.origin && url.pathname.startsWith('/api/')) note(diag.paths, url.pathname);
      if (url.origin === location.origin && url.pathname.startsWith('/api/') && !CHAT_PATH.test(url.pathname)) {
        Promise.resolve(result).then(response => {
          const type = response.headers?.get?.('content-type') || '';
          if (!response.ok || !type.includes('json')) return;
          response.clone().text().then(fromText).catch(() => {});
        }).catch(() => {});
      }
    } catch (_) { /* Never disturb the page's own request. */ }
    return result;
  };
})();
