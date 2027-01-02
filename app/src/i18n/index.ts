export type UiLanguage = 'zh-CN' | 'en-US';

const ZH_CN = {
  'nav.home': '首页',
  'nav.dashboard': '仪表盘',
  'nav.chat': '对话',
  'nav.groups': '群聊',
  'nav.creative': '创意台',
  'nav.inbox': '收件箱',
  'nav.settings': '设置',
  'nav.mergedPools': '联合工作组',
  'home.title': 'Muse-multiple',
  'home.subtitle': '隔离多账号工作台',
  'settings.title': '设置',
  'settings.language': '界面语言',
  'settings.backgroundPowerSave': '后台省电模式',
  'settings.cloudBrowserH264': '云浏览器 H.264 兼容模式',
  'settings.exportDiagnostics': '导出脱敏诊断包',
  'settings.updateDownload': '下载并验签更新',
  'settings.updateModeDual': 'Ed25519 + SHA-256 双重验签',
  'settings.updateModeSha256': 'SHA-256 校验',
  'switch.videoReady': '切可用视频号',
  'switch.bestQuota': '切可用号',
  'creative.imageWorkbench': '图片工作台',
  'creative.videoWorkbench': '视频工作台',
  'creative.startFrame': '首帧图片',
  'creative.endFrame': '尾帧图片',
  'group.title': '群聊',
  'group.send': '发送',
} as const;

export type I18nKey = keyof typeof ZH_CN;

const EN_US: Record<I18nKey, string> = {
  'nav.home': 'Home',
  'nav.dashboard': 'Dashboard',
  'nav.chat': 'Chats',
  'nav.groups': 'Groups',
  'nav.creative': 'Studio',
  'nav.inbox': 'Inbox',
  'nav.settings': 'Settings',
  'nav.mergedPools': 'Merged Pools',
  'home.title': 'Muse-multiple',
  'home.subtitle': 'Isolated multi-account workspace',
  'settings.title': 'Settings',
  'settings.language': 'Interface Language',
  'settings.backgroundPowerSave': 'Background Power Save',
  'settings.cloudBrowserH264': 'Cloud Browser H.264 Compat',
  'settings.exportDiagnostics': 'Export Redacted Diagnostics',
  'settings.updateDownload': 'Download & Verify Update',
  'settings.updateModeDual': 'Ed25519 + SHA-256 verified',
  'settings.updateModeSha256': 'SHA-256 verified',
  'switch.videoReady': 'Switch Video Account',
  'switch.bestQuota': 'Switch Available',
  'creative.imageWorkbench': 'Image Studio',
  'creative.videoWorkbench': 'Video Studio',
  'creative.startFrame': 'Start Frame',
  'creative.endFrame': 'End Frame',
  'group.title': 'Groups',
  'group.send': 'Send',
};

export function normalizeLanguage(raw: string | undefined | null): UiLanguage {
  return raw === 'en-US' ? 'en-US' : 'zh-CN';
}

export function t(key: I18nKey, lang: UiLanguage | string | undefined = 'zh-CN'): string {
  const dict = normalizeLanguage(lang) === 'en-US' ? EN_US : ZH_CN;
  return dict[key];
}

export const I18N_DICTIONARIES = { 'zh-CN': ZH_CN, 'en-US': EN_US } as const;
