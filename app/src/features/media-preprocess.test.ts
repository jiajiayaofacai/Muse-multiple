// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { preprocessImageForUpload } from './media-preprocess';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('上传图片预压缩', () => {
  it('小于目标体积时直接返回原始 Data URL 且不触发压缩', async () => {
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'small.png', { type: 'image/png' });
    const res = await preprocessImageForUpload(file, 1024);
    expect(res.compressed).toBe(false);
    expect(res.originalBytes).toBe(4);
    expect(res.outputBytes).toBe(4);
    expect(res.dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('超过目标体积且无 createImageBitmap 时安全回退读取原文件', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    const big = new File([new Uint8Array(2048)], 'big.jpg', { type: 'image/jpeg' });
    const res = await preprocessImageForUpload(big, 512);
    expect(res.compressed).toBe(false);
    expect(res.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('超过目标体积且 Canvas 压缩成功时返回压缩后的 Data URL', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 3000, height: 2000, close }));
    const mockCtx = { drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb, mime) {
      cb(new Blob([new Uint8Array(120)], { type: mime || 'image/jpeg' }));
    });
    const big = new File([new Uint8Array(2048)], 'photo.png', { type: 'image/png' });
    const res = await preprocessImageForUpload(big, 512);
    expect(res.compressed).toBe(true);
    expect(res.outputBytes).toBe(120);
    expect(res.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(close).toHaveBeenCalledOnce();
  });

  it('createImageBitmap 抛错时回退原始图片不中断流程', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('decode-error')));
    const big = new File([new Uint8Array(2048)], 'corrupt.webp', { type: 'image/webp' });
    const res = await preprocessImageForUpload(big, 512);
    expect(res.compressed).toBe(false);
    expect(res.dataUrl).toMatch(/^data:image\/webp;base64,/);
  });

  it('覆盖扩展名回退 MIME、webp 输出、getContext 为空与 toBlob 始终为空/超限', async () => {
    const noType = new File([new Uint8Array([1, 2, 3])], 'pic.png');
    expect((await preprocessImageForUpload(noType, 1024)).dataUrl).toMatch(/^data:image\/png;base64,/);

    const unknownType = new File([new Uint8Array([1, 2, 3])], 'pic.bin');
    expect((await preprocessImageForUpload(unknownType, 1024)).dataUrl).toMatch(/^data:image\/jpeg;base64,/);

    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 0, height: 0, close }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValueOnce(null);
    const big = new File([new Uint8Array(2048)], 'big.webp', { type: 'image/webp' });
    expect((await preprocessImageForUpload(big, 512)).compressed).toBe(false);

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(null));
    expect((await preprocessImageForUpload(big, 512)).compressed).toBe(false);

    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
      const orig = HTMLCanvasElement.prototype.toBlob;
      void orig;
      cb(null);
    });
    Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', { configurable: true, value: undefined });
    expect((await preprocessImageForUpload(big, 512)).compressed).toBe(false);
  });
});
