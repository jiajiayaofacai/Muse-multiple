import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MULTI_IMAGE_BUDGET_BYTES,
  preprocessImagesWithBudget,
} from './media-preprocess';

function makeFile(name: string, bytes: number, type = 'image/png'): File {
  const buf = new Uint8Array(bytes);
  return new File([buf], name, { type });
}

describe('preprocessImagesWithBudget', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes through small batches without compression', async () => {
    vi.stubGlobal(
      'FileReader',
      class {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsDataURL(blob: Blob) {
          this.result = `data:${blob.type || 'image/png'};base64,AA==`;
          this.onload?.();
        }
      },
    );
    const f1 = makeFile('a.png', 1024);
    const f2 = makeFile('b.png', 2048);
    const res = await preprocessImagesWithBudget([f1, f2], DEFAULT_MULTI_IMAGE_BUDGET_BYTES);
    expect(res.items).toHaveLength(2);
    expect(res.compressedCount).toBe(0);
    expect(res.originalTotalBytes).toBe(3072);
    expect(res.finalTotalBytes).toBe(3072);
    expect(res.summaryText).toContain('/ 8.0 MiB');
  });

  it('handles empty batch cleanly', async () => {
    const res = await preprocessImagesWithBudget([]);
    expect(res.items).toEqual([]);
    expect(res.originalTotalBytes).toBe(0);
    expect(res.finalTotalBytes).toBe(0);
    expect(res.compressedCount).toBe(0);
  });

  it('compresses oversized multi-image batch via canvas when available', async () => {
    vi.stubGlobal(
      'FileReader',
      class {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsDataURL(blob: Blob) {
          this.result = `data:${blob.type || 'image/jpeg'};base64,AA==`;
          this.onload?.();
        }
      },
    );
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: 2400,
      height: 1600,
      close: vi.fn(),
    })));
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext: () => ({ drawImage: vi.fn() }),
            toBlob: (cb: (b: Blob | null) => void, mime: string) => {
              cb(new Blob([new Uint8Array(1024)], { type: mime }));
            },
          } as unknown as HTMLCanvasElement;
        }
        return {};
      },
    });
    const big1 = makeFile('big1.png', 5 * 1024 * 1024);
    const big2 = makeFile('big2.png', 5 * 1024 * 1024);
    const res = await preprocessImagesWithBudget([big1, big2], 8 * 1024 * 1024);
    expect(res.compressedCount).toBe(2);
    expect(res.finalTotalBytes).toBe(2048);
    expect(res.summaryText).toContain('已自动压缩');
  });

  it('falls back cleanly when createImageBitmap throws', async () => {
    vi.stubGlobal(
      'FileReader',
      class {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsDataURL(blob: Blob) {
          this.result = `data:${blob.type || 'image/jpeg'};base64,AA==`;
          this.onload?.();
        }
      },
    );
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new Error('decode-failed');
    }));
    const big = makeFile('bad.jpg', 9 * 1024 * 1024, 'image/jpeg');
    const res = await preprocessImagesWithBudget([big], 8 * 1024 * 1024);
    expect(res.compressedCount).toBe(0);
    expect(res.items[0].originalBytes).toBe(9 * 1024 * 1024);
  });

  it('handles missing canvas toBlob and returns original when compression cannot shrink', async () => {
    vi.stubGlobal(
      'FileReader',
      class {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsDataURL(blob: Blob) {
          this.result = `data:${blob.type || 'image/webp'};base64,AA==`;
          this.onload?.();
        }
      },
    );
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: 1000,
      height: 1000,
      close: vi.fn(),
    })));
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
      }),
    });
    const bigWebp = makeFile('big.webp', 9 * 1024 * 1024, 'image/webp');
    const res = await preprocessImagesWithBudget([bigWebp], 8 * 1024 * 1024);
    expect(res.compressedCount).toBe(0);
    expect(res.items[0].dataUrl).toContain('image/webp');
    // Also cover extension-based mime fallback when File.type is empty
    const noTypeFile = makeFile('photo.png', 100, '');
    const res2 = await preprocessImagesWithBudget([noTypeFile], 8 * 1024 * 1024);
    expect(res2.items[0].dataUrl).toContain('image/png');
    const unknownExt = makeFile('photo.unknownext', 100, '');
    const res3 = await preprocessImagesWithBudget([unknownExt], 8 * 1024 * 1024);
    expect(res3.items[0].dataUrl).toContain('image/jpeg');
  });

  it('handles null 2d context and FileReader error cleanly', async () => {
    vi.stubGlobal(
      'FileReader',
      class {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsDataURL(blob: Blob) {
          this.result = `data:${blob.type || 'image/png'};base64,AA==`;
          this.onload?.();
        }
      },
    );
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 2000, height: 1000, close: vi.fn() })));
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => null }),
    });
    const big = makeFile('nocontext.png', 9 * 1024 * 1024);
    const res = await preprocessImagesWithBudget([big], 8 * 1024 * 1024);
    expect(res.compressedCount).toBe(0);

    vi.stubGlobal(
      'FileReader',
      class {
        result: string | ArrayBuffer | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        readAsDataURL() {
          this.onerror?.();
        }
      },
    );
    await expect(preprocessImagesWithBudget([makeFile('fail.png', 100)])).rejects.toMatchObject({
      safeMessage: '无法读取本机图片，请重新选择文件。',
    });
  });
});
