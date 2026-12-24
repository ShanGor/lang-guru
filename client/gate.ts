import { gte, lte, valid } from 'semver'
import { apiVersion, shellVersion, webVersion, type Manifest, type Meta } from '../shared'

export function compatible(m: Manifest) {
  return (
    !!valid(m.minShellVersion) &&
    !!valid(m.maxShellVersion) &&
    gte(shellVersion, m.minShellVersion) &&
    lte(shellVersion, m.maxShellVersion) &&
    m.apiVersion === apiVersion &&
    !!m.version &&
    m.url === '/api/web/app.js'
  )
}
export async function verify(m: Manifest, bytes: ArrayBuffer) {
  if (!compatible(m)) return false
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('') === m.sha256
}
export function decision(meta: Meta) {
  if (
    !valid(meta.minShellVersion) ||
    !meta.apiVersion ||
    !['ok', 'update_web', 'force_update_shell'].includes(meta.action)
  )
    throw Error('版本信息无效')
  if (
    meta.action === 'force_update_shell' ||
    !gte(shellVersion, meta.minShellVersion) ||
    meta.apiVersion.split('.')[0] !== apiVersion.split('.')[0]
  )
    return 'upgrade'
  return meta.action === 'update_web' && meta.webBundle?.version !== webVersion ? 'update' : 'local'
}
