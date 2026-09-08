import type { UserSummary } from './models'

/** 设置中的资源归属；共享给别人不会改变资源本身的归属。 */
export type ResourceCategory = 'team' | 'mine' | 'shared'

/** POST / DELETE /api/v1/resources/shares；目前只支持模型。 */
export interface ShareResourcesInput {
  resources: { type: 'model'; id: string }[]
  user_ids: string[]
}

/** 老版本资源目录不包含归属信息，按团队提供的资源兼容。 */
export interface ResourceOwnership {
  ownership_type?: 'system' | 'user'
  owner_user_id?: string
  owner_name?: string
  creator?: UserSummary
}
