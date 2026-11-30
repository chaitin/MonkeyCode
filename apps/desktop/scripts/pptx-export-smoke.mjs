/**
 * [INPUT]: 依赖真实 Electron、桌面 PPTX 页面适配器、共享可编辑导出器、真实图片归一化操作及临时 HTML 样稿。
 * [OUTPUT]: 验证真实 PPTX 校验、十种生成语言的离线报告、跨语言缓存与批次修复；报告丢失/复检失败不丢资源依赖，未变产物直接预览，资源变化仍重导出。
 * [POS]: 可编辑交付文件的真实 Electron 冒烟；只使用临时工作区和 profile。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { electronEnvironment, electronSmokeArguments } from './electron-environment.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/main/pptx-export.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { fileName: 'pptx-export.cts', compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022 } }).outputText
const cacheSource = readFileSync(new URL('../src/main/pptx-delivery-cache.ts', import.meta.url), 'utf8')
const cacheCompiled = ts.transpileModule(cacheSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const validationCompiled = ts.transpileModule(readFileSync(new URL('../src/main/pptx-layout-validation.ts', import.meta.url), 'utf8'), { fileName: 'pptx-layout-validation.cts', compilerOptions: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022 } }).outputText
const checkCompiled = ts.transpileModule(readFileSync(new URL('../src/main/pptx-layout-check.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const desktopPath = fileURLToPath(new URL('../', import.meta.url))
const previewBinary = resolve(desktopPath, `resources/bin/${process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux'}-${process.arch}`, process.platform === 'win32' ? 'office-preview-server.exe' : 'office-preview-server')
const dir = mkdtempSync(join(tmpdir(), 'monkeyai-editable-pptx-'))
const entry = join(dir, 'main.cjs')
writeFileSync(entry, `
const assert = require('node:assert/strict');
const electron = require('electron');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { realpathSync } = require('node:fs');
const { inflateRawSync } = require('node:zlib');
const { app } = electron;
const projectRequire = require('node:module').createRequire(${JSON.stringify(join(desktopPath, 'package.json'))});
let previewProcess, previewEndpoint;
async function startPreview() {
  previewProcess = require('node:child_process').spawn(${JSON.stringify(previewBinary)}, ['pptx-smoke-token'], { env: { ...process.env, PREVIEW_PORT: '0', DISABLE_REMOTE_FONTS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  previewProcess.stderr.on('data', data => process.stderr.write(data));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('preview readiness timeout')), 20000);
    const lines = require('node:readline').createInterface({ input: previewProcess.stdout });
    lines.on('line', line => { try { const event = JSON.parse(line); if (event.event === 'ready') { clearTimeout(timer); lines.close(); previewEndpoint = { baseUrl: 'http://127.0.0.1:' + event.port, token: 'pptx-smoke-token' }; resolve(); } } catch {} });
    previewProcess.on('error', error => { clearTimeout(timer); reject(error); });
  });
}
const dir = realpathSync(${JSON.stringify(dir)});
app.setPath('userData', join(dir, 'profile'));
app.on('window-all-closed', () => {});
let renderWindows = 0, exportPasses = 0, layoutChecks = 0, failLayoutCheck = false;
class CountingWindow extends electron.BrowserWindow { constructor(options) { super(options); renderWindows++; const evaluate = this.webContents.executeJavaScript.bind(this.webContents); this.webContents.executeJavaScript = (code, ...args) => { if (code.includes('const blob = await window.domToPptx.exportToPptx')) exportPasses++; return evaluate(code, ...args); }; } }
const cacheModule = { exports: {} };
new Function('require', 'exports', 'module', ${JSON.stringify(cacheCompiled)})(id => id === '@monkeyai/protocol' ? { ErrorCode: { invalidPath: 'invalid_path' } } : require(id), cacheModule.exports, cacheModule);
const checkerModule = { exports: {} };
new Function('require', 'exports', 'module', ${JSON.stringify(checkCompiled)})(projectRequire, checkerModule.exports, checkerModule);
const validationModule = { exports: {} };
// ---- 本用例验证文件内容与版式，图片操作使用与正式 worker 相同的像素实现 ----
function imageModule(file, dependencies = {}) {
  const compiler = projectRequire('typescript');
  const source = require('node:fs').readFileSync(join(${JSON.stringify(desktopPath)}, 'src', file), 'utf8');
  const code = compiler.transpileModule(source, { compilerOptions: { module: compiler.ModuleKind.CommonJS, target: compiler.ScriptTarget.ES2022 } }).outputText;
  const fixture = { exports: {} };
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : projectRequire(id), fixture.exports, fixture);
  return fixture.exports;
}
const imageRequest = imageModule('image-worker/operations.ts', {
  '../main/preview-image': imageModule('main/preview-image.ts'),
  './protocol': imageModule('image-worker/protocol.ts'),
}).createImageOperations(async () => projectRequire('sharp'));
const images = { ensure: async () => assert.equal((await imageRequest({ type: 'probe' })).state, 'passed'), request: imageRequest };
const report = imageModule('main/pptx-layout-report.ts', { './pptx-report-copy': imageModule('main/pptx-report-copy.ts') });
const validationDependencies = { './pptx-layout-report': report, './prefs': { readPrefs: () => ({ locale: 'ja-JP' }) }, './locale': imageModule('main/locale.ts'), './image-worker': { desktopImages: () => images }, electron: { ...electron, BrowserWindow: CountingWindow }, './office-preview-server': { ensureOfficePreview: async () => previewEndpoint }, './pptx-layout-check': checkerModule.exports };
new Function('require', 'exports', 'module', ${JSON.stringify(validationCompiled)})(id => id in validationDependencies ? validationDependencies[id] : projectRequire(id), validationModule.exports, validationModule);
const dependencies = {
  electron: { ...electron, BrowserWindow: CountingWindow, app: { isPackaged: false, getAppPath: () => ${JSON.stringify(desktopPath)}, getVersion: () => app.getVersion() } },
  '@monkeyai/protocol': projectRequire('@monkeyai/protocol'),
  './ipc': { trustedWindow: () => ({}) }, './pptx-delivery-cache': cacheModule.exports, './pptx-layout-validation': { validatePptxLayout: input => { layoutChecks++; return failLayoutCheck ? Promise.reject(new Error('report-writing failure')) : validationModule.exports.validatePptxLayout(input); } },
};
function loadHost() {
  const moduleFixture = { exports: {} };
  new Function('require', 'exports', 'module', ${JSON.stringify(compiled)})(id => id in dependencies ? dependencies[id] : require(id), moduleFixture.exports, moduleFixture);
  return moduleFixture.exports;
}

function slideXml(bytes) {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, '输出必须是 PPTX ZIP');
  let offset = bytes.readUInt32LE(end + 16);
  const slides = [];
  for (let index = 0; index < bytes.readUInt16LE(end + 10); index++) {
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (/^ppt\\/slides\\/slide\\d+\\.xml$/.test(name)) {
      const local = bytes.readUInt32LE(offset + 42);
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const compressed = bytes.subarray(start, start + bytes.readUInt32LE(offset + 20));
      const xml = bytes.readUInt16LE(offset + 10) === 8 ? inflateRawSync(compressed) : compressed;
      slides.push(xml.toString('utf8'));
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return slides;
}

async function inspectReport(reportFile, validation, language) {
  const preview = new electron.BrowserWindow({ show: false, width: 540, webPreferences: { sandbox: true, contextIsolation: true, partition: 'pptx-report-offline' } });
  try {
    const networkRequests = [];
    preview.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, done) => {
      networkRequests.push(details.url);
      done({ cancel: true });
    });
    await preview.loadFile(reportFile);
    const reportView = await preview.webContents.executeJavaScript(\`({
      lang: document.documentElement.lang, direction: getComputedStyle(document.documentElement).direction,
      title: document.title, widthFits: document.documentElement.scrollWidth <= innerWidth,
      images: [...document.images].map(img => [img.getAttribute('src'), img.complete && img.naturalWidth > 0]),
      digest: document.querySelector('bdi').textContent
    })\`);
    assert.deepEqual(networkRequests, []);
    assert.equal(reportView.lang, language);
    assert.equal(reportView.direction, language === 'ar' ? 'rtl' : 'ltr');
    assert.ok(reportView.title.length > 0);
    if (language === 'ar') assert.ok(reportView.title.includes('تخطيط'));
    assert.ok(reportView.widthFits);
    assert.equal(reportView.digest, 'SHA-256: ' + validation.outputDigest);
    assert.deepEqual(reportView.images, ['1-source.png', '1-pptx.png', '2-source.png', '2-pptx.png'].map(src => [src, true]));
  } finally { preview.destroy(); }
}
app.whenReady().then(async () => {
  app.dock?.hide();
  await startPreview();
  const host = loadHost();
  const slides = [];
  await fs.writeFile(join(dir, 'theme.css'), 'h1{color:#123456}');
  await fs.writeFile(join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>');
  for (let index = 1; index <= 2; index++) {
    const artifact = join(dir, 'slide-' + index);
    await fs.mkdir(artifact);
    await fs.writeFile(join(artifact, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="../theme.css"><style>html,body{margin:0;width:1920px;height:1080px;background:white}.slide{width:1920px;height:1080px;position:relative}h1,p{position:absolute;margin:0;left:100px;font-family:Arial}h1{top:100px;font-size:64px}p{top:240px;font-size:32px}</style><section class="slide"><img src="../logo.svg" width="40" height="40"><h1>Editable slide ' + index + '</h1><p>Native text remains editable. 可编辑正文，保留中文。</p><div style="position:absolute;right:0;bottom:0;width:160px;height:80px;background:#2a6dbc"></div></section>');
    slides.push({ slide_index: index, artifact_path: artifact });
  }
  const manifestPath = '.monkeyai/design/deck/slide-manifest.json';
  const manifestFile = join(dir, manifestPath);
  await fs.mkdir(join(dir, '.monkeyai/design/deck'), { recursive: true });
  const manifest = JSON.stringify({ workspace: dir, slides });
  await fs.writeFile(manifestFile, manifest);
  const request = { manifestPath, outputPath: 'presentation.pptx', fileName: 'slides.pptx', saveDialog: false };
  const result = await host.exportSlideDeck({}, dir, { ...request, language: 'ar' });
  assert.equal(result.slideCount, 2);
  assert.equal(result.reused, false);
  assert.equal(result.validation.checkedSlides, 2, JSON.stringify(result.validation));
  assert.ok(['passed', 'warning'].includes(result.validation.status), JSON.stringify(result.validation));
  const reportFile = join(dir, result.validation.reportPath);
  await inspectReport(reportFile, result.validation, 'ar');
  const sourceImage = electron.nativeImage.createFromPath(join(require('node:path').dirname(reportFile), '1-source.png'));
  assert.deepEqual(sourceImage.getSize(), { width: 960, height: 540 });
  const corner = sourceImage.crop({ x: 945, y: 525, width: 1, height: 1 }).toBitmap();
  assert.ok(Math.abs(corner[1] - 109) < 5, '右下角的色块必须出现在原稿对照图中');

  assert.equal(exportPasses, 1, '一次整稿请求只能执行一次 PPTX 导出');
  const original = await fs.readFile(result.workspacePath);
  const xmlSlides = slideXml(original);
  assert.equal(xmlSlides.length, 2);
  for (const xml of xmlSlides) {
    assert.match(xml, /<p:sp>/, '必须保留独立文本形状');
    assert.match(xml, /<a:t>Editable slide [12]<\\/a:t>/, '标题不能变成图片');
    assert.match(xml, /<a:t>Native text remains editable\\. 可编辑正文，保留中文。<\\/a:t>/, '中英文正文必须保留为原生文字');
  }
  const firstWindows = renderWindows;
  const firstStat = await fs.stat(result.workspacePath);
  await fs.writeFile(manifestFile, manifest);
  await fs.writeFile(join(dir, 'slide-1/preview.png'), 'new thumbnail');
  for (const current of [host, loadHost()]) {
    const reused = await current.exportSlideDeck({}, dir, request);
    assert.equal(reused.validation.reportPath, result.validation.reportPath);
    assert.match(await fs.readFile(reportFile, 'utf8'), /lang="ar" dir="rtl"/);
    assert.equal(reused.reused, true, '未改内容及重载后必须复用');
    assert.equal((await current.exportSlideDeck({}, dir, { ...request, reuseExisting: true })).reused, true, '下载也复用同一交付文件');
    assert.equal(renderWindows, firstWindows, '复用不能启动离屏渲染器');
    assert.equal((await fs.stat(result.workspacePath)).mtimeMs, firstStat.mtimeMs);
    assert.deepEqual(await fs.readFile(result.workspacePath), original);
  }
  for (const [file, content] of [
    ['theme.css', 'h1{color:#654321}'],
    ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="blue"/></svg>'],
    ['slide-1/index.html', (await fs.readFile(join(dir, 'slide-1/index.html'), 'utf8')).replace('Editable slide 1', 'Updated slide 1')],
  ]) {
    await fs.writeFile(join(dir, file), content);
    const before = renderWindows;
    assert.equal((await host.exportSlideDeck({}, dir, { ...request, reuseExisting: true })).reused, false, file + ' 修改后不能盲目信任同名文件');
    assert.ok(renderWindows > before);
    assert.equal((await host.exportSlideDeck({}, dir, request)).reused, true);
  }
  assert.match(slideXml(await fs.readFile(result.workspacePath)).join(''), /<a:t>Updated slide 1<\\/a:t>/);
  const beforeBatch = exportPasses;
  for (const index of [1, 2]) {
    const file = join(dir, 'slide-' + index + '/index.html');
    await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('Native text remains editable.', 'All problem pages were fixed together.'));
    assert.equal(exportPasses, beforeBatch, '批量修复页面期间不能自动导出');
  }
  const batch = await host.exportSlideDeck({}, dir, request);
  assert.equal(exportPasses, beforeBatch + 1, '全部页面修改完成后，只重新导出整稿一次');
  assert.equal(batch.validation.checkedSlides, 2);
  assert.match(await fs.readFile(join(dir, batch.validation.reportPath), 'utf8'), /lang="ja-JP" dir="ltr"/);
  assert.ok(['passed', 'warning'].includes(batch.validation.status), JSON.stringify(batch.validation));
  const afterRepairWindows = renderWindows, afterRepairChecks = layoutChecks;
  const afterRepairStat = await fs.stat(result.workspacePath);
  const repairedBytes = await fs.readFile(result.workspacePath);
  assert.equal((await host.exportSlideDeck({}, dir, { ...request, reuseExisting: true })).reused, true);
  await fs.unlink(join(dir, batch.validation.reportPath));
  const withoutReport = await host.exportSlideDeck({}, dir, { ...request, reuseExisting: true });
  assert.equal(withoutReport.reused, true, '内部报告丢失不应让未变的 PPTX 重新生成');
  assert.equal(withoutReport.validation.status, 'unavailable', '报告缺失不能冒充检查通过');
  assert.equal(renderWindows, afterRepairWindows, '修复后的预览不创建导出或校验窗口');
  assert.equal(layoutChecks, afterRepairChecks, '预览不隐式重复校对');
  assert.equal(exportPasses, beforeBatch + 1);
  assert.equal((await fs.stat(result.workspacePath)).mtimeMs, afterRepairStat.mtimeMs);
  assert.deepEqual(await fs.readFile(result.workspacePath), repairedBytes);
  const rechecked = await host.exportSlideDeck({}, dir, request);
  assert.ok(['passed', 'warning'].includes(rechecked.validation.status));
  assert.equal(layoutChecks, afterRepairChecks + 1, '主动校对仍恢复完整检查');
  assert.equal(exportPasses, beforeBatch + 1, '只恢复报告不重复导出');
  failLayoutCheck = true;
  const changedPage = join(dir, 'slide-1/index.html');
  await fs.writeFile(changedPage, (await fs.readFile(changedPage, 'utf8')).replace('Updated slide 1', 'Generated despite check failure'));
  const unchecked = await host.exportSlideDeck({}, dir, request);
  assert.equal(unchecked.validation.status, 'unavailable');
  assert.match(slideXml(await fs.readFile(unchecked.workspacePath)).join(''), /Generated despite check failure/);
  const afterCheckFailure = exportPasses;
  const unavailableChecks = layoutChecks, unavailableWindows = renderWindows;
  const readonly = await host.exportSlideDeck({}, dir, { ...request, reuseExisting: true });
  assert.equal(readonly.reused, true);
  assert.equal(readonly.validation.status, 'unavailable');
  assert.equal(layoutChecks, unavailableChecks, '校验不可用时预览也不能反复复检');
  assert.equal(renderWindows, unavailableWindows);
  await host.exportSlideDeck({}, dir, request);
  assert.equal(exportPasses, afterCheckFailure, '检查失败不能导致无变化内容反复生成');
  failLayoutCheck = false;
  const recovered = await host.exportSlideDeck({}, dir, request);
  assert.equal(exportPasses, afterCheckFailure, '重新检查只能校验已有文件，不应重复生成');
  assert.ok(['passed', 'warning'].includes(recovered.validation.status), JSON.stringify(recovered.validation));
  await fs.unlink(join(dir, recovered.validation.reportPath));
  failLayoutCheck = true;
  for (const [file, content] of [
    ['theme.css', 'h1{color:#8a2be2}'],
    ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="green"/></svg>'],
  ]) {
    const beforeRecheck = exportPasses;
    const failedRecheck = await host.exportSlideDeck({}, dir, request);
    assert.equal(failedRecheck.reused, true);
    assert.equal(failedRecheck.validation.status, 'unavailable');
    assert.equal(exportPasses, beforeRecheck, '报告失效后复检失败不重复导出');
    await fs.writeFile(join(dir, file), content);
    const regenerated = await host.exportSlideDeck({}, dir, { ...request, reuseExisting: true });
    assert.equal(regenerated.reused, false, '提前失败的复检仍须保留 ' + file + ' 依赖，不能预览旧稿');
    assert.equal(exportPasses, beforeRecheck + 1);
    assert.equal(regenerated.validation.status, 'unavailable');
    if (file === 'theme.css') assert.match(slideXml(await fs.readFile(regenerated.workspacePath)).join(''), /8A2BE2/i, '实际原生文字必须应用修改后的 CSS 色值');
    const afterGenerationWindows = renderWindows, afterGenerationChecks = layoutChecks;
    assert.equal((await host.exportSlideDeck({}, dir, { ...request, reuseExisting: true })).reused, true);
    assert.equal(renderWindows, afterGenerationWindows);
    assert.equal(layoutChecks, afterGenerationChecks);
  }
  failLayoutCheck = false;
  const beforeRecovery = exportPasses;
  const resourceRecovered = await host.exportSlideDeck({}, dir, request);
  assert.ok(['passed', 'warning'].includes(resourceRecovered.validation.status));
  assert.equal(exportPasses, beforeRecovery, '服务恢复后只复检已有新产物');
  await fs.unlink(result.workspacePath);
  const lastExport = await host.exportSlideDeck({}, dir, request);
  assert.equal(lastExport.reused, false, '交付文件丢失时重新生成');
  const finalBytes = await fs.readFile(lastExport.workspacePath);
  const passes = exportPasses;
  let lastReport = lastExport.validation;
  const { DESKTOP_LOCALES } = projectRequire('@monkeyai/protocol/desktop-locale');
  for (const { value: language } of DESKTOP_LOCALES) {
    // ---- 在临时夹具中移开旧报告，主动复检同一份真实 PPTX ----
    const oldReport = join(dir, lastReport.reportPath);
    await fs.rename(oldReport, oldReport + '.snapshot');
    const current = await host.exportSlideDeck({}, dir, { ...request, language });
    assert.equal(current.reused, true);
    assert.deepEqual(current.validation, { ...lastExport.validation, reportPath: current.validation.reportPath });
    await inspectReport(join(dir, current.validation.reportPath), current.validation, language);
    lastReport = current.validation;
  }
  assert.equal(exportPasses, passes);
  assert.deepEqual(await fs.readFile(lastExport.workspacePath), finalBytes);
  console.log('可编辑 PPTX 冒烟通过：真实 Electron 与 Office 服务逐页检查可编辑产物，十语报告在断网窄窗显示全部对照图，逐语复检共用同一份文件；多页批量修改期间不导出，统一请求仅导出一次；检查异常仍保留可预览文件及资源依赖，CSS/图片修改不预览旧稿');
}).then(() => { previewProcess?.kill(); app.exit(0); }).catch(error => { console.error(error); previewProcess?.kill(); app.exit(1); });
`)

try {
  const child = spawn(require('electron'), electronSmokeArguments(entry), { env: electronEnvironment(), stdio: ['ignore', 'pipe', 'inherit'] })
  let stdout = ''
  child.stdout.on('data', data => { stdout += data; process.stdout.write(data) })
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
  try {
    const exitCode = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve) })
    assert.equal(exitCode, 0, 'Electron 导出进程必须正常完成')
    assert.match(stdout, /可编辑 PPTX 冒烟通过/, '必须完成文件和文本形状检查，不能提前退出')
  } finally { clearTimeout(timer) }
} finally { rmSync(dir, { recursive: true, force: true }) }
