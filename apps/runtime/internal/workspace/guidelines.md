# apps/runtime/internal/workspace/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `workspace.go`：工作区根与路径校验、目录、预览、文件状态及 Git 查询；当前分支支持子目录与 worktree，无仓库、分离 HEAD 或 Git 不可用时返回空；路径接口拒绝子目录符号链接。
- `branch_test.go`：真实 Git 验证子目录、worktree、分离 HEAD、环境隔离与只读查询不改变 HEAD/索引。
- `references.go`：按执行设备规则解析聊天文件候选，返回规范相对路径、类型与缺失/越界/权限等状态；只读元数据；无法表示为协议路径的文件名按项拒绝，不让单个异常路径破坏整批验证。
- `references_test.go`：真实文件系统验证路径边界、cwd 别名、URI 解码、符号链接、特殊文件名和删除后的状态。
- `search.go`：有界文件索引与模糊搜索；优先使用 Git 文件表，按工作区短期缓存。
- `workspace_test.go`：路径、文件链接、预览与搜索边界回归，保持原始 cwd 和真实根目录的区别。
- `directories.go`：创建会话前的目录分页与单层创建；路径和名称按执行端平台校验。创建与浏览先按相同规则简化路径，打开父目录与返回路径共用该结果，避免符号链接与上级路径混用导致落点不一致。创建只在已打开的父目录下执行 mkdir，拒绝覆盖已有路径；与浏览共用并发及超时预算，超时不提前释放在途调用，也不自动重试。
- `directories_test.go`：目录分页、文件过滤、修订冲突、非法路径和名称、重名及权限拒绝、取消零写入和共享慢调用预算回归；真实文件系统验证符号链接、点路径与上级路径的浏览、创建及返回位置一致。
- `directory_roots_unix.go`：Unix 文件系统根入口；用户主目录由公共浏览器补充。
- `directory_roots_windows.go`：通过系统盘符位图列入口，不逐个访问映射卷。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
