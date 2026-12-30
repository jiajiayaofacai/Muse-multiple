// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { buildCommandPaletteItems, createCommandPalette, filterCommandPaletteItems } from './command-palette';

const snapshot = (): WorkspaceSnapshot => ({
  revision: 1,
  accounts: [
    { id: 'acc-1', name: 'Alpha', accountIdentifier: 'alpha@example.test', note: '主力', lastUsedAt: 10 },
    { id: 'acc-2', name: 'Beta', accountIdentifier: 'beta@example.test', note: '', lastUsedAt: 5, hibernated: true },
  ],
  tabs: [],
  runtimes: [
    { accountId: 'acc-1', lifecycle: 'active', sessionStatus: 'confirmed', activeTabId: null, protectionReasons: [] },
  ],
  diagnostics: [],
  activeAccountId: 'acc-1',
  gateStatus: 'synthetic',
  settings: { closeBehavior: 'exit', theme: 'light', uiZoomPercent: 100, webZoomPercent: 100, autoSleepMinutes: 15, proxy: { enabled: false, scheme: 'http', host: '', port: 0 } },
});

describe('command-palette', () => {
  it('构建四类分组条目且在无账号/离线时仍包含页面与基础动作', () => {
    const items = buildCommandPaletteItems({
      snapshot: snapshot(),
      groups: [{ id: 'g-1', name: '研发群', members: [{ accountId: 'acc-1', role: '' }], sharedContext: '', createdAt: 1, updatedAt: 1 }],
      ready: true,
      sidebarCompact: false,
      consoleOpen: false,
      hasHighMemoryIdle: true,
      resolvedTheme: 'light',
    });
    expect(items.some(i => i.category === 'account' && i.id === 'account:acc-1')).toBe(true);
    expect(items.some(i => i.category === 'account' && i.badge === '休眠')).toBe(true);
    expect(items.some(i => i.category === 'group' && i.id === 'group:g-1')).toBe(true);
    expect(items.some(i => i.category === 'page' && i.id === 'page:dashboard')).toBe(true);
    expect(items.some(i => i.category === 'action' && i.id === 'action:sleep-high-memory-accounts')).toBe(true);

    const offline = buildCommandPaletteItems({
      snapshot: null,
      groups: [],
      ready: false,
      sidebarCompact: true,
      consoleOpen: true,
      hasHighMemoryIdle: false,
      resolvedTheme: 'dark',
    });
    expect(offline.some(i => i.category === 'page' && i.id === 'page:settings')).toBe(true);
    expect(offline.some(i => i.id === 'action:toggle-theme' && i.title.includes('浅色 D'))).toBe(true);
    expect(offline.some(i => i.id === 'action:run-account-audit')).toBe(false);
  });

  it('按标题前缀优先过滤且不区分大小写', () => {
    const items = buildCommandPaletteItems({
      snapshot: snapshot(),
      groups: [],
      ready: true,
      sidebarCompact: false,
      consoleOpen: false,
      hasHighMemoryIdle: false,
      resolvedTheme: 'light',
    });
    expect(filterCommandPaletteItems(items, 'alpha')[0]?.id).toBe('account:acc-1');
    expect(filterCommandPaletteItems(items, '仪表盘')[0]?.id).toBe('page:dashboard');
    expect(filterCommandPaletteItems(items, 'not-found-xyz')).toEqual([]);
  });

  it('打开前隐藏原生视图、Esc 与执行均恢复视图并安全转义文本', async () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const beforeOpen = vi.fn(async () => {});
    const afterClose = vi.fn();
    const onExecute = vi.fn();
    const palette = createCommandPalette({
      parent,
      getItems: () => [
        { id: 'page:dashboard', category: 'page', title: '<img src=x onerror=alert(1)>', subtitle: '安全转义测试', keywords: 'dash' },
        { id: 'page:settings', category: 'page', title: '设置', subtitle: '偏好', keywords: 'set' },
      ],
      onExecute,
      canOpen: () => true,
      beforeOpen,
      afterClose,
    });
    // happy-dom lacks full dialog modal methods
    if (!palette.element.showModal) {
      palette.element.showModal = function () { this.setAttribute('open', ''); };
    }
    if (!palette.element.close) {
      palette.element.close = function () { this.removeAttribute('open'); };
    }
    await palette.open();
    expect(beforeOpen).toHaveBeenCalledTimes(1);
    expect(palette.isOpen()).toBe(true);
    expect(palette.element.querySelector('img')).toBeNull();
    expect(palette.element.textContent).toContain('<img src=x onerror=alert(1)>');

    palette.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    palette.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onExecute).toHaveBeenCalledWith('page:settings');
    expect(afterClose).toHaveBeenCalledTimes(1);

    await palette.open();
    palette.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(afterClose).toHaveBeenCalledTimes(2);

    await palette.open();
    palette.element.querySelector<HTMLInputElement>('.command-palette-input')!.value = '不存在的项';
    palette.element.querySelector<HTMLInputElement>('.command-palette-input')!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(palette.element.querySelector('.command-palette-empty')).not.toBeNull();
    palette.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    palette.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    palette.element.querySelector<HTMLInputElement>('.command-palette-input')!.value = '设置';
    palette.element.querySelector<HTMLInputElement>('.command-palette-input')!.dispatchEvent(new Event('input', { bubbles: true }));
    palette.element.querySelector<HTMLButtonElement>('[data-palette-id="page:settings"]')!.click();
    expect(onExecute).toHaveBeenCalledTimes(2);

    await palette.toggle();
    expect(palette.isOpen()).toBe(true);
    await palette.toggle();
    expect(palette.isOpen()).toBe(false);

    await palette.open();
    palette.element.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(palette.isOpen()).toBe(false);
    await palette.open();
    palette.element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(palette.isOpen()).toBe(false);
    palette.dispose();
    parent.remove();
  });
});
