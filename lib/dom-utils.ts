export function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 依次尝试每个选择器，返回第一个存在的元素。
 *
 * 和 `root.querySelector('.a, .b')` 不同：后者按 DOM 顺序返回命中节点，
 * 如果页面里 `.b`（例如隐藏的 SEO/结构化数据副本）恰好排在 `.a`（真实渲染内容）
 * 前面，会静默选中错误的节点。这里改为显式优先级，只有前面的选择器找不到
 * 元素时才会回退到后面的选择器。
 */
export function firstElement(
  root: ParentNode,
  selectors: string[],
): Element | null {
  for (const selector of selectors) {
    const element = root.querySelector(selector);
    if (element) return element;
  }
  return null;
}

/**
 * 用 DOMParser 解析一段 HTML 字符串。返回的 Document 不会执行脚本、
 * 不会发起图片/媒体请求（规范要求这类文档处于“inert”状态），适合用来
 * 安全地读取 `<noscript>` 里保存的原始标签文本，而不需要把网页字符串
 * 写入真实文档的 innerHTML。
 */
export function parseInertHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/**
 * 在 root 范围内按 selector 收集元素，每个元素按 attributes 的优先级
 * 取第一个非空属性值。用于图片/视频的懒加载属性（例如 data-original
 * 优先于 src）。
 */
export function collectAttrs(
  root: ParentNode,
  selector: string,
  attributes: string[],
): string[] {
  const values: string[] = [];
  root.querySelectorAll(selector).forEach((element) => {
    for (const attribute of attributes) {
      const value = element.getAttribute(attribute)?.trim();
      if (value) {
        values.push(value);
        break;
      }
    }
  });
  return values;
}

const NON_TEXT_TAGS = 'script, style, noscript';

export function textOf(
  root: ParentNode,
  selector: string | string[],
  fallback = '',
): string {
  const element = firstElement(root, Array.isArray(selector) ? selector : [selector]);
  if (!element) return fallback;

  // 克隆后再删除 script/style/noscript，避免它们的原始文本混进 textContent。
  // noscript 在启用 JS 的真实浏览器里不会被解析成子元素，而是整段保留为
  // 文本节点，如果不过滤，图片的懒加载兜底标签会以纯文本形式泄漏出来。
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll(NON_TEXT_TAGS).forEach((node) => node.remove());
  return normalizeText(clone.textContent);
}

// 块级元素之间在 textContent 里没有天然的空白分隔，逐字拼接会把不同段落粘在
// 一起。问题描述这类由多段/多行信息组成的字段依赖换行才能保持可读，因此这里
// 单独提供一个保留换行的版本，而不是直接改 textOf（会影响已有字段的行为）。
const BLOCK_TAGS = 'p, div, li, h1, h2, h3, h4, h5, h6, blockquote, figure, figcaption';

/**
 * 和 textWithLineBreaks 的区别：调用方已经拿到目标元素（例如同时还要基于
 * 同一个节点提取图片），不需要再重新查询一次选择器。
 */
export function textWithLineBreaksFromElement(element: Element, fallback = ''): string {
  const clone = element.cloneNode(true) as Element;
  // 同时去掉“展开全文”一类的按钮，避免它们的文案混进正文。
  clone.querySelectorAll(`${NON_TEXT_TAGS}, button`).forEach((node) => node.remove());
  clone.querySelectorAll('br').forEach((node) => node.replaceWith('\n'));
  clone.querySelectorAll(BLOCK_TAGS).forEach((node) => node.append('\n'));

  const lines = (clone.textContent ?? '')
    .split('\n')
    .map((line) => normalizeText(line))
    .filter((line) => line.length > 0);

  return lines.length > 0 ? lines.join('\n') : fallback;
}

export function textWithLineBreaks(
  root: ParentNode,
  selector: string | string[],
  fallback = '',
): string {
  const element = firstElement(root, Array.isArray(selector) ? selector : [selector]);
  if (!element) return fallback;
  return textWithLineBreaksFromElement(element, fallback);
}

export function attrOf(
  root: ParentNode,
  selector: string,
  attribute: string,
): string {
  return root.querySelector(selector)?.getAttribute(attribute)?.trim() ?? '';
}

export function absoluteUrl(rawUrl: string, baseUrl: string): string {
  if (!rawUrl) return '';

  try {
    return new URL(rawUrl, baseUrl).href;
  } catch {
    return rawUrl;
  }
}

export function parseNumber(raw: string): number | null {
  const normalized = raw.replace(/[^0-9+\-.]/g, '');
  if (!normalized) return null;

  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}
