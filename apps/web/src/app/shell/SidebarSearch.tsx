/**
 * [INPUT]: 依赖侧栏传入的搜索词、修改与收起回调。
 * [OUTPUT]: 提供品牌行里的搜索框：Esc 或 ✕ 清空收起，焦点离开时空着也收起，有搜索词时一直留着。
 * [POS]: 侧栏搜索的输入层，打开时占据整个品牌行；开关状态、聚焦时机与过滤逻辑留在 AppSidebar。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, Search01Icon } from '@hugeicons/core-free-icons'
import { SidebarInput } from '@monkeyai/ui/components/sidebar'

export function SidebarSearch({ ref, value, onChange, onClose }: {
  ref?: Ref<HTMLInputElement>
  value: string
  onChange: (value: string) => void
  /** 焦点还在搜索框里时把它还回打开前的位置；已经去了别处（点到别的地方、内嵌网页、别的窗口）就不能再抢回来 */
  onClose: (restoreFocus: boolean) => void
}) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={box}
      className="sidebar-search"
      // Tab 到 ✕ 还在搜索框里，不算离开；有搜索词时留着，过滤生效就看得见、清得掉
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget) && !value.trim()) onClose(false) }}
    >
      <HugeiconsIcon icon={Search01Icon} size={15} className="sidebar-search-icon" />
      <SidebarInput
        ref={ref}
        value={value}
        placeholder={t('nav.search')}
        aria-label={t('nav.search')}
        className="sidebar-search-input"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // 输入法候选窗口开着时 Esc 是取消候选，不是收起搜索；Safari 先结束组合再派发这个 Esc，只能靠 229 认出来
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return
          // 不再往外传：窄窗口里侧栏是抽屉，传出去连抽屉一起关了
          event.preventDefault()
          event.stopPropagation()
          onClose(true)
        }}
      />
      {/* 按下时不抢焦点，否则输入框先失焦收起，这个按钮跟着消失，点击就落空了 */}
      <button type="button" className="sidebar-search-close" aria-label={t('nav.closeSearch')} title={t('nav.closeSearch')} onMouseDown={(event) => event.preventDefault()} onClick={() => onClose(Boolean(box.current?.contains(document.activeElement)))}>
        <HugeiconsIcon icon={Cancel01Icon} size={14} />
      </button>
    </div>
  )
}
