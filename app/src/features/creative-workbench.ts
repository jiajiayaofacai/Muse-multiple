import type {
  CreativeAccountStrategy,
  CreativeBriefOptions,
  CreativeMode,
  CreativeReferenceKind,
  CreativeTask,
  CreativeTaskStage,
  CreativeVideoMode,
} from '../../contracts/creative';
import { escapeHtml as esc, icon } from '../ui/markup';
import { CREATIVE_INSPIRATIONS, inspirationCategories } from './creative-inspirations';

const specs = {
  image: {
    heading: '图片工作台', field: '提示词', submit: '生成图片', reference: '参考图片',
    placeholder: '例如：清晨薄雾中的海边小屋，暖色窗灯，电影感构图（支持 @Image1 引用）',
    options: [
      ['1024x1024', '正方形 · 1:1 (1024)'],
      ['1536x1024', '横向 · 3:2 (1536)'],
      ['1024x1536', '纵向 · 2:3 (1536)'],
      ['1:1', '比例 · 1:1'],
      ['16:9', '宽屏 · 16:9'],
      ['9:16', '竖屏 · 9:16'],
      ['4:3', '经典 · 4:3'],
      ['3:4', '人像 · 3:4'],
      ['21:9', '电影 · 21:9'],
      ['3:2', '摄影 · 3:2'],
      ['2:3', '海报 · 2:3'],
    ],
  },
  video: {
    heading: '视频工作台', field: '视频提示词', submit: '生成视频', reference: '首帧图片',
    placeholder: '例如：镜头缓慢推近，海浪轻拍海边小屋，晨雾渐渐散开（支持 @Image1/@Video1/@Audio1）',
    options: [
      ['16:9', '横向 · 16:9'],
      ['1:1', '正方形 · 1:1'],
      ['9:16', '纵向 · 9:16'],
      ['21:9', '电影 · 21:9'],
      ['4:3', '经典 · 4:3'],
      ['3:4', '竖版 · 3:4'],
    ],
  },
} as const;

export const VIDEO_DURATIONS = [4, 6, 8, 10, 12, 15, 20, 30] as const;

