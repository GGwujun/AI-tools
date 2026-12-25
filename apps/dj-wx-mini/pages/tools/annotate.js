const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    imagePath: '',
    mode: 'step', // 'step' | 'box' | 'loupe'
    color: '#EF4444',
    canvasW: 340,
    canvasH: 420,
    markCount: 0,
    exporting: false
  },

  onLoad() {
    this._marks = [];
    this._stepSeq = 0;
    this._dragStart = null;
  },

  pickMode(e) {
    this.setData({ mode: e.currentTarget.dataset.mode || 'step' });
  },

  pickColor(e) {
    this.setData({ color: e.currentTarget.dataset.color || '#EF4444' });
  },

  chooseImage() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        wx.getImageInfo({
          src: f.tempFilePath,
          success: (info) => {
            const cw = 340;
            const ch = Math.max(220, Math.min(600, Math.round(cw * (info.height / Math.max(1, info.width)))));
            this._marks = [];
            this._stepSeq = 0;
            this.setData({ imagePath: f.tempFilePath, canvasW: cw, canvasH: ch, markCount: 0 }, () => {
              this.initCanvas(f.tempFilePath);
            });
          }
        });
      }
    });
  },

  initCanvas(imgPath) {
    wx.createSelectorQuery()
      .select('#annCanvas')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const dpr = 2;
        canvas.width = Math.round(res[0].width * dpr);
        canvas.height = Math.round(res[0].height * dpr);
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        this._canvas = canvas;
        this._ctx = ctx;
        this._dispW = res[0].width;
        this._dispH = res[0].height;
        const img = canvas.createImage();
        img.onload = () => {
          this._img = img;
          this.redraw();
        };
        img.src = imgPath;
      });
  },

  onTouchStart(e) {
    if (!this._img || !e.touches || !e.touches[0]) return;
    const t = e.touches[0];
    const mode = this.data.mode;
    if (mode === 'step') {
      this._stepSeq += 1;
      this._marks.push({ type: 'step', x: t.x, y: t.y, num: this._stepSeq, color: this.data.color });
      this.setData({ markCount: this._marks.length });
      this.redraw();
    } else if (mode === 'loupe') {
      this._marks.push({ type: 'loupe', x: t.x, y: t.y, r: 44, color: this.data.color });
      this.setData({ markCount: this._marks.length });
      this.redraw();
    } else if (mode === 'box') {
      this._dragStart = { x: t.x, y: t.y };
      this._marks.push({ type: 'box', x: t.x, y: t.y, w: 0, h: 0, color: this.data.color });
    }
  },

  onTouchMove(e) {
    if (this.data.mode !== 'box' || !this._dragStart || !e.touches || !e.touches[0]) return;
    const t = e.touches[0];
    const last = this._marks[this._marks.length - 1];
    if (last && last.type === 'box') {
      last.w = t.x - this._dragStart.x;
      last.h = t.y - this._dragStart.y;
      this.redraw();
    }
  },

  onTouchEnd() {
    if (this.data.mode === 'box' && this._dragStart) {
      this._dragStart = null;
      const last = this._marks[this._marks.length - 1];
      if (last && (Math.abs(last.w) < 8 || Math.abs(last.h) < 8)) {
        this._marks.pop();
      }
      this.setData({ markCount: this._marks.length });
      this.redraw();
    }
  },

  redraw() {
    if (!this._ctx || !this._img) return;
    const ctx = this._ctx;
    const w = this._dispW;
    const h = this._dispH;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this._img, 0, 0, w, h);

    this._marks.forEach((m) => {
      if (m.type === 'box') {
        ctx.save();
        ctx.strokeStyle = m.color;
        ctx.lineWidth = 3;
        ctx.strokeRect(m.x, m.y, m.w, m.h);
        ctx.restore();
      } else if (m.type === 'loupe') {
        const r = m.r || 44;
        const scale = 2.0;
        ctx.save();
        ctx.beginPath();
        ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
        ctx.clip();
        // 从原图对应坐标 2x 放大绘制
        const sx = (m.x / w) * this._img.width;
        const sy = (m.y / h) * this._img.height;
        const sw = (r * 2 / scale) * (this._img.width / w);
        const sh = (r * 2 / scale) * (this._img.height / h);
        ctx.drawImage(this._img, sx - sw / 2, sy - sh / 2, sw, sh, m.x - r, m.y - r, r * 2, r * 2);
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = m.color;
        ctx.stroke();
        ctx.restore();
      } else if (m.type === 'step') {
        ctx.save();
        ctx.beginPath();
        ctx.arc(m.x, m.y, 14, 0, Math.PI * 2);
        ctx.fillStyle = m.color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(m.num), m.x, m.y + 1);
        ctx.restore();
      }
    });
  },

  undoMark() {
    if (!this._marks.length) return;
    const popped = this._marks.pop();
    if (popped && popped.type === 'step') {
      this._stepSeq = Math.max(0, this._stepSeq - 1);
    }
    this.setData({ markCount: this._marks.length });
    this.redraw();
  },

  clearMarks() {
    this._marks = [];
    this._stepSeq = 0;
    this.setData({ markCount: 0 });
    this.redraw();
  },

  exportImage() {
    if (!this._canvas || this.data.exporting) return;
    this.setData({ exporting: true });
    wx.showLoading({ title: '导出标注图...' });
    wx.canvasToTempFilePath({
      canvas: this._canvas,
      fileType: 'jpg',
      quality: 0.94,
      success: (out) => {
        wx.saveImageToPhotosAlbum({
          filePath: out.tempFilePath,
          success: () => {
            wx.hideLoading();
            this.setData({ exporting: false });
            track('tool_use', { tool: 'annotate', ok: true });
            track('save_ok', { tool: 'annotate', ok: true });
            wx.showToast({ title: '标注图已存相册', icon: 'success' });
          },
          fail: (err) => {
            wx.hideLoading();
            this.setData({ exporting: false });
            trackFail('save_fail', 'annotate', err);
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
  }
});
