// 今日金价 - 国际/上海实时金价 + 克价换算
const api = require('../../../config/api');
const storage = require('../../../utils/safe-storage');
const { track, trackPageView } = require('../../../utils/track');

const OZ = 31.1035; // 1 金衡盎司 = 31.1035 克
const GOLD_LEDGER_KEY = 'goldHoldings_v1';

Page({
  data: {
    loading: true,
    intl: null,       // {price, change, change_pct, unit, name, time, date}
    sh: null,
    usdcny: null,
    updatedAt: '',
    convertedGram: '',  // 国际金折算 元/克
    calcUnitPrice: 0,
    calcUnitLabel: '',
    // 换算器
    grams: '',
    calcResult: '',
    // 我的攒金/金豆盈亏账本
    buyGrams: '',
    buyPrice: '',
    holdings: [],
    goldSummary: { totalGrams: '0', totalCost: '0', curValue: '0', profit: '0', profitPct: '0.0', isGain: true }
  },

  onLoad() {
    this.loadHoldings();
    this.fetch();
  },

  onShow() {
    trackPageView('daily_gold');
  },

  onPullDownRefresh() {
    this.fetch(() => wx.stopPullDownRefresh());
  },

  fetch(done) {
    wx.request({
      url: api.dailyGoldApi,
      timeout: 15000,
      success: (res) => {
        if (res.statusCode === 200 && res.data && res.data.code === 200) {
          const d = res.data.data || {};
          const intl = this.decorate(d.intl);
          const sh = this.decorate(d.sh);
          let convertedGram = '';
          if (intl && d.usdcny) {
            const v = intl.price / OZ * d.usdcny;
            convertedGram = v.toFixed(2);
          }
          const calcUnitPrice = (sh && sh.price) ? sh.price : (convertedGram ? parseFloat(convertedGram) : 0);
          const calcUnitLabel = (sh && sh.price)
            ? `上海金价 ${sh.priceText} 元/克`
            : (convertedGram ? `国际金折算 ${convertedGram} 元/克` : '');
          this.setData({
            loading: false,
            intl, sh,
            usdcny: d.usdcny,
            updatedAt: d.updated_at || '',
            convertedGram,
            calcUnitPrice,
            calcUnitLabel
          }, () => this.loadHoldings());
        } else {
          this.fail((res.data && res.data.message) || '金价获取失败');
        }
      },
      fail: () => this.fail('网络请求失败'),
      complete: () => done && done()
    });
  },

  // 涨跌展示字段：dir = up/down/flat，格式化文本
  decorate(q) {
    // 价格为 0 视为无效（数据源异常时段），整卡隐藏而不是显示 0.00
    if (!q || q.price == null || !(q.price > 0)) return null;
    const pct = q.change_pct;
    const dir = pct > 0 ? 'up' : (pct < 0 ? 'down' : 'flat');
    return Object.assign({}, q, {
      priceText: q.price.toFixed(2),
      hasChange: q.change != null || pct != null,
      changeText: (q.change != null ? (q.change > 0 ? '+' : '') + q.change.toFixed(2) : '--'),
      pctText: pct != null ? (pct > 0 ? '+' : '') + pct.toFixed(2) + '%' : '--',
      dir,
      arrow: dir === 'up' ? '↑' : (dir === 'down' ? '↓' : '')
    });
  },

  fail(msg) {
    this.setData({ loading: false });
    wx.showToast({ title: msg, icon: 'none' });
  },

  onGramsInput(e) {
    const grams = e.detail.value;
    const unitPrice = this.data.calcUnitPrice;
    let calcResult = '';
    const n = parseFloat(grams);
    if (n > 0 && unitPrice > 0) {
      calcResult = (n * unitPrice).toFixed(2);
    }
    this.setData({ grams, calcResult });
  },

  loadHoldings() {
    const list = storage.get(GOLD_LEDGER_KEY, []) || [];
    const curPrice = Number(this.data.calcUnitPrice) || 0;
    let totalGrams = 0;
    let totalCost = 0;
    list.forEach((h) => {
      totalGrams += Number(h.grams) || 0;
      totalCost += (Number(h.grams) || 0) * (Number(h.unitPrice) || 0);
    });
    const curValue = curPrice > 0 ? totalGrams * curPrice : totalCost;
    const profit = curValue - totalCost;
    const profitPct = totalCost > 0 ? ((profit / totalCost) * 100).toFixed(2) : '0.00';
    this.setData({
      holdings: list,
      goldSummary: {
        totalGrams: totalGrams.toFixed(2),
        totalCost: totalCost.toFixed(0),
        curValue: curValue.toFixed(0),
        profit: (profit >= 0 ? '+' : '') + profit.toFixed(1),
        profitPct: (profit >= 0 ? '+' : '') + profitPct,
        isGain: profit >= 0
      }
    });
  },

  onGoldField(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: e.detail.value || '' });
  },

  addHolding() {
    const g = parseFloat(this.data.buyGrams);
    const p = parseFloat(this.data.buyPrice) || Number(this.data.calcUnitPrice) || 0;
    if (!g || g <= 0 || !p || p <= 0) {
      wx.showToast({ title: '请输入买入克数和单价', icon: 'none' });
      return;
    }
    const now = new Date();
    const item = {
      id: Date.now(),
      date: `${now.getMonth() + 1}/${now.getDate()}`,
      grams: +g.toFixed(2),
      unitPrice: +p.toFixed(1),
      cost: +(g * p).toFixed(0)
    };
    const next = [item].concat(this.data.holdings).slice(0, 30);
    storage.set(GOLD_LEDGER_KEY, next);
    track('tool_use', { tool: 'gold_holding_add', ok: true });
    this.setData({ buyGrams: '', buyPrice: '' }, () => this.loadHoldings());
    wx.showToast({ title: '已记入攒金账本', icon: 'success' });
  },

  removeHolding(e) {
    const id = Number(e.currentTarget.dataset.id);
    const next = (this.data.holdings || []).filter((x) => x.id !== id);
    storage.set(GOLD_LEDGER_KEY, next);
    this.loadHoldings();
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'daily_gold', ok: true });
    return {
      title: this.data.intl ? `今日金价 | 国际金 ${this.data.intl.priceText} 美元/盎司` : '今日金价实时查询',
      path: '/pages/daily/gold/gold'
    };
  }
});
