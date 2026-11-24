import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSourceLoader} from './helpers/load-source.ts'

test('历史验收不确定记录不会标红，也不会冒充成功', ()=>{
  const loader=createSourceLoader({'@/services/acp':{}})
  const {runStatus}=loader.load(loader.source('features/schedules/data.ts'))
  for(const [detail, label] of [
    ['schedule_verification_missing','resultUnconfirmed'], ['schedule_verification_limit','resultUnconfirmed'],
    ['schedule_review_invalid_report','reviewError'], ['schedule_verification_timeout','reviewError'],
    ['schedule_requirements_unmet','failed'], ['engine_timeout','failed'], ['', 'failed'],
  ]) assert.equal(runStatus({status:'failed',detail}),label)
  assert.equal(runStatus({status:'completed',detail:'schedule_verification_missing'}),'completed')
})
