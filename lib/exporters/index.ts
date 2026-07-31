import type { ExportFormat } from '../site-config';
import type { ExportedFile, ExtractedDataset } from '../types';
import { recordsToCsv } from './csv';

export function serializeDataset(
  dataset: ExtractedDataset,
  format: ExportFormat,
): ExportedFile {
  if (format === 'csv') {
    return {
      content: recordsToCsv(dataset.records),
      mimeType: 'text/csv;charset=utf-8',
      extension: 'csv',
    };
  }

  return {
    content: JSON.stringify(dataset, null, 2),
    mimeType: 'application/json;charset=utf-8',
    extension: 'json',
  };
}
