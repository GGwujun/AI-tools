// 纯本地规则违禁词/限流词检测（不调用 AI，100% 个人主体合规）
const RULES = [
  // 广告法极限词
  { word: '第一', category: '极限词', level: 'high', suggest: '领先 / 优选 / 口碑好', replace: '优选' },
  { word: '全网最低', category: '极限词', level: 'high', suggest: '性价比很高 / 划算', replace: '超划算' },
  { word: '国家级', category: '极限词', level: 'high', suggest: '专业级 / 高标准', replace: '专业级' },
  { word: '顶级', category: '极限词', level: 'high', suggest: '优质 / 旗舰', replace: '旗舰' },
  { word: '绝对', category: '极限词', level: 'high', suggest: '非常 / 相当', replace: '非常' },
  { word: '永久', category: '极限词', level: 'high', suggest: '长效 / 持久', replace: '持久' },
  { word: '史无前例', category: '极限词', level: 'high', suggest: '少见 / 难得', replace: '难得' },
  { word: '100%', category: '极限词', level: 'high', suggest: '绝大多数 / 几乎全部', replace: '几乎全部' },
  { word: '根治', category: '医疗夸大', level: 'high', suggest: '改善 / 缓解', replace: '缓解' },
  { word: '秒杀', category: '促销敏感', level: 'mid', suggest: '限时福利 / 特惠', replace: '限时特惠' },
  // 平台导流与限流词
  { word: '加微信', category: '站外导流', level: 'high', suggest: '私信交流 / 评论区见', replace: '私信交流' },
  { word: '加我V', category: '站外导流', level: 'high', suggest: '主页了解 / 私信沟通', replace: '私信沟通' },
  { word: '私聊领', category: '站外导流', level: 'mid', suggest: '评论区分享', replace: '评论区分享' },
  { word: '免费领', category: '诱导互动', level: 'mid', suggest: '分享给大家', replace: '分享给大家' },
  { word: '点赞关注', category: '诱导互动', level: 'mid', suggest: '收藏备用 / 喜欢记得留个脚印', replace: '收藏备用' },
  { word: '转发抽奖', category: '诱导互动', level: 'mid', suggest: '评论区互动', replace: '评论区互动' },
  { word: '暴富', category: '夸大收益', level: 'high', suggest: '副业增收 / 提升收入', replace: '提升收入' },
  { word: '日入过万', category: '夸大收益', level: 'high', suggest: '记录真实收入', replace: '记录真实收入' },
  { word: '稳赚不赔', category: '夸大收益', level: 'high', suggest: '理性参考', replace: '理性参考' }
];

function detectHits(text) {
  const content = String(text || '');
  const hits = [];
  RULES.forEach((rule) => {
    if (content.includes(rule.word)) {
      hits.push(rule);
    }
  });
  return hits;
}

Page({
  data: {
    text: '',
    readSeconds: 0,
    checked: false,
    hits: []
  },

  onLoad(options) {
    if (options && options.text) {
      const text = decodeURIComponent(options.text);
      this.setData({
        text,
        readSeconds: Math.ceil(text.trim().length / 4.2),
        checked: true,
        hits: detectHits(text)
      });
    }
  },

  onInput(e) {
    const text = e.detail.value || '';
    this.setData({
      text,
      readSeconds: Math.ceil(text.trim().length / 4.2),
      checked: false
    });
  },

  pasteText() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim();
        if (!text) {
          wx.showToast({ title: '剪贴板为空', icon: 'none' });
          return;
        }
        this.setData({
          text,
          readSeconds: Math.ceil(text.length / 4.2),
          checked: false
        });
      }
    });
  },

  clearText() {
    this.setData({ text: '', readSeconds: 0, checked: false, hits: [] });
  },

  fillDemo() {
    const demo = '全网最低价！这款顶级好物绝对让你100%满意，喜欢记得点赞关注，想要教程加微信免费领！';
    this.setData({
      text: demo,
      readSeconds: Math.ceil(demo.length / 4.2),
      checked: true,
      hits: detectHits(demo)
    });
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

    const hits = detectHits(text);
    this.setData({ checked: true, hits });
  },

  replaceOne(e) {
    const { word, replace } = e.currentTarget.dataset;
    const nextText = (this.data.text || '').split(word).join(replace);
    const hits = detectHits(nextText);
    this.setData({
      text: nextText,
      readSeconds: Math.ceil(nextText.trim().length / 4.2),
      checked: true,
      hits
    });
    wx.showToast({ title: `已替换为「${replace}」`, icon: 'none' });
  },

  replaceAll() {
    let nextText = this.data.text || '';
    this.data.hits.forEach((item) => {
      nextText = nextText.split(item.word).join(item.replace);
    });
    const hits = detectHits(nextText);
    this.setData({
      text: nextText,
      readSeconds: Math.ceil(nextText.trim().length / 4.2),
      checked: true,
      hits
    });
    wx.showToast({ title: '已一键净化全部风险词', icon: 'success' });
  },

  goTeleprompter() {
    const text = (this.data.text || '').trim();
    if (!text) {
      wx.showToast({ title: '请先输入文案', icon: 'none' });
      return;
    }
    wx.navigateTo({
      url: `/pages/fun/teleprompter/teleprompter?text=${encodeURIComponent(text.slice(0, 1500))}`
    });
  }
});
