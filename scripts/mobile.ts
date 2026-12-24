import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const android = 'src-tauri/gen/android/app/src/main'
const ios = 'src-tauri/gen/apple/LangGuru_iOS/Info.plist'
if (process.argv[2] === 'android') {
  const manifest = join(android, 'AndroidManifest.xml')
  let content = await readFile(manifest, 'utf8')
  // WebView requires both permissions even when the user has already granted microphone access.
  for (const permission of ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS']) {
    if (!content.includes(permission)) {
      content = content.replace('<application', `<uses-permission android:name="${permission}"/>\n    <application`)
    }
  }
  await writeFile(manifest, content)
  const kotlin = join(android, 'java/com/languageguru/langguru')
  for (const file of ['MainActivity.kt', 'CertificatePlugin.kt']) {
    await copyFile(join('src-tauri/android', file), join(kotlin, file))
  }
  await copyFile('src-tauri/android/jackson.pro', join(android, '../../jackson.pro'))
} else if (process.argv[2] === 'ios') {
  const content = await readFile(ios, 'utf8')
  if (!content.includes('NSMicrophoneUsageDescription')) {
    const keys = (await readFile('src-tauri/Info.plist', 'utf8')).split('<dict>')[1].split('</dict>')[0]
    await writeFile(ios, content.replace('<dict>', '<dict>' + keys))
  }
} else throw Error('Specify android or ios')
