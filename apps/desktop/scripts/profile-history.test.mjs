import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import ts from 'typescript'

test('按选定配置跨站导入网页，不读取其他配置或带口令的网址', t => {
  const root = mkdtempSync(join(tmpdir(),'history-import-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'Local State'),JSON.stringify({profile:{info_cache:{Default:{name:'工作'},'Profile 1':{name:'个人'}}}}))
  for (const dir of ['Default','Profile 1']) {
    mkdirSync(join(root,dir)); const db = new DatabaseSync(join(root,dir,'History'))
    db.exec('CREATE TABLE urls(url TEXT,title TEXT,last_visit_time INTEGER,hidden INTEGER)')
    for (const url of dir === 'Default' ? ['https://one.invalid/','https://two.invalid/','file:///test','https://u:p@private.invalid/'] : ['https://personal.invalid/']) db.prepare('INSERT INTO urls VALUES(?,?,?,0)').run(url,'测试',11644473600000000)
    db.close()
  }
  const source = readFileSync(new URL('../src/main/chrome-login.ts',import.meta.url),'utf8')
  const code = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const api = {}; new Function('require','exports',code)(createRequire(import.meta.url),api)
  const {profiles} = api.chromeProfileSummary(root)
  assert.deepEqual(api.readProfileHistory(profiles[0].id,root).map(v => v.url).sort(),['https://one.invalid/','https://two.invalid/'])
  assert.throws(() => api.readProfileHistory('invalid',root))
})
