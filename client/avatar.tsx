import { useEffect, useRef, useState } from 'react'
import type { AudioSession } from './audio'
import type { RefObject } from 'react'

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
  const [fallback, setFallback] = useState(false)
  const use3d = quality === '3d' && !fallback && navigator.hardwareConcurrency >= 4
  useEffect(() => {
    const host = element.current!
    let stopped = false,
      frame = 0,
      draw: ((power: number, blink: number) => void) | undefined,
      release: (() => void) | undefined
    function animate(time: number) {
      const power = audio.current?.volume ?? 0
      const blink = time % 4200 < 110 ? 1 : 0
      host.style.setProperty('--mouth', String(power))
      host.style.setProperty('--blink', String(blink))
      draw?.(power, blink)
      frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    if (use3d)
      void import('./model')
        .then(({ avatar }) => avatar(host, model))
        .then((view) => {
          if (stopped) view.close()
          else {
            draw = view.draw
            release = view.close
          }
        })
        .catch(() => setFallback(true))
    return () => {
      stopped = true
      cancelAnimationFrame(frame)
      release?.()
    }
  }, [use3d, model, audio])
  return (
    <div ref={element} className={'portrait ' + state}>
      {!use3d && (
        <>
          <img src="/tutor.png" alt="英语陪练 Mia" />
          <div className="eyes" />
          <div className="mouth" />
        </>
      )}
    </div>
  )
}
