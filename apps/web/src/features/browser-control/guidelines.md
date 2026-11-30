# apps/web/src/features/browser-control/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `BrowserControl.tsx`：展示浏览器连接设置与会话页面控制；个别浏览器登记失败以警告提示，不阻塞其余浏览器的安装与连接；网站权限重置携带当前账号，主进程复核归属后清除选择。异步操作完成时读取当前语言显示结果。连接排查说明引用同一界面的检查和修复按钮名。
- `steps.ts`：按宿主与页面来源判断连接阻塞；内置页面不依赖系统浏览器扩展。
- `browser-control.css`：使用共享主题变量排列安装步骤、设置项和页面操作区。

连接状态经 HostApi 订阅，会话状态经浏览器能力订阅。
用户操作经宿主校验后生效。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
