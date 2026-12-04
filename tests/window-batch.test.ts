import { describe, expect, test } from 'vitest';
import {
  batchCounts, batchPageFilename, batchReport, createWindowBatch, isBatchControlSender, runWindowBatch,
  type WindowBatchJob, type WindowBatchOperations,
} from '../lib/window-batch';
import { publicZhihuPageUrl, zhihuPageType } from '../lib/zhihu-page-url';

const answer = 'https://www.zhihu.com/question/123/answer/456';
const article = 'https://zhuanlan.zhihu.com/p/789';
const date = '2026-10-10T03:04:05.000Z';
function job(): WindowBatchJob {
  return createWindowBatch([
    { id: 3, windowId: 1, index: 2, url: article },
    { id: 2, windowId: 1, index: 1, url: answer },
    { id: 4, windowId: 1, index: 3, url: 'https://www.zhihu.com/question/123' },
    { id: 1, windowId: 1, index: 0, url: `${answer}/?token=private#草稿` },
    { id: 5, windowId: 2, index: 0, url: answer },
    { id: 6, windowId: 1, index: 4, url: 'https://www.zhihu.com/people/private-name' },
    { id: 7, windowId: 1, index: 5, url: 'https://example.com/private' },
  ], 1, 1, date, '12345678-test');
}
function operations(j: WindowBatchJob, events: string[]): WindowBatchOperations {
  return {
    checkpoint: async () => { events.push('checkpoint'); },
    refresh: async (item) => { events.push(`refresh:${item.tabId}`); },
    prepare: async (item) => { events.push(`prepare:${item.tabId}`); },
    exportPage: async (item) => {
      events.push(`export:${item.tabId}`);
      return { filename: batchPageFilename(j, item), recordCount: 3, commentCount: 23, mediaTotal: 2, mediaSucceeded: 1 };
    },
    restore: async () => { events.push('restore'); },
    saveReport: async () => { events.push('report'); return 99; },
    now: () => date,
  };
}

describe('window batch scope and report', () => {
  test('keeps tab order and duplicate pages, scopes one window, strips URL secrets, skips bare questions', () => {
    const j = job();
    expect(j.items.map((item) => item.tabId)).toEqual([1, 2, 3, 4]);
    expect(j.items.map((item) => item.url)).toEqual([answer, answer, article, 'https://www.zhihu.com/question/123']);
    expect(j.items[3]?.status).toBe('skipped');
    expect(j.ignoredPageCount).toBe(1);
    expect(j.folder).toBe('zhihu-com/window-20261010-110405-12345678');
    expect(batchPageFilename(j, j.items[0]!)).not.toBe(batchPageFilename(j, j.items[1]!));
    expect(batchPageFilename(j, j.items[2]!)).toMatch(/003_article_789\.json$/);
    const report = JSON.stringify(batchReport(j));
    for (const forbidden of ['tabId', 'windowId', 'private-name', 'example.com', 'token', '草稿']) {
      expect(report).not.toContain(forbidden);
    }
  });
  test.each(['http://www.zhihu.com/question/1/answer/2', 'https://www.zhihu.com.evil.test/question/1/answer/2',
    'https://evil@www.zhihu.com/question/1/answer/2', 'https://zhihu.com/question/1/answer/2',
    'https://zhuanlan.zhihu.com/question/1/answer/2', 'not a URL'])('rejects URLs outside the supported scope: %s', (url) => {
    expect(publicZhihuPageUrl(url)).toBeNull();
  });
  test('shares article and question classification with DOM extraction', () => {
    expect(zhihuPageType(new URL(article))).toBe('article');
    expect(zhihuPageType(new URL('https://www.zhihu.com/question/123'))).toBe('unsupported-question');
  });
  test('only the matching extension progress page may read or stop a job', () => {
    const root = 'chrome-extension://extension-id/';
    expect(isBatchControlSender(`${root}batch.html?job=abc`, root, 'abc')).toBe(true);
    for (const url of [undefined, `${root}batch.html?job=another`, `${root}offscreen.html?job=abc`,
      'https://www.zhihu.com/batch.html?job=abc', 'chrome-extension://other-id/batch.html?job=abc']) {
      expect(isBatchControlSender(url, root, 'abc')).toBe(false);
    }
  });
});

