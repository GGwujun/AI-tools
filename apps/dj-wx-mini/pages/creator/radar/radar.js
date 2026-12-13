const api = require('../../../config/api');
const { track, trackPageView, trackFail } = require('../../../utils/track');

Page({
  data: {
    profileUrl: '',
    loading: false,
    error: '',
    author: null,
    avgDigg: 0,
    sortBy: 'digg',
    rawItems: [],
    items: [],
    selectedCount: 0
  },

  onShow() {
    trackPageView('creator_radar');
  },

  onInput(e) {
    this.setData({ profileUrl: e.detail.value, error: '' });
  },

  pasteUrl() {
    wx.getClipboardData({
      success: (res) => {
        const txt = (res.data || '').trim();
        if (!txt) {
          wx.showToast({ title: '剪贴板为空', icon: 'none' });
          return;
        }
        this.setData({ profileUrl: txt, error: '' });
      }
    });
  },

  fetchProfile() {
    const url = (this.data.profileUrl || '').trim();
    if (!url) {
      wx.showToast({ title: '请先粘贴博主主页链接', icon: 'none' });
      return;
    }
    this.setData({ loading: true, error: '', rawItems: [], items: [], selectedCount: 0 });
    wx.request({
      url: `${api.userPostsApi}?url=${encodeURIComponent(url)}&count=20`,
      method: 'GET',
      timeout: 30000,
      success: (res) => {
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          const msg = (res.data && (res.data.detail?.params?.error || res.data.message)) || '主页拉取失败，请确认链接为抖音或 TikTok 主页';
          trackFail('tool_fail', 'creator_radar', msg);
          this.setData({ loading: false, error: String(msg) });
          return;
        }
        const d = res.data.data || {};
        const rawItems = (d.items || []).map((it) => ({
          ...it,
          selected: false,
          diggText: it.digg_count >= 10000 ? `${(it.digg_count / 10000).toFixed(1)}w` : String(it.digg_count || 0),
          commentText: it.comment_count >= 10000 ? `${(it.comment_count / 10000).toFixed(1)}w` : String(it.comment_count || 0)
        }));
        track('tool_use', { tool: 'creator_radar', ok: true });
        this.setData({
          loading: false,
          author: d.author || null,
          avgDigg: d.avg_digg || 0,
          rawItems
        }, () => this.applySort());
      },
      fail: (err) => {
        trackFail('tool_fail', 'creator_radar', err);
        this.setData({ loading: false, error: '请求超时，请稍后重试' });
      }
    });
  },

  changeSort(e) {
    const sortBy = e.currentTarget.dataset.sort || 'digg';
    this.setData({ sortBy }, () => this.applySort());
  },

  applySort() {
    const { rawItems, sortBy } = this.data;
    const list = rawItems.slice().sort((a, b) => {
      if (sortBy === 'latest') return (b.create_time || 0) - (a.create_time || 0);
      if (sortBy === 'comment') return (b.comment_count || 0) - (a.comment_count || 0);
      return (b.digg_count || 0) - (a.digg_count || 0);
    });
    this.setData({ items: list });
  },

  toggleSelect(e) {
    const id = e.currentTarget.dataset.id;
    const rawItems = this.data.rawItems.map((it) => (it.aweme_id === id ? { ...it, selected: !it.selected } : it));
    const selectedCount = rawItems.filter((it) => it.selected).length;
    this.setData({ rawItems, selectedCount }, () => this.applySort());
  },

  openDetail(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    wx.navigateTo({ url: `/pages/video/video?input=${encodeURIComponent(url)}` });
  },

  batchParseSelected() {
    const links = this.data.rawItems.filter((it) => it.selected && it.share_url).map((it) => it.share_url);
    if (!links.length) return;
    wx.navigateTo({
      url: `/pages/batch/batch?links=${encodeURIComponent(links.join('\n'))}`
    });
  }
});
