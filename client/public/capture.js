// Downsample the device clock to 20 ms PCM16 blocks, retaining fractional phase.
class Capture extends AudioWorkletProcessor {
  block = new Int16Array(320)
  offset = 0
  phase = 0
  sum = 0
  count = 0
  process(inputs) {
    for (const sample of inputs[0]?.[0] ?? []) {
      this.sum += sample
      this.count++
      this.phase += 16000
      if (this.phase < sampleRate) continue
      this.phase -= sampleRate
      this.block[this.offset++] = Math.max(-32768, Math.min(32767, this.sum * 32768 / this.count))
      this.sum = this.count = 0
      if (this.offset === 320) {
        this.port.postMessage(this.block.buffer, [this.block.buffer])
        this.block = new Int16Array(320)
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('capture', Capture)
