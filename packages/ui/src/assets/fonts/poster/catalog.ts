export type PosterFontCategory = 'sans' | 'serif' | 'cjk-display' | 'handwriting' | 'latin-display'

export interface PosterFont {
  family: string
  label: string
  category: PosterFontCategory
  script: 'cjk' | 'latin' | 'mixed'
}

/**
 * Stable catalog for poster/font pickers. CSS registration lives in poster-fonts.css.
 * 顺序即选择器顺序：先列支持汉字的字族（script 为 cjk/mixed），再列仅拉丁字族，
 * 这样不依赖组件再做二次排序也能保持“中文一组、英文一组”。
 */
export const POSTER_FONTS: readonly PosterFont[] = [
  { family: 'MiSans VF', label: 'MiSans', category: 'sans', script: 'mixed' },
  { family: 'Noto Serif SC', label: '思源宋体 / Noto Serif SC', category: 'serif', script: 'mixed' },
  { family: 'Smiley Sans', label: '得意黑 Smiley Sans', category: 'cjk-display', script: 'cjk' },
  { family: 'Alimama DongFangDaKai', label: '阿里妈妈东方大楷', category: 'cjk-display', script: 'cjk' },
  { family: 'ZCOOL KuaiLe', label: '站酷快乐体', category: 'cjk-display', script: 'cjk' },
  { family: 'ZCOOL QingKe HuangYou', label: '站酷庆科黄油体', category: 'cjk-display', script: 'cjk' },
  { family: 'ZCOOL XiaoWei', label: '站酷小薇体', category: 'cjk-display', script: 'cjk' },
  { family: 'LXGW WenKai Lite', label: '霞鹜文楷', category: 'serif', script: 'cjk' },
  { family: 'LXGW Marker Gothic', label: '霞鹜漫黑', category: 'handwriting', script: 'cjk' },
  { family: 'Ma Shan Zheng', label: '马善政毛笔楷书', category: 'handwriting', script: 'cjk' },
  { family: 'Liu Jian Mao Cao', label: '刘建毛草', category: 'handwriting', script: 'cjk' },
  { family: 'Zhi Mang Xing', label: '志莽行书', category: 'handwriting', script: 'cjk' },
  { family: 'Long Cang', label: '龙藏体', category: 'handwriting', script: 'cjk' },
  { family: 'Bebas Neue', label: 'Bebas Neue', category: 'latin-display', script: 'latin' },
  { family: 'Anton', label: 'Anton', category: 'latin-display', script: 'latin' },
  { family: 'Oswald', label: 'Oswald', category: 'latin-display', script: 'latin' },
  { family: 'Archivo Black', label: 'Archivo Black', category: 'latin-display', script: 'latin' },
  { family: 'Righteous', label: 'Righteous', category: 'latin-display', script: 'latin' },
  { family: 'Bangers', label: 'Bangers', category: 'latin-display', script: 'latin' },
  { family: 'Abril Fatface', label: 'Abril Fatface', category: 'latin-display', script: 'latin' },
  { family: 'Playfair Display', label: 'Playfair Display', category: 'serif', script: 'latin' },
  { family: 'DM Serif Display', label: 'DM Serif Display', category: 'serif', script: 'latin' },
  { family: 'Pacifico', label: 'Pacifico', category: 'handwriting', script: 'latin' },
  { family: 'Lobster', label: 'Lobster', category: 'handwriting', script: 'latin' },
  { family: 'Caveat', label: 'Caveat', category: 'handwriting', script: 'latin' },
] as const
