# apps/runtime/internal/workspace/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `workspace.go`：工作区根与路径校验、目录、预览、文件状态及 Git 查询；路径接口拒绝子目录符号链接。
- `search.go`：有界文件索引与模糊搜索；优先使用 Git 文件表，按工作区短期缓存。
- `workspace_test.go`：路径、文件链接、预览与搜索边界回归，保持原始 cwd 和真实根目录的区别。
- `directories.go`：创建会话前的目录分页；限制响应大小与系统调用并发，超时不提前释放在途预算。
- `directories_test.go`：目录分页、文件过滤、修订冲突、无效路径和慢调用预算回归。
- `directory_roots_unix.go`：Unix 文件系统根入口；用户主目录由公共浏览器补充。
- `directory_roots_windows.go`：通过系统盘符位图列入口，不逐个访问映射卷。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
