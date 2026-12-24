import { useEffect, useRef, useState } from 'react'
import type { AudioSession } from './audio'
import type { RefObject } from 'react'

// Coordinates follow the smile in the 1254px tutor.png. Split the original
// pixels along the lip line and ease both sides back into the cheeks.
function animateLips(image: HTMLImageElement, canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!
  const interior = ctx.createLinearGradient(0, 48, 0, 89)
  interior.addColorStop(0, '#361310')
  interior.addColorStop(0.65, '#501c1b')
  interior.addColorStop(1, '#ac4944')
  let opening = 0
  return (power: number) => {
    opening += (power - opening) * (power > opening ? 0.65 : 0.32)
    if (opening < 0.015) {
      canvas.hidden = true
      return
    }
    if (!image.naturalWidth) return
    canvas.hidden = false
    for (let x = 0; x < canvas.width; x++) {
      const offset = (x - 106) / 99
      const curve = Math.max(0, 1 - offset * offset)
      const seam = 34 - 7 * offset + 28 * curve ** 1.4
      const gap = 38 * opening * curve ** 1.5
      const upper = seam - gap * 0.28
      const lower = upper + gap
      ctx.drawImage(image, 540 + x, 650, 1, seam, x, 0, 1, upper)
      ctx.drawImage(image, 540 + x, 650 + seam, 1, 140 - seam, x, lower, 1, 140 - lower)
      ctx.fillStyle = interior
      ctx.fillRect(x, upper, 1, gap)
      if (gap > 3) {
        ctx.fillStyle = '#ffebdc'
        ctx.fillRect(x, upper, 1, Math.min((gap - 3) * 0.45, 10 * curve ** 2))
      }
    }
  }
}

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
      host.style.setProperty('--blink', String(blink))
      draw?.(power, blink)
      frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    if (!use3d) draw = animateLips(host.querySelector('img')!, host.querySelector('canvas')!)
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
          <canvas className="mouth" width={212} height={140} hidden aria-hidden="true" />
        </>
      )}
    </div>
  )
}
