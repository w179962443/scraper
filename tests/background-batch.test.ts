import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Browser } from 'wxt/browser';
import type { ExtensionMessage, ExtractionResponse, PageReadyResponse } from '../lib/types';
import { createWindowBatch, type WindowBatchJob } from '../lib/window-batch';
import { version } from '../package.json';

function event<T>() {
  const listeners = new Set<T>();
  return { listeners, addListener: vi.fn((listener: T) => { listeners.add(listener); }),
    removeListener: vi.fn((listener: T) => { listeners.delete(listener); }) };
}
const fake = vi.hoisted(() => ({ browser: {} as Record<string, unknown> }));
vi.mock('wxt/browser', () => ({ browser: fake.browser }));

async function setup() {
  const events: string[] = [];
  const store: { windowBatch?: WindowBatchJob } = {};
  const contents: string[] = [];
  const urls = ['https://www.zhihu.com/question/1/answer/2', 'https://zhuanlan.zhihu.com/p/3', 'https://www.zhihu.com/question/4'];
  const tabs = urls.map((url, index) => ({ id: index + 1, windowId: 10, index, url, status: 'complete', discarded: false }));
  const updates = event<(tabId: number, info: Browser.tabs.OnUpdatedInfo) => void>();
  const action = event<(tab: Browser.tabs.Tab) => void>();
  const messages = event<(message: ExtensionMessage, sender: Browser.runtime.MessageSender) => unknown>();
  const removed = event<(id: number) => void>();
  const downloads: { filename: string }[] = [];
  const apis = {
    runtime: {
      id: 'test-extension', getURL: (path: string) => `chrome-extension://test-extension${path}`,
      onInstalled: event<() => void>(), onStartup: event<() => void>(), onMessage: messages,
      getContexts: vi.fn(async () => [{}]),
      sendMessage: vi.fn(async (message: { content: string }) => {
        contents.push(message.content); return { ok: true, url: 'blob:test' };
      }),
    },
    contextMenus: { removeAll: vi.fn(async () => undefined), create: vi.fn(), onClicked: event<() => void>() },
    action: { onClicked: action },
    offscreen: { createDocument: vi.fn(async () => undefined) },
    tabs: {
      onUpdated: updates,
      query: vi.fn(async () => tabs),
      get: vi.fn(async (id: number) => {
        const tab = tabs.find((t) => t.id === id);
        if (!tab) throw new Error('closed');
        return tab;
      }),
      reload: vi.fn(async (id: number) => {
        events.push(`reload:${id}`);
        for (const listener of updates.listeners) { listener(id, { status: 'loading' }); listener(id, { status: 'complete' }); }
      }),
      update: vi.fn(async (id: number) => { events.push(`activate:${id}`); return tabs.find((t) => t.id === id); }),
      sendMessage: vi.fn(async (id: number, message: ExtensionMessage): Promise<ExtractionResponse | PageReadyResponse | undefined> => {
        if (message.type === 'CHECK_PAGE_READY') return { url: urls[id - 1]!, version, ready: true };
        if (message.type === 'EXTRACT_CURRENT_PAGE') {
          events.push(`extract:${id}`);
          return { ok: true, dataset: {
            schemaVersion: 1, site: 'zhihu-com', pageType: id === 1 ? 'answer-detail' : 'article',
            sourceUrl: urls[id - 1]!, sourceTitle: '中文与特殊字符 <标题>', extractedAt: '2026-10-10T01:00:00Z',
            records: [{ answerId: String(id), comments: [{ text: '中文评论\n"特殊字符"' }], media: [] }],
          } };
        }
        return undefined;
      }),
    },
    windows: {
      create: vi.fn(async () => ({ id: 99 })), update: vi.fn(async () => undefined), onRemoved: removed,
    },
    storage: { session: {
      get: vi.fn(async () => structuredClone(store)),
      set: vi.fn(async (data: { windowBatch: WindowBatchJob }) => { store.windowBatch = structuredClone(data.windowBatch); }),
    } },
    downloads: {
      download: vi.fn(async (options: { filename: string }) => {
        downloads.push(options); events.push(`download:${options.filename.split('/').at(-1)}`); return downloads.length;
      }),
      search: vi.fn(async () => [{ state: 'complete' }]),
      onChanged: event<(delta: Browser.downloads.DownloadDelta) => void>(),
    },
  };
  Object.assign(fake.browser, apis);
  vi.stubGlobal('defineBackground', (definition: { main(): void }) => definition);
  const entry = await import('../entrypoints/background');
  (entry.default as unknown as { main(): void }).main();
  return { apis, events, store, contents, action, messages, downloads, updates, removed, tabs };
}

