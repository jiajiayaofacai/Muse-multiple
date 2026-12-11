// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBObjectStore as FakeStore } from 'fake-indexeddb';
import type { CreativeTask } from '../../contracts/creative';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import type { LocalQueueBridge } from './local-task-queue';

let host: HTMLDivElement;
let bridge: {
  generateImage: ReturnType<typeof vi.fn<LocalQueueBridge['generateImageForAccount']>>;
  generateVideo: ReturnType<typeof vi.fn<LocalQueueBridge['generateVideoForAccount']>>;
  creativeTask: ReturnType<typeof vi.fn<LocalQueueBridge['creativeTask']>>;
};
let pages: Array<{ dispose(): void }> = [];
const queued: CreativeTask = { id: '10000000-0000-4000-8000-000000000001', mode: 'image', status: 'queued', progress: 0, mediaUrl: null };
const videoQueued: CreativeTask = { id: '10000000-0000-4000-8000-000000000002', mode: 'video', status: 'queued', progress: 0, mediaUrl: null };
const accountA = '20000000-0000-4000-8000-000000000001';
const accountB = '20000000-0000-4000-8000-000000000002';
const workspace: WorkspaceSnapshot = {
  revision: 1, activeAccountId: accountA, gateStatus: 'synthetic',
  accounts: [{ id: accountA, name: '合成 A', note: '', lastUsedAt: 0 }, { id: accountB, name: '合成 B', note: '', lastUsedAt: 0 }],
  tabs: [], runtimes: [], diagnostics: [],
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
};
function localTime(timestamp: number): string {
  return new Date(timestamp - new Date(timestamp).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function fillForm(prompt: string, runAt: string, mode: 'image' | 'video' = 'image', authorized = true) {
  host.querySelector<HTMLSelectElement>('[name="accountId"]')!.value = accountA;
  host.querySelector<HTMLInputElement>('[name="authorized"]')!.checked = authorized;
  host.querySelector<HTMLSelectElement>('[name="mode"]')!.value = mode;
  host.querySelector<HTMLTextAreaElement>('[name="prompt"]')!.value = prompt;
  host.querySelector<HTMLInputElement>('[name="runAt"]')!.value = runAt;
  host.querySelector<HTMLSelectElement>('[name="option"]')!.value = mode === 'image' ? '1024x1024' : '16:9';
}
async function mount() {
  const { createLocalTaskQueue } = await import('./local-task-queue');
  const page = createLocalTaskQueue(host, { generateImageForAccount: bridge.generateImage, generateVideoForAccount: bridge.generateVideo, creativeTask: bridge.creativeTask });
  page.update(workspace);
  pages.push(page);
  await page.show();
  return page;
}
async function waitForQueue(count: number) {
  await vi.waitFor(() => expect(host.querySelectorAll('[data-queue-item]')).toHaveLength(count));
}
async function seedQueue(states: string[], runAt = 1): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('muse-multiple-local-task-queue');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('queue', 'readwrite');
      states.forEach((status, i) => tx.objectStore('queue').put({ id: `row-${i}`, mode: 'image', prompt: '本机测试', option: '1024x1024', runAt, status, taskId: null, createdAt: 1, updatedAt: 1, safeMessage: null }));
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('confirm', vi.fn(() => true));
  host = document.createElement('div');
  document.body.append(host);
  pages = [];
  bridge = {
    generateImage: vi.fn<LocalQueueBridge['generateImageForAccount']>().mockResolvedValue(queued),
    generateVideo: vi.fn<LocalQueueBridge['generateVideoForAccount']>().mockResolvedValue(videoQueued),
    creativeTask: vi.fn<LocalQueueBridge['creativeTask']>().mockResolvedValue({ ...queued, status: 'completed', progress: 100 }),
  };
});
afterEach(() => {
  for (const page of pages) page.dispose();
  pages = [];
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('本机一次性创意队列', () => {
  it('先持久保存未来任务；取消需确认且不提交生成', async () => {
    await mount();
    fillForm('合成提示词', localTime(Date.now() + 180_000));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(1);
    expect(host.textContent).toContain('已持久保存');
    host.querySelector<HTMLButtonElement>('[data-queue-cancel]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-queue-item]')).toBeNull());
    expect(bridge.generateImage).not.toHaveBeenCalled();
  });

  it('到期只提交一次；路由 show 不重置任务，处理中可手动查询', async () => {
    const page = await mount();
    vi.useFakeTimers();
    const target = Date.parse(localTime(Date.now() + 180_000));
    fillForm('一次提交', localTime(target));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(1);
    await vi.advanceTimersByTimeAsync(Math.max(1, target - Date.now() + 1));
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(host.textContent).toContain('处理中'));
    await page.show();
    expect(host.textContent).toContain('处理中');
    expect(host.querySelector('[data-queue-query]')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('[data-queue-query]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('已完成'));
    expect(bridge.creativeTask).toHaveBeenCalledExactlyOnceWith('image', queued.id);
    expect(bridge.generateImage).toHaveBeenCalledOnce();
  });

  it('定时器晚到十分钟后保留计划，须重新人工确认才执行', async () => {
    await mount();
    vi.useFakeTimers();
    const target = Date.parse(localTime(Date.now() + 180_000));
    fillForm('暂停后不自动提交', localTime(target));
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitForQueue(1);
    const remaining = target - Date.now();
    vi.setSystemTime(Date.now() + 600_000);
    await vi.advanceTimersByTimeAsync(remaining + 1);
    await vi.waitFor(() => expect(host.textContent).toContain('错过时间，需确认'));
    expect(bridge.generateImage).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    host.querySelector<HTMLButtonElement>('[data-queue-run]')!.click();
    expect(bridge.generateImage).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('[data-queue-run]')!.click();
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledExactlyOnceWith(accountA, '暂停后不自动提交', '1024x1024'));
  });

  it('忙碌时保留到期调度并重试，不把任务标成错过或丢弃', async () => {
    let releaseFirst!: (task: CreativeTask) => void;
    bridge.generateImage.mockImplementationOnce(() => new Promise(resolve => { releaseFirst = resolve; }));
    bridge.generateImage.mockResolvedValueOnce({ ...queued, id: '10000000-0000-4000-8000-000000000003' });
    await mount();
    vi.useFakeTimers();
    const target = Date.parse(localTime(Date.now() + 180_000));
    fillForm('第一项', localTime(target));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(1);
    fillForm('第二项', localTime(target));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(2);
    await vi.advanceTimersByTimeAsync(Math.max(1, target - Date.now() + 1));
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledOnce());
    expect(host.textContent).not.toContain('错过时间');
    releaseFirst(queued);
    await vi.waitFor(() => expect(host.textContent).toContain('处理中'));
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledTimes(2));
  });

  it('原生明确 creative_busy 尚未提交时保留原授权并延后重试', async () => {
    bridge.generateImage.mockRejectedValueOnce({ code: 'creative_busy', retryable: true });
    await mount();
    vi.useFakeTimers();
    const target = Date.parse(localTime(Date.now() + 180_000));
    fillForm('原账号忙碌等待', localTime(target));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(1);
    await vi.advanceTimersByTimeAsync(Math.max(1, target - Date.now() + 1));
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(host.textContent).toContain('账号忙碌，尚未提交'));
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledTimes(2));
    expect(bridge.generateImage.mock.calls[0]).toEqual(bridge.generateImage.mock.calls[1]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(bridge.generateImage).toHaveBeenCalledTimes(2);
  });

  it('其他原生或网络拒绝仍为未知，不套用忙碌重试', async () => {
    bridge.generateImage.mockRejectedValueOnce({ code: 'network_unknown', retryable: true });
    await mount();
    vi.useFakeTimers();
    const target = Date.parse(localTime(Date.now() + 180_000));
    fillForm('不确定不重发', localTime(target));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(1);
    await vi.advanceTimersByTimeAsync(Math.max(1, target - Date.now() + 1));
    await vi.waitFor(() => expect(host.textContent).toContain('提交结果未知'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bridge.generateImage).toHaveBeenCalledOnce();
  });

  it('冷启动保留旧计划但不再执行无目标计划，submitting 保守转未知', async () => {
    await mount();
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('muse-multiple-local-task-queue');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('queue', 'readwrite');
      const store = transaction.objectStore('queue');
      store.put({ id: 'stuck', mode: 'image', prompt: '不重发', option: '1024x1024', runAt: 1, status: 'submitting', taskId: null, createdAt: 1, updatedAt: 1, safeMessage: null });
      store.put({ id: 'expired', mode: 'video', prompt: '需确认', option: '16:9', runAt: 1, status: 'scheduled', taskId: null, createdAt: 1, updatedAt: 1, safeMessage: null });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
    const next = await mount();
    await vi.waitFor(() => expect(host.querySelector('[data-queue-item="stuck"]')?.textContent).toContain('结果未知'));
    expect(host.querySelector('[data-queue-run="expired"]')).toBeNull();
    expect(host.querySelector('[data-queue-item="expired"]')?.textContent).toContain('旧计划无固定目标账号');
    expect(bridge.generateImage).not.toHaveBeenCalled();
    expect(bridge.generateVideo).not.toHaveBeenCalled();
    expect(host.querySelector('[data-queue-run="stuck"]')).toBeNull();
    next.dispose();
  });

  it('提交结果未知或超时后不自动重发', async () => {
    bridge.generateImage.mockRejectedValueOnce(new Error('offline'));
    await mount();
    vi.useFakeTimers();
    let runAt = localTime(Date.now() + 180_000);
    fillForm('offline', runAt);
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(1);
    let target = Date.parse(runAt);
    await vi.advanceTimersByTimeAsync(Math.max(1, target - Date.now() + 1));
    await vi.waitFor(() => expect(host.textContent).toContain('结果未知'));
    expect(host.querySelector('[data-queue-run]')).toBeNull();
    expect(bridge.generateImage).toHaveBeenCalledOnce();

    let resolveLate!: (task: CreativeTask) => void;
    const lateTask: CreativeTask = { ...queued, id: '10000000-0000-4000-8000-000000000004' };
    bridge.generateImage.mockImplementationOnce(() => new Promise<CreativeTask>(resolve => { resolveLate = resolve; }));
    runAt = localTime(Date.now() + 180_000);
    fillForm('timeout', runAt);
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(2);
    target = Date.parse(runAt);
    await vi.advanceTimersByTimeAsync(Math.max(1, target - Date.now() + 1));
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(120_000);
    await vi.waitFor(() => expect(host.textContent).toContain('超时'));
    resolveLate(lateTask);
    await vi.waitFor(() => expect(host.textContent).toContain('较晚收到原请求响应'));
    bridge.creativeTask.mockResolvedValueOnce({ ...lateTask, status: 'completed', progress: 100 });
    host.querySelector<HTMLButtonElement>('[data-queue-query]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('已完成'));
    expect(bridge.creativeTask).toHaveBeenCalledExactlyOnceWith('image', lateTask.id);
    expect(bridge.generateImage).toHaveBeenCalledTimes(2);
  });

  it('拒绝未来范围外/非法提示词，取消确认可拒绝，查询故障不重发', async () => {
    await mount();
    fillForm('bad\u0001prompt', localTime(Date.now() + 60_000));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(host.textContent).toContain('未来 30 天');
    fillForm('far future', localTime(Date.now() + 31 * 24 * 60 * 60_000));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(host.querySelectorAll('[data-queue-item]')).toHaveLength(0);
    fillForm('manual', localTime(Date.now() + 60_000));
    host.querySelector<HTMLFormElement>('[data-queue-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForQueue(1);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    host.querySelector<HTMLButtonElement>('[data-queue-cancel]')!.click();
    expect(host.querySelector('[data-queue-item]')).not.toBeNull();
    expect(bridge.generateImage).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>('[data-queue-run]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-queue-query]')).not.toBeNull());
    bridge.creativeTask.mockRejectedValueOnce(new Error('runtime closed'));
    host.querySelector<HTMLButtonElement>('[data-queue-query]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('无法查询'));
    expect(bridge.generateImage).toHaveBeenCalledOnce();
  });

  it('满队列可取消错过的计划并仅移除选定的本机记录', async () => {
    (await mount()).dispose();
    await seedQueue(['scheduled', 'failed', 'unknown', ...Array<string>(17).fill('completed')]);
    const page = await mount();
    expect(host.querySelector<HTMLButtonElement>('[data-queue-add]')!.disabled).toBe(true);
    host.querySelector<HTMLButtonElement>('[data-queue-cancel="row-0"]')!.click();
    await waitForQueue(19);
    expect(host.querySelector<HTMLButtonElement>('[data-queue-add]')!.disabled).toBe(false);
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    host.querySelector<HTMLButtonElement>('[data-queue-remove="row-2"]')!.click();
    expect(host.querySelector('[data-queue-item="row-2"]')).not.toBeNull();
    for (const [i, remaining] of [[1, 18], [2, 17], [3, 16]]) {
      host.querySelector<HTMLButtonElement>(`[data-queue-remove="row-${i}"]`)!.click();
      await waitForQueue(remaining);
    }
    page.dispose();
    await mount();
    await waitForQueue(16);
    expect(bridge.generateImage).not.toHaveBeenCalled();
    expect(bridge.creativeTask).not.toHaveBeenCalled();
  });

  it('领取事务被中止时保留计划且不调用生成接口', async () => {
    const page = await mount();
    fillForm('事务未提交', localTime(Date.now() + 180_000));
    host.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitForQueue(1);
    const put = FakeStore.prototype.put;
    vi.spyOn(FakeStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key);
      this.transaction.abort();
      return request;
    });
    host.querySelector<HTMLButtonElement>('[data-queue-run]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('没有发送生成请求'));
    page.dispose();
    await mount();
    expect(host.querySelector('[data-queue-item]')?.textContent).toContain('待执行');
    expect(bridge.generateImage).not.toHaveBeenCalled();
  });

  it('领取计划期间关闭控制器不会发起生成请求', async () => {
    const page = await mount();
    fillForm('关闭前未发送', localTime(Date.now() + 180_000));
    host.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitForQueue(1);
    host.querySelector<HTMLButtonElement>('[data-queue-run]')!.click();
    page.dispose();
    await mount();
    expect(host.querySelector('[data-queue-item]')?.textContent).toMatch(/错过时间|结果未知/);
    expect(bridge.generateImage).not.toHaveBeenCalled();
  });

  it('两个控制器同时触发同一计划时只有一次提交', async () => {
    const first = await mount();
    fillForm('仅一次', localTime(Date.now() + 180_000));
    host.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitForQueue(1);
    const second = await mount();
    first.element.querySelector<HTMLButtonElement>('[data-queue-run]')!.click();
    second.element.querySelector<HTMLButtonElement>('[data-queue-run]')!.click();
    await vi.waitFor(() => expect(first.element.querySelector('[data-queue-query]') || second.element.querySelector('[data-queue-query]')).not.toBeNull());
    expect(bridge.generateImage).toHaveBeenCalledOnce();
  });

  it('两个控制器同时申请最后一个名额，持久队列仍最多 20 项', async () => {
    (await mount()).dispose();
    await seedQueue(Array<string>(19).fill('completed'));
    const first = await mount();
    const when = localTime(Date.now() + 180_000);
    fillForm('抢占名额 A', when);
    const second = await mount();
    fillForm('抢占名额 B', when);
    first.element.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    second.element.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect([first, second].every(p => !p.element.querySelector('[data-queue-status]')!.textContent!.includes('已载入'))).toBe(true));
    const saved = [first, second].filter(p => p.element.querySelector('[data-queue-status]')!.textContent!.includes('已持久保存'));
    expect(saved).toHaveLength(1);
    first.dispose();
    second.dispose();
    await mount();
    await waitForQueue(20);
    expect(bridge.generateImage).not.toHaveBeenCalled();
  });

  it('固定目标不会随活动账号切换，审计不保存提示词或账号', async () => {
    const page = await mount();
    vi.useFakeTimers();
    const time = localTime(Date.now() + 180_000);
    fillForm('仅供 A 的合成提示', time);
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitForQueue(1);
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('1024x1024'));
    page.update({ ...workspace, revision: 2, activeAccountId: accountB });
    await vi.advanceTimersByTimeAsync(Date.parse(time) - Date.now() + 1);
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledExactlyOnceWith(accountA, '仅供 A 的合成提示', '1024x1024'));
    await vi.waitFor(() => expect(host.querySelector('[data-queue-audit]')?.textContent).toContain('已领取'));
    const audit = host.querySelector('[data-queue-audit]')!.textContent;
    expect(audit).not.toContain(accountA);
    expect(audit).not.toContain('仅供 A 的合成提示');
  });

  it('没有授权、明确拒绝或撤销的计划均不自动执行', async () => {
    await mount();
    vi.useFakeTimers();
    const time = localTime(Date.now() + 180_000);
    for (const [prompt, automatic] of [['待批准', false], ['待拒绝', false], ['待撤销', true]] as const) {
      fillForm(prompt, time, 'image', automatic);
      host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(host.querySelectorAll('[data-queue-item] p')).toContainEqual(expect.objectContaining({ textContent: prompt })));
    }
    const items = [...host.querySelectorAll('[data-queue-item]')];
    items.find(item => item.textContent!.includes('待拒绝'))!.querySelector<HTMLButtonElement>('[data-queue-reject]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-queue-audit]')?.textContent).toContain('已拒绝'));
    [...host.querySelectorAll('[data-queue-item]')].find(item => item.textContent!.includes('待撤销'))!.querySelector<HTMLButtonElement>('[data-queue-revoke]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-queue-audit]')?.textContent).toContain('已撤销'));
    await vi.advanceTimersByTimeAsync(Date.parse(time) - Date.now() + 1);
    expect(bridge.generateImage).not.toHaveBeenCalled();
  });

  it('批准后改动已存提示词，即使时间戳未变也不能领取', async () => {
    await mount();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const time = localTime(Date.now() + 180_000);
    fillForm('原批准内容', time);
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await waitForQueue(1);
    const id = host.querySelector<HTMLElement>('[data-queue-item]')!.dataset.queueItem!;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('muse-multiple-local-task-queue');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('queue', 'readwrite');
        const store = tx.objectStore('queue');
        const request = store.get(id);
        request.onsuccess = () => { store.put({ ...request.result, prompt: '已更改内容' }); };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
    await vi.advanceTimersByTimeAsync(Date.parse(time) - Date.now() + 1);
    await vi.waitFor(() => expect(host.textContent).toContain('队列记录已变化'));
    expect(bridge.generateImage).not.toHaveBeenCalled();
  });
});
