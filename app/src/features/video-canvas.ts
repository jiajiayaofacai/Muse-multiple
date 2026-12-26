import type {
  CreativeAccountStrategy,
  CreativeGenerateOptions,
  CreativeMode,
  CreativeReferenceInput,
  CreativeVideoMode,
} from '../../contracts/creative';
import type { VideoCanvasDocument, VideoCanvasNode } from '../../contracts/feature-expansion';
import type { NativeBridge } from '../bridge/native';
import { escapeHtml as esc, icon } from '../ui/markup';
import { saveMediaToLibrary } from './creative-library';
import './video-canvas.css';

type AssetDb = IDBDatabase;
const DB_NAME = 'muse-multiple-video-canvas';
const STORE = 'documents';
const ASSETS = 'assets';
const DOC_KEY = 'main';
const INDEX_KEY = 'canvas-index';
const CANVAS_PREFIX = 'canvas:';
const NODE_W = 252;
const MAX_HISTORY = 50;
const MAX_NODES = 200;
const MAX_LINKS = 1000;
const IMAGE_RATIOS = [['1024x1024', '1:1 (1024)'], ['1536x1024', '3:2 (1536)'], ['1024x1536', '2:3 (1536)'], ['16:9', '16:9'], ['9:16', '9:16'], ['4:3', '4:3'], ['3:4', '3:4'], ['21:9', '21:9']] as const;
const VIDEO_RATIOS = [['16:9', '横向 16:9'], ['1:1', '正方形 1:1'], ['9:16', '纵向 9:16'], ['21:9', '电影 21:9'], ['4:3', '经典 4:3'], ['3:4', '竖版 3:4']] as const;

