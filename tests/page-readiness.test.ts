import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { isPageReadyForExtraction } from '../lib/extractors/site-adapter';

const answer = new URL('https://www.zhihu.com/question/123456789/answer/987654321');
function fixture(name: string) {
  document.documentElement.innerHTML = readFileSync(resolve(process.cwd(), `tests/fixtures/${name}`), 'utf8');
  vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete');
}
afterEach(() => vi.restoreAllMocks());
describe('batch DOM readiness uses existing page fixtures', () => {
  test('answer body including Chinese and visually collapsed full text is ready', () => {
    fixture('zhihu-answer-collapsed.html');
    expect(isPageReadyForExtraction(document, answer)).toBe(true);
  });
  test('article body is ready before the existing comment operation', () => {
    fixture('zhihu-article-with-comments.html');
    expect(isPageReadyForExtraction(document, new URL('https://zhuanlan.zhihu.com/p/123'))).toBe(true);
  });
  test('a missing or empty answer shell and loading document are not ready', () => {
    fixture('zhihu-answer.html');
    document.querySelector('.RichContent-inner')!.textContent = '';
    expect(isPageReadyForExtraction(document, answer)).toBe(false);
    fixture('zhihu-answer.html');
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    expect(isPageReadyForExtraction(document, answer)).toBe(false);
  });
  test('bare questions are never batch extraction-ready even with answers in DOM', () => {
    fixture('zhihu-question.html');
    expect(isPageReadyForExtraction(document, new URL('https://www.zhihu.com/question/123456789'))).toBe(false);
  });
  test('more answers do not substitute for a missing target answer', () => {
    fixture('zhihu-answer-with-more-answers.html');
    expect(isPageReadyForExtraction(document, new URL('https://www.zhihu.com/question/123456789/answer/999999'))).toBe(false);
  });
});
