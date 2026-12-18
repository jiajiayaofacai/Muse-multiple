export interface DownloadHistoryRecord {
  id: string;
  accountId: string;
  fileName: string;
  state: 'started' | 'saved' | 'failed' | 'unknown';
  createdAt: number;
  updatedAt: number;
}
export interface CreativeHistoryRecord {
  id: string;
  accountId: string;
  mode: 'image' | 'video';
  status: 'submitting' | 'processing' | 'completed' | 'failed' | 'unknown' | 'saved';
  createdAt: number;
  updatedAt: number;
  fileName: string | null;
  safeMessage: string | null;
  /** Omitted from older history payloads; never contains prompt, transcript, or credentials. */
  threadId?: string | null;
}
export interface TaskHistorySnapshot {
  revision: number;
  downloads: DownloadHistoryRecord[];
  creativeTasks: CreativeHistoryRecord[];
}
