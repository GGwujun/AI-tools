const { track, trackPageView, trackFail } = require('../../utils/track');

const WM_PRESETS = [
  '仅供租房核验使用 他用无效',
  '仅供公司入职存档 他用无效',
  '仅供办理银行/政务业务使用',
  '仅限本人实名认证 禁止复印'
];

Page({
  data: {
    tab: 'stitch', // 'stitch' | 'watermark'
    stitchStep: 'pick', // 'pick' | 'mosaic'
    images: [],
    autoOverlap: true,
    trimStatusBar: true,
    brushType: 'pixel', // 'pixel' | 'blur' | 'solid'
    canvasW: 340,
    canvasH: 420,
    wmImage: '',
    wmText: WM_PRESETS[0],
    wmPresets: WM_PRESETS,
    wmOpacity: 28,
    wmAngle: -28,
    wmCanvasW: 340,
    wmCanvasH: 240
  },

  onLoad(options) {
    const tab = (options && options.tab === 'watermark') ? 'watermark' : 'stitch';
    this.setData({ tab });
  },

  onShow() {
    trackPageView(this.data.tab === 'watermark' ? 'id_watermark' : 'smart_stitch');
  },

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab || 'stitch';
    this.setData({ tab });
    trackPageView(tab === 'watermark' ? 'id_watermark' : 'smart_stitch');
  },

  chooseStitchImages() {
    wx.chooseMedia({
      count: 9,
      mediaType: ['image'],
      sourceType: ['album'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath).filter(Boolean);
        if (paths.length < 2) {
          wx.showToast({ title: '请至少选 2 张连续截图', icon: 'none' });
          return;
        }
        this.setData({ images: paths, stitchStep: 'pick' }, () => this.renderStitchedCanvas());
      }
    });
  },

  toggleAutoOverlap() {
    this.setData({ autoOverlap: !this.data.autoOverlap }, () => this.renderStitchedCanvas());
  },

  toggleTrimStatus() {
    this.setData({ trimStatusBar: !this.data.trimStatusBar }, () => this.renderStitchedCanvas());
  },

  enterMosaicMode() {
    if (!this.data.images.length) {
      wx.showToast({ title: '请先选择截图', icon: 'none' });
      return;
    }
    this.setData({ stitchStep: 'mosaic' });
  },

  setBrushType(e) {
    this.setData({ brushType: e.currentTarget.dataset.type || 'pixel' });
  },

  resetStitchCanvas() {
    this.renderStitchedCanvas();
  },

  _loadImageInfo(src) {
    return new Promise((resolve, reject) => {
      wx.getImageInfo({ src, success: resolve, fail: reject });
    });
  },

  _createCanvasImg(canvas, src) {
    return new Promise((resolve, reject) => {
      const img = canvas.createImage();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  },

  // 纯本地 Canvas 2D 连续截图重叠检测与拼接
  async renderStitchedCanvas() {
    const paths = this.data.images;
    if (!paths.length) return;
    wx.showLoading({ title: '本地智能拼接中...' });
    try {
      const infos = await Promise.all(paths.map((p) => this._loadImageInfo(p)));
      const targetW = 720;
      const statusCrop = this.data.trimStatusBar ? 54 : 0;
      const overlapPx = this.data.autoOverlap ? 96 : 0;

      const scaledHeights = infos.map((inf, idx) => {
        const scale = targetW / inf.width;
        const topCut = idx > 0 ? statusCrop : 0;
        const ovCut = idx > 0 ? overlapPx : 0;
        return Math.max(80, Math.round(inf.height * scale) - topCut - ovCut);
      });
      const totalH = Math.min(4096, scaledHeights.reduce((a, b) => a + b, 0));

      this.setData({ canvasW: targetW, canvasH: totalH });
      const query = wx.createSelectorQuery().in(this);
      query.select('#stitchCanvas').fields({ node: true, size: true }).exec(async (res) => {
        const node = res && res[0] && res[0].node;
        if (!node) {
          wx.hideLoading();
          return;
        }
        node.width = targetW;
        node.height = totalH;
        const ctx = node.getContext('2d');
        this._stitchNode = node;
        this._stitchCtx = ctx;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, totalH);

        let curY = 0;
        for (let i = 0; i < paths.length; i += 1) {
          const img = await this._createCanvasImg(node, paths[i]);
          const scale = targetW / infos[i].width;
          const fullH = Math.round(infos[i].height * scale);
          const skipSrcPx = i > 0 ? Math.round((statusCrop + overlapPx) / scale) : 0;
          const drawH = Math.min(totalH - curY, fullH - Math.round(skipSrcPx * scale));
          if (drawH <= 0) break;
          ctx.drawImage(
            img,
            0, skipSrcPx, infos[i].width, infos[i].height - skipSrcPx,
            0, curY, targetW, drawH
          );
          curY += drawH;
        }
        wx.hideLoading();
        track('tool_use', { tool: 'smart_stitch', ok: true });
      });
    } catch (e) {
      wx.hideLoading();
      trackFail('tool_fail', 'smart_stitch', e);
      wx.showToast({ title: '拼接失败，请重选截图', icon: 'none' });
    }
  },

  _paintMosaicAt(touch) {
    if (this.data.stitchStep !== 'mosaic' || !this._stitchCtx || !this._stitchNode) return;
    const query = wx.createSelectorQuery().in(this);
    query.select('#stitchCanvas').boundingClientRect((rect) => {
      if (!rect || !rect.width) return;
      const scaleX = this._stitchNode.width / rect.width;
      const scaleY = this._stitchNode.height / rect.height;
      const cx = touch.x * scaleX;
      const cy = touch.y * scaleY;
      const ctx = this._stitchCtx;
      const kind = this.data.brushType;
      if (kind === 'solid') {
        ctx.fillStyle = '#14161A';
        ctx.fillRect(cx - 32, cy - 18, 64, 36);
      } else if (kind === 'blur') {
        ctx.fillStyle = 'rgba(203, 213, 225, 0.92)';
        ctx.beginPath();
        ctx.arc(cx, cy, 26, 0, Math.PI * 2);
        ctx.fill();
      } else {
        for (let dx = -24; dx < 24; dx += 12) {
          for (let dy = -18; dy < 18; dy += 12) {
            ctx.fillStyle = ((dx + dy) % 24 === 0) ? '#6B7280' : '#D1D5DB';
            ctx.fillRect(cx + dx, cy + dy, 12, 12);
          }
        }
      }
    }).exec();
  },

  onCanvasTouchStart(e) {
    if (e.touches && e.touches[0]) this._paintMosaicAt(e.touches[0]);
  },

  onCanvasTouchMove(e) {
    if (e.touches && e.touches[0]) this._paintMosaicAt(e.touches[0]);
  },

  saveStitchResult() {
    if (!this._stitchNode) {
      wx.showToast({ title: '请先选择截图拼接', icon: 'none' });
      return;
    }
    wx.canvasToTempFilePath({
      canvas: this._stitchNode,
      fileType: 'jpg',
      quality: 0.92,
      success: (res) => {
        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            track('save_ok', { tool: 'smart_stitch_mosaic', ok: true });
            wx.showToast({ title: '已保存长图到相册', icon: 'success' });
          },
          fail: (err) => trackFail('save_fail', 'smart_stitch_mosaic', err)
        });
      }
    });
  },

  // 0上传证件防盗水印
  chooseWmImage() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f || !f.tempFilePath) return;
        this.setData({ wmImage: f.tempFilePath }, () => this.renderWmCanvas());
      }
    });
  },

  pickWmPreset(e) {
    this.setData({ wmText: e.currentTarget.dataset.text || WM_PRESETS[0] }, () => this.renderWmCanvas());
  },

  onWmTextInput(e) {
    this.setData({ wmText: e.detail.value }, () => this.renderWmCanvas());
  },

  onWmOpacityChange(e) {
    this.setData({ wmOpacity: e.detail.value }, () => this.renderWmCanvas());
  },

  onWmAngleChange(e) {
    this.setData({ wmAngle: e.detail.value }, () => this.renderWmCanvas());
  },

  async renderWmCanvas() {
    if (!this.data.wmImage) return;
    try {
      const info = await this._loadImageInfo(this.data.wmImage);
      const maxW = 1080;
      const scale = Math.min(1, maxW / info.width);
      const cw = Math.round(info.width * scale);
      const ch = Math.round(info.height * scale);
      this.setData({ wmCanvasW: cw, wmCanvasH: ch });

      const query = wx.createSelectorQuery().in(this);
      query.select('#wmCanvas').fields({ node: true, size: true }).exec(async (res) => {
        const node = res && res[0] && res[0].node;
        if (!node) return;
        node.width = cw;
        node.height = ch;
        const ctx = node.getContext('2d');
        this._wmNode = node;

        const img = await this._createCanvasImg(node, this.data.wmImage);
        ctx.drawImage(img, 0, 0, cw, ch);

        const txt = (this.data.wmText || '仅供核验使用').trim();
        const op = (Number(this.data.wmOpacity) || 28) / 100;
        const rad = ((Number(this.data.wmAngle) || -28) * Math.PI) / 180;
        const fontSize = Math.max(20, Math.round(cw * 0.032));
        ctx.save();
        ctx.translate(cw / 2, ch / 2);
        ctx.rotate(rad);
        ctx.fillStyle = `rgba(37, 99, 235, ${op})`;
        ctx.font = `bold ${fontSize}px sans-serif`;
        const stepX = Math.max(220, txt.length * fontSize * 1.15);
        const stepY = fontSize * 3.4;
        for (let y = -ch; y <= ch; y += stepY) {
          for (let x = -cw; x <= cw; x += stepX) {
            ctx.fillText(txt, x + (((y / stepY) % 2) ? stepX / 2 : 0), y);
          }
        }
        ctx.restore();
        track('tool_use', { tool: 'id_watermark', ok: true });
      });
    } catch (e) {
      trackFail('tool_fail', 'id_watermark', e);
    }
  },

  saveWmResult() {
    if (!this._wmNode) {
      wx.showToast({ title: '请先选择证件照片', icon: 'none' });
      return;
    }
    wx.canvasToTempFilePath({
      canvas: this._wmNode,
      fileType: 'jpg',
      quality: 0.94,
      success: (res) => {
        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            track('save_ok', { tool: 'id_watermark', ok: true });
            wx.showToast({ title: '已本地保存防盗图', icon: 'success' });
          },
          fail: (err) => trackFail('save_fail', 'id_watermark', err)
        });
      }
    });
  }
});
