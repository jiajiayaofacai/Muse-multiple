// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBDatabase } from 'fake-indexeddb';
import type { NativeBridge } from '../bridge/native';
import type { VideoCanvasDocument, VideoCanvasNode } from '../../contracts/feature-expansion';

const uid = (n: number) => `10000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const makeNode = (n: number, kind: VideoCanvasNode['kind'] = 'text', patch: Partial<VideoCanvasNode> = {}): VideoCanvasNode => ({
  id: uid(n), kind, x: 0, y: 0, text: '', assetId: null, fileName: null, taskId: null, taskState: 'idle', mediaUrl: null, error: null, ...patch,
});
const makeDoc = (nodes: VideoCanvasNode[] = [], patch: Partial<VideoCanvasDocument> = {}): VideoCanvasDocument => ({
  version: 1, id: uid(1), title: '测试画布', updatedAt: 1, nodes, links: [], viewport: { x: 0, y: 0, scale: 1 }, ...patch,
});
const task = (status = 'completed', mediaUrl: string | null = 'data:video/mp4;base64,AAAA') => ({ id: uid(90), mode: 'video', status, mediaUrl });
let db: IDBDatabase;
let host: HTMLDivElement;
let page: ReturnType<typeof import('./video-canvas')['createVideoCanvas']> | undefined;
const bridge = { generateImage: vi.fn(), generateVideo: vi.fn(), creativeTask: vi.fn(), recoverCreativeTask: vi.fn(), saveCreativeResult: vi.fn(), saveVideoBlob: vi.fn() };
const originalClone = globalThis.structuredClone;

async function transaction(store: string, action: (store: IDBObjectStore) => void) {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite'); action(tx.objectStore(store));
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
  });
}
async function readSaved(): Promise<VideoCanvasDocument> {
  return new Promise((resolve, reject) => {
    const request = db.transaction('documents').objectStore('documents').get('main');
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
}
async function start(document: VideoCanvasDocument | null = makeDoc(), assets: [string, Blob][] = []) {
  if (document) await transaction('documents', s => s.put(document, 'main'));
  for (const [id, blob] of assets) await transaction('assets', s => s.put(blob, id));
  const { createVideoCanvas } = await import('./video-canvas');
  page = createVideoCanvas(host, bridge as unknown as NativeBridge); page.show(true);
  await vi.waitFor(() => expect(host.textContent).toMatch(/已载入本机画布|已保存到本机/));
  return page;
}
function button(action: string) { return host.querySelector<HTMLButtonElement>(`[data-canvas="${action}"]`)!; }
function clickNode(id: string) { host.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!.click(); }
function input(selector: string, value: string) {
  const field = host.querySelector<HTMLInputElement>(selector)!; field.value = value; field.dispatchEvent(new Event('input', { bubbles: true }));
}
async function saved(check: (doc: VideoCanvasDocument) => void) { await vi.waitFor(async () => check(await readSaved())); }
async function upload(file: File, replace?: string) {
  if (replace) host.querySelector<HTMLButtonElement>(`[data-replace-image="${replace}"]`)!.click(); else button('image').click();
  const field = host.querySelector<HTMLInputElement>('.canvas-file-input')!;
  Object.defineProperty(field, 'files', { configurable: true, value: [file] }); field.dispatchEvent(new Event('change', { bubbles: true }));
}
async function generate() { input('#canvas-prompt', '镜头缓慢拉远'); button('generate').click(); }

beforeEach(async () => {
  vi.resetModules(); vi.resetAllMocks();
  // happy-dom Blob is not a native structured-clone type; preserve only immutable test blobs.
  vi.stubGlobal('structuredClone', (value: unknown) => value instanceof Blob ? value : originalClone(value));
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-${crypto.randomUUID()}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
  bridge.generateImage.mockResolvedValue({ id: uid(91), mode: 'image', status: 'completed', mediaUrl: 'data:image/png;base64,iVBORw0KGgo=' });
  bridge.generateVideo.mockResolvedValue(task()); bridge.creativeTask.mockResolvedValue(task());
  bridge.recoverCreativeTask.mockResolvedValue(task('processing', null));
  bridge.saveVideoBlob.mockResolvedValue('缓存视频.mp4'); bridge.saveCreativeResult.mockResolvedValue('任务视频.mp4');
  db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('muse-multiple-video-canvas', 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('documents'); request.result.createObjectStore('assets'); };
    request.onsuccess = () => resolve(request.result as IDBDatabase); request.onerror = () => reject(request.error);
  });
  host = document.createElement('div'); document.body.append(host);
});
afterEach(async () => {
  page?.dispose(); page = undefined;
  await new Promise(resolve => setTimeout(resolve, 20));
  db.close(); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('视频画布本机编辑', () => {
  it('空库创建画布、文字编辑、键盘/按钮移动和缩放后持久化', async () => {
    await start(null); expect(host.querySelectorAll('[data-node-id]')).toHaveLength(0);
    button('text').click();
    const id = host.querySelector<HTMLElement>('[data-node-id]')!.dataset.nodeId!;
    input('[data-edit-node]', '本机镜头脚本');
    button('nudge-left').click(); button('nudge-right').click(); button('nudge-up').click(); button('nudge-down').click();
    host.querySelector('[data-node-handle]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    host.querySelector('[data-node-handle]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    button('zoom-in').click(); button('zoom-out').click(); button('fit').click();
    await saved(doc => { expect(doc.nodes[0]).toMatchObject({ id, text: '本机镜头脚本', x: -111, y: -70 }); expect(doc.viewport).toEqual({ x: 0, y: 0, scale: 1 }); });
    const promptSpy = vi.fn();
    vi.stubGlobal('prompt', promptSpy);
    host.querySelector('[data-node-id]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(promptSpy).not.toHaveBeenCalled();
    const inlineEditor = host.querySelector<HTMLTextAreaElement>('[data-edit-node]')!;
    expect(document.activeElement).toBe(inlineEditor);
    inlineEditor.value = '原地编辑后';
    inlineEditor.dispatchEvent(new Event('input', { bubbles: true }));
    await saved(doc => expect(doc.nodes[0].text).toBe('原地编辑后'));
  });

  it('创建连线、拒绝自连、取消连线、去重及解除/删除节点', async () => {
    await start(makeDoc([makeNode(2), makeNode(3)]));
    button('link').click(); expect(host.textContent).toContain('先选择');
    clickNode(uid(2)); button('link').click(); clickNode(uid(2)); expect(host.textContent).toContain('不能是同一节点');
    button('link').click(); expect(host.textContent).toContain('已取消');
    button('link').click(); clickNode(uid(3));
    await saved(doc => expect(doc.links).toEqual([{ from: uid(2), to: uid(3) }]));
    clickNode(uid(2)); button('link').click(); clickNode(uid(3));
    await saved(doc => expect(doc.links).toHaveLength(1));
    button('unlink').click(); await saved(doc => expect(doc.links).toHaveLength(0));
    button('delete').click();
    await saved(doc => expect(doc.nodes.map(n => n.id)).toEqual([uid(2)]));
    expect(host.textContent).toContain('已删除节点');
  });

  it('指针拖动和平移、滚轮平移缩放均保存且忽略其他指针', async () => {
    await start(makeDoc([makeNode(2)]));
    const viewport = host.querySelector('.canvas-viewport')!;
    host.querySelector('[data-node-handle]')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 0, clientX: 10, clientY: 10 }));
    document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 90, clientY: 90 }));
    document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 40, clientY: 30 }));
    document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    viewport.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, button: 0, clientX: 0, clientY: 0 }));
    document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 3, clientX: 20, clientY: 30 }));
    document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 3 }));
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaX: 5, deltaY: 10, bubbles: true }));
    const zoomIn = new WheelEvent('wheel', { deltaY: -10, bubbles: true, cancelable: true });
    Object.defineProperty(zoomIn, 'ctrlKey', { value: true }); viewport.dispatchEvent(zoomIn);
    const zoomOut = new WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true });
    Object.defineProperty(zoomOut, 'metaKey', { value: true }); viewport.dispatchEvent(zoomOut);
    await saved(doc => {
      expect(doc.nodes[0]).toMatchObject({ x: 30, y: 20 });
      expect(doc.viewport.scale).toBeCloseTo(.9936);
      expect(doc.viewport.x).toBeCloseTo(15 * .9936, 2);
      expect(doc.viewport.y).toBeCloseTo(20 * .9936, 2);
    });
  });

  it('支持 V/H 工具切换、Shift 多选批量移动与 Undo/Redo、小地图渲染', async () => {
    await start(makeDoc([makeNode(2), makeNode(3, 'text', { x: 100, y: 0 })]));
    const vp = host.querySelector<HTMLElement>('.canvas-viewport')!;
    vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
    expect(vp.classList.contains('hand-tool')).toBe(true);
    vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }));
    expect(vp.classList.contains('hand-tool')).toBe(false);

    clickNode(uid(2));
    host.querySelector<HTMLElement>(`[data-node-id="${uid(3)}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    expect(host.querySelectorAll('.canvas-node.selected')).toHaveLength(2);
    button('nudge-right').click();
    await saved(doc => { expect(doc.nodes[0].x).toBe(15); expect(doc.nodes[1].x).toBe(115); });

    button('text').click();
    expect(host.querySelectorAll('[data-node-id]')).toHaveLength(3);
    button('undo').click();
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(2));
    button('redo').click();
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(3));
    expect(host.querySelector('.canvas-minimap-svg rect.mini-node')).not.toBeNull();
  });

  it('支持图片模式生成与多画布新建/切换', async () => {
    await start();
    const modeEl = host.querySelector<HTMLSelectElement>('#canvas-mode')!;
    modeEl.value = 'image';
    modeEl.dispatchEvent(new Event('change'));
    input('#canvas-prompt', '合成海边图');
    button('generate').click();
    await vi.waitFor(() => expect(bridge.generateImage).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(host.querySelector('img')).not.toBeNull());

    vi.stubGlobal('prompt', vi.fn().mockReturnValueOnce('第二画布'));
    button('new-canvas').click();
    await vi.waitFor(() => expect(host.querySelector<HTMLSelectElement>('[data-canvas-select]')?.textContent).toContain('第二画布'));
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(0));
  });

  it('unknown 节点遇 creative_task_unknown 经确认调用只读 recoverCreativeTask', async () => {
    await start(makeDoc([makeNode(2, 'video', { taskId: uid(90), taskState: 'unknown' })]));
    bridge.creativeTask.mockRejectedValueOnce({ code: 'creative_task_unknown' });
    vi.stubGlobal('confirm', vi.fn(() => true));
    host.querySelector<HTMLButtonElement>('[data-query-video]')!.click();
    await vi.waitFor(() => expect(bridge.recoverCreativeTask).toHaveBeenCalledExactlyOnceWith('video', uid(90)));
  });

  it('支持多画布重命名、切换、删除与小地图点击跳转及快捷键撤销重做', async () => {
    await start(makeDoc([makeNode(2)]));
    const vp = host.querySelector<HTMLElement>('.canvas-viewport')!;
    const miniSvg = host.querySelector<SVGSVGElement>('.canvas-minimap-svg')!;
    miniSvg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 40 }));

    vi.stubGlobal('prompt', vi.fn().mockReturnValueOnce('主画布改名').mockReturnValueOnce('第二画布'));
    button('rename-canvas').click();
    await vi.waitFor(() => expect(host.querySelector<HTMLSelectElement>('[data-canvas-select]')?.textContent).toContain('主画布改名'));

    button('new-canvas').click();
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(0));
    const switcher = host.querySelector<HTMLSelectElement>('[data-canvas-select]')!;
    expect(switcher.options).toHaveLength(2);
    switcher.value = uid(1);
    switcher.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(1));

    const secondOption = [...switcher.options].find(opt => opt.value !== uid(1))!;
    switcher.value = secondOption.value;
    switcher.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(0));

    vi.stubGlobal('confirm', vi.fn(() => true));
    button('delete-canvas').click();
    await vi.waitFor(() => expect(switcher.options).toHaveLength(1));
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(1));

    vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
    clickNode(uid(2));
    vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await vi.waitFor(() => expect(host.querySelectorAll('[data-node-id]')).toHaveLength(0));
  });

  it('DAG 上游文字+图片聚合生成，并支持已完成节点收藏按钮', async () => {
    const txt = makeNode(2, 'text', { text: '晨雾光线' });
    const img1 = makeNode(3, 'image', { assetId: uid(10), fileName: 'a.png' });
    const img2 = makeNode(4, 'image', { assetId: uid(11), fileName: 'b.png' });
    await start(
      makeDoc([txt, img1, img2], { links: [{ from: txt.id, to: img2.id }, { from: img1.id, to: img2.id }] }),
      [[uid(10), new Blob(['png1'], { type: 'image/png' })], [uid(11), new Blob(['png2'], { type: 'image/png' })]],
    );
    clickNode(img2.id);
    expect(button('generate').textContent).toContain('结合 1 文/2 素材');
    input('#canvas-prompt', '缓慢推近');
    button('generate').click();
    await vi.waitFor(() => expect(bridge.generateVideo).toHaveBeenCalledOnce());
    expect(bridge.generateVideo.mock.calls[0]?.[0]).toContain('晨雾光线');
    expect(bridge.generateVideo.mock.calls[0]?.[3]?.references).toHaveLength(2);
    await vi.waitFor(() => expect(host.querySelector('[data-fav-node]')).not.toBeNull());
    host.querySelector<HTMLButtonElement>('[data-fav-node]')!.click();
    await vi.waitFor(() => expect(host.textContent).toMatch(/已收藏到素材库|收藏失败/));
  });

  it('到达节点容量时拒绝新增和生成，到达连线容量拒绝新连线', async () => {
    const nodes = Array.from({ length: 200 }, (_, i) => makeNode(i + 2));
    await start(makeDoc(nodes)); button('text').click(); expect(host.textContent).toContain('最多保存 200');
    await generate(); expect(host.textContent).toContain('容量已满'); expect(bridge.generateVideo).not.toHaveBeenCalled();
    page!.dispose(); host.replaceChildren(); await new Promise(r => setTimeout(r, 20));
    await transaction('documents', s => s.put(makeDoc([makeNode(2), makeNode(3)], { links: Array.from({ length: 1000 }, () => ({ from: uid(3), to: uid(2) })) }), 'main'));
    await start(await readSaved()); clickNode(uid(2)); button('link').click(); clickNode(uid(3));
    expect(host.textContent).toContain('最多保存 1000');
  });

  it('无效旧记录不覆盖且禁止编辑，读取失败展示安全状态', async () => {
    await transaction('documents', s => s.put({ version: 0 }, 'main'));
    const { createVideoCanvas } = await import('./video-canvas');
    page = createVideoCanvas(host, bridge as unknown as NativeBridge); page.show(true);
    await vi.waitFor(() => expect(host.textContent).toContain('格式无效'));
    expect(button('text').disabled).toBe(true); button('text').click();
    expect(await readSaved()).toEqual({ version: 0 });
  });

  it('图片新增与替换先保存再清旧素材，删除后撤销URL', async () => {
    await start(); await upload(new File(['png'], 'ref.png', { type: 'image/png' }));
    await vi.waitFor(() => expect(host.querySelector('img')).not.toBeNull());
    const first = (await readSaved()).nodes[0];
    expect(first.fileName).toBe('ref.png'); expect(first.assetId).toBeTruthy();
    await upload(new File(['webp'], 'new.webp', { type: 'image/webp' }), first.id);
    await saved(doc => expect(doc.nodes[0].fileName).toBe('new.webp'));
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    button('delete').click(); await saved(doc => expect(doc.nodes).toHaveLength(0));
    expect(host.querySelector('img')).toBeNull();
  });

  it('图片格式/大小非法或保存失败保持原素材，不提交生成', async () => {
    await start(); await upload(new File(['x'], 'bad.gif', { type: 'image/gif' }));
    expect(host.textContent).toContain('不超过 8 MiB'); expect(host.querySelector('[data-node-id]')).toBeNull();
    const failing = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(() => { throw new Error('quota'); });
    await upload(new File(['png'], 'ref.png', { type: 'image/png' }));
    await vi.waitFor(() => expect(host.textContent).toContain('原有素材保持不变')); failing.mockRestore();
    expect(host.querySelector('[data-node-id]')).toBeNull(); expect(bridge.generateVideo).not.toHaveBeenCalled();
  });

  it('删除保存失败恢复节点及其连线', async () => {
    await start(makeDoc([makeNode(2), makeNode(3)], { links: [{ from: uid(2), to: uid(3) }] }));
    clickNode(uid(2));
    const failure = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(() => { throw new Error('full'); });
    button('delete').click();
    await vi.waitFor(() => expect(host.textContent).toContain('节点和素材保持不变')); failure.mockRestore();
    expect(host.querySelectorAll('[data-node-id]')).toHaveLength(2); expect(host.querySelectorAll('.canvas-links path')).toHaveLength(1);
  });
});

