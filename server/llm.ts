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
  sessionId?: string,
  correction = false,
) {
  const local = prefs.provider === 'ollama'
  if (!local && (!prefs.cloudConsent || !process.env.DASHSCOPE_API_KEY)) throw Error('TEXT_UNAVAILABLE')
  const usage = await db.query(
    'SELECT coalesce(sum(tokens),0) AS total FROM usage_log WHERE user_id=$1 AND created_at>=current_date',
    [id],
  )
  if (Number(usage.rows[0].total) >= prefs.budget) throw Error('BUDGET')
  const endpoint = local
    ? 'http://127.0.0.1:11434/v1'
    : (process.env.DASHSCOPE_URL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  const response = await fetch(endpoint + '/chat/completions', {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    headers: {
      'Content-Type': 'application/json',
      ...(local ? {} : { Authorization: 'Bearer ' + process.env.DASHSCOPE_API_KEY }),
    },
    body: JSON.stringify({
      model: local ? process.env.OLLAMA_MODEL : process.env.DASHSCOPE_MODEL,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: correction ? 500 : 110,
      ...(local ? {} : { enable_thinking: false }),
      ...(correction ? { response_format: { type: 'json_object' } } : {}),
    }),
  })
  if (!response.ok || !response.body) throw Error('TEXT_UNAVAILABLE')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = '',
    tokens = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const lines = (pending + value).split('\n')
      pending = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:') || line.includes('[DONE]')) continue
        const data = JSON.parse(line.slice(5))
        tokens = data.usage?.total_tokens ?? tokens
        const content = data.choices?.[0]?.delta?.content
        if (content) yield String(content)
      }
    }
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
    '只检查用户英文原文的语法、词序、搭配和礼貌程度。返回 JSON {errors:[{type,severity,original,suggestion,explanation,follow_up}]}，最多两条，解释用中文。L1 语义改变，L2 明显语法错误，L3 小问题。不要改写原意。'
  let result = ''
  for await (const delta of complete(
    id,
    prefs,
    [
      { role: 'system', content: prompt },
      { role: 'user', content: text },
    ],
    signal,
    sessionId,
    true,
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
    await db.query('INSERT INTO corrections(user_id,error) VALUES($1,$2)', [id, item])
  return errors
}
