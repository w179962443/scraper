import { browser, type Browser } from 'wxt/browser';
import { buildFileName } from '../lib/file-name';
import { serializeDataset } from '../lib/exporters';
import { downloadRecordMedia } from '../lib/media-downloader';
import { SITE } from '../lib/site-config';
import { version as backgroundVersion } from '../package.json';
import { waitForFileDownload } from '../lib/download-state';
import { assertBatchTab, waitForBatchTab } from '../lib/batch-tab-readiness';
import { publicZhihuPageUrl } from '../lib/zhihu-page-url';
import {
  batchPageFilename, batchReport, createWindowBatch, isBatchControlSender, runWindowBatch,
  type BatchItem, type BatchPageResult, type WindowBatchJob,
} from '../lib/window-batch';
import type {
  BlobUrlResponse,
  CreateBlobUrlMessage,
  ExtensionMessage,
  ExtractionResponse,
  ShowNoticeMessage,
  PageReadyResponse,
} from '../lib/types';

const MENU_ID = 'extract-current-page';
const BATCH_MENU_ID = 'extract-window-pages';
const BATCH_STORAGE_KEY = 'windowBatch';
const OFFSCREEN_PATH = '/offscreen.html';
let creatingOffscreenDocument: Promise<void> | null = null;
let activeJob: WindowBatchJob | null = null;
let startingBatch: Promise<void> | null = null;
let recoveringBatch: Promise<WindowBatchJob | null> | null = null;

