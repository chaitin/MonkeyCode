/**
 * [INPUT]: 依赖 mathjax-full 的 TeX 输入、SVG 输出与 liteAdaptor（不依赖 DOM）。
 * [OUTPUT]: 懒加载入口（ensureMathJax / isMathJaxReady / subscribeMathJax）与 renderTexToSvg。
 * [POS]: 公式排版与 SVG 归一化的唯一入口；解析层只保存 TeX 原文，排版成本留在这里。
 * [PROTOCOL]:
 *   1. mathjax-full 约 2.4 MB 源码，必须等第一次出现公式才 require：冷启动就加载
 *      会白白拖慢没有公式的会话，而大多数会话没有公式。
 *   2. 输出必须剥掉 <mjx-container>：SvgXml 只认自己注册过的标签，未知标签会被
 *      换成返回 null 的占位组件，连同里面的 <svg> 一起丢掉。
 *   3. 尺寸按 viewBox 自己算。MathJax 给的是 ex 单位，react-native-svg 解析不了；
 *      viewBox 的单位恰好是 1/1000 em，乘字号就是像素。
 *   4. 排版失败（缺花括号等）MathJax 不抛异常，而是画一个带 data-mjx-error 的
 *      错误块。这里识别出来返回 null，让调用方回退到源码，别把报错画给用户。
 */

/** 一次排版的结果，尺寸单位都是 1/1000 em。 */
export interface TexSvg {
  /** 去掉外层容器与尺寸属性的 <svg> 源码，可直接交给 SvgXml */
  xml: string;
  width: number;
  height: number;
  /** SVG 底边相对数学基线 y=0 的有符号距离，单位为 1/1000 em。 */
  depth: number;
}

type Convert = (tex: string, display: boolean) => TexSvg | null;

/** 排版结果缓存上限；公式通常很短，200 条足够覆盖一屏历史消息。 */
const CACHE_LIMIT = 200;

let convert: Convert | null = null;
let unavailable = false;
const listeners = new Set<() => void>();
const cache = new Map<string, TexSvg | null>();

export function isMathJaxReady(): boolean {
  return convert !== null;
}

/** 订阅「排版器已就绪」，供 useSyncExternalStore 触发一次重渲染。 */
export function subscribeMathJax(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 加载 MathJax，返回是否可用。
 *
 * 同步执行：排版本身也是同步的，包成 Promise 只会让首帧多一次空渲染。
 * 调用方放在 effect 里，把首次加载挪到首屏之后。
 */
export function ensureMathJax(): boolean {
  if (convert) return true;
  if (unavailable) return false;
  try {
    convert = createConverter();
  } catch {
    // 打包裁剪或平台不支持时保持源码显示，不让一条公式毁掉整条消息
    unavailable = true;
    return false;
  }
  listeners.forEach(listener => listener());
  return true;
}

/** 把 TeX 排成 SVG；未就绪或排版失败返回 null。 */
export function renderTexToSvg(tex: string, display: boolean): TexSvg | null {
  if (!ensureMathJax() || !convert) return null;
  const key = (display ? 'D' : 'I') + tex;
  const hit = cache.get(key);
  if (hit !== undefined) {
    // Map 保持插入序：命中后挪到队尾，队首就是最久未用的
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  let svg: TexSvg | null = null;
  try {
    svg = convert(tex, display);
  } catch {
    svg = null;
  }
  cache.set(key, svg);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
  return svg;
}

/** 清空排版缓存；测试与「退出登录后释放内存」时用。 */
export function clearTexCache(): void {
  cache.clear();
}

function createConverter(): Convert {
  const { mathjax } = require('mathjax-full/js/mathjax.js');
  const { TeX } = require('mathjax-full/js/input/tex.js');
  const { SVG } = require('mathjax-full/js/output/svg.js');
  const { liteAdaptor } = require('mathjax-full/js/adaptors/liteAdaptor.js');
  const { RegisterHTMLHandler } = require('mathjax-full/js/handlers/html.js');
  const { AllPackages } = require('mathjax-full/js/input/tex/AllPackages.js');

  // liteAdaptor 是 mathjax-full 自带的无 DOM 适配器：Hermes 没有 document，
  // 浏览器适配器会直接崩。
  const adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
  const tex = new TeX({ packages: AllPackages });
  // fontCache 'none'：字形内联成 <path>，输出里没有 <defs>/<use>。
  // react-native-svg 不必解析 id 引用，多条公式之间也不会撞 id。
  const svg = new SVG({ fontCache: 'none' });
  const doc = mathjax.document('', { InputJax: tex, OutputJax: svg });
  return (source, display) =>
    normalize(adaptor.outerHTML(doc.convert(source, { display })));
}

/**
 * 把 MathJax 的 HTML 输出收敛成 react-native-svg 能吃的形态。
 *
 * 只保留 <svg> 本身：外层 <mjx-container> 是 MathJax 的排版容器，SvgXml
 * 不认识这个标签，会把整棵子树丢掉。
 */
function normalize(html: string): TexSvg | null {
  // 排版失败时 MathJax 画的是错误块，不是公式；交给调用方回退源码
  if (html.includes('data-mjx-error')) return null;
  const start = html.indexOf('<svg');
  const end = html.lastIndexOf('</svg>');
  if (start < 0 || end < start) return null;
  const raw = html.slice(start, end + '</svg>'.length);
  const box = /viewBox="([^"]+)"/.exec(raw);
  if (!box) return null;
  const [, minY, width, height] = box[1].trim().split(/[\s,]+/).map(Number);
  if (![minY, width, height].every(Number.isFinite)) return null;
  if (width <= 0 || height <= 0) return null;
  const xml = raw
    // 尺寸由调用方按字号重算：ex 单位 react-native-svg 解析不了
    .replace(/^<svg[^>]*>/, tag =>
      tag
        .replace(/\swidth="[^"]*"/, '')
        .replace(/\sheight="[^"]*"/, '')
        .replace(/\sstyle="[^"]*"/, '')
        .replace(/\sxmlns(:xlink)?="[^"]*"/g, ''),
    )
    // data-* 只是 MathJax 的调试标记，SvgXml 会把未知属性透传给原生视图
    .replace(/\sdata-[a-z-]+="[^"]*"/g, '');
  return { xml, width, height, depth: minY + height };
}

