const api = require('../../../config/api');
const auth = require('../../../utils/auth');
const storage = require('../../../utils/safe-storage');
const { SUBSCRIBE_TEMPLATES } = require('../../../utils/growth');
const { parseVideo } = require('../../../utils/parse-runner');
const { track, trackPageView, trackFail } = require('../../../utils/track');

const WATCHLIST_KEY = 'creatorRadarWatchlist_v1';

Page({
  data: {
    profileUrl: '',
    loading: false,
    error: '',
    author: null,
    avgDigg: 0,
    sortBy: 'digg',
    onlyHot: false,
    hotCount: 0,
    resolvedFromVideo: false,
    rawItems: [],
    items: [],
    selectedCount: 0,
    watchlist: [],
    isWatched: false,
    newCount: 0,
    batchSaving: false,
    batchQueue: [],
    batchDone: 0,
    batchFailed: 0
  },

  onShow() {
    trackPageView('creator_radar');
    this.loadWatchlist();
  },

  loadWatchlist() {
    const list = storage.get(WATCHLIST_KEY, []) || [];
    const curUrl = (this.data.profileUrl || '').trim();
    const isWatched = Boolean(curUrl && list.some((w) => w.url === curUrl));
    this.setData({ watchlist: list, isWatched });
  },

  onInput(e) {
    const val = e.detail.value || '';
    const isWatched = Boolean(val.trim() && this.data.watchlist.some((w) => w.url === val.trim()));
    this.setData({ profileUrl: val, error: '', isWatched });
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

  selectWatched(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    track('tool_use', { tool: 'radar_follow_tap', ok: true });
    this.setData({ profileUrl: url, isWatched: true }, () => this.fetchProfile());
  },

  toggleWatchCurrent() {
    const url = (this.data.profileUrl || '').trim();
    const author = this.data.author;
    if (!url || !author) return;
    let list = (storage.get(WATCHLIST_KEY, []) || []).slice();
    const idx = list.findIndex((w) => w.url === url);
    if (idx >= 0) {
      list.splice(idx, 1);
      storage.set(WATCHLIST_KEY, list);
      this.setData({ watchlist: list, isWatched: false });
      wx.showToast({ title: '已移出常看对标', icon: 'none' });
    } else {
      const latestId = (this.data.rawItems[0] && this.data.rawItems[0].aweme_id) || '';
      list.unshift({
        url,
        nickname: author.nickname || '对标博主',
        avatar: author.avatar ? String(author.avatar).replace(/^http:\/\//i, 'https://') : '',
        initial: (author.nickname || '博').slice(0, 1),
        avgDigg: this.data.avgDigg || 0,
        lastLatestId: latestId,
        updatedAt: Date.now()
      });
      list = list.slice(0, 8);
      storage.set(WATCHLIST_KEY, list);
      this.setData({ watchlist: list, isWatched: true });
      wx.showToast({ title: '已加入常看对标夹', icon: 'success' });
    }
  },

  fetchProfile() {
    const url = (this.data.profileUrl || '').trim();
    if (!url) {
      wx.showToast({ title: '请先粘贴博主主页链接', icon: 'none' });
      return;
    }
    const existingWatch = (this.data.watchlist || []).find((w) => w.url === url);
    const prevLatestId = existingWatch ? existingWatch.lastLatestId : '';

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
        const author = d.author ? {
          ...d.author,
          avatar: d.author.avatar ? String(d.author.avatar).replace(/^http:\/\//i, 'https://') : ''
        } : null;

        let seenPrev = !prevLatestId;
        const rawItems = (d.items || []).map((it) => {
          if (prevLatestId && it.aweme_id === prevLatestId) seenPrev = true;
          return {
            ...it,
            cover: it.cover ? String(it.cover).replace(/^http:\/\//i, 'https://') : '',
            is_new: !seenPrev,
            selected: false,
            diggText: it.digg_count >= 10000 ? `${(it.digg_count / 10000).toFixed(1)}w` : String(it.digg_count || 0),
            commentText: it.comment_count >= 10000 ? `${(it.comment_count / 10000).toFixed(1)}w` : String(it.comment_count || 0)
          };
        });

        // 若已在对标夹中，更新最新一条 ID 供下次比对新发布
        if (existingWatch && rawItems.length) {
          const updatedList = this.data.watchlist.map((w) => (
            w.url === url
              ? { ...w, nickname: author?.nickname || w.nickname, avatar: author?.avatar || w.avatar, avgDigg: d.avg_digg || w.avgDigg, lastLatestId: rawItems[0].aweme_id }
              : w
          ));
          storage.set(WATCHLIST_KEY, updatedList);
          this.setData({ watchlist: updatedList });
        }

        const newCount = rawItems.filter((x) => x.is_new).length;
        const hotCount = rawItems.filter((x) => x.is_hot).length;
        track('tool_use', { tool: 'creator_radar', ok: true });
        if (d.resolved_from_video) {
          wx.showToast({ title: '已从单条视频自动反查博主主页', icon: 'none', duration: 2200 });
        }
        this.setData({
          loading: false,
          author,
          avgDigg: d.avg_digg || 0,
          newCount,
          hotCount,
          onlyHot: false,
          resolvedFromVideo: Boolean(d.resolved_from_video),
          isWatched: Boolean(existingWatch),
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

  toggleOnlyHot() {
    this.setData({ onlyHot: !this.data.onlyHot }, () => this.applySort());
  },

  selectAllHot() {
    const rawItems = this.data.rawItems.map((it) => ({ ...it, selected: Boolean(it.is_hot) }));
    const selectedCount = rawItems.filter((it) => it.selected).length;
    if (!selectedCount) {
      wx.showToast({ title: '当前列表暂无 ≥2x 均赞爆款', icon: 'none' });
      return;
    }
    this.setData({ rawItems, selectedCount }, () => this.applySort());
    wx.showToast({ title: `已勾选 ${selectedCount} 条爆款`, icon: 'none' });
  },

  // 一键复制 Excel/飞书可粘贴表格清单
  exportTableText() {
    const list = this.data.items || [];
    if (!list.length) return;
    const rows = ['序号\t爆款\t点赞\t评论\t标题\t链接'];
    list.forEach((it, idx) => {
      const title = String(it.desc || '').replace(/[\t\r\n]+/g, ' ').slice(0, 60);
      rows.push(`${idx + 1}\t${it.is_hot ? '爆款' : ''}\t${it.digg_count || 0}\t${it.comment_count || 0}\t${title}\t${it.share_url || ''}`);
    });
    wx.setClipboardData({
      data: rows.join('\n'),
      success: () => {
        track('tool_use', { tool: 'radar_export_table', ok: true });
        wx.showToast({ title: '已复制表格，可直接粘进 Excel/飞书', icon: 'none', duration: 2400 });
      }
    });
  },

  // 开启对标博主爆款自动监控（后端每6小时巡检，发新爆款微信主动推送）
  enableBurstMonitor() {
    const author = this.data.author;
    const url = (this.data.profileUrl || '').trim();
    if (!author || !url) return;
    const tplId = SUBSCRIBE_TEMPLATES.schedule;
    if (!tplId || typeof wx.requestSubscribeMessage !== 'function') {
      wx.showToast({ title: '当前微信版本暂不支持推送监控', icon: 'none' });
      return;
    }
    wx.requestSubscribeMessage({
      tmplIds: [tplId],
      success: (res) => {
        if (!res || res[tplId] !== 'accept') {
          wx.showToast({ title: '您已取消监控授权', icon: 'none' });
          return;
        }
        const headers = Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader());
        wx.request({
          url: api.wxSubscribeApi,
          method: 'POST',
          header: headers,
          data: { template_id: tplId, scene: 'schedule' }
        });
        wx.request({
          url: api.wxRadarWatchApi,
          method: 'POST',
          header: headers,
          data: {
            profile_url: url,
            nickname: author.nickname || '对标博主',
            sec_uid: author.sec_uid || '',
            last_aweme_id: (this.data.rawItems[0] && this.data.rawItems[0].aweme_id) || '',
            avg_digg: this.data.avgDigg || 0
          },
          success: () => {
            track('tool_use', { tool: 'radar_burst_monitor', ok: true });
            wx.showToast({ title: '已开启爆款监控，发新爆款将微信通知您', icon: 'none', duration: 2600 });
          },
          fail: () => wx.showToast({ title: '监控登记失败，请稍后重试', icon: 'none' })
        });
      },
      fail: () => wx.showToast({ title: '请在小程序设置中开启订阅消息', icon: 'none' })
    });
  },

  applySort() {
    const { rawItems, sortBy, onlyHot } = this.data;
    const base = onlyHot ? rawItems.filter((x) => x.is_hot) : rawItems;
    const list = base.slice().sort((a, b) => {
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
    const picked = this.data.rawItems.filter((it) => it.selected && it.share_url).slice(0, 10);
    if (!picked.length || this.data.batchSaving) return;
    this._runBatchQueue(picked.map((it) => ({
      id: it.aweme_id,
      title: (it.desc || '无标题作品').slice(0, 24),
      url: it.share_url,
      status: 'pending'
    })));
  },

  retryFailedBatch() {
    const failed = (this.data.batchQueue || []).filter((x) => x.status === 'fail');
    if (!failed.length || this.data.batchSaving) return;
    this._runBatchQueue(failed.map((x) => ({ ...x, status: 'pending' })));
  },

  closeBatchQueue() {
    if (this.data.batchSaving) return;
    this.setData({ batchQueue: [], batchDone: 0, batchFailed: 0 });
  },

  async _runBatchQueue(queue) {
    this.setData({ batchSaving: true, batchQueue: queue, batchDone: 0, batchFailed: 0 });
    let okCnt = 0;
    let failCnt = 0;

    for (let i = 0; i < queue.length; i++) {
      const nextQ = this.data.batchQueue.slice();
      nextQ[i] = { ...nextQ[i], status: 'doing' };
      this.setData({ batchQueue: nextQ });

      try {
        const parsed = await parseVideo(nextQ[i].url);
        const mediaUrl = (parsed && (parsed.videourl || parsed.videoUrl || (parsed.pics && parsed.pics[0]))) || '';
        if (!mediaUrl) throw new Error('empty media');
        const isVideo = Boolean(parsed && (parsed.videourl || parsed.videoUrl));
        const proxyUrl = isVideo
          ? `${api.downloadVideo}?url=${encodeURIComponent(mediaUrl)}`
          : `${api.downloadImage}?url=${encodeURIComponent(mediaUrl)}`;

        await new Promise((resolve, reject) => {
          wx.downloadFile({
            url: proxyUrl,
            timeout: 90000,
            success: (dRes) => {
              if (dRes.statusCode !== 200) {
                reject(new Error(`http ${dRes.statusCode}`));
                return;
              }
              const saveFn = isVideo ? wx.saveVideoToPhotosAlbum : wx.saveImageToPhotosAlbum;
              saveFn({
                filePath: dRes.tempFilePath,
                success: resolve,
                fail: reject
              });
            },
            fail: reject
          });
        });

        okCnt += 1;
        const doneQ = this.data.batchQueue.slice();
        doneQ[i] = { ...doneQ[i], status: 'ok' };
        this.setData({ batchQueue: doneQ, batchDone: okCnt });
      } catch (e) {
        failCnt += 1;
        const failQ = this.data.batchQueue.slice();
        failQ[i] = { ...failQ[i], status: 'fail' };
        this.setData({ batchQueue: failQ, batchFailed: failCnt });
      }
    }

    track('radar_batch_save', { tool: 'creator_radar', count: okCnt, ok: okCnt > 0, msg: `ok=${okCnt},fail=${failCnt}` });
    this.setData({ batchSaving: false });
    wx.showToast({
      title: failCnt ? `完成 ${okCnt} 条，失败 ${failCnt} 条` : `已全部保存 ${okCnt} 条到相册`,
      icon: 'none'
    });
  }
});
