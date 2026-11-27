import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { DateRangePicker, StartTimePicker } from '../src/pages/ScheduleRanges'
import { scheduleZh } from '../src/shared/i18n/locales/schedules'
import '@monkeyai/ui/styles.css'
import '../src/pages/schedules.css'
import './schedule-ranges-preview.css'

await i18n.use(initReactI18next).init({lng:'zh-CN', resources:{'zh-CN':{translation:{schedule:scheduleZh}}}})
function Preview() {
  const [clock, setClock] = useState('09:00')
  const [start, setStart] = useState('2026-11-24'), [end,setEnd] = useState('')
  return <main className="range-demo">
    <header><p>定时任务 <span>/</span> 编辑计划</p><h1>运行范围</h1><p>直接拖动开始时间的小时或分钟，也可以点数字后键入 0930。</p></header>
    <section className="schedule-editor range-demo-card" aria-label="计划设置">
      <div className="range-demo-title"><span>示例计划</span><h2>整理工作简报</h2></div>
      <div className="range-demo-controls">
        <StartTimePicker start={clock} onChange={setClock}/>
        <DateRangePicker start={start} earliest="2026-11-24" end={end} onChange={(from,until)=>{setStart(from);setEnd(until)}} label={scheduleZh.validDate} longTerm={scheduleZh.validityLong} prevYear={scheduleZh.prevYear} nextYear={scheduleZh.nextYear} prevMonth={scheduleZh.prevMonth} nextMonth={scheduleZh.nextMonth}/>
      </div>
    </section>
    <p className="range-demo-note">交互预览 · 此处的调整不会创建或修改定时任务。</p>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview/>)
