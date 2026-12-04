import { afterEach, describe, expect, test, vi } from 'vitest';
import type { DataRecord } from '../lib/types';
const mock = vi.hoisted(() => ({ download: vi.fn(), search: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
vi.mock('wxt/browser', () => ({ browser: { downloads: {
  download: mock.download, search: mock.search,
  onChanged: { addListener: mock.addListener, removeListener: mock.removeListener },
} } }));
import { downloadRecordMedia } from '../lib/media-downloader';
import { relativeDownloadedFile } from '../lib/file-name';
afterEach(() => vi.clearAllMocks());

describe('actual Chrome media filenames', () => {
  test.each(['png', 'webp', 'jpg'])('uses actual %s extension and shares the real path for duplicate references', async (extension) => {
    const folder = 'zhihu-com/window-batch/001_answer-detail_2_files';
    mock.download.mockResolvedValue(7);
    mock.search.mockResolvedValue([{ state: 'complete', filename: `D:\\downloads\\${folder.replaceAll('/', '\\')}\\2-image-01.${extension}` }]);
    const media = { type: 'image', url: 'https://pic1.zhimg.com/test.jpg' };
    const records: DataRecord[] = [{ answerId: '2', media: [media] }, { answerId: '3', media: [media] }];
    expect(await downloadRecordMedia(records, folder)).toEqual({ total: 1, succeeded: 1 });
    expect(mock.download).toHaveBeenCalledOnce();
    expect(records[0]?.media).toEqual([expect.objectContaining({ status: 'downloaded', localFile: `${folder}/2-image-01.${extension}` })]);
    expect(records[1]?.media).toEqual(records[0]?.media);
    expect(JSON.stringify(records)).not.toContain('D:');
  });
  test('unknown save directory does not claim a valid localFile', async () => {
    mock.download.mockResolvedValue(7);
    mock.search.mockResolvedValue([{ state: 'complete', filename: 'D:\\other\\2-image-01.png' }]);
    const records: DataRecord[] = [{ answerId: '2', media: [{ type: 'image', url: 'https://pic1.zhimg.com/test.jpg' }] }];
    expect(await downloadRecordMedia(records, 'zhihu-com/batch/files')).toEqual({ total: 1, succeeded: 0 });
    expect(records[0]?.media).toEqual([expect.objectContaining({ status: 'failed', localFile: null })]);
  });
  test('preserves actual uniquified filenames without exporting drive or user directories', () => {
    expect(relativeDownloadedFile('C:\\Users\\user\\Downloads\\zhihu-com\\files\\image (1).png', 'zhihu-com/files/image.jpg'))
      .toBe('zhihu-com/files/image (1).png');
    expect(relativeDownloadedFile('/downloads/zhihu-com/files/图像.webp', 'zhihu-com/files/image.jpg'))
      .toBe('zhihu-com/files/图像.webp');
    expect(relativeDownloadedFile('/downloads/other-zhihu-com/files/image.png', 'zhihu-com/files/image.jpg')).toBeNull();
  });
});
