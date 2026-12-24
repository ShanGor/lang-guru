import * as THREE from 'three'
import { animateLips } from './lips'

// The existing portrait is a front view. Build a shallow surface around its
// landmarks, keeping the outer edge fixed so the background stays aligned.
function surface(compact: boolean) {
  const segments = compact ? 80 : 144
  const geometry = new THREE.PlaneGeometry(2, 2, segments, segments)
  const vertices = geometry.attributes.position
  for (let i = 0; i < vertices.count; i++) {
    const x = (vertices.getX(i) + 1) * 627
    const y = (1 - vertices.getY(i)) * 627
    const bump = (cx: number, cy: number, width: number, height: number) =>
      Math.exp(-(((x - cx) / width) ** 2 + ((y - cy) / height) ** 2))
    const depth =
      0.19 * bump(635, 570, 215, 265) +
      0.065 * bump(637, 630, 47, 58) +
      0.035 * bump(640, 710, 97, 37) +
      0.07 * bump(620, 260, 240, 170) +
      0.055 * bump(620, 1070, 350, 185)
    vertices.setZ(i, depth)
  }
  return geometry
}

export async function portraitMesh(url: string, compact: boolean) {
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = compact ? 640 : 960
  const ctx = canvas.getContext('2d')!
  ctx.scale(canvas.width / 1254, canvas.height / 1254)
  ctx.drawImage(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = false
  texture.minFilter = THREE.LinearFilter
  const mesh = new THREE.Mesh(surface(compact), new THREE.MeshBasicMaterial({ map: texture }))
  const lips = document.createElement('canvas')
  lips.width = 212
  lips.height = 140
  const moveLips = animateLips(image, lips)
  let blinking = false
  let speaking = false
  return {
    mesh,
    animate(power: number, blink: number, state: string) {
      const tilt = state.includes('listening') ? -0.065 : state.includes('thinking') ? 0.07 : 0
      mesh.rotation.y += (tilt - mesh.rotation.y) * 0.12
      mesh.rotation.x += (power * 0.025 - mesh.rotation.x) * 0.15
      moveLips(power)
      if (!lips.hidden || speaking) {
        ctx.drawImage(image, 540, 650, 212, 140, 540, 650, 212, 140)
        if (!lips.hidden) ctx.drawImage(lips, 540, 650)
        speaking = !lips.hidden
        texture.needsUpdate = true
      }
      if (Boolean(blink) !== blinking) {
        blinking = Boolean(blink)
        for (const [x, y] of [
          [531, 551],
          [739, 540],
        ]) {
          ctx.drawImage(image, x - 71, y - 48, 142, 96, x - 71, y - 48, 142, 96)
          if (!blinking) continue
          ctx.save()
          ctx.translate(x, y)
          ctx.rotate(-0.07)
          ctx.beginPath()
          ctx.ellipse(0, 0, 55, 36, 0, 0, Math.PI * 2)
          ctx.clip()
          ctx.drawImage(image, x - 45, y - 162, 90, 50, -55, -36, 110, 72)
          ctx.strokeStyle = '#43251d'
          ctx.lineWidth = 5
          ctx.beginPath()
          ctx.moveTo(-56, 0)
          ctx.quadraticCurveTo(0, 28, 56, 0)
          ctx.stroke()
          ctx.restore()
        }
        texture.needsUpdate = true
      }
    },
  }
}
