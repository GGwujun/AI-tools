// 房贷计算器 Pro：月供双方式对比（商贷/公积金/组合）+ 3种现状提前还款（等额本息/本金全支持）+ LPR 降息对比
const { track, trackPageView, trackAction } = require('../../../utils/track');
const { subscribeSchedule } = require('../../../utils/growth');

const STORAGE_KEY = 'mortgageProDraftV2';

function pmt(P, r, n) {
  if (!(P > 0) || !(n > 0)) return 0;
  if (!(r > 0)) return P / n;
  const pow = Math.pow(1 + r, n);
  return (P * r * pow) / (pow - 1);
}

// 等额本息第 k 期后剩余本金
function epBalanceAfter(P, r, n, k) {
  if (k <= 0) return P;
  if (k >= n) return 0;
  if (!(r > 0)) return P * (1 - k / n);
  const powK = Math.pow(1 + r, k);
  const M = pmt(P, r, n);
  return Math.max(0, P * powK - (M * (powK - 1)) / r);
}

// 已知原贷 P、期数 n、月利率 r、已还本金 paidP，反推等额本息已还期数
function epInvertMonthsByPrincipal(P, r, n, paidP) {
  const targetBal = Math.max(0, P - paidP);
  if (targetBal <= 0) return n;
  if (paidP <= 0) return 0;
  if (!(r > 0)) return Math.round((paidP / P) * n);
  let lo = 0;
  let hi = n;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (epBalanceAfter(P, r, n, mid) > targetBal) lo = mid;
    else hi = mid;
  }
  return Math.min(n - 1, Math.max(1, Math.round((lo + hi) / 2)));
}

// 已知原贷 P、期数 n、月利率 r、已还本息总额 paidTotal，反推已还期数（支持等额本息/本金）
function invertMonthsByTotalPaid(P, r, n, paidTotal, repayType) {
  if (paidTotal <= 0) return 0;
  if (repayType === 'ep') {
    const M = pmt(P, r, n);
    if (!(M > 0)) return 0;
    return Math.min(n - 1, Math.max(1, Math.round(paidTotal / M)));
  }
  // 等额本金：逐月累加本息
  const mp = P / n;
  let acc = 0;
  for (let k = 1; k < n; k++) {
    const balBefore = P - mp * (k - 1);
    acc += mp + balBefore * r;
    if (acc >= paidTotal) return k;
  }
  return n - 1;
}

