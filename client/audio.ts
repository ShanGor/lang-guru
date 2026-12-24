import { frame, unpack, type Score, type Correction } from '../shared'
import { connect, request } from './network'

type Event = {
  turnId: number
  type: string
  value?: string
  text?: string
  message?: string
  phrase?: string
  errors?: Correction[]
  score?: Score
}
type Socket = Awaited<ReturnType<typeof connect>>
type SessionOptions = {
  userId: string
  mode: string
  topic: string
  targetText?: string
}
export class AudioSession {
  private context = new AudioContext()
  private analyser = this.context.createAnalyser()
  private sources = new Set<AudioBufferSourceNode>()
  private cursor = 0
  private input?: MediaStream
  private socket?: Socket
  private turn = 0
  private sequence = 0
  private talking = false
  private silence = 0
  private noiseFloor = 0
  private onset = 0
  private playbackUntil = 0
  private frames = 0
  private preroll: Uint8Array[] = []
  private stopped = false
  private teacher = false
  private pendingIdle?: Event
  private demo?: AbortController
  private inputWave: number[] = []
  private outputWave: number[] = []
  private levels = new Float32Array(this.analyser.fftSize)
  constructor(
    private event: (data: Event) => void,
    private onError: (message: string) => void,
  ) {
    this.analyser.connect(this.context.destination)
    void this.context.resume()
  }
  get volume() {
    this.analyser.getFloatTimeDomainData(this.levels)
    return Math.min(1, Math.sqrt(this.levels.reduce((a, b) => a + b * b, 0) / this.levels.length) * 6)
  }
  get waves() {
    return [this.outputWave, this.inputWave]
  }
  get playing() {
    return this.sources.size > 0
  }
  private play(bytes: Uint8Array, rate = 1) {
    if (this.stopped || !bytes.length) return
    const pcm = new Int16Array(bytes.slice().buffer)
    const buffer = this.context.createBuffer(1, pcm.length, 24000)
    const samples = buffer.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i] / 32768
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = rate
    source.connect(this.analyser)
    source.onended = () => {
      this.sources.delete(source)
      source.disconnect()
      if (!this.playing && this.pendingIdle) {
        this.event(this.pendingIdle)
        this.pendingIdle = undefined
      }
    }
    this.sources.add(source)
    const start = Math.max(this.context.currentTime + 0.015, this.cursor)
    source.start(start)
    this.cursor = start + buffer.duration / rate
    this.playbackUntil = this.cursor + 0.15
    for (let i = 0; i < samples.length; i += 480)
      this.outputWave.push(Math.max(...samples.subarray(i, i + 480).map(Math.abs)))
  }
  private stopPlayback() {
    this.pendingIdle = undefined
    this.demo?.abort()
    for (const source of this.sources) source.stop()
    this.sources.clear()
    this.cursor = 0
    this.playbackUntil = 0
  }
  async listenExample(userId: string, text: string, slow: boolean) {
    this.stopPlayback()
    this.outputWave = []
    const demo = (this.demo = new AbortController())
    const response = await request(
      '/api/example?userId=' + userId + '&text=' + encodeURIComponent(text),
      undefined,
      'GET',
      demo.signal,
    )
    if (!response.ok) throw Error('示范音频暂不可用')
    const pcm = new Uint8Array(await response.arrayBuffer())
    if (!demo.signal.aborted) this.play(pcm, slow ? 0.75 : 1)
  }
  private receive = (data: string | Uint8Array) => {
    if (this.stopped) return
    if (typeof data === 'string') {
      const event = JSON.parse(data)
      if (
        this.teacher &&
        event.turnId === this.turn &&
        event.type === 'state' &&
        event.value === 'idle' &&
        this.playing
      ) {
        this.pendingIdle = event
        return
      }
      if (event.turnId === this.turn)
        this.event(event.type === 'evaluation.result' ? { ...event, score: event } : event)
    } else {
      const packet = unpack(data, 2)
      if (packet.turnId === this.turn) this.play(packet.pcm)
    }
  }
  private async open(options: SessionOptions, speaker?: string) {
    if (this.socket || this.stopped) return
    this.teacher = options.mode === 'teacher'
    if (speaker && 'setSinkId' in this.context)
      await (this.context as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(speaker)
    const socket = await connect(this.receive, (code) => {
      if (this.stopped) return
      if (code === 4001) location.reload()
      else this.onError('连接中断，请重新连接。')
    })
    if (this.stopped) {
      socket.close()
      return
    }
    this.socket = socket
    socket.send(
      JSON.stringify({
        type: 'session.start',
        ...options,
        deviceId: localStorage.device,
        audioFormat: 'pcm16k',
      }),
    )
  }
  async ask(userId: string, text: string, speaker?: string) {
    await this.open({ userId, mode: 'teacher', topic: '小学全科' }, speaker)
    if (this.stopped) return
    this.stopPlayback()
    this.talking = false
    this.onset = 0
    this.preroll = []
    this.socket!.send(JSON.stringify({ type: 'teacher.ask', turnId: ++this.turn, text }))
  }
  async start(options: SessionOptions, device?: string, speaker?: string) {
    const input = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: options.mode === 'practice',
        deviceId: device ? { exact: device } : undefined,
      },
    })
    if (this.stopped) {
      input.getTracks().forEach((t) => t.stop())
      return
    }
    this.input = input
    input.getAudioTracks()[0].onended = () => this.onError('麦克风已断开')
    await this.open(options, speaker)
    if (this.stopped) return
    await this.context.audioWorklet.addModule('/capture.js')
    if (this.stopped) return
    const worklet = new AudioWorkletNode(this.context, 'capture')
    worklet.port.onmessage = (e) => this.capture(new Int16Array(e.data), options.mode === 'practice')
    this.context.createMediaStreamSource(input).connect(worklet)
    worklet.connect(this.context.destination)
  }
  private speechStarted(rms: number) {
    // Each block is 20 ms. Keep the noise estimate stable during speech and
    // through the short echo tail after the last playback buffer.
    const playing = this.context.currentTime < this.playbackUntil
    const threshold = Math.max(playing ? 0.032 : 0.018, this.noiseFloor * (playing ? 3.5 : 2.5))
    if (rms >= threshold) {
      this.onset++
    } else {
      this.onset = Math.max(0, this.onset - 2)
      if (!playing && !this.onset) {
        const rate = rms < this.noiseFloor ? 0.15 : 0.04
        this.noiseFloor += (rms - this.noiseFloor) * rate
      }
    }
    return this.onset >= (playing ? 11 : 7)
  }
  private capture(samples: Int16Array, practice: boolean) {
    if (this.stopped || !this.socket || !this.input) return
    const rms = Math.sqrt(samples.reduce((sum, n) => sum + n * n, 0) / samples.length) / 32768
    const bytes = new Uint8Array(samples.buffer)
    if (!this.talking) {
      this.preroll.push(bytes)
      if (this.preroll.length > (practice ? 8 : 20)) this.preroll.shift()
      if (practice ? rms < 0.018 : !this.speechStarted(rms)) return
      this.onset = 0
      this.stopPlayback()
      if (this.turn) this.socket.send(JSON.stringify({ type: 'interrupt', turnId: this.turn }))
      this.turn++
      this.sequence = this.frames = this.silence = 0
      this.talking = true
      this.inputWave = []
      this.event({ turnId: this.turn, type: 'state', value: 'listening' })
      for (const item of this.preroll) this.socket.send(frame(1, this.turn, this.sequence++, item))
      this.preroll = []
    } else this.socket.send(frame(1, this.turn, this.sequence++, bytes))
    this.inputWave.push(Math.min(1, rms * 5))
    const quietThreshold = practice ? 0.012 : Math.max(0.012, this.noiseFloor * 1.5)
    this.silence = rms < quietThreshold ? this.silence + 1 : 0
    if (this.silence >= (this.teacher ? 32 : 18) || ++this.frames >= 950) {
      this.talking = false
      this.socket.send(JSON.stringify({ type: 'audio.commit', turnId: this.turn }))
      if (practice) this.releaseMic()
    }
  }
  private releaseMic() {
    this.input?.getTracks().forEach((track) => track.stop())
    this.input = undefined
  }
  close() {
    this.stopped = true
    this.stopPlayback()
    this.releaseMic()
    this.socket?.close()
    void this.context.close()
  }
}
