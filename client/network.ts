import { invoke, Channel, isTauri } from '@tauri-apps/api/core'
import { apiVersion, shellVersion, webVersion } from '../shared'

export const native = isTauri()
export const server = native ? localStorage.server || 'https://sam-pc:8443' : location.origin
export const platform = /Android/i.test(navigator.userAgent)
  ? 'android'
  : /iPhone|iPad/i.test(navigator.userAgent)
    ? 'ios'
    : native
      ? 'macos'
      : 'web'
export const versions = { apiVersion, shellVersion, webBundleVersion: webVersion, platform }
export function resetSession() {
  delete localStorage.session
  delete localStorage.userId
  delete localStorage.plan
  delete localStorage.settings
}
export async function request(
  path: string,
  body?: object,
  method = body ? 'POST' : 'GET',
  signal?: AbortSignal,
) {
  const session = localStorage.session
  let response: Response
  if (native) {
    const data = await invoke<ArrayBuffer>('request', { server, path, method, body, session })
    const status = new DataView(data).getUint16(0, true)
    response = new Response(status === 204 ? null : data.slice(2), { status })
  } else {
    if (!window.isSecureContext) throw Error('请使用 HTTPS 连接')
    response = await fetch(path, {
      method,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000),
      headers: {
        'Content-Type': 'application/json',
        'X-Shell-Version': shellVersion,
        'X-Api-Version': apiVersion,
        ...(session ? { 'X-App-Session': session } : {}),
      },
      body: JSON.stringify(body),
    })
  }
  if (response.status === 426 && path !== '/api/version/check') location.reload()
  return response
}
export async function api<T>(path: string, body?: object, method?: string): Promise<T> {
  const res = await request('/api/' + path, body, method)
  if (!res.ok) throw Error(res.status === 401 ? '用户名或密码错误' : '请求失败，请检查服务状态。')
  return res.status === 204 ? (undefined as T) : res.json()
}
export async function download(path: string, name: string, method = 'GET') {
  const res = await request('/api/' + path, undefined, method)
  if (!res.ok) throw Error('下载失败')
  const anchor = document.createElement('a')
  anchor.href = URL.createObjectURL(await res.blob())
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(anchor.href), 30000)
}
export async function connect(
  receive: (message: string | Uint8Array) => void,
  closed: (code: number) => void,
) {
  if (native) {
    const events = new Channel<{ bytes?: number[]; text?: string; close?: number }>()
    events.onmessage = (e) => {
      if (e.close) closed(e.close)
      else receive(e.text ?? Uint8Array.from(e.bytes!))
    }
    await invoke('connect', { server, events })
    let chain = Promise.resolve()
    const send = (msg?: string | Uint8Array) => {
      chain = chain
        .then(() =>
          invoke<void>('send', typeof msg === 'string' ? { text: msg } : { bytes: msg && Array.from(msg) }),
        )
        .catch(() => closed(1006))
    }
    return { send, close: () => send() }
  }
  const socket = new WebSocket(server.replace(/^http/, 'ws') + '/ws?' + new URLSearchParams(versions))
  socket.binaryType = 'arraybuffer'
  socket.onmessage = (e) => receive(typeof e.data === 'string' ? e.data : new Uint8Array(e.data))
  socket.onclose = (e) => closed(e.code)
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve()
    socket.onerror = reject
  })
  return { send: (data: string | Uint8Array) => socket.send(data), close: () => socket.close() }
}
