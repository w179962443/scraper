export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type DataRecord = Record<string, JsonValue>;

/**
 * 内容脚本提取阶段记录的媒体引用：只有远程地址，还没有下载。
 * 带索引签名是为了能塞进 DataRecord（JsonValue）里一起序列化。
 */
export interface MediaReference {
  type: 'image' | 'video';
  url: string;
  [key: string]: JsonValue;
}

export interface ExtractedDataset {
  schemaVersion: 1;
  site: string;
  pageType: string;
  sourceUrl: string;
  sourceTitle: string;
  extractedAt: string;
  records: DataRecord[];
  summary?: Record<string, JsonValue>;
}

export interface ExportedFile {
  content: string;
  mimeType: string;
  extension: 'json' | 'csv';
}

export type ExtractCurrentPageMessage = {
  type: 'EXTRACT_CURRENT_PAGE';
};

export type ShowNoticeMessage = {
  type: 'SHOW_NOTICE';
  level: 'success' | 'error' | 'info';
  text: string;
};

export type CreateBlobUrlMessage = {
  type: 'CREATE_BLOB_URL';
  target: 'offscreen';
  content: string;
  mimeType: string;
};

export type PageReadyMessage = { type: 'CHECK_PAGE_READY' };
export type PageReadyResponse = { version: string; url: string; ready: boolean };
export type BatchControlMessage = { type: 'GET_WINDOW_BATCH' | 'STOP_WINDOW_BATCH'; jobId: string };
export type ExtensionMessage =
  | ExtractCurrentPageMessage
  | ShowNoticeMessage
  | CreateBlobUrlMessage
  | PageReadyMessage
  | BatchControlMessage;

export type ExtractionResponse =
  | { ok: true; dataset: ExtractedDataset }
  | { ok: false; error: string };

export type BlobUrlResponse =
  | { ok: true; url: string }
  | { ok: false; error: string };
