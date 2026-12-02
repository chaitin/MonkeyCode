import test from 'node:test'
import assert from 'node:assert/strict'
import { passwordRows, cookieRows } from '../src/main/browser/import-files.ts'
import { mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

test('密码 CSV 保留引号和逗号，只接受 HTTPS 网站',()=>{
  const csv=['url,username,password','https://a.invalid/path,demo,"x,""y"""','http://other.invalid,demo,skip'].join(String.fromCharCode(10))
  assert.deepEqual(passwordRows(csv),[{origin:'https://a.invalid',username:'demo',password:'x,"y"'}])
  assert.throws(()=>passwordRows('name,value'))
})

test('文件迁移：系统取消不写入，确认后按账号写入，复制仅匹配来源',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'browser-file-import-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const input=join(dir,'fixture.csv');writeFileSync(input,['url,username,password','https://a.invalid,fixture,not-a-real-password'].join(String.fromCharCode(10)))
  let response=0, copied=''; const files=new Map(); let i=0
  const dialog={showOpenDialog:async()=>({filePaths:[input]}),showMessageBox:async()=>({response})}
  const mocks={'electron':{dialog,clipboard:{writeText:async s=>{copied=s},readText:async()=>copied,clear:()=>{copied=''}}},'../credentials':{requireSecureStorage(){},sealString(s){const id=String(++i);files.set(id,s);return {cipher:'safeStorage',data:id}},openString:s=>files.get(s.data)},'./import-files':{passwordRows,cookieRows}}
  const source=readFileSync(new URL('../src/main/browser/import-dialog.ts',import.meta.url),'utf8');const api={};const require=createRequire(import.meta.url)
  new Function('require','exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(id=>mocks[id]??require(id),api)
  const writes=[];const current=()=>({cookies:{set:async c=>writes.push(c),flushStore:async()=>{}}});const run=(k,origin='https://a.invalid')=>api.browserFileAction(k,{},dir,origin,current)
  assert.equal(await run('passwords'),null);assert.equal(existsSync(join(dir,'browser-passwords.v1.json')),false)
  response=1;assert.equal(await run('passwords'),1);assert.equal(await run('use-password','https://other.invalid'),0);assert.equal(copied,'');assert.equal(await run('use-password'),1);assert.equal(copied,'not-a-real-password')
  writeFileSync(input,JSON.stringify(['one.invalid','two.invalid'].map(domain=>({domain,secure:true,httpOnly:true,hostOnly:true,sameSite:'lax',path:'/',name:'demo',value:'fixture'}))))
  response=0;assert.equal(await run('cookies'),null);assert.equal(writes.length,0);response=1;assert.equal(await run('cookies'),2);assert.deepEqual(writes.map(x=>x.url),['https://one.invalid','https://two.invalid'])
})
test('多站文件保留 hostOnly 与路径，不降级分区数据或接受畸形域名',()=>{
  const c={domain:'one.invalid',secure:true,httpOnly:true,hostOnly:true,sameSite:'strict',path:'/docs',name:'demo',value:'fixture'}
  const result=cookieRows(JSON.stringify([c,{...c,domain:'.two.invalid',hostOnly:false},{...c,domain:'/invalid'},{...c,partitionKey:{}}]))
  assert.deepEqual(result.map(c=>[c.url,c.domain,c.path]),[['https://one.invalid',undefined,'/docs'],['https://two.invalid','.two.invalid','/docs']])
})
