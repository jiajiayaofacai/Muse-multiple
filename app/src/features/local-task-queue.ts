import type { CreativeMode, CreativeTask } from '../../contracts/creative';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import type { TaskHistorySnapshot } from '../../contracts/task-history';
import { escapeHtml as esc } from '../ui/markup';
import { accountLabel } from './workspace-state';

export type QueueState = 'pending' | 'scheduled' | 'rejected' | 'revoked' | 'submitting' | 'processing' | 'completed' | 'failed' | 'unknown' | 'missed';
export interface QueueEntry {
  id: string;
  accountId: string | null;
  approval: string | null;
  mode: CreativeMode;
  prompt: string;
  option: string;
  duration?: number;
  runAt: number;
  status: QueueState;
  taskId: string | null;
  createdAt: number;
  updatedAt: number;
  safeMessage: string | null;
}
export interface LocalQueueBridge {
  generateImageForAccount(accountId: string, prompt: string, size: string, referenceImage?: string, options?: { duration?: number }): Promise<CreativeTask>;
  generateVideoForAccount(accountId: string, prompt: string, aspectRatio: string, referenceImage?: string, options?: { duration?: number }): Promise<CreativeTask>;
  creativeTask(mode: CreativeMode, id: string): Promise<CreativeTask>;
  taskHistory(): Promise<TaskHistorySnapshot>;
  recoverCreativeTask(mode: CreativeMode, taskId: string): Promise<CreativeTask>;
}
export interface LocalTaskQueueController {
  element: HTMLElement;
  update(snapshot: WorkspaceSnapshot | null): void;
  start(): Promise<void>;
  show(): Promise<void>;
  hide(): void;
  dispose(): void;
}

const DATABASE = 'muse-multiple-local-task-queue';
const STORE = 'queue';
const AUDIT = 'audit';
const MAX_AUDIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const auditLabels = { created: '已创建，待批准', approved: '已批准一次', claimed: '已领取，授权已用', deferred: '账号忙碌，尚未提交', rejected: '已拒绝', revoked: '已撤销', removed: '已移除本机记录' } as const;
type AuditResult = keyof typeof auditLabels;
interface AuditEntry { entryId: string; at: number; result: AuditResult }
const MAX_ITEMS = 20;
const MAX_PROMPT = 4000;
const MAX_SCHEDULE_AHEAD = 30 * 24 * 60 * 60_000;
const SUBMIT_TIMEOUT = 120_000;
const BUSY_RETRY = 5_000;
const TIMER_GRACE_MS = 60_000;
let database: IDBDatabase | null = null;
let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('本机队列存储不可用'));
  if (database) return Promise.resolve(database);
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
      if (!request.result.objectStoreNames.contains(AUDIT)) request.result.createObjectStore(AUDIT, { autoIncrement: true });
    };
    request.onsuccess = () => {
      database = request.result;
      database.onversionchange = () => {
        database?.close();
        database = null;
        opening = null;
      };
      opening = null;
      resolve(database);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error ?? new Error('本机队列存储不可用'));
    };
  });
  return opening;
}
function readAll(db: IDBDatabase, name = STORE): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(name).objectStore(name).getAll();
    request.onsuccess = () => resolve(request.result as unknown[]);
    request.onerror = () => reject(request.error ?? new Error('读取队列失败'));
  });
}
function sameEntry(a: QueueEntry, b: QueueEntry): boolean {
  return a.id === b.id && a.accountId === b.accountId && a.approval === b.approval
    && a.mode === b.mode && a.option === b.option && (a.duration ?? null) === (b.duration ?? null) && a.prompt === b.prompt && a.runAt === b.runAt
    && a.status === b.status && a.taskId === b.taskId && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt
    && a.safeMessage === b.safeMessage;
}

