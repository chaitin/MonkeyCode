# features/pairing

> L2 | 父级: [guidelines.md](../../../guidelines.md)

手机 APP 扫码配对。侧栏和账号菜单打开同一个配对弹窗，AppShell 挂载弹窗宿主。

- `usePhonePairing.ts`：配对会话与轮询。进入即复用缓存或调用 `create` 取码，未扫码时在有效期一半换新，扫码后按服务端期限结束；批准后忽略迟到的已扫码状态。批准回执仅推进当前会话，`consumed` 才算成功。离开时停掉全部定时器：已扫码或已终态的会话直接 `cancel`，未扫码的写进模块级缓存，下次挂载未过半程就接着展示。缓存带账号标识，切换账号后不复用。`clearPairingCache` 只给测试用。
- `pairing-flow.ts`：展示形态开关。`PAIRING_FLOW = 'wizard'` 时先给下载码与「我已安装好 APP」，确认后才展开登录码；改成 `'applink'` 后弹窗直接展示 https App Link 二维码、两步全展开、无按钮无抽屉。`presentationPayload()` 按开关把服务端下发的前缀归一成对应形式，切换只改这一个常量。
- `PhonePairingPanel.tsx` 按当前步骤在同一位置展示下载码或登录码。下载链接一直指向官网，收起的步骤移出键盘顺序。方向跟随窗口，步骤编号和倒计时按当前语言显示。
- `PhonePairingDialog.tsx` 在扫码前展示向导，扫码后输入配对码并核对设备名。输满八位即提交，失败清空输入并按当前语言解释原因。若可选择开启远程访问，输码时仍可修改选择，提交期间锁定。手机完成登录后才按同一会话的选择尝试开启本机远程访问。成功可自动关闭，过期或拒绝时展示重新扫码的指引。
- `types.ts`：配对阶段与会话的公共类型，状态层、面板与弹窗都从这里取，互不 import。
- `pairing-dialog.ts`：弹窗开关（`open` / `show()` / `close()`）。入口只投递请求，不持有弹窗，因此点完菜单项后菜单收起不会连带卸载弹窗。
- `PhonePairingHost.tsx`：挂在 `AppShell` 的常驻宿主，`open` 时取码并轮询、关闭即卸载。与 `SettingsDialog`、`LogoutDialog` 同一层，侧栏或菜单卸载都不影响它。
- `PhonePairingButton.tsx`：侧栏账号行中、设置齿轮左侧的手机配对入口，图标为 `ComputerPhoneSyncIcon`；无配对能力时不渲染，点击只调 `show()`。
- `PairingCodeInput.tsx` 在各语言下均从左向右输入八位码。键盘与粘贴支持全角字母和本地数字，提交统一为四位、连字符、四位。粘贴含多余字符或超长的内容时保留已输入的码。读屏名称来自输入指引，设备名和失败原因作为补充说明。
- `pairing-qr.ts`：把配对链接编码成 SVG 二维码，白边按 1 个模块计，纯 JS 不依赖 canvas。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
