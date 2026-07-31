import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { extractCurrentPage } from '../lib/extractors/site-adapter';

const questionFixturePath = resolve(process.cwd(), 'tests/fixtures/zhihu-question.html');
const answerFixturePath = resolve(process.cwd(), 'tests/fixtures/zhihu-answer.html');
const emptyQuestionFixturePath = resolve(process.cwd(), 'tests/fixtures/zhihu-question-empty.html');
const answerWithMediaFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-with-media.html',
);
const articleFixturePath = resolve(process.cwd(), 'tests/fixtures/zhihu-article.html');
const articleEmptyFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-article-empty.html',
);

describe('site adapter', () => {
  test('extracts and de-duplicates answers from a rendered question page', () => {
    document.documentElement.innerHTML = readFileSync(questionFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789',
    );

    expect(result.pageType).toBe('question');
    expect(result.records).toHaveLength(2);
    expect(result.records[0]).toMatchObject({
      questionId: '123456789',
      questionTitle: '如何理解一个示例问题？',
      questionDescription: '民政部网站的数据\n对比：\n2024年610.6万对\n2023年768.21万对',
      questionMedia: [{ type: 'image', url: 'https://pic1.zhimg.com/original.jpg' }],
      answerId: '987654321',
      answerUrl: 'https://www.zhihu.com/question/123456789/answer/987654321',
      authorName: '示例作者',
      answerText: '第一段回答，包含中文、逗号和换行。 第二段回答。',
    });
  });

  test('extracts a rendered answer detail page', () => {
    document.documentElement.innerHTML = readFileSync(answerFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );

    expect(result.pageType).toBe('answer-detail');
    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.answerText).toBe('这是一条详情页回答。');
    // 该 fixture 只渲染了折叠摘要（未点击“显示全部”），应该拿到节选文本，
    // 不包括按钮文案，且没有图片。
    expect(result.records[0]?.questionDescription).toBe(
      '这是一段被折叠的问题描述节选，末尾会被知乎截断并加上省略号…',
    );
    expect(result.records[0]?.questionMedia).toEqual([]);
  });

  test('prefers the rendered rich content over a hidden SEO copy and collects media URLs', () => {
    document.documentElement.innerHTML = readFileSync(answerWithMediaFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );

    const record = result.records[0];
    // 正文应该来自 .RichContent-inner，而不是排在它前面的隐藏 itemprop 副本，
    // 也不应该包含 noscript 兜底标签的原始文本。
    expect(record?.answerText).toBe('正文第一段。 正文第二段，包含中文、逗号和换行。');
    expect(record?.media).toEqual([
      { type: 'image', url: 'https://pic1.zhimg.com/original.jpg' },
      { type: 'image', url: 'https://pic2.zhimg.com/lazy-original.jpg?source=abc' },
    ]);
  });

  test('reports an unloaded or empty question page', () => {
    document.documentElement.innerHTML = readFileSync(emptyQuestionFixturePath, 'utf8');

    expect(() =>
      extractCurrentPage(document, 'https://www.zhihu.com/question/123456789'),
    ).toThrow('回答尚未加载完成');
  });

  test('extracts a rendered Zhihu column article page', () => {
    document.documentElement.innerHTML = readFileSync(articleFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://zhuanlan.zhihu.com/p/2039994683984766464',
    );

    expect(result.pageType).toBe('article');
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      articleId: '2039994683984766464',
      articleTitle: '如何理解一个示例专栏文章？',
      articleUrl: 'https://zhuanlan.zhihu.com/p/2039994683984766464',
      authorName: '示例作者',
      articleText: '正文第一段，包含中文、逗号和换行。\n正文第二段。',
      media: [{ type: 'image', url: 'https://pic1.zhimg.com/original.jpg' }],
    });
    // 正文应该来自 `.Post-RichTextContainer .RichText`，而不是页面里另一个
    // 用于评论输入框的裸 `.RichText`，也不应该混入相关推荐的文章标题。
    expect(result.records[0]?.articleText).not.toContain('评论输入框');
    expect(result.records[0]?.articleText).not.toContain('相关推荐');
  });

  test('reports an unloaded Zhihu article page', () => {
    document.documentElement.innerHTML = readFileSync(articleEmptyFixturePath, 'utf8');

    expect(() =>
      extractCurrentPage(document, 'https://zhuanlan.zhihu.com/p/2039994683984766464'),
    ).toThrow('文章正文尚未加载完成');
  });

  test('refuses unsupported Zhihu pages instead of exporting all visible text', () => {
    document.documentElement.innerHTML = '<body><main>不应被整页导出的内容</main></body>';

    expect(() =>
      extractCurrentPage(document, 'https://www.zhihu.com/hot'),
    ).toThrow('当前仅支持知乎问题页、回答详情页和专栏文章页');
  });

  test('refuses non-article pages on the zhuanlan.zhihu.com host', () => {
    document.documentElement.innerHTML = '<body><main>专栏首页或编辑器等非文章页面</main></body>';

    expect(() =>
      extractCurrentPage(document, 'https://zhuanlan.zhihu.com/write'),
    ).toThrow('当前仅支持知乎问题页、回答详情页和专栏文章页');
  });
});
