// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

let host: HTMLDivElement;
let dispose: (() => void) | undefined;
let promptCalls: string[];
let assetCalls: Array<[File, string]>;
let createLibrary: typeof import('./creative-library').createCreativeLibrary;
let exportLibraryForTransfer: typeof import('./creative-library').exportLibraryForTransfer;
let importLibraryFromTransfer: typeof import('./creative-library').importLibraryFromTransfer;
let savePromptToLibrary: typeof import('./creative-library').savePromptToLibrary;
let saveMediaToLibrary: typeof import('./creative-library').saveMediaToLibrary;

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:local-${Math.random()}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  host = document.createElement('div');
  document.body.append(host);
  promptCalls = [];
  assetCalls = [];
  ({ createCreativeLibrary: createLibrary, exportLibraryForTransfer, importLibraryFromTransfer, savePromptToLibrary, saveMediaToLibrary } = await import('./creative-library'));
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount() {
  const page = createLibrary(host, {
    onUsePrompt: prompt => { promptCalls.push(prompt); },
    onUseAsset: (file, prompt) => { assetCalls.push([file, prompt]); },
  });
  dispose = page.dispose;
  await page.show();
  return page;
}
function setValue(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  input.value = value;
  return input;
}
async function waitForItems(count: number) {
  await vi.waitFor(() => expect(host.querySelectorAll('[data-library-id]')).toHaveLength(count));
}

