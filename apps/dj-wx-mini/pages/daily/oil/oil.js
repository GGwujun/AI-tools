// 今日油价 - 31 省汽柴油价格 + 调价窗口提醒
const api = require('../../../config/api');
const { requestSubscribe } = require('../../../utils/growth');
const { track, trackPageView } = require('../../../utils/track');

Page({
  data: {
    loading: true,
    provinces: [],
    source: '',
    updatedAt: '',
    lastAdj: '',
    nextAdj: '',
    nextAdjDays: '',
    detectedProv: '',
    detectedCity: '',
    current: null,   // 当前选中省份
    currentIndex: 0,
    // 顺手算油费
    calcTab: 'tank',   // tank(加满一箱) | trip(行程油费)
    fuelType: 'p92',   // p92 | p95 | p0
    tankLiters: '50',
    tripKm: '300',
    tripConsump: '7.5',
    tankCost: '--',
    tripCost: '--',
    perKmCost: '--'
  },

  onLoad() {
    this.fetch();
  },

  onShow() {
    trackPageView('daily_oil');
  },

  onPullDownRefresh() {
    this.fetch(() => wx.stopPullDownRefresh());
  },

  fetch(done) {
    wx.request({
      url: api.dailyOilApi,
      timeout: 20000,
      success: (res) => {
        if (res.statusCode === 200 && res.data && res.data.code === 200) {
          const d = res.data.data || {};
          const provinces = (d.provinces || []).map((p) => Object.assign({}, p, {
            p92Text: p.p92 != null ? p.p92.toFixed(2) : '--',
            p95Text: p.p95 != null ? p.p95.toFixed(2) : '--',
            p0Text: p.p0 != null ? p.p0.toFixed(2) : '--',
            p98Text: p.p98 != null ? p.p98.toFixed(2) : null
          }));

          // 优先使用用户手动选过的省份；未手动选择时自动定位到当前 IP 所在省份，最后兜底北京
          const detectedProv = d.detected_prov || '';
          const detectedCity = d.detected_city || '';
          let idx = 0;
          const manualProv = wx.getStorageSync('dailyOilProv');
          if (manualProv) {
            const i = provinces.findIndex((p) => p.prov === manualProv);
            if (i >= 0) idx = i;
          } else if (detectedProv) {
            const i = provinces.findIndex((p) => p.prov === detectedProv);
            if (i >= 0) idx = i;
          }

          this.setData({
            loading: false,
            provinces,
            source: d.source || '',
            updatedAt: (d.updated_at || '').slice(0, 10),
            lastAdj: d.last_adj || '',
            nextAdj: d.next_adj || '',
            nextAdjDays: this.calcDays(d.next_adj),
            detectedProv,
            detectedCity,
            current: provinces[idx] || null,
            currentIndex: idx
          }, () => this.recalcFuel());
        } else {
          this.fail((res.data && res.data.message) || '油价获取失败');
        }
      },
      fail: () => this.fail('网络请求失败'),
      complete: () => done && done()
    });
  },

  fail(msg) {
    this.setData({ loading: false });
    wx.showToast({ title: msg, icon: 'none' });
  },

  calcDays(dateStr) {
    if (!dateStr) return '';
    const t = new Date(dateStr + 'T00:00:00+08:00').getTime();
    if (isNaN(t)) return '';
    const days = Math.ceil((t - Date.now()) / 86400000);
    if (days > 0) return `还有 ${days} 天`;
    if (days === 0) return '就在今天';
    return '已过';
  },

  selectProv(e) {
    const idx = e.currentTarget.dataset.index;
    const p = this.data.provinces[idx];
    if (!p) return;
    wx.setStorageSync('dailyOilProv', p.prov);
    this.setData({ current: p, currentIndex: idx }, () => this.recalcFuel());
  },

  jumpToDetected() {
    const prov = this.data.detectedProv;
    if (!prov) return;
    const idx = this.data.provinces.findIndex((p) => p.prov === prov);
    if (idx < 0) return;
    wx.removeStorageSync('dailyOilProv');
    this.setData({ current: this.data.provinces[idx], currentIndex: idx }, () => this.recalcFuel());
  },

  setCalcTab(e) {
    this.setData({ calcTab: e.currentTarget.dataset.val });
  },

  setFuelType(e) {
    this.setData({ fuelType: e.currentTarget.dataset.val }, () => this.recalcFuel());
  },

  setTankPreset(e) {
    this.setData({ tankLiters: String(e.currentTarget.dataset.val) }, () => this.recalcFuel());
  },

  onCalcInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [field]: e.detail.value }, () => this.recalcFuel());
  },

  recalcFuel() {
    const cur = this.data.current;
    if (!cur) return;
    const unitPrice = Number(cur[this.data.fuelType]);
    if (!(unitPrice > 0)) {
      this.setData({ tankCost: '--', tripCost: '--', perKmCost: '--' });
      return;
    }
    const liters = Number(this.data.tankLiters);
    const km = Number(this.data.tripKm);
    const consump = Number(this.data.tripConsump);
    const tankCost = liters > 0 ? (liters * unitPrice).toFixed(1) : '--';
    const tripCost = (km > 0 && consump > 0) ? ((km / 100) * consump * unitPrice).toFixed(1) : '--';
    const perKmCost = consump > 0 ? ((consump / 100) * unitPrice).toFixed(2) : '--';
    this.setData({ tankCost, tripCost, perKmCost });
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'daily_oil', ok: true });
    return {
      title: `今日油价 | ${this.data.current ? this.data.current.prov + ' 92#' + this.data.current.p92Text + ' 元/升' : '31 省汽柴油价查询'}`,
      path: '/pages/daily/oil/oil'
    };
  },

  subscribeOil() {
    const prov = (this.data.current && this.data.current.prov) || this.data.detectedProv || '';
    requestSubscribe('oil', { prov });
  }
});
