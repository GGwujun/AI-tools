const api = require('../../config/api');
const auth = require('../../utils/auth');
const adQuota = require('../../utils/ad-quota');
const { extractSupportedLinks } = require('../../utils/parse-link');
const { track, trackPageView, trackFail } = require('../../utils/track');

const DIMS = [
  { key: 'strip_meta', name: '1. 剥离原片元数据', desc: '清除编码器、拍摄设备及原平台时间标签' },
  { key: 'micro_crop', name: '2. 边缘微裁剪 3%', desc: '裁掉四周黑边并重构画面像素，肉眼无感' },
  { key: 'color_shift', name: '3. 轻度色彩与明暗微扰', desc: '亮度/对比度/饱和度微提亮，画面更通透' },
  { key: 'micro_speed', name: '4. 1.03x 自然微变速', desc: '音画同步微提速，不变调不卡顿' },
  { key: 'mirror', name: '5. 水平镜像翻转（可选）', desc: '无文字画面建议开启，口播含字请关闭' }
];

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
    dims: DIMS,
    form: {
      strip_meta: true,
      micro_crop: true,
      color_shift: true,
      micro_speed: true,
      mirror: false
    },
    enabledCount: 4,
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

  onShow() {
    trackPageView('dedup');
  },

  onUnload() {
    this.stopTimer();
  },

  noop() {},

  onUrlInput(e) {
    this.setData({ sourceUrl: e.detail.value, error: '' });
  },

  countEnabled(form) {
    return Object.keys(form).filter((k) => !!form[k]).length;
  },

  toggleDim(e) {
    const key = e.currentTarget.dataset.key;
    const form = Object.assign({}, this.data.form, { [key]: !this.data.form[key] });
    this.setData({ form, enabledCount: this.countEnabled(form) });
  },

  onDimSwitch(e) {
    const key = e.currentTarget.dataset.key;
    const form = Object.assign({}, this.data.form, { [key]: !!e.detail.value });
    this.setData({ form, enabledCount: this.countEnabled(form) });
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
    if (this.data.enabledCount === 0) {
      wx.showToast({ title: '请至少启用 1 项优化维度', icon: 'none' });
      return;
    }

    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest();
      return;
    }

    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续执行五维优化',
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
        trackFail('ad_watch', 'dedup', err);
      }
      wx.showToast({ title: '暂无可用广告，请稍后重试', icon: 'none' });
    };
    ad.onError(onAdErr);
    ad.onClose((st) => {
      if (st && st.isEnded) {
        track('ad_watch', { tool: 'dedup', ok: true });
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
    const params = Object.assign({}, this.data.form);
    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();

    const onResponse = (statusCode, payload) => {
      if (statusCode === 200 && payload.code === 200 && payload.data) {
        const d = payload.data;
        d.sizeText = formatSize(d.size);
        d.origSizeText = formatSize(d.orig_size);
        d.elapsedSec = ((d.elapsed_ms || 0) / 1000).toFixed(1);
        d.appliedText = (d.applied || []).join(' · ');
        d.absUrl = d.url && d.url.startsWith('http') ? d.url : `${api.toolsFileBase}${d.url}`;
        this.setData({ result: d });
        track('tool_use', { tool: 'dedup' });
        wx.showToast({ title: '五维优化已完成', icon: 'success' });
      } else {
        const detail = payload.detail || payload.message || `处理失败 (${statusCode})`;
        const msg = typeof detail === 'string' ? detail : JSON.stringify(detail);
        this.setData({ error: msg });
        wx.showToast({ title: msg.slice(0, 28), icon: 'none' });
        trackFail('tool_fail', 'dedup', `HTTP ${statusCode}: ${msg}`);
      }
    };

    const onFail = (err) => {
      this.setData({ error: '网络超时或异常，建议缩短视频时长后重试' });
      wx.showToast({ title: '网络超时或异常，请重试', icon: 'none' });
      trackFail('tool_fail', 'dedup', err);
    };

    const onComplete = () => {
      this.stopTimer();
      this.setData({ running: false });
    };

    if (this.data.localPath) {
      wx.uploadFile({
        url: api.toolsDedupApi,
        filePath: this.data.localPath,
        name: 'file',
        timeout: 600000,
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
      url: api.toolsDedupApi,
      method: 'POST',
      timeout: 600000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: Object.assign({ url: this.data.sourceUrl.trim() }, params),
      success: (res) => onResponse(res.statusCode, res.data || {}),
      fail: onFail,
      complete: onComplete
    });
  },

  copyResultLink() {
    if (!this.data.result || !this.data.result.absUrl) return;
    wx.setClipboardData({
      data: this.data.result.absUrl,
      success: () => wx.showToast({ title: '已复制下载直链', icon: 'success' })
    });
  },

  saveResult() {
    const targetUrl = this.data.result && this.data.result.absUrl;
    if (!targetUrl) return;
    wx.showLoading({ title: '正在下载保存…' });
    wx.downloadFile({
      url: targetUrl,
      success: (res) => {
        if (res.statusCode !== 200) {
          trackFail('save_fail', 'dedup', `download status ${res.statusCode}`);
          wx.showToast({ title: '下载失败，请重试', icon: 'none' });
          return;
        }
        wx.saveVideoToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            track('save_ok', { tool: 'dedup' });
            wx.showToast({ title: '已保存到相册', icon: 'success' });
          },
          fail: (err) => {
            trackFail('save_fail', 'dedup', err);
            wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
          }
        });
      },
      fail: (err) => {
        trackFail('save_fail', 'dedup', err);
        wx.showToast({ title: '下载失败，可复制直链下载', icon: 'none' });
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
