const api = require('../../config/api');
const auth = require('../../utils/auth');
const { track, trackFail } = require('../../utils/track');
const adQuota = require('../../utils/ad-quota');

const PRESETS = [
  { id: 'douyin_pub', name: '抖音竖屏发布包', desc: '横屏转 9:16 竖屏 → 加角标文字水印 → 均衡压缩', tools: ['vertical', 'watermark', 'compress'] },
  { id: 'wx_fast', name: '微信群极速转发包', desc: '一键去除原声 → 极限瘦身压缩，微信秒发', tools: ['mute', 'compress'] },
  { id: 'remix', name: '剪辑二创去重包', desc: '水平镜像翻转 → 1.05x 微变速 → 标准 MP4', tools: ['transform', 'speed', 'convert'] }
];

const ALL_STEPS = [
  { id: 'vertical', name: '横屏转 9:16 竖屏', desc: '模糊背景补边，适配抖音/小红书', params: { mode: 'blur' }, checked: true },
  { id: 'watermark', name: '添加角标文字水印', desc: '右下角专属版权标识', params: { position: 'br', size: 'medium' }, checked: true },
  { id: 'compress', name: '均衡视频压缩', desc: '缩小体积方便发送保存', params: { quality: 'medium' }, checked: true },
  { id: 'transform', name: '水平镜像翻转', desc: '左右镜像校正/二创', params: { mode: 'hflip' }, checked: false },
  { id: 'speed', name: '1.05x 微变速', desc: '轻快节奏音画同步', params: { factor: 1.05 }, checked: false },
  { id: 'mute', name: '一键去除原声', desc: '静音输出方便重新配音', params: {}, checked: false },
  { id: 'convert', name: '重编码标准 MP4', desc: '兼容全平台上传', params: {}, checked: false }
];

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

