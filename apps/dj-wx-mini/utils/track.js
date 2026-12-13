// 轻量埋点：匿名事件上报（fire-and-forget，失败静默，不影响业务）
// 事件白名单与后端 track.py ALLOWED_EVENTS 对齐：
//   parse_ok / parse_fail / tool_use / tool_fail / save_ok / save_fail /
//   page_view / ad_watch / share_invite / daily_view / draft_done /
//   ai_tool_use / sec_blocked / js_error
const api = require('../config/api');
const { getStoredUser } = require('./auth');

const ADMIN_OPENIDS = ['o-Nr70ME9tFgZvHi-uvNz8CiiKwo'];
const ERROR_THROTTLE_MS = 10 * 1000;  // 同一条错误 10s 内只报一次
const ERROR_MAX_PER_SESSION = 50;     // 单次会话错误上报上限，防崩溃循环刷屏

const errorSeen = {};
let errorCount = 0;
let warned = false;
let cachedEnvVersion = '';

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

/**
 * track('parse_ok', { platform: 'douyin' })
 * track('tool_use', { tool: 'clip' })
 */
function track(event, extra) {
  try {
    if (isExcludedAdmin()) return;
    const data = {
      event,
      tool: (extra && extra.tool) || '',
      platform: (extra && extra.platform) || '',
      reason: (extra && extra.reason) || '',
      route: (extra && extra.route) || '',
      msg: (extra && extra.msg) ? String(extra.msg).slice(0, 200) : '',
      env: getEnvVersion(),
      ok: extra ? extra.ok !== false : true
    };
    wx.request({
      url: api.trackApi,
      method: 'POST',
      timeout: 5000,
      header: { 'Content-Type': 'application/json' },
      data,
      fail: () => {
        // 静默：埋点绝不打扰用户，也不重试刷日志
      }
    });
  } catch (e) {
    if (!warned) {
      warned = true;
      console.warn('[track] 上报异常', e && e.message);
    }
  }
}

/**
 * 运营页面访问埋点（带简单会话去重，避免频繁切回重复刷）
 */
const viewedPages = {};
function trackPageView(page) {
  if (!page) return;
  const now = Date.now();
  if (viewedPages[page] && now - viewedPages[page] < 30000) return;
  viewedPages[page] = now;
  track('page_view', { tool: page, ok: true });
}

/**
 * 结构化错误详情上报：自动提取 errMsg / statusCode / detail，避免吞掉具体报错
 */
function classifyClientError(errOrMsg) {
  const s = String((errOrMsg && (errOrMsg.errMsg || errOrMsg.message)) || errOrMsg || '');
  if (/domain list|not in domain/i.test(s)) return 'domain_blocked';
  if (/timeout/i.test(s)) return 'timeout';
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

/**
 * 前端全局错误上报（app.js onError / onUnhandledRejection / onPageNotFound）
 * 自带节流：同文本 10s 去重 + 会话总量封顶。
 */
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
  trackFail,
  trackError
};