describe('本机提示词与素材收藏库', () => {
  it('创建、编辑、复制、搜索和应用提示词', async () => {
    await mount();
    setValue('[name="title"]', '清晨海边');
    setValue('[name="prompt"]', '薄雾中的小屋');
    setValue('[name="tags"]', '风景, 清晨');
    host.querySelector<HTMLFormElement>('[data-library-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForItems(1);
    const firstId = host.querySelector<HTMLElement>('[data-library-id]')!.dataset.libraryId!;
    host.querySelector<HTMLButtonElement>(`[data-edit="${firstId}"]`)!.click();
    setValue('[name="title"]', '编辑后的标题');
    host.querySelector<HTMLFormElement>('[data-library-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(host.textContent).toContain('编辑后的标题'));
    host.querySelector<HTMLButtonElement>(`[data-use="${firstId}"]`)!.click();
    expect(promptCalls).toEqual(['薄雾中的小屋']);
    host.querySelector<HTMLButtonElement>(`[data-copy="${firstId}"]`)!.click();
    await waitForItems(2);
    const filter = setValue('[data-library-search]', '不存在');
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(host.querySelectorAll('[data-library-id]')).toHaveLength(0);
    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await waitForItems(2);
    const duplicateId = [...host.querySelectorAll<HTMLElement>('[data-library-id]')].find(node => node.dataset.libraryId !== firstId)!.dataset.libraryId!;
    host.querySelector<HTMLButtonElement>(`[data-delete="${duplicateId}"]`)!.click();
    await waitForItems(1);
  });

  it('签名校验后保存本机 PNG Blob，可预览、复制并作为 File 复用', async () => {
    await mount();
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const file = new File([bytes], 'reference.png', { type: 'image/png' });
    const input = host.querySelector<HTMLInputElement>('[data-library-file]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await waitForItems(1);
    const id = host.querySelector<HTMLElement>('[data-library-id]')!.dataset.libraryId!;
    expect(host.querySelector('img')?.getAttribute('alt')).toBe('reference.png');
    host.querySelector<HTMLButtonElement>(`[data-use="${id}"]`)!.click();
    await vi.waitFor(() => expect(assetCalls, host.querySelector<HTMLElement>('[data-library-status]')?.textContent).toHaveLength(1));
    expect(assetCalls[0]![0]).toBeInstanceOf(File);
    expect(assetCalls[0]![0].name).toBe('reference.png');
    host.querySelector<HTMLButtonElement>(`[data-copy="${id}"]`)!.click();
    await waitForItems(2);
    expect(URL.createObjectURL).toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>(`[data-delete="${id}"]`)!.click();
    await waitForItems(1);
  });

  it('拒绝 MIME 与签名不匹配或约束不合法的内容', async () => {
    await mount();
    setValue('[name="title"]', '   ');
    setValue('[name="prompt"]', 'x');
    host.querySelector<HTMLFormElement>('[data-library-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(host.textContent).toContain('请检查标题');
    const fakePng = new File(['not-png'], 'bad.png', { type: 'image/png' });
    const input = host.querySelector<HTMLInputElement>('[data-library-file]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [fakePng] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.textContent).toContain('媒体签名无效'));
    expect(host.querySelectorAll('[data-library-id]')).toHaveLength(0);
  });

  it('验证并收藏 JPEG、WebP、MP4 的本机签名，空文件与无效 MIME 拒绝', async () => {
    await mount();
    const input = host.querySelector<HTMLInputElement>('[data-library-file]')!;
    const cases: Array<[File, string]> = [
      [new File([new Uint8Array([0xff, 0xd8, 0xff, 0, 0])], 'photo.jpg', { type: 'image/jpeg' }), 'photo.jpg'],
      [new File([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80])], 'photo.webp', { type: 'image/webp' }), 'photo.webp'],
      [new File([new Uint8Array([0, 0, 0, 0, 102, 116, 121, 112, 0, 0, 0, 0])], 'clip.mp4', { type: 'video/mp4' }), 'clip.mp4'],
    ];
    for (let index = 0; index < cases.length; index++) {
      Object.defineProperty(input, 'files', { configurable: true, value: [cases[index]![0]] });
      input.dispatchEvent(new Event('change'));
      await waitForItems(index + 1);
      expect(host.textContent).toContain(cases[index]![1]);
    }
    const wrong = new File(['plain'], 'plain.txt', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { configurable: true, value: [wrong] });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.textContent).toContain('文件类型或媒体签名无效'));
    expect(host.querySelectorAll('[data-library-id]')).toHaveLength(3);
  });

  it('IndexedDB 不可用时只读禁用写入；dispose 撤销预览 URL', async () => {
    const page = await mount();
    const url = URL.createObjectURL as ReturnType<typeof vi.fn>;
    page.dispose();
    dispose = undefined;
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(url.mock.calls.length);
    vi.stubGlobal('indexedDB', undefined);
    const next = createLibrary(host, { onUsePrompt: () => {} });
    dispose = next.dispose;
    await next.show();
    expect(host.textContent).toContain('本机素材库不可用');
    expect(host.querySelector<HTMLButtonElement>('[data-library-save]')?.disabled).toBe(true);
  });

  it('dispose 后释放界面并阻止后续 UI 操作', async () => {
    const page = await mount();
    setValue('[name="title"]', '临时提示');
    setValue('[name="prompt"]', '不应显示');
    page.dispose();
    dispose = undefined;
    host.querySelector<HTMLFormElement>('[data-library-form]')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(host.textContent).toBe('');
    expect(promptCalls).toEqual([]);
  });
});

describe('加密工作数据包中的本机收藏', () => {
  it('导出提示词与图片只带本机选择数据，并重新生成本地 ID 合并', async () => {
    const page = await mount();
    setValue('[name="title"]', '合成提示');
    setValue('[name="prompt"]', '合成提示内容');
    host.querySelector<HTMLFormElement>('[data-library-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForItems(1);
    const png = new File([new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0])], 'demo.png', { type: 'image/png' });
    Object.defineProperty(host.querySelector<HTMLInputElement>('[data-library-file]')!, 'files', { configurable: true, value: [png] });
    host.querySelector<HTMLInputElement>('[data-library-file]')!.dispatchEvent(new Event('change'));
    await waitForItems(2);
    const exported = await exportLibraryForTransfer();
    expect(exported).toHaveLength(2);
    expect(JSON.stringify(exported)).toContain('合成提示内容');
    expect(exported.find(item => item.record.kind === 'image')?.blobBase64).toBeTruthy();
    await importLibraryFromTransfer(exported);
    await page.show();
    await waitForItems(4);
    expect(host.textContent).toContain('合成提示内容');
  });

  it('拒绝未知字段、错误媒体签名与重复 ID，且写入前失败', async () => {
    await mount();
    const record = { id: crypto.randomUUID(), kind: 'prompt' as const, title: '提示', prompt: '', tags: [], fileName: null, mime: null, blobSize: 0, createdAt: 1, updatedAt: 1 };
    await expect(importLibraryFromTransfer([{ record, blobBase64: null, unexpected: true }])).rejects.toThrow();
    const duplicate = [{ record, blobBase64: null }, { record, blobBase64: null }];
    await expect(importLibraryFromTransfer(duplicate)).rejects.toThrow();
    const image = { ...record, id: crypto.randomUUID(), kind: 'image' as const, fileName: 'bad.png', mime: 'image/png', blobSize: 3 };
    await expect(importLibraryFromTransfer([{ record: image, blobBase64: btoa('bad') }])).rejects.toThrow();
    expect(host.querySelectorAll('[data-library-id]')).toHaveLength(0);
  });
  it('使用原生稳定 ID 重试导入时跳过已写入项', async () => {
    const record = { id: crypto.randomUUID(), kind: 'prompt' as const, title: '稳定提示', prompt: '合成内容', tags: [], fileName: null, mime: null, blobSize: 0, createdAt: 1, updatedAt: 1 };
    const item = [{ record, blobBase64: null }];
    expect(await importLibraryFromTransfer(item, true)).toBe(1);
    expect(await importLibraryFromTransfer(item, true)).toBe(0);
    await mount();
    await waitForItems(1);
    expect(host.textContent).toContain('稳定提示');
  });
  it('按 Base64 后预算拒绝 10 MiB 视频，而近上限 8 MiB 图片仍可导出', async () => {
    const base = { title: '合成大素材', prompt: '', tags: [], createdAt: 1, updatedAt: 1 };
    const png = new Uint8Array(8 * 1024 * 1024);
    png.set([137,80,78,71,13,10,26,10]);
    const encoded = (bytes: Uint8Array) => { let binary = ''; for (let n = 0; n < bytes.length; n += 0x8000) binary += String.fromCharCode(...bytes.subarray(n, n + 0x8000)); return btoa(binary); };
    const image = { record: { ...base, id: crypto.randomUUID(), kind: 'image', fileName: 'synthetic.png', mime: 'image/png', blobSize: png.length }, blobBase64: encoded(png) };
    expect(await importLibraryFromTransfer([image], true)).toBe(1);
    expect(await exportLibraryForTransfer()).toHaveLength(1);
    const mp4 = new Uint8Array(10 * 1024 * 1024); mp4.set([0,0,0,24,102,116,121,112]);
    const video = { record: { ...base, id: image.record.id, kind: 'video', fileName: 'synthetic.mp4', mime: 'video/mp4', blobSize: mp4.length }, blobBase64: encoded(mp4) };
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open('muse-multiple-creative-library'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    await new Promise<void>((resolve, reject) => { const tx = db.transaction(['items', 'blobs'], 'readwrite'); tx.objectStore('items').put(video.record); tx.objectStore('blobs').put(mp4.buffer, video.record.id); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
    db.close();
    await expect(exportLibraryForTransfer()).rejects.toThrow('workdata-payload-too-large');
  }, 30_000);

  it('savePromptToLibrary 与 saveMediaToLibrary 支持快捷收藏提示词和有效媒体', async () => {
    const promptRec = await savePromptToLibrary('快捷收藏', '提示词内容', ['image', 'image', '']);
    expect(promptRec.kind).toBe('prompt');
    expect(promptRec.tags).toEqual(['image']);

    const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])], 'quick.png', { type: 'image/png' });
    const mediaRec = await saveMediaToLibrary('图片收藏', '说明', png, ['海报']);
    expect(mediaRec.kind).toBe('image');
    expect(mediaRec.blobSize).toBe(png.size);

    const bad = new File([new Uint8Array([1, 2, 3])], 'fake.png', { type: 'image/png' });
    await expect(saveMediaToLibrary('坏文件', '', bad)).rejects.toThrow('无效');
  });
});
