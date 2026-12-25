const api = require('../../config/api');
const adQuota = require('../../utils/ad-quota');
const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    sourceUrl: '',
    localPath: '',
    localLabel: '',
    bgmUrl: '',
    origVolume: 25,
    bgmVolume: 100,
    fadeOut: true,
    running: false,
    elapsed: 0,
    error: '',
    result: null
  },

  onLoad(options) {
    if (options && options.url) {
      this.setData({ sourceUrl: decodeURIComponent(options.url) });
    }
  },

  onUnload() {
    this.stopTimer();
  },

  onSourceInput(e) {
    this.setData({ sourceUrl: e.detail.value || '', error: '' });
  },

  onBgmInput(e) {
    this.setData({ bgmUrl: e.detail.value || '', error: '' });
  },

  pasteSource() {
    wx.getClipboardData({
      success: (res) => {
        if (res.data) this.setData({ sourceUrl: res.data.trim(), localPath: '', localLabel: '', error: '' });
      }
    });
  },

  pasteBgm() {
    wx.getClipboardData({
      success: (res) => {
        if (res.data) this.setData({ bgmUrl: res.data.trim(), error: '' });
      }
    });
  },

  chooseLocalVideo() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0];
        if (!file) return;
        const mb = (file.size / (1024 * 1024)).toFixed(1);
        this.setData({
          localPath: file.tempFilePath,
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

  onOrigVolChange(e) {
    this.setData({ origVolume: Number(e.detail.value) });
  },

  onBgmVolChange(e) {
    this.setData({ bgmVolume: Number(e.detail.value) });
  },

  onFadeToggle(e) {
    this.setData({ fadeOut: Boolean(e.detail.value) });
  },

  startTimer() {
    this.stopTimer();
    this._t = setInterval(() => this.setData({ elapsed: this.data.elapsed + 1 }), 1000);
  },

  stopTimer() {
    if (this._t) {
      clearInterval(this._t);
      this._t = null;
    }
  },

  startRun() {
    if (this.data.running) return;
    if (!this.data.localPath && !this.data.sourceUrl.trim()) {
      wx.showToast({ title: '请先选择本地视频或粘贴视频链接', icon: 'none' });
      return;
    }
    if (!this.data.bgmUrl.trim()) {
      wx.showToast({ title: '请粘贴配乐链接（支持抖音视频链接）', icon: 'none' });
      return;
    }

    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest();
      return;
    }

    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续合成配乐视频',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) {
          adQuota.showRewardedAdWithFallback({
            adUnitId: api.adUnitId,
            tool: 'remix_bgm',
            rewardCredits: 5,
            onTrackFail: (err) => trackFail('ad_watch', 'remix_bgm', err),
            onTrackOk: () => track('ad_watch', { tool: 'remix_bgm', ok: true }),
            onUnlocked: (info) => {
              if (!info || !info.fallback) adQuota.consumeQuota(1);
              this.executeRequest();
            }
          });
        }
      }
    });
  },

  executeRequest() {
    const params = {
      bgm_url: this.data.bgmUrl.trim(),
      orig_volume: +(this.data.origVolume / 100).toFixed(2),
      bgm_volume: +(this.data.bgmVolume / 100).toFixed(2),
      fade_out: this.data.fadeOut
    };
    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();

    const onDone = (statusCode, payload) => {
      this.stopTimer();
      if (statusCode === 200 && payload && payload.code === 200 && payload.data) {
        const d = payload.data;
        d.fullUrl = `${api.toolsFileBase}${d.url}`;
        d.sizeText = d.size ? `${(d.size / (1024 * 1024)).toFixed(2)} MB` : '';
        track('tool_use', { tool: 'remix_bgm', ok: true });
        this.setData({ running: false, result: d });
        wx.showToast({ title: '配乐合成完成', icon: 'success' });
      } else {
        const msg = (payload && (payload.detail || payload.message)) || '混音合成失败，请检查链接是否有效';
        trackFail('tool_fail', 'remix_bgm', `HTTP ${statusCode}: ${msg}`);
        this.setData({ running: false, error: String(msg) });
      }
    };

    const onFail = (err) => {
      this.stopTimer();
      trackFail('tool_fail', 'remix_bgm', err);
      this.setData({ running: false, error: '请求超时或网络异常，请重试' });
    };

    if (this.data.localPath) {
      wx.uploadFile({
        url: api.toolsRemixBgmApi,
        filePath: this.data.localPath,
        name: 'file',
        timeout: 180000,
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
        url: api.toolsRemixBgmApi,
        method: 'POST',
        timeout: 180000,
        header: { 'Content-Type': 'application/json' },
        data: { url: this.data.sourceUrl.trim(), params },
        success: (res) => onDone(res.statusCode, res.data),
        fail: onFail
      });
    }
  },

  saveResult() {
    const r = this.data.result;
    if (!r || !r.fullUrl) return;
    wx.showLoading({ title: '保存中...' });
    wx.downloadFile({
      url: r.fullUrl,
      timeout: 180000,
      success: (res) => {
        if (res.statusCode !== 200) {
          wx.hideLoading();
          trackFail('save_fail', 'remix_bgm', `status ${res.statusCode}`);
          wx.showToast({ title: '下载失败', icon: 'none' });
          return;
        }
        wx.saveVideoToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            wx.hideLoading();
            track('save_ok', { tool: 'remix_bgm', ok: true });
            wx.showToast({ title: '已保存到相册', icon: 'success' });
          },
          fail: (err) => {
            wx.hideLoading();
            trackFail('save_fail', 'remix_bgm', err);
            wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
          }
        });
      },
      fail: (err) => {
        wx.hideLoading();
        trackFail('save_fail', 'remix_bgm', err);
        wx.showToast({ title: '下载超时，请重试', icon: 'none' });
      }
    });
  }
});
