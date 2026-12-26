// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTaskHistoryPage } from './task-history';
import type { AccountDto } from '../../contracts/workspace';
import type { TaskHistorySnapshot } from '../../contracts/task-history';

const accounts: AccountDto[] = [
  { id: 'account-a', name: 'Alpha', note: '', lastUsedAt: 0 },
  { id: 'account-b', name: 'Beta', note: '', lastUsedAt: 0 },
];
const snapshot: TaskHistorySnapshot = {
  revision: 1,
  downloads: [
    { id: 'd1', accountId: 'account-a', fileName: 'safe.pdf', state: 'saved', createdAt: 1, updatedAt: 2 },
    { id: 'd2', accountId: 'account-b', fileName: '<img src=x>', state: 'unknown', createdAt: 3, updatedAt: 3 },
  ],
  creativeTasks: [
    { id: 'c1', accountId: 'account-a', mode: 'video', status: 'unknown', createdAt: 4, updatedAt: 5, fileName: null, safeMessage: '需要手动检查' },
    { id: 'c2', accountId: 'account-b', mode: 'image', status: 'processing', createdAt: 6, updatedAt: 7, fileName: null, safeMessage: null },
    { id: 'c3', accountId: 'account-a', mode: 'image', status: 'saved', createdAt: 8, updatedAt: 9, fileName: 'result.png', safeMessage: null },
  ],
};
const bridge = {
  taskHistory: vi.fn(async () => snapshot),
  openDownloadLocation: vi.fn(async (_id: string) => {}),
  recoverCreativeTask: vi.fn(async (_mode: string, _id: string) => {}),
  saveCreativeResult: vi.fn(async (_mode: string, _id: string) => 'synthetic.png'),
};
let host: HTMLDivElement;
let page: ReturnType<typeof createTaskHistoryPage> | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('confirm', vi.fn(() => false));
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  page?.dispose();
  page = undefined;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(onActivate = vi.fn()) {
  page = createTaskHistoryPage(host, bridge, onActivate);
  await page.show(accounts);
  return onActivate;
}

