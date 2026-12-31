import { version } from '../../src-tauri/tauri.conf.json';

const latest = 'https://api.github.com/repos/jiajiayaofacai/Muse-multiple/releases/latest';
const stableTag = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export type ReleaseCheckStatus = 'up-to-date' | 'update-available' | 'ahead' | 'unavailable';

export interface ReleaseCheckResult {
  status: ReleaseCheckStatus;
  currentVersion: string;
  latestTag?: string;
  publishedAt?: string;
  highlights: string[];
  hasChecksums: boolean;
  summary: string;
}

function stripMarkdownDecorators(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/[`*_~>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractReleaseHighlights(body: unknown, maxItems = 4, maxLen = 120): string[] {
  if (typeof body !== 'string' || !body.trim()) return [];
  const items: string[] = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('---')) continue;
    const bullet = trimmed.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (!bullet) continue;
    const clean = stripMarkdownDecorators(bullet[1]);
    if (!clean) continue;
    items.push(clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean);
    if (items.length >= maxItems) break;
  }
  return items;
}

export async function checkLatestReleaseInfo(): Promise<ReleaseCheckResult> {
  const unavailable = (summary: string): ReleaseCheckResult => ({
    status: 'unavailable',
    currentVersion: version,
    highlights: [],
    hasChecksums: false,
    summary,
  });
  try {
    const response = await fetch(latest, {
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404) return unavailable(`未找到公开的正式版本（本机 ${version}）。`);
    if (response.status === 403 || response.status === 429) return unavailable('GitHub 暂时限制访问，请稍后重试。');
    if (!response.ok) return unavailable(`检查失败（HTTP ${response.status}），请稍后重试。`);
    const release = await response.json();
    const tag = release?.tag_name;
    const remote = typeof tag === 'string' && tag.length <= 128 && stableTag.exec(tag);
    const local = stableTag.exec(version);
    if (!remote || !local || release.draft !== false || release.prerelease !== false) {
      return unavailable('无法比较正式版本号，请查看发布页。');
    }
    const publishedAt = typeof release.published_at === 'string' && release.published_at.length <= 40
      ? release.published_at
      : undefined;
    const hasChecksums = Array.isArray(release.assets)
      && release.assets.some((asset: unknown) => Boolean(asset && typeof asset === 'object' && (asset as { name?: unknown }).name === 'SHA256SUMS.txt'));
    const highlights = extractReleaseHighlights(release.body);
    for (let i = 1; i <= 3; i++) {
      const delta = BigInt(remote[i]) - BigInt(local[i]);
      if (delta > 0n) {
        return {
          status: 'update-available',
          currentVersion: version,
          latestTag: tag,
          publishedAt,
          highlights,
          hasChecksums,
          summary: `发现新版本 ${tag}（本机 ${version}），可前往发布页下载。`,
        };
      }
      if (delta < 0n) {
        return {
          status: 'ahead',
          currentVersion: version,
          latestTag: tag,
          publishedAt,
          highlights,
          hasChecksums,
          summary: `本机 ${version} 高于最新公开正式版 ${tag}。`,
        };
      }
    }
    return {
      status: 'up-to-date',
      currentVersion: version,
      latestTag: tag,
      publishedAt,
      highlights,
      hasChecksums,
      summary: `已是最新正式版（${version}）。`,
    };
  } catch {
    return unavailable('未能完成更新检查，请检查网络后重试。');
  }
}

export async function checkLatestRelease(): Promise<string> {
  return (await checkLatestReleaseInfo()).summary;
}
