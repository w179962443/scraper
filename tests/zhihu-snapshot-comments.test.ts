import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { extractCurrentPage } from '../lib/extractors/site-adapter';
import { extractCommentsFromContainer } from '../lib/extractors/zhihu-comments';
import { openRenderedComments } from '../lib/zhihu-comment-preparation';

const answerUrl = 'https://www.zhihu.com/question/123456789/answer/987654321';
const articleUrl = 'https://zhuanlan.zhihu.com/p/2039994683984766464';
const fixture = (name: string) => readFileSync(resolve(process.cwd(), 'tests/fixtures', name), 'utf8');
const cards = () => Array.from(document.querySelectorAll<HTMLElement>('.ContentItem.AnswerItem'));

function modalTemplate(): HTMLElement {
  const template = document.implementation.createHTMLDocument();
  template.documentElement.innerHTML = fixture('zhihu-answer-modal-open.html');
  const modal = template.querySelector<HTMLElement>('.Modal-content');
  const wrapper = modal?.parentElement?.parentElement;
  if (!wrapper) throw new Error('夹具缺少弹窗。');
  return document.importNode(wrapper, true);
}

function attachModalOpening(card: HTMLElement, label: string): void {
  const button = card.querySelector<HTMLButtonElement>('button');
  if (!button) throw new Error('夹具缺少评论按钮。');
  button.addEventListener('click', () => queueMicrotask(() => {
    const wrapper = modalTemplate();
    if (label) {
      const content = wrapper.querySelector('.CommentContent');
      if (content) content.textContent = label;
    }
    button.textContent = '收起评论';
    wrapper.querySelector('button[aria-label="关闭"]')?.addEventListener('click', () => {
      wrapper.remove();
      button.textContent = '70 条评论';
    });
    document.body.append(wrapper);
  }));
}

