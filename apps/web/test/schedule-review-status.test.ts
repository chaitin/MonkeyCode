import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSourceLoader} from './helpers/load-source.ts'

test('运行状态区分会话中断和启动前取消，不将未确认的结果显示为完成', ()=>{
  const loader=createSourceLoader({'@/services/acp':{}})
  const {runStatus}=loader.load(loader.source('features/schedules/data.ts'))
  for(const [detail, label] of [
    ['schedule_verification_missing','failed'], ['schedule_verification_limit','failed'],
    ['schedule_review_invalid_report','failed'], ['schedule_verification_timeout','failed'],
    ['schedule_requirements_unmet','failed'], ['engine_timeout','failed'], ['', 'failed'],
  ]) assert.equal(runStatus({status:'failed',detail}),label)
  assert.equal(runStatus({status:'completed',detail:'schedule_verification_missing'}),'completed')
  for(const status of ['missed','skipped','cancelled']) assert.equal(runStatus({status}),'notRun')
  for(const status of ['unknown','reviewed','queued','waiting']) assert.equal(runStatus({status}),status)
  assert.equal(runStatus({status:'running',session:''}),'running')
  assert.equal(runStatus({status:'interrupted'}),'runInterrupted')
})
