const { jumpToQingshenji } = require('../../../utils/growth');
const { track, trackPageView } = require('../../../utils/track');

const BMI_STORAGE_KEY = 'funBmiDraftV2';

// BMI 计算器：体重指数 + 斤/kg 切换 + 中国标准分类 + 基础代谢 BMR 与热量参考
const CATEGORIES = [
  { max: 18.5, label: '偏瘦', color: '#2f6df6', tip: '适当增加营养和力量训练' },
  { max: 24, label: '正常', color: '#10b981', tip: '保持得很好，继续维持当前作息与饮食' },
  { max: 28, label: '超重', color: '#f59e0b', tip: '控制饮食总热量 + 每周 150 分钟有氧运动' },
  { max: Infinity, label: '肥胖', color: '#ef4444', tip: '建议制定循序渐进的减重计划' }
];

function calcBmi(heightCm, weightKg) {
  const h = heightCm / 100;
  return weightKg / (h * h);
}

function categoryOf(bmi) {
  return CATEGORIES.find((c) => bmi < c.max) || CATEGORIES[CATEGORIES.length - 1];
}

Page({
  data: {
    gender: 'male',    // male | female
    age: '28',
    height: '170',
    weightUnit: 'kg',  // kg | jin
    weight: '65',
    result: null
  },

  onLoad() {
    try {
      const saved = wx.getStorageSync(BMI_STORAGE_KEY);
      if (saved && typeof saved === 'object') {
        this.setData(Object.assign({}, saved));
      }
    } catch (e) {}
  },

  onShow() {
    trackPageView('fun_bmi');
  },

  onShareAppMessage() {
    track('share_invite', { tool: 'fun_bmi', ok: true });
    return { title: 'BMI 与基础代谢计算器｜一键查健康体重与减脂热量', path: '/pages/fun/bmi/bmi' };
  },

  setGender(e) {
    this.setData({ gender: e.currentTarget.dataset.val || 'male' });
  },

  setWeightUnit(e) {
    const nextUnit = e.currentTarget.dataset.val;
    if (!nextUnit || nextUnit === this.data.weightUnit) return;
    const cur = Number(this.data.weight);
    let converted = this.data.weight;
    if (cur > 0) {
      converted = nextUnit === 'jin' ? String(+(cur * 2).toFixed(1)) : String(+(cur / 2).toFixed(1));
    }
    this.setData({ weightUnit: nextUnit, weight: converted });
  },

  onAgeInput(e) {
    this.setData({ age: e.detail.value });
  },

  onHeightInput(e) {
    this.setData({ height: e.detail.value });
  },

  onWeightInput(e) {
    this.setData({ weight: e.detail.value });
  },

  start() {
    const height = Number(this.data.height);
    const rawWeight = Number(this.data.weight);
    const weightKg = this.data.weightUnit === 'jin' ? rawWeight / 2 : rawWeight;
    const age = Number(this.data.age) || 28;

    if (!(height >= 100 && height <= 250)) {
      wx.showToast({ title: '身高请填 100~250 cm', icon: 'none' });
      return;
    }
    if (!(weightKg >= 20 && weightKg <= 300)) {
      wx.showToast({ title: this.data.weightUnit === 'jin' ? '体重请填 40~600 斤' : '体重请填 20~300 kg', icon: 'none' });
      return;
    }
    if (!(age >= 10 && age <= 100)) {
      wx.showToast({ title: '年龄请填 10~100 岁', icon: 'none' });
      return;
    }

    try {
      wx.setStorageSync(BMI_STORAGE_KEY, {
        gender: this.data.gender,
        age: String(age),
        height: this.data.height,
        weightUnit: this.data.weightUnit,
        weight: this.data.weight
      });
    } catch (e) {}

    const bmi = calcBmi(height, weightKg);
    const cat = categoryOf(bmi);
    const h = height / 100;
    const healthyMinKg = 18.5 * h * h;
    const healthyMaxKg = 23.9 * h * h;
    const targetWeightKg = 21.75 * h * h;
    const diffKg = weightKg - targetWeightKg;

    // Mifflin-St Jeor 基础代谢公式
    const bmr = Math.round(10 * weightKg + 6.25 * height - 5 * age + (this.data.gender === 'male' ? 5 : -161));
    const maintainKcal = Math.round(bmr * 1.25); // 轻体力维持热量
    const cutKcal = Math.max(1100, maintainKcal - 400); // 温和减脂热量

    const isJin = this.data.weightUnit === 'jin';
    const unitLabel = isJin ? '斤' : 'kg';
    const showMin = (isJin ? healthyMinKg * 2 : healthyMinKg).toFixed(1);
    const showMax = (isJin ? healthyMaxKg * 2 : healthyMaxKg).toFixed(1);
    const showDiff = Math.abs(isJin ? diffKg * 2 : diffKg).toFixed(1);

    track('tool_use', { tool: 'fun_bmi', ok: true });
    this.setData({
      result: {
        bmi: bmi.toFixed(1),
        label: cat.label,
        color: cat.color,
        tip: cat.tip,
        percent: Math.min(100, Math.max(0, ((bmi - 14) / 20) * 100)),
        unitLabel,
        healthyMin: showMin,
        healthyMax: showMax,
        diffText: Math.abs(diffKg) < 0.5
          ? '正处在健康体重中心'
          : (diffKg > 0 ? `比理想中心重约 ${showDiff} ${unitLabel}` : `比理想中心轻约 ${showDiff} ${unitLabel}`),
        bmr,
        maintainKcal,
        cutKcal
      }
    });
  },

  goQingshenji() {
    jumpToQingshenji('bmi');
  }
});
