# LangGuru

TypeScript / React client, Node.js gateway, PostgreSQL and Tauri 2. The gateway connects to the existing speech services over loopback. The TypeScript adapter owns the TTS queue and cancellation.

## Local setup

Use Node 22.16+ and PostgreSQL with a database role that can log in and create tables. Install dependencies and the quantized English phoneme model.

```bash
npm ci
npm run model
cp -n .env.example .env
chmod 600 .env
```

Fill in the PostgreSQL variables in `.env`. This workspace already has a local configuration for `lang_guru`. Set `DASHSCOPE_API_KEY` and `DASHSCOPE_MODEL` for Bailian. The default endpoint is the OpenAI-compatible DashScope API. Set `DASHSCOPE_URL` to your plan's compatible base URL if required. The text model setting offers Bailian, automatic fallback to Ollama, and local Ollama. Set `OLLAMA_MODEL` to an installed chat model. The example uses `qwen3.5:9b` and runs Ollama on the CPU to reserve GPU memory for speech. Automatic fallback retries locally only if Bailian fails before sending any text. The same token budget applies to both providers. The client asks for consent before sending transcribed text to Bailian. Without a configured provider, chat uses a fixed practice prompt and correction is unavailable.

In 设置 → 学习语言, choose English or Mandarin. Mandarin lessons use simplified characters, pinyin and English meanings. Mandarin shadowing compares the local ASR transcript against the target characters. English shadowing uses the phoneme scorer. The selected language filters the daily plan, history and review queue.

In 设置 → 文本模型, select a provider and its model. Choose 本地 Ollama → qwen3.5:2b for the lightweight local model. Automatic fallback lets you select both models. The server defaults apply to accounts with no explicit model selection.

Open 小学全科 to ask Mia questions in Mandarin by voice or text. Select grades 1–6 to adjust the explanation level. The grade is saved per account and changing it starts a new conversation. Follow-ups share the current session until you stop or leave the page. This mode uses the configured text model and local speech services, skips language corrections and groups its questions separately in 学习记录. Model answers can contain errors.

The gateway applies `server/schema.sql` and seeds the content automatically. Create a separate app account with a password of at least eight characters.

```bash
read -rs -p 'LangGuru password ' password
printf '%s' "$password" | npm run account -- learner
unset password
```

Start the following in separate terminals. Use the existing model services with their own environments.

```bash
~/ai/fun-asr/scripts/start-funasr.sh --host 127.0.0.1 --port 8000
```

```bash
HOST=127.0.0.1 PORT=8002 ~/ai/tts/run_online_server.sh
```

```bash
npm run build
npm run server
```

After `npm ci` and `npm run model`, build the web client and native Tauri executable with `npm run build:native`. On Linux this builds the desktop shell. Mobile packaging still requires the relevant Android or Apple build tools.

Run all four lifecycle operations through the executable project script:

```bash
scripts/guru start
scripts/guru stop
scripts/guru restart
scripts/guru status
```

The script starts Fun-ASR on loopback port 8000, Qwen3-TTS on loopback port 8002, the TypeScript gateway and TTS adapter on 8088 and 8001, and direct HTTPS/WSS on 8443 when certificates exist in the configured TLS directory. Set `SPEAKMATE_TLS_DIR` before running the script to select a different certificate directory. Process IDs and logs are stored in `${XDG_STATE_HOME:-~/.local/state}/language-guru`. Stop and restart only signal processes started by the script.

Open `http://localhost:8088` on the server for local development or run `npm run dev` for hot reload on localhost. Check `/health` for database and speech service availability. The API is designed for a trusted private network. Application login controls the UI. The business endpoints accept user identifiers directly, including history, deletion and database backup. Restrict network access to trusted devices.

## Private TLS

Create a private root once. Issue a new server certificate when the SANs change or the leaf needs renewal. The current host uses `sam-pc` with its detected LAN and Tailscale IP addresses. Keep the keys in the protected directory outside the repository. The root CA certificate is copied to the ignored `src-tauri/ca.pem` file for native clients. Distribute only the public `ca.crt` or `ca.mobileconfig` via a trusted channel. Verify the SHA-256 fingerprint before installing.

```bash
scripts/tls.sh root
scripts/tls.sh issue DNS:sam-pc,IP:192.168.163.189,IP:100.88.155.79
scripts/tls.sh profile
```

Use either the built-in TLS listener or Bifrost. For the built-in listener, set the following before starting the gateway.

