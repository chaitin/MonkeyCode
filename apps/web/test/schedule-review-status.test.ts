/**
 * [INPUT]: 读取执行端记录状态和排期的时间展示函数。
 * [OUTPUT]: 验证记录状态文案与跨时区、夏令时边界上的本地日期说明。
 * [POS]: 定时任务展示层回归，使用真实时区与语言词表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSourceLoader, initTestI18n} from './helpers/load-source.ts'

test('计划按本地日历比较今天与明天，夏令时跳过一小时也保留当地表达', async t => {
  const i18n = await initTestI18n('en-US','fr-FR','de-DE','ar')
  const loader = createSourceLoader({})
  const {nextRunText, scheduleDayKey} = loader.load(loader.source('features/schedules/time-text.ts'))
  const now = Date.UTC(2026,2,8,9,59), next = Date.UTC(2026,2,9,7,1)
  t.mock.method(Date, 'now', () => now)
  assert.equal(scheduleDayKey(next, 'America/Los_Angeles'), '2026-03-09')
  assert.equal(scheduleDayKey(next, 'America/Anchorage'), '2026-03-08')
  for (const [language, connector] of [['en-US',' at '], ['fr-FR',' à '], ['de-DE',' um '], ['ar',' الساعة ']] as const) {
    await i18n.changeLanguage(language)
    const localTime = new Intl.DateTimeFormat(language, {timeZone:'America/Los_Angeles',timeStyle:'short'}).format(next)
    const relative = new Intl.RelativeTimeFormat(language,{numeric:'auto'})
    assert.equal(nextRunText(next,language,'America/Los_Angeles',i18n.t), relative.format(1,'day') + connector + localTime)
    assert.ok(nextRunText(next,language,'America/Anchorage',i18n.t).includes(relative.format(0,'day')))
  }
})

test('运行状态区分会话中断和启动前取消，不将未确认的结果显示为完成', ()=>{
  const loader=createSourceLoader({'@/services/acp':{}})
  const {runStatus,historyStatusGroup}=loader.load(loader.source('features/schedules/run-status.ts'))
  for(const [detail, label] of [
    ['schedule_verification_missing','failed'], ['schedule_verification_limit','failed'],
    ['schedule_review_invalid_report','failed'], ['schedule_verification_timeout','failed'],
    ['schedule_requirements_unmet','failed'], ['engine_timeout','failed'], ['', 'failed'],
  ]) assert.equal(runStatus({status:label,detail}),'error')
  assert.equal(runStatus({status:'completed',detail:'schedule_verification_missing'}),'idle')
  assert.equal(runStatus({status:'failed',detail:'adaptive_decision_missing'}),'idle','没有安排下一期不改变本轮会话的正常结束')
  for(const status of ['missed','skipped','cancelled','unknown','reviewed','queued','future_status']) assert.equal(runStatus({status}),null)
  assert.equal(runStatus({status:'unknown',sessionStatus:'running'}),'running')
  assert.equal(runStatus({status:'unknown',sessionStatus:'interrupted'}),'interrupted')
  assert.equal(runStatus({status:'running',sessionStatusUnavailable:true}),null,'读坏的会话不能按调度占用显示为执行中')
  assert.equal(runStatus({status:'running',notStarted:true}),null)
  assert.equal(runStatus({status:'running',notStarted:true,sessionStatus:'created'}),'created')
  assert.equal(runStatus({status:'waiting'}),'running')
  assert.equal(runStatus({status:'running',session:''}),'running')
  assert.equal(runStatus({status:'interrupted'}),'interrupted')
  assert.equal(historyStatusGroup(runStatus({status:'interrupted'})),'exception')
})
