import type { CollaborationGroup } from './feature-expansion';

/** Must match the native workdata_transfer MAX_PAYLOAD; includes UTF-8 JSON and Base64. */
export const MAX_WORKDATA_PAYLOAD_BYTES = 12 * 1024 * 1024;

export interface WorkdataDevicePeerDto { deviceId: string; publicKey: string; fingerprint: string }
export interface WorkdataDeviceSummaryDto { deviceId: string; pairingCode: string; peers: WorkdataDevicePeerDto[] }
export interface WorkdataPairingResultDto { deviceId: string; peerDeviceId: string; fingerprint: string }
export interface WorkdataSourceAccountDto { accountId: string; accountName: string }
export interface WorkdataGroupHistoryDto {
  groupId: string;
  messages: Array<{
    id: string;
    kind: 'user' | 'member' | 'notice';
    createdAt: number;
    text: string;
    accountId?: string | null;
    authorName?: string | null;
    status?: 'streaming' | 'done' | 'skipped' | 'error' | null;
    mediaCount?: number | null;
    mediaKinds?: Array<'image' | 'video'>;
    interactiveCard?: 'approval' | 'security' | 'connector' | null;
    cardSummary?: string | null;
    hasPopup?: boolean;
  }>;
}
export interface WorkdataPreviewDto {
  previewId: string;
  sourceDeviceId: string;
  accounts: WorkdataSourceAccountDto[];
  favoriteCount: number;
  groupCount: number;
  groupHistoryCount?: number;
  expiresAt: number;
}
export interface WorkdataAccountMappingDto { sourceAccountId: string; targetAccountId: string | null }
export interface WorkdataAccountDto {
  accountId: string;
  accountName: string;
  tags: string[];
  groupName: string | null;
  pinned: boolean;
  sortOrder: number;
}
export interface WorkdataFavoriteDto {
  id: string;
  kind: 'prompt' | 'image' | 'video';
  title: string;
  prompt: string;
  tags: string[];
  fileName: string | null;
  mime: string | null;
  blobSize: number;
  blobBase64: string | null;
  createdAt: number;
  updatedAt: number;
}
export interface WorkdataPayloadDto {
  version: 1;
  accounts: WorkdataAccountDto[];
  favorites: WorkdataFavoriteDto[];
  groups: CollaborationGroup[];
  groupHistories?: WorkdataGroupHistoryDto[];
}
export interface WorkdataImportResultDto {
  payload: WorkdataPayloadDto;
  mappedAccounts: number;
  favoriteCount: number;
  groupCount: number;
  groupHistoryCount?: number;
}
