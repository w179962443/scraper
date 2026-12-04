# Scraper 迁移

目标：将完整项目从 `D:\001-vibecoding\scraper` 移到 `D:\project\scraper`，并更新 Codex 的对应路径元数据。

## 执行

1. 完全退出 ChatGPT/Codex 桌面应用及 Codex CLI，包括后台/托盘中的实例。
2. 在资源管理器打开 `C:\Users\Administrator\.codex\migration-tools\scraper-20261015\Migrate-Scraper.cmd`。
3. 等待绿色 `SUCCESS`。随后重新打开应用，从原会话继续；项目路径应为新位置。

启动程序位于源目录之外，并先切换工作目录。无需在旧目录运行终端，也不要提前手动移动项目。

若仍有应用运行、目标已存在、出现链接目录或元数据格式异常，程序会停止并显示原因。不要手动覆盖目标。保留窗口错误文字供排查。

## 备份与核验

- 正式执行前，受影响的原始元数据、SQLite 一致性备份和项目文件清单保存在 `C:\Users\Administrator\.codex\migration-backups\scraper-时间-随机值\`。
- 项目使用同卷目录重命名；隐藏、忽略、未跟踪文件及 Git 历史全部包含。逐文件 SHA-256 和目录清单比对通过后才提交元数据。
- 完成报告为 `C:\Users\Administrator\.codex\migration-backups\last-scraper-result.json`，仅 `status: completed` 表示完成。
- 已处理的执行失败会自动恢复原目录和原元数据。强制结束进程或断电的恢复需根据该次备份中的 `manifest.json`、数据库及结果进行，不提供自动断点续跑。
- 会话 ID、标题、顺序和人类对话文字保留；更新 cwd、工作区/权限根、项目根、项目配置及匹配的记忆路径。
- Chrome 里已加载的未打包扩展，需要从新目录下 `.output\chrome-mv3` 重新加载。

## 维护验证

`C:\Python312\python.exe -B -m unittest discover -s tools/codex-migration -v`

`C:\Python312\python.exe -B tools/codex-migration/migrate.py` 为只读试运行；带 `--apply` 才正式执行，且必须退出应用。
