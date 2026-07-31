import { browser, type Browser } from 'wxt/browser';
import { safePart } from './file-name';
import type { DataRecord, JsonValue, MediaReference } from './types';

/**
 * 下载完成后的媒体条目，会替换掉记录里原来的 MediaReference。
 * 带索引签名是为了能塞进 DataRecord（JsonValue）里一起序列化。
 */
export interface MediaItem {
    type: 'image' | 'video';
    url: string;
    /** 相对下载目录的路径；下载失败时为 null。 */
    localFile: string | null;
    status: 'downloaded' | 'failed';
    /** 下载失败原因；成功时为 null。 */
    error: string | null;
    [key: string]: JsonValue;
}

const CONCURRENCY = 3;
const DOWNLOAD_TIMEOUT_MS = 20_000;

/**
 * 从 URL 路径中提取扩展名（不含点号，小写）。找不到时使用 fallback。
 * 只看路径部分，忽略查询字符串（知乎图片 URL 常带 ?source=xxx）。
 */
export function extensionFromUrl(url: string, fallback: string): string {
    try {
        const { pathname } = new URL(url);
        const match = /\.([a-z0-9]{2,5})$/i.exec(pathname);
        const extension = match?.[1];
        return extension ? extension.toLowerCase() : fallback;
    } catch {
        return fallback;
    }
}

/**
 * 限制同时进行的任务数量，同时保证每个任务都会被执行且不改变顺序无关性。
 */
export async function runWithConcurrency<T>(
    items: T[],
    limit: number,
    worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
    let cursor = 0;

    async function next(): Promise<void> {
        const index = cursor++;
        if (index >= items.length) return;
        // 上面已经确认 index 落在数组范围内，noUncheckedIndexedAccess 仍会报
        // 可能是 undefined，这里用非空断言而不是再加一层多余的运行时判断。
        await worker(items[index]!, index);
        await next();
    }

    const workerCount = Math.max(1, Math.min(limit, items.length));
    await Promise.all(Array.from({ length: workerCount }, () => next()));
}

function isMediaReference(value: JsonValue): value is MediaReference {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const type = (value as { type?: unknown }).type;
    const url = (value as { url?: unknown }).url;
    return typeof url === 'string' && (type === 'image' || type === 'video');
}

/**
 * 下载单个远程文件到浏览器默认下载目录下的相对路径。
 *
 * 直接把远程 URL 交给 chrome.downloads.download，不经过 fetch，因此不需要
 * 目标图片/视频域名的 host_permissions —— 这与导出主文件时用 Blob URL的
 * 方式不同，这里只需要已经声明过的 "downloads" 权限。
 */
async function downloadOne(
    url: string,
    filename: string,
): Promise<{ ok: boolean; error?: string }> {
    let downloadId: number;
    try {
        downloadId = await browser.downloads.download({
            url,
            filename,
            conflictAction: 'uniquify',
            saveAs: false,
        });
    } catch (error) {
        return {
            ok: false,
            error: error instanceof Error ? error.message : '下载请求失败。',
        };
    }

    return new Promise((resolve) => {
        let settled = false;

        const timer = setTimeout(() => settle({ ok: false, error: '下载超时。' }), DOWNLOAD_TIMEOUT_MS);

        function settle(result: { ok: boolean; error?: string }): void {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            browser.downloads.onChanged.removeListener(onChanged);
            resolve(result);
        }

        function onChanged(delta: Browser.downloads.DownloadDelta): void {
            if (delta.id !== downloadId) return;
            if (delta.state?.current === 'complete') {
                settle({ ok: true });
            } else if (delta.state?.current === 'interrupted') {
                settle({ ok: false, error: delta.error?.current ?? '下载被中断。' });
            }
        }

        browser.downloads.onChanged.addListener(onChanged);

        // 极少数情况下载在监听器挂载前就已经结束，这里兜底查一次当前状态。
        void browser.downloads.search({ id: downloadId }).then((items) => {
            const item = items[0];
            if (!item) return;
            if (item.state === 'complete') settle({ ok: true });
            else if (item.state === 'interrupted') {
                settle({ ok: false, error: item.error ?? '下载被中断。' });
            }
        });
    });
}

/**
 * 把每条记录里的 MediaReference[] 替换为下载后的 MediaItem[]。
 * 就地修改传入的 records；同时返回一个总数/成功数的汇总，方便展示提示。
 */
export async function downloadRecordMedia(
    records: DataRecord[],
    mediaDir: string,
): Promise<{ total: number; succeeded: number }> {
    const slots: Array<Array<MediaItem | undefined>> = records.map((record) =>
        Array.isArray(record.media) ? new Array(record.media.length) : [],
    );

    interface Task {
        recordIndex: number;
        itemIndex: number;
        ref: MediaReference;
    }

    const tasks: Task[] = [];
    records.forEach((record, recordIndex) => {
        if (!Array.isArray(record.media)) return;
        record.media.forEach((value, itemIndex) => {
            if (isMediaReference(value)) {
                tasks.push({ recordIndex, itemIndex, ref: value });
            }
        });
    });

    if (tasks.length === 0) return { total: 0, succeeded: 0 };

    const recordPrefixes = records.map((record, index) => {
        const idValue =
            (typeof record.answerId === 'string' && record.answerId) ||
            (typeof record.questionId === 'string' && record.questionId) ||
            String(index + 1);
        return safePart(idValue) || `record-${index + 1}`;
    });

    await runWithConcurrency(tasks, CONCURRENCY, async (task) => {
        const prefix = recordPrefixes[task.recordIndex];
        const ext = extensionFromUrl(task.ref.url, task.ref.type === 'video' ? 'mp4' : 'jpg');
        const serial = String(task.itemIndex + 1).padStart(2, '0');
        const filename = `${mediaDir}/${prefix}-${task.ref.type}-${serial}.${ext}`;

        const outcome = await downloadOne(task.ref.url, filename);

        // tasks 只会用 records.forEach 里出现过的 recordIndex/itemIndex 构造，
        // 因此这里的槽位必定存在；noUncheckedIndexedAccess 仍需要显式判断一下。
        const slot = slots[task.recordIndex];
        if (slot) {
            slot[task.itemIndex] = {
                type: task.ref.type,
                url: task.ref.url,
                localFile: outcome.ok ? filename : null,
                status: outcome.ok ? 'downloaded' : 'failed',
                error: outcome.ok ? null : outcome.error ?? '下载失败。',
            };
        }
    });

    records.forEach((record, index) => {
        const items = slots[index];
        if (items && items.length > 0) {
            record.media = items as MediaItem[];
        }
    });

    const flatItems = slots.flat().filter((item): item is MediaItem => item != null);
    const succeeded = flatItems.filter((item) => item.status === 'downloaded').length;
    return { total: flatItems.length, succeeded };
}
