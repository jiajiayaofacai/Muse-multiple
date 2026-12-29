import { MAX_WORKDATA_PAYLOAD_BYTES } from '../../contracts/workdata-transfer';
import { escapeHtml as esc, icon } from '../ui/markup';

export type LibraryAssetKind = 'prompt' | 'image' | 'video';
export interface LibraryRecord {
  id: string;
  kind: LibraryAssetKind;
  title: string;
  prompt: string;
  tags: string[];
  fileName: string | null;
  mime: string | null;
  blobSize: number;
  createdAt: number;
  updatedAt: number;
}
export interface CreativeLibraryCallbacks {
  onUsePrompt(prompt: string): void;
  onUseAsset?(file: File, prompt: string): void;
}
export interface CreativeLibraryController {
  element: HTMLElement;
  show(): Promise<void>;
  dispose(): void;
}

const DB_NAME = 'muse-multiple-creative-library';
const ITEMS = 'items';
const BLOBS = 'blobs';
const MAX_ITEMS = 500;
const MAX_PROMPT = 4000;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const VIDEO_MAX_BYTES = 32 * 1024 * 1024;
const MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'video/mp4']);
let database: IDBDatabase | null = null;
let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('本机素材库不可用'));
  if (database) return Promise.resolve(database);
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ITEMS)) db.createObjectStore(ITEMS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
    };
    request.onsuccess = () => {
      database = request.result;
      database.onversionchange = () => {
        database?.close();
        database = null;
        opening = null;
      };
      opening = null;
      resolve(database);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error ?? new Error('本机素材库无法打开'));
    };
  });
  return opening;
}

function validRecord(value: unknown): value is LibraryRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const kind = item.kind;
  const size = item.blobSize;
  if (Object.keys(item).sort().join(',') !== 'blobSize,createdAt,fileName,id,kind,mime,prompt,tags,title,updatedAt'
    || typeof item.id !== 'string' || item.id.length > 64
    || (kind !== 'prompt' && kind !== 'image' && kind !== 'video')
    || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 120
    || typeof item.prompt !== 'string' || item.prompt.length > MAX_PROMPT
    || !Array.isArray(item.tags) || !item.tags.every(tag => typeof tag === 'string')
    || !Number.isSafeInteger(item.createdAt) || !Number.isSafeInteger(item.updatedAt)
    || typeof size !== 'number' || !Number.isSafeInteger(size)) return false;
  const tags = item.tags as string[];
  if (tags.length > 20 || tags.some(tag => !tag || tag.trim() !== tag || [...tag].length > 32 || /[\u0000-\u001f\u007f]/.test(tag))
    || new Set(tags).size !== tags.length) return false;
  if (kind === 'prompt') return item.fileName === null && item.mime === null && size === 0;
  const mime = item.mime;
  if (typeof item.fileName !== 'string' || !item.fileName || item.fileName.length > 255
    || /[\\/:\u0000-\u001f\u007f]/.test(item.fileName) || typeof mime !== 'string' || !MIME_TYPES.has(mime)) return false;
  return kind === 'image'
    ? mime.startsWith('image/') && size > 0 && size <= IMAGE_MAX_BYTES
    : mime === 'video/mp4' && size > 0 && size <= VIDEO_MAX_BYTES;
}

function listItems(db: IDBDatabase): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(ITEMS).objectStore(ITEMS).getAll();
    request.onsuccess = () => resolve(request.result as unknown[]);
    request.onerror = () => reject(request.error ?? new Error('读取素材库失败'));
  });
}
function readBytes(db: IDBDatabase, id: string): Promise<ArrayBuffer | null> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(BLOBS).objectStore(BLOBS).get(id);
    request.onsuccess = () => {
      const value: unknown = request.result;
      if (value instanceof ArrayBuffer) resolve(value);
      else if (ArrayBuffer.isView(value)) resolve(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer);
      else resolve(null);
    };
    request.onerror = () => reject(request.error ?? new Error('读取本机素材失败'));
  });
}
function writeRecord(db: IDBDatabase, item: LibraryRecord, bytes?: ArrayBuffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const stores = bytes ? [ITEMS, BLOBS] : [ITEMS];
    const transaction = db.transaction(stores, 'readwrite');
    transaction.objectStore(ITEMS).put(item);
    if (bytes) transaction.objectStore(BLOBS).put(bytes.slice(0), item.id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('写入素材失败'));
    transaction.onabort = () => reject(transaction.error ?? new Error('写入素材失败'));
  });
}
function deleteRecord(db: IDBDatabase, item: LibraryRecord): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([ITEMS, BLOBS], 'readwrite');
    transaction.objectStore(ITEMS).delete(item.id);
    if (item.blobSize) transaction.objectStore(BLOBS).delete(item.id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('删除收藏项失败'));
    transaction.onabort = () => reject(transaction.error ?? new Error('删除收藏项失败'));
  });
}

