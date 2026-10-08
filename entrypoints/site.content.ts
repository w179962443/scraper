import { browser } from 'wxt/browser';
import { detectPageType, extractCurrentPage } from '../lib/extractors/site-adapter';
import { SITE } from '../lib/site-config';
import { showToast } from '../lib/toast';
import { openRenderedAnswerComments } from '../lib/zhihu-comment-preparation';
import type {
  ExtensionMessage,
  ExtractionResponse,
} from '../lib/types';

export default defineContentScript({
  matches: [...SITE.matches],
  runAt: 'document_idle',
  world: 'ISOLATED',

  main() {
    let extracting = false;
    browser.runtime.onMessage.addListener(
      (message: ExtensionMessage): Promise<ExtractionResponse> | undefined => {
        // 对不属于当前内容脚本的消息必须同步返回 undefined，避免抢先响应
        // 发往 Offscreen Document 的 runtime.sendMessage。
        if (message.type === 'SHOW_NOTICE') {
          showToast(message.text, message.level);
          return undefined;
        }

        if (message.type !== 'EXTRACT_CURRENT_PAGE') return undefined;
        if (extracting) {
          return Promise.resolve({ ok: false, error: '正在导出当前页面，请稍候。' });
        }
        extracting = true;

        return Promise.resolve().then(async () => {
          try {
            const locationUrl = window.location.href;
            const pageType = detectPageType(document, new URL(locationUrl));
            showToast(
              pageType === 'question' || pageType === 'answer-detail'
                ? '正在打开当前回答的评论并提取数据…'
                : '正在提取当前页面…',
              'info',
            );
            await openRenderedAnswerComments(document, locationUrl);
            if (window.location.href !== locationUrl) {
              throw new Error('页面在加载评论时发生变化，请重新导出。');
            }
            const dataset = extractCurrentPage(document, locationUrl);
            return { ok: true, dataset } as const;
          } catch (error) {
            const messageText =
              error instanceof Error ? error.message : '提取过程中发生未知错误。';
            showToast(messageText, 'error');
            return { ok: false, error: messageText } as const;
          } finally {
            extracting = false;
          }
        });
      },
    );
  },
});
