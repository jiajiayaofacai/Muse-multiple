import type { AccountDto } from '../../contracts/workspace';
import type { TaskHistorySnapshot } from '../../contracts/task-history';
import { escapeHtml as esc } from '../ui/markup';
import { accountLabel } from './workspace-state';
import './task-history.css';

export interface TaskHistoryBridge {
  taskHistory(): Promise<TaskHistorySnapshot>;
  openDownloadLocation(id: string): Promise<void>;
  recoverCreativeTask(mode: 'image' | 'video', taskId: string): Promise<unknown>;
  saveCreativeResult(mode: 'image' | 'video', taskId: string): Promise<string>;
}
export interface TaskHistoryController {
  element: HTMLElement;
  show(accounts: AccountDto[]): Promise<void>;
  hide(): void;
  dispose(): void;
}

const downloadLabels = { started: '进行中', saved: '已保存', failed: '失败', unknown: '结果未知' } as const;
const taskLabels = { submitting: '提交中', processing: '生成中', completed: '已完成', failed: '失败', unknown: '结果未知', saved: '已保存' } as const;

export function createTaskHistoryPage(
  host: HTMLElement,
  bridge: TaskHistoryBridge,
  onActivateAccount: (accountId: string) => void,
): TaskHistoryController {
  const element = document.createElement('section');
  element.className = 'task-history-page';
  element.innerHTML = `<header><div><span class="eyebrow">LOCAL ACTIVITY</span><h1>任务与下载记录</h1><p>仅显示本机可确认的信息。未知结果需在所属账号检查；不会自动重发。</p></div><button type="button" data-history-refresh>刷新记录</button></header>
    <p class="task-history-status" role="status" aria-live="polite"></p><label class="task-history-filter">筛选<input data-history-filter aria-label="筛选任务与下载记录" placeholder="账号、文件名、状态"></label>
    <div class="task-history-sections"><section><h2>下载</h2><div data-history-downloads></div></section><section><h2>创意任务</h2><div data-history-tasks></div></section></div>`;

  const status = element.querySelector<HTMLElement>('.task-history-status')!;
  const filter = element.querySelector<HTMLInputElement>('[data-history-filter]')!;
  const downloads = element.querySelector<HTMLElement>('[data-history-downloads]')!;
  const tasks = element.querySelector<HTMLElement>('[data-history-tasks]')!;
  let snapshot: TaskHistorySnapshot = { revision: 0, downloads: [], creativeTasks: [] };
  let accounts: AccountDto[] = [];
  let busy = false;
  let disposed = false;
  let requestId = 0;
  let pollTimer = 0;
  let pollingTaskIds = new Set<string>();
  let pollAttempts = 0;
  const pendingTasks = new Set<string>();
  const current = (request: number) => !disposed && request === requestId && host.contains(element);

  function stopPolling(): void {
    if (pollTimer) {
      window.clearTimeout(pollTimer);
      pollTimer = 0;
    }
    pollingTaskIds.clear();
    pollAttempts = 0;
  }

  function schedulePoll(request: number): void {
    if (!current(request) || !pollingTaskIds.size || pollAttempts >= 24 || pollTimer) return;
    pollTimer = window.setTimeout(() => {
      pollTimer = 0;
      if (!current(request) || !pollingTaskIds.size) return;
      pollAttempts += 1;
      void bridge.taskHistory().then(next => {
        if (!current(request)) return;
        snapshot = next;
        for (const id of [...pollingTaskIds]) {
          const match = snapshot.creativeTasks.find(item => item.id === id);
          if (!match || !['processing', 'submitting'].includes(match.status)) {
            pollingTaskIds.delete(id);
            if (match?.status === 'completed') status.textContent = '原任务已恢复完成，可点击“保存原任务结果”。';
          }
        }
        render();
        if (pollingTaskIds.size && pollAttempts < 24) schedulePoll(request);
        else stopPolling();
      }).catch(() => {
        if (current(request) && pollAttempts < 24) schedulePoll(request);
      });
    }, 2500);
  }

  const accountName = (id: string) => {
    const account = accounts.find(item => item.id === id);
    return account ? accountLabel(account) : '已删除账号';
  };
  function render(): void {
    if (disposed || !host.contains(element)) return;
    const query = filter.value.trim().toLocaleLowerCase();
    const matches = (id: string, ...values: string[]) => !query || `${accountName(id)} ${values.join(' ')}`.toLocaleLowerCase().includes(query);
    const shownDownloads = snapshot.downloads
      .filter(item => matches(item.accountId, item.fileName, downloadLabels[item.state]))
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt);
    downloads.innerHTML = shownDownloads.length ? shownDownloads.map(item => `<article data-history-download="${esc(item.id)}"><div><strong>${esc(item.fileName)}</strong><span>${esc(accountName(item.accountId))} · ${esc(downloadLabels[item.state])}</span><time>${esc(new Date(item.updatedAt).toLocaleString('zh-CN'))}</time></div>${item.state === 'saved' ? `<button type="button" data-open-record="${esc(item.id)}" ${busy ? 'disabled' : ''}>打开所在位置</button>` : ''}</article>`).join('') : '<p class="task-history-empty">没有下载记录。</p>';
    const shownTasks = snapshot.creativeTasks
      .filter(item => matches(item.accountId, item.mode, taskLabels[item.status], item.fileName ?? '', item.safeMessage ?? ''))
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt);
    tasks.innerHTML = shownTasks.length ? shownTasks.map(item => {
      const ownerExists = accounts.some(account => account.id === item.accountId);
      const recoverable = ownerExists && item.threadId && ['unknown', 'failed'].includes(item.status);
      const disabled = busy || pendingTasks.has(item.id) ? 'disabled' : '';
      return `<article data-history-task="${esc(item.id)}"><div><strong>${item.mode === 'image' ? '图片' : '视频'} · ${esc(taskLabels[item.status])}</strong><span>${esc(accountName(item.accountId))}${item.fileName ? ` · ${esc(item.fileName)}` : ''}</span>${item.safeMessage ? `<small>${esc(item.safeMessage)}</small>` : ''}<time>${esc(new Date(item.updatedAt).toLocaleString('zh-CN'))}</time></div><div class="task-history-actions">
        ${item.status === 'saved' ? `<button type="button" data-open-record="${esc(item.id)}" ${busy ? 'disabled' : ''}>打开所在位置</button>` : ''}
        ${recoverable ? `<button type="button" data-recover-record="${esc(item.id)}" ${disabled}>只读恢复原任务</button>` : ''}
        ${ownerExists && item.status === 'completed' ? `<button type="button" data-save-record="${esc(item.id)}" ${disabled}>保存原任务结果</button>` : ''}
        <button type="button" data-activate-history="${esc(item.accountId)}" ${busy || !ownerExists ? 'disabled' : ''}>打开账号检查</button></div></article>`;
    }).join('') : '<p class="task-history-empty">没有创意任务记录。</p>';
    element.querySelector<HTMLButtonElement>('[data-history-refresh]')!.disabled = busy;
  }

  async function refresh(message?: string): Promise<void> {
    if (busy || disposed || !host.contains(element)) return;
    busy = true;
    const request = ++requestId;
    status.textContent = '正在读取本机记录…';
    render();
    try {
      const next = await bridge.taskHistory();
      if (!current(request)) return;
      snapshot = next;
      status.textContent = message ?? `已读取本机记录 · ${snapshot.downloads.length + snapshot.creativeTasks.length} 条`;
    } catch {
      if (current(request)) status.textContent = message ? `${message} 记录刷新失败，请手动刷新。` : '读取任务记录失败；本机数据未更改。';
    } finally {
      if (current(request)) {
        busy = false;
        render();
      }
    }
  }

  filter.addEventListener('input', render);
  element.addEventListener('click', event => {
    if (busy || disposed || !host.contains(element)) return;
    const request = requestId;
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.hasAttribute('data-history-refresh')) {
      void refresh();
      return;
    }
    const taskId = button.dataset.recoverRecord ?? button.dataset.saveRecord;
    if (taskId) {
      const task = snapshot.creativeTasks.find(item => item.id === taskId);
      if (!task || pendingTasks.has(taskId)) return;
      const hasOwner = () => accounts.some(account => account.id === task.accountId);
      if (!hasOwner()) return;
      const recovering = button.hasAttribute('data-recover-record');
      if (recovering && (!task.threadId || !['unknown', 'failed'].includes(task.status))) return;
      if (!recovering && task.status !== 'completed') return;
      if (recovering && !window.confirm(`只读恢复账号「${accountName(task.accountId)}」的原任务 ${task.id}？只检查原线程，不会重新提交或改用其他账号。`)) return;
      if (!current(request) || !hasOwner()) return;
      pendingTasks.add(taskId);
      busy = true;
      status.textContent = recovering ? '正在启动原任务只读恢复…' : '正在保存原任务结果…';
      render();
      const operation = recovering ? bridge.recoverCreativeTask(task.mode, task.id) : bridge.saveCreativeResult(task.mode, task.id);
      void operation.then(() => {
        if (!current(request) || !hasOwner()) return;
        busy = false;
        if (recovering) {
          pollingTaskIds.add(taskId);
          pollAttempts = 0;
        }
        return refresh(recovering ? '已启动只读恢复；不会重新提交。请稍后刷新记录，再保存已确认的结果。' : '已保存原任务结果。')
          .then(() => {
            if (!recovering || disposed || !host.contains(element)) return;
            const latest = snapshot.creativeTasks.find(item => item.id === taskId);
            if (latest && ['processing', 'submitting', 'unknown'].includes(latest.status)) schedulePoll(requestId);
            else pollingTaskIds.delete(taskId);
          });
      }).catch(() => {
        if (current(request)) status.textContent = recovering ? '未能确认恢复完成；请检查原账号，不会重新提交。' : '未能保存；请先确认原任务结果仍可用。';
      }).finally(() => {
        pendingTasks.delete(taskId);
        if (current(request)) busy = false;
        render();
      });
      return;
    }
    const recordId = button.dataset.openRecord;
    if (recordId) {
      busy = true;
      status.textContent = '正在打开受信保存记录…';
      render();
      void bridge.openDownloadLocation(recordId)
        .then(() => { if (current(request)) status.textContent = '已请求在文件夹中选中保存文件。'; })
        .catch(() => { if (current(request)) status.textContent = '文件不存在、位置已失效或无法打开。'; })
        .finally(() => {
          if (current(request)) {
            busy = false;
            render();
          }
        });
      return;
    }
    const accountId = button.dataset.activateHistory;
    if (accountId && accounts.some(account => account.id === accountId)) onActivateAccount(accountId);
  });

  return {
    element,
    async show(nextAccounts: AccountDto[]): Promise<void> {
      if (disposed) return;
      const changed = nextAccounts.length !== accounts.length || nextAccounts.some((account, i) => account.id !== accounts[i]?.id || account.name !== accounts[i]?.name);
      accounts = nextAccounts;
      if (host.contains(element)) {
        if (changed) render();
        return;
      }
      host.replaceChildren(element);
      await refresh();
    },
    hide(): void {
      if (!host.contains(element)) return;
      stopPolling();
      ++requestId;
      busy = false;
      element.remove();
    },
    dispose(): void {
      disposed = true;
      stopPolling();
      requestId += 1;
      filter.removeEventListener('input', render);
      element.replaceChildren();
    },
  };
}
