# apps/web/src/features/auth/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `AccountPicker.tsx`：展示本机账号与登录状态；由调用方决定切换和行尾操作。
- `LogoutDialog.tsx`：AppShell 常驻的退出确认；侧栏、设置卸载不丢失等待反馈。提交时将焦点移到弹窗，避免停在禁用按钮上；宿主收尾期间拒绝重复提交及关闭，失败后恢复操作并通知错误，成功后返回登录页。
- `logout-dialog.ts`：退出弹窗开关；侧栏与账号设置请求打开，LogoutDialog 负责关闭与退出等待。
- `ServerPicker.tsx`：展示单一服务器地址输入与校验提示；不提供类型切换。
- `servers.ts`：回填历史地址、规范化输入并生成服务器配置；首次打开为空。
- `useSignIn.ts`：协调登录等待、取消和错误文案，区分账号切换结果。

用户填写的地址是新连接的唯一来源。
示例地址只作 placeholder，不自动用于登录或品牌查询。
历史账号继续使用已保存的服务器配置。
地址有效且没有进行中的登录请求时即可提交。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
