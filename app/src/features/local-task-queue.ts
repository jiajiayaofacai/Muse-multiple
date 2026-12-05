import type { CreativeMode, CreativeTask } from '../../contracts/creative';
import { escapeHtml as esc } from '../ui/markup';
import './local-task-queue.css';

export type QueueState = 'scheduled' | 'submitting' | 'processing' | 'completed' | 'failed' | 'unknown' | 'missed';
export interface QueueEntry {
  id: string;
  mode: CreativeMode;
  prompt: string;
  option: string;
  runAt: number;
  status: QueueState;
  taskId: string | null;
  createdAt: number;
  updatedAt: number;
  safeMessage: string | null;
}
export interface LocalQueueBridge {
  generateImage(prompt: string, size: string): Promise<CreativeTask>;
  generateVideo(prompt: string, aspectRatio: string): Promise<CreativeTask>;
  creativeTask(mode: CreativeMode, id: string): Promise<CreativeTask>;
}
export interface LocalTaskQueueController {
  element: HTMLElement;
  start(): Promise<void>;
  show(): Promise<void>;
  dispose(): void;
}

const DATABASE = 'muse-multiple-local-task-queue';
const STORE = 'queue';
const MAX_ITEMS = 20;
const MAX_PROMPT = 4000;
const MAX_SCHEDULE_AHEAD = 30 * 24 * 60 * 60_000;
const SUBMIT_TIMEOUT = 120_000;
const BUSY_RETRY = 5_000;
let database: IDBDatabase | null = null;
let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('本机队列存储不可用'));
  if (database) return Promise.resolve(database);
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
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
function readAll(db: IDBDatabase): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as unknown[]);
    request.onerror = () => reject(request.error ?? new Error('读取队列失败'));
  });
}
function changeEntry(db: IDBDatabase, before: QueueEntry | null, after: QueueEntry | null): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    let changed = false;
    // Check and mutate under the same store lock; success means the transaction committed.
    tx.oncomplete = () => resolve(changed);
    tx.onabort = () => reject(tx.error ?? new Error('保存队列失败'));
    if (before) {
      const read = store.get(before.id);
      read.onsuccess = () => {
        const current: unknown = read.result;
        if (!validEntry(current) || current.status !== before.status || current.taskId !== before.taskId || current.updatedAt !== before.updatedAt) return;
        if (after) store.put(after);
        else store.delete(before.id);
        changed = true;
      };
    } else if (after) {
      const count = store.count();
      count.onsuccess = () => {
        if (count.result >= MAX_ITEMS) return;
        store.add(after);
        changed = true;
      };
    }
  });
}
function allowedOption(mode: CreativeMode, option: string): boolean {
  return mode === 'image'
    ? ['1024x1024', '1536x1024', '1024x1536'].includes(option)
    : ['16:9', '1:1', '9:16'].includes(option);
}
function validEntry(value: unknown): value is QueueEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).sort().join(',') !== 'createdAt,id,mode,option,prompt,runAt,safeMessage,status,taskId,updatedAt'
    || typeof item.id !== 'string' || !item.id || item.id.length > 64
    || (item.mode !== 'image' && item.mode !== 'video')
    || typeof item.prompt !== 'string' || !item.prompt.trim() || item.prompt.length > MAX_PROMPT
    || typeof item.option !== 'string' || !allowedOption(item.mode, item.option)
    || !Number.isSafeInteger(item.runAt) || !Number.isSafeInteger(item.createdAt) || !Number.isSafeInteger(item.updatedAt)
    || !['scheduled', 'submitting', 'processing', 'completed', 'failed', 'unknown', 'missed'].includes(String(item.status))
    || (item.taskId !== null && (typeof item.taskId !== 'string' || item.taskId.length > 64))
    || (item.safeMessage !== null && (typeof item.safeMessage !== 'string' || item.safeMessage.length > 200))) return false;
  return true;
}
const stateLabel: Record<QueueState, string> = {
  scheduled: '待执行',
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
  element.innerHTML = `<header><div><span class="eyebrow">LOCAL SCHEDULER</span><h1>本机定时队列</h1><p>只在工作台运行期间触发。重启不会补跑或重发未知任务。</p></div><span data-queue-status role="status" aria-live="polite"></span></header>
    <form data-queue-form><label>类型<select name="mode"><option value="image">图片</option><option value="video">视频</option></select></label><label>提示词<textarea name="prompt" maxlength="4000" required></textarea></label><label>规格<select name="option"><option value="1024x1024">图片 1:1</option><option value="1536x1024">图片 3:2</option><option value="1024x1536">图片 2:3</option><option value="16:9">视频 16:9</option><option value="1:1">视频 1:1</option><option value="9:16">视频 9:16</option></select></label><label>执行时间（本地）<input type="datetime-local" name="runAt" required></label><button type="submit" data-queue-add>加入一次性队列</button></form>
    <div class="queue-list" data-queue-list></div>`;
  const status = element.querySelector<HTMLElement>('[data-queue-status]')!;
  const listNode = element.querySelector<HTMLElement>('[data-queue-list]')!;
  const form = element.querySelector<HTMLFormElement>('[data-queue-form]')!;
  const addButton = element.querySelector<HTMLButtonElement>('[data-queue-add]')!;
  let entries: QueueEntry[] = [];
  let ready = false;
  let busy = false;
  let disposed = false;
  let loaded = false;
  let initialization: Promise<void> | null = null;
  const timers = new Map<string, number>();

  function render(): void {
    if (disposed) return;
    listNode.innerHTML = entries.slice().sort((a, b) => a.runAt - b.runAt).map(item => {
      const needsCheck = item.status === 'processing' || (item.status === 'unknown' && !!item.taskId);
      const canRun = item.status === 'scheduled' || item.status === 'missed';
      const id = esc(item.id);
      const disabled = busy ? 'disabled' : '';
      const actions = [
        canRun ? `<button type="button" data-queue-run="${id}" ${disabled}>${item.status === 'missed' ? '确认现在执行' : '现在执行'}</button><button type="button" data-queue-cancel="${id}" ${disabled}>取消</button>` : '',
        needsCheck ? `<button type="button" data-queue-query="${id}" ${disabled}>手动查询</button>` : '',
        !canRun && item.status !== 'submitting' && item.status !== 'processing' ? `<button type="button" data-queue-remove="${id}" ${disabled}>移除本机记录</button>` : '',
      ].join('');
      return `<article data-queue-item="${id}"><div><strong>${esc(item.mode === 'image' ? '图片' : '视频')} · ${esc(stateLabel[item.status])}</strong><p>${esc(item.prompt)}</p><small>${esc(new Date(item.runAt).toLocaleString('zh-CN'))}${item.safeMessage ? ` · ${esc(item.safeMessage)}` : ''}</small></div><div class="queue-actions">${actions}</div></article>`;
    }).join('') || '<p class="queue-empty">本机队列为空。</p>';
    addButton.disabled = !ready || busy || entries.length >= MAX_ITEMS;
  }

  function clearTimer(id: string): void {
    const timer = timers.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.delete(id);
    }
  }

  async function persist(before: QueueEntry | null, after: QueueEntry | null): Promise<boolean> {
    const db = await openDatabase();
    const changed = await changeEntry(db, before, after);
    if (disposed) return changed;
    if (!changed) {
      entries = (await readAll(db)).filter(validEntry).slice(0, MAX_ITEMS);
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
    if (!ready || disposed || entry.status !== 'scheduled') return;
    const delay = delayOverride ?? entry.runAt - Date.now();
    timers.set(entry.id, window.setTimeout(() => {
      timers.delete(entry.id);
      if (disposed) return;
      const current = entries.find(item => item.id === entry.id);
      if (!current || current.status !== 'scheduled') return;
      if (Date.now() < current.runAt) schedule(current);
      else if (busy) schedule(current, BUSY_RETRY);
      else void execute(current.id, false);
    }, Math.max(1, Math.min(delay, 2_000_000_000))));
  }

  async function loadOnce(): Promise<void> {
    busy = true;
    render();
    try {
      const db = await openDatabase();
      const stored = await readAll(db);
      const valid = stored.filter(validEntry).slice(0, MAX_ITEMS);
      const now = Date.now();
      let recovering = false;
      for (const item of valid) {
        let next = item;
        if (item.status === 'submitting' || item.status === 'processing') {
          next = { ...item, status: 'unknown', updatedAt: now, safeMessage: item.taskId
            ? '应用重启后状态需要手动查询；不会重新提交。'
            : '应用重启后提交结果无法确认；请在对应账号检查，不会重新提交。' };
        } else if (item.status === 'scheduled' && item.runAt <= now) {
          next = { ...item, status: 'missed', updatedAt: now, safeMessage: '应用未运行到预定时间；需人工确认，不自动补跑。' };
        }
        if (next !== item) {
          await changeEntry(db, item, next);
          recovering = true;
        }
      }
      const recovered = recovering ? (await readAll(db)).filter(validEntry).slice(0, MAX_ITEMS) : valid;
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
    if (!entry || busy || disposed || !ready || !(entry.status === 'scheduled' || (manual && entry.status === 'missed'))) return;
    if (manual && !window.confirm('现在向 Muse 提交这项创意任务一次？提交后状态不明时不会自动重发。')) return;
    clearTimer(id);
    if (activeCount() >= 2) {
      status.textContent = '当前有两项创意任务未确认结束；队列保留并稍后重试，不会丢弃。';
      schedule(entry, BUSY_RETRY);
      return;
    }
    busy = true;
    const submitting: QueueEntry = {
      ...entry,
      status: 'submitting',
      updatedAt: Date.now(),
      safeMessage: '任务只会提交一次；未知结果不会自动重发。',
    };
    try {
      if (!await persist(entry, submitting) || disposed) {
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
        ? bridge.generateImage(entry.prompt, entry.option)
        : bridge.generateVideo(entry.prompt, entry.option);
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
      await setUnknown(submitting, timedOut
        ? '等待原提交响应超时；结果未知，请在对应账号检查。不会自动重发。'
        : '提交结果未知；请在对应账号检查，不会自动重发。');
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


  async function query(id: string): Promise<void> {
    const entry = entries.find(item => item.id === id);
    if (!entry || busy || disposed || !entry.taskId || !(entry.status === 'processing' || entry.status === 'unknown')) return;
    busy = true;
    status.textContent = '正在查询已有任务状态；不会重新提交。';
    render();
    try {
      const task = await bridge.creativeTask(entry.mode, entry.taskId);
      const state = toTaskState(task, entry.mode, entry.taskId);
      if (state === 'unknown') throw new Error('任务编号或类型与本机记录不匹配');
      if (!await persist(entry, { ...entry, status: state, updatedAt: Date.now(), safeMessage: state === 'processing' ? '原任务仍在处理中。' : state === 'failed' ? 'Muse 已确认任务失败；不会自动重发。' : null })) return;
      if (!disposed) status.textContent = '已更新原任务状态；没有重新提交。';
    } catch {
      if (!disposed) status.textContent = '无法查询或本机运行时已无法恢复该任务；请在对应账号检查，不会重新提交。';
    } finally {
      busy = false;
      render();
    }
  }

  async function add(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!ready || busy || disposed) return;
    const mode = (form.elements.namedItem('mode') as HTMLSelectElement).value as CreativeMode;
    const prompt = (form.elements.namedItem('prompt') as HTMLTextAreaElement).value.trim();
    const option = (form.elements.namedItem('option') as HTMLSelectElement).value;
    const runAtText = (form.elements.namedItem('runAt') as HTMLInputElement).value;
    const runAt = Date.parse(runAtText);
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
      id: crypto.randomUUID(), mode, prompt, option, runAt, status: 'scheduled', taskId: null,
      createdAt: timestamp, updatedAt: timestamp, safeMessage: null,
    };
    try {
      if (!await persist(null, entry)) {
        if (!disposed) status.textContent = '本机队列最多保存 20 项，请先移除不再需要的记录。';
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
    if (!item || busy || disposed || item.status === 'submitting' || item.status === 'processing') return;
    const pending = item.status === 'scheduled' || item.status === 'missed';
    if (!window.confirm(pending ? '取消这项尚未提交的本机计划？' : '只移除这条本机队列记录？不会取消远端任务，也不会删除作品或任务历史。')) return;
    busy = true;
    render();
    try {
      if (!await persist(item, null) || disposed) return;
      clearTimer(id);
      status.textContent = pending ? '尚未提交的队列项已取消。' : '已移除本机队列记录。';
    } catch {
      if (!disposed) status.textContent = '未能移除本机记录，原队列项已保留。';
    } finally {
      busy = false;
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
  };
  form.addEventListener('submit', submitHandler);
  element.addEventListener('click', clickHandler);

  return {
    element,
    start,
    async show(): Promise<void> {
      if (disposed) return;
      host.replaceChildren(element);
      render();
      await start();
    },
    dispose(): void {
      disposed = true;
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
      form.removeEventListener('submit', submitHandler);
      element.removeEventListener('click', clickHandler);
      element.replaceChildren();
    },
  };
}
