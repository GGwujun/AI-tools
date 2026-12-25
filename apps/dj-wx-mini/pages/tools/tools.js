const storage = require('../../utils/safe-storage');
const { track, trackPageView, trackSearch, trackWish } = require('../../utils/track');
const { jumpToQingshenji } = require('../../utils/growth');

// 工具箱 v1.7.0：真刚需直达 + 音视频/图片/今日数据/生活趣味，低频趣味默认折叠。
const TOOL_SECTIONS = [
  {
    id: 'media',
    title: '音视频工坊',
    subtitle: '提取、裁剪、压缩、去字幕与批扒',
    tools: [
      { key: 'creator_radar', name: '博主主页批扒', icon: '/images/icons_svg/hot.svg', color: 'blue', desc: '主页/单视频反查 · 爆款微信监控', badge: 'v1.14', kw: '主页 博主 批扒 爆款 监控 抖音 tiktok' },
      { key: 'delogo', name: '本地视频去水印', icon: '/images/icons_svg/video.svg', color: 'rose', desc: '手指直接框选抹除台标/Logo', badge: 'v1.14', kw: '去水印 框选 delogo 台标 logo 本地视频' },
      { key: 'meme_gif', name: '视频做斗图表情', icon: '/images/icons_svg/play.svg', color: 'amber', desc: '3秒视频加吐槽大字变<500KB动图', badge: 'v1.14', kw: '表情包 斗图 gif 动图 加字 微信' },
      { key: 'split_video', name: '朋友圈长视频切片', icon: '/images/icons_svg/duration.svg', color: 'sky', desc: '一键按15/30/60s无损切段发圈', badge: 'v1.14', kw: '切片 朋友圈 分段 长视频 15秒 30秒' },
      { key: 'remix_bgm', name: '视频换 BGM 配乐', icon: '/images/icons_svg/extract-audio.svg', color: 'indigo', desc: '抖音原声混音 · 独立调音量', badge: 'v1.13', kw: 'bgm 换音乐 配乐 混音 背景音乐' },
      { key: 'images_to_video', name: '图文转卡点视频', icon: '/images/icons_svg/play.svg', color: 'purple', desc: '2~9 图+配乐一键合成 MP4', badge: 'v1.13', kw: '图文 转视频 卡点 相册 幻灯片 mp4' },
      { key: 'trim_silence', name: '口播一键去气口', icon: '/images/icons_svg/duration.svg', color: 'rose', desc: '音画同步切静音 + 响度标准化', badge: 'v1.13', kw: '去气口 静音 剪辑 口播 响度 停顿' },
      { key: 'audio_concat', name: '多段音频拼接', icon: '/images/icons_svg/tool-audio.svg', color: 'amber', desc: '多链接抽音淡入淡出+铃声剪裁', badge: 'v1.13', kw: '音频 拼接 合并 铃声 剪裁 mp3 m4a' },
      { key: 'cover_maker', name: '爆款封面大字', icon: '/images/icons_svg/hd.svg', color: 'orange', desc: '4 套抖音/小红书封面排版 0上传', badge: 'v1.13', kw: '封面 大字 标题 排版 小红书 抖音' },
      { key: 'clean_subtitle', name: '去硬字幕变空镜', icon: '/images/icons_svg/video.svg', color: 'indigo', desc: '遮盖/裁除死字幕与黑边', badge: 'v1.7', kw: '去字幕 去黑边 空镜 模糊' },
      { key: 'subtitle_extract', name: '台词字幕提取', icon: '/images/icons_svg/copy-text.svg', color: 'blue', desc: '语音转逐字稿 · 选句剪片', badge: '热门', kw: '字幕 台词 语音转文字 逐字稿 srt' },
      { key: 'storyboard', name: '一键分镜拉片图', icon: '/images/icons_svg/thumbnail.svg', color: 'indigo', desc: '抽帧拼带时间码长图', kw: '分镜 拉片 拆解 长图' },
      { key: 'dedup', name: '五维二创优化', icon: '/images/icons_svg/refresh.svg', color: 'green', desc: '元数据与五维指纹重构', kw: '二创 去重 指纹 元数据 优化' },
      { key: 'pipeline', name: '一键二创配方', icon: '/images/icons_svg/hot.svg', color: 'blue', desc: '多步 FFmpeg 自动连跑', badge: '配方', kw: '配方 自动化 批处理 二创' },
      { key: 'extract_audio', name: '音频提取截取', icon: '/images/icons_svg/extract-audio.svg', color: 'indigo', desc: '30s 截取 · 微信文件直发', kw: 'mp3 声音 bgm 音乐 铃声' },
      { key: 'compress', name: '视频压缩', icon: '/images/icons_svg/package.svg', color: 'orange', desc: '支持微信直发 ≤24MB', kw: '瘦身 变小 24mb 微信' },
      { key: 'clip', name: '视频裁剪', icon: '/images/icons_svg/duration.svg', color: 'blue', desc: '精准截取需要片段', kw: '剪辑 时长' },
      { key: 'vertical', name: '视频转竖屏', icon: '/images/icons_svg/video.svg', color: 'indigo', desc: '横屏转 9:16 抖音版', kw: '比例 竖版' },
      { key: 'subtitle', name: '视频加字幕', icon: '/images/icons_svg/copy-text.svg', color: 'rose', desc: '多行字幕烧录', kw: '口播 文字' },
      { key: 'frames', name: '分镜抽帧', icon: '/images/icons_svg/thumbnail.svg', color: 'amber', desc: '按间隔抽帧拉片', kw: '逐帧 分镜 图片集' },
      { key: 'gif', name: '视频转 GIF', icon: '/images/icons_svg/play.svg', color: 'purple', desc: '制作表情包动图', kw: '动图 表情' },
      { key: 'screenshot', name: '视频截图', icon: '/images/icons_svg/extract-cover.svg', color: 'green', desc: '截取任意高清帧', kw: '封面 画面' },
      { key: 'audio_convert', name: '音频转格式', icon: '/images/icons_svg/tool-audio.svg', color: 'amber', desc: 'MP3/WAV/AAC 互转', kw: '格式 转换' },
      { key: 'merge', name: '双视频合成', icon: '/images/icons_svg/video.svg', color: 'rose', desc: '同框与画中画二合一', kw: '拼接 合并' },
      { key: 'speed', name: '视频变速', icon: '/images/icons_svg/play.svg', color: 'orange', desc: '快放慢放音画同步', kw: '倍速 慢动作' },
      { key: 'watermark', name: '文字水印', icon: '/images/icons_svg/coupon.svg', color: 'purple', desc: '添加专属版权标识', kw: 'logo 署名' },
      { key: 'convert', name: '转 MP4', icon: '/images/icons_svg/refresh.svg', color: 'blue', desc: 'MOV/WebM 转 MP4', kw: '格式 兼容' },
      { key: 'mute', name: '视频去声音', icon: '/images/icons_svg/tool-audio.svg', color: 'sky', desc: '一键静音消除原声', kw: '消音 静音' },
      { key: 'reverse', name: '视频倒放', icon: '/images/icons_svg/refresh.svg', color: 'rose', desc: '画面声音全部倒播', kw: '倒转 趣味' },
      { key: 'transform', name: '镜像旋转', icon: '/images/icons_svg/refresh.svg', color: 'green', desc: '水平翻转/90°校正', kw: '旋转 方向' },
      { key: 'teleprompter', name: '全屏提词器', icon: '/images/icons_svg/copy-text.svg', color: 'sky', desc: '拍口播滚动台词', kw: '台词 提词' },
      { key: 'banned_words', name: '违禁词检测', icon: '/images/icons_svg/search.svg', color: 'rose', desc: '极限词与限流词自检', kw: '敏感词 广告法 小红书 抖音' },
      { key: 'cover_safe', name: '封面安全区', icon: '/images/icons_svg/hd.svg', color: 'green', desc: '抖音/小红书/B站遮挡预览', kw: '封面 排版 裁切' }
    ]
  },
  {
    id: 'image',
    title: '图片与办公急救',
    subtitle: '报名照达标、隐私打码、证件水印与 PDF',
    tools: [
      { key: 'image_exam_photo', name: '报名照一键达标', icon: '/images/icons_svg/premium.svg', color: 'blue', desc: '国考/教资/6寸8张省钱排版', badge: 'v1.7', kw: '报名照 国考 教资 四六级 一寸 6寸' },
      { key: 'privacy_stitch', name: '拼长图×一键打码', icon: '/images/icons_svg/thumbnail.svg', color: 'purple', desc: '0上传去重+一键聊天头像打码', badge: 'Pro', kw: '拼长图 打码 马赛克 聊天记录 隐私' },
      { key: 'id_watermark', name: '0上传证件水印', icon: '/images/icons_svg/coupon.svg', color: 'green', desc: '身份证防盗斜向水印不上云', badge: 'Pro', kw: '身份证 执照 水印 防盗 隐私' },
      { key: 'exif_clean', name: '0上传 EXIF 清除', icon: '/images/icons_svg/search.svg', color: 'sky', desc: '发图前本地擦除 GPS 定位隐私', badge: 'v1.13', kw: 'exif 隐私 定位 gps 元数据 清除' },
      { key: 'esign', name: '0上传电子签名', icon: '/images/icons_svg/tool-copywriting.svg', color: 'blue', desc: '透明手写签名 + 合同照片签字', badge: 'v1.13', kw: '签名 电子签名 合同 签字 手写 透明png' },
      { key: 'annotate', name: '教程放大镜标注', icon: '/images/icons_svg/search.svg', color: 'rose', desc: '2x 局部放大镜 + 序号①②③ + 红框', badge: 'v1.13', kw: '标注 放大镜 序号 红框 教程 截图' },
      { key: 'text_card', name: '文字转卡片长图', icon: '/images/icons_svg/copy-text.svg', color: 'amber', desc: '小红书风备忘录/金句高清长图', badge: 'v1.13', kw: '文字 卡片 长图 备忘录 金句 排版 小红书' },
      { key: 'pdf_tool', name: '免费 PDF 急救站', icon: '/images/icons_svg/copy-text.svg', color: 'indigo', desc: 'PDF转Word/发票拼A4/压缩/加密', badge: 'v1.14', kw: 'pdf word docx 发票 a4 扫描 合并 压缩 加密 水印 旋转' },
      { key: 'image_compress', name: '图片精准压缩', icon: '/images/icons_svg/package.svg', color: 'orange', desc: '精准压至 ≤200KB / 2MB', kw: '变小 体积 200kb' },
      { key: 'image_stitch', name: '图片拼长图', icon: '/images/icons_svg/thumbnail.svg', color: 'purple', desc: '多图无缝拼聊天长图', kw: '拼接 长图' },
      { key: 'grid', name: '九宫格切图', icon: '/images/icons_svg/thumbnail.svg', color: 'green', desc: '一图切 9 张发朋友圈', kw: '朋友圈 切图' },
      { key: 'image_recolor', name: '证件照换底', icon: '/images/icons_svg/premium.svg', color: 'blue', desc: '蓝/红/白底色互换', kw: '一寸 二寸' },
      { key: 'image_resize', name: '改尺寸裁剪', icon: '/images/icons_svg/thumbnail.svg', color: 'indigo', desc: '证件照/头像标准尺寸', kw: '分辨率 裁剪' },
      { key: 'image_collage', name: '模板拼贴', icon: '/images/icons_svg/thumbnail.svg', color: 'sky', desc: '2×2 / 3×3 宫格拼图', kw: '拼图 排版' },
      { key: 'image_watermark', name: '图片水印', icon: '/images/icons_svg/coupon.svg', color: 'amber', desc: '添加防盗图文字标识', kw: '版权 标记' },
      { key: 'image_border', name: '图片加边框', icon: '/images/icons_svg/thumbnail.svg', color: 'rose', desc: '白边拍立得相框', kw: '相框 留白' },
      { key: 'image_convert', name: '图片转格式', icon: '/images/icons_svg/refresh.svg', color: 'orange', desc: 'JPG/PNG/WebP 互转', kw: '格式 转换' }
    ]
  },
  {
    id: 'daily',
    title: '今日数据',
    subtitle: '每日更新的实用生活行情',
    tools: [
      { key: 'brief', name: '我的每日早报', icon: '/images/icons_svg/calendar.svg', color: 'blue', desc: '早报订阅与日签海报', badge: '早报', kw: '日报 海报 订阅 倒数' },
      { key: 'holiday_2027', name: '2027 拼假攻略', icon: '/images/icons_svg/calendar.svg', color: 'rose', desc: '全年放假调休与微信提醒', badge: 'v1.13', kw: '2027 放假 拼假 春节 国庆 调休 日历' },
      { key: 'oil', name: '今日油价', icon: '/images/icons_svg/wallet.svg', color: 'orange', desc: '31 省汽柴油调价', badge: '实时', kw: '汽油 柴油' },
      { key: 'gold', name: '今日金价', icon: '/images/icons_svg/premium.svg', color: 'amber', desc: '上海金与国际换算', badge: '行情', kw: '黄金 首饰' },
      { key: 'sunset', name: '朝霞预测', icon: '/images/icons_svg/hot.svg', color: 'rose', desc: '火烧云指数查询', badge: '摄影', kw: '晚霞 火烧云' },
      { key: 'wallpaper', name: '每日壁纸', icon: '/images/icons_svg/hd.svg', color: 'blue', desc: 'Bing 高清原图保存', badge: '4K', kw: '桌面 背景' },
      { key: 'rate', name: '今日汇率', icon: '/images/icons_svg/premium.svg', color: 'green', desc: '常用货币兑人民币', badge: '换算', kw: '美元 日元' },
      { key: 'history', name: '历史今天', icon: '/images/icons_svg/calendar.svg', color: 'purple', desc: '每日大事记回顾', badge: '百科', kw: '历史 故事' }
    ]
  },
  {
    id: 'life',
    title: '生活与趣味',
    subtitle: '高频计算器与日常小工具',
    tools: [
      { key: 'qrcode', name: '二维码生成', icon: '/images/icons_svg/add-library.svg', color: 'indigo', desc: '文本网址一键成码', kw: '扫码 链接' },
      { key: 'mortgage', name: '房贷计算器', icon: '/images/icons_svg/wallet.svg', color: 'amber', desc: '月供与提前还款', kw: '贷款 利率' },
      { key: 'bonus_tax', name: '年终奖省税计算', icon: '/images/icons_svg/wallet.svg', color: 'rose', desc: '单独/合并计税对比+盲区预警', badge: 'v1.13', kw: '年终奖 个税 退税 工资 盲区 省税' },
      { key: 'salary_tax', name: '发票大写与薪资', icon: '/images/icons_svg/wallet.svg', color: 'blue', desc: '财务中文大写 + 税后月薪五险一金', badge: 'v1.13', kw: '发票 大写 人民币 五险一金 工资 税后 报销' },
      { key: 'aa_split', name: '聚会 AA 分账器', icon: '/images/icons_svg/gift.svg', color: 'green', desc: '最少转账次数结账 + 一键发群', badge: 'v1.13', kw: 'aa 分账 聚餐 旅行 记账 结账 均摊' },
      { key: 'countdown', name: '倒数日', icon: '/images/icons_svg/calendar.svg', color: 'orange', desc: '考试放假节日提醒', kw: '日程 倒计时' },
      { key: 'anniversary', name: '纪念日', icon: '/images/icons_svg/calendar.svg', color: 'rose', desc: '生日周年不错过', kw: '恋爱 生日' },
      { key: 'kinship', name: '亲戚称呼', icon: '/images/icons_svg/service.svg', color: 'blue', desc: '过年拜年辈分秒算', kw: '称谓 辈分' },
      { key: 'bmi', name: 'BMI 计算', icon: '/images/icons_svg/recommended-plan.svg', color: 'green', desc: '体重指数健康范围', kw: '体脂 减肥' },
      { key: 'qingshenji', name: '轻身记体重追踪', icon: '/images/icons_svg/recommended-plan.svg', color: 'blue', desc: '饮食运动记录体重曲线', badge: '姐妹应用', kw: '减肥 饮食 体重 轻身记' },
      { key: 'password', name: '强密码生成', icon: '/images/icons_svg/copy-text.svg', color: 'sky', desc: '随机安全密码复制', kw: '安全 密钥' },
      { key: 'color', name: '颜色转换', icon: '/images/icons_svg/search.svg', color: 'purple', desc: 'HEX/RGB/HSL 互转', kw: '取色 色值' },
      { key: 'danmaku', name: '手持弹幕', icon: '/images/icons_svg/message.svg', color: 'blue', desc: '全屏滚动应援字', kw: '演唱会 字幕' },
      { key: 'food', name: '今天吃什么', icon: '/images/icons_svg/gift.svg', color: 'orange', desc: '选择困难症救星', kw: '午饭 晚餐' },
      { key: 'dice', name: '随机决定器', icon: '/images/icons_svg/refresh.svg', color: 'green', desc: '骰子/点名/抽签', kw: '随机数 抽签' },
      { key: 'mbti', name: 'MBTI 测试', icon: '/images/icons_svg/member-benefit.svg', color: 'rose', desc: '16 型人格趣味测', kw: '性格 心理' },
      { key: 'nickname', name: '空白昵称', icon: '/images/icons_svg/tool-copywriting.svg', color: 'indigo', desc: '隐形微信昵称复制', kw: '透明 名字' },
      { key: 'findchar', name: '字中找字', icon: '/images/icons_svg/search.svg', color: 'purple', desc: '汉字拆解考眼力', kw: '小游戏 汉字' },
      { key: 'pun', name: '谐音梗库', icon: '/images/icons_svg/copy-text.svg', color: 'amber', desc: '聊天表情包文案', kw: '段子 幽默' }
    ]
  }
];

