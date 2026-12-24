import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

export async function avatar(host: HTMLElement, url: string) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100)
  const shapes: THREE.Mesh[] = []
  const group = new THREE.Group()
  scene.add(group, new THREE.HemisphereLight(0xffffff, 0xffeada, 2.5))
  const key = new THREE.DirectionalLight(0xffefd0, 2)
  key.position.set(1, 3, 5)
  scene.add(key)
  let jaw: THREE.Mesh | undefined
  if (url) {
    const gltf = await new GLTFLoader().loadAsync(url)
    group.add(gltf.scene)
    gltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.morphTargetDictionary) shapes.push(obj)
    })
    const box = new THREE.Box3().setFromObject(group)
    group.position.sub(box.getCenter(new THREE.Vector3()))
    const size = box.getSize(new THREE.Vector3())
    camera.position.z = Math.max(size.y, size.x) * 1.75
  } else {
    function ball(x: number, y: number, z: number, r: number, color: number) {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(r, 32, 24),
        new THREE.MeshStandardMaterial({ color }),
      )
      mesh.position.set(x, y, z)
      group.add(mesh)
      return mesh
    }
    ball(0, 0.9, -0.2, 1.1, 0x50332a)
    ball(0, 2, -0.35, 0.55, 0x50332a)
    ball(0, 0.55, 0.23, 1, 0xe7a375)
    ball(0, -1.48, 0, 1.36, 0xf36a43)
    for (const side of [-1, 1]) {
      ball(side * 0.38, 0.66, 1.15, 0.095, 0x36261e)
      ball(side * 0.79, 1.16, 0.35, 0.41, 0x50332a)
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
      if (jaw) jaw.scale.y = 0.25 + power * 0.7
      for (const mesh of shapes)
        for (const [name, i] of Object.entries(mesh.morphTargetDictionary!)) {
          if (/blink/i.test(name)) mesh.morphTargetInfluences![i] = blink
          if (/jawOpen|mouthOpen|^aa$|^A$/i.test(name)) mesh.morphTargetInfluences![i] = power
        }
      renderer.render(scene, camera)
    },
    close() {
      observer.disconnect()
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose()
          obj.material.dispose?.()
        }
      })
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