describe('视频任务追踪与本机媒体恢复', () => {
  it('提交前持久占位、完成后缓存MP4并从本机缓存保存', async () => {
    let release!: (value: ReturnType<typeof task>) => void;
    bridge.generateVideo.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await start(); await generate();
    await vi.waitFor(() => expect(bridge.generateVideo).toHaveBeenCalledExactlyOnceWith('镜头缓慢拉远', '16:9', undefined));
    expect((await readSaved()).nodes[0]).toMatchObject({ taskId: null, taskState: 'unknown' });
    expect(button('generate').disabled).toBe(true);
    release(task());
    await vi.waitFor(() => expect(host.querySelector('video')).not.toBeNull());
    await saved(doc => expect(doc.nodes[0]).toMatchObject({ taskId: uid(90), taskState: 'completed', mediaUrl: null, fileName: 'Muse-video.mp4' }));
    host.querySelector<HTMLButtonElement>('[data-save-video]')!.click();
    await vi.waitFor(() => expect(bridge.saveVideoBlob).toHaveBeenCalledWith('data:video/mp4;base64,AAAA'));
    expect(host.textContent).toContain('已保存：缓存视频.mp4');
    expect(bridge.saveCreativeResult).not.toHaveBeenCalled();
  });

  it('使用选中参考图生成并持久化来源连线', async () => {
    await start(makeDoc([makeNode(2, 'image', { assetId: uid(3), fileName: 'ref.png' })]), [[uid(3), new Blob(['png'], { type: 'image/png' })]]);
    clickNode(uid(2)); expect(button('generate').textContent).toContain('ref.png');
    await generate();
    await vi.waitFor(() => expect(bridge.generateVideo).toHaveBeenCalledWith('镜头缓慢拉远', '16:9', 'data:image/png;base64,cG5n'));
    await saved(doc => { expect(doc.nodes).toHaveLength(2); expect(doc.links).toEqual([{ from: uid(2), to: doc.nodes[1].id }]); });
  });

  it('缺失参考图或占位保存失败均不调用生成', async () => {
    await start(makeDoc([makeNode(2, 'image', { assetId: uid(3) })])); clickNode(uid(2)); await generate();
    await vi.waitFor(() => expect(host.textContent).toContain('参考图片不可用'));
    expect(bridge.generateVideo).not.toHaveBeenCalled();
    host.querySelector('.canvas-viewport')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }));
    document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    const failure = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(() => { throw new Error('full'); });
    await generate(); await vi.waitFor(() => expect(host.textContent).toContain('未提交生成任务')); failure.mockRestore();
    expect(bridge.generateVideo).not.toHaveBeenCalled();
  });

  it('提交异常或无效返回均标未知，不自动再次生成', async () => {
    bridge.generateVideo.mockRejectedValueOnce(new Error('合成断线'));
    await start(); await generate();
    await vi.waitFor(() => expect(host.textContent).toContain('提交结果未知'));
    await saved(doc => expect(doc.nodes[0].taskState).toBe('unknown'));
    expect(bridge.generateVideo).toHaveBeenCalledOnce();
    bridge.generateVideo.mockResolvedValueOnce({ ...task(), id: 'invalid' }); await generate();
    await vi.waitFor(() => expect(host.textContent).toContain('无效任务信息'));
    expect(bridge.generateVideo).toHaveBeenCalledTimes(2);
  });

  it('unknown仅手动查询；模式编号或远端媒体不匹配时不缓存', async () => {
    await start(makeDoc([makeNode(2, 'video', { taskId: uid(90), taskState: 'unknown' })]));
    expect(bridge.creativeTask).not.toHaveBeenCalled();
    for (const result of [{ ...task(), mode: 'image' }, { ...task(), id: uid(91) }, task('completed', 'https://example.invalid/v.mp4')]) {
      bridge.creativeTask.mockResolvedValueOnce(result); host.querySelector<HTMLButtonElement>('[data-query-video]')!.click();
      await vi.waitFor(() => expect(host.textContent).toContain('不匹配'));
    }
    expect(bridge.generateVideo).not.toHaveBeenCalled(); expect(URL.createObjectURL).not.toHaveBeenCalled();
    bridge.creativeTask.mockRejectedValueOnce(new Error('offline')); host.querySelector<HTMLButtonElement>('[data-query-video]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('本次查询未确认'));
  });

  it('恢复processing只轮询原任务，完成后缓存并终止自动查询', async () => {
    bridge.creativeTask.mockResolvedValueOnce(task('processing', null)).mockResolvedValueOnce(task());
    await start(makeDoc([makeNode(2, 'video', { taskId: uid(90), taskState: 'processing' })]));
    await vi.waitFor(() => expect(bridge.creativeTask).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(host.querySelector('video')).not.toBeNull(), { timeout: 4000 });
    expect(bridge.creativeTask).toHaveBeenCalledTimes(2); expect(bridge.generateVideo).not.toHaveBeenCalled();
  });

  it('恢复有效缓存、失效缓存和临时链接时遵守本机生命周期边界', async () => {
    const nodes = [
      makeNode(2, 'image', { assetId: uid(10), fileName: null }),
      makeNode(3, 'video', { assetId: uid(11), taskId: uid(90), taskState: 'completed' }),
      makeNode(4, 'video', { assetId: uid(12), taskState: 'completed' }),
      makeNode(5, 'video', { assetId: uid(13), taskState: 'completed' }),
      makeNode(6, 'video', { taskState: 'completed', mediaUrl: `http://studio-media.localhost/${uid(99)}` }),
    ];
    await start(makeDoc(nodes), [[uid(10), new Blob(['png'], { type: 'image/png' })], [uid(11), new Blob(['mp4'], { type: 'video/mp4' })], [uid(13), new Blob(['bad'], { type: 'text/plain' })]]);
    expect(host.querySelectorAll('video')).toHaveLength(1); expect(host.querySelector('img')).not.toBeNull();
    expect(host.textContent).toContain('缓存不存在'); expect(host.textContent).toContain('格式或大小无效'); expect(host.textContent).toContain('临时视频链接已失效');
    page!.show(false); page!.show(true); page!.dispose(); page!.dispose();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('缓存失败保留会话内保存入口，保存失败保留缓存', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    bridge.generateVideo.mockResolvedValueOnce(task('completed', `http://studio-media.localhost/${uid(98)}`));
    await start(); await generate();
    await vi.waitFor(() => expect(host.textContent).toContain('未能缓存到本机'));
    host.querySelector<HTMLButtonElement>('[data-save-video]')!.click();
    await vi.waitFor(() => expect(bridge.saveCreativeResult).toHaveBeenCalledWith('video', uid(90)));
    bridge.saveCreativeResult.mockRejectedValueOnce(new Error('disk'));
    host.querySelector<HTMLButtonElement>('[data-save-video]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('保存失败'));
    await saved(doc => expect(doc.nodes[0]).toMatchObject({ taskState: 'unknown', mediaUrl: null }));
  });

  it('缓存到本机失败回滚staged素材，不自动重新生成', async () => {
    bridge.generateVideo.mockResolvedValueOnce(task('unknown', null));
    await start(); await generate();
    await vi.waitFor(() => expect(host.querySelector('[data-query-video]')).not.toBeNull());
    bridge.creativeTask.mockResolvedValueOnce(task());
    vi.spyOn(URL, 'createObjectURL').mockImplementationOnce(() => { throw new Error('object-url'); });
    host.querySelector<HTMLButtonElement>('[data-query-video]')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('未能缓存到本机'));
    expect(bridge.generateVideo).toHaveBeenCalledOnce();
  });

  it('关闭后的迟到生成响应仍保存任务编号，但不再操作媒体或轮询', async () => {
    let release!: (value: ReturnType<typeof task>) => void;
    bridge.generateVideo.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await start(); await generate(); await vi.waitFor(() => expect(bridge.generateVideo).toHaveBeenCalledOnce());
    page!.dispose(); release(task('processing', null));
    await saved(doc => expect(doc.nodes[0]).toMatchObject({ taskId: uid(90), taskState: 'processing' }));
    expect(bridge.creativeTask).not.toHaveBeenCalled(); expect(URL.createObjectURL).not.toHaveBeenCalled();
    input('#canvas-prompt', '不应提交'); button('generate').click();
    expect(bridge.generateVideo).toHaveBeenCalledOnce();
  });
});
