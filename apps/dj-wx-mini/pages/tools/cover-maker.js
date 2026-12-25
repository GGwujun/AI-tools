const { track, trackFail } = require('../../utils/track');

Page({
  data: {
    bgPath: '',
    ratio: '3:4',       // '3:4' | '9:16'
    tpl: 'yellow_hit',  // 'yellow_hit' | 'stroke_bold' | 'magazine' | 'compare_tag'
    badgeText: '干货必看',
    mainTitle: '这 3 个效率神器\n用完再也回不去',
    subTitle: '纯免费 · 建议收藏备用',
    showSafeGuide: true,
    exporting: false
  },

  chooseBg() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        this.setData({ bgPath: f.tempFilePath }, () => this.renderPreview());
      }
    });
  },

  pickRatio(e) {
    this.setData({ ratio: e.currentTarget.dataset.val || '3:4' }, () => this.renderPreview());
  },

  pickTpl(e) {
    this.setData({ tpl: e.currentTarget.dataset.val || 'yellow_hit' }, () => this.renderPreview());
  },

  onFieldInput(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: e.detail.value || '' }, () => this.renderPreview());
  },

  toggleSafeGuide(e) {
    this.setData({ showSafeGuide: Boolean(e.detail.value) }, () => this.renderPreview());
  },

  onReady() {
    this.renderPreview();
  },

  _drawCover(canvas, ctx, w, h, withGuide, cb) {
    const drawContent = () => {
      const { tpl, badgeText, mainTitle, subTitle } = this.data;
      // 底部渐变暗角保证文字清晰
      const grad = ctx.createLinearGradient(0, h * 0.42, 0, h);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, tpl === 'magazine' ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.72)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      const lines = String(mainTitle || '').split('\n').filter(Boolean).slice(0, 3);
      const cx = w / 2;

      // 顶部角标
      if (badgeText.trim()) {
        ctx.font = `700 ${Math.round(w * 0.042)}px sans-serif`;
        const bw = ctx.measureText(badgeText.trim()).width + w * 0.08;
        const bh = w * 0.085;
        const bx = tpl === 'magazine' ? w * 0.08 : (cx - bw / 2);
        const by = h * 0.16;
        ctx.fillStyle = tpl === 'compare_tag' ? '#EF4444' : (tpl === 'yellow_hit' ? '#FACC15' : '#2563EB');
        ctx.fillRect(bx, by, bw, bh);
        ctx.fillStyle = tpl === 'yellow_hit' ? '#111827' : '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText.trim(), bx + bw / 2, by + bh / 2);
      }

      // 主标题
      const fSize = Math.round(w * (tpl === 'magazine' ? 0.082 : 0.095));
      const lineH = fSize * 1.28;
      let startY = h * 0.62 - ((lines.length - 1) * lineH) / 2;
      ctx.font = `900 ${fSize}px sans-serif`;
      ctx.textBaseline = 'middle';

      lines.forEach((ln, idx) => {
        const y = startY + idx * lineH;
        if (tpl === 'yellow_hit') {
          ctx.textAlign = 'center';
          const tw = ctx.measureText(ln).width + w * 0.08;
          ctx.fillStyle = idx % 2 === 0 ? '#FACC15' : '#FFFFFF';
          ctx.fillRect(cx - tw / 2, y - fSize * 0.62, tw, fSize * 1.24);
          ctx.fillStyle = '#111827';
          ctx.fillText(ln, cx, y);
        } else if (tpl === 'stroke_bold') {
          ctx.textAlign = 'center';
          ctx.lineWidth = Math.max(8, Math.round(fSize * 0.16));
          ctx.strokeStyle = '#111827';
          ctx.strokeText(ln, cx, y);
          ctx.fillStyle = idx === 0 ? '#FDE047' : '#FFFFFF';
          ctx.fillText(ln, cx, y);
        } else if (tpl === 'magazine') {
          ctx.textAlign = 'left';
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(ln, w * 0.08, y);
        } else {
          // compare_tag
          ctx.textAlign = 'center';
          const tw = ctx.measureText(ln).width + w * 0.09;
          ctx.fillStyle = idx === 0 ? '#EF4444' : '#2563EB';
          ctx.fillRect(cx - tw / 2, y - fSize * 0.6, tw, fSize * 1.2);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(ln, cx, y);
        }
      });

      // 副标题
      if (subTitle.trim()) {
        const sf = Math.round(w * 0.044);
        ctx.font = `600 ${sf}px sans-serif`;
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.textAlign = tpl === 'magazine' ? 'left' : 'center';
        ctx.fillText(subTitle.trim(), tpl === 'magazine' ? w * 0.08 : cx, startY + lines.length * lineH + sf * 0.8);
      }

      // 安全区参考线（仅预览显示，导出隐藏）
      if (withGuide) {
        ctx.save();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 6]);
        ctx.strokeRect(w * 0.06, h * 0.12, w * 0.88, h * 0.66);
        ctx.restore();
      }
      if (cb) cb();
    };

    if (this.data.bgPath) {
      const img = canvas.createImage();
      img.onload = () => {
        const scale = Math.max(w / img.width, h / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        drawContent();
      };
      img.onerror = drawContent;
      img.src = this.data.bgPath;
    } else {
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, '#1E293B');
      bg.addColorStop(1, '#0F172A');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
      drawContent();
    }
  },

  renderPreview() {
    wx.createSelectorQuery()
      .select('#coverCanvas')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const w = 540;
        const h = this.data.ratio === '9:16' ? 960 : 720;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        this._drawCover(canvas, ctx, w, h, this.data.showSafeGuide);
      });
  },

  exportCover() {
    if (this.data.exporting) return;
    this.setData({ exporting: true });
    wx.showLoading({ title: '生成高清封面...' });
    const w = 1080;
    const h = this.data.ratio === '9:16' ? 1920 : 1440;
    const canvas = wx.createOffscreenCanvas({ type: '2d', width: w, height: h });
    const ctx = canvas.getContext('2d');
    this._drawCover(canvas, ctx, w, h, false, () => {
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
              track('tool_use', { tool: 'cover_maker', ok: true });
              track('save_ok', { tool: 'cover_maker', ok: true });
              wx.showToast({ title: '高清封面已存相册', icon: 'success' });
            },
            fail: (err) => {
              wx.hideLoading();
              this.setData({ exporting: false });
              trackFail('save_fail', 'cover_maker', err);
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
    });
  }
});
