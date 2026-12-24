import express from 'express'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Settings } from '../shared'

const upstream = 'http://127.0.0.1:8002'
export const tts = express()
tts.use(express.json({ limit: '16kb' }))
const jobs = new Map<string, AbortController>()
let tail = Promise.resolve()
const request = z.object({
  requestId: z
    .string()
    .min(1)
    .max(128)
    .default(() => randomUUID()),
  text: z.string().trim().min(1).max(2000),
  language: z.string().max(64).default('English'),
  instruct: z.string().max(500).optional(),
  voice_name: z.string().max(64).optional(),
})
tts.post('/tts/cancel', (req, res) => {
  const job = jobs.get(req.body?.requestId)
  job?.abort()
  res.json({ cancelled: !!job })
})
tts.get('/health', async (_, res) => {
  const status = await fetch(upstream + '/health', { signal: AbortSignal.timeout(2000) }).catch(() => null)
  res.status(status?.ok ? 200 : 503).json({ ready: !!status?.ok, queued: Math.max(0, jobs.size - 1) })
})
tts.get('/voices', async (_, res) => {
  const response = await fetch(upstream + '/voices', { signal: AbortSignal.timeout(3000) })
  res.status(response.status).json(await response.json())
})
tts.post(['/tts', '/tts/stream'], async (req, res) => {
  const { requestId, ...body } = request.parse(req.body)
  if (jobs.has(requestId)) return res.sendStatus(409)
  if (jobs.size >= 8) return res.status(429).json({ code: 'TTS_BUSY' })
  const controller = new AbortController()
  jobs.set(requestId, controller)
  const { signal } = controller
  res.on('close', () => controller.abort())
  const timeout = setTimeout(() => controller.abort(), 90000)
  const run = tail.then(async () => {
    if (signal.aborted) return
    const response = await fetch(upstream + req.path, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok || !response.body) return res.sendStatus(502)
    for (const key of ['content-type', 'x-sample-rate', 'x-format']) {
      const value = response.headers.get(key)
      if (value) res.setHeader(key, value)
    }
    res.setHeader('Cache-Control', 'no-store, no-transform')
    res.setHeader('X-Request-Id', requestId)
    await pipeline(Readable.from(response.body), res, { signal })
  })
  tail = run.then(
    () => {},
    () => {},
  )
  try {
    await Promise.race([
      run,
      new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })),
    ])
    if (signal.aborted && !res.writableEnded) {
      if (res.headersSent) res.destroy()
      else res.sendStatus(409)
    }
  } finally {
    clearTimeout(timeout)
    jobs.delete(requestId)
  }
})
tts.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (!res.headersSent) res.sendStatus(error instanceof z.ZodError ? 400 : 503)
})
export async function* speak(text: string, settings: Settings, signal: AbortSignal) {
  const requestId = randomUUID()
  const cancel = () =>
    void fetch('http://127.0.0.1:8001/tts/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId }),
      signal: AbortSignal.timeout(1500),
    }).catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const response = await fetch('http://127.0.0.1:8001/tts/stream', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        requestId,
        language: settings.language === 'zh' ? 'Chinese' : 'English',
        instruct:
          'Speak clearly in ' +
          (settings.language === 'zh'
            ? 'Mandarin Chinese'
            : settings.accent === 'en-GB'
              ? 'British English'
              : 'American English') +
          ' at a ' +
          settings.speed +
          ' pace.',
      }),
    })
    if (response.status === 429) throw Error('TTS_BUSY')
    if (
      !response.ok ||
      !response.body ||
      response.headers.get('x-sample-rate') !== '24000' ||
      response.headers.get('x-format') !== 'pcm16le'
    )
      throw Error('TTS_UNAVAILABLE')
    let remainder = Buffer.alloc(0)
    for await (const chunk of Readable.from(response.body)) {
      const data = Buffer.concat([remainder, chunk])
      remainder = data.subarray(data.length - (data.length % 2))
      if (data.length > 1) yield data.subarray(0, data.length - (data.length % 2))
    }
    if (remainder.length) throw Error('TTS_UNAVAILABLE')
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
const cache = new Map<string, Buffer>()
export async function example(text: string, settings: Settings, signal: AbortSignal) {
  const key = JSON.stringify([text, settings.language, settings.accent, settings.speed])
  const cached = cache.get(key)
  if (cached) return cached
  const chunks = []
  for await (const chunk of speak(text, settings, signal)) chunks.push(chunk)
  const pcm = Buffer.concat(chunks)
  if (!pcm.length) throw Error('TTS_UNAVAILABLE')
  if (cache.size >= 64) cache.delete(cache.keys().next().value!)
  cache.set(key, pcm)
  return pcm
}
