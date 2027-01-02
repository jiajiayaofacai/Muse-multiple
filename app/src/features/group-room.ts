import type {
  CollaborationGroup,
  GroupHistoryExportImageDto,
  GroupHistoryMessageDto,
  GroupRoomAttachmentInput,
  GroupRoomInteractiveCard,
  GroupRoomObserveResult,
  GroupRoomSendResult,
} from '../../contracts/feature-expansion';
import type { AccountDto, RuntimeDto, TabDto, WorkspaceSnapshot } from '../../contracts/workspace';
import type { NativeBridge } from '../bridge/native';
import { safeError } from '../bridge/native';
import { escapeHtml as esc, icon } from '../ui/markup';
import { preprocessImageForUpload } from './media-preprocess';
import { accountAvatar } from './pages';
import { accountAvatarDataUrl, accountLabel, displayAccountIdentifier, formatQuotaDisplay } from './workspace-state';

export interface MentionCandidate {
  key: string;
  accountId: string | null;
  label: string;
  sublabel: string;
  isAll: boolean;
}

export interface ParsedGroupMentions {
  mentionAll: boolean;
  mentionedIds: string[];
  cleanedPrompt: string;
}

export interface MentionQuery {
  start: number;
  end: number;
  query: string;
}

export interface GroupRoomNoticeEvent {
  groupId: string;
  groupName: string;
  kind: 'reply' | 'card';
  accountId: string;
  cardKind?: GroupRoomInteractiveCard | null;
  hasPopup?: boolean;
  dedupeKey: string;
}

export interface WeChatMessage {
  id: string;
  kind: 'user' | 'member' | 'notice';
  createdAt: number;
  text: string;
  accountId?: string;
  tabId?: string;
  authorName?: string;
  status?: 'streaming' | 'done' | 'skipped' | 'error' | 'timeout';
  baselineAgentCount?: number;
  baselineText?: string;
  mediaCount?: number;
  mediaKinds?: Array<'image' | 'video'>;
  mediaPreviews?: string[];
  interactiveCard?: GroupRoomInteractiveCard | null;
  cardSummary?: string;
  hasPopup?: boolean;
  stableTicks?: number;
  lastObservedText?: string;
  lastProgressAt?: number;
}

interface PendingDispatch {
  accountId: string;
  tabId: string;
  authorName: string;
  baselineAgentCount: number;
  baselineText: string;
  startedAt: number;
}

const MAX_GROUP_IMAGES = 4;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALL_ALIASES = new Set(['all', '全体', '所有人', '全员', 'everyone']);
const HISTORY_LIMIT = 2_000;
const MAX_BG_OPEN_TABS = 6;
const RELAY_MAX_MESSAGES = 6;
const RELAY_MAX_PER_MSG = 600;
const RELAY_MAX_TOTAL = 3600;

export function memberDisplayParts(account: AccountDto, runtime?: RuntimeDto): {
  name: string;
  identifier: string;
  primary: string;
  secondary: string;
  sublabel: string;
} {
  const identifier = displayAccountIdentifier(account);
  const explicitName = account.name.trim();
  const runtimeName = runtime?.museProfile?.displayName?.trim() || '';
  const name = explicitName && explicitName !== identifier
    ? explicitName
    : runtimeName && runtimeName !== identifier
      ? runtimeName
      : '';
  const primary = name || identifier || '未填写账号';
  const secondary = name && identifier ? identifier : '';
  const sublabel = [secondary, account.hibernated ? '已休眠' : ''].filter(Boolean).join(' · ');
  return { name, identifier, primary, secondary, sublabel };
}

