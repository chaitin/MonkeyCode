/**
 * [INPUT]: 依赖静态示例文档、文件路径与修改前内容。
 * [OUTPUT]: 导出 DemoFile、demoFiles 和 coffeePreview；提供新增、修改、删除与未改动样本。
 * [POS]: 文件交互稿的数据边界；预览使用内嵌样式和图片，不读取真实工作区或远程资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export interface DemoFile {
  path: string
  kind: 'html' | 'svg' | 'markdown' | 'code'
  content: string
  previous?: string
  session?: boolean
  operation?: 'created' | 'updated' | 'deleted'
  size: string
  time: string
}

const brand = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><rect width="240" height="240" rx="58" fill="#eef0e5"/><path d="M44 157 94 75l31 47 26-38 47 73" fill="none" stroke="#41533c" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/><path d="M74 173h94" stroke="#41533c" stroke-width="7" stroke-linecap="round"/><circle cx="160" cy="59" r="11" fill="#c29b64"/></svg>'

const stylesheet = [
  ':root { --ink: #354b38; --paper: #f7f5ef; }',
  '* { box-sizing: border-box; }',
  'body { margin: 0; color: var(--ink); background: var(--paper);',
  '  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }',
  'header { padding: 28px 7%; display: flex; align-items: center; justify-content: space-between; }',
  '.brand { display: flex; align-items: center; gap: 12px; font-size: 16px; letter-spacing: 3px; }',
  '.brand img { width: 34px; border-radius: 9px; }',
  'nav { display: flex; gap: 22px; font-size: 11px; color: #75806f; }',
  'main { padding: 50px 7% 42px; display: grid; grid-template-columns: 1fr 1fr; gap: 20px; align-items: center; }',
  '.eyebrow { font-size: 10px; letter-spacing: 3px; color: #8b927d; }',
  'h1 { font-size: clamp(36px, 6vw, 66px); line-height: 1.45; font-weight: 500; letter-spacing: 4px; margin: 24px 0 18px; }',
  '.intro { font-size: 13px; line-height: 2; color: #7a8070; max-width: 270px; }',
  '.link { display: inline-block; padding: 12px 20px; border-radius: 30px; background: #354b38; color: #fff; font-size: 11px; margin-top: 28px; text-decoration: none; }',
  '.art { width: 100%; max-height: 360px; }',
  'footer { margin: 30px 7% 0; padding: 22px 0; border-top: 1px solid #dedfd3; display: flex; justify-content: space-between; font-size: 10px; color: #8b927d; letter-spacing: 1px; }',
  '@media (max-width: 480px) { main { padding-top: 28px; grid-template-columns: 1fr; } .art { max-height: 220px; } nav { gap: 10px; } }',
].join('\n')

const html = [
  '<!doctype html>',
  '<html lang="zh-CN">',
  '<head>',
  '  <meta charset="utf-8" />',
  '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
  '  <title>山野咖啡 · 让日常慢下来</title>',
  '  <link rel="stylesheet" href="styles.css" />',
  '</head>',
  '<body>',
  '  <header>',
  '    <div class="brand"><img src="assets/brand.svg" alt="" />山野咖啡</div>',
  '    <nav><span>我们的咖啡</span><span>山野故事</span></nav>',
  '  </header>',
  '  <main>',
  '    <section>',
  '      <p class="eyebrow">A LITTLE PAUSE, EVERY DAY.</p>',
  '      <h1>让日常，<br />慢下来。</h1>',
  '      <p class="intro">一杯好咖啡，一点山野气息。<br />把留白的时间，还给自己。</p>',
  '      <a class="link" href="#story">认识山野 ↗</a>',
  '    </section>',
  '    <svg class="art" viewBox="0 0 380 380" aria-label="山野与一杯咖啡">',
  '      <circle cx="195" cy="184" r="158" fill="#e7e9dc" />',
  '      <circle cx="285" cy="88" r="25" fill="#dbc3a0" />',
  '      <path d="M40 226 128 107l67 91 47-63 106 123H40Z" fill="#cad2bd" />',
  '      <path d="m50 258 70-87 60 81 58-60 96 86H50Z" fill="#a5b496" />',
  '      <ellipse cx="193" cy="310" rx="108" ry="18" fill="#798a6c" opacity=".18" />',
  '      <path d="M262 228h18c36 0 36 48 0 48h-22" fill="none" stroke="#fdfbf6" stroke-width="16" />',
  '      <path d="M123 210h143v59c0 54-143 54-143 0Z" fill="#fcfaf4" />',
  '      <ellipse cx="194" cy="211" rx="71" ry="17" fill="#e6dcc9" />',
  '      <ellipse cx="194" cy="212" rx="61" ry="11" fill="#735c44" />',
  '      <path d="M174 183c-17-24 12-26 0-48m32 45c-17-24 12-26 0-48" fill="none" stroke="#fcfaf4" stroke-width="5" stroke-linecap="round" />',
  '    </svg>',
  '  </main>',
  '  <footer id="story"><span>来自山野，回到日常。</span><span>EST. 2026 · SHANYE COFFEE</span></footer>',
  '</body>',
  '</html>',
].join('\n')

const brief = '# 山野咖啡 · 品牌简报\n\n## 品牌主张\n\n让日常慢下来，让好咖啡成为生活中的小小停顿。\n\n## 视觉方向\n\n- 温暖的米白色背景\n- 低饱和的植物绿\n- 克制的排版与充足留白\n\n## 交付内容\n\n品牌首页、标志与响应式样式。\n'
const readme = '# 山野咖啡\n\n一个关于咖啡与慢生活的品牌页面。\n\n## 项目结构\n\n- index.html：品牌首页\n- styles.css：页面样式\n- assets/：品牌素材\n- docs/：项目文档\n\n## 预览\n\n在浏览器打开 index.html。\n'

export const demoFiles: DemoFile[] = [
  { path: 'index.html', kind: 'html', content: html, previous: html.replace('让日常，<br />慢下来。', '在城市里，<br />遇见山野。').replace('把留白的时间，还给自己。', '开启一天的好心情。'), session: true, operation: 'updated', size: '2.6 KB', time: '14:32' },
  { path: 'styles.css', kind: 'code', content: stylesheet, previous: stylesheet.replace('#354b38', '#263d48').replace('#f7f5ef', '#ffffff'), session: true, operation: 'updated', size: '1.8 KB', time: '14:32' },
  { path: 'assets/brand.svg', kind: 'svg', content: brand, previous: '', session: true, operation: 'created', size: '426 B', time: '14:31' },
  { path: 'docs/brief.md', kind: 'markdown', content: brief, previous: brief.replace('温暖的米白色背景', '纯白色背景').replace('低饱和的植物绿', '冷调蓝灰色'), operation: 'updated', size: '324 B', time: '14:05' },
  { path: 'docs/old-draft.md', kind: 'markdown', content: '', previous: '# 旧版首页草稿\n\n标题：在城市里，遇见山野。\n配色：蓝灰色与纯白。\n\n这份草稿已由品牌简报替代。\n', operation: 'deleted', size: '138 B', time: '14:02' },
  { path: 'README.md', kind: 'markdown', content: readme, size: '280 B', time: '昨天' },
]

export const coffeePreview = html
  .replace('<link rel="stylesheet" href="styles.css" />', '<style>' + stylesheet + '</style>')
  .replace('src="assets/brand.svg"', 'src="data:image/svg+xml,' + encodeURIComponent(brand) + '"')
