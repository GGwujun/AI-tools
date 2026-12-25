const api = require('../../config/api');
const adQuota = require('../../utils/ad-quota');
const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    localPath: '',
    thumbPath: '',
    localLabel: '',
    stageH: 480,
    boxes: [], // [{ x, y, w, h }] 0~100 百分比
    running: false,
    elapsed: 0,
    error: '',
    result: null
  },

  onUnload() {
    this.stopTimer();
  },

  chooseVideo() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        const mb = (f.size / (1024 * 1024)).toFixed(1);
        const w = f.width || 720;
        const h = f.height || 1280;
        const stageH = Math.max(280, Math.min(720, Math.round(660 * (h / Math.max(1, w)))));
        this.setData({
          localPath: f.tempFilePath,
          thumbPath: f.thumbTempFilePath || '',
          localLabel: `已选视频（${w}×${h} · ${mb} MB）`,
          stageH,
          boxes: [],
          error: '',
          result: null
        }, () => this._measureStage());
      }
    });
  },

  _measureStage() {
    wx.createSelectorQuery()
      .select('#delogoStage')
      .boundingClientRect((rect) => {
        if (rect && rect.width > 0) this._stageRect = rect;
      })
      .exec();
  },

  onStageStart(e) {
    if (!this.data.localPath || !e.touches || !e.touches[0]) return;
    if (this.data.boxes.length >= 5) {
      wx.showToast({ title: '最多同时框选 5 处水印', icon: 'none' });
      return;
    }
    const rect = this._stageRect;
    if (!rect || !rect.width) {
      this._measureStage();
      return;
    }
    const t = e.touches[0];
    const px = Math.max(0, Math.min(100, ((t.clientX - rect.left) / rect.width) * 100));
    const py = Math.max(0, Math.min(100, ((t.clientY - rect.top) / rect.height) * 100));
    this._dragOrigin = { x: px, y: py };
    const boxes = this.data.boxes.concat([{ x: px, y: py, w: 1, h: 1 }]);
    this.setData({ boxes });
  },

  onStageMove(e) {
    if (!this._dragOrigin || !this._stageRect || !e.touches || !e.touches[0]) return;
    const rect = this._stageRect;
    const t = e.touches[0];
    const cx = Math.max(0, Math.min(100, ((t.clientX - rect.left) / rect.width) * 100));
    const cy = Math.max(0, Math.min(100, ((t.clientY - rect.top) / rect.height) * 100));
    const x = Math.min(this._dragOrigin.x, cx);
    const y = Math.min(this._dragOrigin.y, cy);
    const w = Math.max(3, Math.abs(cx - this._dragOrigin.x));
    const h = Math.max(3, Math.abs(cy - this._dragOrigin.y));
    const idx = this.data.boxes.length - 1;
    if (idx >= 0) {
      this.setData({ [`boxes[${idx}]`]: { x: +x.toFixed(1), y: +y.toFixed(1), w: +w.toFixed(1), h: +h.toFixed(1) } });
    }
  },

  onStageEnd() {
    if (!this._dragOrigin) return;
    this._dragOrigin = null;
    const list = this.data.boxes.slice();
    const last = list[list.length - 1];
    if (last && (last.w < 4 || last.h < 3)) {
      list.pop();
      this.setData({ boxes: list });
    }
  },

  addCornerPreset(e) {
    if (!this.data.localPath) {
      wx.showToast({ title: '请先选择本地视频', icon: 'none' });
      return;
    }
    if (this.data.boxes.length >= 5) return;
    const pos = e.currentTarget.dataset.pos;
    const map = {
      tl: { x: 3, y: 4, w: 28, h: 9 },
      tr: { x: 69, y: 4, w: 28, h: 9 },
      bl: { x: 3, y: 86, w: 32, h: 9 },
      br: { x: 65, y: 86, w: 32, h: 9 }
    };
    const b = map[pos];
    if (b) this.setData({ boxes: this.data.boxes.concat([b]) });
  },

  undoBox() {
    const list = this.data.boxes.slice();
    list.pop();
    this.setData({ boxes: list });
  },

  clearBoxes() {
    this.setData({ boxes: [] });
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
    if (!this.data.localPath) {
      wx.showToast({ title: '请先选择需要去水印的本地视频', icon: 'none' });
      return;
    }
    if (!this.data.boxes.length) {
      wx.showToast({ title: '请在画面上拖拽框选水印位置', icon: 'none' });
      return;
    }
    if (adQuota.hasAvailableQuota() || !api.adUnitId || !wx.createRewardedVideoAd) {
      if (api.adUnitId) adQuota.consumeQuota(1);
      this.executeRequest();
      return;
    }
    wx.showModal({
      title: '免费额度已用完',
      content: '观看一段激励视频即可解锁 +5 次免广额度，继续消除视频水印',
      confirmText: '看广告解锁',
      success: (res) => {
        if (res.confirm) {
          adQuota.showRewardedAdWithFallback({
            adUnitId: api.adUnitId,
            tool: 'delogo',
            rewardCredits: 5,
            onTrackFail: (err) => trackFail('ad_watch', 'delogo', err),
            onTrackOk: () => track('ad_watch', { tool: 'delogo', ok: true }),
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
    const normBoxes = this.data.boxes.map((b) => ({
      x: +(b.x / 100).toFixed(4),
      y: +(b.y / 100).toFixed(4),
      w: +(b.w / 100).toFixed(4),
      h: +(b.h / 100).toFixed(4)
    }));
    this.setData({ running: true, elapsed: 0, error: '', result: null });
    this.startTimer();

    wx.uploadFile({
      url: api.toolsDelogoApi,
      filePath: this.data.localPath,
      name: 'file',
      timeout: 180000,
      formData: { params: JSON.stringify({ boxes: normBoxes }) },
      success: (res) => {
        this.stopTimer();
        let payload = {};
        try { payload = JSON.parse(res.data || '{}'); } catch (e) {}
        if (res.statusCode === 200 && payload.code === 200 && payload.data) {
          const d = payload.data;
          d.fullUrl = `${api.toolsFileBase}${d.url}`;
          d.sizeText = d.size ? `${(d.size / (1024 * 1024)).toFixed(2)} MB` : '';
          track('tool_use', { tool: 'delogo', ok: true });
          this.setData({ running: false, result: d });
          wx.showToast({ title: '水印已精准消除', icon: 'success' });
        } else {
          const msg = (payload && (payload.detail || payload.message)) || '去水印失败，请调整框选区域重试';
          trackFail('tool_fail', 'delogo', `HTTP ${res.statusCode}: ${msg}`);
          this.setData({ running: false, error: String(msg) });
        }
      },
      fail: (err) => {
        this.stopTimer();
        trackFail('tool_fail', 'delogo', err);
        this.setData({ running: false, error: '上传或处理超时，请重试' });
      }
    });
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
            track('save_ok', { tool: 'delogo', ok: true });
            wx.showToast({ title: '无水印视频已存相册', icon: 'success' });
          },
          fail: (err) => {
            wx.hideLoading();
            trackFail('save_fail', 'delogo', err);
            wx.showToast({ title: '保存失败，请开启相册权限', icon: 'none' });
          }
        });
      },
      fail: (err) => {
        wx.hideLoading();
        trackFail('save_fail', 'delogo', err);
        wx.showToast({ title: '下载超时', icon: 'none' });
      }
    });
  }
});
