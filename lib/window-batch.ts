import { compactTimestamp, safePart } from './file-name';
import { isTargetZhihuUrl, publicZhihuPageUrl, zhihuPageType } from './zhihu-page-url';
import type { JsonValue } from './types';

export type BatchItemStatus = 'pending' | 'refreshing' | 'waiting' | 'exporting' | 'saved' | 'failed' | 'skipped';
export type BatchStatus = 'running' | 'stopping' | 'completed' | 'stopped' | 'interrupted';
export interface BatchPageResult {
  filename: string;
  recordCount: number;
  commentCount: number;
  mediaTotal: number;
  mediaSucceeded: number;
}
export interface BatchItem {
  tabId: number;
  position: number;
  url: string;
  status: BatchItemStatus;
  error: string | null;
  result: BatchPageResult | null;
}
export interface WindowBatchJob {
  id: string;
  windowId: number;
  originalTabId: number;
  progressWindowId: number | null;
  startedAt: string;
  completedAt: string | null;
  folder: string;
  status: BatchStatus;
  phase: 'refresh' | 'export' | 'finished';
  stopRequested: boolean;
  ignoredPageCount: number;
  items: BatchItem[];
  summaryDownloadId: number | null;
  reportError: string | null;
  restoreError: string | null;
  coordinatorError: string | null;
}
export interface BatchCandidate {
  id?: number | undefined;
  windowId: number;
  index: number;
  url?: string | undefined;
  pendingUrl?: string | undefined;
}

export function createWindowBatch(
  tabs: readonly BatchCandidate[], windowId: number, originalTabId: number,
  startedAt: string, id: string,
): WindowBatchJob {
  let ignoredPageCount = 0;
  const items: BatchItem[] = [];
  for (const tab of [...tabs].sort((a, b) => a.index - b.index)) {
    if (tab.windowId !== windowId || tab.id === undefined || tab.id < 0) continue;
    const raw = tab.pendingUrl || tab.url || '';
    try { if (!isTargetZhihuUrl(new URL(raw))) continue; } catch { continue; }
    const url = publicZhihuPageUrl(raw);
    if (!url) { ignoredPageCount++; continue; }
    const supported = zhihuPageType(new URL(url)) !== 'unsupported-question';
    items.push({
      tabId: tab.id, position: tab.index + 1, url,
      status: supported ? 'pending' : 'skipped',
      error: supported ? null : '问题页是无限回答流，目前不支持。请打开具体回答详情页。', result: null,
    });
  }
  const stamp = compactTimestamp(startedAt);
  return {
    id, windowId, originalTabId, progressWindowId: null, startedAt, completedAt: null,
    folder: `zhihu-com/window-${stamp}-${safePart(id).slice(0, 8)}`,
    status: 'running', phase: 'refresh', stopRequested: false,
    ignoredPageCount, items, summaryDownloadId: null, reportError: null, restoreError: null, coordinatorError: null,
  };
}

export function batchPageFilename(job: WindowBatchJob, item: BatchItem): string {
  const url = new URL(item.url);
  const type = zhihuPageType(url);
  const id = url.pathname.split('/').filter(Boolean).at(-1)!;
  return `${job.folder}/${String(item.position).padStart(3, '0')}_${type}_${safePart(id)}.json`;
}

export function batchCounts(job: WindowBatchJob): { saved: number; failed: number; skipped: number; remaining: number } {
  return {
    saved: job.items.filter((item) => item.status === 'saved').length,
    failed: job.items.filter((item) => item.status === 'failed').length,
    skipped: job.items.filter((item) => item.status === 'skipped').length,
    remaining: job.items.filter((item) => ['pending', 'refreshing', 'waiting', 'exporting'].includes(item.status)).length,
  };
}

/** 清单白名单，不导出 Chrome 内部标签 ID、其他站点或页面 HTML。 */
export function batchReport(job: WindowBatchJob): Record<string, JsonValue> {
  return {
    schemaVersion: 1, scope: 'current-window', status: job.status,
    startedAt: job.startedAt, completedAt: job.completedAt,
    ignoredZhihuPageCount: job.ignoredPageCount, summary: batchCounts(job),
    restoreError: job.restoreError,
    coordinatorError: job.coordinatorError,
    pages: job.items.map((item) => ({
      tabPosition: item.position, sourceUrl: item.url, status: item.status,
      error: item.error,
      ...(item.result ? {
        filename: item.result.filename, recordCount: item.result.recordCount,
        commentCount: item.result.commentCount, mediaTotal: item.result.mediaTotal,
        mediaSucceeded: item.result.mediaSucceeded,
      } : {}),
    })),
  };
}

export interface WindowBatchOperations {
  checkpoint(job: WindowBatchJob): Promise<void>;
  refresh(item: BatchItem): Promise<void>;
  prepare(item: BatchItem): Promise<void>;
  exportPage(item: BatchItem): Promise<BatchPageResult>;
  restore(): Promise<void>;
  saveReport(job: WindowBatchJob): Promise<number>;
  now(): string;
}

/** 两阶段：所有刷新请求完成之后才开始任何一页提取；页面失败继续下一页。 */
export async function runWindowBatch(job: WindowBatchJob, ops: WindowBatchOperations): Promise<void> {
  async function fail(item: BatchItem, error: unknown): Promise<void> {
    item.status = 'failed';
    item.error = error instanceof Error ? error.message : '页面处理失败，请检查页面后重试。';
    await ops.checkpoint(job);
  }
  try {
    for (const item of job.items) {
      if (job.stopRequested) break;
      if (item.status !== 'pending') continue;
      item.status = 'refreshing';
      await ops.checkpoint(job);
      try {
        await ops.refresh(item);
        item.status = 'waiting';
        await ops.checkpoint(job);
      } catch (error) { await fail(item, error); }
    }
    job.phase = 'export';
    await ops.checkpoint(job);
    for (const item of job.items) {
      if (job.stopRequested) break;
      if (item.status !== 'waiting') continue;
      try {
        await ops.prepare(item);
        if (job.stopRequested) break;
        item.status = 'exporting';
        await ops.checkpoint(job);
        item.result = await ops.exportPage(item);
        item.status = 'saved';
        await ops.checkpoint(job);
      } catch (error) { await fail(item, error); }
    }
    job.status = job.stopRequested ? 'stopped' : 'completed';
  } catch {
    job.status = 'interrupted';
    job.coordinatorError = '批量任务中断，请检查已下载文件及结果清单后重新触发。';
  } finally {
    try { await ops.restore(); }
    catch { job.restoreError = '原标签页已关闭、移动或窗口已关闭，未能恢复。'; }
    job.phase = 'finished';
    job.completedAt = ops.now();
    await ops.checkpoint(job);
    try { job.summaryDownloadId = await ops.saveReport(job); }
    catch { job.reportError = '结果清单下载失败，请在进度窗口查看已保存和失败的页面。'; }
    await ops.checkpoint(job);
  }
}

export function isBatchControlSender(senderUrl: string | undefined, extensionRoot: string, jobId: string): boolean {
  if (!senderUrl) return false;
  try {
    const url = new URL(senderUrl);
    const root = new URL(extensionRoot);
    return url.protocol === root.protocol && url.host === root.host &&
      url.pathname === '/batch.html' && url.searchParams.get('job') === jobId;
  } catch { return false; }
}
