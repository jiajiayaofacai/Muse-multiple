import type { VideoCanvasDocument, VideoCanvasNode } from '../../contracts/feature-expansion';
import type { NativeBridge } from '../bridge/native';
import { escapeHtml as esc, icon } from '../ui/markup';
import './video-canvas.css';

type AssetDb = IDBDatabase;
const DB_NAME = 'muse-multiple-video-canvas';
const STORE = 'documents';
const ASSETS = 'assets';
const DOC_KEY = 'main';
const NODE_W = 252;
let database: AssetDb | null = null;
let databaseOpening: Promise<AssetDb> | null = null;
function openDb(): Promise<AssetDb> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('本机画布存储不可用'));
  if (database) return Promise.resolve(database);
  if (databaseOpening) return databaseOpening;
  const opening = new Promise<AssetDb>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(ASSETS)) db.createObjectStore(ASSETS);
    };
    request.onsuccess = () => {
      const connection = request.result;
      database = connection;
      connection.onversionchange = () => { connection.close(); database = null; };
      databaseOpening = null;
      resolve(connection);
    };
    request.onerror = () => {
      databaseOpening = null;
      reject(request.error ?? new Error('canvas-storage-unavailable'));
    };
  });
  databaseOpening = opening;
  return opening;
}
function readDoc(db: IDBDatabase): Promise<VideoCanvasDocument | null> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).get(DOC_KEY);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  });
}
function saveDoc(db: IDBDatabase, doc: VideoCanvasDocument): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(doc, DOC_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
function saveAsset(db: IDBDatabase, id: string, blob: Blob): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSETS, 'readwrite');
    tx.objectStore(ASSETS).put(blob, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
function getAsset(db: IDBDatabase, id: string): Promise<Blob | null> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(ASSETS).objectStore(ASSETS).get(id);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  });
}
function dropAsset(db: IDBDatabase, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSETS, 'readwrite');
    tx.objectStore(ASSETS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
const newId = () => crypto.randomUUID();
const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
function validMediaUrl(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 44_739_270) return false;
  if (/^data:video\/mp4;base64,[A-Za-z0-9+/]*={0,2}$/.test(value)) return true;
  const match = /^http:\/\/studio-media\.localhost\/([0-9a-f-]{36})$/i.exec(value);
  return !!match && isUuid(match[1]);
}
const fresh = (): VideoCanvasDocument => ({ version: 1, id: newId(), title: '创意画布', updatedAt: Date.now(), nodes: [], links: [], viewport: { x: 0, y: 0, scale: 1 } });
export function isValidVideoCanvasDocument(value: unknown): value is VideoCanvasDocument {
  if (!value || typeof value !== 'object') return false;
  const doc = value as Partial<VideoCanvasDocument>;
  if (doc.version !== 1 || typeof doc.id !== 'string' || !isUuid(doc.id) || typeof doc.title !== 'string' || doc.title.length > 200
    || typeof doc.updatedAt !== 'number' || !Number.isFinite(doc.updatedAt) || !Array.isArray(doc.nodes) || doc.nodes.length > 200
    || !Array.isArray(doc.links) || doc.links.length > 1000 || !doc.viewport) return false;
  if (!Number.isFinite(doc.viewport.x) || !Number.isFinite(doc.viewport.y) || Math.abs(doc.viewport.x) > 1_000_000 || Math.abs(doc.viewport.y) > 1_000_000 || !Number.isFinite(doc.viewport.scale) || doc.viewport.scale < .35 || doc.viewport.scale > 2) return false;
  const ids = new Set<string>();
  for (const node of doc.nodes) {
    if (!node || typeof node.id !== 'string' || !isUuid(node.id) || ids.has(node.id) || !['text', 'image', 'video'].includes(node.kind)
      || !Number.isFinite(node.x) || !Number.isFinite(node.y) || Math.abs(node.x) > 1_000_000 || Math.abs(node.y) > 1_000_000
      || typeof node.text !== 'string' || node.text.length > 4000
      || (node.assetId !== null && (typeof node.assetId !== 'string' || !isUuid(node.assetId)))
      || (node.fileName !== null && (typeof node.fileName !== 'string' || node.fileName.length > 255))
      || (node.taskId !== null && (typeof node.taskId !== 'string' || !isUuid(node.taskId)))
      || !validMediaUrl(node.mediaUrl)
      || (node.error !== null && (typeof node.error !== 'string' || node.error.length > 2000))
      || !['idle', 'queued', 'processing', 'completed', 'failed', 'unknown'].includes(node.taskState)) return false;
    ids.add(node.id);
  }
  return doc.links.every(link => !!link && typeof link.from === 'string' && typeof link.to === 'string' && ids.has(link.from) && ids.has(link.to) && link.from !== link.to);
}
function fileData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(new Error('无法读取参考图片'));
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('无法读取参考图片'));
    reader.readAsDataURL(file);
  });
}
const coordinate = (value: number) => Number.isFinite(value) ? Math.min(1_000_000, Math.max(-1_000_000, value)) : 0;
function makeNode(kind: VideoCanvasNode['kind'], x: number, y: number): VideoCanvasNode {
  return { id: newId(), kind, x: coordinate(x), y: coordinate(y), text: kind === 'text' ? '双击编辑创意说明' : '', assetId: null, fileName: null, taskId: null, taskState: 'idle', mediaUrl: null, error: null };
}

