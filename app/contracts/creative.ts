export type CreativeMode = 'image' | 'video';
export type CreativeTaskStatus = 'queued' | 'processing' | 'completed' | 'failed';
export interface CreativeTask { id: string; mode: CreativeMode; status: CreativeTaskStatus; progress: number; mediaUrl: string | null }

/**
 * Manual creative_recover_task input. Native history supplies the original account/thread;
 * callers cannot choose another account, URL, prompt, or a new task ID.
 * Returns the same CreativeTask ID (processing, or completed only with validated in-memory media).
 * Unknown/unavailable results reject with an AppError rather than claiming completion:
 * creative_task_unknown, creative_recovery_unknown, creative_recovery_unavailable,
 * creative_recovery_account_missing, or creative_recovery_reauth_required.
 * creative_get_task never opens a view or starts recovery automatically.
 */
export interface CreativeRecoveryRequest { mode: CreativeMode; taskId: string }
