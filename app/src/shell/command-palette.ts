import type { CollaborationGroup } from '../../contracts/feature-expansion';
import type { WorkspaceSnapshot } from '../../contracts/workspace';
import { accountLabel, displayAccountIdentifier, formatQuotaDisplay } from '../features/workspace-state';
import { escapeHtml as esc, icon } from '../ui/markup';

export type CommandPaletteCategory = 'account' | 'group' | 'page' | 'action';

export interface CommandPaletteItem {
  id: string;
  category: CommandPaletteCategory;
  title: string;
  subtitle: string;
  keywords: string;
  badge?: string;
}

export interface CommandPaletteBuildInput {
  snapshot: WorkspaceSnapshot | null;
  groups: readonly CollaborationGroup[];
  ready: boolean;
  sidebarCompact: boolean;
  consoleOpen: boolean;
  hasHighMemoryIdle: boolean;
  resolvedTheme: 'light' | 'dark';
}

const CATEGORY_ORDER: readonly CommandPaletteCategory[] = ['account', 'group', 'page', 'action'];
const CATEGORY_LABELS: Record<CommandPaletteCategory, string> = {
  account: '账号',
  group: '群聊',
  page: '页面',
  action: '快捷动作',
};

const PAGE_ENTRIES: ReadonlyArray<{ id: string; title: string; subtitle: string; keywords: string }> = [
  { id: 'page:home', title: '首页', subtitle: '工作空间总览与最近使用', keywords: 'home overview shouye' },
  { id: 'page:dashboard', title: '仪表盘', subtitle: '状态汇总、一键体检与内存占用', keywords: 'dashboard health memory audit yibiaopan' },
  { id: 'page:creative-image', title: '图片工作台', subtitle: '创意图片生成与参考图', keywords: 'image studio tupian' },
  { id: 'page:creative-video', title: '视频工作台', subtitle: '创意视频生成与冷却策略', keywords: 'video studio shipin' },
  { id: 'page:video-canvas', title: '视频画布', subtitle: '无限画布与节点串联', keywords: 'canvas huabu' },
  { id: 'page:creative-library', title: '创意素材库', subtitle: '本地提示词与媒体收藏', keywords: 'library sucai' },
  { id: 'page:proxy-pools', title: '代理池', subtitle: '线路绑定与延迟探测', keywords: 'proxy network daili' },
  { id: 'page:account-organizer', title: '账号整理', subtitle: '标签、分组、置顶与排序', keywords: 'organize sort tag zhengli' },
  { id: 'page:task-history', title: '任务历史', subtitle: '本机下载与创意任务记录', keywords: 'history lishi' },
  { id: 'page:local-queue', title: '本机定时队列', subtitle: '运行期定时任务管理', keywords: 'queue schedule dingShi' },
  { id: 'page:groups', title: '协作组', subtitle: '共享知识背景与分工', keywords: 'collaboration xiezuo' },
  { id: 'page:device-transfer', title: '设备迁移', subtitle: '工作数据配对与迁移', keywords: 'transfer migration qianyi' },
  { id: 'page:settings', title: '设置', subtitle: '外观、代理、巡检与更新', keywords: 'settings update shezhi' },
];

