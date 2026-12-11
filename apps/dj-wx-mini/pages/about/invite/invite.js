const storage = require('../../../utils/safe-storage');
const auth = require('../../../utils/auth');
const adQuota = require('../../../utils/ad-quota');
const { track, trackPageView } = require('../../../utils/track');

const STATS_KEY = 'inviteStats_v21';
const CODE_KEY = 'inviteCode_v21';

function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getOrCreateInviteCode() {
  const user = auth.getStoredUser();
  if (user && user.openid) {
    return String(user.openid).slice(-6).toUpperCase();
  }
  const saved = storage.get(CODE_KEY, '');
  if (saved) return saved;
  const generated = 'DJ' + Math.random().toString(36).slice(2, 6).toUpperCase();
  storage.set(CODE_KEY, generated);
  return generated;
}

function getInviteStats() {
  const saved = storage.get(STATS_KEY, null);
  if (saved && typeof saved === 'object') {
    return {
      shareCount: Number(saved.shareCount) || 0,
      totalEarned: Number(saved.totalEarned) || 0,
      lastShareBonusDate: saved.lastShareBonusDate || ''
    };
  }
  return { shareCount: 0, totalEarned: 0, lastShareBonusDate: '' };
}

Page({
  data: {
    inviteCode: '',
    quota: adQuota.getQuotaSummary(),
    stats: { shareCount: 0, totalEarned: 0, lastShareBonusDate: '' },
    milestones: [
      { target: 1, title: '首次分享给好友', desc: '立即解锁新手分享礼', reward: 5 },
      { target: 3, title: '累计分享 3 次', desc: '进阶创作者续航包', reward: 15 },
      { target: 10, title: '累计分享 10 次', desc: '高频剪辑师免广礼盒', reward: 30 }
    ]
  },

  onLoad() {
    this.refreshState();
  },

  onShow() {
    trackPageView('invite');
    this.refreshState();
  },

  refreshState() {
    this.setData({
      inviteCode: getOrCreateInviteCode(),
      quota: adQuota.getQuotaSummary(),
      stats: getInviteStats()
    });
  },

  copyInviteCode() {
    wx.setClipboardData({
      data: this.data.inviteCode,
      success: () => {
        wx.showToast({ title: '已复制邀请码', icon: 'success' });
      }
    });
  },

  grantDailyShareBonus() {
    const today = getTodayKey();
    const stats = getInviteStats();
    stats.shareCount += 1;

    let earnedNow = 0;
    if (stats.lastShareBonusDate !== today) {
      stats.lastShareBonusDate = today;
      earnedNow += 5;
    }

    // 里程碑首次达成额外奖励
    const milestoneHit = this.data.milestones.find((m) => m.target === stats.shareCount && m.target > 1);
    if (milestoneHit) {
      earnedNow += milestoneHit.reward;
    }

    if (earnedNow > 0) {
      adQuota.grantAdReward(earnedNow);
      stats.totalEarned += earnedNow;
      wx.showToast({
        title: `分享成功，到账 +${earnedNow} 次额度`,
        icon: 'none',
        duration: 2400
      });
    }

    storage.set(STATS_KEY, stats);
    this.refreshState();
  },

  onShareAppMessage() {
    const code = this.data.inviteCode || getOrCreateInviteCode();
    track('share_invite', { tool: 'invite' });
    // 微信转发回调后异步发放今日首次分享奖励
    setTimeout(() => {
      this.grantDailyShareBonus();
    }, 600);

    return {
      title: '送你 10 次无水印免广额度！抖音/小红书/B站原片一键提取',
      path: `/pages/home/home?inviter=${encodeURIComponent(code)}`
    };
  }
});
