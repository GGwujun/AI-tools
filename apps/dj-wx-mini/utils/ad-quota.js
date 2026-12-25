// 阶梯免费 + 激励视频配额管理（v2.0）
// 策略：每日赠送 3 次免广告极速保存；超出后看 1 次激励视频解锁 +5 次保存（或解锁整批批量解析）。
const storage = require('./safe-storage');

const STORAGE_KEY = 'adQuotaState_v2';
const DAILY_FREE_LIMIT = 3;
const AD_REWARD_CREDITS = 5;
const DAILY_AD_FALLBACK_LIMIT = 2;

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
      todayUsed: 0,
      adFallbackUsed: 0
    };
    storage.set(STORAGE_KEY, fresh);
    return fresh;
  }
  if (typeof saved.adFallbackUsed !== 'number') {
    saved.adFallbackUsed = 0;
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

function tryUseAdFallback() {
  const state = getState();
  const used = Number(state.adFallbackUsed || 0);
  if (used >= DAILY_AD_FALLBACK_LIMIT) {
    return { allowed: false, left: 0 };
  }
  state.adFallbackUsed = used + 1;
  storage.set(STORAGE_KEY, state);
  return { allowed: true, left: Math.max(0, DAILY_AD_FALLBACK_LIMIT - state.adFallbackUsed) };
}

/**
 * 统一激励广告解锁（带无广告填充 1004 降级放行，防止无广告时卡死用户或审核）
 * @param {object} opts { adUnitId, tool, rewardCredits, onUnlocked, onTrackFail, onTrackOk }
 */
function showRewardedAdWithFallback(opts) {
  const {
    adUnitId,
    tool = 'tool',
    rewardCredits = AD_REWARD_CREDITS,
    onUnlocked,
    onTrackFail,
    onTrackOk
  } = opts || {};

  if (!adUnitId || !wx.createRewardedVideoAd) {
    if (typeof onUnlocked === 'function') onUnlocked({ fallback: true });
    return;
  }

  wx.showLoading({ title: '加载广告中...' });
  const ad = wx.createRewardedVideoAd({ adUnitId });
  if (ad.offError) ad.offError();
  if (ad.offClose) ad.offClose();

  let handled = false;
  const onAdErr = (err) => {
    if (handled) return;
    handled = true;
    wx.hideLoading();
    if (typeof onTrackFail === 'function') {
      onTrackFail(err);
    }
    const errText = String((err && (err.errMsg || err.message || err.errCode)) || err || '');
    const isNoFill = /no advertisement|1004|1005|1006|1007|1008/i.test(errText);
    const fb = isNoFill ? tryUseAdFallback() : { allowed: false, left: 0 };
    if (fb.allowed) {
      wx.showToast({ title: '暂无可用广告，已为您免广放行本次', icon: 'none', duration: 2200 });
      if (typeof onUnlocked === 'function') onUnlocked({ fallback: true });
      return;
    }
    wx.showModal({
      title: '暂无可用广告',
      content: '当前时段广告库存不足，您可邀请好友助力立即获得 +10 次免广额度，或稍后再试。',
      confirmText: '去邀请得额度',
      cancelText: '稍后再试',
      success: (mRes) => {
        if (mRes.confirm) {
          wx.navigateTo({ url: '/pages/about/invite/invite' });
        }
      }
    });
  };

  ad.onError(onAdErr);
  ad.onClose((st) => {
    if (handled) return;
    handled = true;
    if (st && st.isEnded) {
      grantAdReward(rewardCredits);
      if (typeof onTrackOk === 'function') onTrackOk();
      if (typeof onUnlocked === 'function') onUnlocked({ fallback: false });
    } else {
      wx.showToast({ title: '看完广告即可解锁', icon: 'none' });
    }
  });

  ad.show()
    .then(() => wx.hideLoading())
    .catch(() => ad.load().then(() => { wx.hideLoading(); return ad.show(); }).catch(onAdErr));
}

module.exports = {
  DAILY_FREE_LIMIT,
  AD_REWARD_CREDITS,
  DAILY_AD_FALLBACK_LIMIT,
  getQuotaSummary,
  hasAvailableQuota,
  consumeQuota,
  grantAdReward,
  tryUseAdFallback,
  showRewardedAdWithFallback
};