Page({
  data: {
    presets: PRESETS,
    activePreset: 'douyin_pub',
    activePresetDesc: PRESETS[0].desc,
    sourceUrl: '',
    steps: ALL_STEPS,
    selectedCount: 3,
    hasWatermark: true,
    watermarkText: '无水印助手',
    running: false,
    elapsed: 0,
    error: '',
    result: null
  },

  onLoad(options) {
    if (options && options.url) {
      try {
        this.setData({ sourceUrl: decodeURIComponent(options.url) });
      } catch (e) { /* 忽略非法编码 */ }
    }
  },

  onUnload() {
    this.stopTimer();
  },

  applyPreset(e) {
    const id = e.currentTarget.dataset.id;
    const preset = PRESETS.find((p) => p.id === id);
    if (!preset) return;
    const steps = this.data.steps.map((s) => ({
      ...s,
      checked: preset.tools.includes(s.id)
    }));
    this.setData({
      activePreset: preset.id,
      activePresetDesc: preset.desc,
      steps,
      selectedCount: steps.filter((s) => s.checked).length,
      hasWatermark: preset.tools.includes('watermark')
    });
  },

  onUrlInput(e) {
    this.setData({ sourceUrl: e.detail.value || '' });
  },

  pasteUrl() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim();
        if (text) this.setData({ sourceUrl: text });
      }
    });
  },

  onWmInput(e) {
    this.setData({ watermarkText: e.detail.value || '' });
  },

  toggleStep(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const steps = this.data.steps.slice();
    const curCount = steps.filter((s) => s.checked).length;
    if (!steps[idx].checked && curCount >= 3) {
      wx.showToast({ title: '单次配方最多串行 3 步', icon: 'none' });
      return;
    }
    steps[idx] = { ...steps[idx], checked: !steps[idx].checked };
    this.setData({
      activePreset: '',
      steps,
      selectedCount: steps.filter((s) => s.checked).length,
      hasWatermark: steps.some((s) => s.id === 'watermark' && s.checked)
    });
  },

  startPipeline() {
    if (this.data.running) return;
    const rawInput = (this.data.sourceUrl || '').trim();
    const matched = rawInput.match(/https?:\/\/[^\s"'<>，。；;!！]+/i);
    const url = matched ? matched[0] : '';
    if (!url) {
      wx.showToast({ title: '请粘贴包含有效视频链接的内容', icon: 'none' });
      return;
    }
    const chosen = this.data.steps.filter((s) => s.checked);
    if (!chosen.length) {
      wx.showToast({ title: '请至少选择 1 个步骤', icon: 'none' });
      return;
    }

    const payloadSteps = chosen.map((s) => {
      const params = { ...(s.params || {}) };
      if (s.id === 'watermark') {
        params.text = (this.data.watermarkText || '无水印助手').trim();
      }
      return { tool: s.id, params };
    });

    if (api.adUnitId && !adQuota.hasAvailableQuota()) {
      wx.showModal({
        title: '免费额度已用完',
        content: '观看一段激励视频，解锁 5 次极速配额（含多步二创配方）',
        success: (res) => {
          if (res.confirm) {
            this.watchAd(() => {
              adQuota.grantAdReward(adQuota.AD_REWARD_CREDITS);
              adQuota.consumeQuota(1);
              this.runPipelineRequest(url, payloadSteps);
            });
          }
        }
      });
      return;
    }

    if (api.adUnitId) adQuota.consumeQuota(1);
    this.runPipelineRequest(url, payloadSteps);
  },

  watchAd(callback) {
    if (!wx.createRewardedVideoAd) { callback(); return; }
    const ad = wx.createRewardedVideoAd({ adUnitId: api.adUnitId });
    if (ad.offError) ad.offError();
    if (ad.offClose) ad.offClose();
    ad.onError(() => wx.showToast({ title: '暂无可用广告，请稍后重试', icon: 'none' }));
    ad.onClose((st) => {
      if (st && st.isEnded) callback();
      else wx.showToast({ title: '看完广告即可解锁', icon: 'none' });
    });
    ad.show().catch(() => ad.load().then(() => ad.show()).catch(() => {
      wx.showToast({ title: '暂无可用广告，请稍后重试', icon: 'none' });
    }));
  },

  runPipelineRequest(url, steps) {
    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();

    wx.request({
      url: api.toolsPipelineApi,
      method: 'POST',
      timeout: 600000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: { url, steps },
      success: (res) => {
        const payload = res.data || {};
        if (res.statusCode === 200 && payload.code === 200 && payload.data) {
          const data = payload.data;
          data.sizeText = formatSize(data.size);
          data.absUrl = data.url && data.url.startsWith('http') ? data.url : `${api.toolsFileBase}${data.url}`;
          this.setData({ result: data });
          track('tool_use', { tool: 'pipeline' });
          wx.showToast({ title: '配方成片已生成', icon: 'success' });
        } else {
          const detail = payload.detail || payload.message || `执行失败 (${res.statusCode})`;
          const msg = typeof detail === 'string' ? detail : JSON.stringify(detail);
          this.setData({ error: msg });
          trackFail('tool_fail', 'pipeline', `HTTP ${res.statusCode}: ${msg}`);
        }
      },
      fail: (err) => {
        this.setData({ error: '网络超时或异常，建议缩短视频时长后重试' });
        trackFail('tool_fail', 'pipeline', err);
      },
      complete: () => {
        this.stopTimer();
        this.setData({ running: false });
      }
    });
  },

  copyResultLink() {
    if (!this.data.result || !this.data.result.absUrl) return;
    wx.setClipboardData({
      data: this.data.result.absUrl,
      success: () => wx.showToast({ title: '已复制成片直链', icon: 'success' })
    });
  },

  saveResult() {
    const targetUrl = this.data.result && this.data.result.absUrl;
    if (!targetUrl) return;
    wx.showLoading({ title: '正在下载保存…' });
    wx.downloadFile({
      url: targetUrl,
      success: (res) => {
        if (res.statusCode === 200) {
          wx.saveVideoToPhotosAlbum({
            filePath: res.tempFilePath,
            success: () => {
              track('save_ok', { tool: 'pipeline' });
              wx.showToast({ title: '已保存到相册', icon: 'success' });
            },
            fail: (err) => {
              trackFail('save_fail', 'pipeline', err);
              wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
            }
          });
        } else {
          trackFail('save_fail', 'pipeline', `download status ${res.statusCode}`);
        }
      },
      fail: (err) => {
        trackFail('save_fail', 'pipeline', err);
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
