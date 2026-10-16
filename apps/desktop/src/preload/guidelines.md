# apps/desktop/src/preload/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `index.ts`：通过 contextBridge 暴露 HostApi；原生二进制文件保存、品牌读取、原生视口诊断与数据存储位置经专用 IPC，参数在主进程校验。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
