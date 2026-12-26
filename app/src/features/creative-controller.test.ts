// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { CreativeTask } from '../../contracts/creative';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import type { NativeBridge } from '../bridge/native';
import { createCreativeWorkbench } from './creative-controller';

const accA = '20000000-0000-4000-8000-000000000001';
const accB = '20000000-0000-4000-8000-000000000002';
const snapshot: WorkspaceSnapshot = {
  revision: 1,
  activeAccountId: accA,
  gateStatus: 'synthetic',
  accounts: [
    { id: accA, name: 'Alpha', note: '', lastUsedAt: 1 },
    { id: accB, name: 'Beta', note: '', lastUsedAt: 2 },
  ],
  tabs: [],
  runtimes: [
    {
      accountId: accA, lifecycle: 'active', activeTabId: null, sessionStatus: 'confirmed',
      probeMessage: null, profileStatus: 'unknown', profileMessage: null, protectionReasons: [],
      quota: { state: 'available', remainingPercent: 80, checkedAt: Date.now(), safeMessage: null, stale: false },
    },
    {
      accountId: accB, lifecycle: 'background', activeTabId: null, sessionStatus: 'confirmed',
      probeMessage: null, profileStatus: 'unknown', profileMessage: null, protectionReasons: [],
      videoCooldown: { active: true, kind: 'weekly', until: Date.now() + 3600_000, reason: null, count24h: 0 },
    },
  ],
  diagnostics: [],
  settings: { closeBehavior: 'exit', theme: 'system', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
};

function makeBridge() {
  return {
    available: true,
    generateImage: vi.fn<NativeBridge['generateImage']>(),
    generateVideo: vi.fn<NativeBridge['generateVideo']>(),
    generateImageForAccount: vi.fn<NativeBridge['generateImageForAccount']>(),
    generateVideoForAccount: vi.fn<NativeBridge['generateVideoForAccount']>(),
    creativeTask: vi.fn<NativeBridge['creativeTask']>(),
    cancelCreativeTask: vi.fn<NativeBridge['cancelCreativeTask']>(),
    saveCreativeResult: vi.fn<NativeBridge['saveCreativeResult']>(),
  };
}

let host: HTMLDivElement;
let bridge: ReturnType<typeof makeBridge>;
let studio: ReturnType<typeof createCreativeWorkbench>;

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  bridge = makeBridge();
  studio = createCreativeWorkbench(host, bridge as unknown as NativeBridge);
});