// Detect changes to an approved local plan, not tampering by code with full shell access.
async function approvalScope(entry: QueueEntry): Promise<string> {
  const parts = entry.duration === undefined
    ? [entry.id, entry.accountId, entry.mode, entry.option, entry.prompt, entry.runAt]
    : [entry.id, entry.accountId, entry.mode, entry.option, entry.duration, entry.prompt, entry.runAt];
  const scope = JSON.stringify(parts);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function changeEntry(db: IDBDatabase, before: QueueEntry | null, after: QueueEntry | null, result?: AuditResult, isCurrent?: () => boolean): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, AUDIT], 'readwrite');
    const store = tx.objectStore(STORE);
    let changed = false;
    function record(id: string): void {
      changed = true;
      if (!result) return;
      const audit = tx.objectStore(AUDIT);
      audit.add({ entryId: UUID.test(id) ? id : 'legacy', at: Date.now(), result } satisfies AuditEntry);
      const count = audit.count();
      count.onsuccess = () => {
        if (count.result <= MAX_AUDIT) return;
        const oldest = audit.getAllKeys(undefined, count.result - MAX_AUDIT);
        oldest.onsuccess = () => { for (const key of oldest.result) audit.delete(key); };
      };
    }
    // Both the claim and its audit record commit before a native request can start.
    tx.oncomplete = () => resolve(changed);
    tx.onabort = () => reject(tx.error ?? new Error('保存队列失败'));
    if (before) {
      const read = store.get(before.id);
      read.onsuccess = () => {
        const current = parseEntry(read.result);
        if (!current || !sameEntry(current, before) || (isCurrent && !isCurrent())) return;
        if (result === 'approved' && current.runAt <= Date.now()) return;
        if (after) store.put(after);
        else store.delete(before.id);
        record(current.id);
      };
    } else if (after) {
      const count = store.count();
      count.onsuccess = () => {
        if (count.result >= MAX_ITEMS || after.runAt <= Date.now()) return;
        store.add(after);
        record(after.id);
      };
    }
  });
}
function allowedOption(mode: CreativeMode, option: string): boolean {
  return mode === 'image'
    ? ['1024x1024', '1536x1024', '1024x1536', '1:1', '16:9', '9:16', '4:3', '3:4', '21:9', '3:2', '2:3'].includes(option)
    : mode === 'video' && ['16:9', '1:1', '9:16', '21:9', '4:3', '3:4'].includes(option);
}
function parseEntry(value: unknown): QueueEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const keys = Object.keys(item).sort().join(',');
  const legacy = keys === 'createdAt,id,mode,option,prompt,runAt,safeMessage,status,taskId,updatedAt';
  const currentKeys = keys === 'accountId,approval,createdAt,id,mode,option,prompt,runAt,safeMessage,status,taskId,updatedAt';
  const withDurationKeys = keys === 'accountId,approval,createdAt,duration,id,mode,option,prompt,runAt,safeMessage,status,taskId,updatedAt';
  if ((!legacy && !currentKeys && !withDurationKeys)
    || typeof item.id !== 'string' || !item.id || item.id.length > 64
    || (item.mode !== 'image' && item.mode !== 'video')
    || typeof item.prompt !== 'string' || !item.prompt.trim() || item.prompt.length > MAX_PROMPT
    || typeof item.option !== 'string' || !allowedOption(item.mode, item.option)
    || !Number.isSafeInteger(item.runAt) || !Number.isSafeInteger(item.createdAt) || !Number.isSafeInteger(item.updatedAt)
    || typeof item.status !== 'string' || !Object.hasOwn(stateLabel, item.status)
    || (item.taskId !== null && (typeof item.taskId !== 'string' || item.taskId.length > 64))
    || (item.safeMessage !== null && (typeof item.safeMessage !== 'string' || item.safeMessage.length > 200))) return null;
  if (withDurationKeys && (item.mode !== 'video' || typeof item.duration !== 'number' || !Number.isInteger(item.duration) || item.duration < 4 || item.duration > 30)) return null;
  if (!legacy && ((item.accountId !== null && (typeof item.accountId !== 'string' || !UUID.test(item.accountId)))
    || (item.approval !== null && (typeof item.approval !== 'string' || !/^[a-f0-9]{64}$/.test(item.approval))))) return null;
  const entry = item as unknown as QueueEntry;
  return legacy ? { ...entry, accountId: null, approval: null } : entry;
}
function queueRows(rows: unknown[]): QueueEntry[] {
  return rows.map(parseEntry).filter((entry): entry is QueueEntry => entry !== null).slice(0, MAX_ITEMS);
}

function validAudit(value: unknown): value is AuditEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<AuditEntry>;
  return typeof entry.entryId === 'string' && (UUID.test(entry.entryId) || entry.entryId === 'legacy')
    && Number.isSafeInteger(entry.at) && typeof entry.result === 'string' && Object.hasOwn(auditLabels, entry.result);
}
const stateLabel: Record<QueueState, string> = {
  pending: '待批准',
  scheduled: '已批准一次，待执行',
  rejected: '已拒绝',
  revoked: '已撤销授权',
  submitting: '提交中',
  processing: '处理中',
  completed: '已完成',
  failed: '已确认失败',
  unknown: '结果未知',
  missed: '错过时间，需确认',
};

