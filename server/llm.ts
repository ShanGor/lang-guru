import { z } from 'zod'
import { db } from './db'
import type { Settings, Correction } from '../shared'

const error = z.object({
  type: z.string(),
  severity: z.enum(['L1', 'L2', 'L3']),
  original: z.string().min(1),
  suggestion: z.string().min(1),
  explanation: z.string(),
  follow_up: z.string(),
})
type Message = { role: string; content: string }
export async function* complete(
  id: string,
  prefs: Settings,
  messages: Message[],
  signal: AbortSignal,
  options: { sessionId?: string; purpose?: 'chat' | 'teacher' | 'correction'; onFallback?: () => void } = {},
) {
  const { sessionId, purpose = 'chat', onFallback } = options
  const correction = purpose === 'correction'
  const limit = { chat: 110, teacher: 240, correction: 500 }[purpose]
  if (prefs.provider !== 'ollama' && !prefs.cloudConsent) throw Error('TEXT_UNAVAILABLE')
  const usage = await db.query(
    'SELECT coalesce(sum(tokens),0) AS total FROM usage_log WHERE user_id=$1 AND created_at>=current_date',
    [id],
  )
  if (Number(usage.rows[0].total) >= prefs.budget) throw Error('BUDGET')
  const request = { messages, stream: true }
  if (prefs.provider !== 'ollama') {
    let started = false
    try {
      if (!process.env.DASHSCOPE_API_KEY) throw Error('TEXT_UNAVAILABLE')
      const endpoint = process.env.DASHSCOPE_URL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
      const response = await fetch(endpoint + '/chat/completions', {
        method: 'POST',
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + process.env.DASHSCOPE_API_KEY,
        },
        body: JSON.stringify({
          ...request,
          model: prefs.bailianModel || process.env.DASHSCOPE_MODEL,
          stream_options: { include_usage: true },
          max_tokens: limit,
          enable_thinking: false,
          ...(correction ? { response_format: { type: 'json_object' } } : {}),
        }),
      })
      for await (const delta of readReply(response, false, id, sessionId, correction)) {
        started = true
        yield delta
      }
      return
    } catch (error) {
      if (started || signal.aborted || prefs.provider !== 'auto') throw error
      onFallback?.()
    }
  }
  const response = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...request,
      model: prefs.ollamaModel || process.env.OLLAMA_MODEL,
      think: false,
      keep_alive: '1m',
      options: {
        num_ctx: 2048,
        num_gpu: 0,
        num_predict: limit,
        ...(purpose === 'teacher' ? { temperature: 0.3 } : {}),
      },
      ...(correction ? { format: 'json' } : {}),
    }),
  })
  yield* readReply(response, true, id, sessionId, correction)
}

async function* readReply(
  response: Response,
  local: boolean,
  id: string,
  sessionId: string | undefined,
  correction: boolean,
) {
  if (!response.ok || !response.body) throw Error('TEXT_UNAVAILABLE')
  let received = false
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = '',
    tokens = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      const lines = (pending + (done ? '\n' : value)).split('\n')
      pending = lines.pop()!
      for (const line of lines) {
        if (!line.trim() || (!local && (!line.startsWith('data:') || line.trim() === 'data: [DONE]')))
          continue
        const data = JSON.parse(local ? line : line.slice(5))
        if (data.error) throw Error('TEXT_UNAVAILABLE')
        if (local && data.done) tokens = (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0)
        else tokens = data.usage?.total_tokens ?? tokens
        const content = local ? data.message?.content : data.choices?.[0]?.delta?.content
        if (content) {
          received = true
          yield String(content)
        }
      }
      if (done) break
    }
    if (!received) throw Error('TEXT_UNAVAILABLE')
  } finally {
    await reader.cancel().catch(() => {})
    if (tokens)
      await db.query('INSERT INTO usage_log(user_id,session_id,tokens,purpose) VALUES($1,$2,$3,$4)', [
        id,
        sessionId,
        tokens,
        correction ? 'correction' : 'chat',
      ])
  }
}
export async function correct(
  id: string,
  prefs: Settings,
  text: string,
  signal: AbortSignal,
  sessionId?: string,
) {
  const prompt =
    '只检查用户' +
    (prefs.language === 'zh' ? '普通话' : '英文') +
    '原文的语法、词序、搭配和礼貌程度。返回 JSON {errors:[{type,severity,original,suggestion,explanation,follow_up}]}，最多两条，解释用中文。L1 语义改变，L2 明显语法错误，L3 小问题。不要改写原意。'
  let result = ''
  for await (const delta of complete(
    id,
    prefs,
    [
      { role: 'system', content: prompt },
      { role: 'user', content: text },
    ],
    signal,
    { sessionId, purpose: 'correction' },
  ))
    result += delta
  const errors: Correction[] = z
    .object({ errors: z.array(error) })
    .parse(JSON.parse(result))
    .errors.filter(
      (e) =>
        text.toLowerCase().includes(e.original.toLowerCase()) &&
        (prefs.correction === 'high' ||
          e.severity === 'L1' ||
          (prefs.correction === 'medium' && e.severity === 'L2')),
    )
    .slice(0, 2)
  for (const item of errors)
    await db.query('INSERT INTO corrections(user_id,error,language) VALUES($1,$2,$3)', [
      id,
      item,
      prefs.language,
    ])
  return errors
}
