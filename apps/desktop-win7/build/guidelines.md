# apps/desktop-win7/build/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `installer.nsh`：首装、更新与 CHECKONLY 共用 x64、SP1、AddDllDirectory 和 PowerShell 检查；安装器和卸载程序调用共享品牌宏，中文显示「百智办公兼容版」，其余语言显示 MonkeyAI Legacy；更新时引用共享的 windows-update-temp.nsh，安装目录与临时目录不同卷时让旧版卸载程序用安装目录旁边的临时目录，customInstall 开头还原。
- `powershell-probe.ps1`：PowerShell 2.0 语法探测；返回版本、架构与执行失败的不同状态码。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