describe('comment layouts from the sanitized 知乎页面2 snapshots', () => {
  test('binds an already open modal to its answer without using mismatched totals', () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-open.html');
    const dataset = extractCurrentPage(document, answerUrl);
    expect(dataset.records.map((record) => record.commentCount)).toEqual([70, 139, 175]);
    expect(dataset.records.map((record) => (record.comments as unknown[]).length)).toEqual([10, 10, 10]);
    expect(dataset.records[0]?.comments).toEqual(expect.arrayContaining([
      expect.objectContaining({ author: '示例评论作者', text: '第1条一级评论，包含中文、逗号和特殊字符「&」。', likeCount: 31 }),
    ]));
    expect(JSON.stringify(dataset.records.map((record) => record.comments))).not.toContain('楼中楼回复');
  });

  test('captures a newly opened modal before closing it and retains inline comments', async () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-before.html');
    attachModalOpening(cards()[0]!, '弹窗所属回答的评论。');
    const prepared = await openRenderedComments(document, answerUrl);
    expect(document.querySelector('.Modal-content')).toBeNull();
    const dataset = extractCurrentPage(document, answerUrl, prepared);
    expect(dataset.records.map((record) => (record.comments as unknown[]).length)).toEqual([10, 10, 10]);
    expect(dataset.records[0]?.comments).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '弹窗所属回答的评论。' }),
    ]));
    expect(JSON.stringify(dataset.records[1]?.comments)).not.toContain('弹窗所属回答');
  });

  test('waits past the transient empty states of the other two answers after capturing the first modal', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.innerHTML = fixture('zhihu-answer-modal-before.html');
      attachModalOpening(cards()[0]!, '第一个回答的评论。');
      for (const card of cards().slice(1)) {
        const panel = card.querySelector<HTMLElement>('.Comments-container')!;
        const markup = panel.innerHTML;
        panel.remove();
        const button = card.querySelector<HTMLButtonElement>('button')!;
        button.textContent = `${card.querySelector('meta[itemprop="commentCount"]')!.getAttribute('content')} 条评论`;
        button.addEventListener('click', () => {
          panel.innerHTML = '<div>还没有评论，发表第一个评论吧</div>';
          card.append(panel);
          button.textContent = '收起评论';
          setTimeout(() => { panel.innerHTML = markup; }, 50);
        });
      }
      const initialCards = cards();
      const pending = openRenderedComments(document, answerUrl);
      await vi.advanceTimersByTimeAsync(100);
      const prepared = await pending;
      expect(cards()).toEqual(initialCards);
      expect(extractCurrentPage(document, answerUrl, prepared).records.map(
        (record) => (record.comments as unknown[]).length,
      )).toEqual([10, 10, 10]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps separate snapshots when two answers open successive modals', async () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-before.html');
    const [first, second] = cards();
    second?.querySelector('.Comments-container')?.remove();
    const secondButton = second?.querySelector('button');
    if (secondButton) secondButton.textContent = '139 条评论';
    attachModalOpening(first!, '回答甲的弹窗评论。');
    attachModalOpening(second!, '回答乙的弹窗评论。');
    const prepared = await openRenderedComments(document, answerUrl);
    const records = extractCurrentPage(document, answerUrl, prepared).records;
    expect(JSON.stringify(records[0]?.comments)).toContain('回答甲');
    expect(JSON.stringify(records[0]?.comments)).not.toContain('回答乙');
    expect(JSON.stringify(records[1]?.comments)).toContain('回答乙');
    expect(JSON.stringify(records[1]?.comments)).not.toContain('回答甲');
    expect(document.querySelector('.Modal-content')).toBeNull();
  });

  test('reads a user-opened modal without closing it when other panels are ready', async () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-open.html');
    const clicks = vi.fn();
    for (const button of document.querySelectorAll('button')) button.addEventListener('click', clicks);
    const prepared = await openRenderedComments(document, answerUrl);
    expect(clicks).not.toHaveBeenCalled();
    expect(document.querySelector('.Modal-content')).not.toBeNull();
    expect((extractCurrentPage(document, answerUrl, prepared).records[0]?.comments as unknown[])).toHaveLength(10);
  });

  test('captures a user-opened modal before closing it to open another answer', async () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-open.html');
    const initial = document.querySelector<HTMLElement>('.Modal-content')!;
    const initialWrapper = initial.parentElement!.parentElement!;
    initialWrapper.querySelector('button[aria-label="关闭"]')?.addEventListener('click', () => initialWrapper.remove());
    const second = cards()[1]!;
    second.querySelector('.Comments-container')?.remove();
    second.querySelector('button')!.textContent = '139 条评论';
    attachModalOpening(second, '另一个回答的评论。');
    const prepared = await openRenderedComments(document, answerUrl);
    const records = extractCurrentPage(document, answerUrl, prepared).records;
    expect(records[0]?.comments as unknown[]).toHaveLength(10);
    expect(JSON.stringify(records[0]?.comments)).not.toContain('另一个回答');
    expect(JSON.stringify(records[1]?.comments)).toContain('另一个回答');
    expect(document.querySelector('.Modal-content')).toBeNull();
  });

  test('rejects ambiguous ownership instead of assigning one modal to several answers', async () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-open.html');
    cards()[1]?.querySelector('.Comments-container')?.remove();
    expect(() => extractCurrentPage(document, answerUrl)).toThrow('无法确认评论弹窗属于哪条回答');
    await expect(openRenderedComments(document, answerUrl)).rejects.toThrow('请先关闭弹窗');
  });

  test('reports a removed answer instead of losing its captured comments', async () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-open.html');
    const prepared = await openRenderedComments(document, answerUrl);
    cards()[0]?.remove();
    expect(() => extractCurrentPage(document, answerUrl, prepared)).toThrow('页面在读取评论后发生变化');
  });

  test('de-duplicates modal rows and skips a missing parent body instead of exporting its reply', () => {
    document.documentElement.innerHTML = fixture('zhihu-answer-modal-open.html');
    const panel = document.querySelector<HTMLElement>('.Modal-content')!;
    const firstRow = panel.querySelector<HTMLElement>('[data-id]')!;
    firstRow.parentElement?.append(firstRow.cloneNode(true));
    expect(extractCommentsFromContainer(panel)).toHaveLength(10);
    for (const duplicate of panel.querySelectorAll(`[data-id="${firstRow.dataset.id}"]`)) {
      duplicate.querySelector('.CommentContent')?.remove();
    }
    const comments = extractCommentsFromContainer(panel);
    expect(comments).toHaveLength(9);
    expect(JSON.stringify(comments)).not.toContain('楼中楼回复');
  });

  test('reports a positive-count modal that stays empty instead of treating it as zero comments', async () => {
    vi.useFakeTimers();
    try {
      document.documentElement.innerHTML = fixture('zhihu-answer-modal-before.html');
      const first = cards()[0]!;
      const button = first.querySelector<HTMLButtonElement>('button')!;
      button.addEventListener('click', () => {
        const wrapper = modalTemplate();
        const panel = wrapper.querySelector('.Modal-content')!;
        panel.innerHTML = '<div>71 条评论</div><div>暂无评论</div><div contenteditable="true">不应导出的草稿</div>';
        wrapper.querySelector('button[aria-label="关闭"]')?.addEventListener('click', () => wrapper.remove());
        document.body.append(wrapper);
      });
      const pending = openRenderedComments(document, answerUrl);
      const rejected = expect(pending).rejects.toThrow('评论尚未加载完成');
      await vi.advanceTimersByTimeAsync(8_000);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });

  test.each(['zhihu-article-auto-comments.html', 'zhihu-article-expanded-replies.html'])(
    'reads the automatically loaded article list without clicking: %s', async (name) => {
      document.documentElement.innerHTML = fixture(name);
      const clicks = vi.fn();
      for (const button of document.querySelectorAll('button')) button.addEventListener('click', clicks);
      const prepared = await openRenderedComments(document, articleUrl);
      const record = extractCurrentPage(document, articleUrl, prepared).records[0];
      expect(clicks).not.toHaveBeenCalled();
      expect(record?.commentCount).toBe(9);
      expect(record?.articleText).toBe('正文第一段，包含中文。\n正文第二段。');
      expect(record?.comments as unknown[]).toHaveLength(2);
      expect(JSON.stringify(record?.comments)).not.toContain('楼中楼回复');
    },
  );

  test('uses the article Post-content boundary to exclude unrelated lists in the same main', () => {
    document.documentElement.innerHTML = fixture('zhihu-article-auto-comments.html');
    const unrelated = document.createElement('div');
    unrelated.className = 'Comments-container';
    unrelated.innerHTML = '<div data-id="other"><div class="CommentContent">无关评论</div></div>';
    document.querySelector('main')?.prepend(unrelated);
    const record = extractCurrentPage(document, articleUrl).records[0];
    expect(record?.comments as unknown[]).toHaveLength(2);
    expect(JSON.stringify(record?.comments)).not.toContain('无关评论');
  });

  test('waits for an article CommentList that is already loading without clicking the toolbar', async () => {
    document.documentElement.innerHTML = fixture('zhihu-article-auto-comments.html');
    const panel = document.querySelector<HTMLElement>('.Comments-container')!;
    const rows = Array.from(panel.querySelectorAll<HTMLElement>('[data-id]')).filter((row) =>
      !row.parentElement?.closest('[data-id]'),
    );
    const list = rows[0]!.parentElement!;
    for (const row of rows) row.remove();
    panel.parentElement?.setAttribute('data-za-detail-view-path-module', 'CommentList');
    const clicks = vi.fn();
    document.querySelector('article button')?.addEventListener('click', clicks);
    const pending = openRenderedComments(document, articleUrl);
    queueMicrotask(() => rows.forEach((row) => list.append(row)));
    const prepared = await pending;
    expect(clicks).not.toHaveBeenCalled();
    expect(extractCurrentPage(document, articleUrl, prepared).records[0]?.comments as unknown[]).toHaveLength(2);
  });
});
