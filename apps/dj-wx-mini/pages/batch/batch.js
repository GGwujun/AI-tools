const storage = require('../../utils/safe-storage');
const adQuota = require('../../utils/ad-quota');
const { parseVideo, inferFailureReason } = require('../../utils/parse-runner');
const { extractSupportedLinks, inferPlatformLabelFromUrl } = require('../../utils/parse-link');
const api = require('../../config/api');

function computeStats(tasks) {
  const total = tasks.length;
  const okCount = tasks.filter((t) => t.status === 'success').length;
  const failCount = tasks.filter((t) => t.status === 'failed').length;
  const doneCount = okCount + failCount;
  const progressPct = total ? Math.round((doneCount / total) * 100) : 0;
  return { okCount, failCount, doneCount, progressPct };
}

Page({
  data: {
    rawInput: '',
    detectedCount: 0,
    tasks: [],
    running: false,
    okCount: 0,
    failCount: 0,
    doneCount: 0,
    progressPct: 0,
    adUnitId: ''
  },

  onLoad(options) {
    let rawInput = '';
    if (options && options.input) {
      try {
        rawInput = decodeURIComponent(options.input);
      } catch (e) { /* 忽略非法参数 */ }
    }
    const detectedCount = extractSupportedLinks(rawInput).length;
    this.setData({
      rawInput,
      detectedCount,
      adUnitId: api.adUnitId || ''
    });
  },

  onInput(e) {
    const rawInput = e.detail.value || '';
    this.setData({
      rawInput,
      detectedCount: extractSupportedLinks(rawInput).length
    });
  },

  pasteInput() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim();
        if (!text) {
          wx.showToast({ title: '剪贴板为空', icon: 'none' });
          return;
        }
        const next = this.data.rawInput ? `${this.data.rawInput}\n${text}` : text;
        this.setData({
          rawInput: next,
          detectedCount: extractSupportedLinks(next).length
        });
      }
    });
  },

  clearInput() {
    this.setData({
      rawInput: '',
      detectedCount: 0,
      tasks: [],
      okCount: 0,
      failCount: 0,
      doneCount: 0,
      progressPct: 0
    });
  },

  buildTasks() {
    const links = extractSupportedLinks(this.data.rawInput || '');
    return links.map((url) => ({
      url,
      platformLabel: inferPlatformLabelFromUrl(url),
      status: 'pending',
      title: '',
      cover: '',
      type: '',
      reason: ''
    }));
  },

  startBatch() {
    if (this.data.running) return;
    const tasks = this.buildTasks();
    if (!tasks.length) {
      wx.showToast({ title: '没有识别到可解析的链接', icon: 'none' });
      return;
    }

    this.setData({ tasks, ...computeStats(tasks) });
    this.runWithAdGate(() => this.runAll());
  },

  runWithAdGate(callback) {
    if (!this.data.adUnitId || adQuota.hasAvailableQuota()) {
      if (this.data.adUnitId) adQuota.consumeQuota(1);
      callback();
      return;
    }

    wx.showModal({
      title: '解锁批量解析',
      content: `观看一段激励视频，即可解锁整批解析并额外获得 ${adQuota.AD_REWARD_CREDITS} 次额度`,
      confirmText: '观看解锁',
      success: (res) => {
        if (res.confirm) {
          this.watchAd(() => {
            adQuota.grantAdReward(adQuota.AD_REWARD_CREDITS);
            adQuota.consumeQuota(1);
            callback();
          });
        }
      }
    });
  },

  watchAd(callback) {
    wx.showLoading({ title: '加载广告中...' });
    if (!wx.createRewardedVideoAd) {
      wx.hideLoading();
      callback();
      return;
    }

    const videoAd = wx.createRewardedVideoAd({ adUnitId: this.data.adUnitId });
    videoAd.onError(() => {
      wx.hideLoading();
      wx.showToast({ title: '广告拉取失败，请稍后重试', icon: 'none' });
    });

    videoAd.show()
      .then(() => wx.hideLoading())
      .catch(() => {
        videoAd.load()
          .then(() => { wx.hideLoading(); videoAd.show(); })
          .catch(() => {
            wx.hideLoading();
            wx.showToast({ title: '广告加载失败，请稍后重试', icon: 'none' });
          });
      });

    videoAd.onClose((status) => {
      if (status && status.isEnded) {
        callback();
      } else {
        wx.showToast({ title: '观看完整广告才能继续', icon: 'none' });
      }
    });
  },

  async runAll() {
    this.setData({ running: true });
    const len = this.data.tasks.length;
    for (let i = 0; i < len; i++) {
      if (this.data.tasks[i].status !== 'pending') continue;
      await this.runTask(i);
    }
    this.setData({ running: false });
    this.reportDone();
  },

  runTask(index) {
    this.updateTask(index, { status: 'running' });

    return parseVideo(this.data.tasks[index].url)
      .then((resultData) => {
        this.saveHistoryItem(resultData);
        this.updateTask(index, {
          status: 'success',
          title: resultData.title || '未命名素材',
          cover: resultData.photo || '',
          type: resultData.downurl ? 'video' : 'image',
          reason: ''
        });
      })
      .catch((error) => {
        this.updateTask(index, {
          status: 'failed',
          reason: inferFailureReason(error)
        });
      });
  },

  updateTask(index, patch) {
    const tasks = this.data.tasks.slice();
    tasks[index] = { ...tasks[index], ...patch };
    this.setData({
      tasks,
      ...computeStats(tasks)
    });
  },

  retryFailed() {
    if (this.data.running) return;
    const tasks = this.data.tasks.map((t) => (
      t.status === 'failed' ? { ...t, status: 'pending', reason: '' } : t
    ));
    this.setData({ tasks, ...computeStats(tasks) }, () => this.runAll());
  },

  reportDone() {
    const { okCount, failCount } = this.data;
    if (failCount === 0) {
      wx.showToast({ title: `全部完成，共 ${okCount} 条`, icon: 'success' });
    } else {
      wx.showToast({ title: `成功 ${okCount} 条，失败 ${failCount} 条`, icon: 'none' });
    }
  },

  onCoverError(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (index == null || !this.data.tasks[index]) return;
    this.setData({ [`tasks[${index}].cover`]: '' });
  },

  openTask(e) {
    const index = Number(e.currentTarget.dataset.index);
    const task = this.data.tasks[index];
    if (!task || task.status !== 'success') return;

    const taskResult = (storage.get('parseHistory', []) || []).find(
      (item) => item.url && item.url === task.url
    );
    if (taskResult && taskResult.meta) {
      const resultData = {
        title: taskResult.title,
        photo: taskResult.cover,
        videourl: taskResult.url,
        downurl: taskResult.downurl,
        pics: taskResult.pics,
        meta: taskResult.meta
      };
      wx.navigateTo({
        url: `/pages/video/video?data=${encodeURIComponent(JSON.stringify(resultData))}`
      });
      return;
    }

    wx.navigateTo({
      url: `/pages/video/video?input=${encodeURIComponent(task.url)}`
    });
  },

  saveHistoryItem(resultData) {
    try {
      let history = storage.get('parseHistory', []) || [];
      const item = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        title: resultData.title || '未命名',
        cover: resultData.photo || '',
        type: resultData.downurl ? 'video' : 'image',
        url: resultData.videourl || resultData.pics?.[0] || '',
        downurl: resultData.downurl || '',
        pics: resultData.pics || [],
        meta: resultData.meta,
        createdAt: new Date().toISOString(),
        favorited: false
      };

      const existingIndex = history.findIndex((h) => h.url === item.url);
      if (existingIndex !== -1) {
        history[existingIndex] = { ...history[existingIndex], ...item, id: history[existingIndex].id };
      } else {
        history.unshift(item);
      }

      if (history.length > 50) history = history.slice(0, 50);
      storage.set('parseHistory', history);
    } catch (e) {
      console.error('保存历史记录失败:', e);
    }
  },

  onShareAppMessage() {
    return {
      title: '无水印视频批量提取，一次保存多条',
      path: '/pages/home/home'
    };
  }
});