```bash
export SPEAKMATE_TLS_DIR="$HOME/.config/speakmate/tls"
export SPEAKMATE_HOST=0.0.0.0
export SPEAKMATE_CA_PROFILE="$SPEAKMATE_TLS_DIR/ca.mobileconfig"
npm run server
```

For Bifrost, leave `SPEAKMATE_TLS_DIR` unset and run the proxy from the certificate directory. Edit `listen_addr` in the copied config to bind to the intended LAN or Tailscale interface. Both methods default to loopback. The proxy forwards the TLS entry on 8443 to the gateway on 8088 and TTS adapter on 8001. For remote access use the matching hostname in the certificate and connect over HTTPS/WSS.

```bash
cp scripts/bifrost.json "$HOME/.config/speakmate/tls/"
cd "$HOME/.config/speakmate/tls"
~/sources/Bifrost-Bridge/target/release/bifrost-bridge -c bifrost.json
```

The installed Bifrost binary on this machine has a Rustls provider conflict. A temporary build with the following line at the beginning of its `main` function passed the HTTPS and WebSocket browser flow. Rebuild Bifrost with an explicit provider or use the gateway's direct TLS listener.

```rust
let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
```

For a browser, import the root in the OS/browser trust store. On iOS, install the profile and enable full trust in Settings → General → About → Certificate Trust Settings. The optional `SPEAKMATE_CA_PROFILE` absolute path enables the profile link at `/api/ca.mobileconfig`.

## Native shell

Copy the public certificate to `src-tauri/ca.pem` before building. Multiple PEM roots can be concatenated during a rotation. The shell uses these roots for its HTTPS and WSS clients. A build without a bundled root can compile but refuses native network requests. On the first connection failure, enter the HTTPS server origin and port.

```bash
cp "$HOME/.config/speakmate/tls/ca.crt" src-tauri/ca.pem
npm run tauri -- dev
```

On macOS, the shell opens the certificate in the system installer. On Android, the installer opens system security settings on Android 11 and later. On iOS, use the profile download or transfer it separately if Safari cannot yet trust the server. Run the mobile setup script after initializing each target to add microphone permissions and the Android certificate plugin.

```bash
npm run tauri -- android init
npm run mobile -- android
npm run tauri -- android dev
```

On a Mac with Xcode, substitute `ios` for `android`. The current client uses Web Audio with echo cancellation and a local volume-based VAD. Native microphone permissions, audio routing, certificate installation and rendering still require testing on physical devices.

## Versioning and verification

The local startup page checks shell and API compatibility before importing the app. Set `MIN_SHELL_VERSION`, `LATEST_SHELL_VERSION` and `UPDATE_URL` for a shell release. Setting `WEB_BUNDLE_VERSION` publishes the built `dist/app.js` with a SHA-256 manifest and shell range. The client verifies downloaded and cached bundles before execution. Keep the local assets compatible with the published bundle.

```bash
npm test
npm run build
npm run benchmark:voice
cargo check --manifest-path src-tauri/Cargo.toml
```

The voice benchmark requires the running gateway and speech services. It sends a fixed sample from local TTS through the normal chat WebSocket, measures time from audio commit to the first PCM frame, and removes its temporary learner data. Only the resulting text goes to Bailian. Set `BENCHMARK_RUNS` to repeat the measurement.

Choose 3D · Mia for the textured depth mesh based on the tutor portrait, or 3D · 自定义 for the stylized avatar and custom GLB files.

The pronunciation scorer uses CPU ONNX inference, eSpeak NG reference phones and CTC sequence alignment. The scores are estimates based on conditional phoneme confidence, timing and energy. Word alignment accuracy, stress scores and thresholds need calibration on a labeled English speech set. The source model is the quantized ONNX Community conversion of `facebook/wav2vec2-lv-60-espeak-cv-ft`. Audio is processed in memory. Only scores and text are retained.

The installed Bifrost version buffers non-SSE HTTP responses, including raw PCM. The app uses WSS for live playback. Use direct TLS for external clients that need unbuffered HTTP PCM.

The TTS adapter accepts `requestId` at `POST /tts/stream` and `POST /tts/cancel`. Queued work is removed immediately. Active work is cancelled by disconnecting the upstream response, which stops generation at a chunk boundary. The upstream service owns GPU locking. The gateway stores recent practice history and provides a JSON export and a `pg_dump -Fc` backup for the entire configured database.
