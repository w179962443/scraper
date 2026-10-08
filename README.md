# 知乎当前页数据导出器

这是一个面向 **Chrome Manifest V3** 的知乎问答与专栏文章数据导出扩展：

1. 用户自己完成登录、验证码并打开目标页面；
2. 插件只在指定域名运行；
3. 用户在当前页面右键，点击“导出当前知乎数据”；
4. 内容脚本打开当前回答的可见评论入口，等待首批评论进入 DOM 后提取；
5. 后台 Service Worker 组织导出文件；
6. Offscreen Document 创建 Blob；
7. Chrome 下载 API 把 JSON 或 CSV 保存到本地。

模板使用 **WXT + TypeScript**，不使用 React/Vue，也没有弹窗和后端服务。

## 1. 环境准备

建议使用较新的 Node.js LTS 和 npm。进入项目目录后运行：

```bash
npm install
npm run dev
```

WXT 会启动开发浏览器并加载插件。也可以手动运行：

```bash
npm run build
```

然后在 `chrome://extensions` 中开启“开发者模式”，选择“加载已解压的扩展程序”，加载：

```text
.output/chrome-mv3
```

## 2. 当前支持的知乎页面

在 `https://www.zhihu.com/*` 和 `https://zhuanlan.zhihu.com/*` 运行，并支持：

- 问题页：`/question/{questionId}`；
- 回答详情页：`/question/{questionId}/answer/{answerId}`；
- 专栏文章详情页：`https://zhuanlan.zhihu.com/p/{articleId}`。

问答页导出的字段为问题 ID/标题、回答 ID/链接、作者显示名、正文和当前已加载的一级评论；专栏
文章页导出的字段为文章 ID/标题/链接、作者显示名和当前已渲染的文章正文。正文中的图片
（以及已经渲染出来的视频）也会通过 `chrome.downloads` 一并下载到本地，保存在与导出文件
同名的 `_files` 子目录里，避免图床链接失效后正文出现空洞；下载结果（成功与否、本地路径）
会写回 JSON/CSV 里的 `media` 字段。其他页面（例如热榜、用户主页、私信、专栏首页和写文章页）
会明确提示不支持，不会导出整页文本。

完整范围见 [`docs/zhihu-站点需求说明.md`](docs/zhihu-站点需求说明.md)。

### 增加页面或字段

先填写 `docs/站点需求说明模板.md`，再修改 `lib/extractors/site-adapter.ts` 并补充脱敏 fixture 与测试。

## 3. 最核心的数据流

```text
右键菜单
  ↓
background.ts（Service Worker）
  ↓ runtime message
site.content.ts（当前网页 DOM）
  ↓ 问答页打开可见评论入口并等待首批评论
zhihu-comment-preparation.ts
  ↓
site-adapter.ts（站点专用提取，含图片/视频地址）
  ↓
background.ts（下载 media、序列化和命名）
  ↓
offscreen/main.ts（创建 Blob URL）
  ↓
chrome.downloads（保存 JSON/CSV 和 media 文件到本地）
```

## 4. 为什么不需要处理登录和 Cookie

内容脚本运行在用户已经打开的网页中，可以读取当前页面的 DOM。用户已经完成登录和验证码后，页面显示出的内容就是插件的输入。

本模板没有申请 `cookies`、`webRequest`、`debugger` 或全站点权限，也不会替用户提交账号密码。

## 5. JSON 和 CSV 如何选择

`lib/site-config.ts` 中：

```ts
exportFormat: "json";
```

JSON 适合：

- 字段嵌套；
- 多种页面结构；
- 需要保留来源 URL、抓取时间等元数据。

CSV 适合：

- 每条记录结构平坦；
- 需要用 Excel 直接打开；
- 数据主要是列表或表格。

CSV 导出器会自动汇总所有字段，并添加 UTF-8 BOM，便于 Windows Excel 识别中文。

## 6. 构建发布包

```bash
npm run test
npm run typecheck
npm run build
npm run zip
```

生成内容位于 `.output/`。每次发布前需要更新 `package.json` 的版本号。

## 7. 文件导航

- `docs/01-技术选型与架构.md`
- `docs/02-站点适配指南.md`
- `docs/03-调试与测试.md`
- `docs/04-安全与权限.md`
- `docs/05-发布检查清单.md`
- `docs/06-复杂页面处理.md`
- `docs/站点需求说明模板.md`

## 8. 默认行为边界

本模板只读取当前页面的 DOM 内容。用户右键导出问答页后，插件只会打开当前已渲染回答的可见评论入口，并等待首批评论出现；“阅读全文”在现有页面仅改变视觉折叠，完整回答正文已在 DOM 中。评论总数可能大于实际导出数。

- 不自动登录；
- 不破解验证码；
- 不自动翻页；
- 不主动调用隐藏接口；
- 不绕过访问控制；
- 不读取其他域名；
- 不上传数据。

插件不会点击“查看全部评论”或展开楼中楼回复，也不会自动展开问题描述。完整范围见站点需求说明。