const VIDEO_TOOL_KEYS = ['extract_audio', 'clean_subtitle', 'screenshot', 'asr', 'clip', 'compress', 'convert', 'gif', 'watermark', 'grid', 'reverse', 'mute', 'audio_convert', 'speed', 'transform', 'vertical', 'frames', 'subtitle'];
const IMAGE_TOOL_KEYS = ['image_compress', 'image_exam_photo', 'image_stitch', 'image_watermark', 'image_convert', 'image_resize', 'image_border', 'image_collage', 'image_recolor'];
// AI 工具因个人主体合规暂下架，保留空数组兼容 audit_tools.py 校验
const AI_TOOL_KEYS = [];

const ROUTE_MAP = {
  qingshenji: 'miniprogram://wxae7821e18fdbe0e4',
  creator_radar: '/pages/creator/radar/radar',
  delogo: '/pages/tools/delogo',
  meme_gif: '/pages/tools/meme-gif?tab=meme',
  split_video: '/pages/tools/meme-gif?tab=split',
  remix_bgm: '/pages/tools/remix-bgm',
  images_to_video: '/pages/tools/images-to-video',
  trim_silence: '/pages/tools/trim-silence',
  audio_concat: '/pages/tools/audio-concat',
  cover_maker: '/pages/tools/cover-maker',
  privacy_stitch: '/pages/tools/privacy-canvas?tab=stitch',
  id_watermark: '/pages/tools/privacy-canvas?tab=watermark',
  exif_clean: '/pages/tools/privacy-canvas?tab=exif',
  esign: '/pages/tools/esign',
  annotate: '/pages/tools/annotate',
  text_card: '/pages/tools/text-card',
  pdf_tool: '/pages/tools/pdf-tool',
  subtitle_extract: '/pages/tools/subtitle-extract',
  storyboard: '/pages/tools/storyboard',
  dedup: '/pages/tools/dedup',
  pipeline: '/pages/tools/pipeline',
  brief: '/pages/daily/brief/brief',
  holiday_2027: '/pages/daily/holiday/holiday',
  bonus_tax: '/pages/fun/bonus-tax/bonus-tax',
  salary_tax: '/pages/fun/salary-tax/salary-tax',
  aa_split: '/pages/fun/aa-split/aa-split',
  teleprompter: '/pages/fun/teleprompter/teleprompter',
  banned_words: '/pages/creator/banned-words/banned-words',
  cover_safe: '/pages/creator/cover-safe/cover-safe',
  merge: '/pages/tools/merge-tool',
  oil: '/pages/daily/oil/oil',
  gold: '/pages/daily/gold/gold',
  sunset: '/pages/daily/sunset/sunset',
  wallpaper: '/pages/daily/wallpaper/wallpaper',
  history: '/pages/daily/history/history',
  rate: '/pages/daily/rate/rate',
  nickname: '/pages/fun/nickname/nickname',
  danmaku: '/pages/fun/danmaku/danmaku',
  dice: '/pages/fun/dice/dice',
  food: '/pages/fun/food/food',
  qrcode: '/pages/fun/qrcode/qrcode',
  findchar: '/pages/fun/findchar/findchar',
  pun: '/pages/fun/pun/pun',
  mbti: '/pages/fun/mbti/mbti',
  kinship: '/pages/fun/kinship/kinship',
  anniversary: '/pages/fun/anniversary/anniversary',
  mortgage: '/pages/fun/mortgage/mortgage',
  countdown: '/pages/fun/countdown/countdown',
  password: '/pages/fun/password/password',
  bmi: '/pages/fun/bmi/bmi',
  color: '/pages/fun/color/color'
};

