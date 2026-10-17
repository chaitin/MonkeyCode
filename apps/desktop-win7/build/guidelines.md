# apps/desktop-win7/build/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `installer.nsh`：首装、更新与 CHECKONLY 共用 x64、SP1、AddDllDirectory 和 PowerShell 检查；安装器和卸载程序调用共享品牌宏，中文显示「百智办公兼容版」，其余语言显示 MonkeyAI Legacy。
- `powershell-probe.ps1`：PowerShell 2.0 语法探测；返回版本、架构与执行失败的不同状态码。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
