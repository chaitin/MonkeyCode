# 版本更新日志

每次发版用 `pnpm release:prepare`：第一次运行算出下一个版本并生成 `release-notes/<版本>.md` 的模板，填好面向用户的新增、改进和修复（删掉用不到的小节）后再运行一次。脚本先运行 Web 测试和完整 Win7 前端构建，包含类型检查、打包与 CSS 兼容转换；通过后才提交版本号和日志并打 tag。任一步失败都保留当前版本和日志，不创建发布提交或 tag。运行前须安装工作区依赖。

手工发版也须先通过 `pnpm --filter @monkeyai/web test` 与 `pnpm --filter @monkeyai/web build:win7`，再运行 `pnpm version:date`，新建与 `apps/desktop/package.json` 版本一致的日志文件并提交。

`pnpm package:*` 会读取该文件，并在整理更新目录时，把不高于目标版本的已存档正式版本日志按版本倒序写进 `latest*.yml` 的 `releaseNotes` 数组，最多保留最近 15 个版本（`scripts/update-feed.mjs` 的 `RELEASE_NOTES_HISTORY_LIMIT`），更早的日志仍在本目录里。每条记录包含 `version` 和 Markdown `note`；`README.md`、`UNRELEASED.md`、预发布版本和更高版本的草稿不会进入发布索引。

检查更新时，客户端展示“当前版本之后、目标版本以内”的全部日志，按版本分组；已是最新版本时展示最近 5 个版本的日志。下载完成后保留相同的升级范围。“设置 → 更新 → 历史更新日志”可查看索引里目标版本以内的全部日志。按原方式上传更新目录即可发布这些日志。

已支持多版本日志格式的旧客户端会显示完整历史列表；升级到支持筛选的客户端后，才会按已安装版本隐藏旧记录。更早尚无日志展示功能的客户端需先升级。旧更新索引中的单版本字符串正文仍可正常展示。未存档的版本无法自动补出日志；没有可展示的日志时会显示“此版本未提供更新日志”。

配置了 `MONKEYAI_UPDATE_BASE_URL` 的构建必须提供本版本日志，避免误用其他版本内容。
特殊流程可用 `MONKEYAI_RELEASE_NOTES=/path/to/notes.md` 覆盖本次版本的日志，历史版本仍读取各自存档。

保留旧版本对应的日志；每次发版使用新的版本号和独立的日志文件。
