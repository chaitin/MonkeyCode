/**
 * [INPUT]: 无外部运行时依赖。
 * [OUTPUT]: 提供浏览器起始页的 79 个灵感站点、本地真实图标及衬底、地区分类与五条轮换窗口。
 * [POS]: workspace 浏览器空白页的参考站点目录；展示交给 BrowserPane。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export type InspirationRegion = 'domestic' | 'overseas'
export type InspirationCategoryId = 'filmMotion' | 'visualDesign' | 'brandCreative' | 'architectureProduct'

export type InspirationSite = {
  id: string
  title: string
  url: string
  region: InspirationRegion
  category: InspirationCategoryId
}

export const INSPIRATION_CATEGORY_ORDER: InspirationCategoryId[] = ['filmMotion', 'visualDesign', 'brandCreative', 'architectureProduct']

const URLS: Record<string, string> = {
  'xinpianchang.com': 'https://www.xinpianchang.com/',
  'xiaohongshu.com': 'https://www.xiaohongshu.com/explore',
  'bilibili.com': 'https://www.bilibili.com/',
  'douyin.com': 'https://www.douyin.com/',
  'weibo.com': 'https://weibo.com/',
  'movie.douban.com': 'https://movie.douban.com/',
  'zcool.com.cn': 'https://www.zcool.com.cn/',
  'huaban.com': 'https://huaban.com/',
  'cnu.cc': 'http://www.cnu.cc/',
  'tvcbook.com': 'https://www.tvcbook.com/discover',
  'campaign.nowness.cn': 'https://campaign.nowness.cn/',
  'cinehello.com': 'https://cinehello.com/',
  'manamana.net': 'https://www.manamana.net/',
  'd-arts.cn': 'https://www.d-arts.cn/',
  'digitaling.com': 'https://www.digitaling.com/projects',
  'adquan.com': 'https://www.adquan.com/case_library/index',
  'meihua.info': 'https://www.meihua.info/',
  'topys.cn': 'https://www.topys.cn/',
  'promonews.tv': 'https://www.promonews.tv/',
  'shotdeck.com': 'https://shotdeck.com/',
  'site.frameset.app': 'https://site.frameset.app/',
  'itsnicethat.com': 'https://www.itsnicethat.com/projects-creatives',
  'are.na': 'https://www.are.na/',
  'underconsideration.com': 'https://www.underconsideration.com/brandnew/',
  'design360.cn': 'https://design360.cn/',
  'thetype.com': 'https://www.thetype.com/',
  'hiiibrand.com': 'https://www.hiiibrand.com/',
  'gtn9.com': 'https://www.gtn9.com/',
  'ui.cn': 'https://www.ui.cn/',
  'uisdc.com': 'https://www.uisdc.com/',
  'hao.uisdc.com': 'https://hao.uisdc.com/',
  'dezeen.com': 'https://www.dezeen.com/',
  'designboom.com': 'https://www.designboom.com/',
  'archdaily.cn': 'https://www.archdaily.cn/cn',
  'gooood.cn': 'https://www.gooood.cn/',
  'designverse.com.cn': 'https://www.designverse.com.cn/',
  'adstyle.com.cn': 'https://www.adstyle.com.cn/',
  'shejipi.com': 'https://www.shejipi.com/',
  'puxiang.com': 'https://www.puxiang.com/',
  'film-grab.com': 'https://film-grab.com/',
  'behance.net': 'https://www.behance.net/featured',
  'artstation.com': 'https://www.artstation.com/',
  'pinterest.com': 'https://www.pinterest.com/',
  'mubi.com': 'https://mubi.com/en/notebook',
  'awwwards.com': 'https://www.awwwards.com/',
  'cosmos.so': 'https://www.cosmos.so/',
  'shot.cafe': 'https://shot.cafe/stream/',
  'flim.ai': 'https://flim.ai/',
  'eyecannndy.com': 'https://eyecannndy.com/',
  'shotonwhat.com': 'https://shotonwhat.com/',
  'theasc.com': 'https://theasc.com/articles',
  'directorslibrary.com': 'https://directorslibrary.com/latest/',
  'shots.net': 'https://shots.net/the-work',
  'lbbonline.com': 'https://lbbonline.com/',
  'directorsnotes.com': 'https://directorsnotes.com/',
  'nowness.com': 'https://www.nowness.com/',
  'artofthetitle.com': 'https://www.artofthetitle.com/',
  'motionographer.com': 'https://motionographer.com/',
  'stashmedia.tv': 'https://www.stashmedia.tv/',
  'the-brandidentity.com': 'https://the-brandidentity.com/',
  'bpando.org': 'https://bpando.org/',
  'thedieline.com': 'https://www.thedieline.com/',
  'commarts.com': 'https://www.commarts.com/',
  'dandad.org': 'https://www.dandad.org/awards/professional/',
  'fontsinuse.com': 'https://fontsinuse.com/',
  'creativeboom.com': 'https://www.creativeboom.com/',
  'abduzeedo.com': 'https://abduzeedo.com/',
  'archdaily.com': 'https://www.archdaily.com/',
  'wallpaper.com': 'https://www.wallpaper.com/',
  'design-milk.com': 'https://design-milk.com/',
  'core77.com': 'https://www.core77.com/',
  'siteinspire.com': 'https://www.siteinspire.com/',
  'mobbin.com': 'https://mobbin.com/',
  'godly.website': 'https://godly.website/',
  'land-book.com': 'https://land-book.com/',
  'savee.it': 'https://savee.it/',
  'designspiration.com': 'https://www.designspiration.com/',
  'thisiscolossal.com': 'https://www.thisiscolossal.com/',
  'booooooom.com': 'https://www.booooooom.com/',
}

const TITLES: Record<string, string> = {
  'xinpianchang.com': '新片场',
  'xiaohongshu.com': '小红书',
  'bilibili.com': '哔哩哔哩',
  'douyin.com': '抖音',
  'weibo.com': '微博',
  'movie.douban.com': '豆瓣电影',
  'zcool.com.cn': '站酷',
  'huaban.com': '花瓣',
  'cnu.cc': 'CNU 视觉联盟',
  'tvcbook.com': 'TVCBOOK',
  'campaign.nowness.cn': 'NOWNESS 天才发现计划',
  'cinehello.com': '影视工业网',
  'manamana.net': 'MANA',
  'd-arts.cn': '数艺网',
  'digitaling.com': '数英',
  'adquan.com': '广告门',
  'meihua.info': '梅花网',
  'topys.cn': 'TOPYS',
  'promonews.tv': 'Promo News',
  'shotdeck.com': 'ShotDeck',
  'site.frameset.app': 'Frame Set',
  'itsnicethat.com': 'It’s Nice That',
  'are.na': 'Are.na',
  'underconsideration.com': 'Brand New',
  'design360.cn': 'Design360°',
  'thetype.com': 'The Type',
  'hiiibrand.com': 'Hiiibrand',
  'gtn9.com': '古田路9号',
  'ui.cn': 'UI 中国',
  'uisdc.com': '优设',
  'hao.uisdc.com': '优设导航',
  'dezeen.com': 'Dezeen',
  'designboom.com': 'designboom',
  'archdaily.cn': 'ArchDaily 中文',
  'gooood.cn': '谷德 gooood',
  'designverse.com.cn': 'Designverse',
  'adstyle.com.cn': 'AD 安邸',
  'shejipi.com': '设计癖',
  'puxiang.com': '普象',
  'film-grab.com': 'FilmGrab',
  'behance.net': 'Behance',
  'artstation.com': 'ArtStation',
  'pinterest.com': 'Pinterest',
  'mubi.com': 'MUBI Notebook',
  'awwwards.com': 'Awwwards',
  'cosmos.so': 'Cosmos',
  'shot.cafe': 'Shot.Cafe',
  'flim.ai': 'Flim',
  'eyecannndy.com': 'Eyecannndy',
  'shotonwhat.com': 'ShotOnWhat',
  'theasc.com': 'American Cinematographer',
  'directorslibrary.com': 'Directors’ Library',
  'shots.net': 'shots',
  'lbbonline.com': 'Little Black Book',
  'directorsnotes.com': 'Directors Notes',
  'nowness.com': 'NOWNESS',
  'artofthetitle.com': 'Art of the Title',
  'motionographer.com': 'Motionographer',
  'stashmedia.tv': 'Stash',
  'the-brandidentity.com': 'The Brand Identity',
  'bpando.org': 'BP&O',
  'thedieline.com': 'The Dieline',
  'commarts.com': 'Communication Arts',
  'dandad.org': 'D&AD',
  'fontsinuse.com': 'Fonts In Use',
  'creativeboom.com': 'Creative Boom',
  'abduzeedo.com': 'Abduzeedo',
  'archdaily.com': 'ArchDaily',
  'wallpaper.com': 'Wallpaper*',
  'design-milk.com': 'Design Milk',
  'core77.com': 'Core77',
  'siteinspire.com': 'SiteInspire',
  'mobbin.com': 'Mobbin',
  'godly.website': 'Godly',
  'land-book.com': 'Land-book',
  'savee.it': 'Savee',
  'designspiration.com': 'Designspiration',
  'thisiscolossal.com': 'Colossal',
  'booooooom.com': 'Booooooom',
}

const CATEGORY_IDS: Record<InspirationRegion, Record<InspirationCategoryId, string[]>> = {
  domestic: {
    filmMotion: ['xinpianchang.com', 'bilibili.com', 'douyin.com', 'movie.douban.com', 'tvcbook.com', 'campaign.nowness.cn', 'cinehello.com', 'manamana.net', 'promonews.tv', 'shotdeck.com', 'site.frameset.app'],
    visualDesign: ['xiaohongshu.com', 'zcool.com.cn', 'huaban.com', 'cnu.cc', 'are.na', 'design360.cn', 'hiiibrand.com', 'gtn9.com', 'ui.cn', 'uisdc.com', 'hao.uisdc.com'],
    brandCreative: ['weibo.com', 'd-arts.cn', 'digitaling.com', 'adquan.com', 'meihua.info', 'topys.cn', 'itsnicethat.com', 'underconsideration.com', 'thetype.com'],
    architectureProduct: ['dezeen.com', 'designboom.com', 'archdaily.cn', 'gooood.cn', 'designverse.com.cn', 'adstyle.com.cn', 'shejipi.com', 'puxiang.com'],
  },
  overseas: {
    filmMotion: ['film-grab.com', 'mubi.com', 'shot.cafe', 'flim.ai', 'eyecannndy.com', 'shotonwhat.com', 'theasc.com', 'directorslibrary.com', 'shots.net', 'lbbonline.com', 'directorsnotes.com', 'nowness.com', 'artofthetitle.com', 'motionographer.com', 'stashmedia.tv'],
    visualDesign: ['behance.net', 'artstation.com', 'pinterest.com', 'awwwards.com', 'cosmos.so', 'creativeboom.com', 'abduzeedo.com', 'siteinspire.com', 'savee.it', 'designspiration.com', 'thisiscolossal.com', 'booooooom.com'],
    brandCreative: ['the-brandidentity.com', 'bpando.org', 'thedieline.com', 'commarts.com', 'dandad.org', 'fontsinuse.com'],
    architectureProduct: ['archdaily.com', 'wallpaper.com', 'design-milk.com', 'core77.com', 'mobbin.com', 'godly.website', 'land-book.com'],
  },
}

function site(id: string, region: InspirationRegion, category: InspirationCategoryId): InspirationSite {
  const url = URLS[id]
  const title = TITLES[id]
  if (!url || !title) throw new Error(`missing inspiration site: ${id}`)
  return { id, title, url, region, category }
}

export const BROWSER_INSPIRATION_SITES: InspirationSite[] = (['domestic', 'overseas'] as const).flatMap(region =>
  INSPIRATION_CATEGORY_ORDER.flatMap(category => CATEGORY_IDS[region][category].map(id => site(id, region, category))),
)

export function inspirationRegion(language: string | undefined): InspirationRegion {
  return (language ?? '').toLowerCase().startsWith('zh') ? 'domestic' : 'overseas'
}

export const INSPIRATION_VISIBLE_COUNT = 5

const INSPIRATION_LOGOS: Record<string, string> = {
  'abduzeedo.com': 'abduzeedo.com.ico',
  'adquan.com': 'adquan.com.ico',
  'adstyle.com.cn': 'adstyle.com.cn.ico',
  'archdaily.cn': 'archdaily.cn.png',
  'archdaily.com': 'archdaily.com.png',
  'are.na': 'are.na.ico',
  'artofthetitle.com': 'artofthetitle.com.png',
  'artstation.com': 'artstation.com.ico',
  'awwwards.com': 'awwwards.com.ico',
  'behance.net': 'behance.net.png',
  'bilibili.com': 'bilibili.com.ico',
  'booooooom.com': 'booooooom.com.ico',
  'bpando.org': 'bpando.org.png',
  'campaign.nowness.cn': 'campaign.nowness.cn.ico',
  'cinehello.com': 'cinehello.com.ico',
  'cnu.cc': 'cnu.cc.ico',
  'commarts.com': 'commarts.com.ico',
  'core77.com': 'core77.com.ico',
  'cosmos.so': 'cosmos.so.png',
  'creativeboom.com': 'creativeboom.com.ico',
  'd-arts.cn': 'd-arts.cn.ico',
  'dandad.org': 'dandad.org.ico',
  'design-milk.com': 'design-milk.com.ico',
  'design360.cn': 'design360.cn.png',
  'designboom.com': 'designboom.com.ico',
  'designspiration.com': 'designspiration.com.ico',
  'designverse.com.cn': 'designverse.com.cn.png',
  'dezeen.com': 'dezeen.com.png',
  'digitaling.com': 'digitaling.com.ico',
  'directorslibrary.com': 'directorslibrary.com.png',
  'directorsnotes.com': 'directorsnotes.com.png',
  'douyin.com': 'douyin.com.ico',
  'eyecannndy.com': 'eyecannndy.com.png',
  'film-grab.com': 'film-grab.com.png',
  'flim.ai': 'flim.ai.png',
  'fontsinuse.com': 'fontsinuse.com.ico',
  'godly.website': 'godly.website.png',
  'gooood.cn': 'gooood.cn.ico',
  'gtn9.com': 'gtn9.com.png',
  'hao.uisdc.com': 'hao.uisdc.com.ico',
  'hiiibrand.com': 'hiiibrand.com.png',
  'huaban.com': 'huaban.com.png',
  'itsnicethat.com': 'itsnicethat.com.ico',
  'land-book.com': 'land-book.com.ico',
  'lbbonline.com': 'lbbonline.com.ico',
  'manamana.net': 'manamana.net.jpg',
  'meihua.info': 'meihua.info.ico',
  'mobbin.com': 'mobbin.com.ico',
  'motionographer.com': 'motionographer.com.png',
  'movie.douban.com': 'movie.douban.com.ico',
  'mubi.com': 'mubi.com.ico',
  'nowness.com': 'nowness.com.ico',
  'pinterest.com': 'pinterest.com.png',
  'promonews.tv': 'promonews.tv.png',
  'puxiang.com': 'puxiang.com.ico',
  'savee.it': 'savee.it.ico',
  'shejipi.com': 'shejipi.com.ico',
  'shot.cafe': 'shot.cafe.png',
  'shotdeck.com': 'shotdeck.com.png',
  'shotonwhat.com': 'shotonwhat.com.ico',
  'shots.net': 'shots.net.png',
  'site.frameset.app': 'site.frameset.app.png',
  'siteinspire.com': 'siteinspire.com.png',
  'stashmedia.tv': 'stashmedia.tv.png',
  'the-brandidentity.com': 'the-brandidentity.com.png',
  'theasc.com': 'theasc.com.png',
  'thedieline.com': 'thedieline.com.png',
  'thetype.com': 'thetype.com.ico',
  'thisiscolossal.com': 'thisiscolossal.com.ico',
  'topys.cn': 'topys.cn.ico',
  'tvcbook.com': 'tvcbook.com.png',
  'ui.cn': 'ui.cn.png',
  'uisdc.com': 'uisdc.com.ico',
  'underconsideration.com': 'underconsideration.com.png',
  'wallpaper.com': 'wallpaper.com.png',
  'weibo.com': 'weibo.com.ico',
  'xiaohongshu.com': 'xiaohongshu.com.ico',
  'xinpianchang.com': 'xinpianchang.com.ico',
  'zcool.com.cn': 'zcool.com.cn.png',
}

export function inspirationSites(region: InspirationRegion, category?: InspirationCategoryId): InspirationSite[] {
  return BROWSER_INSPIRATION_SITES.filter(item => item.region === region && (category === undefined || item.category === category))
}

export function inspirationWindow(sites: InspirationSite[], offset: number, count = INSPIRATION_VISIBLE_COUNT): InspirationSite[] {
  if (sites.length === 0) return []
  const size = Math.min(count, sites.length)
  const start = ((offset % sites.length) + sites.length) % sites.length
  return Array.from({ length: size }, (_, index) => sites[(start + index) % sites.length]!)
}

export function inspirationLogo(id: string): string {
  const file = INSPIRATION_LOGOS[id]
  if (!file) throw new Error(`missing inspiration logo: ${id}`)
  return `/browser-sites/inspiration/${file}`
}

/** Logo 保留原色；透明白标及高亮色标用深底，其余用浅底，避免随界面主题消失。 */
export function inspirationLogoBackground(id: string): 'light' | 'dark' {
  return id === 'savee.it' || id === 'design360.cn' || id === 'stashmedia.tv' ? 'dark' : 'light'
}

export function inspirationSiteMark(title: string): string {
  return Array.from(title.trim())[0] ?? '?'
}
