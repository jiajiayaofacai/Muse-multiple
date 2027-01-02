export interface AccountDto {
  id: string;
  name: string;
  note: string;
  lastUsedAt: number;
  accountIdentifier?: string;
  avatarDataUrl?: string | null;
  tags?: string[];
  groupName?: string | null;
  pinned?: boolean;
  sortOrder?: number;
  hibernated?: boolean;
  lastQuotaSummary?: AccountQuotaDto | null;
}

export type TabLoadStageDto = 'proxy' | 'page' | 'session' | 'ready' | 'error';
export type TabLoadErrorCodeDto =
  | 'proxy_auth_407'
  | 'proxy_unreachable'
  | 'page_timeout'
  | 'session_reauth'
  | 'navigation_error';

export interface TabDto {
  id: string;
  accountId: string;
  openerTabId: string | null;
  purpose: 'normal' | 'authentication' | 'prewarm' | 'group';
  groupId?: string | null;
  title: string;
  displayUrl: string;
  loadState: 'loading' | 'ready' | 'error';
  loadStartedAt?: number | null;
  loadStage?: TabLoadStageDto | null;
  loadErrorCode?: TabLoadErrorCodeDto | null;
  canGoBack: boolean;
  canGoForward: boolean;
}

export type QuotaStateDto = 'unknown' | 'checking' | 'available' | 'unlimited' | 'depleted';
export type QuotaTierDto = 'normal' | 'extra' | 'low' | 'depleted' | 'unknown';
export type ExtraQuotaStateDto = 'unknown' | 'available' | 'depleted' | 'unlimited';
export type PageHealthDto = 'ok' | 'blocked' | 'error' | 'unknown';
export type VideoCooldownKindDto = 'weekly' | 'rolling24h' | 'region' | 'none';

export interface VideoCooldownDto {
  active: boolean;
  until: number | null;
  reason: string | null;
  kind: VideoCooldownKindDto;
  count24h: number;
}

export interface AccountQuotaDto {
  state: QuotaStateDto;
  remainingPercent: number | null;
  checkedAt: number | null;
  safeMessage: string | null;
  planLabel?: string | null;
  usedPercent?: number | null;
  weeklyReset?: string | null;
  weeklyResetAt?: number | null;
  extraState?: ExtraQuotaStateDto | null;
  extraRemainingPercent?: number | null;
  extraLabel?: string | null;
  extraBalance?: number | null;
  extraTotal?: number | null;
  extraStale?: boolean;
  quotaTier?: QuotaTierDto | null;
  stale?: boolean;
}

export interface RuntimeDto {
  accountId: string;
  lifecycle: 'unopened' | 'active' | 'background' | 'sleeping';
  sessionStatus: 'unknown' | 'authenticating' | 'checking' | 'confirmed' | 'reauthRequired' | 'unavailable' | 'error';
  probeMessage?: string | null;
  sessionSource?: string | null;
  sessionCheckedAt?: number | null;
  workspaceStatus?: 'unknown' | 'assigned' | 'notAssigned';
  vmState?: 'unknown' | 'RUNNING' | 'STOPPED' | 'DISABLED';
  activeTabId: string | null;
  protectionReasons: string[];
  quota?: AccountQuotaDto | null;
  museProfile?: MuseProfileDto;
  profileStatus?: 'unknown' | 'checking' | 'available' | 'missing' | 'unavailable';
  profileMessage?: string | null;
  pageHealth?: PageHealthDto;
  healthMessage?: string | null;
  videoCooldown?: VideoCooldownDto | null;
}

export interface MuseProfileDto {
  displayName: string | null;
  avatarDataUrl: string | null;
}

export interface ProxySettingsDto {
  enabled: boolean;
  scheme: 'http' | 'https' | 'socks5';
  host: string;
  port: number;
  username?: string | null;
  hasPassword?: boolean;
}

export type DownloadDirectoryDto = 'downloads' | 'documents' | 'custom';
export type QuotaPollMinutesDto = 0 | 15 | 30 | 60;
export type SessionKeepAliveHoursDto = 0 | 6;
export type AutoApproveLevelDto = 0 | 1 | 2 | 3;
export type UiLanguageDto = 'zh-CN' | 'en-US';

export interface SettingsDto {
  closeBehavior: 'exit' | 'tray';
  theme: 'system' | 'light' | 'dark';
  uiZoomPercent: number;
  webZoomPercent: number;
  autoSleepMinutes: number;
  downloadDirectory?: DownloadDirectoryDto;
  readonly customDownloadFolder?: string;
  proxy: ProxySettingsDto;
  quotaPollMinutes?: QuotaPollMinutesDto;
  isolateSameProxyKeepAlive?: boolean;
  sessionKeepAliveHours?: SessionKeepAliveHoursDto;
  oneTapRenewalEnabled?: boolean;
  autoApproveLevel?: AutoApproveLevelDto;
  videoQuotaAutoFailover?: boolean;
  groupNotificationsEnabled?: boolean;
  disableHardwareAcceleration?: boolean;
  backgroundPowerSave?: boolean;
  cloudBrowserH264Compat?: boolean;
  language?: UiLanguageDto;
}

