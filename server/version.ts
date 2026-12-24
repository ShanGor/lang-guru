import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gte, valid, coerce, major } from 'semver'
import { apiVersion, shellVersion, type Manifest } from '../shared'

const minShellVersion = process.env.MIN_SHELL_VERSION ?? shellVersion
const latestShellVersion = process.env.LATEST_SHELL_VERSION ?? minShellVersion
if (!valid(minShellVersion) || !valid(latestShellVersion) || !gte(latestShellVersion, minShellVersion))
  throw Error('Invalid shell version configuration')
const bundle = process.env.WEB_BUNDLE_VERSION ? readFileSync('dist/app.js') : undefined
const webBundle: Manifest | undefined = bundle && {
  version: process.env.WEB_BUNDLE_VERSION!,
  minShellVersion,
  maxShellVersion: process.env.MAX_WEB_SHELL ?? '1.99.99',
  apiVersion,
  sha256: createHash('sha256').update(bundle).digest('hex'),
  url: '/api/web/app.js',
}
export const meta = {
  apiVersion,
  minShellVersion,
  latestShellVersion,
  webBundle,
  updateUrl: process.env.UPDATE_URL ?? '',
}
export { bundle }
export function check(input: Record<string, unknown>) {
  const shell = String(input?.shellVersion ?? '')
  const api = coerce(String(input?.apiVersion ?? ''))
  const compatible =
    !!valid(shell) && gte(shell, minShellVersion) && !!api && major(api) === major(coerce(apiVersion)!)
  const action = !compatible
    ? 'force_update_shell'
    : webBundle && input.webBundleVersion !== webBundle.version
      ? 'update_web'
      : 'ok'
  return { ...meta, compatible, action, message: compatible ? '' : '请升级客户端后继续学习' }
}
