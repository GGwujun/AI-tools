// 提词器：粘贴文案 → 倒计时起滚 / 镜像翻转 / 回退 3 秒
const storage = require('../../../utils/safe-storage');
const { track, trackPageView } = require('../../../utils/track');

const TEXT_KEY = 'teleprompterText';
const FONT_STEPS = [40, 52, 64, 80, 100];       // rpx
const SPEED_STEPS = [0.8, 1.4, 2.2, 3.2, 4.5];  // px / 30ms
const SPEED_LABELS = ['很慢', '慢', '中', '快', '很快'];
const TICK_MS = 30;

function formatSpeakDuration(text) {
  const len = String(text || '').replace(/\s+/g, '').length;
  if (!len) return '0 秒';
  const sec = Math.max(1, Math.round(len / 4)); // 约 240 字/分钟
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`;
}

Page({
  goBack() {
    wx.navigateBack({
      delta: 1,
      fail: () => wx.switchTab({ url: '/pages/tools/tools' })
    });
  },

  data: {
    mode: 'edit',          // edit | play
    text: '',
    fontIndex: 2,
    speedIndex: 2,
    speedLabel: '中',
    fontRpx: FONT_STEPS[2],
    estDuration: '0 秒',
    countdownEnabled: true,
    mirrorMode: false,
    countdownNum: 0,
    // 播放态
    statusBarHeight: 20,
    paused: false,
    finished: false,
    offsetY: 0,
    progress: 0
  },

  onLoad(options) {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : {};
    const incomingText = options && options.text ? decodeURIComponent(options.text) : '';
    const text = incomingText || storage.get(TEXT_KEY) || '';
    this.setData({
      statusBarHeight: info.statusBarHeight || 20,
      text,
      estDuration: formatSpeakDuration(text),
      fontIndex: this.loadSetting('teleprompterFont', 2, FONT_STEPS.length),
      speedIndex: this.loadSetting('teleprompterSpeed', 2, SPEED_STEPS.length),
      countdownEnabled: storage.get('teleprompterCountdown') !== false,
      mirrorMode: storage.get('teleprompterMirror') === true
    }, () => this.applySteps());
  },

  onShow() {
    trackPageView('fun_teleprompter');
  },

  loadSetting(key, dflt, len) {
    const v = Number(storage.get(key));
    return Number.isInteger(v) && v >= 0 && v < len ? v : dflt;
  },

  applySteps() {
    const { fontIndex, speedIndex } = this.data;
    this.setData({
      fontRpx: FONT_STEPS[fontIndex],
      speedLabel: SPEED_LABELS[speedIndex]
    });
  },

  onUnload() {
    this.stopTimer();
    this.keepScreen(false);
  },

  onHide() {
    if (this.data.mode === 'play') this.setData({ paused: true });
  },

  onShareAppMessage() {
    return {
      title: '悬浮提词器｜拍口播不卡词',
      path: '/pages/fun/teleprompter/teleprompter'
    };
  },

  // ------------------------------------------------------------------ 编辑

  onTextInput(e) {
    const text = e.detail.value || '';
    this.setData({ text, estDuration: formatSpeakDuration(text) });
  },

  pasteScript() {
    wx.getClipboardData({
      success: (res) => {
        const t = (res.data || '').trim();
        if (!t) {
          wx.showToast({ title: '剪贴板为空', icon: 'none' });
          return;
        }
        this.setData({ text: t, estDuration: formatSpeakDuration(t) });
      }
    });
  },

  toggleCountdownOpt() {
    const next = !this.data.countdownEnabled;
    this.setData({ countdownEnabled: next });
    storage.set('teleprompterCountdown', next);
  },

  toggleMirror() {
    const next = !this.data.mirrorMode;
    this.setData({ mirrorMode: next });
    storage.set('teleprompterMirror', next);
  },

  onFontTap(e) {
    const fontIndex = Number(e.currentTarget.dataset.index);
    this.setData({ fontIndex });
    this.applySteps();
    storage.set('teleprompterFont', fontIndex);
  },

  onSpeedTap(e) {
    const speedIndex = Number(e.currentTarget.dataset.index);
    this.setData({ speedIndex });
    this.applySteps();
    storage.set('teleprompterSpeed', speedIndex);
  },

  // ------------------------------------------------------------------ 播放

  startPlay() {
    const text = this.data.text.trim();
    if (!text) {
      wx.showToast({ title: '先输入或粘贴文案', icon: 'none' });
      return;
    }
    storage.set(TEXT_KEY, this.data.text);
    track('tool_use', { tool: 'fun_teleprompter', ok: true });
    this.keepScreen(true);
    this.setData({
      mode: 'play',
      paused: false,
      finished: false,
      offsetY: 0,
      progress: 0,
      countdownNum: this.data.countdownEnabled ? 3 : 0
    });
    // 等播放视图渲染完再量高度
    setTimeout(() => this.measureAndRun(), 200);
  },

  measureAndRun() {
    const query = wx.createSelectorQuery();
    query.select('.player-viewport').boundingClientRect();
    query.select('.script-text').boundingClientRect();
    query.exec((res) => {
      const viewport = res && res[0];
      const content = res && res[1];
      if (!viewport || !content) {
        wx.showToast({ title: '初始化失败，请重试', icon: 'none' });
        return;
      }
      this.viewportH = viewport.height;
      this.contentH = content.height;
      // 文案从屏幕下方 75% 处滚入，念完自然停在屏幕上方
      this.startOffset = Math.round(this.viewportH * 0.75);
      this.setData({ offsetY: this.startOffset });
      if (this.data.countdownEnabled) {
        this.runCountdown();
      } else {
        this.startTimer();
      }
    });
  },

  runCountdown() {
    this.stopTimer();
    let n = 3;
    this.setData({ countdownNum: n });
    this.cdTimer = setInterval(() => {
      n -= 1;
      if (n <= 0) {
        clearInterval(this.cdTimer);
        this.cdTimer = null;
        this.setData({ countdownNum: 0 });
        this.startTimer();
      } else {
        this.setData({ countdownNum: n });
      }
    }, 1000);
  },

  startTimer() {
    this.stopTimer();
    this.timer = setInterval(() => {
      if (this.data.paused || this.data.finished) return;
      let offset = this.data.offsetY - SPEED_STEPS[this.data.speedIndex];
      const end = -(this.contentH || 0) - 40;
      if (offset <= end) {
        offset = end;
        this.stopTimer();
        this.setData({ offsetY: offset, finished: true, progress: 100 });
        wx.showToast({ title: '文案已播完', icon: 'none' });
        return;
      }
      const total = (this.startOffset || 1) + Math.max(this.contentH, 1);
      const done = ((this.startOffset || 0) - offset) / total;
      this.setData({ offsetY: offset, progress: Math.round(done * 100) });
    }, TICK_MS);
  },

  stopTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.cdTimer) {
      clearInterval(this.cdTimer);
      this.cdTimer = null;
    }
  },

  rewind3s() {
    if (this.data.countdownNum > 0) return;
    const stepPx = SPEED_STEPS[this.data.speedIndex] * (3000 / TICK_MS);
    const maxY = this.startOffset || 0;
    const nextY = Math.min(maxY, this.data.offsetY + stepPx);
    const total = maxY + Math.max(this.contentH || 1, 1);
    const done = Math.max(0, Math.min(1, (maxY - nextY) / total));
    this.setData({ offsetY: nextY, finished: false, progress: Math.round(done * 100) });
    if (!this.timer && !this.data.paused) this.startTimer();
  },

  togglePause() {
    if (this.data.finished) return;
    this.setData({ paused: !this.data.paused });
  },

  restart() {
    this.setData({ paused: false, finished: false, offsetY: this.startOffset || 0, progress: 0 });
    this.startTimer();
  },

  stopPlay() {
    this.stopTimer();
    this.keepScreen(false);
    this.setData({ mode: 'edit', paused: false });
  },

  speedShift(delta) {
    let index = this.data.speedIndex + delta;
    index = Math.max(0, Math.min(SPEED_STEPS.length - 1, index));
    this.setData({ speedIndex: index, speedLabel: SPEED_LABELS[index] });
    storage.set('teleprompterSpeed', index);
  },

  speedUp() { this.speedShift(1); },
  speedDown() { this.speedShift(-1); },

  fontShift(delta) {
    let index = this.data.fontIndex + delta;
    index = Math.max(0, Math.min(FONT_STEPS.length - 1, index));
    this.setData({ fontIndex: index, fontRpx: FONT_STEPS[index] });
    storage.set('teleprompterFont', index);
    // 字号变了文案高度也变，重新量
    setTimeout(() => {
      const query = wx.createSelectorQuery();
      query.select('.script-text').boundingClientRect();
      query.exec((res) => {
        if (res && res[0]) this.contentH = res[0].height;
      });
    }, 100);
  },

  fontUp() { this.fontShift(1); },
  fontDown() { this.fontShift(-1); },

  keepScreen(on) {
    if (wx.setKeepScreenOn) wx.setKeepScreenOn({ keepScreenOn: on });
  }
});
