import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Browser } from 'wxt/browser';
const mock = vi.hoisted(() => ({ search: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
vi.mock('wxt/browser', () => ({ browser: { downloads: {
  search: mock.search, onChanged: { addListener: mock.addListener, removeListener: mock.removeListener },
} } }));
import { waitForFileDownload } from '../lib/download-state';
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('batch main file download confirmation', () => {
  test('a complete search covers completion before listener registration', async () => {
    mock.search.mockResolvedValue([{ state: 'complete' }]);
    await expect(waitForFileDownload(10)).resolves.toBeUndefined();
    expect(mock.removeListener).toHaveBeenCalledOnce();
  });
  test('accepted/in-progress is not saved until the matching complete event', async () => {
    mock.search.mockResolvedValue([{ state: 'in_progress' }]);
    let finished = false;
    const promise = waitForFileDownload(10).then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false);
    const listener = mock.addListener.mock.calls[0]![0] as (delta: Browser.downloads.DownloadDelta) => void;
    listener({ id: 11, state: { current: 'complete' } });
    await Promise.resolve(); expect(finished).toBe(false);
    listener({ id: 10, state: { current: 'complete' } });
    await promise;
    expect(finished).toBe(true);
    expect(mock.removeListener).toHaveBeenCalledOnce();
  });
  test('interrupted is a failure and cleans listeners', async () => {
    mock.search.mockResolvedValue([{ state: 'interrupted' }]);
    await expect(waitForFileDownload(10)).rejects.toThrow('下载被中断');
    expect(mock.removeListener).toHaveBeenCalledOnce();
  });
  test('timeout is a failure and cleans listeners', async () => {
    vi.useFakeTimers(); mock.search.mockResolvedValue([{ state: 'in_progress' }]);
    const expected = expect(waitForFileDownload(10, 100)).rejects.toThrow('下载超时');
    await vi.advanceTimersByTimeAsync(100);
    await expected;
    expect(mock.removeListener).toHaveBeenCalledOnce();
  });
});
