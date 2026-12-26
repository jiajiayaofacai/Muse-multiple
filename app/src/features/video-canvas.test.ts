// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VideoCanvasDocument, VideoCanvasNode } from '../../contracts/feature-expansion';
import type { NativeBridge } from '../bridge/native';
import { collectUpstreamNodes, createVideoCanvas, isValidVideoCanvasDocument, migrateCanvasDocument } from './video-canvas';

const uid = (number: number) => `10000000-0000-4000-8000-${number.toString(16).padStart(12, '0')}`;
const node = (number: number, kind: VideoCanvasNode['kind'] = 'text'): VideoCanvasNode => ({
  id: uid(number), kind, x: 0, y: 0, text: '', assetId: null, fileName: null,
  taskId: null, taskState: 'idle', mediaUrl: null, error: null,
});
const documentWith = (overrides: Partial<VideoCanvasDocument> = {}): VideoCanvasDocument => ({
  version: 1, id: uid(1), title: '画布', updatedAt: 1, nodes: [node(2)], links: [],
  viewport: { x: 0, y: 0, scale: 1 }, ...overrides,
});
afterEach(() => vi.unstubAllGlobals());

describe('本机视频画布文档边界', () => {
  it('接受有效的本机文本、图片和视频文档及本机媒体地址', () => {
    const image = { ...node(3, 'image'), assetId: uid(4), fileName: 'ref.png' };
    const video = { ...node(5, 'video'), taskId: uid(6), taskState: 'completed' as const, assetId: uid(7) };
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [node(2), image, video], links: [{ from: image.id, to: video.id }] }))).toBe(true);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [{ ...node(2, 'video'), mediaUrl: `http://studio-media.localhost/${uid(8)}` }] }))).toBe(true);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [{ ...node(2, 'video'), mediaUrl: 'data:video/mp4;base64,AAAA' }] }))).toBe(true);
  });

  it('拒绝超过节点、连线、文字和坐标上限的文档', () => {
    const tooManyNodes = Array.from({ length: 201 }, (_, index) => node(index + 10));
    const linkedNodes = [node(2), node(3)];
    expect(isValidVideoCanvasDocument(documentWith({ nodes: tooManyNodes }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ links: Array.from({ length: 1001 }, () => ({ from: uid(2), to: uid(3) })) }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [{ ...node(2), text: 'x'.repeat(4001) }] }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [{ ...node(2), x: 1_000_001 }] }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ viewport: { x: 0, y: 1_000_001, scale: 1 } }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: linkedNodes, links: [{ from: uid(2), to: uid(99) }] }))).toBe(false);
  });

  it('拒绝重复或非 v4 UUID、非本机媒体 URL 和非法任务编号', () => {
    const repeated = node(2);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [repeated, { ...repeated }] }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ id: 'not-a-uuid' }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [{ ...node(2, 'video'), mediaUrl: 'https://example.invalid/video.mp4' }] }))).toBe(false);
    expect(isValidVideoCanvasDocument(documentWith({ nodes: [{ ...node(2, 'video'), taskId: '../task' }] }))).toBe(false);
  });

  it('支持 v1 文档无损迁移到 v2，并接受 image/webp/jpeg/png data URL', () => {
    const v1 = documentWith({ version: 1, nodes: [node(2, 'text'), { ...node(3, 'image'), assetId: uid(4) }, { ...node(5, 'video'), mediaUrl: 'data:image/png;base64,AAAA' }] });
    expect(isValidVideoCanvasDocument(v1)).toBe(true);
    const v2 = migrateCanvasDocument(v1);
    expect(v2.version).toBe(2);
    expect(v2.nodes[1].mode).toBe('image');
    expect(v2.nodes[2].mode).toBe('video');
    expect(isValidVideoCanvasDocument(v2)).toBe(true);
  });

  it('DAG 上游聚合收集连接的文字与媒体节点', () => {
    const t = { ...node(2, 'text'), text: '镜头背景' };
    const img1 = { ...node(3, 'image'), assetId: uid(10) };
    const target = { ...node(4, 'image'), assetId: uid(11) };
    const doc = documentWith({
      nodes: [t, img1, target],
      links: [{ from: t.id, to: target.id }, { from: img1.id, to: target.id }],
    });
    const upstream = collectUpstreamNodes(doc, target.id);
    expect(upstream.textNodes.map(n => n.id)).toEqual([t.id]);
    expect(upstream.mediaNodes.map(n => n.id)).toEqual([target.id, img1.id]);
  });

  it('本机 IndexedDB 不可用时禁用生成并保持原生任务未调用', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const host = document.createElement('div');
    document.body.append(host);
    const generateVideo = vi.fn();
    const canvas = createVideoCanvas(host, { generateVideo } as unknown as NativeBridge);
    canvas.show(true);
    await vi.waitFor(() => expect(host.textContent).toContain('本机画布存储不可用'));
    const generate = host.querySelector<HTMLButtonElement>('[data-canvas="generate"]')!;
    expect(generate.disabled).toBe(true);
    generate.click();
    expect(generateVideo).not.toHaveBeenCalled();
    canvas.dispose();
    host.remove();
  });
});
