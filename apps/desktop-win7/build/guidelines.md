# apps/desktop-win7/build/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `installer.nsh`：首装、更新与 CHECKONLY 共用 x64、SP1、AddDllDirectory 和 PowerShell 检查；PowerShell 检测按退出码 0 且合并输出里有就绪标记判断（-EncodedCommand 下 stderr 的 CLIXML 记录会被 ExecToStack 合进来，不要求输出恰好等于标记）；安装前检查按系统安装语言显示失败原因，安装器和卸载程序调用共享品牌宏，中文显示「百智办公兼容版」，其余语言显示 MonkeyAI Legacy；更新时引用共享的 windows-update-temp.nsh，安装目录与临时目录不同卷时让旧版卸载程序用安装目录旁边的临时目录，customInstall 开头还原。
- `prerequisite-copy.nsh`：兼容版 Windows 安装器的十语检查说明。文案保留系统版本、KB 编号、PowerShell 退出码和排查路径。
- `powershell-probe.ps1`：PowerShell 2.0 语法探测；返回版本、架构与执行失败的不同状态码；调用任何命令前关掉进度，从没用过 PowerShell 的系统首次加载模块时不往 stderr 写「正在准备首次使用模块」。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
