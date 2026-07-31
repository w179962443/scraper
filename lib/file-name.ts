import type { ExtractedDataset } from './types';

export function safePart(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

function compactTimestamp(iso: string): string {
  return iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').replace('T', '-');
}

export function buildFileName(
  dataset: ExtractedDataset,
  extension: string,
): string {
  const site = safePart(dataset.site) || 'site';
  const pageType = safePart(dataset.pageType) || 'page';
  const timestamp = compactTimestamp(dataset.extractedAt);
  return `${site}/${site}_${pageType}_${timestamp}.${extension}`;
}
