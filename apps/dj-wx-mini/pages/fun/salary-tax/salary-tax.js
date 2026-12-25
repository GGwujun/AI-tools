const { track } = require('../../../utils/track');

function numberToRmbUpper(raw) {
  const num = parseFloat(raw);
  if (isNaN(num) || num < 0) return '请输入有效金额';
  if (num === 0) return '零元整';
  if (num >= 1e12) return '金额过大（支持万亿以内）';

  const digits = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
  const units = ['', '拾', '佰', '仟'];
  const bigUnits = ['', '万', '亿'];

  const fixed = num.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  let intStr = '';
  if (Number(intPart) > 0) {
    let zeroCount = 0;
    const len = intPart.length;
    for (let i = 0; i < len; i += 1) {
      const n = Number(intPart[i]);
      const p = len - i - 1;
      const q = Math.floor(p / 4);
      const m = p % 4;
      if (n === 0) {
        zeroCount += 1;
      } else {
        if (zeroCount > 0) intStr += digits[0];
        zeroCount = 0;
        intStr += digits[n] + units[m];
      }
      if (m === 0 && zeroCount < 4) {
        intStr += bigUnits[q];
      }
    }
    intStr += '元';
  }

  const jiao = Number(decPart[0]);
  const fen = Number(decPart[1]);
  let decStr = '';
  if (jiao === 0 && fen === 0) {
    decStr = '整';
  } else {
    if (jiao > 0) decStr += `${digits[jiao]}角`;
    else if (intStr) decStr += '零';
    if (fen > 0) decStr += `${digits[fen]}分`;
  }
  return intStr + decStr;
}

const MONTHLY_BRACKETS = [
  { max: 3000, rate: 0.03, quick: 0 },
  { max: 12000, rate: 0.10, quick: 210 },
  { max: 25000, rate: 0.20, quick: 1410 },
  { max: 35000, rate: 0.25, quick: 2660 },
  { max: 55000, rate: 0.30, quick: 4410 },
  { max: 80000, rate: 0.35, quick: 7160 },
  { max: Infinity, rate: 0.45, quick: 15160 }
];

Page({
  data: {
    tab: 'rmb', // 'rmb' | 'salary'
    rmbInput: '12850.50',
    rmbUpper: '',
    grossSalary: '15000',
    fundRate: 12,
    specialMonth: '1500',
    salaryResult: null
  },

  onLoad(options) {
    const tab = (options && options.tab === 'salary') ? 'salary' : 'rmb';
    this.setData({ tab }, () => {
      this.calcRmb();
      this.calcSalary();
    });
  },

  switchTab(e) {
    this.setData({ tab: e.currentTarget.dataset.tab || 'rmb' });
  },

  onRmbInput(e) {
    this.setData({ rmbInput: e.detail.value || '' }, () => this.calcRmb());
  },

  pickRmbPreset(e) {
    this.setData({ rmbInput: e.currentTarget.dataset.val || '0' }, () => this.calcRmb());
  },

  calcRmb() {
    this.setData({ rmbUpper: numberToRmbUpper(this.data.rmbInput) });
  },

  copyRmb() {
    if (!this.data.rmbUpper) return;
    wx.setClipboardData({
      data: this.data.rmbUpper,
      success: () => {
        track('tool_use', { tool: 'rmb_upper', ok: true });
        wx.showToast({ title: '已复制财务大写金额', icon: 'success' });
      }
    });
  },

  onSalaryField(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: e.detail.value || '' }, () => this.calcSalary());
  },

  pickFundRate(e) {
    this.setData({ fundRate: Number(e.currentTarget.dataset.rate) || 12 }, () => this.calcSalary());
  },

  calcSalary() {
    const gross = Math.max(0, Number(this.data.grossSalary) || 0);
    const fRate = (Number(this.data.fundRate) || 0) / 100;
    const special = Math.max(0, Number(this.data.specialMonth) || 0);

    // 个人五险一金标准比例：养老8% + 医疗2% + 失业0.5% + 公积金 fRate
    const pension = +(gross * 0.08).toFixed(2);
    const medical = +(gross * 0.02).toFixed(2);
    const unemp = +(gross * 0.005).toFixed(2);
    const fund = +(gross * fRate).toFixed(2);
    const socialTotal = +(pension + medical + unemp + fund).toFixed(2);

    const taxable = Math.max(0, gross - 5000 - socialTotal - special);
    const b = MONTHLY_BRACKETS.find((x) => taxable <= x.max) || MONTHLY_BRACKETS[MONTHLY_BRACKETS.length - 1];
    const tax = Math.max(0, +(taxable * b.rate - b.quick).toFixed(2));
    const net = Math.max(0, +(gross - socialTotal - tax).toFixed(2));

    // 公司参考缴纳成本（养老16% + 医疗8% + 失业0.5% + 工伤0.5% + 公积金 fRate）
    const companyCost = +(gross * (0.25 + fRate) + gross).toFixed(2);

    this.setData({
      salaryResult: {
        net: net.toFixed(2),
        annualNet: (net * 12).toFixed(0),
        tax: tax.toFixed(2),
        pension: pension.toFixed(2),
        medical: medical.toFixed(2),
        unemp: unemp.toFixed(2),
        fund: fund.toFixed(2),
        socialTotal: socialTotal.toFixed(2),
        companyCost: companyCost.toFixed(0)
      }
    });
  },

  goBonusTax() {
    track('tool_use', { tool: 'salary_to_bonus', ok: true });
    wx.navigateTo({ url: '/pages/fun/bonus-tax/bonus-tax' });
  },

  onShareAppMessage() {
    return {
      title: '财务发票中文大写转换 + 税后月薪五险一金速算',
      path: `/pages/fun/salary-tax/salary-tax?tab=${this.data.tab}`
    };
  }
});
