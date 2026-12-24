import { readFile } from 'node:fs/promises'
import ort from 'onnxruntime-node'
import { type Settings, type Score } from '../shared'

type Target = { ipa: string; stressed: boolean }
type Heard = { ipa: string; confidence: number; energy: number; frame: number }
const tips: Record<string, string> = {
  θ: '舌尖轻触上齿，送气，声带不振动。',
  ð: '舌尖轻触上齿，轻轻振动声带。',
  ɹ: '舌尖向后抬起，避免接触上颚。',
  w: '双唇收圆，快速滑向下一个元音。',
  v: '上齿轻触下唇，振动声带。',
  f: '上齿轻触下唇，轻轻吹气。',
  ŋ: '舌后部抬起，让气流从鼻腔通过。',
  æ: '嘴巴张大，舌尖靠近下齿。',
  ɪ: '嘴唇放松，舌前部略抬，短促发音。',
  ə: '放松舌头和下巴，轻短发音。',
  l: '舌尖抵住上齿龈，气流从舌侧通过。',
  s: '舌尖靠近上齿龈，持续送气。',
  ʃ: '嘴唇略收圆，舌面抬高，持续送气。',
}
const average = (values: number[]) =>
  values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0
const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)))

// Align CTC emissions to the reference, allowing insertions and omitted phones.
export function align(target: Target[], heard: Heard[]) {
  const n = target.length,
    m = heard.length
  const cost = Array.from({ length: n + 1 }, () => new Float32Array(m + 1))
  for (let i = 0; i <= n; i++) cost[i][0] = i
  for (let j = 0; j <= m; j++) cost[0][j] = j
  const substitution = (i: number, j: number) => (target[i - 1].ipa === heard[j - 1].ipa ? 0 : 1.25)
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      cost[i][j] = Math.min(cost[i - 1][j] + 1, cost[i][j - 1] + 1, cost[i - 1][j - 1] + substitution(i, j))
    }
  const aligned: Array<Heard | undefined> = Array(n)
  let i = n,
    j = m
  while (i && j) {
    if (cost[i][j] === cost[i - 1][j - 1] + substitution(i, j)) aligned[--i] = heard[--j]
    else if (cost[i][j] === cost[i - 1][j] + 1) i--
    else j--
  }
  return aligned
}
export function grade(
  words: string[],
  phones: Target[][],
  heard: Heard[],
  strictness: Settings['strictness'],
): Extract<Score, { recognized?: undefined }> {
  const target = phones.flat()
  const aligned = align(target, heard)
  const threshold = { child: 55, adult: 70, strict: 85 }[strictness]
  let offset = 0
  const results = words.map((word, i) => {
    const phonemes = phones[i].map(({ ipa }) => {
      const sound = aligned[offset++]
      const score = sound ? clamp(sound.confidence * (sound.ipa === ipa ? 100 : 25)) : 0
      return {
        ipa,
        score,
        low: score < threshold,
        suggestion: tips[ipa] ?? '先慢速听示范，模仿口型，再连读整个单词。',
      }
    })
    return {
      word,
      phonemes,
      omitted: phonemes.every((p) => p.score === 0),
      score: average(phonemes.map((p) => p.score)),
    }
  })
  const all = results.flatMap((w) => w.phonemes)
  const low = all.filter((p) => p.low).sort((a, b) => a.score - b.score)
  const accuracy = average(all.map((p) => p.score))
  const completeness = clamp((100 * aligned.filter(Boolean).length) / target.length)
  const gaps = heard.slice(1).map((h, i) => Math.max(0, h.frame - heard[i].frame - 15))
  const fluency = heard.length ? clamp(100 - gaps.reduce((a, b) => a + b, 0) * 3) : 0
  const energy = average(heard.map((h) => h.energy * 10000))
  const stressed = target.flatMap((p, i) =>
    p.stressed ? [clamp((10000 * (aligned[i]?.energy ?? 0) * 80) / Math.max(1, energy))] : [],
  )
  const stress = stressed.length ? average(stressed) : accuracy
  const sentence = clamp(accuracy * 0.5 + completeness * 0.2 + fluency * 0.15 + stress * 0.15)
  return {
    overall: words.length === 1 ? accuracy : sentence,
    sentence,
    accuracy,
    fluency,
    completeness,
    stress,
    words: results,
    lowPhonemes: [...new Set(low.map((p) => p.ipa))],
    suggestions: [...new Set(low.map((p) => p.ipa + ' ' + p.suggestion))],
  }
}
const model = async () => {
  const vocab: Record<string, number> = JSON.parse(await readFile('models/vocab.json', 'utf8'))
  const symbols = Object.keys(vocab)
    .filter((s) => vocab[s] > 3)
    .sort((a, b) => b.length - a.length)
  const labels = Object.fromEntries(Object.entries(vocab).map(([s, i]) => [i, s]))
  const network = await ort.InferenceSession.create('models/phonemes.onnx', {
    intraOpNumThreads: 4,
    executionProviders: ['cpu'],
  })
  return { symbols, labels, network }
}
let engine: ReturnType<typeof model> | undefined

