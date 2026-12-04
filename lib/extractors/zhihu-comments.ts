import { normalizeText, parseNumber } from '../dom-utils';
import type { JsonValue } from '../types';

/** 一级评论；只保留字段白名单，不含回复、图片或头像。 */
export interface CommentRecord {
  author: string;
  text: string;
  likeCount: number | null;
  [key: string]: JsonValue;
}

/** 按页面记录节点保存本次导出读到的评论，避免弹窗切换后丢失。 */
export type PreparedComments = ReadonlyMap<HTMLElement, CommentRecord[]>;

export function commentActionLabel(button: HTMLButtonElement): string {
  return cleanLabel(button.textContent) || cleanLabel(button.getAttribute('aria-label')) || cleanLabel(button.title);
}

function cleanLabel(value: string | null): string {
  return normalizeText(value).replace(/[\u200b-\u200d\ufeff]/g, '').trim();
}

export function isVisibleElement(node: HTMLElement): boolean {
  if (!node.isConnected) return false;
  let element: HTMLElement | null = node;
  while (element) {
    if (element.hidden || element.getAttribute('aria-hidden') === 'true') return false;
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    if (style?.display === 'none' || style?.visibility === 'hidden') return false;
    element = element.parentElement;
  }
  return true;
}

function commentRows(container: Element): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-id]')).filter((row) => {
    const ancestor = row.parentElement?.closest('[data-id]');
    return !ancestor || !container.contains(ancestor);
  });
}

function ownCommentContent(row: Element): Element | undefined {
  return Array.from(row.querySelectorAll('.CommentContent')).find(
    (content) => content.closest('[data-id]') === row,
  );
}

export function hasLoadedComments(container: Element): boolean {
  // 列表外壳可能先于正文出现；只有实际能提取出一级评论时才算加载完成。
  return extractCommentsFromContainer(container).length > 0;
}

export function commentsAreEmpty(container: Element): boolean {
  return Array.from(container.querySelectorAll('*')).some((node) =>
    !node.children.length && !node.closest('[data-id], [contenteditable], .CommentContent') &&
    /^(?:还没有评论|暂无评论)/.test(cleanLabel(node.textContent)),
  ) || (!container.children.length && /^(?:还没有评论|暂无评论)/.test(cleanLabel(container.textContent)));
}

export function commentPanelIsReady(container: Element, expectedCommentCount: number | null = null): boolean {
  // 知乎展开时可能先渲染空态；总数大于零时，空态不能代表加载完成。
  return hasLoadedComments(container) ||
    ((expectedCommentCount === null || expectedCommentCount === 0) && commentsAreEmpty(container));
}

/** 评论弹窗没有回答 ID；用评论标题确认类型，排除用户正文和输入框中的文本。 */
export function findCommentDialogs(document: Document): HTMLElement[] {
  const candidates = Array.from(document.querySelectorAll<HTMLElement>('.Modal-content, [role="dialog"]'));
  return candidates.filter((dialog) => {
    if (!isVisibleElement(dialog)) return false;
    if (dialog.querySelector('.Modal-content')) return false;
    return Array.from(dialog.querySelectorAll('*')).some((node) =>
      !node.children.length && !node.closest('[data-id], [contenteditable], .CommentContent') &&
      /^(?:[\d.,万亿]+\s*条评论|评论)$/.test(cleanLabel(node.textContent)),
    );
  });
}

/** 已手动打开的弹窗只绑定到唯一一个“收起评论”且没有内联列表的回答。 */
export function findOpenedDialogOwner(cards: HTMLElement[]): HTMLElement {
  const owners = cards.filter((card) => {
    const inline = card.querySelector('.Comments-container');
    return !(inline && commentPanelIsReady(inline)) &&
      Array.from(card.querySelectorAll<HTMLButtonElement>('button')).some((button) =>
        !button.closest('.Comments-container') && commentActionLabel(button) === '收起评论',
      );
  });
  if (owners.length !== 1) {
    throw new Error('无法确认评论弹窗属于哪条回答，请先关闭弹窗再右键导出。');
  }
  return owners[0]!;
}

/** 真实专栏的 Post-content 同时包含正文与文章外的评论区。 */
export function findArticleCommentsContainer(article: HTMLElement): HTMLElement | null {
  const scope = article.closest('.Post-content') ?? article.closest('main') ?? article.ownerDocument.body;
  const candidates = Array.from(scope.querySelectorAll<HTMLElement>('.Comments-container'));
  const ready = candidates.filter((container) => commentPanelIsReady(container));
  const inside = ready.filter((container) => article.contains(container));
  if (inside.length === 1) return inside[0]!;
  if (inside.length > 1 || ready.length > 1) {
    throw new Error('找到多个已加载的文章评论区，请检查页面后重试导出。');
  }
  if (ready.length === 1) return ready[0]!;
  return candidates.length === 1 ? candidates[0]! : null;
}

export function extractCommentsFromContainer(container: Element): CommentRecord[] {
  const rows = commentRows(container);
  if (rows.length > 0) {
    const seenIds = new Set<string>();
    const comments: CommentRecord[] = [];
    for (const row of rows) {
      const id = row.getAttribute('data-id')?.trim();
      if (!id || seenIds.has(id)) continue;
      const content = ownCommentContent(row);
      const block = content?.parentElement;
      if (!content || !block) continue;
      seenIds.add(id);
      const author = Array.from(block.querySelectorAll('a[href*="/people/"]'))
        .filter((link) => !content.contains(link))
        .map((link) => normalizeText(link.textContent)).find(Boolean) ?? '';
      const likeText = Array.from(block.querySelectorAll('button'))
        .map((button) => cleanLabel(button.textContent))
        .find((value) => /^\d+(?:,\d{3})*$/.test(value));
      comments.push({
        author,
        text: normalizeText(content.textContent),
        likeCount: likeText ? parseNumber(likeText) : null,
      });
    }
    return comments;
  }

  // 兼容没有 data-id 的旧版 CommentItemV2，一级内容位于每串的第一个块。
  const comments: CommentRecord[] = [];
  const seenBlocks = new Set<Element>();
  for (const button of container.querySelectorAll('button')) {
    if (cleanLabel(button.textContent) !== '回复') continue;
    const located = locateCommentBlock(button, container);
    if (!located || seenBlocks.has(located.commentBlock) ||
        located.commentBlock.parentElement?.firstElementChild !== located.commentBlock) continue;
    seenBlocks.add(located.commentBlock);
    const authorLink = located.contentBlock.querySelector('a[href*="/people/"]');
    const text = Array.from(located.contentBlock.children)
      .filter((child) => child !== located.metaRow && !(authorLink && child.contains(authorLink)))
      .map((child) => normalizeText(child.textContent)).filter(Boolean).join(' ');
    const likeText = Array.from(located.metaRow.querySelectorAll('button'))
      .map((node) => cleanLabel(node.textContent)).find((value) => value && value !== '回复');
    comments.push({
      author: normalizeText(authorLink?.textContent),
      text: normalizeText(text),
      likeCount: likeText ? parseNumber(likeText) : null,
    });
  }
  return comments;
}

function locateCommentBlock(button: Element, root: Element): {
  commentBlock: Element; contentBlock: Element; metaRow: Element;
} | null {
  let metaRow = button;
  let node = button.parentElement;
  while (node && node !== root) {
    if (node.querySelector('a[href*="/people/"]')) {
      return node.parentElement ? { commentBlock: node.parentElement, contentBlock: node, metaRow } : null;
    }
    metaRow = node;
    node = node.parentElement;
  }
  return null;
}
