# 项目架构

更新：2026-10-15。当前源码版本：0.2.0。详细约束见 [技术选型与架构](01-技术选型与架构.md) 和 [安全与权限](04-安全与权限.md)。

## 技术方案

- Chrome Manifest V3 扩展，WXT + TypeScript；没有后端服务。
- 页面读取使用隔离世界 Content Script 和 DOM API；后台使用 Service Worker。
- 进度页面使用原生 HTML + TypeScript；测试使用 Vitest + Happy DOM。
- 当前站点为知乎，默认输出 JSON；模板保留 JSON/CSV 序列化能力。
- 依赖以 `package.json`、`package-lock.json` 为准，Manifest 配置在 `wxt.config.ts`。

## 单页数据流

```text
用户右键菜单
  -> background：校验站点、向标签发消息
  -> 内容脚本：判断页面、按需打开并等待评论
  -> site-adapter：读取正文、媒体引用及一级评论，返回结构化数据
  -> background：下载正文媒体、回填实际文件名、序列化与命名
  -> offscreen：为 JSON/CSV 创建 Blob URL
  -> chrome.downloads：保存文件
```

正文“阅读全文”在已有快照中属于视觉折叠，完整内容已在 DOM，直接读取正文容器。评论准备支持内联和弹窗；弹窗评论按回答保存副本后再处理下一条。字段和加载规则见 [站点需求](zhihu-站点需求说明.md)。

## 当前窗口批量流程

固定触发时当前窗口的标签队列，先向所有支持页发出刷新请求，再按原标签位置逐页激活、等待新页面及正文、执行单页流程。每页保存独立 JSON 和媒体目录，同批次生成 `results.json`。单页失败继续，支持停止后续处理，结束时尝试恢复原激活标签。

队列与结果元数据保存到 `storage.session`，不保存正文和评论。Service Worker 重启时报告中断，避免自动重复下载。批量评论完整性仍有已知问题，见 [项目现状](project-context.md)。

## 代码职责

| 文件或目录 | 职责 |
| --- | --- |
| `lib/site-config.ts` | 精确域名、菜单、默认格式 |
| `entrypoints/background.ts` | Chrome 事件、消息、批量协调、序列化及下载 |
| `entrypoints/site.content.ts` | 页面就绪响应、评论准备与提取调用；不下载 |
| `lib/zhihu-comment-preparation.ts` | 评论入口、内联/弹窗等待、评论副本 |
| `lib/extractors/site-adapter.ts` | 页面识别、正文与媒体引用、数据集与诊断 |
| `lib/extractors/zhihu-comments.ts` | 评论归属、一级评论解析、加载/空态 |
| `lib/window-batch.ts`、`lib/batch-tab-readiness.ts` | 批次状态、两阶段队列、刷新就绪判定 |
| `lib/media-downloader.ts`、`lib/file-name.ts`、`lib/download-state.ts` | 媒体保存、实际文件名、安全命名、下载完成判定 |
| `entrypoints/offscreen/` | Blob URL 创建与释放 |
| `entrypoints/batch/` | 进度显示、停止控制 |
| `lib/types.ts`、`lib/exporters/` | 消息与数据契约、JSON/CSV 序列化 |
| `tests/` | 脱敏 HTML fixture、单元与协调测试 |
| `tools/codex-migration/` | 本机离线迁移工具，不参与扩展运行 |

适配器返回 `ExtractedDataset`：`schemaVersion`、`site`、`pageType`、`sourceUrl`、`sourceTitle`、`extractedAt`、`records` 及可选 `summary`。选择器集中在提取和页面准备模块，后台不访问 DOM。

## 能力边界

只在用户触发后处理 `www.zhihu.com`、`zhuanlan.zhihu.com`。权限为 `contextMenus`、`downloads`、`offscreen`、`storage` 和目标主机权限。自动操作限已确认的评论入口和批量刷新/激活；不自动登录、绕过限制、调用隐藏接口、自动翻页或上传数据。
