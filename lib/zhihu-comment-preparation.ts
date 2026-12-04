import { detectPageType } from './extractors/site-adapter';
import {
  commentActionLabel,
  commentPanelIsReady,
  extractCommentsFromContainer,
  findArticleCommentsContainer,
  findCommentDialogs,
  findOpenedDialogOwner,
  isVisibleElement,
  type CommentRecord,
  type PreparedComments,
} from './extractors/zhihu-comments';

const ANSWER_CARD_SELECTOR = '.ContentItem.AnswerItem';
const COMMENT_LOAD_TIMEOUT_MS = 8_000;

function commentCount(root: HTMLElement): number | null {
  const raw = root.querySelector('meta[itemprop="commentCount"]')?.getAttribute('content');
  if (raw && /^\d+$/.test(raw)) return Number(raw);
  const label = Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
    .map(commentActionLabel).find((text) => /^\d+\s*条评论$/.test(text));
  return label ? Number(/^\d+/.exec(label)?.[0]) : null;
}

function findOpenCommentsButton(root: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
    !button.closest('.Comments-container') && !button.disabled && isVisibleElement(button) &&
    /^(?:[\d.,万亿]+\s*条评论|评论(?:\s*[\d.,万亿]+)?)$/.test(commentActionLabel(button)),
  );
}

function hasCollapseButton(card: HTMLElement): boolean {
  return Array.from(card.querySelectorAll<HTMLButtonElement>('button')).some((button) =>
    !button.closest('.Comments-container') && commentActionLabel(button) === '收起评论',
  );
}

/** 按 DOM 状态完成等待；超时仅作为失败上限，不作为加载完成的判断。 */
function waitForResult<T>(document: Document, record: HTMLElement, read: () => T | null): Promise<T> {
  return new Promise((resolve, reject) => {
    const observer = new MutationObserver(check);
    const timeout = setTimeout(() => {
      finish();
      reject(new Error('评论尚未加载完成，请稍后重试导出。'));
    }, COMMENT_LOAD_TIMEOUT_MS);

    function finish(): void {
      observer.disconnect();
      clearTimeout(timeout);
    }
    function check(): void {
      try {
        if (!record.isConnected) throw new Error('页面在加载评论时发生变化，请重试导出。');
        const result = read();
        if (result !== null) {
          finish();
          resolve(result);
        }
      } catch (error) {
        finish();
        reject(error);
      }
    }
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    check();
  });
}

function onlyCommentDialog(document: Document): HTMLElement | null {
  const dialogs = findCommentDialogs(document);
  if (dialogs.length > 1) throw new Error('找到多个评论弹窗，请先关闭多余弹窗后重试。');
  return dialogs[0] ?? null;
}

/** 快照中的关闭按钮在 Modal-content 外，使用明确的 aria-label，不依赖随机 class。 */
async function closeCommentDialog(document: Document, dialog: HTMLElement, owner: HTMLElement): Promise<void> {
  let ancestor = dialog.parentElement;
  let close: HTMLButtonElement | undefined;
  while (ancestor && ancestor !== document.body) {
    const candidates = Array.from(ancestor.querySelectorAll<HTMLButtonElement>('button[aria-label="关闭"]'))
      .filter((button) => !dialog.contains(button) && !button.disabled && isVisibleElement(button));
    if (candidates.length === 1) { close = candidates[0]; break; }
    if (candidates.length > 1) break;
    ancestor = ancestor.parentElement;
  }
  close ??= Array.from(owner.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
    !button.closest('.Comments-container') && !button.disabled && commentActionLabel(button) === '收起评论',
  );
  if (!close) throw new Error('无法收起评论弹窗，请先关闭弹窗后重试导出。');
  close.click();
  await waitForResult(document, owner, () =>
    !dialog.isConnected || !isVisibleElement(dialog) ? true : null,
  );
}

function needsOpening(card: HTMLElement): boolean {
  const panel = card.querySelector('.Comments-container');
  const count = commentCount(card);
  return !(panel && commentPanelIsReady(panel, count)) && count !== 0 &&
    (!!panel || !!findOpenCommentsButton(card) || count !== null);
}

