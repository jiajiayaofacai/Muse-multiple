import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../src-tauri/tauri.conf.json';
import { checkLatestRelease, checkLatestReleaseInfo, extractReleaseHighlights } from './update';

vi.mock('../../src-tauri/tauri.conf.json', () => ({ default: { version: '1.10.0' }, version: '1.10.0' }));
afterEach(() => vi.unstubAllGlobals());

describe('公开正式版检查', () => {
  it.each([
    ['v1.11.0', '发现新版本'], ['v2.0.0', '发现新版本'], ['1.10.0+build.1', '已是最新'], ['1.9.99', '高于'],
    ['v1.11.0-rc.1', '无法比较'], ['n/a', '无法比较'], ['01.2.3', '无法比较'],
  ])('%s → %s', async (tag, message) => {
    const request = vi.fn().mockResolvedValue(Response.json({ tag_name: tag, draft: false, prerelease: false }));
    vi.stubGlobal('fetch', request);
    expect(await checkLatestRelease()).toContain(message);
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith('https://api.github.com/repos/jiajiayaofacai/Muse-multiple/releases/latest', expect.objectContaining({ credentials: 'omit', redirect: 'error' }));
  });

  it('返回结构化发布日期、SHA256SUMS 标记与净化后的纯文本更新要点', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      tag_name: 'v1.12.0',
      draft: false,
      prerelease: false,
      published_at: '2026-12-30T10:00:00Z',
      assets: [{ name: 'Muse-multiple_1.12.0_x64_en-US.msi' }, { name: 'SHA256SUMS.txt' }],
      body: '## 更新说明\n- 新增 **Ctrl+K** 命令面板 <script>alert(1)</script>\n- [自动化发版](https://example.test)\n- 第三项\n- 第四项\n- 第五项\n',
    })));
    const info = await checkLatestReleaseInfo();
    expect(info.status).toBe('update-available');
    expect(info.latestTag).toBe('v1.12.0');
    expect(info.publishedAt).toBe('2026-12-30T10:00:00Z');
    expect(info.hasChecksums).toBe(true);
    expect(info.highlights).toHaveLength(4);
    expect(info.highlights[0]).toContain('Ctrl+K');
    expect(info.highlights[0]).not.toContain('<script>');
    expect(info.highlights[1]).toBe('自动化发版');
  });

  it('extractReleaseHighlights 跳过空行与非列表行并截断超长要点', () => {
    expect(extractReleaseHighlights(null)).toEqual([]);
    const long = `- ${'A'.repeat(200)}`;
    const out = extractReleaseHighlights(long, 2, 20);
    expect(out).toHaveLength(1);
    expect(out[0].length).toBe(20);
    expect(out[0].endsWith('…')).toBe(true);
  });

  it.each([[404, '未找到公开'], [403, '限制访问'], [429, '限制访问'], [500, '检查失败']] as const)('%i → %s', async (status, message) => {
    vi.stubGlobal('fetch', async () => new Response(null, { status }));
    expect(await checkLatestRelease()).toContain(message);
  });

  it('不把预发布、无效 JSON 或网络失败当作最新版本', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ tag_name: config.version, draft: false, prerelease: true })).mockResolvedValueOnce(new Response('invalid')).mockRejectedValueOnce(new Error()));
    expect(await checkLatestRelease()).toContain('无法比较');
    expect(await checkLatestRelease()).toContain('未能完成');
    expect(await checkLatestRelease()).toContain('未能完成');
  });
});