async function ensureContextMenu(): Promise<void> {
  await browser.contextMenus.removeAll();
  browser.contextMenus.create({
    id: MENU_ID,
    title: SITE.contextMenuTitle,
    contexts: ['all'],
    documentUrlPatterns: [...SITE.matches],
  });
  browser.contextMenus.create({
    id: BATCH_MENU_ID,
    title: SITE.batchContextMenuTitle,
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

async function extractAndDownload(tabId: number, batch?: { job: WindowBatchJob; item: BatchItem }): Promise<BatchPageResult> {
  const request = browser.tabs.sendMessage(tabId, {
    type: 'EXTRACT_CURRENT_PAGE',
  } satisfies ExtensionMessage);
  const response = (batch ? await withDeadline(request, 120_000, '页面提取超时，请检查评论加载状态后重试。')
    : await request) as ExtractionResponse;

  if (!response?.ok) {
    throw new Error(response?.error ?? '页面没有返回提取结果。');
  }

  const dataset = response.dataset;
  if (batch) {
    assertBatchTab(await getBatchTab(tabId), batch.job.windowId, batch.item.url);
    if (publicZhihuPageUrl(dataset.sourceUrl) !== batch.item.url) {
      throw new Error('提取期间页面地址已改变，本页未导出。');
    }
  }
  if (dataset.pageType === 'answer-detail') {
    dataset.summary = { ...dataset.summary, backgroundVersion };
  }
  const format = batch ? 'json' : SITE.exportFormat;
  const extension = format === 'csv' ? 'csv' : 'json';
  const filename = batch ? batchPageFilename(batch.job, batch.item) : buildFileName(dataset, extension);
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

  const exported = serializeDataset(dataset, format);
  const blobUrl = await createBlobUrl(exported.content, exported.mimeType);

  const downloadId = await browser.downloads.download({
    url: blobUrl,
    filename,
    saveAs: SITE.saveAs,
    conflictAction: 'uniquify',
  });
  if (batch) await waitForFileDownload(downloadId);

  const mediaNote =
    mediaSummary.total > 0
      ? `，媒体文件 ${mediaSummary.succeeded}/${mediaSummary.total} 个成功`
      : '';
  const commentNote =
    dataset.pageType === 'answer-detail' || dataset.pageType === 'article'
      ? `，当前页评论 ${dataset.records.reduce((count, record) =>
          count + (Array.isArray(record.comments) ? record.comments.length : 0), 0)} 条`
      : '';
  const level = mediaSummary.succeeded < mediaSummary.total ? 'error' : 'success';
  await notifyTab(tabId, level, `已保存：${filename}${commentNote}${mediaNote}`);
  return {
    filename, recordCount: dataset.records.length,
    commentCount: dataset.records.reduce((count, record) =>
      count + (Array.isArray(record.comments) ? record.comments.length : 0), 0),
    mediaTotal: mediaSummary.total, mediaSucceeded: mediaSummary.succeeded,
  };
}

function withDeadline<T>(promise: Promise<T>, timeoutMs: number, error: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(error)), timeoutMs);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function getBatchTab(tabId: number): Promise<Browser.tabs.Tab> {
  try { return await browser.tabs.get(tabId); }
  catch { throw new Error('标签页或窗口已关闭，本次未导出。'); }
}

async function checkpoint(job: WindowBatchJob): Promise<void> {
  await browser.storage.session.set({ [BATCH_STORAGE_KEY]: job });
}

async function saveBatchReport(job: WindowBatchJob): Promise<number> {
  const url = await createBlobUrl(JSON.stringify(batchReport(job), null, 2), 'application/json;charset=utf-8');
  const id = await browser.downloads.download({
    url, filename: `${job.folder}/results.json`, saveAs: false, conflictAction: 'uniquify',
  });
  await waitForFileDownload(id);
  return id;
}

async function readBatch(): Promise<WindowBatchJob | null> {
  if (activeJob) return activeJob;
  if (!recoveringBatch) recoveringBatch = recoverStoredBatch().finally(() => { recoveringBatch = null; });
  return recoveringBatch;
}

async function recoverStoredBatch(): Promise<WindowBatchJob | null> {
  const stored = (await browser.storage.session.get(BATCH_STORAGE_KEY))[BATCH_STORAGE_KEY] as WindowBatchJob | undefined;
  if (!stored) return null;
  if (stored.status === 'running' || stored.status === 'stopping') {
    // 只恢复已记录的结果，不重复下载状态不明的页面。
    stored.status = 'interrupted';
    stored.phase = 'finished';
    stored.completedAt = new Date().toISOString();
    stored.coordinatorError = '扩展后台已中断，未自动重跑。请检查已下载文件后重新触发批量导出。';
    for (const item of stored.items) {
      if (item.status === 'exporting') {
        item.status = 'failed';
        item.error = '后台中断，无法确认本页文件是否已保存，请检查下载列表。';
      }
    }
    await checkpoint(stored);
  }
  if (stored.summaryDownloadId === null && stored.reportError === null) {
    try { stored.summaryDownloadId = await saveBatchReport(stored); }
    catch { stored.reportError = '结果清单下载失败，请在进度窗口查看。'; }
    await checkpoint(stored);
  }
  return stored;
}

async function openBatchWindow(job: WindowBatchJob): Promise<void> {
  if (job.progressWindowId !== null) {
    try {
      await browser.windows.update(job.progressWindowId, { focused: true });
      return;
    } catch { /* 进度窗口已被关闭，重新展示进度。 */ }
  }
  const window = await browser.windows.create({
    url: browser.runtime.getURL(`/batch.html?job=${encodeURIComponent(job.id)}`),
    type: 'popup', width: 820, height: 640, focused: true,
  });
  job.progressWindowId = window?.id ?? null;
  if (job.progressWindowId === null) throw new Error('无法创建进度窗口。');
  await checkpoint(job);
}

async function startWindowBatch(sourceTab: Browser.tabs.Tab): Promise<void> {
  if (activeJob) { await openBatchWindow(activeJob); return; }
  if (sourceTab.id == null || sourceTab.windowId < 0) return;
  const tabs = await browser.tabs.query({ windowId: sourceTab.windowId, url: [...SITE.matches] });
  const job = createWindowBatch(tabs, sourceTab.windowId, sourceTab.id, new Date().toISOString(), crypto.randomUUID());
  activeJob = job;
  // 在第一条 reload 前挂载监听，确保不能把旧内容脚本当作新页面。
  const reloads = new Map<number, { loading: boolean; complete: boolean }>();
  const onUpdated = (tabId: number, change: Browser.tabs.OnUpdatedInfo): void => {
    const load = reloads.get(tabId);
    if (!load) return;
    if (change.status === 'loading') { load.loading = true; load.complete = false; }
    if (change.status === 'complete' && load.loading) load.complete = true;
  };
  browser.tabs.onUpdated.addListener(onUpdated);
  // 有限批量任务运行期间保持后台活跃；完成后立即停止，不长期监听页面。
  const heartbeat = setInterval(() => {
    void browser.storage.session.get(BATCH_STORAGE_KEY).catch(() => undefined);
  }, 20_000);
  try {
    await checkpoint(job);
    await openBatchWindow(job);
  } catch {
    clearInterval(heartbeat);
    browser.tabs.onUpdated.removeListener(onUpdated);
    activeJob = null;
    throw new Error('无法打开批量进度窗口，请检查扩展状态后重试。');
  }
  void runWindowBatch(job, {
    checkpoint,
    refresh: async (item) => {
      assertBatchTab(await getBatchTab(item.tabId), job.windowId, item.url);
      reloads.set(item.tabId, { loading: false, complete: false });
      try { await browser.tabs.reload(item.tabId); }
      catch { throw new Error('页面刷新失败，请检查标签页是否仍然打开。'); }
    },
    prepare: async (item) => {
      await waitForBatchTab(job.windowId, item.url, backgroundVersion, {
        get: () => getBatchTab(item.tabId),
        activate: async () => {
          try { await browser.tabs.update(item.tabId, { active: true }); }
          catch { throw new Error('标签页无法激活，请检查原窗口是否仍然打开。'); }
        },
        freshLoadCompleted: () => reloads.get(item.tabId)?.complete === true,
        resetFreshLoad: () => { reloads.set(item.tabId, { loading: false, complete: false }); },
        probe: async () => await withDeadline(browser.tabs.sendMessage(item.tabId,
          { type: 'CHECK_PAGE_READY' } satisfies ExtensionMessage), 2000, '页面尚未响应。') as PageReadyResponse,
        now: Date.now,
        pause: () => new Promise((resolve) => setTimeout(resolve, 300)),
        stopped: () => job.stopRequested,
      });
      if (!job.stopRequested) await browser.windows.update(job.windowId, { focused: true });
    },
    exportPage: (item) => extractAndDownload(item.tabId, { job, item }),
    restore: async () => {
      const tab = await getBatchTab(job.originalTabId);
      if (tab.windowId !== job.windowId) throw new Error('原标签页已移动。');
      await browser.tabs.update(job.originalTabId, { active: true });
    },
    saveReport: saveBatchReport,
    now: () => new Date().toISOString(),
  }).catch(async () => {
    job.status = 'interrupted';
    job.coordinatorError = '批量任务中断，无法保存进度，请检查 Chrome 下载列表。';
    await checkpoint(job).catch(() => undefined);
  }).finally(() => {
    clearInterval(heartbeat);
    browser.tabs.onUpdated.removeListener(onUpdated);
    activeJob = null;
    if (job.progressWindowId !== null) {
      void browser.windows.update(job.progressWindowId, { focused: true }).catch(() => undefined);
    }
  });
}

function triggerWindowBatch(tab: Browser.tabs.Tab): void {
  if (startingBatch) return;
  startingBatch = startWindowBatch(tab).catch(async () => {
    if (tab.id != null) await notifyTab(tab.id, 'error', '无法开始批量导出，请检查扩展的站点访问权限后重试。');
  }).finally(() => { startingBatch = null; });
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
      if (info.menuItemId === BATCH_MENU_ID && tab) { triggerWindowBatch(tab); return; }
      if (info.menuItemId !== MENU_ID || tab?.id == null) return;
      if (activeJob) {
        void notifyTab(tab.id, 'info', '正在批量导出，请等待完成或在进度窗口停止。');
        return;
      }

      void extractAndDownload(tab.id).catch(async (error: unknown) => {
        const message =
          error instanceof Error ? error.message : '导出过程中发生未知错误。';
        await notifyTab(tab.id!, 'error', message);
      });
    });
    browser.action.onClicked.addListener(triggerWindowBatch);
    browser.windows.onRemoved.addListener((windowId) => {
      if (activeJob?.progressWindowId === windowId && activeJob.phase !== 'finished') {
        activeJob.stopRequested = true;
        activeJob.status = 'stopping';
        void checkpoint(activeJob).catch(() => undefined);
      }
    });
    browser.runtime.onMessage.addListener((message: ExtensionMessage, sender) => {
      if (message.type !== 'GET_WINDOW_BATCH' && message.type !== 'STOP_WINDOW_BATCH') return undefined;
      if (sender.id !== browser.runtime.id ||
        !isBatchControlSender(sender.url, browser.runtime.getURL('/'), message.jobId)) return undefined;
      return (async () => {
        const job = await readBatch();
        if (!job || job.id !== message.jobId) return null;
        if (message.type === 'STOP_WINDOW_BATCH' && job.phase !== 'finished') {
          job.stopRequested = true;
          job.status = 'stopping';
          await checkpoint(job);
        }
        return job;
      })();
    });
  },
});
