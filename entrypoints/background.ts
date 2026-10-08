import { browser } from 'wxt/browser';
import { buildFileName } from '../lib/file-name';
import { serializeDataset } from '../lib/exporters';
import { downloadRecordMedia } from '../lib/media-downloader';
import { SITE } from '../lib/site-config';
import type {
  BlobUrlResponse,
  CreateBlobUrlMessage,
  ExtensionMessage,
  ExtractionResponse,
  ShowNoticeMessage,
} from '../lib/types';

const MENU_ID = 'extract-current-page';
const OFFSCREEN_PATH = '/offscreen.html';
let creatingOffscreenDocument: Promise<void> | null = null;

async function ensureContextMenu(): Promise<void> {
  await browser.contextMenus.removeAll();
  browser.contextMenus.create({
    id: MENU_ID,
    title: SITE.contextMenuTitle,
    contexts: ['all'],
    documentUrlPatterns: [...SITE.matches],
  });
}

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = browser.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await browser.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl],
  });

  if (contexts.length > 0) return;

  if (!creatingOffscreenDocument) {
    creatingOffscreenDocument = browser.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['BLOBS'],
        justification: '把当前页面提取结果转换为可下载的 Blob 文件。',
      })
      .finally(() => {
        creatingOffscreenDocument = null;
      });
  }

  await creatingOffscreenDocument;
}

async function createBlobUrl(
  content: string,
  mimeType: string,
): Promise<string> {
  await ensureOffscreenDocument();

  const message: CreateBlobUrlMessage = {
    type: 'CREATE_BLOB_URL',
    target: 'offscreen',
    content,
    mimeType,
  };
  const response = (await browser.runtime.sendMessage(message)) as BlobUrlResponse;

  if (!response?.ok) {
    throw new Error(response?.error ?? '无法创建下载文件。');
  }

  return response.url;
}

async function notifyTab(
  tabId: number,
  level: ShowNoticeMessage['level'],
  text: string,
): Promise<void> {
  const message: ExtensionMessage = { type: 'SHOW_NOTICE', level, text };
  try {
    await browser.tabs.sendMessage(tabId, message);
  } catch {
    // 页面可能刚好刷新或关闭；下载本身不受影响。
  }
}

async function extractAndDownload(tabId: number): Promise<void> {
  const response = (await browser.tabs.sendMessage(tabId, {
    type: 'EXTRACT_CURRENT_PAGE',
  } satisfies ExtensionMessage)) as ExtractionResponse;

  if (!response?.ok) {
    throw new Error(response?.error ?? '页面没有返回提取结果。');
  }

  const dataset = response.dataset;
  const extension = SITE.exportFormat === 'csv' ? 'csv' : 'json';
  const filename = buildFileName(dataset, extension);
  // 媒体文件和主文件放在同一个以时间戳命名的子目录下，方便对应查找。
  const mediaDir = filename.replace(/\.[^./]+$/, '_files');

  const mediaCount = dataset.records.reduce(
    (count, record) =>
      count +
      (Array.isArray(record.media) ? record.media.length : 0) +
      (Array.isArray(record.questionMedia) ? record.questionMedia.length : 0),
    0,
  );
  if (mediaCount > 0) {
    await notifyTab(tabId, 'info', `正在下载 ${mediaCount} 个图片/视频文件…`);
  }

  // 必须在序列化之前完成，这样导出的 JSON/CSV 才会带上下载后的本地路径。
  const mediaSummary = await downloadRecordMedia(dataset.records, mediaDir);

  const exported = serializeDataset(dataset, SITE.exportFormat);
  const blobUrl = await createBlobUrl(exported.content, exported.mimeType);

  await browser.downloads.download({
    url: blobUrl,
    filename,
    saveAs: SITE.saveAs,
    conflictAction: 'uniquify',
  });

  const mediaNote =
    mediaSummary.total > 0
      ? `，媒体文件 ${mediaSummary.succeeded}/${mediaSummary.total} 个成功`
      : '';
  const commentNote =
    dataset.pageType === 'question' || dataset.pageType === 'answer-detail'
      ? `，当前页评论 ${dataset.records.reduce((count, record) =>
          count + (Array.isArray(record.comments) ? record.comments.length : 0), 0)} 条`
      : '';
  const level = mediaSummary.succeeded < mediaSummary.total ? 'error' : 'success';
  await notifyTab(tabId, level, `已保存：${filename}${commentNote}${mediaNote}`);
}


export default defineBackground({
  type: 'module',

  main() {
    browser.runtime.onInstalled.addListener(() => {
      void ensureContextMenu();
    });

    browser.runtime.onStartup.addListener(() => {
      void ensureContextMenu();
    });

    browser.contextMenus.onClicked.addListener((info, tab) => {
      if (info.menuItemId !== MENU_ID || tab?.id == null) return;

      void extractAndDownload(tab.id).catch(async (error: unknown) => {
        const message =
          error instanceof Error ? error.message : '导出过程中发生未知错误。';
        await notifyTab(tab.id!, 'error', message);
        console.error('[domain-page-scraper]', error);
      });
    });
  },
});
