# features/pairing

> L2 | 父级: [guidelines.md](../../../guidelines.md)

手机 APP 扫码配对。侧栏和账号菜单打开同一个配对弹窗，AppShell 挂载弹窗宿主。

- `usePhonePairing.ts`：配对会话与轮询。进入即复用缓存或调用 `create` 取码，未扫码时在有效期一半换新，扫码后按服务端期限结束；批准后忽略迟到的已扫码状态。批准回执仅推进当前会话，`consumed` 才算成功。离开时停掉全部定时器：已扫码或已终态的会话直接 `cancel`，未扫码的写进模块级缓存，下次挂载未过半程就接着展示。缓存带账号标识，切换账号后不复用。`clearPairingCache` 只给测试用。
- `pairing-flow.ts`：展示形态开关。`PAIRING_FLOW = 'wizard'` 时先给下载码与「我已安装好 APP」，确认后才展开登录码；改成 `'applink'` 后弹窗直接展示 https App Link 二维码、两步全展开、无按钮无抽屉。`presentationPayload()` 按开关把服务端下发的前缀归一成对应形式，切换只改这一个常量。
- `PhonePairingPanel.tsx`：下载 APP、扫码快速登录两步加右侧单个二维码位的共享面板，由配对弹窗渲染。向导形态下第一步完成时编号变勾并填充主题色、内容以 drawer 方式收起（`grid-rows-[0fr]→[1fr]` 过渡）、第二步展开、二维码淡入切换；「我已安装好 APP」由面板自己渲染，完成后只隐藏不卸载。`lockedHeight` 打开时锁住左列高度（弹窗两态外框同高）。`qrSize` 决定二维码位边长（弹窗 144），SVG 尺寸取边长减 8px 并由容器缩放（`[&>svg]:size-full`）。倒计时位置始终预留，出现消失都不改变高度；取码中提示「正在获取登录二维码…」，取码失败把第二步小字换成红色原因。
- `PhonePairingDialog.tsx`：配对弹窗，宽 `sm:max-w-2xl`、`gap-4`。标题使用配对名称，说明走 `dialogHint`（面板阶段）或 `codeHint`（输码阶段）。关闭钮不用绝对定位，放在标题行右端，内容变长也不会落到左下角；底部只留 24px 内边距。取码与等待扫码阶段渲染共享面板（`lockedHeight`），手机扫码后就地换成输码表单。输码阶段的顶部说明只讲「输入手机 APP 显示的 8 位配对码」；表单里只有八格输入，其下方居中一行显示扫码设备名（`HUAWEI Mate X6 典藏版 (harmonyos)` 这类），不再重复「配对码」标题或长句。八格输入是无标签控件，`aria-labelledby` 指向这行设备名。填满八位即验证，失败清空并保留错误；成功停留 10 秒后自动关闭，超时与拒绝需手动关闭。
- `types.ts`：配对阶段与会话的公共类型，状态层、面板与弹窗都从这里取，互不 import。
- `pairing-dialog.ts`：弹窗开关（`open` / `show()` / `close()`）。入口只投递请求，不持有弹窗，因此点完菜单项后菜单收起不会连带卸载弹窗。
- `PhonePairingHost.tsx`：挂在 `AppShell` 的常驻宿主，`open` 时取码并轮询、关闭即卸载。与 `SettingsDialog`、`LogoutDialog` 同一层，侧栏或菜单卸载都不影响它。
- `PhonePairingButton.tsx`：侧栏账号行中、设置齿轮左侧的手机配对入口，图标为 `ComputerPhoneSyncIcon`；无配对能力时不渲染，点击只调 `show()`。
- `PairingCodeInput.tsx`：居中紧凑的四格-四格配对码输入，中间显示连字符；非编辑节点避免激活 IME，支持英文/数字、逐格覆盖、方向键、删除、全选、粘贴和回车，协议仍为 XXXX-XXXX。
- `pairing-qr.ts`：把配对链接编码成 SVG 二维码，白边按 1 个模块计，纯 JS 不依赖 canvas。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