interface CanvasIndexEntry {
  id: string;
  title: string;
  updatedAt: number;
}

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
function readDocByKey(db: IDBDatabase, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE).objectStore(STORE).get(key);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  });
}
function saveDocEntries(db: IDBDatabase, doc: VideoCanvasDocument, index: CanvasIndexEntry[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.put(doc, DOC_KEY);
    store.put(doc, `${CANVAS_PREFIX}${doc.id}`);
    store.put(index, INDEX_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
function removeCanvasKey(db: IDBDatabase, id: string, nextDoc: VideoCanvasDocument, index: CanvasIndexEntry[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    store.delete(`${CANVAS_PREFIX}${id}`);
    store.put(nextDoc, DOC_KEY);
    store.put(index, INDEX_KEY);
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
  if (/^data:(video\/mp4|image\/png|image\/jpeg|image\/webp);base64,[A-Za-z0-9+/]*={0,2}$/.test(value)) return true;
  const match = /^http:\/\/studio-media\.localhost\/([0-9a-f-]{36})$/i.exec(value);
  return !!match && isUuid(match[1]);
}

const fresh = (title = '创意画布'): VideoCanvasDocument => ({
  version: 2, id: newId(), title, updatedAt: Date.now(), nodes: [], links: [], viewport: { x: 0, y: 0, scale: 1 },
});

export function migrateCanvasDocument(doc: VideoCanvasDocument): VideoCanvasDocument {
  if (doc.version === 2) return doc;
  return {
    ...doc,
    version: 2,
    nodes: doc.nodes.map(node => ({
      ...node,
      mode: node.mode ?? (node.kind === 'image' ? 'image' : node.kind === 'video' ? 'video' : undefined),
    })),
  };
}

export function isValidVideoCanvasDocument(value: unknown): value is VideoCanvasDocument {
  if (!value || typeof value !== 'object') return false;
  const doc = value as Partial<VideoCanvasDocument>;
  if ((doc.version !== 1 && doc.version !== 2) || typeof doc.id !== 'string' || !isUuid(doc.id) || typeof doc.title !== 'string' || doc.title.length > 200
    || typeof doc.updatedAt !== 'number' || !Number.isFinite(doc.updatedAt) || !Array.isArray(doc.nodes) || doc.nodes.length > MAX_NODES
    || !Array.isArray(doc.links) || doc.links.length > MAX_LINKS || !doc.viewport) return false;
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
  return {
    id: newId(), kind, x: coordinate(x), y: coordinate(y),
    text: kind === 'text' ? '双击编辑创意说明' : '',
    assetId: null, fileName: null, taskId: null, taskState: 'idle', mediaUrl: null, error: null,
  };
}

export function collectUpstreamNodes(doc: VideoCanvasDocument, targetId: string | null): {
  textNodes: VideoCanvasNode[];
  mediaNodes: VideoCanvasNode[];
} {
  if (!targetId) return { textNodes: [], mediaNodes: [] };
  const target = doc.nodes.find(n => n.id === targetId);
  if (!target) return { textNodes: [], mediaNodes: [] };
  const upstreamIds = new Set(doc.links.filter(l => l.to === targetId).map(l => l.from));
  const textNodes: VideoCanvasNode[] = [];
  const mediaNodes: VideoCanvasNode[] = [];
  if (target.kind === 'image' && target.assetId) mediaNodes.push(target);
  if (target.kind === 'video' && target.assetId) mediaNodes.push(target);
  for (const node of doc.nodes) {
    if (!upstreamIds.has(node.id)) continue;
    if (node.kind === 'text' && node.text.trim()) textNodes.push(node);
    else if ((node.kind === 'image' || node.kind === 'video') && node.assetId && !mediaNodes.includes(node) && mediaNodes.length < 5) {
      mediaNodes.push(node);
    }
  }
  return { textNodes, mediaNodes };
}

function buildMinimapSvg(doc: VideoCanvasDocument, vpW: number, vpH: number): string {
  const mapW = 148;
  const mapH = 84;
  if (!doc.nodes.length) return `<svg class="canvas-minimap-svg" viewBox="0 0 ${mapW} ${mapH}" data-bounds="-200,-120,400,240"><rect x="4" y="4" width="${mapW - 8}" height="${mapH - 8}" rx="4" class="mini-bg"/></svg>`;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of doc.nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + (n.kind === 'text' ? 142 : 216));
  }
  const pad = 160;
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const spanX = Math.max(400, maxX - minX);
  const spanY = Math.max(240, maxY - minY);
  const sx = mapW / spanX;
  const sy = mapH / spanY;
  const rects = doc.nodes.map(n => {
    const h = n.kind === 'text' ? 142 : 216;
    return `<rect x="${((n.x - minX) * sx).toFixed(1)}" y="${((n.y - minY) * sy).toFixed(1)}" width="${Math.max(4, NODE_W * sx).toFixed(1)}" height="${Math.max(3, h * sy).toFixed(1)}" class="mini-node mini-${n.kind}" rx="1.5"/>`;
  }).join('');
  const vx = (-doc.viewport.x / doc.viewport.scale - minX) * sx;
  const vy = (-doc.viewport.y / doc.viewport.scale - minY) * sy;
  const vw = Math.max(6, ((vpW || 800) / doc.viewport.scale) * sx);
  const vh = Math.max(4, ((vpH || 500) / doc.viewport.scale) * sy);
  return `<svg class="canvas-minimap-svg" viewBox="0 0 ${mapW} ${mapH}" data-bounds="${minX.toFixed(0)},${minY.toFixed(0)},${spanX.toFixed(0)},${spanY.toFixed(0)}">${rects}<rect x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" class="mini-vp" rx="2"/></svg>`;
}

export function createVideoCanvas(host: HTMLElement, bridge: NativeBridge) {
  const element = document.createElement('section');
  element.className = 'video-canvas-page';
  element.innerHTML = `<header class="canvas-heading">
      <div><span class="eyebrow">CREATIVE STUDIO v2</span><h1>视频画布</h1><p>多画布管理、DAG 链路聚合、撤销重做与本机素材缓存。</p></div>
      <div class="canvas-doc-switcher"><select data-canvas-select aria-label="切换画布"></select><button type="button" data-canvas="new-canvas">新建</button><button type="button" data-canvas="rename-canvas">重命名</button><button type="button" data-canvas="delete-canvas">删除画布</button><span class="canvas-save-state" role="status" aria-live="polite">正在载入…</span></div>
    </header>
    <div class="canvas-toolbar">
      <button type="button" class="active" data-canvas="tool-select" title="选择工具 (V)">选择(V)</button>
      <button type="button" data-canvas="tool-hand" title="抓手平移 (H)">抓手(H)</button>
      <button type="button" data-canvas="text" aria-label="添加文字节点">${icon('text')}添加文字</button>
      <button type="button" data-canvas="image">${icon('image')}添加图片</button>
      <button type="button" data-canvas="link">连接节点</button>
      <button type="button" data-canvas="unlink">删除此节点连线</button>
      <button type="button" data-canvas="undo" title="撤销 (Ctrl+Z)">撤销</button>
      <button type="button" data-canvas="redo" title="重做 (Ctrl+Y)">重做</button>
      <button type="button" data-canvas="zoom-in">放大</button>
      <button type="button" data-canvas="zoom-out">缩小</button>
      <button type="button" data-canvas="fit">适应画布</button>
      <button type="button" class="canvas-nudge" data-canvas="nudge-left">←</button>
      <button type="button" class="canvas-nudge" data-canvas="nudge-up">↑</button>
      <button type="button" class="canvas-nudge" data-canvas="nudge-down">↓</button>
      <button type="button" class="canvas-nudge" data-canvas="nudge-right">→</button>
      <button type="button" class="canvas-delete" data-canvas="delete">删除选中</button>
      <span class="canvas-help">Shift 点击多选；双击文字原地编辑；Ctrl+滚轮缩放；V/H 切工具</span>
    </div>
    <div class="canvas-viewport" tabindex="0" aria-label="视频创意画布"><div class="canvas-grid"></div><div class="canvas-surface"></div><div class="canvas-minimap" role="img" aria-label="画布小地图"></div></div>
    <div class="canvas-generation">
      <label for="canvas-prompt">生成描述</label>
      <textarea id="canvas-prompt" maxlength="4000" rows="2" placeholder="描述你想生成的视频或图片…（选中上游节点可自动聚合文字与参考）"></textarea>
      <div class="canvas-gen-options">
        <label><span>模式</span><select id="canvas-mode"><option value="video">视频</option><option value="image">图片</option></select></label>
        <label for="canvas-ratio"><span>画面比例</span><select id="canvas-ratio">${VIDEO_RATIOS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
        <label class="canvas-video-only"><span>时长</span><select id="canvas-duration"><option value="4">4s</option><option value="6">6s</option><option value="8" selected>8s</option><option value="10">10s</option><option value="12">12s</option><option value="15">15s</option><option value="20">20s</option><option value="30">30s</option></select></label>
        <label class="canvas-video-only"><span>视频模式</span><select id="canvas-video-mode"><option value="standard">标准</option><option value="edit">编辑</option><option value="extend">续写</option></select></label>
        <label><span>策略</span><select id="canvas-strategy"><option value="videoReady">就绪优先</option><option value="highestQuota">最高额度</option><option value="random">随机分配</option></select></label>
      </div>
      <button type="button" class="primary" data-canvas="generate" disabled>生成视频</button>
    </div>
    <p class="canvas-live visually-hidden" aria-live="polite"></p><input class="canvas-file-input" type="file" accept="image/png,image/jpeg,image/webp" hidden>`;

  let doc = fresh();
  let canvasIndex: CanvasIndexEntry[] = [];
  let ready = false;
  let busy = false;
  let disposed = false;
  let storageReady = false;
  let linkStart: string | null = null;
  let tool: 'select' | 'hand' = 'select';
  let saveQueue: Promise<void> = Promise.resolve();
  let savingTimer = 0;
  let pollTimer = 0;
  let polling = false;
  const refreshing = new Set<string>();
  const selectedIds = new Set<string>();
  let selectedId: string | null = null;
  const undoStack: VideoCanvasDocument[] = [];
  const redoStack: VideoCanvasDocument[] = [];
  let pointer: {
    id: number;
    mode: 'drag' | 'pan';
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    origins?: Map<string, { x: number; y: number }>;
    moved?: boolean;
  } | null = null;
  const objectUrls = new Map<string, string>();
  const viewport = element.querySelector<HTMLElement>('.canvas-viewport')!;
  const grid = element.querySelector<HTMLElement>('.canvas-grid')!;
  const surface = element.querySelector<HTMLElement>('.canvas-surface')!;
  const prompt = element.querySelector<HTMLTextAreaElement>('#canvas-prompt')!;
  const modeSelect = element.querySelector<HTMLSelectElement>('#canvas-mode')!;
  const ratio = element.querySelector<HTMLSelectElement>('#canvas-ratio')!;
  const durationSelect = element.querySelector<HTMLSelectElement>('#canvas-duration')!;
  const videoModeSelect = element.querySelector<HTMLSelectElement>('#canvas-video-mode')!;
  const strategySelect = element.querySelector<HTMLSelectElement>('#canvas-strategy')!;
  const docSelect = element.querySelector<HTMLSelectElement>('[data-canvas-select]')!;
  const fileInput = element.querySelector<HTMLInputElement>('.canvas-file-input')!;
  const saveStatus = element.querySelector<HTMLElement>('.canvas-save-state')!;
  const live = element.querySelector<HTMLElement>('.canvas-live')!;
  durationSelect.value = '8';
  const announce = (text: string) => { live.textContent = text; };

  function syncSelection(primary: string | null, additive = false) {
    if (!primary) {
      selectedIds.clear();
      selectedId = null;
      return;
    }
    if (additive) {
      if (selectedIds.has(primary)) {
        selectedIds.delete(primary);
        selectedId = selectedIds.size ? [...selectedIds][selectedIds.size - 1] : null;
      } else {
        selectedIds.add(primary);
        selectedId = primary;
      }
      return;
    }
    selectedIds.clear();
    selectedIds.add(primary);
    selectedId = primary;
  }

  function pushHistory() {
    undoStack.push(structuredClone(doc));
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
  }

  function syncIndexEntry() {
    const entry: CanvasIndexEntry = { id: doc.id, title: doc.title, updatedAt: doc.updatedAt };
    const existingIdx = canvasIndex.findIndex(item => item.id === doc.id);
    if (existingIdx >= 0) canvasIndex[existingIdx] = entry;
    else canvasIndex.push(entry);
  }

  function size(node: VideoCanvasNode) { return node.kind === 'text' ? 142 : 216; }

  async function saveNow(): Promise<void> {
    if (!storageReady) throw new Error('本机画布存储未就绪');
    doc.updatedAt = Date.now();
    syncIndexEntry();
    const snapshot = structuredClone(doc);
    for (const node of snapshot.nodes) {
      if (node.kind === 'video' && node.mediaUrl) {
        node.mediaUrl = null;
        if (!node.assetId && node.taskState === 'completed') {
          node.taskState = 'unknown';
          node.error = '视频尚未缓存到本机；可手动查询此前任务，不会重新提交';
        }
      }
    }
    if (!isValidVideoCanvasDocument(snapshot)) throw new Error('画布内容超出本机存储约束');
    const indexCopy = structuredClone(canvasIndex);
    const write = saveQueue.catch(() => undefined).then(async () => saveDocEntries(await openDb(), snapshot, indexCopy));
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
      objectUrls.set(node.assetId, URL.createObjectURL(blob));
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

  function syncModeOptions() {
    const isImage = modeSelect.value === 'image';
    element.querySelectorAll<HTMLElement>('.canvas-video-only').forEach(el => { el.hidden = isImage; });
    const list = isImage ? IMAGE_RATIOS : VIDEO_RATIOS;
    const prev = ratio.value;
    ratio.innerHTML = list.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    ratio.value = list.some(([v]) => v === prev) ? prev : list[0][0];
  }

  function render() {
    const scale = doc.viewport.scale;
    viewport.classList.toggle('hand-tool', tool === 'hand');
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
      const active = selectedIds.has(node.id) ? ' selected' : '';
      const mediaSrc = node.assetId ? objectUrls.get(node.assetId) ?? node.mediaUrl : node.mediaUrl;
      const body = node.kind === 'text' ? `<textarea data-edit-node="${node.id}" maxlength="4000" ${busy ? 'disabled' : ''} aria-label="文字节点内容">${esc(node.text)}</textarea>`
        : node.kind === 'image' ? mediaSrc ? `<img src="${esc(mediaSrc)}" alt="${esc(node.fileName ?? '画布参考图')}"/>` : `<div class="canvas-node-empty">${esc(node.fileName ?? (node.taskState === 'processing' ? '生成中…' : node.error ?? '双击选择参考图'))}</div>`
        : mediaSrc ? `<video src="${esc(mediaSrc)}" controls preload="metadata" aria-label="画布生成结果"></video>` : `<div class="canvas-node-empty">${node.taskState === 'processing' ? '生成中…' : node.error ? esc(node.error) : '视频结果'}</div>`;
      const showFooter = node.kind === 'video' || (node.kind === 'image' && node.taskId);
      const footerActions = [
        node.taskId && node.taskState === 'unknown' ? `<button type="button" data-query-video="${node.id}" ${busy ? 'disabled' : ''}>重新查询</button>` : '',
        node.taskId && node.taskState === 'completed' ? `<button type="button" data-save-video="${node.id}" ${busy ? 'disabled' : ''}>保存</button>` : '',
        node.assetId && node.taskState === 'completed' ? `<button type="button" data-fav-node="${node.id}" ${busy ? 'disabled' : ''}>收藏</button>` : '',
      ].filter(Boolean).join('');
      const headingText = node.kind === 'text' ? '文字' : node.kind === 'image' ? '参考图片' : '生成视频';
      return `<article class="canvas-node canvas-node-${node.kind}${active}" data-node-id="${node.id}" style="left:${node.x}px;top:${node.y}px"><header><button class="canvas-node-handle" type="button" data-node-handle="${node.id}" ${busy ? 'disabled' : ''} aria-label="移动${headingText}节点，使用方向键移动">⠿</button><strong>${headingText}</strong>${node.kind === 'image' ? `<button type="button" data-replace-image="${node.id}" ${busy ? 'disabled' : ''} aria-label="更换参考图片">更换</button>` : ''}</header><div class="canvas-node-body">${body}</div>${showFooter ? `<footer><span>${esc(node.taskState)}${node.error ? ` · ${esc(node.error)}` : ''}</span><div class="canvas-node-foot-actions">${footerActions}</div></footer>` : ''}</article>`;
    }).join('')}`;

    // Multi-canvas switcher
    docSelect.innerHTML = (canvasIndex.length ? canvasIndex : [{ id: doc.id, title: doc.title, updatedAt: doc.updatedAt }])
      .map(item => `<option value="${esc(item.id)}" ${item.id === doc.id ? 'selected' : ''}>${esc(item.title)}</option>`).join('');
    docSelect.disabled = !storageReady || busy;

    element.querySelectorAll<HTMLButtonElement>('.canvas-toolbar button').forEach(button => { button.disabled = !storageReady || busy; });
    element.querySelector<HTMLButtonElement>('[data-canvas="tool-select"]')!.classList.toggle('active', tool === 'select');
    element.querySelector<HTMLButtonElement>('[data-canvas="tool-hand"]')!.classList.toggle('active', tool === 'hand');
    element.querySelector<HTMLButtonElement>('[data-canvas="undo"]')!.disabled = !storageReady || busy || !undoStack.length;
    element.querySelector<HTMLButtonElement>('[data-canvas="redo"]')!.disabled = !storageReady || busy || !redoStack.length;
    element.querySelector<HTMLButtonElement>('[data-canvas="delete-canvas"]')!.disabled = !storageReady || busy || canvasIndex.length <= 1;
    element.querySelectorAll<HTMLButtonElement>('.canvas-nudge').forEach(button => { button.disabled = !storageReady || busy || !selectedIds.size; });

    const upstream = collectUpstreamNodes(doc, selectedId);
    const primarySource = doc.nodes.find(node => node.id === selectedId && node.kind === 'image' && node.assetId);
    const genMode = modeSelect.value === 'image' ? 'image' : 'video';
    const generate = element.querySelector<HTMLButtonElement>('[data-canvas="generate"]')!;
    generate.disabled = !ready || !storageReady || busy || !prompt.value.trim();
    const modeWord = genMode === 'image' ? '图片' : '视频';
    if (primarySource && upstream.mediaNodes.length === 1 && !upstream.textNodes.length) {
      generate.textContent = `用“${primarySource.fileName ?? '参考图'}”生成${modeWord}`;
    } else if (upstream.textNodes.length || upstream.mediaNodes.length) {
      generate.textContent = `结合 ${upstream.textNodes.length} 文/${upstream.mediaNodes.length} 素材生成${modeWord}`;
    } else {
      generate.textContent = `生成${modeWord}`;
    }

    const mini = element.querySelector<HTMLElement>('.canvas-minimap')!;
    mini.innerHTML = `${buildMinimapSvg(doc, viewport.clientWidth, viewport.clientHeight)}<span>${doc.nodes.length} 个节点 · ${Math.round(scale * 100)}%</span>`;
  }

  function addNode(kind: VideoCanvasNode['kind']): VideoCanvasNode | null {
    if (!storageReady || busy || disposed) return null;
    if (doc.nodes.length >= MAX_NODES) { announce(`画布最多保存 ${MAX_NODES} 个节点`); return null; }
    pushHistory();
    const rect = viewport.getBoundingClientRect();
    const center = canvasPoint(viewport.clientWidth / 2 + rect.left, viewport.clientHeight / 2 + rect.top);
    const node = makeNode(kind, center.x - NODE_W / 2, center.y - 70);
    doc.nodes.push(node);
    syncSelection(node.id);
    render();
    scheduleSave();
    announce('已添加节点');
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
      if (created && doc.nodes.length >= MAX_NODES) { announce(`画布最多保存 ${MAX_NODES} 个节点`); return; }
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
        if (disposed || (!created && !doc.nodes.includes(node)) || (created && doc.nodes.length >= MAX_NODES)) {
          await dropAsset(db, assetId);
          return;
        }
        pushHistory();
        if (created) { doc.nodes.push(node); syncSelection(node.id); }
        node.assetId = assetId;
        node.fileName = file.name.replace(/^.*[\\/]/, '').slice(0, 255);
        node.error = null;
        await saveNow();
        committed = true;
        if (!disposed) objectUrls.set(assetId, URL.createObjectURL(file));
        syncSelection(node.id);
        if (previous.assetId) {
          const oldUrl = objectUrls.get(previous.assetId);
          if (oldUrl) URL.revokeObjectURL(oldUrl);
          objectUrls.delete(previous.assetId);
          try { await dropAsset(db, previous.assetId); } catch { /* noop */ }
        }
        if (!disposed) announce('参考图片已添加');
      } catch {
        if (!committed) {
          Object.assign(node, previous);
          if (created) {
            doc.nodes = doc.nodes.filter(item => item !== node);
            doc.links = doc.links.filter(link => link.from !== node.id && link.to !== node.id);
            syncSelection(previousSelectedId);
          }
          try { await dropAsset(await openDb(), assetId); } catch { /* noop */ }
          if (!disposed) scheduleSave();
        }
        if (!disposed) announce('无法保存参考图片；原有素材保持不变');
      } finally { busy = false; if (!disposed) render(); }
    };
    fileInput.click();
  }

  async function removeSelectedNodes() {
    if (!storageReady || busy || disposed || !selectedIds.size) return;
    const targets = doc.nodes.filter(item => selectedIds.has(item.id) && !refreshing.has(item.id));
    if (!targets.length) return;
    const targetIdSet = new Set(targets.map(item => item.id));
    const previousNodes = doc.nodes;
    const previousLinks = doc.links;
    pushHistory();
    busy = true;
    doc.nodes = doc.nodes.filter(item => !targetIdSet.has(item.id));
    doc.links = doc.links.filter(link => !targetIdSet.has(link.from) && !targetIdSet.has(link.to));
    render();
    try {
      await saveNow();
      for (const id of targetIdSet) {
        selectedIds.delete(id);
        if (selectedId === id) selectedId = null;
        if (linkStart === id) linkStart = null;
      }
      for (const node of targets) {
        if (node.assetId) {
          const url = objectUrls.get(node.assetId);
          if (url) URL.revokeObjectURL(url);
          objectUrls.delete(node.assetId);
          try { await dropAsset(await openDb(), node.assetId); } catch { /* noop */ }
        }
      }
      if (!disposed) announce(targets.length > 1 ? `已删除 ${targets.length} 个节点` : '已删除节点');
    } catch {
      doc.nodes = previousNodes;
      doc.links = previousLinks;
      if (!disposed) announce('无法保存删除操作；节点和素材保持不变');
    } finally { busy = false; if (!disposed) render(); }
  }

  async function cacheMedia(node: VideoCanvasNode): Promise<boolean> {
    let db: IDBDatabase | null = null;
    let stagedAssetId: string | null = null;
    const previousAssetId = node.assetId;
    const previousMediaUrl = node.mediaUrl;
    const expectedMime = node.kind === 'image' ? ['image/png', 'image/jpeg', 'image/webp'] : ['video/mp4'];
    const maxBytes = node.kind === 'image' ? 8 * 1024 * 1024 : 32 * 1024 * 1024;
    try {
      if (disposed || !doc.nodes.includes(node)) return false;
      db = await openDb();
      if (node.assetId) {
        const existing = await getAsset(db, node.assetId);
        if (existing instanceof Blob && existing.size > 0 && existing.size <= maxBytes && expectedMime.includes(existing.type)) {
          node.mediaUrl = null;
          if (!objectUrls.has(node.assetId)) objectUrls.set(node.assetId, URL.createObjectURL(existing));
          return true;
        }
        node.assetId = null;
      }
      const mediaUrl = node.mediaUrl;
      if (!mediaUrl || !validMediaUrl(mediaUrl)) return false;
      let blob: Blob;
      const dataMatch = /^data:(video\/mp4|image\/png|image\/jpeg|image\/webp);base64,([A-Za-z0-9+/]*={0,2})$/.exec(mediaUrl);
      if (dataMatch) {
        const encoded = dataMatch[2];
        if (encoded.length > 44_739_244) return false;
        const binary = atob(encoded);
        blob = new Blob([Uint8Array.from(binary, character => character.charCodeAt(0))], { type: dataMatch[1] });
      } else {
        const response = await fetch(mediaUrl, { credentials: 'omit', cache: 'no-store' });
        if (!response.ok) return false;
        blob = await response.blob();
      }
      if (disposed || !doc.nodes.includes(node) || !blob.size || blob.size > maxBytes || !expectedMime.includes(blob.type)) return false;
      stagedAssetId = newId();
      await saveAsset(db, stagedAssetId, blob);
      if (disposed || !doc.nodes.includes(node)) { await dropAsset(db, stagedAssetId); return false; }
      objectUrls.set(stagedAssetId, URL.createObjectURL(blob));
      node.assetId = stagedAssetId;
      node.mediaUrl = null;
      node.fileName = node.fileName ?? (node.kind === 'image' ? 'Muse-image.png' : 'Muse-video.mp4');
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
        if (db) { try { await dropAsset(db, stagedAssetId); } catch { /* noop */ } }
      }
      return false;
    }
  }

  async function refreshTask(nodeId: string, allowRecoveryPrompt = false) {
    const node = doc.nodes.find(item => item.id === nodeId);
    if (!node?.taskId || disposed || refreshing.has(nodeId)) return;
    const taskId = node.taskId;
    const mode: CreativeMode = node.kind === 'image' ? 'image' : 'video';
    refreshing.add(nodeId);
    try {
      let task;
      try {
        task = await bridge.creativeTask(mode, taskId);
      } catch (err) {
        const isUnknown = allowRecoveryPrompt && !!err && typeof err === 'object' && 'code' in err && err.code === 'creative_task_unknown';
        if (!isUnknown || typeof bridge.recoverCreativeTask !== 'function') throw err;
        if (!window.confirm(`原生运行时未找到任务 ${taskId}；是否尝试只读恢复原线程？不会重新提交生成。`)) throw err;
        task = await bridge.recoverCreativeTask(mode, taskId);
      }
      if (disposed || !doc.nodes.includes(node) || node.taskId !== taskId) return;
      if (task.mode !== mode || task.id !== taskId || !validMediaUrl(task.mediaUrl)) {
        node.taskState = 'unknown';
        node.error = '查询返回的任务编号、类型或媒体地址不匹配；状态未确认';
        return;
      }
      node.taskState = task.status;
      node.mediaUrl = task.mediaUrl;
      node.error = task.status === 'failed' ? '生成失败；不会自动重新提交' : null;
      if (task.status === 'completed' && !(await cacheMedia(node))) {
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
    const rawText = prompt.value.trim();
    if (!ready || !storageReady || busy || disposed || !rawText || rawText.length > 4000) return;
    const mode: CreativeMode = modeSelect.value === 'image' ? 'image' : 'video';
    const upstream = collectUpstreamNodes(doc, selectedId);
    const contextLines = upstream.textNodes.map(n => n.text.trim()).filter(Boolean);
    const finalPrompt = (contextLines.length ? `${contextLines.join('\n')}\n${rawText}` : rawText).slice(0, 4000);
    const linksToAdd = new Set<string>();
    for (const n of [...upstream.textNodes, ...upstream.mediaNodes]) linksToAdd.add(n.id);
    if (doc.nodes.length >= MAX_NODES || doc.links.length + linksToAdd.size > MAX_LINKS) {
      announce('画布容量已满，请先删除不需要的节点或连线');
      return;
    }
    const aspectRatio = ratio.value;
    const duration = mode === 'video' ? Number(durationSelect.value) : undefined;
    const videoMode = mode === 'video' ? (videoModeSelect.value as CreativeVideoMode) : undefined;
    const strategy = strategySelect.value as CreativeAccountStrategy;
    let node: VideoCanvasNode | null = null;
    let submitted = false;
    busy = true;
    render();
    try {
      const db = await openDb();
      let primaryRef: string | undefined;
      const refs: CreativeReferenceInput[] = [];
      for (const mediaNode of upstream.mediaNodes) {
        if (!mediaNode.assetId) continue;
        const blob = await getAsset(db, mediaNode.assetId);
        const validImage = mediaNode.kind === 'image' && blob instanceof Blob && blob.size > 0 && blob.size <= 8 * 1024 * 1024 && ['image/png', 'image/jpeg', 'image/webp'].includes(blob.type);
        const validVideo = mediaNode.kind === 'video' && blob instanceof Blob && blob.size > 0 && blob.size <= 24 * 1024 * 1024 && ['video/mp4', 'video/webm'].includes(blob.type);
        if (!validImage && !validVideo) throw new Error('参考图片不可用，请重新选择');
        const dataUrl = await fileData(new File([blob!], mediaNode.fileName ?? (mediaNode.kind === 'image' ? 'reference.png' : 'reference.mp4'), { type: blob!.type }));
        if (!primaryRef && mediaNode.kind === 'image') primaryRef = dataUrl;
        refs.push({ kind: mediaNode.kind === 'video' ? 'video' : 'image', dataUrl, fileName: mediaNode.fileName ?? undefined });
      }
      if (disposed) return;
      const rect = viewport.getBoundingClientRect();
      const center = canvasPoint(viewport.clientWidth / 2 + rect.left, viewport.clientHeight / 2 + rect.top);
      const anchor = doc.nodes.find(n => n.id === selectedId);
      pushHistory();
      node = makeNode(mode, anchor ? anchor.x + NODE_W + 70 : center.x - NODE_W / 2, anchor ? anchor.y : center.y - 70);
      node.text = finalPrompt;
      node.mode = mode;
      node.aspectRatio = aspectRatio;
      node.duration = duration;
      node.videoMode = videoMode;
      node.accountStrategy = strategy;
      node.taskState = 'unknown';
      node.error = '提交结果尚未确认；不会自动重发任务';
      doc.nodes.push(node);
      for (const fromId of linksToAdd) {
        if (fromId !== node.id) doc.links.push({ from: fromId, to: node.id });
      }
      syncSelection(node.id);
      await saveNow();
      if (disposed) { node.error = '页面已关闭，任务未提交'; await saveNow(); return; }
      submitted = true;
      const hasExtended = mode === 'video' && (duration !== 8 || videoMode !== 'standard' || strategy !== 'videoReady' || refs.length > 1 || refs.some(r => r.kind === 'video'));
      const options: Partial<CreativeGenerateOptions> = {
        duration,
        videoMode,
        strategy,
        references: refs.length > 1 || refs.some(r => r.kind === 'video') ? refs : undefined,
      };
      const task = mode === 'image'
        ? (refs.length > 1 || strategy !== 'videoReady'
          ? await bridge.generateImage(finalPrompt, aspectRatio, primaryRef, options)
          : await bridge.generateImage(finalPrompt, aspectRatio, primaryRef))
        : hasExtended
          ? await bridge.generateVideo(finalPrompt, aspectRatio, primaryRef, options)
          : await bridge.generateVideo(finalPrompt, aspectRatio, primaryRef);
      if (task.mode !== mode || !isUuid(task.id) || !validMediaUrl(task.mediaUrl)) throw new Error('生成服务返回了无效任务信息；请勿重复提交');
      node.taskId = task.id;
      node.taskState = task.status;
      node.mediaUrl = task.mediaUrl;
      node.accountId = task.accountId ?? null;
      node.error = task.status === 'failed' ? '生成失败；不会自动重新提交' : null;
      await saveNow();
      if (!disposed) {
        prompt.value = '';
        if (task.status === 'completed' && !(await cacheMedia(node))) node.error = '结果已完成，但未能缓存到本机；请在本次会话内尽快保存。';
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

  function applyUndoRedo(from: VideoCanvasDocument[], to: VideoCanvasDocument[], label: string) {
    if (!storageReady || busy || disposed || !from.length) return;
    to.push(structuredClone(doc));
    if (to.length > MAX_HISTORY) to.shift();
    doc = from.pop()!;
    selectedIds.clear();
    selectedId = null;
    void restoreAssets().then(() => { if (!disposed) { render(); scheduleSave(); announce(label); } });
  }

  function nudge(dx: number, dy: number) {
    if (!storageReady || busy || disposed || !selectedIds.size) return;
    let moved = false;
    for (const node of doc.nodes) {
      if (selectedIds.has(node.id)) {
        node.x = coordinate(node.x + dx);
        node.y = coordinate(node.y + dy);
        moved = true;
      }
    }
    if (moved) { render(); scheduleSave(); }
  }

  async function switchCanvas(targetId: string) {
    if (!storageReady || busy || disposed || targetId === doc.id) return;
    busy = true;
    try {
      await saveNow();
      const db = await openDb();
      const stored = await readDocByKey(db, `${CANVAS_PREFIX}${targetId}`);
      if (!stored || !isValidVideoCanvasDocument(stored)) { announce('目标画布记录无效'); return; }
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      objectUrls.clear();
      doc = migrateCanvasDocument(stored);
      syncSelection(null);
      undoStack.length = 0;
      redoStack.length = 0;
      await restoreAssets();
      await saveNow();
      announce(`已切换到画布：${doc.title}`);
    } finally { busy = false; if (!disposed) render(); }
  }

  async function createNewCanvas() {
    if (!storageReady || busy || disposed) return;
    const title = window.prompt('输入新画布名称：', `创意画布 ${canvasIndex.length + 1}`)?.trim();
    if (!title) return;
    busy = true;
    try {
      await saveNow();
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      objectUrls.clear();
      doc = fresh(title.slice(0, 80));
      syncSelection(null);
      undoStack.length = 0;
      redoStack.length = 0;
      await saveNow();
      announce(`已创建画布：${doc.title}`);
    } finally { busy = false; if (!disposed) render(); }
  }

  async function deleteCurrentCanvas() {
    if (!storageReady || busy || disposed || canvasIndex.length <= 1) return;
    if (!window.confirm(`确认删除画布「${doc.title}」？此操作不会影响其他画布。`)) return;
    const oldId = doc.id;
    const remaining = canvasIndex.filter(item => item.id !== oldId);
    busy = true;
    try {
      const db = await openDb();
      const nextStored = await readDocByKey(db, `${CANVAS_PREFIX}${remaining[0].id}`);
      const nextDoc = nextStored && isValidVideoCanvasDocument(nextStored) ? migrateCanvasDocument(nextStored) : fresh(remaining[0].title);
      canvasIndex = remaining;
      await removeCanvasKey(db, oldId, nextDoc, canvasIndex);
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      objectUrls.clear();
      doc = nextDoc;
      syncSelection(null);
      undoStack.length = 0;
      redoStack.length = 0;
      await restoreAssets();
      announce(`已删除画布，已切到：${doc.title}`);
    } finally { busy = false; if (!disposed) render(); }
  }

  function pointerDown(event: PointerEvent) {
    if (!storageReady || busy || disposed) return;
    const target = event.target as Element;
    if (target.closest('.canvas-minimap')) return;
    const handle = target.closest<HTMLElement>('[data-node-handle]');
    if (handle && event.button === 0 && tool === 'select') {
      const node = doc.nodes.find(item => item.id === handle.dataset.nodeHandle);
      if (!node) return;
      if (!selectedIds.has(node.id) || event.shiftKey) syncSelection(node.id, event.shiftKey);
      const origins = new Map<string, { x: number; y: number }>();
      for (const item of doc.nodes) {
        if (selectedIds.has(item.id)) origins.set(item.id, { x: item.x, y: item.y });
      }
      pointer = { id: event.pointerId, mode: 'drag', startX: event.clientX, startY: event.clientY, originX: node.x, originY: node.y, origins, moved: false };
      document.addEventListener('pointermove', pointerMove);
      document.addEventListener('pointerup', pointerEnd, { once: true });
      document.addEventListener('pointercancel', pointerEnd, { once: true });
      event.preventDefault();
      render();
      return;
    }
    if ((tool === 'hand' || !target.closest('.canvas-node')) && event.button === 0) {
      if (tool === 'select') syncSelection(null);
      pointer = { id: event.pointerId, mode: 'pan', startX: event.clientX, startY: event.clientY, originX: doc.viewport.x, originY: doc.viewport.y };
      document.addEventListener('pointermove', pointerMove);
      document.addEventListener('pointerup', pointerEnd, { once: true });
      document.addEventListener('pointercancel', pointerEnd, { once: true });
      render();
    }
  }

  function pointerMove(event: PointerEvent) {
    if (!storageReady || busy || disposed || !pointer || pointer.id !== event.pointerId) return;
    if (pointer.mode === 'pan') {
      doc.viewport.x = coordinate(pointer.originX + event.clientX - pointer.startX);
      doc.viewport.y = coordinate(pointer.originY + event.clientY - pointer.startY);
    } else if (pointer.origins) {
      if (!pointer.moved) { pushHistory(); pointer.moved = true; }
      const dx = (event.clientX - pointer.startX) / doc.viewport.scale;
      const dy = (event.clientY - pointer.startY) / doc.viewport.scale;
      for (const node of doc.nodes) {
        const origin = pointer.origins.get(node.id);
        if (origin) { node.x = coordinate(origin.x + dx); node.y = coordinate(origin.y + dy); }
      }
    }
    render();
  }

  function pointerEnd(event: PointerEvent) {
    document.removeEventListener('pointermove', pointerMove);
    document.removeEventListener('pointerup', pointerEnd);
    document.removeEventListener('pointercancel', pointerEnd);
    if (pointer?.id === event.pointerId) { pointer = null; scheduleSave(); }
  }

  function wheel(event: WheelEvent) {
    if (disposed || !storageReady || busy) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const cx = (Number.isFinite(event.clientX) ? event.clientX : 0) - (Number.isFinite(rect.left) ? rect.left : 0);
      const cy = (Number.isFinite(event.clientY) ? event.clientY : 0) - (Number.isFinite(rect.top) ? rect.top : 0);
      const prevScale = doc.viewport.scale;
      const nextScale = Math.min(2, Math.max(.35, prevScale * (event.deltaY < 0 ? 1.08 : .92)));
      doc.viewport.x = coordinate(cx - (cx - doc.viewport.x) * (nextScale / prevScale));
      doc.viewport.y = coordinate(cy - (cy - doc.viewport.y) * (nextScale / prevScale));
      doc.viewport.scale = nextScale;
    } else {
      doc.viewport.x = coordinate(doc.viewport.x - event.deltaX);
      doc.viewport.y = coordinate(doc.viewport.y - event.deltaY);
    }
    render();
    scheduleSave();
  }

  element.addEventListener('click', event => {
    if (disposed || !storageReady || busy) return;
    const target = event.target as Element;
    const minimapSvg = target.closest<SVGSVGElement>('.canvas-minimap-svg');
    if (minimapSvg) {
      const bounds = minimapSvg.dataset.bounds?.split(',').map(Number);
      if (bounds && bounds.length === 4) {
        const rect = minimapSvg.getBoundingClientRect();
        const rx = rect.width ? (event.clientX - rect.left) / rect.width : 0.5;
        const ry = rect.height ? (event.clientY - rect.top) / rect.height : 0.5;
        const worldX = bounds[0] + rx * bounds[2];
        const worldY = bounds[1] + ry * bounds[3];
        doc.viewport.x = coordinate((viewport.clientWidth || 800) / 2 - worldX * doc.viewport.scale);
        doc.viewport.y = coordinate((viewport.clientHeight || 500) / 2 - worldY * doc.viewport.scale);
        render();
        scheduleSave();
      }
      return;
    }
    const button = target.closest<HTMLButtonElement>('[data-canvas]');
    if (button) {
      const action = button.dataset.canvas;
      if (action === 'tool-select') { tool = 'select'; render(); }
      else if (action === 'tool-hand') { tool = 'hand'; render(); }
      else if (action === 'text') addNode('text');
      else if (action === 'image') void pickImage();
      else if (action === 'link') {
        if (!selectedId) announce('先选择一个节点作为连线起点');
        else if (linkStart === selectedId) { linkStart = null; announce('已取消连线'); }
        else { linkStart = selectedId; announce('已选起点；再选择一个不同节点作为目标'); }
      } else if (action === 'unlink' && selectedIds.size) {
        const before = doc.links.length;
        const filtered = doc.links.filter(link => !selectedIds.has(link.from) && !selectedIds.has(link.to));
        if (filtered.length !== before) { pushHistory(); doc.links = filtered; render(); scheduleSave(); announce('已删除选中节点的连线'); }
      } else if (action === 'undo') applyUndoRedo(undoStack, redoStack, '已撤销');
      else if (action === 'redo') applyUndoRedo(redoStack, undoStack, '已重做');
      else if (action === 'zoom-in') { doc.viewport.scale = Math.min(2, doc.viewport.scale * 1.12); render(); scheduleSave(); }
      else if (action === 'zoom-out') { doc.viewport.scale = Math.max(.35, doc.viewport.scale / 1.12); render(); scheduleSave(); }
      else if (action === 'fit') { doc.viewport = { x: 0, y: 0, scale: 1 }; render(); scheduleSave(); }
      else if (action === 'delete' && selectedIds.size) void removeSelectedNodes();
      else if (action === 'nudge-left') nudge(-15, 0);
      else if (action === 'nudge-right') nudge(15, 0);
      else if (action === 'nudge-up') nudge(0, -15);
      else if (action === 'nudge-down') nudge(0, 15);
      else if (action === 'generate') void generate();
      else if (action === 'new-canvas') void createNewCanvas();
      else if (action === 'rename-canvas') {
        const nextTitle = window.prompt('重命名当前画布：', doc.title)?.trim();
        if (nextTitle) { doc.title = nextTitle.slice(0, 80); syncIndexEntry(); render(); scheduleSave(); }
      } else if (action === 'delete-canvas') void deleteCurrentCanvas();
      return;
    }
    const query = target.closest<HTMLButtonElement>('[data-query-video]');
    if (query?.dataset.queryVideo) { void refreshTask(query.dataset.queryVideo, true); return; }
    const replace = target.closest<HTMLButtonElement>('[data-replace-image]');
    if (replace) { void pickImage(replace.dataset.replaceImage); return; }
    const fav = target.closest<HTMLButtonElement>('[data-fav-node]');
    if (fav?.dataset.favNode) {
      const node = doc.nodes.find(item => item.id === fav.dataset.favNode);
      if (!node?.assetId) return;
      void (async () => {
        try {
          const blob = await getAsset(await openDb(), node.assetId!);
          if (!blob) throw new Error('missing');
          const file = new File([blob], node.fileName ?? (node.kind === 'image' ? 'canvas-image.png' : 'canvas-video.mp4'), { type: blob.type });
          await saveMediaToLibrary(node.text.slice(0, 40) || file.name, node.text, file, ['画布', node.kind]);
          node.error = '已收藏到素材库';
        } catch { node.error = '收藏失败'; }
        render(); scheduleSave();
      })();
      return;
    }
    const save = target.closest<HTMLButtonElement>('[data-save-video]');
    if (save) {
      const node = doc.nodes.find(item => item.id === save.dataset.saveVideo);
      if (!node?.taskId) return;
      void (async () => {
        try {
          let name: string;
          if (node.assetId) {
            const blob = await getAsset(await openDb(), node.assetId);
            if (!blob || blob.size > 32 * 1024 * 1024 || !['video/mp4', 'image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) throw new Error('本机媒体缓存不可用');
            name = await bridge.saveVideoBlob(await fileData(new File([blob], node.fileName ?? 'Muse-media', { type: blob.type })));
          } else {
            name = await bridge.saveCreativeResult(node.kind === 'image' ? 'image' : 'video', node.taskId!);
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
      if (!exists && doc.links.length >= MAX_LINKS) { announce(`画布最多保存 ${MAX_LINKS} 条连线`); return; }
      if (!exists) { pushHistory(); doc.links.push({ from: linkStart, to: targetId }); }
      linkStart = null;
      syncSelection(targetId);
      render();
      scheduleSave();
      announce('已创建节点连线');
      return;
    }
    syncSelection(targetId, event.shiftKey);
    render();
  });

  // Inline text editing without window.prompt
  element.addEventListener('dblclick', event => {
    if (disposed || !storageReady || busy) return;
    const card = (event.target as Element).closest<HTMLElement>('[data-node-id]');
    if (!card) return;
    const node = doc.nodes.find(item => item.id === card.dataset.nodeId);
    if (node?.kind === 'image') void pickImage(node.id);
    else if (node?.kind === 'text') {
      const textarea = card.querySelector<HTMLTextAreaElement>('[data-edit-node]');
      if (textarea) {
        textarea.focus();
        textarea.select();
      }
    }
  });

  element.addEventListener('input', event => {
    const target = event.target as HTMLTextAreaElement;
    if (disposed || !storageReady || busy) return;
    if (target.matches('[data-edit-node]')) {
      const node = doc.nodes.find(item => item.id === target.dataset.editNode);
      if (node) { node.text = target.value.slice(0, 4000); scheduleSave(); }
    }
    if (target === prompt) render();
  });

  docSelect.addEventListener('change', () => { void switchCanvas(docSelect.value); });
  modeSelect.addEventListener('change', () => { syncModeOptions(); render(); });
  viewport.addEventListener('pointerdown', pointerDown);
  viewport.addEventListener('wheel', wheel, { passive: false });

  function onViewportKeydown(event: KeyboardEvent) {
    if (disposed || busy) return;
    const tag = (event.target as Element).tagName;
    const editingField = tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT';
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !editingField) {
      event.preventDefault();
      if (event.shiftKey) applyUndoRedo(redoStack, undoStack, '已重做');
      else applyUndoRedo(undoStack, redoStack, '已撤销');
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y' && !editingField) {
      event.preventDefault();
      applyUndoRedo(redoStack, undoStack, '已重做');
      return;
    }
    if (!editingField && (event.key === 'v' || event.key === 'V')) { tool = 'select'; render(); return; }
    if (!editingField && (event.key === 'h' || event.key === 'H')) { tool = 'hand'; render(); return; }
    if (!editingField && (event.key === 'Delete' || event.key === 'Backspace') && selectedIds.size) {
      event.preventDefault();
      void removeSelectedNodes();
      return;
    }
    const handle = (event.target as Element).closest<HTMLButtonElement>('[data-node-handle]');
    if (!handle) return;
    const movement: Record<string, [number, number]> = { ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, -15], ArrowDown: [0, 15] };
    const delta = movement[event.key];
    if (!delta) return;
    event.preventDefault();
    if (!selectedIds.has(handle.dataset.nodeHandle!)) syncSelection(handle.dataset.nodeHandle ?? null);
    nudge(delta[0], delta[1]);
    [...element.querySelectorAll<HTMLButtonElement>('[data-node-handle]')].find(item => item.dataset.nodeHandle === selectedId)?.focus();
  }
  viewport.addEventListener('keydown', onViewportKeydown);

  void openDb().then(async db => {
    const stored = await readDocByKey(db, DOC_KEY);
    if (stored && !isValidVideoCanvasDocument(stored)) {
      if (!disposed) { saveStatus.textContent = '画布数据格式无效；原记录未覆盖。'; render(); }
      return;
    }
    const rawIndex = await readDocByKey(db, INDEX_KEY);
    canvasIndex = Array.isArray(rawIndex) ? rawIndex.filter((e): e is CanvasIndexEntry => !!e && typeof e.id === 'string' && typeof e.title === 'string') : [];
    doc = stored && isValidVideoCanvasDocument(stored) ? migrateCanvasDocument(stored) : fresh();
    syncIndexEntry();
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
      viewport.removeEventListener('keydown', onViewportKeydown);
      for (const url of objectUrls.values()) URL.revokeObjectURL(url);
      objectUrls.clear();
    },
  };
}