export function buildCommandPaletteItems(input: CommandPaletteBuildInput): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = [];
  const { snapshot, groups, ready, sidebarCompact, consoleOpen, hasHighMemoryIdle, resolvedTheme } = input;

  if (snapshot && ready) {
    for (const account of snapshot.accounts) {
      const runtime = snapshot.runtimes.find(rt => rt.accountId === account.id);
      const label = accountLabel(account);
      const identifier = displayAccountIdentifier(account);
      const quotaText = runtime?.quota ? formatQuotaDisplay(runtime.quota) : '';
      const groupName = account.groupName?.trim() ?? '';
      items.push({
        id: `account:${account.id}`,
        category: 'account',
        title: label,
        subtitle: [identifier && identifier !== label ? identifier : '', groupName, quotaText].filter(Boolean).join(' · ') || '打开账号工作区',
        keywords: `${label} ${identifier} ${account.note} ${groupName} ${(account.tags ?? []).join(' ')}`,
        badge: account.hibernated ? '休眠' : runtime?.lifecycle === 'active' ? '当前' : undefined,
      });
    }

    for (const group of groups) {
      items.push({
        id: `group:${group.id}`,
        category: 'group',
        title: group.name,
        subtitle: `${group.members.length} 位成员 · 微信群单流群聊`,
        keywords: `${group.name} ${group.sharedContext} group qunliao`,
        badge: '群聊',
      });
    }
  }

  for (const page of PAGE_ENTRIES) {
    items.push({ ...page, category: 'page' });
  }

  const actions: Array<{ id: string; title: string; subtitle: string; keywords: string; show: boolean }> = [
    {
      id: 'action:toggle-theme',
      title: resolvedTheme === 'light' ? '切换到深曜 B 主题' : '切换到浅色 D 主题',
      subtitle: '即时切换工作台明暗视觉方案',
      keywords: 'theme dark light zhuti b d',
      show: true,
    },
    {
      id: 'action:toggle-sidebar',
      title: sidebarCompact ? '展开账号栏' : '收起为头像条',
      subtitle: '切换侧栏紧凑模式',
      keywords: 'sidebar collapse rail celan',
      show: true,
    },
    {
      id: 'action:toggle-console',
      title: consoleOpen ? '收起诊断控制台' : '打开诊断控制台',
      subtitle: '查看原生安全诊断与操作审计',
      keywords: 'console logs audit kongzhitai rizhi',
      show: true,
    },
    {
      id: 'action:open-task-inbox',
      title: '打开任务收件箱',
      subtitle: '查看跨账号未读回复、审批卡片与下载提醒',
      keywords: 'inbox unread notifications shoujianxiang weidu',
      show: true,
    },
    {
      id: 'action:mark-all-inbox-read',
      title: '收件箱全部标已读',
      subtitle: '清空所有未读红点与角标',
      keywords: 'inbox read clear yidu',
      show: true,
    },
    {
      id: 'action:run-account-audit',
      title: '一键体检',
      subtitle: '聚合会话、冷却、代理与内存状态',
      keywords: 'audit health check tijian',
      show: ready,
    },
    {
      id: 'action:batch-probe-accounts',
      title: '批量巡检已打开账号',
      subtitle: '并行探测就绪 Muse 主站账号',
      keywords: 'probe batch xunjian',
      show: ready,
    },
    {
      id: 'action:refresh-all-quotas',
      title: '刷新全部额度',
      subtitle: '并行刷新已打开账号双层额度',
      keywords: 'quota refresh edu',
      show: ready,
    },
    {
      id: 'action:refresh-memory-metrics',
      title: '刷新 WebView2 内存占用',
      subtitle: '按需采样当前应用进程树',
      keywords: 'memory ram webview neicun',
      show: ready,
    },
    {
      id: 'action:sleep-high-memory-accounts',
      title: '一键休眠高占用空闲账号',
      subtitle: '释放高占用后台视图，保留登录资料',
      keywords: 'sleep hibernate memory xiumian',
      show: ready && hasHighMemoryIdle,
    },
    {
      id: 'action:add-account',
      title: '新增账号',
      subtitle: '创建独立本地账号档案',
      keywords: 'add account xinzeng zhanghao',
      show: ready,
    },
    {
      id: 'action:create-group',
      title: '新建分组',
      subtitle: '在侧栏创建账号文件夹',
      keywords: 'folder group fenzu',
      show: ready,
    },
    {
      id: 'action:create-group-room',
      title: '新建群聊',
      subtitle: '创建微信群单流多账号群聊',
      keywords: 'group chat room qunliao',
      show: ready,
    },
  ];

  for (const act of actions) {
    if (!act.show) continue;
    items.push({
      id: act.id,
      category: 'action',
      title: act.title,
      subtitle: act.subtitle,
      keywords: act.keywords,
    });
  }

  return items;
}

export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
): CommandPaletteItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  const scored: Array<{ item: CommandPaletteItem; score: number }> = [];
  for (const item of items) {
    const titleLower = item.title.toLowerCase();
    const hay = `${titleLower}\n${item.subtitle.toLowerCase()}\n${item.keywords.toLowerCase()}`;
    if (!hay.includes(q)) continue;
    const score = titleLower.startsWith(q) ? 0 : titleLower.includes(q) ? 1 : 2;
    scored.push({ item, score });
  }
  scored.sort((a, b) => a.score - b.score || CATEGORY_ORDER.indexOf(a.item.category) - CATEGORY_ORDER.indexOf(b.item.category));
  return scored.map(entry => entry.item);
}

export interface CommandPaletteOptions {
  parent: HTMLElement;
  getItems: () => CommandPaletteItem[];
  onExecute: (id: string) => void | Promise<void>;
  canOpen: () => boolean;
  beforeOpen: () => Promise<void>;
  afterClose: () => void;
}

export interface CommandPaletteController {
  element: HTMLDialogElement;
  open: () => Promise<void>;
  close: (restoreFocus?: boolean) => void;
  toggle: () => Promise<void>;
  isOpen: () => boolean;
  dispose: () => void;
}

