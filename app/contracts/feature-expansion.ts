import type { CreativeAccountStrategy, CreativeMode, CreativeTask, CreativeVideoMode } from './creative';

export type QuotaState = 'unknown' | 'checking' | 'available' | 'unlimited' | 'depleted';
export interface AccountQuota { state: QuotaState; remainingPercent: number | null; checkedAt: number | null; safeMessage: string | null }

export interface ProxyNode { id: string; label: string; scheme: 'http' | 'socks5'; host: string; port: number }
export interface ProxyPool { id: string; name: string; nodes: ProxyNode[] }
export interface AccountProxyRoute { accountId: string; poolId: string | null; selectedNodeId: string | null; state: 'unassigned' | 'checking' | 'ready' | 'unavailable'; checkedAt: number | null; safeMessage: string | null }
export interface ProxyPoolSnapshot { revision: number; pools: ProxyPool[]; routes: AccountProxyRoute[] }
export interface ProxyNodeResult {
  nodeId: string;
  reachable: boolean;
  latencyMs: number | null;
  message: string;
  stage?: 'tunnel_ready' | 'auth_required' | 'connect_timeout' | 'connect_failed' | 'handshake_failed' | string;
  tunnelVerified?: boolean;
}
export interface ProxyEnvDiagnosticsDto {
  envProxyVars: string[];
  startupProxyEnabled: boolean;
  startupProxyPort: number | null;
  localAuthRelayActive: boolean;
  httpPort80Nodes: number;
  wininetProxyEnabled?: boolean;
  wininetProxyRedacted?: string | null;
  tunAdapters?: string[];
  tunConflictHint?: string | null;
}
export interface GroupHistoryMessageDto {
  id: string;
  kind: 'user' | 'member' | 'notice';
  createdAt: number;
  text: string;
  accountId?: string | null;
  tabId?: string | null;
  authorName?: string | null;
  status?: 'streaming' | 'done' | 'skipped' | 'error' | 'timeout' | null;
  mediaCount?: number | null;
  mediaKinds?: Array<'image' | 'video'>;
  interactiveCard?: GroupRoomInteractiveCard | null;
  cardSummary?: string | null;
  hasPopup?: boolean;
}

export interface CollaborationMember { accountId: string; role: string }
export interface CollaborationGroup {
  id: string;
  name: string;
  members: CollaborationMember[];
  sharedContext: string;
  createdAt: number;
  updatedAt: number;
  memberThreads?: Record<string, string>;
  columns?: 2 | 3;
}
export interface GroupMessagePreview { accountId: string; accountName: string; role: string; prompt: string }
export interface GroupDeliveryPreview { id: string; accountId: string; accountName: string; tabId: string; destination: string; prompt: string; expiresAt: number }
export interface GroupDeliveryResult { id: string; status: 'dispatched' | 'blocked' }
export interface GroupRoomSendTarget { accountId: string; tabId: string }
export interface GroupRoomAttachmentInput {
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUrl: string;
}
export type GroupRoomSendStatus =
  | 'dispatched'
  | 'busy_or_modal'
  | 'draft_exists'
  | 'attachment_rejected'
  | 'not_ready'
  | 'reauth_required'
  | 'thread_mismatch'
  | 'unknown';
export interface GroupRoomSendResult { accountId: string; tabId: string; status: GroupRoomSendStatus; message: string }
export type GroupRoomInteractiveCard = 'approval' | 'security' | 'connector';
export interface GroupHistoryExportImageDto {
  slot: string;
  dataUrl: string;
}
export interface GroupHistoryExportBundleResultDto {
  folderName: string;
  markdownFile: string;
  imageCount: number;
  skippedImageCount: number;
  totalBytes: number;
}
export interface GroupRoomObserveTarget { accountId: string; tabId: string }
export interface GroupRoomObserveResult {
  accountId: string;
  tabId: string;
  ready: boolean;
  generating: boolean;
  agentCount: number;
  userCount: number;
  latestText: string;
  mediaCount: number;
  mediaKinds: Array<'image' | 'video'>;
  mediaPreviews?: string[];
  interactiveCard: GroupRoomInteractiveCard | null;
  cardSummary: string;
  hasPopup: boolean;
}

export type CanvasNodeKind = 'text' | 'image' | 'video';
export type CanvasTaskState = 'idle' | 'queued' | 'processing' | 'completed' | 'failed' | 'unknown';
export interface VideoCanvasNode {
  id: string;
  kind: CanvasNodeKind;
  x: number;
  y: number;
  text: string;
  assetId: string | null;
  fileName: string | null;
  taskId: string | null;
  taskState: CanvasTaskState;
  mediaUrl: string | null;
  error: string | null;
  mode?: CreativeMode;
  duration?: number;
  aspectRatio?: string;
  videoMode?: CreativeVideoMode;
  accountStrategy?: CreativeAccountStrategy;
  accountId?: string | null;
  resolutionNote?: string | null;
}
export interface VideoCanvasLink { from: string; to: string }
export interface VideoCanvasDocument {
  version: 1 | 2;
  id: string;
  title: string;
  updatedAt: number;
  nodes: VideoCanvasNode[];
  links: VideoCanvasLink[];
  viewport: { x: number; y: number; scale: number };
}
export interface VideoCanvasGeneration {
  prompt: string;
  aspectRatio: string;
  referenceImage?: File;
  mode?: CreativeMode;
  duration?: number;
  videoMode?: CreativeVideoMode;
  accountStrategy?: CreativeAccountStrategy;
  accountId?: string;
}
export type VideoCanvasGenerator = (request: VideoCanvasGeneration) => Promise<CreativeTask>;
export type VideoCanvasTaskReader = (taskId: string) => Promise<CreativeTask>;
export type VideoCanvasResultSaver = (taskId: string) => Promise<string>;
