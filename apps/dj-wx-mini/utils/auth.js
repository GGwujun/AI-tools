const storage = require('./safe-storage');
const api = require('../config/api');

const AUTH_USER_KEY = 'authUser';
const AUTH_SESSION_KEY = 'authSession';
// 微信登录后端（crawler-api /api/wx/login：code2session 换 openid + 签发凭据 token）。
// 内容安全检测（msgSecCheck/mediaCheckAsync）要求真实 openid；接口不可用时走本地兜底
const AUTH_API_URL = api.wxLoginApi || '';

function syncAppGlobal(user, session) {
  const app = getApp ? getApp() : null;
  if (!app) return;
  app.globalData = app.globalData || {};
  app.globalData.userInfo = user || null;
  app.globalData.session = session || null;
}

function getStoredUser() {
  return storage.get(AUTH_USER_KEY, null);
}

function getStoredSession() {
  return storage.get(AUTH_SESSION_KEY, null);
}

function setAuthState(user, session) {
  storage.set(AUTH_USER_KEY, user);
  storage.set(AUTH_SESSION_KEY, session);
  syncAppGlobal(user, session);
}

function clearAuthState() {
  storage.remove(AUTH_USER_KEY);
  storage.remove(AUTH_SESSION_KEY);
  syncAppGlobal(null, null);
}

function restoreAuthState() {
  const user = getStoredUser();
  const session = getStoredSession();
  syncAppGlobal(user, session);
  return { user, session };
}

function request(options) {
  return new Promise((resolve, reject) => {
    wx.request({
      ...options,
      success: resolve,
      fail: reject
    });
  });
}

function wxLogin() {
  return new Promise((resolve, reject) => {
    wx.login({
      success: resolve,
      fail: reject
    });
  });
}

function getWechatProfile() {
  return new Promise((resolve, reject) => {
    if (typeof wx.getUserProfile !== 'function') {
      resolve({ userInfo: {} });
      return;
    }

    wx.getUserProfile({
      desc: '用于完善会员资料',
      success: resolve,
      fail: () => {
        resolve({ userInfo: {} });
      }
    });
  });
}

async function completeWechatLogin(profile = {}) {
  const loginRes = await wxLogin();
  if (!loginRes.code) {
    throw new Error('login code missing');
  }

  if (AUTH_API_URL) {
    try {
      const response = await request({
        url: AUTH_API_URL,
        method: 'POST',
        header: {
          'Content-Type': 'application/json'
        },
        data: {
          code: loginRes.code,
          profile
        }
      });

      // 后端扁平结构：{code: 200, data: {user, session}}；失败走下方本地兜底
      const payload = response.data;
      if (response.statusCode === 200 && payload?.code === 200 && payload.data?.session) {
        setAuthState(payload.data.user, payload.data.session);
        return {
          user: payload.data.user,
          session: payload.data.session,
          remote: true
        };
      }
    } catch (error) {
      // Fallback handled below.
    }
  }

  const fallback = buildFallbackAuth(profile, loginRes.code);
  setAuthState(fallback.user, fallback.session);
  return {
    ...fallback,
    remote: false
  };
}

function buildFallbackAuth(profile, loginCode) {
  const now = Date.now();
  const user = {
    id: `local_${now}`,
    openid: `local_openid_${String(loginCode || now).slice(-8)}`,
    nickname: profile.nickName || '微信用户',
    avatarUrl: profile.avatarUrl || '',
    source: 'local-fallback'
  };
  const session = {
    token: `local_session_${now}`,
    expiresAt: now + 7 * 24 * 60 * 60 * 1000
  };
  return { user, session };
}

async function loginWithWechat() {
  return completeWechatLogin({});
}

function logout() {
  clearAuthState();
}

// 内容安全检测凭据头：带后端签发的 token（本地兜底的 local_session_ 不算），
// 供图片/视频工具提交时透传，后端用它取 openid 调 msgSecCheck/mediaCheckAsync
function getAuthHeader() {
  const session = getStoredSession();
  const token = session && session.token;
  return token && String(token).indexOf('local_') !== 0 ? { 'X-Auth-Token': token } : {};
}

module.exports = {
  restoreAuthState,
  loginWithWechat,
  getWechatProfile,
  completeWechatLogin,
  logout,
  getAuthHeader,
  getStoredUser,
  getStoredSession
};
