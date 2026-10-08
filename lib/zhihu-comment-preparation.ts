import { detectPageType } from './extractors/site-adapter';

const ANSWER_CARD_SELECTOR = '.ContentItem.AnswerItem';
const COMMENT_LOAD_TIMEOUT_MS = 8_000;

function buttonText(button: HTMLButtonElement): string {
  return (button.textContent ?? '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}

function commentCount(card: HTMLElement): number | null {
  const raw = card.querySelector('meta[itemprop="commentCount"]')?.getAttribute('content');
  if (raw && /^\d+$/.test(raw)) return Number(raw);

  const label = Array.from(card.querySelectorAll<HTMLButtonElement>('button'))
    .map(buttonText)
    .find((text) => /^\d+\s*条评论$/.test(text));
  return label ? Number(/^\d+/.exec(label)?.[0]) : null;
}

function hasLoadedComments(card: HTMLElement): boolean {
  if (card.querySelector('.Comments-container .CommentItemV2-root')) return true;
  return Array.from(card.querySelectorAll('.Comments-container [data-id]')).some(
    (row) => !row.parentElement?.closest('[data-id]') && row.querySelector('.CommentContent'),
  );
}

function isVisibleAction(button: HTMLButtonElement, card: HTMLElement): boolean {
  if (button.disabled) return false;

  let element: HTMLElement | null = button;
  while (element) {
    if (element.hidden || element.getAttribute('aria-hidden') === 'true') return false;
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    if (style?.display === 'none' || style?.visibility === 'hidden') return false;
    if (element === card) break;
    element = element.parentElement;
  }
  return true;
}

function findOpenCommentsButton(card: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(card.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) =>
      !button.closest('.Comments-container') &&
      isVisibleAction(button, card) &&
      /^[\d.,万亿]+\s*条评论$/.test(buttonText(button)),
  );
}

function waitForComments(card: HTMLElement): Promise<void> {
  if (hasLoadedComments(card)) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const observer = new MutationObserver(() => {
      if (hasLoadedComments(card)) {
        finish();
        resolve();
      } else if (!card.isConnected) {
        finish();
        reject(new Error('页面在加载评论时发生变化，请重试导出。'));
      }
    });
    const timeout = setTimeout(() => {
      finish();
      reject(new Error('评论尚未加载完成，请稍后重试导出。'));
    }, COMMENT_LOAD_TIMEOUT_MS);

    function finish(): void {
      observer.disconnect();
      clearTimeout(timeout);
    }

    observer.observe(card, { childList: true, subtree: true, attributes: true });
    if (hasLoadedComments(card)) {
      finish();
      resolve();
    }
  });
}

/**
 * 仅在用户右键触发导出后，打开当前 DOM 中回答卡片自带的评论入口。
 * 等待首批评论真正出现在 DOM，再交给纯提取器；不滚动或点击“查看全部评论”。
 */
export async function openRenderedAnswerComments(
  document: Document,
  locationUrl: string,
): Promise<void> {
  const pageType = detectPageType(document, new URL(locationUrl));
  if (pageType !== 'question' && pageType !== 'answer-detail') return;

  const cards = Array.from(document.querySelectorAll<HTMLElement>(ANSWER_CARD_SELECTOR));
  for (const card of cards) {
    const count = commentCount(card);
    if (count === 0) continue;
    if (hasLoadedComments(card)) continue;

    const button = findOpenCommentsButton(card);
    if (button) button.click();
    else if (!card.querySelector('.Comments-container') && count === null) continue;
    else if (!card.querySelector('.Comments-container')) {
      throw new Error('未找到回答的评论入口，请确认页面已加载完成。');
    }

    await waitForComments(card);
  }
}
