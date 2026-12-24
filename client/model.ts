import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

import { portraitMesh } from './portrait'

export async function avatar(host: HTMLElement, url: string, portrait: boolean) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true })
  const compact = matchMedia('(pointer: coarse)').matches
  renderer.setPixelRatio(Math.min(devicePixelRatio, compact ? 1 : 1.5))
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100)
  const shapes: {
    weights: number[]
    index: number
    kind: 'blink' | 'mouth' | 'smile'
  }[] = []
  const eyes: THREE.Group[] = []
  const group = new THREE.Group()
  scene.add(group, new THREE.HemisphereLight(0xffffff, 0xffeada, 2.5))
  const key = new THREE.DirectionalLight(0xffefd0, 2)
  key.position.set(1, 3, 5)
  scene.add(key)
  let jaw: THREE.Mesh | undefined
  const face = portrait
    ? await portraitMesh(url, compact).catch((error) => {
        renderer.dispose()
        throw error
      })
    : undefined
  if (face) {
    group.add(face.mesh)
    camera.position.z = 1 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  } else if (url) {
    const gltf = await new GLTFLoader().loadAsync(url).catch((error) => {
      renderer.dispose()
      throw error
    })
    group.add(gltf.scene)
    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.morphTargetDictionary || !obj.morphTargetInfluences) return
      for (const [name, index] of Object.entries(obj.morphTargetDictionary)) {
        const weights = obj.morphTargetInfluences
        if (/blink/i.test(name)) shapes.push({ weights, index, kind: 'blink' })
        if (/jawOpen|mouthOpen|viseme_aa|^aa?$|^Fcl_MTH_A$/i.test(name))
          shapes.push({ weights, index, kind: 'mouth' })
        if (/mouthSmile|^smile$|^happy$/i.test(name)) shapes.push({ weights, index, kind: 'smile' })
      }
    })
    const box = new THREE.Box3().setFromObject(group)
    group.position.sub(box.getCenter(new THREE.Vector3()))
    const size = box.getSize(new THREE.Vector3())
    camera.position.z = Math.max(size.y, size.x) * 1.75
  } else {
    function ball(x: number, y: number, z: number, r: number, color: number, parent = group) {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(r, 32, 24),
        new THREE.MeshStandardMaterial({ color }),
      )
      mesh.position.set(x, y, z)
      parent.add(mesh)
      return mesh
    }
    ball(0, 0.9, -0.2, 1.1, 0x50332a)
    ball(0, 2, -0.35, 0.55, 0x50332a)
    ball(0, 0.55, 0.23, 1, 0xe7a375)
    ball(0, -0.48, 0.12, 0.34, 0xe7a375).scale.y = 1.6
    ball(0, -1.48, 0, 1.36, 0xf36a43).scale.set(1.16, 0.77, 0.67)
    ball(0, 0.35, 1.21, 0.075, 0xd58660)
    ball(0, 0.66, 1.22, 0.023, 0xf8bb60).scale.x = 3.5
    for (const side of [-1, 1]) {
      const eye = new THREE.Group()
      eye.position.set(side * 0.38, 0.66, 1.14)
      group.add(eye)
      ball(0, 0, 0, 0.17, 0xfff4e6, eye).scale.set(1.14, 0.84, 0.55)
      ball(0, 0, 0.07, 0.095, 0x36261e, eye).scale.z = 0.5
      ball(-0.03, 0.04, 0.11, 0.023, 0xffffff, eye)
      eyes.push(eye)
      const brow = ball(side * 0.38, 0.94, 1.09, 0.18, 0x50332a)
      brow.scale.set(1, 0.22, 0.23)
      brow.rotation.z = side * 0.13
      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(0.32, 0.022, 10, 48),
        new THREE.MeshStandardMaterial({ color: 0xf8bb60, metalness: 0.4 }),
      )
      rim.position.set(side * 0.38, 0.66, 1.22)
      group.add(rim)
      ball(side * 0.79, 1.16, 0.35, 0.41, 0x50332a)
      const curl = ball(side * 0.54, 1.43, 0.72, 0.49, 0x50332a)
      curl.scale.set(1.22, 0.62, 0.77)
      curl.rotation.z = -side * 0.48
      ball(side * 0.91, 0.29, 0.42, 0.09, 0xf8bb60)
    }
    jaw = ball(0, 0.16, 1.14, 0.2, 0x9e4536)
    camera.position.z = 8
  }
  const resize = () => {
    renderer.setSize(host.clientWidth, host.clientHeight)
    camera.aspect = host.clientWidth / host.clientHeight
    camera.updateProjectionMatrix()
  }
  resize()
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  host.append(renderer.domElement)
  return {
    draw(power: number, blink: number) {
      face?.animate(power, blink, host.className)
      const smile = host.classList.contains('encouraging') ? 0.65 : 0.15
      if (jaw) jaw.scale.y = 0.25 + power * 0.7
      for (const eye of eyes) eye.scale.y = 1 - blink * 0.92
      for (const { weights, index, kind } of shapes)
        weights[index] = kind === 'blink' ? blink : kind === 'mouth' ? power : smile * (1 - power)
      renderer.render(scene, camera)
    },
    close() {
      observer.disconnect()
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose()
          const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
          for (const material of materials) {
            for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose()
            material.dispose()
          }
        }
      })
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
