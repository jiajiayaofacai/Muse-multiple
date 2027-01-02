export interface PreprocessedImage {
  dataUrl: string;
  compressed: boolean;
  originalBytes: number;
  outputBytes: number;
}

export const DEFAULT_IMAGE_TARGET_BYTES = 7 * 1024 * 1024;
const MIME_FALLBACK: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

function resolvedImageType(file: File): string {
  return file.type || MIME_FALLBACK[file.name.split('.').pop()?.toLowerCase() ?? ''] || 'image/jpeg';
}

function readAsDataUrl(blob: Blob, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject({ safeMessage: '无法读取本机图片，请重新选择文件。' });
    reader.onerror = reader.onabort = fail;
    reader.onload = () => typeof reader.result === 'string' && reader.result.startsWith(`data:${type};base64,`)
      ? resolve(reader.result)
      : fail();
    reader.readAsDataURL(blob.type === type ? blob : blob.slice(0, blob.size, type));
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise(resolve => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    canvas.toBlob(blob => resolve(blob), mime, quality);
  });
}

/**
 * Re-encodes oversized images (> 7 MiB by default) down into a compact WebP/JPEG data URL
 * when Canvas 2D + createImageBitmap are available. Falls back cleanly otherwise.
 */
export async function preprocessImageForUpload(
  file: File,
  maxBytes = DEFAULT_IMAGE_TARGET_BYTES,
): Promise<PreprocessedImage> {
  const mime = resolvedImageType(file);
  if (file.size <= maxBytes) {
    const dataUrl = await readAsDataUrl(file, mime);
    return { dataUrl, compressed: false, originalBytes: file.size, outputBytes: file.size };
  }

  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    const dataUrl = await readAsDataUrl(file, mime);
    return { dataUrl, compressed: false, originalBytes: file.size, outputBytes: file.size };
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const maxEdges = [2048, 1600, 1280];
    const qualities = [0.88, 0.78, 0.68];
    const outMime = mime === 'image/webp' ? 'image/webp' : 'image/jpeg';

    for (const edge of maxEdges) {
      const ratio = Math.min(1, edge / Math.max(bitmap.width || 1, bitmap.height || 1));
      const width = Math.max(1, Math.round(bitmap.width * ratio));
      const height = Math.max(1, Math.round(bitmap.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.drawImage(bitmap, 0, 0, width, height);

      for (const quality of qualities) {
        const blob = await canvasToBlob(canvas, outMime, quality);
        if (blob && blob.size > 0 && blob.size <= maxBytes) {
          const dataUrl = await readAsDataUrl(blob, outMime);
          return { dataUrl, compressed: true, originalBytes: file.size, outputBytes: blob.size };
        }
      }
    }
  } catch {
    // Fallback cleanly to reading the original file below.
  } finally {
    bitmap?.close?.();
  }

  const dataUrl = await readAsDataUrl(file, mime);
  return { dataUrl, compressed: false, originalBytes: file.size, outputBytes: file.size };
}

export const DEFAULT_MULTI_IMAGE_BUDGET_BYTES = 8 * 1024 * 1024;

export interface BudgetedImagesResult {
  items: PreprocessedImage[];
  originalTotalBytes: number;
  finalTotalBytes: number;
  compressedCount: number;
  summaryText: string;
}

function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/**
 * Ensures a batch of images fits within a shared total inline payload budget (8 MiB by default).
 * Uncompressed batches pass straight through; oversized batches apportion the budget proportionally.
 */
export async function preprocessImagesWithBudget(
  files: File[],
  maxTotalBytes = DEFAULT_MULTI_IMAGE_BUDGET_BYTES,
): Promise<BudgetedImagesResult> {
  const originalTotalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const perFileBudget = files.length > 0 && originalTotalBytes > maxTotalBytes
    ? Math.max(256 * 1024, Math.floor((maxTotalBytes * 0.92) / files.length))
    : DEFAULT_IMAGE_TARGET_BYTES;
  const items: PreprocessedImage[] = [];
  for (const file of files) {
    items.push(await preprocessImageForUpload(file, perFileBudget));
  }
  const finalTotalBytes = items.reduce((sum, item) => sum + item.outputBytes, 0);
  const compressedCount = items.filter(item => item.compressed).length;
  const summaryText = compressedCount > 0
    ? `已自动压缩：${formatMiB(originalTotalBytes)} MiB → ${formatMiB(finalTotalBytes)} / ${formatMiB(maxTotalBytes)} MiB`
    : `${formatMiB(finalTotalBytes)} / ${formatMiB(maxTotalBytes)} MiB`;
  return { items, originalTotalBytes, finalTotalBytes, compressedCount, summaryText };
}
