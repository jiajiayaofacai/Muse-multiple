export type CreativeMode = 'image' | 'video';
export type CreativeTaskStatus = 'queued' | 'processing' | 'completed' | 'failed';
export type CreativeTaskStage =
  | 'preparing'
  | 'attaching'
  | 'submitting'
  | 'generating'
  | 'extracting'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type CreativeAccountStrategy = 'videoReady' | 'highestQuota' | 'random' | 'fixed';
export type CreativeVideoMode = 'standard' | 'edit' | 'extend';
export type CreativeReferenceKind = 'image' | 'video' | 'audio';

export interface CreativeReferenceInput {
  kind: CreativeReferenceKind;
  dataUrl: string;
  fileName?: string;
}

export interface CreativeBriefOptions {
  camera?: string;
  beats?: string;
  audio?: string;
  preserve?: string;
  avoid?: string;
}

export interface CreativeGenerateOptions {
  mode: CreativeMode;
  prompt: string;
  option: string;
  duration?: number;
  videoMode?: CreativeVideoMode;
  references?: CreativeReferenceInput[];
  referenceImage?: string;
  brief?: CreativeBriefOptions;
  strategy?: CreativeAccountStrategy;
  accountId?: string;
  autoFailover?: boolean;
}

export interface CreativeTask {
  id: string;
  mode: CreativeMode;
  status: CreativeTaskStatus;
  progress: number;
  mediaUrl: string | null;
  stage?: CreativeTaskStage;
  accountId?: string | null;
  errorCode?: string | null;
  safeMessage?: string | null;
  canCancel?: boolean;
  resolutionNote?: string | null;
}

/**
 * Manual creative_recover_task input. Native history supplies the original account/thread;
 * callers cannot choose another account, URL, prompt, or a new task ID.
 * Returns the same CreativeTask ID (processing, or completed only with validated in-memory media).
 * Unknown/unavailable results reject with an AppError rather than claiming completion:
 * creative_task_unknown, creative_recovery_unknown, creative_recovery_unavailable,
 * creative_recovery_account_missing, or creative_recovery_reauth_required.
 * creative_get_task never opens a view or starts recovery automatically.
 */
export interface CreativeRecoveryRequest {
  mode: CreativeMode;
  taskId: string;
}
