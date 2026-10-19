/**
 * [INPUT]: 本机 Chromium、真实制作服务和画布持久化、原生问答及交互保存管道。
 * [OUTPUT]: 从来源初估到分镜采用的浏览器复跑报告、截图与磁盘状态；禁止付费生成。
 * [POS]: node apps/web/test/production-duration.browser.mjs；不连接原会话或真实账号。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionDurationSource } from '@monkeyai/protocol';
import { CanvasStore } from '../../design-provider/src/canvas/store.ts';
import { DesignCanvasService } from '../../design-provider/src/canvas/service.ts';
import { CanvasGenerationService } from '../../design-provider/src/canvas/generation.ts';
import { CanvasProductionService } from '../../design-provider/src/canvas/production.ts';
const require = createRequire(import.meta.url);
const { createServer } = require('vite');
const { chromium } = require('playwright');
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
    const { node: root } = await canvas.createText(sessionId, { x: 0, y: 0, content: '猫咪在厨房试探蓝碗，白猫转头后橘猫假装整理毛发。', title: '猫咪推理' });
    const forbidMedia = async () => { mediaCalls++; throw new Error('复跑禁止调用付费生成'); };
    const media = { generate: forbidMedia, edit: forbidMedia, generateVideo: forbidMedia };
    const makeProduction = () => new CanvasProductionService(canvas, new CanvasGenerationService(canvas, media, sessions, () => { }), sessions, () => { }, async () => [], async () => ({ model: 'isolated-video-model', video_config: { modes: ['image_to_video'], params: [{ name: 'aspect_ratio', type: 'string', choices: ['16:9'] }, { name: 'resolution', type: 'string', choices: ['720p'] }], defaults: {} } }));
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
    await call('initialize', target === undefined ? {} : { target_duration_ms: target }, target !== undefined);
    return { root, workspace, calls, call, revise, recommend, document, current, restart };
}
let active = await fixture();
const server = await createServer({
    root: web, configFile: join(web, 'vite.config.ts'), cacheDir: join(output, 'vite-cache'), logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    plugins: [{ name: 'duration-replay-isolated-backend', configureServer(vite) {
                vite.middlewares.use((request, response, next) => {
                    void (async () => {
                        const path = request.url?.split('?')[0];
                        if (path === '/duration-replay') {
                            response.setHeader('Content-Type', 'text/html; charset=utf-8');
                            response.end(await vite.transformIndexHtml('/duration-replay', '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/test/production-duration-preview.tsx"></script></body></html>'));
                            return;
                        }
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
let browser;
const report = [];
try {
    await server.listen();
    const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path));
    assert.ok(executablePath, '没有可用的本机 Chromium');
    browser = await chromium.launch({ executablePath, headless: true });
    for (const [name, width, target] of [['fresh-desktop', 1280, undefined], ['confirmed-mobile', 390, 61800]]) {
        if (target !== undefined)
            active = await fixture(target);
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (message.type() === 'error')
            errors.push(message.text()); });
        await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
        const base = server.resolvedUrls.local[0];
        await page.goto(new URL('/duration-replay', base).href);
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
        const question = active.current().production.confirmation.questions[0];
        assert.ok(question.question.length < 90);
        assert.doesNotMatch(question.question, /81\.6/, '内容预算只放详情，不与目标、建议片长同时堆在题干');
        await page.evaluate(() => window.productionReplay.showQuestion());
        await page.getByRole('radio', { name: '109.3 秒' }).click();
        assert.equal(await page.locator('details').getAttribute('open'), null);
        assert.equal(await page.getByText('完整剧本估时81.6秒，建议109.3秒以保留现有动作、观察与反应；不新增剧情。', { exact: true }).isVisible(), false);
        const visibleQuestion = await page.locator('[data-interaction="question"]').innerText();
        assert.doesNotMatch(visibleQuestion, /81\.6|当前目标不足以容纳完整内容/, '默认不重复预算或超载解释');
        assert.ok(visibleQuestion.length < 240);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '窄屏无横向溢出');
        await page.screenshot({ path: join(output, `${name}-duration.png`), fullPage: true });
        await page.getByRole('button', { name: '提交', exact: true }).click();
        await page.locator('[data-replay-idle]').waitFor();
        assert.equal(active.current().production.targetDurationMs, 109300);
        const scriptJob = active.current().production.jobs.find(job => job.kind === 'script');
        const saved = active.document().nodes.find(node => node.id === scriptJob.nodeId);
        assert.equal(saved.content, scriptContent.replace('61.8', '109.3'));
        for (let index = 0; index < 3; index++) {
            active.restart();
            const resumed = await active.call('read');
            assert.equal(resumed.state.stale, undefined);
            assert.deepEqual(resumed.state.timing.issues, []);
            assert.equal(resumed.recovery.duration_conflict, undefined);
            assert.equal(resumed.next_action.arguments.confirmation_kind, 'advance');
        }
        await active.revise('prepare_confirmation', { confirmation_kind: 'advance' });
        await page.evaluate(() => window.productionReplay.showQuestion());
        await page.getByRole('radio', { name: '确认采用并继续' }).click();
        await page.getByRole('button', { name: '提交', exact: true }).click();
        await page.locator('[data-replay-idle]').waitFor();
        assert.equal(active.current().production.stage, 'storyboard');
        assert.equal(active.current().production.scriptSnapshot, saved.content);
        await active.revise('write', { job_id: 'assets', content: '# 视觉设定\n橘猫、白猫、蓝碗和厨房；保持角色位置与道具一致。' });
        const durations = [12000, 10000, 13000, 11000, 12000, 12000, 10000, 13000, 10000, 6300];
        const shots = durations.map((durationMs, index) => ({ id: `shot-${index + 1}`, kind: 'storyboard', title: `分镜 ${index + 1}`, durationMs, order: index + 1, dependsOn: ['plan'] }));
        await active.revise('plan', { sealed: true, jobs: shots });
        await active.revise('write', { job_id: 'plan', content: '# 导演计划\n按完整内容安排观察、试探、转头和对视；片长109.3秒，保留已有反应与交接。' });
        for (const shot of shots) {
            const content = `# ${shot.title}\n时长：${shot.durationMs / 1000} 秒\n橘猫观察白猫和蓝碗，完成试探动作与视线反应。`;
            await active.revise('write', { job_id: shot.id, content, timing: { events: [{ kind: 'action', startMs: 0, endMs: shot.durationMs, description: '完成当前观察、试探与反应', basis: '隔离流程测试的完整镜内事件预算，不代表实测' }] } });
            await active.revise('review_timing', { job_id: shot.id, expected_content: content, passed: true, notes: '隔离复跑验证持久化预算完整覆盖镜长；不代表真实表演验收。' });
        }
        const finalStoryboard = await active.call('read');
        assert.deepEqual(finalStoryboard.state.timing.issues, []);
        assert.equal(finalStoryboard.next_action.arguments.confirmation_kind, 'advance');
        await active.revise('prepare_confirmation', { confirmation_kind: 'advance' });
        await page.evaluate(() => window.productionReplay.showQuestion());
        await page.getByRole('radio', { name: '确认采用并继续' }).click();
        await page.getByRole('button', { name: '提交', exact: true }).click();
        await page.locator('[data-replay-idle]').waitFor();
        active.restart();
        const final = await active.call('read');
        assert.equal(active.current().production.stage, 'film');
        assert.deepEqual(final.state.timing.issues, []);
        assert.equal(final.next_action.arguments.confirmation_kind, 'video_settings');
        const ui = await page.evaluate(() => window.productionReplay.inspect());
        assert.equal(ui.questionCount, 3, '只问一次片长，加剧本和分镜各一次采用确认');
        assert.deepEqual(ui.resumed.map((item) => item.header), ['目标片长', '稿件确认', '稿件确认']);
        assert.ok(ui.resumed.every((item) => item.targetDurationMs === 109300), '先保存实际片长再恢复问答');
        assert.equal(active.calls.filter(call => call.action === 'answer_confirmation' && call.user).length, 3);
        assert.deepEqual(errors, []);
        writeFileSync(join(output, `${name}-final.json`), JSON.stringify({ document: active.document(), read: final, ui: { questionCount: ui.questionCount, resumed: ui.resumed }, calls: active.calls }, null, 2));
        report.push({ scenario: name, width, initialTargetMs: target ?? null, confirmedTargetMs: 109300, durationQuestions: 1, restartChecks: 4, finalStage: 'film', nextConfirmation: 'video_settings', mediaCalls, browserErrors: errors });
        await page.close();
    }
    assert.equal(mediaCalls, 0);
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed: true, output, report }, null, 2));
}
finally {
    await browser?.close();
    await server.close();
}
