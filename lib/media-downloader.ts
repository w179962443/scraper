import { browser, type Browser } from 'wxt/browser';
import { relativeDownloadedFile, safePart } from './file-name';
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
): Promise<{ ok: boolean; error?: string; filename?: string }> {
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

    const outcome = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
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
        }).catch(() => settle({ ok: false, error: '无法确认媒体下载状态。' }));
    });
    if (!outcome.ok) return outcome;
    try {
        const items = await browser.downloads.search({ id: downloadId });
        const actual = items[0];
        const localFile = actual?.state === 'complete' && actual.filename
            ? relativeDownloadedFile(actual.filename, filename) : null;
        if (!localFile) return { ok: false, error: '媒体文件已下载，但无法确认预期目录中的实际文件名，请检查 Chrome 下载列表。' };
        return { ok: true, filename: localFile };
    } catch {
        return { ok: false, error: '媒体文件已下载，但无法读取实际保存路径，请检查 Chrome 下载列表。' };
    }
}

// 会被下载的 MediaReference[] 字段：`media` 是每条回答自己的正文图片/视频；
// `questionMedia` 是问题描述里的图片/视频——同一个问题的多条回答记录会重复
// 携带同一份 questionMedia，下面按 URL 去重，避免重复下载同一个文件。
const MEDIA_FIELDS = ['media', 'questionMedia'] as const;
type MediaField = (typeof MEDIA_FIELDS)[number];

interface MediaTask {
    field: MediaField;
    recordIndex: number;
    itemIndex: number;
    ref: MediaReference;
}

/**
 * 把每条记录里的 MediaReference[] 替换为下载后的 MediaItem[]。
 * 就地修改传入的 records；同时返回一个总数/成功数的汇总，方便展示提示。
 *
 * 同一个 URL 只会真正下载一次：`total`/`succeeded` 统计的是去重后的下载
 * 次数，而不是所有记录里出现的引用次数。
 */
export async function downloadRecordMedia(
    records: DataRecord[],
    mediaDir: string,
): Promise<{ total: number; succeeded: number }> {
    const slots: Record<MediaField, Array<Array<MediaItem | undefined>>> = {
        media: records.map((record) =>
            Array.isArray(record.media) ? new Array(record.media.length) : [],
        ),
        questionMedia: records.map((record) =>
            Array.isArray(record.questionMedia) ? new Array(record.questionMedia.length) : [],
        ),
    };

    const tasks: MediaTask[] = [];
    records.forEach((record, recordIndex) => {
        for (const field of MEDIA_FIELDS) {
            const value = record[field];
            if (!Array.isArray(value)) continue;
            value.forEach((item, itemIndex) => {
                if (isMediaReference(item)) {
                    tasks.push({ field, recordIndex, itemIndex, ref: item });
                }
            });
        }
    });

    if (tasks.length === 0) return { total: 0, succeeded: 0 };

    const recordPrefixes = records.map((record, index) => {
        const idValue =
            (typeof record.answerId === 'string' && record.answerId) ||
            (typeof record.questionId === 'string' && record.questionId) ||
            (typeof record.articleId === 'string' && record.articleId) ||
            String(index + 1);
        return safePart(idValue) || `record-${index + 1}`;
    });
    const questionPrefixes = records.map((record) => {
        const idValue = typeof record.questionId === 'string' ? record.questionId : '';
        return safePart(idValue) || 'question';
    });

    // 同一个 URL 只保留第一次出现的任务用于实际下载和命名，其余任务共享结果。
    const firstTaskByUrl = new Map<string, MediaTask>();
    for (const task of tasks) {
        if (!firstTaskByUrl.has(task.ref.url)) {
            firstTaskByUrl.set(task.ref.url, task);
        }
    }

    const outcomeByUrl = new Map<string, { filename: string; ok: boolean; error: string | undefined }>();

    await runWithConcurrency(Array.from(firstTaskByUrl.values()), CONCURRENCY, async (task) => {
        const prefix =
            task.field === 'questionMedia'
                ? `${questionPrefixes[task.recordIndex]}-question`
                : recordPrefixes[task.recordIndex];
        const ext = extensionFromUrl(task.ref.url, task.ref.type === 'video' ? 'mp4' : 'jpg');
        const serial = String(task.itemIndex + 1).padStart(2, '0');
        const filename = `${mediaDir}/${prefix}-${task.ref.type}-${serial}.${ext}`;

        const outcome = await downloadOne(task.ref.url, filename);
        outcomeByUrl.set(task.ref.url, { filename: outcome.filename ?? filename, ok: outcome.ok, error: outcome.error });
    });

    for (const task of tasks) {
        const outcome = outcomeByUrl.get(task.ref.url);
        if (!outcome) continue;

        // tasks 只会用 records.forEach 里出现过的 field/recordIndex/itemIndex
        // 构造，因此这里的槽位必定存在；noUncheckedIndexedAccess 仍需要显式判断。
        const slot = slots[task.field][task.recordIndex];
        if (slot) {
            slot[task.itemIndex] = {
                type: task.ref.type,
                url: task.ref.url,
                localFile: outcome.ok ? outcome.filename : null,
                status: outcome.ok ? 'downloaded' : 'failed',
                error: outcome.ok ? null : outcome.error ?? '下载失败。',
            };
        }
    }

    records.forEach((record, index) => {
        for (const field of MEDIA_FIELDS) {
            const items = slots[field][index];
            if (items && items.length > 0) {
                record[field] = items as MediaItem[];
            }
        }
    });

    const outcomes = Array.from(outcomeByUrl.values());
    const succeeded = outcomes.filter((item) => item.ok).length;
    return { total: outcomes.length, succeeded };
}
