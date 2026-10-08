import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { extractCurrentPage } from '../lib/extractors/site-adapter';
import { openRenderedAnswerComments } from '../lib/zhihu-comment-preparation';

const answerUrl = 'https://www.zhihu.com/question/123456789/answer/987654321';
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

describe('opening rendered answer comments after the context-menu action', () => {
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

    await openRenderedAnswerComments(document, answerUrl);

    expect(clicked).toEqual(['23 条评论', '9 条评论']);
    expect(document.querySelectorAll('.Comments-container [data-id]')).toHaveLength(2);
    expect(document.querySelectorAll('.RichContent-inner--collapsed')).toHaveLength(2);
    const dataset = extractCurrentPage(document, answerUrl);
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

    await openRenderedAnswerComments(document, answerUrl);

    expect(click).not.toHaveBeenCalled();
  });

  test('recognizes an already loaded legacy comment panel', async () => {
    document.documentElement.innerHTML = readFileSync(legacyCommentsFixturePath, 'utf8');
    await openRenderedAnswerComments(document, answerUrl);
    expect(document.querySelectorAll('.CommentItemV2-root')).toHaveLength(2);
  });

  test('reports a missing comment entry instead of exporting an empty list', async () => {
    document.documentElement.innerHTML = `
      <div class="ContentItem AnswerItem">
        <meta itemprop="commentCount" content="3">
        <div class="RichContent-inner">正文。</div>
      </div>`;

    await expect(openRenderedAnswerComments(document, answerUrl)).rejects.toThrow(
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

    await expect(openRenderedAnswerComments(document, answerUrl)).rejects.toThrow(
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
      const pending = openRenderedAnswerComments(document, answerUrl);
      const result = expect(pending).rejects.toThrow('评论尚未加载完成');
      await vi.advanceTimersByTimeAsync(8_000);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  test('does not operate on unsupported pages or articles', async () => {
    document.documentElement.innerHTML = readFileSync(collapsedFixturePath, 'utf8');
    const click = vi.fn();
    document.querySelector('button')?.addEventListener('click', click);

    await openRenderedAnswerComments(document, 'https://zhuanlan.zhihu.com/p/123456789');
    expect(click).not.toHaveBeenCalled();
  });
});
