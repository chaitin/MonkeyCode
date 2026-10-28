/**
 * [INPUT]: 依赖官方 Electron、Root/终端原生探针、夹具摘要及可选安装目录。
 * [OUTPUT]: 汇总完整自动子集或仅原生终端结果，明确保留人工验收待办。
 * [POS]: Win7 验收调度器；绝不把 modern 模式或自动子集标记为完整验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { release } = require('node:os');
const { join, resolve } = require('node:path');
// 调度器跑在 Electron 的 Node 模式里：打过 asar 补丁的 fs 把官方包里的 default_app.asar 当成归档根目录，
// 直接读会报 ENOENT。完整性摘要要的是文件原始字节，改用 original-fs。
const kitFs = process.versions.electron ? require('original-fs') : require('node:fs');

let reportDirectory
try {
  const [appDirectory, reportRoot, ...flags] = process.argv.slice(2);
  if (!appDirectory || !reportRoot || flags.some(flag => !['--allow-modern', '--terminal-only'].includes(flag))) throw new Error('Expected app directory, report directory and optional --allow-modern/--terminal-only');
  const terminalOnly = flags.includes('--terminal-only');
  const win7 = process.platform === 'win32' && process.arch === 'x64' && /^6\.1\.7601(?:\.|$)/.test(release());
  if (process.platform !== 'win32' || (!win7 && !flags.includes('--allow-modern'))) throw new Error('Run on Windows 7 SP1 x64; --allow-modern only tests the acceptance program');
  const integrity = JSON.parse(readFileSync(join(__dirname, 'kit-integrity.json'), 'utf8'))
  for (const [name, sha256] of Object.entries(integrity.files)) if (createHash('sha256').update(kitFs.readFileSync(join(__dirname, name))).digest('hex') !== sha256) throw new Error('Acceptance kit checksum mismatch: ' + name)
  const executable = terminalOnly ? null : join(resolve(appDirectory), 'MonkeyAI Legacy.exe');
  const probe = join(__dirname, 'root-filesystem.exe');
  const fixture = join(__dirname, 'win7-installed-smoke.cjs');
  for (const file of [executable, probe, fixture].filter(Boolean)) if (!existsSync(file)) throw new Error('Missing acceptance input: ' + file);
  const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
  if (executable) {
    const electron = readFileSync(executable)
    const pe = require('./pe-file.cjs').inspectPe(electron)
    const code = pe.sections.filter(section => section.executable).map(section => ({ name:section.name,sha256:createHash('sha256').update(electron.subarray(section.raw,section.raw+section.size)).digest('hex') }))
    if (JSON.stringify(code)!==JSON.stringify(integrity.electronCode)) throw new Error('Installed Electron executable code does not match the official version')
  }
  const expected = JSON.parse(readFileSync(join(__dirname, 'root-filesystem.json'), 'utf8'));
  if (digest(probe) !== expected.sha256) throw new Error('Root probe does not match its build record');
  mkdirSync(reportRoot, { recursive: true });
  const directory = mkdtempSync(join(resolve(reportRoot), new Date().toISOString().replace(/[:.]/g, '-') + '-'));
  reportDirectory = directory
  const patches = execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo','-NoProfile','-NonInteractive','-Command','Get-WmiObject Win32_QuickFixEngineering | ForEach-Object { $_.HotFixID }'], {encoding:'utf8',timeout:30000,windowsHide:true}).trim().split(/\r?\n/)
  writeFileSync(join(directory, 'system-patches.json'),JSON.stringify({os:release(),patches},null,2)+'\n')
  const terminal = require('./win7-terminal-native.cjs').runTerminalNative(directory)
  if (!terminalOnly) {
    execFileSync(process.execPath, [fixture, resolve(appDirectory), join(directory, 'installed-runtime.json'), ...flags], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: 'inherit', timeout: 120000 });
    const rootResult = JSON.parse(execFileSync(probe, flags, { encoding: 'utf8', windowsHide: true, timeout: 60000 }));
    if (rootResult.ok !== true || (win7 && rootResult.win7 !== true)) throw new Error('Invalid root filesystem probe result');
    writeFileSync(join(directory, 'root-filesystem.json'), JSON.stringify(rootResult, null, 2) + '\n');
  }
  writeFileSync(join(directory, 'summary.json'), JSON.stringify({ schema: 1, scope: terminalOnly ? 'terminal-native-only' : 'installed-automatic-subset', automaticChecksPassed: true, terminal, win7, osVersion: release(), architecture: process.arch, probeVersions: process.versions, ...(executable ? { executableSha256: digest(executable), rootProbeSha256: digest(probe) } : {}), manualAcceptance: 'Pending W01-W15: installed GUI, complete Agent workflows, Office documents, IME/DPI, signed updates, enterprise network and long runs' }, null, 2) + '\n');
  console.log('Automatic checks passed; retain ' + directory + ' with the manual checklist.');
} catch (error) {
  if (reportDirectory) writeFileSync(join(reportDirectory, 'failure.json'), JSON.stringify({schema:1,automaticChecksPassed:false,error:String(error.stack)},null,2)+'\n')
  console.error(error.stack);
  process.exitCode = 1;
}
