import type { Manifest } from '../shared'
import { verify } from './gate'

export async function resolveBundle(
  manifest: Manifest,
  fetchBytes: () => Promise<ArrayBuffer>,
  cache?: Cache,
) {
  const key = 'https://speakmate.invalid/verified-app'
  try {
    const bytes = await fetchBytes()
    if (!(await verify(manifest, bytes))) throw Error('Invalid bundle')
    await cache
      ?.put(key, new Response(bytes, { headers: { 'X-Manifest': JSON.stringify(manifest) } }))
      .catch(() => {})
    return { bytes, version: manifest.version }
  } catch {
    const previous = await cache?.match(key)
    if (!previous) return
    const saved = JSON.parse(previous.headers.get('X-Manifest')!)
    const bytes = await previous.arrayBuffer()
    if (await verify(saved, bytes)) return { bytes, version: saved.version }
  }
}
