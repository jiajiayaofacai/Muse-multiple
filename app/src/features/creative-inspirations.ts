import type { CreativeBriefOptions, CreativeMode, CreativeVideoMode } from '../../contracts/creative';

export interface CreativeInspiration {
  id: string;
  mode: CreativeMode;
  title: string;
  category: string;
  tags: string[];
  prompt: string;
  option: string;
  duration?: number;
  videoMode?: CreativeVideoMode;
  brief?: CreativeBriefOptions;
}

export const CREATIVE_INSPIRATIONS: readonly CreativeInspiration[] = [
  {
    id: 'img-product-hero',
    mode: 'image',
    title: '极简玻璃香水主图',
    category: '电商海报',
    tags: ['产品', '光影', '极简'],
    option: '1:1',
    prompt: '透明琥珀色玻璃香水瓶置于浅米色洞石台面，晨光穿透水波纹在背景墙形成焦散光斑，干净留白适合排版，商业微距摄影。',
    brief: { camera: '85mm 微距低机位，浅景深', preserve: '瓶身标签几何轮廓清晰', avoid: '多余水印、杂乱文字、畸变倒影' },
  },
  {
    id: 'img-cyber-alley',
    mode: 'image',
    title: '雨夜霓虹街角',
    category: '电影分镜',
    tags: ['夜景', '赛博', '氛围'],
    option: '21:9',
    prompt: '暴雨后的东亚老街巷口，湿润石板路映出冷青色与暖琥珀霓虹招牌，撑透明雨伞的行人背影走向远处雾气，35mm 电影胶片颗粒质感。',
    brief: { camera: '宽银幕变形镜头 35mm', audio: '雨滴与远处车流', avoid: '过度锐化、塑料感反光' },
  },
  {
    id: 'img-editorial-portrait',
    mode: 'image',
    title: '窗边胶片肖像',
    category: '角色一致性',
    tags: ['人像', '自然光', '胶片'],
    option: '3:4',
    prompt: '年轻建筑师站在落地窗前翻看手绘草图，柔和侧逆光照亮发丝与纸页纹理，浅灰亚麻衬衫，中画幅 Kodak Portra 色彩风格。',
    brief: { camera: '中画幅 80mm 平视', preserve: '自然肤质与手部结构', avoid: '过度磨皮、扭曲手指' },
  },
  {
    id: 'img-ceramic-craft',
    mode: 'image',
    title: '手作粗陶茶器静物',
    category: '电商海报',
    tags: ['静物', '东方美学', '纹理'],
    option: '4:3',
    prompt: '深褐色柴烧粗陶茶壶与两只茶杯摆在深色胡桃木长案，茶汤泛着淡淡热气，斜射午后日光勾勒器物釉面肌理，安静克制。',
  },
  {
    id: 'img-sci-fi-arch',
    mode: 'image',
    title: '沙漠悬挑观测站',
    category: '概念设计',
    tags: ['建筑', '科幻', '大景'],
    option: '16:9',
    prompt: '金色沙丘边缘矗立着一座极简混凝土悬挑天文观测站，日落低光拉出修长阴影，天空呈现钴蓝到淡橘渐变，广角建筑摄影。',
  },
  {
    id: 'img-fashion-poster',
    mode: 'image',
    title: '户外机能风海报',
    category: '电商海报',
    tags: ['穿搭', '竖版', '杂志'],
    option: '9:16',
    prompt: '雾气弥漫的高山草甸上，模特身着鼠尾草绿防风冲锋衣侧身回望，云层快速掠过山脊，上方预留干净天空区域用于标题排版。',
  },
  {
    id: 'vid-coffee-commercial',
    mode: 'video',
    title: '浓缩咖啡注入慢镜',
    category: '产品广告',
    tags: ['广告', '慢动作', '微距'],
    option: '16:9',
    duration: 8,
    videoMode: 'standard',
    prompt: '金色浓缩咖啡缓缓注入冰块与牛奶分层玻璃杯，琥珀色纹路如云雾翻涌，背景保持柔和暗调咖啡馆虚化。',
    brief: { camera: '微距轨道缓慢推进，120fps 慢动作质感', beats: '0-3s 冰块微颤；3-6s 咖啡液涌入扩散；6-8s 稳态收尾', audio: '冰块轻响与轻柔咖啡流淌声', avoid: '杯体变形、液体闪烁' },
  },
  {
    id: 'vid-coastal-cabin',
    mode: 'video',
    title: '晨雾海边小屋航拍',
    category: '电影分镜',
    tags: ['风景', '航拍', '治愈'],
    option: '21:9',
    duration: 10,
    videoMode: 'standard',
    prompt: '镜头从海面低空掠过缓慢推近礁石上的木质小屋，暖色窗灯透过薄雾闪烁，细浪轻拍岸边鹅卵石。',
    brief: { camera: '无人机低空匀速前推并略微抬升', audio: '轻缓海浪与晨风', avoid: '突然跳切、画面撕裂' },
  },
  {
    id: 'vid-edit-weather',
    mode: 'video',
    title: '替换天气与光影（视频编辑）',
    category: '视频编辑',
    tags: ['edit', '换光影', '一致性'],
    option: '16:9',
    duration: 8,
    videoMode: 'edit',
    prompt: '参考 @Video1 的运镜与主体动作，将原本阴天场景改为温暖的金色日落，并在地面增加自然积水倒影。',
    brief: { preserve: '主体动作、服装、构图与机位运动轨迹保持不变', avoid: '改变人物长相或续写额外剧情' },
  },
  {
    id: 'vid-extend-journey',
    mode: 'video',
    title: '无缝续写镜头（视频续写）',
    category: '视频续写',
    tags: ['extend', '长镜头', '连贯'],
    option: '9:16',
    duration: 10,
    videoMode: 'extend',
    prompt: '承接 @Video1 末尾画面，人物推开木门走入洒满阳光的庭院，镜头平稳跟拍并逐渐拉开展示周围绿植。',
    brief: { camera: '手持稳定器平滑跟拍', preserve: '人物服饰、光线方向和色彩基调与 @Video1 一致' },
  },
  {
    id: 'vid-multi-ref-story',
    mode: 'video',
    title: '多参考图角色联动',
    category: '角色一致性',
    tags: ['多参考', '叙事', '分镜'],
    option: '16:9',
    duration: 12,
    videoMode: 'standard',
    prompt: '让 @Image1 中的主角走进 @Image2 所示的复古书店，轻抚木质书架后抬头微笑，柔和顶光与浮尘细节清晰。',
    brief: { camera: '中景横移转近景', beats: '0-4s 推门走入；4-8s 沿着书架前行；8-12s 停步微笑', preserve: '保持 @Image1 面部与服装、@Image2 空间布局' },
  },
  {
    id: 'vid-product-spin',
    mode: 'video',
    title: '耳机悬浮旋转展示',
    category: '产品广告',
    tags: ['数码', '竖版', '商业'],
    option: '9:16',
    duration: 6,
    videoMode: 'standard',
    prompt: '哑光黑无线耳机在深灰雾面背景中缓慢悬浮旋转 180 度，边缘冷白轮廓光顺着金属拉丝质感流动，最后稳稳落定在画面中央。',
    brief: { camera: '固定机位环绕产品旋转', audio: '低频脉冲氛围音效', avoid: 'Logo 变形、金属噪点' },
  },
];

export function filterInspirations(
  mode: CreativeMode,
  category = '全部',
  query = '',
): CreativeInspiration[] {
  const normalized = query.trim().toLocaleLowerCase();
  return CREATIVE_INSPIRATIONS.filter(item => {
    if (item.mode !== mode) return false;
    if (category !== '全部' && item.category !== category) return false;
    if (!normalized) return true;
    return `${item.title} ${item.category} ${item.prompt} ${item.tags.join(' ')}`.toLocaleLowerCase().includes(normalized);
  });
}

export function inspirationCategories(mode: CreativeMode): string[] {
  return ['全部', ...new Set(CREATIVE_INSPIRATIONS.filter(item => item.mode === mode).map(item => item.category))];
}
