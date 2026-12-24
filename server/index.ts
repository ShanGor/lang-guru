import { WebSocketServer } from 'ws'
import { createServer } from 'node:http'
import { createServer as https } from 'node:https'
import { readFileSync } from 'node:fs'
import { app } from './app'
import { tts } from './tts'
import { chat } from './chat'
import { migrate } from './db'

await migrate()
const ws = new WebSocketServer({ noServer: true, maxPayload: 65536 })
ws.on('connection', (socket, request) =>
  chat(socket, Object.fromEntries(new URL(request.url!, 'http://localhost').searchParams)),
)
function upgrade(server: ReturnType<typeof createServer>) {
  server.on('upgrade', (request, socket, head) => {
    if (request.url?.split('?')[0] !== '/ws') return socket.destroy()
    ws.handleUpgrade(request, socket, head, (client) => ws.emit('connection', client, request))
  })
}
const gateway = createServer(app)
upgrade(gateway)
gateway.listen(8088, '127.0.0.1', () => console.log('Gateway ready on 127.0.0.1:8088'))
tts.listen(8001, '127.0.0.1', () => console.log('TTS adapter ready on 127.0.0.1:8001'))
if (process.env.SPEAKMATE_TLS_DIR) {
  const dir = process.env.SPEAKMATE_TLS_DIR
  const tls = https(
    { key: readFileSync(dir + '/server.key'), cert: readFileSync(dir + '/server.crt') },
    (req, res) => {
      if (/^\/(tts(\/|$)|voices)/.test(req.url ?? '')) tts(req, res)
      else app(req, res)
    },
  )
  upgrade(tls)
  tls.listen(8443, process.env.SPEAKMATE_HOST ?? '127.0.0.1', () => console.log('HTTPS/WSS ready on 8443'))
}
