const api = require('../../../config/api');
const storage = require('../../../utils/safe-storage');
const { track, trackFail } = require('../../../utils/track');

const BRIEF_CITIES = [
  { name: '上海', lat: 31.2304, lng: 121.4737 },
  { name: '北京', lat: 39.9042, lng: 116.4074 },
  { name: '广州', lat: 23.1291, lng: 113.2644 },
  { name: '深圳', lat: 22.5431, lng: 114.0579 },
  { name: '杭州', lat: 30.2741, lng: 120.1551 },
  { name: '成都', lat: 30.5728, lng: 104.0668 },
  { name: '武汉', lat: 30.5928, lng: 114.3055 },
  { name: '南京', lat: 32.0603, lng: 118.7969 },
  { name: '西安', lat: 34.3416, lng: 108.9398 },
  { name: '重庆', lat: 29.5630, lng: 106.5516 }
];
const CITY_IDX_KEY = 'briefCityIdx_v15';

function formatTodayLine() {
  const d = new Date();
  const weeks = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${weeks[d.getDay()]}`;
}

function getNextCountdown() {
  const now = new Date();
  const target = new Date('2027-02-06T00:00:00');
  const diff = Math.max(0, Math.ceil((target.getTime() - now.getTime()) / 86400000));
  return { name: '距离 2027 春节', days: String(diff), date: '2027-02-06' };
}

Page({
  data: {
    dateLine: formatTodayLine(),
    cityNames: BRIEF_CITIES.map((c) => c.name),
    cityIndex: 0,
    oil: { prov: '上海', p92: '--', sub: '正在获取实时油价…' },
    gold: { price: '--', pct: '行情', sub: '正在获取实时金价…' },
    sunset: { score: '--', grade: '观测', sub: '正在计算云量模型…' },
    countdown: getNextCountdown(),
    subOil: false,
    subSunset: false,
    generating: false
  },

  onLoad() {
    const savedIdx = Number(storage.get(CITY_IDX_KEY, 0)) || 0;
    const cityIndex = savedIdx >= 0 && savedIdx < BRIEF_CITIES.length ? savedIdx : 0;
    this.setData({
      cityIndex,
      subOil: !!storage.get('briefSubOil', false),
      subSunset: !!storage.get('briefSubSunset', false)
    });
    track('daily_view', { tool: 'brief' });
    this.fetchAll();
  },

  onCityChange(e) {
    const cityIndex = Number(e.detail.value) || 0;
    storage.set(CITY_IDX_KEY, cityIndex);
    this.setData({ cityIndex }, () => this.fetchAll());
  },

  fetchAll() {
    const city = BRIEF_CITIES[this.data.cityIndex] || BRIEF_CITIES[0];
    // 1. 油价
    wx.request({
      url: api.dailyOilApi,
      timeout: 8000,
      success: (res) => {
        const list = res.data?.data?.provinces || res.data?.provinces || [];
        const target = list.find((p) => (p.prov || '').includes(city.name)) || list[0];
        if (target) {
          const p92 = Number(target.p92 || target.p92Text || 0);
          this.setData({
            oil: {
              prov: target.prov || city.name,
              p92: p92 ? p92.toFixed(2) : '--',
              sub: p92 ? `50L 加满约 ¥${(p92 * 50).toFixed(0)}` : '点击查看 31 省油价'
            }
          });
        }
      },
      fail: (err) => trackFail('tool_fail', 'brief_oil', err)
    });

    // 2. 金价
    wx.request({
      url: api.dailyGoldApi,
      timeout: 8000,
      success: (res) => {
        const sh = res.data?.data?.sh || res.data?.sh;
        if (sh && sh.price) {
          const price = Number(sh.price);
          this.setData({
            gold: {
              price: price.toFixed(1),
              pct: sh.pctText || '实时',
              sub: `10g 约 ¥${Math.round(price * 10).toLocaleString()}`
            }
          });
        }
      },
      fail: (err) => trackFail('tool_fail', 'brief_gold', err)
    });

    // 3. 晚霞指数（按所选城市坐标）
    wx.request({
      url: `${api.dailySunsetApi}?lat=${city.lat}&lng=${city.lng}&mode=sunset&day=today`,
      timeout: 8000,
      success: (res) => {
        if (res.statusCode !== 200) {
          trackFail('tool_fail', 'brief_sunset', `HTTP ${res.statusCode}`);
          return;
        }
        const d = res.data?.data || res.data;
        if (d && d.score != null) {
          const win = d.window ? `${d.window.start}-${d.window.end}` : '点击查看云量';
          this.setData({
            sunset: {
              score: String(d.score),
              grade: d.score >= 75 ? '出片' : '可拍',
              sub: `${city.name}黄金窗 ${win}`
            }
          });
        }
      },
      fail: (err) => trackFail('tool_fail', 'brief_sunset', err)
    });
  },

  goPage(e) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.navigateTo({ url });
  },

  toggleSub(e) {
    const key = e.currentTarget.dataset.key;
    const scene = key === 'subOil' ? 'oil' : 'brief';
    const { requestSubscribe } = require('../../../utils/growth');
    requestSubscribe(scene);
    this.setData({ [key]: true });
    storage.set(key === 'subOil' ? 'briefSubOil' : 'briefSubSunset', true);
  },

  // 原生 Canvas 2D 本地绘制 750×1000 杂志风日签海报并保存相册
  generatePoster() {
    if (this.data.generating) return;
    this.setData({ generating: true });

    const query = wx.createSelectorQuery();
    query.select('#briefCanvas').fields({ node: true, size: true }).exec((res) => {
      const canvas = res && res[0] && res[0].node;
      if (!canvas) {
        this.setData({ generating: false });
        wx.showToast({ title: '画布初始化失败', icon: 'none' });
        return;
      }

      const W = 750;
      const H = 1000;
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');

      // 背景深蓝渐变
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, '#0F172A');
      bgGrad.addColorStop(1, '#1E293B');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // 顶部晚霞海报头图
      const heroGrad = ctx.createLinearGradient(0, 0, W, 380);
      heroGrad.addColorStop(0, '#1D4ED8');
      heroGrad.addColorStop(0.55, '#E11D48');
      heroGrad.addColorStop(1, '#F97316');
      ctx.fillStyle = heroGrad;
      ctx.fillRect(0, 0, W, 380);

      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = 'bold 26px sans-serif';
      ctx.fillText('DAILY BRIEF · 每日早报', 48, 76);

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 64px sans-serif';
      ctx.fillText('今日精选动态', 48, 250);

      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.font = '28px sans-serif';
      ctx.fillText(this.data.dateLine, 48, 316);

      // 3 格核心数据卡片
      const items = [
        { label: `${this.data.oil.prov} 92#油价`, val: `${this.data.oil.p92} 元`, sub: this.data.oil.sub },
        { label: '上海黄金', val: `${this.data.gold.price} 元/g`, sub: this.data.gold.sub },
        { label: '晚霞指数', val: `${this.data.sunset.score} 分`, sub: this.data.sunset.sub },
        { label: this.data.countdown.name, val: `${this.data.countdown.days} 天`, sub: this.data.countdown.date }
      ];

      items.forEach((it, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const x = 48 + col * 336;
        const y = 430 + row * 196;
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(x, y, 316, 172);
        ctx.fillStyle = '#94A3B8';
        ctx.font = '24px sans-serif';
        ctx.fillText(it.label, x + 26, y + 48);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 44px sans-serif';
        ctx.fillText(it.val, x + 26, y + 108);
        ctx.fillStyle = '#CBD5E1';
        ctx.font = '21px sans-serif';
        ctx.fillText(it.sub, x + 26, y + 148);
      });

      // 底部品牌引流栏
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 30px sans-serif';
      ctx.fillText('无水印助手 · 随身创作者工坊', 48, 896);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '24px sans-serif';
      ctx.fillText('微信搜索「无水印助手」，免费提取原片与 50+ 工具', 48, 940);

      wx.canvasToTempFilePath({
        canvas,
        fileType: 'png',
        success: (out) => {
          wx.saveImageToPhotosAlbum({
            filePath: out.tempFilePath,
            success: () => {
              track('save_ok', { tool: 'brief_poster' });
              wx.showToast({ title: '日签海报已存入相册', icon: 'success' });
            },
            fail: (err) => {
              trackFail('save_fail', 'brief_poster', err);
              wx.previewImage({ urls: [out.tempFilePath] });
            }
          });
        },
        fail: (err) => {
          trackFail('save_fail', 'brief_poster', err);
          wx.showToast({ title: '导出海报失败', icon: 'none' });
        },
        complete: () => this.setData({ generating: false })
      });
    });
  },

  onShareAppMessage() {
    return {
      title: `今日早报：92#油价 ${this.data.oil.p92}｜上海金 ${this.data.gold.price}｜晚霞指数 ${this.data.sunset.score}`,
      path: '/pages/daily/brief/brief'
    };
  }
});
