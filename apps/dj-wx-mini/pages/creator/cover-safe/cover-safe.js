const api = require('../../../config/api');
const auth = require('../../../utils/auth');
const { track, trackPageView, trackFail } = require('../../../utils/track');

const PLATFORMS = [
  { id: 'douyin', name: '抖音 9:16', desc: '避开右侧点赞栏与底部文案区', w: 1080, h: 1920 },
  { id: 'xhs', name: '小红书 3:4', desc: '信息流首图黄金 3:4 比例', w: 1080, h: 1440 },
  { id: 'bili', name: 'B站 16:9', desc: '横屏封面避开右下角时长角标', w: 1920, h: 1080 }
];

Page({
  data: {
    platforms: PLATFORMS,
    activePlat: 'douyin',
    currentPlatform: PLATFORMS[0],
    showGuide: true,
    imagePath: '',
    videoSrc: '',
    isLocalVideo: false,
    currentTime: 0,
    timeLabel: '00:00.0',
    locking: false,
    exporting: false
  },

  onLoad(options) {
    if (options && options.videoUrl) {
      this.setData({ videoSrc: decodeURIComponent(options.videoUrl), isLocalVideo: false });
    }
    if (options && options.coverUrl) {
      this.setData({ imagePath: decodeURIComponent(options.coverUrl) });
    }
  },

  onShow() {
    trackPageView('cover_picker');
  },

  switchPlatform(e) {
    const id = e.currentTarget.dataset.id;
    const plat = PLATFORMS.find((p) => p.id === id) || PLATFORMS[0];
    this.setData({ activePlat: plat.id, currentPlatform: plat });
  },

  toggleGuide() {
    this.setData({ showGuide: !this.data.showGuide });
  },

  chooseCover() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (f && f.tempFilePath) {
          this.setData({ imagePath: f.tempFilePath });
        }
      }
    });
  },

  chooseVideoForFrame() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album'],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f || !f.tempFilePath) return;
        if (f.size && f.size > 50 * 1024 * 1024) {
          wx.showToast({ title: '本地视频请控制在 50MB 内', icon: 'none' });
          return;
        }
        this.setData({
          videoSrc: f.tempFilePath,
          isLocalVideo: true,
          currentTime: 0,
          timeLabel: '00:00.0'
        });
      }
    });
  },

  _formatTime(sec) {
    const t = Math.max(0, Number(sec) || 0);
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    const d = Math.floor((t % 1) * 10);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${d}`;
  },

  onVideoTimeUpdate(e) {
    const t = Number(e.detail?.currentTime || 0);
    this.setData({ currentTime: t, timeLabel: this._formatTime(t) });
  },

  stepFrame(e) {
    const delta = Number(e.currentTarget.dataset.delta || 0);
    const next = Math.max(0, Math.round(((this.data.currentTime || 0) + delta) * 10) / 10);
    this.setData({ currentTime: next, timeLabel: this._formatTime(next) });
    try {
      const ctx = wx.createVideoContext('coverPickVideo', this);
      ctx.pause();
      ctx.seek(next);
    } catch (err) { /* ignore */ }
  },

  lockCurrentFrame() {
    if (!this.data.videoSrc || this.data.locking) return;
    const sec = Number((this.data.currentTime || 0).toFixed(2));
    this.setData({ locking: true });
    wx.showLoading({ title: '抓取 1080P 原帧...' });

    const onDone = (statusCode, payload) => {
      wx.hideLoading();
      this.setData({ locking: false });
      if (statusCode === 200 && payload && payload.code === 200 && payload.data && payload.data.url) {
        const frameUrl = `${api.toolsFileBase}${payload.data.url}`;
        track('tool_use', { tool: 'cover_frame_lock', ok: true });
        wx.downloadFile({
          url: frameUrl,
          success: (dRes) => {
            if (dRes.statusCode === 200) {
              this.setData({ imagePath: dRes.tempFilePath });
              wx.showToast({ title: '已锁定高清帧', icon: 'success' });
            }
          }
        });
      } else {
        const msg = (payload && (payload.detail || payload.message)) || '抓帧失败，请重试';
        trackFail('tool_fail', 'cover_frame_lock', msg);
        wx.showToast({ title: String(msg).slice(0, 20), icon: 'none' });
      }
    };

    if (this.data.isLocalVideo) {
      wx.uploadFile({
        url: api.toolsProcessUploadApi,
        filePath: this.data.videoSrc,
        name: 'file',
        timeout: 120000,
        header: auth.getAuthHeader(),
        formData: { tool: 'screenshot', params: JSON.stringify({ time: sec }) },
        success: (res) => {
          let payload = {};
          try { payload = JSON.parse(res.data || '{}'); } catch (e) { /* ignore */ }
          onDone(res.statusCode, payload);
        },
        fail: (err) => {
          wx.hideLoading();
          this.setData({ locking: false });
          trackFail('tool_fail', 'cover_frame_lock', err);
          wx.showToast({ title: '上传抓帧失败', icon: 'none' });
        }
      });
    } else {
      wx.request({
        url: api.toolsProcessApi,
        method: 'POST',
        timeout: 120000,
        header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
        data: { url: this.data.videoSrc, tool: 'screenshot', params: { time: sec } },
        success: (res) => onDone(res.statusCode, res.data),
        fail: (err) => {
          wx.hideLoading();
          this.setData({ locking: false });
          trackFail('tool_fail', 'cover_frame_lock', err);
          wx.showToast({ title: '抓帧超时，请重试', icon: 'none' });
        }
      });
    }
  },

  exportCleanCover() {
    if (!this.data.imagePath || this.data.exporting) {
      wx.showToast({ title: '请先选图或锁定视频帧', icon: 'none' });
      return;
    }
    const plat = this.data.currentPlatform || PLATFORMS[0];
    this.setData({ exporting: true });
    wx.showLoading({ title: '导出纯净封面...' });

    wx.getImageInfo({
      src: this.data.imagePath,
      success: (info) => {
        const query = wx.createSelectorQuery().in(this);
        query.select('#coverExportCanvas').fields({ node: true, size: true }).exec((res) => {
          const canvas = res && res[0] && res[0].node;
          if (!canvas) {
            wx.hideLoading();
            this.setData({ exporting: false });
            return;
          }
          canvas.width = plat.w;
          canvas.height = plat.h;
          const ctx = canvas.getContext('2d');
          const img = canvas.createImage();
          img.onload = () => {
            const srcRatio = info.width / Math.max(1, info.height);
            const dstRatio = plat.w / plat.h;
            let sx = 0, sy = 0, sw = info.width, sh = info.height;
            if (srcRatio > dstRatio) {
              sw = info.height * dstRatio;
              sx = (info.width - sw) / 2;
            } else {
              sh = info.width / dstRatio;
              sy = (info.height - sh) / 2;
            }
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, plat.w, plat.h);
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
                    track('tool_use', { tool: 'cover_safe_export', ok: true });
                    track('save_ok', { tool: 'cover_safe_export', ok: true });
                    wx.showToast({ title: '纯净封面已存相册', icon: 'success' });
                  },
                  fail: (err) => {
                    wx.hideLoading();
                    this.setData({ exporting: false });
                    trackFail('save_fail', 'cover_safe_export', err);
                  }
                });
              },
              fail: () => {
                wx.hideLoading();
                this.setData({ exporting: false });
              }
            });
          };
          img.src = this.data.imagePath;
        });
      },
      fail: () => {
        wx.hideLoading();
        this.setData({ exporting: false });
        wx.showToast({ title: '图片读取失败', icon: 'none' });
      }
    });
  }
});
