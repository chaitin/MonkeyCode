/**
 * [INPUT]: 依赖真实 JSON 展示转换、工具记录提取与差异行解析。
 * [OUTPUT]: 验证文件类型和语法高亮文本保真、明暗主题和大文件降级，以及排版不改变字面值、写入不伪造基线、补丁只展示当前文件，以及差异行号。
 * [POS]: 文件工作区正文的语义回归；几何与交互由 workspace-files 和浏览器验收覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileType } from '../src/shared/file-type.ts'
import { formatFileJson } from '../src/features/workspace/file-source.ts'
import { createSourceLoader } from './helpers/load-source.ts'
const loader = createSourceLoader({})
const { sessionFileChange, diffLines } = loader.load(loader.source('features/workspace/file-change.ts'))

test('JSON formatting preserves numeric precision, escapes, duplicate keys and original key order', () => {
  const raw = '{"n":900719925474099312345,"text":"a\\n\\\"b","x":1e+99,"same":1,"same":2,"empty":{},"items":[]}'
  const pretty = formatFileJson(raw)!
  assert.ok(pretty.includes('900719925474099312345'))
  assert.ok(pretty.includes('1e+99'))
  assert.ok(pretty.includes('"text": "a\\n\\\"b"'))
  assert.ok(pretty.includes('"same": 1,\n  "same": 2'))
  assert.ok(pretty.includes('"empty": {}'))
  assert.deepEqual(JSON.parse(pretty), JSON.parse(raw))
  for (const value of ['broken', '{', '1', '['.repeat(42) + ']'.repeat(42), '["' + 'x'.repeat(500_000) + '"]']) assert.equal(formatFileJson(value), null)
})

test('session changes show only recorded writes and replacement fragments, never execution logs', () => {
  const base = { id: 'write', name: 'Write', status: 'completed', input: { content: '{"a":1}' }, output: 'Created file and internal diagnostics' }
  assert.deepEqual(sessionFileChange(base, '/tmp/a.json', '/project'), { kind: 'write', content: '{"a":1}' })
  assert.deepEqual(sessionFileChange({ ...base, status: 'failed' }, '/tmp/a.json', '/project'), { kind: 'unavailable' })
  const edits = [{ old_string: 'before', new_string: 'after', replace_all: true }]
  assert.deepEqual(sessionFileChange({ ...base, name: 'Edit', input: { edits } }, 'a.ts', '/project'), { kind: 'edit', edits: [{ before: 'before', after: 'after', all: true }] })
  assert.deepEqual(sessionFileChange({ ...base, name: 'Unknown' }, 'a.ts', '/project'), { kind: 'unavailable' })
})

test('multi-file patches select the requested path including renamed targets', () => {
  const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** Add File: b.ts\n+++ actual code\n*** Update File: old.ts\n*** Move to: new.ts\n@@\n-before\n+after\n*** End Patch'
  const call = { id: 'patch', name: 'apply_patch', status: 'completed', input: { patch } }
  const result = sessionFileChange(call, '/project/b.ts', '/project')
  assert.equal(result.content, '+++ actual code\n')
  assert.deepEqual(diffLines(result.content, false), [{ kind: 'add', text: '++ actual code', after: undefined }])
  assert.equal(sessionFileChange(call, '/project/new.ts', '/project').content, '@@\n-before\n+after')
  assert.equal(sessionFileChange(call, '/other/b.ts', '/project').kind, 'unavailable')
})

test('Git hunks preserve old and new line numbers without counting file headers', () => {
  const rows = diffLines('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -4,2 +7,2 @@\n same\n-old\n+new\n')
  assert.deepEqual(rows.slice(1), [{ text: 'same', kind: 'context', before: 4, after: 7 }, { text: 'old', kind: 'remove', before: 5 }, { text: 'new', kind: 'add', after: 8 }])
})


test('file types distinguish source, configuration, media and documents across platforms', () => {
  const samples = { 'src/App.tsx': ['code', 'tsx'], 'C:\\work\\main.py': ['code', 'python'], 'app.json5': ['config', 'json5'], '.env.local': ['config', 'dotenv'], Dockerfile: ['config', 'dockerfile'], 'picture.SVG': ['image', 'xml'], 'report.pdf': ['pdf', undefined], 'data.xlsx': ['sheet', undefined], 'archive.tar.gz': ['archive', undefined], 'sound.mp3': ['audio', undefined], 'clip.mp4': ['video', undefined], 'README.md': ['text', 'markdown'], 'unknown.bin': ['file', undefined] }
  for (const [path, [kind, language]] of Object.entries(samples)) assert.deepEqual(fileType(path), { kind, language }, path)
})

test('syntax tokens preserve complete source and adapt to the theme; large and unknown files stay plain', async () => {
  const syntax = createSourceLoader({ 'stream-diffs/pierre': await import('stream-diffs/pierre') })
  const { highlightFile } = syntax.load(syntax.source('features/workspace/file-highlight.ts'))
  for (const [path, content] of [['App.tsx', 'export const App = () => <b title="<script>">Hi</b>\n'], ['app.json5', '// comment\n{ count: 2, enabled: true }'], ['main.py', 'def hello(name):\n    return f"Hi {name}"\n']]) {
    const light = await highlightFile(content, path, false), dark = await highlightFile(content, path, true)
    assert.ok(light?.length, path)
    const original = (lines: any[]) => lines.map(line => line.map((token: any) => token.content).join('')).join('\n')
    assert.equal(original(light), content)
    assert.equal(original(dark), content)
    assert.notDeepEqual(light, dark, '浅色和深色使用不同的语法颜色')
  }
  assert.equal(await highlightFile('x'.repeat(200_001), 'main.ts', false), null)
  assert.equal(await highlightFile('hello', 'data.unknown', false), null)
  for (const [path, text] of [['common-lisp.lisp', '(defun greet () "hello")'], ['run', '#!/usr/bin/env python3\nprint("hello")'], ['CMakeLists.txt', 'set(NAME "hello")']]) {
    const tokens = (await highlightFile(text, path, false)).flat()
    assert.ok(new Set(tokens.map((token: { color?: string }) => token.color)).size > 1, path)
  }
})
