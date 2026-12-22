const {
  detectPlatform,
  getPlatformLabel,
  isParseSupportedPlatform,
  extractSupportedLinks,
  findUrls
} = require('./parse-link');
const { rankRouteOptions, recordRouteResult } = require('./route-ranker');
const { track, trackUnsupportedUrl } = require('./track');
const api = require('../config/api');

const FALLBACK_PARSE_CONFIG = {
  slave_addr: api.parseSlaveAddr,
  slave_addr2: api.parseSlaveAddr2,
  backup_addr: '',
  data_field: 'data',
  code_field: 'code',
  code_num: '200'
};

const FALLBACK_ROUTE_OPTIONS = [
  { id: 'default_fallback', label: '主线路', baseUrl: FALLBACK_PARSE_CONFIG.slave_addr },
  { id: 'backup_fallback', label: '备用线路 1', baseUrl: FALLBACK_PARSE_CONFIG.slave_addr2 }
];

const COPYRIGHT_BLOCK_PATTERN = /(电影|电视剧|综艺|动漫|新闻|赛事|直播回放|纪录片|番剧)/i;

function request(options) {
  return new Promise((resolve, reject) => {
    wx.request({
      ...options,
      success: resolve,
      // 统一把 fail 回调的 { errMsg } 包成 Error，便于失败分类与日志
      fail: (error) => reject(new Error((error && error.errMsg) || 'request:fail'))
    });
  });
}

function getBaseOrigin(baseUrl) {
  const match = String(baseUrl || '').match(/^https?:\/\/[^/]+/i);
  return match ? match[0] : '';
}

function analyzeInput(text) {
  const rawText = String(text || '').trim();
  const allLinks = findUrls(rawText);
  const supportedLinks = extractSupportedLinks(rawText);
  const platform = supportedLinks.length ? detectPlatform(supportedLinks[0]) : null;
  const blockedByCompliance = COPYRIGHT_BLOCK_PATTERN.test(rawText);

  return {
    rawText,
    supportedLinks,
    supportedCount: supportedLinks.length,
    blockedByCompliance,
    platform,
    platformLabel: platform ? getPlatformLabel(platform) : '未识别'
  };
}

function extractVideoCover(data) {
  return data.video?.cover?.url_list?.[0]
    || data.cover_data?.cover?.url_list?.[0]
    || data.cover_data?.origin_cover?.url_list?.[0]
    || data.cover_data?.dynamic_cover?.url_list?.[0]
    || data.cover_data?.cover
    || data.cover_data?.origin_cover
    || data.cover_data?.dynamic_cover
    || data.cover
    || data.cover_url
    || data.pic
    || data.thumbnail
    || data.images?.[0]?.url_list?.[0]
    || data.image_data?.no_watermark_image_list?.[0]
    || data.image_post_info?.images?.[0]?.display_image?.url_list?.[0]
    || '';
}

function extractVideoUrl(data) {
  return data.video_data?.nwm_video_url_HQ
    || data.video_data?.nwm_video_url
    || data.video_data?.wm_video_url_HQ
    || data.video_data?.wm_video_url
    || data.video_urls?.[0]
    || data.video?.bit_rate?.[0]?.play_addr?.url_list?.[0]
    || data.video?.play_addr?.url_list?.[0]
    || data.video_url
    || data.play_url
    || data.download_url
    || data.url
    || '';
}

function extractDouyinNoWatermarkUrl(data) {
  return data.video?.play_addr?.url_list?.[0]?.replace('playwm', 'play')
    || data.video_data?.nwm_video_url_HQ
    || data.video_data?.nwm_video_url
    || extractVideoUrl(data);
}

