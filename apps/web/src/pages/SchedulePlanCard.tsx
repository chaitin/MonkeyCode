import type { ReactNode } from 'react'
import { labelColorStyle } from '../features/schedules/label-color'

export function SchedulePlanCard({ name, prompt, color, next, nextLabel, frequency, timeHint, controls, open }: {
  name: string; prompt: string; color?: string; next: string; nextLabel?: string
  frequency: string; timeHint: string; controls: ReactNode; open: () => void
}) {
  return <article className="schedule-card" data-plan-color={color || undefined} style={labelColorStyle(color)}>
    <div className="schedule-card-head">
      <span className="schedule-card-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="5" width="16" height="15" rx="3"/><path d="M8 3.5v4m8-4v4M4 10h16m-11 5 2 2 4-4"/>
        </svg>
      </span>
      <button className="schedule-name" title={name} onClick={open}>{name}</button>
      {controls}
    </div>
    {prompt.trim() !== name.trim() && <p>{prompt}</p>}
    <footer>
      <span title={timeHint}>{nextLabel && <small>{nextLabel}</small>}<strong>{next}</strong></span>
      <small>{frequency}</small>
    </footer>
  </article>
}
