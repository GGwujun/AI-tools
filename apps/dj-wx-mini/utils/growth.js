const api = require('../config/api');
const auth = require('./auth');
const { track } = require('./track');

const QINGSHENJI_APPID = 'wxae7821e18fdbe0e4';
const GZH_ID = 'jlh-yjs';
const SUBSCRIBE_TEMPLATES = {
  oil: 'yW76UF3lj9geE30fP44PwIlNEmQ0xQwafYusuuJ9pmo',
  brief: 'tyeXXfnhxIY0N5KZqpFjbH4nFk_pKD-NxCz1N2gj23k',
  festival: 'N0iDipyVyo7cbpLv52QoUnb9o1juexje0J2wLVVSf40'
};

function jumpToQingshenji(source) {
  track('tool_use', { tool: `jump_qingshenji_${source || 'app'}`, ok: true });
  wx.navigateToMiniProgram({
    appId: QINGSHENJI_APPID,
    fail: () => {
      // 用户取消跳转时不打扰
    }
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

function requestSubscribe(scene) {
  const tplId = SUBSCRIBE_TEMPLATES[scene];
  if (!tplId || typeof wx.requestSubscribeMessage !== 'function') {
    wx.showToast({ title: '当前微信版本暂不支持订阅', icon: 'none' });
    return;
  }
  wx.requestSubscribeMessage({
    tmplIds: [tplId],
    success: (res) => {
      if (res && res[tplId] === 'accept') {
        track('tool_use', { tool: `subscribe_${scene}`, ok: true });
        wx.request({
          url: api.wxSubscribeApi,
          method: 'POST',
          header: Object.assign({ 'Content-Type': 'application/json' }, auth.getAuthHeader()),
          data: { template_id: tplId, scene },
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

module.exports = {
  QINGSHENJI_APPID,
  GZH_ID,
  SUBSCRIBE_TEMPLATES,
  jumpToQingshenji,
  copyOfficialAccount,
  requestSubscribe
};
