import type { ExtractedDataset } from './types';

export function safePart(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

export function compactTimestamp(iso: string): string {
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

/** Chrome 可按实际 MIME 调整扩展名；只保留已确认目录中的实际文件名，不导出本机绝对路径。 */
export function relativeDownloadedFile(actualPath: string, requestedPath: string): string | null {
  const actual = actualPath.replace(/\\/g, '/');
  const requested = requestedPath.replace(/\\/g, '/');
  const split = requested.lastIndexOf('/');
  const folder = requested.slice(0, split);
  const actualSplit = actual.lastIndexOf('/');
  const actualFolder = actual.slice(0, actualSplit);
  const name = actual.slice(actualSplit + 1);
  if (split < 1 || actualSplit < 1 || !name || name === '.' || name === '..' || /[\x00-\x1f]/.test(name)) return null;
  if (!actualFolder.toLowerCase().endsWith(`/${folder.toLowerCase()}`)) return null;
  return `${folder}/${name}`;
}