export function createCommandPalette(options: CommandPaletteOptions): CommandPaletteController {
  const dialog = document.createElement('dialog');
  dialog.className = 'command-palette';
  dialog.setAttribute('aria-label', '快捷命令面板');
  dialog.innerHTML = `<div class="command-palette-panel" role="document">
    <div class="command-palette-search">${icon('search')}<input type="text" class="command-palette-input" aria-label="搜索账号、群聊、页面或快捷动作" placeholder="输入账号、群聊、页面或动作…" autocomplete="off" spellcheck="false"><kbd class="search-kbd" aria-hidden="true">Esc</kbd></div>
    <div class="command-palette-list" role="listbox" aria-label="命令结果"></div>
    <footer class="command-palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 执行</span><span><kbd>Esc</kbd> 关闭</span></footer>
  </div>`;
  options.parent.append(dialog);

  const input = dialog.querySelector<HTMLInputElement>('.command-palette-input')!;
  const listEl = dialog.querySelector<HTMLElement>('.command-palette-list')!;
  let opening = false;
  let allItems: CommandPaletteItem[] = [];
  let visibleItems: CommandPaletteItem[] = [];
  let activeIndex = 0;
  let returnFocus: HTMLElement | null = null;
  let disposed = false;

  const isOpen = (): boolean => dialog.open || opening;

  const renderList = (): void => {
    visibleItems = filterCommandPaletteItems(allItems, input.value);
    if (activeIndex >= visibleItems.length) activeIndex = Math.max(0, visibleItems.length - 1);
    if (!visibleItems.length) {
      listEl.innerHTML = '<p class="command-palette-empty">没有匹配的账号、群聊、页面或动作</p>';
      return;
    }
    const html: string[] = [];
    let lastCategory: CommandPaletteCategory | null = null;
    visibleItems.forEach((item, idx) => {
      if (item.category !== lastCategory) {
        lastCategory = item.category;
        html.push(`<div class="command-palette-group">${esc(CATEGORY_LABELS[item.category])}</div>`);
      }
      const selected = idx === activeIndex;
      html.push(`<button type="button" role="option" aria-selected="${selected}" class="command-palette-item${selected ? ' active' : ''}" data-palette-id="${esc(item.id)}" data-palette-idx="${idx}">
        <span class="command-palette-item-copy"><strong>${esc(item.title)}</strong><small>${esc(item.subtitle)}</small></span>
        ${item.badge ? `<span class="command-palette-badge">${esc(item.badge)}</span>` : ''}
      </button>`);
    });
    listEl.innerHTML = html.join('');
    const activeEl = listEl.querySelector<HTMLElement>('.command-palette-item.active');
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  };

  const close = (restoreFocus = true): void => {
    if (!dialog.open) return;
    dialog.close();
    if (restoreFocus && returnFocus?.isConnected) {
      returnFocus.focus();
    }
    returnFocus = null;
    options.afterClose();
  };

  const executeItem = (id: string): void => {
    close(false);
    void options.onExecute(id);
  };

  const open = async (): Promise<void> => {
    if (disposed || dialog.open || opening || !options.canOpen()) return;
    opening = true;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      await options.beforeOpen();
      if (disposed) return;
      allItems = options.getItems();
      input.value = '';
      activeIndex = 0;
      renderList();
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      input.focus();
    } finally {
      opening = false;
    }
  };

  const toggle = async (): Promise<void> => {
    if (dialog.open) close(true);
    else await open();
  };

  const onInput = (): void => {
    activeIndex = 0;
    renderList();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      if (!visibleItems.length) return;
      event.preventDefault();
      activeIndex = (activeIndex + 1) % visibleItems.length;
      renderList();
    } else if (event.key === 'ArrowUp') {
      if (!visibleItems.length) return;
      event.preventDefault();
      activeIndex = (activeIndex - 1 + visibleItems.length) % visibleItems.length;
      renderList();
    } else if (event.key === 'Enter') {
      const target = visibleItems[activeIndex];
      if (!target) return;
      event.preventDefault();
      executeItem(target.id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    }
  };

  const onClick = (event: MouseEvent): void => {
    if (event.target === dialog) {
      close(true);
      return;
    }
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-palette-id]');
    if (!button?.dataset.paletteId) return;
    executeItem(button.dataset.paletteId);
  };

  const onCancel = (event: Event): void => {
    event.preventDefault();
    close(true);
  };

  input.addEventListener('input', onInput);
  dialog.addEventListener('keydown', onKeyDown);
  dialog.addEventListener('click', onClick);
  dialog.addEventListener('cancel', onCancel);

  return {
    element: dialog,
    open,
    close,
    toggle,
    isOpen,
    dispose() {
      disposed = true;
      input.removeEventListener('input', onInput);
      dialog.removeEventListener('keydown', onKeyDown);
      dialog.removeEventListener('click', onClick);
      dialog.removeEventListener('cancel', onCancel);
      dialog.remove();
    },
  };
}
