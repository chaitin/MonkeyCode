/**
 * [INPUT]: 无外部依赖，纯色值常量。
 * [OUTPUT]: 深色 / 浅色两套调色板，键集合必须完全一致。
 * [POS]: 颜色的单一来源。`theme.ts` 只负责把 palette 组装成 Theme 对象。
 * [PROTOCOL]: 两套 palette 的键集合不一致会让 useStyles 缓存串色，
 *             由 tests/theme.test.ts 的键集合断言把关。改色值前先看 docs/UI-REFACTOR-PLAN.md §P0。
 */

/**
 * 调色板。
 *
 * 键名沿用了改造前的语义名（text/border/primary…），这样 24 个组件文件
 * 在 P0 只需要把样式工厂化，不用同步改键名——改键名的收益只是好看，
 * 代价是每个文件的每一行都要重读一遍。
 *
 * 原型令牌与旧键名的对应：
 *   fg / fg2 / fg3        → text / textSecondary / textMuted
 *   surface / surface2    → bgSubtle（卡片）/ bgPressed（按下）
 *   line / lineStrong     → border / borderStrong
 */
export interface Palette {
  /* 层次：背景 */
  bg: string;
  bgSubtle: string;
  /**
   * 输入框底色。
   *
   * 不能复用 bgSubtle：浅色主题里 bgSubtle 与 bg 同值（弹层面板要和页面同底），
   * 输入框直接落在页面背景上时会完全看不出来（反馈页的「问题描述」就是这样）。
   * 这一档比底色暗一点点，深色主题则沿用原来那层淡主色。
   */
  fieldBg: string;
  bgMuted: string;
  bgPressed: string;
  selected: string;
  /** 侧栏底色只带极淡主色；搜索框保持纯白或纯黑。 */
  sidebarBg: string;
  searchBg: string;
  /**
   * Markdown 表格底色（半透明，与执行过程卡片同一口径）。
   *
   * 表格是压在对话背景上的内容面，不能实心：铺了自定义背景图时
   * 一整块白/黑会把图切掉。表头与斑马纹在它之上再叠一层极淡的主色，
   * 行与列的分界只靠这一层 alpha 差，不画边框。
   */
  markdownTableBg: string;
  /** 表头叠色：在 markdownTableBg 之上的半透明主色。 */
  markdownTableHeader: string;
  /** 斑马纹叠色：比表头更淡，避免与表头抢注意力。 */
  markdownTableStripe: string;
  /** 引用块底色：半透明，让对话背景透出来（T33）。 */
  markdownQuoteBg: string;

  /**
   * 卡片面的底色。
   *
   * 卡片不画外边框：一块一块靠底色分层，与设备列表的卡片一致。
   * 去掉描边后深色下 #161616 与 #0a0a0a 的差别太小，卡片边界会糊掉，
   * 所以卡片比 bgSubtle 再亮一档（沿用原 bgPressed 的值）。
   */
  card: string;
  /**
   * 卡片内部行的按下态。
   *
   * 必须比 card 再深一档：卡片已经用了 bgPressed 的亮度，
   * 再用 bgPressed 做按下态就等于没有反馈。
   */
  cardPressed: string;

  /* 层次：文字 */
  text: string;
  textSecondary: string;
  textMuted: string;
  textFaint: string;

  /* 层次：线 */
  border: string;
  borderStrong: string;

  /**
   * 底部胶囊里「当前页」的半透明底。
   *
   * 液态玻璃的做法：选中项不是加边框、也不是把其它项压暗，而是铺一层
   * 与底色相反的半透明——深色下是白，浅色下是黑。它比描边更轻，
   * 又比单纯换字色更明确地指出「你在这里」。
   */
  dockActiveGlass: string;

  /**
   * 底部胶囊的底色（毛玻璃）。
   *
   * 半透明是必须的：胶囊靠 `backdropFilter` 模糊身后的内容，
   * 底色再刷满就会把模糊盖住，看起来还是块实心板。
   * 不支持 backdropFilter 的端会退化成这层半透明底，仍然能用。
   */
  dockGlass: string;