export const STAGE_LABELS: Record<CreativeTaskStage, string> = {
  preparing: '准备中',
  attaching: '上传参考',
  submitting: '提交中',
  generating: '生成中',
  extracting: '提取结果',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export interface ExtraReferenceItem {
  id: string;
  kind: CreativeReferenceKind;
  file: File;
  tag: string;
  previewUrl?: string;
}

export interface CreativeProject {
  id: string;
  name: string;
}

export const emptyResults = '<div class="creative-empty"><strong>还没有生成任务</strong></div>';

export function creativePage(mode: CreativeMode): string {
  const spec = specs[mode];
  const aspectId = mode === 'image' ? 'creative-size' : 'creative-ratio';
  const categories = inspirationCategories(mode);
  const ratioGlyph = (value: string): string => {
    const map: Record<string, [number, number]> = {
      '1024x1024': [12, 12], '1:1': [12, 12],
      '1536x1024': [14, 10], '3:2': [14, 10],
      '1024x1536': [10, 14], '2:3': [10, 14],
      '16:9': [15, 9], '9:16': [9, 15],
      '4:3': [13, 10], '3:4': [10, 13], '21:9': [16, 7],
    };
    const [w, h] = map[value] ?? [12, 12];
    return `<i class="ratio-glyph" style="width:${w}px;height:${h}px" aria-hidden="true"></i>`;
  };
  const ratioChips = `<div class="ui-chip-group" data-chip-group="${aspectId}" role="group" aria-label="${mode === 'image' ? '图片' : '视频'}比例快捷选择">${spec.options.map(([value], idx) => {
    const shortLabel = value.includes('x') ? (value === '1024x1024' ? '1:1' : value === '1536x1024' ? '3:2' : '2:3') : value;
    return `<button type="button" class="ui-chip${idx === 0 ? ' active' : ''}" data-select-target="${aspectId}" data-select-value="${value}">${ratioGlyph(value)}<span>${shortLabel}</span></button>`;
  }).join('')}</div>`;
  const durationChips = mode === 'video'
    ? `<div class="creative-control-block"><span class="creative-control-label">视频时长</span><div class="ui-chip-group" data-chip-group="creative-duration" role="group" aria-label="视频时长快捷选择">${VIDEO_DURATIONS.map(sec => `<button type="button" class="ui-chip${sec === 8 ? ' active' : ''}" data-select-target="creative-duration" data-select-value="${sec}">${sec}s</button>`).join('')}</div></div>`
    : '';
  const strategyChips = `<div class="ui-chip-group" data-chip-group="creative-strategy" role="group" aria-label="账号策略快捷选择">${[
    ['videoReady', mode === 'video' ? '视频就绪' : '就绪优先'],
    ['highestQuota', '最高额度'],
    ['random', '随机分配'],
    ['fixed', '指定账号'],
  ].map(([value, label], idx) => `<button type="button" class="ui-chip${idx === 0 ? ' active' : ''}" data-select-target="creative-strategy" data-select-value="${value}">${label}</button>`).join('')}</div>`;
  const videoExtras = mode === 'video'
    ? `<label class="creative-inline-field" for="creative-video-mode"><span>视频模式</span><select id="creative-video-mode" name="videoMode"><option value="standard">标准生成</option><option value="edit">视频编辑 (edit)</option><option value="extend">视频续写 (extend)</option></select></label>
       <label class="creative-inline-field visually-hidden" for="creative-duration"><span>时长</span><select id="creative-duration" name="duration">${VIDEO_DURATIONS.map(sec => `<option value="${sec}" ${sec === 8 ? 'selected' : ''}>${sec} 秒</option>`).join('')}</select></label>`
    : '';
  return `<div class="page creative-page" data-creative-mode="${mode}">
    <header class="page-heading creative-heading">
      <div class="creative-heading-title"><h1>${spec.heading}</h1><div class="creative-project-bar" role="group" aria-label="项目分组"><select id="creative-project-select" name="projectId" aria-label="当前项目"></select><button type="button" class="secondary creative-mini-btn" data-action="creative-new-project">新建项目</button></div></div>
      <div class="creative-heading-stats"><span class="creative-pool-capsule" role="status"></span><span class="creative-pool-badge">账号池</span></div>
    </header>
    <div class="creative-grid"><form class="creative-generate-form" action="#" method="post" novalidate aria-labelledby="creative-prompt-heading">
      <div class="creative-section-heading"><h2 id="creative-prompt-heading">${spec.field}</h2><span>最多 4000 字</span></div>
      <label class="visually-hidden" for="creative-prompt">${spec.field}</label><textarea id="creative-prompt" name="prompt" rows="5" maxlength="4000" required placeholder="${spec.placeholder}" aria-describedby="creative-prompt-help creative-submit-error"></textarea>
      <div class="creative-control-block"><span class="creative-control-label">${mode === 'image' ? '画面比例' : '视频比例'}</span>${ratioChips}</div>
      ${durationChips}
      <div class="creative-options">
        <label class="creative-inline-field visually-hidden" for="${aspectId}"><span>${mode === 'image' ? '图片' : '视频'}比例</span><select id="${aspectId}" name="${mode === 'image' ? 'size' : 'aspectRatio'}">${spec.options.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
        ${videoExtras}
      </div>
      <div class="creative-control-block"><span class="creative-control-label">账号策略</span>${strategyChips}</div>
      <div class="creative-strategy-row">
        <label class="creative-inline-field visually-hidden" for="creative-strategy"><span>账号策略</span><select id="creative-strategy" name="strategy"><option value="videoReady">${mode === 'video' ? '视频就绪优先' : '就绪账号优先'}</option><option value="highestQuota">最高额度优先</option><option value="random">随机分配</option><option value="fixed">指定账号</option></select></label>
        <label class="creative-inline-field creative-fixed-account-wrap" for="creative-fixed-account" hidden><span>目标账号</span><select id="creative-fixed-account" name="fixedAccountId"><option value="">请选择账号</option></select></label>
        <label class="ui-switch creative-check-inline"><input type="checkbox" name="autoFailover" checked><span>冷却自动换号</span></label>
      </div>
      <div class="creative-reference" data-dropzone="creative-ref">
        <label for="creative-reference">${spec.reference}（可选）</label>
        <div class="creative-reference-row"><input type="file" id="creative-reference" name="referenceImage" accept="image/png,image/jpeg,image/webp" aria-describedby="creative-reference-help creative-file-error"><button type="button" class="icon-button" data-action="creative-remove-reference" aria-label="移除${spec.reference}" title="移除${spec.reference}" hidden>${icon('close')}</button></div>
        <span class="creative-reference-name" role="status"></span>
        ${mode === 'video' ? '<div class="creative-reference-row"><label for="creative-end-frame">尾帧图片（可选）</label><input type="file" id="creative-end-frame" name="endFrameImage" accept="image/png,image/jpeg,image/webp"></div>' : ''}
        <div class="creative-multi-ref-bar"><input type="file" class="visually-hidden" id="creative-extra-ref" name="extraReferences" multiple accept="image/png,image/jpeg,image/webp,video/mp4,video/webm,audio/mpeg,audio/wav,audio/mp4,audio/ogg"><button type="button" class="secondary creative-mini-btn" data-action="creative-add-extra-ref">追加多参考素材（最多 5 项）</button><span class="creative-drop-hint">支持拖放图/视频/音频</span></div>
        <div class="creative-ref-chips" aria-label="已添加参考素材，点击插入标签"></div>
        <p id="creative-reference-help" class="creative-help">单张本机 PNG、JPEG 或 WebP 图片，最大 8 MiB；超过 7 MiB 时将自动预压缩。视频 ≤ 24 MiB / 音频 ≤ 12 MiB。</p>
        <p id="creative-file-error" class="creative-error" role="alert"></p>
      </div>
      <details class="creative-brief-box">
        <summary>导演 Brief（可选：镜头 / 节奏 / 音频 / 约束）</summary>
        <div class="creative-brief-grid">
          <label><span>镜头运镜</span><input type="text" name="briefCamera" maxlength="300" placeholder="例如：缓慢推近，85mm 浅景深"></label>
          <label><span>节奏分镜</span><input type="text" name="briefBeats" maxlength="400" placeholder="例如：0-3s 开场；3-6s 主体特写；6-8s 收尾"></label>
          <label><span>音频氛围</span><input type="text" name="briefAudio" maxlength="300" placeholder="例如：轻柔雨声与环境白噪音"></label>
          <label><span>保持不变</span><input type="text" name="briefPreserve" maxlength="300" placeholder="例如：主体服装、光照方向"></label>
          <label><span>避免元素</span><input type="text" name="briefAvoid" maxlength="300" placeholder="例如：水印、文字畸变、画面闪烁"></label>
        </div>
      </details>
      <p id="creative-prompt-help" class="creative-help">默认按策略分配，也可从已添加的 Muse 账号中随机分配。</p>
      <p id="creative-submit-error" class="creative-error" role="alert"></p>
      <div class="creative-submit-row">
        <button type="submit" class="primary creative-submit" disabled>${spec.submit}</button>
        <button type="button" class="secondary creative-mini-btn" data-action="creative-reset-form">清空表单</button>
      </div>
      <p class="creative-disabled-note">请先添加 Muse 账号。</p>
    </form>
    <section class="creative-results-panel" aria-labelledby="creative-results-heading">
      <div class="creative-section-heading">
        <div class="creative-panel-tabs" role="tablist" aria-label="右侧视图">
          <button type="button" role="tab" class="creative-tab-btn active" data-creative-tab="works" aria-selected="true">我的作品</button>
          <button type="button" role="tab" class="creative-tab-btn" data-creative-tab="inspirations" aria-selected="false">灵感模板</button>
        </div>
        <h2 id="creative-results-heading" class="visually-hidden">任务与结果</h2>
        <span class="creative-active-count" role="status">0 项进行中</span>
      </div>
      <div class="creative-works-pane" data-pane="works">
        <div class="creative-results">${emptyResults}</div>
      </div>
      <div class="creative-inspirations-pane" data-pane="inspirations" hidden>
        <div class="creative-insp-filters">
          <select name="inspCategory" aria-label="模板分类">${categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
          <input type="search" name="inspSearch" aria-label="搜索灵感模板" placeholder="搜索模板或标签…">
        </div>
        <div class="creative-insp-list">${renderInspirationCards(mode, '全部', '')}</div>
      </div>
    </section></div>
    <dialog class="creative-lightbox" aria-label="作品预览灯箱"><header><strong class="creative-lightbox-title">预览</strong><button type="button" class="icon-button" data-action="creative-close-lightbox" aria-label="关闭预览">${icon('close')}</button></header><div class="creative-lightbox-body"></div></dialog>
  </div>`;
}

export function renderInspirationCards(mode: CreativeMode, category: string, query: string): string {
  const normalized = query.trim().toLocaleLowerCase();
  const list = CREATIVE_INSPIRATIONS.filter(item => {
    if (item.mode !== mode) return false;
    if (category !== '全部' && item.category !== category) return false;
    if (!normalized) return true;
    return `${item.title} ${item.category} ${item.prompt} ${item.tags.join(' ')}`.toLocaleLowerCase().includes(normalized);
  });
  if (!list.length) return '<div class="creative-empty"><strong>没有匹配的灵感模板</strong></div>';
  return list.map(item => `<article class="creative-insp-card" data-insp-id="${esc(item.id)}">
    <header><strong>${esc(item.title)}</strong><span class="creative-insp-meta">${esc(item.category)} · ${esc(item.option)}${item.duration ? ` · ${item.duration}s` : ''}${item.videoMode && item.videoMode !== 'standard' ? ` · ${item.videoMode}` : ''}</span></header>
    <p>${esc(item.prompt)}</p>
    <footer><span class="creative-insp-tags">${item.tags.map(t => `<em>#${esc(t)}</em>`).join(' ')}</span><button type="button" class="secondary creative-mini-btn" data-action="creative-apply-insp" data-insp-id="${esc(item.id)}">一键应用</button></footer>
  </article>`).join('');
}

export type QueryIssue = { state: 'retrying' | 'paused' | 'stopped'; attempts: number; message: string };
export function inProgress(task: CreativeTask, issue?: QueryIssue): boolean {
  return (task.status === 'queued' || task.status === 'processing') && (!issue || issue.state === 'retrying');
}

export interface TaskBodyExtras {
  accountName?: string;
  projectName?: string;
  saved?: boolean;
  favorited?: boolean;
  cancelling?: boolean;
}

export function taskBody(task: CreativeTask, prompt: string, index: number, issue?: QueryIssue, extras?: TaskBodyExtras): string {
  const stageText = task.stage ? STAGE_LABELS[task.stage] : '';
  const label = issue
    ? { retrying: '暂时无法查询，稍后自动重试', paused: '已暂停查询', stopped: '已停止查询' }[issue.state]
    : task.stage === 'cancelled'
      ? '已取消'
      : { queued: '排队中', processing: stageText || '生成中', failed: '生成失败，请检查账号登录状态', completed: '已完成' }[task.status];
  const progress = task.status === 'completed' ? 100 : task.progress;
  const media = task.status !== 'completed' ? '' : !task.mediaUrl
    ? '<p class="creative-result-note">任务已完成，服务未返回本机可预览的媒体链接。</p>'
    : task.mode === 'image'
      ? `<button type="button" class="creative-media-trigger" data-action="creative-lightbox" aria-label="放大查看生成图片"><img class="creative-image-result" src="${esc(task.mediaUrl)}" alt="生成结果：${esc(prompt)}" referrerpolicy="no-referrer"></button>`
      : `<video class="creative-video-result" src="${esc(task.mediaUrl)}" controls preload="metadata" playsinline aria-label="生成结果：${esc(prompt)}" referrerpolicy="no-referrer"></video>`;
  const metaChips = [
    extras?.accountName ? `<span class="creative-chip">${esc(extras.accountName)}</span>` : '',
    extras?.projectName ? `<span class="creative-chip project">${esc(extras.projectName)}</span>` : '',
    stageText && task.status === 'processing' ? `<span class="creative-chip stage">${esc(stageText)}</span>` : '',
  ].filter(Boolean).join('');
  const canCancel = inProgress(task, issue) && task.canCancel !== false;
  const statusNote = task.safeMessage && task.status === 'failed'
    ? `<p class="creative-result-note creative-error">${esc(task.safeMessage)}</p>`
    : '';
  const completedActions = task.status === 'completed'
    ? `<footer class="creative-task-actions">
        ${task.mediaUrl ? '<button type="button" class="secondary" data-action="creative-lightbox">查看大图/视频</button>' : ''}
        <button type="button" class="secondary" data-action="creative-save">${extras?.saved ? '已保存' : '保存到下载目录'}</button>
        <button type="button" class="secondary" data-action="creative-favorite">${extras?.favorited ? '已收藏' : '收藏到素材库'}</button>
        <button type="button" class="secondary" data-action="creative-reuse">复用参数</button>
        <span class="creative-save-status" role="status"></span>
      </footer>`
    : `<footer class="creative-task-actions">
        ${canCancel ? `<button type="button" class="secondary" data-action="creative-cancel"${extras?.cancelling ? ' disabled' : ''}>${extras?.cancelling ? '正在取消…' : '取消任务'}</button>` : ''}
        ${task.status === 'failed' ? '<button type="button" class="secondary" data-action="creative-reuse">复用参数</button>' : ''}
      </footer>`;
  return `<header class="creative-task-head"><div><div class="creative-task-meta"><span class="creative-task-index">任务 ${index}</span>${metaChips}</div><strong>${esc(prompt)}</strong></div><span class="creative-task-status ${task.status}" role="status">${label}</span></header>
    ${task.status === 'failed' ? '' : `<progress max="100" value="${progress}" aria-label="${label} ${progress}%"></progress>`}${media}${statusNote}
    ${issue ? `<p class="creative-result-note">${esc(issue.message)}</p>` : ''}${issue?.state === 'paused' ? '<button type="button" class="secondary" data-action="creative-retry">重新查询</button>' : ''}
    ${completedActions}`;
}

const formats: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const extraFormats: Record<string, { kind: CreativeReferenceKind; mime: string; maxBytes: number }> = {
  png: { kind: 'image', mime: 'image/png', maxBytes: 8 * 1024 * 1024 },
  jpg: { kind: 'image', mime: 'image/jpeg', maxBytes: 8 * 1024 * 1024 },
  jpeg: { kind: 'image', mime: 'image/jpeg', maxBytes: 8 * 1024 * 1024 },
  webp: { kind: 'image', mime: 'image/webp', maxBytes: 8 * 1024 * 1024 },
  mp4: { kind: 'video', mime: 'video/mp4', maxBytes: 24 * 1024 * 1024 },
  webm: { kind: 'video', mime: 'video/webm', maxBytes: 24 * 1024 * 1024 },
  mp3: { kind: 'audio', mime: 'audio/mpeg', maxBytes: 12 * 1024 * 1024 },
  wav: { kind: 'audio', mime: 'audio/wav', maxBytes: 12 * 1024 * 1024 },
  m4a: { kind: 'audio', mime: 'audio/mp4', maxBytes: 12 * 1024 * 1024 },
  ogg: { kind: 'audio', mime: 'audio/ogg', maxBytes: 12 * 1024 * 1024 },
};
const mimeToKind: Record<string, CreativeReferenceKind> = {
  'image/png': 'image', 'image/jpeg': 'image', 'image/webp': 'image',
  'video/mp4': 'video', 'video/webm': 'video',
  'audio/mpeg': 'audio', 'audio/mp3': 'audio', 'audio/wav': 'audio', 'audio/x-wav': 'audio', 'audio/mp4': 'audio', 'audio/ogg': 'audio',
};

function imageType(file: File): string | undefined {
  // Windows may omit the MIME type; native validation also checks the actual bytes.
  return file.type || formats[file.name.split('.').pop()!.toLowerCase()];
}

export function referenceKindAndLimit(file: File): { kind: CreativeReferenceKind; mime: string; maxBytes: number } | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (file.type && mimeToKind[file.type]) {
    const kind = mimeToKind[file.type];
    const maxBytes = kind === 'image' ? 8 * 1024 * 1024 : kind === 'video' ? 24 * 1024 * 1024 : 12 * 1024 * 1024;
    return { kind, mime: file.type, maxBytes };
  }
  return extraFormats[ext] ?? null;
}

export function referenceError(files: FileList | null): string {
  if (!files?.length) return '';
  if (files.length !== 1) return '每次只能选择一张图片。';
  const file = files[0];
  if (!file.size || file.size > 8 * 1024 * 1024) return '图片不能为空，且不能超过 8 MiB。';
  return Object.values(formats).includes(imageType(file) ?? '') ? '' : '请选择 PNG、JPEG 或 WebP 格式的本机图片。';
}

export function readReference(file: File): Promise<string> {
  const type = imageType(file)!;
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject({ safeMessage: '无法读取本机图片，请重新选择文件。' });
    reader.onerror = reader.onabort = fail;
    reader.onload = () => typeof reader.result === 'string' && reader.result.startsWith(`data:${type};base64,`) ? resolve(reader.result) : fail();
    reader.readAsDataURL(file.type ? file : file.slice(0, file.size, type));
  });
}

export function readReferenceAny(file: File, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject({ safeMessage: `无法读取参考文件：${file.name}` });
    reader.onerror = reader.onabort = fail;
    reader.onload = () => typeof reader.result === 'string' && reader.result.startsWith('data:') ? resolve(reader.result) : fail();
    reader.readAsDataURL(file.type === mime ? file : file.slice(0, file.size, mime));
  });
}

export function buildRefTags(items: Array<{ kind: CreativeReferenceKind }>): string[] {
  const counts = { image: 0, video: 0, audio: 0 };
  return items.map(item => {
    counts[item.kind] += 1;
    const prefix = item.kind === 'image' ? '@Image' : item.kind === 'video' ? '@Video' : '@Audio';
    return `${prefix}${counts[item.kind]}`;
  });
}

export function insertAtCursor(textarea: HTMLTextAreaElement, text: string): void {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const needsSpaceBefore = start > 0 && !/\s/.test(textarea.value[start - 1]);
  const snippet = `${needsSpaceBefore ? ' ' : ''}${text} `;
  textarea.value = textarea.value.slice(0, start) + snippet + textarea.value.slice(end);
  const nextPos = start + snippet.length;
  textarea.selectionStart = textarea.selectionEnd = nextPos;
  textarea.focus();
}

export function readBriefOptions(form: HTMLFormElement): CreativeBriefOptions | undefined {
  const val = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value.trim() || undefined;
  const brief: CreativeBriefOptions = {
    camera: val('briefCamera'),
    beats: val('briefBeats'),
    audio: val('briefAudio'),
    preserve: val('briefPreserve'),
    avoid: val('briefAvoid'),
  };
  return Object.values(brief).some(Boolean) ? brief : undefined;
}

export function generationError(mode: CreativeMode, prompt: string, aspect: string, duration?: number, videoMode?: CreativeVideoMode): string {
  if (!prompt || [...prompt].length > 4000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(prompt)) return '请填写提示词（最多 4000 字），并移除不可见控制字符。';
  if (!specs[mode].options.some(([value]) => value === aspect)) return '请选择有效的生成比例。';
  if (mode === 'video' && duration !== undefined && (!Number.isInteger(duration) || duration < 4 || duration > 30)) {
    return '视频时长需在 4 到 30 秒之间。';
  }
  if (videoMode !== undefined && !['standard', 'edit', 'extend'].includes(videoMode)) {
    return '视频模式无效。';
  }
  return '';
}

export type { CreativeAccountStrategy };
