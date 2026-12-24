import { WebSocket } from 'ws'
import { z } from 'zod'
import { db, preferences, record } from './db'
import { complete, correct } from './llm'
import { speak } from './tts'
import { evaluate } from './pronunciation'
import { check } from './version'
import { frame, unpack, type Settings } from '../shared'

const start = z.object({
  userId: z.uuid(),
  mode: z.enum(['chat', 'scene', 'practice']),
  topic: z.string().max(120).default('daily life'),
  targetText: z.string().max(400).optional(),
  accent: z.enum(['en-US', 'en-GB']).optional(),
})
const control = z.object({
  type: z.string(),
  turnId: z.number().int().nonnegative(),
  targetText: z.string().max(400).optional(),
})
type Context = z.infer<typeof start> & { prefs: Settings; sessionId: string }

function transcribe(signal: AbortSignal, partial: (text: string) => void) {
  const socket = new WebSocket('ws://127.0.0.1:8000/ws', { handshakeTimeout: 5000 })
  const pending: Buffer[] = []
  const result = Promise.withResolvers<string>()
  let finished = false
  socket.on('open', () => {
    socket.send(JSON.stringify({ mode: '2pass', language: 'English', diarize: false, audio_fs: 16000 }))
    for (const bytes of pending) socket.send(bytes)
    pending.length = 0
    if (finished) socket.send('STOP')
  })
  socket.on('message', (value) => {
    const message = JSON.parse(value.toString())
    if (message.error) result.reject(Error('ASR_UNAVAILABLE'))
    else if (message.is_end) result.resolve(message.text.trim())
    else if (message.text) partial(message.text)
  })
  socket.on('error', () => result.reject(Error('ASR_UNAVAILABLE')))
  socket.on('close', () => result.reject(Error('ASR_UNAVAILABLE')))
  signal.addEventListener('abort', () => socket.terminate(), { once: true })
  result.promise.catch(() => {})
  return {
    write(bytes: Buffer) {
      if (socket.readyState === WebSocket.OPEN) socket.send(bytes)
      else pending.push(bytes)
    },
    async finish() {
      finished = true
      if (socket.readyState === WebSocket.OPEN) socket.send('STOP')
      const timeout = setTimeout(() => socket.terminate(), 12000)
      try {
        return await result.promise
      } finally {
        clearTimeout(timeout)
        socket.close()
      }
    },
  }
}

async function synthesize(
  phrase: string,
  prefs: Settings,
  signal: AbortSignal,
  send: (type: string, data?: object) => void,
  audio: (pcm: Buffer) => void,
  seq: number,
) {
  if (signal.aborted) return
  send('state', { value: 'speaking' })
  send('tts.audio.start', { seq, sampleRate: 24000, format: 'pcm16le' })
  try {
    for await (const pcm of speak(phrase, prefs, signal)) audio(pcm)
  } catch (error) {
    send('error', {
      code: error instanceof Error && error.message === 'TTS_BUSY' ? 'TTS_BUSY' : 'TTS_UNAVAILABLE',
      message: '语音合成暂不可用，请查看字幕。',
    })
  } finally {
    send('tts.audio.end', { seq })
  }
}

