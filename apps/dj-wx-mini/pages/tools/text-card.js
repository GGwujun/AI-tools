const { track, trackFail } = require('../../utils/track');

const THEMES = {
  minimal: { name: '极简白纸', bg: '#FFFFFF', card: '#FFFFFF', title: '#111827', body: '#374151', foot: '#9CA3AF', accent: '#2563EB', border: '#E5E7EB' },
  memo:    { name: '暖纸备忘录', bg: '#F7F2E7', card: '#FFFDF8', title: '#3E2F1C', body: '#5A4A36', foot: '#A08C72', accent: '#D97706', border: '#EADCC6' },
  dark:    { name: '暗夜金句', bg: '#0B1120', card: '#111827', title: '#F8FAFC', body: '#CBD5E1', foot: '#64748B', accent: '#FACC15', border: '#1E293B' },
  aurora:  { name: '极光渐变', bg: '#1D4ED8', card: '#FFFFFF', title: '#0F172A', body: '#334155', foot: '#94A3B8', accent: '#4F46E5', border: '#E2E8F0' }
};

function wrapLines(ctx, text, maxW) {
  const out = [];
  String(text || '').split('\n').forEach((para) => {
    if (!para) {
      out.push('');
      return;
    }
    let line = '';
    for (let i = 0; i < para.length; i += 1) {
      const ch = para[i];
      if (ctx.measureText(line + ch).width > maxW && line) {
        out.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    if (line) out.push(line);
  });
  return out;
}

Page({
  data: {
    theme: 'memo',
    title: '今日效率清单 · 3 件小事',
    body: '1. 先处理最重要的一件事，不被碎片消息打断。\n2. 每次发图前先擦除 EXIF 定位，保护个人隐私。\n3. 把重复工作做成模板，把时间留给创造和生活。',
    footer: '— 记录于 无水印助手',
    exporting: false
  },

  pickTheme(e) {
    this.setData({ theme: e.currentTarget.dataset.val || 'memo' });
  },

  onField(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ [k]: e.detail.value || '' });
  },

  exportCard() {
    if (this.data.exporting) return;
    if (!this.data.body.trim() && !this.data.title.trim()) {
      wx.showToast({ title: '请先输入卡片内容', icon: 'none' });
      return;
    }
    this.setData({ exporting: true });
    wx.showLoading({ title: '生成高清卡片...' });

    const th = THEMES[this.data.theme] || THEMES.memo;
    const W = 900;
    const padOuter = 54;
    const padInner = 56;
    const textMaxW = W - (padOuter + padInner) * 2;

    // 先用临时离屏 canvas 测算行数和动态高度
    const measureCanvas = wx.createOffscreenCanvas({ type: '2d', width: W, height: 200 });
    const mCtx = measureCanvas.getContext('2d');
    mCtx.font = '700 44px sans-serif';
    const titleLines = this.data.title.trim() ? wrapLines(mCtx, this.data.title.trim(), textMaxW) : [];
    mCtx.font = '400 32px sans-serif';
    const bodyLines = wrapLines(mCtx, this.data.body.trim(), textMaxW);

    const titleH = titleLines.length ? (titleLines.length * 60 + 26) : 0;
    const bodyH = Math.max(120, bodyLines.length * 54);
    const footH = this.data.footer.trim() ? 70 : 20;
    const cardH = padInner * 2 + 24 + titleH + bodyH + footH;
    const H = Math.max(760, cardH + padOuter * 2);

    const canvas = wx.createOffscreenCanvas({ type: '2d', width: W, height: H });
    const ctx = canvas.getContext('2d');

    // 背景
    if (this.data.theme === 'aurora') {
      const g = ctx.createLinearGradient(0, 0, W, H);
      g.addColorStop(0, '#2563EB');
      g.addColorStop(1, '#7C3AED');
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = th.bg;
    }
    ctx.fillRect(0, 0, W, H);

    // 卡片容器
    const cx = padOuter;
    const cy = padOuter;
    const cw = W - padOuter * 2;
    const ch = H - padOuter * 2;
    ctx.fillStyle = th.card;
    ctx.fillRect(cx, cy, cw, ch);
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 2;
    ctx.strokeRect(cx, cy, cw, ch);

    // 顶部装饰条
    ctx.fillStyle = th.accent;
    ctx.fillRect(cx + padInner, cy + padInner, 72, 8);

    let y = cy + padInner + 44;
    if (titleLines.length) {
      ctx.font = '700 44px sans-serif';
      ctx.fillStyle = th.title;
      ctx.textBaseline = 'top';
      titleLines.forEach((ln) => {
        ctx.fillText(ln, cx + padInner, y);
        y += 60;
      });
      y += 18;
    }

    ctx.font = '400 32px sans-serif';
    ctx.fillStyle = th.body;
    ctx.textBaseline = 'top';
    bodyLines.forEach((ln) => {
      if (ln) ctx.fillText(ln, cx + padInner, y);
      y += 54;
    });

    if (this.data.footer.trim()) {
      ctx.font = '500 26px sans-serif';
      ctx.fillStyle = th.foot;
      ctx.fillText(this.data.footer.trim(), cx + padInner, cy + ch - padInner - 28);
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
            this.setData({ exporting: false });
            track('tool_use', { tool: 'text_card', ok: true });
            track('save_ok', { tool: 'text_card', ok: true });
            wx.showToast({ title: '高清卡片长图已存相册', icon: 'success' });
          },
          fail: (err) => {
            wx.hideLoading();
            this.setData({ exporting: false });
            trackFail('save_fail', 'text_card', err);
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
