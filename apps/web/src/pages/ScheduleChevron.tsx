/**
 * [INPUT]: 使用父级展开状态对应的样式。
 * [OUTPUT]: 提供 ScheduleChevron 装饰图标。
 * [POS]: 定时任务的选择器和日历共用此箭头，控件负责读屏名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function ScheduleChevron() {
  return <svg className="schedule-chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
    <path d="m3 5 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}
