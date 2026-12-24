import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import { db } from '../server/db'
import { apiVersion, frame, shellVersion } from '../shared'

const gateway = 'http://127.0.0.1:8088'
const phrase = 'I love hiking in the mountains. What about you?'
async function sample(userId: string) {
  const query = new URLSearchParams({ userId, text: phrase })
  const response = await fetch(gateway + '/api/example?' + query, {
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw Error('Local TTS unavailable')
  const input = new DataView(await response.arrayBuffer())
  // Convert 24 kHz PCM to 16 kHz by averaging each pair of samples
  // over the corresponding 1.5-sample input interval.
  const pcm = Buffer.alloc(Math.floor(input.byteLength / 6) * 4)
  for (let i = 0; i < pcm.length; i += 4) {
    const offset = i * 1.5
    const a = input.getInt16(offset, true)
    const b = input.getInt16(offset + 2, true)
    const c = input.getInt16(offset + 4, true)
    pcm.writeInt16LE(Math.round((2 * a + b) / 3), i)
    pcm.writeInt16LE(Math.round((b + 2 * c) / 3), i + 2)
  }
  if (!pcm.length) throw Error('Empty sample')
  return pcm
}

async function measure(pcm: Buffer, userId: string) {
  const url = 'ws://127.0.0.1:8088/ws?' + new URLSearchParams({ shellVersion, apiVersion })
  const socket = new WebSocket(url, { handshakeTimeout: 10000 })
  const send = (type: string, data: object = {}) => socket.send(JSON.stringify({ type, ...data }))
  const result = Promise.withResolvers<object>()
  const timeout = setTimeout(() => result.reject(Error('Voice benchmark timed out')), 45000)
  let start = 0,
    first = 0,
    bytes = 0,
    reply = '',
    transcript = ''
  socket.on('error', () => result.reject(Error('Voice connection failed')))
  socket.on('close', () => result.reject(Error('Voice connection closed early')))
  socket.on('open', () => send('session.start', { userId, mode: 'chat', topic: 'daily life' }))
  socket.on('message', (raw, binary) => {
    try {
      const event = binary ? null : JSON.parse(raw.toString())
      if (event?.error || event?.code || event?.type === 'error')
        throw Error('Voice request failed: ' + (event.code ?? event.error?.code))
      if (!start && event?.type === 'state' && event.value === 'idle') {
        for (let i = 0; i < pcm.length; i += 3200) {
          const chunk = pcm.subarray(i, i + 3200)
          socket.send(frame(1, 1, i / 3200, chunk))
        }
        start = performance.now()
        send('audio.commit', { turnId: 1 })
      }
      if (binary) {
        const length = (raw as Buffer).length - 17
        if (length > 0 && !bytes) first = performance.now() - start
        bytes += length
      }
      if (event?.type === 'asr.final') transcript = event.text
      if (event?.type === 'llm.text') reply = event.text
      if (event?.type === 'state' && event.turnId === 1 && event.value === 'idle') {
        if (!bytes || !reply) throw Error('Incomplete response')
        result.resolve({
          firstAudioMs: Math.round(first),
          totalMs: Math.round(performance.now() - start),
          outputSeconds: bytes / 48000,
          transcript,
          reply,
        })
      }
    } catch (error) {
      result.reject(error)
    }
  })
  try {
    return await result.promise
  } finally {
    clearTimeout(timeout)
    socket.close()
  }
}

const userId = randomUUID()
try {
  await db.query('INSERT INTO users(id,name,password_hash) VALUES($1,$2,$3)', [userId, userId, randomUUID()])
  await db.query('INSERT INTO settings(user_id,value) VALUES($1,$2)', [userId, { cloudConsent: true }])
  const pcm = await sample(userId)
  console.log({ phrase, inputSeconds: pcm.length / 32000 })
  const runs = Number(process.env.BENCHMARK_RUNS ?? 1)
  if (!Number.isInteger(runs) || runs < 1 || runs > 10) throw Error('BENCHMARK_RUNS must be between 1 and 10')
  for (let i = 0; i < runs; i++) {
    console.log(await measure(pcm, userId))
  }
} finally {
  for (const table of ['usage_log', 'corrections', 'messages', 'sessions', 'settings', 'users'])
    await db.query('DELETE FROM ' + table + ' WHERE ' + (table === 'users' ? 'id' : 'user_id') + '=$1', [
      userId,
    ])
  await db.end()
}
