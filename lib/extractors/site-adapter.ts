import { SITE } from '../site-config';
import type { DataRecord, ExtractedDataset, JsonValue, MediaReference } from '../types';
import {
  absoluteUrl,
  attrOf,
  collectAttrs,
  firstElement,
  normalizeText,
  parseInertHtml,
  parseNumber,
  textOf,
  textWithLineBreaksFromElement,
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

  // 专栏文章只出现在 zhuanlan.zhihu.com 这个子域名下，必须同时校验 hostname，
  // 避免误判其他域名下恰好带 /p/数字 路径的页面。
  if (url.hostname === 'zhuanlan.zhihu.com' && /^\/p\/\d+\/?$/.test(url.pathname)) {
    return 'article';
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
      return extractAnswerDetail(document, url);
    case 'question':
      return extractQuestionAnswers(document, url);
    case 'article':
      return [extractArticleDetail(document, url)];
    default:
      throw new Error('当前仅支持知乎问题页、回答详情页和专栏文章页。');
  }
}

// 回答卡片的真实根节点。回答详情页顶部置顶的目标回答外面会多包一层
// `.QuestionAnswer-content`，但它下面“更多回答”里已经滚动/加载出来的回答，
// 以及问题页（question pageType）的完整回答列表，都只是把同一个
// `.ContentItem.AnswerItem` 卡片放进 `.List-item` 之类的列表容器——两种场景下
// 卡片本身都带 `itemType="http://schema.org/Answer"`。直接扫描这个卡片本身、
// 不依赖外层容器的类名，才能同时覆盖“第一个回答”和“更多回答”，这两者共用
// 同一套提取逻辑（extractAnswerCards）。
const ANSWER_CARD_SELECTOR = '.ContentItem.AnswerItem';

function extractAnswerDetail(document: Document, url: URL): DataRecord[] {
  const answers = extractAnswerCards(document, url);
  if (answers.length === 0) {
    throw new Error('回答内容尚未加载完成，请稍后重试。');
  }

  return answers;
}

function extractQuestionAnswers(document: Document, url: URL): DataRecord[] {
  const answers = extractAnswerCards(document, url);
  if (answers.length === 0) {
    throw new Error('问题页中的回答尚未加载完成，或当前问题暂无可导出的回答。');
  }

  return answers;
}

// 按回答 ID 去重后提取当前 DOM 中所有已渲染的回答卡片：既包含回答详情页
// 顶部的目标回答，也包含它下面“更多回答”里已经加载出来的回答，还包含
// 问题页（question pageType）里的完整回答列表。
function extractAnswerCards(document: Document, url: URL): DataRecord[] {
  const answers = Array.from(
    document.querySelectorAll<HTMLElement>(ANSWER_CARD_SELECTOR),
  );

  const seenAnswerIds = new Set<string>();
  return answers.filter((answer) => {
    const answerId = answerIdFromUrl(answerUrlFromNode(answer, url));
    if (!answerId || seenAnswerIds.has(answerId)) return false;
    seenAnswerIds.add(answerId);
    return true;
  }).map((answer) => extractAnswerRecord(answer, document, url));
}

