// Read-only observer for WeChat-style single-stream group chat rooms.
// Never reads input/password/OTP values, never clicks buttons, never edits drafts.
(function observe() {
  const empty = () => JSON.stringify({
    ready: false,
    generating: false,
    agentCount: 0,
    userCount: 0,
    latestText: '',
    mediaCount: 0,
    mediaKinds: [],
    interactiveCard: null,
    cardSummary: '',
  });
  try {
    const p = location.pathname;
    if (window.top !== window || location.origin !== 'https://muse.ai'
      || !(p === '/' || p === '/thread/new' || /^\/thread\/[A-Za-z0-9_-]{1,128}$/.test(p))
      || location.search || location.hash || document.readyState !== 'complete') {
      return empty();
    }

    const visible = el => {
      if (!el || !el.isConnected) return false;
      if (typeof el.checkVisibility === 'function') {
        try { return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); } catch (_) { /* fallback */ }
      }
      return !(el.closest && el.closest('[hidden],[inert],[aria-hidden="true"]'));
    };
    const normalize = value => String(value || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

    const excluded = 'aside,nav,[role="navigation"],form';
    const userSelector = 'div[class*="hatch-chat-groupable-bubble"][class*="chat-user-bubble"]';
    const userBubbles = [...document.querySelectorAll(userSelector)]
      .filter(el => visible(el) && !(el.closest && el.closest(excluded)));

    let agentBubbles = [...document.querySelectorAll('div[class*="hatch-agent-bubble-bg"]')]
      .filter(el => visible(el) && !(el.closest && el.closest(excluded)) && !(el.closest && el.closest(userSelector)));
    if (!agentBubbles.length) {
      agentBubbles = [...document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]')]
        .filter(el => {
          if (!visible(el)) return false;
          const cls = typeof el.className === 'string' ? el.className : '';
          if (cls.includes('chat-user-bubble')) return false;
          return !(el.closest && el.closest(excluded));
        });
    }

    const generating = [...document.querySelectorAll('[data-testid="composer-stop-button"],[data-testid="hatch-composer-stop-button"]')]
      .some(visible);

    let interactiveCard = null;
    let cardSummary = '';

    const secInputs = [...document.querySelectorAll('input[type="password" i],input[autocomplete="one-time-code" i]')]
      .filter(visible);
    if (secInputs.length > 0) {
      interactiveCard = 'security';
      cardSummary = '需要填写原生安全卡片（密码 / 验证码），请展开原页填写';
    }

    if (!interactiveCard) {
      const approvalSelector = 'dialog[open],[role="dialog"],[aria-modal="true"],[role="group"][aria-label*="approval" i],[role="group"][aria-label*="批准"],[role="group"][aria-label*="审批"],[data-testid*="approval" i]';
      const approvalEl = [...document.querySelectorAll(approvalSelector)].find(visible);
      if (approvalEl) {
        interactiveCard = 'approval';
        const cloneText = el => {
          // Never inspect input/textarea values on approval cards.
          const parts = [];
          const walker = document.createTreeWalker ? document.createTreeWalker(el, 4 /* TEXT_NODE */) : null;
          if (walker) {
            let node;
            while ((node = walker.nextNode())) {
              const parent = node.parentElement;
              if (parent && /^(INPUT|TEXTAREA|SELECT|SCRIPT|STYLE)$/i.test(parent.tagName)) continue;
              const t = (node.nodeValue || '').trim();
              if (t) parts.push(t);
              if (parts.join(' ').length > 80) break;
            }
            return normalize(parts.join(' ')).slice(0, 64);
          }
          return normalize(el.textContent || '').slice(0, 64);
        };
        const snippet = cloneText(approvalEl);
        cardSummary = snippet ? `等待审批：${snippet}` : '存在待处理的原生审批卡片，请展开原页确认';
      }
    }

    const lastAgent = agentBubbles.length ? agentBubbles[agentBubbles.length - 1] : null;
    let latestText = '';
    let mediaCount = 0;
    const mediaKinds = [];

    if (lastAgent) {
      latestText = normalize(lastAgent.innerText || lastAgent.textContent || '').slice(0, 12000);
      const imgs = [...lastAgent.querySelectorAll('[data-testid="hatch-chat-attachment-presentation-image"] img, img')]
        .filter(el => visible(el) && !el.closest('[data-testid*="avatar" i]'));
      const vids = [...lastAgent.querySelectorAll('[data-testid="hatch-chat-attachment-presentation-video"] video, video')]
        .filter(visible);
      const uniqueImgs = imgs.filter(el => !(el.closest && el.closest('[data-testid="hatch-chat-attachment-presentation-video"]')));
      if (uniqueImgs.length > 0) mediaKinds.push('image');
      if (vids.length > 0) mediaKinds.push('video');
      mediaCount = uniqueImgs.length + vids.length;

      if (!interactiveCard) {
        const connectorBtnRx = /^(?:connect|authorize|sign\s*in|link\s*account|连接|授权|去授权|绑定|登录连接器)/i;
        const hasConnectorBtn = [...lastAgent.querySelectorAll('button,[role="button"]')]
          .some(btn => {
            if (!visible(btn)) return false;
            const label = normalize(btn.innerText || btn.textContent || btn.getAttribute?.('aria-label') || '');
            return connectorBtnRx.test(label);
          });
        if (hasConnectorBtn) {
          interactiveCard = 'connector';
          cardSummary = '包含原生连接器授权卡片，请展开原页操作';
        }
      }
    }

    return JSON.stringify({
      ready: true,
      generating,
      agentCount: agentBubbles.length,
      userCount: userBubbles.length,
      latestText,
      mediaCount,
      mediaKinds,
      interactiveCard,
      cardSummary,
    });
  } catch {
    return empty();
  }
})()