async function reference(words: string[], accent: string, symbols: string[]) {
  const { default: espeak } = await import('espeak-ng')
  const cli = await espeak({
    arguments: [
      '--phonout',
      'generated',
      '-q',
      '-b=1',
      '--ipa=3',
      '-v',
      accent.toLowerCase(),
      words.join(' '),
    ],
  })
  const ipa = cli.FS.readFile('generated', { encoding: 'utf8' }).trim().split(/\s+/)
  if (ipa.length !== words.length) throw Error('Unsupported reference text')
  return ipa.map((word: string) => {
    const result: Target[] = []
    let stressed = false
    let rest = word.replace(/[ˌ\u200d_]/g, '')
    while (rest) {
      if (rest.startsWith('ˈ')) {
        stressed = true
        rest = rest.slice(1)
        continue
      }
      const token = symbols.find((s) => rest.startsWith(s)) ?? rest[0]
      result.push({ ipa: token, stressed })
      stressed = false
      rest = rest.slice(token.length)
    }
    return result
  })
}

export function matchMandarin(text: string, recognized: string): Score {
  const characters = (value: string) => Array.from(value.replace(/[\p{P}\p{Z}\s]/gu, ''))
  const target = characters(text)
  const heard = characters(recognized)
  if (!target.length || !heard.length) throw Error('No speech detected')
  const aligned = align(
    target.map((ipa) => ({ ipa, stressed: false })),
    heard.map((ipa, frame) => ({ ipa, frame, confidence: 1, energy: 0 })),
  )
  const words = target.map((word, i) => ({
    word,
    score: aligned[i]?.ipa === word ? 100 : 0,
    omitted: !aligned[i],
    phonemes: [],
  }))
  const matches = words.filter((item) => item.score === 100).length
  const overall = Math.round((100 * matches) / Math.max(target.length, heard.length))
  return { recognized, words, overall }
}

export async function evaluate(
  text: string,
  pcm: Uint8Array,
  options: Pick<Settings, 'accent' | 'strictness'>,
) {
  const words = text.match(/[a-z]+(?:'[a-z]+)*/gi)
  if (!words || pcm.length < 3200 || pcm.length > 640000 || pcm.length % 2)
    throw Error('Invalid practice input')
  const { network, symbols, labels } = await (engine ??= model().catch((error) => {
    engine = undefined
    throw error
  }))
  const phones = await reference(words, options.accent, symbols)
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const samples = Float32Array.from({ length: pcm.length / 2 }, (_, i) => view.getInt16(i * 2, true) / 32768)
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length
  const deviation = Math.sqrt(samples.reduce((a, b) => a + (b - mean) ** 2, 0) / samples.length)
  if (deviation < 0.001) throw Error('No speech detected')
  const normalized = samples.map((s) => (s - mean) / deviation)
  const { logits } = await network.run({
    input_values: new ort.Tensor('float32', normalized, [1, samples.length]),
  })
  const [, frames, width] = logits.dims
  const data = logits.data as Float32Array
  const heard: Heard[] = []
  let previous = 0
  for (let frame = 0; frame < frames; frame++) {
    const row = data.subarray(frame * width, (frame + 1) * width)
    let best = 0
    for (let j = 1; j < width; j++) if (row[j] > row[best]) best = j
    if (best > 3 && best !== previous) {
      // GOP proxy: posterior of the winning phone, conditional on a non-blank emission.
      const confidence = 1 / row.subarray(4).reduce((a, b) => a + Math.exp(b - row[best]), 0)
      const energy = Math.sqrt(
        samples.subarray(frame * 320, frame * 320 + 400).reduce((a, b) => a + b * b, 0) / 400,
      )
      heard.push({ ipa: labels[best], confidence, energy, frame })
    }
    previous = best
  }
  return grade(words, phones, heard, options.strictness)
}
