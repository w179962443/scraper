import type { DataRecord, JsonValue } from '../types';

function stringifyCell(value: JsonValue | undefined): string {
  if (value == null) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function escapeCsv(value: string): string {
  const escaped = value.replace(/"/g, '""');
  return /[",\r\n]/.test(value) ? `"${escaped}"` : escaped;
}

export function recordsToCsv(records: DataRecord[]): string {
  if (records.length === 0) return '\uFEFF';

  const columns = Array.from(
    new Set(records.flatMap((record) => Object.keys(record))),
  );

  const header = columns.map(escapeCsv).join(',');
  const rows = records.map((record) =>
    columns
      .map((column) => escapeCsv(stringifyCell(record[column])))
      .join(','),
  );

  // BOM 让 Windows Excel 更稳定地识别 UTF-8 中文。
  return `\uFEFF${[header, ...rows].join('\r\n')}`;
}
