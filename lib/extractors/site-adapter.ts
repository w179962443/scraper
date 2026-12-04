import { SITE } from '../site-config';
import { version as contentVersion } from '../../package.json';
import { zhihuPageType } from '../zhihu-page-url';
import type { DataRecord, ExtractedDataset, MediaReference } from '../types';
import {
  extractCommentsFromContainer,
  commentsAreEmpty,
  findArticleCommentsContainer,
  findCommentDialogs,
  findOpenedDialogOwner,
  type PreparedComments,
} from './zhihu-comments';
import {
  absoluteUrl,
  attrOf,
  collectAttrs,
  firstElement,
  normalizeText,
  parseInertHtml,
  textOf,
  textWithLineBreaksFromElement,
} from '../dom-utils';

interface InlineCommentState {
  containerCount: number;
  commentContentCount: number;
  readableCommentCount: number;
  emptyPanelCount: number;
  [key: string]: number;
}

export type AnswerCommentStates = ReadonlyMap<HTMLElement, InlineCommentState>;

/** 临时诊断只计数，不保存 DOM、正文、作者或页面属性。 */
export function collectAnswerCommentStates(document: Document): AnswerCommentStates {
  return new Map(Array.from(document.querySelectorAll<HTMLElement>(ANSWER_CARD_SELECTOR))
    .map((card) => [card, inlineCommentState(card)]));
}

function inlineCommentState(card: HTMLElement): InlineCommentState {
  const panels = Array.from(card.querySelectorAll('.Comments-container'));
  return {
    containerCount: panels.length,
    commentContentCount: panels.reduce((count, panel) => count + panel.querySelectorAll('.CommentContent').length, 0),
    readableCommentCount: panels.reduce((count, panel) => count + extractCommentsFromContainer(panel).length, 0),
    emptyPanelCount: panels.filter(commentsAreEmpty).length,
  };
}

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
  preparedComments: PreparedComments = new Map(),
  initialCommentStates?: AnswerCommentStates,
): ExtractedDataset {
  if (Array.from(preparedComments.keys()).some((root) => !root.isConnected || root.ownerDocument !== document)) {
    throw new Error('页面在读取评论后发生变化，请重新导出。');
  }
  const url = new URL(locationUrl);
  const pageType = detectPageType(document, url);
  const records = extractByPageType(pageType, document, url, preparedComments);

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
      ...(pageType === 'answer-detail' && initialCommentStates ? {
        commentDiagnostics: {
          contentVersion,
          answers: records.map((record) => {
            const card = Array.from(document.querySelectorAll<HTMLElement>(ANSWER_CARD_SELECTOR))
              .find((node) => answerIdFromUrl(answerUrlFromNode(node, url)) === record.answerId);
            return {
              answerId: record.answerId ?? '',
              before: card ? initialCommentStates.get(card) ?? null : null,
              after: card ? inlineCommentState(card) : null,
              preparedCommentCount: card ? preparedComments.get(card)?.length ?? null : null,
              exportedCommentCount: Array.isArray(record.comments) ? record.comments.length : 0,
            };
          }),
        },
      } : {}),
    },
  };
}

export function detectPageType(document: Document, url: URL): string {
  return zhihuPageType(url);
}

/** 刷新后以真实正文节点判断是否就绪，评论仍由现有准备流程等待。 */
export function isPageReadyForExtraction(document: Document, url: URL): boolean {
  if (document.readyState === 'loading') return false;
  const bodyReady = (node: Element | null): boolean => !!node &&
    (!!node.textContent?.trim() || !!node.querySelector('img, video, source'));
  if (zhihuPageType(url) === 'article') {
    const content = firstElement(document, ARTICLE_CONTENT_SELECTORS);
    return !!content?.closest('article.Post-Main') && bodyReady(content);
  }
  if (zhihuPageType(url) !== 'answer-detail') return false;
  const cards = Array.from(document.querySelectorAll<HTMLElement>(ANSWER_CARD_SELECTOR));
  return cards.some((card) => answerIdFromUrl(answerUrlFromNode(card, url)) === answerIdFromUrl(url.href)) && cards.every((card) =>
    !!answerIdFromUrl(answerUrlFromNode(card, url)) && bodyReady(firstElement(card, CONTENT_SELECTORS)),
  );
}

