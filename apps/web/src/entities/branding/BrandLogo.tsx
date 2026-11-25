/**
 * [INPUT]: 依赖 useBranding 的当前服务器品牌；登录页可传入显式品牌，图片来自宿主已读取的 PNG。
 * [OUTPUT]: 提供自动跟随服务器的 BrandLogo；图片缺失或解码失败时回退，默认图标保留眨眼。
 * [POS]: 品牌实体的唯一 Logo 入口；页面不传图片字段，显式品牌不会额外查询当前账号服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ComponentProps } from 'react'
import type { Branding } from '@monkeyai/host-bridge'
import logo from '@monkeyai/ui/assets/logo.png'
import winkLogo from '@monkeyai/ui/assets/logo-wink.png'
import { useBranding } from './useBranding'
import { oemBrand } from '@/entities/branding/oem'

export function BrandLogo({ branding, ...props }: Omit<ComponentProps<'img'>, 'src'> & { branding?: Readonly<Branding> }) {
  const current = useBranding(branding === undefined ? undefined : null)
  const profile = oemBrand()
  const logoDataUrl = profile.acceptBrandOverride ? (branding ?? current).logoDataUrl : undefined
  const [hovered, setHovered] = useState(false)
  const [failedSource, setFailedSource] = useState<string>()
  const customLogo = logoDataUrl && logoDataUrl !== failedSource ? logoDataUrl : undefined

  // 定制版的 logo 导入在构建时已指向 profile 的固定图片，不跟随服务端或悬停状态。
  if (profile.id && profile.id !== 'default') return <img {...props} src={logo} style={{ objectFit: 'contain', ...props.style }} />

  return (
    <img
      {...props}
      key={logoDataUrl || 'default'}
      src={customLogo || (hovered ? winkLogo : logo)}
      style={{ objectFit: 'contain', ...props.style }}
      onError={(event) => { if (customLogo) setFailedSource(customLogo); props.onError?.(event) }}
      onMouseEnter={(event) => { setHovered(true); props.onMouseEnter?.(event) }}
      onMouseLeave={(event) => { setHovered(false); props.onMouseLeave?.(event) }}
    />
  )
}
