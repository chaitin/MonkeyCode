# 版本更新日志

每次发版先运行 `pnpm version:date`，再新建与 `apps/desktop/package.json` 版本一致的
`release-notes/<版本>.md`，面向用户说明新增功能、改进和修复。

`pnpm package:*` 会自动读取该文件，并把 Markdown 正文写进 `latest*.yml` 的 `releaseNotes`。
客户端在检查到版本信息时展示，不必等到下载完成。没有日志的旧版本会显示“此版本未提供更新日志”。

配置了 `MONKEYAI_UPDATE_BASE_URL` 的构建必须提供本版本日志，避免误用其他版本内容。
特殊流程可用 `MONKEYAI_RELEASE_NOTES=/path/to/notes.md` 指定文件。

保留旧版本对应的日志；每次发版使用新的版本号和独立的日志文件。