const ALL_TOOLS_MAP = {};
let TOTAL_COUNT = 0;
TOOL_SECTIONS.forEach((sec) => {
  sec.tools.forEach((t) => {
    ALL_TOOLS_MAP[t.key] = t;
    TOTAL_COUNT += 1;
  });
});

const RECENT_STORAGE_KEY = 'recentToolKeys_v2';
const DEFAULT_RECENTS = ['extract_audio', 'compress', 'image_stitch', 'oil'];

Page({
  data: {
    totalToolCount: TOTAL_COUNT,
    keyword: '',
    activeCat: 'all',
    categories: [
      { id: 'all', label: `全部 (${TOTAL_COUNT})` },
      { id: 'media', label: `音视频与创作 (${TOOL_SECTIONS[0].tools.length})` },
      { id: 'image', label: `图片与办公 (${TOOL_SECTIONS[1].tools.length})` },
      { id: 'daily', label: `今日数据 (${TOOL_SECTIONS[2].tools.length})` },
      { id: 'life', label: `生活趣味 (${TOOL_SECTIONS[3].tools.length})` }
    ],
    recentTools: [],
    visibleSections: TOOL_SECTIONS
  },

  onLoad() {
    this.loadRecentTools();
    this.applyFilter();
  },

  onShow() {
    trackPageView('tools');
    this.loadRecentTools();
  },

  loadRecentTools() {
    const keys = storage.get(RECENT_STORAGE_KEY, DEFAULT_RECENTS) || DEFAULT_RECENTS;
    const recentTools = keys.map((k) => ALL_TOOLS_MAP[k]).filter(Boolean).slice(0, 5);
    this.setData({ recentTools });
  },

  recordRecentTool(key) {
    if (!ALL_TOOLS_MAP[key]) return;
    const prev = storage.get(RECENT_STORAGE_KEY, DEFAULT_RECENTS) || [];
    const next = [key].concat(prev.filter((k) => k !== key)).slice(0, 5);
    storage.set(RECENT_STORAGE_KEY, next);
    this.loadRecentTools();
  },

  onKeywordInput(e) {
    this.setData({ keyword: e.detail.value || '' }, () => this.applyFilter());
  },

  clearKeyword() {
    this.setData({ keyword: '' }, () => this.applyFilter());
  },

  switchCat(e) {
    this.setData({ activeCat: e.currentTarget.dataset.id }, () => this.applyFilter());
  },

  applyFilter() {
    const { activeCat, keyword } = this.data;
    const kw = String(keyword || '').trim().toLowerCase();

    const visibleSections = TOOL_SECTIONS
      .filter((sec) => activeCat === 'all' || sec.id === activeCat)
      .map((sec) => {
        if (!kw) return sec;
        const matched = sec.tools.filter((t) => `${t.name} ${t.desc} ${t.kw || ''}`.toLowerCase().includes(kw));
        return { ...sec, tools: matched };
      })
      .filter((sec) => sec.tools.length > 0);

    this.setData({ visibleSections });
    if (kw) {
      if (this._searchTrackTimer) clearTimeout(this._searchTrackTimer);
      const hitCnt = visibleSections.reduce((s, sec) => s + sec.tools.length, 0);
      this._searchTrackTimer = setTimeout(() => trackSearch(kw, hitCnt), 800);
    }
  },

  submitFeatureWish() {
    const kw = String(this.data.keyword || '').trim();
    if (!kw) return;
    trackWish(kw);
    wx.showToast({ title: '已记录需求，感谢反馈', icon: 'success' });
  },

  onToolTap(e) {
    const { tool } = e.currentTarget.dataset;
    this.recordRecentTool(tool);
    track('tool_use', { tool, ok: true });

    if (tool === 'qingshenji') {
      jumpToQingshenji('tools');
      return;
    }

    if (VIDEO_TOOL_KEYS.indexOf(tool) >= 0) {
      wx.navigateTo({ url: `/pages/tools/video-tool?tool=${tool}` });
      return;
    }

    if (IMAGE_TOOL_KEYS.indexOf(tool) >= 0) {
      wx.navigateTo({ url: `/pages/tools/image-tool?tool=${tool}` });
      return;
    }

    if (ROUTE_MAP[tool]) {
      wx.navigateTo({ url: ROUTE_MAP[tool] });
    }
  }
});
