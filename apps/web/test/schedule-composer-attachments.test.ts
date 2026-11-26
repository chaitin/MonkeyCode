import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture,tick} from './helpers/composer.ts'

test('编辑定时任务可找回附件、点加号、粘贴截图、拖入文档和移除附件', async () => {
  const f=fixture(), restored={name:'说明.txt',uri:'schedule-attachment:stored'}
  let current: {uri:string;name:string}[] = [], picking=false
  const c=f.mount('plan:fixture',{newSession:true,planEditor:{initialText:'整理材料',initialFiles:[restored],attachmentsEnabled:true,onText:(_:string,files:typeof current)=>{current=files},onPickingChange:(v:boolean)=>{picking=v}}})
  assert.deepEqual(c.filenames(),['说明.txt'])
  f.files([{name:'会议.pdf',uri:'file:///docs/report.pdf'}]);c.button('composer.addAttachment').props.onClick();assert.equal(picking,true);await tick();assert.equal(picking,false)
  f.files([{name:'截图.png',uri:'file:///temp/clip.png'}]);c.paste([{}]);await tick()
  f.files([{name:'表格.xlsx',uri:'file:///docs/table.xlsx'}]);c.drag('onDrop',[{}]);await tick()
  assert.deepEqual(c.filenames(),['说明.txt','会议.pdf','截图.png','表格.xlsx']);assert.deepEqual(current.map(f=>f.name),c.filenames())
  c.button('composer.removeAttachment').props.onClick();assert.deepEqual(current.map(f=>f.name),['会议.pdf','截图.png','表格.xlsx']);assert.deepEqual(f.notifications,[])
})
