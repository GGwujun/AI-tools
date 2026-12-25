const { track } = require('../../../utils/track');

// 综合所得年度税率表（7级）
const ANNUAL_BRACKETS = [
  { max: 36000, rate: 0.03, quick: 0 },
  { max: 144000, rate: 0.10, quick: 2520 },
  { max: 300000, rate: 0.20, quick: 16920 },
  { max: 420000, rate: 0.25, quick: 31920 },
  { max: 660000, rate: 0.30, quick: 52920 },
  { max: 960000, rate: 0.35, quick: 85920 },
  { max: Infinity, rate: 0.45, quick: 181920 }
];

// 年终奖单独计税月度换算税率表
const BONUS_MONTHLY_BRACKETS = [
  { max: 3000, rate: 0.03, quick: 0 },
  { max: 12000, rate: 0.10, quick: 210 },
  { max: 25000, rate: 0.20, quick: 1410 },
  { max: 35000, rate: 0.25, quick: 2660 },
  { max: 55000, rate: 0.30, quick: 4410 },
  { max: 80000, rate: 0.35, quick: 7160 },
  { max: Infinity, rate: 0.45, quick: 15160 }
];

// 年终奖 6 大“多发1元少拿数千”缩水盲区
const TRAP_ZONES = [
  { low: 36000, high: 38566.67, safe: 36000 },
  { low: 144000, high: 160500, safe: 144000 },
  { low: 300000, high: 318333.33, safe: 300000 },
  { low: 420000, high: 447500, safe: 420000 },
  { low: 660000, high: 706538.46, safe: 660000 },
  { low: 960000, high: 1120000, safe: 960000 }
];

function calcAnnualTax(taxable) {
  const t = Math.max(0, Number(taxable) || 0);
  const b = ANNUAL_BRACKETS.find((x) => t <= x.max) || ANNUAL_BRACKETS[ANNUAL_BRACKETS.length - 1];
  return Math.max(0, +(t * b.rate - b.quick).toFixed(2));
}

function calcSeparateBonusTax(bonus) {
  const bVal = Math.max(0, Number(bonus) || 0);
  if (bVal <= 0) return { tax: 0, rate: 3 };
  const m = bVal / 12;
  const br = BONUS_MONTHLY_BRACKETS.find((x) => m <= x.max) || BONUS_MONTHLY_BRACKETS[BONUS_MONTHLY_BRACKETS.length - 1];
  return {
    tax: Math.max(0, +(bVal * br.rate - br.quick).toFixed(2)),
    rate: Math.round(br.rate * 100)
  };
}

Page({
  data: {
    bonus: '50000',
    annualSalary: '180000',
    socialYear: '36000',
    specialYear: '18000',
    result: null
  },

  onLoad() {
    this.compute();
  },

  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [field]: e.detail.value }, () => this.compute());
  },

  addSpecialPreset(e) {
    const add = Number(e.currentTarget.dataset.add || 0);
    const cur = Number(this.data.specialYear || 0);
    this.setData({ specialYear: String(cur + add) }, () => this.compute());
  },

  resetSpecial() {
    this.setData({ specialYear: '0' }, () => this.compute());
  },

  compute() {
    const bonus = Math.max(0, Number(this.data.bonus) || 0);
    const salary = Math.max(0, Number(this.data.annualSalary) || 0);
    const social = Math.max(0, Number(this.data.socialYear) || 0);
    const special = Math.max(0, Number(this.data.specialYear) || 0);

    const salaryTaxable = Math.max(0, salary - 60000 - social - special);
    const salaryTaxOnly = calcAnnualTax(salaryTaxable);

    // 方案 A：年终奖单独计税
    const sep = calcSeparateBonusTax(bonus);
    const totalTaxA = +(salaryTaxOnly + sep.tax).toFixed(2);
    const netBonusA = +(bonus - sep.tax).toFixed(2);

    // 方案 B：并入当年综合所得
    const mergedTaxable = Math.max(0, salary + bonus - 60000 - social - special);
    const totalTaxB = calcAnnualTax(mergedTaxable);
    const bonusAddedTaxB = +(totalTaxB - salaryTaxOnly).toFixed(2);
    const netBonusB = +(bonus - bonusAddedTaxB).toFixed(2);

    const diff = +(totalTaxB - totalTaxA).toFixed(2);
    const recommend = diff >= 0 ? 'separate' : 'merge';
    const saveAmount = Math.abs(diff).toFixed(2);

    // 检查是否命中年终奖单独计税缩水盲区
    const hitTrap = TRAP_ZONES.find((z) => bonus > z.low && bonus <= z.high);
    let trapMsg = '';
    if (hitTrap) {
      const safeTax = calcSeparateBonusTax(hitTrap.safe).tax;
      const safeNet = hitTrap.safe - safeTax;
      const loss = +(safeNet - netBonusA).toFixed(0);
      trapMsg = `警告：¥${bonus} 落入「单独计税缩水盲区」（¥${hitTrap.low}~¥${Math.round(hitTrap.high)}）！相比发 ¥${hitTrap.safe}，实际到手反而少约 ¥${Math.max(0, loss)}。建议选择并入综合所得，或与公司沟通拆分至次月工资。`;
    }

    this.setData({
      result: {
        bonus: bonus.toFixed(0),
        sepRate: sep.rate,
        sepTax: sep.tax.toFixed(2),
        netBonusA: netBonusA.toFixed(2),
        totalTaxA: totalTaxA.toFixed(2),
        bonusAddedTaxB: bonusAddedTaxB.toFixed(2),
        netBonusB: netBonusB.toFixed(2),
        totalTaxB: totalTaxB.toFixed(2),
        recommend,
        recommendText: recommend === 'separate' ? '推荐：年终奖单独计税' : '推荐：并入综合所得计税',
        saveAmount,
        trapMsg
      }
    });
  },

  copySummary() {
    const r = this.data.result;
    if (!r) return;
    const text = `【年终奖省税测算】\n年终奖：¥${r.bonus}\n方案A（单独计税）：税 ¥${r.sepTax}，到手 ¥${r.netBonusA}\n方案B（并入综合所得）：新增税 ¥${r.bonusAddedTaxB}，到手 ¥${r.netBonusB}\n结论：${r.recommendText}，立省 ¥${r.saveAmount}${r.trapMsg ? '\n' + r.trapMsg : ''}`;
    wx.setClipboardData({
      data: text,
      success: () => {
        track('tool_use', { tool: 'bonus_tax', ok: true });
        wx.showToast({ title: '已复制测算对比', icon: 'success' });
      }
    });
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'bonus_tax', ok: true });
    return {
      title: '年终奖单独计税还是并入综合所得？一秒算出哪种多拿几千块',
      path: '/pages/fun/bonus-tax/bonus-tax'
    };
  }
});
