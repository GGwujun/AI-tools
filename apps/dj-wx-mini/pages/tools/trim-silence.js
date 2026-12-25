const api = require('../../config/api');
const adQuota = require('../../utils/ad-quota');
const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    sourceUrl: '',
    localPath: '',
    localLabel: '',
    noiseDb: -30,
    minSilence: 45, // 单位 0.01 秒 => 0.45s
    normalize: true,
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

  onUrlInput(e) {
    this.setData({ sourceUrl: e.detail.value || '', error: '' });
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
          localLabel: `已选口播视频（${mb} MB）`,
          sourceUrl: '',
          error: ''
        });
      }
    });
  },

  clearLocal() {
    this.setData({ localPath: '', localLabel: '' });
  },

  onNoiseChange(e) {
    this.setData({ noiseDb: Number(e.detail.value) });
  },

  onMinSilenceChange(e) {
    this.setData({ minSilence: Number(e.detail.value) });
  },

  onNormToggle(e) {
    this.setData({ normalize: Boolean(e.detail.value) });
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
      wx.showToast({ title: '请先选择口播视频或粘贴视频链接', icon: 'none' });
      return;
    }
    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest();
      return;
    }
    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续执行口播去气口',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) {
          adQuota.showRewardedAdWithFallback({
            adUnitId: api.adUnitId,
            tool: 'trim_silence',
            rewardCredits: 5,
            onTrackFail: (err) => trackFail('ad_watch', 'trim_silence', err),
            onTrackOk: () => track('ad_watch', { tool: 'trim_silence', ok: true }),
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
      noise_db: this.data.noiseDb,
      min_silence: +(this.data.minSilence / 100).toFixed(2),
      normalize: this.data.normalize
    };
    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();

    const onDone = (statusCode, payload) => {
      this.stopTimer();
      if (statusCode === 200 && payload && payload.code === 200 && payload.data) {
        const d = payload.data;
        d.fullUrl = `${api.toolsFileBase}${d.url}`;
        d.sizeText = d.size ? `${(d.size / (1024 * 1024)).toFixed(2)} MB` : '';
        track('tool_use', { tool: 'trim_silence', ok: true });
        this.setData({ running: false, result: d });
        wx.showToast({ title: `已切除 ${d.saved_sec || 0} 秒气口`, icon: 'success' });
      } else {
        const msg = (payload && (payload.detail || payload.message)) || '去气口处理失败，请重试';
        trackFail('tool_fail', 'trim_silence', `HTTP ${statusCode}: ${msg}`);
        this.setData({ running: false, error: String(msg) });
      }
    };

    const onFail = (err) => {
      this.stopTimer();
      trackFail('tool_fail', 'trim_silence', err);
      this.setData({ running: false, error: '请求超时，请尝试稍短的视频' });
    };

    if (this.data.localPath) {
      wx.uploadFile({
        url: api.toolsTrimSilenceApi,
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
        url: api.toolsTrimSilenceApi,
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
          wx.showToast({ title: '下载失败', icon: 'none' });
          return;
        }
        wx.saveVideoToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            wx.hideLoading();
            track('save_ok', { tool: 'trim_silence', ok: true });
            wx.showToast({ title: '已保存到相册', icon: 'success' });
          },
          fail: (err) => {
            wx.hideLoading();
            trackFail('save_fail', 'trim_silence', err);
            wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
          }
        });
      },
      fail: (err) => {
        wx.hideLoading();
        trackFail('save_fail', 'trim_silence', err);
        wx.showToast({ title: '下载超时', icon: 'none' });
      }
    });
  }
});