beforeEach(() => vi.resetModules());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('background window batch Chrome API integration', () => {
  test('toolbar click scopes source window, reloads all first, saves individual files and manifest through offscreen', async () => {
    const s = await setup();
    for (const listener of s.action.listeners) listener(s.tabs[0]! as Browser.tabs.Tab);
    await vi.waitFor(() => expect(s.store.windowBatch?.summaryDownloadId).toBe(3));
    expect(s.apis.tabs.query).toHaveBeenCalledWith({ windowId: 10, url: ['https://www.zhihu.com/*', 'https://zhuanlan.zhihu.com/*'] });
    expect(s.events.filter((e) => e.startsWith('reload:') || e.startsWith('extract:'))).toEqual(['reload:1', 'reload:2', 'extract:1', 'extract:2']);
    expect(s.downloads.map((d) => d.filename.split('/').at(-1))).toEqual(['001_answer-detail_2.json', '002_article_3.json', 'results.json']);
    expect(new Set(s.downloads.map((d) => d.filename.slice(0, d.filename.lastIndexOf('/')))).size).toBe(1);
    expect(JSON.parse(s.contents[0]!).records[0].comments[0].text).toBe('中文评论\n"特殊字符"');
    const report = JSON.parse(s.contents[2]!);
    expect(report.summary).toEqual({ saved: 2, failed: 0, skipped: 1, remaining: 0 });
    expect(report.pages[2].error).toContain('不支持');
    expect(s.apis.tabs.update).toHaveBeenLastCalledWith(1, { active: true });
    await vi.waitFor(() => expect(s.updates.listeners.size).toBe(0));
    expect(s.apis.downloads.onChanged.listeners.size).toBe(0);
  });
  test('an extraction failure continues to article and appears in the final manifest', async () => {
    const s = await setup();
    const normal = s.apis.tabs.sendMessage.getMockImplementation()!;
    s.apis.tabs.sendMessage.mockImplementation(async (id, message) => {
      if (id === 1 && message.type === 'EXTRACT_CURRENT_PAGE') return { ok: false, error: '评论尚未加载完成。' };
      return normal(id, message);
    });
    for (const listener of s.action.listeners) listener(s.tabs[0]! as Browser.tabs.Tab);
    await vi.waitFor(() => expect(s.store.windowBatch?.summaryDownloadId).toBe(2));
    expect(s.store.windowBatch?.items.map((i) => i.status)).toEqual(['failed', 'saved', 'skipped']);
    expect(JSON.parse(s.contents[1]!).pages[0].error).toBe('评论尚未加载完成。');
  });
  test('a page or unrelated extension screen cannot inspect or stop a batch', async () => {
    const s = await setup();
    const control = { type: 'STOP_WINDOW_BATCH', jobId: 'abc' } as const;
    for (const listener of s.messages.listeners) {
      expect(listener(control, { id: 'test-extension', url: 'https://www.zhihu.com/question/1/answer/2' })).toBeUndefined();
      expect(listener(control, { id: 'other-extension', url: 'chrome-extension://test-extension/batch.html?job=abc' })).toBeUndefined();
    }
    expect(s.apis.storage.session.set).not.toHaveBeenCalled();
  });
  test('repeat clicks focus the running job and an authorized stop completes only the current page', async () => {
    const s = await setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const normal = s.apis.tabs.sendMessage.getMockImplementation()!;
    s.apis.tabs.sendMessage.mockImplementation(async (id, message) => {
      if (id === 1 && message.type === 'EXTRACT_CURRENT_PAGE') await gate;
      return normal(id, message);
    });
    try {
      for (const listener of s.action.listeners) listener(s.tabs[0]! as Browser.tabs.Tab);
      await vi.waitFor(() => expect(s.store.windowBatch?.items[0]?.status).toBe('exporting'));
      for (const listener of s.action.listeners) listener(s.tabs[0]! as Browser.tabs.Tab);
      await vi.waitFor(() => expect(s.apis.windows.update).toHaveBeenCalledWith(99, { focused: true }));
      expect(s.apis.tabs.query).toHaveBeenCalledOnce();
      const id = s.store.windowBatch!.id;
      for (const listener of s.messages.listeners) {
        await listener({ type: 'STOP_WINDOW_BATCH', jobId: id }, {
          id: 'test-extension', url: `chrome-extension://test-extension/batch.html?job=${id}`,
        });
      }
      release();
      await vi.waitFor(() => expect(s.store.windowBatch?.summaryDownloadId).toBe(2));
      expect(s.store.windowBatch?.status).toBe('stopped');
      expect(s.store.windowBatch?.items.map((i) => i.status)).toEqual(['saved', 'waiting', 'skipped']);
    } finally { release(); }
  });
  test('a worker restart reports the interrupted page without silently re-exporting', async () => {
    const s = await setup();
    const j = createWindowBatch(s.tabs, 10, 1, '2026-10-10T01:00:00Z', 'restarted');
    j.items[0]!.status = 'exporting'; j.items[1]!.status = 'waiting';
    s.store.windowBatch = j;
    for (const listener of s.messages.listeners) {
      const result = await listener({ type: 'GET_WINDOW_BATCH', jobId: j.id }, {
        id: 'test-extension', url: `chrome-extension://test-extension/batch.html?job=${j.id}`,
      }) as WindowBatchJob;
      expect(result.status).toBe('interrupted');
      expect(result.items[0]?.status).toBe('failed');
      expect(result.items[0]?.error).toContain('无法确认');
    }
    expect(s.apis.tabs.reload).not.toHaveBeenCalled();
    expect(s.apis.tabs.sendMessage).not.toHaveBeenCalled();
    expect(s.downloads.map((d) => d.filename.split('/').at(-1))).toEqual(['results.json']);
  });
});
