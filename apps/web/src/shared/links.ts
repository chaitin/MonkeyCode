/**
 * [INPUT]: 无依赖。
 * [OUTPUT]: 导出产品地址，以及附加 UTM 来源的 websiteUrl 与 consultUrl。
 * [POS]: 产品对外链接的唯一来源；关于与反馈共用咨询地址，桌面 Help 菜单另存官网地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 产品官网 */
export const WEBSITE_URL = 'https://work.baizhi.cloud/'
/** 开源仓库 */
export const GITHUB_URL = 'https://github.com/chaitin/monkeycode'
/** 咨询购买 */
export const CONSULT_URL = 'https://baizhi.cloud/consult'

/** 官网与咨询共用来源约定；content 由调用方传入实际入口。 */
function withAppSource(baseUrl: string, placement: string): string {
  const url = new URL(baseUrl)
  url.searchParams.set('utm_source', 'monkeyai-desktop')
  url.searchParams.set('utm_medium', 'app')
  url.searchParams.set('utm_content', placement)
  return url.href
}

export function websiteUrl(placement: string): string {
  return withAppSource(WEBSITE_URL, placement)
}

export function consultUrl(placement: string): string {
  return withAppSource(CONSULT_URL, placement)
}