export interface DiagnosticDto {
  id: number;
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  accountId: string | null;
  code: string;
  safeMessage: string;
}

export interface AccountMemoryMetricDto {
  accountId: string;
  processCount: number;
  privateMiB: number;
  workingSetMiB: number;
  isActive: boolean;
}

export interface MemoryMetricsSnapshotDto {
  sampledAt: number;
  available: boolean;
  totalProcessCount: number;
  totalPrivateMiB: number;
  totalWorkingSetMiB: number;
  accounts: AccountMemoryMetricDto[];
  safeMessage?: string | null;
}

export interface WorkspaceSnapshot {
  revision: number;
  accounts: AccountDto[];
  tabs: TabDto[];
  runtimes: RuntimeDto[];
  settings: SettingsDto;
  diagnostics: DiagnosticDto[];
  activeAccountId: string | null;
  gateStatus: string;
}

export interface CommandError {
  code: string;
  safeMessage: string;
  retryable: boolean;
}

export interface SlotBounds {
  tabId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContentBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  layoutSeq: number;
  slots?: SlotBounds[];
  activeGroupId?: string | null;
}

export type WorkspaceAction =
  | { type: 'createAccount'; accountIdentifier: string; name?: string; note?: string }
  | { type: 'activateAccount'; accountId: string }
  | { type: 'prewarmAccount'; accountId: string }
  | { type: 'updateAccount'; accountId: string; accountIdentifier: string; name: string; note: string }
  | { type: 'createTab'; accountId: string; url: string }
  | { type: 'openGroupTab'; groupId: string; accountId: string; url: string }
  | { type: 'resetGroupTab'; groupId: string; accountId: string; url: string }
  | { type: 'closeGroupTab'; groupId: string; accountId: string }
  | { type: 'deleteAccount'; accountId: string }
  | { type: 'closeAllTabs'; accountId: string }
  | { type: 'updateSettings'; settings: Omit<SettingsDto, 'customDownloadFolder'>; chooseFolder?: boolean }
  | { type: 'retryProfileCleanup' }
  | { type: 'sleepAccount'; accountId: string; automatic?: boolean }
  | { type: 'setKeepAwake'; accountId: string; enabled: boolean }
  | { type: 'setAccountHibernated'; accountId: string; hibernated: boolean }
  | { type: 'clearVideoCooldown'; accountId: string }
  | { type: 'activateTab' | 'closeTab' | 'back' | 'forward' | 'reload' | 'stop'; accountId: string; tabId: string }
  | { type: 'navigate'; accountId: string; tabId: string; url: string }
  | { type: 'checkAccountSession'; accountId: string; tabId: string }
  | { type: 'keepAliveSession'; accountId: string; tabId: string }
  | { type: 'detectAccountProfile'; accountId: string; tabId: string }
  | { type: 'syncMuseProfile'; accountId: string; tabId: string }
  | { type: 'refreshQuota'; accountId: string; tabId: string }
  | { type: 'wakeAccountVm'; accountId: string; tabId: string }
  | { type: 'triggerOneTapRenewal'; accountId: string; tabId: string }
  | { type: 'reconnectAccount'; accountId: string }
  | { type: 'clearAccountProxyAndReconnect'; accountId: string }
  | { type: 'switchHighestQuotaAccount' }
  | { type: 'openProjectLink'; kind: 'github' | 'docs' | 'releases' }
  | { type: 'updateAccountOrganization'; entries: { accountId: string; tags: string[]; groupName: string | null; pinned: boolean; sortOrder: number }[] };

export interface UpdaterDownloadResultDto {
  downloadId: string;
  tag: string;
  assetName: string;
  sha256: string;
  sizeBytes: number;
  installerKind: 'nsis' | 'msi';
  verificationMode?: 'ed25519+sha256' | 'sha256';
}

export type MergedPoolStrategyDto = 'highestQuota' | 'videoReady';

export interface MergedPoolDto {
  id: string;
  name: string;
  memberIds: string[];
  strategy: MergedPoolStrategyDto;
  createdAt?: number;
  updatedAt?: number;
}

export type TaskInboxItemKindDto = 'reply' | 'card' | 'download' | 'creative' | 'slow_load';

export interface TaskInboxItemDto {
  id: string;
  accountId: string;
  groupId?: string | null;
  kind: TaskInboxItemKindDto;
  safeTitle: string;
  createdAt: number;
  read: boolean;
}

// Commands: workspace_layout_begin() returns the last layoutSeq after hiding old views;
// workspace_snapshot(), workspace_action({action}), workspace_layout({bounds}).
// Events: workspace_changed carries a full WorkspaceSnapshot. Never log navigation URL parameters.
