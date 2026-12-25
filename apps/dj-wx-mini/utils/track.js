// 埋点 v2：匿名全链路行为采集（fire-and-forget，不采集 openid，零隐私风险）
const api = require('../config/api');
const { getStoredUser } = require('./auth');

const ADMIN_OPENIDS = ['o-Nr70ME9tFgZvHi-uvNz8CiiKwo'];
const APP_VERSION = '1.14.0';
const DID_KEY = 'mp_anon_did_v1';
const FIRST_DAY_KEY = 'mp_first_day_v1';
const ERROR_THROTTLE_MS = 10 * 1000;
const ERROR_MAX_PER_SESSION = 50;

const errorSeen = {};
let errorCount = 0;
let warned = false;
let cachedEnvVersion = '';
let cachedDid = '';
let cachedIsNew = null;
let sessionId = '';
let launchScene = 'other';
let autoPageInstalled = false;

function randHex(len) {
  let out = '';
  const chars = '0123456789abcdef';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * 16)];
  }
  return out;
}

function todayStr() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function getAnonDid() {
  if (cachedDid) return cachedDid;
  try {
    let did = wx.getStorageSync(DID_KEY);
    if (!did || typeof did !== 'string') {
      did = randHex(16);
      wx.setStorageSync(DID_KEY, did);
    }
    cachedDid = did;
  } catch (e) {
    cachedDid = randHex(16);
  }
  return cachedDid;
}

function getIsNewUser() {
  if (cachedIsNew !== null) return cachedIsNew;
  try {
    const today = todayStr();
    let firstDay = wx.getStorageSync(FIRST_DAY_KEY);
    if (!firstDay) {
      firstDay = today;
      wx.setStorageSync(FIRST_DAY_KEY, firstDay);
    }
    cachedIsNew = firstDay === today;
  } catch (e) {
    cachedIsNew = false;
  }
  return cachedIsNew;
}

function classifyScene(code) {
  const n = Number(code) || 0;
  if ([1007, 1008, 1044, 1154, 1155].includes(n)) return 'share_card';
  if ([1005, 1006, 1027, 1042, 1053, 1054, 1106].includes(n)) return 'search';
  if ([1035, 1058, 1074, 1082, 1091, 1102].includes(n)) return 'gzh';
  if ([1011, 1012, 1013, 1047, 1048, 1049].includes(n)) return 'qrcode';
  if ([1001, 1089, 1090, 1103, 1104].includes(n)) return 'recent';
  if ([1014, 1107].includes(n)) return 'subscribe_msg';
  return n ? `scene_${n}` : 'other';
}

function initSession(options) {
  sessionId = randHex(8);
  if (options && options.scene) {
    launchScene = classifyScene(options.scene);
  }
  getAnonDid();
  getIsNewUser();
}

function getEnvVersion() {
  if (cachedEnvVersion) return cachedEnvVersion;
  try {
    const info = wx.getAccountInfoSync && wx.getAccountInfoSync();
    cachedEnvVersion = (info && info.miniProgram && info.miniProgram.envVersion) || 'release';
  } catch (e) {
    cachedEnvVersion = 'release';
  }
  return cachedEnvVersion;
}

function isExcludedAdmin() {
  try {
    const user = getStoredUser && getStoredUser();
    return Boolean(user && user.openid && ADMIN_OPENIDS.includes(user.openid));
  } catch (e) {
    return false;
  }
}

function track(event, extra) {
  try {
    if (isExcludedAdmin()) return;
    if (!sessionId) sessionId = randHex(8);
    const ex = extra || {};
    const data = {
      event,
      tool: ex.tool || '',
      platform: ex.platform || '',
      action: ex.action ? String(ex.action).slice(0, 64) : '',
      reason: ex.reason || '',
      route: ex.route || '',
      msg: ex.msg ? String(ex.msg).slice(0, 200) : '',
      did: getAnonDid(),
      sid: sessionId,
      scene: launchScene,
      ver: APP_VERSION,
      is_new: getIsNewUser(),
      stay_sec: typeof ex.stay_sec === 'number' ? Math.max(0, Math.round(ex.stay_sec)) : 0,
      count: typeof ex.count === 'number' ? Math.round(ex.count) : -1,
      env: getEnvVersion(),
      ok: ex.ok !== false
    };
    wx.request({
      url: api.trackApi,
      method: 'POST',
      timeout: 5000,
      header: { 'Content-Type': 'application/json' },
      data,
      fail: () => {}
    });
  } catch (e) {
    if (!warned) {
      warned = true;
      console.warn('[track] 上报异常', e && e.message);
    }
  }
}