function fmtMoney(v) {
  const n = Number(v) || 0;
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fmtWan(v) {
  return ((Number(v) || 0) / 10000).toFixed(2);
}

function fmtMonthsToYearText(months) {
  const m = Math.max(0, Math.round(Number(months) || 0));
  const y = Math.floor(m / 12);
  const rem = m % 12;
  if (y > 0 && rem > 0) return `${y}年${rem}个月`;
  if (y > 0) return `${y}年`;
  return `${rem}个月`;
}

Page({
  data: {
    tab: 'monthly', // monthly | prepay | lpr
    // Tab 1: 月供对比
    loanType: 'biz', // biz | fund | combo
    bizAmount: '100',
    bizRate: '3.30',
    fundAmount: '60',
    fundRate: '2.85',
    years: '30',
    yearPresets: [10, 15, 20, 25, 30],
    monthlyResult: null,
    showSchedule: false,
    scheduleMode: 'ep', // ep | pr
    repayDays: Array.from({ length: 28 }, (_, i) => `每月 ${i + 1} 日`),
    repayDayIndex: 19,
    // Tab 2: 提前还款
    prepayInputMode: 'rest', // rest(剩余本金+期数) | paid(原贷+已还期数) | amt(原贷+已还金额)
    prepayRepayType: 'ep',   // ep(等额本息) | pr(等额本金)
    paidAmtKind: 'principal', // principal(已还本金) | total(已还本息总额)
    remBalance: '42.5',
    remMonths: '220',
    origAmount: '50',
    origYears: '20',
    paidMonths: '20',
    paidAmount: '7.5',
    prepayRate: '3.30',
    prepayAmount: '10',
    prepayResult: null,
    chainCount: 0,
    chainSavedTotal: 0,
    // Tab 3: LPR 降息对比
    lprBalance: '80',
    lprMonths: '240',
    lprOldRate: '4.20',
    lprNewRate: '3.30',
    lprRepayType: 'ep',
    lprResult: null
  },

  onLoad() {
    try {
      const saved = wx.getStorageSync(STORAGE_KEY);
      if (saved && typeof saved === 'object') {
        this.setData(Object.assign({}, saved));
      }
    } catch (e) {}
    this.calcMonthly(true);
  },

  onShow() {
    trackPageView('fun_mortgage');
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'fun_mortgage', ok: true });
    return {
      title: '房贷计算器｜月供对比、提前还款与降息测算',
      path: '/pages/fun/mortgage/mortgage'
    };
  },

  _saveDraft() {
    const d = this.data;
    try {
      wx.setStorageSync(STORAGE_KEY, {
        loanType: d.loanType,
        bizAmount: d.bizAmount,
        bizRate: d.bizRate,
        fundAmount: d.fundAmount,
        fundRate: d.fundRate,
        years: d.years,
        prepayInputMode: d.prepayInputMode,
        prepayRepayType: d.prepayRepayType,
        paidAmtKind: d.paidAmtKind,
        remBalance: d.remBalance,
        remMonths: d.remMonths,
        origAmount: d.origAmount,
        origYears: d.origYears,
        paidMonths: d.paidMonths,
        paidAmount: d.paidAmount,
        prepayRate: d.prepayRate,
        prepayAmount: d.prepayAmount,
        lprBalance: d.lprBalance,
        lprMonths: d.lprMonths,
        lprOldRate: d.lprOldRate,
        lprNewRate: d.lprNewRate,
        lprRepayType: d.lprRepayType
      });
    } catch (e) {}
  },

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    trackAction('fun_mortgage', `tab_${tab}`);
    this.setData({ tab });
    if (tab === 'prepay' && !this.data.prepayResult) this.calcPrepay(true);
    if (tab === 'lpr' && !this.data.lprResult) this.calcLpr(true);
  },

  onRepayDayPick(e) {
    const idx = Number(e.detail.value);
    const day = idx + 1;
    this.setData({ repayDayIndex: idx });
    const r = this.data.monthlyResult;
    const note = r ? `月供约 ${r.epMonthly} 元，请检查余额` : '明天是房贷还款日，请检查余额';
    subscribeSchedule({
      kind: 'mortgage',
      title: `房贷每月${day}日还款提醒`,
      repay_day: day,
      remind_before_days: 1,
      note,
      page: 'pages/fun/mortgage/mortgage'
    });
  },

  onFieldInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [field]: e.detail.value });
  },

  setLoanType(e) {
    this.setData({ loanType: e.currentTarget.dataset.val }, () => this.calcMonthly(true));
  },

  setYearPreset(e) {
    this.setData({ years: String(e.currentTarget.dataset.y) }, () => this.calcMonthly(true));
  },

  // -------------------- Tab 1: 月供对比 --------------------
  calcMonthly(silent) {
    const d = this.data;
    const years = Number(d.years);
    if (!(years >= 1 && years <= 30)) {
      if (!silent) wx.showToast({ title: '贷款年限请填 1~30 年', icon: 'none' });
      return;
    }
    const n = Math.round(years * 12);
    const parts = [];
    if (d.loanType !== 'fund') {
      const amt = Number(d.bizAmount);
      const rate = Number(d.bizRate);
      if (!(amt > 0 && amt <= 10000) || !(rate >= 0 && rate < 15)) {
        if (!silent) wx.showToast({ title: '请检查商贷金额与利率', icon: 'none' });
        return;
      }
      parts.push({ P: amt * 10000, r: rate / 100 / 12 });
    }
    if (d.loanType !== 'biz') {
      const famt = Number(d.fundAmount);
      const frate = Number(d.fundRate);
      if (!(famt > 0 && famt <= 10000) || !(frate >= 0 && frate < 15)) {
        if (!silent) wx.showToast({ title: '请检查公积金金额与利率', icon: 'none' });
        return;
      }
      parts.push({ P: famt * 10000, r: frate / 100 / 12 });
    }

    let totP = 0;
    let epM = 0;
    let epInt = 0;
    let prFirst = 0;
    let prLast = 0;
    let prDecay = 0;
    let prInt = 0;

    parts.forEach(({ P, r }) => {
      totP += P;
      const m = pmt(P, r, n);
      epM += m;
      epInt += m * n - P;

      const mp = P / n;
      const f = mp + P * r;
      const l = mp + mp * r;
      prFirst += f;
      prLast += l;
      prDecay += mp * r;
      prInt += ((f + l) / 2) * n - P;
    });

    const crossMonth = prDecay > 0 ? Math.ceil((prFirst - epM) / prDecay) + 1 : 0;
    const crossYear = crossMonth > 0 ? Math.min(years, Math.max(1, Math.ceil(crossMonth / 12))) : 0;

    // 生成按年汇总表（同时算等额本息与等额本金）
    const schedEp = [];
    const schedPr = [];
    const totalYears = Math.ceil(n / 12);
    const epBals = parts.map((x) => x.P);
    const epMs = parts.map((x) => pmt(x.P, x.r, n));
    const prBals = parts.map((x) => x.P);
    const prMps = parts.map((x) => x.P / n);

    for (let yr = 1; yr <= totalYears; yr++) {
      let yEpP = 0;
      let yEpI = 0;
      let yPrP = 0;
      let yPrI = 0;
      const monthsInYr = Math.min(12, n - (yr - 1) * 12);
      for (let m = 0; m < monthsInYr; m++) {
        parts.forEach((part, idx) => {
          // 等额本息
          const i1 = epBals[idx] * part.r;
          const p1 = Math.min(epBals[idx], epMs[idx] - i1);
          epBals[idx] = Math.max(0, epBals[idx] - p1);
          yEpP += p1;
          yEpI += i1;
          // 等额本金
          const i2 = prBals[idx] * part.r;
          const p2 = Math.min(prBals[idx], prMps[idx]);
          prBals[idx] = Math.max(0, prBals[idx] - p2);
          yPrP += p2;
          yPrI += i2;
        });
      }
      const remEp = epBals.reduce((a, b) => a + b, 0);
      const remPr = prBals.reduce((a, b) => a + b, 0);
      schedEp.push({
        year: yr,
        principal: fmtWan(yEpP),
        interest: fmtWan(yEpI),
        remain: fmtWan(remEp)
      });
      schedPr.push({
        year: yr,
        principal: fmtWan(yPrP),
        interest: fmtWan(yPrI),
        remain: fmtWan(remPr)
      });
    }

    const diffInt = Math.max(0, epInt - prInt);
    this._saveDraft();
    if (!silent) track('tool_use', { tool: 'fun_mortgage_monthly', ok: true });

    this.setData({
      monthlyResult: {
        totPrincipalWan: fmtWan(totP),
        months: n,
        epMonthly: fmtMoney(epM),
        epInterestWan: fmtWan(epInt),
        epTotalWan: fmtWan(totP + epInt),
        prFirst: fmtMoney(prFirst),
        prLast: fmtMoney(prLast),
        prDecay: fmtMoney(prDecay),
        prInterestWan: fmtWan(prInt),
        prTotalWan: fmtWan(totP + prInt),
        diffInterestWan: fmtWan(diffInt),
        crossYear,
        schedEp,
        schedPr
      }
    });
  },

  toggleSchedule() {
    this.setData({ showSchedule: !this.data.showSchedule });
  },

  setScheduleMode(e) {
    this.setData({ scheduleMode: e.currentTarget.dataset.val });
  },

  // -------------------- Tab 2: 提前还款 --------------------
  setPrepayInputMode(e) {
    this.setData({ prepayInputMode: e.currentTarget.dataset.val, chainCount: 0, chainSavedTotal: 0 });
  },

  setPrepayRepayType(e) {
    this.setData({ prepayRepayType: e.currentTarget.dataset.val }, () => this.calcPrepay(true));
  },

  setPaidAmtKind(e) {
    this.setData({ paidAmtKind: e.currentTarget.dataset.val });
  },

  setPrepayQuick(e) {
    const val = e.currentTarget.dataset.val;
    if (val === 'all') {
      const cur = this._resolvePrepayBase(true);
      if (cur && cur.B > 0) {
        this.setData({ prepayAmount: (cur.B / 10000).toFixed(2) }, () => this.calcPrepay(true));
      }
      return;
    }
    this.setData({ prepayAmount: String(val) }, () => this.calcPrepay(true));
  },

  _resolvePrepayBase(silent) {
    const d = this.data;
    const ratePct = Number(d.prepayRate);
    if (!(ratePct >= 0 && ratePct < 15)) {
      if (!silent) wx.showToast({ title: '年利率请填 0~15%', icon: 'none' });
      return null;
    }
    const r = ratePct / 100 / 12;
    let B = 0;
    let restN = 0;
    let derivedNote = '';

    if (d.prepayInputMode === 'rest') {
      const balWan = Number(d.remBalance);
      const mon = Math.round(Number(d.remMonths));
      if (!(balWan > 0 && balWan <= 10000)) {
        if (!silent) wx.showToast({ title: '剩余本金请填 0.1~10000 万', icon: 'none' });
        return null;
      }
      if (!(mon >= 1 && mon <= 360)) {
        if (!silent) wx.showToast({ title: '剩余期数请填 1~360 期', icon: 'none' });
        return null;
      }
      B = balWan * 10000;
      restN = mon;
    } else if (d.prepayInputMode === 'paid') {
      const origWan = Number(d.origAmount);
      const yr = Number(d.origYears);
      const k = Math.round(Number(d.paidMonths));
      const n = Math.round(yr * 12);
      if (!(origWan > 0 && origWan <= 10000) || !(yr >= 1 && yr <= 30)) {
        if (!silent) wx.showToast({ title: '请检查原贷款总额与年限', icon: 'none' });
        return null;
      }
      if (!(k >= 0 && k < n)) {
        if (!silent) wx.showToast({ title: `已还期数需在 0~${n - 1} 之间`, icon: 'none' });
        return null;
      }
      const P = origWan * 10000;
      restN = n - k;
      B = d.prepayRepayType === 'ep' ? epBalanceAfter(P, r, n, k) : P * (1 - k / n);
      derivedNote = `推算当前剩余本金 ${fmtWan(B)} 万，剩余 ${restN} 期`;
    } else {
      const origWan = Number(d.origAmount);
      const yr = Number(d.origYears);
      const paidWan = Number(d.paidAmount);
      const n = Math.round(yr * 12);
      if (!(origWan > 0 && origWan <= 10000) || !(yr >= 1 && yr <= 30)) {
        if (!silent) wx.showToast({ title: '请检查原贷款总额与年限', icon: 'none' });
        return null;
      }
      if (!(paidWan >= 0)) {
        if (!silent) wx.showToast({ title: '请填写有效的已还金额', icon: 'none' });
        return null;
      }
      const P = origWan * 10000;
      const paidYuan = paidWan * 10000;
      let k = 0;
      if (d.paidAmtKind === 'principal') {
        if (paidYuan >= P) {
          if (!silent) wx.showToast({ title: '已还本金不能大于等于原贷款额', icon: 'none' });
          return null;
        }
        B = P - paidYuan;
        k = d.prepayRepayType === 'ep'
          ? epInvertMonthsByPrincipal(P, r, n, paidYuan)
          : Math.min(n - 1, Math.max(0, Math.round((paidYuan / P) * n)));
        restN = Math.max(1, n - k);
      } else {
        k = invertMonthsByTotalPaid(P, r, n, paidYuan, d.prepayRepayType);
        restN = Math.max(1, n - k);
        B = d.prepayRepayType === 'ep' ? epBalanceAfter(P, r, n, k) : P * (1 - k / n);
      }
      derivedNote = `反推已还约 ${k} 期，当前剩余本金 ${fmtWan(B)} 万、剩 ${restN} 期`;
    }

    return { B, restN, r, derivedNote };
  },

  calcPrepay(silent) {
    const base = this._resolvePrepayBase(silent);
    if (!base) return;
    const { B, restN, r, derivedNote } = base;
    const prepayWan = Number(this.data.prepayAmount);
    if (!(prepayWan > 0)) {
      if (!silent) wx.showToast({ title: '请输入本次提前还款金额', icon: 'none' });
      return;
    }

    const X = Math.min(B, prepayWan * 10000);
    const B2 = Math.max(0, B - X);
    const isSettleAll = B2 < 1;
    const isEp = this.data.prepayRepayType === 'ep';

    let oldM = 0;
    let oldRestInterest = 0;
    let shortenMonths = 0;
    let shortenInterest = 0;
    let shortenMonthlyText = '';
    let reduceMonthly = 0;
    let reduceInterest = 0;
    let reduceDecay = 0;

    if (isEp) {
      oldM = pmt(B, r, restN);
      oldRestInterest = Math.max(0, oldM * restN - B);
      if (isSettleAll) {
        shortenMonths = 0;
        shortenInterest = 0;
        reduceMonthly = 0;
        reduceInterest = 0;
      } else {
        // 策略 A：月供不变，缩短期限
        if (r > 0 && oldM > B2 * r) {
          shortenMonths = Math.max(1, Math.ceil(Math.log(oldM / (oldM - B2 * r)) / Math.log(1 + r)));
        } else {
          shortenMonths = Math.max(1, Math.ceil(B2 / Math.max(1, oldM)));
        }
        shortenMonths = Math.min(restN, shortenMonths);
        // 精确最后尾款计息
        let bal = B2;
        let totIntA = 0;
        for (let i = 0; i < shortenMonths; i++) {
          const it = bal * r;
          const pp = Math.min(bal, oldM - it);
          totIntA += it;
          bal = Math.max(0, bal - pp);
        }
        shortenInterest = totIntA;
        shortenMonthlyText = `${fmtMoney(oldM)} 元（不变）`;

        // 策略 B：期限不变，减少月供
        reduceMonthly = pmt(B2, r, restN);
        reduceInterest = Math.max(0, reduceMonthly * restN - B2);
      }
    } else {
      // 等额本金
      const oldMp = B / restN;
      oldM = oldMp + B * r;
      oldRestInterest = Math.max(0, ((B * r + oldMp * r) / 2) * restN);
      if (isSettleAll) {
        shortenMonths = 0;
        shortenInterest = 0;
        reduceMonthly = 0;
        reduceInterest = 0;
      } else {
        // 策略 A：每月所还本金不变，缩短期限
        shortenMonths = Math.min(restN, Math.max(1, Math.ceil(B2 / oldMp)));
        const shMp = B2 / shortenMonths;
        shortenInterest = Math.max(0, ((B2 * r + shMp * r) / 2) * shortenMonths);
        const shFirst = shMp + B2 * r;
        shortenMonthlyText = `首月 ${fmtMoney(shFirst)} 元`;

        // 策略 B：期限不变，减少月供（每期本金同步降低）
        const newMp = B2 / restN;
        reduceMonthly = newMp + B2 * r;
        reduceDecay = newMp * r;
        reduceInterest = Math.max(0, ((B2 * r + newMp * r) / 2) * restN);
      }
    }

    const shortenSaved = Math.max(0, oldRestInterest - shortenInterest);
    const reduceSaved = Math.max(0, oldRestInterest - reduceInterest);
    const savedMonths = Math.max(0, restN - shortenMonths);
    const monthlyDrop = Math.max(0, oldM - reduceMonthly);

    this._saveDraft();
    if (!silent) track('tool_use', { tool: 'fun_mortgage_prepay', ok: true });

    this.setData({
      prepayResult: {
        isEp,
        isSettleAll,
        derivedNote,
        curBalWan: fmtWan(B),
        afterBalWan: fmtWan(B2),
        afterBalRaw: Number((B2 / 10000).toFixed(2)),
        restMonths: restN,
        oldMonthly: fmtMoney(oldM),
        oldRestInterestWan: fmtWan(oldRestInterest),
        // 策略 A：缩短期限
        shortenSavedWan: fmtWan(shortenSaved),
        shortenSavedRaw: shortenSaved,
        shortenMonths,
        savedMonths,
        savedYearText: fmtMonthsToYearText(savedMonths),
        shortenMonthlyText,
        // 策略 B：减少月供
        reduceSavedWan: fmtWan(reduceSaved),
        reduceMonthly: fmtMoney(reduceMonthly),
        monthlyDrop: fmtMoney(monthlyDrop),
        reduceDecay: fmtMoney(reduceDecay),
        // 差额结论
        strategyDiffWan: fmtWan(Math.max(0, shortenSaved - reduceSaved)),
        settleSavedWan: fmtWan(oldRestInterest)
      }
    });
  },

  chainNextPrepay() {
    const res = this.data.prepayResult;
    if (!res || res.isSettleAll) {
      wx.showToast({ title: '已全部结清，无需再还', icon: 'none' });
      return;
    }
    const nextChainCount = this.data.chainCount + 1;
    const nextChainSaved = this.data.chainSavedTotal + res.shortenSavedRaw;
    this.setData({
      prepayInputMode: 'rest',
      remBalance: String(res.afterBalRaw),
      remMonths: String(res.shortenMonths),
      chainCount: nextChainCount,
      chainSavedTotal: nextChainSaved,
      chainSavedTotalWan: fmtWan(nextChainSaved)
    }, () => {
      this.calcPrepay(true);
      wx.showToast({ title: `已代入第 ${nextChainCount} 次还后余额`, icon: 'none' });
    });
  },

  // -------------------- Tab 3: LPR 降息对比 --------------------
  setLprRepayType(e) {
    this.setData({ lprRepayType: e.currentTarget.dataset.val }, () => this.calcLpr(true));
  },

  calcLpr(silent) {
    const d = this.data;
    const balWan = Number(d.lprBalance);
    const n = Math.round(Number(d.lprMonths));
    const oldPct = Number(d.lprOldRate);
    const newPct = Number(d.lprNewRate);
    if (!(balWan > 0 && balWan <= 10000) || !(n >= 1 && n <= 360)) {
      if (!silent) wx.showToast({ title: '请检查剩余本金与期数', icon: 'none' });
      return;
    }
    if (!(oldPct >= 0 && oldPct < 15) || !(newPct >= 0 && newPct < 15)) {
      if (!silent) wx.showToast({ title: '请检查调整前后利率', icon: 'none' });
      return;
    }
    const B = balWan * 10000;
    const r1 = oldPct / 100 / 12;
    const r2 = newPct / 100 / 12;
    let m1 = 0;
    let m2 = 0;
    let int1 = 0;
    let int2 = 0;

    if (d.lprRepayType === 'ep') {
      m1 = pmt(B, r1, n);
      m2 = pmt(B, r2, n);
      int1 = m1 * n - B;
      int2 = m2 * n - B;
    } else {
      const mp = B / n;
      m1 = mp + B * r1;
      m2 = mp + B * r2;
      int1 = ((B * r1 + mp * r1) / 2) * n;
      int2 = ((B * r2 + mp * r2) / 2) * n;
    }
    const bp = Math.round((oldPct - newPct) * 100);
    const mDiff = m1 - m2;
    const totDiff = int1 - int2;

    this._saveDraft();
    if (!silent) track('tool_use', { tool: 'fun_mortgage_lpr', ok: true });

    this.setData({
      lprResult: {
        isDrop: totDiff >= 0,
        bpAbs: Math.abs(bp),
        oldMonthly: fmtMoney(m1),
        newMonthly: fmtMoney(m2),
        monthlyDiff: fmtMoney(Math.abs(mDiff)),
        totalDiffWan: fmtWan(Math.abs(totDiff)),
        months: n,
        isEp: d.lprRepayType === 'ep'
      }
    });
  },

  copySummary() {
    const d = this.data;
    let text = '';
    if (d.tab === 'monthly' && d.monthlyResult) {
      const r = d.monthlyResult;
      text = `【房贷月供对比】贷款 ${r.totPrincipalWan} 万（${r.months} 期）\n`
        + `• 等额本息：月供 ${r.epMonthly} 元，总利息 ${r.epInterestWan} 万\n`
        + `• 等额本金：首月 ${r.prFirst} 元（月减 ${r.prDecay} 元），总利息 ${r.prInterestWan} 万\n`
        + `• 对比：等额本金少付利息 ${r.diffInterestWan} 万，第 ${r.crossYear} 年起月供更低`;
    } else if (d.tab === 'prepay' && d.prepayResult) {
      const r = d.prepayResult;
      text = `【提前还款测算】当前剩余 ${r.curBalWan} 万（${r.restMonths} 期），提前还 ${d.prepayAmount} 万\n`
        + (r.isSettleAll
          ? `• 一次性结清：立省剩余利息 ${r.settleSavedWan} 万`
          : `• 缩短期限：少还 ${r.savedMonths} 期（${r.savedYearText}），省息 ${r.shortenSavedWan} 万\n• 减少月供：每月少还 ${r.monthlyDrop} 元（新月供 ${r.reduceMonthly} 元），省息 ${r.reduceSavedWan} 万\n• 结论：缩短期限多省 ${r.strategyDiffWan} 万`);
    } else if (d.tab === 'lpr' && d.lprResult) {
      const r = d.lprResult;
      text = `【LPR 利率调整对比】剩余 ${d.lprBalance} 万（${r.months} 期），利率 ${d.lprOldRate}% → ${d.lprNewRate}%\n`
        + `• 月供：${r.oldMonthly} 元 → ${r.newMonthly} 元（${r.isDrop ? '月省' : '月增'} ${r.monthlyDiff} 元）\n`
        + `• 剩余总利息：${r.isDrop ? '共省' : '共增'} ${r.totalDiffWan} 万`;
    }
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '已复制测算结果', icon: 'success' })
    });
  }
});
