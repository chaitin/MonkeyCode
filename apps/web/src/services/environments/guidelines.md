# apps/web/src/services/environments/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：
- `index.ts`：分页读取账号宿主和云设备身份。只读 RPC 独立返回结果，旧 runtime 缺少方法时报告 unsupported。新建时保存规格版本与可选宿主；停机更新绑定代次和版本。提交时在同一事务内查找匹配参数或保存新键。旧版同名无规格申请仍使用原参数。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
