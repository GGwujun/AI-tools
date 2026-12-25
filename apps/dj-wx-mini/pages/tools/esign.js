const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    inkColor: '#111827',
    lineWidth: 5,
    hasStroke: false,
    signPngPath: '',
    docImage: '',
    signX: 68, // 0~95 百分比
    signY: 80, // 0~95 百分比
    signScale: 32, // 15~60 百分比宽度
    exporting: false
  },

  onReady() {
    this._strokes = [];
    this._current = null;
    this.initPad();
  },

  initPad() {
    wx.createSelectorQuery()
      .select('#signPad')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2;
        canvas.width = Math.round(res[0].width * dpr);
        canvas.height = Math.round(res[0].height * dpr);
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        this._pad = canvas;
        this._ctx = ctx;
        this._padW = res[0].width;
        this._padH = res[0].height;
      });
  },

  pickColor(e) {
    this.setData({ inkColor: e.currentTarget.dataset.color || '#111827' });
  },

  pickWidth(e) {
    this.setData({ lineWidth: Number(e.currentTarget.dataset.w) || 5 });
  },

  onPadStart(e) {
    if (!this._ctx || !e.touches || !e.touches[0]) return;
    const t = e.touches[0];
    this._current = {
      color: this.data.inkColor,
      width: this.data.lineWidth,
      pts: [{ x: t.x, y: t.y }]
    };
    this._strokes.push(this._current);
    this._ctx.beginPath();
    this._ctx.strokeStyle = this._current.color;
    this._ctx.lineWidth = this._current.width;
    this._ctx.moveTo(t.x, t.y);
    if (!this.data.hasStroke) this.setData({ hasStroke: true });
  },

  onPadMove(e) {
    if (!this._ctx || !this._current || !e.touches || !e.touches[0]) return;
    const t = e.touches[0];
    this._current.pts.push({ x: t.x, y: t.y });
    this._ctx.lineTo(t.x, t.y);
    this._ctx.stroke();
  },

  onPadEnd() {
    this._current = null;
  },

  redrawPad() {
    if (!this._ctx) return;
    this._ctx.clearRect(0, 0, this._padW, this._padH);
    this._strokes.forEach((st) => {
      if (!st.pts.length) return;
      this._ctx.beginPath();
      this._ctx.strokeStyle = st.color;
      this._ctx.lineWidth = st.width;
      this._ctx.moveTo(st.pts[0].x, st.pts[0].y);
      for (let i = 1; i < st.pts.length; i += 1) {
        this._ctx.lineTo(st.pts[i].x, st.pts[i].y);
      }
      this._ctx.stroke();
    });
  },

  undoStroke() {
    if (!this._strokes.length) return;
    this._strokes.pop();
    this.redrawPad();
    this.setData({ hasStroke: this._strokes.length > 0 });
  },

  clearPad() {
    this._strokes = [];
    this.redrawPad();
    this.setData({ hasStroke: false, signPngPath: '' });
  },

  _exportSignTemp() {
    return new Promise((resolve, reject) => {
      if (!this._pad || !this.data.hasStroke) {
        reject(new Error('请先手写签名'));
        return;
      }
      wx.canvasToTempFilePath({
        canvas: this._pad,
        fileType: 'png',
        success: (r) => resolve(r.tempFilePath),
        fail: reject
      });
    });
  },

  async saveTransparentSign() {
    try {
      const tempPath = await this._exportSignTemp();
      this.setData({ signPngPath: tempPath });
      wx.saveImageToPhotosAlbum({
        filePath: tempPath,
        success: () => {
          track('tool_use', { tool: 'esign_png', ok: true });
          track('save_ok', { tool: 'esign_png', ok: true });
          wx.showToast({ title: '透明底签名已存相册', icon: 'success' });
        },
        fail: (err) => {
          trackFail('save_fail', 'esign_png', err);
          wx.showToast({ title: '保存失败，请开启相册权限', icon: 'none' });
        }
      });
    } catch (e) {
      wx.showToast({ title: e.message || '请先手写签名', icon: 'none' });
    }
  },

  async chooseContractImage() {
    try {
      const signPath = await this._exportSignTemp();
      this.setData({ signPngPath: signPath });
    } catch (e) {
      wx.showToast({ title: '请先在上方写好签名', icon: 'none' });
      return;
    }
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        this.setData({ docImage: f.tempFilePath });
      }
    });
  },

  onSliderChange(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: Number(e.detail.value) });
  },

  exportSignedContract() {
    const { docImage, signPngPath, signX, signY, signScale, exporting } = this.data;
    if (!docImage || !signPngPath || exporting) return;
    this.setData({ exporting: true });
    wx.showLoading({ title: '合成签字合同...' });
    wx.getImageInfo({
      src: docImage,
      success: (info) => {
        const w = Math.min(info.width || 1080, 1600);
        const h = Math.round((info.height || 1440) * (w / Math.max(1, info.width || w)));
        const canvas = wx.createOffscreenCanvas({ type: '2d', width: w, height: h });
        const ctx = canvas.getContext('2d');
        const bgImg = canvas.createImage();
        bgImg.onload = () => {
          ctx.drawImage(bgImg, 0, 0, w, h);
          const sImg = canvas.createImage();
          sImg.onload = () => {
            const sw = w * (signScale / 100);
            const sh = sw * (sImg.height / Math.max(1, sImg.width));
            const sx = Math.max(0, Math.min(w - sw, (w * signX / 100) - sw / 2));
            const sy = Math.max(0, Math.min(h - sh, (h * signY / 100) - sh / 2));
            ctx.drawImage(sImg, sx, sy, sw, sh);
            wx.canvasToTempFilePath({
              canvas,
              fileType: 'jpg',
              quality: 0.94,
              success: (out) => {
                wx.saveImageToPhotosAlbum({
                  filePath: out.tempFilePath,
                  success: () => {
                    wx.hideLoading();
                    this.setData({ exporting: false });
                    track('tool_use', { tool: 'esign_contract', ok: true });
                    track('save_ok', { tool: 'esign_contract', ok: true });
                    wx.showToast({ title: '已签字合同已存相册', icon: 'success' });
                  },
                  fail: (err) => {
                    wx.hideLoading();
                    this.setData({ exporting: false });
                    trackFail('save_fail', 'esign_contract', err);
                    wx.showToast({ title: '保存失败，请开启相册权限', icon: 'none' });
                  }
                });
              },
              fail: () => {
                wx.hideLoading();
                this.setData({ exporting: false });
                wx.showToast({ title: '导出失败', icon: 'none' });
              }
            });
          };
          sImg.src = signPngPath;
        };
        bgImg.src = docImage;
      },
      fail: () => {
        wx.hideLoading();
        this.setData({ exporting: false });
        wx.showToast({ title: '合同图片读取失败', icon: 'none' });
      }
    });
  }
});
