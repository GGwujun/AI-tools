const storage = require('../../utils/safe-storage');
const auth = require('../../utils/auth');
const adQuota = require('../../utils/ad-quota');
const { trackPageView } = require('../../utils/track');
const { jumpToQingshenji, copyOfficialAccount } = require('../../utils/growth');

Page({
  data: {
    usage: {
      historyCount: 0,
      favoriteCount: 0
    },
    quota: adQuota.getQuotaSummary(),
    user: null,
    isLoggingIn: false,
    autoClipboard: true
  },

  onLoad() {
    this.refreshPage();
  },

  onShow() {
    trackPageView('about');
    this.refreshPage();
  },

  refreshPage() {
    const historyCount = (storage.get('parseHistory', []) || []).length;
    const favoriteCount = (storage.get('favorites', []) || []).length;
    const autoClipboard = storage.get('autoClipboardEnabled', true) !== false;

    this.setData({
      usage: { historyCount, favoriteCount },
      quota: adQuota.getQuotaSummary(),
      user: auth.getStoredUser(),
      autoClipboard
    });
  },

  openQingshenji() {
    jumpToQingshenji('about');
  },

  copyGzh() {
    copyOfficialAccount();
  },

  onClipboardSwitch(e) {
    const enabled = !!e.detail.value;
    storage.set('autoClipboardEnabled', enabled);
    this.setData({ autoClipboard: enabled });
    wx.showToast({
      title: enabled ? '已开启剪贴板识别' : '已关闭剪贴板识别',
      icon: 'none'
    });
  },

  async login() {
    if (this.data.isLoggingIn) return;

    try {
      this.setData({ isLoggingIn: true });
      const result = await auth.loginWithWechat();
      this.setData({
        user: result.user,
        isLoggingIn: false
      });
      wx.showToast({
        title: result.remote ? '登录成功' : '已登录',
        icon: 'success'
      });
    } catch (error) {
      this.setData({ isLoggingIn: false });
      wx.showToast({
        title: '登录已取消',
        icon: 'none'
      });
    }
  },

  logout() {
    wx.showModal({
      title: '退出登录',
      content: '确认退出当前登录状态吗？',
      success: (res) => {
        if (!res.confirm) return;
        auth.logout();
        this.setData({ user: null });
        wx.showToast({ title: '已退出', icon: 'success' });
      }
    });
  },

  goLibrary() {
    wx.switchTab({ url: '/pages/kj/kj' });
  },

  openInvite() {
    wx.navigateTo({ url: '/pages/about/invite/invite' });
  },

  openFeedback() {
    wx.navigateTo({ url: '/pages/about/complaint/complaint' });
  },

  openAboutDetail() {
    wx.navigateTo({ url: '/pages/about/detail/detail?key=feedback' });
  },

  openLegal(e) {
    const { key } = e.currentTarget.dataset;
    if (!key) return;
    if (key === 'complaint') {
      wx.navigateTo({ url: '/pages/about/complaint/complaint' });
      return;
    }
    wx.navigateTo({
      url: `/pages/about/detail/detail?key=${encodeURIComponent(key)}`
    });
  },

  clearStorage() {
    wx.showModal({
      title: '清理本地记录',
      content: '将清空解析历史与收藏记录，此操作不可恢复。',
      success: (res) => {
        if (!res.confirm) return;
        storage.set('parseHistory', []);
        storage.set('favorites', []);
        storage.set('parseTasks', []);
        this.refreshPage();
        wx.showToast({ title: '已清理', icon: 'success' });
      }
    });
  },

  onShareAppMessage() {
    return {
      title: '无水印助手 · 免费提取高清无水印原片与 54 款创作者工具',
      path: '/pages/home/home'
    };
  }
});
