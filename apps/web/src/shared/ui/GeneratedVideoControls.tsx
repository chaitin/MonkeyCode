/**
 * [INPUT]: 对话或文件查看区的视频元素、媒体地址及原文件下载操作。
 * [OUTPUT]: 保留播放条、音量与全屏，使用圆角菜单展示下载、倍速和画中画。
 * [POS]: shared/ui 的对话与文件视频共用操作；菜单沿用共享键盘/焦点交互，全屏时挂入全屏容器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { VideoPlaybackControls } from './VideoPlaybackControls'
import './message-video.css'

const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

export function GeneratedVideoControls({ video, source, durationMs, saving, onDownload }: {
  video: RefObject<HTMLVideoElement | null>; source: string; durationMs?: number; saving: boolean; onDownload(): void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [rate, setRate] = useState(1)
  const [volume, setVolume] = useState(1)
  const [pipSupported, setPipSupported] = useState(false)
  const [pip, setPip] = useState(false)
  const [pipError, setPipError] = useState(false)
  const [portalContainer, setPortalContainer] = useState<HTMLElement>()
  useEffect(() => {
    const media = video.current
    if (!media) return
    const sync = () => {
      setRate(media.playbackRate)
      setVolume(media.muted ? 0 : media.volume)
      setPip(document.pictureInPictureElement === media)
    }
    const fullscreen = () => setPortalContainer(document.fullscreenElement?.contains(media) ? document.fullscreenElement as HTMLElement : undefined)
    setPipSupported(Boolean(document.pictureInPictureEnabled && typeof media.requestPictureInPicture === 'function'))
    setPipError(false)
    setOpen(false)
    sync()
    fullscreen()
    const events = ['ratechange', 'volumechange', 'enterpictureinpicture', 'leavepictureinpicture']
    events.forEach(event => media.addEventListener(event, sync))
    document.addEventListener('fullscreenchange', fullscreen)
    return () => {
      events.forEach(event => media.removeEventListener(event, sync))
      document.removeEventListener('fullscreenchange', fullscreen)
    }
  }, [source, video])
  return <>
    <VideoPlaybackControls video={video} source={source} durationMs={durationMs} keepVisible={open} actions={<>
      <input className="message-video-volume" type="range" min="0" max="1" step="0.05" value={volume} aria-label={t('video.volume')} onChange={event => {
        if (video.current) { video.current.volume = Number(event.target.value); video.current.muted = Number(event.target.value) === 0 }
      }} />
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger aria-label={t('video.more')} title={t('video.more')}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></svg></DropdownMenuTrigger>
        <DropdownMenuContent className="message-video-menu" side="top" align="end" sideOffset={8} portalContainer={portalContainer}>
          <DropdownMenuItem disabled={saving} onClick={onDownload}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5" /></svg><span>{t(saving ? 'video.saving' : 'video.save')}</span></DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="m10 7 7 5-7 5Z" /></svg><span>{t('video.speed')}</span><span className="message-video-rate">{rate}×</span></DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="message-video-menu message-video-speed-menu" portalContainer={portalContainer}>
              <DropdownMenuRadioGroup value={String(rate)} onValueChange={value => { if (video.current && RATES.includes(Number(value))) video.current.playbackRate = Number(value) }}>
                {RATES.map(value => <DropdownMenuRadioItem key={value} value={String(value)}>{value === 1 ? t('video.normalSpeed') : `${value}×`}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {pipSupported && <DropdownMenuItem onClick={async () => {
            const media = video.current
            if (!media) return
            setPipError(false)
            try {
              if (document.pictureInPictureElement === media) await document.exitPictureInPicture()
              else await media.requestPictureInPicture()
            } catch { if (video.current === media) setPipError(true) }
          }}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M12 12h7v5h-7Z" /></svg><span>{t(pip ? 'video.exitPip' : 'video.pip')}</span></DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </>} />
    {pipError && <span className="message-video-playback-error" role="alert">{t('video.pipFailed')}</span>}
  </>
}
