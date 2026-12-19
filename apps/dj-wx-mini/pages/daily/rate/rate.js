// 今日汇率：常用货币兑人民币 + 双向快捷换算 + 点击牌价即算
const api = require('../../../config/api');
const { track, trackPageView } = require('../../../utils/track');

Page({
  data: {
    rates: [],
    updatedAt: '',
    loading: true,
    error: '',
    // 换算器
    direction: 'toCny', // toCny(外币->人民币) | fromCny(人民币->外币)
    amount: '100',
    quickAmounts: ['100', '500', '1000', '5000'],
    currencyIndex: 0,
    converted: '',
    resultUnit: '人民币 CNY',
    currencyNames: []
  },

  onLoad() {
    this.fetch();
  },

  onShow() {
    trackPageView('daily_rate');
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'daily_rate', ok: true });
    return { title: '今日汇率｜实时牌价与双向换算', path: '/pages/daily/rate/rate' };
  },

  fetch() {
    this.setData({ loading: true, error: '' });
    wx.request({
      url: api.dailyRateApi,
      timeout: 30000,
      success: (res) => {
        const payload = res.data || {};
        if (res.statusCode === 200 && payload.code === 200 && payload.data) {
          const rates = payload.data.rates || [];
          rates.forEach((r) => {
            const v = r.per * r.rate;
            r.display = v >= 1 ? v.toFixed(2) : v.toFixed(4);
          });
          this.setData({
            rates,
            updatedAt: payload.data.updated_at || '',
            currencyNames: rates.map((r) => r.name)
          }, () => this.convert());
        } else {
          this.setData({ error: payload.message || '汇率数据暂时不可用' });
        }
      },
      fail: () => this.setData({ error: '网络异常，请稍后重试' }),
      complete: () => this.setData({ loading: false })
    });
  },

  onAmountInput(e) {
    this.setData({ amount: e.detail.value }, () => this.convert());
  },

  setQuickAmount(e) {
    this.setData({ amount: String(e.currentTarget.dataset.val) }, () => this.convert());
  },

  onCurrencyChange(e) {
    this.setData({ currencyIndex: Number(e.detail.value) }, () => this.convert());
  },

  selectCurrencyRow(e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (idx < 0 || idx >= this.data.rates.length) return;
    this.setData({ currencyIndex: idx }, () => this.convert());
  },

  toggleDirection() {
    const next = this.data.direction === 'toCny' ? 'fromCny' : 'toCny';
    this.setData({ direction: next }, () => this.convert());
  },

  convert() {
    const rate = this.data.rates[this.data.currencyIndex];
    const amount = Number(this.data.amount);
    if (!rate || !(amount >= 0)) {
      this.setData({ converted: '' });
      return;
    }
    let val = 0;
    let resultUnit = '人民币 CNY';
    if (this.data.direction === 'toCny') {
      val = amount * rate.rate;
      resultUnit = '人民币 CNY';
    } else {
      val = rate.rate > 0 ? amount / rate.rate : 0;
      resultUnit = rate.name;
    }
    this.setData({
      converted: val.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','),
      resultUnit
    });
  },

  retry() {
    this.fetch();
  }
});
