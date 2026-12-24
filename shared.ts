import { z } from 'zod'

export const apiVersion = '1.0'
export const shellVersion = '1.0.0'
export const webVersion = '1.0.0'
export const bailianModels = ['qwen3.8-flash', 'qwen3.6-flash', 'qwen3.7-plus', 'qwen3.8-max'] as const
export const ollamaModels = ['qwen3.5:2b', 'qwen3.5:9b'] as const
export const settings = z.object({
  grade: z.number().int().min(1).max(6).default(3),
  language: z.enum(['en', 'zh']).default('en'),
  bailianModel: z.enum(['', ...bailianModels]).default(''),
  ollamaModel: z.enum(['', ...ollamaModels]).default(''),
  accent: z.enum(['en-US', 'en-GB']).default('en-US'),
  speed: z.enum(['slow', 'normal', 'fast']).default('normal'),
  strictness: z.enum(['child', 'adult', 'strict']).default('adult'),
  correction: z.enum(['low', 'medium', 'high']).default('medium'),
  provider: z.enum(['bailian', 'auto', 'ollama']).default('bailian'),
  level: z.enum(['beginner', 'intermediate', 'advanced']).default('beginner'),
  count: z.number().int().min(5).max(10).default(5),
  budget: z.number().int().min(100).max(1000000).default(10000),
  cloudConsent: z.boolean().default(false),
})
export type Settings = z.infer<typeof settings>
export type Card = {
  pinyin?: string
  text: string
  meaning?: string
  ipa?: string
  example?: string
  kind: string
  id?: number
}
export type Phone = {
  ipa: string
  score: number
  suggestion: string
  low: boolean
}
export type Score = {
  overall: number
  words: { word: string; score: number; omitted: boolean; phonemes: Phone[] }[]
} & (
  | { recognized: string }
  | {
      recognized?: undefined
      sentence: number
      accuracy: number
      fluency: number
      completeness: number
      stress: number
      lowPhonemes: string[]
      suggestions: string[]
    }
)
export type Correction = {
  type: string
  severity: string
  original: string
  suggestion: string
  explanation: string
  follow_up: string
}
export type History = {
  attempts: { target: string; score: Score; created_at: string }[]
  messages: {
    input: string
    reply: string
    created_at: string
    mode: string
  }[]
  corrections: Correction[]
  stats: { phoneme: string; count: number }[]
  reviews: Card[]
  streak: number
  tokens: number
}
export type Manifest = {
  version: string
  minShellVersion: string
  maxShellVersion: string
  apiVersion: string
  sha256: string
  url: string
}
export type Meta = {
  apiVersion: string
  minShellVersion: string
  latestShellVersion: string
  action: string
  updateUrl: string
  webBundle?: Manifest
}

export const headerSize = 17
export function frame(type: 1 | 2, turn: number, seq: number, pcm: Uint8Array) {
  const bytes = new Uint8Array(headerSize + pcm.length)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, type)
  view.setUint32(1, turn, true)
  view.setUint32(5, seq, true)
  view.setUint32(9, type === 1 ? 16000 : 24000, true)
  view.setUint8(13, 1)
  bytes.set(pcm, headerSize)
  return bytes
}
export function unpack(bytes: Uint8Array, type: 1 | 2) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    bytes.length <= headerSize ||
    !(bytes.length % 2) ||
    bytes[0] !== type ||
    bytes[13] !== 1 ||
    view.getUint32(9, true) !== (type === 1 ? 16000 : 24000)
  )
    throw Error('Invalid PCM frame')
  return {
    turnId: view.getUint32(1, true),
    seq: view.getUint32(5, true),
    pcm: bytes.subarray(headerSize),
  }
}
