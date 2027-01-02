import { invoke, isTauri } from '@tauri-apps/api/core';
  import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { CreativeGenerateOptions, CreativeMode, CreativeTask } from '../../contracts/creative';
import type { CommandError, ContentBounds, MemoryMetricsSnapshotDto, WorkspaceAction, WorkspaceSnapshot } from '../../contracts/workspace';
import type { AccountOrganizationSnapshot } from '../../contracts/account-organization';
import type { CollaborationGroup, GroupHistoryExportBundleResultDto, GroupHistoryExportImageDto, GroupHistoryMessageDto, GroupMessagePreview, GroupDeliveryPreview, GroupDeliveryResult, GroupRoomAttachmentInput, GroupRoomObserveResult, GroupRoomObserveTarget, GroupRoomSendResult, GroupRoomSendTarget, ProxyEnvDiagnosticsDto, ProxyNode, ProxyNodeResult, ProxyPool, ProxyPoolSnapshot } from '../../contracts/feature-expansion';
import type { TaskHistorySnapshot } from '../../contracts/task-history';
import type { WorkdataAccountMappingDto, WorkdataDeviceSummaryDto, WorkdataImportResultDto, WorkdataPairingResultDto, WorkdataPayloadDto, WorkdataPreviewDto } from '../../contracts/workdata-transfer';

export type AuditOutcome = 'requested' | 'started' | 'succeeded' | 'failed' | 'unknown';
export interface AuditRecord { sequence: number; timestamp: number; action: string; outcome: AuditOutcome; errorCode?: string | null; accountIndex?: number | null }
export interface AuditSnapshot { available: boolean; records: AuditRecord[] }
export interface CookieImportResult { importedCount: number; domains: string[]; hasHatchSess: boolean }
export interface CredentialExportResult { cookieCount: number; payload: string }
export interface ProxyRelayStatus { active: boolean; message: string }

export class NativeBridge {
  readonly available = isTauri();
  private unlisten: UnlistenFn | undefined;
  private auditing = false;