describe('本机下载与创意任务历史', () => {
  it('按账号显示安全名称与未知状态，不把未知误报为失败或渲染 HTML', async () => {
    await mount();
    expect(host.querySelectorAll('[data-history-download]')).toHaveLength(2);
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('[data-history-download="d2"]')?.textContent).toContain('结果未知');
    expect(host.querySelector('[data-history-download="d2"]')?.textContent).not.toContain('失败');
    expect(host.querySelector('[data-history-task="c1"]')?.textContent).toContain('需要手动检查');
    expect(host.querySelector('[data-history-task="c1"]')?.textContent).toContain('打开账号检查');
    expect(host.querySelector('[data-query-task]')).toBeNull();
  });

  it('只用记录 ID 打开已保存下载/创意文件，unknown 不可打开', async () => {
    await mount();
    host.querySelector<HTMLButtonElement>('[data-open-record="d1"]')!.click();
    await vi.waitFor(() => expect(bridge.openDownloadLocation).toHaveBeenCalledExactlyOnceWith('d1'));
    expect(host.querySelector('[data-open-record="d2"]')).toBeNull();
    await vi.waitFor(() => expect(host.querySelector<HTMLButtonElement>('[data-open-record="c3"]')?.disabled).toBe(false));
    host.querySelector<HTMLButtonElement>('[data-open-record="c3"]')!.click();
    await vi.waitFor(() => expect(bridge.openDownloadLocation).toHaveBeenCalledTimes(2));
    expect(bridge.openDownloadLocation.mock.calls.map(call => call[0])).toEqual(['d1', 'c3']);
  });

  it('刷新只替换状态快照；打开账号检查不提交任务', async () => {
    const onActivate = await mount();
    const newer: TaskHistorySnapshot = { ...snapshot, revision: 2, creativeTasks: [{ ...snapshot.creativeTasks[0]!, status: 'failed', safeMessage: '已确认失败' }] };
    bridge.taskHistory.mockResolvedValueOnce(newer);
    host.querySelector<HTMLButtonElement>('[data-history-refresh]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-history-task="c1"]')?.textContent).toContain('失败'));
    host.querySelector<HTMLButtonElement>('[data-activate-history="account-a"]')!.click();
    expect(onActivate).toHaveBeenCalledExactlyOnceWith('account-a');
    expect(bridge.taskHistory).toHaveBeenCalledTimes(2);
  });

  it('读取失败保留空状态，打开文件失败显示安全提示，筛选无结果正常', async () => {
    bridge.taskHistory.mockRejectedValueOnce(new Error('sensitive-path'));
    await mount();
    expect(host.textContent).toContain('读取任务记录失败');
    expect(host.querySelector('img')).toBeNull();
    bridge.taskHistory.mockResolvedValueOnce(snapshot);
    host.querySelector<HTMLButtonElement>('[data-history-refresh]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-history-download="d1"]')).not.toBeNull());
    const filter = host.querySelector<HTMLInputElement>('[data-history-filter]')!;
    filter.value = 'does-not-exist';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(host.textContent).toContain('没有下载记录');
    expect(host.textContent).toContain('没有创意任务记录');
    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    bridge.openDownloadLocation.mockRejectedValueOnce(new Error('path'));
    host.querySelector<HTMLButtonElement>('[data-open-record="d1"]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('位置已失效'));
  });

  it('销毁页面后忽略尚未返回的历史快照', async () => {
    let resolve!: (value: TaskHistorySnapshot) => void;
    bridge.taskHistory.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    page = createTaskHistoryPage(host, bridge, vi.fn());
    const pending = page.show(accounts);
    page.dispose();
    resolve(snapshot);
    await pending;
    expect(host.textContent).toBe('');
  });

  it('保存已完成时，随后读取历史失败只提示刷新记录', async () => {
    bridge.taskHistory.mockResolvedValueOnce({ ...snapshot, creativeTasks: [{ ...snapshot.creativeTasks[0], status: 'completed' }] });
    await mount();
    bridge.taskHistory.mockRejectedValueOnce(new Error('read failed'));
    host.querySelector<HTMLButtonElement>('[data-save-record="c1"]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('已保存原任务结果。 记录刷新失败'));
    expect(bridge.saveCreativeResult).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain('未能保存');
  });

  it('保存期间切走再返回不重复保存，旧结果不触发额外刷新', async () => {
    const completed: TaskHistorySnapshot = { ...snapshot, creativeTasks: [{ ...snapshot.creativeTasks[0], status: 'completed' }] };
    bridge.taskHistory.mockResolvedValueOnce(completed).mockResolvedValueOnce(completed);
    let finish!: (name: string) => void;
    bridge.saveCreativeResult.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    await mount();
    const save = () => host.querySelector<HTMLButtonElement>('[data-save-record="c1"]')!;
    save().click();
    page!.hide();
    await page!.show(accounts);
    expect(save().disabled).toBe(true);
    save().click();
    finish('synthetic.png');
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    expect(bridge.saveCreativeResult).toHaveBeenCalledOnce();
    expect(bridge.taskHistory).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('已读取本机记录');
  });

  it('原任务恢复命令在销毁后返回时，停止后续历史读取', async () => {
    bridge.taskHistory.mockResolvedValueOnce({ ...snapshot, creativeTasks: [{ ...snapshot.creativeTasks[0], threadId: 'original' }] });
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    bridge.recoverCreativeTask.mockReturnValueOnce(pending);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount();
    host.querySelector<HTMLButtonElement>('[data-recover-record="c1"]')!.click();
    expect(bridge.recoverCreativeTask).toHaveBeenCalledOnce();
    page!.dispose();
    finish();
    await pending;
    expect(bridge.taskHistory).toHaveBeenCalledOnce();
  });

  it('离开再进入历史页后，前次刷新结果不能覆盖新记录', async () => {
    let finish!: (value: TaskHistorySnapshot) => void;
    bridge.taskHistory.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    page = createTaskHistoryPage(host, bridge, vi.fn());
    const stale = page.show(accounts);
    page.hide();
    bridge.taskHistory.mockResolvedValueOnce({ revision: 2, downloads: [], creativeTasks: [] });
    await page.show(accounts);
    finish(snapshot);
    await stale;
    expect(bridge.taskHistory).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('已读取本机记录 · 0 条');
    expect(host.querySelector('[data-history-task]')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('[data-history-refresh]')!.disabled).toBe(false);
  });

  it('仅有原线程的未知任务可以手动只读恢复；取消不调用命令', async () => {
    bridge.taskHistory.mockResolvedValueOnce({ ...snapshot, creativeTasks: [{ ...snapshot.creativeTasks[0], threadId: 'original-thread' }, snapshot.creativeTasks[1]] });
    await mount();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    host.querySelector<HTMLButtonElement>('[data-recover-record="c1"]')!.click();
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0][0]).toContain('Alpha');
    expect(confirm.mock.calls[0][0]).toContain('c1');
    expect(bridge.recoverCreativeTask).not.toHaveBeenCalled();
    expect(host.querySelector('[data-recover-record="c2"]')).toBeNull();
  });

  it('恢复只转发原模式和本机任务ID；忙碌阻止重复，返回后不宣称已完成', async () => {
    bridge.taskHistory.mockResolvedValueOnce({ ...snapshot, creativeTasks: [{ ...snapshot.creativeTasks[0], threadId: 'original-thread' }] });
    await mount();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let resolve!: () => void;
    bridge.recoverCreativeTask.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
    const button = host.querySelector<HTMLButtonElement>('[data-recover-record="c1"]')!;
    button.click(); button.click();
    expect(bridge.recoverCreativeTask).toHaveBeenCalledExactlyOnceWith('video', 'c1');
    resolve();
    await vi.waitFor(() => expect(host.textContent).toContain('已启动只读恢复'));
    expect(host.textContent).toContain('不会重新提交');
  });

  it('完成的原任务可保存；失败只显示安全摘要，销毁期间的确认不继续', async () => {
    bridge.taskHistory.mockResolvedValueOnce({ ...snapshot, creativeTasks: [{ ...snapshot.creativeTasks[0], status: 'completed', threadId: 'original-thread' }] });
    await mount();
    bridge.saveCreativeResult.mockRejectedValueOnce(new Error('secret-file-path'));
    host.querySelector<HTMLButtonElement>('[data-save-record="c1"]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('未能保存'));
    expect(host.textContent).not.toContain('secret-file-path');
    expect(bridge.saveCreativeResult).toHaveBeenCalledExactlyOnceWith('video', 'c1');
    bridge.taskHistory.mockResolvedValueOnce({ ...snapshot, creativeTasks: [{ ...snapshot.creativeTasks[0], threadId: 'original-thread' }] });
    host.querySelector<HTMLButtonElement>('[data-history-refresh]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-recover-record="c1"]')).not.toBeNull());
    vi.spyOn(window, 'confirm').mockImplementation(() => { page!.dispose(); return true; });
    host.querySelector<HTMLButtonElement>('[data-recover-record="c1"]')!.click();
    expect(bridge.recoverCreativeTask).not.toHaveBeenCalled();
  });

  it('恢复启动后若仍处于处理中，自动轮询历史直到完成并支持停止', async () => {
    vi.useFakeTimers();
    const recoveringSnapshot: TaskHistorySnapshot = {
      ...snapshot,
      creativeTasks: [{ ...snapshot.creativeTasks[0], status: 'unknown', threadId: 'original-thread' }],
    };
    const processingSnapshot: TaskHistorySnapshot = {
      ...snapshot,
      creativeTasks: [{ ...snapshot.creativeTasks[0], status: 'processing', threadId: 'original-thread' }],
    };
    const completedSnapshot: TaskHistorySnapshot = {
      ...snapshot,
      creativeTasks: [{ ...snapshot.creativeTasks[0], status: 'completed', threadId: 'original-thread' }],
    };
    bridge.taskHistory
      .mockResolvedValueOnce(recoveringSnapshot)
      .mockResolvedValueOnce(processingSnapshot)
      .mockResolvedValueOnce(completedSnapshot);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount();
    host.querySelector<HTMLButtonElement>('[data-recover-record="c1"]')!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(bridge.recoverCreativeTask).toHaveBeenCalledOnce();
    expect(bridge.taskHistory).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2500);
    expect(bridge.taskHistory).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('原任务已恢复完成');
    expect(host.querySelector('[data-save-record="c1"]')).not.toBeNull();
    vi.useRealTimers();
  });
});
