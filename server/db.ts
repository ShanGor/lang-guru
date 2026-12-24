import pg from 'pg'
import { readFile } from 'node:fs/promises'
import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { settings, type Score } from '../shared'

export const db = new pg.Pool({ max: 10, connectionTimeoutMillis: 3000 })
db.on('error', () => console.error('Database connection lost'))
export async function migrate() {
  await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'))
}
export async function password(value: string, salt = randomBytes(16).toString('hex')) {
  const hash = (await promisify(scrypt)(value, salt, 64)) as Buffer
  return salt + ':' + hash.toString('hex')
}
export async function authenticate(name: string, secret: string) {
  const user = (await db.query('SELECT id,password_hash FROM users WHERE name=$1', [name])).rows[0]
  const stored = user?.password_hash ?? ''
  const candidate = await password(secret, stored.split(':')[0])
  return stored.length === candidate.length && timingSafeEqual(Buffer.from(stored), Buffer.from(candidate))
    ? (user.id as string)
    : null
}
export async function preferences(id: string) {
  return settings.parse(
    (await db.query('SELECT value FROM settings WHERE user_id=$1', [id])).rows[0]?.value ?? {},
  )
}
export async function plan(id: string) {
  const { count, level } = await preferences(id)
  const result = await db.query(
    `
    WITH prior AS (
      SELECT phone->>'ipa' AS phoneme, count(*) AS count
      FROM attempts, jsonb_array_elements(score->'words') word, jsonb_array_elements(word->'phonemes') phone
      WHERE user_id=$1 AND created_at>=current_date-30 AND created_at<current_date AND (phone->>'low')::boolean
      GROUP BY phone->>'ipa'
    )
    SELECT c.*, EXISTS(SELECT 1 FROM attempts WHERE user_id=$1 AND target=c.text AND created_at>=current_date) AS done
    FROM content c ORDER BY abs(difficulty-$2),
    (SELECT coalesce(sum(count),0) FROM prior WHERE position(phoneme in c.ipa)>0) DESC,
    md5(c.text || current_date::text || $1::text)`,
    [id, ['beginner', 'intermediate', 'advanced'].indexOf(level) + 1],
  )
  return {
    words: result.rows.filter((c) => c.kind === 'word').slice(0, count),
    sentences: result.rows.filter((c) => c.kind === 'sentence').slice(0, 3),
  }
}
export async function history(id: string, all = false) {
  const range = all ? '' : " AND created_at >= now()-interval '30 days'"
  const get = async (sql: string) => (await db.query(sql, [id])).rows
  const [attempts, messages, corrections, stats, reviews, days, usage] = await Promise.all([
    get('SELECT target,score,created_at FROM attempts WHERE user_id=$1' + range + ' ORDER BY id DESC'),
    get('SELECT input,reply,created_at FROM messages WHERE user_id=$1' + range + ' ORDER BY id DESC'),
    get('SELECT error,mastered,created_at FROM corrections WHERE user_id=$1' + range + ' ORDER BY id DESC'),
    get('SELECT * FROM phoneme_stats WHERE user_id=$1 ORDER BY count DESC'),
    get(
      "SELECT id,text,'review' AS kind FROM reviews WHERE user_id=$1 AND NOT mastered AND due<=current_date ORDER BY due,id",
    ),
    get(
      'SELECT DISTINCT current_date-created_at::date AS day FROM (SELECT created_at FROM attempts WHERE user_id=$1 UNION ALL SELECT created_at FROM messages WHERE user_id=$1) s ORDER BY day',
    ),
    get(
      'SELECT coalesce(sum(tokens),0)::int AS tokens FROM usage_log WHERE user_id=$1 AND created_at>=current_date',
    ),
  ])
  let streak = 0
  const start = days[0]?.day === 1 ? 1 : 0
  while (days[streak]?.day === streak + start) streak++
  return {
    attempts,
    messages,
    corrections: corrections.map((c) => ({ ...c.error, mastered: c.mastered, created_at: c.created_at })),
    stats,
    reviews,
    streak,
    tokens: usage[0].tokens,
  }
}
export async function record(id: string, target: string, score: Score) {
  await db.query(
    `WITH attempt AS (INSERT INTO attempts(user_id,target,score) VALUES($1,$2,$3) RETURNING user_id),
  mastered AS (UPDATE corrections SET mastered=$4 WHERE user_id=$1 AND error->>'suggestion'=$2)
  INSERT INTO reviews(user_id,text,mastered,due) SELECT user_id,$2,$4,current_date+1 FROM attempt
  ON CONFLICT(user_id,text) DO UPDATE SET mastered=$4,due=current_date+1`,
    [id, target, score, score.overall >= 85 && !score.lowPhonemes.length],
  )
}
