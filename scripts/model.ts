import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'

const base = 'https://huggingface.co/onnx-community/wav2vec2-lv-60-espeak-cv-ft-ONNX/resolve/main/'
await mkdir('models', { recursive: true })
for (const [source, target, hash] of [
  [
    'onnx/model_quantized.onnx',
    'phonemes.onnx',
    '3d1479b5c70836645a4310902479f7f7e8bbc8c16c58745d918804f4f6f9d120',
  ],
  ['vocab.json', 'vocab.json', 'd732ab2456c0c017930001dc9af0b41b3b93d25b2eb9740bf9d925508d7d87d0'],
]) {
  const response = await fetch(base + source)
  if (!response.ok || !response.body) throw Error('Model download failed: ' + response.status)
  const temp = 'models/' + target + '.part'
  const digest = createHash('sha256')
  const data = Readable.from(response.body)
  data.on('data', (chunk) => digest.update(chunk))
  try {
    await pipeline(data, createWriteStream(temp))
    if (digest.digest('hex') !== hash) throw Error('Invalid checksum for ' + source)
    await rename(temp, 'models/' + target)
  } finally {
    await rm(temp, { force: true })
  }
}
