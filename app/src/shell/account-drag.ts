import type { AccountDropTarget } from './account-folders';

const DRAG_THRESHOLD_PX = 5;

export interface AccountDragOptions {
  canDrag: () => boolean;
  hasFolders: () => boolean;
  onDrop: (movedId: string, target: AccountDropTarget) => void;
  onKeyboardMove: (accountId: string, direction: 'up' | 'down') => void;
}

interface ActiveDrag {
  pointerId: number;
  movedId: string;
  startX: number;
  startY: number;
  dragging: boolean;
  target: AccountDropTarget | null;
  sourceEl: HTMLElement;
}

export function attachAccountDrag(sidebar: HTMLElement, options: AccountDragOptions): { dispose(): void } {
  const controller = new AbortController();
  const signal = controller.signal;
  let state: ActiveDrag | null = null;
  let suppressNextClick = false;

  function clearIndicators() {
    delete sidebar.dataset.reordering;
    sidebar.querySelectorAll('[data-dragging]').forEach(el => el.removeAttribute('data-dragging'));
    sidebar.querySelectorAll('[data-drop-position]').forEach(el => el.removeAttribute('data-drop-position'));
    sidebar.querySelectorAll('[data-drop-folder]').forEach(el => el.removeAttribute('data-drop-folder'));
    sidebar.querySelectorAll('[data-drop-root]').forEach(el => el.removeAttribute('data-drop-root'));
  }

  function finish(commit: boolean) {
    if (!state) return;
    const current = state;
    state = null;
    try {
      if (current.sourceEl.hasPointerCapture?.(current.pointerId)) {
        current.sourceEl.releasePointerCapture(current.pointerId);
      }
    } catch {
      // Ignore synthetic environments without pointer capture.
    }
    clearIndicators();
    if (current.dragging) {
      suppressNextClick = true;
      window.setTimeout(() => { suppressNextClick = false; }, 0);
      if (commit && current.target) {
        options.onDrop(current.movedId, current.target);
      }
    }
  }

  function resolveTarget(clientX: number, clientY: number, movedId: string): AccountDropTarget | null {
    const hit = document.elementFromPoint?.(clientX, clientY);
    if (!hit || !sidebar.contains(hit)) return null;

    const folderHeader = hit.closest<HTMLElement>('.sidebar-folder-header[data-folder]');
    if (folderHeader?.dataset.folder) {
      folderHeader.setAttribute('data-drop-folder', 'true');
      return { kind: 'folder', folderName: folderHeader.dataset.folder };
    }

    const item = hit.closest<HTMLElement>('.account-item[data-id]');
    if (item?.dataset.id) {
      if (item.dataset.id === movedId) return null;
      const rect = item.getBoundingClientRect();
      const position: 'before' | 'after' = clientY < rect.top + rect.height / 2 ? 'before' : 'after';
      item.setAttribute('data-drop-position', position);
      return { kind: 'account', targetId: item.dataset.id, position };
    }

    const list = hit.closest<HTMLElement>('#account-list');
    if (list && options.hasFolders()) {
      const folderBody = hit.closest<HTMLElement>('.sidebar-folder[data-folder]');
      if (folderBody?.dataset.folder) {
        folderBody.querySelector('.sidebar-folder-header')?.setAttribute('data-drop-folder', 'true');
        return { kind: 'folder', folderName: folderBody.dataset.folder };
      }
      list.setAttribute('data-drop-root', 'true');
      return { kind: 'root-end' };
    }
    return null;
  }

  sidebar.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !options.canDrag()) return;
    const origin = event.target as Element | null;
    if (!origin) return;
    if (origin.closest('.account-menu-trigger, .sidebar-folder-menu-trigger, .sidebar-folder-toggle, input, textarea')) return;
    const item = origin.closest<HTMLElement>('.account-item[data-id]');
    if (!item?.dataset.id) return;
    state = {
      pointerId: event.pointerId,
      movedId: item.dataset.id,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      target: null,
      sourceEl: item,
    };
  }, { signal });

  sidebar.addEventListener('pointermove', event => {
    if (!state || event.pointerId !== state.pointerId) return;
    if (!state.dragging) {
      const distance = Math.hypot(event.clientX - state.startX, event.clientY - state.startY);
      if (distance < DRAG_THRESHOLD_PX) return;
      state.dragging = true;
      sidebar.dataset.reordering = 'true';
      state.sourceEl.setAttribute('data-dragging', 'true');
      try {
        state.sourceEl.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore synthetic environments without pointer capture.
      }
    }
    event.preventDefault();
    clearIndicators();
    sidebar.dataset.reordering = 'true';
    state.sourceEl.setAttribute('data-dragging', 'true');
    state.target = resolveTarget(event.clientX, event.clientY, state.movedId);
  }, { signal });

  sidebar.addEventListener('pointerup', event => {
    if (!state || event.pointerId !== state.pointerId) return;
    finish(true);
  }, { signal });

  sidebar.addEventListener('pointercancel', event => {
    if (!state || event.pointerId !== state.pointerId) return;
    finish(false);
  }, { signal });

  sidebar.addEventListener('click', event => {
    if (!suppressNextClick) return;
    suppressNextClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true, signal });

  sidebar.addEventListener('keydown', event => {
    if (event.key === 'Escape' && state) {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
      return;
    }
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !options.canDrag()) return;
    const row = (event.target as Element | null)?.closest<HTMLElement>('.account-row[data-id]');
    if (!row?.dataset.id) return;
    event.preventDefault();
    options.onKeyboardMove(row.dataset.id, event.key === 'ArrowUp' ? 'up' : 'down');
  }, { signal });

  window.addEventListener('blur', () => finish(false), { signal });

  return {
    dispose() {
      finish(false);
      controller.abort();
    },
  };
}
