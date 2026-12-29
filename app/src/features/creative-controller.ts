import type {
  CreativeAccountStrategy,
  CreativeBriefOptions,
  CreativeGenerateOptions,
  CreativeMode,
  CreativeReferenceInput,
  CreativeTask,
  CreativeVideoMode,
} from '../../contracts/creative';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { safeError, type NativeBridge } from '../bridge/native';
import { CREATIVE_INSPIRATIONS } from './creative-inspirations';
import { saveMediaToLibrary, savePromptToLibrary } from './creative-library';
import {
  buildRefTags,
  creativePage,
  generationError,
  inProgress,
  insertAtCursor,
  readBriefOptions,
  readReference,
  readReferenceAny,
  referenceError,
  referenceKindAndLimit,
  renderInspirationCards,
  taskBody,
  type CreativeProject,
  type ExtraReferenceItem,
  type QueryIssue,
} from './creative-workbench';
import { preprocessImageForUpload } from './media-preprocess';
import { accountLabel, poolQuotaSummary } from './workspace-state';

const PROJECTS_KEY = 'muse-creative-projects-v1';
const DEFAULT_PROJECT: CreativeProject = { id: 'default', name: '默认项目' };
const MAX_REFERENCES = 5;

interface SavedParams {
  prompt: string;
  option: string;
  duration?: number;
  videoMode?: CreativeVideoMode;
  brief?: CreativeBriefOptions;
  strategy?: CreativeAccountStrategy;
  accountId?: string;
}

interface Job {
  task: CreativeTask;
  prompt: string;
  index: number;
  card: HTMLElement;
  projectId: string;
  params: SavedParams;
  issue?: QueryIssue;
  save: 'ready' | 'saving' | 'saved';
  favorited: boolean;
  cancelling: boolean;
}

function loadProjects(): CreativeProject[] {
  try {
    const raw = window.localStorage.getItem(PROJECTS_KEY);
    if (!raw) return [DEFAULT_PROJECT];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [DEFAULT_PROJECT];
    const clean = parsed.filter((p): p is CreativeProject => !!p && typeof p.id === 'string' && typeof p.name === 'string' && p.name.trim().length > 0).slice(0, 30);
    return clean.some(p => p.id === 'default') ? clean : [DEFAULT_PROJECT, ...clean];
  } catch {
    return [DEFAULT_PROJECT];
  }
}

function persistProjects(projects: CreativeProject[]): void {
  try { window.localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects)); } catch { /* ignore quota */ }
}

const find = <T extends HTMLElement = HTMLElement>(root: HTMLElement, selector: string) => root.querySelector<T>(selector)!;

function modeView(mode: CreativeMode) {
  const template = document.createElement('template');
  template.innerHTML = creativePage(mode);
  const page = template.content.firstElementChild as HTMLElement;
  const durationEl = page.querySelector<HTMLSelectElement>('#creative-duration');
  if (durationEl) durationEl.value = '8';
  return {
    mode,
    page,
    form: find<HTMLFormElement>(page, 'form'),
    prompt: find<HTMLTextAreaElement>(page, '#creative-prompt'),
    aspect: find<HTMLSelectElement>(page, mode === 'image' ? '#creative-size' : '#creative-ratio'),
    strategy: find<HTMLSelectElement>(page, '#creative-strategy'),
    fixedWrap: find(page, '.creative-fixed-account-wrap'),
    fixedAccount: find<HTMLSelectElement>(page, '#creative-fixed-account'),
    autoFailover: find<HTMLInputElement>(page, '[name="autoFailover"]'),
    videoMode: page.querySelector<HTMLSelectElement>('#creative-video-mode'),
    duration: page.querySelector<HTMLSelectElement>('#creative-duration'),
    file: find<HTMLInputElement>(page, '[name="referenceImage"]'),
    extraFile: find<HTMLInputElement>(page, '[name="extraReferences"]'),
    dropzone: find(page, '[data-dropzone="creative-ref"]'),
    refChips: find(page, '.creative-ref-chips'),
    submit: find<HTMLButtonElement>(page, '.creative-submit'),
    remove: find<HTMLButtonElement>(page, '[data-action="creative-remove-reference"]'),
    projectSelect: find<HTMLSelectElement>(page, '#creative-project-select'),
    poolCapsule: find(page, '.creative-pool-capsule'),
    results: find(page, '.creative-results'),
    worksPane: find(page, '[data-pane="works"]'),
    inspPane: find(page, '[data-pane="inspirations"]'),
    inspCategory: find<HTMLSelectElement>(page, '[name="inspCategory"]'),
    inspSearch: find<HTMLInputElement>(page, '[name="inspSearch"]'),
    inspList: find(page, '.creative-insp-list'),
    lightbox: find<HTMLDialogElement>(page, '.creative-lightbox'),
    lightboxBody: find(page, '.creative-lightbox-body'),
    lightboxTitle: find(page, '.creative-lightbox-title'),
    jobs: new Map<string, Job>(),
    extraRefs: [] as ExtraReferenceItem[],
    activeProjectId: 'default',
    submitting: false,
  };
}

