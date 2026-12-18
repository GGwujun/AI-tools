const { getParseTasks, getParseTaskResult } = require('../../utils/task-store');
const { inferPlatformLabelFromUrl } = require('../../utils/parse-link');
const storage = require('../../utils/safe-storage');
const inspiration = require('../../utils/inspiration-store');
const { track, trackPageView } = require('../../utils/track');

const DAY_MS = 24 * 60 * 60 * 1000;

function formatTime(dateString) {
  if (!dateString) return '刚刚';
  const ts = new Date(dateString).getTime();
  if (Number.isNaN(ts)) return '刚刚';

  const diff = Date.now() - ts;
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / DAY_MS);

  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (hours < 24) return `${hours} 小时前`;
  if (days < 7) return `${days} 天前`;
  return String(dateString).slice(5, 10).replace('-', '/');
}

function getUniqueKey(item) {
  const sourceUrl = item.meta?.sourceUrl || item.rawInput || item.url || '';
  if (sourceUrl) return sourceUrl.trim();
  return String(item.id || Math.random());
}

function buildPlatformChips(items) {
  const names = new Set();
  items.forEach((item) => {
    const label = item.platformText;
    if (label && label !== '未知平台' && label !== '来源链接') names.add(label);
  });
  const chips = [{ id: 'all', name: '全部平台' }];
  names.forEach((name) => chips.push({ id: name, name }));
  return chips;
}

