# apps/runtime/internal/atomicfile/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `write.go`：同目录临时文件替换原语；普通写入不要求目录同步，持久写入复用同一替换流程。
- `replace.go`：替换与读取重试的平台无关部分；暂态错误按指数退避（1 ms 起、封顶 100 ms）重试，最多 300 ms：交互路径（如创建超时后的回收）会在锁内同步写账本，不能等太久。
- `replace_other.go`：非 Windows 直接 rename 与读取；POSIX 替换不受读者打开目标影响。
- `replace_windows.go`：Go 打开文件不带 FILE_SHARE_DELETE：读者持有目标时替换报拒绝访问，替换进行中读者打开报共享冲突；ReadFile 与替换都按暂态错误重试，目标是目录时不重试。
- `write_test.go`：验证失败保留原文件、清理临时文件，经 ReadFile 的并发读取只见完整版本；Windows 上同时覆盖读写互相占用时的重试。
- `replace_test.go`：验证暂态错误退避重试至成功、确定性错误不重试、持续暂态在时限后返回。

依赖只指向标准库与 UUID。
业务 JSON 编码保留在调用方。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
