/**
 * [INPUT]: 依赖协议定义的项目排序规则、项目记录与共享菜单。
 * [OUTPUT]: 提供 ProjectSortMenu，向调用方提交排序字段和方向，沿侧栏行尾弹出菜单。
 * [POS]: projects 的侧栏排序入口；保存偏好由调用方完成。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown02Icon, ArrowUp02Icon, Sorting03Icon } from '@hugeicons/core-free-icons'
import { DEFAULT_PROJECT_SORT, isProjectSort, type Project, type ProjectSort } from '@monkeyai/protocol'
import { SidebarMenuAction } from '@monkeyai/ui/components/sidebar'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'

/** 项目名右边的任务排序入口：和同一行的 ⋯ 一样，鼠标浮上来才露出，选完就收回去。
 *  菜单只有两条——按哪个时间排；选中的那条再点一次翻方向，箭头就是当前方向。
 *  调用方可以接管开关，鼠标移到别的对话上时由侧栏收起。 */
export function ProjectSortMenu({ project, open, onOpenChange, onChange }: { project: Project; open?: boolean; onOpenChange?(open: boolean): void; onChange(sort: ProjectSort): void }) {
  const { t, i18n } = useTranslation()
  const current = project.sort ?? DEFAULT_PROJECT_SORT
  const [field, direction] = current.split('-')
  const mode = t(`projects.sort.${current}`)
  // 换一个时间就从最新在前开始看；点已经选中的那条才是翻方向
  const pick = (next: string) => {
    const sort = next === field ? `${field}-${direction === 'desc' ? 'asc' : 'desc'}` : `${next}-desc`
    if (isProjectSort(sort) && sort !== current) onChange(sort)
  }
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <SidebarMenuAction
            showOnHover
            className="sidebar-project-sort"
            aria-label={t('projects.sort.for', { name: project.name, mode })}
            title={t('projects.sort.current', { mode })}
          />
        }
      >
        {/* 带列表线的排序箭头：侧栏里 ArrowDown01/ArrowRight01 那种细尖角是“展开/折叠”，不能拿来当排序 */}
        <HugeiconsIcon icon={Sorting03Icon} size={15} strokeWidth={1.6} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side={i18n.dir() === 'rtl' ? 'left' : 'right'} align="start" className="sidebar-popup sidebar-sort-popup">
        {/* 标题是这组的组标签，得待在 Group 里：Base UI 的 GroupLabel 靠组的 context 才知道自己在标注谁 */}
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('projects.sort.title')}</DropdownMenuLabel>
          {['updated', 'created'].map((name) => (
            <DropdownMenuItem
              key={name}
              closeOnClick
              data-sort-field={name}
              data-current={name === field ? direction : undefined}
              title={name === field ? t('projects.sort.toggle') : undefined}
              onClick={() => pick(name)}
            >
              <span>{t(`projects.sort.${name}`)}</span>
              {name === field && <HugeiconsIcon className="ms-auto text-muted-foreground" icon={direction === 'desc' ? ArrowDown02Icon : ArrowUp02Icon} size={13} strokeWidth={2} />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
