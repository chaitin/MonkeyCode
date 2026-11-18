# billing/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `BillingPanel.tsx`：积分概览、消费记录、筛选与重试入口；读取 store，由设置页提供重新登录动作。 账号失效提示已显示时收起重复的积分鉴权提示。
- `CreditBalance.tsx`：余额读数分层展示整数和两位小数；悬停或点击查看完整精度，复制账户原始字符串。
- `BillingSync.tsx`：积分页挂载期间的概览同步；隐藏窗口暂停计时，卸载取消订阅。
- `format.ts`：完整精度与两位小数余额格式化、余额状态、日期和筛选查询转换；整数计算四舍五入，非零微额显示范围。
- `refresh.ts`：刷新时机纯函数；合并活动变化、周期截止和常规轮询。
- `store.ts`：Zustand 内存状态；通过 services/billing 查询，合并在途请求并隔离旧账号与旧筛选响应。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
