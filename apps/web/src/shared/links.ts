/**
 * [INPUT]: 无依赖。
 * [OUTPUT]: 导出产品官网与开源仓库地址，以及给官网链接带上来源参数的 websiteUrl。
 * [POS]: 对外链接的唯一来源；官网给侧栏账号菜单与设置页「关于」，仓库地址只在「关于」，桌面主进程的 Help 菜单另有一份同样的官网地址。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/** 产品官网 */
export const WEBSITE_URL = 'https://work.baizhi.cloud/'
/** 开源仓库 */
export const GITHUB_URL = 'https://github.com/chaitin/monkeycode'

/** 从应用里点进官网的地址带 UTM：来源固定是桌面端，content 记下是哪个入口（sidebar-menu、about…），官网那边好分流量 */
export function websiteUrl(placement: string): string {
  const url = new URL(WEBSITE_URL)
  url.searchParams.set('utm_source', 'monkeyai-desktop')
  url.searchParams.set('utm_medium', 'app')
  url.searchParams.set('utm_content', placement)
  return url.href
}
