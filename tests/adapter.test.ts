import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tts } from '../server/tts'

test('interrupt removes a queued job and closes an active upstream stream', async (t) => {
  const started: string[] = []
  const closed = Promise.withResolvers<void>()
  const upstream = createServer(async (req, res) => {
    if (req.url === '/health') {
      res.end('{}')
      return
    }
    const data = []
    for await (const chunk of req) data.push(chunk)
    started.push(JSON.parse(Buffer.concat(data).toString()).text)
    res.once('close', () => closed.resolve())
    res.write(Buffer.alloc(64))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const addr = upstream.address()
  if (!addr || typeof addr === 'string') throw Error()
  const original = global.fetch
  t.mock.method(global, 'fetch', (url: string, options: RequestInit) =>
    original(url.replace('127.0.0.1:8002', '127.0.0.1:' + addr.port), options),
  )
  const adapter = tts.listen(0, '127.0.0.1')
  await once(adapter, 'listening')
  t.after(() => {
    adapter.closeAllConnections()
    adapter.close()
    upstream.closeAllConnections()
    upstream.close()
  })
  const local = adapter.address()
  if (!local || typeof local === 'string') throw Error()
  const post = (route: string, requestId: string) =>
    original('http://127.0.0.1:' + local.port + '/tts/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, text: requestId }),
    })
  const stream = await post('stream', 'first')
  const waiting = post('stream', 'second')
  for (let i = 0; i < 20; i++) {
    const health = await original('http://127.0.0.1:' + local.port + '/health')
    if ((await health.json()).queued === 1) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.deepEqual(await (await post('cancel', 'second')).json(), { cancelled: true })
  assert.equal((await waiting).status, 409)
  assert.deepEqual(await (await post('cancel', 'first')).json(), { cancelled: true })
  await closed.promise
  await stream.body?.cancel()
  assert.deepEqual(started, ['first'])
})
