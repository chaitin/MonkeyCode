// 把系统配色同步到 <html class="dark">。shadcn 的 dark 变体靠这个 class。
// 以后接入用户偏好（浅色/深色/跟随系统）时替换这里。
const media = window.matchMedia('(prefers-color-scheme: dark)')

function apply(dark: boolean): void {
  document.documentElement.classList.toggle('dark', dark)
}

apply(media.matches)
media.addEventListener('change', (e) => apply(e.matches))