function extractByPageType(
  pageType: string,
  document: Document,
  url: URL,
  preparedComments: PreparedComments,
): DataRecord[] {
  switch (pageType) {
    case 'answer-detail':
      return extractAnswerDetail(document, url, preparedComments);
    case 'article':
      return [extractArticleDetail(document, url, preparedComments)];
    case 'unsupported-question':
      throw new Error('问题页会持续加载回答，不支持导出。请打开具体回答详情页（/question/问题ID/answer/回答ID）后重试。');
    default:
      throw new Error('当前仅支持知乎回答详情页和专栏文章页。');
  }
}

// 回答卡片的真实根节点。回答详情页顶部置顶的目标回答外面会多包一层
// `.QuestionAnswer-content`，但它下面“更多回答”里已经滚动/加载出来的回答，
// 只是把同一个 `.ContentItem.AnswerItem` 卡片放进 `.List-item` 之类的列表容器。
// 卡片本身带 `itemType="http://schema.org/Answer"`。直接扫描卡片本身，不依赖
// 外层容器的类名，才能同时覆盖“第一个回答”和“更多回答”。
const ANSWER_CARD_SELECTOR = '.ContentItem.AnswerItem';

function extractAnswerDetail(document: Document, url: URL, preparedComments: PreparedComments): DataRecord[] {
  const answers = extractAnswerCards(document, url, preparedComments);
  if (answers.length === 0) {
    throw new Error('回答内容尚未加载完成，请稍后重试。');
  }

  return answers;
}

// 按回答 ID 去重后提取当前 DOM 中所有已渲染的回答卡片：既包含回答详情页
// 顶部的目标回答，也包含它下面“更多回答”里已经加载出来的回答。
function extractAnswerCards(document: Document, url: URL, preparedComments: PreparedComments): DataRecord[] {
  const answers = Array.from(
    document.querySelectorAll<HTMLElement>(ANSWER_CARD_SELECTOR),
  );

  const comments = new Map(preparedComments);
  const dialogs = findCommentDialogs(document);
  if (dialogs.length > 1) throw new Error('找到多个评论弹窗，请先关闭多余弹窗后重试。');
  if (dialogs[0]) {
    const owner = findOpenedDialogOwner(answers);
    if (!comments.has(owner)) comments.set(owner, extractCommentsFromContainer(dialogs[0]));
  }
  const seenAnswerIds = new Set<string>();
  return answers.filter((answer) => {
    const answerId = answerIdFromUrl(answerUrlFromNode(answer, url));
    if (!answerId || seenAnswerIds.has(answerId)) return false;
    seenAnswerIds.add(answerId);
    return true;
  }).map((answer) => extractAnswerRecord(answer, document, url, comments));
}

function extractArticleDetail(document: Document, url: URL, preparedComments: PreparedComments): DataRecord {
  const contentNode = firstElement(document, ARTICLE_CONTENT_SELECTORS);
  if (!contentNode) {
    throw new Error('文章正文尚未加载完成，请稍后重试。');
  }
  const articleRoot = contentNode.closest<HTMLElement>('article.Post-Main');
  const articleFields = articleRoot ?? document;
  const commentsContainer = articleRoot ? findArticleCommentsContainer(articleRoot) : null;

  return {
    articleId: articleIdFromUrl(url.href),
    articleTitle: textOf(articleFields, ['h1.Post-Title']),
    articleUrl: url.href,
    authorName: textOf(articleFields, ['.Post-Author .AuthorInfo-name', '.AuthorInfo-name']),
    articleText: textWithLineBreaksFromElement(contentNode).slice(0, 50_000),
    media: extractMedia(contentNode, url),
    commentCount: articleRoot ? metaCount(articleRoot, 'commentCount') : null,
    comments: (articleRoot && preparedComments.get(articleRoot)) ??
      (commentsContainer ? extractCommentsFromContainer(commentsContainer) : []),
  };
}

// 正文容器的候选选择器，按优先级排列。`.RichContent-inner` 是真实渲染的
// 富文本；`[itemprop="text"]` 只是页面提供的结构化数据兜底，两者都命中时
// 必须优先用前者，不能依赖 querySelector 对逗号选择器的 DOM 顺序匹配，
// 否则可能悄悄读到隐藏的结构化数据副本。
const CONTENT_SELECTORS = ['.RichContent-inner', '[itemprop="text"]'];

// 知乎懒加载图片常见的属性，按“越接近原图”的优先级排列。
const IMAGE_ATTRS = ['data-original', 'data-actualsrc', 'data-src', 'src'];
const VIDEO_ATTRS = ['data-src', 'src'];