function extractArticleDetail(document: Document, url: URL): DataRecord {
  const contentNode = firstElement(document, ARTICLE_CONTENT_SELECTORS);
  if (!contentNode) {
    throw new Error('文章正文尚未加载完成，请稍后重试。');
  }

  return {
    articleId: articleIdFromUrl(url.href),
    articleTitle: textOf(document, ['h1.Post-Title']),
    articleUrl: url.href,
    authorName: textOf(document, ['.Post-Author .AuthorInfo-name', '.AuthorInfo-name']),
    articleText: textWithLineBreaksFromElement(contentNode).slice(0, 50_000),
    media: extractMedia(contentNode, url),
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
): DataRecord {
  const answerUrl = answerUrlFromNode(answer, url) || url.href;
  const contentNode = firstElement(answer, CONTENT_SELECTORS);
  if (!contentNode) {
    throw new Error('回答正文尚未加载完成，请稍后重试。');
  }
  const questionDetail = extractQuestionDetail(document, url);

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
    comments: extractComments(answer),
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

/** 一条一级评论（不包含楼中楼回复）。 */
interface CommentRecord {
  author: string;
  text: string;
  likeCount: number | null;
  [key: string]: JsonValue;
}

/**
 * 提取评论区展开后、当前 DOM 里已经渲染出来的一级评论。
 *
 * 不会点击“点击查看全部评论”——只导出当前已经展开加载的这一部分；也不会展开
 * 楼中楼的“查看全部 x 条回复”。评论区每一条“串”在 DOM 里大致是这样的结构：
 *   [一级评论本体, 0~N 条楼中楼回复预览（只有本来就有回复时才会出现）, 查看全部N条回复按钮（可选）]
 * 这几块内容是平级的兄弟节点，不是逐层嵌套，无法单纯通过嵌套深度区分楼层，
 * 因此只把“排在同一层最前面”的块当作一级评论，后面的兄弟块视为楼中楼回复预览。
 */
function extractComments(root: HTMLElement): CommentRecord[] {
  const commentsContainer = root.querySelector('.Comments-container');
  if (!commentsContainer) return [];

  // 新版评论列表给每条一级评论提供 data-id。正文、作者和操作按钮都在
  // .CommentContent 所在的内容块中；楼中楼回复位于同一 data-id 容器的后面。
  // 先按业务 ID 提取和去重，避免把回复预览混成一级评论。
  const commentRows = Array.from(
    commentsContainer.querySelectorAll<HTMLElement>('[data-id]'),
  ).filter((row) => !row.parentElement?.closest('[data-id]'));
  if (commentRows.length > 0) {
    const seenIds = new Set<string>();
    const comments: CommentRecord[] = [];

    for (const row of commentRows) {
      const id = row.getAttribute('data-id')?.trim();
      if (!id || seenIds.has(id)) continue;

      const content = row.querySelector('.CommentContent');
      const contentBlock = content?.parentElement;
      if (!content || !contentBlock) continue;

      seenIds.add(id);
      const author = Array.from(contentBlock.querySelectorAll('a[href*="/people/"]'))
        .map((link) => normalizeText(link.textContent))
        .find(Boolean) ?? '';
      const likeText = Array.from(contentBlock.querySelectorAll('button'))
        .map((button) => normalizeText(button.textContent).replace(/[\u200B-\u200D\uFEFF]/g, ''))
        .find((value) => /^\d+(?:,\d{3})*$/.test(value));

      comments.push({
        author,
        text: normalizeText(content.textContent),
        likeCount: likeText ? parseNumber(likeText) : null,
      });
    }

    return comments;
  }

  // 旧版 CommentItemV2 没有 data-id，保留已有的结构识别逻辑。
  const replyButtons = Array.from(root.querySelectorAll('button')).filter(
    (button) => normalizeText(button.textContent) === '回复',
  );

  const comments: CommentRecord[] = [];
  const seenBlocks = new Set<Element>();

  for (const replyButton of replyButtons) {
    const located = locateCommentBlock(replyButton, root);
    if (!located || seenBlocks.has(located.commentBlock)) continue;

    // 只保留同一层里排在最前面的节点：楼中楼回复预览一定排在它后面。
    if (located.commentBlock.parentElement?.firstElementChild !== located.commentBlock) {
      continue;
    }

    seenBlocks.add(located.commentBlock);
    comments.push(extractCommentFields(located.contentBlock, located.metaRow));
  }

  return comments;
}

/**
 * 从“回复”按钮往上找：先找到同时包含作者主页链接的最近祖先——也就是评论
 * 自身的内容块 contentBlock；它通向“回复”按钮的那个直接子节点就是元信息行
 * metaRow（日期/回复/点赞按钮所在的一行）；contentBlock 的父节点 commentBlock
 * 才是能和楼中楼回复预览比较兄弟顺序的最小单元。
 */
function locateCommentBlock(
  replyButton: Element,
  root: HTMLElement,
): { commentBlock: Element; contentBlock: Element; metaRow: Element } | null {
  let metaRow: Element = replyButton;
  let node: Element | null = replyButton.parentElement;

  while (node && node !== root) {
    if (node.querySelector('a[href*="zhihu.com/people/"]')) {
      const commentBlock = node.parentElement;
      if (!commentBlock) return null;
      return { commentBlock, contentBlock: node, metaRow };
    }
    metaRow = node;
    node = node.parentElement;
  }

  return null;
}

/**
 * 从评论内容块里拆出作者、正文和点赞数：正文取 contentBlock 直接子节点里
 * 排除作者链接和元信息行 metaRow 之后剩下的文本，避免把作者名、日期、
 * “回复”按钮文案混进正文。
 */
function extractCommentFields(contentBlock: Element, metaRow: Element): CommentRecord {
  const authorLink = contentBlock.querySelector('a[href*="zhihu.com/people/"]');
  const author = normalizeText(authorLink?.textContent);

  const textParts = Array.from(contentBlock.children)
    .filter((child) => child !== metaRow && !(authorLink && child.contains(authorLink)))
    .map((child) => normalizeText(child.textContent))
    .filter((part) => part.length > 0);

  const likeCountText = Array.from(metaRow.querySelectorAll('button'))
    .map((button) => normalizeText(button.textContent))
    .find((text) => text.length > 0 && text !== '回复');

  return {
    author,
    text: normalizeText(textParts.join(' ')),
    likeCount: likeCountText ? parseNumber(likeCountText) : null,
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

