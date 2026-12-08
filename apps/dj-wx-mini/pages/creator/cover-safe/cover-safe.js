const PLATFORMS = [
  { id: 'douyin', name: '抖音 9:16', desc: '避开顶部搜索栏、右侧点赞栏及底部 22% 文案区' },
  { id: 'xhs', name: '小红书 3:4', desc: '避开上下边缘裁切与信息流角标，核心字居中' },
  { id: 'bili', name: 'B站 16:9', desc: '避开右下角时长角标与左下角播放量统计条' }
];

Page({
  data: {
    platforms: PLATFORMS,
    activePlat: 'douyin',
    currentPlatform: PLATFORMS[0],
    imagePath: '',
    showGuide: true
  },

  switchPlatform(e) {
    const id = e.currentTarget.dataset.id;
    const found = PLATFORMS.find((p) => p.id === id) || PLATFORMS[0];
    this.setData({ activePlat: found.id, currentPlatform: found });
  },

  toggleGuide() {
    this.setData({ showGuide: !this.data.showGuide });
  },

  chooseCover() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0];
        if (file && file.tempFilePath) {
          this.setData({ imagePath: file.tempFilePath });
        }
      }
    });
  }
});