  /**
   * 开关组件的关态配色。
   *
   * 不能复用 bgPressed：深色下它（#1e1e1e）和卡片底（#161616）几乎同色，
   * 轨道会整块消失，只剩一个更黑的滑块，看上去像禁用。
   * 关态轨道要比卡片亮一档，滑块要比轨道更亮——这是系统开关的层次习惯。
   */
  switchTrack: string;
  switchThumb: string;

  /**
   * 深色浮层底（账号菜单、toast）。
   *
   * 这些组件内部固定用 onDark 那一组文字色，所以它们的底必须**始终是深的**，
   * 不能跟着当前主题变浅——浅色主题下若用了 bgPressed（近白），
   * 就会出现白字白底。深浅两种模式各给一个深色值，主题色只做一点染色。
   */
  overlay: string;
  /**
   * 卡片内部再叠一层的底（状态方块、小标签）。
   *
   * 统一用「卡片 + 主文字色 6%」算：深色主题里主文字是浅色所以变亮，
   * 浅色主题里主文字是深色所以变暗，不用在组件里判断 mode。
   */
  chipBg: string;
  /**
   * 浮在对话列表上的胶囊底（「加载更多历史消息」「收起执行过程」）。
   *
   * 必须不透明：它盖在滚动的正文上，半透明会与背后的字叠在一起。
   * 沿用改造前的纯黑 / 纯白。
   */
  floatingControlBg: string;

  /**
   * 执行过程卡片底（T33）。
   *
   * 半透明是必须的：对话可能铺了自定义背景图，实心卡片会把图整块盖住。
   * 深色下压一层黑、浅色下提一层白，靠明暗差区分卡片而不是靠不透明。
   */
  processCardBg: string;

  /* 主色 */
  primary: string;
  primaryForeground: string;
  primaryPressed: string;

  /* 语义：状态 */
  danger: string;
  dangerBg: string;
  warning: string;
  warningBg: string;
  success: string;
  successBg: string;
  info: string;
  infoBg: string;

  /**
   * 深色底上的文字。
   *
   * 改造后全应用是单层全屏，不再有「深色头部 + 白色纸面」的叠层，
   * 所以这一组在深色主题下与 text 系列同值；浅色主题下用于
   * 少数固定在深色卡片上的内容（如代码块）。保留键名是为了不动调用点。
   */
  onDark: string;
  onDarkMuted: string;
  onDarkFaint: string;
  onDarkSurface: string;
  onDarkBorder: string;

  /**
   * 代码语法着色。
   *
   * 只给 src/lib/highlight 归出的那几档用，不照搬 Prism 的几十种类型：
   * 颜色越多越像圣诞树，读代码时反而要花力气分辨哪些颜色有意义。
   * 恒定在代码底色（codeBg）上取对比度，两套色板都必须 ≥ 3:1。
   */
  syntaxComment: string;
  syntaxString: string;
  syntaxNumber: string;
  syntaxKeyword: string;
  syntaxType: string;
  syntaxFunction: string;
  syntaxTag: string;
  syntaxAttr: string;
  syntaxOperator: string;

  /* 兼容旧字段 */
  link: string;
  online: string;
  offline: string;
  codeBg: string;
  inlineCodeBg: string;
}

/**
 * 深色：原型主推的一套。
 *
 * 值直接取自 .monkeyai 原型 05/07 的 :root 令牌，不要按感觉微调——
 * 原型里底色 #0a0a0a、卡片 #161616 的层次差是刻意压小的。
 */