async function validMedia(file: File): Promise<boolean> {
  if (!file.size || !MIME_TYPES.has(file.type)) return false;
  if (file.type.startsWith('image/') && file.size > IMAGE_MAX_BYTES) return false;
  if (file.type === 'video/mp4' && file.size > VIDEO_MAX_BYTES) return false;
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (file.type === 'image/png') return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
  if (file.type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (file.type === 'image/webp') return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  return file.type === 'video/mp4' && bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp';
}
function emptyBlob(item: LibraryRecord): boolean {
  return item.blobSize > 0 && (item.kind === 'image' || item.kind === 'video');
}
function safeTags(value: string): string[] | null {
  const tags = value.split(',').map(tag => tag.trim()).filter(Boolean);
  if (tags.length > 20 || tags.some(tag => [...tag].length > 32 || /[\u0000-\u001f\u007f]/.test(tag))) return null;
  return [...new Set(tags)];
}

export function createCreativeLibrary(host: HTMLElement, callbacks: CreativeLibraryCallbacks): CreativeLibraryController {
  const element = document.createElement('section');
  element.className = 'creative-library-page';
  element.innerHTML = `<header><div><h1>提示词与作品库</h1><p>只保存你手动收藏的提示词和本机素材；不会读取 Muse 聊天或自动分享。</p></div><span data-library-status role="status" aria-live="polite"></span></header>
    <div class="library-workspace-grid">
      <form data-library-form>
        <div class="library-card-title"><strong>收藏提示词</strong><span>仅保存在本机</span></div>
        <label>标题<input name="title" maxlength="120" placeholder="例如：赛博朋克雨夜" required></label>
        <label>标签<input name="tags" maxlength="700" placeholder="以逗号分隔，如：风景, 光影"></label>
        <label class="library-field-full">提示词/作品说明<textarea name="prompt" maxlength="4000" rows="3" placeholder="输入可复用的提示词或作品描述…"></textarea></label>
        <div class="library-form-actions"><button type="button" data-library-cancel-edit hidden>取消编辑</button><button type="submit" class="primary" data-library-save>收藏提示词</button></div>
      </form>
      <div class="library-import" data-library-dropzone>
        <div class="library-card-title"><strong>收藏本机图片或视频</strong><span>支持拖拽</span></div>
        <label class="library-dropzone"><input type="file" data-library-file class="library-file-input" accept="image/png,image/jpeg,image/webp,video/mp4"><span class="library-dropzone-icon" aria-hidden="true">${icon('upload')}</span><strong>点击或拖入本机图片 / 视频</strong><span class="library-dropzone-cta">选择本地文件</span></label>
        <div class="library-spec-pills"><span>PNG / JPEG / WebP ≤ 8 MiB</span><span>MP4 ≤ 32 MiB</span><span>总空间 ≤ 256 MiB</span></div>
      </div>
    </div>
    <div class="library-toolbar">
      <label class="library-search">${icon('search')}<span class="sr-only">筛选</span><input type="search" data-library-search placeholder="搜索标题、提示词或标签…"></label>
      <div class="ui-chip-group" role="group" aria-label="按类型筛选">
        <button type="button" class="ui-chip active" data-library-kind-filter="all">全部</button>
        <button type="button" class="ui-chip" data-library-kind-filter="prompt">提示词</button>
        <button type="button" class="ui-chip" data-library-kind-filter="image">图片</button>
        <button type="button" class="ui-chip" data-library-kind-filter="video">视频</button>
      </div>
      <div class="library-toolbar-right"><span class="library-count" data-library-count></span></div>
    </div>
    <div data-library-items></div>`;

  const status = element.querySelector<HTMLElement>('[data-library-status]')!;
  const list = element.querySelector<HTMLElement>('[data-library-items]')!;
  const count = element.querySelector<HTMLElement>('[data-library-count]')!;
  const search = element.querySelector<HTMLInputElement>('[data-library-search]')!;
  const form = element.querySelector<HTMLFormElement>('[data-library-form]')!;
  const dropzone = element.querySelector<HTMLElement>('[data-library-dropzone]')!;
  const fileInput = element.querySelector<HTMLInputElement>('[data-library-file]')!;
  const saveButton = element.querySelector<HTMLButtonElement>('[data-library-save]')!;
  const cancelEdit = element.querySelector<HTMLButtonElement>('[data-library-cancel-edit]')!;
  let items: LibraryRecord[] = [];
  let kindFilter: 'all' | LibraryAssetKind = 'all';
  let urls = new Map<string, string>();
  let ready = false;
  let busy = false;
  let disposed = false;
  let loadSequence = 0;
  let editingId: string | null = null;

  function formValue(name: string): HTMLInputElement | HTMLTextAreaElement {
    return form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  }

  function render(): void {
    if (disposed) return;
    const query = search.value.trim().toLocaleLowerCase();
    const shown = items.filter(item =>
      (kindFilter === 'all' || item.kind === kindFilter)
      && (!query || `${item.title} ${item.prompt} ${item.tags.join(' ')}`.toLocaleLowerCase().includes(query)),
    );
    element.querySelectorAll<HTMLButtonElement>('[data-library-kind-filter]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.libraryKindFilter === kindFilter);
    });
    count.textContent = items.length ? `共 ${shown.length} / ${items.length} 项` : '0 项收藏';
    list.innerHTML = shown.length ? shown.map(item => {
      const media = item.kind === 'prompt'
        ? `<div class="library-media prompt-badge" aria-hidden="true">${icon('bookmark')}<small>提示词</small></div>`
        : item.kind === 'image'
          ? `<div class="library-media"><img src="${esc(urls.get(item.id) ?? '')}" alt="${esc(item.title)}"></div>`
          : `<div class="library-media"><video src="${esc(urls.get(item.id) ?? '')}" controls preload="metadata" aria-label="${esc(item.title)}"></video></div>`;
      const tagsHtml = item.tags.length
        ? `<div class="library-tags">${item.tags.map(tag => `<span class="library-tag">${esc(tag)}</span>`).join('')}</div>`
        : '';
      return `<article data-library-id="${esc(item.id)}" data-kind="${esc(item.kind)}">${media}<div class="library-item-main"><div class="library-item-copy"><strong>${esc(item.title)}</strong>${item.prompt ? `<p>${esc(item.prompt)}</p>` : ''}${tagsHtml}${item.fileName ? `<small class="library-item-file" title="${esc(item.fileName)}">${esc(item.fileName)}</small>` : ''}</div><div class="library-item-actions"><button type="button" class="library-use-btn" data-use="${esc(item.id)}">${item.kind === 'prompt' ? '应用提示词' : '用于创作'}</button><button type="button" data-edit="${esc(item.id)}">编辑</button><button type="button" data-copy="${esc(item.id)}">复制</button><button type="button" class="library-delete-btn" data-delete="${esc(item.id)}">删除</button></div></div></article>`;
    }).join('') : `<div class="library-empty">${icon('bookmark')}<strong>${query ? '没有匹配的收藏项' : '素材库为空'}</strong><span>${query ? '尝试更换关键词，或清空筛选查看全部内容。' : '在上方收藏常用提示词，或拖入本机图片 / 视频开始整理。'}</span></div>`;
    saveButton.disabled = busy || !ready;
    saveButton.textContent = editingId ? '保存修改' : '收藏提示词';
    cancelEdit.hidden = !editingId;
    fileInput.disabled = busy || !ready;
  }

  async function refresh(): Promise<void> {
    const request = ++loadSequence;
    const db = await openDatabase();
    const records = (await listItems(db)).filter(validRecord).sort((a, b) => b.updatedAt - a.updatedAt);
    const nextUrls = new Map<string, string>();
    for (const item of records) {
      if (!emptyBlob(item)) continue;
      const bytes = await readBytes(db, item.id);
      if (disposed || request !== loadSequence) break;
      if (bytes && bytes.byteLength === item.blobSize) {
        const blob = new Blob([bytes], { type: item.mime ?? '' });
        nextUrls.set(item.id, URL.createObjectURL(blob));
      }
    }
    if (disposed || request !== loadSequence) {
      for (const url of nextUrls.values()) URL.revokeObjectURL(url);
      return;
    }
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls = nextUrls;
    items = records;
    render();
  }

  function parseForm(): { title: string; prompt: string; tags: string[] } | null {
    const title = formValue('title').value.trim();
    const prompt = formValue('prompt').value.trim();
    const tags = safeTags(formValue('tags').value);
    if (!title || [...title].length > 120 || prompt.length > MAX_PROMPT || !tags) return null;
    return { title, prompt, tags };
  }

  async function savePrompt(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!ready || busy || disposed) return;
    const values = parseForm();
    if (!values) {
      status.textContent = '请检查标题、提示词和标签限制。';
      return;
    }
    busy = true;
    render();
    try {
      const db = await openDatabase();
      const current = editingId ? items.find(item => item.id === editingId) : undefined;
      if (editingId && !current) throw new Error('收藏项不存在');
      const currentBytes = items.reduce((sum, item) => sum + item.blobSize, 0);
      if (!current && items.length >= MAX_ITEMS) throw new Error('素材库最多 500 项');
      if (currentBytes > MAX_TOTAL_BYTES) throw new Error('素材库已超过容量上限');
      const now = Date.now();
      const item: LibraryRecord = current ? {
        ...current,
        ...values,
        updatedAt: now,
      } : {
        id: crypto.randomUUID(),
        kind: 'prompt',
        ...values,
        fileName: null,
        mime: null,
        blobSize: 0,
        createdAt: now,
        updatedAt: now,
      };
      await writeRecord(db, item);
      if (disposed) return;
      form.reset();
      editingId = null;
      await refresh();
      if (!disposed) status.textContent = current ? '收藏项已更新。' : '提示词已收藏到本机。';
    } catch (error) {
      if (!disposed) status.textContent = error instanceof Error ? error.message : '收藏失败；原有数据保持不变。';
    } finally {
      busy = false;
      render();
    }
  }

  async function importSelectedFile(file: File | undefined): Promise<void> {
    if (!file || !ready || busy || disposed) return;
    busy = true;
    render();
    try {
      if (!(await validMedia(file))) throw new Error('文件类型或媒体签名无效；未保存素材。');
      const db = await openDatabase();
      const currentBytes = items.reduce((sum, item) => sum + item.blobSize, 0);
      if (items.length >= MAX_ITEMS) throw new Error('素材库最多 500 项。');
      if (currentBytes + file.size > MAX_TOTAL_BYTES) throw new Error('素材库总容量不能超过 256 MiB。');
      const title = file.name.trim();
      if (!title || [...title].length > 255 || /[\\/:\u0000-\u001f\u007f]/.test(title)) throw new Error('本机文件名无效。');
      const now = Date.now();
      const item: LibraryRecord = {
        id: crypto.randomUUID(),
        kind: file.type.startsWith('image/') ? 'image' : 'video',
        title: [...title].length > 120 ? [...title].slice(0, 120).join('') : title,
        prompt: formValue('prompt').value.trim().slice(0, MAX_PROMPT),
        tags: safeTags(formValue('tags').value) ?? [],
        fileName: title,
        mime: file.type,
        blobSize: file.size,
        createdAt: now,
        updatedAt: now,
      };
      const bytes = await file.slice(0, file.size, file.type).arrayBuffer();
      await writeRecord(db, item, bytes);
      if (disposed) return;
      await refresh();
      if (!disposed) status.textContent = '本机素材已收藏。';
    } catch (error) {
      if (!disposed) status.textContent = error instanceof Error ? error.message : '无法保存素材；原有数据保持不变。';
    } finally {
      busy = false;
      render();
    }
  }

  async function addFile(): Promise<void> {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    await importSelectedFile(file);
  }

  async function copyItem(item: LibraryRecord): Promise<void> {
    busy = true;
    render();
    try {
      const db = await openDatabase();
      if (items.length >= MAX_ITEMS) throw new Error('素材库最多 500 项。');
      const now = Date.now();
      const copy: LibraryRecord = { ...item, id: crypto.randomUUID(), title: `${item.title}（副本）`.slice(0, 120), createdAt: now, updatedAt: now, tags: [...item.tags] };
      const bytes = item.blobSize ? await readBytes(db, item.id) : null;
      if (item.blobSize && (!bytes || bytes.byteLength !== item.blobSize)) throw new Error('本机素材数据不完整；未复制。');
      const total = items.reduce((sum, current) => sum + current.blobSize, 0);
      if (total + (bytes?.byteLength ?? 0) > MAX_TOTAL_BYTES) throw new Error('素材库总容量不能超过 256 MiB。');
      await writeRecord(db, copy, bytes ?? undefined);
      await refresh();
      if (!disposed) status.textContent = '收藏项已复制。';
    } catch (error) {
      if (!disposed) status.textContent = error instanceof Error ? error.message : '复制失败。';
    } finally {
      busy = false;
      render();
    }
  }

  async function deleteItem(item: LibraryRecord): Promise<void> {
    busy = true;
    render();
    try {
      await deleteRecord(await openDatabase(), item);
      if (disposed) return;
      await refresh();
      if (!disposed) status.textContent = '收藏项已删除。';
    } catch {
      if (!disposed) status.textContent = '删除失败；原有收藏项已保留。';
    } finally {
      busy = false;
      render();
    }
  }

  function cancelEditForm(): void {
    editingId = null;
    form.reset();
    status.textContent = '已取消编辑。';
    render();
  }

  const submitHandler = (event: Event) => { void savePrompt(event as SubmitEvent); };
  const fileChangeHandler = () => { void addFile(); };
  const dragOverHandler = (event: DragEvent) => {
    event.preventDefault();
    if (!busy && ready) dropzone.classList.add('dragover');
  };
  const dragLeaveHandler = (event: DragEvent) => {
    if (!dropzone.contains(event.relatedTarget as Node | null)) dropzone.classList.remove('dragover');
  };
  const dropHandler = (event: DragEvent) => {
    event.preventDefault();
    dropzone.classList.remove('dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) void importSelectedFile(file);
  };
  form.addEventListener('submit', submitHandler);
  search.addEventListener('input', render);
  fileInput.addEventListener('change', fileChangeHandler);
  dropzone.addEventListener('dragover', dragOverHandler);
  dropzone.addEventListener('dragleave', dragLeaveHandler);
  dropzone.addEventListener('drop', dropHandler);
  cancelEdit.addEventListener('click', cancelEditForm);
  element.addEventListener('click', event => {
    if (busy || disposed) return;
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.dataset.libraryKindFilter) {
      kindFilter = button.dataset.libraryKindFilter as 'all' | LibraryAssetKind;
      render();
      return;
    }
    const id = button.dataset.use ?? button.dataset.edit ?? button.dataset.copy ?? button.dataset.delete;
    const item = items.find(record => record.id === id);
    if (!item) return;
    if (button.dataset.use) {
      if (item.kind === 'prompt') callbacks.onUsePrompt(item.prompt);
      else void (async () => {
        try {
          const bytes = await readBytes(await openDatabase(), item.id);
          if (!bytes || bytes.byteLength !== item.blobSize) throw new Error('本机素材数据不完整。');
          if (!disposed) callbacks.onUseAsset?.(new File([bytes], item.fileName!, { type: item.mime! }), item.prompt);
        } catch {
          if (!disposed) status.textContent = '无法读取本机素材；未应用到创意台。';
        }
      })();
    } else if (button.dataset.edit) {
      editingId = item.id;
      formValue('title').value = item.title;
      formValue('prompt').value = item.prompt;
      formValue('tags').value = item.tags.join(', ');
      status.textContent = '正在编辑收藏项；保存后仍仅保存在本机。';
      render();
      formValue('title').focus();
    } else if (button.dataset.copy) {
      void copyItem(item);
    } else if (button.dataset.delete) {
      void deleteItem(item);
    }
  });

  return {
    element,
    async show(): Promise<void> {
      if (disposed) return;
      host.replaceChildren(element);
      try {
        await openDatabase();
        if (disposed) return;
        ready = true;
        await refresh();
        if (!disposed) status.textContent = '已载入本机素材库。';
      } catch {
        if (!disposed) {
          ready = false;
          status.textContent = '本机素材库不可用；已禁用写入。';
          render();
        }
      }
    },
    dispose(): void {
      disposed = true;
      loadSequence += 1;
      form.removeEventListener('submit', submitHandler);
      search.removeEventListener('input', render);
      fileInput.removeEventListener('change', fileChangeHandler);
      dropzone.removeEventListener('dragover', dragOverHandler);
      dropzone.removeEventListener('dragleave', dragLeaveHandler);
      dropzone.removeEventListener('drop', dropHandler);
      cancelEdit.removeEventListener('click', cancelEditForm);
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
      element.replaceChildren();
    },
  };
}

