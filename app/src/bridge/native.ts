import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { CreativeMode, CreativeTask } from '../../contracts/creative';
import type { CommandError, ContentBounds, WorkspaceAction, WorkspaceSnapshot } from '../../contracts/workspace';
import type { AccountOrganizationSnapshot } from '../../contracts/account-organization';
import type { CollaborationGroup, GroupMessagePreview, ProxyNode, ProxyNodeResult, ProxyPool, ProxyPoolSnapshot } from '../../contracts/feature-expansion';
import type { TaskHistorySnapshot } from '../../contracts/task-history';

export class NativeBridge {
  readonly available = isTauri();
  private unlisten: UnlistenFn | undefined;

  async connect(receive: (snapshot: WorkspaceSnapshot) => void): Promise<void> {
    if (!this.available) return;
    // Subscribe first: a slower initial command must not overwrite a newer event.
    this.unlisten = await listen<WorkspaceSnapshot>('workspace_changed', event => receive(event.payload));
    try {
      receive(await invoke<WorkspaceSnapshot>('workspace_snapshot'));
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  async action(action: WorkspaceAction): Promise<WorkspaceSnapshot> {
    if (!this.available) throw new Error('native-runtime-unavailable');
    return invoke<WorkspaceSnapshot>('workspace_action', { action });
  }

  async beginLayout(): Promise<number> {
    if (!this.available) throw new Error('native-runtime-unavailable');
    return invoke<number>('workspace_layout_begin');
  }

  async layout(bounds: ContentBounds): Promise<void> {
    if (!this.available) return;
    await invoke('workspace_layout', { bounds });
  }

  private creativeInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    if (!this.available) return Promise.reject(new Error('native-runtime-unavailable'));
    return invoke<T>(command, args);
  }

  generateImage(prompt: string, size: string, referenceImage?: string): Promise<CreativeTask> {
    return this.creativeInvoke('creative_generate_image', { prompt, size, referenceImage: referenceImage ?? null });
  }
  generateVideo(prompt: string, aspectRatio: string, referenceImage?: string): Promise<CreativeTask> {
    return this.creativeInvoke('creative_generate_video', { prompt, aspectRatio, referenceImage: referenceImage ?? null });
  }
  creativeTask(mode: CreativeMode, taskId: string): Promise<CreativeTask> { return this.creativeInvoke('creative_get_task', { mode, taskId }); }
  saveCreativeResult(mode: CreativeMode, taskId: string): Promise<string> { return this.creativeInvoke('creative_save_result', { mode, taskId }); }
  proxyPools(): Promise<ProxyPoolSnapshot> { return this.creativeInvoke('proxy_pool_snapshot'); }
  saveProxyPool(pool: ProxyPool): Promise<ProxyPoolSnapshot> { return this.creativeInvoke('proxy_pool_save', { pool }); }
  deleteProxyPool(poolId: string): Promise<ProxyPoolSnapshot> { return this.creativeInvoke('proxy_pool_delete', { poolId }); }
  bindProxyPool(accountId: string, poolId: string): Promise<ProxyPoolSnapshot> { return this.creativeInvoke('proxy_pool_bind', { accountId, poolId }); }
  unbindProxyPool(accountId: string): Promise<ProxyPoolSnapshot> { return this.creativeInvoke('proxy_pool_unbind', { accountId }); }
  testProxyNodes(nodes: ProxyNode[]): Promise<ProxyNodeResult[]> { return this.creativeInvoke('proxy_pool_test', { nodes }); }
  refreshProxyRoute(accountId: string): Promise<ProxyPoolSnapshot> { return this.creativeInvoke('proxy_pool_refresh_route', { accountId }); }
  saveVideoBlob(dataUrl: string): Promise<string> { return this.creativeInvoke('creative_save_local_result', { dataUrl }); }
  groups(): Promise<CollaborationGroup[]> { return this.creativeInvoke('groups_snapshot'); }
  saveGroup(group: CollaborationGroup): Promise<CollaborationGroup[]> { return this.creativeInvoke('group_save', { group }); }
  deleteGroup(groupId: string): Promise<CollaborationGroup[]> { return this.creativeInvoke('group_delete', { groupId }); }
  prepareGroupMessages(groupId: string, message: string, recipients: string[]): Promise<GroupMessagePreview[]> { return this.creativeInvoke('group_prepare_messages', { groupId, message, recipients }); }
  accountOrganization(): Promise<AccountOrganizationSnapshot> { return this.creativeInvoke('account_organization_snapshot'); }
  updateAccountOrganization(entries: { accountId: string; tags: string[]; groupName: string | null; pinned: boolean; sortOrder: number }[]): Promise<WorkspaceSnapshot> {
    return this.action({ type: 'updateAccountOrganization', entries });
  }
  taskHistory(): Promise<TaskHistorySnapshot> { return this.creativeInvoke('task_history_snapshot'); }
  openDownloadLocation(id: string): Promise<void> { return this.creativeInvoke('open_download_location', { id }); }

  dispose(): void {
    this.unlisten?.();
    this.unlisten = undefined;
  }
}

export function safeError(error: unknown): string {
  // Do not echo arbitrary invoke errors or navigation URLs into UI/console.
  if (error && typeof error === 'object' && 'safeMessage' in error) {
    const message = (error as CommandError).safeMessage;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return '原生操作未完成。请查看控制台中的安全诊断，或重新启动应用后重试。';
}
