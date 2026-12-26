// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachAccountDrag } from './account-drag';

function createPointer(type: string, init: Partial<PointerEventInit> & { pointerId?: number } = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(event, {
    button: { value: init.button ?? 0 },
    pointerId: { value: init.pointerId ?? 1 },
    clientX: { value: init.clientX ?? 0 },
    clientY: { value: init.clientY ?? 0 },
  });
  return event;
}

describe('attachAccountDrag', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function setup(overrides: { canDrag?: boolean; hasFolders?: boolean } = {}) {
    document.body.innerHTML = `
      <aside class="sidebar">
        <div id="account-list" class="accounts">
          <section class="sidebar-folder" data-folder="工作">
            <div class="sidebar-folder-header" data-folder="工作">
              <button class="sidebar-folder-toggle">工作</button>
              <button class="sidebar-folder-menu-trigger">...</button>
            </div>
          </section>
          <div class="account-item" data-id="a"><button class="account-row" data-id="a">A</button><button class="account-menu-trigger">...</button></div>
          <div class="account-item" data-id="b"><button class="account-row" data-id="b">B</button><button class="account-menu-trigger">...</button></div>
        </div>
      </aside>
    `;
    const sidebar = document.querySelector<HTMLElement>('.sidebar')!;
    const itemA = document.querySelector<HTMLElement>('.account-item[data-id="a"]')!;
    const itemB = document.querySelector<HTMLElement>('.account-item[data-id="b"]')!;
    const folderHeader = document.querySelector<HTMLElement>('.sidebar-folder-header[data-folder="工作"]')!;
    vi.spyOn(itemB, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 40, bottom: 140, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}) });

    const onDrop = vi.fn();
    const onKeyboardMove = vi.fn();
    const controller = attachAccountDrag(sidebar, {
      canDrag: () => overrides.canDrag ?? true,
      hasFolders: () => overrides.hasFolders ?? true,
      onDrop,
      onKeyboardMove,
    });
    return { sidebar, itemA, itemB, folderHeader, onDrop, onKeyboardMove, controller };
  }

  it('ignores sub-threshold movement so clicks still select accounts', () => {
    const { itemA, onDrop, controller } = setup();
    const rowA = itemA.querySelector<HTMLElement>('.account-row')!;
    rowA.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 10 }));
    rowA.dispatchEvent(createPointer('pointermove', { clientX: 12, clientY: 11 }));
    rowA.dispatchEvent(createPointer('pointerup', { clientX: 12, clientY: 11 }));
    expect(onDrop).not.toHaveBeenCalled();

    const click = vi.fn();
    rowA.addEventListener('click', click);
    rowA.click();
    expect(click).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('commits account reorder after passing drag threshold and suppresses the synthetic click', () => {
    const { sidebar, itemA, itemB, onDrop, controller } = setup();
    const rowA = itemA.querySelector<HTMLElement>('.account-row')!;
    document.elementFromPoint = vi.fn().mockReturnValue(itemB);

    rowA.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 50 }));
    rowA.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 130 }));
    expect(sidebar.dataset.reordering).toBe('true');
    expect(itemA.getAttribute('data-dragging')).toBe('true');
    expect(itemB.getAttribute('data-drop-position')).toBe('after');

    rowA.dispatchEvent(createPointer('pointerup', { clientX: 10, clientY: 130 }));
    expect(onDrop).toHaveBeenCalledWith('a', { kind: 'account', targetId: 'b', position: 'after' });
    expect(sidebar.dataset.reordering).toBeUndefined();

    const click = vi.fn();
    rowA.addEventListener('click', click);
    rowA.click();
    expect(click).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('supports dropping onto folder header and cancelling with Escape', () => {
    const { itemA, folderHeader, onDrop, controller } = setup();
    document.elementFromPoint = vi.fn().mockReturnValue(folderHeader);

    itemA.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 50 }));
    itemA.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 20 }));
    expect(folderHeader.getAttribute('data-drop-folder')).toBe('true');

    itemA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onDrop).not.toHaveBeenCalled();
    expect(folderHeader.getAttribute('data-drop-folder')).toBeNull();

    itemA.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 50 }));
    itemA.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 20 }));
    itemA.dispatchEvent(createPointer('pointerup', { clientX: 10, clientY: 20 }));
    expect(onDrop).toHaveBeenCalledWith('a', { kind: 'folder', folderName: '工作' });
    controller.dispose();
  });

  it('disables dragging and keyboard reorder when canDrag is false and supports Alt+Arrow keys when enabled', () => {
    const disabled = setup({ canDrag: false });
    const rowDisabled = disabled.itemA.querySelector<HTMLElement>('.account-row')!;
    rowDisabled.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
    rowDisabled.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 10 }));
    rowDisabled.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 120 }));
    rowDisabled.dispatchEvent(createPointer('pointerup', { clientX: 10, clientY: 120 }));
    expect(disabled.onKeyboardMove).not.toHaveBeenCalled();
    expect(disabled.onDrop).not.toHaveBeenCalled();
    disabled.controller.dispose();

    const enabled = setup({ canDrag: true });
    const row = enabled.itemA.querySelector<HTMLElement>('.account-row')!;
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    expect(enabled.onKeyboardMove).toHaveBeenNthCalledWith(1, 'a', 'down');
    expect(enabled.onKeyboardMove).toHaveBeenNthCalledWith(2, 'a', 'up');
    enabled.controller.dispose();
  });

  it('handles folder body drop, root-end drop, pointercancel, blur and ignored triggers', () => {
    const { sidebar, itemA, onDrop, controller } = setup({ hasFolders: true });
    const list = sidebar.querySelector<HTMLElement>('#account-list')!;
    const folderBody = sidebar.querySelector<HTMLElement>('.sidebar-folder[data-folder="工作"]')!;

    // Menu trigger must not initiate drag.
    const menuBtn = itemA.querySelector<HTMLElement>('.account-menu-trigger')!;
    menuBtn.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 10 }));
    menuBtn.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 90 }));
    menuBtn.dispatchEvent(createPointer('pointerup', { clientX: 10, clientY: 90 }));
    expect(onDrop).not.toHaveBeenCalled();

    // Drop on folder body -> folder target.
    document.elementFromPoint = vi.fn().mockReturnValue(folderBody);
    itemA.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 50 }));
    itemA.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 30 }));
    itemA.dispatchEvent(createPointer('pointerup', { clientX: 10, clientY: 30 }));
    expect(onDrop).toHaveBeenLastCalledWith('a', { kind: 'folder', folderName: '工作' });

    // Drop on empty list area -> root-end.
    document.elementFromPoint = vi.fn().mockReturnValue(list);
    itemA.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 50 }));
    itemA.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 200 }));
    expect(list.getAttribute('data-drop-root')).toBe('true');
    itemA.dispatchEvent(createPointer('pointerup', { clientX: 10, clientY: 200 }));
    expect(onDrop).toHaveBeenLastCalledWith('a', { kind: 'root-end' });

    // pointercancel and blur abort without calling onDrop.
    const calls = onDrop.mock.calls.length;
    itemA.dispatchEvent(createPointer('pointerdown', { clientX: 10, clientY: 50 }));
    itemA.dispatchEvent(createPointer('pointermove', { clientX: 10, clientY: 200 }));
    itemA.dispatchEvent(createPointer('pointercancel', { clientX: 10, clientY: 200 }));
    window.dispatchEvent(new Event('blur'));
    expect(onDrop).toHaveBeenCalledTimes(calls);
    controller.dispose();
  });
});