export async function savePromptToLibrary(title: string, prompt: string, tags: string[] = []): Promise<LibraryRecord> {
  const cleanTitle = title.trim().slice(0, 120) || '未命名灵感';
  const cleanPrompt = prompt.trim().slice(0, MAX_PROMPT);
  const cleanTags = [...new Set(tags.map(t => t.trim()).filter(t => t && [...t].length <= 32))].slice(0, 20);
  const db = await openDatabase();
  const existing = (await listItems(db)).filter(validRecord);
  if (existing.length >= MAX_ITEMS) throw new Error('素材库最多 500 项。');
  const now = Date.now();
  const record: LibraryRecord = {
    id: crypto.randomUUID(),
    kind: 'prompt',
    title: cleanTitle,
    prompt: cleanPrompt,
    tags: cleanTags,
    fileName: null,
    mime: null,
    blobSize: 0,
    createdAt: now,
    updatedAt: now,
  };
  await writeRecord(db, record);
  return record;
}

export async function saveMediaToLibrary(title: string, prompt: string, file: File, tags: string[] = []): Promise<LibraryRecord> {
  if (!(await validMedia(file))) throw new Error('文件类型或媒体签名无效；未收藏素材。');
  const db = await openDatabase();
  const existing = (await listItems(db)).filter(validRecord);
  if (existing.length >= MAX_ITEMS) throw new Error('素材库最多 500 项。');
  const totalBytes = existing.reduce((sum, item) => sum + item.blobSize, 0);
  if (totalBytes + file.size > MAX_TOTAL_BYTES) throw new Error('素材库总容量不能超过 256 MiB。');
  const cleanName = file.name.trim().replace(/[\\/:\u0000-\u001f\u007f]/g, '_').slice(0, 255) || 'muse-asset.bin';
  const cleanTitle = title.trim().slice(0, 120) || cleanName.slice(0, 120);
  const cleanTags = [...new Set(tags.map(t => t.trim()).filter(t => t && [...t].length <= 32))].slice(0, 20);
  const now = Date.now();
  const record: LibraryRecord = {
    id: crypto.randomUUID(),
    kind: file.type.startsWith('image/') ? 'image' : 'video',
    title: cleanTitle,
    prompt: prompt.trim().slice(0, MAX_PROMPT),
    tags: cleanTags,
    fileName: cleanName,
    mime: file.type,
    blobSize: file.size,
    createdAt: now,
    updatedAt: now,
  };
  const bytes = await file.slice(0, file.size, file.type).arrayBuffer();
  await writeRecord(db, record, bytes);
  return record;
}

