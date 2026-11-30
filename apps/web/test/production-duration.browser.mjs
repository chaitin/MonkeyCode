/**
 * [INPUT]: 本机 Chromium 或 Electron 22、对应桌面构建、真实制作服务和画布持久化、原生问答及交互保存管道。
 * [OUTPUT]: 验证法语输入的小数在英语下提交仍为同一片长。验证法语和阿语自定义片长以毫秒保存，会话保留输入原文。验证已选回答在跨语言查看估时明细后仍可保存。从来源初估到剧本采用及分镜完成的浏览器复跑报告、截图与磁盘状态；不进入旧成片阶段，禁止付费生成。
 * 核对确认来源冲突和保存回执缺失的十语提示、所选答案与实际读写次数。
 * [POS]: node apps/web/test/production-duration.browser.mjs；--electron22 使用兼容构建；不连接原会话或真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionDurationSource } from '@monkeyai/protocol';
import { buildWin7Css } from '../../../scripts/build-win7-css.mjs';
import { electronEnvironment } from '../../desktop/scripts/electron-environment.mjs';
import { CanvasStore } from '../../design-provider/src/canvas/store.ts';
import { DesignCanvasService } from '../../design-provider/src/canvas/service.ts';
import { CanvasGenerationService } from '../../design-provider/src/canvas/generation.ts';
import { CanvasProductionService } from '../../design-provider/src/canvas/production.ts';
const require = createRequire(import.meta.url);
const { build, preview } = require('vite');
const { chromium, _electron } = require('playwright');
const web = fileURLToPath(new URL('../', import.meta.url));
const output = mkdtempSync(join(tmpdir(), 'monkeyai-duration-replay-'));
const sessionId = 'duration-replay';
const scriptContent = '# 猫咪推理剧本\n目标时长：61.8 秒\n橘猫走入厨房，看见白猫守着蓝碗。橘猫绕到背后，观察白猫的视线，再把爪子伸向碗沿。白猫回头，橘猫缩爪假装整理毛发。两猫对视，最后一起看向蓝碗。';
const events = [
    { kind: 'action', startMs: 0, endMs: 20000, description: '橘猫入镜，观察白猫与蓝碗后绕到背后', basis: '按现有入镜、观察与绕行动作顺序安排' },
    { kind: 'pause', startMs: 20000, endMs: 32000, description: '橘猫停下观察白猫的视线', basis: '保留已有观察与判断，不增设剧情' },
    { kind: 'action', startMs: 32000, endMs: 48000, description: '橘猫试探伸爪，白猫回头', basis: '试探动作之后再接转头反应，不强行并行' },
    { kind: 'action', startMs: 48000, endMs: 65000, description: '橘猫缩爪，假装整理毛发', basis: '先收回爪子再完成已有掩饰动作' },
    { kind: 'reaction', startMs: 65000, endMs: 81600, description: '两猫对视，最后一起看向蓝碗', basis: '保留末尾现有对视与共同视线落点' },
];
let mediaCalls = 0;
async function fixture(target) {
    const workspace = mkdtempSync(join(output, 'workspace-'));
    const location = { workspace, canvasId: 'canvas' };
    const sessions = { context: async () => ({ cwd: workspace, payload: { canvasId: 'canvas', designType: 'video' } }) };
    let store = new CanvasStore();
    store.create(workspace, { id: 'canvas', title: '片长回归' });
    let canvas = new DesignCanvasService(sessions, store);
    let { node: root } = await canvas.createText(sessionId, { x: 0, y: 0, content: '猫咪在厨房试探蓝碗，白猫转头后橘猫假装整理毛发。', title: '猫咪推理' });
    const forbidMedia = async () => { mediaCalls++; throw new Error('复跑禁止调用付费生成'); };
    const media = { generate: forbidMedia, edit: forbidMedia, generateVideo: forbidMedia };
    const makeProduction = () => new CanvasProductionService(canvas, new CanvasGenerationService(canvas, media, sessions, () => { }), () => { });
    let production = makeProduction();
    const document = () => store.get(location);
    const current = () => document().nodes.find(node => node.id === root.id);
    const calls = [];
    const call = async (action, args = {}, user = false) => {
        assert.ok(!['run', 'compose', 'approve'].includes(action), '复跑不能触发生成、合成或素材授权');
        calls.push({ action, user });
        try {
            return await production.call(sessionId, { root_id: root.id, action, ...args }, user);
        }
        catch (error) {
            throw new Error(error.data?.reason ?? error.message);
        }
    };
    const revise = (action, args = {}) => {
        const sourceId = args.job_id === 'script' ? root.id : current().production.jobs.find(job => job.kind === 'script')?.nodeId;
        const source = document().nodes.find(node => node.id === sourceId);
        return call(action, { expected_revision: current().production.revision, ...(action === 'write' && source?.type === 'text' ? { expected_source_content: source.content } : {}), ...args });
    };
    const recommend = async (provisional = false) => {
        const source = productionDurationSource(current().production, document().nodes, current());
        return revise('recommend_duration', { expected_source_content: source.content, timing: { events: provisional ? [{ kind: 'action', startMs: 0, endMs: 60000, description: '来源故事的观察、试探、转头和反应', basis: '仅作来源初估，完整剧本尚未形成' }] : events }, recommended_duration_ms: provisional ? 61800 : 109300, notes: provisional ? '来源初估，仅供内部规划。' : '完整剧本估时81.6秒，建议109.3秒以保留现有动作、观察与反应；不新增剧情。' });
    };
    const restart = () => { store = new CanvasStore(); canvas = new DesignCanvasService(sessions, store); production = makeProduction(); };
    const initialized = await call('create_storyboards', { operation_id: 'storyboard-operation', expected_source_content: root.content });
    root = initialized.document.nodes.find(node => node.id === initialized.root_id);
    if (target !== undefined) await call('set_duration', { expected_revision: current().production.revision, target_duration_ms: target }, true);
    return { root, workspace, calls, call, revise, recommend, document, current, restart };
}
let active = await fixture();
const legacy = process.argv.includes('--electron22');
const entry = 'test/production-duration-preview.html';
const outDir = join(output, legacy ? 'dist-win7' : 'dist');
const config = { root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), mode: legacy ? 'win7' : 'production', logLevel: 'error' };
await build({ ...config, build: { outDir, cssCodeSplit: !legacy, reportCompressedSize: false, rollupOptions: { input: join(web, entry) } } });
if (legacy) await buildWin7Css(outDir, { reportFile: join(output, 'css.json'), pages: [entry] });
const server = await preview({
    ...config, build: { outDir }, preview: { host: '127.0.0.1', port: 0 },
    plugins: [{ name: 'duration-replay-isolated-backend', configurePreviewServer(vite) {
                vite.middlewares.use((request, response, next) => {
                    void (async () => {
                        const path = request.url?.split('?')[0];
                        if (path === '/duration-replay/bootstrap') {
                            response.setHeader('Content-Type', 'application/json');
                            response.end(JSON.stringify({ rootId: active.root.id }));
                            return;
                        }
                        if (path !== '/duration-replay/call') {
                            next();
                            return;
                        }
                        response.setHeader('Content-Type', 'application/json');
                        try {
                            assert.equal(request.method, 'POST');
                            let body = '';
                            for await (const chunk of request) {
                                body += chunk;
                                assert.ok(body.length < 100000);
                            }
                            const { tool, args } = JSON.parse(body);
                            assert.equal(args.sessionId, sessionId);
                            if (tool === 'canvas_get') {
                                response.end(JSON.stringify({ document: active.document() }));
                                return;
                            }
                            assert.equal(tool, 'canvas_production');
                            assert.equal(args.action, 'answer_confirmation', '界面只允许提交真实问题的回答');
                            const result = await active.call(args.action, args, true);
                            response.end(JSON.stringify(result));
                        }
                        catch (error) {
                            response.statusCode = 400;
                            response.end(JSON.stringify({ error: error.message }));
                        }
                    })().catch(next);
                });
            } }],
});
let browser, electron;
const report = [];
try {
    if (legacy) {
        const main = join(output, 'electron.cjs');
        writeFileSync(main, "const { app } = require('electron')\napp.setPath('userData', " + JSON.stringify(join(output, 'profile')) + ")\napp.on('window-all-closed', () => {})\napp.whenReady().then(() => app.dock?.hide())");
        const load = createRequire(new URL('../../desktop-win7/package.json', import.meta.url));
        electron = await _electron.launch({ executablePath: load('electron'), args: [main], env: electronEnvironment() });
    } else {
        const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path));
        assert.ok(executablePath, '没有可用的本机 Chromium');
        browser = await chromium.launch({ executablePath, headless: true });
    }
    async function newPage(width) {
        if (browser) return browser.newPage({ viewport: { width, height: 900 } });
        const created = electron.waitForEvent('window');
        await electron.evaluate(({ BrowserWindow }, width) => { new BrowserWindow({ width, height: 900, useContentSize: true, show: false, webPreferences: { backgroundThrottling: false } }).loadURL('about:blank'); }, width);
        return created;
    }
    for (const [name, width, target, inputLanguage, input, submitLanguage] of [
        ['fresh-desktop', 1280, undefined], ['confirmed-narrow-desktop', 390, 61800],
        ['custom-french', 540, 61800, 'fr-FR', '1 minute et 49,3 secondes'],
        ['custom-arabic', 540, 61800, 'ar', '١ دقيقة و٤٩٫٣ ثانية'],
        ['french-input-english-submit', 540, 61800, 'fr-FR', '109,300 s', 'en-US'],
    ]) {
        if (target !== undefined)
            active = await fixture(target);
        const page = await newPage(width);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error')
            errors.push(message.text()); });
        await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
        const base = server.resolvedUrls.local[0];
        await page.goto(new URL(entry, base).href);
        await page.locator('[data-replay-idle]').waitFor();
        await active.recommend(true);
        const initial = await active.call('read');
        assert.equal(initial.next_action.arguments.action, 'write');
        assert.equal(initial.recovery.user_action, undefined);
        assert.equal(active.current().production.confirmation, undefined);
        await assert.rejects(active.revise('prepare_confirmation', { confirmation_kind: 'duration' }), /production_duration_script_required/);
        assert.equal(await page.locator('[data-interaction="question"]').count(), 0);
        await active.revise('write', { job_id: 'script', content: scriptContent });
        await active.recommend();
        const before = await active.call('read');
        if (target !== undefined)
            assert.equal(before.recovery.duration_conflict.target_duration_ms, 61800);
        await active.revise('prepare_confirmation', { confirmation_kind: 'duration' });
        const questionId = active.current().production.confirmation.id;
        const question = active.current().production.confirmation.questions[0];
        assert.ok(question.question.length < 90);
        assert.doesNotMatch(question.question, /81\.6/, '内容预算只放详情，不与目标、建议片长同时堆在题干');
        const changeLanguage = async language => {
            await page.evaluate(language => window.productionReplay.setLocale(language), language);
            await page.waitForFunction(lang => document.documentElement.lang === lang, language);
        };
        const languages = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'es-419', 'fr-FR', 'de-DE', 'ru-RU', 'ar'];
        const endpoint = '**/duration-replay/call';
        const transport = [];
        let fault = name === 'fresh-desktop' ? 'ambiguous' : undefined;
        await page.route(endpoint, async route => {
            const { tool } = route.request().postDataJSON();
            transport.push(tool);
            if (tool === 'canvas_get' && fault === 'ambiguous') {
                const document = structuredClone(active.document());
                document.nodes.push({ ...document.nodes.find(node => node.id === active.root.id), id: 'second-storyboard' });
                return route.fulfill({ json: { document } });
            }
            if (tool === 'canvas_production' && fault === 'no-receipt') return route.fulfill({ json: { document: active.document() } });
            return route.continue();
        });
        await page.evaluate(() => window.productionReplay.showQuestion());
        if (fault === 'ambiguous') {
            const alert = page.getByRole('alert');
            await alert.waitFor();
            const count = transport.length;
            const messages = new Set();
            for (const language of languages) {
                await changeLanguage(language);
                const text = await alert.innerText();
                const action = await page.locator('.question-card-content > button').innerText();
                assert.ok(text.includes(action), language);
                messages.add(text);
            }
            assert.equal(messages.size, languages.length);
            assert.equal(transport.length, count);
            assert.equal(transport.includes('canvas_production'), false);
            fault = undefined;
            await changeLanguage('zh-CN');
            await alert.getByRole('button').click();
        }
        await page.getByRole('radio', { name: '109.3 秒' }).click();
        assert.equal(await page.locator('details').getAttribute('open'), null);
        assert.equal(await page.getByText('完整剧本估时81.6秒，建议109.3秒以保留现有动作、观察与反应；不新增剧情。', { exact: true }).isVisible(), false);
        const visibleQuestion = await page.locator('[data-interaction="question"]').innerText();
        assert.doesNotMatch(visibleQuestion, /81\.6|当前目标不足以容纳完整内容/, '默认不重复预算或超载解释');
        assert.ok(visibleQuestion.length < 240);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '窄屏无横向溢出');
        await page.screenshot({ path: join(output, `${name}-duration.png`), fullPage: true });
        const disclosure = page.locator('[data-production-duration-recommendation] summary');
        await disclosure.click();
        await disclosure.focus();
        const notes = active.current().production.durationRecommendation.notes;
        for (const language of ['zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'es-419', 'fr-FR', 'de-DE', 'ru-RU', 'ar']) {
            await changeLanguage(language);
            assert.equal(await disclosure.evaluate(el => el === document.activeElement && el.closest('details').open), true);
            const checked = page.getByRole('radio', { checked: true });
            assert.equal(await checked.count(), 1);
            const expectedSeconds = new Intl.NumberFormat(language).format(109.3);
            assert.ok((await checked.locator('..').innerText()).includes(expectedSeconds));
            assert.doesNotMatch(await page.locator('.question-title').innerText(), /是否采用|採用这个|放不下完整内容/);
            assert.equal(await page.getByText(notes, { exact: true }).isVisible(), true);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        }
        if (name === 'fresh-desktop') {
            fault = 'no-receipt';
            await changeLanguage('ja-JP');
            await page.locator('.question-submit').click();
            const alert = page.getByRole('alert');
            await alert.waitFor();
            assert.match(await alert.innerText(), /保存されたか確認できません/);
            const requests = transport.length;
            const messages = new Set();
            for (const language of languages) {
                await changeLanguage(language);
                messages.add(await alert.innerText());
                assert.equal(await page.getByRole('radio', { checked: true }).count(), 1);
            }
            assert.match(await alert.innerText(), /تُحفظ|حُفظت/);
            assert.equal(messages.size, languages.length);
            assert.equal(transport.length, requests);
            assert.equal(transport.filter(tool => tool === 'canvas_production').length, 1);
            assert.equal(active.current().production.confirmation.id, questionId);
            assert.deepEqual(await page.evaluate(() => window.productionReplay.inspect().resumed), []);
            fault = undefined;
        }
        if (input) {
            await changeLanguage(inputLanguage);
            await page.locator('.question-custom').fill(input);
            if (submitLanguage) {
                await changeLanguage(submitLanguage);
                assert.equal(await page.locator('.question-custom').inputValue(), input);
            }
        }
        await page.locator('.question-submit').click();
        await page.locator('[data-replay-idle]').waitFor();
        if (input) {
            assert.deepEqual(await page.evaluate(() => window.productionReplay.inspect().resumed[0].selected), [input]);
            await changeLanguage('ar');
        }
        assert.equal(active.current().production.targetDurationMs, 109300);
        const scriptJob = active.current().production.jobs.find(job => job.kind === 'script');
        const saved = active.document().nodes.find(node => node.id === scriptJob.nodeId);
        assert.equal(saved.content, scriptContent, '目标保存在分镜操作中，确认不重写已保存的剧本正文');
        for (let index = 0; index < 3; index++) {
            active.restart();
            const resumed = await active.call('read');
            assert.equal(resumed.state.stale, undefined);
            assert.deepEqual(resumed.state.timing.issues, []);
            assert.equal(resumed.recovery.duration_conflict, undefined);
            assert.equal(resumed.next_action.arguments.confirmation_kind, 'script_review');
        }
        await active.revise('prepare_confirmation', { confirmation_kind: 'script_review' });
        await page.evaluate(() => window.productionReplay.showQuestion());
        await page.getByRole('radio', { name: /اعتماد السيناريو/ }).click();
        assert.equal(await page.locator('pre').innerText(), scriptContent);
        assert.ok((await page.getByRole('radio', { checked: true }).locator('..').innerText()).includes('لا يشمل هذا الاعتماد إذنًا بتوليد صور أو فيديو'));
        await page.locator('.question-submit').click();
        await page.locator('[data-replay-idle]').waitFor();
        assert.equal(active.current().production.kind, 'storyboard');
        assert.equal(active.current().production.jobs.find(job => job.kind === 'script').adoptedContent, saved.content);
        await active.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫、白猫、蓝碗和厨房；保持角色位置与道具一致。' });
        const durations = [12000, 10000, 13000, 11000, 12000, 12000, 10000, 13000, 10000, 6300];
        const shots = durations.map((durationMs, index) => ({ id: `shot-${index + 1}`, kind: 'storyboard', title: `分镜 ${index + 1}`, durationMs, order: index + 1, dependsOn: ['assets'] }));
        await active.revise('plan', { sealed: true, jobs: shots });
        for (const shot of shots) {
            const content = `# ${shot.title}\n时长：${shot.durationMs / 1000} 秒\n橘猫观察白猫和蓝碗，完成试探动作与视线反应。`;
            await active.revise('write', { job_id: shot.id, content, timing: { events: [{ kind: 'action', startMs: 0, endMs: shot.durationMs, description: '完成当前观察、试探与反应', basis: '隔离流程测试的完整镜内事件预算，不代表实测' }] } });
            await active.revise('review_timing', { job_id: shot.id, expected_content: content, passed: true, notes: '隔离复跑验证持久化预算完整覆盖镜长；不代表真实表演验收。' });
        }
        const finalStoryboard = await active.call('read');
        assert.deepEqual(finalStoryboard.state.timing.issues, []);
        assert.equal(finalStoryboard.next_action, undefined);
        assert.ok(finalStoryboard.recovery.storyboard_complete);
        active.restart();
        const final = await active.call('read');
        assert.equal(active.current().production.kind, 'storyboard');
        assert.deepEqual(final.state.timing.issues, []);
        assert.equal(final.next_action, undefined);
        assert.ok(final.recovery.storyboard_complete);
        assert.equal(active.current().production.jobs.some(job => job.media), false);
        const ui = await page.evaluate(() => window.productionReplay.inspect());
        assert.equal(ui.questionCount, 2, '只问一次片长和一次剧本采用，不恢复统一推进或视频参数确认');
        assert.deepEqual(ui.resumed.map((item) => item.header), ['目标片长', '剧本采用']);
        assert.ok(ui.resumed.every((item) => item.targetDurationMs === 109300), '先保存实际片长再恢复问答');
        assert.equal(active.calls.filter(call => call.action === 'answer_confirmation' && call.user).length, 2);
        assert.deepEqual(errors, []);
        writeFileSync(join(output, `${name}-final.json`), JSON.stringify({ document: active.document(), read: final, ui: { questionCount: ui.questionCount, resumed: ui.resumed }, calls: active.calls }, null, 2));
        report.push({ scenario: name, width, initialTargetMs: target ?? null, confirmedTargetMs: 109300, durationQuestions: 1, restartChecks: 4, finalStage: 'storyboard', nextConfirmation: null, mediaCalls, browserErrors: errors });
        await page.close();
    }
    assert.equal(mediaCalls, 0);
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: true, renderer: legacy ? 'Electron 22' : 'Chromium', output, report }, null, 2));
}
finally {
    await electron?.close();
    await browser?.close();
    await new Promise(resolve => server.httpServer.close(resolve));
}
