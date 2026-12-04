export type ZhihuPageType = 'answer-detail' | 'article' | 'unsupported-question' | 'unsupported';

export function isTargetZhihuUrl(url: URL): boolean {
  return url.protocol === 'https:' && !url.username && !url.password &&
    (url.hostname === 'www.zhihu.com' || url.hostname === 'zhuanlan.zhihu.com');
}

/** URL 分类供后台和 DOM 适配器共用；只接受两个精确的 HTTPS 主机。 */
export function zhihuPageType(url: URL): ZhihuPageType {
  if (!isTargetZhihuUrl(url)) return 'unsupported';
  if (url.hostname === 'www.zhihu.com') {
    if (/^\/question\/\d+\/answer\/\d+\/?$/.test(url.pathname)) return 'answer-detail';
    if (/^\/question\/\d+\/?$/.test(url.pathname)) return 'unsupported-question';
  }
  if (url.hostname === 'zhuanlan.zhihu.com' && /^\/p\/\d+\/?$/.test(url.pathname)) return 'article';
  return 'unsupported';
}

/** 批量队列和清单只保留公开页面地址，不保留查询参数或片段。 */
export function publicZhihuPageUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return zhihuPageType(url) === 'unsupported' ? null : `${url.origin}${url.pathname.replace(/\/$/, '')}`;
  } catch { return null; }
}
