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
  const date = new Date(iso);
  const beijingDate = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const year = beijingDate.getUTCFullYear();
  const month = String(beijingDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(beijingDate.getUTCDate()).padStart(2, '0');
  const hours = String(beijingDate.getUTCHours()).padStart(2, '0');
  const minutes = String(beijingDate.getUTCMinutes()).padStart(2, '0');
  const seconds = String(beijingDate.getUTCSeconds()).padStart(2, '0');
  return `${year}${month}${day}-${hours}${minutes}${seconds}`;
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
