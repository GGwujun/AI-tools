const api = require('../../config/api');
const auth = require('../../utils/auth');
const adQuota = require('../../utils/ad-quota');
const { extractSupportedLinks } = require('../../utils/parse-link');
const { track, trackPageView, trackFail } = require('../../utils/track');

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

Page({
  data: {
    sourceUrl: '',
    localPath: '',
    localLabel: '',
    mode: 'dense15',
    grid: 6,
    title: '',
    showHeader: true,
    showNotes: true,
    running: false,
    elapsed: 0,
    error: '',
    result: null
  },

  onLoad(options) {
    if (options && options.url) {
      this.setData({ sourceUrl: decodeURIComponent(options.url) });
    }
    if (options && options.title) {
      this.setData({ title: decodeURIComponent(options.title).slice(0, 24) });
    }
  },

  onShow() {
    trackPageView('storyboard');
  },

  onUnload() {
    this.stopTimer();
  },

  onUrlInput(e) {
    this.setData({ sourceUrl: e.detail.value, error: '' });
  },

  onTitleInput(e) {
    this.setData({ title: e.detail.value });
  },

  setMode(e) {
    this.setData({ mode: e.currentTarget.dataset.val });
  },

  setGrid(e) {
    this.setData({ grid: Number(e.currentTarget.dataset.val) || 6 });
  },

  onToggleHeader(e) {
    this.setData({ showHeader: !!e.detail.value });
  },

  onToggleNotes(e) {
    this.setData({ showNotes: !!e.detail.value });
  },

  pasteUrl() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim();
        if (!text) {
          wx.showToast({ title: '剪贴板为空', icon: 'none' });
          return;
        }
        const links = extractSupportedLinks(text);
        this.setData({
          sourceUrl: links[0] || text,
          localPath: '',
          localLabel: '',
          error: ''
        });
      }
    });
  },

  chooseLocalVideo() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f || !f.tempFilePath) return;
        if (f.size && f.size > 50 * 1024 * 1024) {
          wx.showToast({ title: '本地视频请控制在 50MB 以内', icon: 'none' });
          return;
        }
        const mb = f.size ? `${(f.size / 1024 / 1024).toFixed(1)}MB` : '本地视频';
        this.setData({
          localPath: f.tempFilePath,
          localLabel: `${mb} · ${Math.round(f.duration || 0)}s`,
          error: ''
        });
      }
    });
  },

  clearLocal() {
    this.setData({ localPath: '', localLabel: '' });
  },

  startRun() {
    if (this.data.running) return;
    if (!this.data.localPath && !this.data.sourceUrl.trim()) {
      wx.showToast({ title: '请先输入链接或选择本地视频', icon: 'none' });
      return;
    }

    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest();
      return;
    }

    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续生成分镜拉片图',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) this.watchAd(() => {
          adQuota.grantAdReward(5);
          adQuota.consumeQuota(1);
          this.executeRequest();
        });
      }
    });
  },

  watchAd(cb) {
    wx.showLoading({ title: '加载广告中...' });
    const ad = wx.createRewardedVideoAd({ adUnitId: api.adUnitId });
    if (ad.offError) ad.offError();
    if (ad.offClose) ad.offClose();
    let reported = false;
    const onAdErr = (err) => {
      wx.hideLoading();
      if (!reported) {
        reported = true;
        trackFail('ad_watch', 'storyboard', err);
      }
      wx.showToast({ title: '暂无可用广告，请稍后重试', icon: 'none' });
    };
    ad.onError(onAdErr);
    ad.onClose((st) => {
      if (st && st.isEnded) {
        track('ad_watch', { tool: 'storyboard', ok: true });
        cb();
      } else {
        wx.showToast({ title: '看完广告即可解锁', icon: 'none' });
      }
    });
    ad.show()
      .then(() => wx.hideLoading())
      .catch(() => ad.load().then(() => { wx.hideLoading(); return ad.show(); }).catch(onAdErr));
  },

  executeRequest() {
    const params = {
      mode: this.data.mode,
      grid: this.data.grid,
      title: this.data.title.trim(),
      show_header: this.data.showHeader,
      show_notes: this.data.showNotes
    };

    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();

    const onResponse = (statusCode, payload) => {
      if (statusCode === 200 && payload.code === 200 && payload.data) {
        const d = payload.data;
        d.sizeText = formatSize(d.size);
        d.absUrl = d.url && d.url.startsWith('http') ? d.url : `${api.toolsFileBase}${d.url}`;
        this.setData({ result: d });
        track('tool_use', { tool: 'storyboard' });
        wx.showToast({ title: '分镜图已生成', icon: 'success' });
      } else {
        const detail = payload.detail || payload.message || `生成失败 (${statusCode})`;
        const msg = typeof detail === 'string' ? detail : JSON.stringify(detail);
        this.setData({ error: msg });
        wx.showToast({ title: msg.slice(0, 28), icon: 'none' });
        trackFail('tool_fail', 'storyboard', `HTTP ${statusCode}: ${msg}`);
      }
    };

    const onFail = (err) => {
      this.setData({ error: '网络超时或异常，请检查链接后重试' });
      wx.showToast({ title: '网络超时或异常，请重试', icon: 'none' });
      trackFail('tool_fail', 'storyboard', err);
    };

    const onComplete = () => {
      this.stopTimer();
      this.setData({ running: false });
    };

    if (this.data.localPath) {
      wx.uploadFile({
        url: api.toolsStoryboardApi,
        filePath: this.data.localPath,
        name: 'file',
        timeout: 300000,
        header: auth.getAuthHeader(),
        formData: { params: JSON.stringify(params) },
        success: (res) => {
          let payload = {};
          try { payload = JSON.parse(res.data || '{}'); } catch (e) { payload = {}; }
          onResponse(res.statusCode, payload);
        },
        fail: onFail,
        complete: onComplete
      });
      return;
    }

    wx.request({
      url: api.toolsStoryboardApi,
      method: 'POST',
      timeout: 300000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: Object.assign({ url: this.data.sourceUrl.trim() }, params),
      success: (res) => onResponse(res.statusCode, res.data || {}),
      fail: onFail,
      complete: onComplete
    });
  },

  previewResult() {
    if (!this.data.result || !this.data.result.absUrl) return;
    wx.previewImage({ urls: [this.data.result.absUrl] });
  },

  copyResultLink() {
    if (!this.data.result || !this.data.result.absUrl) return;
    wx.setClipboardData({
      data: this.data.result.absUrl,
      success: () => wx.showToast({ title: '已复制图片直链', icon: 'success' })
    });
  },

  saveResult() {
    const targetUrl = this.data.result && this.data.result.absUrl;
    if (!targetUrl) return;
    wx.showLoading({ title: '正在保存…' });
    wx.downloadFile({
      url: targetUrl,
      success: (res) => {
        if (res.statusCode !== 200) {
          trackFail('save_fail', 'storyboard', `download status ${res.statusCode}`);
          wx.showToast({ title: '下载失败，请重试', icon: 'none' });
          return;
        }
        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            track('save_ok', { tool: 'storyboard' });
            wx.showToast({ title: '已保存到相册', icon: 'success' });
          },
          fail: (err) => {
            trackFail('save_fail', 'storyboard', err);
            wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
          }
        });
      },
      fail: (err) => {
        trackFail('save_fail', 'storyboard', err);
        wx.showToast({ title: '下载失败，可复制直链保存', icon: 'none' });
      },
      complete: () => wx.hideLoading()
    });
  },

  startTimer() {
    this.stopTimer();
    this.timer = setInterval(() => this.setData({ elapsed: this.data.elapsed + 1 }), 1000);
  },

  stopTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
});