// 问题描述（背景/条件等详细信息）容器。知乎默认只渲染一段折叠摘要（末尾带
// 省略号，DOM 里就是 `<div class="QuestionRichText ..."><span itemprop="text">`），
// 点击“显示全部”之后才会换成完整富文本 `<span class="RichText ztext" itemprop="text">`
// （包含 <p>/<figure><img> 等）。两种状态都用同一个外层类名 `.QuestionRichText`，
// 因此优先匹配展开后才会出现的 `.RichText` 子节点，取不到时退回外层容器，
// 这样至少能拿到折叠摘要，而不是整段缺失。
const QUESTION_DETAIL_SELECTORS = ['.QuestionRichText .RichText', '.QuestionRichText'];

// 专栏文章正文容器。真实渲染内容在 `.Post-RichTextContainer` 内部的
// `.RichText.Post-RichText`（已通过实际页面确认为唯一节点）；页面里另外
// 还有一个用于评论输入框的 `.RichText`（class 带 `Editable-content`），
// 如果改成不限定范围的裸 `.RichText` 选择器就可能选到评论框。取不到内层
// 节点时退回外层容器兜底。
const ARTICLE_CONTENT_SELECTORS = ['.Post-RichTextContainer .RichText', '.Post-RichTextContainer'];

function extractQuestionDetail(
  document: Document,
  url: URL,
): { description: string; media: MediaReference[] } {
  const node = firstElement(document, QUESTION_DETAIL_SELECTORS);
  if (!node) return { description: '', media: [] };

  return {
    description: textWithLineBreaksFromElement(node),
    media: extractMedia(node, url),
  };
}

function extractAnswerRecord(
  answer: HTMLElement,
  document: Document,
  url: URL,
  preparedComments: PreparedComments,
): DataRecord {
  const answerUrl = answerUrlFromNode(answer, url) || url.href;
  const contentNode = firstElement(answer, CONTENT_SELECTORS);
  if (!contentNode) {
    throw new Error('回答正文尚未加载完成，请稍后重试。');
  }
  const questionDetail = extractQuestionDetail(document, url);
  const commentsContainer = answer.querySelector('.Comments-container');

  return {
    questionId: questionIdFromUrl(answerUrl) || questionIdFromUrl(url.href),
    questionTitle: textOf(document, ['h1.QuestionHeader-title', 'h1[itemprop="name"]']),
    questionDescription: questionDetail.description,
    questionMedia: questionDetail.media,
    answerId: answerIdFromUrl(answerUrl),
    answerUrl,
    authorName: textOf(answer, ['.AuthorInfo-name', '[itemprop="author"]']),
    answerText: textOf(answer, CONTENT_SELECTORS).slice(0, 50_000),
    media: extractMedia(contentNode, url),
    voteupCount: metaCount(answer, 'upvoteCount'),
    commentCount: metaCount(answer, 'commentCount'),
    comments: preparedComments.get(answer) ??
      (commentsContainer ? extractCommentsFromContainer(commentsContainer) : []),
  };
}

/**
 * 读取知乎页面自带的 schema.org 结构化数据里的精确计数，例如
 * `<meta itemProp="upvoteCount" content="11180"/>`。比解析“赞同 1.1 万”这类
 * 四舍五入后的显示文本更准确，也不需要处理“万”“亿”之类的中文单位换算。
 * 页面没有提供对应字段时返回 null，而不是 0，避免和“确实是 0”混淆。
 */
function metaCount(root: ParentNode, itemProp: string): number | null {
  const raw = root.querySelector(`meta[itemProp="${itemProp}"]`)?.getAttribute('content');
  if (!raw) return null;

  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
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
  const questionId = questionIdFromUrl(url.href);
  const dataZop = node.getAttribute('data-zop');
  if (questionId && dataZop) {
    try {
      const value: unknown = JSON.parse(dataZop);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        const { type, itemId } = value as Record<string, unknown>;
        if (type === 'answer' && typeof itemId === 'string' && /^\d+$/.test(itemId)) {
          return new URL(`/question/${questionId}/answer/${itemId}`, url.origin).href;
        }
      }
    } catch {
      // 站点属性不是有效 JSON 时，仍可尝试读取卡片内的回答链接。
    }
  }

  const href = attrOf(node, 'a[href*="/answer/"]', 'href');
  return absoluteUrl(href, url.href);
}

function questionIdFromUrl(url: string): string {
  return /\/question\/(\d+)/.exec(url)?.[1] ?? '';
}

function answerIdFromUrl(url: string): string {
  return /\/answer\/(\d+)/.exec(url)?.[1] ?? '';
}

function articleIdFromUrl(url: string): string {
  return /\/p\/(\d+)/.exec(url)?.[1] ?? '';
}

