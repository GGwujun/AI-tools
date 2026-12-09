const inspiration = require('../../../utils/inspiration-store');

Page({
  data: {
    itemKey: '',
    item: {
      title: '未命名素材',
      cover: '/images/gfgzh.jpeg',
      platformText: '素材',
      sourceUrl: ''
    },
    folderId: '',
    folderName: '',
    note: '',
    saveStatus: '本地自动保存',
    quickTags: ['黄金3秒', '运镜转场', 'BGM卡点', '可复用话术']
  },

  onLoad(options) {
    let payload = {};
    if (options && options.payload) {
      try {
        payload = JSON.parse(decodeURIComponent(options.payload));
      } catch (e) { payload = {}; }
    }
    const itemKey = payload.itemKey || payload.sourceUrl || '';
    const meta = inspiration.getItemMeta(itemKey);
    this.setData({
      itemKey,
      item: {
        title: payload.title || '未命名素材',
        cover: payload.cover || '/images/gfgzh.jpeg',
        platformText: payload.platformText || '素材',
        sourceUrl: payload.sourceUrl || ''
      },
      folderId: meta.folderId || '',
      folderName: inspiration.getFolderName(meta.folderId),
      note: meta.note || ''
    });
  },

  onNoteInput(e) {
    const note = e.detail.value || '';
    this.setData({ note, saveStatus: '已保存 ✓' });
    inspiration.saveItemMeta(this.data.itemKey, { note });
  },

  insertTag(e) {
    const tag = e.currentTarget.dataset.tag;
    const prefix = this.data.note ? `${this.data.note}\n` : '';
    const note = `${prefix}【${tag}】`;
    this.setData({ note, saveStatus: '已保存 ✓' });
    inspiration.saveItemMeta(this.data.itemKey, { note });
  },

  pickFolder() {
    const folders = inspiration.getFolders();
    const names = folders.map((f) => f.name).concat(['取消归类']);
    wx.showActionSheet({
      itemList: names,
      success: (res) => {
        if (res.tapIndex < folders.length) {
          const picked = folders[res.tapIndex];
          inspiration.saveItemMeta(this.data.itemKey, { folderId: picked.id });
          this.setData({ folderId: picked.id, folderName: picked.name, saveStatus: '已保存 ✓' });
        } else {
          inspiration.saveItemMeta(this.data.itemKey, { folderId: '' });
          this.setData({ folderId: '', folderName: '', saveStatus: '已保存 ✓' });
        }
      }
    });
  },

  copyNote() {
    const { item, note } = this.data;
    const content = `【素材】${item.title}\n【链接】${item.sourceUrl}\n【拆解笔记】\n${note || '（暂无笔记）'}`;
    wx.setClipboardData({
      data: content,
      success: () => wx.showToast({ title: '已复制素材与笔记', icon: 'success' })
    });
  },

  goPipeline() {
    const url = this.data.item.sourceUrl || '';
    const q = url ? `?url=${encodeURIComponent(url)}` : '';
    wx.navigateTo({ url: `/pages/tools/pipeline${q}` });
  }
});
