const storage = require('../../utils/safe-storage');
const adQuota = require('../../utils/ad-quota');
const { inferPlatformLabelFromUrl, detectPlatform } = require('../../utils/parse-link');
const { parseVideo, inferFailureReason } = require('../../utils/parse-runner');
const { track, trackFail, trackPageView, trackAction } = require('../../utils/track');
const { tryRenewSubscribe } = require('../../utils/growth');
const auth = require('../../utils/auth');
const inspiration = require('../../utils/inspiration-store');
const api = require('../../config/api');

function formatDateTime(dateString) {
  if (!dateString) return '刚刚';
  const date = new Date(dateString);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hour = `${date.getHours()}`.padStart(2, '0');
  const minute = `${date.getMinutes()}`.padStart(2, '0');
  return `${month}月${day}日 ${hour}:${minute}`;
}

function formatCacheLabel(cacheUntil) {
  if (!cacheUntil) return '本次会话';
  const diff = new Date(cacheUntil).getTime() - Date.now();
  if (diff <= 0) return '缓存已过期';

  const hours = Math.floor(diff / 3600000);
  const minutes = Math.ceil((diff % 3600000) / 60000);
  return hours > 0 ? `约 ${hours}小时${minutes}分钟` : `约 ${minutes}分钟`;
}

function buildResultMeta(resultData) {
  const meta = resultData.meta || {};
  const sourceUrl = meta.sourceUrl || resultData.videourl || resultData.pics?.[0] || '';
  return {
    ...meta,
    sourceUrl,
    platformLabel: meta.platformLabel || inferPlatformLabelFromUrl(sourceUrl),
    typeLabel: meta.typeLabel || (resultData.downurl ? '无水印视频' : '无水印图集'),
    routeLabel: meta.routeLabel || '主线路',
    parsedAt: meta.parsedAt || new Date().toISOString(),
    cacheUntil: meta.cacheUntil || new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    complianceNote: meta.complianceNote || '仅用于个人学习与备份，禁止商用侵权'
  };
}

function buildSummaryItems(resultData, meta) {
  return [
    { label: '平台来源', value: meta.platformLabel },
    { label: '内容类型', value: meta.typeLabel },
    { label: '解析线路', value: meta.routeLabel },
    { label: '解析时间', value: formatDateTime(meta.parsedAt) }
  ];
}

