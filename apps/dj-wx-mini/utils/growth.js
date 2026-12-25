const api = require('../config/api');
const auth = require('./auth');
const { track } = require('./track');

const QINGSHENJI_APPID = 'wxae7821e18fdbe0e4';
const GZH_ID = 'jlh-yjs';
const RENEW_FLAG_KEY = 'mp_sub_renew_flag_v1';
const RENEW_TS_KEY = 'mp_sub_renew_ts_v1';
const SUBSCRIBE_TEMPLATES = {
  oil: 'yW76UF3lj9geE30fP44PwIlNEmQ0xQwafYusuuJ9pmo',
  brief: 'tyeXXfnhxIY0N5KZqpFjbH4nFk_pKD-NxCz1N2gj23k',
  festival: 'N0iDipyVyo7cbpLv52QoUnb9o1juexje0J2wLVVSf40',
  schedule: 'J_9t6tkb5vR38s78qwABdTYm4YXMLhhIR7zX6GHEWKc'
};

function jumpToQingshenji(source) {
  track('tool_use', { tool: `jump_qingshenji_${source || 'app'}`, ok: true });
  wx.navigateToMiniProgram({
    appId: QINGSHENJI_APPID,
    fail: () => {}
  });
}

function copyOfficialAccount() {
  wx.setClipboardData({
    data: GZH_ID,
    success: () => {
      track('tool_use', { tool: 'copy_gzh_jlh', ok: true });
      wx.showToast({ title: '已复制公众号 jlh-yjs，去微信搜一搜关注', icon: 'none', duration: 2500 });
    }
  });
}

function requestSubscribe(scene, opts) {
  const tplId = SUBSCRIBE_TEMPLATES[scene];
  if (!tplId || typeof wx.requestSubscribeMessage !== 'function') {
    wx.showToast({ title: '当前微信版本暂不支持订阅', icon: 'none' });
    return;
  }
  const extra = opts || {};
  wx.requestSubscribeMessage({
    tmplIds: [tplId],
    success: (res) => {
      if (res && res[tplId] === 'accept') {
        track('tool_use', { tool: `subscribe_${scene}`, ok: true });
        try { wx.setStorageSync(RENEW_FLAG_KEY, scene); } catch (e) {}
        wx.request({
          url: api.wxSubscribeApi,
          method: 'POST',
          header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
          data: { template_id: tplId, scene, prov: extra.prov || '' },
          success: () => {
            wx.showToast({ title: '已订阅提醒，届时将微信通知您', icon: 'none' });
          },
          fail: () => {
            wx.showToast({ title: '已授权订阅', icon: 'success' });
          }
        });
      } else {
        wx.showToast({ title: '您已取消本次订阅', icon: 'none' });
      }
    },
    fail: () => {
      wx.showToast({ title: '请先在小程序设置中开启订阅消息', icon: 'none' });
    }
  });
}

// 登记个人日程提醒（倒数日到期 / 房贷每月还款日），配合日程提醒模板 17406 定时推送
function subscribeSchedule(payload) {
  const tplId = SUBSCRIBE_TEMPLATES.schedule;
  if (!tplId || typeof wx.requestSubscribeMessage !== 'function') {
    wx.showToast({ title: '当前微信版本暂不支持订阅', icon: 'none' });
    return;
  }
  wx.requestSubscribeMessage({
    tmplIds: [tplId],
    success: (res) => {
      if (!res || res[tplId] !== 'accept') {
        wx.showToast({ title: '您已取消本次订阅', icon: 'none' });
        return;
      }
      try { wx.setStorageSync(RENEW_FLAG_KEY, 'schedule'); } catch (e) {}
      const headers = Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader());
      wx.request({
        url: api.wxSubscribeApi,
        method: 'POST',
        header: headers,
        data: { template_id: tplId, scene: 'schedule' }
      });
      wx.request({
        url: api.wxScheduleApi,
        method: 'POST',
        header: headers,
        data: payload,
        success: () => {
          track('schedule_add', { tool: payload.kind || 'schedule', action: payload.title || '', ok: true });
          wx.showToast({ title: '已开启微信提醒（建议勾选总是允许）', icon: 'none', duration: 2500 });
        },
        fail: () => {
          wx.showToast({ title: '已授权提醒，保存稍后重试', icon: 'none' });
        }
      });
    },
    fail: () => {
      wx.showToast({ title: '请先在小程序设置中开启订阅消息', icon: 'none' });
    }
  });
}

// 高频点击动作静默续攒订阅额度（必须在用户 tap 同步调用栈内触发，仅对已订阅过且超过 24 小时冷却的用户生效）
function tryRenewSubscribe(source) {
  try {
    const scene = wx.getStorageSync(RENEW_FLAG_KEY);
    if (!scene || !SUBSCRIBE_TEMPLATES[scene]) return;
    const lastTs = Number(wx.getStorageSync(RENEW_TS_KEY) || 0);
    if (Date.now() - lastTs < 24 * 3600 * 1000) return;
    const tplId = SUBSCRIBE_TEMPLATES[scene];
    if (typeof wx.requestSubscribeMessage !== 'function') return;
    wx.requestSubscribeMessage({
      tmplIds: [tplId],
      success: (res) => {
        try { wx.setStorageSync(RENEW_TS_KEY, Date.now()); } catch (e) {}
        if (res && res[tplId] === 'accept') {
          track('subscribe_renew', { tool: scene, action: source || '', ok: true });
          wx.request({
            url: api.wxSubscribeApi,
            method: 'POST',
            header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
            data: { template_id: tplId, scene }
          });
        }
      },
      fail: () => {}
    });
  } catch (e) {}
}

module.exports = {
  QINGSHENJI_APPID,
  GZH_ID,
  SUBSCRIBE_TEMPLATES,
  jumpToQingshenji,
  copyOfficialAccount,
  requestSubscribe,
  subscribeSchedule,
  tryRenewSubscribe
};
