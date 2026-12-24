import { db, migrate, password } from '../server/db'
import { readFileSync } from 'node:fs'
const name = process.argv[2]?.trim()
const secret = readFileSync(0, 'utf8').trimEnd()
if (!name || secret.length < 8 || secret.length > 256)
  throw Error('Provide a username and a password of 8–256 characters on stdin')
try {
  await migrate()
  await db.query('INSERT INTO users(name,password_hash) VALUES($1,$2)', [name, await password(secret)])
  console.log('Account created')
} finally {
  await db.end()
}