afterEach(() => {
  studio.dispose();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('创意工作台控制器交互', () => {
  it('显示账号池摘要胶囊，支持新建项目与按项目筛选', () => {
    studio.show('video', true, 2, snapshot);
    expect(host.querySelector('.creative-pool-capsule')?.textContent).toContain('可用 1/2');
    expect(host.querySelector('.creative-pool-capsule')?.textContent).toContain('冷却 1');
    expect(host.querySelector('.creative-pool-capsule')?.textContent).toContain('均余 80%');

    vi.stubGlobal('prompt', vi.fn().mockReturnValueOnce('宣传片项目'));
    host.querySelector<HTMLButtonElement>('[data-action="creative-new-project"]')!.click();
    const projSelect = host.querySelector<HTMLSelectElement>('#creative-project-select')!;
    expect(projSelect.textContent).toContain('宣传片项目');
    expect(projSelect.selectedOptions[0]?.textContent).toBe('宣传片项目');
  });

  it('灵感模板切换、分类过滤与一键应用填充表单参数', () => {
    studio.show('video', true, 2, snapshot);
    host.querySelector<HTMLButtonElement>('[data-creative-tab="inspirations"]')!.click();
    expect(host.querySelector<HTMLElement>('[data-pane="inspirations"]')?.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>('[data-pane="works"]')?.hidden).toBe(true);

    const search = host.querySelector<HTMLInputElement>('[name="inspSearch"]')!;
    search.value = 'edit';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const applyBtn = host.querySelector<HTMLButtonElement>('[data-action="creative-apply-insp"]')!;
    applyBtn.click();

    expect(host.querySelector<HTMLElement>('[data-pane="works"]')?.hidden).toBe(false);
    expect(host.querySelector<HTMLSelectElement>('#creative-video-mode')?.value).toBe('edit');
    expect(host.querySelector<HTMLTextAreaElement>('#creative-prompt')?.value).toContain('@Video1');
  });

  it('指定账号策略校验目标账号，并透传扩展参数与多参考素材', async () => {
    studio.show('video', true, 2, snapshot);
    const strategy = host.querySelector<HTMLSelectElement>('#creative-strategy')!;
    strategy.value = 'fixed';
    strategy.dispatchEvent(new Event('change'));
    expect(host.querySelector<HTMLElement>('.creative-fixed-account-wrap')?.hidden).toBe(false);

    const promptEl = host.querySelector<HTMLTextAreaElement>('#creative-prompt')!;
    promptEl.value = '固定账号视频';
    const form = host.querySelector<HTMLFormElement>('form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(host.querySelector('#creative-submit-error')?.textContent).toContain('目标账号');
    expect(bridge.generateVideoForAccount).not.toHaveBeenCalled();

    host.querySelector<HTMLSelectElement>('#creative-fixed-account')!.value = accA;
    host.querySelector<HTMLSelectElement>('#creative-duration')!.value = '15';
    host.querySelector<HTMLSelectElement>('#creative-video-mode')!.value = 'extend';
    const camera = form.elements.namedItem('briefCamera') as HTMLInputElement;
    camera.value = '航拍拉升';

    const extraInput = host.querySelector<HTMLInputElement>('#creative-extra-ref')!;
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' }));
    dt.items.add(new File([new Uint8Array([1, 2, 3])], 'bad.pdf', { type: 'application/pdf' }));
    Object.defineProperty(extraInput, 'files', { configurable: true, value: dt.files });
    extraInput.dispatchEvent(new Event('change'));
    expect(host.querySelector('#creative-file-error')?.textContent).toContain('bad.pdf');

    const insertBtn = host.querySelector<HTMLButtonElement>('[data-insert-tag="@Video1"]')!;
    insertBtn.click();
    expect(promptEl.value).toContain('@Video1');

    const task: CreativeTask = { id: 'task-1', mode: 'video', status: 'processing', progress: 35, mediaUrl: null, stage: 'generating', accountId: accA, canCancel: true };
    bridge.generateVideoForAccount.mockResolvedValueOnce(task);
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(bridge.generateVideoForAccount).toHaveBeenCalledOnce());
    expect(bridge.generateVideoForAccount.mock.calls[0]?.[4]).toMatchObject({ duration: 15, videoMode: 'extend', strategy: 'fixed' });
    await vi.waitFor(() => expect(host.querySelector('[data-task-id="task-1"]')).not.toBeNull());

    bridge.cancelCreativeTask.mockResolvedValueOnce({ ...task, status: 'failed', stage: 'cancelled', canCancel: false });
    host.querySelector<HTMLButtonElement>('[data-action="creative-cancel"]')!.click();
    await vi.waitFor(() => expect(bridge.cancelCreativeTask).toHaveBeenCalledExactlyOnceWith('video', 'task-1'));
    expect(host.querySelector('[data-task-id="task-1"]')?.textContent).toContain('已取消');

    host.querySelector<HTMLButtonElement>('[data-remove-extra]')?.click();
    expect(host.querySelector('[data-insert-tag="@Video1"]')).toBeNull();
  });

  it('完成卡片支持灯箱预览、复用参数、收藏到素材库及重置表单', async () => {
    studio.show('image', true, 2, snapshot);
    const doneTask: CreativeTask = { id: 'img-1', mode: 'image', status: 'completed', progress: 100, mediaUrl: 'data:image/png;base64,iVBORw0KGgo=', accountId: accA };
    bridge.generateImage.mockResolvedValueOnce(doneTask);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const promptEl = host.querySelector<HTMLTextAreaElement>('#creative-prompt')!;
    promptEl.value = '海边极简建筑';
    host.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.querySelector('[data-task-id="img-1"]')).not.toBeNull());

    host.querySelector<HTMLButtonElement>('[data-action="creative-lightbox"]')!.click();
    expect(host.querySelector<HTMLDialogElement>('.creative-lightbox')?.open).toBe(true);
    host.querySelector<HTMLButtonElement>('[data-action="creative-close-lightbox"]')!.click();
    expect(host.querySelector<HTMLDialogElement>('.creative-lightbox')?.open).toBe(false);

    host.querySelector<HTMLButtonElement>('[data-action="creative-favorite"]')!.click();
    await vi.waitFor(() => expect(host.querySelector('[data-action="creative-favorite"]')?.textContent).toBe('已收藏'));

    host.querySelector<HTMLButtonElement>('[data-action="creative-reset-form"]')!.click();
    expect(promptEl.value).toBe('');
    host.querySelector<HTMLButtonElement>('[data-action="creative-reuse"]')!.click();
    expect(promptEl.value).toBe('海边极简建筑');
  });

  it('支持拖放添加多参考素材并限制最多 5 项', () => {
    studio.show('image', true, 2, snapshot);
    const zone = host.querySelector<HTMLElement>('[data-dropzone="creative-ref"]')!;
    zone.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    expect(zone.classList.contains('dragover')).toBe(true);
    zone.dispatchEvent(new Event('dragleave'));
    expect(zone.classList.contains('dragover')).toBe(false);

    const files = Array.from({ length: 6 }, (_, i) => new File([new Uint8Array([1, 2])], `ref-${i}.png`, { type: 'image/png' }));
    const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, 'dataTransfer', { value: { files } });
    zone.dispatchEvent(dropEvent);
    expect(host.querySelectorAll('.creative-ref-chip')).toHaveLength(5);
    expect(host.querySelector('#creative-file-error')?.textContent).toContain('最多添加 5 个');
  });
});
