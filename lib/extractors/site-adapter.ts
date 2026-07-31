import { SITE } from '../site-config';
import type { DataRecord, ExtractedDataset, MediaReference } from '../types';
import {
  absoluteUrl,
  attrOf,
  collectAttrs,
  firstElement,
  normalizeText,
  parseInertHtml,
  textOf,
} from '../dom-utils';

/**
 * 这里是每个域名最主要的二次开发文件。
 *
 * 推荐流程：
 * 1. 用 URL / DOM 特征判断 pageType。
 * 2. 每个 pageType 写一个独立提取函数。
 * 3. 返回结构化 records，不要在这里生成 CSV/JSON。
 */
export function extractCurrentPage(
  document: Document,
  locationUrl: string,
): ExtractedDataset {
  const url = new URL(locationUrl);
  const pageType = detectPageType(document, url);
  const records = extractByPageType(pageType, document, url);

  if (records.length === 0) {
    throw new Error(
      '没有匹配到可导出的记录。请检查页面是否加载完成，以及 site-adapter.ts 中的选择器。',
    );
  }

  return {
    schemaVersion: 1,
    site: SITE.key,
    pageType,
    sourceUrl: url.href,
    sourceTitle: normalizeText(document.title),
    extractedAt: new Date().toISOString(),
    records,
    summary: {
      recordCount: records.length,
    },
  };
}

export function detectPageType(document: Document, url: URL): string {
  if (/^\/question\/\d+\/answer\/\d+\/?$/.test(url.pathname)) {
    return 'answer-detail';
  }

  if (/^\/question\/\d+\/?$/.test(url.pathname)) {
    return 'question';
  }

  return 'unsupported';
}

function extractByPageType(
  pageType: string,
  document: Document,
  url: URL,
): DataRecord[] {
  switch (pageType) {
    case 'answer-detail':
      return [extractAnswerDetail(document, url)];
    case 'question':
      return extractQuestionAnswers(document, url);
    default:
      throw new Error('当前仅支持知乎问题页和回答详情页。');
  }
}

function extractAnswerDetail(document: Document, url: URL): DataRecord {
  const answer = document.querySelector<HTMLElement>('.QuestionAnswer-content');
  if (!answer) {
    throw new Error('回答内容尚未加载完成，请稍后重试。');
  }

  return extractAnswerRecord(answer, document, url);
}

function extractQuestionAnswers(document: Document, url: URL): DataRecord[] {
  const answers = Array.from(
    document.querySelectorAll<HTMLElement>('.QuestionAnswer-content'),
  );

  if (answers.length === 0) {
    throw new Error('问题页中的回答尚未加载完成，或当前问题暂无可导出的回答。');
  }

  const seenAnswerIds = new Set<string>();
  return answers.filter((answer) => {
    const answerId = answerIdFromUrl(answerUrlFromNode(answer, url));
    if (!answerId || seenAnswerIds.has(answerId)) return false;
    seenAnswerIds.add(answerId);
    return true;
  }).map((answer) => extractAnswerRecord(answer, document, url));
}

// 正文容器的候选选择器，按优先级排列。`.RichContent-inner` 是真实渲染的
// 富文本；`[itemprop="text"]` 只是页面提供的结构化数据兜底，两者都命中时
// 必须优先用前者，不能依赖 querySelector 对逗号选择器的 DOM 顺序匹配，
// 否则可能悄悄读到隐藏的结构化数据副本。
const CONTENT_SELECTORS = ['.RichContent-inner', '[itemprop="text"]'];

// 知乎懒加载图片常见的属性，按“越接近原图”的优先级排列。
const IMAGE_ATTRS = ['data-original', 'data-actualsrc', 'data-src', 'src'];
const VIDEO_ATTRS = ['data-src', 'src'];

function extractAnswerRecord(
  answer: HTMLElement,
  document: Document,
  url: URL,
): DataRecord {
  const answerUrl = answerUrlFromNode(answer, url) || url.href;
  const contentNode = firstElement(answer, CONTENT_SELECTORS);

  return {
    questionId: questionIdFromUrl(answerUrl) || questionIdFromUrl(url.href),
    questionTitle: textOf(document, ['h1.QuestionHeader-title', 'h1[itemprop="name"]']),
    answerId: answerIdFromUrl(answerUrl),
    answerUrl,
    authorName: textOf(answer, ['.AuthorInfo-name', '[itemprop="author"]']),
    answerText: textOf(answer, CONTENT_SELECTORS).slice(0, 50_000),
    media: contentNode ? extractMedia(contentNode, url) : [],
  };
}

/**
 * 收集正文里的图片/视频远程地址，包括仍在 `<noscript>` 兜底标签里、
 * 还没有懒加载出来的版本。只返回 { type, url }，不在这里下载——下载
 * 由 background 在拿到整份 dataset 之后统一处理。
 */
function extractMedia(contentNode: Element, url: URL): MediaReference[] {
  const collectFrom = (scope: ParentNode) => [
    ...collectAttrs(scope, 'img', IMAGE_ATTRS).map((raw) => ({ type: 'image' as const, raw })),
    ...collectAttrs(scope, 'video, source', VIDEO_ATTRS).map((raw) => ({ type: 'video' as const, raw })),
  ];

  const direct = collectFrom(contentNode);
  const fromNoscript = Array.from(contentNode.querySelectorAll('noscript')).flatMap((tag) => {
    const html = tag.textContent;
    return html ? collectFrom(parseInertHtml(html)) : [];
  });

  const seen = new Set<string>();
  const media: MediaReference[] = [];

  for (const { type, raw } of [...direct, ...fromNoscript]) {
    const resolved = absoluteUrl(raw, url.href);
    if (!resolved || resolved.startsWith('data:') || seen.has(resolved)) continue;
    seen.add(resolved);
    media.push({ type, url: resolved });
  }

  return media;
}

function answerUrlFromNode(node: HTMLElement, url: URL): string {
  const href = attrOf(node, 'a[href*="/answer/"]', 'href');
  return absoluteUrl(href, url.href);
}

function questionIdFromUrl(url: string): string {
  return /\/question\/(\d+)/.exec(url)?.[1] ?? '';
}

function answerIdFromUrl(url: string): string {
  return /\/answer\/(\d+)/.exec(url)?.[1] ?? '';
}

