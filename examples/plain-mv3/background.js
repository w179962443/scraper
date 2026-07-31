const MENU_ID = 'extract-current-page';
const MATCHES = ['https://example.com/*'];
const OFFSCREEN_PATH = 'offscreen.html';
let creatingOffscreen = null;

async function ensureMenu() {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: MENU_ID,
    title: '获取当前页面数据',
    contexts: ['all'],
    documentUrlPatterns: MATCHES,
  });
}

async function ensureOffscreen() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl],
  });
  if (contexts.length > 0) return;

  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['BLOBS'],
        justification: '创建当前页导出文件的 Blob URL。',
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

function safePart(value) {
  return String(value)
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

function buildFileName(dataset) {
  const timestamp = dataset.extractedAt
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
    .replace('T', '-');
  const site = safePart(dataset.site) || 'site';
  const pageType = safePart(dataset.pageType) || 'page';
  return `${site}/${site}_${pageType}_${timestamp}.json`;
}

async function notify(tabId, level, text) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'SHOW_NOTICE', level, text });
  } catch {
    // 页面可能已经刷新或关闭。
  }
}

async function exportCurrentPage(tabId) {
  const response = await chrome.tabs.sendMessage(tabId, {
    type: 'EXTRACT_CURRENT_PAGE',
  });
  if (!response?.ok) throw new Error(response?.error || '页面没有返回数据。');

  const content = JSON.stringify(response.dataset, null, 2);
  await ensureOffscreen();
  const blobResponse = await chrome.runtime.sendMessage({
    type: 'CREATE_BLOB_URL',
    target: 'offscreen',
    content,
    mimeType: 'application/json;charset=utf-8',
  });
  if (!blobResponse?.ok) throw new Error(blobResponse?.error || '文件创建失败。');

  const filename = buildFileName(response.dataset);
  await chrome.downloads.download({
    url: blobResponse.url,
    filename,
    conflictAction: 'uniquify',
    saveAs: false,
  });
  await notify(tabId, 'success', `已保存：${filename}`);
}

chrome.runtime.onInstalled.addListener(() => void ensureMenu());
chrome.runtime.onStartup.addListener(() => void ensureMenu());
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || tab?.id == null) return;
  void exportCurrentPage(tab.id).catch(async (error) => {
    const text = error instanceof Error ? error.message : '导出失败。';
    console.error('[plain-domain-scraper]', error);
    await notify(tab.id, 'error', text);
  });
});
