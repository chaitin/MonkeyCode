# packages/contract/vectors/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `client-theme-v1.json`：可直接作为品牌响应中 theme 字段值的完整浅色和深色样例。

- `native-history.json`：合成冻结的旧原生事件与新版信封混合历史；含版本 2 检查点及完整投影，Go 恢复测试核对轮次、工具和原始字节，不含用户数据。

- `error-history-v5.json`：冻结的版本 5 会话元信息、原始事件和缺少原文的旧投影；升级测试验证错误详情恢复，不再生成或覆盖样本。
- `text.json`：跨语言字符串处理的固定输入与输出。
- `devices.json`：设备身份、窗口目标和文件引用的接受与拒绝样例；由 TypeScript、JSON Schema 和 Go 同时验证。
- `device-proof.json`：公开种子 0..31 的 Node Ed25519 向量；覆盖发布、只绑定、数据附着与 macOS，签名包含协议能力；由 scripts/device-proof-vectors.mjs 再生。
- `access.json`：Node 标准 Ed25519 生成的访问断言、正常/宽限租约与连接/设备撤销向量，供 Go 和其他控制面实现验签。
- `file-grants.json`：Node 标准 Ed25519 生成的精确文件凭据，覆盖 Unicode 路径与 Go JSON 转义的签名互通。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
