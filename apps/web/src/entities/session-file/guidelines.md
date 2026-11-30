# apps/web/src/entities/session-file/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `ChangedFileList.tsx`：会话正文与工作区共用的改动文件列表；复用 FileTypeIcon 显示文件类别、路径和文件树共用的改动状态，向调用方返回文件与建议查看方式，不读取文件或选择面板。
- `changed-files.css`：文件列表排版与交互样式；区分新增、删除、选中及键盘焦点，并按界面方向排列导航箭头，面板布局由调用方定义。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
