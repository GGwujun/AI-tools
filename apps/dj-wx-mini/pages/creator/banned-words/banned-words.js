// 纯本地规则违禁词 / 限流词检测（120+ 分平台词库，100% 个人主体合规）
const { track, trackPageView } = require('../../../utils/track');

const RULES = [
  // 一、广告法极限词（38）
  { word: '第一', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '领先 / 优选 / 口碑好', replace: '优选' },
  { word: '唯一', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '少见 / 独特', replace: '少见' },
  { word: '最好', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '很出色 / 值得推荐', replace: '很出色' },
  { word: '最强', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '很实用 / 表现突出', replace: '很实用' },
  { word: '最佳', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '理想 / 合适', replace: '合适' },
  { word: '最大', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '较大 / 充足', replace: '较大' },
  { word: '最小', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '小巧 / 轻便', replace: '小巧' },
  { word: '最高', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '很高 / 领先', replace: '很高' },
  { word: '最低', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '很划算 / 实惠', replace: '实惠' },
  { word: '全网最低', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '性价比很高 / 划算', replace: '性价比很高' },
  { word: '全网第一', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '口碑出众 / 受欢迎', replace: '口碑出众' },
  { word: '全网首发', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '新品上新 / 抢先体验', replace: '新品上新' },
  { word: '国家级', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '专业级 / 高标准', replace: '专业级' },
  { word: '世界级', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '高水准 / 国际标准', replace: '高水准' },
  { word: '顶级', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '优质 / 旗舰', replace: '优质' },
  { word: '顶尖', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '资深 / 专业', replace: '专业' },
  { word: '极致', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '细腻 / 出色', replace: '出色' },
  { word: '绝对', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '非常 / 相当', replace: '非常' },
  { word: '永久', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '长效 / 持久', replace: '长效' },
  { word: '万能', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '多场景适用 / 通用', replace: '通用' },
  { word: '独家', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '特色 / 自研', replace: '特色' },
  { word: '首家', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '较早推出 / 领先', replace: '较早推出' },
  { word: '史无前例', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '少见 / 难得', replace: '难得' },
  { word: '史低', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '近期好价 / 很划算', replace: '近期好价' },
  { word: '100%', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '绝大多数 / 几乎全部', replace: '几乎全部' },
  { word: '百分百', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '几乎全部 / 高比例', replace: '高比例' },
  { word: '零风险', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '低风险 / 稳妥', replace: '低风险' },
  { word: '零差评', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '好评率高 / 口碑好', replace: '口碑好' },
  { word: '必买', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '值得入手 / 推荐', replace: '值得入手' },
  { word: '天花板', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '标杆 / 很出众', replace: '标杆' },
  { word: '吊打', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '对比更有优势', replace: '更有优势' },
  { word: '碾压', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '表现优于同类', replace: '优于同类' },
  { word: '销量冠军', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '热销款 / 很受欢迎', replace: '热销款' },
  { word: 'NO.1', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '热门优选', replace: '热门优选' },
  { word: '王牌', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '主打 / 明星款', replace: '主打' },
  { word: '绝无仅有', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '很少见 / 稀缺', replace: '很少见' },
  { word: '全球领先', category: '极限词', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '行业前列', replace: '行业前列' },
  { word: '纯天然', category: '极限词', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '植物提取 / 温和成分', replace: '温和成分' },

  // 二、医疗与功效夸大（18）
  { word: '根治', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '改善 / 缓解', replace: '缓解' },
  { word: '包治', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '辅助调理', replace: '辅助调理' },
  { word: '药到病除', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '舒缓不适', replace: '舒缓不适' },
  { word: '三天见效', category: '功效夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '坚持使用体验更好', replace: '持续使用' },
  { word: '七天美白', category: '功效夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '提亮肤色', replace: '提亮肤色' },
  { word: '立马见效', category: '功效夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '使用后感受舒适', replace: '感受舒适' },
  { word: '一抹就白', category: '功效夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '修饰提亮', replace: '修饰提亮' },
  { word: '无副作用', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '成分温和', replace: '成分温和' },
  { word: '抗癌', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '日常养护', replace: '日常养护' },
  { word: '防癌', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '健康饮食', replace: '健康饮食' },
  { word: '降三高', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '清淡饮食辅助管理', replace: '饮食管理' },
  { word: '祖传秘方', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '传统工艺', replace: '传统工艺' },
  { word: '神效', category: '功效夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '体验不错', replace: '体验不错' },
  { word: '彻底治愈', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '逐步改善', replace: '逐步改善' },
  { word: '月瘦二十斤', category: '功效夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '科学管理体重', replace: '科学管理体重' },
  { word: '狂甩脂肪', category: '功效夸大', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '日常燃脂运动', replace: '燃脂运动' },
  { word: '生发神器', category: '功效夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '头皮护理好物', replace: '头皮护理' },
  { word: '祛斑根除', category: '医疗夸大', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '淡化暗沉', replace: '淡化暗沉' },

  // 三、站外导流与联系方式（20）
  { word: '加微信', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '私信交流 / 评论区见', replace: '私信交流' },
  { word: '微信号', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '主页联系', replace: '主页了解' },
  { word: '加我V', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '私信沟通', replace: '私信沟通' },
  { word: '加V', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '私信聊聊', replace: '私信聊聊' },
  { word: 'VX', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '站内私信', replace: '站内私信' },
  { word: 'vx', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '站内私信', replace: '站内私信' },
  { word: 'V信', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '站内沟通', replace: '站内沟通' },
  { word: '绿泡泡', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '站内私信', replace: '站内私信' },
  { word: '地球号', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '主页简介', replace: '主页简介' },
  { word: '加群', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '评论区交流', replace: '评论区交流' },
  { word: '进群领', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '评论区分享', replace: '评论区分享' },
  { word: '私聊领', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '评论区分享', replace: '评论区分享' },
  { word: '私信发你', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '评论区置顶查看', replace: '评论区查看' },
  { word: '公重号', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '主页合集', replace: '主页合集' },
  { word: '公众号', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '主页合集', replace: '主页合集' },
  { word: '二维码', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '主页信息', replace: '主页信息' },
  { word: '扫码加', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '站内关注', replace: '站内关注' },
  { word: '手机号', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '官方客服入口', replace: '官方入口' },
  { word: '扣扣', category: '站外导流', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '站内联系', replace: '站内联系' },
  { word: 'QQ群', category: '站外导流', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '粉丝交流区', replace: '交流区' },

  // 四、诱导互动与营销敏感词（16）
  { word: '点赞关注', category: '诱导互动', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '收藏备用 / 喜欢记得留个脚印', replace: '收藏备用' },
  { word: '一键三连', category: '诱导互动', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '收藏慢慢看', replace: '收藏慢慢看' },
  { word: '免费领', category: '诱导互动', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '分享给大家', replace: '分享给大家' },
  { word: '白嫖', category: '诱导互动', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '免费体验', replace: '免费体验' },
  { word: '转发抽奖', category: '诱导互动', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '评论区互动', replace: '评论区互动' },
  { word: '互粉', category: '诱导互动', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '交个朋友', replace: '交流学习' },
  { word: '互赞', category: '诱导互动', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '互相交流', replace: '互相交流' },
  { word: '评论区扣1', category: '诱导互动', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '欢迎留言讨论', replace: '欢迎留言讨论' },
  { word: '不转不是', category: '标题党', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '建议收藏分享', replace: '建议收藏' },
  { word: '震惊', category: '标题党', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '没想到 / 很意外', replace: '没想到' },
  { word: '惊呆了', category: '标题党', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '超出预期', replace: '超出预期' },
  { word: '秒杀', category: '促销敏感', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '限时特惠', replace: '限时特惠' },
  { word: '血亏', category: '促销敏感', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '诚意让利', replace: '诚意让利' },
  { word: '倒闭清仓', category: '促销敏感', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '换季特惠', replace: '换季特惠' },
  { word: '薅羊毛', category: '促销敏感', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '省钱攻略', replace: '省钱攻略' },
  { word: '假一赔十', category: '促销敏感', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '正品保障', replace: '正品保障' },

  // 五、夸大收益与金融敏感（14）
  { word: '暴富', category: '夸大收益', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '提升收入 / 副业增收', replace: '提升收入' },
  { word: '日入过万', category: '夸大收益', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '记录真实收入', replace: '记录真实收入' },
  { word: '月入十万', category: '夸大收益', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '分享成长经历', replace: '分享成长经历' },
  { word: '稳赚不赔', category: '夸大收益', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '理性参考', replace: '理性参考' },
  { word: '躺赚', category: '夸大收益', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '利用业余时间', replace: '业余增收' },
  { word: '轻松赚钱', category: '夸大收益', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '实用副业经验', replace: '副业经验' },
  { word: '保本保息', category: '金融敏感', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '稳健理财知识', replace: '理财知识' },
  { word: '无门槛贷款', category: '金融敏感', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '正规金融咨询', replace: '正规咨询' },
  { word: '黑户可贷', category: '金融敏感', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '征信知识科普', replace: '征信科普' },
  { word: '刷单', category: '灰产敏感', level: 'high', platforms: ['all', 'douyin', 'xhs'], suggest: '合规运营', replace: '合规运营' },
  { word: '兼职日结', category: '灰产敏感', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '自由职业经验', replace: '自由职业' },
  { word: '内部渠道', category: '夸大宣传', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '官方正规渠道', replace: '正规渠道' },
  { word: '割韭菜', category: '负面敏感', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '避坑提醒', replace: '避坑提醒' },
  { word: '智商税', category: '负面敏感', level: 'mid', platforms: ['all', 'douyin', 'xhs'], suggest: '真实测评避坑', replace: '避坑测评' },

  // 六、跨平台竞品词（按平台触发，14）
  { word: '抖音', category: '跨平台词', level: 'mid', platforms: ['xhs'], suggest: '短视频平台 / 某音', replace: '某音' },
  { word: '快手', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '短视频平台 / 某手', replace: '某手' },
  { word: '小红书', category: '跨平台词', level: 'mid', platforms: ['douyin'], suggest: '图文社区 / 某书', replace: '某书' },
  { word: '淘宝', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '某宝 / 线上商城', replace: '某宝' },
  { word: '拼多多', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '某多多 / 线上商城', replace: '某多多' },
  { word: '天猫', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '官方旗舰店', replace: '官方旗舰店' },
  { word: '京东', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '某东 / 线上商城', replace: '某东' },
  { word: '闲鱼', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '二手平台', replace: '二手平台' },
  { word: 'B站', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '视频网站', replace: '视频网站' },
  { word: '微博', category: '跨平台词', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '社交平台', replace: '社交平台' },
  { word: '微信', category: '站外导流', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '站内私信', replace: '站内私信' },
  { word: '支付宝', category: '站外导流', level: 'mid', platforms: ['douyin', 'xhs'], suggest: '线上支付', replace: '线上支付' },
  { word: '美团', category: '跨平台词', level: 'mid', platforms: ['douyin'], suggest: '本地团购', replace: '本地团购' },
  { word: '大众点评', category: '跨平台词', level: 'mid', platforms: ['douyin'], suggest: '探店评价', replace: '探店评价' }
];

function getRulesByPlatform(platform) {
  if (platform === 'all') return RULES.filter((r) => r.platforms.includes('all'));
  return RULES.filter((r) => r.platforms.includes(platform));
}

function detectHits(text, platform) {
  const content = String(text || '');
  const pool = getRulesByPlatform(platform);
  const hits = [];
  const seen = {};
  pool.forEach((rule) => {
    if (!seen[rule.word] && content.includes(rule.word)) {
      seen[rule.word] = true;
      const count = content.split(rule.word).length - 1;
      hits.push(Object.assign({}, rule, { count }));
    }
  });
  return hits;
}

// 生成原文标红高亮片段数组
function buildSegments(text, hits) {
  const src = String(text || '');
  if (!src || !hits.length) return [{ text: src, hit: false }];
  // 长词优先匹配，避免短词截断长词（如「全网最低」优先于「最低」）
  const sorted = hits.slice().sort((a, b) => b.word.length - a.word.length);
  const map = {};
  sorted.forEach((h) => { map[h.word] = h.level; });
  const escaped = sorted.map((h) => h.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(${escaped.join('|')})`, 'g');
  return src.split(re).filter((s) => s.length > 0).map((part) => ({
    text: part,
    hit: !!map[part],
    level: map[part] || ''
  }));
}

Page({
  data: {
    platform: 'douyin', // douyin | xhs | all
    text: '',
    readSeconds: 0,
    checked: false,
    hits: [],
    segments: [],
    ruleCount: RULES.length
  },

  onLoad(options) {
    if (options && options.text) {
      const text = decodeURIComponent(options.text);
      this._applyText(text, true);
    }
  },

  onShow() {
    trackPageView('creator_banned_words');
  },

  _applyText(text, autoCheck) {
    const clean = String(text || '');
    const readSeconds = Math.ceil(clean.trim().length / 4.2);
    if (autoCheck && clean.trim()) {
      const hits = detectHits(clean, this.data.platform);
      const segments = buildSegments(clean, hits);
      this.setData({ text: clean, readSeconds, checked: true, hits, segments });
    } else {
      this.setData({ text: clean, readSeconds, checked: false, hits: [], segments: [] });
    }
  },

  setPlatform(e) {
    const platform = e.currentTarget.dataset.val || 'douyin';
    this.setData({ platform }, () => {
      if (this.data.text.trim()) {
        this._applyText(this.data.text, true);
      }
    });
  },

  onInput(e) {
    this._applyText(e.detail.value || '', false);
  },

  pasteText() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim();
        if (!text) {
          wx.showToast({ title: '剪贴板为空', icon: 'none' });
          return;
        }
        // 粘贴后自动触发检测，少点一次
        this._applyText(text, true);
      }
    });
  },

  clearText() {
    this.setData({ text: '', readSeconds: 0, checked: false, hits: [], segments: [] });
  },

  fillDemo() {
    const demo = '全网最低价！这款顶级好物绝对让你100%满意，三天见效，喜欢记得点赞关注，想要同款加微信进群领，也可以去淘宝比价！';
    this._applyText(demo, true);
  },

  runCheck() {
    const text = (this.data.text || '').trim();
    if (!text) {
      wx.showToast({ title: '请先输入或粘贴文案', icon: 'none' });
      return;
    }

    if (this.data.checked && this.data.hits.length === 0) {
      wx.setClipboardData({
        data: text,
        success: () => wx.showToast({ title: '已复制安全文案', icon: 'success' })
      });
      return;
    }

    track('tool_use', { tool: 'banned_words', platform: this.data.platform, ok: true });
    this._applyText(this.data.text, true);
  },

  replaceOne(e) {
    const { word, replace } = e.currentTarget.dataset;
    const nextText = (this.data.text || '').split(word).join(replace);
    this._applyText(nextText, true);
    wx.showToast({ title: `已替换为「${replace}」`, icon: 'none' });
  },

  replaceAll() {
    let nextText = this.data.text || '';
    const sorted = this.data.hits.slice().sort((a, b) => b.word.length - a.word.length);
    sorted.forEach((item) => {
      nextText = nextText.split(item.word).join(item.replace);
    });
    this._applyText(nextText, true);
    wx.showToast({ title: '已全部替换为安全词', icon: 'success' });
  },

  goTeleprompter() {
    const text = (this.data.text || '').trim();
    if (!text) return;
    wx.navigateTo({
      url: `/pages/fun/teleprompter/teleprompter?text=${encodeURIComponent(text)}`
    });
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'banned_words', ok: true });
    return {
      title: '违禁词检测｜发布前排查极限词与限流词',
      path: '/pages/creator/banned-words/banned-words'
    };
  }
});
