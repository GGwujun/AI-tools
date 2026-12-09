// v2.1 本地灵感文件夹与素材拆解笔记存储（纯本地 safe-storage，零登录门槛）
const storage = require('./safe-storage');

const FOLDERS_KEY = 'inspirationFolders_v21';
const NOTES_KEY = 'inspirationNotes_v21';

const DEFAULT_FOLDERS = [
  { id: 'hook', name: '黄金开头' },
  { id: 'camera', name: '运镜参考' },
  { id: 'shop', name: '探店脚本' }
];

function getFolders() {
  const saved = storage.get(FOLDERS_KEY, null);
  if (!Array.isArray(saved) || !saved.length) {
    storage.set(FOLDERS_KEY, DEFAULT_FOLDERS);
    return DEFAULT_FOLDERS.slice();
  }
  return saved;
}

function addFolder(name) {
  const clean = String(name || '').trim().slice(0, 12);
  if (!clean) return null;
  const folders = getFolders();
  if (folders.some((f) => f.name === clean)) {
    return folders.find((f) => f.name === clean);
  }
  const item = { id: `f_${Date.now()}`, name: clean };
  folders.push(item);
  storage.set(FOLDERS_KEY, folders);
  return item;
}

function getNotesMap() {
  return storage.get(NOTES_KEY, {}) || {};
}

function getItemMeta(itemKey) {
  const map = getNotesMap();
  return map[itemKey] || { folderId: '', note: '', updatedAt: '' };
}

function saveItemMeta(itemKey, patch) {
  if (!itemKey) return null;
  const map = getNotesMap();
  const prev = map[itemKey] || { folderId: '', note: '' };
  map[itemKey] = {
    ...prev,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  storage.set(NOTES_KEY, map);
  return map[itemKey];
}

function getFolderName(folderId) {
  if (!folderId) return '';
  const found = getFolders().find((f) => f.id === folderId);
  return found ? found.name : '';
}

module.exports = {
  getFolders,
  addFolder,
  getNotesMap,
  getItemMeta,
  saveItemMeta,
  getFolderName
};