/**
 * 用户右键触发后，依次读取当前回答/文章的首批评论。
 * 新弹窗绑定到刚刚点击的记录，读取后收起；保存结构化副本供纯适配器使用。
 */
export async function openRenderedComments(document: Document, locationUrl: string): Promise<PreparedComments> {
  const captured = new Map<HTMLElement, CommentRecord[]>();
  const pageType = detectPageType(document, new URL(locationUrl));
  if (pageType === 'article') {
    await prepareArticleComments(document, captured);
    return captured;
  }
  if (pageType !== 'answer-detail') return captured;

  const cards = Array.from(document.querySelectorAll<HTMLElement>(ANSWER_CARD_SELECTOR));
  const existingDialog = onlyCommentDialog(document);
  if (existingDialog) {
    const owner = findOpenedDialogOwner(cards);
    const count = commentCount(owner);
    await waitForResult(document, owner, () => commentPanelIsReady(existingDialog, count) ? existingDialog : null);
    captured.set(owner, extractCommentsFromContainer(existingDialog));
    // 只有其他回答还需要展开时才收起用户已打开的弹窗。
    if (cards.some((card) => card !== owner && needsOpening(card))) {
      await closeCommentDialog(document, existingDialog, owner);
    }
  }

  for (const card of cards) {
    if (captured.has(card)) continue;
    const count = commentCount(card);
    const inline = card.querySelector<HTMLElement>('.Comments-container');
    if (inline && commentPanelIsReady(inline, count)) {
      captured.set(card, extractCommentsFromContainer(inline));
      continue;
    }
    if (count === 0) { captured.set(card, []); continue; }
    const button = findOpenCommentsButton(card);
    if (!button && !inline && !hasCollapseButton(card)) {
      throw new Error('未找到回答的评论入口，请确认页面已加载完成。');
    }
    const previousDialogs = new Set(findCommentDialogs(document));
    if (button) button.click();
    const panel = await waitForResult(document, card, () => {
      const currentInline = card.querySelector<HTMLElement>('.Comments-container');
      if (currentInline && commentPanelIsReady(currentInline, count)) return currentInline;
      const dialog = onlyCommentDialog(document);
      return dialog && !previousDialogs.has(dialog) && commentPanelIsReady(dialog, count) ? dialog : null;
    });
    captured.set(card, extractCommentsFromContainer(panel));
    if (!card.contains(panel)) await closeCommentDialog(document, panel, card);
  }
  return captured;
}

async function prepareArticleComments(document: Document, captured: Map<HTMLElement, CommentRecord[]>): Promise<void> {
  const article = document.querySelector<HTMLElement>('.Post-Main');
  if (!article) return; // 正文缺失由适配器报告。
  const count = commentCount(article);
  const panel = findArticleCommentsContainer(article);
  if (panel && commentPanelIsReady(panel, count)) {
    captured.set(article, extractCommentsFromContainer(panel));
    return;
  }
  if (count === 0) { captured.set(article, []); return; }
  const existingDialog = onlyCommentDialog(document);
  if (existingDialog) {
    await waitForResult(document, article, () => commentPanelIsReady(existingDialog, count) ? existingDialog : null);
    captured.set(article, extractCommentsFromContainer(existingDialog));
    return;
  }
  // 真实专栏把自动加载的列表标记为 CommentList；仅有输入框不算已打开列表。
  const renderedList = panel?.closest('[data-za-detail-view-path-module="CommentList"]') ??
    panel?.querySelector('[data-za-detail-view-path-module="CommentList"]');
  if (!renderedList) {
    const button = findOpenCommentsButton(article);
    if (!button) throw new Error('未找到文章的评论入口，请先打开文章评论区后重试。');
    button.click();
  }
  const loaded = await waitForResult(document, article, () => {
    const inline = findArticleCommentsContainer(article);
    if (inline && commentPanelIsReady(inline, count)) return inline;
    const dialog = onlyCommentDialog(document);
    return dialog && commentPanelIsReady(dialog, count) ? dialog : null;
  });
  captured.set(article, extractCommentsFromContainer(loaded));
  if (loaded.matches('.Modal-content, [role="dialog"]')) await closeCommentDialog(document, loaded, article);
}