  enableAudit(): void { this.auditing = true; }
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
    const name = action.type.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    return this.auditedInvoke(`workspace:${name}`, 'workspace_action', { action });
  }

  async recordAuditAction(action: string, outcome: AuditOutcome, errorCode?: string, accountIndex?: number): Promise<AuditRecord> {
    if (!this.available) throw new Error('native-runtime-unavailable');
    const safeIndex = Number.isInteger(accountIndex) && accountIndex! >= 1 && accountIndex! <= 1000 ? accountIndex : null;
    return invoke<AuditRecord>('audit_user_action', {
      request: { action, outcome, errorCode: errorCode ?? null, accountIndex: safeIndex },
    });
  }

  auditSnapshot(): Promise<AuditSnapshot> {
    if (!this.available) return Promise.reject(new Error('native-runtime-unavailable'));
    return invoke<AuditSnapshot>('audit_snapshot');
  }

  memoryMetrics(): Promise<MemoryMetricsSnapshotDto> {
    if (!this.available) return Promise.reject(new Error('native-runtime-unavailable'));
    return invoke<MemoryMetricsSnapshotDto>('memory_metrics_snapshot');
  }

  clearAudit(): Promise<AuditSnapshot> {
    if (!this.available) return Promise.reject(new Error('native-runtime-unavailable'));
    return invoke<AuditSnapshot>('audit_clear');
  }

  private async auditedInvoke<T>(action: string, command: string, args?: Record<string, unknown>): Promise<T> {
    if (!this.auditing) return this.creativeInvoke<T>(command, args);
    await this.recordAuditAction(action, 'requested');
    let result: T;
    try {
      result = await this.creativeInvoke<T>(command, args);
    } catch (error) {
      await this.recordAuditAction(action, 'failed', auditErrorCode(error));
      throw error;
    }
    try {
      await this.recordAuditAction(action, 'succeeded');
    } catch {
      throw {
        code: 'audit_log_unavailable_after_success',
        safeMessage: '操作已经完成，但结果未能写入审计日志；请勿重复提交。请在控制台检查本机审计状态。',
        retryable: false,
      };
    }
    return result;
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

  generateImage(prompt: string, size: string, referenceImage?: string, options?: Partial<CreativeGenerateOptions>): Promise<CreativeTask> {
    const args: Record<string, unknown> = { prompt, size, referenceImage: referenceImage ?? null };
    if (options) args.options = options;
    return this.auditedInvoke('feature:creative-image-generate', 'creative_generate_image', args);
  }
  generateVideo(prompt: string, aspectRatio: string, referenceImage?: string, options?: Partial<CreativeGenerateOptions>): Promise<CreativeTask> {
    const args: Record<string, unknown> = { prompt, aspectRatio, referenceImage: referenceImage ?? null };
    if (options) args.options = options;
    return this.auditedInvoke('feature:creative-video-generate', 'creative_generate_video', args);
  }
  generateImageForAccount(accountId: string, prompt: string, size: string, referenceImage?: string, options?: Partial<CreativeGenerateOptions>): Promise<CreativeTask> {
    const args: Record<string, unknown> = { accountId, prompt, size };
    if (referenceImage !== undefined) args.referenceImage = referenceImage;
    if (options) args.options = options;
    return this.auditedInvoke('feature:creative-image-account-generate', 'creative_generate_image_for_account', args);
  }
  generateVideoForAccount(accountId: string, prompt: string, aspectRatio: string, referenceImage?: string, options?: Partial<CreativeGenerateOptions>): Promise<CreativeTask> {
    const args: Record<string, unknown> = { accountId, prompt, aspectRatio };
    if (referenceImage !== undefined) args.referenceImage = referenceImage;
    if (options) args.options = options;
    return this.auditedInvoke('feature:creative-video-account-generate', 'creative_generate_video_for_account', args);
  }
  creativeTask(mode: CreativeMode, taskId: string): Promise<CreativeTask> { return this.creativeInvoke('creative_get_task', { mode, taskId }); }
  cancelCreativeTask(mode: CreativeMode, taskId: string): Promise<CreativeTask> { return this.auditedInvoke('feature:creative-task-cancel', 'creative_cancel_task', { mode, taskId }); }
  recoverCreativeTask(mode: CreativeMode, taskId: string): Promise<CreativeTask> { return this.auditedInvoke('feature:creative-task-recover', 'creative_recover_task', { mode, taskId }); }
  saveCreativeResult(mode: CreativeMode, taskId: string): Promise<string> { return this.auditedInvoke('feature:creative-result-save', 'creative_save_result', { mode, taskId }); }
  proxyPools(): Promise<ProxyPoolSnapshot> { return this.creativeInvoke('proxy_pool_snapshot'); }
  saveProxyPool(pool: ProxyPool): Promise<ProxyPoolSnapshot> { return this.auditedInvoke('feature:proxy-save', 'proxy_pool_save', { pool }); }
  deleteProxyPool(poolId: string): Promise<ProxyPoolSnapshot> { return this.auditedInvoke('feature:proxy-delete', 'proxy_pool_delete', { poolId }); }
  bindProxyPool(accountId: string, poolId: string): Promise<ProxyPoolSnapshot> { return this.auditedInvoke('feature:proxy-bind', 'proxy_pool_bind', { accountId, poolId }); }
  unbindProxyPool(accountId: string): Promise<ProxyPoolSnapshot> { return this.auditedInvoke('feature:proxy-unbind', 'proxy_pool_unbind', { accountId }); }
  testProxyNodes(nodes: ProxyNode[]): Promise<ProxyNodeResult[]> { return this.auditedInvoke('feature:proxy-test', 'proxy_pool_test', { nodes }); }
  refreshProxyRoute(accountId: string): Promise<ProxyPoolSnapshot> { return this.auditedInvoke('feature:proxy-refresh-route', 'proxy_pool_refresh_route', { accountId }); }
  proxyEnvDiagnostics(): Promise<ProxyEnvDiagnosticsDto> { return this.creativeInvoke('proxy_env_diagnostics'); }
  loadGroupHistory(groupId: string): Promise<GroupHistoryMessageDto[]> { return this.creativeInvoke('group_history_load', { groupId }); }
  saveGroupHistory(groupId: string, messages: GroupHistoryMessageDto[]): Promise<GroupHistoryMessageDto[]> { return this.creativeInvoke('group_history_save', { groupId, messages }); }
  clearGroupHistory(groupId: string): Promise<void> { return this.auditedInvoke('feature:group-history-clear', 'group_history_clear', { groupId }); }
  exportGroupHistoryBundle(groupName: string, markdown: string, images: GroupHistoryExportImageDto[]): Promise<GroupHistoryExportBundleResultDto> {
    return this.auditedInvoke('feature:group-history-export', 'group_history_export_bundle', { groupName, markdown, images });
  }
  openGroupHistoryExport(folderName: string): Promise<void> {
    return this.auditedInvoke('feature:group-history-open-export', 'group_history_open_export', { folderName });
  }
  saveVideoBlob(dataUrl: string): Promise<string> { return this.auditedInvoke('feature:creative-video-save-local', 'creative_save_local_result', { dataUrl }); }
  groups(): Promise<CollaborationGroup[]> { return this.creativeInvoke('groups_snapshot'); }
  saveGroup(group: CollaborationGroup): Promise<CollaborationGroup[]> { return this.auditedInvoke('feature:group-save', 'group_save', { group }); }
  deleteGroup(groupId: string): Promise<CollaborationGroup[]> { return this.auditedInvoke('feature:group-delete', 'group_delete', { groupId }); }
  prepareGroupMessages(groupId: string, message: string, recipients: string[]): Promise<GroupMessagePreview[]> { return this.auditedInvoke('feature:group-prepare-messages', 'group_prepare_messages', { groupId, message, recipients }); }
  prepareGroupDelivery(groupId: string, accountId: string, message: string, expectedPrompt: string): Promise<GroupDeliveryPreview> {
    return this.auditedInvoke('feature:group-delivery-prepare', 'group_delivery_prepare', { groupId, accountId, message, expectedPrompt });
  }
  sendGroupDelivery(deliveryId: string, confirmed: boolean): Promise<GroupDeliveryResult> {
    return this.auditedInvoke('feature:group-delivery-send', 'group_delivery_send', { deliveryId, confirmed });
  }
  sendGroupRoomMessage(groupId: string, targets: GroupRoomSendTarget[], prompt: string, attachments?: GroupRoomAttachmentInput[]): Promise<GroupRoomSendResult[]> {
    return this.auditedInvoke('feature:group-room-send', 'group_room_send', { groupId, targets, prompt, attachments: attachments?.length ? attachments : null });
  }
  observeGroupRoom(groupId: string, targets: GroupRoomObserveTarget[]): Promise<GroupRoomObserveResult[]> {
    return this.creativeInvoke('group_room_observe', { groupId, targets });
  }
  accountOrganization(): Promise<AccountOrganizationSnapshot> { return this.creativeInvoke('account_organization_snapshot'); }
  updateAccountOrganization(entries: { accountId: string; tags: string[]; groupName: string | null; pinned: boolean; sortOrder: number }[]): Promise<WorkspaceSnapshot> {
    return this.action({ type: 'updateAccountOrganization', entries });
  }
  taskHistory(): Promise<TaskHistorySnapshot> { return this.creativeInvoke('task_history_snapshot'); }
  openDownloadLocation(id: string): Promise<void> { return this.auditedInvoke('feature:download-open', 'open_download_location', { id }); }
  workdataDeviceSummary(devicePassphrase: string): Promise<WorkdataDeviceSummaryDto> { return this.creativeInvoke('workdata_device_summary', { devicePassphrase }); }
  pairWorkdataDevice(localCode: string, peerCode: string, fingerprint: string, devicePassphrase: string): Promise<WorkdataPairingResultDto> {
    return this.auditedInvoke('feature:workdata-pair', 'workdata_pair', { localCode, peerCode, fingerprint, devicePassphrase });
  }
  revokeWorkdataDevice(peerDeviceId: string, devicePassphrase: string): Promise<WorkdataDeviceSummaryDto> {
    return this.auditedInvoke('feature:workdata-revoke', 'workdata_revoke', { peerDeviceId, devicePassphrase });
  }
  exportWorkdata(targetDeviceId: string, payload: WorkdataPayloadDto, passphrase: string, devicePassphrase: string): Promise<string> {
    return this.auditedInvoke('feature:workdata-export', 'workdata_export', { targetDeviceId, payloadJson: JSON.stringify(payload), passphrase, devicePassphrase });
  }
  previewWorkdata(signedEnvelope: string, passphrase: string): Promise<WorkdataPreviewDto> {
    return this.auditedInvoke('feature:workdata-preview', 'workdata_preview', { signedEnvelope, passphrase });
  }
  confirmWorkdataImport(previewId: string, mapping: WorkdataAccountMappingDto[], confirmed: boolean): Promise<WorkdataImportResultDto> {
    return this.auditedInvoke('feature:workdata-import-confirm', 'workdata_import_confirm', { previewId, mapping, confirmed });
  }
  commitWorkdataImport(previewId: string): Promise<void> {
    return this.auditedInvoke('feature:workdata-import-commit', 'workdata_import_commit', { previewId, confirmed: true });
  }
  importCookies(accountId: string, rawCookies: string, confirmed: boolean): Promise<CookieImportResult> {
    return this.auditedInvoke('feature:cookie-import', 'account_import_cookies', { accountId, rawCookies, confirmed });
  }
  exportEncryptedCredentials(accountId: string, password: string): Promise<CredentialExportResult> {
    return this.auditedInvoke('feature:credential-export', 'credential_export_encrypted', { accountId, password });
  }
  importEncryptedCredentials(accountId: string, payload: string, password: string, confirmed: boolean): Promise<CookieImportResult> {
    return this.auditedInvoke('feature:credential-import', 'credential_import_encrypted', { accountId, payload, password, confirmed });
  }
  configureProxyAuth(username: string, password: string): Promise<ProxyRelayStatus> {
    return this.auditedInvoke('feature:proxy-auth-configure', 'proxy_configure_auth', { username, password });
  }
  downloadVerifiedUpdate(tag: string, installerKind: 'nsis' | 'msi' = 'nsis'): Promise<import('../../contracts/workspace').UpdaterDownloadResultDto> {
    return this.auditedInvoke('feature:updater-download', 'updater_download_verified', { tag, installerKind });
  }
  installVerifiedUpdateAndExit(downloadId: string): Promise<void> {
    return this.auditedInvoke('feature:updater-install', 'updater_install_and_exit', { downloadId });
  }
  mergedPoolsSnapshot(): Promise<import('../../contracts/workspace').MergedPoolDto[]> {
    return this.creativeInvoke('merged_pools_snapshot');
  }
  mergedPoolSave(pool: import('../../contracts/workspace').MergedPoolDto): Promise<import('../../contracts/workspace').MergedPoolDto[]> {
    return this.auditedInvoke('feature:merged-pool-save', 'merged_pool_save', { pool });
  }
  mergedPoolDelete(poolId: string): Promise<import('../../contracts/workspace').MergedPoolDto[]> {
    return this.auditedInvoke('feature:merged-pool-delete', 'merged_pool_delete', { poolId });
  }
  accountReadComposerDraft(accountId: string): Promise<string | null> {
    return this.creativeInvoke('account_read_composer_draft', { accountId });
  }
  exportRedactedDiagnostics(): Promise<string> {
    return this.auditedInvoke('feature:diagnostics-export', 'export_redacted_diagnostics');
  }

  dispose(): void {
    this.unlisten?.();
    this.unlisten = undefined;
  }
}

function auditErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : undefined;
}

export function safeError(error: unknown): string {
  // Do not echo arbitrary invoke errors or navigation URLs into UI/console.
  if (error && typeof error === 'object' && 'safeMessage' in error) {
    const message = (error as CommandError).safeMessage;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return '原生操作未完成。请查看控制台中的安全诊断，或重新启动应用后重试。';
}
