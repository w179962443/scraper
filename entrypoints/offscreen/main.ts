import { browser } from 'wxt/browser';
import type {
  BlobUrlResponse,
  CreateBlobUrlMessage,
  ExtensionMessage,
} from '../../lib/types';

browser.runtime.onMessage.addListener(
  (message: ExtensionMessage): Promise<BlobUrlResponse> | undefined => {
    if (
      message.type !== 'CREATE_BLOB_URL' ||
      (message as CreateBlobUrlMessage).target !== 'offscreen'
    ) {
      return undefined;
    }

    try {
      const blob = new Blob([message.content], { type: message.mimeType });
      const url = URL.createObjectURL(blob);

      // 下载管理器拿到 URL 后再延迟释放，避免大文件尚未读取完。
      window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
      return Promise.resolve({ ok: true, url });
    } catch (error) {
      return Promise.resolve({
        ok: false,
        error: error instanceof Error ? error.message : 'Blob 创建失败。',
      });
    }
  },
);
