import { browser } from 'wxt/browser';
import { batchCounts, type WindowBatchJob, type BatchItemStatus } from '../../lib/window-batch';
import type { BatchControlMessage } from '../../lib/types';
import './style.css';

const jobId = new URL(window.location.href).searchParams.get('job') ?? '';
const phase = document.querySelector<HTMLParagraphElement>('#phase')!;
const counts = document.querySelector<HTMLParagraphElement>('#counts')!;
const folder = document.querySelector<HTMLParagraphElement>('#folder')!;
const errors = document.querySelector<HTMLParagraphElement>('#errors')!;
const progress = document.querySelector<HTMLProgressElement>('#progress')!;
const pages = document.querySelector<HTMLTableSectionElement>('#pages')!;
const stop = document.querySelector<HTMLButtonElement>('#stop')!;
const showReport = document.querySelector<HTMLButtonElement>('#show-report')!;
let latest: WindowBatchJob | null = null;
let closed = false;
const labels: Record<BatchItemStatus, string> = {
  pending: '待刷新', refreshing: '正在刷新', waiting: '等待逐页处理', exporting: '正在导出',
  saved: '已保存', failed: '失败', skipped: '不支持',
};

function render(job: WindowBatchJob): void {
  latest = job;
  const total = batchCounts(job);
  const ended = job.phase === 'finished';
  phase.textContent = ended
    ? ({ completed: '本批次处理完成', stopped: '已停止后续页面', interrupted: '批量任务已中断', running: '正在保存清单', stopping: '正在停止' }[job.status])
    : job.stopRequested ? '正在停止，等待当前页结束…'
    : job.phase === 'refresh' ? '第一步：刷新所有待导出的页面…' : '第二步：按标签顺序逐页导出…';
  progress.max = Math.max(job.items.length, 1);
  progress.value = total.saved + total.failed + total.skipped;
  counts.textContent = `已保存 ${total.saved} 页 · 失败 ${total.failed} 页 · 不支持 ${total.skipped} 页 · 未处理 ${total.remaining} 页 · 忽略其他知乎页面 ${job.ignoredPageCount} 页`;
  folder.textContent = `默认下载目录下：${job.folder}`;
  const noPages = job.items.length === 0 ? '未找到回答详情或专栏文章标签页。请检查当前窗口和扩展的站点访问权限。' : null;
  errors.textContent = [noPages, job.coordinatorError, job.restoreError, job.reportError].filter(Boolean).join(' ');
  stop.disabled = ended || job.stopRequested;
  showReport.hidden = job.summaryDownloadId === null;
  pages.replaceChildren(...job.items.map((item) => {
    const row = document.createElement('tr');
    const position = document.createElement('td');
    position.textContent = String(item.position);
    const page = document.createElement('td');
    const link = document.createElement('a');
    link.href = item.url;
    link.textContent = item.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    page.append(link);
    const result = document.createElement('td');
    result.textContent = `${ended && ['pending', 'refreshing', 'waiting'].includes(item.status) ? '未处理' : labels[item.status]}${item.error ? `：${item.error}` : ''}`;
    if (item.result) {
      const note = document.createElement('small');
      note.textContent = `${item.result.recordCount} 条记录，${item.result.commentCount} 条评论${item.result.mediaTotal ? `，媒体 ${item.result.mediaSucceeded}/${item.result.mediaTotal} 个成功` : ''}`;
      result.append(note);
    }
    row.append(position, page, result);
    return row;
  }));
}

async function request(type: BatchControlMessage['type']): Promise<WindowBatchJob | null> {
  return await browser.runtime.sendMessage({ type, jobId } satisfies BatchControlMessage) as WindowBatchJob | null;
}

async function poll(): Promise<void> {
  if (closed) return;
  try {
    const job = await request('GET_WINDOW_BATCH');
    if (!job) {
      phase.textContent = '此任务已失效或已被新批次替换。请从原窗口重新点击扩展按钮。';
      stop.disabled = true;
      return;
    }
    render(job);
    if (job.phase === 'finished' && (job.summaryDownloadId !== null || job.reportError !== null)) return;
  } catch {
    phase.textContent = '无法读取扩展进度。请检查扩展是否被重新加载或禁用。';
    stop.disabled = true;
    return;
  }
  setTimeout(() => { void poll(); }, 1000);
}

stop.addEventListener('click', () => {
  stop.disabled = true;
  void request('STOP_WINDOW_BATCH').then((job) => { if (job) render(job); }).catch(() => {
    errors.textContent = '停止请求失败，请检查扩展状态。';
  });
});
showReport.addEventListener('click', () => {
  if (latest?.summaryDownloadId != null) {
    try { browser.downloads.show(latest.summaryDownloadId); } catch {
      errors.textContent = '无法定位清单，请在 Chrome 下载列表中查找 results.json。';
    }
  }
});
window.addEventListener('pagehide', () => { closed = true; });
void poll();
