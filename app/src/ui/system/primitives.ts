import { escapeHtml as esc, icon } from '../markup';

export type HubId = 'creative' | 'tools';

export interface HubTabDef {
  action: string;
  label: string;
  glyph: Parameters<typeof icon>[0];
  title: string;
}

export const CREATIVE_HUB_TABS: readonly HubTabDef[] = [
  { action: 'creative-image', label: '图片工作台', glyph: 'image', title: '图片生成工作台' },
  { action: 'creative-video', label: '视频工作台', glyph: 'video', title: '视频生成工作台' },
  { action: 'video-canvas', label: '视频画布', glyph: 'canvas', title: '无限节点视频画布' },
  { action: 'creative-library', label: '创意素材库', glyph: 'bookmark', title: '本机提示词与素材收藏' },
];

export const TOOLS_HUB_TABS: readonly HubTabDef[] = [
  { action: 'account-organizer', label: '账号整理', glyph: 'sliders', title: '标签、分组、置顶与排序' },
  { action: 'task-history', label: '任务历史', glyph: 'history', title: '本机任务与下载记录' },
  { action: 'local-queue', label: '本机定时队列', glyph: 'clock', title: '应用运行期间的一次性队列' },
  { action: 'groups', label: '协作组', glyph: 'groups', title: '共享背景与成员分工' },
  { action: 'device-transfer', label: '设备迁移', glyph: 'transfer', title: '加密迁移本机工作数据' },
];

export function renderHubTabs(hub: HubId, activeAction: string): string {
  const tabs = hub === 'creative' ? CREATIVE_HUB_TABS : TOOLS_HUB_TABS;
  return `<div class="hub-tabs-inner">${tabs.map(tab => {
    const active = tab.action === activeAction;
    return `<button type="button" class="hub-tab${active ? ' active' : ''}" data-action="${tab.action}" title="${esc(tab.title)}" aria-current="${active ? 'page' : 'false'}">${icon(tab.glyph)}<span>${esc(tab.label)}</span></button>`;
  }).join('')}</div>`;
}

export function renderDisclosure(summary: string, bodyHtml: string): string {
  return `<details class="ds-disclosure"><summary>${icon('shield')}<span>${esc(summary)}</span></summary><div class="ds-disclosure-body">${bodyHtml}</div></details>`;
}
