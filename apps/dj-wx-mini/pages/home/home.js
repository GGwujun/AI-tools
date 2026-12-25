const {
  inferPlatformLabelFromUrl,
  extractSupportedLinks,
  detectPlatform,
  getPlatformLabel
} = require('../../utils/parse-link');
const { getParseTasks, getParseTaskResult } = require('../../utils/task-store');
const storage = require('../../utils/safe-storage');
const adQuota = require('../../utils/ad-quota');
const { requestSubscribe } = require('../../utils/growth');
const { track, trackPageView } = require('../../utils/track');

function formatRecentTime(dateString) {
  if (!dateString) return '刚刚';

  const diff = Date.now() - new Date(dateString).getTime();
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (hours < 1) return '刚刚';
  if (hours < 24) return `${hours} 小时前`;
  if (days < 7) return `${days} 天前`;
  return dateString.slice(5, 10).replace('-', '/');
}

function buildResultDataFromItem(item, fallbackCover) {
  return {
    title: item.title,
    photo: item.cover || item.photo || fallbackCover,
    videourl: item.url,
    downurl: item.downurl,
    pics: item.pics,
    meta: item.meta
  };
}

function buildRecentItems(history, taskResults, fallbackCover) {
  const merged = history
    .concat(taskResults)
    .filter((item) => item && item.url)
    .reduce((list, item) => {
      if (list.some((existing) => existing.url === item.url)) {
        return list;
      }
      list.push(item);
      return list;
    }, [])
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return merged.slice(0, 3).map((item) => ({
    id: item.id,
    title: item.title || '未命名素材',
    cover: item.cover || item.photo || fallbackCover,
    url: item.url,
    type: item.type,
    timeText: formatRecentTime(item.createdAt),
    platformText: item.meta?.platformLabel || inferPlatformLabelFromUrl(item.url)
  }));
}

function computeDetectState(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) {
    return {
      detectState: { tone: 'muted', label: '自动识别平台与链接数' },
      ctaText: '立即无水印解析'
    };
  }

  const links = extractSupportedLinks(text);
  if (links.length > 1) {
    return {
      detectState: { tone: 'brand', label: `已识别 ${links.length} 条链接 · 批量模式` },
      ctaText: `批量解析 ${links.length} 条链接`
    };
  }
  if (links.length === 1) {
    const label = getPlatformLabel(detectPlatform(links[0]));
    return {
      detectState: { tone: 'ok', label: `已识别：${label}分享链接` },
      ctaText: `立即解析${label}原片`
    };
  }
  return {
    detectState: { tone: 'warn', label: '已输入内容，点击尝试解析' },
    ctaText: '立即无水印解析'
  };
}

