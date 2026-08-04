import { describe, expect, test } from 'vitest';
import { buildFileName } from '../lib/file-name';
import type { ExtractedDataset } from '../lib/types';

const dataset: ExtractedDataset = {
  schemaVersion: 1,
  site: '示例/站点',
  pageType: '列表:当前页',
  sourceUrl: 'https://example.com/products',
  sourceTitle: '示例',
  extractedAt: '2026-07-29T13:45:00.000Z',
  records: [],
};

describe('file name', () => {
  test('uses a safe folder and file name in Beijing time', () => {
    expect(buildFileName(dataset, 'json')).toBe(
      '示例-站点/示例-站点_列表-当前页_20260729-214500.json',
    );
  });
});