// 互动数据格式化：过万显示 x.x万
function formatCount(value) {
  if (value == null) return '';
  if (value >= 10000) return `${(value / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  return String(value);
}

// 发布时间：douyin 是 epoch 秒，兼容毫秒时间戳与日期字符串
function formatPostTime(createTime) {
  if (!createTime) return '';
  const num = Number(createTime);
  const date = num > 0 ? new Date(num < 1e12 ? num * 1000 : num) : new Date(createTime);
  if (isNaN(date.getTime())) return '';
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

// 内容信息卡：作者/发布时间/互动数据/话题标签，只有后端真实返回的才展示
function buildContentInfo(resultData) {
  const content = resultData.content || {};
  const stats = content.stats || {};
  const statItems = [];
  if (stats.digg != null) statItems.push({ label: '赞', value: formatCount(stats.digg) });
  if (stats.comment != null) statItems.push({ label: '评论', value: formatCount(stats.comment) });
  if (stats.collect != null) statItems.push({ label: '收藏', value: formatCount(stats.collect) });
  if (stats.share != null) statItems.push({ label: '分享', value: formatCount(stats.share) });
  if (stats.view != null) statItems.push({ label: '播放', value: formatCount(stats.view) });

  return {
    ...content,
    authorInitial: (content.authorName || '').slice(0, 1) || '?',
    postTime: formatPostTime(content.createTime),
    statItems,
    descLong: (content.desc || '').length > 60
  };
}

function buildResourceNotes(resultData, meta) {
  const notes = [
    `缓存有效期：${formatCacheLabel(meta.cacheUntil)}`,
    `合规说明：${meta.complianceNote}`
  ];

  if (resultData.downurl) {
    notes.unshift('当前结果包含无水印直链，并支持封面单独保存；保存失败时可复制来源链接做浏览器兜底');
  } else {
    notes.unshift(`当前结果包含 ${resultData.pics?.length || 0} 张高清原图，可单张保存、复制当前图链接或整组导出`);
  }

  return notes;
}

function buildProxyImageUrl(url) {
  return `${api.downloadImage}?url=${encodeURIComponent(url)}`;
}

function getPreferredVideoDownloadUrl(resultData) {
  const durlList = resultData?.extra?.playurl?.durl || [];
  const directUrl = durlList[0]?.url;
  const raw = directUrl || resultData?.downurl || '';
  if (/bilivideo\.com|hdslb\.com/i.test(raw) && !raw.includes('/api/video/download_video') && api.downloadVideo) {
    return `${api.downloadVideo}?url=${encodeURIComponent(raw)}`;
  }
  return raw;
}

Page({
  data: {
    resultData: null,
    quickTools: [],
    parseState: 'idle',
    parseMessage: '',
    failureReason: '',
    pendingInput: '',
    activeTab: 'video',
    transcriptLoading: false,
    transcriptError: '',
    transcriptSegments: [],
    transcriptText: '',
    selectedCueCount: 0,
    selectedCueDuration: '0.0',
    clipRunning: false,
    clippedVideoUrl: '',
    storyboardLoading: false,
    storyboardError: '',
    storyboardUrl: '',
    livePlayMode: false,
    currentLiveVideoUrl: '',
    liveGifRunning: false,
    commentsLoading: false,
    commentsError: '',
    hotComments: [],
    showCopyDrawer: false,
    copyStruct: { title: '', cleanBody: '', hashtags: [] },
    showBgmDrawer: false,
    bgmMode: 'full',
    bgmTitle: '',
    bgmUrl: '',
    bgmRunning: false,
    bgmPlaying: false,
    hasWatchedAd: false,
    adWatchedTimestamp: null,
    currentAction: null,
    adUnitId: '',
    bannerAdUnitId: '',
    fromShare: false,
    isFavorite: false,
    resultMeta: null,
    // 空结构兜底：resultData 先渲染、contentInfo 后置的间隙里 WXML 不访问 null
    contentInfo: { hashtags: [], statItems: [], authorName: '', authorAvatar: '', authorInitial: '', desc: '', descLong: false },
    descExpanded: false,
    summaryItems: [],
    resourceNotes: [],
    currentPicIndex: 0,
    selectedPicFlags: [],
    selectedPicCount: 0,
    quotaSummary: adQuota.getQuotaSummary(),
    downloadList: [
      'https://49-79-134-222.volcsiriusbd.com',
      'https://ali-ky.video.yximgs.com',
      'https://alimov2.a.kwimgs.com',
      'https://alimov2.a.yximgs.com',
      'https://apd-4af61a075495b237b2cebd02a8b452de.v.smtcdns.com',
      'https://apd-dab9ae12dbdc8420779f283f9f3d368b.v.smtcdns.com',
      'https://baikevideo.cdn.bcebos.com',
      'https://bd-video.izuiyou.com',
      'https://bdmov.a.yximgs.com',
      'https://bizsec-auth.alicdn.com',
      'https://ci.xiaohongshu.com',
      'https://cloud.video.taobao.com',
      'https://cn-ahwh-ct-01-02.bilivideo.com',
      'https://cn-sccd-ct-01-20.bilivideo.com',
      'https://cn-sccd-ct-01-22.bilivideo.com',
      'https://cn-scya-ct-01-04.bilivideo.com',
      'https://daren-auth.alicdn.com',
      'https://f.us.sinaimg.cn',
      'https://f.video.weibocdn.com',
      'https://fb.video.weibocdn.com',
      'https://fvdcdn.cp63.ott.cibntv.net',
      'https://guangguang.cloudvideocdn.taobao.com',
      'https://hwvideo.izuiyou.com',
      'https://img.alicdn.com',
      'https://jsmov2.a.yximgs.com',
      'https://jsmov3.a.yximgs.com',
      'https://jsy.izuiyou.com',
      'https://jvod.300hu.com',
      'https://live-segment.cloudvideocdn.taobao.com',
      'https://live.video.weibocdn.com',
      'https://love.srvv.cn',
      'https://m.video.weibocdn.com',
      'https://mpvideo.qpic.cn',
      'https://music.163.com',
      'https://o1.a.88cdn.com',
      'https://o3.a.88cdn.com',
      'https://p1.a.yximgs.com',
      'https://p2.a.yximgs.com',
      'https://p26-sign.douyinpic.com',
      'https://p3-sign.douyinpic.com',
      'https://p3.a.yximgs.com',
      'https://p4.a.yximgs.com',
      'https://p5.a.yximgs.com',
      'https://p9-sign.douyinpic.com',
      'https://p97-sign.douyinpic.com',
      'https://q.weishi.qq.com',
      'https://qsy.ludeqi.com',
      'https://shortv.cdp.qq.com',
      'https://sns-img-qc.xhscdn.com',
      'https://sns-video-hw.xhscdn.com',
      'https://store.xiaohongshu.com',
      'https://tb-video.bdstatic.com',
      'https://tbm-auth.alicdn.com',
      'https://tbvideo.ixiaochuan.cn',
      'https://tx-safety-video.acfun.cn',
      'https://tx.stream.kg.qq.com',
      'https://tx2.a.kwimgs.com',
      'https://txmov2.a.kwimgs.com',
      'https://txmov2.a.yximgs.com',
      'https://txzuiyou.izuiyou.com',
      'https://upmov.a.kwimgs.com',
      'https://upos-sz-mirror08c.bilivideo.com',
      'https://upos-sz-mirrorali.bilivideo.com',
      'https://upos-sz-mirrorcos.bilivideo.com',
      'https://upos-sz-mirrorhw.bilivideo.com',
      'https://v.weishi.qq.com',
      'https://v.xiaohongshu.com',
      'https://v1-cold.douyinvod.com',
      'https://v1.douyinvod.com',
      'https://v11-cold.douyinvod.com',
      'https://v11-x.douyinvod.com',
      'https://v11.douyinvod.com',
      'https://v13-b.douyinvod.com',
      'https://v26-cdn-tos.ppxvod.com',
      'https://v26-cold.douyinvod.com',
      'https://v26-default.365yg.com',
      'https://v26-default.ixigua.com',
      'https://v26-jianying.vlabvod.com',
      'https://v26-web.douyinvod.com',
      'https://v26.douyinvod.com',
      'https://v26.huoshanvod.com',
      'https://v27-cold.douyinvod.com',
      'https://v27.douyinvod.com',
      'https://v3-a.huoshanvod.com',
      'https://v3-b.douyinvod.com',
      'https://v3-c.douyinvod.com',
      'https://v3-d.douyinvod.com',
      'https://v3-default.ixigua.com',
      'https://v3-jianying.vlabvod.com',
      'https://v3-web.douyinvod.com',
      'https://v3-xg-web-pc.ixigua.com',
      'https://v3.douyinvod.com',
      'https://v5-cold.douyinvod.com',
      'https://v5-colda.douyinvod.com',
      'https://v5-colde.douyinvod.com',
      'https://v5-coldf.douyinvod.com',
      'https://v5-coldg.douyinvod.com',
      'https://v5-coldh.douyinvod.com',
      'https://v5-coldj.douyinvod.com',
      'https://v5-coldp.douyinvod.com',
      'https://v5-coldy.douyinvod.com',
      'https://v5-j.douyinvod.com',
      'https://v5-re-un803.douyinvod.com',
      'https://v5.douyinvod.com',
      'https://v6-cold-nxyd.douyinvod.com',
      'https://v6-default.ixigua.com',
      'https://v6-jianying.vlabvod.com',
      'https://v6-x.douyinvod.com',
      'https://v6.douyinvod.com',
      'https://v83-017.douyinvod.com',
      'https://v9-cold.douyinvod.com',
      'https://v9-cold1.douyinvod.com',
      'https://v9-default.ixigua.com',
      'https://v9-jianying.vlabvod.com',
      'https://v9-z.douyinvod.com',
      'https://v9.douyinvod.com',
      'https://v9.huoshanvod.com',
      'https://v95.douyinvod.com',
      'https://v99.douyinvod.com',
      'https://vali-ugc.cp31.ott.cibntv.net',
      'https://vali01.cp31.ott.cibntv.net',
      'https://vd2.bdstatic.com',
      'https://vd3.bdstatic.com',
      'https://vd4.bdstatic.com',
      'https://vdse.bdstatic.com',
      'https://video-extract.qingdou.vip',
      'https://video.dispatch.tc.qq.com',
      'https://video.izuiyou.com',
      'https://video4.pddpic.com',
      'https://videocdn.poizon.com',
      'https://xianyu-video.alicdn.com',
      'https://xx1.video.xiuxiustatic.com',
      'https://v93.douyinvod.com',
      'https://v5-che.douyinvod.com',
      'https://v6-qos-hourly.douyinvod.com',
      'https://v26-che.douyinvod.com',
      'https://v6-cold.douyinvod.com',
      'https://v83-x.douyinvod.com',
      'https://v5-coldb.douyinvod.com',
      'https://v3-z.douyinvod.com',
      'https://v1-x.douyinvod.com',
      'https://v6-ab-e1.douyinvod.com',
      'https://v5-abtest.douyinvod.com',
      'https://v9-che.douyinvod.com',
      'https://v83-y.douyinvod.com',
      'https://v5-litea.douyinvod.com',
      'https://v3-che.douyinvod.com',
      'https://v29-cold.douyinvod.com',
      'https://v5-lite.douyinvod.com',
      'https://v29-qos-control.douyinvod.com',
      'https://v5-gdgz.douyinvod.com',
      'https://v5-ttcp-a.douyinvod.com',
      'https://v3-b.douyinvod.com',
      'https://v9-z-qos-control.douyinvod.com',
      'https://v9-x-qos-hourly.douyinvod.com',
      'https://v9-chc.douyinvod.com',
      'https://v9-qos-hourly.douyinvod.com',
      'https://v5-ttcp-b.douyinvod.com',
      'https://v6-z-qos-control.douyinvod.com',
      'https://v5-dlyd.douyinvod.com',
      'https://v5-coldy.douyinvod.com',
      'https://v3-c.douyinvod.com',
      'https://v5-jbwl.douyinvod.com',
      'https://v26-0015c002.douyinvod.com',
      'https://v5-gdwy.douyinvod.com',
      'https://v3-d.douyinvod.com',
      'https://v3-p.douyinvod.com',
      'https://v5-gdhy.douyinvod.com',
      'https://v26-cold.douyinvod.com',
      'https://v5-lite-a.douyinvod.com',
      'https://v5-i.douyinvod.com',
      'https://v5-g.douyinvod.com',
      'https://v26-qos-daily.douyinvod.com',
      'https://v16m-default.tiktokcdn.com'
    ], // 你的小程序合法 download 列表
  },

  onLoad: function (options) {
    const hasWatchedAd = storage.get('hasWatchedAd');
    const adWatchedTimestamp = storage.get('adWatchedTimestamp');

    this.setData({
      hasWatchedAd: !!hasWatchedAd,
      adWatchedTimestamp: adWatchedTimestamp || null,
      currentPicIndex: 0,
      fromShare: options.from === 'share'
    });

    // 读取输入，决定进页面后做什么
    let inputFromOptions = '';
    if (options.input) {
      try { inputFromOptions = decodeURIComponent(options.input); } catch (e) { console.error('读取输入失败:', e); }
    }
    const hasResultData = !!options.data;

    // 从本地配置读取广告位 ID
    if (api.adUnitId) {
      this.setData({ adUnitId: api.adUnitId });
    }
    if (api.bannerAdUnitId) {
      this.setData({ bannerAdUnitId: api.bannerAdUnitId });
    }

    // 直接触发解析或回看（不再等待远程配置）
    if (hasResultData) {
      try {
        const resultData = JSON.parse(decodeURIComponent(options.data));
        const cacheUntil = resultData?.meta?.cacheUntil ? Date.parse(resultData.meta.cacheUntil) : 0;
        if (cacheUntil && Date.now() > cacheUntil && resultData.videourl) {
          this.runParse(resultData.videourl);
          return;
        }
        this.applyResultData(resultData);
      } catch (error) {
        console.error('解析结果数据失败:', error);
      }
    } else if (inputFromOptions) {
      this.runParse(inputFromOptions);
    }
  },

  runParse(input) {
    this.setData({
      parseState: 'loading',
      parseMessage: '正在解析...',
      failureReason: '',
      resultData: null,
      pendingInput: input
    });

    // 直接调用解析（配置已写死，无需远程拉取）
    parseVideo(input)
      .then((resultData) => {
        this.applyResultData(resultData);
        this.setData({ parseState: 'success', parseMessage: '解析完成' });
      })
      .catch((error) => {
        const failureReason = inferFailureReason(error);
        this.setData({
          parseState: 'failed',
          parseMessage: '解析未完成',
          failureReason
        });
      });
  },

  retryParse() {
    if (this.data.pendingInput) {
      this.runParse(this.data.pendingInput);
    }
  },

  applyResultData(resultData) {
    if (resultData.photo && /^http:\/\//i.test(resultData.photo)) {
      resultData.photo = resultData.photo.replace(/^http:\/\//i, 'https://');
    }
    if (resultData.downurl && /bilivideo\.com|hdslb\.com/i.test(resultData.downurl) && !resultData.downurl.includes('/api/video/download_video') && api.downloadVideo) {
      resultData.downurl = `${api.downloadVideo}?url=${encodeURIComponent(resultData.downurl)}`;
    }
    const pics = resultData.pics || [];
    const quickTools = pics.length
      ? [
          { id: 'images_to_video', name: '图集转视频', page: 'images-to-video' },
          { id: 'grid', name: '九宫格切图', page: 'video-tool' },
          { id: 'image_stitch', name: '拼长图', page: 'image-tool' },
          { id: 'image_collage', name: '模板拼贴', page: 'image-tool' },
          { id: 'image_compress', name: '图片压缩', page: 'image-tool' }
        ]
      : [
          { id: 'subtitle_extract', name: '提取台词字幕', page: 'subtitle-extract' },
          { id: 'remix_bgm', name: '换配乐 BGM', page: 'remix-bgm' },
          { id: 'storyboard', name: '分镜拉片图', page: 'storyboard' },
          { id: 'dedup', name: '五维二创优化', page: 'dedup' },
          { id: 'compress', name: '24MB 压缩', page: 'video-tool' },
          { id: 'clip', name: '裁剪片段', page: 'video-tool' },
          { id: 'gif', name: '转 GIF', page: 'video-tool' }
        ];

    const selectedPicFlags = pics.map(() => true);
    const liveVideos = resultData.liveVideos || [];
    const firstLive = liveVideos[0] || '';
    this.setData({
      resultData,
      currentPicIndex: 0,
      livePlayMode: Boolean(firstLive),
      currentLiveVideoUrl: firstLive,
      quickTools,
      selectedPicFlags,
      selectedPicCount: pics.length,
      hotComments: [],
      commentsError: '',
      activeTab: 'video',
      quotaSummary: adQuota.getQuotaSummary()
    });
    this.prepareResultState(resultData);
    this.saveToHistory(resultData);
    this.checkFavoriteStatus(resultData);
  },

  onVideoError() {
    const raw = this.data.resultData?.downurl || '';
    if (!raw || raw.includes('/api/video/download_video') || !api.downloadVideo) return;
    // 直链（如 v26-web.douyinvod.com）触发 403 时自动切换服务端代理播放
    this.setData({
      'resultData.downurl': `${api.downloadVideo}?url=${encodeURIComponent(raw)}`
    });
  },

  selectPicThumb(e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (!Number.isNaN(idx)) {
      const liveUrl = (this.data.resultData?.liveVideos || [])[idx] || '';
      this.setData({
        currentPicIndex: idx,
        currentLiveVideoUrl: liveUrl,
        livePlayMode: Boolean(liveUrl)
      });
    }
  },

  togglePicSelect(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const flags = (this.data.selectedPicFlags || []).slice();
    if (idx < 0 || idx >= flags.length) return;
    flags[idx] = !flags[idx];
    const count = flags.filter(Boolean).length;
    this.setData({ selectedPicFlags: flags, selectedPicCount: count });
  },

  toggleSelectAllPics() {
    const flags = this.data.selectedPicFlags || [];
    const allOn = flags.length > 0 && flags.every(Boolean);
    const next = flags.map(() => !allOn);
    this.setData({ selectedPicFlags: next, selectedPicCount: allOn ? 0 : next.length });
  },

  onFailedInput(e) {
    this.setData({ pendingInput: e.detail.value || '' });
  },

  pasteFailedInput() {
    wx.getClipboardData({
      success: (res) => {
        const text = (res.data || '').trim();
        if (text) this.setData({ pendingInput: text });
      }
    });
  },

  goReportFailed() {
    wx.navigateTo({ url: '/pages/about/complaint/complaint' });
  },

  goExtractBgm() {
    const resultData = this.data.resultData || {};
    const sourceUrl = resultData.videourl || this.data.resultMeta?.sourceUrl || '';
    if (!sourceUrl && !resultData.downurl) {
      wx.showToast({ title: '缺少来源链接', icon: 'none' });
      return;
    }
    const musicInfo = resultData.musicInfo || {};
    this.setData({
      showBgmDrawer: true,
      bgmMode: 'full',
      bgmTitle: musicInfo.title ? `原声：${musicInfo.title}` : '原声 BGM 截取直发',
      bgmUrl: musicInfo.url || '',
      bgmRunning: false,
      bgmPlaying: false
    });
  },

  // 结果页快捷工具入口：把原分享链接带给工具页复用
  goVideoTool(e) {
    const resultData = this.data.resultData;
    if (!resultData) return;

    const toolId = e.currentTarget.dataset.id;
    const targetPage = e.currentTarget.dataset.page || 'video-tool';
    if (targetPage === 'images-to-video') {
      const pics = resultData.pics || [];
      if (pics.length < 2) {
        wx.showToast({ title: '图集需至少 2 张图片', icon: 'none' });
        return;
      }
      try { wx.setStorageSync('pendingAlbumToVideoUrls', pics.slice(0, 9)); } catch (err) {}
      wx.navigateTo({ url: '/pages/tools/images-to-video?from=parse_album' });
      return;
    }
    if (targetPage === 'remix-bgm') {
      const rawUrl = resultData.videourl || '';
      wx.navigateTo({ url: `/pages/tools/remix-bgm?url=${encodeURIComponent(rawUrl)}` });
      return;
    }
    if (targetPage === 'image-tool') {
      wx.navigateTo({ url: `/pages/tools/image-tool?tool=${toolId}` });
      return;
    }
    const sourceUrl = resultData.videourl || resultData.pics?.[0] || '';
    if (!sourceUrl) {
      wx.showToast({ title: '缺少来源链接', icon: 'none' });
      return;
    }
    if (targetPage === 'storyboard' || targetPage === 'dedup' || targetPage === 'subtitle-extract') {
      const targetRoute = targetPage === 'storyboard'
        ? '/pages/tools/storyboard'
        : (targetPage === 'dedup' ? '/pages/tools/dedup' : '/pages/tools/subtitle-extract');
      wx.navigateTo({
        url: `${targetRoute}?url=${encodeURIComponent(sourceUrl)}&title=${encodeURIComponent((resultData.title || '').slice(0, 24))}`
      });
      return;
    }

    wx.navigateTo({
      url: `/pages/tools/video-tool?tool=${toolId}&url=${encodeURIComponent(sourceUrl)}`
    });
  },

  confirmAdWatch: function (e) {
    const action = e.currentTarget.dataset.action;
    if (!this.data.adUnitId) {
      this.setData({ currentAction: action });
      this.handleAction();
      return;
    }

    // 阶梯免费 + 激励配额：每日免费 3 次 + 激励奖励额度
    if (adQuota.hasAvailableQuota()) {
      const nextQuota = adQuota.consumeQuota(1);
      this.setData({ currentAction: action, quotaSummary: nextQuota });
      this.handleAction();
      return;
    }

    wx.showModal({
      title: '免费额度已用完',
      content: `观看一段激励视频，即可立即解锁 ${adQuota.AD_REWARD_CREDITS} 次无水印保存额度`,
      confirmText: '观看解锁',
      success: (res) => {
        if (res.confirm) {
          this.setData({ currentAction: action });
          this.watchAd(() => {
            adQuota.grantAdReward(adQuota.AD_REWARD_CREDITS);
            const nextQuota = adQuota.consumeQuota(1);
            this.setData({ quotaSummary: nextQuota });
            this.handleAction();
          });
        }
      }
    });
  },

  handleAction: function () {
    switch (this.data.currentAction) {
      case 'copyTitle':
        this.onCopyTitle();
        break;
      case 'copySource':
        this.onCopySource();
        break;
      case 'copyLink':
        this.onCopyLink();
        break;
      case 'downloadVideo':
        this.onDownloadVideo();
        break;
      case 'downloadCover':
        this.onDownloadCover();
        break;
      case 'copyCurrentPic':
        this.onCopyCurrentPic();
        break;
      case 'downloadCurrentPic':
        this.onDownloadCurrentPic();
        break;
      case 'downloadAllPics':
        this.onDownloadAllPics();
        break;
      default:
        break;
    }
  },

  prepareResultState(resultData) {
    const resultMeta = buildResultMeta(resultData);
    this.setData({
      currentPicIndex: 0,
      resultMeta,
      contentInfo: buildContentInfo(resultData),
      descExpanded: false,
      summaryItems: buildSummaryItems(resultData, resultMeta),
      resourceNotes: buildResourceNotes(resultData, resultMeta)
    });
  },

  watchAd: function (callback) {
    wx.showLoading({
      title: '加载广告中...'
    });

    var log = wx.getRealtimeLogManager ? wx.getRealtimeLogManager() : null
    log?.info?.apply(log, ['开始加载广告,广告id：', this.data.adUnitId])

    if (!wx.createRewardedVideoAd) {
      log?.info?.apply(log, ['广告组件不支持，跳过广告开始解析视频。广告id：', this.data.adUnitId])
      callback();
      return;
    }
    const videoAd = wx.createRewardedVideoAd({
      adUnitId: this.data.adUnitId // 使用从请求得到的广告单元 ID
    });

    videoAd.onLoad(() => {
      log?.info?.apply(log, ['广告加载完毕。广告id：', this.data.adUnitId])
    })

    videoAd.onError((err) => {
      wx.hideLoading();
      log?.error?.apply(log, ['激励视频光告加载失败。广告id：', this.data.adUnitId, err])
      wx.showToast({
        title: '广告拉取失败，请稍后重试',
        icon: 'none'
      });
    })

    videoAd.show()
      .then(() => {
        wx.hideLoading();
        log?.info?.apply(log, ['加载广告完毕，开始显示广告视频'])
      })
      .catch(err => {
        log?.error.apply(log, ['加载广告失败,失败重试', this.data.adUnitId, err])
        // 失败重试
        videoAd.load()
          .then(() => {
            wx.hideLoading();
            log?.info?.apply(log, ['重试拉取广告成功'])
            videoAd.show()
          })
          .catch(err => {
            wx.hideLoading();
            log?.error?.apply(log, ['重试拉取广告失败', err])
            console.error('激励视频 广告显示失败', err);
            wx.showToast({
              title: '广告加载失败，请稍后重试',
              icon: 'none'
            });
          })
      });

    videoAd.onClose((status) => {
      if (status && status.isEnded) {
        const currentTime = new Date().getTime();
        log?.info.apply(log, ['广告观看完毕，开始解析视频', status, currentTime])
        storage.set('hasWatchedAd', true);
        storage.set('adWatchedTimestamp', currentTime);
        this.setData({
          hasWatchedAd: true,
          adWatchedTimestamp: currentTime
        });
        callback();
      } else {
        wx.showToast({
          title: '观看完整广告才能继续操作',
          icon: 'none'
        });
      }
    });
  },

  buildBrowserDownloadUrl(rawUrl) {
    const safe = this.ensureSafeDownloadUrl(rawUrl);
    if (!safe) return '';
    if (safe.includes('/api/video/download_video')) {
      return safe.includes('dl=1') ? safe : `${safe}&dl=1`;
    }
    return safe;
  },

  onCopyLink: function () {
    const rawUrl = getPreferredVideoDownloadUrl(this.data.resultData) || (this.data.resultData && this.data.resultData.downurl) || '';
    const browserUrl = this.buildBrowserDownloadUrl(rawUrl);
    if (!browserUrl) {
      wx.showToast({ title: '暂无可复制的视频链接', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: browserUrl,
      success: () => {
        track('tool_use', { tool: 'result_copy_link', platform: this.data.resultMeta?.platform || '', ok: true });
        wx.showToast({
          title: '已复制浏览器下载直链，粘贴到浏览器即可下载',
          icon: 'none',
          duration: 3000
        });
      }
    });
  },

  onCopySource: function () {
    const sourceUrl = this.data.resultMeta?.sourceUrl || this.data.resultData?.videourl || '';
    if (!sourceUrl) return;

    wx.setClipboardData({
      data: sourceUrl,
      success: () => {
        wx.showToast({
          title: '来源链接已复制',
          icon: 'success'
        });
      }
    });
  },

  onCopyTitle: function () {
    wx.setClipboardData({
      data: this.data.resultData.title,
      success: () => {
        wx.showToast({
          title: '标题已复制',
          icon: 'success'
        });
      }
    });
  },

  getCurrentPicUrl() {
    const pics = this.data.resultData?.pics || [];
    return pics[this.data.currentPicIndex] || pics[0] || '';
  },

  saveImageByUrl(url, successTitle = '保存成功') {
    if (!url) {
      wx.showToast({ title: '当前没有可保存图片', icon: 'none' });
      return;
    }

    if (/^(wxfile|http:\/\/tmp\/|https:\/\/tmp\/|file:)/i.test(url) || /^[A-Za-z]:\\/.test(url)) {
      wx.saveImageToPhotosAlbum({
        filePath: url,
        success: () => {
          track('save_ok', { tool: 'video_image' });
          wx.showToast({ title: successTitle, icon: 'success' });
        },
        fail: (err) => {
          trackFail('save_fail', 'video_image', err);
          wx.showToast({ title: '保存失败', icon: 'none' });
        }
      });
      return;
    }

    wx.showLoading({
      title: '准备保存...'
    });

    wx.downloadFile({
      url: buildProxyImageUrl(url),
      success: (res) => {
        if (res.statusCode !== 200) {
          wx.hideLoading();
          trackFail('save_fail', 'video_image', `download status ${res.statusCode}`);
          wx.showToast({ title: '下载图片失败', icon: 'none' });
          return;
        }

        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: () => {
            wx.hideLoading();
            track('save_ok', { tool: 'video_image' });
            wx.showToast({ title: successTitle, icon: 'success' });
          },
          fail: (err) => {
            wx.hideLoading();
            trackFail('save_fail', 'video_image', err);
            wx.showToast({ title: '保存失败', icon: 'none' });
          }
        });
      },
      fail: (err) => {
        wx.hideLoading();
        trackFail('save_fail', 'video_image', err);
        wx.showToast({ title: '下载图片失败', icon: 'none' });
      }
    });
  },

  // 复制文案：打开结构化文案 × 话题标签拆解抽屉（支持标题/纯净正文/独立标签分块复制）
  openDocExtract() {
    const resultData = this.data.resultData || {};
    const content = resultData.content || {};
    const rawDesc = content.desc || resultData.title || '';
    const noteTitle = resultData.noteTitle && resultData.noteTitle !== rawDesc ? resultData.noteTitle : '';
    const hashtags = content.hashtags || [];
    const cleanBody = rawDesc
      .replace(/#[^#\s]+(\[话题\])?#?/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || rawDesc;

    if (!rawDesc && !noteTitle) {
      wx.showToast({ title: '没有可复制的文案', icon: 'none' });
      return;
    }

    this.setData({
      showCopyDrawer: true,
      copyStruct: {
        title: noteTitle,
        cleanBody,
        fullText: noteTitle ? `${noteTitle}\n${rawDesc}` : rawDesc,
        hashtags
      }
    });
  },

  copyHashtag(e) {
    const tag = e.currentTarget.dataset.tag;
    if (!tag) return;
    wx.setClipboardData({
      data: `#${tag} `,
      success: () => wx.showToast({ title: '标签已复制', icon: 'success' })
    });
  },

  toggleDescExpand() {
    this.setData({ descExpanded: !this.data.descExpanded });
  },

  // 作者头像同样是平台签名 URL，历史记录里的必然过期，失败后退回首字占位
  onAuthorAvatarError() {
    if (this.data.contentInfo && this.data.contentInfo.authorAvatar) {
      this.setData({ 'contentInfo.authorAvatar': '' });
    }
  },

  onPreviewCover() {
    const coverUrl = this.data.resultData?.photo || '';
    if (!coverUrl) return;

    wx.previewImage({
      current: coverUrl,
      urls: [coverUrl]
    });
  },

  // 封面防盗链/签名过期加载失败 → 换本地占位图
  onCoverError() {
    if (!this.data.resultData || !this.data.resultData.photo) return;
    this.setData({ 'resultData.photo': '/images/gfgzh.jpeg' });
  },

  // 图集大图签名过期 403 → 该张换本地占位图
  onPicError(e) {
    const index = e.currentTarget.dataset.index;
    if (index == null || !this.data.resultData || !this.data.resultData.pics) return;
    this.setData({ [`resultData.pics[${index}]`]: '/images/gfgzh.jpeg' });
  },

  onDownloadCover() {
    this.saveImageByUrl(this.data.resultData?.photo || '', '封面已保存');
  },

  onGalleryChange(e) {
    const idx = Number(e.detail.current || 0);
    const liveUrl = (this.data.resultData?.liveVideos || [])[idx] || '';
    this.setData({
      currentPicIndex: idx,
      currentLiveVideoUrl: liveUrl,
      livePlayMode: Boolean(liveUrl)
    });
  },

  onPreviewCurrentPic() {
    const pics = this.data.resultData?.pics || [];
    const current = this.getCurrentPicUrl();
    if (!pics.length || !current) return;

    wx.previewImage({
      current,
      urls: pics
    });
  },

  onCopyCurrentPic() {
    const current = this.getCurrentPicUrl();
    if (!current) {
      wx.showToast({ title: '当前没有图片链接', icon: 'none' });
      return;
    }

    wx.setClipboardData({
      data: current,
      success: () => {
        wx.showToast({ title: '当前图片链接已复制', icon: 'success' });
      }
    });
  },

  onDownloadCurrentPic() {
    const current = this.getCurrentPicUrl();
    this.saveImageByUrl(current, '当前图片已保存');
  },

  isSelfProxyUrl(url) {
    const value = String(url || '');
    if (!value) return false;
    return value.startsWith(api.toolsFileBase)
      || value.includes('/api/video/download_video')
      || value.includes('/api/download');
  },

  ensureSafeDownloadUrl(url) {
    const value = String(url || '').trim();
    if (!value) return '';
    if (this.isSelfProxyUrl(value)) return value;
    // 强制走自家合法域名流式代理，彻底规避微信 downloadFile 合法域名白名单拦截（domain_blocked）
    return `${api.downloadVideo}?url=${encodeURIComponent(value)}`;
  },

  onDownloadVideo: function () {
    tryRenewSubscribe('video_save_tap');
    let url = this.data.resultData.videourl;
    let downurl = getPreferredVideoDownloadUrl(this.data.resultData) || url;
    if (!downurl) {
      wx.showToast({ title: '暂无可下载的视频地址', icon: 'none' });
      return;
    }
    if (this.isSelfProxyUrl(downurl)) {
      this.startVideoDownload(downurl);
      return;
    }
    if (this._probingSize) return;
    this._probingSize = true;
    wx.showLoading({
      title: '准备下载...',
    });
    const apiUrl = `${api.getVideoSize}?url=${encodeURIComponent(downurl)}`;
    wx.request({
      url: apiUrl,
      method: 'GET',
      timeout: 12000,
      success: (res) => {
        wx.hideLoading();
        const videoSize = parseInt(res.data && res.data.content_length, 10) || 0;
        if (videoSize > 100 * 1024 * 1024) {
          const mb = (videoSize / (1024 * 1024)).toFixed(1);
          wx.showModal({
            title: `视频较大（约 ${mb} MB）`,
            content: '超出微信相册 100MB 直存上限。可直接压缩到 25MB 以内保存，或复制直链用手机浏览器下载原片。',
            confirmText: '压缩保存',
            cancelText: '复制直链',
            success: (mRes) => {
              if (mRes.confirm) {
                track('big_video_compress', { tool: 'compress', action: 'wx_25mb', count: Math.round(Number(mb)), ok: true });
                wx.navigateTo({
                  url: `/pages/tools/video-tool?tool=compress&quality=wx_25mb&url=${encodeURIComponent(downurl || url)}`
                });
              } else {
                wx.setClipboardData({
                  data: this.buildBrowserDownloadUrl(downurl || url),
                  success: () => wx.showToast({ title: '已复制浏览器下载直链，粘贴到浏览器即可下载', icon: 'none', duration: 3000 })
                });
              }
            }
          });
          return;
        }
        // 直连优先，失败自动静默降级自家流式代理（兼顾 CDN 满速与 0 domain_blocked）
        this.startVideoDownload(downurl);
      },
      fail: () => {
        wx.hideLoading();
        this.startVideoDownload(downurl);
      },
      complete: () => {
        this._probingSize = false;
      }
    });
  },

  startVideoDownload: function (url, opts) {
    const rawInput = String(url || '').trim();
    if (!rawInput) {
      wx.showToast({ title: '暂无可下载的视频地址', icon: 'none' });
      return;
    }
    // 下载前先暂停页面内预览播放器，避免和 downloadFile 抢占带宽
    try {
      const vCtx = wx.createVideoContext('resultVideo', this);
      if (vCtx && vCtx.pause) vCtx.pause();
    } catch (e) {}

    const forceProxy = Boolean(opts && opts.forceProxy);
    const mustProxy = this.isSelfProxyUrl(rawInput)
      || !/^https:\/\//i.test(rawInput)
      || /bilivideo\.com|hdslb\.com|tiktok|muscdn|byteoversea/i.test(rawInput);
    const useDirect = !forceProxy && !mustProxy;
    const targetUrl = useDirect ? rawInput : this.ensureSafeDownloadUrl(rawInput);

    wx.showLoading({
      title: useDirect ? '极速下载中...' : '线路加速下载中...',
    });

    var log = wx.getRealtimeLogManager ? wx.getRealtimeLogManager() : null

    const fallbackToProxy = (reasonTag) => {
      log?.info?.apply(log, ['直连降级走自家代理', reasonTag, rawInput]);
      this.startVideoDownload(rawInput, { forceProxy: true });
    };

    const showDownloadFallbackModal = (isTimeout) => {
      const rawUrl = (this.data.resultData && (getPreferredVideoDownloadUrl(this.data.resultData) || this.data.resultData.videourl)) || rawInput;
      wx.showModal({
        title: isTimeout ? '原片较大下载超时' : '视频保存未成功',
        content: '视频体积较大或当前网络波动。您可以一键压缩至 ≤24MB 极速存相册，或复制无水印直链到手机浏览器下载原片。',
        confirmText: '压缩保存',
        cancelText: '复制直链',
        success: (mRes) => {
          if (mRes.confirm && rawUrl) {
            wx.navigateTo({
              url: `/pages/tools/video-tool?tool=compress&quality=wx_25mb&url=${encodeURIComponent(rawUrl)}`
            });
          } else if (mRes.cancel && rawUrl) {
            wx.setClipboardData({
              data: this.buildBrowserDownloadUrl(rawUrl),
              success: () => {
                wx.showToast({
                  title: '已复制浏览器下载直链，粘贴到浏览器即可下载',
                  icon: 'none',
                  duration: 3500
                });
              }
            });
          }
        }
      });
    };

    const downloadTask = wx.downloadFile({
      url: targetUrl,
      timeout: useDirect ? 60000 : 180000,
      success: (res) => {
        if (res.statusCode === 200) {
          wx.hideLoading();
          log?.info?.apply(log, ['视频下载成功', useDirect ? 'direct' : 'proxy', res, targetUrl])
          saveVideo(res.tempFilePath);
        } else if (useDirect) {
          fallbackToProxy(`status_${res.statusCode}`);
        } else {
          wx.hideLoading();
          trackFail('save_fail', 'video_download', `status ${res.statusCode}`);
          showDownloadFallbackModal(false);
          log?.error?.apply(log, ['视频下载失败', res, targetUrl])
        }
      },
      fail: (err) => {
        if (useDirect) {
          fallbackToProxy((err && err.errMsg) || 'direct_fail');
          return;
        }
        wx.hideLoading(); // 在失败时也确保隐藏加载动画
        trackFail('save_fail', 'video_download', err);
        const errText = String((err && err.errMsg) || '');
        showDownloadFallbackModal(/time\s*out/i.test(errText));
        log?.error?.apply(log, ['视频下载失败，错误信息:', err])
        log?.error?.apply(log, ['视频下载失败,下载失败的 URL:', targetUrl])
      }
    });

    downloadTask.onProgressUpdate((res) => {
      if (res.progress === 100) {
        wx.hideLoading(); // 下载完成时关闭加载提示
      } else {
        wx.showLoading({
          title: `下载进度: ${res.progress}%`,
        });
      }
    });

    function saveVideo(filePath) {
      wx.getSetting({
        success(res) {
          if (res.authSetting['scope.writePhotosAlbum']) {
            // 用户已经授权访问相册
            console.log('用户已授权访问相册');
            log?.info?.apply(log, ['用户已授权访问相册', res.authSetting])
            wx.saveVideoToPhotosAlbum({
              filePath: filePath,
              success: () => {
                track('save_ok', { tool: 'video_download' });
                wx.showToast({
                  title: '视频保存成功',
                  icon: 'success'
                });
                log?.info?.apply(log, ['用户已授权访问相册,保存到相册成功', filePath])
              },
              fail: (err) => {
                trackFail('save_fail', 'video_album', err);
                wx.showToast({
                  title: '保存到相册失败',
                  icon: 'none',
                  content: err,
                });
                log?.error?.apply(log, ['保存到相册失败', err, filePath])
              }
            });
          } else {
            // 用户没有授权访问相册
            console.log('用户未授权访问相册');
            log?.info?.apply(log, ['用户未授权访问相册，准备开始让用户授权'])
            wx.authorize({
              scope: 'scope.writePhotosAlbum',
              success() {
                console.log('用户已授权访问相册');
                log?.info?.apply(log, ['用户已授权访问相册'])

                // 继续执行保存视频到相册的操作
                wx.saveVideoToPhotosAlbum({
                  filePath: filePath,
                  success: () => {
                    wx.showToast({
                      title: '视频保存成功',
                      icon: 'success'
                    });
                    log?.info?.apply(log, ['用户已授权访问相册，视频保存成功', filePath])
                  },
                  fail: (err) => {
                    wx.showToast({
                      title: '保存到相册失败',
                      icon: 'none',
                      content: err,
                    });
                    log?.error?.apply(log, ['用户已授权访问相册,保存到相册失败', err])
                  }
                });
              },
              fail(err) {
                console.log('用户拒绝授权访问相册');
                log?.error?.apply(log, ['用户拒绝授权访问相册', err])
                // 提示用户手动授权
                wx.showModal({
                  title: '授权提示',
                  content: '我们需要您授权访问相册，以便保存视频到相册。',
                  success(res) {
                    if (res.confirm) {
                      // 跳转到设置页让用户手动开启授权
                      wx.openSetting({
                        success(settingRes) {
                          if (settingRes.authSetting['scope.writePhotosAlbum']) {
                            console.log('用户已授权');
                            wx.saveVideoToPhotosAlbum({
                              filePath: filePath,
                              success: () => {
                                wx.showToast({
                                  title: '视频保存成功',
                                  icon: 'success'
                                });
                                log?.info?.apply(log, ['跳转到设置页让用户手动开启授权,用户已授权,视频保存成功'])
                              },
                              fail: (err) => {
                                wx.showToast({
                                  title: '保存到相册失败',
                                  icon: 'none',
                                  content: err,
                                });
                                log?.info?.apply(log, ['跳转到设置页让用户手动开启授权,用户已授权,保存到相册失败', err])
                              }
                            });
                          } else {
                            console.log('用户仍未授权');
                            log?.error?.apply(log, ['跳转到设置页让用户手动开启授权,用户仍未授权'])
                          }
                        }
                      });
                    }
                  }
                });
              }
            });
          }
        }
      });
    }
  },

  onDownloadAllPics: function () {
    var log = wx.getRealtimeLogManager ? wx.getRealtimeLogManager() : null
    const allPics = this.data.resultData.pics || [];
    const flags = this.data.selectedPicFlags || [];
    const pics = flags.length === allPics.length
      ? allPics.filter((_, idx) => flags[idx])
      : allPics;
    if (!pics || pics.length === 0) {
      wx.showToast({
        title: '请至少选择 1 张图片',
        icon: 'none'
      });
      log?.info.apply(log, ['没有图片可下载', pics])
      return;
    }

    wx.showLoading({
      title: '准备下载...',
    });

    const totalPics = pics.length;
    let downloadedPics = 0;

    const downloadPic = (index) => {
      if (index >= totalPics) {
        wx.hideLoading(); // 所有下载完成后隐藏加载动画
        wx.showToast({
          title: '所有图片下载完成',
          icon: 'success'
        });
        log?.info.apply(log, ['所有图片下载完成', pics])
        return;
      }

      const url = `${api.downloadImage}?url=${encodeURIComponent(pics[index])}`;
      wx.downloadFile({
        url: url,
        success: (res) => {
          if (res.statusCode === 200) {
            wx.saveImageToPhotosAlbum({
              filePath: res.tempFilePath,
              success: () => {
                downloadedPics++;
                wx.showLoading({
                  title: `下载进度: ${Math.round((downloadedPics / totalPics) * 100)}%`,
                });
                downloadPic(index + 1);
              },
              fail: (error) => {
                wx.showToast({
                  title: `图片 ${index + 1} 保存失败`,
                  icon: 'none'
                });
                log?.error.apply(log, [`图片 ${index + 1} 保存失败`, error])
                downloadPic(index + 1);
              }
            });
          } else {
            wx.showToast({
              title: `图片 ${index + 1} 下载失败`,
              icon: 'none'
            });
            log?.error.apply(log, [`图片 ${index + 1} 下载失败`])
            downloadPic(index + 1);
          }
        },
        fail: (err) => {
          wx.showToast({
            title: `图片 ${index + 1} 下载失败`,
            icon: 'none'
          });
          log?.error.apply(log, [`图片 ${index + 1} 下载失败`, err])
          downloadPic(index + 1);
        }
      });
    };

    downloadPic(0);
  },

  // 保存到历史记录
  saveToHistory: function (resultData) {
    try {
      let history = storage.get('parseHistory', []);
      
      // 创建历史记录项
      const historyItem = {
        id: Date.now().toString(),
        title: resultData.title || '未命名',
        cover: resultData.photo || '',
        type: resultData.downurl ? 'video' : 'image',
        url: resultData.videourl || resultData.pics?.[0] || '',
        downurl: resultData.downurl || '',
        pics: resultData.pics || [],
        meta: buildResultMeta(resultData),
        content: resultData.content || null,
        createdAt: new Date().toISOString(),
        favorited: false
      };

      // 检查是否已存在相同URL的记录
      const existingIndex = history.findIndex(item => item.url === historyItem.url);
      if (existingIndex !== -1) {
        // 更新现有记录的时间
        history[existingIndex].createdAt = historyItem.createdAt;
        history[existingIndex].title = historyItem.title;
        history[existingIndex].cover = historyItem.cover;
        history[existingIndex].meta = historyItem.meta;
        history[existingIndex].content = historyItem.content;
      } else {
        // 添加到开头
        history.unshift(historyItem);
      }

      // 限制最多30条记录
      if (history.length > 30) {
        history = history.slice(0, 30);
      }

      storage.set('parseHistory', history);
    } catch (e) {
      console.error('保存历史记录失败:', e);
    }
  },

  // 检查收藏状态
  checkFavoriteStatus: function (resultData) {
    try {
      const favorites = storage.get('favorites', []);
      const isFavorite = favorites.some(item => item.url === (resultData.videourl || resultData.pics?.[0]));
      this.setData({ isFavorite });
    } catch (e) {
      console.error('检查收藏状态失败:', e);
    }
  },

  // 切换收藏状态
  toggleFavorite: function () {
    const resultData = this.data.resultData;
    if (!resultData) return;

    try {
      let favorites = storage.get('favorites', []);
      const url = resultData.videourl || resultData.pics?.[0];
      const existingIndex = favorites.findIndex(item => item.url === url);

      if (existingIndex !== -1) {
        // 取消收藏
        favorites.splice(existingIndex, 1);
        this.setData({ isFavorite: false });
        wx.showToast({ title: '已取消收藏', icon: 'none' });
      } else {
        // 添加收藏（同步保留互动数据与话题标签，供素材库爆款横评使用）
        favorites.unshift({
          id: Date.now().toString(),
          title: resultData.title || '未命名',
          cover: resultData.photo || '',
          type: resultData.downurl ? 'video' : 'image',
          url: url,
          downurl: resultData.downurl || '',
          pics: resultData.pics || [],
          content: resultData.content || null,
          meta: buildResultMeta(resultData),
          createdAt: new Date().toISOString()
        });
        this.setData({ isFavorite: true });
        track('tool_use', { tool: 'result_favorite', platform: this.data.resultMeta?.platform || '', ok: true });
        wx.showToast({ title: '已收藏', icon: 'success' });
      }

      storage.set('favorites', favorites);
    } catch (e) {
      console.error('切换收藏失败:', e);
      wx.showToast({ title: '操作失败', icon: 'none' });
    }
  },

  // 跳转到历史记录页面
  goToHistory: function () {
    wx.switchTab({
      url: '/pages/kj/kj'
    });
  },

  goHome() {
    wx.switchTab({
      url: '/pages/home/home'
    });
  },

  goToolbox() {
    wx.switchTab({
      url: '/pages/tools/tools'
    });
  },

  // 分享给好友/群：卡片带封面和文案，好友点开直接重新解析这条视频
  onShareAppMessage() {
    track('share_invite', { tool: 'result_video', platform: this.data.resultMeta?.platform || '', ok: true });
    const resultData = this.data.resultData;
    const sourceUrl = this.data.resultMeta?.sourceUrl || this.data.pendingInput || '';

    if (resultData && sourceUrl) {
      return {
        title: resultData.title || `来看看这条${this.data.resultMeta?.platformLabel || '视频'}，无水印直接保存`,
        path: `/pages/video/video?input=${encodeURIComponent(sourceUrl)}&from=share`,
        imageUrl: resultData.photo || ''
      };
    }

    return {
      title: '无水印视频提取，粘贴链接一键保存',
      path: '/pages/home/home'
    };
  },

  // AI 改写文案：把解析出的标题/文案带到文案生成页
  goAiWriter() {
    const resultData = this.data.resultData;
    if (!resultData) return;

    const params = [
      'source=video',
      `platform=${encodeURIComponent(resultData.meta?.platformLabel || '')}`,
      `title=${encodeURIComponent(resultData.title || '')}`
    ].join('&');

    wx.navigateTo({
      url: `/pages/ai/writer/writer?${params}`
    });
  },

  // 一键出稿：带分享链（后端现解析直链）+ 原文案 + 源平台进 draft 页
  goDraft() {
    const resultData = this.data.resultData;
    if (!resultData) return;

    const sourceUrl = resultData.videourl || '';
    if (!sourceUrl) {
      wx.showToast({ title: '缺少来源链接', icon: 'none' });
      return;
    }

    const params = [
      `url=${encodeURIComponent(sourceUrl)}`,
      `title=${encodeURIComponent((resultData.title || '').slice(0, 500))}`,
      `platform=${detectPlatform(sourceUrl) || ''}`
    ].join('&');

    wx.navigateTo({
      url: `/pages/ai/draft/draft?${params}`
    });
  },

  switchHubTab(e) {
    const tab = e.currentTarget.dataset.tab || 'video';
    this.setData({ activeTab: tab });
    if (tab === 'transcript') {
      trackPageView('result_tab_subtitle');
      if (!this.data.transcriptSegments.length && !this.data.transcriptLoading) {
        this.loadTranscript();
      }
    } else if (tab === 'comments') {
      trackPageView('result_tab_comments');
      if (!this.data.hotComments.length && !this.data.commentsLoading) {
        this.loadComments();
      }
    } else if (tab === 'storyboard') {
      trackPageView('result_tab_storyboard');
      if (!this.data.storyboardUrl && !this.data.storyboardLoading) {
        this.loadStoryboard();
      }
    }
  },

  _formatSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  },

  loadTranscript() {
    const targetUrl = this.data.resultData?.videourl || this.data.resultData?.downurl;
    if (!targetUrl) return;
    this.setData({ transcriptLoading: true, transcriptError: '' });
    wx.request({
      url: api.toolsExtractSubtitlesApi,
      method: 'POST',
      timeout: 120000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: { url: targetUrl },
      success: (res) => {
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          const msg = (res.data && (res.data.detail || res.data.message)) || '逐字稿提取失败';
          this.setData({ transcriptLoading: false, transcriptError: String(msg) });
          return;
        }
        const payload = res.data.data || {};
        const segs = (payload.segments || []).map((s) => ({
          start: Number(s.start) || 0,
          end: Number(s.end) || 0,
          startLabel: this._formatSec(s.start),
          endLabel: this._formatSec(s.end),
          text: s.text || '',
          selected: false
        }));
        this.setData({
          transcriptLoading: false,
          transcriptSegments: segs,
          transcriptText: payload.text || segs.map((s) => s.text).join('\n'),
          selectedCueCount: 0,
          selectedCueDuration: '0.0'
        });
        track('tool_use', { tool: 'result_transcript', ok: true });
      },
      fail: (err) => {
        trackFail('tool_fail', 'result_transcript', err);
        this.setData({ transcriptLoading: false, transcriptError: '网络请求超时，请重试' });
      }
    });
  },

  toggleCueSelect(e) {
    const idx = Number(e.currentTarget.dataset.index);
    const segs = (this.data.transcriptSegments || []).slice();
    if (!segs[idx]) return;
    segs[idx] = { ...segs[idx], selected: !segs[idx].selected };
    const picked = segs.filter((s) => s.selected);
    const totalDur = picked.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
    this.setData({
      transcriptSegments: segs,
      selectedCueCount: picked.length,
      selectedCueDuration: totalDur.toFixed(1)
    });
  },

  seekToCue(e) {
    const start = Number(e.currentTarget.dataset.start) || 0;
    try {
      const ctx = wx.createVideoContext('resultVideo', this);
      ctx.seek(start);
      ctx.play();
    } catch (err) { /* ignore */ }
  },

  copyFullTranscript() {
    if (!this.data.transcriptText) return;
    wx.setClipboardData({
      data: this.data.transcriptText,
      success: () => wx.showToast({ title: '已复制全文', icon: 'success' })
    });
  },

  exportSelectedCues() {
    const picked = (this.data.transcriptSegments || []).filter((s) => s.selected);
    if (!picked.length || this.data.clipRunning) return;
    const targetUrl = getPreferredVideoDownloadUrl(this.data.resultData) || this.data.resultData?.videourl;
    this.setData({ clipRunning: true, clippedVideoUrl: '' });
    wx.request({
      url: api.toolsProcessApi,
      method: 'POST',
      timeout: 120000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: {
        url: targetUrl,
        tool: 'clip',
        params: {
          segments: picked.map((s) => ({ start: s.start, end: s.end }))
        }
      },
      success: (res) => {
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          const msg = (res.data && (res.data.detail || res.data.message)) || '片段裁剪失败';
          wx.showToast({ title: String(msg).slice(0, 20), icon: 'none' });
          this.setData({ clipRunning: false });
          return;
        }
        const fileUrl = res.data.data && res.data.data.url ? `${api.toolsFileBase}${res.data.data.url}` : '';
        this.setData({ clipRunning: false, clippedVideoUrl: fileUrl });
        track('tool_use', { tool: 'clip_segments', ok: true });
      },
      fail: (err) => {
        trackFail('tool_fail', 'clip_segments', err);
        this.setData({ clipRunning: false });
        wx.showToast({ title: '裁剪超时，请重试', icon: 'none' });
      }
    });
  },

  saveClippedVideo() {
    if (!this.data.clippedVideoUrl) return;
    this.startVideoDownload(this.data.clippedVideoUrl);
  },

  loadStoryboard() {
    const targetUrl = getPreferredVideoDownloadUrl(this.data.resultData) || this.data.resultData?.videourl;
    if (!targetUrl) return;
    this.setData({ storyboardLoading: true, storyboardError: '' });
    wx.request({
      url: api.toolsStoryboardApi,
      method: 'POST',
      timeout: 120000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: { url: targetUrl, cols: 3, rows: 3 },
      success: (res) => {
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          const msg = (res.data && (res.data.detail || res.data.message)) || '分镜生成失败';
          this.setData({ storyboardLoading: false, storyboardError: String(msg) });
          return;
        }
        const rawUrl = res.data.data && res.data.data.url;
        this.setData({
          storyboardLoading: false,
          storyboardUrl: rawUrl ? `${api.toolsFileBase}${rawUrl}` : ''
        });
        track('tool_use', { tool: 'result_storyboard', ok: true });
      },
      fail: (err) => {
        trackFail('tool_fail', 'result_storyboard', err);
        this.setData({ storyboardLoading: false, storyboardError: '分镜生成超时，请重试' });
      }
    });
  },

  previewStoryboard() {
    if (this.data.storyboardUrl) {
      wx.previewImage({ urls: [this.data.storyboardUrl], current: this.data.storyboardUrl });
    }
  },

  saveStoryboardImage() {
    if (!this.data.storyboardUrl) return;
    wx.downloadFile({
      url: this.data.storyboardUrl,
      success: (res) => {
        if (res.statusCode === 200) {
          wx.saveImageToPhotosAlbum({
            filePath: res.tempFilePath,
            success: () => wx.showToast({ title: '已保存分镜图', icon: 'success' })
          });
        }
      }
    });
  },

  noop() {},

  // ===== v1.9.0 小红书 Live 实况图 =====
  toggleLivePlayMode() {
    const next = !this.data.livePlayMode;
    this.setData({ livePlayMode: next });
    if (next) track('tool_use', { tool: 'xhs_live_play', ok: true });
  },

  saveCurrentLiveVideo() {
    const raw = this.data.currentLiveVideoUrl;
    if (!raw) return;
    track('tool_use', { tool: 'xhs_live_save', ok: true });
    const target = api.downloadVideo ? `${api.downloadVideo}?url=${encodeURIComponent(raw)}` : raw;
    this.startVideoDownload(target);
  },

  convertCurrentLiveToGif() {
    const raw = this.data.currentLiveVideoUrl;
    if (!raw || this.data.liveGifRunning) return;
    this.setData({ liveGifRunning: true });
    wx.request({
      url: api.toolsProcessApi,
      method: 'POST',
      timeout: 120000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: {
        url: raw,
        direct: true,
        tool: 'gif',
        params: { preset: 'wechat_emoji', start: 0, duration: 5 }
      },
      success: (res) => {
        this.setData({ liveGifRunning: false });
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          wx.showToast({ title: (res.data && res.data.detail) || '转表情包失败', icon: 'none' });
          return;
        }
        const gifUrl = `${api.toolsFileBase}${res.data.data.url}`;
        track('tool_use', { tool: 'xhs_live_gif', ok: true });
        wx.downloadFile({
          url: gifUrl,
          success: (dRes) => {
            if (dRes.statusCode === 200) {
              wx.saveImageToPhotosAlbum({
                filePath: dRes.tempFilePath,
                success: () => wx.showToast({ title: '已存表情 GIF 到相册', icon: 'success' })
              });
            }
          }
        });
      },
      fail: (err) => {
        this.setData({ liveGifRunning: false });
        trackFail('tool_fail', 'xhs_live_gif', err);
        wx.showToast({ title: '转换超时，请重试', icon: 'none' });
      }
    });
  },

  // ===== v1.9.0 抖音置顶与课代表神评线索 =====
  loadComments() {
    const targetUrl = this.data.resultData?.videourl || this.data.resultMeta?.sourceUrl;
    if (!targetUrl) return;
    this.setData({ commentsLoading: true, commentsError: '' });
    wx.request({
      url: `${api.videoCommentsApi}?url=${encodeURIComponent(targetUrl)}&count=15`,
      method: 'GET',
      timeout: 25000,
      success: (res) => {
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          this.setData({
            commentsLoading: false,
            commentsError: '该视频暂无公开热评或暂被平台限流'
          });
          return;
        }
        const list = ((res.data.data && res.data.data.comments) || []).map((c) => ({
          ...c,
          diggText: c.digg_count >= 10000 ? `${(c.digg_count / 10000).toFixed(1)}w` : String(c.digg_count || 0)
        }));
        track('tool_use', { tool: 'result_comments', ok: true });
        this.setData({ commentsLoading: false, hotComments: list });
      },
      fail: (err) => {
        trackFail('tool_fail', 'result_comments', err);
        this.setData({ commentsLoading: false, commentsError: '网络超时，请重试' });
      }
    });
  },

  copyHotComment(e) {
    const text = e.currentTarget.dataset.text || '';
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: () => {
        track('tool_use', { tool: 'copy_hot_comment', ok: true });
        wx.showToast({ title: '已复制线索', icon: 'success' });
      }
    });
  },

  appendCommentToNote(e) {
    const text = e.currentTarget.dataset.text || '';
    const itemKey = (this.data.resultData?.videourl || this.data.resultMeta?.sourceUrl || '').trim();
    if (!text || !itemKey) return;
    try {
      const prev = inspiration.getItemMeta(itemKey) || {};
      const mergedNote = prev.note ? `${prev.note}\n【热评线索】${text}` : `【热评线索】${text}`;
      inspiration.setItemMeta(itemKey, { note: mergedNote });
      wx.showToast({ title: '已存入素材库笔记', icon: 'success' });
    } catch (err) {
      wx.setClipboardData({ data: text });
    }
  },

  // ===== v1.9.0 结构化文案抽屉 =====
  closeCopyDrawer() {
    this.setData({ showCopyDrawer: false });
  },

  copyCopyPart(e) {
    const part = e.currentTarget.dataset.part;
    const s = this.data.copyStruct || {};
    let text = s.fullText || '';
    if (part === 'title') text = s.title || '';
    else if (part === 'clean') text = s.cleanBody || '';
    else if (part === 'tags') text = (s.hashtags || []).map((t) => `#${t}`).join(' ');
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: () => {
        track('tool_use', { tool: `copy_drawer_${part}`, ok: true });
        wx.showToast({ title: '已复制', icon: 'success' });
      }
    });
  },

  sendCopyToBannedWords() {
    const text = (this.data.copyStruct?.cleanBody || '').slice(0, 600);
    this.setData({ showCopyDrawer: false });
    wx.navigateTo({
      url: `/pages/creator/banned-words/banned-words?text=${encodeURIComponent(text)}`
    });
  },

  sendCopyToTeleprompter() {
    const text = (this.data.copyStruct?.cleanBody || '').slice(0, 1200);
    this.setData({ showCopyDrawer: false });
    wx.navigateTo({
      url: `/pages/fun/teleprompter/teleprompter?text=${encodeURIComponent(text)}`
    });
  },

  // ===== v1.9.0 原地 BGM 抽屉 =====
  closeBgmDrawer() {
    if (this._bgmAudio) {
      try { this._bgmAudio.stop(); } catch (e) { /* ignore */ }
    }
    this.setData({ showBgmDrawer: false, bgmPlaying: false });
  },

  setBgmMode(e) {
    const mode = e.currentTarget.dataset.mode || 'full';
    const nativeUrl = mode === 'full' ? (this.data.resultData?.musicInfo?.url || '') : '';
    this.setData({ bgmMode: mode, bgmUrl: nativeUrl, bgmPlaying: false });
    if (this._bgmAudio) {
      try { this._bgmAudio.stop(); } catch (err) { /* ignore */ }
    }
  },

  toggleBgmPreview() {
    const url = this.data.bgmUrl;
    if (!url) return;
    if (!this._bgmAudio) {
      this._bgmAudio = wx.createInnerAudioContext();
      this._bgmAudio.onEnded(() => this.setData({ bgmPlaying: false }));
      this._bgmAudio.onError(() => {
        this.setData({ bgmPlaying: false });
        wx.showToast({ title: '音频试听失败', icon: 'none' });
      });
    }
    if (this.data.bgmPlaying) {
      this._bgmAudio.pause();
      this.setData({ bgmPlaying: false });
    } else {
      this._bgmAudio.src = url;
      this._bgmAudio.play();
      this.setData({ bgmPlaying: true });
    }
  },

  copyBgmLink() {
    if (!this.data.bgmUrl) return;
    wx.setClipboardData({
      data: this.data.bgmUrl,
      success: () => wx.showToast({ title: '已复制音频链接', icon: 'none' })
    });
  },

  _shareAudioUrlToWechat(audioUrl) {
    wx.showLoading({ title: '准备发送到微信...' });
    const dlUrl = audioUrl.startsWith(api.toolsFileBase)
      ? audioUrl
      : `${api.downloadVideo}?url=${encodeURIComponent(audioUrl)}`;
    wx.downloadFile({
      url: dlUrl,
      success: (res) => {
        wx.hideLoading();
        if (res.statusCode !== 200) {
          wx.showToast({ title: '音频拉取失败', icon: 'none' });
          return;
        }
        track('tool_use', { tool: 'bgm_drawer_share', ok: true });
        wx.shareFileMessage({
          filePath: res.tempFilePath,
          fileName: `原声BGM_${Date.now()}.mp3`,
          fail: () => wx.showToast({ title: '已取消发送', icon: 'none' })
        });
      },
      fail: () => {
        wx.hideLoading();
        wx.showToast({ title: '下载失败，请重试', icon: 'none' });
      }
    });
  },

  exportAndShareBgm() {
    if (this.data.bgmRunning) return;
    if (this.data.bgmUrl) {
      this._shareAudioUrlToWechat(this.data.bgmUrl);
      return;
    }
    const targetUrl = getPreferredVideoDownloadUrl(this.data.resultData) || this.data.resultData?.videourl;
    if (!targetUrl) return;
    const mode = this.data.bgmMode;
    const params = mode === '30s'
      ? { start: 0, end: 30, fade: true }
      : (mode === '15s' ? { start: 0, end: 15, fade: true } : {});
    this.setData({ bgmRunning: true });
    wx.request({
      url: api.toolsProcessApi,
      method: 'POST',
      timeout: 120000,
      header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
      data: { url: targetUrl, tool: 'extract_audio', params },
      success: (res) => {
        this.setData({ bgmRunning: false });
        if (res.statusCode >= 400 || !res.data || res.data.code !== 200) {
          wx.showToast({ title: (res.data && res.data.detail) || '音频提取失败', icon: 'none' });
          return;
        }
        const fileUrl = `${api.toolsFileBase}${res.data.data.url}`;
        this.setData({ bgmUrl: fileUrl });
        this._shareAudioUrlToWechat(fileUrl);
      },
      fail: (err) => {
        this.setData({ bgmRunning: false });
        trackFail('tool_fail', 'bgm_drawer', err);
        wx.showToast({ title: '提取超时，请重试', icon: 'none' });
      }
    });
  }
});
