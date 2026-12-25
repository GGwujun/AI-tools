const api = require('../../config/api');
const auth = require('../../utils/auth');
const { track, trackPageView, trackFail } = require('../../utils/track');

Page({
  data: {
    tab: 'scan', // 'scan' | 'edit' | 'compress' | 'watermark' | 'protect'
    scanImages: [],
    enhance: 'white_stamp', // 'white_stamp' | 'bw_sharp' | 'raw'
    pdfFiles: [],
    totalPdfPages: 0,
    keepPages: '',
    outputMode: 'pdf', // 'pdf' | 'images'
    compressLevel: 'balanced', // 'light' | 'balanced' | 'extreme'
    wmText: '仅供本次业务使用，复印无效',
    wmPageNum: true,
    protectMode: 'encrypt', // 'encrypt' | 'decrypt'
    protectPwd: '',
    invoiceLayout: '2in1', // '2in1' | '4in1'
    rotateAngle: 90,
    resultExt: 'pdf',
    resultMeta: '',
    running: false,
    resultPdfUrl: '',
    resultImages: []
  },

  onShow() {
    trackPageView('pdf_tool');
  },

  switchTab(e) {
    this.setData({
      tab: e.currentTarget.dataset.tab || 'scan',
      resultPdfUrl: '',
      resultMeta: '',
      resultImages: []
    });
  },

  chooseScanImages() {
    const remain = Math.max(1, 9 - this.data.scanImages.length);
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const paths = (res.tempFiles || []).map((f) => f.tempFilePath).filter(Boolean);
        const merged = this.data.scanImages.concat(paths).slice(0, 9);
        this.setData({ scanImages: merged, resultPdfUrl: '' });
      }
    });
  },

  previewScanImage(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const urls = this.data.scanImages || [];
    if (!urls.length) return;
    wx.previewImage({ current: urls[idx] || urls[0], urls });
  },

  moveScanImage(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const dir = Number(e.currentTarget.dataset.dir);
    const list = (this.data.scanImages || []).slice();
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    const tmp = list[idx];
    list[idx] = list[target];
    list[target] = tmp;
    this.setData({ scanImages: list, resultPdfUrl: '' });
  },

  removeScanImage(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const list = (this.data.scanImages || []).slice();
    list.splice(idx, 1);
    this.setData({ scanImages: list, resultPdfUrl: '' });
  },

  setEnhance(e) {
    this.setData({ enhance: e.currentTarget.dataset.val || 'white_stamp' });
  },

  _errText(raw, fallback) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
    if (Array.isArray(raw) && raw.length && raw[0] && raw[0].msg) return String(raw[0].msg);
    return fallback;
  },

  _uploadOne(url, filePath, fieldName = 'file') {
    return new Promise((resolve, reject) => {
      wx.uploadFile({
        url,
        filePath,
        name: fieldName,
        header: auth.getAuthHeader(),
        success: (res) => {
          try {
            const body = JSON.parse(res.data || '{}');
            if (res.statusCode >= 400 || body.code !== 200) {
              reject(new Error(this._errText(body.detail || body.message, '上传失败')));
              return;
            }
            resolve(body.data);
          } catch (e) {
            reject(e);
          }
        },
        fail: reject
      });
    });
  },

  async runScanToPdf() {
    if (!this.data.scanImages.length || this.data.running) {
      wx.showToast({ title: '请先拍照或选图', icon: 'none' });
      return;
    }
    this.setData({ running: true, resultPdfUrl: '' });
    try {
      const fileIds = [];
      for (const p of this.data.scanImages) {
        const uploaded = await this._uploadOne(api.toolsImageUploadApi, p, 'f');
        const fid = uploaded && (uploaded.file_id || uploaded.name);
        if (!fid) throw new Error('图片上传返回异常');
        fileIds.push(fid);
      }
      wx.request({
        url: api.toolsPdfProcessApi,
        method: 'POST',
        timeout: 120000,
        header: { 'Content-Type': 'application/json' },
        data: { action: 'images_to_pdf', file_ids: fileIds, enhance: this.data.enhance },
        success: (res) => {
          if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
            wx.showToast({ title: this._errText(res.data && (res.data.detail || res.data.message), '生成 PDF 失败'), icon: 'none' });
            this.setData({ running: false });
            return;
          }
          const url = `${api.toolsFileBase}${res.data.data.url}`;
          track('tool_use', { tool: 'scan_to_pdf', ok: true });
          this.setData({ running: false, resultPdfUrl: url });
        },
        fail: (err) => {
          trackFail('tool_fail', 'scan_to_pdf', err);
          this.setData({ running: false });
          wx.showToast({ title: '生成超时，请重试', icon: 'none' });
        }
      });
    } catch (e) {
      trackFail('tool_fail', 'scan_to_pdf', e);
      this.setData({ running: false });
      wx.showToast({ title: e.message || '图片上传失败', icon: 'none' });
    }
  },

  chooseChatPdfs() {
    const remain = Math.max(1, 5 - this.data.pdfFiles.length);
    wx.chooseMessageFile({
      count: remain,
      type: 'file',
      extension: ['pdf'],
      success: async (res) => {
        const files = res.tempFiles || [];
        if (!files.length) return;
        wx.showLoading({ title: '上传解析 PDF...' });
        try {
          const uploadedList = this.data.pdfFiles.slice();
          for (const f of files) {
            const d = await this._uploadOne(api.toolsPdfUploadApi, f.path);
            uploadedList.push({
              file_id: d.file_id,
              name: f.name || d.filename,
              pages: d.page_count,
              is_encrypted: Boolean(d.is_encrypted),
              sizeText: d.size ? `${(d.size / (1024 * 1024)).toFixed(2)} MB` : ''
            });
          }
          const finalList = uploadedList.slice(0, 5);
          const totalPdfPages = finalList.reduce((s, x) => s + (Number(x.pages) || 0), 0);
          wx.hideLoading();
          this.setData({ pdfFiles: finalList, totalPdfPages, resultPdfUrl: '', resultImages: [] });
        } catch (e) {
          wx.hideLoading();
          wx.showToast({ title: e.message || 'PDF 读取失败', icon: 'none' });
        }
      }
    });
  },

  movePdfFile(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const dir = Number(e.currentTarget.dataset.dir);
    const list = (this.data.pdfFiles || []).slice();
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    const tmp = list[idx];
    list[idx] = list[target];
    list[target] = tmp;
    this.setData({ pdfFiles: list, resultPdfUrl: '', resultImages: [] });
  },

  removePdfFile(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const list = (this.data.pdfFiles || []).slice();
    list.splice(idx, 1);
    const totalPdfPages = list.reduce((s, x) => s + (Number(x.pages) || 0), 0);
    this.setData({ pdfFiles: list, totalPdfPages, resultPdfUrl: '', resultImages: [] });
  },

  onKeepPagesInput(e) {
    this.setData({ keepPages: e.detail.value });
  },

  setOutputMode(e) {
    this.setData({ outputMode: e.currentTarget.dataset.mode || 'pdf' });
  },

  setCompressLevel(e) {
    this.setData({ compressLevel: e.currentTarget.dataset.val || 'balanced' });
  },

  onWmTextInput(e) {
    this.setData({ wmText: e.detail.value || '' });
  },

  onWmPageNumChange(e) {
    this.setData({ wmPageNum: Boolean(e.detail.value) });
  },

  setProtectMode(e) {
    this.setData({ protectMode: e.currentTarget.dataset.mode || 'encrypt' });
  },

  onProtectPwdInput(e) {
    this.setData({ protectPwd: e.detail.value || '' });
  },

  setInvoiceLayout(e) {
    this.setData({ invoiceLayout: e.currentTarget.dataset.val || '2in1' });
  },

  setRotateAngle(e) {
    this.setData({ rotateAngle: Number(e.currentTarget.dataset.val) || 90 });
  },

  runPdfProAction() {
    const tab = this.data.tab;
    if (tab === 'invoice') {
      if (this.data.pdfFiles.length < 2 && this.data.scanImages.length < 2) {
        wx.showToast({ title: '请至少选择 2 张发票（图片或 PDF）', icon: 'none' });
        return;
      }
      this.runInvoiceA4();
      return;
    }
    if (!this.data.pdfFiles.length || this.data.running) {
      wx.showToast({ title: '请先从微信聊天选择 PDF', icon: 'none' });
      return;
    }
    let payload = { file_ids: [this.data.pdfFiles[0].file_id] };
    if (tab === 'compress') {
      payload.action = 'pdf_compress';
      payload.level = this.data.compressLevel;
    } else if (tab === 'watermark') {
      if (!this.data.wmText.trim() && !this.data.wmPageNum) {
        wx.showToast({ title: '请输入水印文字或勾选页码', icon: 'none' });
        return;
      }
      payload.action = 'pdf_watermark';
      payload.text = this.data.wmText.trim();
      payload.page_num = this.data.wmPageNum;
    } else if (tab === 'protect') {
      if (!this.data.protectPwd.trim()) {
        wx.showToast({ title: '请输入 PDF 密码', icon: 'none' });
        return;
      }
      payload.action = 'pdf_protect';
      payload.mode = this.data.protectMode;
      payload.password = this.data.protectPwd.trim();
    } else if (tab === 'toword') {
      payload.action = 'pdf_to_docx';
    } else if (tab === 'rotate') {
      payload.action = 'pdf_rotate';
      payload.angle = this.data.rotateAngle;
    } else {
      return;
    }

    this.setData({ running: true, resultPdfUrl: '', resultMeta: '', resultExt: 'pdf', resultImages: [] });
    wx.request({
      url: api.toolsPdfProcessApi,
      method: 'POST',
      timeout: 120000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: payload,
      success: (res) => {
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          const errMsg = this._errText(res.data && (res.data.detail || res.data.message), '处理失败');
          trackFail('tool_fail', payload.action, errMsg);
          wx.showToast({ title: errMsg, icon: 'none' });
          this.setData({ running: false });
          return;
        }
        const d = res.data.data || {};
        track('tool_use', { tool: payload.action, ok: true });
        let meta = `${d.pages || 0} 页`;
        let ext = d.ext || 'pdf';
        if (payload.action === 'pdf_compress' && d.orig_size) {
          const origMb = (d.orig_size / (1024 * 1024)).toFixed(2);
          const newMb = ((d.size || 0) / (1024 * 1024)).toFixed(2);
          meta = `${origMb}MB → ${newMb}MB（瘦身 ${d.saved_pct || 0}%）`;
        } else if (payload.action === 'pdf_protect') {
          meta = d.mode === 'decrypt' ? '已解除打开密码' : '已启用 AES-256 加密保护';
        } else if (payload.action === 'pdf_to_docx') {
          meta = `可编辑 Word 文档（${d.pages || 0} 页）`;
          ext = 'docx';
        } else if (payload.action === 'pdf_rotate') {
          meta = `已顺时针旋转 ${d.angle || 90}°`;
        }
        this.setData({
          running: false,
          resultPdfUrl: `${api.toolsFileBase}${d.url}`,
          resultMeta: meta,
          resultExt: ext
        });
      },
      fail: (err) => {
        trackFail('tool_fail', payload.action, err);
        this.setData({ running: false });
        wx.showToast({ title: '处理超时，请重试', icon: 'none' });
      }
    });
  },

  async runInvoiceA4() {
    if (this.data.running) return;
    this.setData({ running: true, resultPdfUrl: '', resultMeta: '', resultExt: 'pdf', resultImages: [] });
    try {
      const fileIds = this.data.pdfFiles.map((f) => f.file_id);
      if (fileIds.length < 2) {
        for (const p of this.data.scanImages) {
          const uploaded = await this._uploadOne(api.toolsImageUploadApi, p, 'f');
          const fid = uploaded && (uploaded.file_id || uploaded.name);
          if (fid) fileIds.push(fid);
        }
      }
      wx.request({
        url: api.toolsPdfProcessApi,
        method: 'POST',
        timeout: 120000,
        header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
        data: { action: 'pdf_invoice_a4', file_ids: fileIds, layout: this.data.invoiceLayout },
        success: (res) => {
          if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
            wx.showToast({ title: this._errText(res.data && res.data.detail, '拼版失败'), icon: 'none' });
            this.setData({ running: false });
            return;
          }
          const d = res.data.data || {};
          track('tool_use', { tool: 'pdf_invoice_a4', ok: true });
          this.setData({
            running: false,
            resultPdfUrl: `${api.toolsFileBase}${d.url}`,
            resultMeta: `${d.count || 0} 张发票已拼成 ${d.pages || 1} 页 A4 报销单`,
            resultExt: 'pdf'
          });
        },
        fail: (err) => {
          trackFail('tool_fail', 'pdf_invoice_a4', err);
          this.setData({ running: false });
          wx.showToast({ title: '拼版超时', icon: 'none' });
        }
      });
    } catch (e) {
      this.setData({ running: false });
      wx.showToast({ title: e.message || '上传失败', icon: 'none' });
    }
  },

  runPdfEdit() {
    if (!this.data.pdfFiles.length || this.data.running) {
      wx.showToast({ title: '请先从微信聊天选 PDF', icon: 'none' });
      return;
    }
    this.setData({ running: true, resultPdfUrl: '', resultImages: [] });
    wx.request({
      url: api.toolsPdfProcessApi,
      method: 'POST',
      timeout: 120000,
      header: { 'Content-Type': 'application/json' },
      data: {
        action: 'pdf_edit',
        file_ids: this.data.pdfFiles.map((f) => f.file_id),
        keep_pages: (this.data.keepPages || '').trim(),
        output: this.data.outputMode
      },
      success: (res) => {
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          wx.showToast({ title: this._errText(res.data && (res.data.detail || res.data.message), '处理失败'), icon: 'none' });
          this.setData({ running: false });
          return;
        }
        const d = res.data.data || {};
        track('tool_use', { tool: `pdf_${this.data.outputMode}`, ok: true });
        if (d.output_type === 'images') {
          this.setData({
            running: false,
            resultImages: (d.images || []).map((u) => `${api.toolsFileBase}${u}`)
          });
        } else {
          this.setData({
            running: false,
            resultPdfUrl: `${api.toolsFileBase}${d.url}`
          });
        }
      },
      fail: (err) => {
        trackFail('tool_fail', 'pdf_edit', err);
        this.setData({ running: false });
        wx.showToast({ title: '处理超时，请重试', icon: 'none' });
      }
    });
  },

  sharePdfToWechat() {
    if (!this.data.resultPdfUrl) return;
    wx.showLoading({ title: '准备发送...' });
    wx.downloadFile({
      url: this.data.resultPdfUrl,
      timeout: 180000,
      success: (res) => {
        wx.hideLoading();
        if (res.statusCode !== 200) return;
        const ext = this.data.resultExt || 'pdf';
        wx.shareFileMessage({
          filePath: res.tempFilePath,
          fileName: `文档_${Date.now()}.${ext}`,
          success: () => track('save_ok', { tool: `pdf_share_${ext}`, ok: true }),
          fail: () => wx.openDocument({ filePath: res.tempFilePath, fileType: ext, showMenu: true })
        });
      },
      fail: () => {
        wx.hideLoading();
        wx.showToast({ title: '下载失败，请重试', icon: 'none' });
      }
    });
  },

  saveResultImages() {
    const imgs = this.data.resultImages || [];
    if (!imgs.length) return;
    wx.showLoading({ title: `保存中 (0/${imgs.length})` });
    let done = 0;
    imgs.forEach((u) => {
      wx.downloadFile({
        url: u,
        success: (res) => {
          if (res.statusCode === 200) {
            wx.saveImageToPhotosAlbum({
              filePath: res.tempFilePath,
              complete: () => {
                done += 1;
                if (done >= imgs.length) {
                  wx.hideLoading();
                  wx.showToast({ title: '已全部存相册', icon: 'success' });
                }
              }
            });
          }
        }
      });
    });
  }
});
