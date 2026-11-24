/**
 * [INPUT]: 依赖协议包的方法表、能力清单、客户端配色和设备作用域 Schema。
 * [OUTPUT]: 提供可重复生成的契约文件映射。
 * [POS]: 跨语言契约的导出边界；测试检查生成文件与协议源定义一致。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { CLIENT_THEME_SCHEMA, CAPABILITY_MANIFEST_SCHEMA, DEVICE_IDENTITY_SCHEMA, DEVICE_TARGET_SCHEMA, DEVICE_FILE_REF_SCHEMA, DEVICE_HELLO_SCHEMA, DEVICE_CHALLENGE_SCHEMA, DEVICE_PROOF_SCHEMA, methodContract } from '@monkeyai/protocol'

// generated/ 下的契约文件由这里生成（pnpm --filter @monkeyai/contract export），测试核对它们没有过期：
//   methods.json                     `_monkeyai/*` 方法表：方向、请求还是通知、用途、参数规则
//   capability-manifest.schema.json  能力清单的 JSON Schema

export const ACP_PROTOCOL_VERSION = 1

export function contractFiles(): Record<string, string> {
  const methods = {
    $comment: '由 packages/protocol/src/methods.ts 生成，不要手改。ACP 标准方法按官方 schema（protocolVersion 见 acp）；这里只列 _monkeyai 扩展',
    acp: { protocolVersion: ACP_PROTOCOL_VERSION },
    kinds: {
      string: 'JSON 字符串',
      number: '有限的 JSON 数',
      boolean: 'true 或 false',
      object: '非 null、非数组的对象',
      array: '数组',
      'string[]': '元素都是字符串的数组',
      thinking: '{ enabled: boolean, effort?: string }',
    },
    rules: [
      '参数省略或为 null 时按 {} 处理；不是对象时以 params_object_required 拒绝',
      '必填字段缺失：missing_<字段>；类型不对：invalid_<字段>；枚举字段缺失或取值不在枚举里：invalid_<字段>。错误码 -32602，原因放在 error.data.reason',
      '未列出的字段原样透传，不报错',
    ],
    methods: methodContract(),
  }
  return {
    'methods.json': JSON.stringify(methods, null, 2) + '\n',
    'client-theme.schema.json': JSON.stringify(CLIENT_THEME_SCHEMA, null, 2) + '\n',
    'capability-manifest.schema.json': JSON.stringify(CAPABILITY_MANIFEST_SCHEMA, null, 2) + '\n',
    'device-identity.schema.json': JSON.stringify(DEVICE_IDENTITY_SCHEMA, null, 2) + '\n',
    'device-target.schema.json': JSON.stringify(DEVICE_TARGET_SCHEMA, null, 2) + '\n',
    'device-file-ref.schema.json': JSON.stringify(DEVICE_FILE_REF_SCHEMA, null, 2) + '\n',
    'device-hello.schema.json': JSON.stringify(DEVICE_HELLO_SCHEMA, null, 2) + '\n',
    'device-challenge.schema.json': JSON.stringify(DEVICE_CHALLENGE_SCHEMA, null, 2) + '\n',
    'device-proof.schema.json': JSON.stringify(DEVICE_PROOF_SCHEMA, null, 2) + '\n',
  }
}
