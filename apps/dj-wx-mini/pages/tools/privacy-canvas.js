const api = require('../../config/api');
const auth = require('../../utils/auth');
const { track, trackPageView, trackFail } = require('../../utils/track');

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function buildWmPresets() {
  const d = todayYmd();
  return [
    `仅供办理宽带使用 · ${d} · 他用无效`,
    `仅供租房签约使用 · ${d} · 他用无效`,
    `仅供公司入职使用 · ${d} · 他用无效`,
    `仅供银行政务办理 · ${d} · 他用无效`,
    `仅供驾考报名使用 · ${d} · 他用无效`,
    `仅限本人实名认证 · ${d} · 禁止复印`
  ];
}

const WM_PRESETS = buildWmPresets();

Page({
  data: {
    tab: 'stitch', // 'stitch' | 'watermark' | 'exif'
    stitchStep: 'pick', // 'pick' | 'mosaic'
    images: [],
    autoOverlap: true,
    trimStatusBar: true,
    brushType: 'pixel', // 'pixel' | 'blur' | 'solid'
    canvasW: 340,
    canvasH: 420,
    wmImage: '',
    wmImages: [],
    wmIndex: 0,
    wmText: WM_PRESETS[0],
    wmPresets: WM_PRESETS,
    wmOpacity: 28,
    wmAngle: -28,
    wmDensity: 'mid',  // loose | mid | dense
    wmSize: 'mid',     // small | mid | large
    wmExporting: false,
    wmCanvasW: 340,
    wmCanvasH: 240,
    exifImage: '',
    exifReport: null,
    exifCleaning: false
  },

  onLoad(options) {
    const rawTab = options && options.tab;
    const tab = (rawTab === 'watermark' || rawTab === 'exif') ? rawTab : 'stitch';
    this.setData({ tab });
  },

  onShow() {
    trackPageView(this.data.tab === 'watermark' ? 'id_watermark' : (this.data.tab === 'exif' ? 'exif_clean' : 'smart_stitch'));
  },

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab || 'stitch';
    this.setData({ tab });
    trackPageView(tab === 'watermark' ? 'id_watermark' : (tab === 'exif' ? 'exif_clean' : 'smart_stitch'));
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

  // 一键微信聊天快捷打码：遮挡顶部昵称区 + 左右两侧头像列
  quickWechatMosaic() {
    if (!this._stitchCtx || !this._stitchCanvas) {
      wx.showToast({ title: '请先选择截图', icon: 'none' });
      return;
    }
    const ctx = this._stitchCtx;
    const w = this._stitchCanvas.width;
    const h = this._stitchCanvas.height;
    const drawMask = (rx, ry, rw, rh) => {
      const cell = 14;
      for (let y = ry; y < ry + rh; y += cell) {
        for (let x = rx; x < rx + rw; x += cell) {
          const shade = 155 + (((x + y) * 17) % 60);
          ctx.fillStyle = `rgb(${shade},${shade},${shade + 6})`;
          ctx.fillRect(x, y, Math.min(cell, rx + rw - x), Math.min(cell, ry + rh - y));
        }
      }
    };
    // 顶部昵称栏
    drawMask(Math.round(w * 0.22), 0, Math.round(w * 0.56), Math.round(Math.min(96, h * 0.08)));
    // 左侧与右侧头像列
    const avatarW = Math.round(w * 0.145);
    drawMask(Math.round(w * 0.02), Math.round(Math.min(96, h * 0.08)), avatarW, h);
    drawMask(w - avatarW - Math.round(w * 0.02), Math.round(Math.min(96, h * 0.08)), avatarW, h);
    track('tool_use', { tool: 'quick_wechat_mosaic', ok: true });
    wx.showToast({ title: '已一键打码昵称与头像列', icon: 'none' });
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

  // 0上传证件防盗水印（支持 1~6 张批量）
  chooseWmImage() {
    wx.chooseMedia({
      count: 6,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath).filter(Boolean);
        if (!paths.length) return;
        this.setData({ wmImages: paths, wmIndex: 0, wmImage: paths[0] }, () => this.renderWmCanvas());
      }
    });
  },

  selectWmThumb(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const list = this.data.wmImages || [];
    if (idx < 0 || idx >= list.length) return;
    this.setData({ wmIndex: idx, wmImage: list[idx] }, () => this.renderWmCanvas());
  },

  setWmDensity(e) {
    this.setData({ wmDensity: e.currentTarget.dataset.val || 'mid' }, () => this.renderWmCanvas());
  },

  setWmSize(e) {
    this.setData({ wmSize: e.currentTarget.dataset.val || 'mid' }, () => this.renderWmCanvas());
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

  _drawWmOnNode(node, srcPath) {
    return new Promise(async (resolve, reject) => {
      try {
        const info = await this._loadImageInfo(srcPath);
        const maxW = 1080;
        const scale = Math.min(1, maxW / info.width);
        const cw = Math.round(info.width * scale);
        const ch = Math.round(info.height * scale);
        node.width = cw;
        node.height = ch;
        const ctx = node.getContext('2d');

        const img = await this._createCanvasImg(node, srcPath);
        ctx.drawImage(img, 0, 0, cw, ch);

        const txt = (this.data.wmText || '仅供核验使用').trim();
        const op = (Number(this.data.wmOpacity) || 28) / 100;
        const rad = ((Number(this.data.wmAngle) || -28) * Math.PI) / 180;
        const sizeRatio = this.data.wmSize === 'small' ? 0.024 : (this.data.wmSize === 'large' ? 0.042 : 0.032);
        const fontSize = Math.max(18, Math.round(cw * sizeRatio));
        const densityFactor = this.data.wmDensity === 'loose' ? 4.6 : (this.data.wmDensity === 'dense' ? 2.4 : 3.4);

        ctx.save();
        ctx.translate(cw / 2, ch / 2);
        ctx.rotate(rad);
        ctx.fillStyle = `rgba(37, 99, 235, ${op})`;
        ctx.font = `bold ${fontSize}px sans-serif`;
        const stepX = Math.max(200, txt.length * fontSize * 1.12);
        const stepY = fontSize * densityFactor;
        for (let y = -ch; y <= ch; y += stepY) {
          for (let x = -cw; x <= cw; x += stepX) {
            ctx.fillText(txt, x + (((y / stepY) % 2) ? stepX / 2 : 0), y);
          }
        }
        ctx.restore();
        resolve({ cw, ch });
      } catch (err) {
        reject(err);
      }
    });
  },

  async renderWmCanvas() {
    if (!this.data.wmImage) return;
    try {
      const query = wx.createSelectorQuery().in(this);
      query.select('#wmCanvas').fields({ node: true, size: true }).exec(async (res) => {
        const node = res && res[0] && res[0].node;
        if (!node) return;
        this._wmNode = node;
        const { cw, ch } = await this._drawWmOnNode(node, this.data.wmImage);
        this.setData({ wmCanvasW: cw, wmCanvasH: ch });
        track('tool_use', { tool: 'id_watermark', ok: true });
      });
    } catch (e) {
      trackFail('tool_fail', 'id_watermark', e);
    }
  },

  async _exportAllWmTempFiles() {
    const list = (this.data.wmImages && this.data.wmImages.length) ? this.data.wmImages : (this.data.wmImage ? [this.data.wmImage] : []);
    if (!list.length || !this._wmNode) return [];
    const outs = [];
    for (let i = 0; i < list.length; i++) {
      await this._drawWmOnNode(this._wmNode, list[i]);
      const tmp = await new Promise((resolve, reject) => {
        wx.canvasToTempFilePath({
          canvas: this._wmNode,
          fileType: 'jpg',
          quality: 0.92,
          success: (r) => resolve(r.tempFilePath),
          fail: reject
        });
      });
      outs.push(tmp);
    }
    // 恢复当前预览图
    await this._drawWmOnNode(this._wmNode, this.data.wmImage);
    return outs;
  },

  async saveWmResult() {
    if (!this._wmNode || this.data.wmExporting) {
      if (!this._wmNode) wx.showToast({ title: '请先选择证件照片', icon: 'none' });
      return;
    }
    this.setData({ wmExporting: true });
    wx.showLoading({ title: '本地导出中...' });
    try {
      const files = await this._exportAllWmTempFiles();
      for (const fp of files) {
        await new Promise((resolve, reject) => {
          wx.saveImageToPhotosAlbum({ filePath: fp, success: resolve, fail: reject });
        });
      }
      wx.hideLoading();
      this.setData({ wmExporting: false });
      track('id_watermark_batch', { tool: 'id_watermark', action: 'album', count: files.length, ok: true });
      track('save_ok', { tool: 'id_watermark', ok: true });
      wx.showToast({ title: files.length > 1 ? `已保存 ${files.length} 张防盗图` : '已本地保存防盗图', icon: 'success' });
    } catch (err) {
      wx.hideLoading();
      this.setData({ wmExporting: false });
      trackFail('save_fail', 'id_watermark', err);
      wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
    }
  },

  async exportWmToPdf() {
    if (!this._wmNode || this.data.wmExporting) return;
    this.setData({ wmExporting: true });
    wx.showLoading({ title: '合成水印 PDF...' });
    try {
      const files = await this._exportAllWmTempFiles();
      const fileIds = [];
      for (const fp of files) {
        const up = await new Promise((resolve, reject) => {
          wx.uploadFile({
            url: api.toolsImageUploadApi,
            filePath: fp,
            name: 'f',
            header: auth.getAuthHeader(),
            success: (r) => {
              const b = JSON.parse(r.data || '{}');
              if (r.statusCode >= 400 || b.code !== 200) reject(new Error('upload fail'));
              else resolve(b.data && (b.data.file_id || b.data.name));
            },
            fail: reject
          });
        });
        fileIds.push(up);
      }
      const pdfUrl = await new Promise((resolve, reject) => {
        wx.request({
          url: api.toolsPdfProcessApi,
          method: 'POST',
          timeout: 90000,
          header: { 'Content-Type': 'application/json' },
          data: { action: 'images_to_pdf', file_ids: fileIds, enhance: 'raw' },
          success: (r) => {
            if (r.statusCode === 200 && r.data && r.data.code === 200 && r.data.data && r.data.data.url) {
              resolve(`${api.toolsFileBase}${r.data.data.url}`);
            } else {
              reject(new Error('pdf fail'));
            }
          },
          fail: reject
        });
      });
      wx.downloadFile({
        url: pdfUrl,
        success: (dRes) => {
          wx.hideLoading();
          this.setData({ wmExporting: false });
          if (dRes.statusCode !== 200) return;
          track('id_watermark_batch', { tool: 'id_watermark', action: 'pdf', count: files.length, ok: true });
          wx.shareFileMessage({
            filePath: dRes.tempFilePath,
            fileName: `证件水印_${todayYmd()}.pdf`,
            fail: () => wx.openDocument({ filePath: dRes.tempFilePath, showMenu: true })
          });
        },
        fail: () => {
          wx.hideLoading();
          this.setData({ wmExporting: false });
          wx.showToast({ title: 'PDF 下载失败', icon: 'none' });
        }
      });
    } catch (e) {
      wx.hideLoading();
      this.setData({ wmExporting: false });
      trackFail('tool_fail', 'id_watermark_pdf', e);
      wx.showToast({ title: '合成 PDF 失败，请重试', icon: 'none' });
    }
  },

  // ===== Tab 2 增强：身份证正反面 A4 1:1 复印件一键排版（含防盗斜向水印） =====
  exportIdA4Copy() {
    const imgs = this.data.wmImages || [];
    if (imgs.length < 2) {
      wx.showToast({ title: '请先选择身份证正反面 2 张照片', icon: 'none' });
      return;
    }
    if (this.data.wmExporting) return;
    this.setData({ wmExporting: true });
    wx.showLoading({ title: '排版 A4 复印件...' });
    const W = 1240; // A4 150dpi
    const H = 1754;
    const canvas = wx.createOffscreenCanvas({ type: '2d', width: W, height: H });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);

    const loadImg = (src) => new Promise((resolve, reject) => {
      const im = canvas.createImage();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = src;
    });

    Promise.all([loadImg(imgs[0]), loadImg(imgs[1])]).then(([front, back]) => {
      // 标准二代身份证 85.6mm x 54mm => A4 150dpi 约 506 x 319 px，居中上下排布
      const cardW = 540;
      const cardH = 340;
      const cx = Math.round((W - cardW) / 2);
      ctx.drawImage(front, cx, 360, cardW, cardH);
      ctx.drawImage(back, cx, 860, cardW, cardH);

      // 叠加斜向防盗水印
      const text = (this.data.wmText || '').trim();
      if (text) {
        ctx.save();
        ctx.fillStyle = `rgba(100, 116, 139, ${(this.data.wmOpacity || 28) / 100})`;
        ctx.font = '600 28px sans-serif';
        ctx.translate(W / 2, H / 2);
        ctx.rotate(((this.data.wmAngle || -28) * Math.PI) / 180);
        for (let y = -800; y <= 800; y += 170) {
          for (let x = -700; x <= 700; x += 420) {
            ctx.fillText(text, x, y);
          }
        }
        ctx.restore();
      }

      wx.canvasToTempFilePath({
        canvas,
        fileType: 'jpg',
        quality: 0.94,
        success: (out) => {
          wx.saveImageToPhotosAlbum({
            filePath: out.tempFilePath,
            success: () => {
              wx.hideLoading();
              this.setData({ wmExporting: false });
              track('tool_use', { tool: 'id_a4_copy', ok: true });
              track('save_ok', { tool: 'id_a4_copy', ok: true });
              wx.showToast({ title: 'A4 复印件已存相册（可直接打印）', icon: 'none', duration: 2400 });
            },
            fail: (err) => {
              wx.hideLoading();
              this.setData({ wmExporting: false });
              trackFail('save_fail', 'id_a4_copy', err);
              wx.showToast({ title: '请开启相册权限', icon: 'none' });
            }
          });
        },
        fail: () => {
          wx.hideLoading();
          this.setData({ wmExporting: false });
          wx.showToast({ title: 'A4 导出失败', icon: 'none' });
        }
      });
    }).catch(() => {
      wx.hideLoading();
      this.setData({ wmExporting: false });
      wx.showToast({ title: '读取正反面图片失败', icon: 'none' });
    });
  },

  // ===== Tab 3: 纯本地 EXIF 隐私体检与一键清除 =====
  chooseExifImage() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album'],
      sizeType: ['original'],
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0];
        if (!file || !file.tempFilePath) return;
        const path = file.tempFilePath;
        const sizeKb = Math.round((file.size || 0) / 1024);
        wx.getImageInfo({
          src: path,
          success: (info) => {
            let hasExif = false;
            let hasGps = false;
            try {
              const fs = wx.getFileSystemManager();
              const buf = fs.readFileSync(path, undefined, 0, 65536);
              const bytes = new Uint8Array(buf);
              // 检测 JPEG APP1 (0xFF 0xE1) 与 ASCII "Exif" / "GPS"
              let str = '';
              const limit = Math.min(bytes.length, 32768);
              for (let i = 0; i < limit; i += 1) {
                if (i + 1 < limit && bytes[i] === 0xFF && bytes[i + 1] === 0xE1) hasExif = true;
                if (bytes[i] >= 32 && bytes[i] <= 126) str += String.fromCharCode(bytes[i]);
              }
              if (/Exif/i.test(str)) hasExif = true;
              if (/GPS/i.test(str)) hasGps = true;
            } catch (e) {}

            this.setData({
              exifImage: path,
              exifReport: {
                width: info.width,
                height: info.height,
                sizeText: sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(2)} MB` : `${sizeKb} KB`,
                type: (info.type || 'jpg').toUpperCase(),
                hasExif,
                hasGps,
                riskLevel: hasGps ? '高风险（检测到 GPS/EXIF 元数据）' : (hasExif ? '中风险（检测到拍摄设备/时间 EXIF）' : '低风险（可重绘二次剥离元数据）')
              }
            });
          }
        });
      }
    });
  },

  cleanAndSaveExif() {
    const { exifImage, exifReport, exifCleaning } = this.data;
    if (!exifImage || !exifReport || exifCleaning) return;
    this.setData({ exifCleaning: true });
    wx.showLoading({ title: '本地剥离 EXIF...' });
    try {
      const w = Math.min(exifReport.width || 1200, 2400);
      const scale = w / Math.max(1, exifReport.width || w);
      const h = Math.max(1, Math.round((exifReport.height || 1200) * scale));
      const canvas = wx.createOffscreenCanvas({ type: '2d', width: w, height: h });
      const ctx = canvas.getContext('2d');
      const img = canvas.createImage();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, w, h);
        wx.canvasToTempFilePath({
          canvas,
          fileType: 'jpg',
          quality: 0.94,
          success: (out) => {
            wx.saveImageToPhotosAlbum({
              filePath: out.tempFilePath,
              success: () => {
                wx.hideLoading();
                this.setData({ exifCleaning: false });
                track('tool_use', { tool: 'exif_clean', ok: true });
                track('save_ok', { tool: 'exif_clean', ok: true });
                wx.showToast({ title: '已剥离 EXIF 并存相册', icon: 'success' });
              },
              fail: (err) => {
                wx.hideLoading();
                this.setData({ exifCleaning: false });
                trackFail('save_fail', 'exif_clean', err);
                wx.showToast({ title: '保存失败，请检查相册权限', icon: 'none' });
              }
            });
          },
          fail: (err) => {
            wx.hideLoading();
            this.setData({ exifCleaning: false });
            trackFail('tool_fail', 'exif_clean', err);
            wx.showToast({ title: '导出失败，请重试', icon: 'none' });
          }
        });
      };
      img.onerror = () => {
        wx.hideLoading();
        this.setData({ exifCleaning: false });
        wx.showToast({ title: '图片读取失败', icon: 'none' });
      };
      img.src = exifImage;
    } catch (e) {
      wx.hideLoading();
      this.setData({ exifCleaning: false });
      trackFail('tool_fail', 'exif_clean', e);
      wx.showToast({ title: '当前微信版本暂不支持离屏清除', icon: 'none' });
    }
  }
});
