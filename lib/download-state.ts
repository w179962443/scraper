import { browser, type Browser } from 'wxt/browser';

/** 下载请求获准不等于文件已保存；清单仅把 complete 状态计为成功。 */
export function waitForFileDownload(downloadId: number, timeoutMs = 30_000): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => settle('文件下载超时，请检查 Chrome 下载列表。'), timeoutMs);
    function settle(error?: string): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      browser.downloads.onChanged.removeListener(onChanged);
      if (error) reject(new Error(error)); else resolve();
    }
    function onChanged(delta: Browser.downloads.DownloadDelta): void {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === 'complete') settle();
      else if (delta.state?.current === 'interrupted') settle('文件下载被中断，请检查 Chrome 下载列表。');
    }
    browser.downloads.onChanged.addListener(onChanged);
    void browser.downloads.search({ id: downloadId }).then((items) => {
      const item = items[0];
      if (item?.state === 'complete') settle();
      else if (item?.state === 'interrupted') settle('文件下载被中断，请检查 Chrome 下载列表。');
    }).catch(() => settle('无法确认文件下载状态，请检查 Chrome 下载列表。'));
  });
}
