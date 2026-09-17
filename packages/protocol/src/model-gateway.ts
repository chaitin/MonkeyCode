// 网关调用标识。服务端目录的 model 经历过“等于资源 id”“等于上游型号”“上游型号@资源 id”三种取值，
// 客户端统一保证送入引擎 model_config.model 的是 上游型号@资源 id，网关据此精确定位配置；能力匹配只看上游型号。
import type { AgentModel } from './models'

export type ModelIdentity = Pick<AgentModel, 'id' | 'model'>

/** 上游型号：去掉服务端可能已经拼上的 @资源id 后缀。只按完整 id 匹配，型号本身含 @（如 Vertex 的 @001）不受影响。 */
export function upstreamModel({ id, model }: ModelIdentity): string {
  const suffix = '@' + id
  return model.endsWith(suffix) && model.length > suffix.length ? model.slice(0, -suffix.length) : model
}

/** 送给引擎和网关的 model：上游型号@资源id；目录只给了资源 id 时没有型号可拼，保持裸 id 让网关按 id 定位。 */
export function gatewayModel(identity: ModelIdentity): string {
  const upstream = upstreamModel(identity)
  return upstream === identity.id ? identity.id : `${upstream}@${identity.id}`
}