function toHttps(url) {
  return url ? String(url).replace(/^http:\/\//i, 'https://') : '';
}

function extractImageList(data) {
  const crawlerImages = (data.image_data?.no_watermark_image_list || []).filter(Boolean);
  const xhsImages = (data.image_post_info?.images || [])
    .map((image) => image?.display_image?.url_list?.[0] || image?.url)
    .filter(Boolean);
  const commonImages = (data.images || [])
    .map((image) => image?.url_list?.[0] || image?.url || image)
    .filter(Boolean);

  const list = crawlerImages.length ? crawlerImages : (xhsImages.length ? xhsImages : commonImages);
  return list.map(toHttps);
}

// 话题标签：douyin 的 text_extra 里有 hashtag_name；其余平台从文案里抓 #xxx，
// 小红书的「#话题[话题]#」写法去掉 [话题] 后缀再比对
function extractHashtags(data) {
  const tags = [];
  const seen = new Set();
  const push = (raw) => {
    const name = String(raw || '').replace(/\[话题\]/g, '').trim();
    if (!name || seen.has(name)) return;
    seen.add(name);
    tags.push(name);
  };

  (data.text_extra || []).forEach((item) => push(item && item.hashtag_name));
  String(data.desc || data.title || '')
    .replace(/#([^#\s]+)/g, (raw, name) => { push(name); return raw; });

  return tags.slice(0, 12);
}

// 内容信息块：作者/发布时间/互动数据/话题标签，给结果页与素材库复用。
// 各平台字段不同：douyin 原始 aweme_detail（avatar_thumb.url_list / digg_count），
// 其余平台归一化成 { nickname, avatar } 字符串头像；statistics 只有 douyin 和 bilibili 有，
// 拿不到的保持 null，展示层按存在与否渲染，不编数
function extractContentInfo(data) {
  const author = data.author || {};
  const stats = data.statistics || {};
  const pickNumber = (...values) => {
    for (const value of values) {
      if (typeof value === 'number' && isFinite(value)) return value;
    }
    return null;
  };

  return {
    desc: data.desc || data.title || '',
    authorName: author.nickname || author.name || '',
    authorAvatar: toHttps(author.avatar_thumb?.url_list?.[0] || author.avatar_medium?.url_list?.[0] || author.avatar || ''),
    createTime: data.create_time || data.pubdate || null,
    hashtags: extractHashtags(data),
    stats: {
      digg: pickNumber(stats.digg_count, stats.digg, stats.like),
      comment: pickNumber(stats.comment_count, stats.comment, stats.reply),
      collect: pickNumber(stats.collect_count, stats.collect, stats.favorite),
      share: pickNumber(stats.share_count, stats.share),
      view: pickNumber(stats.view, stats.view_count)
    }
  };
}

function extractLiveVideoList(data) {
  const raw = data?.image_data?.live_video_list || data?.live_video_urls || [];
  if (!Array.isArray(raw)) return [];
  return raw.map((u) => (u ? toHttps(u) : ''));
}

function extractMusicInfo(data) {
  const m = data?.music;
  if (!m || typeof m !== 'object') return null;
  const playUrl = toHttps(
    m.play_url?.url_list?.[0] ||
    m.play_url?.uri ||
    (typeof m.play_url === 'string' ? m.play_url : '') ||
    m.url || ''
  );
  const title = m.title || m.music_title || '';
  const author = m.author || m.owner_nickname || '';
  if (!playUrl && !title) return null;
  return { title: title || '原声音乐', author, url: playUrl };
}

function buildResultData(platform, data, sourceUrl, route) {
  const awemeType = data.aweme_type;
  const typeMap = {
    0: 'video', 2: 'image', 4: 'video', 51: 'video', 55: 'video',
    58: 'video', 61: 'video', 68: 'image', 150: 'image'
  };

  const contentType = data.type || typeMap[awemeType] || (data.images || data.image_post_info || data.image_data ? 'image' : 'video');
  const now = new Date();
  const meta = {
    parsedAt: now.toISOString(),
    cacheUntil: new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    platform,
    platformLabel: getPlatformLabel(platform),
    routeId: route?.id || 'default',
    routeLabel: route?.label || '主线路',
    sourceUrl,
    typeLabel: contentType === 'video' ? '无水印视频' : '无损图集',
    complianceNote: '仅用于个人学习与备份，禁止商用侵权'
  };

  if (contentType === 'video') {
    const rawDownurl = platform === 'douyin'
      ? extractDouyinNoWatermarkUrl(data)
      : extractVideoUrl(data);
    const downurl = /bilivideo\.com|hdslb\.com/i.test(rawDownurl) && api.downloadVideo
      ? `${api.downloadVideo}?url=${encodeURIComponent(rawDownurl)}`
      : rawDownurl;
    const rawPhoto = extractVideoCover(data);
    const photo = rawPhoto ? String(rawPhoto).replace(/^http:\/\//i, 'https://') : '';
    return {
      title: data.desc || data.title || '未命名视频',
      noteTitle: data.title || '',
      photo,
      videourl: sourceUrl,
      downurl,
      musicInfo: extractMusicInfo(data),
      meta,
      extra: data.extra || {},
      content: extractContentInfo(data)
    };
  }

  const pics = extractImageList(data);
  if (!pics.length) return null;

  const liveVideos = extractLiveVideoList(data);
  const hasLive = liveVideos.some(Boolean);
  if (hasLive) {
    meta.typeLabel = '实况图集';
  }

  const rawPhoto = extractVideoCover(data) || pics[0];
  return {
    title: data.desc || data.title || '未命名图集',
    noteTitle: data.title || '',
    photo: rawPhoto ? String(rawPhoto).replace(/^http:\/\//i, 'https://') : '',
    pics,
    liveVideos,
    meta,
    extra: data.extra || {},
    content: extractContentInfo(data)
  };
}

function buildRouteOptions(config) {
  const baseConfig = { ...FALLBACK_PARSE_CONFIG, ...(config || {}) };
  const preferredKeys = ['slave_addr', 'slave_addr2', 'backup_addr', 'backup_addr2'];
  const options = [];
  const seen = new Set();

  FALLBACK_ROUTE_OPTIONS.forEach((item) => {
    if (item.baseUrl && !seen.has(item.baseUrl)) {
      options.push({ ...item });
      seen.add(item.baseUrl);
    }
  });

  preferredKeys.forEach((key, index) => {
    const value = baseConfig[key];
    if (typeof value === 'string' && /^https?:\/\//.test(value) && !seen.has(value)) {
      options.push({
        id: key,
        label: index === 0 ? '主线路' : `备用线路 ${index}`,
        baseUrl: value
      });
      seen.add(value);
    }
  });

  if (!options.length) {
    options.push({ id: 'default', label: '主线路', baseUrl: baseConfig.slave_addr || '' });
  }

  return rankRouteOptions(options);
}

// 平台鉴权/风控特征：抖音 Cookie 过期、x-secsdk 签名校验失败等都会落到这里
const PLATFORM_BLOCKED_PATTERN = /(403|401|uifid|argus|secdk|signature|security|cookie|登录|鉴权|风控|验证)/i;

/**
 * 失败归因：返回稳定的短码，供埋点聚合与前端文案分流。
 * 码表（后端 /track/summary 按 platform x reason 聚合）：
 *   compliance / empty_input / unsupported_platform / config_missing /
 *   platform_blocked / timeout / server_5xx / http_4xx /
 *   empty_result / network / api_code / unknown
 */
function classifyFailure(error) {
  if (error && error.failureCode) return error.failureCode;

  const message = String((error && error.message) || error || '');
  const status = Number(error && error.httpStatus) || 0;
  const apiCode = String((error && error.apiCode) || '');

  if (/compliance/i.test(message)) return 'compliance';
  if (/empty input/i.test(message)) return 'empty_input';
  if (/unsupported/i.test(message)) return 'unsupported_platform';
  if (/config/i.test(message)) return 'config_missing';
  if (status === 401 || status === 403 || PLATFORM_BLOCKED_PATTERN.test(message)) return 'platform_blocked';
  if (/timeout/i.test(message)) return 'timeout';
  if (status >= 500) return 'server_5xx';
  if (status >= 400) return 'http_4xx';
  if (apiCode && apiCode !== '200') return 'api_code';
  if (/empty result/i.test(message)) return 'empty_result';
  if (/network|request:fail/i.test(message)) return 'network';
  return 'unknown';
}

const FAILURE_TEXT = {
  compliance: '疑似版权内容，按合规策略已拦截',
  empty_input: '没有识别到链接，请粘贴完整的分享文案',
  unsupported_platform: '暂不支持该平台链接，请换抖音/快手/小红书等分享链接',
  config_missing: '解析服务正在维护，请稍后再试',
  platform_blocked: '平台接口暂时不可用，我们正在修复，请稍后重试',
  timeout: '解析超时，请检查网络后重试',
  server_5xx: '解析服务繁忙，请稍后重试',
  http_4xx: '链接可能已失效，请回到平台重新复制分享一次',
  empty_result: '接口返回成功，但没有拿到可用素材，可能该内容已被删除',
  network: '网络请求失败，请检查网络后重试',
  api_code: '平台返回异常，请稍后重试或换个分享链接',
  unknown: '解析失败，可尝试重试'
};

function inferFailureReason(error) {
  return FAILURE_TEXT[classifyFailure(error)] || FAILURE_TEXT.unknown;
}

async function requestParse(url, route, config, retries = 2) {
  const { data_field, code_field, code_num } = config;
  let lastError = null;
  let requestUrl = url;

  if (/xhslink\.com/i.test(url) && route?.baseUrl) {
    try {
      const origin = getBaseOrigin(route.baseUrl);
      if (origin) {
        const resolveResponse = await request({
          url: `${origin}/api/xiaohongshu/web/get_note_id?url=${encodeURIComponent(url)}`,
          method: 'GET'
        });
        const resolvedUrl = resolveResponse.data?.data?.resolved_url;
        if (resolvedUrl) requestUrl = resolvedUrl;
      }
    } catch (error) {
      // keep original short link
    }
  }

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await request({
        url: `${route.baseUrl}${encodeURIComponent(requestUrl)}`,
        method: 'GET'
      });
      const apiData = response.data?.[data_field];
      const apiCode = String(response.data?.[code_field]);
      if (apiData && apiCode === String(code_num)) return apiData;
      const error = new Error(response.data?.msg || 'empty result');
      // 带上 HTTP 状态与业务码，供 classifyFailure 归因
      error.httpStatus = response.statusCode || 0;
      error.apiCode = apiCode;
      throw error;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error('network failed');
}

async function requestAcrossRoutes(url, routeSequence, config) {
  let lastError = null;

  for (let index = 0; index < routeSequence.length; index++) {
    const route = routeSequence[index];
    if (!route?.baseUrl) {
      lastError = new Error('config missing');
      lastError.routeLabel = route?.label || '主线路';
      recordRouteResult(route, 'failed');
      continue;
    }

    try {
      const apiData = await requestParse(url, route, config);
      recordRouteResult(route, 'success');
      return { apiData, route };
    } catch (error) {
      lastError = error;
      lastError.routeLabel = route.label;
      lastError.routeId = route.id;
      recordRouteResult(route, 'failed');
    }
  }

  throw lastError || new Error('network failed');
}

/**
 * 解析输入（分享文案/短链/混合文本），返回结果数据。
 * @param {string} input 用户输入
 * @returns {Promise<object>} resultData，结构与原 video-parse buildResultData 一致
 */
async function parseVideo(input) {
  const analysis = analyzeInput(input);

  if (!analysis.rawText) throw new Error('unsupported: empty input');
  if (analysis.blockedByCompliance) throw new Error('compliance blocked');

  const targetUrl = analysis.supportedLinks[0];
  const platform = analysis.platform;
  if (!targetUrl || !platform) {
    trackUnsupportedUrl(input);
    throw new Error('unsupported platform');
  }

  const config = FALLBACK_PARSE_CONFIG;
  const routeSequence = buildRouteOptions(config);
  if (!routeSequence.length) throw new Error('config missing');

  try {
    const { apiData, route } = await requestAcrossRoutes(targetUrl, routeSequence, config);
    const resultData = buildResultData(platform, apiData, targetUrl, route);
    if (!resultData) throw new Error('empty result');

    track('parse_ok', { platform, route: route?.label || '' });
    return resultData;
  } catch (error) {
    const reason = classifyFailure(error);
    error.failureCode = reason;
    track('parse_fail', {
      platform,
      reason,
      route: error.routeLabel || '',
      ok: false
    });
    throw error;
  }
}

module.exports = {
  parseVideo,
  analyzeInput,
  classifyFailure,
  inferFailureReason,
  FALLBACK_PARSE_CONFIG
};
