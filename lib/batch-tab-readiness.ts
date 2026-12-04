import { publicZhihuPageUrl } from './zhihu-page-url';
import type { PageReadyResponse } from './types';

export interface BatchTabState {
  windowId: number;
  url?: string | undefined;
  pendingUrl?: string | undefined;
  status?: string | undefined;
  discarded?: boolean | undefined;
}
export interface TabReadinessOperations {
  get(): Promise<BatchTabState>;
  activate(): Promise<void>;
  freshLoadCompleted(): boolean;
  resetFreshLoad(): void;
  probe(): Promise<PageReadyResponse>;
  now(): number;
  pause(): Promise<void>;
  stopped(): boolean;
}

export function assertBatchTab(tab: BatchTabState, windowId: number, url: string): void {
  if (tab.windowId !== windowId) throw new Error('标签页已移到其他窗口，本次未导出。');
  if (publicZhihuPageUrl(tab.pendingUrl || tab.url || '') !== url) {
    throw new Error('页面地址已改变或需要登录，请检查页面后重新导出。');
  }
}

/** 必须观察到本次刷新完成，再检查新内容脚本与正文，不能读取刷新前的 DOM。 */
export async function waitForBatchTab(
  windowId: number, url: string, version: string, ops: TabReadinessOperations,
  timeoutMs = 30_000,
): Promise<void> {
  const start = ops.now();
  const initial = await ops.get();
  assertBatchTab(initial, windowId, url);
  if (initial.discarded) ops.resetFreshLoad();
  await ops.activate();
  while (ops.now() - start < timeoutMs) {
    if (ops.stopped()) return;
    const tab = await ops.get();
    assertBatchTab(tab, windowId, url);
    if (!tab.discarded && tab.status === 'complete' && ops.freshLoadCompleted()) {
      let response: PageReadyResponse | undefined;
      try { response = await ops.probe(); } catch { /* 刷新后内容脚本可能尚未挂载。 */ }
      if (response) {
        if (response.version !== version) throw new Error('页面中的扩展版本不一致，请重新加载扩展后重试。');
        if (publicZhihuPageUrl(response.url) !== url) throw new Error('页面地址已改变，请重新导出。');
        if (response.ready) return;
      }
    }
    await ops.pause();
  }
  throw new Error('页面加载超时（30 秒），请检查登录状态、页面正文和扩展的站点访问权限后重试。');
}
