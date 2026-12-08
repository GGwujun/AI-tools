// 阶梯免费 + 激励视频配额管理（v2.0）
// 策略：每日赠送 3 次免广告极速保存；超出后看 1 次激励视频解锁 +5 次保存（或解锁整批批量解析）。
const storage = require('./safe-storage');

const STORAGE_KEY = 'adQuotaState_v2';
const DAILY_FREE_LIMIT = 3;
const AD_REWARD_CREDITS = 5;

function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getState() {
  const today = getTodayKey();
  const saved = storage.get(STORAGE_KEY, null);
  if (!saved || saved.date !== today) {
    const fresh = {
      date: today,
      freeLeft: DAILY_FREE_LIMIT,
      bonusCredits: saved && typeof saved.bonusCredits === 'number' ? Math.max(0, saved.bonusCredits) : 0,
      todayUsed: 0
    };
    storage.set(STORAGE_KEY, fresh);
    return fresh;
  }
  return saved;
}

function getQuotaSummary() {
  const state = getState();
  const totalAvailable = state.freeLeft + state.bonusCredits;
  return {
    date: state.date,
    freeLeft: state.freeLeft,
    bonusCredits: state.bonusCredits,
    totalAvailable,
    todayUsed: state.todayUsed,
    dailyFreeLimit: DAILY_FREE_LIMIT,
    adRewardCredits: AD_REWARD_CREDITS
  };
}

function hasAvailableQuota() {
  const { totalAvailable } = getQuotaSummary();
  return totalAvailable > 0;
}

function consumeQuota(count = 1) {
  const state = getState();
  let remaining = Math.max(1, count);

  const fromFree = Math.min(state.freeLeft, remaining);
  state.freeLeft -= fromFree;
  remaining -= fromFree;

  if (remaining > 0) {
    const fromBonus = Math.min(state.bonusCredits, remaining);
    state.bonusCredits -= fromBonus;
    remaining -= fromBonus;
  }

  state.todayUsed += Math.max(1, count);
  storage.set(STORAGE_KEY, state);
  return getQuotaSummary();
}

function grantAdReward(credits = AD_REWARD_CREDITS) {
  const state = getState();
  state.bonusCredits += Math.max(1, credits);
  storage.set(STORAGE_KEY, state);
  return getQuotaSummary();
}

module.exports = {
  DAILY_FREE_LIMIT,
  AD_REWARD_CREDITS,
  getQuotaSummary,
  hasAvailableQuota,
  consumeQuota,
  grantAdReward
};