export const darkPalette: Palette = {
  bg: '#171a18',
  bgSubtle: '#161616',
  fieldBg: '#161616',
  bgMuted: '#0a0a0a',
  bgPressed: '#1e1e1e',
  selected: '#1e1e1e',
  sidebarBg: '#171a18',
  searchBg: '#000000',
  processCardBg: 'rgba(0,0,0,0.55)',
  floatingControlBg: '#000000',
  markdownTableBg: 'rgba(30,30,30,0.55)',
  markdownTableHeader: 'rgba(255,255,255,0.10)',
  markdownTableStripe: 'rgba(255,255,255,0.05)',
  markdownQuoteBg: 'rgba(255,255,255,0.06)',
  card: '#1e1e1e',
  cardPressed: '#272727',

  text: '#e9eee8',
  textSecondary: '#a3a3a3',
  textMuted: '#8f8f8f',
  textFaint: '#6b6b6b',

  border: 'rgba(255,255,255,0.09)',
  borderStrong: 'rgba(255,255,255,0.16)',
  dockActiveGlass: 'rgba(255,255,255,0.14)',
  dockGlass: 'rgba(28,28,30,0.68)',
  switchTrack: '#3a3a3c',
  switchThumb: '#f2f2f2',
  overlay: '#242424',
  chipBg: '#2a2a2a',

  primary: '#ededed',
  primaryForeground: '#0a0a0a',
  primaryPressed: '#ffffff',

  danger: '#e06c6b',
  dangerBg: 'rgba(224,108,107,0.12)',
  warning: '#d8a657',
  warningBg: 'rgba(216,166,87,0.12)',
  success: '#63b37a',
  successBg: 'rgba(99,179,122,0.10)',
  info: '#7aa2e0',
  infoBg: 'rgba(122,162,224,0.12)',

  onDark: '#ededed',
  onDarkMuted: 'rgba(237,237,237,0.62)',
  onDarkFaint: 'rgba(237,237,237,0.38)',
  onDarkSurface: 'rgba(255,255,255,0.08)',
  onDarkBorder: 'rgba(255,255,255,0.16)',

  // 语法色取自主推的九种主题色（见 ACCENTS）再压暗一档，避免涂成霓虹
  syntaxComment: '#7d7a72',
  syntaxString: '#a3c78f',
  syntaxNumber: '#d8a657',
  syntaxKeyword: '#a8aef0',
  syntaxType: '#7fc9c2',
  syntaxFunction: '#e0b189',
  syntaxTag: '#93b4f0',
  syntaxAttr: '#a9b8c9',
  syntaxOperator: '#9a9a94',

  link: '#ededed',
  online: '#63b37a',
  offline: '#6b6b6b',
  codeBg: '#000000',
  inlineCodeBg: '#1e1e1e',
};

/**
 * 浅色：暖白底 + 白卡片。
 *
 * 状态色按浅底压暗过，正文级对比度均 ≥ 4.5:1（tests/theme.test.ts 断言）。
 */
export const lightPalette: Palette = {
  bg: '#fdfdfc',
  bgSubtle: '#ffffff',
  fieldBg: '#f1efeb',
  bgMuted: '#faf9f7',
  bgPressed: '#f1efeb',
  selected: '#f1efeb',
  sidebarBg: '#fdfdfc',
  searchBg: '#ffffff',
  processCardBg: 'rgba(255,255,255,0.72)',
  floatingControlBg: '#ffffff',
  markdownTableBg: 'rgba(255,255,255,0.72)',
  markdownTableHeader: 'rgba(28,27,25,0.05)',
  markdownTableStripe: 'rgba(28,27,25,0.025)',
  markdownQuoteBg: 'rgba(28,27,25,0.05)',
  // 白卡在暖白底上差 5/255，去掉边框就看不见了；卡片改成一档暖灰
  card: '#f1efeb',
  cardPressed: '#e6e2da',

  text: '#242b27',
  textSecondary: '#5c5a56',
  textMuted: '#6b6862',
  textFaint: '#a6a29b',

  border: 'rgba(28,27,25,0.10)',
  borderStrong: 'rgba(28,27,25,0.18)',
  dockActiveGlass: 'rgba(28,27,25,0.08)',
  dockGlass: 'rgba(255,255,255,0.72)',
  switchTrack: '#dfdcd5',
  switchThumb: '#ffffff',
  overlay: '#1c1b19',
  chipBg: '#e8e5df',

  primary: '#1c1b19',
  primaryForeground: '#faf9f7',
  primaryPressed: '#3a3833',

  danger: '#a83f3c',
  dangerBg: '#fdf1f0',
  warning: '#8a6216',
  warningBg: '#fdf6e7',
  success: '#3d7550',
  successBg: '#eff6f1',
  info: '#2c5aa0',
  infoBg: '#eef3fb',

  onDark: '#faf9f7',
  onDarkMuted: 'rgba(250,249,247,0.62)',
  onDarkFaint: 'rgba(250,249,247,0.38)',
  onDarkSurface: 'rgba(255,255,255,0.10)',
  onDarkBorder: 'rgba(255,255,255,0.18)',

  // 浅底用同一批色相压暗，正文级对比度均 ≥ 4.5:1，注释略低但仍在 3:1 以上
  syntaxComment: '#84807a',
  syntaxString: '#3f6b45',
  syntaxNumber: '#8a6216',
  syntaxKeyword: '#5b3fa8',
  syntaxType: '#256b66',
  syntaxFunction: '#8a4b32',
  syntaxTag: '#2c5aa0',
  syntaxAttr: '#4a5f7a',
  syntaxOperator: '#6b6862',

  link: '#1c1b19',
  online: '#3d7550',
  offline: '#a6a29b',
  codeBg: '#ffffff',
  inlineCodeBg: '#f1efeb',
};

