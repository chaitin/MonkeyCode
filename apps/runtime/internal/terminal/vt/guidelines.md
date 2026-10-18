# apps/runtime/internal/terminal/vt/

> L2 | 父级: [guidelines.md](../guidelines.md)

运行端与浏览器复用同版本 xterm 解析规则。
两端固定保留 2000 行滚动历史，确保缩放补屏与光标一致。
Go 解释器只运行随包内核，不执行终端输出中的代码。
查询应答归本模块，网络权限和用户输入归上层终端服务。

成员清单：

- `emulator.go`：初始化上限 2 秒、单帧解析 500 毫秒、历史重排 5 秒；终端关闭可立即取消重排，串行更新状态并返回协议应答。
- `guard.go`：跨数据块限制控制字符串、数值参数与组合字符，阻止解析前的资源放大。
- `bootstrap.js`：无网络和文件能力的宿主环境，提供有界的同步任务队列。
- `bridge.js`：固定终端配置、查询应答和字节入口；滚动历史与主屏、备用屏共同计入状态预算。
- `emulator_test.go`：真实内核的 Unicode、查询、预算与重排取消回归；与 Web 共用尺寸变化样例。
- `benchmark_test.go`：解析、满历史重排及八终端的堆计量；覆盖普通历史和组合字符/属性，独立于网络验收。
- [assets/guidelines.md](assets/guidelines.md)：锁定的上游内核与许可。
- [testdata/guidelines.md](testdata/guidelines.md)：Go 与 Web 共用的尺寸变化及光标查询样例。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