function toTaskState(task: CreativeTask, mode: CreativeMode, taskId?: string): QueueState {
  if (task.mode !== mode || !task.id || (taskId && task.id !== taskId)) return 'unknown';
  if (task.status === 'completed') return 'completed';
  if (task.status === 'failed') return 'failed';
  return 'processing';
}

export function createLocalTaskQueue(host: HTMLElement, bridge: LocalQueueBridge): LocalTaskQueueController {
  const element = document.createElement('section');
  element.className = 'local-task-queue';
  element.innerHTML = `<header><div><h1>本机定时队列</h1><p>只在工作台运行期间触发。重启不会补跑或重发未知任务。</p></div><span data-queue-status role="status" aria-live="polite"></span></header>
    <div class="queue-master-detail">
      <form data-queue-form><label>类型<select name="mode"><option value="image">图片</option><option value="video">视频</option></select></label><label>目标账号<select name="accountId" required><option value="">选择固定目标账号</option></select></label><label>提示词<textarea name="prompt" maxlength="4000" required></textarea></label><label>规格<select name="option"><option value="1024x1024">图片 1:1</option><option value="1536x1024">图片 3:2</option><option value="1024x1536">图片 2:3</option><option value="16:9">视频/图 16:9</option><option value="1:1">视频/图 1:1</option><option value="9:16">视频/图 9:16</option><option value="21:9">视频/图 21:9</option><option value="4:3">视频/图 4:3</option><option value="3:4">视频/图 3:4</option></select></label><label>视频时长（秒，仅视频）<select name="duration"><option value="8" selected>8 秒（默认）</option><option value="4">4 秒</option><option value="6">6 秒</option><option value="10">10 秒</option><option value="15">15 秒</option><option value="20">20 秒</option><option value="30">30 秒</option></select></label><label>执行时间（本地）<input type="datetime-local" name="runAt" required></label><label class="ui-switch queue-preauthorization"><input type="checkbox" name="authorized"><span>明确预授权：到期时仅向所选账号提交一次</span></label><button type="submit" class="primary" data-queue-add>加入一次性队列</button></form>
      <div class="queue-list-pane"><div class="queue-list" data-queue-list></div><details><summary>本机授权审计（最近 100 条）</summary><ol data-queue-audit></ol></details></div>
    </div>`;
  const status = element.querySelector<HTMLElement>('[data-queue-status]')!;
  const listNode = element.querySelector<HTMLElement>('[data-queue-list]')!;
  const auditNode = element.querySelector<HTMLOListElement>('[data-queue-audit]')!;
  const form = element.querySelector<HTMLFormElement>('[data-queue-form]')!;
  const addButton = element.querySelector<HTMLButtonElement>('[data-queue-add]')!;
  let snapshot: WorkspaceSnapshot | null = null;
  let entries: QueueEntry[] = [];
  let ready = false;
  let busy = false;
  const busyIds = new Set<string>();
  let shown = false;
  let activeQuery: { id: string; accountId: string } | null = null;
  let disposed = false;
  let loaded = false;
  let initialization: Promise<void> | null = null;
  const timers = new Map<string, number>();

  function render(): void {
    if (disposed) return;
    const accountSelect = form.elements.namedItem('accountId') as HTMLSelectElement;
    const previousAccountId = accountSelect.value;
    const accountOptions = (snapshot?.accounts ?? []).map(account => `<option value="${esc(account.id)}">${esc(accountLabel(account))}</option>`).join('');
    accountSelect.innerHTML = `<option value="">选择固定目标账号</option>${accountOptions}`;
    accountSelect.value = snapshot?.accounts.some(account => account.id === previousAccountId) ? previousAccountId : '';
    listNode.innerHTML = entries.slice().sort((a, b) => a.runAt - b.runAt).map(item => {
      const needsCheck = item.status === 'processing' || (item.status === 'unknown' && !!item.taskId);
      const target = snapshot?.accounts.find(account => account.id === item.accountId);
      const pending = item.status === 'pending' || item.status === 'scheduled' || item.status === 'missed';
      const canRun = pending && !!target;
      const id = esc(item.id);
      const disabled = busy || busyIds.has(item.id) ? 'disabled' : '';
      const durationBadge = item.mode === 'video' && item.duration ? ` · ${item.duration}s` : '';
      const targetLabel = target ? `${accountLabel(target)} (${target.id})` : item.accountId ? `账号不存在 (${item.accountId})` : '旧计划无固定目标账号';
      const actions = [
        canRun ? `<button type="button" data-queue-run="${id}" ${disabled}>现在执行</button>` : '',
        canRun && item.status === 'pending' && item.runAt > Date.now() ? `<button type="button" data-queue-approve="${id}" ${disabled}>批准一次</button>` : '',
        item.status === 'pending' ? `<button type="button" data-queue-reject="${id}" ${disabled}>拒绝</button>` : '',
        item.status === 'scheduled' && item.approval ? `<button type="button" data-queue-revoke="${id}" ${disabled}>撤销授权</button>` : '',
        pending ? `<button type="button" data-queue-cancel="${id}" ${disabled}>取消</button>` : '',
        needsCheck ? `<button type="button" data-queue-query="${id}" ${disabled}>手动查询</button>` : '',
        !pending && item.status !== 'submitting' && item.status !== 'processing' ? `<button type="button" data-queue-remove="${id}" ${disabled}>移除本机记录</button>` : '',
      ].join('');
      return `<article data-queue-item="${id}"><div><strong>${esc(targetLabel)} · ${item.mode === 'image' ? '图片' : '视频'} · ${stateLabel[item.status]}</strong><p>${esc(item.prompt)}</p><small>${esc(new Date(item.runAt).toLocaleString('zh-CN'))} · ${esc(item.option)}${durationBadge}${item.safeMessage ? ` · ${esc(item.safeMessage)}` : ''}</small></div><div class="queue-actions">${actions}</div></article>`;
    }).join('') || '<p class="queue-empty">本机队列为空。</p>';
    addButton.disabled = !ready || busy || entries.length >= MAX_ITEMS || !snapshot?.accounts.length;
  }

  function clearTimer(id: string): void {
    const timer = timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.delete(id);
    }
  }

  async function refreshAudit(db: IDBDatabase): Promise<void> {
    try {
      const rows = (await readAll(db, AUDIT)).filter(validAudit).slice(-MAX_AUDIT).reverse();
      if (!disposed) auditNode.innerHTML = rows.map(row => `<li>${esc(new Date(row.at).toLocaleString('zh-CN'))} · ${auditLabels[row.result]} · ${esc(row.entryId)}</li>`).join('');
    } catch { if (!disposed) auditNode.textContent = '本机审计暂无法读取。'; }
  }

  async function persist(before: QueueEntry | null, after: QueueEntry | null, audit?: AuditResult, isCurrent?: () => boolean): Promise<boolean> {
    const db = await openDatabase();
    const changed = await changeEntry(db, before, after, audit, isCurrent);
    if (audit) await refreshAudit(db);
    if (disposed || (isCurrent && !isCurrent())) return changed;
    if (!changed) {
      const refreshed = queueRows(await readAll(db));
      if (isCurrent && !isCurrent()) return false;
      entries = refreshed;
      status.textContent = '队列记录已变化，已刷新；没有重复执行操作。';
    } else if (after) {
      const index = entries.findIndex(current => current.id === after.id);
      if (index < 0) entries.push(after);
      else entries[index] = after;
    } else if (before) {
      entries = entries.filter(current => current.id !== before.id);
    }
    render();
    return changed;
  }

  function schedule(entry: QueueEntry, delayOverride?: number): void {
    clearTimer(entry.id);
    if (!ready || disposed || entry.status !== 'scheduled' || !entry.approval) return;
    const now = Date.now();
    // Measure this timer, not the original plan: an on-time busy retry is still valid.
    const expectedAt = Math.min(delayOverride === undefined ? entry.runAt : now + delayOverride, now + 2_000_000_000);
    timers.set(entry.id, window.setTimeout(() => {
      timers.delete(entry.id);
      if (disposed) return;
      const current = entries.find(item => item.id === entry.id);
      if (!current || current.status !== 'scheduled') return;
      const firedAt = Date.now();
      if (firedAt < current.runAt) schedule(current);
      else if (firedAt - expectedAt > TIMER_GRACE_MS) {
        void persist(current, { ...current, status: 'missed', approval: null, updatedAt: firedAt,
          safeMessage: '定时器晚到超过一分钟；请确认是否现在执行。' }).catch(() => {
          if (!disposed) status.textContent = '无法保存错过时间的计划；没有自动提交。';
        });
      } else if (busy) schedule(current, BUSY_RETRY);
      else void execute(current.id, false);
    }, Math.max(1, expectedAt - now)));
  }

  async function loadOnce(): Promise<void> {
    busy = true;
    render();
    try {
      const db = await openDatabase();
      const valid = queueRows(await readAll(db));
      await refreshAudit(db);
      const now = Date.now();
      let recovering = false;
      for (const item of valid) {
        let next = item;
        if (item.status === 'submitting' || item.status === 'processing'
          || (item.taskId && (item.status === 'scheduled' || item.status === 'pending' || item.status === 'missed'))) {
          next = { ...item, status: 'unknown', approval: null, updatedAt: now, safeMessage: item.taskId
            ? '应用重启后状态需要手动查询；不会重新提交。'
            : '应用重启后提交结果无法确认；请在对应账号检查，不会重新提交。' };
        } else if ((item.status === 'scheduled' || item.status === 'pending') && item.runAt <= now) {
          next = { ...item, status: 'missed', approval: null, updatedAt: now, safeMessage: '已错过预定时间；需人工确认，不自动补跑。' };
        } else if (item.status === 'scheduled' && (!item.accountId || !item.approval)) {
          next = { ...item, status: 'pending', approval: null, updatedAt: now, safeMessage: '旧计划未获有效逐项授权；不会自动提交。' };
        }
        if (next !== item) {
          await changeEntry(db, item, next);
          recovering = true;
        }
      }
      const recovered = recovering ? queueRows(await readAll(db)) : valid;
      if (disposed) return;
      entries = recovered;
      ready = true;
      loaded = true;
      status.textContent = '本机队列已载入；仅工作台运行期间调度。';
      for (const entry of entries) schedule(entry);
    } catch {
      ready = false;
      status.textContent = '本机队列存储不可用；已禁用调度与提交。';
    } finally {
      busy = false;
      render();
    }
  }

  function start(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (loaded) return Promise.resolve();
    if (!initialization) initialization = loadOnce().finally(() => { if (!loaded) initialization = null; });
    return initialization;
  }

  function activeCount(): number {
    return entries.filter(item => item.status === 'submitting' || item.status === 'processing').length;
  }

  async function setUnknown(entry: QueueEntry, message: string): Promise<void> {
    const next: QueueEntry = { ...entry, status: 'unknown', updatedAt: Date.now(), safeMessage: message.slice(0, 200) };
    try {
      if (await persist(entry, next) && !disposed) status.textContent = message;
    } catch {
      if (!disposed) status.textContent = '任务结果未知，且无法更新本机队列；不会自动重发。请到对应账号检查。';
    }
  }

  async function execute(id: string, manual: boolean): Promise<void> {
    const entry = entries.find(item => item.id === id);
    if (!entry || busy || disposed || !ready || entry.taskId || !(entry.status === 'scheduled' || (manual && (entry.status === 'pending' || entry.status === 'missed')))) return;
    const target = snapshot?.accounts.find(account => account.id === entry.accountId);
    if (!target && manual) return;
    if (activeCount() >= 2) {
      status.textContent = '当前有两项创意任务未确认结束；队列保留并稍后重试，不会丢弃。';
      if (!manual) schedule(entry, BUSY_RETRY);
      return;
    }
    if (manual && target && !window.confirm(`仅向所选账号提交一次？\n${planPreview(entry, accountLabel(target))}\n结果未知时不会自动重发。`)) return;
    clearTimer(id);
    busy = true;
    const submitting: QueueEntry = {
      ...entry,
      status: 'submitting',
      approval: null,
      updatedAt: Date.now(),
      safeMessage: '任务只会提交一次；未知结果不会自动重发。',
    };
    try {
      if (!target || (!manual && (entry.runAt > Date.now() || entry.approval !== await approvalScope(entry)))) {
        await persist(entry, { ...entry, status: 'pending', approval: null, updatedAt: Date.now(), safeMessage: '目标账号或授权范围已变化；没有提交。' });
        busy = false;
        render();
        return;
      }
      if (disposed || !await persist(entry, submitting, 'claimed') || disposed) {
        busy = false;
        render();
        return;
      }
    } catch {
      busy = false;
      status.textContent = '无法先保存提交状态；没有发送生成请求。请稍后重试。';
      schedule(entry, BUSY_RETRY);
      render();
      return;
    }

    let timeoutId = 0;
    let request: Promise<CreativeTask>;
    try {
      request = entry.mode === 'image'
        ? bridge.generateImageForAccount(target.id, entry.prompt, entry.option)
        : entry.duration !== undefined
          ? bridge.generateVideoForAccount(target.id, entry.prompt, entry.option, undefined, { duration: entry.duration })
          : bridge.generateVideoForAccount(target.id, entry.prompt, entry.option);
    } catch {
      await setUnknown(submitting, '提交请求无法启动；请在对应账号检查，不会自动重发。');
      busy = false;
      render();
      return;
    }
    try {
      const task = await Promise.race([
        request,
        new Promise<never>((_resolve, reject) => {
          timeoutId = window.setTimeout(() => reject(new Error('queue-submit-timeout')), SUBMIT_TIMEOUT);
        }),
      ]);
      const state = toTaskState(task, entry.mode);
      if (state === 'unknown') {
        await setUnknown(submitting, '提交响应无法确认任务类型或编号；请在对应账号检查，不会重发。');
      } else {
        if (!await persist(submitting, {
          ...submitting,
          taskId: task.id,
          status: state,
          updatedAt: Date.now(),
          safeMessage: state === 'processing' ? '任务正在处理；可手动查询原任务状态。' : state === 'failed' ? 'Muse 已确认任务失败；不会自动重发。' : null,
        })) return;
        status.textContent = state === 'processing' ? '已提交一次；任务状态可手动查询。' : state === 'completed' ? '任务已完成。' : '任务失败；不会自动重发。';
      }
    } catch (error) {
      const timedOut = error instanceof Error && error.message === 'queue-submit-timeout';
      // This exact native error is returned before reserving/creating a task, not from the remote page.
      const notSubmitted = !timedOut && error !== null && typeof error === 'object' && 'code' in error && error.code === 'creative_busy';
      if (notSubmitted && !disposed) {
        const deferred: QueueEntry = { ...entry, updatedAt: Date.now(), safeMessage: '账号忙碌，尚未提交；保留原授权并稍后重试。' };
        try {
          if (await persist(submitting, deferred, 'deferred') && !disposed && !manual) schedule(deferred, BUSY_RETRY);
        } catch { if (!disposed) status.textContent = '账号尚未提交，但无法保存延后状态；不会再次发送，请检查本机记录。'; }
      } else {
        await setUnknown(submitting, timedOut
          ? '等待原提交响应超时；结果未知，请在对应账号检查。不会自动重发。'
          : '提交结果未知；请在对应账号检查，不会自动重发。');
      }
      if (timedOut) {
        void request.then(task => {
          const current = entries.find(item => item.id === id);
          if (disposed || !current || current.status !== 'unknown' || !current.safeMessage?.includes('超时')) return;
          const recoveredState = toTaskState(task, entry.mode);
          if (recoveredState === 'unknown') return;
          void persist(current, { ...current, taskId: task.id, status: recoveredState, updatedAt: Date.now(), safeMessage: '较晚收到原请求响应；未重新提交。' })
            .catch(() => { if (!disposed) status.textContent = '已收到较晚响应，但无法更新本机历史；不会重发。'; });
        }).catch(() => {});
      }
    } finally {
      window.clearTimeout(timeoutId);
      busy = false;
      render();
    }
  }

  function planPreview(entry: QueueEntry, name: string): string {
    return `账号：${name}（${entry.accountId}）\n类型：${entry.mode === 'image' ? '图片' : '视频'} · ${entry.option}\n预定时间：${new Date(entry.runAt).toLocaleString('zh-CN')}\n提示词：\n${entry.prompt}`;
  }

  async function decide(id: string, decision: 'approved' | 'rejected' | 'revoked'): Promise<void> {
    const entry = entries.find(item => item.id === id);
    if (!entry || busyIds.has(id) || disposed || entry.taskId || entry.status !== (decision === 'revoked' ? 'scheduled' : 'pending')) return;
    const target = snapshot?.accounts.find(account => account.id === entry.accountId);
    if (decision === 'approved') {
      if (!target || entry.runAt <= Date.now() || !window.confirm(`批准到期时仅提交一次？\n${planPreview(entry, accountLabel(target))}`)) return;
    } else if (!window.confirm(decision === 'revoked' ? '撤销这项尚未领取的授权？不会取消已发出的任务。' : '拒绝这项尚未提交的计划？')) return;
    busyIds.add(id);
    render();
    try {
      const next: QueueEntry = { ...entry, status: decision === 'approved' ? 'scheduled' : decision, approval: decision === 'approved' ? await approvalScope(entry) : null, updatedAt: Date.now(), safeMessage: null };
      if (!disposed && await persist(entry, next, decision) && !disposed) {
        schedule(next);
        status.textContent = auditLabels[decision];
      }
    } catch { if (!disposed) status.textContent = '未能保存授权决定；原计划保持不变。'; }
    finally { busyIds.delete(id); render(); }
  }

  function queryOwner(accountId: string | null) {
    if (disposed || !shown || host.hidden || !host.contains(element)) return;
    return snapshot?.accounts.find(account => account.id === accountId);
  }

  function finishQuery(cancelled: boolean): void {
    if (!activeQuery) return;
    const prevId = activeQuery.id;
    activeQuery = null;
    busyIds.delete(prevId);
    if (cancelled && !disposed) status.textContent = '原查询已结束；没有重新提交。';
    render();
  }

  async function query(id: string): Promise<void> {
    const entry = entries.find(item => item.id === id);
    if (!entry || busyIds.has(id) || !entry.taskId || !(entry.status === 'processing' || entry.status === 'unknown')) return;
    const target = queryOwner(entry.accountId);
    if (!target) return;
    // A later query can target the same task after leaving and returning to this page.
    const request = { id, accountId: target.id };
    activeQuery = request;
    const currentOwner = () => activeQuery === request ? queryOwner(request.accountId) : undefined;
    const isCurrent = () => !!currentOwner();
    busyIds.add(id);
    status.textContent = '正在查询已有任务状态；不会重新提交。';
    render();
    try {
      let task: CreativeTask;
      try {
        task = await bridge.creativeTask(entry.mode, entry.taskId);
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'creative_task_unknown') throw error;
        if (!isCurrent()) return;
        const history = await bridge.taskHistory();
        const owner = currentOwner();
        if (!owner) return;
        const matches = history.creativeTasks.filter(item => item.id === entry.taskId);
        const record = matches[0];
        if (matches.length !== 1 || record.mode !== entry.mode || record.accountId !== owner.id
          || !record.threadId?.trim() || !['unknown', 'failed'].includes(record.status)) throw error;
        const confirmed = window.confirm(`只读恢复账号「${accountLabel(owner)}」（${owner.id}）的原任务 ${record.id}？只检查原线程，不会重新提交。`);
        if (!isCurrent()) return;
        if (!confirmed) {
          status.textContent = '已取消只读恢复；没有重新提交。';
          return;
        }
        task = await bridge.recoverCreativeTask(entry.mode, entry.taskId);
      }
      if (!isCurrent()) return;
      const state = toTaskState(task, entry.mode, entry.taskId);
      if (state === 'unknown') throw new Error('任务编号或类型与本机记录不匹配');
      const updated: QueueEntry = {
        ...entry, status: state, updatedAt: Date.now(),
        safeMessage: state === 'processing' ? '原任务仍在处理中。' : state === 'failed' ? 'Muse 已确认任务失败；不会自动重发。' : null,
      };
      if (await persist(entry, updated, undefined, isCurrent) && isCurrent()) status.textContent = '已更新原任务状态；没有重新提交。';
    } catch {
      if (isCurrent()) status.textContent = '无法查询或本机运行时已无法恢复该任务；请在对应账号检查，不会重新提交。';
    } finally {
      if (activeQuery === request) finishQuery(!isCurrent());
    }
  }

  async function add(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!ready || busy || disposed) return;
    const mode = (form.elements.namedItem('mode') as HTMLSelectElement).value as CreativeMode;
    const accountId = (form.elements.namedItem('accountId') as HTMLSelectElement).value;
    const target = snapshot?.accounts.find(account => account.id === accountId);
    const authorized = (form.elements.namedItem('authorized') as HTMLInputElement).checked;
    const prompt = (form.elements.namedItem('prompt') as HTMLTextAreaElement).value.trim();
    const option = (form.elements.namedItem('option') as HTMLSelectElement).value;
    const durationRaw = Number((form.elements.namedItem('duration') as HTMLSelectElement | null)?.value ?? 8);
    const duration = mode === 'video' && Number.isInteger(durationRaw) && durationRaw !== 8 && durationRaw >= 4 && durationRaw <= 30 ? durationRaw : undefined;
    const runAtText = (form.elements.namedItem('runAt') as HTMLInputElement).value;
    const runAt = Date.parse(runAtText);
    if (!target) { status.textContent = '请选择仍存在的固定目标账号。'; return; }
    if (!prompt || prompt.length > MAX_PROMPT || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(prompt)
      || !allowedOption(mode, option) || !Number.isFinite(runAt) || runAt <= Date.now() || runAt > Date.now() + MAX_SCHEDULE_AHEAD) {
      status.textContent = '请输入有效提示词/规格，并选择未来 30 天内的本地时间。';
      return;
    }
    if (entries.length >= MAX_ITEMS) {
      status.textContent = '本机队列最多保存 20 项。';
      return;
    }
    busy = true;
    render();
    const timestamp = Date.now();
    const entry: QueueEntry = {
      id: crypto.randomUUID(), accountId, approval: null, mode, prompt, option, ...(duration !== undefined ? { duration } : {}), runAt, status: authorized ? 'scheduled' : 'pending', taskId: null,
      createdAt: timestamp, updatedAt: timestamp, safeMessage: null,
    };
    try {
      if (authorized) {
        if (!window.confirm(`预授权工作台运行期间到期只提交一次？\n${planPreview(entry, accountLabel(target))}\n结果未知时绝不自动重发。`)) return;
        entry.approval = await approvalScope(entry);
      }
      if (disposed) return;
      if (!await persist(null, entry, authorized ? 'approved' : 'created')) {
        if (!disposed) status.textContent = '计划时间已过或队列已满；没有保存。';
        return;
      }
      if (disposed) return;
      form.reset();
      status.textContent = '一次性队列项已持久保存。';
      schedule(entry);
    } catch {
      if (!disposed) status.textContent = '队列保存失败；没有提交生成任务。';
    } finally {
      busy = false;
      render();
    }
  }

  async function remove(id: string): Promise<void> {
    const item = entries.find(entry => entry.id === id);
    if (!item || busyIds.has(id) || disposed || item.status === 'submitting' || item.status === 'processing') return;
    const pending = item.status === 'pending' || item.status === 'scheduled' || item.status === 'missed';
    if (!window.confirm(pending ? '取消这项尚未提交的本机计划？' : '只移除这条本机队列记录？不会取消远端任务，也不会删除作品或任务历史。')) return;
    busyIds.add(id);
    render();
    try {
      if (!await persist(item, null, 'removed') || disposed) return;
      clearTimer(id);
      status.textContent = pending ? '尚未提交的队列项已取消。' : '已移除本机队列记录。';
    } catch {
      if (!disposed) status.textContent = '未能移除本机记录，原队列项已保留。';
    } finally {
      busyIds.delete(id);
      render();
    }
  }

  const submitHandler = (event: Event) => { void add(event as SubmitEvent); };
  const clickHandler = (event: Event) => {
    if (busy || disposed) return;
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.dataset.queueRun) void execute(button.dataset.queueRun, true);
    else if (button.dataset.queueCancel || button.dataset.queueRemove) void remove((button.dataset.queueCancel ?? button.dataset.queueRemove)!);
    else if (button.dataset.queueQuery) void query(button.dataset.queueQuery);
    else if (button.dataset.queueApprove) void decide(button.dataset.queueApprove, 'approved');
    else if (button.dataset.queueReject) void decide(button.dataset.queueReject, 'rejected');
    else if (button.dataset.queueRevoke) void decide(button.dataset.queueRevoke, 'revoked');
  };
  form.addEventListener('submit', submitHandler);
  element.addEventListener('click', clickHandler);

  return {
    element,
    update(next): void {
      if (disposed) return;
      const changed = snapshot?.accounts.length !== next?.accounts.length || next?.accounts.some((account, index) => account.id !== snapshot?.accounts[index]?.id || account.name !== snapshot?.accounts[index]?.name);
      snapshot = next;
      if (activeQuery && !queryOwner(activeQuery.accountId)) finishQuery(true);
      else if (changed) render();
    },
    start,
    async show(): Promise<void> {
      if (disposed) return;
      if (!host.contains(element)) finishQuery(true);
      shown = true;
      host.replaceChildren(element);
      render();
      await start();
    },
    hide(): void {
      shown = false;
      finishQuery(true);
    },
    dispose(): void {
      disposed = true;
      finishQuery(true);
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      form.removeEventListener('submit', submitHandler);
      element.removeEventListener('click', clickHandler);
      element.replaceChildren();
    },
  };
}