export type ThemeMode = 'follow' | 'light' | 'dark';
export type ResolvedMode = 'light' | 'dark';

/**
 * 主题色预设。只在 ink 之外提供备选，默认不启用。
 *
 * 色相取自原型的主推九色，但统一把饱和度拉到 70% 以上：
 * 低饱和的灰调放在深底上一眼分不出「陶土」「粉」，选色页就退化成九个灰点。
 * 深浅两版的明度各自反向取：深色版偏亮（在 #0a0a0a 上对比 ≥ 5.4:1），
 * 浅色版压暗（在 #faf9f7 上 ≥ 5:1），保证主按钮反白文字与正文都读得清。
 * 改值前跑 tests/theme.test.ts：饱和度下限与两套对比度都有断言。
 */
import { currentLocale, t } from '../i18n';
import { OEM, oemName } from '../oem';
import { accentButtonColors } from '@monkeyai/protocol/accent-contrast';

export const ACCENTS = {
  ink: { key: 'ink', dark: '#b7d6bc', light: '#356349' },
  clay: { key: 'clay', dark: '#ec8d65', light: '#993c15' },
  green: { key: 'green', dark: '#47e187', light: '#15793f' },
  teal: { key: 'teal', dark: '#37e6db', light: '#0c7971' },
  blue: { key: 'blue', dark: '#6a97f0', light: '#154dbc' },
  indigo: { key: 'indigo', dark: '#7579f0', light: '#191fcc' },
  violet: { key: 'violet', dark: '#a577ee', light: '#631fd1' },
  pink: { key: 'pink', dark: '#ef6ca7', light: '#af185c' },
  amber: { key: 'amber', dark: '#f0af47', light: '#89590b' },
} as const;

export type AccentName = keyof typeof ACCENTS;
/** 主题色的显示名；按当前语言取，所以是函数而不是写在 ACCENTS 里的字段。 */
export function accentName(accent: AccentName): string {
  if (accent === DEFAULT_ACCENT && OEM?.accent) return oemName(currentLocale());
  return t('palette.' + ACCENTS[accent].key);
}


export const DEFAULT_ACCENT: AccentName = 'ink';

/** 手机复用首个预设的偏好键，选择器和主题必须读取同一个色值。 */
export function presetColor(accent: AccentName, mode: ResolvedMode): string {
  return accent === DEFAULT_ACCENT && OEM?.accent ? OEM.accent : ACCENTS[accent][mode];
}

/* ---------------- 颜色计算 ---------------- */

interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** 解析 `#rgb` / `#rrggbb`；其它写法（rgba 等）返回 null，由调用方跳过。 */
function parseHex(value: string): Rgb | null {
  const text = value.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(text);
  if (short) {
    const [r, g, b] = short[1].split('');
    return {
      r: parseInt(`${r}${r}`, 16),
      g: parseInt(`${g}${g}`, 16),
      b: parseInt(`${b}${b}`, 16),
    };
  }
  const long = /^#([0-9a-f]{6})$/i.exec(text);
  if (!long) return null;
  return {
    r: parseInt(long[1].slice(0, 2), 16),
    g: parseInt(long[1].slice(2, 4), 16),
    b: parseInt(long[1].slice(4, 6), 16),
  };
}

