const api = require('../../config/api');
const auth = require('../../utils/auth');
const adQuota = require('../../utils/ad-quota');
const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    tab: 'meme', // 'meme' | 'split'
    sourceUrl: '',
    localPath: '',
    localLabel: '',
    startSec: '0',
    duration: '3',
    topText: '',
    bottomText: '这谁顶得住啊',
    segSec: 30,
    running: false,
    elapsed: 0,
    error: '',
    memeResult: null,
    splitResult: null
  },

  onLoad(options) {
    const tab = (options && options.tab === 'split') ? 'split' : 'meme';
    const url = options && options.url ? decodeURIComponent(options.url) : '';
    this.setData({ tab, sourceUrl: url });
  },

  onUnload() {
    this.stopTimer();
  },

  switchTab(e) {
    this.setData({
      tab: e.currentTarget.dataset.tab || 'meme',
      error: '',
      memeResult: null,
      splitResult: null
    });
  },

  onField(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: e.detail.value || '', error: '' });
  },

  pasteUrl() {
    wx.getClipboardData({
      success: (res) => {
        if (res.data) this.setData({ sourceUrl: res.data.trim(), localPath: '', localLabel: '', error: '' });
      }
    });
  },

  chooseLocalVideo() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        const mb = (f.size / (1024 * 1024)).toFixed(1);
        this.setData({
          localPath: f.tempFilePath,
          localLabel: `已选本地视频（${mb} MB）`,
          sourceUrl: '',
          error: ''
        });
      }
    });
  },

  clearLocal() {
    this.setData({ localPath: '', localLabel: '' });
  },

  pickSegSec(e) {
    this.setData({ segSec: Number(e.currentTarget.dataset.sec) || 30 });
  },

  startTimer() {
    this.stopTimer();
    this._t = setInterval(() => this.setData({ elapsed: this.data.elapsed + 1 }), 1000);
  },

  stopTimer() {
    if (this._t) { clearInterval(this._t); this._t = null; }
  },

  startRun() {
    if (this.data.running) return;
    if (!this.data.localPath && !this.data.sourceUrl.trim()) {
      wx.showToast({ title: '请先选择视频或粘贴抖音/小红书链接', icon: 'none' });
      return;
    }
    const toolKey = this.data.tab === 'meme' ? 'meme_gif' : 'split_video';
    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest(toolKey);
      return;
    }
    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) {
          adQuota.showRewardedAdWithFallback({
            adUnitId: api.adUnitId,
            tool: toolKey,
            rewardCredits: 5,
            onTrackFail: (err) => trackFail('ad_watch', toolKey, err),
            onTrackOk: () => track('ad_watch', { tool: toolKey, ok: true }),
            onUnlocked: (info) => {
              if (!info || !info.fallback) adQuota.consumeQuota(1);
              this.executeRequest(toolKey);
            }
          });
        }
      }
    });
  },

  executeRequest(toolKey) {
    const isMeme = toolKey === 'meme_gif';
    const endpoint = isMeme ? api.toolsMemeGifApi : api.toolsSplitVideoApi;
    const params = isMeme
      ? {
          start_sec: Number(this.data.startSec || 0),
          duration: Number(this.data.duration || 3),
          top_text: this.data.topText.trim(),
          bottom_text: this.data.bottomText.trim()
        }
      : { segment_sec: this.data.segSec };

    this.setData({ running: true, elapsed: 0, error: '', memeResult: null, splitResult: null });
    this.startTimer();

    const onDone = (statusCode, payload) => {
      this.stopTimer();
      if (statusCode === 200 && payload && payload.code === 200 && payload.data) {
        const d = payload.data;
        track('tool_use', { tool: toolKey, ok: true });
        if (isMeme) {
          d.fullUrl = `${api.toolsFileBase}${d.url}`;
          this.setData({ running: false, memeResult: d });
          wx.showToast({ title: `表情包已生成（${d.size_kb} KB）`, icon: 'success' });
        } else {
          d.segments = (d.segments || []).map((s) => ({
            ...s,
            fullUrl: `${api.toolsFileBase}${s.url}`,
            sizeText: `${(s.size / (1024 * 1024)).toFixed(1)} MB`
          }));
          this.setData({ running: false, splitResult: d });
          wx.showToast({ title: `已切分为 ${d.count} 段`, icon: 'success' });
        }
      } else {
        const msg = (payload && (payload.detail || payload.message)) || '处理失败，请重试';
        trackFail('tool_fail', toolKey, `HTTP ${statusCode}: ${msg}`);
        this.setData({ running: false, error: String(msg) });
      }
    };

    const onFail = (err) => {
      this.stopTimer();
      trackFail('tool_fail', toolKey, err);
      this.setData({ running: false, error: '请求超时，请重试' });
    };

    const headers = auth.getAuthHeader();
    if (this.data.localPath) {
      wx.uploadFile({
        url: endpoint,
        filePath: this.data.localPath,
        name: 'file',
        timeout: 180000,
        header: headers,
        formData: { params: JSON.stringify(params) },
        success: (res) => {
          let payload = {};
          try { payload = JSON.parse(res.data || '{}'); } catch (e) {}
          onDone(res.statusCode, payload);
        },
        fail: onFail
      });
    } else {
      wx.request({
        url: endpoint,
        method: 'POST',
        timeout: 180000,
        header: Object.assign({ 'Content-Type': 'application/json' }, headers),
        data: { url: this.data.sourceUrl.trim(), params },
        success: (res) => onDone(res.statusCode, res.data),
        fail: onFail
      });
    }
  },

  saveMemeGif() {
    const r = this.data.memeResult;
    if (!r || !r.fullUrl) return;
    wx.showLoading({ title: '保存动图...' });
    wx.downloadFile({
      url: r.fullUrl,
      timeout: 120000,
      success: (res) => {
        if (res.statusCode !== 200) { wx.hideLoading(); return; }
        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            wx.hideLoading();
            track('save_ok', { tool: 'meme_gif', ok: true });
            wx.showToast({ title: '已存相册，可发微信加表情', icon: 'none', duration: 2400 });
          },
          fail: (err) => {
            wx.hideLoading();
            trackFail('save_fail', 'meme_gif', err);
            wx.showToast({ title: '请开启相册权限', icon: 'none' });
          }
        });
      },
      fail: () => { wx.hideLoading(); wx.showToast({ title: '下载失败', icon: 'none' }); }
    });
  },

  saveSegment(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    wx.showLoading({ title: '保存片段...' });
    wx.downloadFile({
      url,
      timeout: 180000,
      success: (res) => {
        if (res.statusCode !== 200) { wx.hideLoading(); return; }
        wx.saveVideoToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            wx.hideLoading();
            track('save_ok', { tool: 'split_video', ok: true });
            wx.showToast({ title: '片段已存相册', icon: 'success' });
          },
          fail: () => {
            wx.hideLoading();
            wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
          }
        });
      },
      fail: () => { wx.hideLoading(); wx.showToast({ title: '下载超时', icon: 'none' }); }
    });
  }
});
