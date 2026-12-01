/**
 * [INPUT]: 依赖 src/lib/latex 的懒加载与 SVG 归一化。
 * [OUTPUT]: 覆盖 MathJax 懒加载、SVG 归一化（去容器/去 ex 尺寸）、错误回退与缓存。
 * [POS]: 公式排版层的回归；Markdown 语法另见 markdown-parse.test.ts。
 * [PROTOCOL]: 只断言结构，不比对像素——字形来自 MathJax 的字体数据，版本升级会变。
 */

import {
  clearTexCache,
  ensureMathJax,
  isMathJaxReady,
  renderTexToSvg,
} from '../src/lib/latex';

describe('LaTeX 排版', () => {
  it('首次调用才加载 MathJax', () => {
    expect(isMathJaxReady()).toBe(false);
    expect(ensureMathJax()).toBe(true);
    expect(isMathJaxReady()).toBe(true);
  });

  it('把 TeX 排成 react-native-svg 能吃的 SVG', () => {
    const svg = renderTexToSvg('E = mc^2', false);
    expect(svg).not.toBeNull();
    // 外层容器必须去掉：SvgXml 不认识的标签会把整棵子树丢掉
    expect(svg!.xml.startsWith('<svg')).toBe(true);
    expect(svg!.xml).not.toContain('<mjx-container');
    expect(svg!.xml.endsWith('</svg>')).toBe(true);
    // ex 单位 react-native-svg 解析不了，尺寸交给调用方按字号算
    expect(svg!.xml).not.toMatch(/\swidth="/);
    expect(svg!.xml).not.toMatch(/\sheight="/);
    expect(svg!.xml).not.toMatch(/\sstyle="/);
    // 调试标记不往原生视图上透传
    expect(svg!.xml).not.toMatch(/\sdata-/);
    expect(svg!.width).toBeGreaterThan(0);
    expect(svg!.height).toBeGreaterThan(0);
  });

  it('块级公式把上下标排到符号上下，比行内高', () => {
    const inline = renderTexToSvg('\\sum_{i=1}^n', false);
    const display = renderTexToSvg('\\sum_{i=1}^n', true);
    expect(display!.height).toBeGreaterThan(inline!.height);
  });

  it('缺花括号时回退源码，不把 MathJax 的错误块画给用户', () => {
    expect(renderTexToSvg('\\frac{', false)).toBeNull();
  });

  it('同一公式命中缓存，返回同一个对象', () => {
    const first = renderTexToSvg('a^2+b^2', false);
    const second = renderTexToSvg('a^2+b^2', false);
    expect(second).toBe(first);
    // 行内与块级分开缓存：两者版面不同
    expect(renderTexToSvg('a^2+b^2', true)).not.toBe(first);
  });

  it('清空缓存后重新排版，结果一致', () => {
    const first = renderTexToSvg('\\sum_{i=1}^n i', true);
    clearTexCache();
    const again = renderTexToSvg('\\sum_{i=1}^n i', true);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});
