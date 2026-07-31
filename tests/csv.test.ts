import { describe, expect, test } from 'vitest';
import { recordsToCsv } from '../lib/exporters/csv';

describe('CSV exporter', () => {
  test('escapes commas, quotes and new lines', () => {
    const csv = recordsToCsv([
      {
        title: 'A, B',
        note: '他说“你好”\n第二行',
        count: 2,
      },
    ]);

    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"A, B"');
    expect(csv).toContain('"他说“你好”\n第二行"');
  });
});