/**
 * `#rrggbb` → 同色、指定透明度的 `rgba(...)`。
 *
 * 只给「要求透出背景」的表面用（引用块、执行过程卡片）。与 `mix` 相反：
 * 这里不做合成，把透明度交给渲染层，底下是背景图时才能真的透出来。
 */
export function withAlpha(color: string, alpha: number): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  const value = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb.r},${rgb.g},${rgb.b},${value})`;
}

function toHex({ r, g, b }: Rgb): string {
  const part = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

/**
 * 在 `bottom` 上叠 `top`，`ratio` 是 top 的占比（0–1）。
 *
 * 只处理十六进制：#rrggbb 与 rgba() 混在一起算没有意义，
 * 遇到解析不了的直接返回 bottom（宁可不变，也不要算出乱七八糟的颜色）。
 */
export function mix(bottom: string, top: string, ratio: number): string {
  const under = parseHex(bottom);
  const over = parseHex(top);
  if (!under || !over) return bottom;
  const r = Math.max(0, Math.min(1, ratio));
  return toHex({
    r: under.r + (over.r - under.r) * r,
    g: under.g + (over.g - under.g) * r,
    b: under.b + (over.b - under.b) * r,
  });
}

/**
 * 把主题色套到调色板上。
 *
 * 不只是换主色三件套：页面底色、面板底、卡片底、按下态都按「在底色上叠一点
 * 主题色」重新算出来。这样换一个主题色，整页的层次会跟着换色调，
 * 而不是只有按钮变绿、卡片还是那几档死灰色。
 *
 * 两个方向的差别：
 * - 深色：底色最深，往上叠主色提亮（叠得越多越亮）；
 * - 浅色：页面底是暖灰，卡片是白的，用「白色 + 少量主色」算出带色相的卡片。
 *
 * 层次数值与原型原本的灰阶差值大致对齐（深色约 6% / 9% / 14%），
 * 只是把灰换成主题色，所以对比度断言仍然成立。
 */
export function withAccent(
  palette: Palette,
  mode: ResolvedMode,
  accent: AccentName,
): Palette {
  // 预设只负责挑一个色值，层次全部交给 withPrimary 算
  return withPrimary(palette, mode, presetColor(accent, mode));
}

/**
 * 按「任意一个主色」重算整套表面。
 *
 * 与 withAccent 的分工：那个从九宫格里取色，这个只认色值本身。
 * 以后加调色盘（取色器、自定义 hex、从图片取色）时，直接把选中的颜色
 * 传进来即可，**不需要再改这份色板**——层次、前景色、按下态都是算出来的，
 * 没有一张写死的九色表参与。
 *
 * 传非十六进制（rgba / 颜色名）时 `mix` 会原样返回底色，界面退化成灰阶，
 * 不会崩：调色盘页面负责保证传进来的是 `#rrggbb`。
 */
