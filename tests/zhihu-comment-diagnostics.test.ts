import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { collectAnswerCommentStates, extractCurrentPage } from '../lib/extractors/site-adapter';
import { extractCommentsFromContainer } from '../lib/extractors/zhihu-comments';

const url = 'https://www.zhihu.com/question/123456789/answer/987654321';
const fixture = () => readFileSync(resolve(process.cwd(), 'tests/fixtures/zhihu-answer-modal-before.html'), 'utf8');

test('distinguishes uncaptured answers from captured empty comments and excludes page strings', () => {
  document.documentElement.innerHTML = fixture();
  const cards = Array.from(document.querySelectorAll<HTMLElement>('.ContentItem.AnswerItem'));
  const initial = collectAnswerCommentStates(document);
  const second = cards[1]!;
  const third = cards[2]!;
  const secondComments = extractCommentsFromContainer(second.querySelector('.Comments-container')!);
  const prepared = new Map([[second, secondComments], [third, []]]);
  const result = extractCurrentPage(document, url, prepared, initial);
  const diagnostics = result.summary?.commentDiagnostics as {
    contentVersion: string;
    answers: { answerId: string; before: { containerCount: number; readableCommentCount: number }; preparedCommentCount: number | null; exportedCommentCount: number }[];
  };
  expect(diagnostics.contentVersion).toMatch(/^\d+\.\d+\.\d+$/);
  expect(diagnostics.answers.map((answer) => answer.preparedCommentCount)).toEqual([null, 10, 0]);
  expect(diagnostics.answers.map((answer) => answer.exportedCommentCount)).toEqual([0, 10, 0]);
  expect(diagnostics.answers.map((answer) => answer.before.containerCount)).toEqual([0, 1, 1]);
  expect(diagnostics.answers.map((answer) => answer.before.readableCommentCount)).toEqual([0, 10, 10]);
  const serialized = JSON.stringify(diagnostics);
  expect(serialized).not.toContain('示例评论作者');
  expect(serialized).not.toContain('一级评论');
  expect(serialized).not.toContain('people/');
});

test('keeps the counts observed before reading instead of using the later DOM for both snapshots', () => {
  document.documentElement.innerHTML = fixture();
  const initial = collectAnswerCommentStates(document);
  const second = document.querySelectorAll<HTMLElement>('.ContentItem.AnswerItem')[1]!;
  second.querySelector('.Comments-container')!.remove();
  const result = extractCurrentPage(document, url, new Map(), initial);
  const diagnostics = result.summary?.commentDiagnostics as {
    answers: { before: { containerCount: number }; after: { containerCount: number } }[];
  };
  expect(diagnostics.answers[1]?.before.containerCount).toBe(1);
  expect(diagnostics.answers[1]?.after.containerCount).toBe(0);
});
