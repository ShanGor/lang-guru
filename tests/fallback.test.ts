import test from 'node:test'
import assert from 'node:assert/strict'
import { complete } from '../server/llm'
import { db } from '../server/db'
import { settings } from '../shared'

test('automatic fallback respects consent and never restarts a partial reply', async (t) => {
  const previous = process.env.DASHSCOPE_API_KEY
  process.env.DASHSCOPE_API_KEY = 'test'
  t.after(() => {
    if (previous === undefined) delete process.env.DASHSCOPE_API_KEY
    else process.env.DASHSCOPE_API_KEY = previous
  })
  t.mock.method(db, 'query', async () => ({ rows: [{ total: 0 }] }))
  let cloud = new Response(null, { status: 503 })
  let localRequests = 0
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (!url.endsWith('/api/chat')) return cloud
    localRequests++
    return new Response('{"message":{"content":"Hello!"},"done":true}')
  })
  const run = async (cloudConsent: boolean) => {
    const prefs = settings.parse({ provider: 'auto', cloudConsent })
    let text = ''
    for await (const part of complete('user', prefs, [], new AbortController().signal)) text += part
    return text
  }
  await assert.rejects(run(false))
  assert.equal(fetchMock.mock.callCount(), 0)
  assert.equal(await run(true), 'Hello!')
  cloud = new Response('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: {"error":true}\n')
  await assert.rejects(run(true))
  assert.equal(localRequests, 1)
})
