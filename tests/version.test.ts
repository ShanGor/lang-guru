import test from 'node:test'
import assert from 'node:assert/strict'
import { check } from '../server/version'
import { verify, decision } from '../client/gate'
import { apiVersion, shellVersion, webVersion, frame, unpack } from '../shared'
import { grade } from '../server/pronunciation'

const current = { apiVersion, shellVersion, webBundleVersion: webVersion }
test('old shells and incompatible APIs require a shell upgrade', () => {
  for (const versions of [{ ...current, shellVersion: '0.9.9' }, { ...current, apiVersion: '2.0' }, {}]) {
    const result = check(versions)
    assert.equal(result.compatible, false)
    assert.equal(decision(result), 'upgrade')
  }
  assert.equal(decision(check(current)), 'local')
  assert.equal(decision({ ...check(current), minShellVersion: '1.1.0' }), 'upgrade')
})
test('web updates require compatible versions and matching bytes', async () => {
  const data = new TextEncoder().encode('bundle').buffer
  const digest = await crypto.subtle.digest('SHA-256', data)
  const webBundle = {
    version: '1.1.0',
    sha256: Buffer.from(digest).toString('hex'),
    url: '/api/web/app.js',
    apiVersion,
    minShellVersion: '1.0.0',
    maxShellVersion: '1.9.9',
  }
  assert.equal(decision({ ...check(current), action: 'update_web', webBundle }), 'update')
  assert.equal(await verify(webBundle, data), true)
  assert.equal(await verify(webBundle, new ArrayBuffer(6)), false)
  assert.equal(await verify({ ...webBundle, minShellVersion: '1.0.1' }, data), false)
  assert.equal(await verify({ ...webBundle, maxShellVersion: '0.9.9' }, data), false)
  assert.equal(await verify({ ...webBundle, apiVersion: '2.0' }, data), false)
})
test('PCM packets preserve sequence and reject a wrong direction or truncated samples', () => {
  const pcm = new Uint8Array([1, 2, 3, 4])
  const packet = frame(1, 1000, 5, pcm)
  assert.deepEqual(unpack(packet, 1), { turnId: 1000, seq: 5, pcm })
  assert.throws(() => unpack(packet, 2))
  assert.throws(() => unpack(packet.slice(0, -1), 1))
})
test('pronunciation alignment highlights a skipped word', () => {
  const reference = ['a', 'b', 'c'].map((ipa) => [{ ipa, stressed: false }])
  const heard = ['a', 'c'].map((ipa, i) => ({ ipa, frame: i * 10, energy: 0.1, confidence: 0.99 }))
  const result = grade(['a', 'b', 'c'], reference, heard, 'adult')
  assert.equal(result.words[1].omitted, true)
  assert.equal(result.completeness, 67)
  assert.deepEqual(result.lowPhonemes, ['b'])
})

test('a rejected update falls back only to a previously verified compatible bundle', async () => {
  const { resolveBundle } = await import('../client/bundle')
  const data = new TextEncoder().encode('working').buffer
  const digest = await crypto.subtle.digest('SHA-256', data)
  const manifest = {
    version: '1.1.0',
    sha256: Buffer.from(digest).toString('hex'),
    url: '/api/web/app.js',
    apiVersion,
    minShellVersion: '1.0.0',
    maxShellVersion: '1.9.9',
  }
  let cached: Response | undefined
  const cache = {
    put: async (_key: string, response: Response) => {
      cached = response
    },
    match: async () => cached?.clone(),
  } as unknown as Cache
  await resolveBundle(manifest, async () => data, cache)
  const next = { ...manifest, version: '1.2.0' }
  assert.equal((await resolveBundle(next, async () => new ArrayBuffer(5), cache))?.version, manifest.version)
  cached = new Response(new ArrayBuffer(2), { headers: cached!.headers })
  assert.equal(
    await resolveBundle(
      next,
      async () => {
        throw Error()
      },
      cache,
    ),
    undefined,
  )
})