function memberTokens(account: AccountDto, runtime?: RuntimeDto): string[] {
  const parts = memberDisplayParts(account, runtime);
  const tokens = [parts.name, parts.identifier, account.name.trim(), accountLabel(account).trim()];
  if (account.accountIdentifier?.trim()) tokens.push(account.accountIdentifier.trim());
  return [...new Set(tokens.filter(Boolean))];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function detectMentionQuery(text: string, cursor: number): MentionQuery | null {
  const pos = Math.max(0, Math.min(cursor, text.length));
  const before = text.slice(0, pos);
  const match = before.match(/(?:^|[\s,，。；;、])@([^\s@]{0,32})$/u);
  if (!match) return null;
  const query = match[1] ?? '';
  const start = pos - query.length - 1;
  return start >= 0 ? { start, end: pos, query } : null;
}

export function insertMention(text: string, query: MentionQuery, label: string): { text: string; cursor: number } {
  const token = `@${label} `;
  const next = `${text.slice(0, query.start)}${token}${text.slice(query.end)}`;
  return { text: next, cursor: query.start + token.length };
}

export function parseGroupMentions(
  rawText: string,
  members: readonly AccountDto[],
  stripPrefix = false,
  runtimes: readonly RuntimeDto[] = [],
): ParsedGroupMentions {
  const runtimeOf = (id: string) => runtimes.find(rt => rt.accountId === id);
  const mentionAll = /(?:^|[\s,，；;、])@(?:all|全体|所有人|全员|everyone)(?=$|[\s,，。；;、:：])/iu.test(rawText);
  const mentionedIds: string[] = [];
  if (!mentionAll) {
    for (const member of members) {
      const tokens = memberTokens(member, runtimeOf(member.id)).sort((a, b) => b.length - a.length);
      const matched = tokens.some(tok => {
        const re = new RegExp(`(?:^|[\\s,，；;、])@${escapeRegExp(tok)}(?=$|[\\s,，。；;、:：])`, 'iu');
        return re.test(rawText);
      });
      if (matched) mentionedIds.push(member.id);
    }
  }
  let cleaned = rawText.trim();
  if (stripPrefix && (mentionAll || mentionedIds.length)) {
    const stripTokens = [
      ...ALL_ALIASES,
      ...members.filter(m => mentionedIds.includes(m.id)).flatMap(m => memberTokens(m, runtimeOf(m.id))),
    ].sort((a, b) => b.length - a.length);
    for (const tok of stripTokens) {
      cleaned = cleaned.replace(new RegExp(`(^|[\\s,，；;、])@${escapeRegExp(tok)}(?=$|[\\s,，。；;、:：])\\s*`, 'giu'), '$1');
    }
    cleaned = cleaned.replace(/\s{2,}/g, ' ').trim();
  }
  return { mentionAll, mentionedIds, cleanedPrompt: cleaned || rawText.trim() };
}

/** Build shared group context visible to every member (uniform labels so @全体 sends one shared prompt). */
export function buildGroupRelayPrompt(
  rawPrompt: string,
  groupName: string,
  timeline: readonly WeChatMessage[],
  members: readonly AccountDto[],
  sharedContext = '',
): string {
  const trimmedPrompt = rawPrompt.trim();
  const ctxLines: string[] = [];
  const shared = sharedContext.trim();
  if (shared) ctxLines.push(`群背景：${shared.slice(0, 800)}`);
  const recent = timeline
    .filter(msg => (msg.kind === 'user' || (msg.kind === 'member' && msg.status === 'done')) && msg.text.trim())
    .slice(-RELAY_MAX_MESSAGES);
  const historyLines: string[] = [];
  let used = 0;
  for (const msg of recent) {
    const speaker = msg.kind === 'user'
      ? '用户'
      : (() => {
          const acc = members.find(m => m.id === msg.accountId);
          return msg.authorName || (acc ? memberDisplayParts(acc).primary : '成员');
        })();
    const body = msg.text.trim().slice(0, RELAY_MAX_PER_MSG);
    const line = `${speaker}：${body}`;
    if (used + line.length > RELAY_MAX_TOTAL) break;
    historyLines.push(line);
    used += line.length;
  }
  if (!ctxLines.length && !historyLines.length) return trimmedPrompt;
  const parts = [`[群聊「${groupName}」最近上下文]`, ...ctxLines, ...historyLines];
  parts.push(`---\n当前群聊消息：\n${trimmedPrompt}`);
  return parts.join('\n');
}

export const PENDING_DISPATCH_TIMEOUT_MS = 90_000;
export const STREAMING_STALL_TIMEOUT_MS = 180_000;

export function buildModeratorSummaryPrompt(
  groupName: string,
  userQuestion: string,
  replies: ReadonlyArray<{ authorName: string; text: string }>,
): string {
  const lines = replies
    .filter(r => r.text.trim())
    .map((r, idx) => `${idx + 1}. ${r.authorName}：${r.text.trim().slice(0, 800)}`);
  return [
    `请作为群聊「${groupName}」的主持人，汇总本轮成员讨论并给出清晰结论。`,
    userQuestion.trim() ? `原问题：${userQuestion.trim().slice(0, 800)}` : '',
    lines.length ? `成员观点：\n${lines.join('\n')}` : '',
    '请提炼共识、分歧点与推荐行动项。',
  ].filter(Boolean).join('\n\n');
}

export function isStalledMessage(
  msg: { status?: string; createdAt: number; lastProgressAt?: number },
  nowMs: number,
  pendingTimeoutMs = PENDING_DISPATCH_TIMEOUT_MS,
  streamTimeoutMs = STREAMING_STALL_TIMEOUT_MS,
): boolean {
  const anchor = typeof msg.lastProgressAt === 'number' && Number.isFinite(msg.lastProgressAt)
    ? msg.lastProgressAt
    : msg.createdAt;
  const elapsed = Math.max(0, nowMs - anchor);
  if (msg.status === 'streaming') return elapsed >= streamTimeoutMs;
  if (!msg.status) return elapsed >= pendingTimeoutMs;
  return false;
}

function storageKey(groupId: string): string {
  return `muse-multiple:group-chat:${groupId}`;
}

function loadMessages(groupId: string): WeChatMessage[] {
  try {
    const raw = localStorage.getItem(storageKey(groupId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is WeChatMessage => Boolean(item && typeof item.id === 'string' && typeof item.kind === 'string' && typeof item.text === 'string'))
      .slice(-HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function saveMessages(groupId: string, messages: WeChatMessage[]): void {
  try {
    const trimmed = messages.slice(-HISTORY_LIMIT).map(msg => ({
      ...msg,
      text: msg.text.slice(0, 12_000),
      // Keep localStorage lean: transient preview thumbnails live in memory only.
      mediaPreviews: undefined,
      lastObservedText: undefined,
      stableTicks: undefined,
    }));
    localStorage.setItem(storageKey(groupId), JSON.stringify(trimmed));
  } catch {
    /* Ignore storage quota or privacy-mode errors. */
  }
}

function cardLabel(card: GroupRoomInteractiveCard | null | undefined, hasPopup?: boolean): string {
  if (hasPopup) return '连接器授权窗口已打开';
  if (card === 'security') return '需要填写原生安全卡片';
  if (card === 'approval') return '待处理原生审批卡片';
  if (card === 'connector') return '包含原生连接器授权';
  return '';
}

function formatMessageText(text: string, highlight = ''): string {
  let html = esc(text).replace(/(^|[\s,，；;、])(@[^\s@<]{1,32})/gu, '$1<span class="wechat-mention">$2</span>');
  const needle = highlight.trim();
  if (needle) {
    const escapedNeedle = escapeRegExp(esc(needle));
    html = html.replace(new RegExp(escapedNeedle, 'giu'), match => `<mark class="wechat-highlight">${match}</mark>`);
  }
  return html;
}

export function filterGroupMessages(
  list: readonly WeChatMessage[],
  query: string,
  memberFilter = '',
): WeChatMessage[] {
  const q = query.trim().toLowerCase();
  return list.filter(msg => {
    if (memberFilter === '__user__' && msg.kind !== 'user') return false;
    if (memberFilter && memberFilter !== '__user__' && msg.accountId !== memberFilter) return false;
    if (!q) return true;
    const hay = `${msg.text}\n${msg.authorName ?? ''}\n${msg.cardSummary ?? ''}`.toLowerCase();
    return hay.includes(q);
  });
}

export function formatGroupHistoryMarkdown(
  groupName: string,
  list: readonly WeChatMessage[],
  accounts: readonly AccountDto[] = [],
): string {
  const lines: string[] = [
    `# 群聊记录：${groupName}`,
    '',
    `> 导出时间：${new Date().toISOString()} · 消息数：${list.length}（不含 Cookie、令牌、密码或本机路径）`,
    '',
  ];
  for (const msg of list) {
    const ts = msg.createdAt ? new Date(msg.createdAt).toLocaleString('zh-CN', { hour12: false }) : '';
    if (msg.kind === 'notice') {
      lines.push(`*${ts ? `[${ts}] ` : ''}${msg.text}*`, '');
      continue;
    }
    const acc = msg.accountId ? accounts.find(a => a.id === msg.accountId) : undefined;
    const speaker = msg.kind === 'user'
      ? '我'
      : msg.authorName || (acc ? memberDisplayParts(acc).primary : '已移除成员');
    const extras: string[] = [];
    if (msg.mediaCount) extras.push(`附件 ×${msg.mediaCount}`);
    if (msg.interactiveCard) extras.push(`原生卡片:${msg.interactiveCard}`);
    const header = `### ${speaker}${ts ? ` (${ts})` : ''}${extras.length ? ` · ${extras.join(' · ')}` : ''}`;
    lines.push(header, '', msg.text || '（无正文）', '');
  }
  return lines.join('\n');
}

export function buildGroupHistoryBundleExport(
  groupName: string,
  list: readonly WeChatMessage[],
  accounts: readonly AccountDto[] = [],
): { markdown: string; images: GroupHistoryExportImageDto[] } {
  const images: GroupHistoryExportImageDto[] = [];
  const lines: string[] = [
    `# 群聊记录：${groupName}`,
    '',
    `> 导出时间：${new Date().toISOString()} · 消息数：${list.length}（不含 Cookie、令牌、密码或本机路径）`,
    '',
  ];
  for (const msg of list) {
    const ts = msg.createdAt ? new Date(msg.createdAt).toLocaleString('zh-CN', { hour12: false }) : '';
    if (msg.kind === 'notice') {
      lines.push(`*${ts ? `[${ts}] ` : ''}${msg.text}*`, '');
      continue;
    }
    const acc = msg.accountId ? accounts.find(a => a.id === msg.accountId) : undefined;
    const speaker = msg.kind === 'user'
      ? '我'
      : msg.authorName || (acc ? memberDisplayParts(acc).primary : '已移除成员');
    const extras: string[] = [];
    if (msg.mediaCount) extras.push(`附件 ×${msg.mediaCount}`);
    if (msg.interactiveCard) extras.push(`原生卡片:${msg.interactiveCard}`);
    const header = `### ${speaker}${ts ? ` (${ts})` : ''}${extras.length ? ` · ${extras.join(' · ')}` : ''}`;
    lines.push(header, '', msg.text || '（无正文）', '');
    for (const preview of msg.mediaPreviews ?? []) {
      if (images.length >= 64) {
        lines.push('（超出单次导出 64 张图片上限，其余图片未写入）', '');
        break;
      }
      if (!preview.startsWith('data:image/')) continue;
      const slot = `[[MUSE_EXPORT_IMG_${images.length + 1}]]`;
      images.push({ slot, dataUrl: preview });
      lines.push(slot, '');
    }
  }
  return { markdown: lines.join('\n'), images };
}

function toHistoryDto(msg: WeChatMessage): GroupHistoryMessageDto {
  return {
    id: msg.id,
    kind: msg.kind,
    createdAt: msg.createdAt || 0,
    text: msg.text.slice(0, 12_000),
    accountId: msg.accountId ?? null,
    tabId: msg.tabId ?? null,
    authorName: msg.authorName ?? null,
    status: msg.status ?? null,
    mediaCount: msg.mediaCount ?? null,
    mediaKinds: msg.mediaKinds ?? [],
    interactiveCard: msg.interactiveCard ?? null,
    cardSummary: msg.cardSummary ?? null,
    hasPopup: Boolean(msg.hasPopup),
  };
}

function fromHistoryDto(dto: GroupHistoryMessageDto): WeChatMessage {
  return {
    id: dto.id,
    kind: dto.kind,
    createdAt: dto.createdAt,
    text: dto.text,
    accountId: dto.accountId ?? undefined,
    tabId: dto.tabId ?? undefined,
    authorName: dto.authorName ?? undefined,
    status: dto.status ?? undefined,
    mediaCount: dto.mediaCount ?? undefined,
    mediaKinds: dto.mediaKinds?.length ? dto.mediaKinds : undefined,
    interactiveCard: dto.interactiveCard ?? null,
    cardSummary: dto.cardSummary ?? undefined,
    hasPopup: dto.hasPopup || undefined,
  };
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

function makeId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export interface GroupRoomCallbacks {
  onLayoutChanged(): void;
  onEditGroup(group: CollaborationGroup): void;
  onOpenAdvancedGroups(): void;
  onOpenGroupTab(groupId: string, accountId: string, url: string): Promise<boolean | void>;
  onResetGroupTab(groupId: string, accountId: string, url: string): Promise<void>;
  onReloadTab(accountId: string, tabId: string): Promise<void>;
  onClosePopup(accountId: string, tabId: string): Promise<boolean | void>;
  onUnhibernate(accountId: string): Promise<void>;
  onUpdateGroup(group: CollaborationGroup): Promise<void>;
  onCheckSession?(accountId: string, tabId: string): Promise<boolean | void>;
  onNotice?(event: GroupRoomNoticeEvent): void;
}

export function computeAnchoredScrollTop(
  prevScrollTop: number,
  prevScrollHeight: number,
  nextScrollHeight: number,
  wasNearBottom: boolean,
  _clientHeight: number,
): number {
  if (wasNearBottom) return nextScrollHeight;
  const delta = nextScrollHeight - prevScrollHeight;
  return Math.max(0, prevScrollTop + delta);
}

export function createGroupRoomPage(host: HTMLElement, bridge: NativeBridge, callbacks: GroupRoomCallbacks) {
  const element = document.createElement('section');
  element.className = 'group-room-page';
  let group: CollaborationGroup | null = null;
  let snapshot: WorkspaceSnapshot | null = null;
  let ready = false;
  let drawerAccountId: string | null = null;
  let draftText = '';
  let draftAttachments: GroupRoomAttachmentInput[] = [];
  let lightbox: { src: string; accountId?: string } | null = null;
  let sending = false;
  let dispatchNotice = '';
  let lastExportFolder: string | null = null;
  let mentionQuery: MentionQuery | null = null;
  let mentionActiveIdx = 0;
  let messages: WeChatMessage[] = [];
  let searchQuery = '';
  let memberFilter = '';
  let historyLoadSeq = 0;
  let persistTimer: number | null = null;
  const pendingDispatches = new Map<string, PendingDispatch>();
  const openedAttempts = new Set<string>();
  const probedSessions = new Set<string>();
  let openingTabs = false;
  let probingSessions = false;
  let pollTimer: number | null = null;
  let polling = false;
  let active = false;
  const activeCardKeys = new Map<string, string>();
  const dismissedCardKeys = new Set<string>();
  let sendMode: 'parallel' | 'relay' = 'parallel';
  let relayState: {
    queue: string[];
    index: number;
    rawPrompt: string;
    attachments: GroupRoomAttachmentInput[];
    pausedOnCard: { accountId: string; cardSummary: string } | null;
  } | null = null;
  let isNearBottom = true;
  let hasUnseenBelow = false;

  function updateJumpPill(): void {
    const pill = element.querySelector<HTMLButtonElement>('.wechat-jump-bottom');
    if (pill) pill.hidden = !hasUnseenBelow || isNearBottom;
  }

  function latestRoundCompletedReplies(): Array<{ accountId: string; authorName: string; text: string }> {
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].kind === 'user') { lastUserIdx = i; break; }
    }
    const slice = lastUserIdx >= 0 ? messages.slice(lastUserIdx + 1) : messages;
    return slice
      .filter(m => m.kind === 'member' && m.status === 'done' && m.accountId && m.text.trim())
      .map(m => ({ accountId: m.accountId!, authorName: m.authorName || '成员', text: m.text }));
  }

  function latestUserQuestion(): string {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].kind === 'user' && messages[i].text.trim()) return messages[i].text;
    }
    return '';
  }

  async function dispatchSingleTarget(
    account: AccountDto,
    tabId: string,
    promptText: string,
    attachments: GroupRoomAttachmentInput[],
  ): Promise<boolean> {
    if (!group || !snapshot) return false;
    let base: GroupRoomObserveResult | undefined;
    if (typeof bridge.observeGroupRoom === 'function') {
      try {
        const obs = await bridge.observeGroupRoom(group.id, [{ accountId: account.id, tabId }]);
        base = obs[0];
      } catch { /* Proceed with empty baseline. */ }
    }
    const res = await bridge.sendGroupRoomMessage(
      group.id,
      [{ accountId: account.id, tabId }],
      promptText,
      attachments.length ? attachments : undefined,
    );
    const outcome = res[0];
    const authorName = memberDisplayParts(account, snapshot.runtimes.find(rt => rt.accountId === account.id)).primary;
    if (outcome?.status === 'dispatched') {
      pendingDispatches.set(account.id, {
        accountId: account.id,
        tabId,
        authorName,
        baselineAgentCount: base?.agentCount ?? 0,
        baselineText: base?.latestText ?? '',
        startedAt: Date.now(),
      });
      renderDispatchBar();
      schedulePoll(900);
      return true;
    }
    messages.push({
      id: makeId(),
      kind: 'member',
      createdAt: Date.now(),
      accountId: account.id,
      tabId,
      authorName,
      status: outcome?.status === 'busy_or_modal' || outcome?.status === 'draft_exists' ? 'skipped' : 'error',
      text: outcome?.message || '未确认发送结果，未自动重试。',
    });
    persistHistory(group.id, messages);
    renderTimeline();
    return false;
  }

  async function advanceRelay(): Promise<void> {
    if (!relayState || relayState.pausedOnCard || !group || !snapshot) return;
    relayState.index += 1;
    while (relayState && relayState.index < relayState.queue.length) {
      const nextAccId = relayState.queue[relayState.index];
      const member = groupMembers().find(m => m.id === nextAccId);
      const tab = member && !member.hibernated ? findGroupTab(group.id, nextAccId) : null;
      if (!member || member.hibernated || !tab) {
        relayState.index += 1;
        continue;
      }
      const prompt = relayState.rawPrompt
        ? buildGroupRelayPrompt(relayState.rawPrompt, group.name, messages, groupMembers(), group.sharedContext)
        : '';
      renderDispatchBar();
      const ok = await dispatchSingleTarget(member, tab.id, prompt, relayState.attachments);
      if (ok) return;
      relayState.index += 1;
    }
    relayState = null;
    dispatchNotice = '顺序接力已完成。';
    renderDispatchBar();
  }

  function checkStalledTimeouts(now = Date.now()): boolean {
    let changed = false;
    for (const [accId, pending] of [...pendingDispatches.entries()]) {
      if (isStalledMessage({ createdAt: pending.startedAt, lastProgressAt: pending.startedAt }, now)) {
        pendingDispatches.delete(accId);
        messages.push({
          id: makeId(),
          kind: 'member',
          createdAt: now,
          accountId: accId,
          tabId: pending.tabId,
          authorName: pending.authorName,
          status: 'timeout',
          text: '等待回复超时，已自动解除等待态；可展开原页查看或手动重试（未自动重发）。',
        });
        changed = true;
      }
    }
    for (const msg of messages) {
      if (msg.status === 'streaming' && isStalledMessage(msg, now)) {
        msg.status = 'timeout';
        changed = true;
      }
    }
    return changed;
  }

  function groupMembers(): AccountDto[] {
    if (!group || !snapshot) return [];
    return group.members
      .map(m => snapshot!.accounts.find(a => a.id === m.accountId))
      .filter((a): a is AccountDto => Boolean(a));
  }

  function findGroupTab(groupId: string, accountId: string): TabDto | undefined {
    return snapshot?.tabs.find(tab => tab.accountId === accountId && tab.purpose === 'group' && tab.groupId === groupId);
  }

  function findPopupForTab(tabId: string | undefined): TabDto | undefined {
    if (!tabId || !snapshot) return undefined;
    let current = tabId;
    let latest: TabDto | undefined;
    const visited = new Set<string>([current]);
    for (let depth = 0; depth < 8; depth += 1) {
      const next = [...snapshot.tabs].reverse().find(tab => tab.openerTabId === current && !visited.has(tab.id));
      if (!next) break;
      visited.add(next.id);
      current = next.id;
      latest = next;
    }
    return latest;
  }

  function hasPendingReplies(): boolean {
    return pendingDispatches.size > 0 || messages.some(m => m.kind === 'member' && m.status === 'streaming');
  }

  function schedulePoll(delayMs?: number): void {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (!active || !ready || !group || !element.isConnected || typeof bridge.observeGroupRoom !== 'function') return;
    const wait = delayMs ?? (hasPendingReplies() ? 800 : 2500);
    pollTimer = window.setTimeout(() => {
      pollTimer = null;
      void pollOnce();
    }, wait);
  }

  function stopPoll(): void {
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function ensureSessionProbes(): void {
    if (probingSessions || openingTabs || !ready || !group || !snapshot || !active || !callbacks.onCheckSession) return;
    probingSessions = true;
    void (async () => {
      try {
        while (ready && group && snapshot && active) {
          const currentGroup = group;
          const currentSnapshot = snapshot;
          const candidate = groupMembers().find(member => {
            if (member.hibernated) return false;
            const rt = currentSnapshot.runtimes.find(r => r.accountId === member.id);
            if (!rt || rt.sessionStatus !== 'unknown') return false;
            const tab = currentSnapshot.tabs.find(
              t => t.accountId === member.id && t.purpose === 'group' && t.groupId === currentGroup.id,
            );
            return Boolean(tab && tab.loadState === 'ready' && tab.displayUrl === 'https://muse.ai' && !probedSessions.has(tab.id));
          });
          if (!candidate) break;
          const tab = currentSnapshot.tabs.find(
            t => t.accountId === candidate.id && t.purpose === 'group' && t.groupId === currentGroup.id,
          );
          if (!tab) break;
          probedSessions.add(tab.id);
          try {
            const ok = await callbacks.onCheckSession!(candidate.id, tab.id);
            if (ok === false) {
              probedSessions.delete(tab.id);
              break;
            }
          } catch {
            probedSessions.delete(tab.id);
            break;
          }
        }
      } finally {
        probingSessions = false;
      }
    })();
  }

  function ensureOpenGroupTabs(prioritizeAccountId?: string): void {
    if (openingTabs || !ready || !group || !snapshot) return;
    openingTabs = true;
    void (async () => {
      try {
        while (ready && group && snapshot && active) {
          const currentGroup = group;
          const currentSnapshot = snapshot;
          const members = groupMembers();
          const ordered = prioritizeAccountId
            ? [
                ...members.filter(m => m.id === prioritizeAccountId),
                ...members.filter(m => m.id !== prioritizeAccountId),
              ]
            : members;
          prioritizeAccountId = undefined;
          const next = ordered.slice(0, MAX_BG_OPEN_TABS).find(member =>
            !member.hibernated
            && !currentSnapshot.tabs.some(tab => tab.accountId === member.id && tab.purpose === 'group' && tab.groupId === currentGroup.id)
            && !openedAttempts.has(`${currentGroup.id}:${member.id}`),
          );
          if (!next) break;
          const attemptKey = `${currentGroup.id}:${next.id}`;
          openedAttempts.add(attemptKey);
          const savedPath = currentGroup.memberThreads?.[next.id];
          const url = savedPath ? `https://muse.ai${savedPath}` : 'https://muse.ai/thread/new';
          try {
            const ok = await callbacks.onOpenGroupTab(currentGroup.id, next.id, url);
            if (ok === false) {
              openedAttempts.delete(attemptKey);
              break;
            }
          } catch {
            openedAttempts.delete(attemptKey);
            break;
          }
        }
      } finally {
        openingTabs = false;
        ensureSessionProbes();
      }
    })();
  }

  function mentionCandidates(queryText: string): MentionCandidate[] {
    const members = groupMembers();
    const runtimes = snapshot?.runtimes ?? [];
    const entries: Array<{ item: MentionCandidate; searchText: string }> = [
      {
        item: { key: '__all__', accountId: null, label: '全体', sublabel: '并发通知所有未休眠成员', isAll: true },
        searchText: '全体 并发通知所有未休眠成员 all everyone',
      },
      ...members.map(m => {
        const rt = runtimes.find(r => r.accountId === m.id);
        const parts = memberDisplayParts(m, rt);
        return {
          item: {
            key: m.id,
            accountId: m.id,
            label: parts.primary,
            sublabel: parts.sublabel,
            isAll: false,
          },
          searchText: [parts.primary, parts.sublabel, parts.identifier].filter(Boolean).join(' '),
        };
      }),
    ];
    const q = queryText.trim().toLocaleLowerCase();
    if (!q) return entries.map(entry => entry.item);
    return entries
      .filter(entry => entry.searchText.toLocaleLowerCase().includes(q))
      .map(entry => entry.item);
  }

  function openDrawer(accountId: string): void {
    drawerAccountId = accountId;
    renderAll();
    ensureOpenGroupTabs(accountId);
    callbacks.onLayoutChanged();
  }

  function closeDrawer(): void {
    if (drawerAccountId) {
      const cardKey = activeCardKeys.get(drawerAccountId);
      if (cardKey) dismissedCardKeys.add(cardKey);
    }
    drawerAccountId = null;
    renderAll();
    callbacks.onLayoutChanged();
  }

  function renderDispatchBar(): void {
    const bar = element.querySelector<HTMLElement>('.group-dispatch-bar');
    if (!bar) return;
    const pendingNames = [...pendingDispatches.values()].map(item => item.authorName);
    const parts: string[] = [];
    if (relayState?.pausedOnCard) {
      const cardAccId = relayState.pausedOnCard.accountId;
      parts.push(`<span class="group-dispatch-chip">接力已暂停：${esc(relayState.pausedOnCard.cardSummary)}</span>`);
      parts.push(`<button type="button" class="secondary group-compact-btn" data-room-action="relay-open-drawer" data-id="${esc(cardAccId)}">展开原页处理</button>`);
      parts.push(`<button type="button" class="secondary group-compact-btn" data-room-action="relay-resume">继续接力</button>`);
      parts.push(`<button type="button" class="secondary group-compact-btn" data-room-action="relay-skip">跳过当前继续</button>`);
      parts.push(`<button type="button" class="text-button" data-room-action="relay-abort">中止接力</button>`);
    } else if (relayState) {
      parts.push(`<span class="group-dispatch-chip">接力中 ${Math.min(relayState.index + 1, relayState.queue.length)}/${relayState.queue.length}</span>`);
      parts.push(`<button type="button" class="text-button" data-room-action="relay-abort">中止接力</button>`);
    }
    if (pendingNames.length) {
      parts.push(`<span class="group-dispatch-chip">${esc(pendingNames.join('、'))} 正在思考…</span>`);
    }
    if (dispatchNotice) {
      parts.push(`<span class="group-dispatch-note">${esc(dispatchNotice)}</span>`);
    }
    if (lastExportFolder && typeof bridge.openGroupHistoryExport === 'function') {
      parts.push(`<button type="button" class="text-button group-open-export-btn" data-room-action="open-export">打开位置</button>`);
    }
    bar.innerHTML = parts.join('');
    bar.hidden = parts.length === 0;
  }

  function applyObserveResults(results: GroupRoomObserveResult[]): void {
    if (!group || !results.length) return;
    let changed = false;
    let dispatchBarChanged = false;
    let drawerChanged = false;
    const members = groupMembers();
    for (const obs of results) {
      const member = members.find(m => m.id === obs.accountId);
      if (!member) continue;
      const runtime = snapshot?.runtimes.find(rt => rt.accountId === obs.accountId);
      const authorName = memberDisplayParts(member, runtime).primary;
      const hasCard = Boolean(obs.interactiveCard || obs.hasPopup);
      const cardKey = hasCard ? `${obs.accountId}:${obs.interactiveCard ?? ''}:${obs.hasPopup ? 1 : 0}:${obs.cardSummary}` : '';

      if (hasCard) {
        const prevKey = activeCardKeys.get(obs.accountId);
        activeCardKeys.set(obs.accountId, cardKey);
        if (prevKey !== cardKey) {
          changed = true;
          callbacks.onNotice?.({
            groupId: group.id,
            groupName: group.name,
            kind: 'card',
            accountId: obs.accountId,
            cardKind: obs.interactiveCard,
            hasPopup: obs.hasPopup,
            dedupeKey: cardKey,
          });
        }
      } else if (activeCardKeys.has(obs.accountId)) {
        const old = activeCardKeys.get(obs.accountId)!;
        activeCardKeys.delete(obs.accountId);
        dismissedCardKeys.delete(old);
        changed = true;
      }

      // Check if a pending dispatch (no placeholder bubble yet) now has real output or a card.
      const pendingWait = pendingDispatches.get(obs.accountId);
      if (pendingWait) {
        const hasNewReply = obs.agentCount > pendingWait.baselineAgentCount
          || (Boolean(obs.latestText) && obs.latestText !== pendingWait.baselineText)
          || obs.mediaCount > 0;
        if (hasNewReply || hasCard) {
          pendingDispatches.delete(obs.accountId);
          dispatchBarChanged = true;
          messages.push({
            id: makeId(),
            kind: 'member',
            createdAt: Date.now(),
            accountId: obs.accountId,
            tabId: obs.tabId,
            authorName,
            status: hasCard || !obs.generating ? (hasCard ? 'done' : 'streaming') : 'streaming',
            text: hasNewReply ? obs.latestText : '',
            baselineAgentCount: pendingWait.baselineAgentCount,
            baselineText: pendingWait.baselineText,
            mediaCount: obs.mediaCount,
            mediaKinds: obs.mediaKinds,
            mediaPreviews: obs.mediaPreviews?.slice(0, MAX_GROUP_IMAGES),
            interactiveCard: hasCard ? obs.interactiveCard : null,
            cardSummary: hasCard ? obs.cardSummary : '',
            hasPopup: hasCard ? obs.hasPopup : false,
            stableTicks: 0,
            lastObservedText: obs.latestText,
          });
          changed = true;
        }
      } else {
        const streamingMsg = [...messages].reverse().find(
          m => m.kind === 'member' && m.accountId === obs.accountId && m.status === 'streaming',
        );
        if (streamingMsg) {
          if (streamingMsg.text !== obs.latestText) {
            streamingMsg.text = obs.latestText;
            streamingMsg.lastProgressAt = Date.now();
            changed = true;
          }
          if (streamingMsg.mediaCount !== obs.mediaCount || JSON.stringify(streamingMsg.mediaKinds ?? []) !== JSON.stringify(obs.mediaKinds)) {
            streamingMsg.mediaCount = obs.mediaCount;
            streamingMsg.mediaKinds = obs.mediaKinds;
            streamingMsg.lastProgressAt = Date.now();
            changed = true;
          }
          if (obs.mediaPreviews?.length) {
            const nextKey = obs.mediaPreviews.join('|');
            if ((streamingMsg.mediaPreviews ?? []).join('|') !== nextKey) {
              streamingMsg.mediaPreviews = obs.mediaPreviews.slice(0, MAX_GROUP_IMAGES);
              changed = true;
            }
          }
          if (obs.generating) {
            streamingMsg.stableTicks = 0;
          } else {
            if (streamingMsg.lastObservedText === obs.latestText) {
              streamingMsg.stableTicks = (streamingMsg.stableTicks ?? 0) + 1;
            } else {
              streamingMsg.stableTicks = 0;
            }
            if ((streamingMsg.stableTicks ?? 0) >= 2 || hasCard) {
              streamingMsg.status = 'done';
              changed = true;
              if (relayState && relayState.queue[relayState.index] === obs.accountId) {
                if (hasCard) {
                  relayState.pausedOnCard = { accountId: obs.accountId, cardSummary: obs.cardSummary || '存在待处理原生卡片' };
                  dispatchBarChanged = true;
                } else if (!relayState.pausedOnCard) {
                  void advanceRelay();
                }
              }
              if (obs.latestText || obs.mediaCount > 0) {
                callbacks.onNotice?.({
                  groupId: group.id,
                  groupName: group.name,
                  kind: 'reply',
                  accountId: obs.accountId,
                  dedupeKey: `${group.id}:reply:${streamingMsg.id}`,
                });
              }
            }
          }
          streamingMsg.lastObservedText = obs.latestText;
          if (hasCard) {
            if (
              streamingMsg.interactiveCard !== obs.interactiveCard
              || streamingMsg.cardSummary !== obs.cardSummary
              || Boolean(streamingMsg.hasPopup) !== obs.hasPopup
            ) {
              streamingMsg.interactiveCard = obs.interactiveCard;
              streamingMsg.cardSummary = obs.cardSummary;
              streamingMsg.hasPopup = obs.hasPopup;
              changed = true;
            }
          } else if (streamingMsg.interactiveCard || streamingMsg.hasPopup) {
            streamingMsg.interactiveCard = null;
            streamingMsg.cardSummary = '';
            streamingMsg.hasPopup = false;
            changed = true;
          }
        } else if (hasCard) {
          const latestForMember = [...messages].reverse().find(m => m.kind === 'member' && m.accountId === obs.accountId);
          const alreadyShown = latestForMember
            && latestForMember.interactiveCard === obs.interactiveCard
            && latestForMember.cardSummary === obs.cardSummary
            && Boolean(latestForMember.hasPopup) === obs.hasPopup;
          if (!alreadyShown) {
            messages.push({
              id: makeId(),
              kind: 'member',
              createdAt: Date.now(),
              accountId: obs.accountId,
              tabId: obs.tabId,
              authorName,
              status: 'done',
              text: '',
              interactiveCard: obs.interactiveCard,
              cardSummary: obs.cardSummary,
              hasPopup: obs.hasPopup,
            });
            changed = true;
          }
        }
      }

      if (hasCard && !drawerAccountId && !dismissedCardKeys.has(cardKey)) {
        drawerAccountId = obs.accountId;
        drawerChanged = true;
      }
    }
    if (checkStalledTimeouts()) {
      changed = true;
      dispatchBarChanged = true;
    }
    if (changed) {
      persistHistory(group.id, messages);
      renderHeader();
      renderTimeline();
    }
    if (dispatchBarChanged) renderDispatchBar();
    if (drawerChanged) {
      renderHeader();
      renderDrawer();
      callbacks.onLayoutChanged();
    }
  }

  async function pollOnce(): Promise<void> {
    if (polling || !active || !ready || !group || !snapshot || typeof bridge.observeGroupRoom !== 'function') return;
    const members = groupMembers();
    const targets = members
      .filter(m => !m.hibernated)
      .map(m => {
        const tab = findGroupTab(group!.id, m.id);
        return tab && tab.loadState === 'ready' && tab.displayUrl === 'https://muse.ai'
          ? { accountId: m.id, tabId: tab.id }
          : null;
      })
      .filter((t): t is { accountId: string; tabId: string } => Boolean(t));
    if (!targets.length) {
      schedulePoll(2500);
      return;
    }
    polling = true;
    const gid = group.id;
    try {
      const results = await bridge.observeGroupRoom(gid, targets);
      if (group?.id === gid) applyObserveResults(results);
    } catch {
      /* Transient observe failures retry on next tick. */
    } finally {
      polling = false;
      schedulePoll();
    }
  }

  function renderMentionPopover(): void {
    const pop = element.querySelector<HTMLElement>('.group-mention-popover');
    if (!pop) return;
    if (!mentionQuery) {
      pop.hidden = true;
      pop.replaceChildren();
      return;
    }
    const items = mentionCandidates(mentionQuery.query);
    if (!items.length) {
      pop.hidden = true;
      pop.replaceChildren();
      return;
    }
    mentionActiveIdx = Math.max(0, Math.min(mentionActiveIdx, items.length - 1));
    pop.innerHTML = items.map((item, idx) =>
      `<button type="button" class="group-mention-item ${idx === mentionActiveIdx ? 'active' : ''}" data-mention-label="${esc(item.label)}"><strong>@${esc(item.label)}</strong>${item.sublabel ? `<small>${esc(item.sublabel)}</small>` : ''}</button>`
    ).join('');
    pop.hidden = false;
  }

  function renderHeader(): void {
    const header = element.querySelector<HTMLElement>('.group-room-header');
    if (!header || !group || !snapshot) return;
    const members = groupMembers();
    const pillsHtml = members.map(member => {
      const isDrawer = drawerAccountId === member.id;
      const tab = findGroupTab(group!.id, member.id);
      const popup = findPopupForTab(tab?.id);
      const hasCard = activeCardKeys.has(member.id) || Boolean(popup);
      const runtime = snapshot!.runtimes.find(rt => rt.accountId === member.id);
      const shortName = memberDisplayParts(member, runtime).primary;
      const stateClass = member.hibernated ? 'hibernated' : hasCard ? 'warning' : tab?.loadState === 'ready' ? 'ready' : 'checking';
      return `<button type="button" class="group-member-pill ${isDrawer ? 'visible' : ''} ${hasCard ? 'alert' : ''}" data-room-action="open-drawer" data-id="${esc(member.id)}" title="点击展开「${esc(shortName)}」原生页面"><span class="presence-pip ${stateClass}" aria-hidden="true"></span><span>${esc(shortName)}</span></button>`;
    }).join('');
    header.innerHTML = `<div class="group-room-title"><h1>${esc(group.name)}</h1><span class="group-count-pill">${members.length}</span></div>
      <div class="group-member-pills" aria-label="群成员原页抽屉">${pillsHtml}</div>
      <div class="group-room-controls">
        <button type="button" class="secondary group-compact-btn" data-room-action="clear-history" ${messages.length ? '' : 'disabled'}>清空记录</button>
        <button type="button" class="secondary group-compact-btn" data-room-action="edit-group" ${ready ? '' : 'disabled'}>成员</button>
        <button type="button" class="text-button" data-room-action="advanced-groups" title="打开共享知识与分工高级面板">共享背景</button>
      </div>`;
  }

  function persistHistory(groupId: string, list: WeChatMessage[], immediate = false): void {
    if (typeof bridge.saveGroupHistory !== 'function') {
      saveMessages(groupId, list);
      return;
    }
    if (persistTimer !== null) {
      window.clearTimeout(persistTimer);
      persistTimer = null;
    }
    const flush = () => {
      const payload = list.slice(-HISTORY_LIMIT).map(toHistoryDto);
      void bridge.saveGroupHistory(groupId, payload).catch(() => {
        saveMessages(groupId, list);
      });
    };
    if (immediate) flush();
    else persistTimer = window.setTimeout(() => { persistTimer = null; flush(); }, 300);
  }

  function hydrateHistory(groupId: string): void {
    const legacy = loadMessages(groupId);
    if (typeof bridge.loadGroupHistory !== 'function') {
      messages = legacy;
      return;
    }
    messages = legacy;
    const seq = ++historyLoadSeq;
    void bridge.loadGroupHistory(groupId).then(async remote => {
      if (seq !== historyLoadSeq || group?.id !== groupId) return;
      if (remote.length > 0) {
        messages = remote.map(fromHistoryDto);
        renderHeader();
        renderHistoryToolbar();
        renderTimeline();
        return;
      }
      if (legacy.length > 0 && typeof bridge.saveGroupHistory === 'function') {
        try {
          await bridge.saveGroupHistory(groupId, legacy.map(toHistoryDto));
          try { localStorage.removeItem(storageKey(groupId)); } catch { /* ignore */ }
        } catch {
          /* Keep legacy localStorage backup intact until Rust save succeeds. */
        }
      }
    }).catch(() => { /* Keep fallback localStorage messages visible. */ });
  }

  function renderHistoryToolbar(): void {
    const bar = element.querySelector<HTMLElement>('.group-history-toolbar');
    if (!bar || !group || !snapshot) return;
    const members = groupMembers();
    const filtered = filterGroupMessages(messages, searchQuery, memberFilter);
    const activeFilter = Boolean(searchQuery.trim() || memberFilter);
    const select = bar.querySelector<HTMLSelectElement>('[data-group-member-filter]');
    const options = `<option value="">全部成员</option><option value="__user__"${memberFilter === '__user__' ? ' selected' : ''}>我</option>${members.map(m => {
      const label = memberDisplayParts(m, snapshot!.runtimes.find(r => r.accountId === m.id)).primary;
      return `<option value="${esc(m.id)}"${memberFilter === m.id ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('')}`;
    if (select && select.innerHTML !== options) select.innerHTML = options;
    const count = bar.querySelector<HTMLElement>('.group-history-count');
    if (count) count.textContent = activeFilter ? `匹配 ${filtered.length}/${messages.length}` : `${messages.length} 条记录`;
    const exportBtn = bar.querySelector<HTMLButtonElement>('[data-room-action="export-markdown"]');
    if (exportBtn) exportBtn.disabled = messages.length === 0;
    const bundleBtn = bar.querySelector<HTMLButtonElement>('[data-room-action="export-markdown-bundle"]');
    if (bundleBtn) bundleBtn.disabled = messages.length === 0 || typeof bridge.exportGroupHistoryBundle !== 'function';
  }

  async function exportHistoryBundle(): Promise<void> {
    if (!group || !messages.length || typeof bridge.exportGroupHistoryBundle !== 'function') return;
    const list = searchQuery.trim() || memberFilter
      ? filterGroupMessages(messages, searchQuery, memberFilter)
      : messages;
    const { markdown, images } = buildGroupHistoryBundleExport(group.name, list, snapshot?.accounts ?? []);
    try {
      const result = await bridge.exportGroupHistoryBundle(group.name, markdown, images);
      lastExportFolder = result.folderName;
      dispatchNotice = `已导出图文目录「${result.folderName}」：${result.imageCount} 张图片${result.skippedImageCount ? `（跳过 ${result.skippedImageCount} 张）` : ''}。`;
    } catch (error) {
      lastExportFolder = null;
      const safe = error && typeof error === 'object' && 'safeMessage' in error ? String((error as { safeMessage: unknown }).safeMessage) : '导出图文目录失败。';
      dispatchNotice = safe;
    }
    renderDispatchBar();
  }

  function exportHistoryMarkdown(): void {
    if (!group || !messages.length) return;
    const list = searchQuery.trim() || memberFilter
      ? filterGroupMessages(messages, searchQuery, memberFilter)
      : messages;
    const md = formatGroupHistoryMarkdown(group.name, list, snapshot?.accounts ?? []);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const safeName = group.name.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'group';
    link.download = `muse-group-${safeName}.md`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function renderTimeline(): void {
    const timelineEl = element.querySelector<HTMLElement>('.wechat-timeline');
    if (!timelineEl || !group || !snapshot) return;
    const wasNearBottom = timelineEl.scrollHeight - timelineEl.scrollTop - timelineEl.clientHeight < 120;
    const members = groupMembers();
    const visibleMessages = filterGroupMessages(messages, searchQuery, memberFilter);
    renderHistoryToolbar();
    if (!messages.length) {
      timelineEl.innerHTML = `<div class="wechat-empty"><p>微信群式单流群聊已就绪。<br>直接发消息会记入群聊共享上下文；输入 <strong>@成员</strong> 或 <strong>@全体</strong> 会触发对应成员回复，所有成员都能看到完整群聊上下文。遇到审批卡、安全卡片或连接器时，会自动在右侧展开原页供你填写。</p></div>`;
      return;
    }
    if (!visibleMessages.length) {
      timelineEl.innerHTML = `<div class="wechat-empty"><p>没有匹配当前搜索条件的消息。</p></div>`;
      return;
    }
    timelineEl.innerHTML = visibleMessages.map(msg => {
      if (msg.kind === 'notice') {
        return `<div class="wechat-row notice"><span class="wechat-notice-pill">${esc(msg.text)}</span></div>`;
      }
      if (msg.kind === 'user') {
        return `<div class="wechat-row self">
          <span class="avatar self-avatar" aria-hidden="true">我</span>
          <div class="wechat-msg-col">
            <div class="wechat-meta"><span>${esc(formatTime(msg.createdAt))}</span><strong>我</strong></div>
            <div class="wechat-bubble">${formatMessageText(msg.text, searchQuery)}</div>
          </div>
        </div>`;
      }
      const member = members.find(m => m.id === msg.accountId);
      const runtime = msg.accountId ? snapshot!.runtimes.find(rt => rt.accountId === msg.accountId) : undefined;
      const shortName = msg.authorName || (member ? memberDisplayParts(member, runtime).primary : '已移除成员');
      const quotaText = runtime?.quota ? formatQuotaDisplay(runtime.quota) : '';
      const statusBadge = msg.status === 'streaming'
        ? '<span class="wechat-status-tag">回复中…</span>'
        : msg.status === 'skipped'
          ? '<span class="wechat-status-tag warn">已跳过</span>'
          : msg.status === 'error'
            ? '<span class="wechat-status-tag err">未完成</span>'
            : '';
      const previews = msg.mediaPreviews ?? [];
      const previewGrid = previews.length
        ? `<div class="wechat-media-grid">${previews.map((src, idx) =>
          `<button type="button" class="wechat-media-thumb" data-room-action="preview-media" data-src="${esc(src)}" data-id="${esc(msg.accountId ?? '')}" aria-label="预览图片 ${idx + 1}"><img src="${esc(src)}" alt="回复图片 ${idx + 1}" loading="lazy"></button>`
        ).join('')}</div>`
        : '';
      const mediaPill = msg.mediaCount
        ? `<div class="wechat-media-pill">${esc((msg.mediaKinds ?? []).includes('video') ? '包含视频附件' : '包含图片附件')} × ${msg.mediaCount}（${previews.length ? '点击缩略图放大预览，' : ''}展开原页查看高清媒体）</div>${previewGrid}`
        : '';
      const cardTag = cardLabel(msg.interactiveCard, msg.hasPopup);
      const callout = (msg.interactiveCard || msg.hasPopup)
        ? `<div class="wechat-card-callout ${esc(msg.interactiveCard ?? 'connector')}">
            <strong>${esc(cardTag)}</strong>
            ${msg.cardSummary ? `<span>${esc(msg.cardSummary)}</span>` : ''}
            <div class="wechat-card-actions"><button type="button" class="wechat-card-btn" data-room-action="open-drawer" data-id="${esc(msg.accountId ?? '')}">展开原页填写</button></div>
          </div>`
        : '';
      const bodyText = msg.text.trim()
        ? `<div class="wechat-bubble">${formatMessageText(msg.text, searchQuery)}${mediaPill}${callout}</div>`
        : callout
          ? `<div class="wechat-bubble">${callout}</div>`
          : `<div class="wechat-bubble muted">正在生成回复…</div>`;
      return `<div class="wechat-row member" data-account-id="${esc(msg.accountId ?? '')}">
        ${accountAvatar(shortName, member ? accountAvatarDataUrl(member, runtime?.museProfile?.avatarDataUrl) : undefined)}
        <div class="wechat-msg-col">
          <div class="wechat-meta"><strong>${esc(shortName)}</strong>${quotaText ? `<span>${esc(quotaText)}</span>` : ''}<span>${esc(formatTime(msg.createdAt))}</span>${statusBadge}</div>
          ${bodyText}
          ${msg.accountId ? `<button type="button" class="text-button wechat-inline-link" data-room-action="open-drawer" data-id="${esc(msg.accountId)}">查看原页</button>` : ''}
        </div>
      </div>`;
    }).join('');
    if (wasNearBottom && isNearBottom && !searchQuery.trim() && !memberFilter) {
      timelineEl.scrollTop = timelineEl.scrollHeight;
      hasUnseenBelow = false;
    } else if (!isNearBottom && visibleMessages.length) {
      hasUnseenBelow = true;
    }
    updateJumpPill();
  }

  function renderDrawer(): void {
    const drawer = element.querySelector<HTMLElement>('.group-native-drawer');
    if (!drawer || !group || !snapshot) return;
    if (!drawerAccountId) {
      drawer.hidden = true;
      drawer.replaceChildren();
      return;
    }
    const member = groupMembers().find(m => m.id === drawerAccountId);
    if (!member) {
      drawerAccountId = null;
      drawer.hidden = true;
      drawer.replaceChildren();
      return;
    }
    const runtime = snapshot.runtimes.find(rt => rt.accountId === member.id);
    const tab = findGroupTab(group.id, member.id);
    const popup = findPopupForTab(tab?.id);
    const quotaText = runtime?.quota ? formatQuotaDisplay(runtime.quota) : '';
    const shortName = memberDisplayParts(member, runtime).primary;
    let bodyHtml = '';
    if (member.hibernated) {
      bodyHtml = `<div class="group-column-placeholder"><p>此账号在休眠组中，群聊不会自动唤醒。</p><button type="button" class="secondary" data-room-action="unhibernate" data-id="${esc(member.id)}" ${ready ? '' : 'disabled'}>唤醒账号</button></div>`;
    } else if (!tab) {
      bodyHtml = `<div class="group-column-placeholder"><p>正在为该账号打开独立群旁聊…</p><button type="button" class="secondary" data-room-action="open-member" data-id="${esc(member.id)}" ${ready ? '' : 'disabled'}>重试打开</button></div>`;
    } else {
      bodyHtml = `<div class="group-native-slot" data-tab-id="${esc(tab.id)}" data-account-id="${esc(member.id)}"></div>`;
    }
    drawer.hidden = false;
    drawer.innerHTML = `<header class="group-native-drawer-head">
      ${accountAvatar(shortName, accountAvatarDataUrl(member, runtime?.museProfile?.avatarDataUrl))}
      <div class="group-native-drawer-title"><strong>${esc(shortName)}</strong>${quotaText ? `<small>${esc(quotaText)}</small>` : ''}</div>
      <div class="group-column-actions">
        ${popup ? `<button type="button" class="group-chip warning" data-room-action="close-popup" data-id="${esc(member.id)}" data-tab-id="${esc(popup.id)}" title="关闭当前授权窗口并返回群聊">授权中 · 返回</button>` : ''}
        <button type="button" class="group-chip" data-room-action="new-thread" data-id="${esc(member.id)}" title="在此群为该成员新建独立旁聊话题" ${member.hibernated || !ready ? 'disabled' : ''}>新话题</button>
        <button type="button" class="group-chip" data-room-action="main-chat" data-id="${esc(member.id)}" title="切回该账号主对话（/）" ${member.hibernated || !ready ? 'disabled' : ''}>主聊</button>
        <button type="button" class="icon-button" data-room-action="reload-member" data-id="${esc(member.id)}" data-tab-id="${esc(tab?.id ?? '')}" title="刷新此原页" aria-label="刷新 ${esc(shortName)}" ${!tab || !ready ? 'disabled' : ''}>${icon('reload')}</button>
        <button type="button" class="icon-button" data-room-action="close-drawer" title="收起原页抽屉" aria-label="收起原页抽屉">${icon('close')}</button>
      </div>
    </header>
    ${bodyHtml}`;
  }

  function renderLightbox(): void {
    let modal = element.querySelector<HTMLElement>('.group-lightbox');
    if (!lightbox) {
      if (modal) modal.remove();
      return;
    }
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'group-lightbox';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-label', '群聊图片预览');
      element.appendChild(modal);
    }
    modal.innerHTML = `<div class="group-lightbox-backdrop" data-room-action="close-lightbox"></div>
      <div class="group-lightbox-card">
        <img src="${esc(lightbox.src)}" alt="图片预览">
        <div class="group-lightbox-actions">
          <button type="button" class="primary" data-room-action="save-lightbox">保存图片</button>
          ${lightbox.accountId ? `<button type="button" class="secondary" data-room-action="open-drawer" data-id="${esc(lightbox.accountId)}">展开原页查看高清</button>` : ''}
          <button type="button" class="secondary" data-room-action="close-lightbox">关闭</button>
        </div>
      </div>`;
  }

  function renderComposer(): void {
    const composer = element.querySelector<HTMLElement>('.group-composer');
    if (!composer || !group || !snapshot) return;
    const activeInput = composer.querySelector<HTMLTextAreaElement>('textarea');
    const restoreSelection = activeInput && document.activeElement === activeInput
      ? { start: activeInput.selectionStart ?? draftText.length, end: activeInput.selectionEnd ?? draftText.length }
      : null;
    const attachBar = draftAttachments.length
      ? `<div class="group-attachment-strip">${draftAttachments.map((att, idx) =>
        `<span class="group-attachment-chip"><img src="${esc(att.dataUrl)}" alt="${esc(att.name)}"><small>${esc(att.name)}</small><button type="button" class="icon-button" data-room-action="remove-attachment" data-index="${idx}" aria-label="移除图片 ${esc(att.name)}">${icon('close')}</button></span>`
      ).join('')}</div>`
      : '';
    const completedReplies = latestRoundCompletedReplies();
    const activeMembers = groupMembers().filter(m => !m.hibernated);
    const summaryBar = completedReplies.length >= 2 && activeMembers.length
      ? `<div class="wechat-summary-bar"><select data-moderator-select aria-label="选择汇总成员">${activeMembers.map(m => `<option value="${esc(m.id)}">${esc(memberDisplayParts(m, snapshot?.runtimes.find(rt => rt.accountId === m.id)).primary)}</option>`).join('')}</select><button type="button" class="secondary group-compact-btn" data-room-action="moderator-summary">指定成员汇总本轮</button></div>`
      : '';
    composer.innerHTML = `<div class="group-dispatch-bar" role="status" aria-live="polite" hidden></div>
      <div class="wechat-mode-bar">
        <button type="button" class="secondary group-compact-btn ${sendMode === 'parallel' ? 'active' : ''}" data-room-action="mode-parallel">并发 @</button>
        <button type="button" class="secondary group-compact-btn ${sendMode === 'relay' ? 'active' : ''}" data-room-action="mode-relay">顺序接力</button>
        ${summaryBar}
      </div>
      ${attachBar}
      <div class="group-composer-row">
        <div class="group-mention-popover" role="listbox" hidden></div>
        <div class="group-composer-shell">
          <input type="file" class="group-file-input" accept="image/png,image/jpeg,image/webp" multiple hidden>
          <button type="button" class="icon-button group-attach-btn" data-room-action="pick-images" aria-label="添加图片" title="添加图片（最多 4 张，超 7 MiB 自动压缩）" ${ready && !sending && draftAttachments.length < MAX_GROUP_IMAGES ? '' : 'disabled'}>${icon('image')}</button>
          <textarea rows="1" placeholder="输入 @ 选择成员…（Enter 发送，Shift+Enter 换行）" ${ready && !sending ? '' : 'disabled'}>${esc(draftText)}</textarea>
          <button type="button" class="primary group-send-btn" data-room-action="send" ${ready && !sending ? '' : 'disabled'}>${sending ? '发送中…' : '发送'}</button>
        </div>
      </div>`;
    renderDispatchBar();
    const textarea = composer.querySelector<HTMLTextAreaElement>('textarea');
    if (textarea && restoreSelection) {
      textarea.focus();
      textarea.setSelectionRange(restoreSelection.start, restoreSelection.end);
    }
    renderMentionPopover();
  }

  function ensureShell(): void {
    if (!group || !snapshot) {
      element.innerHTML = `<div class="group-room-empty"><p>尚未选择群聊。请从左侧「群聊」新建或选择一个群聊。</p></div>`;
      return;
    }
    if (!element.querySelector('.group-room-split')) {
      element.innerHTML = `<header class="group-room-header"></header>
        <div class="group-room-split">
          <div class="wechat-chat-pane">
            <div class="group-history-toolbar" aria-label="群聊历史筛选与导出">
              <div class="group-search-wrap">${icon('search')}<input type="search" data-group-search aria-label="搜索群聊消息" placeholder="搜索消息…" autocomplete="off"></div>
              <select data-group-member-filter aria-label="按成员筛选"><option value="">全部成员</option></select>
              <span class="group-history-count">0 条记录</span>
              <button type="button" class="secondary group-compact-btn" data-room-action="export-markdown">导出 Markdown</button>
              <button type="button" class="secondary group-compact-btn" data-room-action="export-markdown-bundle">导出图文目录</button>
            </div>
            <div class="wechat-timeline" role="log" aria-live="polite"></div>
            <button type="button" class="wechat-jump-bottom" data-room-action="jump-bottom" hidden>↓ 有新消息</button>
            <footer class="group-composer"></footer>
          </div>
          <aside class="group-native-drawer" hidden aria-label="成员原生页面抽屉"></aside>
        </div>`;
    }
  }

  function renderAll(): void {
    ensureShell();
    if (!group || !snapshot) return;
    renderHeader();
    renderTimeline();
    renderDrawer();
    renderComposer();
    renderLightbox();
    callbacks.onLayoutChanged();
  }

  async function addImageFiles(fileList: FileList | File[]): Promise<void> {
    const files = [...fileList];
    if (!files.length) return;
    let rejected = 0;
    let overflow = false;
    const notices: string[] = [];
    for (const file of files) {
      if (draftAttachments.length >= MAX_GROUP_IMAGES) {
        overflow = true;
        break;
      }
      const inferredMime = (file.type || ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? '')).toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(inferredMime)) {
        rejected += 1;
        continue;
      }
      try {
        const processed = await preprocessImageForUpload(file);
        const matchMime = processed.dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,/);
        const mimeType = (matchMime?.[1] ?? inferredMime) as GroupRoomAttachmentInput['mimeType'];
        const cleanName = (file.name || 'image.png').trim().slice(0, 120) || 'image.png';
        draftAttachments = [...draftAttachments, { name: cleanName, mimeType, dataUrl: processed.dataUrl }];
        if (processed.compressed) {
          notices.push(`已自动压缩大图片「${cleanName}」。`);
        }
      } catch {
        rejected += 1;
      }
    }
    if (overflow) notices.push(`单次最多发送 ${MAX_GROUP_IMAGES} 张图片，多余文件已忽略。`);
    if (rejected > 0) notices.push(`已忽略 ${rejected} 个不支持或无法读取的文件（仅支持 PNG / JPEG / WebP）。`);
    if (notices.length) dispatchNotice = notices.join(' ');
    renderComposer();
  }

  function saveLightboxImage(): void {
    if (!lightbox?.src) return;
    const match = lightbox.src.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match) return;
    const mime = match[1];
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
    try {
      const bin = atob(match[2]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `muse-group-${Date.now()}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      dispatchNotice = '保存预览图失败，请展开原页另存。';
      renderDispatchBar();
    }
  }

  async function sendMessage(): Promise<void> {
    if (!ready || sending || !group || !snapshot) return;
    const raw = draftText.trim();
    const pendingAttachments = [...draftAttachments];
    if (!raw && !pendingAttachments.length) return;
    const members = groupMembers();
    const parsed = parseGroupMentions(raw, members, false, snapshot.runtimes);
    const chosenIds = parsed.mentionAll
      ? members.filter(m => !m.hibernated).map(m => m.id)
      : parsed.mentionedIds;

    // Option B: Plain message without @ records into shared group context without triggering every member.
    if (!chosenIds.length) {
      messages.push({
        id: makeId(),
        kind: 'user',
        createdAt: Date.now(),
        text: raw || `[图片 × ${pendingAttachments.length}]`,
        mediaCount: pendingAttachments.length || undefined,
        mediaKinds: pendingAttachments.length ? ['image'] : undefined,
        mediaPreviews: pendingAttachments.length ? pendingAttachments.map(a => a.dataUrl) : undefined,
      });
      persistHistory(group.id, messages);
      draftText = '';
      draftAttachments = [];
      mentionQuery = null;
      dispatchNotice = '已发送到群聊并记入共享上下文；输入 @成员 或 @全体 触发回复。';
      renderAll();
      return;
    }

    const targetEntries: Array<{ account: AccountDto; tabId: string }> = [];
    const skippedMessages: WeChatMessage[] = [];
    for (const accId of chosenIds) {
      const member = members.find(m => m.id === accId);
      if (!member || member.hibernated) {
        skippedMessages.push({
          id: makeId(),
          kind: 'member',
          createdAt: Date.now(),
          accountId: accId,
          authorName: member ? memberDisplayParts(member, snapshot.runtimes.find(rt => rt.accountId === accId)).primary : accId.slice(0, 6),
          status: 'skipped',
          text: '账号已休眠，未发送（不会自动唤醒）。',
        });
        continue;
      }
      const tab = findGroupTab(group.id, accId);
      if (!tab) {
        skippedMessages.push({
          id: makeId(),
          kind: 'member',
          createdAt: Date.now(),
          accountId: accId,
          authorName: memberDisplayParts(member, snapshot.runtimes.find(rt => rt.accountId === accId)).primary,
          status: 'skipped',
          text: '群聊后台页面尚未打开，请稍候重试。',
        });
        ensureOpenGroupTabs(accId);
        continue;
      }
      targetEntries.push({ account: member, tabId: tab.id });
    }

    const priorTimeline = [...messages];
    messages.push({
      id: makeId(),
      kind: 'user',
      createdAt: Date.now(),
      text: raw || `[图片 × ${pendingAttachments.length}]`,
      mediaCount: pendingAttachments.length || undefined,
      mediaKinds: pendingAttachments.length ? ['image'] : undefined,
      mediaPreviews: pendingAttachments.length ? pendingAttachments.map(a => a.dataUrl) : undefined,
    });
    sending = true;
    dispatchNotice = '';
    const savedDraft = draftText;
    const savedAttachments = [...draftAttachments];
    draftText = '';
    draftAttachments = [];
    mentionQuery = null;
    renderAll();

    try {
      let baselines = new Map<string, GroupRoomObserveResult>();
      if (targetEntries.length && typeof bridge.observeGroupRoom === 'function') {
        try {
          const observed = await bridge.observeGroupRoom(
            group.id,
            targetEntries.map(t => ({ accountId: t.account.id, tabId: t.tabId })),
          );
          baselines = new Map(observed.map(o => [o.accountId, o]));
        } catch { /* Proceed with empty baseline if observe is slow. */ }
      }

      const currentGroup = group;
      const sharedPrompt = raw
        ? buildGroupRelayPrompt(
          raw,
          currentGroup.name,
          priorTimeline,
          members,
          currentGroup.sharedContext,
        )
        : '';
      if (sendMode === 'relay' && targetEntries.length > 1) {
        relayState = {
          queue: targetEntries.map(t => t.account.id),
          index: 0,
          rawPrompt: raw,
          attachments: pendingAttachments,
          pausedOnCard: null,
        };
        const first = targetEntries[0];
        const ok = await dispatchSingleTarget(first.account, first.tabId, sharedPrompt, pendingAttachments);
        if (!ok && relayState) await advanceRelay();
        return;
      }
      // Single concurrent call for @全体 / multi-@ targets (Option A: no placeholder spam bubbles).
      const sendOutcomes: GroupRoomSendResult[] = targetEntries.length
        ? await bridge.sendGroupRoomMessage(
            currentGroup.id,
            targetEntries.map(entry => ({ accountId: entry.account.id, tabId: entry.tabId })),
            sharedPrompt,
            pendingAttachments.length ? pendingAttachments : undefined,
          )
        : [];

      let anyDispatched = false;
      for (const res of sendOutcomes) {
        const member = members.find(m => m.id === res.accountId);
        const authorName = member ? memberDisplayParts(member, snapshot?.runtimes.find(rt => rt.accountId === res.accountId)).primary : res.accountId.slice(0, 6);
        const base = baselines.get(res.accountId);
        if (res.status === 'dispatched') {
          anyDispatched = true;
          pendingDispatches.set(res.accountId, {
            accountId: res.accountId,
            tabId: res.tabId,
            authorName,
            baselineAgentCount: base?.agentCount ?? 0,
            baselineText: base?.latestText ?? '',
            startedAt: Date.now(),
          });
        } else {
          messages.push({
            id: makeId(),
            kind: 'member',
            createdAt: Date.now(),
            accountId: res.accountId,
            tabId: res.tabId,
            authorName,
            status: res.status === 'busy_or_modal' || res.status === 'draft_exists' || res.status === 'attachment_rejected' ? 'skipped' : 'error',
            text: res.message,
            interactiveCard: res.status === 'busy_or_modal' ? (base?.interactiveCard ?? 'approval') : null,
            cardSummary: res.status === 'busy_or_modal' ? (base?.cardSummary || '原页有待处理卡片或正在生成，已跳过发送') : '',
            hasPopup: base?.hasPopup ?? false,
          });
        }
      }
      messages.push(...skippedMessages);
      if (!anyDispatched && targetEntries.length) {
        draftText = savedDraft;
        draftAttachments = savedAttachments;
      }
      persistHistory(currentGroup.id, messages);
    } catch (error) {
      draftText = savedDraft;
      draftAttachments = savedAttachments;
      dispatchNotice = safeError(error);
    } finally {
      sending = false;
      renderAll();
      schedulePoll(500);
    }
  }

  function applyMention(label: string): void {
    const textarea = element.querySelector<HTMLTextAreaElement>('.group-composer textarea');
    if (!textarea || !mentionQuery) return;
    const inserted = insertMention(draftText, mentionQuery, label);
    draftText = inserted.text;
    mentionQuery = null;
    textarea.value = draftText;
    textarea.focus();
    textarea.setSelectionRange(inserted.cursor, inserted.cursor);
    renderMentionPopover();
  }

  element.addEventListener('click', event => {
    const mentionBtn = (event.target as Element).closest<HTMLButtonElement>('[data-mention-label]');
    if (mentionBtn?.dataset.mentionLabel) {
      applyMention(mentionBtn.dataset.mentionLabel);
      return;
    }
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-room-action]');
    if (!button || button.disabled || !group) return;
    const action = button.dataset.roomAction;
    const id = button.dataset.id ?? '';
    if (action === 'open-drawer' && id) { lightbox = null; renderLightbox(); openDrawer(id); return; }
    if (action === 'close-drawer') { closeDrawer(); return; }
    if (action === 'pick-images') {
      element.querySelector<HTMLInputElement>('.group-file-input')?.click();
      return;
    }
    if (action === 'remove-attachment') {
      const idx = Number(button.dataset.index);
      if (Number.isInteger(idx) && idx >= 0 && idx < draftAttachments.length) {
        draftAttachments = draftAttachments.filter((_, i) => i !== idx);
        renderComposer();
      }
      return;
    }
    if (action === 'preview-media' && button.dataset.src) {
      lightbox = { src: button.dataset.src, accountId: id || undefined };
      renderLightbox();
      return;
    }
    if (action === 'save-lightbox') { saveLightboxImage(); return; }
    if (action === 'close-lightbox') { lightbox = null; renderLightbox(); return; }
    if (action === 'export-markdown') { exportHistoryMarkdown(); return; }
    if (action === 'export-markdown-bundle') { void exportHistoryBundle(); return; }
    if (action === 'open-export' && lastExportFolder && typeof bridge.openGroupHistoryExport === 'function') {
      void bridge.openGroupHistoryExport(lastExportFolder).catch(() => {
        dispatchNotice = '无法打开导出目录，请在系统下载文件夹中查看。';
        renderDispatchBar();
      });
      return;
    }
    if (action === 'clear-history') {
      messages = [];
      pendingDispatches.clear();
      if (persistTimer !== null) {
        window.clearTimeout(persistTimer);
        persistTimer = null;
      }
      if (typeof bridge.clearGroupHistory === 'function') {
        void bridge.clearGroupHistory(group.id).catch(() => {});
      }
      saveMessages(group.id, messages);
      renderAll();
      return;
    }
    if (action === 'edit-group') { callbacks.onEditGroup(group); return; }
    if (action === 'advanced-groups') { callbacks.onOpenAdvancedGroups(); return; }
    if (action === 'open-member' && id) {
      openedAttempts.delete(`${group.id}:${id}`);
      ensureOpenGroupTabs(id);
      return;
    }
    if (action === 'unhibernate' && id) { void callbacks.onUnhibernate(id); return; }
    if (action === 'new-thread' && id) {
      void callbacks.onResetGroupTab(group.id, id, 'https://muse.ai/thread/new');
      return;
    }
    if (action === 'main-chat' && id) {
      void callbacks.onResetGroupTab(group.id, id, 'https://muse.ai/');
      return;
    }
    if (action === 'reload-member' && id && button.dataset.tabId) {
      void callbacks.onReloadTab(id, button.dataset.tabId);
      return;
    }
    if (action === 'close-popup' && id && button.dataset.tabId) {
      void callbacks.onClosePopup(id, button.dataset.tabId);
      return;
    }
    if (action === 'mode-parallel') { sendMode = 'parallel'; renderComposer(); return; }
    if (action === 'mode-relay') { sendMode = 'relay'; renderComposer(); return; }
    if (action === 'jump-bottom') {
      const tl = element.querySelector<HTMLElement>('.wechat-timeline');
      if (tl) tl.scrollTop = tl.scrollHeight;
      isNearBottom = true;
      hasUnseenBelow = false;
      updateJumpPill();
      return;
    }
    if (action === 'relay-abort') {
      relayState = null;
      dispatchNotice = '已中止顺序接力。';
      renderDispatchBar();
      return;
    }
    if (action === 'relay-open-drawer' && id) { openDrawer(id); return; }
    if (action === 'relay-resume' && relayState?.pausedOnCard) {
      relayState.pausedOnCard = null;
      renderDispatchBar();
      void advanceRelay();
      return;
    }
    if (action === 'relay-skip' && relayState) {
      relayState.pausedOnCard = null;
      void advanceRelay();
      return;
    }
    if (action === 'moderator-summary') {
      const sel = element.querySelector<HTMLSelectElement>('[data-moderator-select]');
      const modId = sel?.value;
      const member = modId ? groupMembers().find(m => m.id === modId) : undefined;
      const tab = member && !member.hibernated ? findGroupTab(group.id, member.id) : null;
      const replies = latestRoundCompletedReplies();
      if (member && tab && replies.length >= 2) {
        const prompt = buildModeratorSummaryPrompt(group.name, latestUserQuestion(), replies);
        void dispatchSingleTarget(member, tab.id, prompt, []);
      }
      return;
    }
    if (action === 'send') { void sendMessage(); }
  });

  element.addEventListener('input', event => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.matches('[data-group-search]')) {
      searchQuery = target.value;
      renderTimeline();
      return;
    }
    if (!(target instanceof HTMLTextAreaElement)) return;
    draftText = target.value;
    mentionQuery = detectMentionQuery(draftText, target.selectionStart ?? draftText.length);
    mentionActiveIdx = 0;
    renderMentionPopover();
  });

  element.addEventListener('change', event => {
    const target = event.target;
    if (target instanceof HTMLSelectElement && target.matches('[data-group-member-filter]')) {
      memberFilter = target.value;
      renderTimeline();
      return;
    }
    if (target instanceof HTMLInputElement && target.classList.contains('group-file-input') && target.files) {
      void addImageFiles(target.files);
      target.value = '';
    }
  });

  element.addEventListener('paste', event => {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) return;
    const files = [...(event.clipboardData?.files ?? [])].filter(f => f.type.startsWith('image/'));
    if (files.length) {
      event.preventDefault();
      void addImageFiles(files);
    }
  });

  element.addEventListener('dragover', event => {
    if (event.dataTransfer?.types?.includes('Files')) event.preventDefault();
  });

  element.addEventListener('drop', event => {
    const files = [...(event.dataTransfer?.files ?? [])].filter(f => f.type.startsWith('image/'));
    if (files.length) {
      event.preventDefault();
      void addImageFiles(files);
    }
  });

  element.addEventListener('keydown', event => {
    if (event.key === 'Escape' && lightbox) {
      event.preventDefault();
      lightbox = null;
      renderLightbox();
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) return;
    if (mentionQuery) {
      const items = mentionCandidates(mentionQuery.query);
      if (event.key === 'Escape') { event.preventDefault(); mentionQuery = null; renderMentionPopover(); return; }
      if (items.length && event.key === 'ArrowDown') { event.preventDefault(); mentionActiveIdx = (mentionActiveIdx + 1) % items.length; renderMentionPopover(); return; }
      if (items.length && event.key === 'ArrowUp') { event.preventDefault(); mentionActiveIdx = (mentionActiveIdx - 1 + items.length) % items.length; renderMentionPopover(); return; }
      if (items.length && (event.key === 'Enter' || event.key === 'Tab')) {
        event.preventDefault();
        applyMention(items[mentionActiveIdx].label);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  });

  return {
    element,
    show(nextGroup: CollaborationGroup | null, nextSnapshot: WorkspaceSnapshot | null, isReady: boolean) {
      const groupChanged = (group?.id ?? null) !== (nextGroup?.id ?? null);
      group = nextGroup;
      snapshot = nextSnapshot;
      ready = isReady;
      active = Boolean(nextGroup);
      if (groupChanged) {
        drawerAccountId = null;
        dispatchNotice = '';
        mentionQuery = null;
        draftAttachments = [];
        lightbox = null;
        searchQuery = '';
        memberFilter = '';
        if (persistTimer !== null) {
          window.clearTimeout(persistTimer);
          persistTimer = null;
        }
        pendingDispatches.clear();
        activeCardKeys.clear();
        dismissedCardKeys.clear();
        if (nextGroup) hydrateHistory(nextGroup.id);
        else messages = [];
      }
      if (host.firstElementChild !== element) host.replaceChildren(element);
      renderAll();
      ensureOpenGroupTabs();
      ensureSessionProbes();
      schedulePoll(900);
    },
    update(nextGroup: CollaborationGroup | null, nextSnapshot: WorkspaceSnapshot | null, isReady: boolean) {
      if (!element.isConnected) return;
      group = nextGroup;
      snapshot = nextSnapshot;
      ready = isReady;
      active = Boolean(nextGroup);
      renderHeader();
      renderDrawer();
      renderComposer();
      renderTimeline();
      callbacks.onLayoutChanged();
      ensureOpenGroupTabs();
      ensureSessionProbes();
      schedulePoll();
    },
    openMemberDrawer(accountId: string) {
      if (!group || !accountId) return;
      openDrawer(accountId);
    },
    getSlots(): Array<{ tabId: string; element: HTMLElement }> {
      if (!drawerAccountId) return [];
      const slot = element.querySelector<HTMLElement>('.group-native-slot[data-tab-id]');
      return slot?.dataset.tabId ? [{ tabId: slot.dataset.tabId, element: slot }] : [];
    },
    getDrawerElement(): HTMLElement | null {
      return element.querySelector<HTMLElement>('.group-native-drawer');
    },
    dispose() {
      active = false;
      ready = false;
      stopPoll();
      if (persistTimer !== null) {
        window.clearTimeout(persistTimer);
        persistTimer = null;
      }
      pendingDispatches.clear();
      openedAttempts.clear();
      probedSessions.clear();
    },
  };
}
