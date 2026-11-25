// 将工作区锁定的 Web 端 xterm 资源打进移动包；WebView 无需联网加载脚本。
import { readFileSync, writeFileSync } from 'node:fs';
const read = path => readFileSync(new URL('../../apps/web/node_modules/@xterm/' + path, import.meta.url), 'utf8');
const script = path => read(path).split('//# sourceMappingURL=')[0];
writeFileSync(new URL('../src/terminal/xterm-assets.json', import.meta.url), JSON.stringify({
  licenses: [read('xterm/LICENSE'), read('addon-fit/LICENSE')],
  css: read('xterm/css/xterm.css'), js: script('xterm/lib/xterm.js'), fit: script('addon-fit/lib/addon-fit.js'),
}));