const viewedPages = {};
function trackPageView(page) {
  if (!page) return;
  const now = Date.now();
  if (viewedPages[page] && now - viewedPages[page] < 30000) return;
  viewedPages[page] = now;
  track('page_view', { tool: page, ok: true });
}

function trackAction(tool, action, extra) {
  track('action_click', Object.assign({}, extra || {}, { tool: tool || '', action: action || '', ok: true }));
}

function trackSearch(keyword, count) {
  const kw = String(keyword || '').trim().slice(0, 40);
  if (!kw) return;
  track('tool_search', { tool: 'tools', action: kw, count: Number(count) || 0, ok: true });
}

function trackUnsupportedUrl(rawText) {
  const m = String(rawText || '').match(/https?:\/\/([^/\s?#]+)/i);
  const host = m ? m[1].toLowerCase().slice(0, 64) : 'unknown';
  track('unsupported_url', { tool: 'home', action: host, ok: false });
}

function trackWish(text) {
  const clean = String(text || '').trim().slice(0, 64);
  if (!clean) return;
  track('feature_wish', { tool: 'tools', action: clean, ok: true });
}

// 统一页面路由转简短页面名（供全 53 页自动 page_view / page_stay 采集）
function routeToPageName(route) {
  const r = String(route || '').replace(/^pages\//, '');
  if (!r) return '';
  const parts = r.split('/');
  if (parts.length >= 2 && parts[parts.length - 1] === parts[parts.length - 2]) {
    parts.pop();
  }
  return parts.join('_').slice(0, 48);
}

function installAutoPageTrack() {
  if (autoPageInstalled || typeof Page !== 'function') return;
  autoPageInstalled = true;
  const origPage = Page;
  // eslint-disable-next-line no-global-assign
  Page = function patchedPage(config) {
    const cfg = Object.assign({}, config);
    const origShow = cfg.onShow;
    const origHide = cfg.onHide;
    const origUnload = cfg.onUnload;

    function reportStay(ctx) {
      if (!ctx || !ctx.__trackEnterAt) return;
      const sec = Math.round((Date.now() - ctx.__trackEnterAt) / 1000);
      ctx.__trackEnterAt = 0;
      if (sec >= 2 && sec <= 3600) {
        const name = routeToPageName(ctx.route);
        if (name) track('page_stay', { tool: name, stay_sec: sec, ok: true });
      }
    }

    cfg.onShow = function onShowTracked() {
      this.__trackEnterAt = Date.now();
      const name = routeToPageName(this.route);
      if (name) trackPageView(name);
      if (typeof origShow === 'function') return origShow.apply(this, arguments);
    };

    cfg.onHide = function onHideTracked() {
      reportStay(this);
      if (typeof origHide === 'function') return origHide.apply(this, arguments);
    };

    cfg.onUnload = function onUnloadTracked() {
      reportStay(this);
      if (typeof origUnload === 'function') return origUnload.apply(this, arguments);
    };

    return origPage(cfg);
  };
}

function classifyClientError(errOrMsg) {
  const s = String((errOrMsg && (errOrMsg.errMsg || errOrMsg.message)) || errOrMsg || '');
  if (/domain list|not in domain/i.test(s)) return 'domain_blocked';
  if (/time\s*out/i.test(s)) return 'timeout';
  if (/no advertisement|1004/i.test(s)) return 'no_ad_fill';
  if (/auth|permission|deny|scope/i.test(s)) return 'auth_denied';
  if (/413|too large|超过/i.test(s)) return 'too_large';
  if (/422|400/i.test(s)) return 'bad_request';
  if (/500|502|503|504/i.test(s)) return 'server_5xx';
  if (/fail|network|err/i.test(s)) return 'network';
  return 'client_error';
}

function trackFail(event, tool, errOrMsg, extra) {
  const rawMsg = (errOrMsg && (errOrMsg.errMsg || errOrMsg.message)) || String(errOrMsg || 'unknown');
  const reason = (extra && extra.reason) || classifyClientError(rawMsg);
  track(event, Object.assign({}, extra || {}, {
    tool: tool || '',
    reason,
    msg: rawMsg.slice(0, 200),
    ok: false
  }));
}

function trackError(message) {
  const msg = String(message).slice(0, 200);
  const now = Date.now();
  if (errorCount >= ERROR_MAX_PER_SESSION) return;
  if (errorSeen[msg] && now - errorSeen[msg] < ERROR_THROTTLE_MS) return;
  errorSeen[msg] = now;
  errorCount += 1;
  track('js_error', { msg, ok: false });
}

module.exports = {
  track,
  trackPageView,
  trackAction,
  trackSearch,
  trackUnsupportedUrl,
  trackWish,
  initSession,
  installAutoPageTrack,
  trackFail,
  trackError,
  classifyClientError
};
