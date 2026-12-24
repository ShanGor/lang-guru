import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const android = 'src-tauri/gen/android/app/src/main'
const ios = 'src-tauri/gen/apple/SpeakMate_iOS/Info.plist'
if (process.argv[2] === 'android') {
  const manifest = join(android, 'AndroidManifest.xml')
  const content = await readFile(manifest, 'utf8')
  if (!content.includes('android.permission.RECORD_AUDIO')) {
    await writeFile(
      manifest,
      content.replace(
        '<application',
        '<uses-permission android:name="android.permission.RECORD_AUDIO"/>\n    <application',
      ),
    )
  }
  await copyFile(
    'src-tauri/android/CertificatePlugin.kt',
    join(android, 'java/com/languageguru/speakmate/CertificatePlugin.kt'),
  )
} else if (process.argv[2] === 'ios') {
  const content = await readFile(ios, 'utf8')
  if (!content.includes('NSMicrophoneUsageDescription')) {
    const keys = (await readFile('src-tauri/Info.plist', 'utf8')).split('<dict>')[1].split('</dict>')[0]
    await writeFile(ios, content.replace('<dict>', '<dict>' + keys))
  }
} else throw Error('Specify android or ios')
