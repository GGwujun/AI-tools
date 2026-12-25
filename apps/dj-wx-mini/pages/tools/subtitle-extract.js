const api = require('../../config/api');
const auth = require('../../utils/auth');
const adQuota = require('../../utils/ad-quota');
const { extractSupportedLinks } = require('../../utils/parse-link');
const { track, trackPageView, trackFail } = require('../../utils/track');

Page({
  data: {
    sourceUrl: '',
    localPath: '',
    localLabel: '',
    viewMode: 'timeline',
    keyword: '',
    running: false,
    elapsed: 0,
    error: '',
    result: null,
    filteredSegments: []
  },

  onLoad(options) {
    if (options && options.url) {
      this.setData({ sourceUrl: decodeURIComponent(options.url) });
    }
  },

  onShow() {
    trackPageView('subtitle_extract');
  },

  onUnload() {
    this.stopTimer();
  },

  onUrlInput(e) {
    this.setData({ sourceUrl: e.detail.value, error: '' });
  },

  setViewMode(e) {
    this.setData({ viewMode: e.currentTarget.dataset.mode || 'timeline' });
  },

  onKeywordInput(e) {
    const keyword = (e.detail.value || '').trim();
    this.setData({ keyword }, () => this.applyKeywordFilter());
  },

  applyKeywordFilter() {
    const segs = (this.data.result && this.data.result.segments) || [];
    const kw = (this.data.keyword || '').toLowerCase();
    const filteredSegments = kw
      ? segs.filter((s) => (s.text || '').toLowerCase().includes(kw))
      : segs;
    this.setData({ filteredSegments });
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

    if (!this.data.localPath) {
      const raw = this.data.sourceUrl.trim();
      const urlMatch = raw.match(/https?:\/\/[^\s]+/i);
      if (!urlMatch) {
        wx.showToast({ title: '请粘贴包含有效视频链接的分享文本', icon: 'none' });
        return;
      }
      const supported = /(douyin\.com|iesdouyin\.com|tiktok\.com|bilibili\.com|b23\.tv|xiaohongshu\.com|xhslink\.com|kuaishou\.com|chenzhongtech\.com|weibo\.com|weibo\.cn)/i;
      if (!supported.test(urlMatch[0])) {
        wx.showToast({ title: '暂支持抖音/小红书/快手/B站/微博链接', icon: 'none' });
        return;
      }
    }

    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest();
      return;
    }

    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续提取台词字幕',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) this.watchAd((info) => {
          if (!info || !info.fallback) adQuota.consumeQuota(1);
          this.executeRequest();
        });
      }
    });
  },

  watchAd(cb) {
    adQuota.showRewardedAdWithFallback({
      adUnitId: api.adUnitId,
      tool: 'subtitle_extract',
      rewardCredits: 5,
      onTrackFail: (err) => trackFail('ad_watch', 'subtitle_extract', err),
      onTrackOk: () => track('ad_watch', { tool: 'subtitle_extract', ok: true }),
      onUnlocked: (info) => cb && cb(info)
    });
  },

  executeRequest() {
    this.setData({ running: true, elapsed: 0, error: '', result: null, filteredSegments: [] });
    this.startTimer();

    const onResponse = (statusCode, payload) => {
      if (statusCode === 200 && payload.code === 200 && payload.data) {
        this.setData({ result: payload.data }, () => this.applyKeywordFilter());
        track('tool_use', { tool: 'subtitle_extract' });
        wx.showToast({ title: '台词提取完成', icon: 'success' });
      } else {
        const detail = payload.detail || payload.message || `提取失败 (${statusCode})`;
        const rawMsg = typeof detail === 'string' ? detail : JSON.stringify(detail);
        const userMsg = /余额不足|资源包|api_key|密钥/i.test(rawMsg)
          ? '当前语音转写额度已用完（B站视频仍可免费提取），可先使用「提取 BGM」导出音频'
          : rawMsg;
        this.setData({ error: userMsg });
        wx.showToast({ title: userMsg.slice(0, 28), icon: 'none' });
        trackFail('tool_fail', 'subtitle_extract', `HTTP ${statusCode}: ${rawMsg}`);
      }
    };

    const onFail = (err) => {
      this.setData({ error: '网络超时或异常，请检查链接后重试' });
      wx.showToast({ title: '网络超时或异常，请重试', icon: 'none' });
      trackFail('tool_fail', 'subtitle_extract', err);
    };

    const onComplete = () => {
      this.stopTimer();
      this.setData({ running: false });
    };

    if (this.data.localPath) {
      wx.uploadFile({
        url: api.toolsExtractSubtitlesApi,
        filePath: this.data.localPath,
        name: 'file',
        timeout: 300000,
        header: auth.getAuthHeader(),
        formData: { params: '{}' },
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
      url: api.toolsExtractSubtitlesApi,
      method: 'POST',
      timeout: 300000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: { url: this.data.sourceUrl.trim() },
      success: (res) => onResponse(res.statusCode, res.data || {}),
      fail: onFail,
      complete: onComplete
    });
  },

  copyPlain() {
    const txt = this.data.result && this.data.result.full_text;
    if (!txt) return;
    wx.setClipboardData({
      data: txt,
      success: () => wx.showToast({ title: '已复制纯文本台词', icon: 'success' })
    });
  },

  copySrt() {
    const srt = this.data.result && this.data.result.srt;
    if (!srt) return;
    wx.setClipboardData({
      data: srt,
      success: () => wx.showToast({ title: '已复制 SRT 字幕', icon: 'success' })
    });
  },

  goBannedWords() {
    const txt = (this.data.result && this.data.result.full_text) || '';
    if (!txt) return;
    wx.navigateTo({
      url: `/pages/creator/banned-words/banned-words?text=${encodeURIComponent(txt.slice(0, 1500))}`
    });
  },

  goTeleprompter() {
    const txt = (this.data.result && this.data.result.full_text) || '';
    if (!txt) return;
    wx.navigateTo({
      url: `/pages/fun/teleprompter/teleprompter?text=${encodeURIComponent(txt.slice(0, 1500))}`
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