async function reply(
  ctx: Context,
  text: string,
  signal: AbortSignal,
  send: (type: string, data?: object) => void,
  audio: (pcm: Buffer) => void,
) {
  const { userId, prefs, sessionId } = ctx
  const context = await db.query(
    'SELECT input,reply FROM messages WHERE user_id=$1 AND session_id=$2 ORDER BY id DESC LIMIT 6',
    [userId, sessionId],
  )
  const messages = [
    {
      role: 'system',
      content:
        'You are an encouraging English tutor. Respond in 1–3 short natural English sentences. If meaning is unclear, gently restate it first. Avoid grammar lectures. Learner level: ' +
        prefs.level +
        '. Topic: ' +
        ctx.topic,
    },
    ...context.rows.reverse().flatMap((m) => [
      { role: 'user', content: m.input },
      { role: 'assistant', content: m.reply },
    ]),
    { role: 'user', content: text },
  ]
  let full = '',
    pending = '',
    seq = 0
  let output = Promise.resolve()
  const queueSpeech = (phrase: string) => {
    if (!phrase.trim()) return
    output = output.then(() => synthesize(phrase, prefs, signal, send, audio, ++seq))
  }
  try {
    for await (const delta of complete(userId, prefs, messages, signal, sessionId)) {
      full += delta
      pending += delta
      send('llm.text.delta', { text: delta })
      const boundary = pending.search(/[.!?;。！？]|,(?=\s)/)
      if (boundary >= 0 && (boundary > 4 || seq > 0)) {
        queueSpeech(pending.slice(0, boundary + 1))
        pending = pending.slice(boundary + 1)
      }
    }
  } catch (error) {
    if (signal.aborted) return
    send('error', {
      code: 'TEXT_UNAVAILABLE',
      message:
        error instanceof Error && error.message === 'BUDGET'
          ? '今日文本额度已用完'
          : '文本模型暂不可用，已切换到练习提示。',
    })
  }
  if (!full.trim()) full = pending = 'Tell me more. What happened next?'
  queueSpeech(pending)
  send('llm.text', { text: full })
  await db.query('INSERT INTO messages(user_id,session_id,input,reply) VALUES($1,$2,$3,$4)', [
    userId,
    sessionId,
    text,
    full,
  ])
  await output
}
export function chat(ws: WebSocket, query: Record<string, unknown>) {
  if (!check(query).compatible) {
    ws.close(4001, 'force_update_shell')
    return
  }
  let ctx: Context | undefined
  let active: AbortController | undefined
  let turnId = 0,
    seq = 0,
    bytes = 0,
    committed = false
  let chunks: Buffer[] = []
  let asr: ReturnType<typeof transcribe> | undefined
  const send = (type: string, data: object = {}) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, turnId, ...data }))
  }
  const stop = () => {
    active?.abort()
    active = undefined
    asr = undefined
    chunks = []
    bytes = 0
    committed = false
  }
  const fail = (code: string, message: string) => send('error', { code, message })
  function commit(context: Context, signal: AbortSignal, target?: string) {
    const turn = turnId
    const emit = (type: string, data: object = {}) => {
      if (!signal.aborted) send(type, data)
    }
    const pcm = Buffer.concat(chunks)
    chunks = []
    if (target) {
      void evaluate(target, pcm, context.prefs)
        .then(async (score) => {
          if (signal.aborted) return
          await record(context.userId, target, score)
          emit('evaluation.result', score)
          emit('state', { value: score.overall < 75 ? 'encouraging' : 'idle' })
        })
        .catch(() => {
          emit('error', { code: 'EVALUATION', message: '评测失败，请检查录音和模型。' })
          emit('state', { value: 'idle' })
        })
    }
    if (!asr) return
    let audioSeq = 0
    const audio = (pcm: Buffer) => {
      if (!signal.aborted && ws.readyState === WebSocket.OPEN) ws.send(frame(2, turn, audioSeq++, pcm))
    }
    const prompt = (code: string, message: string, phrase: string) => {
      emit('error', { code, message, phrase })
      return synthesize(phrase, context.prefs, signal, emit, audio, 1)
    }
    void asr
      .finish()
      .then(async (text) => {
        if (signal.aborted) return
        if (!text)
          return prompt('EMPTY', '没有听清，请再说一次。', 'Sorry, I didn’t catch that. Could you say it again?')
        emit('asr.final', { text })
        void correct(context.userId, context.prefs, text, signal, context.sessionId)
          .then((errors) => emit('correction', { errors }))
          .catch(() => emit('correction', { errors: [] }))
        await reply(context, text, signal, emit, audio)
      })
      .catch(() => prompt('CHAT', '语音服务暂不可用，请重试。', 'Sorry, something went wrong. Please try again.'))
      .finally(() => emit('state', { value: 'idle' }))
  }
  async function receive(raw: Buffer, binary: boolean) {
    if (!binary) {
      const msg = JSON.parse(raw.toString())
      if (msg.type === 'session.start' && !ctx) {
        const input = start.parse(msg)
        const prefs = await preferences(input.userId)
        const session = await db.query('INSERT INTO sessions(user_id,mode) VALUES($1,$2) RETURNING id', [
          input.userId,
          input.mode,
        ])
        ctx = {
          ...input,
          prefs: { ...prefs, accent: input.accent ?? prefs.accent },
          sessionId: session.rows[0].id,
        }
        if (ws.readyState !== WebSocket.OPEN) return finish()
        send('state', { value: 'idle' })
        return
      }
      if (msg.type === 'session.end') {
        ws.close()
        return
      }
      const event = control.parse(msg)
      if (!ctx || event.turnId !== turnId || !active) return
      if (event.type === 'interrupt') {
        stop()
        send('state', { value: 'idle' })
        return
      }
      if (event.type === 'evaluation.request' && !committed) {
        ctx.targetText = event.targetText
        return
      }
      if (event.type === 'audio.commit' && !committed) {
        committed = true
        send('state', { value: 'thinking' })
        commit(ctx, active.signal, ctx.targetText)
      }
      return
    }
    if (!ctx) throw Error()
    const packet = unpack(raw, 1)
    if (packet.turnId < turnId) return
    if (packet.turnId > turnId) {
      stop()
      turnId = packet.turnId
      seq = packet.seq
      active = new AbortController()
      if (ctx.mode !== 'practice') asr = transcribe(active.signal, (text) => send('asr.partial', { text }))
      send('state', { value: 'listening' })
    }
    if (!active || committed) return
    if (packet.seq !== seq++ || (bytes += packet.pcm.length) > 640000) throw Error()
    const pcm = Buffer.from(packet.pcm)
    chunks.push(pcm)
    asr?.write(pcm)
  }
  function finish() {
    stop()
    if (ctx) void db.query('UPDATE sessions SET ended_at=now() WHERE id=$1', [ctx.sessionId]).catch(() => {})
    ctx = undefined
  }
  let queue = Promise.resolve()
  ws.on('message', (data, binary) => {
    queue = queue
      .then(() => receive(data as Buffer, binary))
      .catch(() => {
        fail('PROTOCOL', '连接异常，请重试。')
        ws.close(1008)
      })
  })
  ws.on('error', finish)
  ws.on('close', finish)
}
