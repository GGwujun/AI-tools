const api = require('../../config/api');
const adQuota = require('../../utils/ad-quota');
const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    tracks: ['', ''],
    crossfade: 8, // 0.8s
    startSec: '',
    endSec: '',
    format: 'mp3',
    running: false,
    elapsed: 0,
    error: '',
    result: null
  },

  onUnload() {
    this.stopTimer();
  },

  onTrackInput(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = this.data.tracks.slice();
    list[idx] = e.detail.value || '';
    this.setData({ tracks: list, error: '' });
  },

  pasteTrack(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    wx.getClipboardData({
      success: (res) => {
        if (!res.data) return;
        const list = this.data.tracks.slice();
        list[idx] = res.data.trim();
        this.setData({ tracks: list, error: '' });
      }
    });
  },

  addTrack() {
    if (this.data.tracks.length >= 5) {
      wx.showToast({ title: '最多支持拼接 5 段音频', icon: 'none' });
      return;
    }
    this.setData({ tracks: this.data.tracks.concat(['']) });
  },

  removeTrack(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    if (this.data.tracks.length <= 1) return;
    const list = this.data.tracks.slice();
    list.splice(idx, 1);
    this.setData({ tracks: list });
  },

  onCrossfadeChange(e) {
    this.setData({ crossfade: Number(e.detail.value) });
  },

  onField(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: e.detail.value || '' });
  },

  pickFormat(e) {
    this.setData({ format: e.currentTarget.dataset.fmt || 'mp3' });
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
    const valid = this.data.tracks.map((s) => s.trim()).filter(Boolean);
    if (!valid.length) {
      wx.showToast({ title: '请至少粘贴 1 条视频或音频链接', icon: 'none' });
      return;
    }
    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest(valid);
      return;
    }
    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续拼接音频',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) {
          adQuota.showRewardedAdWithFallback({
            adUnitId: api.adUnitId,
            tool: 'audio_concat',
            rewardCredits: 5,
            onTrackFail: (err) => trackFail('ad_watch', 'audio_concat', err),
            onTrackOk: () => track('ad_watch', { tool: 'audio_concat', ok: true }),
            onUnlocked: (info) => {
              if (!info || !info.fallback) adQuota.consumeQuota(1);
              this.executeRequest(valid);
            }
          });
        }
      }
    });
  },

  executeRequest(urls) {
    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();
    wx.request({
      url: api.toolsAudioConcatApi,
      method: 'POST',
      timeout: 180000,
      header: { 'Content-Type': 'application/json' },
      data: {
        urls,
        crossfade: +(this.data.crossfade / 10).toFixed(1),
        start_sec: Number(this.data.startSec || 0),
        end_sec: Number(this.data.endSec || 0),
        format: this.data.format
      },
      success: (res) => {
        this.stopTimer();
        if (res.statusCode === 200 && res.data && res.data.code === 200 && res.data.data) {
          const d = res.data.data;
          d.fullUrl = `${api.toolsFileBase}${d.url}`;
          d.sizeText = d.size ? `${(d.size / (1024 * 1024)).toFixed(2)} MB` : '';
          track('tool_use', { tool: 'audio_concat', ok: true });
          this.setData({ running: false, result: d });
          wx.showToast({ title: '音频已合成', icon: 'success' });
        } else {
          const msg = (res.data && (res.data.detail || res.data.message)) || '音频拼接失败';
          trackFail('tool_fail', 'audio_concat', `HTTP ${res.statusCode}: ${msg}`);
          this.setData({ running: false, error: String(msg) });
        }
      },
      fail: (err) => {
        this.stopTimer();
        trackFail('tool_fail', 'audio_concat', err);
        this.setData({ running: false, error: '请求超时，请检查链接后重试' });
      }
    });
  },

  shareAudioFile() {
    const r = this.data.result;
    if (!r || !r.fullUrl) return;
    wx.showLoading({ title: '准备发送音频...' });
    wx.downloadFile({
      url: r.fullUrl,
      timeout: 180000,
      success: (res) => {
        wx.hideLoading();
        if (res.statusCode !== 200) return;
        wx.shareFileMessage({
          filePath: res.tempFilePath,
          fileName: `拼接音频_${Date.now()}.${r.format || 'mp3'}`,
          success: () => track('save_ok', { tool: 'audio_concat', ok: true }),
          fail: () => {
            wx.setClipboardData({
              data: r.fullUrl,
              success: () => wx.showToast({ title: '已复制音频下载直链', icon: 'none' })
            });
          }
        });
      },
      fail: (err) => {
        wx.hideLoading();
        trackFail('save_fail', 'audio_concat', err);
        wx.showToast({ title: '下载失败，请重试', icon: 'none' });
      }
    });
  }
});
