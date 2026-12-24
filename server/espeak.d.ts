declare module 'espeak-ng' {
  export default function espeak(options: {
    arguments: string[]
  }): Promise<{ FS: { readFile(path: string, options: { encoding: string }): string } }>
}
