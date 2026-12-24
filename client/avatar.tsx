import { useEffect, useRef, useState } from 'react'
import type { AudioSession } from './audio'
import type { RefObject } from 'react'

import { animateLips } from './lips'

export function Avatar({
  audio,
  state,
  quality,
  model,
}: {
  audio: RefObject<AudioSession | undefined>
  state: string
  quality: string
  model: string
}) {
  const element = useRef<HTMLDivElement>(null)
  const [failedModel, setFailedModel] = useState<string | null>(null)
  const portrait = quality === 'portrait'
  const resource = portrait ? '/tutor.png' : (model ?? '')
  const use3d =
    (portrait || quality === '3d') && failedModel !== resource && navigator.hardwareConcurrency >= 4
  useEffect(() => {
    const host = element.current!
    const compact = use3d && matchMedia('(pointer: coarse)').matches
    let lastDraw = 0
    let stopped = false,
      frame = 0,
      draw: ((power: number, blink: number) => void) | undefined,
      release: (() => void) | undefined
    function animate(time: number) {
      frame = requestAnimationFrame(animate)
      if (compact && time - lastDraw < 32) return
      lastDraw = time
      const power = audio.current?.volume ?? 0
      const blink = time % 4200 < 110 ? 1 : 0
      host.style.setProperty('--blink', String(blink))
      draw?.(power, blink)
    }
    frame = requestAnimationFrame(animate)
    if (!use3d) draw = animateLips(host.querySelector('img')!, host.querySelector('canvas')!)
    if (use3d)
      void import('./model')
        .then(({ avatar }) => avatar(host, resource, portrait))
        .then((view) => {
          if (stopped) view.close()
          else {
            draw = view.draw
            release = view.close
          }
        })
        .catch(() => {
          if (!stopped) setFailedModel(resource)
        })
    return () => {
      stopped = true
      cancelAnimationFrame(frame)
      release?.()
    }
  }, [use3d, resource, portrait, audio])
  return (
    <div ref={element} className={'portrait ' + state}>
      {!use3d && (
        <>
          <img src="/tutor.png" alt="Mia 老师" />
          <div className="eyes" />
          <canvas className="mouth" width={212} height={140} hidden aria-hidden="true" />
        </>
      )}
    </div>
  )
}