Page({
  data: {
    fallbackCover: '/images/gfgzh.jpeg',
    keyword: '',
    activeFilter: 'all',
    filters: [
      { id: 'all', name: '全部' },
      { id: 'video', name: '视频' },
      { id: 'image', name: '图集' },
      { id: 'favorite', name: '收藏' }
    ],
    activePlatform: 'all',
    platformChips: [{ id: 'all', name: '全部平台' }],
    folders: [],
    activeFolder: 'all',
    allItems: [],
    displayItems: [],
    manageMode: false,
    selectedKeys: [],
    selectedCount: 0,
    allSelected: false,
    showCompareDrawer: false,
    compareItems: [],
    coTags: []
  },

  onLoad() {
    this.loadData();
  },

  onShow() {
    this.loadData();
  },

  onCoverError(e) {
    const index = e.currentTarget.dataset.index;
    if (index == null || !this.data.displayItems[index]) return;
    this.setData({ [`displayItems[${index}].cover`]: this.data.fallbackCover });
  },

  // 3 源唯一去重合并（parseHistory + favorites + parseTasks）
  loadData() {
    const history = storage.get('parseHistory', []) || [];
    const favorites = storage.get('favorites', []) || [];
    const tasks = getParseTasks() || [];

    const favKeySet = new Set(favorites.map((f) => getUniqueKey(f)));
    const mergedMap = new Map();

    const upsert = (raw, sourceKind) => {
      if (!raw) return;
      const key = getUniqueKey(raw);
      const createdAt = raw.createdAt || raw.updatedAt || raw.meta?.parsedAt || new Date().toISOString();
      const ts = new Date(createdAt).getTime() || 0;
      const pics = raw.pics || [];
      const type = raw.type || (raw.downurl ? 'video' : (pics.length ? 'image' : (raw.typeLabel === '无损图集' ? 'image' : 'video')));
      const cover = raw.cover || raw.photo || this.data.fallbackCover;
      const title = raw.title || raw.rawInput || '未命名素材';
      const url = raw.url || raw.videourl || raw.rawInput || '';
      const platformText = raw.meta?.platformLabel || raw.platformLabel || inferPlatformLabelFromUrl(url);

      const existing = mergedMap.get(key);
      if (existing) {
        existing.isFavorite = existing.isFavorite || sourceKind === 'favorite' || favKeySet.has(key);
        if (existing.cover === this.data.fallbackCover && cover !== this.data.fallbackCover) {
          existing.cover = cover;
        }
        if (ts > existing.ts) {
          existing.ts = ts;
          existing.timeText = formatTime(createdAt);
        }
        return;
      }

      mergedMap.set(key, {
        itemKey: key,
        id: raw.id || key,
        sourceKind,
        title,
        cover: cover ? String(cover).replace(/^http:\/\//i, 'https://') : '',
        url,
        sourceUrl: raw.meta?.sourceUrl || raw.rawInput || url,
        platformText,
        type,
        picsCount: pics.length || 1,
        timeText: formatTime(createdAt),
        ts,
        maybeExpired: ts > 0 && (Date.now() - ts) > DAY_MS,
        isFavorite: sourceKind === 'favorite' || favKeySet.has(key),
        raw
      });
    };

    favorites.forEach((item) => upsert(item, 'favorite'));
    history.forEach((item) => upsert(item, 'history'));
    tasks.forEach((task) => {
      if (task.status === 'success') {
        const res = getParseTaskResult(task.id);
        if (res) {
          upsert({
            id: task.id,
            title: res.title || task.title,
            cover: res.photo,
            url: res.videourl || res.pics?.[0] || task.url,
            downurl: res.downurl,
            pics: res.pics,
            meta: res.meta,
            rawInput: task.rawInput,
            createdAt: res.meta?.parsedAt || task.updatedAt || task.createdAt
          }, 'task');
        }
      }
    });

    const allItems = Array.from(mergedMap.values())
      .map((item) => {
        const meta = inspiration.getItemMeta(item.itemKey);
        const noteText = String(meta.note || '').trim();
        return {
          ...item,
          folderId: meta.folderId || '',
          folderName: inspiration.getFolderName(meta.folderId),
          note: noteText,
          noteSnippet: noteText ? noteText.replace(/\s+/g, ' ').slice(0, 42) : ''
        };
      })
      .sort((a, b) => b.ts - a.ts);

    this.setData({
      allItems,
      folders: inspiration.getFolders(),
      platformChips: buildPlatformChips(allItems)
    }, () => this.applyFilters());
  },

  onKeywordInput(e) {
    this.setData({ keyword: e.detail.value || '' }, () => this.applyFilters());
  },

  clearKeyword() {
    this.setData({ keyword: '' }, () => this.applyFilters());
  },

  resetFilters() {
    this.setData({
      keyword: '',
      activeFilter: 'all',
      activePlatform: 'all'
    }, () => this.applyFilters());
  },

  switchFilter(e) {
    this.setData({ activeFilter: e.currentTarget.dataset.id }, () => this.applyFilters());
  },

  switchPlatform(e) {
    this.setData({ activePlatform: e.currentTarget.dataset.id }, () => this.applyFilters());
  },

  switchFolder(e) {
    this.setData({ activeFolder: e.currentTarget.dataset.id }, () => this.applyFilters());
  },

  createFolder() {
    wx.showModal({
      title: '新建灵感文件夹',
      editable: true,
      placeholderText: '如：口播开头 / 爆款BGM',
      success: (res) => {
        if (!res.confirm) return;
        const name = (res.content || '').trim();
        if (!name) return;
        const created = inspiration.addFolder(name);
        if (created) {
          this.setData({ folders: inspiration.getFolders(), activeFolder: created.id }, () => this.applyFilters());
          wx.showToast({ title: `已创建「${created.name}」`, icon: 'success' });
        }
      }
    });
  },

  exportCurrentList() {
    const list = this.data.displayItems || [];
    if (!list.length) {
      wx.showToast({ title: '当前列表为空', icon: 'none' });
      return;
    }
    const text = list.map((item, idx) => (
      `${idx + 1}. [${item.platformText}] ${item.title}\n链接：${item.sourceUrl}${item.note ? '\n笔记：' + item.note : ''}`
    )).join('\n\n');
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: `已导出 ${list.length} 条文案与笔记`, icon: 'success' })
    });
  },

  openNoteEditor(e) {
    const key = e.currentTarget.dataset.key;
    const target = this.data.allItems.find((i) => i.itemKey === key);
    if (!target) return;
    const payload = {
      itemKey: target.itemKey,
      title: target.title,
      cover: target.cover,
      platformText: target.platformText,
      sourceUrl: target.sourceUrl || target.url
    };
    wx.navigateTo({
      url: `/pages/kj/note/note?payload=${encodeURIComponent(JSON.stringify(payload))}`
    });
  },

  applyFilters() {
    const { activeFilter, activePlatform, activeFolder, keyword, allItems, selectedKeys } = this.data;
    const selectedSet = new Set(selectedKeys);
    let list = allItems;

    if (activeFolder !== 'all') {
      list = list.filter((item) => item.folderId === activeFolder);
    }

    if (activeFilter === 'video' || activeFilter === 'image') {
      list = list.filter((item) => item.type === activeFilter);
    } else if (activeFilter === 'favorite') {
      list = list.filter((item) => item.isFavorite);
    }

    if (activePlatform !== 'all') {
      list = list.filter((item) => item.platformText === activePlatform);
    }

    const kw = String(keyword || '').trim().toLowerCase();
    if (kw) {
      list = list.filter((item) => `${item.title}${item.platformText}${item.note || ''}${item.folderName || ''}`.toLowerCase().includes(kw));
    }

    const displayItems = list.map((item) => ({
      ...item,
      selected: selectedSet.has(item.itemKey)
    }));

    this.setData({
      displayItems,
      selectedCount: selectedKeys.length,
      allSelected: displayItems.length > 0 && displayItems.every((i) => selectedSet.has(i.itemKey))
    });
  },

  toggleManageMode() {
    const next = !this.data.manageMode;
    this.setData({
      manageMode: next,
      selectedKeys: [],
      selectedCount: 0,
      allSelected: false
    }, () => this.applyFilters());
  },

  toggleSelectAll() {
    const { allSelected, displayItems } = this.data;
    const nextKeys = allSelected ? [] : displayItems.map((i) => i.itemKey);
    this.setData({ selectedKeys: nextKeys }, () => this.applyFilters());
  },

  deleteSelected() {
    const keys = this.data.selectedKeys;
    if (!keys.length) {
      wx.showToast({ title: '请先选择要删除的素材', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '确认删除',
      content: `确定从素材库删除已选的 ${keys.length} 条记录？`,
      success: (res) => {
        if (!res.confirm) return;
        this.removeItemsByKeys(keys);
        this.setData({ manageMode: false, selectedKeys: [] });
        this.loadData();
        wx.showToast({ title: `已删除 ${keys.length} 条`, icon: 'success' });
      }
    });
  },

  removeItemsByKeys(keys) {
    const keySet = new Set(keys);
    const history = (storage.get('parseHistory', []) || []).filter((i) => !keySet.has(getUniqueKey(i)));
    const favorites = (storage.get('favorites', []) || []).filter((i) => !keySet.has(getUniqueKey(i)));
    const tasks = (storage.get('parseTasks', []) || []).filter((i) => !keySet.has(getUniqueKey(i)));
    storage.set('parseHistory', history);
    storage.set('favorites', favorites);
    storage.set('parseTasks', tasks);
  },

  toggleFavorite(e) {
    const key = e.currentTarget.dataset.key;
    const target = this.data.allItems.find((i) => i.itemKey === key);
    if (!target) return;

    const favorites = storage.get('favorites', []) || [];
    if (target.isFavorite) {
      const nextFavs = favorites.filter((i) => getUniqueKey(i) !== key);
      storage.set('favorites', nextFavs);
      wx.showToast({ title: '已取消收藏', icon: 'none' });
    } else {
      const nextItem = {
        id: target.id,
        title: target.title,
        cover: target.cover,
        url: target.url,
        downurl: target.raw.downurl || '',
        pics: target.raw.pics || [],
        type: target.type,
        meta: target.raw.meta || { sourceUrl: target.sourceUrl, platformLabel: target.platformText },
        createdAt: new Date().toISOString()
      };
      favorites.unshift(nextItem);
      storage.set('favorites', favorites);
      wx.showToast({ title: '已加入收藏', icon: 'success' });
    }
    this.loadData();
  },

  openActionSheet(e) {
    const key = e.currentTarget.dataset.key;
    const target = this.data.allItems.find((i) => i.itemKey === key);
    if (!target) return;

    wx.showActionSheet({
      itemList: ['写拆解笔记 / 归类文件夹', '重新解析最新无水印链接', '复制原分享链接', '从素材库删除'],
      success: (res) => {
        if (res.tapIndex === 0) {
          this.openNoteEditor({ currentTarget: { dataset: { key } } });
        } else if (res.tapIndex === 1) {
          wx.navigateTo({
            url: `/pages/video/video?input=${encodeURIComponent(target.sourceUrl || target.url)}`
          });
        } else if (res.tapIndex === 2) {
          wx.setClipboardData({
            data: target.sourceUrl || target.url,
            success: () => wx.showToast({ title: '已复制原链接', icon: 'none' })
          });
        } else if (res.tapIndex === 3) {
          this.removeItemsByKeys([key]);
          this.loadData();
          wx.showToast({ title: '已删除', icon: 'none' });
        }
      }
    });
  },

  handleItemTap(e) {
    const key = e.currentTarget.dataset.key;
    if (this.data.manageMode) {
      const set = new Set(this.data.selectedKeys);
      if (set.has(key)) set.delete(key);
      else set.add(key);
      this.setData({ selectedKeys: Array.from(set) }, () => this.applyFilters());
      return;
    }

    const target = this.data.allItems.find((i) => i.itemKey === key);
    if (!target) return;

    const resultData = {
      title: target.title,
      photo: target.cover || this.data.fallbackCover,
      videourl: target.url,
      downurl: target.raw.downurl || '',
      pics: target.raw.pics || [],
      meta: target.raw.meta || { sourceUrl: target.sourceUrl, platformLabel: target.platformText }
    };

    wx.navigateTo({
      url: `/pages/video/video?data=${encodeURIComponent(JSON.stringify(resultData))}`
    });
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/home' });
  },

  noop() {},

  openCompareDrawer() {
    const picked = this.data.allItems.filter((i) => this.data.selectedKeys.includes(i.itemKey)).slice(0, 4);
    if (picked.length < 2) {
      wx.showToast({ title: '请至少勾选 2 条素材进行横评', icon: 'none' });
      return;
    }
    const tagFreq = {};
    let maxDigg = -1;
    let winIdx = 0;

    const compareItems = picked.map((item, idx) => {
      const stats = item.raw?.content?.stats || {};
      const digg = Number(stats.digg) || 0;
      const comment = Number(stats.comment) || 0;
      const collect = Number(stats.collect) || 0;
      if (digg > maxDigg) {
        maxDigg = digg;
        winIdx = idx;
      }
      const rawTags = (item.raw?.content?.hashtags || []).slice();
      if (!rawTags.length) {
        String(item.title || '').replace(/#([^#\s]+)/g, (_, t) => {
          rawTags.push(t.replace(/\[话题\]/g, '').trim());
          return _;
        });
      }
      rawTags.filter(Boolean).forEach((t) => {
        tagFreq[t] = (tagFreq[t] || 0) + 1;
      });
      const cleanTitle = String(item.title || '').replace(/#[^#\s]+(\[话题\])?#?/g, '').trim() || item.title;
      return {
        itemKey: item.itemKey,
        platformText: item.platformText,
        hook: cleanTitle.slice(0, 42),
        diggText: digg > 0 ? (digg >= 10000 ? `${(digg / 10000).toFixed(1)}w` : String(digg)) : '—',
        collectRate: digg > 0 && collect > 0 ? `${((collect / digg) * 100).toFixed(1)}%` : '—',
        ratioText: digg > 0 && comment > 0 ? `${(digg / comment).toFixed(1)} : 1` : '—',
        note: item.note || '',
        isWinner: false
      };
    });
    if (maxDigg > 0 && compareItems[winIdx]) {
      compareItems[winIdx].isWinner = true;
    }
    const coTags = Object.keys(tagFreq)
      .map((tag) => ({ tag, count: tagFreq[tag] }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);

    trackPageView('library_compare');
    track('tool_use', { tool: 'library_compare_run', ok: true });
    this.setData({ showCompareDrawer: true, compareItems, coTags });
  },

  closeCompareDrawer() {
    this.setData({ showCompareDrawer: false });
  },

  copySingleTag(e) {
    const tag = e.currentTarget.dataset.tag;
    if (!tag) return;
    wx.setClipboardData({
      data: `#${tag} `,
      success: () => wx.showToast({ title: '已复制标签', icon: 'success' })
    });
  },

  copyCoTags() {
    const text = (this.data.coTags || []).map((t) => `#${t.tag}`).join(' ');
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '已复制全部共现标签', icon: 'success' })
    });
  },

  exportSelectedBrief() {
    const picked = this.data.allItems.filter((i) => this.data.selectedKeys.includes(i.itemKey));
    if (!picked.length) {
      wx.showToast({ title: '请先勾选要导出的素材', icon: 'none' });
      return;
    }
    const lines = [`【爆款对标拍摄清单 · 共 ${picked.length} 条】`];
    picked.forEach((item, idx) => {
      lines.push(`\n${idx + 1}. [${item.platformText}] ${item.title}`);
      if (item.note) lines.push(`   拆解笔记：${item.note}`);
      lines.push(`   参考链接：${item.sourceUrl || item.url}`);
    });
    wx.setClipboardData({
      data: lines.join('\n'),
      success: () => {
        track('tool_use', { tool: 'library_export_brief', ok: true });
        wx.showToast({ title: '拍摄清单已复制，可直接发微信群', icon: 'none', duration: 2400 });
      }
    });
  }
});
