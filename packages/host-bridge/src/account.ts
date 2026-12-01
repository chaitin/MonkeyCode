/**
 * [INPUT]: 准入本人资源和单项分享审核记录读取。 依赖现有账号业务 RPC 的方法名称和错误信封。
 * [OUTPUT]: 准入成员资源策略的只读账号请求。 定义个人模型与资源编辑详情、技能清单、资源头像与图标、专家详情、资源标签、知识库（含图标及正文图片读取、读写授权、重学、移动与批量操作）、资源共享、接收者搜索和云电脑控制面（含系统镜像目录）的账号请求白名单、类型与响应；不包含会话执行或宿主管理方法。账号请求包含知识库原件与导入接口。
 * [POS]: 工作台到控制端账号代理的窄接口；方法白名单由主进程再次校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const ACCOUNT_REQUEST_METHODS = [
  '_monkeyai/kb/list', '_monkeyai/kb/get', '_monkeyai/kb/image', '_monkeyai/kb/save', '_monkeyai/kb/delete',
  '_monkeyai/kb/assets/get',
  '_monkeyai/kb/documents/original', '_monkeyai/kb/imports/models', '_monkeyai/kb/imports/upload', '_monkeyai/kb/imports/query',
  '_monkeyai/kb/permissions/list', '_monkeyai/kb/permissions/update', '_monkeyai/kb/documents/restudy',
  '_monkeyai/kb/documents/move', '_monkeyai/kb/documents/batch',
  '_monkeyai/kb/documents/list', '_monkeyai/kb/documents/get', '_monkeyai/kb/documents/save', '_monkeyai/kb/documents/delete',
  '_monkeyai/environments/specifications', '_monkeyai/environments/images', '_monkeyai/environments/hosts', '_monkeyai/environments/runtime',
  '_monkeyai/environments/list', '_monkeyai/environments/get', '_monkeyai/environments/operations', '_monkeyai/environments/change',
  '_monkeyai/billing/account', '_monkeyai/billing/entries', '_monkeyai/feedback/submit',
  '_monkeyai/config/models/get', '_monkeyai/resources/get', '_monkeyai/resources/skills/manifest',
  '_monkeyai/resources/image', '_monkeyai/resources/experts/details',
  '_monkeyai/resources/skills/tags', '_monkeyai/resources/experts/tags', '_monkeyai/resources/connectors/tags',
  '_monkeyai/resources/member-policy', '_monkeyai/resources/mine', '_monkeyai/resources/share-history',
  '_monkeyai/resources/recipients', '_monkeyai/resources/share', '_monkeyai/users/search', '_monkeyai/groups/search',
  '_monkeyai/resources/connectors/credentials', '_monkeyai/resources/connectors/credentials/get',
  '_monkeyai/resources/connectors/credentials/create', '_monkeyai/resources/connectors/credentials/update',
  '_monkeyai/resources/connectors/credentials/revoke', '_monkeyai/resources/connectors/test',
  '_monkeyai/resources/connectors/tools', '_monkeyai/resources/connectors/authorize',
  '_monkeyai/resources/connectors/authorization',
] as const

export type AccountRequestMethod = (typeof ACCOUNT_REQUEST_METHODS)[number]
export type AccountResponse<T> = { result: T; error?: never } | { error: { code: number; message: string; data?: unknown }; result?: never }
export function isAccountRequestMethod(method: string): method is AccountRequestMethod {
  return (ACCOUNT_REQUEST_METHODS as readonly string[]).includes(method)
}
