import express from 'express'
import { z } from 'zod'
import { db, authenticate, history, preferences, plan, record } from './db'
import { meta, check, bundle } from './version'
import { correct } from './llm'
import { example } from './tts'
import { evaluate, matchMandarin } from './pronunciation'
import { transcribe } from './chat'
import { settings } from '../shared'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '1mb' }))
app.use('/api', (_, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})
const user = z.uuid()
const target = z.string().trim().min(1).max(400)
const session = (req: express.Request) => user.parse(req.get('X-App-Session'))
const cancel = (res: express.Response) => {
  const controller = new AbortController()
  res.on('close', () => controller.abort())
  return controller.signal
}
app.get('/health', async (_, res) => {
  const [postgres, asr, tts] = await Promise.all([
    db.query('SELECT 1').then(
      () => true,
      () => false,
    ),
    ...[8000, 8001].map((port) =>
      fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.ok,
        () => false,
      ),
    ),
  ])
  res.json({ postgres, asr, tts, bailianConfigured: !!process.env.DASHSCOPE_API_KEY })
})
app.get('/api/ca.mobileconfig', (_req, res) => {
  if (!process.env.SPEAKMATE_CA_PROFILE) return res.sendStatus(404)
  res.type('application/x-apple-aspen-config').sendFile(process.env.SPEAKMATE_CA_PROFILE)
})
app.get('/api/meta', (_, res) => res.json(meta))
app.post('/api/version/check', (req, res) => {
  const result = check(req.body)
  res.status(result.compatible ? 200 : 426).json(result)
})
app.use('/api', (req, res, next) => {
  if (req.path === '/export' || req.path === '/backup') return next()
  const versions = { shellVersion: req.get('X-Shell-Version'), apiVersion: req.get('X-Api-Version') }
  if (!versions.shellVersion && !versions.apiVersion) return next()
  const result = check(versions)
  if (!result.compatible) return res.status(426).json(result)
  next()
})
app.get('/api/web/app.js', (_, res) => (bundle ? res.type('js').send(bundle) : res.sendStatus(404)))
app.post('/api/auth/login', async (req, res) => {
  const input = z
    .object({ name: target, password: z.string().max(256), deviceId: target, platform: target })
    .parse(req.body)
  const id = await authenticate(input.name, input.password)
  if (!id) return res.status(401).json({ message: '用户名或密码错误' })
  await db.query(
    `INSERT INTO devices(user_id,id,platform) VALUES($1,$2,$3)
    ON CONFLICT(user_id,id) DO UPDATE SET last_seen_at=now(),platform=$3`,
    [id, input.deviceId, input.platform],
  )
  const result = await db.query(
    'INSERT INTO auth_sessions(user_id,device_id) VALUES($1,$2) RETURNING id,expires_at',
    [id, input.deviceId],
  )
  res.json({ userId: id, name: input.name, session: result.rows[0].id, expiresAt: result.rows[0].expires_at })
})
app.get('/api/auth/me', async (req, res) => {
  const result = await db.query(
    `SELECT users.id AS "userId",name,device_id,expires_at FROM auth_sessions JOIN users ON users.id=user_id
  WHERE auth_sessions.id=$1 AND expires_at>now()`,
    [session(req)],
  )
  if (!result.rowCount) return res.sendStatus(401)
  res.json(result.rows[0])
})
app.post('/api/auth/logout', async (req, res) => {
  await db.query('DELETE FROM auth_sessions WHERE id=$1', [session(req)])
  res.sendStatus(204)
})
app.get('/api/daily-plan', async (req, res) => res.json(await plan(user.parse(req.query.userId))))
app.get('/api/settings', async (req, res) => res.json(await preferences(user.parse(req.query.userId))))
app.put('/api/settings', async (req, res) => {
  const id = user.parse(req.body.userId)
  const value = settings.parse(req.body.value)
  await db.query(
    'INSERT INTO settings(user_id,value) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET value=$2',
    [id, value],
  )
  res.json(value)
})
app.get('/api/history', async (req, res) => res.json(await history(user.parse(req.query.userId))))
app.get('/api/export', async (req, res) => res.json(await history(user.parse(req.query.userId), true)))
app.post('/api/review/start', async (req, res) => {
  const id = user.parse(req.body.userId)
  if (req.body.text)
    await db.query(
      `INSERT INTO reviews(user_id,text,language) VALUES($1,$2,$3)
    ON CONFLICT(user_id,text) DO UPDATE SET mastered=false,due=current_date,language=$3`,
      [id, target.parse(req.body.text), (await preferences(id)).language],
    )
  res.json((await history(id)).reviews)
})
app.delete('/api/history', async (req, res) => {
  const id = user.parse(req.query.userId)
  await db.query(
    `WITH a AS (DELETE FROM attempts WHERE user_id=$1), b AS (DELETE FROM messages WHERE user_id=$1),
    c AS (DELETE FROM corrections WHERE user_id=$1), d AS (DELETE FROM reviews WHERE user_id=$1)
    DELETE FROM usage_log WHERE user_id=$1`,
    [id],
  )
  res.sendStatus(204)
})
app.get('/api/example', async (req, res) => {
  const prefs = await preferences(user.parse(req.query.userId))
  res.type('application/octet-stream').send(await example(target.parse(req.query.text), prefs, cancel(res)))
})
app.post('/api/pronunciation/evaluate', async (req, res) => {
  const id = user.parse(req.body.userId),
    text = target.parse(req.body.targetText)
  const pcm = Buffer.from(z.base64().parse(req.body.audio), 'base64')
  const prefs = settings.parse({ ...(await preferences(id)), ...req.body })
  if (pcm.length < 3200 || pcm.length > 640000 || pcm.length % 2) return res.sendStatus(400)
  const score =
    prefs.language === 'zh'
      ? await (async () => {
          const asr = transcribe(cancel(res), () => {}, 'zh')
          asr.write(pcm)
          return matchMandarin(text, await asr.finish())
        })()
      : await evaluate(text, pcm, prefs)
  await record(id, text, score, prefs.language)
  res.json(score)
})
app.post('/api/correction/check', async (req, res) => {
  const id = user.parse(req.body.userId)
  res.json({ errors: await correct(id, await preferences(id), target.parse(req.body.text), cancel(res)) })
})
app.post('/api/backup', async (_req, res) => {
  const { stdout } = await promisify(execFile)('pg_dump', ['-Fc', '--no-password'], {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  })
  res.type('application/octet-stream').send(stdout)
})
app.use(express.static('dist'))
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof z.ZodError) return res.status(400).json({ message: '请求参数错误' })
  res.status(503).json({ message: '服务暂不可用，请检查连接与配置。' })
})
