import { useState, type ComponentProps } from 'react'
import logo from '@monkeyai/ui/assets/logo.png'
import winkLogo from '@monkeyai/ui/assets/logo-wink.png'

export function BrandLogo(props: Omit<ComponentProps<'img'>, 'src'>) {
  const [hovered, setHovered] = useState(false)

  return (
    <img
      {...props}
      src={hovered ? winkLogo : logo}
      onMouseEnter={(event) => { setHovered(true); props.onMouseEnter?.(event) }}
      onMouseLeave={(event) => { setHovered(false); props.onMouseLeave?.(event) }}
    />
  )
}