type View = ReturnType<typeof modeView>;

export function createCreativeWorkbench(host: HTMLElement, bridge: NativeBridge) {
  // The two detached pages own their drafts (including FileList); only one is mounted.
  const views = { image: modeView('image'), video: modeView('video') };
  const modes = Object.values(views);
  let projects = loadProjects();
  let latestSnapshot: WorkspaceSnapshot | null = null;
  let ready = false, accounts = 0, disposed = false, pollTimer = 0, polling = false;
  const usable = () => ready && !disposed;

  function projectName(id: string): string {
    return projects.find(p => p.id === id)?.name ?? DEFAULT_PROJECT.name;
  }

  function ownerName(accountId: string | null | undefined): string | undefined {
    if (!accountId) return undefined;
    const acc = latestSnapshot?.accounts.find(a => a.id === accountId);
    return acc ? accountLabel(acc) : undefined;
  }

  function renderProjects(view: View) {
    const prev = view.activeProjectId;
    view.projectSelect.innerHTML = [
      `<option value="all">全部项目</option>`,
      ...projects.map(p => `<option value="${p.id.replace(/"/g, '&quot;')}">${p.name.replace(/</g, '&lt;')}</option>`),
    ].join('');
    if (prev === 'all' || projects.some(p => p.id === prev)) view.projectSelect.value = prev;
    else { view.activeProjectId = 'default'; view.projectSelect.value = 'default'; }
    applyProjectFilter(view);
  }

  function applyProjectFilter(view: View) {
    const filter = view.activeProjectId;
    let shown = 0;
    for (const job of view.jobs.values()) {
      const visible = filter === 'all' || job.projectId === filter;
      job.card.hidden = !visible;
      if (visible) shown += 1;
    }
    const empty = view.results.querySelector('.creative-empty');
    if (empty) (empty as HTMLElement).hidden = shown > 0;
  }

  function renderAccountsDropdown(view: View) {
    const prev = view.fixedAccount.value;
    const list = latestSnapshot?.accounts ?? [];
    view.fixedAccount.innerHTML = `<option value="">请选择账号</option>${list.map(acc => `<option value="${acc.id.replace(/"/g, '&quot;')}">${accountLabel(acc).replace(/</g, '&lt;')}</option>`).join('')}`;
    view.fixedAccount.value = list.some(acc => acc.id === prev) ? prev : '';
    view.fixedWrap.hidden = view.strategy.value !== 'fixed';
  }

  function renderPoolCapsule(view: View) {
    const summary = poolQuotaSummary(latestSnapshot);
    if (!summary.total) {
      view.poolCapsule.textContent = '';
      view.poolCapsule.hidden = true;
      return;
    }
    const parts = [`可用 ${summary.ready}/${summary.total}`];
    if (summary.cooling) parts.push(`冷却 ${summary.cooling}`);
    if (summary.hibernated) parts.push(`休眠 ${summary.hibernated}`);
    if (summary.avgRemaining != null) parts.push(`均余 ${summary.avgRemaining}%`);
    view.poolCapsule.textContent = parts.join(' · ');
    view.poolCapsule.hidden = false;
  }

  function renderRefChips(view: View) {
    const allKinds: Array<{ kind: ExtraReferenceItem['kind']; label: string; removeId?: string; isPrimary?: boolean }> = [];
    const primary = view.file.files?.[0];
    if (primary) {
      allKinds.push({ kind: 'image', label: primary.name.replace(/^.*[\\/]/, ''), isPrimary: true });
    }
    for (const item of view.extraRefs) {
      allKinds.push({ kind: item.kind, label: item.file.name.replace(/^.*[\\/]/, ''), removeId: item.id });
    }
    const tags = buildRefTags(allKinds);
    view.refChips.innerHTML = allKinds.map((entry, idx) => {
      const tag = tags[idx];
      const safeLabel = entry.label.replace(/</g, '&lt;');
      const removeBtn = entry.removeId
        ? `<button type="button" class="creative-ref-chip-remove" data-remove-extra="${entry.removeId}" aria-label="移除 ${tag}">×</button>`
        : '';
      return `<span class="creative-ref-chip"><button type="button" class="creative-ref-tag-btn" data-insert-tag="${tag}" title="点击插入 ${tag}">${tag}</button><span class="creative-ref-chip-name">${safeLabel}</span>${removeBtn}</span>`;
    }).join('');
  }

  function refreshSubmit(view: View) {
    view.submit.disabled = !usable() || !accounts || view.submitting || !!referenceError(view.file.files);
    view.submit.textContent = view.submitting ? '正在提交…' : view.mode === 'image' ? '生成图片' : '生成视频';
  }

  function controls() {
    for (const view of modes) {
      view.prompt.disabled = view.aspect.disabled = view.file.disabled = view.remove.disabled = view.extraFile.disabled = !ready;
      view.strategy.disabled = view.fixedAccount.disabled = view.autoFailover.disabled = !ready;
      if (view.videoMode) view.videoMode.disabled = !ready;
      if (view.duration) view.duration.disabled = !ready;
      const note = find(view.page, '.creative-disabled-note');
      note.textContent = ready ? '请先添加 Muse 账号，并在账号页完成登录。' : '请在桌面应用中打开创意台。';
      note.hidden = ready && accounts > 0;
      find(view.page, '.creative-pool-badge').textContent = '账号池 · ' + accounts;
      renderProjects(view);
      renderAccountsDropdown(view);
      renderPoolCapsule(view);
      renderRefChips(view);
      refreshSubmit(view);
      for (const job of view.jobs.values()) {
        job.card.querySelectorAll<HTMLButtonElement>('button[data-action="creative-save"]').forEach(btn => {
          btn.disabled = !usable() || job.save !== 'ready';
        });
      }
    }
  }

  function count(view: View) {
    find(view.page, '.creative-active-count').textContent = `${[...view.jobs.values()].filter(job => inProgress(job.task, job.issue)).length} 项进行中`;
  }

  function draw(view: View, job: Job) {
    job.card.innerHTML = taskBody(job.task, job.prompt, job.index, job.issue, {
      accountName: ownerName(job.task.accountId),
      projectName: projectName(job.projectId),
      saved: job.save === 'saved',
      favorited: job.favorited,
      cancelling: job.cancelling,
    });
    const saveBtn = job.card.querySelector<HTMLButtonElement>('button[data-action="creative-save"]');
    if (saveBtn) saveBtn.disabled = !usable() || job.save !== 'ready';
    const retryBtn = job.card.querySelector<HTMLButtonElement>('button[data-action="creative-retry"]');
    if (retryBtn) retryBtn.disabled = !usable();
    count(view);
    applyProjectFilter(view);
  }

  function schedule() {
    if (usable() && !pollTimer && !polling && modes.some(view => [...view.jobs.values()].some(job => inProgress(job.task, job.issue)))) {
      pollTimer = window.setTimeout(() => { void poll(); }, 2500);
    }
  }

  async function poll() {
    pollTimer = 0;
    polling = true;
    await Promise.all(modes.flatMap(view => [...view.jobs.values()].filter(job => inProgress(job.task, job.issue)).map(async job => {
      try {
        const task = await bridge.creativeTask(view.mode, job.task.id);
        if (disposed) return;
        if (task.mode !== view.mode || task.id !== job.task.id) throw { retryable: false, safeMessage: '服务返回的任务编号或类型不匹配。' };
        job.task = task;
        job.issue = undefined;
        if (task.status === 'failed' || task.stage === 'cancelled') job.cancelling = false;
      } catch (error) {
        if (disposed) return;
        const attempts = (job.issue?.attempts ?? 0) + 1;
        const terminal = !!error && typeof error === 'object' && (('retryable' in error && error.retryable === false) || ('code' in error && error.code === 'creative_task_not_found'));
        job.issue = { attempts, state: terminal ? 'stopped' : attempts >= 3 ? 'paused' : 'retrying', message: safeError(error) };
      }
      draw(view, job);
    })));
    polling = false;
    schedule();
  }

  async function collectReferences(view: View): Promise<{ primary?: string; extras: CreativeReferenceInput[] }> {
    const primaryFile = view.file.files?.[0];
    let primary: string | undefined;
    const allRefs: CreativeReferenceInput[] = [];
    if (primaryFile) {
      if (primaryFile.size > 7 * 1024 * 1024) {
        const processed = await preprocessImageForUpload(primaryFile);
        primary = processed.dataUrl;
      } else {
        primary = await readReference(primaryFile);
      }
      if (view.extraRefs.length > 0) {
        allRefs.push({ kind: 'image', dataUrl: primary, fileName: primaryFile.name });
      }
    }
    for (const item of view.extraRefs) {
      const info = referenceKindAndLimit(item.file);
      if (!info) throw { safeMessage: `不支持的参考文件类型：${item.file.name}` };
      const dataUrl = item.kind === 'image' && item.file.size > 7 * 1024 * 1024
        ? (await preprocessImageForUpload(item.file)).dataUrl
        : await readReferenceAny(item.file, info.mime);
      allRefs.push({ kind: item.kind, dataUrl, fileName: item.file.name });
    }
    return { primary, extras: allRefs };
  }

  async function generate(view: View) {
    if (!host.contains(view.page) || !usable() || !accounts || view.submitting) return;
    const fileProblem = referenceError(view.file.files);
    const fileError = find(view.page, '#creative-file-error');
    fileError.textContent = fileProblem;
    const error = find(view.page, '#creative-submit-error');
    const prompt = view.prompt.value.trim();
    const aspect = view.aspect.value;
    const duration = view.duration ? Number(view.duration.value) : undefined;
    const videoMode = view.videoMode ? (view.videoMode.value as CreativeVideoMode) : undefined;
    const promptProblem = generationError(view.mode, prompt, aspect, duration, videoMode);
    error.textContent = promptProblem;
    view.file.setAttribute('aria-invalid', String(!!fileProblem));
    view.prompt.setAttribute('aria-invalid', String(!!promptProblem));
    if (fileProblem) { view.file.focus(); return; }
    if (promptProblem) { view.prompt.focus(); return; }

    const strategy = view.strategy.value as CreativeAccountStrategy;
    const fixedAccountId = view.fixedAccount.value;
    if (strategy === 'fixed' && !fixedAccountId) {
      error.textContent = '选择“指定账号”策略时请先选择一个目标账号。';
      view.fixedAccount.focus();
      return;
    }

    view.submitting = true;
    refreshSubmit(view);
    try {
      const { primary, extras } = await collectReferences(view);
      if (disposed) return;
      if (!accounts) throw { safeMessage: '账号池为空，未提交任务。' };
      const brief = readBriefOptions(view.form);
      const options: Partial<CreativeGenerateOptions> = {
        duration: view.mode === 'video' ? duration : undefined,
        videoMode: view.mode === 'video' ? videoMode : undefined,
        references: extras.length > 0 ? extras : undefined,
        brief,
        strategy,
        autoFailover: view.autoFailover.checked,
      };
      const hasExtendedOptions = view.mode === 'video' && (duration !== 8 || videoMode !== 'standard')
        || extras.length > 0 || !!brief || strategy !== 'videoReady' || !view.autoFailover.checked;
      const task = strategy === 'fixed'
        ? view.mode === 'image'
          ? hasExtendedOptions
            ? await bridge.generateImageForAccount(fixedAccountId, prompt, aspect, primary, options)
            : primary !== undefined
              ? await bridge.generateImageForAccount(fixedAccountId, prompt, aspect, primary)
              : await bridge.generateImageForAccount(fixedAccountId, prompt, aspect)
          : hasExtendedOptions
            ? await bridge.generateVideoForAccount(fixedAccountId, prompt, aspect, primary, options)
            : primary !== undefined
              ? await bridge.generateVideoForAccount(fixedAccountId, prompt, aspect, primary)
              : await bridge.generateVideoForAccount(fixedAccountId, prompt, aspect)
        : view.mode === 'image'
          ? hasExtendedOptions
            ? await bridge.generateImage(prompt, aspect, primary, options)
            : primary !== undefined
              ? await bridge.generateImage(prompt, aspect, primary)
              : await bridge.generateImage(prompt, aspect)
          : hasExtendedOptions
            ? await bridge.generateVideo(prompt, aspect, primary, options)
            : primary !== undefined
              ? await bridge.generateVideo(prompt, aspect, primary)
              : await bridge.generateVideo(prompt, aspect);
      if (disposed) return;
      if (task.mode !== view.mode) throw { safeMessage: '服务返回的任务类型不匹配。' };
      if (!view.jobs.has(task.id)) {
        const card = document.createElement('article');
        card.className = 'creative-task';
        card.dataset.taskId = task.id;
        const targetProject = view.activeProjectId === 'all' ? 'default' : view.activeProjectId;
        const job: Job = {
          task,
          prompt,
          card,
          projectId: targetProject,
          params: { prompt, option: aspect, duration, videoMode, brief, strategy, accountId: strategy === 'fixed' ? fixedAccountId : undefined },
          index: view.jobs.size + 1,
          save: 'ready',
          favorited: false,
          cancelling: false,
        };
        view.jobs.set(task.id, job);
        view.results.querySelector('.creative-empty')?.remove();
        view.results.prepend(card);
        draw(view, job);
      }
    } catch (reason) {
      if (!disposed) error.textContent = safeError(reason);
    } finally {
      if (!disposed) { view.submitting = false; refreshSubmit(view); schedule(); }
    }
  }

  async function save(job: Job, button: HTMLButtonElement) {
    if (job.task.status !== 'completed' || job.save !== 'ready' || !usable()) return;
    const feedback = find(job.card, '.creative-save-status');
    job.save = 'saving';
    button.disabled = true;
    feedback.textContent = '正在保存到下载目录…';
    try {
      const name = await bridge.saveCreativeResult(job.task.mode, job.task.id);
      if (disposed) return;
      job.save = 'saved';
      feedback.textContent = `已保存到下载目录：${name}`;
      button.textContent = '已保存';
    } catch (error) {
      if (disposed) return;
      job.save = 'ready';
      button.disabled = !usable();
      feedback.textContent = `保存失败：${safeError(error)}`;
    }
  }

  async function favorite(job: Job, button: HTMLButtonElement) {
    if (job.task.status !== 'completed' || job.favorited || !usable()) return;
    const feedback = find(job.card, '.creative-save-status');
    button.disabled = true;
    try {
      if (job.task.mediaUrl) {
        const res = await fetch(job.task.mediaUrl);
        if (res.ok) {
          const blob = await res.blob();
          const mime = blob.type || (job.task.mode === 'image' ? 'image/png' : 'video/mp4');
          const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'video/mp4' ? 'mp4' : 'png';
          const file = new File([blob], `muse-${job.task.mode}-${job.task.id.slice(0, 8)}.${ext}`, { type: mime });
          await saveMediaToLibrary(job.prompt.slice(0, 40), job.prompt, file, [job.task.mode, projectName(job.projectId)]);
        } else {
          await savePromptToLibrary(job.prompt.slice(0, 40), job.prompt, [job.task.mode, projectName(job.projectId)]);
        }
      } else {
        await savePromptToLibrary(job.prompt.slice(0, 40), job.prompt, [job.task.mode, projectName(job.projectId)]);
      }
      if (disposed) return;
      job.favorited = true;
      button.textContent = '已收藏';
      feedback.textContent = '已收藏到本机创意素材库。';
    } catch {
      if (disposed) return;
      button.disabled = false;
      feedback.textContent = '收藏失败，请稍后重试。';
    }
  }

  async function cancelJob(view: View, job: Job) {
    if (job.cancelling || !inProgress(job.task, job.issue) || !usable()) return;
    job.cancelling = true;
    draw(view, job);
    try {
      const updated = await bridge.cancelCreativeTask(view.mode, job.task.id);
      if (disposed) return;
      job.task = updated;
      job.cancelling = false;
    } catch (error) {
      if (disposed) return;
      job.cancelling = false;
      find(view.page, '#creative-submit-error').textContent = safeError(error);
    }
    draw(view, job);
  }

  function reuseParams(view: View, params: SavedParams) {
    view.prompt.value = params.prompt;
    view.aspect.value = params.option;
    if (view.duration && params.duration) view.duration.value = String(params.duration);
    if (view.videoMode && params.videoMode) view.videoMode.value = params.videoMode;
    if (params.strategy) view.strategy.value = params.strategy;
    renderAccountsDropdown(view);
    if (params.accountId) view.fixedAccount.value = params.accountId;
    const setField = (name: string, val?: string) => {
      const input = view.form.elements.namedItem(name) as HTMLInputElement | null;
      if (input) input.value = val ?? '';
    };
    setField('briefCamera', params.brief?.camera);
    setField('briefBeats', params.brief?.beats);
    setField('briefAudio', params.brief?.audio);
    setField('briefPreserve', params.brief?.preserve);
    setField('briefAvoid', params.brief?.avoid);
    view.prompt.focus();
  }

  function addExtraFiles(view: View, fileList: FileList | File[]) {
    const fileError = find(view.page, '#creative-file-error');
    const primaryCount = view.file.files?.length ? 1 : 0;
    const files = Array.from(fileList);
    for (const file of files) {
      if (primaryCount + view.extraRefs.length >= MAX_REFERENCES) {
        fileError.textContent = `最多添加 ${MAX_REFERENCES} 个参考素材。`;
        break;
      }
      const info = referenceKindAndLimit(file);
      if (!info || !file.size || file.size > info.maxBytes) {
        fileError.textContent = `文件「${file.name}」类型不支持或超出大小限制。`;
        continue;
      }
      view.extraRefs.push({ id: crypto.randomUUID(), kind: info.kind, file, tag: '' });
      fileError.textContent = '';
    }
    renderRefChips(view);
  }

  function openLightbox(view: View, job: Job) {
    if (!job.task.mediaUrl) return;
    view.lightboxTitle.textContent = job.prompt.slice(0, 60) || '作品预览';
    view.lightboxBody.innerHTML = job.task.mode === 'image'
      ? `<img src="${job.task.mediaUrl.replace(/"/g, '&quot;')}" alt="${job.prompt.slice(0, 60).replace(/"/g, '&quot;')}" referrerpolicy="no-referrer">`
      : `<video src="${job.task.mediaUrl.replace(/"/g, '&quot;')}" controls autoplay playsinline referrerpolicy="no-referrer"></video>`;
    if (typeof view.lightbox.showModal === 'function') view.lightbox.showModal();
    else view.lightbox.open = true;
  }

  function switchRightTab(view: View, tab: 'works' | 'inspirations') {
    view.worksPane.hidden = tab !== 'works';
    view.inspPane.hidden = tab !== 'inspirations';
    view.page.querySelectorAll<HTMLButtonElement>('[data-creative-tab]').forEach(btn => {
      const active = btn.dataset.creativeTab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }

  for (const view of modes) {
    const fileChanged = () => {
      const problem = referenceError(view.file.files), file = view.file.files?.[0];
      find(view.page, '#creative-file-error').textContent = problem;
      view.file.setAttribute('aria-invalid', String(!!problem));
      find(view.page, '.creative-reference-name').textContent = file ? `已选择：${file.name.replace(/^.*[\\/]/, '')}` : '';
      view.remove.hidden = !file;
      renderRefChips(view);
      refreshSubmit(view);
    };
    view.file.onchange = fileChanged;
    view.remove.onclick = () => { view.file.value = ''; fileChanged(); view.file.focus(); };
    view.extraFile.onchange = () => {
      if (view.extraFile.files?.length) addExtraFiles(view, view.extraFile.files);
      view.extraFile.value = '';
    };
    view.dropzone.ondragover = event => { event.preventDefault(); view.dropzone.classList.add('dragover'); };
    view.dropzone.ondragleave = () => { view.dropzone.classList.remove('dragover'); };
    view.dropzone.ondrop = event => {
      event.preventDefault();
      view.dropzone.classList.remove('dragover');
      if (event.dataTransfer?.files?.length) addExtraFiles(view, event.dataTransfer.files);
    };
    function syncChipsFromSelect(targetId: string, value: string) {
      view.page.querySelectorAll<HTMLButtonElement>(`[data-select-target="${targetId}"]`).forEach(btn => {
        btn.classList.toggle('active', btn.dataset.selectValue === value);
      });
    }
    view.strategy.onchange = () => {
      syncChipsFromSelect('creative-strategy', view.strategy.value);
      renderAccountsDropdown(view);
    };
    view.aspect.addEventListener('change', () => { syncChipsFromSelect(view.aspect.id, view.aspect.value); });
    view.duration?.addEventListener('change', () => { if (view.duration) syncChipsFromSelect(view.duration.id, view.duration.value); });
    view.projectSelect.onchange = () => {
      view.activeProjectId = view.projectSelect.value;
      applyProjectFilter(view);
    };
    const updateInsp = () => {
      view.inspList.innerHTML = renderInspirationCards(view.mode, view.inspCategory.value, view.inspSearch.value);
    };
    view.inspCategory.onchange = updateInsp;
    view.inspSearch.oninput = updateInsp;
    view.form.onsubmit = event => { event.preventDefault(); void generate(view); };
    view.page.onclick = event => {
      const target = event.target as Element;
      const chipBtn = target.closest<HTMLButtonElement>('[data-select-target]');
      if (chipBtn?.dataset.selectTarget && chipBtn.dataset.selectValue !== undefined) {
        const selectEl = view.page.querySelector<HTMLSelectElement>(`#${chipBtn.dataset.selectTarget}`);
        if (selectEl) {
          selectEl.value = chipBtn.dataset.selectValue;
          selectEl.dispatchEvent(new Event('change', { bubbles: true }));
          syncChipsFromSelect(chipBtn.dataset.selectTarget, selectEl.value);
        }
        return;
      }
      const insertBtn = target.closest<HTMLButtonElement>('[data-insert-tag]');
      if (insertBtn?.dataset.insertTag) { insertAtCursor(view.prompt, insertBtn.dataset.insertTag); return; }
      const removeExtra = target.closest<HTMLButtonElement>('[data-remove-extra]');
      if (removeExtra?.dataset.removeExtra) {
        view.extraRefs = view.extraRefs.filter(item => item.id !== removeExtra.dataset.removeExtra);
        renderRefChips(view);
        return;
      }
      const tabBtn = target.closest<HTMLButtonElement>('[data-creative-tab]');
      if (tabBtn?.dataset.creativeTab) {
        switchRightTab(view, tabBtn.dataset.creativeTab === 'inspirations' ? 'inspirations' : 'works');
        return;
      }
      const button = target.closest<HTMLButtonElement>('button[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'creative-add-extra-ref') { view.extraFile.click(); return; }
      if (action === 'creative-new-project') {
        const name = window.prompt('输入新项目名称（用于分组筛选作品）：')?.trim();
        if (!name) return;
        const proj: CreativeProject = { id: crypto.randomUUID(), name: name.slice(0, 40) };
        projects = [...projects, proj].slice(0, 30);
        persistProjects(projects);
        view.activeProjectId = proj.id;
        renderProjects(view);
        return;
      }
      if (action === 'creative-reset-form') {
        view.form.reset();
        view.extraRefs = [];
        syncChipsFromSelect(view.aspect.id, view.aspect.value);
        syncChipsFromSelect('creative-strategy', view.strategy.value);
        if (view.duration) syncChipsFromSelect(view.duration.id, view.duration.value);
        renderAccountsDropdown(view);
        fileChanged();
        find(view.page, '#creative-submit-error').textContent = '';
        return;
      }
      if (action === 'creative-close-lightbox') {
        if (typeof view.lightbox.close === 'function') view.lightbox.close();
        else view.lightbox.open = false;
        view.lightboxBody.innerHTML = '';
        return;
      }
      if (action === 'creative-apply-insp' && button.dataset.inspId) {
        const insp = CREATIVE_INSPIRATIONS.find(i => i.id === button.dataset.inspId);
        if (!insp) return;
        reuseParams(view, {
          prompt: insp.prompt,
          option: insp.option,
          duration: insp.duration,
          videoMode: insp.videoMode,
          brief: insp.brief,
        });
        switchRightTab(view, 'works');
        return;
      }
      const taskCard = button.closest<HTMLElement>('.creative-task');
      const job = taskCard ? view.jobs.get(taskCard.dataset.taskId!) : undefined;
      if (!job || button.disabled) return;
      if (action === 'creative-lightbox') { openLightbox(view, job); return; }
      if (action === 'creative-reuse') { reuseParams(view, job.params); return; }
      if (!usable()) return;
      if (action === 'creative-save') void save(job, button);
      else if (action === 'creative-favorite') void favorite(job, button);
      else if (action === 'creative-cancel') void cancelJob(view, job);
      else if (action === 'creative-retry' && job.issue?.state === 'paused') { job.issue = undefined; draw(view, job); schedule(); }
    };
  }

  return {
    show(mode: CreativeMode | null, nativeReady: boolean, accountCount: number, snapshot?: WorkspaceSnapshot | null) {
      ready = nativeReady;
      accounts = accountCount;
      if (snapshot !== undefined) latestSnapshot = snapshot;
      if (!mode) { host.querySelector('.creative-page')?.remove(); return; }
      const view = views[mode];
      if (host.firstElementChild !== view.page) {
        host.replaceChildren(view.page);
      }
      controls();
    },
    dispose() {
      disposed = true;
      ready = false;
      window.clearTimeout(pollTimer);
      for (const view of modes) {
        view.form.reset();
        view.extraRefs = [];
        view.page.remove();
      }
    },
  };
}
