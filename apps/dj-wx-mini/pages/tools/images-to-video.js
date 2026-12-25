const api = require('../../config/api');
const adQuota = require('../../utils/ad-quota');
const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    images: [],        // { path, remoteUrl, fileId }
    bgmUrl: '',
    ratio: '9:16',
    secPerImg: 2.2,
    useFade: true,
    running: false,
    elapsed: 0,
    error: '',
    result: null
  },

  onLoad(options) {
    if (options && options.from === 'parse_album') {
      try {
        const urls = wx.getStorageSync('pendingAlbumToVideoUrls') || [];
        wx.removeStorageSync('pendingAlbumToVideoUrls');
        if (Array.isArray(urls) && urls.length) {
          this.setData({
            images: urls.slice(0, 9).map((u) => ({ path: u, remoteUrl: u, fileId: '' }))
          });
        }
      } catch (e) {}
    }
  },

  onUnload() {
    this.stopTimer();
  },

  chooseImages() {
    const left = Math.max(0, 9 - this.data.images.length);
    if (left <= 0) {
      wx.showToast({ title: '最多支持 9 张图片', icon: 'none' });
      return;
    }
    wx.chooseMedia({
      count: left,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const added = (res.tempFiles || []).map((f) => ({ path: f.tempFilePath, remoteUrl: '', fileId: '' }));
        this.setData({ images: this.data.images.concat(added).slice(0, 9), error: '' });
      }
    });
  },

  removeImage(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const list = this.data.images.slice();
    list.splice(idx, 1);
    this.setData({ images: list });
  },

  onBgmInput(e) {
    this.setData({ bgmUrl: e.detail.value || '' });
  },

  pasteBgm() {
    wx.getClipboardData({
      success: (res) => {
        if (res.data) this.setData({ bgmUrl: res.data.trim() });
      }
    });
  },

  pickRatio(e) {
    this.setData({ ratio: e.currentTarget.dataset.ratio || '9:16' });
  },

  onSecChange(e) {
    this.setData({ secPerImg: +(Number(e.detail.value) / 10).toFixed(1) });
  },

  onFadeToggle(e) {
    this.setData({ useFade: Boolean(e.detail.value) });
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

  uploadOne(filePath) {
    return new Promise((resolve, reject) => {
      wx.uploadFile({
        url: api.toolsImageUploadApi,
        filePath,
        name: 'f',
        timeout: 60000,
        success: (res) => {
          let payload = {};
          try { payload = JSON.parse(res.data || '{}'); } catch (e) {}
          const fid = payload && payload.data && (payload.data.file_id || payload.data.name);
          if (res.statusCode === 200 && fid) resolve(fid);
          else reject(new Error((payload && payload.detail) || '图片上传失败'));
        },
        fail: reject
      });
    });
  },

  startRun() {
    if (this.data.running) return;
    if (this.data.images.length < 2) {
      wx.showToast({ title: '请至少选择 2 张图片', icon: 'none' });
      return;
    }

    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest();
      return;
    }

    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续合成卡点视频',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) {
          adQuota.showRewardedAdWithFallback({
            adUnitId: api.adUnitId,
            tool: 'images_to_video',
            rewardCredits: 5,
            onTrackFail: (err) => trackFail('ad_watch', 'images_to_video', err),
            onTrackOk: () => track('ad_watch', { tool: 'images_to_video', ok: true }),
            onUnlocked: (info) => {
              if (!info || !info.fallback) adQuota.consumeQuota(1);
              this.executeRequest();
            }
          });
        }
      }
    });
  },

  async executeRequest() {
    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();
    try {
      const fileIds = [];
      const imageUrls = [];
      for (let i = 0; i < this.data.images.length; i += 1) {
        const it = this.data.images[i];
        if (it.remoteUrl) {
          imageUrls.push(it.remoteUrl);
        } else if (it.fileId) {
          fileIds.push(it.fileId);
        } else {
          const fid = await this.uploadOne(it.path);
          fileIds.push(fid);
        }
      }

      wx.request({
        url: api.toolsImagesToVideoApi,
        method: 'POST',
        timeout: 180000,
        header: { 'Content-Type': 'application/json' },
        data: {
          file_ids: fileIds,
          image_urls: imageUrls,
          bgm_url: this.data.bgmUrl.trim(),
          ratio: this.data.ratio,
          duration_per_img: this.data.secPerImg,
          fade: this.data.useFade
        },
        success: (res) => {
          this.stopTimer();
          if (res.statusCode === 200 && res.data && res.data.code === 200 && res.data.data) {
            const d = res.data.data;
            d.fullUrl = `${api.toolsFileBase}${d.url}`;
            d.sizeText = d.size ? `${(d.size / (1024 * 1024)).toFixed(2)} MB` : '';
            track('tool_use', { tool: 'images_to_video', ok: true });
            this.setData({ running: false, result: d });
            wx.showToast({ title: '卡点视频已生成', icon: 'success' });
          } else {
            const msg = (res.data && (res.data.detail || res.data.message)) || '生成失败，请重试';
            trackFail('tool_fail', 'images_to_video', `HTTP ${res.statusCode}: ${msg}`);
            this.setData({ running: false, error: String(msg) });
          }
        },
        fail: (err) => {
          this.stopTimer();
          trackFail('tool_fail', 'images_to_video', err);
          this.setData({ running: false, error: '请求超时，请减少图片数量后重试' });
        }
      });
    } catch (e) {
      this.stopTimer();
      trackFail('tool_fail', 'images_to_video', e);
      this.setData({ running: false, error: (e && e.message) || '图片上传失败' });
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
          trackFail('save_fail', 'images_to_video', `status ${res.statusCode}`);
          wx.showToast({ title: '下载失败', icon: 'none' });
          return;
        }
        wx.saveVideoToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            wx.hideLoading();
            track('save_ok', { tool: 'images_to_video', ok: true });
            wx.showToast({ title: '已保存到相册', icon: 'success' });
          },
          fail: (err) => {
            wx.hideLoading();
            trackFail('save_fail', 'images_to_video', err);
            wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
          }
        });
      },
      fail: (err) => {
        wx.hideLoading();
        trackFail('save_fail', 'images_to_video', err);
        wx.showToast({ title: '下载超时，请重试', icon: 'none' });
      }
    });
  }
});
