const storage = require('../../../utils/safe-storage');
const { track } = require('../../../utils/track');

const STORE_KEY = 'aaSplitLedger_v1';

function computeSettlements(members, expenses) {
  const bal = {};
  members.forEach((m) => { bal[m] = 0; });
  let total = 0;

  expenses.forEach((ex) => {
    const amt = Number(ex.amount) || 0;
    const parts = (ex.participants || []).filter((p) => bal[p] !== undefined);
    if (amt <= 0 || !parts.length || bal[ex.payer] === undefined) return;
    total += amt;
    bal[ex.payer] += amt;
    const share = amt / parts.length;
    parts.forEach((p) => { bal[p] -= share; });
  });

  const debtors = [];
  const creditors = [];
  Object.keys(bal).forEach((name) => {
    const v = +bal[name].toFixed(2);
    if (v < -0.01) debtors.push({ name, amt: -v });
    else if (v > 0.01) creditors.push({ name, amt: v });
  });

  debtors.sort((a, b) => b.amt - a.amt);
  creditors.sort((a, b) => b.amt - a.amt);

  const transfers = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const d = debtors[i];
    const c = creditors[j];
    const pay = +Math.min(d.amt, c.amt).toFixed(2);
    if (pay > 0.01) {
      transfers.push({ from: d.name, to: c.name, amount: pay.toFixed(2) });
    }
    d.amt = +(d.amt - pay).toFixed(2);
    c.amt = +(c.amt - pay).toFixed(2);
    if (d.amt <= 0.01) i += 1;
    if (c.amt <= 0.01) j += 1;
  }

  return {
    total: total.toFixed(2),
    perCapita: members.length ? (total / members.length).toFixed(2) : '0.00',
    transfers
  };
}

Page({
  data: {
    bookName: '跨年聚餐 / 旅行账本',
    members: ['我', '小红', '阿强'],
    newMember: '',
    expenses: [],
    expTitle: '',
    expAmount: '',
    payerIndex: 0,
    checkedMap: {},
    summary: { total: '0.00', perCapita: '0.00', transfers: [] }
  },

  onLoad() {
    const saved = storage.get(STORE_KEY, null);
    if (saved && Array.isArray(saved.members) && saved.members.length) {
      const checkedMap = {};
      saved.members.forEach((m) => { checkedMap[m] = true; });
      this.setData({
        bookName: saved.bookName || '跨年聚餐 / 旅行账本',
        members: saved.members,
        expenses: saved.expenses || [],
        checkedMap
      }, () => this.recalc());
    } else {
      const checkedMap = { '我': true, '小红': true, '阿强': true };
      this.setData({ checkedMap }, () => this.recalc());
    }
  },

  persist() {
    storage.set(STORE_KEY, {
      bookName: this.data.bookName,
      members: this.data.members,
      expenses: this.data.expenses
    });
  },

  recalc() {
    const summary = computeSettlements(this.data.members, this.data.expenses);
    this.setData({ summary });
    this.persist();
  },

  onField(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: e.detail.value || '' });
  },

  addMember() {
    const name = this.data.newMember.trim().slice(0, 10);
    if (!name) return;
    if (this.data.members.includes(name)) {
      wx.showToast({ title: '成员已存在', icon: 'none' });
      return;
    }
    const members = this.data.members.concat([name]);
    const checkedMap = Object.assign({}, this.data.checkedMap, { [name]: true });
    this.setData({ members, newMember: '', checkedMap }, () => this.recalc());
  },

  removeMember(e) {
    const name = e.currentTarget.dataset.name;
    if (this.data.members.length <= 2) {
      wx.showToast({ title: '至少保留 2 位成员', icon: 'none' });
      return;
    }
    const members = this.data.members.filter((m) => m !== name);
    const checkedMap = Object.assign({}, this.data.checkedMap);
    delete checkedMap[name];
    this.setData({ members, payerIndex: 0, checkedMap }, () => this.recalc());
  },

  onPayerChange(e) {
    this.setData({ payerIndex: Number(e.detail.value) || 0 });
  },

  togglePart(e) {
    const name = e.currentTarget.dataset.name;
    const checkedMap = Object.assign({}, this.data.checkedMap, { [name]: !this.data.checkedMap[name] });
    this.setData({ checkedMap });
  },

  addExpense() {
    const amt = parseFloat(this.data.expAmount);
    if (!amt || amt <= 0) {
      wx.showToast({ title: '请输入正确金额', icon: 'none' });
      return;
    }
    const participants = this.data.members.filter((m) => this.data.checkedMap[m]);
    if (!participants.length) {
      wx.showToast({ title: '请至少选择 1 位分摊人', icon: 'none' });
      return;
    }
    const payer = this.data.members[this.data.payerIndex] || this.data.members[0];
    const item = {
      id: Date.now(),
      title: this.data.expTitle.trim() || '聚餐/交通支出',
      amount: +amt.toFixed(2),
      payer,
      participants,
      partText: participants.length === this.data.members.length ? '全员平摊' : participants.join('、')
    };
    const expenses = [item].concat(this.data.expenses);
    track('tool_use', { tool: 'aa_split', ok: true });
    this.setData({ expenses, expTitle: '', expAmount: '' }, () => this.recalc());
  },

  removeExpense(e) {
    const id = Number(e.currentTarget.dataset.id);
    const expenses = this.data.expenses.filter((x) => x.id !== id);
    this.setData({ expenses }, () => this.recalc());
  },

  clearExpenses() {
    wx.showModal({
      title: '清空账单',
      content: '确认清空当前账本的全部消费记录吗？',
      success: (r) => {
        if (r.confirm) this.setData({ expenses: [] }, () => this.recalc());
      }
    });
  },

  copyBill() {
    const { bookName, expenses, summary } = this.data;
    const lines = [`【${bookName} · AA 结账单】`, `总支出：¥${summary.total}（人均 ¥${summary.perCapita}）`, ''];
    if (expenses.length) {
      lines.push('消费明细：');
      expenses.forEach((ex, i) => {
        lines.push(`${i + 1}. ${ex.title} ¥${ex.amount}（${ex.payer}垫付 / ${ex.partText}）`);
      });
      lines.push('');
    }
    lines.push('最优结账转账方案（最少次数）：');
    if (summary.transfers.length) {
      summary.transfers.forEach((t) => lines.push(`• ${t.from} → 转给 ${t.to}：¥${t.amount}`));
    } else {
      lines.push('• 已结清，无需转账');
    }
    wx.setClipboardData({
      data: lines.join('\n'),
      success: () => wx.showToast({ title: '已复制群聊结账单', icon: 'success' })
    });
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'aa_split', ok: true });
    return {
      title: `聚会/旅行 AA 分账器：自动算最少转账次数，一秒发群结账`,
      path: '/pages/fun/aa-split/aa-split'
    };
  }
});
