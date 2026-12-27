import type { ContentBounds, SlotBounds } from '../../contracts/workspace';

type Geometry = Omit<ContentBounds, 'layoutSeq'>;
type Viewport = { width: number; height: number };
export type MultiSlotProvider = () => Array<{ tabId: string; element: HTMLElement }>;

export function slotGeometry(rect: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'>, visible: boolean, viewport: Viewport): Geometry {
  if (!visible || rect.width <= 0 || rect.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0, visible: false };
  }
  // Keep native bounds inside both the CSS slot and the WebView viewport.
  const x = Math.ceil(Math.max(0, rect.x));
  const y = Math.ceil(Math.max(0, rect.y));
  const right = Math.min(viewport.width, rect.x + rect.width);
  const bottom = Math.min(viewport.height, rect.y + rect.height);
  const width = Math.max(0, Math.floor(right) - x);
  const height = Math.max(0, Math.floor(bottom) - y);
  return width && height ? { x, y, width, height, visible: true } : { x: 0, y: 0, width: 0, height: 0, visible: false };
}

export function multiSlotGeometry(
  entries: Array<{ tabId: string; rect: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'> }>,
  containerRect: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'>,
  visible: boolean,
  viewport: Viewport,
): Geometry {
  if (!visible || !entries.length || viewport.width <= 0 || viewport.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0, visible: false, slots: [] };
  }
  const clipLeft = Math.max(0, containerRect.x);
  const clipTop = Math.max(0, containerRect.y);
  const clipRight = Math.min(viewport.width, containerRect.x + containerRect.width);
  const clipBottom = Math.min(viewport.height, containerRect.y + containerRect.height);
  const slots: SlotBounds[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.tabId || seen.has(entry.tabId) || slots.length >= 6) continue;
    const x = Math.ceil(Math.max(clipLeft, entry.rect.x));
    const y = Math.ceil(Math.max(clipTop, entry.rect.y));
    const right = Math.min(clipRight, entry.rect.x + entry.rect.width);
    const bottom = Math.min(clipBottom, entry.rect.y + entry.rect.height);
    const width = Math.max(0, Math.floor(right) - x);
    const height = Math.max(0, Math.floor(bottom) - y);
    if (width < 80 || height < 80) continue;
    const overlaps = slots.some(prev => x < prev.x + prev.width && x + width > prev.x && y < prev.y + prev.height && y + height > prev.y);
    if (overlaps) continue;
    seen.add(entry.tabId);
    slots.push({ tabId: entry.tabId, x, y, width, height });
  }
  return { x: 0, y: 0, width: 0, height: 0, visible: slots.length > 0, slots };
}

export class NativeLayout {
  private visible = false;
  private initialized = false;
  private seq = 0;
  private request = 0;
  private key = '';
  private frame = 0;
  private pending: Promise<void> = Promise.resolve();
  private wakeRetry: (() => void) | undefined;
  private observer: ResizeObserver;
  private disposed = false;
  private multiProvider: MultiSlotProvider | null = null;
  private observedContainer: HTMLElement | null = null;
  private activeGroupId: string | null = null;

  constructor(
    private slot: HTMLElement,
    private send: (bounds: ContentBounds) => Promise<void>,
    private onError: (error: unknown) => void,
    options: { initialSequence?: number } = {},
  ) {
    // Production waits for workspace_layout_begin; tests can explicitly start at zero.
    if (options.initialSequence !== undefined) this.initialize(options.initialSequence);
    this.observer = new ResizeObserver(this.schedule);
    this.observer.observe(slot);
    window.addEventListener('resize', this.schedule);
  }

  initialize(baseline: number): void {
    if (this.initialized || this.disposed || !Number.isSafeInteger(baseline) || baseline < 0 || baseline >= Number.MAX_SAFE_INTEGER) {
      throw new Error('布局握手序号无效，或布局已经初始化。');
    }
    this.seq = baseline;
    this.visible = false;
    this.initialized = true;
  }

  schedule = (): void => {
    if (!this.initialized || this.disposed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      void this.flush().catch(this.onError);
    });
  };

  setVisible(visible: boolean): Promise<void> {
    this.visible = visible;
    return this.flush();
  }

  setActiveGroupId(groupId: string | null): Promise<void> {
    this.activeGroupId = groupId;
    return this.flush();
  }

  setMultiSlots(provider: MultiSlotProvider | null, container?: HTMLElement | null): Promise<void> {
    this.multiProvider = provider;
    if (this.observedContainer && this.observedContainer !== container) {
      this.observer.unobserve?.(this.observedContainer);
      this.observedContainer = null;
    }
    if (container && this.observedContainer !== container) {
      this.observer.observe(container);
      this.observedContainer = container;
    }
    this.visible = Boolean(provider);
    return this.flush();
  }

  private flush(): Promise<void> {
    if (!this.initialized || this.disposed) return Promise.resolve();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const baseGeometry = this.multiProvider
      ? multiSlotGeometry(
          this.multiProvider().map(item => ({ tabId: item.tabId, rect: item.element.getBoundingClientRect() })),
          (this.observedContainer ?? this.slot).getBoundingClientRect(),
          this.visible,
          viewport,
        )
      : slotGeometry(this.slot.getBoundingClientRect(), this.visible, viewport);
    const geometry: Geometry = this.activeGroupId
      ? { ...baseGeometry, activeGroupId: this.activeGroupId }
      : baseGeometry;
    const key = JSON.stringify(geometry);
    if (key === this.key) return this.pending;
    this.key = key;
    const request = ++this.request;
    // New bounds interrupt the old retry delay. Serialization still waits for an in-flight IPC.
    this.wakeRetry?.();
    this.pending = this.pending.catch(() => undefined).then(() => this.sendLatest(geometry, request));
    return this.pending;
  }

  private async sendLatest(geometry: Geometry, request: number): Promise<void> {
    for (let retry = 0; !this.disposed && request === this.request; retry++) {
      try {
        await this.send({ ...geometry, layoutSeq: ++this.seq });
        return;
      } catch (error) {
        if (this.disposed || request !== this.request) return;
        const busy = !!error && typeof error === 'object' && 'code' in error && error.code === 'workspace_busy';
        if (!!error && typeof error === 'object' && 'code' in error && error.code === 'invalid_layout') this.key = '';
        if (!busy || retry === 3) {
          // Non-transient failures stay cached unless native bounds may need a later refresh.
          // Exhausted busy batches stop here, but a later same-geometry call may recover.
          if (busy) this.key = '';
          throw error;
        }
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer);
            this.wakeRetry = undefined;
            resolve();
          };
          const timer = setTimeout(done, 50);
          this.wakeRetry = done;
        });
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.wakeRetry?.();
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    window.removeEventListener('resize', this.schedule);
  }
}
