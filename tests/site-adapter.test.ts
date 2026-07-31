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

  test('refuses unsupported Zhihu pages instead of exporting all visible text', () => {
    document.documentElement.innerHTML = '<body><main>不应被整页导出的内容</main></body>';

    expect(() =>
      extractCurrentPage(document, 'https://www.zhihu.com/hot'),
    ).toThrow('当前仅支持知乎问题页和回答详情页');
  });
});