export interface CreativeLibraryTransferItem { record: LibraryRecord; blobBase64: string | null }
const MAX_TRANSFER_LIBRARY_BYTES = MAX_WORKDATA_PAYLOAD_BYTES;

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

function decodeBase64(value: string, expected: number): Uint8Array {
  if (!value || value.length % 4 !== 0 || value.length > 4 * Math.ceil(expected / 3) || /[^A-Za-z0-9+/=]/.test(value)) throw new Error('迁移素材编码无效。');
  const binary = atob(value);
  if (binary.length !== expected || btoa(binary) !== value) throw new Error('迁移素材长度无效。');
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

/** Export only this app's explicit creative-library records, never browser/site storage. */
export async function exportLibraryForTransfer(): Promise<CreativeLibraryTransferItem[]> {
  const db = await openDatabase();
  const records = (await listItems(db)).filter(validRecord).slice(0, MAX_ITEMS);
  let total = 2; // JSON array brackets; budget includes Base64 and metadata, not raw media bytes.
  const exported: CreativeLibraryTransferItem[] = [];
  for (const record of records) {
    total += new TextEncoder().encode(JSON.stringify({ record, blobBase64: record.blobSize ? '' : null })).byteLength
      + (record.blobSize ? 4 * Math.ceil(record.blobSize / 3) : 0) + (exported.length ? 1 : 0);
    if (total > MAX_TRANSFER_LIBRARY_BYTES) throw new Error('workdata-payload-too-large');
    if (!record.blobSize) { exported.push({ record, blobBase64: null }); continue; }
    const bytes = await readBytes(db, record.id);
    if (!bytes || bytes.byteLength !== record.blobSize) throw new Error('本机收藏素材不完整，未生成迁移包。');
    exported.push({ record, blobBase64: encodeBase64(new Uint8Array(bytes)) });
  }
  return exported;
}

/** Merge allowlisted items in one IndexedDB transaction; never clears or replaces local favorites. */
export async function importLibraryFromTransfer(input: unknown, preserveIds = false): Promise<number> {
  if (!Array.isArray(input) || input.length > MAX_ITEMS) throw new Error('迁移收藏数量无效。');
  const ids = new Set<string>();
  let importedBytes = 0;
  const records: Array<{ record: LibraryRecord; bytes: Uint8Array | null }> = [];
  for (const value of input) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'blobBase64,record') throw new Error('迁移收藏字段无效。');
    const item = value as { record?: unknown; blobBase64?: unknown };
    if (!validRecord(item.record)) throw new Error('迁移收藏格式无效。');
    const record = item.record;
    if (ids.has(record.id)) throw new Error('迁移收藏含有重复 ID。');
    ids.add(record.id);
    let bytes: Uint8Array | null = null;
    if (record.blobSize === 0) {
      if (item.blobBase64 !== null) throw new Error('迁移提示词包含不应有的媒体。');
    } else {
      if (typeof item.blobBase64 !== 'string') throw new Error('迁移媒体缺失。');
      bytes = decodeBase64(item.blobBase64, record.blobSize);
      importedBytes += bytes.byteLength;
      if (importedBytes > MAX_TRANSFER_LIBRARY_BYTES) throw new Error('迁移收藏媒体超过 12 MiB。');
      const fileBytes = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const file = new File([fileBytes], record.fileName!, { type: record.mime! });
      if (!await validMedia(file)) throw new Error('迁移媒体签名无效。');
    }
    records.push({ record: { ...record, id: preserveIds ? record.id : crypto.randomUUID(), tags: [...record.tags] }, bytes });
  }
  const db = await openDatabase();
  const existing = (await listItems(db)).filter(validRecord);
  const existingIds = new Set(existing.map(item => item.id));
  const additions = records.filter(item => !existingIds.has(item.record.id));
  const newBytes = additions.reduce((sum, item) => sum + (item.bytes?.byteLength ?? 0), 0);
  if (existing.length + additions.length > MAX_ITEMS
    || existing.reduce((sum, item) => sum + item.blobSize, 0) + newBytes > MAX_TOTAL_BYTES) throw new Error('本机素材库剩余容量不足；未导入收藏。');
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([ITEMS, BLOBS], 'readwrite');
    const metadata = tx.objectStore(ITEMS);
    const blobs = tx.objectStore(BLOBS);
    for (const item of additions) {
      metadata.add(item.record);
      if (item.bytes) blobs.add(item.bytes.buffer, item.record.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('迁移收藏未写入。'));
    tx.onabort = () => reject(tx.error ?? new Error('迁移收藏未写入。'));
  });
  return additions.length;
}
