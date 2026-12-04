export type ExportFormat = 'json' | 'csv';

/**
 * 每复制出一个新插件，优先只修改这里和 extractors/site-adapter.ts。
 * Chrome 匹配规则必须包含协议和路径。
 */
export const SITE = {
  extensionName: '知乎当前页数据导出器',
  description:
    '右键导出知乎回答详情与专栏文章的正文及当前页评论，保存到本地。',
  key: 'zhihu-com',
  matches: ['https://www.zhihu.com/*', 'https://zhuanlan.zhihu.com/*'],
  exportFormat: 'json' as ExportFormat,
  contextMenuTitle: '导出当前知乎数据',
  batchContextMenuTitle: '导出当前窗口的知乎标签页（先全部刷新）',
  saveAs: false,
} as const;
