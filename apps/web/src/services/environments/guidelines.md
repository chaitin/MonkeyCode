# apps/web/src/services/environments/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：
- `index.ts`：账号云电脑查询与幂等请求记录。设备身份索引按每页 100 条扫描全部记录，包含已删除实例；取消后不再请求下一页，失败不返回局部索引。复用账号代理和严格 IndexedDB 提交；当前渲染进程按账号与请求键合并在途发送及记录提交，页面重开等待同一结果。预存失败不发送，未知结果保留原请求，确定代次冲突释放记录；恢复由用户显式触发。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
