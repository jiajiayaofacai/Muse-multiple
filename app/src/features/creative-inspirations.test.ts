import { describe, expect, it } from 'vitest';
import { CREATIVE_INSPIRATIONS, filterInspirations, inspirationCategories } from './creative-inspirations';

describe('创意灵感模板库', () => {
  it('覆盖图片和视频双模式，分类和筛选结果准确', () => {
    const imageItems = filterInspirations('image');
    const videoItems = filterInspirations('video');
    expect(imageItems.length).toBeGreaterThanOrEqual(4);
    expect(videoItems.length).toBeGreaterThanOrEqual(4);
    expect(imageItems.length + videoItems.length).toBe(CREATIVE_INSPIRATIONS.length);

    const imgCats = inspirationCategories('image');
    expect(imgCats[0]).toBe('全部');
    expect(imgCats).toContain('电商海报');
    expect(filterInspirations('image', '电商海报').every(item => item.category === '电商海报')).toBe(true);
    expect(filterInspirations('video', '全部', 'edit').some(item => item.videoMode === 'edit')).toBe(true);
    expect(filterInspirations('video', '全部', '不存在的关键字xyz')).toHaveLength(0);
  });
});
