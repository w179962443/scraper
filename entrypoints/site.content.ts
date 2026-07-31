import { browser } from 'wxt/browser';
import { extractCurrentPage } from '../lib/extractors/site-adapter';
import { SITE } from '../lib/site-config';
import { showToast } from '../lib/toast';
import type {
  ExtensionMessage,
  ExtractionResponse,
} from '../lib/types';

export default defineContentScript({
  matches: [...SITE.matches],
  runAt: 'document_idle',
  world: 'ISOLATED',

  main() {
    browser.runtime.onMessage.addListener(
      (message: ExtensionMessage): Promise<ExtractionResponse> | undefined => {
        // 对不属于当前内容脚本的消息必须同步返回 undefined，避免抢先响应
        // 发往 Offscreen Document 的 runtime.sendMessage。
        if (message.type === 'SHOW_NOTICE') {
          showToast(message.text, message.level);
          return undefined;
        }

        if (message.type !== 'EXTRACT_CURRENT_PAGE') return undefined;

        return Promise.resolve().then(() => {
          try {
            showToast('正在提取当前页面…', 'info');
            const dataset = extractCurrentPage(document, window.location.href);
            return { ok: true, dataset } as const;
          } catch (error) {
            const messageText =
              error instanceof Error ? error.message : '提取过程中发生未知错误。';
            showToast(messageText, 'error');
            return { ok: false, error: messageText } as const;
          }
        });
      },
    );
  },
});
