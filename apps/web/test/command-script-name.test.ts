import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeTool, describeToolBatch } from '../src/entities/tool-call/presentation.ts'

test('只从真实执行目标展示脚本文件名，不泄露绝对路径', () => {
  for (const [command, expected] of [
    ['node scripts/build.mjs', 'build.mjs'],
    ['cd /repo && node "/repo/my scripts/build.mjs" --out result.js', 'build.mjs'],
    ['python3 -u scripts/export.py', 'export.py'],
    ['bash ./scripts/check.sh', 'check.sh'],
    ['powershell -NoProfile -File "C:\\private\\build.ps1"', 'build.ps1'],
    ['./scripts/build.mjs && node scripts/verify.cjs', 'build.mjs, verify.cjs'],
    ['node --no-warnings scripts/build.mjs', 'build.mjs'],
    ['deno run scripts/build.ts', 'build.ts'],
    ['bun run scripts/build.ts', 'build.ts'],
    ['echo build.mjs', undefined],
    ['cat scripts/build.mjs', undefined],
    ['node -e "console.log(\'build.mjs\')"', undefined],
    ['python -c "print(\'export.py\')"', undefined],
    ['node --require setup.cjs app.js', undefined],
    ['node "$SCRIPT.mjs"', undefined],
    ['echo "node build.mjs && node fake.mjs"', undefined],
    ['npm run build', undefined],
    ['node', undefined],
  ] as const) {
    const input = { command, description: '构建项目' }
    const before = structuredClone(input)
    const result = describeTool({ name: 'Bash', title: 'Bash', input })
    assert.equal(result.scriptName, expected, command)
    assert.deepEqual(input, before)
    assert.equal(result.target, undefined, '脚本名不变成文件导航')
  }
})

test('批次说明不能遮掉真实脚本名，后台命令同样展示', () => {
  const result = describeToolBatch([
    { id: 'first', name: 'Bash', title: 'Bash', status: 'completed', input: { command: 'node /private/build.mjs', description: '构建项目' } },
    { id: 'second', name: 'Bash', title: 'Bash', status: 'completed', input: { command: 'python /private/export.py', description: '导出结果', run_in_background: true } },
  ])
  assert.equal(result[0].summary, '构建项目 build.mjs')
  assert.equal(result[1].summary, '导出结果 export.py')
  assert.equal(result[1].action, 'commandBackground')
})
