import { invoke } from '@tauri-apps/api/core'
import { native, platform, server, versions, request, resetSession, download } from './network'
import { decision } from './gate'
import { resolveBundle } from './bundle'
import type { Manifest, Meta } from '../shared'
import './shell.css'

const root = document.getElementById('root')!
const diagnostics = document.createElement('small')
const title = document.createElement('h1')
const hint = document.createElement('p')
const actions = document.createElement('div')
const panel = document.createElement('section')
panel.className = 'gate'
panel.append(title, hint, diagnostics, actions)
root.append(panel)
const button = (text: string, fn: () => void) => {
  const b = document.createElement('button')
  b.textContent = text
  b.onclick = fn
  actions.append(b)
}
function status(text: string, message: string) {
  title.textContent = text
  hint.textContent = message
  actions.replaceChildren()
}
const retry = () => location.reload()
function address() {
  if (!native) return
  const field = document.createElement('input')
  field.value = server
  field.placeholder = 'https://server:8443'
  actions.append(field)
  button('连接', () => {
    try {
      const url = new URL(field.value)
      if (url.protocol !== 'https:' || url.origin !== field.value.replace(/\/$/, '')) throw Error()
      if (url.origin !== server) resetSession()
      localStorage.server = url.origin
      retry()
    } catch {
      hint.textContent = '请输入 HTTPS 地址和端口。'
    }
  })
}
async function trust() {
  const fingerprints = native ? await invoke<string[]>('certificate') : []
  status('信任服务器证书', '请核对 LangGuru 私有 CA 的 SHA-256 指纹。系统级信任会影响其他应用。')
  diagnostics.textContent = server + '\n' + fingerprints.join('\n')
  const instructions =
    platform === 'ios'
      ? '下载 CA 后，前往设置安装描述文件，再到「通用 → 关于本机 → 证书信任设置」启用完全信任。'
      : platform === 'android'
        ? '在安全设置中安装 CA 证书，选择 LangGuru.cer。'
        : '在钥匙串或系统证书管理器中导入证书，核对指纹后设置为信任。'
  const steps = document.createElement('p')
  steps.textContent = instructions
  actions.append(steps)
  if (native && fingerprints.length)
    button('安装证书', () => invoke('install_ca', { server }).catch((e) => (hint.textContent = String(e))))
  button('重新检查', retry)
}
async function loadWeb(manifest: Manifest) {
  const cache = await globalThis.caches?.open('langguru-web-' + server).catch(() => undefined)
  const result = await resolveBundle(
    manifest,
    async () => {
      const response = await request(manifest.url)
      if (!response.ok) throw Error()
      return response.arrayBuffer()
    },
    cache,
  )
  if (!result) return
  versions.webBundleVersion = result.version
  const bytes = result.bytes
  const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }))
  try {
    return await import(/* @vite-ignore */ url)
  } finally {
    URL.revokeObjectURL(url)
  }
}
async function checkVersion(): Promise<Meta> {
  const response = await request('/api/version/check', versions)
  if (!response.ok && response.status !== 426) throw Error()
  return response.json()
}
let mounted = false
async function boot() {
  status('LangGuru', '正在连接学习服务器…')
  diagnostics.textContent = server
  try {
    const meta = await checkVersion()
    const mode = decision(meta)
    diagnostics.textContent =
      server +
      '\n壳 ' +
      versions.shellVersion +
      ' · Web ' +
      versions.webBundleVersion +
      ' · API ' +
      meta.apiVersion
    if (mode === 'upgrade') {
      status('需要更新 LangGuru', '请安装 ' + meta.minShellVersion + ' 或更高版本，然后重新检查。')
      if (meta.updateUrl?.startsWith('https://'))
        button('前往更新', () => window.open(meta.updateUrl, '_blank'))
      button('复制诊断信息', () => navigator.clipboard.writeText(diagnostics.textContent!))
      if (localStorage.userId)
        button('导出记录', () =>
          download('export?userId=' + localStorage.userId, 'history.json').catch(
            () => (hint.textContent = '导出失败'),
          ),
        )
      button('备份数据库', () =>
        download('backup', 'langguru.dump', 'POST').catch(() => (hint.textContent = '备份失败')),
      )
      button('重新检查', retry)
      return
    }
    const remote =
      mode === 'update' && meta.webBundle ? await loadWeb(meta.webBundle).catch(() => undefined) : undefined
    const local = import.meta.env.DEV ? '/app.tsx' : '/app.js'
    const app = remote ?? (await import(/* @vite-ignore */ local))
    root.replaceChildren()
    app.mount(root, meta)
    mounted = true
  } catch (error) {
    if (localStorage.session && localStorage.plan) {
      const cached = document.createElement('p')
      cached.textContent =
        '今日单词 · ' +
        JSON.parse(localStorage.plan)
          .words.map((card: { text: string }) => card.text)
          .join(' · ')
      panel.append(cached)
    }
    const tls = /cert|tls|issuer|hostname|私有 CA/i.test(String(error))
    status(
      tls ? '证书验证失败' : '暂时无法连接',
      tls ? '请检查 CA、服务器名称与证书有效期。' : '请检查局域网、Tailscale 和服务器地址。',
    )
    button('重试', retry)
    button('证书信任指南', trust)
    address()
  }
}
window.addEventListener('online', retry)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  if (!mounted || !native || platform !== 'android') return retry()
  // Android's permission dialog also triggers visibility changes during getUserMedia.
  void checkVersion()
    .then((meta) => {
      if (decision(meta) !== 'local') retry()
    })
    .catch(retry)
})
void boot()