export function withPrimary(
  palette: Palette,
  mode: ResolvedMode,
  primary: string,
): Palette {
  const dark = mode === 'dark';

  /*
    浅色：底色带主色、填充面是纯白。

    3% 是「白到几乎看不出染色、但仍随主题色走」的那一档：
    再低就完全退化成纯白底，看不出换过主题色；再高页面就发闷。
  */
  const bg = mix(palette.bg, primary, dark ? 0.02 : 0.03);
  // 暗色玻璃与卡片共用主题色相，不再盖一块固定的冷灰；保留原有 alpha。
  const dock =
    dark && primary.toLowerCase() !== ACCENTS.ink.dark
      ? parseHex(mix(palette.bg, primary, 0.12))
      : null;

  /*
    按下态：在所在表面上再叠 12% 主色。

    浅色主题里是带主色的一层染色——白卡按下去会泛出明显的主题色块，
    页面底按下去更深一档（底上已经有一层 5%）。不叠文字色：
    那会把按下态压成灰块，跟这套配色不搭；深色主题仍按明暗方向叠。
  */
  const pressOn = (surface: string): string =>
    dark ? mix(surface, palette.text, 0.12) : mix(surface, primary, 0.12);

  const card = dark ? mix(palette.bg, primary, 0.12) : '#ffffff';
  const button = OEM?.accent?.toLowerCase() === primary.toLowerCase() ? accentButtonColors(primary) : null;

  return {
    ...palette,
    // 表格与执行过程卡片同一口径：底是半透明卡片面，表头/斑马纹再叠淡主色
    markdownTableBg: withAlpha(card, dark ? 0.55 : 0.72),
    markdownTableHeader: withAlpha(primary, dark ? 0.1 : 0.05),
    markdownTableStripe: withAlpha(primary, dark ? 0.05 : 0.025),
    // 引用块与执行过程卡片一样保持半透明，叠在背景图上时仍能透出底图
    markdownQuoteBg: withAlpha(primary, dark ? 0.12 : 0.06),
    dockGlass: dock
      ? `rgba(${dock.r},${dock.g},${dock.b},0.68)`
      : palette.dockGlass,
    // 页面底也带极淡的主色，换色时整屏色调一致
    bg,
    // Dark underlay is deeper than the conversation; halve its theme tint.
    sidebarBg: dark
      ? mix(mix(palette.bg, '#000000', 0.5), primary, 0.015)
      : mix(palette.bg, primary, 0.03),
    searchBg: dark ? '#000000' : '#ffffff',
    bgMuted: bg,
    /*
      弹层面板直接用页面底色：弹窗打开时与主界面是同一片背景，
      里面的分组卡片才是白块，靠明暗差分开，不靠遮罩硬切。
    */
    bgSubtle: dark ? mix(palette.bg, primary, 0.08) : bg,
    /*
      输入框要比「当前页面底」再深/亮一档：浅色主题下 bgSubtle 与 bg 同值，
      直接复用会让输入框融进背景。从 bg 起算才能保证任何主色下都有色差。
    */
    fieldBg: dark
      ? mix(bg, primary, 0.06)
      : mix(bg, palette.text, 0.07),
    card: dark ? mix(palette.bg, primary, 0.12) : '#ffffff',
    bgPressed: dark ? mix(palette.bg, primary, 0.15) : pressOn(bg),
    cardPressed: dark
      ? pressOn(mix(palette.bg, primary, 0.12))
      : pressOn('#ffffff'),
    // 选中态要跟「按下」分开：按下是中性明暗变化，选中有主色
    selected: dark ? mix(card, primary, 0.32) : mix('#ffffff', primary, 0.14),
    // 深色浮层：浅色主题下也从近黑起算，只带一点主色，保证内部白字可读
    overlay: mix(dark ? palette.bg : '#1c1b19', primary, dark ? 0.1 : 0.12),
    chipBg: mix(dark ? palette.card : '#ffffff', palette.text, 0.06),
    primary: button?.fill ?? primary,
    link: primary,
    primaryPressed: button?.fill ?? primary,
    /*
      主色上的文字不能按「当前是深色还是浅色主题」猜。

      原来写死 `dark ? 黑字 : 白字`：预设表里深色主题的九个色都很亮，
      碰巧成立；一旦调色盘允许用户选一个深蓝，深色主题下就会得到
      「深蓝底 + 黑字」。改为按主色本身的亮度选黑或白，
      任意色值都读得清。
    */
    primaryForeground: button?.foreground ?? foregroundFor(primary),
  };
}

/**
 * 主色上该用黑字还是白字。
 *
 * 取两种候选里对比度更高的那个（WCAG 相对亮度），
 * 所以浅灰、荧光绿、深蓝、近黑都各自得到正确结果。
 */
export function foregroundFor(primary: string): string {
  const dark = '#0a0a0a';
  const light = '#faf9f7';
  return contrastRatio(primary, dark) >= contrastRatio(primary, light)
    ? dark
    : light;
}

/** WCAG 相对亮度；解析失败时按黑处理（返回 0）。 */
function relativeLuminance(color: string): number {
  const rgb = parseHex(color);
  if (!rgb) return 0;
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
  );
}

/** 对比度 (L1 + 0.05) / (L2 + 0.05)；两个都解析不了时返回 1。 */
export function contrastRatio(a: string, b: string): number {
  if (!parseHex(a) || !parseHex(b)) return 1;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