describe('two phase window batch', () => {
  test('all reloads precede every extraction, and pages are sequential; manifest follows saved files', async () => {
    const j = job(); const events: string[] = [];
    await runWindowBatch(j, operations(j, events));
    expect(events.filter((e) => e !== 'checkpoint')).toEqual([
      'refresh:1', 'refresh:2', 'refresh:3', 'prepare:1', 'export:1', 'prepare:2', 'export:2', 'prepare:3', 'export:3', 'restore', 'report',
    ]);
    expect(j.status).toBe('completed');
    expect(j.summaryDownloadId).toBe(99);
    expect(batchCounts(j)).toEqual({ saved: 3, failed: 0, skipped: 1, remaining: 0 });
    expect(batchReport(j).pages).toEqual(expect.arrayContaining([expect.objectContaining({ commentCount: 23, mediaSucceeded: 1, mediaTotal: 2 })]));
  });
  test.each(['refresh', 'prepare', 'exportPage'] as const)('a failed %s continues later tabs and reports the reason', async (phase) => {
    const j = job(); const events: string[] = []; const ops = operations(j, events);
    if (phase === 'exportPage') {
      const normal = ops.exportPage;
      ops.exportPage = async (item) => {
        if (item.tabId === 2) throw new Error('页面数据尚未加载完成。');
        return normal(item);
      };
    } else {
      const normal = ops[phase];
      ops[phase] = async (item) => {
        if (item.tabId === 2) throw new Error('页面数据尚未加载完成。');
        await normal(item);
      };
    }
    await runWindowBatch(j, ops);
    expect(j.items[1]?.status).toBe('failed');
    expect(j.items[1]?.error).toBe('页面数据尚未加载完成。');
    expect(j.items[2]?.status).toBe('saved');
    expect(batchCounts(j)).toEqual({ saved: 2, failed: 1, skipped: 1, remaining: 0 });
  });
  test('stop during a page lets it finish, skips subsequent pages and saves a partial report', async () => {
    const j = job(); const events: string[] = []; const ops = operations(j, events);
    const normal = ops.exportPage;
    ops.exportPage = async (item) => { j.stopRequested = true; return normal(item); };
    await runWindowBatch(j, ops);
    expect(j.status).toBe('stopped');
    expect(events.filter((e) => e.startsWith('export:'))).toEqual(['export:1']);
    expect(batchCounts(j)).toEqual({ saved: 1, failed: 0, skipped: 1, remaining: 2 });
    expect(j.summaryDownloadId).toBe(99);
  });
  test('stop during refresh never begins extraction', async () => {
    const j = job(); const events: string[] = []; const ops = operations(j, events);
    ops.refresh = async () => { j.stopRequested = true; };
    await runWindowBatch(j, ops);
    expect(events.some((e) => e.startsWith('export:'))).toBe(false);
    expect(j.status).toBe('stopped');
  });
  test('empty scope still downloads an honest zero-page summary', async () => {
    const j = createWindowBatch([], 1, 1, date, 'empty'); const events: string[] = [];
    await runWindowBatch(j, operations(j, events));
    expect(batchCounts(j)).toEqual({ saved: 0, failed: 0, skipped: 0, remaining: 0 });
    expect(j.summaryDownloadId).toBe(99);
  });
  test('restore and manifest failures preserve successfully saved page results', async () => {
    const j = job(); const ops = operations(j, []);
    ops.restore = async () => { throw new Error('closed'); };
    ops.saveReport = async () => { throw new Error('download blocked'); };
    await runWindowBatch(j, ops);
    expect(batchCounts(j).saved).toBe(3);
    expect(j.restoreError).toContain('未能恢复');
    expect(j.reportError).toContain('下载失败');
    expect(j.summaryDownloadId).toBeNull();
  });
});
