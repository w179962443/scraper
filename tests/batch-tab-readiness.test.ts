import { describe, expect, test } from 'vitest';
import { assertBatchTab, waitForBatchTab, type TabReadinessOperations, type BatchTabState } from '../lib/batch-tab-readiness';

const url = 'https://www.zhihu.com/question/1/answer/2';
function setup() {
  let now = 0;
  let fresh = false;
  let tab: BatchTabState = { windowId: 1, url, status: 'complete', discarded: false };
  let probes = 0;
  let activated = false;
  const ops: TabReadinessOperations = {
    get: async () => tab,
    activate: async () => { activated = true; },
    freshLoadCompleted: () => fresh,
    resetFreshLoad: () => { fresh = false; },
    probe: async () => { probes++; return { url, version: '0.2.0', ready: true }; },
    now: () => now,
    pause: async () => { now += 300; },
    stopped: () => false,
  };
  return { ops, setFresh: (value: boolean) => { fresh = value; }, setTab: (value: BatchTabState) => { tab = value; },
    probes: () => probes, activated: () => activated };
}

describe('fresh page readiness', () => {
  test('never probes the old DOM before this refresh has completed', async () => {
    const s = setup();
    await expect(waitForBatchTab(1, url, '0.2.0', s.ops, 900)).rejects.toThrow('页面加载超时');
    expect(s.probes()).toBe(0);
  });
  test('waits for the fresh body, rather than treating complete as extraction-ready', async () => {
    const s = setup(); let n = 0;
    s.setFresh(true);
    s.ops.probe = async () => ({ url, version: '0.2.0', ready: ++n >= 3 });
    await waitForBatchTab(1, url, '0.2.0', s.ops);
    expect(n).toBe(3);
    expect(s.activated()).toBe(true);
  });
  test('a discarded tab resets the stale completed refresh and reloads on activation', async () => {
    const s = setup(); s.setFresh(true);
    s.setTab({ windowId: 1, url, status: 'complete', discarded: true });
    s.ops.activate = async () => {
      expect(s.ops.freshLoadCompleted()).toBe(false);
      s.setTab({ windowId: 1, url, status: 'loading', discarded: false });
    };
    const pause = s.ops.pause;
    s.ops.pause = async () => {
      await pause(); s.setTab({ windowId: 1, url, status: 'complete', discarded: false }); s.setFresh(true);
    };
    await waitForBatchTab(1, url, '0.2.0', s.ops);
    expect(s.probes()).toBe(1);
  });
  test('missing content script retries until it mounts', async () => {
    const s = setup(); s.setFresh(true); let n = 0;
    s.ops.probe = async () => {
      if (++n < 2) throw new Error('no receiver');
      return { url, version: '0.2.0', ready: true };
    };
    await waitForBatchTab(1, url, '0.2.0', s.ops);
    expect(n).toBe(2);
  });
  test.each([
    { windowId: 2, url, expected: '其他窗口' },
    { windowId: 1, url: 'https://www.zhihu.com/signin?next=secret', expected: '需要登录' },
    { windowId: 1, url, pendingUrl: 'https://evil.test/', expected: '需要登录' },
  ])('rejects moved or navigated pages before any body probe: %s', async ({ expected, ...tab }) => {
    const s = setup(); s.setTab(tab); s.setFresh(true);
    await expect(waitForBatchTab(1, url, '0.2.0', s.ops)).rejects.toThrow(expected);
    expect(s.probes()).toBe(0);
  });
  test('rejects a stale extension version', async () => {
    const s = setup(); s.setFresh(true);
    await expect(waitForBatchTab(1, url, 'old-version', s.ops)).rejects.toThrow('版本不一致');
  });
  test('closed tabs fail without pretending the empty page was exported', async () => {
    const s = setup(); s.ops.get = async () => { throw new Error('已关闭'); };
    await expect(waitForBatchTab(1, url, '0.2.0', s.ops)).rejects.toThrow('已关闭');
  });
  test('hash and query changes do not expand public page scope', () => {
    expect(() => assertBatchTab({ windowId: 1, url: `${url}?utm=abc#comments` }, 1, url)).not.toThrow();
  });
  test('stop during loading performs no extraction probe', async () => {
    const s = setup(); s.ops.stopped = () => true;
    await waitForBatchTab(1, url, '0.2.0', s.ops);
    expect(s.probes()).toBe(0);
  });
});
