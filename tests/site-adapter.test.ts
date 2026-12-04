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
const answerWithMoreAnswersFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-with-more-answers.html',
);
const answerWithCommentsFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-with-comments.html',
);
const collapsedAnswerFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-collapsed.html',
);
const modernCommentsFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-modern-comments.html',
);
const articleFixturePath = resolve(process.cwd(), 'tests/fixtures/zhihu-article.html');
const articleWithCommentsFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-article-with-comments.html',
);
const articleEmptyFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-article-empty.html',
);

describe('site adapter', () => {
  test.each([
    'https://www.zhihu.com/question/123456789',
    'https://www.zhihu.com/question/123456789/?utm_source=example',
  ])('refuses a question feed even when answer cards are rendered: %s', (url) => {
    document.documentElement.innerHTML = readFileSync(questionFixturePath, 'utf8');

    expect(() => extractCurrentPage(document, url)).toThrow(
      '请打开具体回答详情页（/question/问题ID/answer/回答ID）后重试',
    );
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
    // 赞同数/评论数来自 schema.org 结构化数据（meta itemProp），是精确整数。
    expect(result.records[0]?.voteupCount).toBe(11180);
    expect(result.records[0]?.commentCount).toBe(819);
    // 该 fixture 没有展开评论区，comments 应该是空数组而不是报错。
    expect(result.records[0]?.comments).toEqual([]);
  });

  test('reports an answer whose body has not loaded', () => {
    document.documentElement.innerHTML = readFileSync(answerFixturePath, 'utf8');
    document.querySelector('.RichContent-inner')?.remove();

    expect(() => extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    )).toThrow('回答正文尚未加载完成');
  });

  test('extracts every rendered answer on an answer-detail page, including ones loaded below "更多回答"', () => {
    document.documentElement.innerHTML = readFileSync(answerWithMoreAnswersFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );

    expect(result.pageType).toBe('answer-detail');
    // 之前的 bug：这里只会返回置顶的目标回答一条记录，“更多回答”里已经
    // 加载出来的回答会被丢弃。现在应该三条都导出。
    expect(result.records).toHaveLength(3);
    expect(result.records.map((record) => record.answerId)).toEqual([
      '987654321',
      '987654322',
      '987654323',
    ]);
    expect(result.records[0]).toMatchObject({
      authorName: '示例作者',
      answerText: '这是置顶的目标回答。',
      voteupCount: 11180,
      commentCount: 819,
    });
    expect(result.records[1]).toMatchObject({
      authorName: '更多回答作者一',
      answerText: '这是“更多回答”里滚动加载出来的第一条。',
      voteupCount: 42,
      commentCount: 3,
    });
    // 没有提供 meta 计数字段时应该是 null，而不是 0 或缺失。
    expect(result.records[2]).toMatchObject({
      authorName: '更多回答作者二',
      answerText: '这是“更多回答”里滚动加载出来的第二条。',
      voteupCount: null,
      commentCount: null,
    });
  });

  test('uses validated data-zop IDs for collapsed answers without detail links and de-duplicates cards', () => {
    document.documentElement.innerHTML = readFileSync(collapsedAnswerFixturePath, 'utf8');
    const cards = document.querySelectorAll('.ContentItem.AnswerItem');
    cards[1]?.parentElement?.append(cards[1].cloneNode(true));

    const result = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );

    expect(result.records).toHaveLength(3);
    expect(result.summary?.recordCount).toBe(3);
    expect(result.records.map((record) => record.answerId)).toEqual([
      '987654321',
      '987654322',
      '987654323',
    ]);
    expect(result.records[1]).toMatchObject({
      answerUrl: 'https://www.zhihu.com/question/123456789/answer/987654322',
      authorName: '示例作者',
      answerText: '第二条回答的折叠内容。',
    });
    expect(result.records[2]).toMatchObject({
      answerUrl: 'https://www.zhihu.com/question/123456789/answer/987654323',
      authorName: '',
      answerText: '第三条回答，包含中文、逗号和换行。',
    });
  });

  test('rejects malformed data-zop IDs while retaining the answer-link fallback', () => {
    document.documentElement.innerHTML = readFileSync(collapsedAnswerFixturePath, 'utf8');
    const cards = document.querySelectorAll<HTMLElement>('.ContentItem.AnswerItem');
    cards[1]?.setAttribute('data-zop', '{"type":"article","itemId":"987654322"}');
    cards[2]?.setAttribute('data-zop', '{"type":"answer","itemId":"../unsafe"}');

    const withoutFallback = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );
    expect(withoutFallback.records.map((record) => record.answerId)).toEqual(['987654321']);

    cards[1]?.setAttribute('data-zop', 'not valid JSON');
    cards[1]?.insertAdjacentHTML(
      'afterbegin',
      '<a href="/question/123456789/answer/987654322">详情链接</a>',
    );
    const withFallback = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );
    expect(withFallback.records.map((record) => record.answerId)).toEqual([
      '987654321',
      '987654322',
    ]);
  });

  test('extracts top-level comments after the user expands the comment panel, excluding nested replies', () => {
    document.documentElement.innerHTML = readFileSync(answerWithCommentsFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );

    const record = result.records[0];
    expect(record?.voteupCount).toBe(200);
    expect(record?.commentCount).toBe(2);
    expect(record?.comments).toEqual([
      { author: '评论作者一', text: '这是第一条评论，包含中文、逗号和换行。', likeCount: 123 },
      { author: '评论作者二', text: '这是第二条评论，没有楼中楼回复。', likeCount: 7 },
    ]);
  });

  test('extracts de-duplicated comments from the current data-id list without nested replies', () => {
    document.documentElement.innerHTML = readFileSync(modernCommentsFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://www.zhihu.com/question/123456789/answer/987654321',
    );

    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.commentCount).toBe(20);
    expect(result.records[0]?.comments).toEqual([
      { author: '评论作者一', text: '第一条评论，含中文、逗号和换行。', likeCount: 49 },
      { author: '', text: '第二条评论，无作者或点赞数。', likeCount: null },
    ]);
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

  test('refuses an empty question feed with the same specific prompt', () => {
    document.documentElement.innerHTML = readFileSync(emptyQuestionFixturePath, 'utf8');

    expect(() =>
      extractCurrentPage(document, 'https://www.zhihu.com/question/123456789'),
    ).toThrow('请打开具体回答详情页');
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
      commentCount: null,
      comments: [],
    });
    // 正文应该来自 `.Post-RichTextContainer .RichText`，而不是页面里另一个
    // 用于评论输入框的裸 `.RichText`，也不应该混入相关推荐的文章标题。
    expect(result.records[0]?.articleText).not.toContain('评论输入框');
    expect(result.records[0]?.articleText).not.toContain('相关推荐');
  });

  test('extracts only loaded first-level article comments and de-duplicates their IDs', () => {
    document.documentElement.innerHTML = readFileSync(articleWithCommentsFixturePath, 'utf8');

    const result = extractCurrentPage(
      document,
      'https://zhuanlan.zhihu.com/p/2039994683984766464',
    );

    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({
      articleText: '正文第一段。\n正文第二段。',
      commentCount: 4,
      comments: [
        { author: '文章评论作者一', text: '第一条评论，包含中文、逗号和换行。', likeCount: 12 },
        { author: '', text: '第二条评论，缺少作者和点赞数。', likeCount: null },
      ],
    });
    expect(result.records[0]?.articleText).not.toContain('评论输入框');
  });

  test('rejects multiple loaded article comment containers instead of mixing them', () => {
    document.documentElement.innerHTML = readFileSync(articleWithCommentsFixturePath, 'utf8');
    const main = document.querySelector('main');
    const commentsContainer = main?.querySelector('.Comments-container');
    if (!main || !commentsContainer) throw new Error('测试夹具缺少文章评论区。');
    main.append(commentsContainer.cloneNode(true));

    expect(() =>
      extractCurrentPage(document, 'https://zhuanlan.zhihu.com/p/2039994683984766464'),
    ).toThrow('找到多个已加载的文章评论区');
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
    ).toThrow('当前仅支持知乎回答详情页和专栏文章页');
  });

  test('refuses non-article pages on the zhuanlan.zhihu.com host', () => {
    document.documentElement.innerHTML = '<body><main>专栏首页或编辑器等非文章页面</main></body>';

    expect(() =>
      extractCurrentPage(document, 'https://zhuanlan.zhihu.com/write'),
    ).toThrow('当前仅支持知乎回答详情页和专栏文章页');
  });
});
