import type { CreativeMode, CreativeTask } from '../../contracts/creative';
import { safeError, type NativeBridge } from '../bridge/native';
import { creativePage, generationError, inProgress, readReference, referenceError, taskBody, type QueryIssue } from './creative-workbench';

interface Job {
  task: CreativeTask; prompt: string; index: number; card: HTMLElement;
  issue?: QueryIssue; save: 'ready' | 'saving' | 'saved';
}

const find = <T extends HTMLElement = HTMLElement>(root: HTMLElement, selector: string) => root.querySelector<T>(selector)!;
function modeView(mode: CreativeMode) {
  const template = document.createElement('template');
  template.innerHTML = creativePage(mode);
  const page = template.content.firstElementChild as HTMLElement;
  return {
    mode, page, form: find<HTMLFormElement>(page, 'form'), prompt: find<HTMLTextAreaElement>(page, 'textarea'),
    aspect: find<HTMLSelectElement>(page, 'select'), file: find<HTMLInputElement>(page, '[name="referenceImage"]'),
    submit: find<HTMLButtonElement>(page, '.creative-submit'), remove: find<HTMLButtonElement>(page, '[data-action="creative-remove-reference"]'),
    results: find(page, '.creative-results'), jobs: new Map<string, Job>(), submitting: false,
  };
}
type View = ReturnType<typeof modeView>;
export function createCreativeWorkbench(host: HTMLElement, bridge: NativeBridge) {
  // The two detached pages own their drafts (including FileList); only one is mounted.
  const views = { image: modeView('image'), video: modeView('video') };
  const modes = Object.values(views);
  let ready = false, accounts = 0, disposed = false, pollTimer = 0, polling = false;
  const usable = () => ready && !disposed;

  function refreshSubmit(view: View) {
    view.submit.disabled = !usable() || !accounts || view.submitting || !!referenceError(view.file.files);
    view.submit.textContent = view.submitting ? '正在提交…' : view.mode === 'image' ? '生成图片' : '生成视频';
  }
  function controls() {
    for (const view of modes) {
      view.prompt.disabled = view.aspect.disabled = view.file.disabled = view.remove.disabled = !ready;
      const note = find(view.page, '.creative-disabled-note');
      note.textContent = ready ? '请先添加 Muse 账号，并在账号页完成登录。' : '请在桌面应用中打开创意台。';
      note.hidden = ready && accounts > 0;
      find(view.page, '.creative-pool-badge').textContent = '账号池 · ' + accounts;

      refreshSubmit(view);
      for (const job of view.jobs.values()) {
        const button = job.card.querySelector<HTMLButtonElement>('button');
        if (button) button.disabled = !usable() || job.save !== 'ready';
      }
    }
  }
  function count(view: View) {
    find(view.page, '.creative-active-count').textContent = `${[...view.jobs.values()].filter(job => inProgress(job.task, job.issue)).length} 项进行中`;
  }
  function draw(view: View, job: Job) {
    job.card.innerHTML = taskBody(job.task, job.prompt, job.index, job.issue);
    const button = job.card.querySelector<HTMLButtonElement>('button');
    if (button) button.disabled = !usable();
    count(view);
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
      } catch (error) {
        if (disposed) return;
        const attempts = (job.issue?.attempts ?? 0) + 1;
        const terminal = !!error && typeof error === 'object' && (('retryable' in error && error.retryable === false) || ('code' in error && error.code === 'creative_task_not_found'));
        job.issue = { attempts, state: terminal ? 'stopped' : attempts >= 3 ? 'paused' : 'retrying', message: safeError(error) };
      }
      draw(view, job);
    })));
    polling = false; schedule();
  }
  async function generate(view: View) {
    if (!host.contains(view.page) || !usable() || !accounts || view.submitting) return;
    const fileProblem = referenceError(view.file.files);
    const fileError = find(view.page, '#creative-file-error');
    fileError.textContent = fileProblem;
    const error = find(view.page, '#creative-submit-error');
    const prompt = view.prompt.value.trim(), aspect = view.aspect.value;
    const promptProblem = generationError(view.mode, prompt, aspect);
    error.textContent = promptProblem;
    view.file.setAttribute('aria-invalid', String(!!fileProblem));
    view.prompt.setAttribute('aria-invalid', String(!!promptProblem));
    if (fileProblem) { view.file.focus(); return; }
    if (promptProblem) { view.prompt.focus(); return; }

    view.submitting = true;
    refreshSubmit(view);
    try {
      const file = view.file.files?.[0];
      const reference: [] | [string] = file ? [await readReference(file)] : [];
      if (disposed) return;
      if (!accounts) throw { safeMessage: '账号池为空，未提交任务。' };
      const task = view.mode === 'image' ? await bridge.generateImage(prompt, aspect, ...reference) : await bridge.generateVideo(prompt, aspect, ...reference);
      if (disposed) return;
      if (task.mode !== view.mode) throw { safeMessage: '服务返回的任务类型不匹配。' };
      if (!view.jobs.has(task.id)) {
        const card = document.createElement('article');
        card.className = 'creative-task';
        card.dataset.taskId = task.id;
        const job: Job = { task, prompt, card, index: view.jobs.size + 1, save: 'ready' };
        view.jobs.set(task.id, job);
        view.results.querySelector('.creative-empty')?.remove();
        view.results.prepend(card);
        draw(view, job);
      }
    } catch (reason) { if (!disposed) error.textContent = safeError(reason); }
    finally { if (!disposed) { view.submitting = false; refreshSubmit(view); schedule(); } }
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
  for (const view of modes) {
    const fileChanged = () => {
      const problem = referenceError(view.file.files), file = view.file.files?.[0];
      find(view.page, '#creative-file-error').textContent = problem;
      view.file.setAttribute('aria-invalid', String(!!problem));
      find(view.page, '.creative-reference-name').textContent = file ? `已选择：${file.name.replace(/^.*[\\/]/, '')}` : '';
      view.remove.hidden = !file;
      refreshSubmit(view);
    };
    view.file.onchange = fileChanged;
    view.remove.onclick = () => { view.file.value = ''; fileChanged(); view.file.focus(); };
    view.form.onsubmit = event => { event.preventDefault(); void generate(view); };
    view.results.onclick = event => {
      const button = (event.target as Element).closest<HTMLButtonElement>('button');
      const job = button && view.jobs.get(button.closest<HTMLElement>('.creative-task')!.dataset.taskId!);
      if (!button || button.disabled || !job || !usable()) return;
      if (button.dataset.action === 'creative-save') void save(job, button);
      else if (job.issue?.state === 'paused') { job.issue = undefined; draw(view, job); schedule(); }
    };
  }
  return {
    show(mode: CreativeMode | null, nativeReady: boolean, accountCount: number) {
      ready = nativeReady;
      accounts = accountCount;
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
      for (const view of modes) { view.form.reset(); view.page.remove(); }
    },
  };
}
