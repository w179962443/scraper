import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { extractCurrentPage } from '../lib/extractors/site-adapter';
import { openRenderedComments } from '../lib/zhihu-comment-preparation';

const answerUrl = 'https://www.zhihu.com/question/123456789/answer/987654321';
const articleUrl = 'https://zhuanlan.zhihu.com/p/2039994683984766464';
const collapsedFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-collapsed.html',
);
const modernCommentsFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-modern-comments.html',
);
const legacyCommentsFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-answer-with-comments.html',
);
const articleCommentsFixturePath = resolve(
  process.cwd(),
  'tests/fixtures/zhihu-article-with-comments.html',
);

describe('opening rendered comments after the context-menu action', () => {
  test('opens only the current answers\' comment panels and waits for rows', async () => {
    document.documentElement.innerHTML = readFileSync(collapsedFixturePath, 'utf8');
    const clicked: string[] = [];

    for (const card of document.querySelectorAll<HTMLElement>('.ContentItem.AnswerItem')) {
      for (const button of card.querySelectorAll<HTMLButtonElement>('button')) {
        button.addEventListener('click', () => {
          clicked.push(button.textContent?.trim() ?? '');
          if (!button.textContent?.includes('条评论')) return;
          queueMicrotask(() => {
            const panel = document.createElement('div');
            panel.className = 'Comments-container';
            const row = document.createElement('div');
            row.dataset.id = `comment-${clicked.length}`;
            const block = document.createElement('div');
            const author = document.createElement('a');
            author.href = `https://www.zhihu.com/people/author-${clicked.length}`;
            author.textContent = `评论作者${clicked.length}`;
            const content = document.createElement('div');
            content.className = 'CommentContent';
            content.textContent = `第${clicked.length}条评论，含中文、逗号。`;
            block.append(author, content);
            row.append(block);
            panel.append(row);
            card.append(panel);
          });
        });
      }
    }

    const preparedComments = await openRenderedComments(document, answerUrl);

    expect(clicked).toEqual(['23 条评论', '9 条评论']);
    expect(document.querySelectorAll('.Comments-container [data-id]')).toHaveLength(2);
    expect(document.querySelectorAll('.RichContent-inner--collapsed')).toHaveLength(2);
    const dataset = extractCurrentPage(document, answerUrl, preparedComments);
    expect(dataset.records.map((record) => record.answerId)).toEqual([
      '987654321', '987654322', '987654323',
    ]);
    expect(dataset.records.map((record) => record.comments)).toEqual([
      [{ author: '评论作者1', text: '第1条评论，含中文、逗号。', likeCount: null }],
      [{ author: '评论作者2', text: '第2条评论，含中文、逗号。', likeCount: null }],
      [],
    ]);
  });

  test('uses comments already opened on the page without clicking again', async () => {
    document.documentElement.innerHTML = readFileSync(modernCommentsFixturePath, 'utf8');
    const click = vi.fn();
    document.querySelector('button')?.addEventListener('click', click);

    await openRenderedComments(document, answerUrl);

    expect(click).not.toHaveBeenCalled();
  });

  test('recognizes an already loaded legacy comment panel', async () => {
    document.documentElement.innerHTML = readFileSync(legacyCommentsFixturePath, 'utf8');
    const prepared = await openRenderedComments(document, answerUrl);
    expect(document.querySelectorAll('.CommentItemV2-root')).toHaveLength(2);
    expect(Array.from(prepared.values())[0]).toHaveLength(2);
  });

  test('waits for legacy comment content instead of accepting an empty loading shell', async () => {
    document.documentElement.innerHTML = readFileSync(legacyCommentsFixturePath, 'utf8');
    const card = document.querySelector<HTMLElement>('.ContentItem.AnswerItem')!;
    const panel = card.querySelector<HTMLElement>('.Comments-container')!;
    const loadedMarkup = panel.innerHTML;
    panel.innerHTML = '<div class="CommentItemV2-root"></div>';

    const pending = openRenderedComments(document, answerUrl);
    queueMicrotask(() => { panel.innerHTML = loadedMarkup; });

    const prepared = await pending;
    expect(prepared.get(card)).toHaveLength(2);
    expect(extractCurrentPage(document, answerUrl, prepared).records[0]?.comments).toHaveLength(2);
  });

  test('reports an incomplete answer without comment metadata or an entry', async () => {
    document.documentElement.innerHTML = `
      <div class="ContentItem AnswerItem"><div class="RichContent-inner">正文。</div></div>`;

    await expect(openRenderedComments(document, answerUrl)).rejects.toThrow(
      '未找到回答的评论入口',
    );
  });

  test('reports a missing comment entry instead of exporting an empty list', async () => {
    document.documentElement.innerHTML = `
      <div class="ContentItem AnswerItem">
        <meta itemprop="commentCount" content="3">
        <div class="RichContent-inner">正文。</div>
      </div>`;

    await expect(openRenderedComments(document, answerUrl)).rejects.toThrow(
      '未找到回答的评论入口',
    );
  });

  test('does not click a hidden comment entry', async () => {
    document.documentElement.innerHTML = `
      <div class="ContentItem AnswerItem">
        <meta itemprop="commentCount" content="3">
        <button hidden>3 条评论</button>
      </div>`;
    const click = vi.fn();
    document.querySelector('button')?.addEventListener('click', click);

    await expect(openRenderedComments(document, answerUrl)).rejects.toThrow(
      '未找到回答的评论入口',
    );
    expect(click).not.toHaveBeenCalled();
  });

  test('reports a comment panel that never finishes loading', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.innerHTML = `
        <div class="ContentItem AnswerItem">
          <meta itemprop="commentCount" content="3">
          <button>3 条评论</button>
        </div>`;
      const pending = openRenderedComments(document, answerUrl);
      const result = expect(pending).rejects.toThrow('评论尚未加载完成');
      await vi.advanceTimersByTimeAsync(8_000);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  test('does not accept an inline empty state when the answer reports existing comments', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.innerHTML = `
        <div class="ContentItem AnswerItem">
          <meta itemprop="commentCount" content="274">
          <button>收起评论</button>
          <div class="Comments-container"><div>暂无评论</div></div>
        </div>`;
      const pending = openRenderedComments(document, answerUrl);
      const rejected = expect(pending).rejects.toThrow('评论尚未加载完成');
      await vi.advanceTimersByTimeAsync(8_000);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });

  test('accepts a rendered empty answer when its count is explicitly zero', async () => {
    document.documentElement.innerHTML = `
      <div class="ContentItem AnswerItem">
        <meta itemprop="commentCount" content="0">
        <div class="Comments-container"><div>暂无评论</div></div>
      </div>`;
    expect(Array.from((await openRenderedComments(document, answerUrl)).values())).toEqual([[]]);
  });

  test('does not operate on unsupported question feeds', async () => {
    document.documentElement.innerHTML = readFileSync(collapsedFixturePath, 'utf8');
    const click = vi.fn();
    document.querySelector('button')?.addEventListener('click', click);

    await openRenderedComments(document, 'https://www.zhihu.com/question/123456789');
    expect(click).not.toHaveBeenCalled();
  });

  test('uses an article comment list that is already open without reading the input box', async () => {
    document.documentElement.innerHTML = readFileSync(articleCommentsFixturePath, 'utf8');
    await openRenderedComments(document, articleUrl);
    expect(document.querySelectorAll('main .Comments-container [data-id]')).toHaveLength(4);
  });

  test('opens a visible article comment entry and waits for the first row', async () => {
    document.documentElement.innerHTML = `
      <main><article class="Post-Main">
        <div class="Post-RichTextContainer"><div class="Post-RichText">正文。</div></div>
        <meta itemprop="commentCount" content="3">
        <button>3 条评论</button>
      </article><section class="Comments-container">
        <div contenteditable="true">评论输入框</div>
      </section></main>`;
    const button = document.querySelector<HTMLButtonElement>('article button');
    const click = vi.fn(() => queueMicrotask(() => {
      const row = document.createElement('div');
      row.dataset.id = 'article-comment-1';
      const body = document.createElement('div');
      body.className = 'CommentContent';
      body.textContent = '已加载的评论。';
      row.append(body);
      document.querySelector('main .Comments-container')?.append(row);
    }));
    button?.addEventListener('click', click);

    await openRenderedComments(document, articleUrl);

    expect(click).toHaveBeenCalledTimes(1);
    expect(document.querySelector('main .Comments-container [data-id] .CommentContent')?.textContent)
      .toBe('已加载的评论。');
  });

  test('opens an article comment button with a semantic label', async () => {
    document.documentElement.innerHTML = `
      <main><article class="Post-Main"><button aria-label="评论"></button></article>
      <section class="Comments-container"></section></main>`;
    const button = document.querySelector<HTMLButtonElement>('article button');
    const click = vi.fn(() => queueMicrotask(() => {
      const row = document.createElement('div');
      row.dataset.id = 'article-comment-1';
      row.innerHTML = '<div class="CommentContent">一条评论。</div>';
      document.querySelector('main .Comments-container')?.append(row);
    }));
    button?.addEventListener('click', click);

    await openRenderedComments(document, articleUrl);
    expect(click).toHaveBeenCalledTimes(1);
  });

  test('accepts an article with an explicit zero comment count', async () => {
    document.documentElement.innerHTML = `
      <main><article class="Post-Main"><meta itemprop="commentCount" content="0"></article></main>`;
    const prepared = await openRenderedComments(document, articleUrl);
    expect(Array.from(prepared.values())).toEqual([[]]);
  });

  test('accepts an article with a rendered empty-comment state', async () => {
    document.documentElement.innerHTML = `
      <main><article class="Post-Main"></article>
      <section class="Comments-container">还没有评论，发表第一个评论吧</section></main>`;
    const prepared = await openRenderedComments(document, articleUrl);
    expect(Array.from(prepared.values())).toEqual([[]]);
  });

  test('waits for article comments past an empty state when its count is positive', async () => {
    document.documentElement.innerHTML = `
      <main><article class="Post-Main"><meta itemprop="commentCount" content="9"></article>
      <section data-za-detail-view-path-module="CommentList">
        <div class="Comments-container"><div>还没有评论</div></div>
      </section></main>`;
    const pending = openRenderedComments(document, articleUrl);
    queueMicrotask(() => {
      document.querySelector('.Comments-container')!.innerHTML =
        '<div data-id="article-comment"><div class="CommentContent">已加载评论。</div></div>';
    });
    const prepared = await pending;
    expect(Array.from(prepared.values())[0]).toHaveLength(1);
  });

  test('reports an article with comments but no recognizable entry', async () => {
    document.documentElement.innerHTML = `
      <main><article class="Post-Main"><meta itemprop="commentCount" content="3"></article>
      <section class="Comments-container"><div contenteditable="true">草稿</div></section></main>`;
    await expect(openRenderedComments(document, articleUrl)).rejects.toThrow(
      '未找到文章的评论入口',
    );
  });

  test('does not guess which unnamed article toolbar button opens comments', async () => {
    document.documentElement.innerHTML = `
      <main><article class="Post-Main"><meta itemprop="commentCount" content="3">
        <button aria-label="收藏"></button><button></button><button></button>
      </article></main>`;
    const clicks = vi.fn();
    for (const button of document.querySelectorAll('article button')) {
      button.addEventListener('click', clicks);
    }

    await expect(openRenderedComments(document, articleUrl)).rejects.toThrow(
      '未找到文章的评论入口',
    );
    expect(clicks).not.toHaveBeenCalled();
  });
});
