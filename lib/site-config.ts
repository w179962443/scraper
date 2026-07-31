export type ExportFormat = 'json' | 'csv';

/**
 * 每复制出一个新插件，优先只修改这里和 extractors/site-adapter.ts。
 * Chrome 匹配规则必须包含协议和路径。
 */
export const SITE = {
  extensionName: '知乎当前页数据导出器',
  description: '右键提取 www.zhihu.com 当前页面已渲染的问答数据并保存到本地。',
  key: 'zhihu-com',
  matches: ['https://www.zhihu.com/*'],
  exportFormat: 'json' as ExportFormat,
  contextMenuTitle: '导出当前知乎问答数据',
  saveAs: false,
} as const;
