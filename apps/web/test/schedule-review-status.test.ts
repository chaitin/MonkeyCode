import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSourceLoader} from './helpers/load-source.ts'

test('外层状态只显示四种，不将未确认的结果显示为成功', ()=>{
  const loader=createSourceLoader({'@/services/acp':{}})
  const {runStatus}=loader.load(loader.source('features/schedules/data.ts'))
  for(const [detail, label] of [
    ['schedule_verification_missing','failed'], ['schedule_verification_limit','failed'],
    ['schedule_review_invalid_report','failed'], ['schedule_verification_timeout','failed'],
    ['schedule_requirements_unmet','failed'], ['engine_timeout','failed'], ['', 'failed'],
  ]) assert.equal(runStatus({status:'failed',detail}),label)
  assert.equal(runStatus({status:'completed',detail:'schedule_verification_missing'}),'completed')
  for(const status of ['queued','missed','skipped','cancelled']) assert.equal(runStatus({status}),'notRun')
  for(const status of ['unknown','reviewed']) assert.equal(runStatus({status}),'failed')
  assert.equal(runStatus({status:'running',session:''}),'running')
})
