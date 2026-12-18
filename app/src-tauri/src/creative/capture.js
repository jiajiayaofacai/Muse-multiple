// Generation polling and locator capture only; the original prompt stays in memory.
(function poll({ threadId = null, prompt, submitted = false } = {}) {
  if (window.top !== window || location.origin !== 'https://muse.ai' || location.search || location.hash ||
      typeof prompt !== 'string' || !prompt.trim() ||
      (threadId !== null && (typeof threadId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(threadId) || threadId.toLowerCase() === 'new'))) return 'composer';
  if (typeof window.__museStudioPoll === 'function') return window.__museStudioPoll(threadId, true);

  // Never reinstall the composer or send again after a full document navigation.
  if (submitted !== true || threadId !== null) return 'composer';
  const match = location.pathname.match(/^\/thread\/([A-Za-z0-9_-]{1,128})$/);
  if (!match || match[1].toLowerCase() === 'new') return 'composer';
  const users = document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"][class*="chat-user-bubble"]');
  if (users.length === 0) return 'waiting';
  if (users.length !== 1 || !users[0].isConnected || typeof users[0].innerText !== 'string') return 'composer';
  const normalize = value => value.replace(/\s+/g, ' ').trim();
  return normalize(users[0].innerText) === normalize(prompt) ? `thread:${match[1]}` : 'composer';
})