export function createVideoCanvas(host: HTMLElement, bridge: NativeBridge) {
  const element = document.createElement('section');
  element.className = 'video-canvas-page';
  element.innerHTML = `<header class="canvas-heading"><div><span class="eyebrow">CREATIVE STUDIO</span><h1>视频画布</h1><p>整理想法、参考图与视频生成结果。画布保存在本机。</p></div><span class="canvas-save-state" role="status" aria-live="polite">正在载入…</span></header>
    <div class="canvas-toolbar"><button type="button" data-canvas="text">${icon('text')}添加文字</button><button type="button" data-canvas="image">${icon('image')}添加图片</button><button type="button" data-canvas="link">连接节点</button><button type="button" data-canvas="unlink">删除此节点连线</button><button type="button" data-canvas="zoom-in">放大</button><button type="button" data-canvas="zoom-out">缩小</button><button type="button" data-canvas="fit">适应画布</button><button type="button" class="canvas-nudge" data-canvas="nudge-left">←</button><button type="button" class="canvas-nudge" data-canvas="nudge-up">↑</button><button type="button" class="canvas-nudge" data-canvas="nudge-down">↓</button><button type="button" class="canvas-nudge" data-canvas="nudge-right">→</button><button type="button" class="canvas-delete" data-canvas="delete">删除选中</button><span class="canvas-help">选中节点后点击“连接节点”，再选目标节点；可用方向键移动节点</span></div>
    <div class="canvas-viewport" tabindex="0" aria-label="视频创意画布"><div class="canvas-grid"></div><div class="canvas-surface"></div><div class="canvas-minimap" aria-hidden="true"></div></div>
    <div class="canvas-generation"><label for="canvas-prompt">生成视频描述</label><textarea id="canvas-prompt" maxlength="4000" rows="2" placeholder="描述你想生成的视频…"></textarea><label for="canvas-ratio">画面比例</label><select id="canvas-ratio"><option value="16:9">横向 16:9</option><option value="1:1">正方形 1:1</option><option value="9:16">纵向 9:16</option></select><button type="button" class="primary" data-canvas="generate" disabled>生成视频</button></div>
    <p class="canvas-live visually-hidden" aria-live="polite"></p><input class="canvas-file-input" type="file" accept="image/png,image/jpeg,image/webp" hidden>`;
  let doc = fresh();
  let ready = false;
  let busy = false;
  let disposed = false;
  let storageReady = false;
  let linkStart: string | null = null;
  let saveQueue: Promise<void> = Promise.resolve();
  let savingTimer = 0;
  let pollTimer = 0;
  let polling = false;
  const refreshing = new Set<string>();
  let selectedId: string | null = null;
  let pointer: { id: number; mode: 'drag' | 'pan'; startX: number; startY: number; originX: number; originY: number; nodeId?: string } | null = null;
  const objectUrls = new Map<string, string>();
  const viewport = element.querySelector<HTMLElement>('.canvas-viewport')!;
  const grid = element.querySelector<HTMLElement>('.canvas-grid')!;
  const surface = element.querySelector<HTMLElement>('.canvas-surface')!;
  const prompt = element.querySelector<HTMLTextAreaElement>('#canvas-prompt')!;
  const ratio = element.querySelector<HTMLSelectElement>('#canvas-ratio')!;
  const fileInput = element.querySelector<HTMLInputElement>('.canvas-file-input')!;
  const saveStatus = element.querySelector<HTMLElement>('.canvas-save-state')!;
  const live = element.querySelector<HTMLElement>('.canvas-live')!;
  const announce = (text: string) => { live.textContent = text; };
  function size(node: VideoCanvasNode) { return node.kind === 'text' ? 142 : 216; }
  async function saveNow(): Promise<void> {
    if (!storageReady) throw new Error('本机画布存储未就绪');
    doc.updatedAt = Date.now();
    const snapshot = structuredClone(doc);
    for (const node of snapshot.nodes) {
      if (node.kind !== 'video' || !node.mediaUrl) continue;
      node.mediaUrl = null;
      if (!node.assetId && node.taskState === 'completed') {
        node.taskState = 'unknown';
        node.error = '视频尚未缓存到本机；可手动查询此前任务，不会重新提交';
      }
    }
    if (!isValidVideoCanvasDocument(snapshot)) throw new Error('画布内容超出本机存储约束');
    const write = saveQueue.catch(() => undefined).then(async () => saveDoc(await openDb(), snapshot));
    saveQueue = write;
    return write;
  }
  function scheduleSave() {
    window.clearTimeout(savingTimer);
    if (!storageReady || disposed) return;
    saveStatus.textContent = '保存中…';
    savingTimer = window.setTimeout(() => {
      void saveNow().then(() => { if (!disposed) saveStatus.textContent = '已保存到本机'; }).catch(() => { if (!disposed) saveStatus.textContent = '保存失败；仍保留当前画布，稍后再试'; });
    }, 250);
  }
  async function restoreAssets() {
    const db = await openDb();
    for (const node of doc.nodes) {
      if (!node.assetId || objectUrls.has(node.assetId)) continue;
      const blob = await getAsset(db, node.assetId);
      if (!(blob instanceof Blob)) {
        if (node.kind === 'video') { node.taskState = 'unknown'; node.mediaUrl = null; node.error = '本机视频缓存不存在；任务状态需要手动查询'; }
        continue;
      }
      const valid = blob.size > 0 && (node.kind === 'image'
        ? blob.size <= 8 * 1024 * 1024 && ['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)
        : node.kind === 'video' && blob.size <= 32 * 1024 * 1024 && blob.type === 'video/mp4');
      if (!valid) {
        node.error = '本机媒体缓存格式或大小无效';
        if (node.kind === 'video') { node.taskState = 'unknown'; node.mediaUrl = null; }
        continue;
      }
      if (disposed) return;
      const url = URL.createObjectURL(blob);
      objectUrls.set(node.assetId, url);
    }
    for (const node of doc.nodes) {
      if (node.kind === 'video' && node.taskState === 'completed' && !node.assetId && node.mediaUrl?.startsWith('http://studio-media.localhost/')) {
        node.taskState = 'unknown';
        node.mediaUrl = null;
        node.error = '此前会话的临时视频链接已失效；可手动查询任务状态';
      }
    }
  }
  function canvasPoint(clientX: number, clientY: number) {
    const rect = viewport.getBoundingClientRect();
    return { x: (clientX - rect.left - doc.viewport.x) / doc.viewport.scale, y: (clientY - rect.top - doc.viewport.y) / doc.viewport.scale };
  }
  function render() {
    const scale = doc.viewport.scale;
    grid.style.backgroundPosition = `${doc.viewport.x}px ${doc.viewport.y}px`;
    grid.style.backgroundSize = `${22 * scale}px ${22 * scale}px`;
    surface.style.transform = `translate(${doc.viewport.x}px,${doc.viewport.y}px) scale(${scale})`;
    const nodeMap = new Map(doc.nodes.map(node => [node.id, node]));
    const lines = doc.links.filter(link => nodeMap.has(link.from) && nodeMap.has(link.to)).map(link => {
      const from = nodeMap.get(link.from)!; const to = nodeMap.get(link.to)!;
      const x1 = from.x + NODE_W, y1 = from.y + size(from) / 2, x2 = to.x, y2 = to.y + size(to) / 2, mid = (x1 + x2) / 2;
      return `<path d="M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}"/>`;
    }).join('');
    surface.innerHTML = `<svg class="canvas-links" aria-hidden="true">${lines}</svg>${doc.nodes.map(node => {
      const active = node.id === selectedId ? ' selected' : '';
      const videoUrl = node.kind === 'video' ? (node.assetId ? objectUrls.get(node.assetId) ?? node.mediaUrl : node.mediaUrl) : null;
      const body = node.kind === 'text' ? `<textarea data-edit-node="${node.id}" maxlength="4000" ${busy ? 'disabled' : ''} aria-label="文字节点内容">${esc(node.text)}</textarea>`
        : node.kind === 'image' ? node.assetId && objectUrls.has(node.assetId) ? `<img src="${esc(objectUrls.get(node.assetId)!)}" alt="${esc(node.fileName ?? '画布参考图')}"/>` : `<div class="canvas-node-empty">${esc(node.fileName ?? '双击选择参考图')}</div>`
        : videoUrl ? `<video src="${esc(videoUrl)}" controls preload="metadata" aria-label="画布生成结果"></video>` : `<div class="canvas-node-empty">${node.taskState === 'processing' ? '生成中…' : node.error ? esc(node.error) : '视频结果'}</div>`;
      return `<article class="canvas-node canvas-node-${node.kind}${active}" data-node-id="${node.id}" style="left:${node.x}px;top:${node.y}px"><header><button class="canvas-node-handle" type="button" data-node-handle="${node.id}" ${busy ? 'disabled' : ''} aria-label="移动${node.kind === 'text' ? '文字' : node.kind === 'image' ? '图片' : '视频'}节点，使用方向键移动">⠿</button><strong>${node.kind === 'text' ? '文字' : node.kind === 'image' ? '参考图片' : '生成视频'}</strong>${node.kind === 'image' ? `<button type="button" data-replace-image="${node.id}" ${busy ? 'disabled' : ''} aria-label="更换参考图片">更换</button>` : ''}</header><div class="canvas-node-body">${body}</div>${node.kind === 'video' ? `<footer><span>${esc(node.taskState)}${node.error ? ` · ${esc(node.error)}` : ''}</span>${node.taskId && node.taskState === 'unknown' ? `<button type="button" data-query-video="${node.id}" ${busy ? 'disabled' : ''}>重新查询</button>` : ''}${node.taskId && node.taskState === 'completed' ? `<button type="button" data-save-video="${node.id}" ${busy ? 'disabled' : ''}>保存</button>` : ''}</footer>` : ''}</article>`;
    }).join('')}`;
    const nudge = element.querySelectorAll<HTMLButtonElement>('.canvas-nudge');
    element.querySelectorAll<HTMLButtonElement>('.canvas-toolbar button').forEach(button => { button.disabled = !storageReady || busy; });
    nudge.forEach(button => { button.disabled = !storageReady || busy || !selectedId; });
    const selected = doc.nodes.find(node => node.id === selectedId && node.kind === 'image' && node.assetId);
    const generate = element.querySelector<HTMLButtonElement>('[data-canvas="generate"]')!;
    generate.disabled = !ready || !storageReady || busy || !prompt.value.trim();
    generate.textContent = selected ? `用“${selected.fileName ?? '参考图'}”生成视频` : '生成视频';
    const mini = element.querySelector<HTMLElement>('.canvas-minimap')!;
    mini.textContent = `${doc.nodes.length} 个节点 · ${Math.round(scale * 100)}%`;
  }
  function addNode(kind: VideoCanvasNode['kind']): VideoCanvasNode | null {
    if (!storageReady || busy || disposed) return null;
    if (doc.nodes.length >= 200) { announce('画布最多保存 200 个节点'); return null; }
    const center = canvasPoint(viewport.clientWidth / 2 + viewport.getBoundingClientRect().left, viewport.clientHeight / 2 + viewport.getBoundingClientRect().top);
    const node = makeNode(kind, center.x - NODE_W / 2, center.y - 70);
    doc.nodes.push(node); selectedId = node.id; render(); scheduleSave(); announce('已添加节点');
    return node;
  }
  async function pickImage(replaceId?: string) {
    if (!storageReady || busy || disposed) return;
    fileInput.value = '';
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file || !storageReady || busy || disposed) return;
      if (!file.size || file.size > 8 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        announce('请选择不超过 8 MiB 的 PNG、JPEG 或 WebP 图片');
        return;
      }
      const created = !replaceId;
      if (created && doc.nodes.length >= 200) { announce('画布最多保存 200 个节点'); return; }
      const previousSelectedId = selectedId;
      const rect = viewport.getBoundingClientRect();
      const center = canvasPoint(rect.left + viewport.clientWidth / 2, rect.top + viewport.clientHeight / 2);
      const node = created
        ? makeNode('image', center.x - NODE_W / 2, center.y - 70)
        : doc.nodes.find(item => item.id === replaceId);
      if (!node || node.kind !== 'image') return;
      const previous = { assetId: node.assetId, fileName: node.fileName, error: node.error };
      const assetId = newId();
      let committed = false;
      busy = true;
      render();
      try {
        const db = await openDb();
        await saveAsset(db, assetId, file.slice(0, file.size, file.type));
        if (disposed || (!created && !doc.nodes.includes(node)) || (created && doc.nodes.length >= 200)) {
          await dropAsset(db, assetId);
          return;
        }
        if (created) { doc.nodes.push(node); selectedId = node.id; }
        node.assetId = assetId;
        node.fileName = file.name.replace(/^.*[\\/]/, '').slice(0, 255);
        node.error = null;
        await saveNow();
        committed = true;
        if (!disposed) objectUrls.set(assetId, URL.createObjectURL(file));
        selectedId = node.id;
        if (previous.assetId) {
          const oldUrl = objectUrls.get(previous.assetId);
          if (oldUrl) URL.revokeObjectURL(oldUrl);
          objectUrls.delete(previous.assetId);
          try { await dropAsset(db, previous.assetId); } catch { /* The document already references the new image. */ }
        }
        if (!disposed) announce('参考图片已添加');
      } catch {
        if (!committed) {
          Object.assign(node, previous);
          if (created) {
            doc.nodes = doc.nodes.filter(item => item !== node);
            doc.links = doc.links.filter(link => link.from !== node.id && link.to !== node.id);
            selectedId = previousSelectedId;
          }
          try { await dropAsset(await openDb(), assetId); } catch { /* An unreferenced cache may remain; no original asset is removed. */ }
          if (!disposed) scheduleSave();
        }
        if (!disposed) announce('无法保存参考图片；原有素材保持不变');
      } finally { busy = false; if (!disposed) render(); }
    };
    fileInput.click();
  }
  async function removeNode(id: string) {
    if (!storageReady || busy || disposed || refreshing.has(id)) return;
    const node = doc.nodes.find(item => item.id === id);
    if (!node) return;
    const previousNodes = doc.nodes;
    const previousLinks = doc.links;
    busy = true;
    doc.nodes = doc.nodes.filter(item => item !== node);
    doc.links = doc.links.filter(link => link.from !== id && link.to !== id);
    render();
    try {
      await saveNow();
      if (selectedId === id) selectedId = null;
      if (linkStart === id) linkStart = null;
      if (node.assetId) {
        const url = objectUrls.get(node.assetId);
        if (url) URL.revokeObjectURL(url);
        objectUrls.delete(node.assetId);
        try { await dropAsset(await openDb(), node.assetId); } catch { /* Keep an orphan rather than remove a referenced asset. */ }
      }
      if (!disposed) announce('已删除节点');
    } catch {
      doc.nodes = previousNodes;
      doc.links = previousLinks;
      if (!disposed) announce('无法保存删除操作；节点和素材保持不变');
    } finally { busy = false; if (!disposed) render(); }
  }
  async function cacheVideo(node: VideoCanvasNode): Promise<boolean> {
    let db: IDBDatabase | null = null;
    let stagedAssetId: string | null = null;
    const previousAssetId = node.assetId;
    const previousMediaUrl = node.mediaUrl;
    try {
      if (disposed || !doc.nodes.includes(node)) return false;
      db = await openDb();
      if (node.assetId) {
        const existing = await getAsset(db, node.assetId);
        if (existing instanceof Blob && existing.size > 0 && existing.size <= 32 * 1024 * 1024 && existing.type === 'video/mp4') {
          node.mediaUrl = null;
          if (!objectUrls.has(node.assetId)) objectUrls.set(node.assetId, URL.createObjectURL(existing));
          return true;
        }
        node.assetId = null;
      }
      const mediaUrl = node.mediaUrl;
      if (!mediaUrl || !validMediaUrl(mediaUrl)) return false;
      const prefix = 'data:video/mp4;base64,';
      let blob: Blob;
      if (mediaUrl.startsWith(prefix)) {
        const encoded = mediaUrl.slice(prefix.length);
        if (encoded.length > 44_739_244) return false;
        const binary = atob(encoded);
        blob = new Blob([Uint8Array.from(binary, character => character.charCodeAt(0))], { type: 'video/mp4' });
      } else {
        const response = await fetch(mediaUrl, { credentials: 'omit', cache: 'no-store' });
        if (!response.ok) return false;
        blob = await response.blob();
      }
      if (disposed || !doc.nodes.includes(node) || !blob.size || blob.size > 32 * 1024 * 1024 || blob.type !== 'video/mp4') return false;
      stagedAssetId = newId();
      await saveAsset(db, stagedAssetId, blob);
      if (disposed || !doc.nodes.includes(node)) { await dropAsset(db, stagedAssetId); return false; }
      const objectUrl = URL.createObjectURL(blob);
      objectUrls.set(stagedAssetId, objectUrl);
      node.assetId = stagedAssetId;
      node.mediaUrl = null;
      node.fileName = node.fileName ?? 'Muse-video.mp4';
      await saveNow();
      stagedAssetId = null;
      return true;
    } catch {
      if (stagedAssetId) {
        const objectUrl = objectUrls.get(stagedAssetId);
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrls.delete(stagedAssetId);
        node.assetId = previousAssetId;
        node.mediaUrl = previousMediaUrl;
        if (db) { try { await dropAsset(db, stagedAssetId); } catch { /* Keep an unreferenced cache if cleanup fails. */ } }
      }
      return false;
    }
  }
  async function refreshTask(nodeId: string) {
    const node = doc.nodes.find(item => item.id === nodeId);
    if (!node?.taskId || disposed || refreshing.has(nodeId)) return;
    const taskId = node.taskId;
    refreshing.add(nodeId);
    try {
      const task = await bridge.creativeTask('video', taskId);
      if (disposed || !doc.nodes.includes(node) || node.taskId !== taskId) return;
      if (task.mode !== 'video' || task.id !== taskId || !validMediaUrl(task.mediaUrl)) {
        node.taskState = 'unknown';
        node.error = '查询返回的任务编号、类型或媒体地址不匹配；状态未确认';
        return;
      }
      node.taskState = task.status;
      node.mediaUrl = task.mediaUrl;
      node.error = task.status === 'failed' ? '生成失败；不会自动重新提交' : null;
      if (task.status === 'completed' && !(await cacheVideo(node))) {
        node.error = '结果已完成，但未能缓存到本机；请在本次会话内尽快保存。';
      }
    } catch {
      if (doc.nodes.includes(node)) {
        node.taskState = 'unknown';
        node.error = '本次查询未确认任务状态；可手动重试查询，不会重新提交生成。';
      }
    } finally {
      refreshing.delete(nodeId);
      if (!disposed && doc.nodes.includes(node)) { render(); scheduleSave(); }
    }
  }
  async function generate() {
    const text = prompt.value.trim();
    if (!ready || !storageReady || busy || disposed || !text || text.length > 4000) return;
    const source = doc.nodes.find(node => node.id === selectedId && node.kind === 'image' && node.assetId);
    if (doc.nodes.length >= 200 || (source && doc.links.length >= 1000)) {
      announce('画布容量已满，请先删除不需要的节点或连线');
      return;
    }
    const aspectRatio = ratio.value;
    let node: VideoCanvasNode | null = null;
    let submitted = false;
    busy = true;
    render();
    try {
      let referenceImage: string | undefined;
      if (source?.assetId) {
        const blob = await getAsset(await openDb(), source.assetId);
        if (!(blob instanceof Blob) || !blob.size || blob.size > 8 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) throw new Error('参考图片不可用，请重新选择');
        referenceImage = await fileData(new File([blob], source.fileName ?? 'reference.png', { type: blob.type }));
      }
      if (disposed) return;
      const center = canvasPoint(viewport.clientWidth / 2 + viewport.getBoundingClientRect().left, viewport.clientHeight / 2 + viewport.getBoundingClientRect().top);
      node = makeNode('video', source ? source.x + NODE_W + 70 : center.x - NODE_W / 2, source ? source.y : center.y - 70);
      node.text = text;
      node.taskState = 'unknown';
      node.error = '提交结果尚未确认；不会自动重发任务';
      doc.nodes.push(node);
      if (source && doc.nodes.includes(source)) doc.links.push({ from: source.id, to: node.id });
      selectedId = node.id;
      await saveNow();
      if (disposed) { node.error = '页面已关闭，任务未提交'; await saveNow(); return; }
      submitted = true;
      const task = await bridge.generateVideo(text, aspectRatio, referenceImage);
      if (task.mode !== 'video' || !isUuid(task.id) || !validMediaUrl(task.mediaUrl)) throw new Error('生成服务返回了无效任务信息；请勿重复提交');
      node.taskId = task.id;
      node.taskState = task.status;
      node.mediaUrl = task.mediaUrl;
      node.error = task.status === 'failed' ? '生成失败；不会自动重新提交' : null;
      await saveNow();
      if (!disposed) {
        prompt.value = '';
        if (task.status === 'completed' && !(await cacheVideo(node))) node.error = '结果已完成，但未能缓存到本机；请在本次会话内尽快保存。';
        scheduleSave();
        if (task.status === 'queued' || task.status === 'processing') void poll();
      }
    } catch (error) {
      if (node) {
        node.taskState = submitted ? 'unknown' : 'failed';
        node.error = submitted ? '提交结果未知；不会自动重新提交，请先检查该账号任务状态' : '未提交生成任务；请确认本机存储和参考图片后再试';
        try { await saveNow(); } catch { if (!disposed) saveStatus.textContent = '任务记录保存失败；请勿重复提交'; }
      }
      if (!disposed) announce(error instanceof Error ? error.message.slice(0, 2000) : '提交结果未知；不会自动重发任务');
    } finally { busy = false; if (!disposed) render(); }
  }
  async function poll() {
    if (disposed || polling) return;
    polling = true;
    window.clearTimeout(pollTimer);
    try {
      const pending = doc.nodes.filter(node => node.taskId && (node.taskState === 'queued' || node.taskState === 'processing'));
      for (const node of pending) { if (disposed) break; await refreshTask(node.id); }
    } finally {
      polling = false;
      if (!disposed && doc.nodes.some(node => node.taskState === 'queued' || node.taskState === 'processing')) {
        pollTimer = window.setTimeout(() => { void poll(); }, 2500);
      }
    }
  }
  function nudge(dx: number, dy: number) {
    if (!storageReady || busy || disposed) return;
    const node = doc.nodes.find(item => item.id === selectedId);
    if (!node) return;
    node.x = coordinate(node.x + dx); node.y = coordinate(node.y + dy); render(); scheduleSave();
  }
  function pointerDown(event: PointerEvent) {
    if (!storageReady || busy || disposed) return;
    const target = event.target as Element;
    const handle = target.closest<HTMLElement>('[data-node-handle]');
    if (handle && event.button === 0) {
      const node = doc.nodes.find(item => item.id === handle.dataset.nodeHandle);
      if (!node) return;
      selectedId = node.id; pointer = { id: event.pointerId, mode: 'drag', startX: event.clientX, startY: event.clientY, originX: node.x, originY: node.y, nodeId: node.id };
      document.addEventListener('pointermove', pointerMove); document.addEventListener('pointerup', pointerEnd, { once: true }); document.addEventListener('pointercancel', pointerEnd, { once: true }); event.preventDefault(); render(); return;
    }
    if (!target.closest('.canvas-node') && event.button === 0) {
      selectedId = null; pointer = { id: event.pointerId, mode: 'pan', startX: event.clientX, startY: event.clientY, originX: doc.viewport.x, originY: doc.viewport.y };
      document.addEventListener('pointermove', pointerMove); document.addEventListener('pointerup', pointerEnd, { once: true }); document.addEventListener('pointercancel', pointerEnd, { once: true }); render();
    }
  }
  function pointerMove(event: PointerEvent) {
    if (!storageReady || busy || disposed || !pointer || pointer.id !== event.pointerId) return;
    if (pointer.mode === 'pan') { doc.viewport.x = coordinate(pointer.originX + event.clientX - pointer.startX); doc.viewport.y = coordinate(pointer.originY + event.clientY - pointer.startY); }
    else { const node = doc.nodes.find(item => item.id === pointer!.nodeId); if (node) { node.x = coordinate(pointer.originX + (event.clientX - pointer.startX) / doc.viewport.scale); node.y = coordinate(pointer.originY + (event.clientY - pointer.startY) / doc.viewport.scale); } }
    render();
  }
  function pointerEnd(event: PointerEvent) {
    document.removeEventListener('pointermove', pointerMove); document.removeEventListener('pointerup', pointerEnd); document.removeEventListener('pointercancel', pointerEnd);
    if (pointer?.id === event.pointerId) { pointer = null; scheduleSave(); }
  }
  function wheel(event: WheelEvent) {
    if (disposed || !storageReady || busy) return;
    if (event.ctrlKey || event.metaKey) { event.preventDefault(); doc.viewport.scale = Math.min(2, Math.max(.35, doc.viewport.scale * (event.deltaY < 0 ? 1.08 : .92))); }
    else { doc.viewport.x = coordinate(doc.viewport.x - event.deltaX); doc.viewport.y = coordinate(doc.viewport.y - event.deltaY); }
    render(); scheduleSave();
  }
  element.addEventListener('click', event => {
    if (disposed || !storageReady || busy) return;
    const target = event.target as Element;
    const button = target.closest<HTMLButtonElement>('[data-canvas]');
    if (button) {
      const action = button.dataset.canvas;
      if (action === 'text') addNode('text');
      else if (action === 'image') void pickImage();
      else if (action === 'link') {
        if (!selectedId) announce('先选择一个节点作为连线起点');
        else if (linkStart === selectedId) { linkStart = null; announce('已取消连线'); }
        else { linkStart = selectedId; announce('已选起点；再选择一个不同节点作为目标'); }
      } else if (action === 'unlink' && selectedId) {
        const before = doc.links.length;
        doc.links = doc.links.filter(link => link.from !== selectedId && link.to !== selectedId);
        if (doc.links.length !== before) { render(); scheduleSave(); announce('已删除选中节点的连线'); }
      } else if (action === 'zoom-in') { doc.viewport.scale = Math.min(2, doc.viewport.scale * 1.12); render(); scheduleSave(); }
      else if (action === 'zoom-out') { doc.viewport.scale = Math.max(.35, doc.viewport.scale / 1.12); render(); scheduleSave(); }
      else if (action === 'fit') { doc.viewport = { x: 0, y: 0, scale: 1 }; render(); scheduleSave(); }
      else if (action === 'delete' && selectedId) void removeNode(selectedId);
      else if (action === 'nudge-left') nudge(-15, 0);
      else if (action === 'nudge-right') nudge(15, 0);
      else if (action === 'nudge-up') nudge(0, -15);
      else if (action === 'nudge-down') nudge(0, 15);
      else if (action === 'generate') void generate();
    }
    const query = target.closest<HTMLButtonElement>('[data-query-video]');
    if (query?.dataset.queryVideo) { void refreshTask(query.dataset.queryVideo); return; }
    const replace = target.closest<HTMLButtonElement>('[data-replace-image]');
    if (replace) { void pickImage(replace.dataset.replaceImage); return; }
    const save = target.closest<HTMLButtonElement>('[data-save-video]');
    if (save) {
      const node = doc.nodes.find(item => item.id === save.dataset.saveVideo);
      if (!node?.taskId) return;
      void (async () => {
        try {
          let name: string;
          if (node.assetId) {
            const blob = await getAsset(await openDb(), node.assetId);
            if (!blob || blob.size > 32 * 1024 * 1024 || blob.type !== 'video/mp4') throw new Error('本机视频缓存不可用');
            name = await bridge.saveVideoBlob(await fileData(new File([blob], node.fileName ?? 'Muse-video.mp4', { type: blob.type })));
          } else {
            name = await bridge.saveCreativeResult('video', node.taskId!);
          }
          node.error = `已保存：${name}`;
        } catch { node.error = '保存失败；本机画布中的缓存保持不变'; }
        render(); scheduleSave();
      })();
      return;
    }
    const card = target.closest<HTMLElement>('[data-node-id]');
    if (!card || target instanceof HTMLTextAreaElement || target.closest('button')) return;
    const targetId = card.dataset.nodeId;
    if (!targetId) return;
    if (linkStart) {
      if (targetId === linkStart) { announce('连线起点和目标不能是同一节点'); return; }
      const exists = doc.links.some(link => link.from === linkStart && link.to === targetId);
      if (!exists && doc.links.length >= 1000) { announce('画布最多保存 1000 条连线'); return; }
      if (!exists) doc.links.push({ from: linkStart, to: targetId });
      linkStart = null; selectedId = targetId; render(); scheduleSave(); announce('已创建节点连线');
      return;
    }
    selectedId = targetId; render();
  });
  element.addEventListener('dblclick', event => {
    if (disposed || !storageReady || busy) return;
    const card = (event.target as Element).closest<HTMLElement>('[data-node-id]');
    if (!card) return;
    const node = doc.nodes.find(item => item.id === card.dataset.nodeId);
    if (node?.kind === 'image') void pickImage(node.id);
    else if (node?.kind === 'text') {
      const text = window.prompt('编辑文字节点', node.text);
      if (text !== null) { node.text = text.slice(0, 4000); render(); scheduleSave(); }
    }
  });
  element.addEventListener('input', event => {
    const target = event.target as HTMLTextAreaElement;
    if (disposed || !storageReady || busy) return;
    if (target.matches('[data-edit-node]')) { const node = doc.nodes.find(item => item.id === target.dataset.editNode); if (node) { node.text = target.value.slice(0, 4000); scheduleSave(); } }
    if (target === prompt) render();
  });
  viewport.addEventListener('pointerdown', pointerDown);
  viewport.addEventListener('wheel', wheel, { passive: false });
  function moveCanvasHandle(event: KeyboardEvent) {
    if (disposed || busy) return;
    const handle = (event.target as Element).closest<HTMLButtonElement>('[data-node-handle]');
    if (!handle) return;
    const movement: Record<string, [number, number]> = { ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, -15], ArrowDown: [0, 15] };
    const delta = movement[event.key];
    if (!delta) return;
    event.preventDefault();
    selectedId = handle.dataset.nodeHandle ?? null;
    nudge(delta[0], delta[1]);
    [...element.querySelectorAll<HTMLButtonElement>('[data-node-handle]')].find(item => item.dataset.nodeHandle === selectedId)?.focus();
  }
  viewport.addEventListener('keydown', moveCanvasHandle);
  element.querySelector<HTMLButtonElement>('[data-canvas="text"]')?.setAttribute('aria-label','添加文字节点');
  void openDb().then(async db => {
    const stored = await readDoc(db);
    if (stored && !isValidVideoCanvasDocument(stored)) {
      if (!disposed) { saveStatus.textContent = '画布数据格式无效；原记录未覆盖。'; render(); }
      return;
    }
    doc = stored ?? fresh();
    await restoreAssets();
    if (disposed) return;
    storageReady = true;
    saveStatus.textContent = '已载入本机画布';
    render();
    scheduleSave();
    if (doc.nodes.some(node => node.taskState === 'queued' || node.taskState === 'processing')) void poll();
  }).catch(() => {
    if (!disposed) { saveStatus.textContent = '本机画布存储不可用；未覆盖原记录'; render(); }
  });
  return {
    element,
    show(isReady: boolean) {
      const changed = ready !== isReady;
      ready = isReady;
      const mounted = !element.isConnected;
      if (mounted) host.replaceChildren(element);
      if (mounted || changed) render();
    },
    dispose() {
      if (disposed) return;
      window.clearTimeout(savingTimer);
      disposed = true;
      if (storageReady) void saveNow().catch(() => undefined);
      window.clearTimeout(pollTimer);
      document.removeEventListener('pointermove', pointerMove);
      document.removeEventListener('pointerup', pointerEnd);
      document.removeEventListener('pointercancel', pointerEnd);
      viewport.removeEventListener('keydown', moveCanvasHandle);
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      objectUrls.clear();
    },
  };
}