Page({
  data: {
    fallbackCover: '/images/gfgzh.jpeg',
    draftInput: '',
    detectState: { tone: 'muted', label: '自动识别平台与链接数' },
    ctaText: '立即无水印解析',
    clipboardBanner: null,
    showPlatformSheet: false,
    platformDetails: [
      { name: '抖音', desc: '无水印视频 / 图集 / BGM' },
      { name: '小红书', desc: '高清视频 / 实况 / 图集' },
      { name: '快手', desc: '无水印视频 / 图集' },
      { name: 'B 站', desc: '高清视频 / 原图封面' },
      { name: '微博', desc: '高清视频 / 动图图集' },
      { name: 'TikTok', desc: '海外短视频 / 图集（海外节点加速）' }
    ],
    hotTools: [
      { key: 'creator_radar', name: '博主批扒', color: 'blue', icon: '/images/icons_svg/hot.svg', url: '/pages/creator/radar/radar' },
      { key: 'extract_audio', name: '音频截取', color: 'indigo', icon: '/images/icons_svg/extract-audio.svg', url: '/pages/tools/video-tool?tool=extract_audio' },
      { key: 'compress', name: '24MB压缩', color: 'orange', icon: '/images/icons_svg/package.svg', url: '/pages/tools/video-tool?tool=compress' },
      { key: 'privacy_stitch', name: '拼图打码', color: 'purple', icon: '/images/icons_svg/thumbnail.svg', url: '/pages/tools/privacy-canvas?tab=stitch' },
      { key: 'image_exam_photo', name: '报名照达标', color: 'blue', icon: '/images/icons_svg/premium.svg', url: '/pages/tools/image-tool?tool=image_exam_photo' },
      { key: 'pdf_tool', name: 'PDF急救站', color: 'rose', icon: '/images/icons_svg/copy-text.svg', url: '/pages/tools/pdf-tool' },
      { key: 'id_watermark', name: '证件水印', color: 'green', icon: '/images/icons_svg/coupon.svg', url: '/pages/tools/privacy-canvas?tab=watermark' },
      { key: 'oil', name: '今日油价', color: 'amber', icon: '/images/icons_svg/wallet.svg', url: '/pages/daily/oil/oil' }
    ],
    steps: [
      { index: '1', title: '复制链接', desc: '原 App 点分享' },
      { index: '2', title: '粘贴解析', desc: '自动识别平台' },
      { index: '3', title: '存至相册', desc: '原画质无水印' }
    ],
    faqs: [
      {
        id: 'parse-fail',
        q: '解析失败或链接失效怎么办？',
        a: '请确认复制的是完整分享口令（在视频分享页点「复制链接」）。部分直链有时效性，解析后建议尽快保存；偶发失败可稍后重试。',
        open: false
      },
      {
        id: 'save-fail',
        q: '视频保存不到手机相册？',
        a: '首次保存需允许「添加到相册」权限，拒绝后可在微信设置中重新开启；大体积视频可复制直链用手机浏览器下载。',
        open: false
      }
    ],
    recentItems: []
  },

  onLoad(options) {
    this.handleInviterReward(options);
    this.refreshPage();
  },

  handleInviterReward(options) {
    const inviter = options && options.inviter ? String(options.inviter).trim() : '';
    if (!inviter) return;
    const myCode = storage.get('inviteCode_v21', '');
    if (myCode && inviter === myCode) return;
    if (storage.get('claimedInviter_v21', '')) return;

    adQuota.grantAdReward(10);
    storage.set('claimedInviter_v21', inviter);
    wx.showToast({
      title: '好友助力成功，到账 10 次免广额度',
      icon: 'none',
      duration: 2600
    });
  },

  onShow() {
    trackPageView('home');
    this.refreshPage();
  },

  refreshPage() {
    this.loadRecentItems();
    this.checkClipboard();
  },

  // 非侵入剪贴板检测：滑出顶部浮条，不强制覆盖输入框
  checkClipboard() {
    if (storage.get('autoClipboardEnabled', true) === false) return;
    if (this.data.draftInput && this.data.draftInput.trim()) return;

    wx.getClipboardData({
      success: (res) => {
        const links = extractSupportedLinks(res.data || '');
        if (!links.length) return;

        const link = links[0];
        if (link === storage.get('lastClipboardLink', '')) return;

        const platform = detectPlatform(link);
        this.setData({
          clipboardBanner: {
            url: link,
            rawText: res.data || link,
            platformLabel: getPlatformLabel(platform)
          }
        });
      }
    });
  },

  applyClipboard() {
    const banner = this.data.clipboardBanner;
    if (!banner) return;
    storage.set('lastClipboardLink', banner.url);
    const nextState = computeDetectState(banner.rawText);
    this.setData({
      draftInput: banner.rawText,
      clipboardBanner: null,
      ...nextState
    }, () => this.goToParse());
  },

  dismissClipboard() {
    if (this.data.clipboardBanner) {
      storage.set('lastClipboardLink', this.data.clipboardBanner.url);
    }
    this.setData({ clipboardBanner: null });
  },

  pasteFromClipboard() {
    wx.getClipboardData({
      success: (res) => {
        const content = (res.data || '').trim();
        if (!content) {
          wx.showToast({ title: '剪贴板为空', icon: 'none' });
          return;
        }
        const nextState = computeDetectState(content);
        this.setData({
          draftInput: content,
          clipboardBanner: null,
          ...nextState
        });
      }
    });
  },

  loadRecentItems() {
    const history = storage.get('parseHistory', []);
    const taskResults = getParseTasks()
      .filter((item) => item.status === 'success')
      .slice(0, 10)
      .map((task) => getParseTaskResult(task.id))
      .filter(Boolean)
      .map((resultData) => ({
        id: resultData.meta?.taskId || resultData.meta?.sourceUrl || `${Date.now()}_${Math.random()}`,
        title: resultData.title || '未命名素材',
        cover: resultData.photo || this.data.fallbackCover,
        type: resultData.downurl ? 'video' : 'image',
        url: resultData.videourl || resultData.pics?.[0] || '',
        downurl: resultData.downurl || '',
        pics: resultData.pics || [],
        meta: resultData.meta || {},
        createdAt: resultData.meta?.parsedAt || new Date().toISOString()
      }));

    this.setData({
      recentItems: buildRecentItems(history, taskResults, this.data.fallbackCover)
    });
  },

  onCoverError(e) {
    const index = e.currentTarget.dataset.index;
    if (index == null || !this.data.recentItems[index]) return;
    this.setData({ [`recentItems[${index}].cover`]: this.data.fallbackCover });
  },

  onInput(e) {
    const val = e.detail.value || '';
    this.setData({
      draftInput: val,
      ...computeDetectState(val)
    });
  },

  clearInput() {
    this.setData({
      draftInput: '',
      ...computeDetectState('')
    });
  },

  goToBatch() {
    const input = (this.data.draftInput || '').trim();
    const query = input ? `?input=${encodeURIComponent(input)}` : '';
    wx.navigateTo({ url: `/pages/batch/batch${query}` });
  },

  openRetentionEntry(e) {
    const url = e.currentTarget.dataset.url;
    const key = e.currentTarget.dataset.key || 'home_retention';
    if (!url) return;
    track('tool_use', { tool: key, route: 'home_retention', ok: true });
    wx.navigateTo({ url });
  },

  subscribeDailyRemind() {
    requestSubscribe('brief');
  },

  goToParse() {
    const input = (this.data.draftInput || '').trim();
    if (!input) {
      wx.showToast({ title: '请先粘贴分享链接', icon: 'none' });
      return;
    }

    const links = extractSupportedLinks(input);
    if (links.length > 1) {
      wx.navigateTo({
        url: `/pages/batch/batch?input=${encodeURIComponent(input)}`
      });
      return;
    }

    wx.navigateTo({
      url: `/pages/video/video?input=${encodeURIComponent(input)}`
    });
  },

  openRecent(e) {
    const { id, url } = e.currentTarget.dataset;
    const history = storage.get('parseHistory', []);
    const historyTarget = history.find((item) => item.id === id || item.url === url);

    if (historyTarget) {
      const taskResult = historyTarget.meta?.taskId ? getParseTaskResult(historyTarget.meta.taskId) : null;
      const resultData = taskResult || buildResultDataFromItem(historyTarget, this.data.fallbackCover);
      wx.navigateTo({
        url: `/pages/video/video?data=${encodeURIComponent(JSON.stringify(resultData))}`
      });
      return;
    }

    const task = getParseTasks().find((item) => item.id === id || item.url === url);
    if (!task) return;

    const taskResult = getParseTaskResult(task.id);
    if (taskResult) {
      wx.navigateTo({
        url: `/pages/video/video?data=${encodeURIComponent(JSON.stringify(taskResult))}`
      });
      return;
    }

    wx.navigateTo({
      url: `/pages/video/video?input=${encodeURIComponent(task.rawInput || task.url || '')}`
    });
  },

  openPlatformSheet() {
    this.setData({ showPlatformSheet: true });
  },

  closePlatformSheet() {
    this.setData({ showPlatformSheet: false });
  },

  noop() {},

  goToLibrary() {
    wx.switchTab({ url: '/pages/kj/kj' });
  },

  toggleFaq(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({
      faqs: this.data.faqs.map((item) => (
        item.id === id ? { ...item, open: !item.open } : item
      ))
    });
  },

  goToTools() {
    wx.switchTab({ url: '/pages/tools/tools' });
  },

  openHotTool(e) {
    const { url, key } = e.currentTarget.dataset;
    if (key) {
      track('tool_use', { tool: key, route: 'home_grid', ok: true });
    }
    if (url) wx.navigateTo({ url });
  },

  onShareAppMessage() {
    return {
      title: '无水印视频提取，粘贴链接一键保存原片与BGM',
      path: '/pages/home/home'
    };
  }
});
