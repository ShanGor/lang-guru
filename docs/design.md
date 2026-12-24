# 英语口语陪练 App 设计文档

> 文档版本：v2.4  
> 对应需求：PRD v2.4  
> 设计原则：C/S 架构、本机服务端、本地语音链路、云/本机文本 LLM、旁路评测纠错、客户端渲染虚拟人、LAN/Tailscale 裸机部署、自签名 TLS、延迟可控  
> 既有资产：`~/ai/fun-asr`（Fun-ASR 本地 ASR）、`~/ai/tts`（Qwen3-TTS 本地 TTS）、`~/sources/Bifrost-Bridge`（反向代理）、本机 PostgreSQL、Tailscale

---

## 1. 设计目标与约束

### 1.1 设计目标

- 采用 C/S 架构：本机 RTX 5080 作为服务端，Android/iOS/macOS 作为客户端；
- 复用本机已有的 Fun-ASR 与 Qwen3-TTS，形成“听—想—说”语音链路；
- 发音评测独立旁路运行在服务端 CPU，不阻塞对话；
- 纠错与对话分离，保证陪聊自然度；
- 虚拟人作为主界面，**2D/3D 渲染完全放在客户端**，不占用服务端 GPU；
- 文本 LLM 默认使用百炼文本模型（Token Plan），降低服务端显存压力；可选本地 Ollama 回退；
- 音频不离开用户本机服务端/局域网，仅文本发送云端文本模型；
- 服务端采用家庭 LAN/Tailscale 裸机运行，启用**自建私有 CA 签发的自签名 TLS**，不做接口级鉴权；通过 Tailscale 让手机端访问本机，`Bifrost-Bridge` 作为反向代理/TLS 终止入口；
- 发布 App 时内置**私有 CA 公钥证书**（或 SPKI pin）用于校验服务器证书；CA 私钥与服务器私钥仅存服务端，绝不放进客户端/仓库；浏览器/PWA 需手动安装并信任 CA；
- 学习记录、用户、会话等持久化数据使用本机 PostgreSQL，不使用 SQLite；
- 版本治理：Tauri 壳、远程 Web 资源、服务端 API 三层版本握手；API 破坏性变更或壳低于最低支持版本时，由**本地壳内置强制升级页**拦截进入主界面，避免远程页面与本地壳不匹配导致白屏/打不开。

### 1.2 关键约束与既有服务事实

- `~/ai/fun-asr`：本地服务，默认 `127.0.0.1:8000`，无鉴权；提供 `WS /ws`（PCM16 单声道 16kHz 输入，partial/final 输出）、`POST /v1/audio/transcriptions`、`GET /health`；默认 ASR 为 Fun-ASR-Nano-2512，含 VAD/说话人模型，GPU 占用需实测；
- `~/ai/tts`：本地服务，上游监听 `127.0.0.1:8002`，适配器监听 `127.0.0.1:8001`，无鉴权；提供 `POST /tts/stream`（句子级流式，响应头 `X-Sample-Rate: 24000`、`X-Format: pcm16le`）、`POST /tts`、`GET /health`、`GET /voices`；基于 Qwen3-TTS 1.7B，GPU 推理串行加锁，首句首音频约 1–2s（RTX 5080 实测 README 描述），支持分片流式输出；**已确认在 TypeScript TTS 适配器中提供取消接口**，用于打断时取消排队/生成中的请求；
- 现有 Fun-ASR/TTS 默认只监听回环且无认证；按当前 MVP 口径：服务端在家庭 LAN/Tailscale 裸机运行，使用**私有 CA 签发的自签名 TLS**，不做接口级鉴权；对外统一经 Bifrost-Bridge TLS 入口（如 `:8443`）访问网关 `8088` 与 TTS `8001`（内部回环保持 HTTP）；如需客户端直连 8088/8001，则同样启用由该 CA 签发的 TLS；Fun-ASR `8000` 默认仅本机网关内部访问；不得映射到公网；
- 百炼实时语音（ASR+LLM+TTS 一体）**不是 MVP 必需**：本地已有 ASR 与 TTS，引入云端实时语音会重复建设、上传音频并产生音频 Credits；仅作为后续可选实验/对比模式；
- 文本 LLM 仍需保留（对话与纠错）：默认百炼文本模型，仅发送文本；如启用本地 Ollama 需与 ASR/TTS 竞争 16GB 显存，必须实测后再决定；
- Tauri 2 支持 macOS、Android、iOS，一代码多端；但使用系统 WebView（macOS/iOS WKWebView、Android System WebView），录音/低延迟播放/AEC/WebGL2 表现需 M0 真机验证，必要时用原生 Rust/平台插件补齐音频能力；
- 客户端 3D 渲染节省服务端算力，但会把 GPU/电量/发热压力转移到手机；需要轻量模型与画质降级，低端设备回落 2D；
- 生成式 3D 视频（如 DyStream/AVTR 类）本质是服务端 GPU 推理，与“3D 渲染在客户端”目标冲突，不纳入本设计；客户端 3D 采用预绑定骨骼/Blendshape 的 VRM/glTF 实时渲染；
- 网络与安全边界：家庭 LAN + Tailscale 私有网络 + 自签名 TLS；不做服务端接口鉴权；`~/sources/Bifrost-Bridge` 作为反向代理（支持 HTTP/WebSocket 转发与 TLS 终止）可按路径/Host 统一路由到网关 8088、TTS 8001 等；手机 App 自身必须有登录鉴权（App 层用户登录）；后续发布公网前再补接口鉴权与公网 CA 证书；
- 证书与信任约束（重要）：采用“**私有 CA 根证书 + 服务器叶子证书**”，不是把同一个自签名证书同时当 CA 和服务器证书；客户端内置 CA 公钥证书/SPKI pin，校验服务器证书链、SAN 与有效期。Tauri 原生 Rust HTTP/WS 客户端可加载内置 CA；但 WebView 直接加载远程 `https://` 时通常走系统信任库，**不会自动信任 App 内置 CA**，需要平台信任处理、让原生 bridge 代理全部请求，或引导用户安装并信任 CA profile。App 内提供证书信任向导：可自动拉起系统弹窗/安装器的平台（macOS/Android）直接触发，受系统限制的平台（iOS、浏览器/PWA）只能提供下载与分步引导，由用户确认信任；不静默安装/信任。浏览器/PWA 使用麦克风/Service Worker 依赖 secure context，必须先在系统安装并信任该 CA；
- 持久化：本机已安装 PostgreSQL，作为服务端唯一业务数据库；客户端仅缓存本地设置/少量数据，不再使用 SQLite；
- 版本兼容约束（重要）：远程 Web 页面和本地壳可能版本不一致，必须有三层版本契约（`shellVersion` / `webBundleVersion` / `apiVersion`）与启动前版本校验；强制升级页必须由本地壳内置而非远程页面提供；iOS/Android 只能引导到商店/测试分发/手动安装，无法静默强制安装；服务端不可达时显示离线而非误判强制升级；只提升 `minShellVersion` 不能替代服务端 API 兼容设计，需保留兼容窗口与版本化 Web 资源。

---

## 2. 总体架构

```mermaid
flowchart LR
    subgraph Client["客户端（Android / iOS / macOS，Tauri 2）"]
        MIC[麦克风采集 + 本地 VAD]
        PLAY[流式播放 + 打断停播]
        AV["虚拟人 2D/3D 渲染<br/>(Three.js / WebGL2)"]
        UI[UI/字幕/纠错卡片]
        CACHE[(本地设置/缓存)]
        GATE["本地壳版本门禁<br/>Version Gate + 强制升级页"]
    end

    NET["LAN / Tailscale<br/>Bifrost-Bridge 反代/TLS 终止<br/>HTTPS/WSS 自签私有 CA"]
    CLOUD["百炼文本模型 API<br/>(仅文本)"]

    subgraph Server["本机服务端（Linux + RTX 5080，裸机）"]
        GW["网关/BFF<br/>TypeScript + WS<br/>:8088 会话编排"]
        ASR["Fun-ASR 服务<br/>127.0.0.1:8000<br/>WS /ws"]
        TTS["Qwen3-TTS 服务<br/>:8001<br/>POST /tts/stream + 取消接口"]
        GOP["GOP 发音评测<br/>CPU 旁路"]
        LLM["文本对话 LLM<br/>百炼文本 (默认) / 本地 Ollama (可选)"]
        GEC["后台文本纠错<br/>百炼文本"]
        DB[(PostgreSQL)]
    end

    GATE -->|"先校验版本/加载兼容Web"| NET
    MIC -->|"WSS: PCM16 16k 上行"| NET
    NET -->|"HTTPS/WSS → 8088"| GW
    NET -->|"HTTPS → 8001"| TTS
    GW -->|"WS 16k PCM16"| ASR
    ASR -->|"partial/final 文本"| GW
    GW -->|"文本流"| LLM
    LLM <-->|"HTTPS 文本"| CLOUD
    LLM -->|"文本回复"| GW
    GW -->|"按句/短分句调用"| TTS
    TTS -->|"24k PCM16LE 流"| GW
    GW -->|"WSS: 24k PCM16 下行"| NET
    NET --> PLAY
    PLAY --> AV
    GW -->|"字幕/状态/纠错"| NET
    NET --> UI
    GW -->|"用户音频 + 目标文本"| GOP
    GOP -->|"评分"| GW
    GW -->|"用户文本"| GEC
    GEC <-->|"HTTPS 文本"| CLOUD
    GEC -->|"纠错 JSON"| GW
    GW --> DB
    UI --> CACHE
```

### 2.1 架构说明

- **主链路**：客户端麦克风 → 本地 VAD → WSS 上传 16k PCM16 → Bifrost TLS 入口（如 `:8443`）→ 服务端网关（8088）→ 本机 Fun-ASR 流式转写 → 文本 LLM → 网关按短句/分句送入 Qwen3-TTS（8001）流式合成 → WSS 下行 24k PCM16LE → 客户端播放 + 客户端虚拟人口型。
- **语音本地化**：ASR、TTS、GOP 均在用户本机服务端；音频不出局域网。默认仅文本发送百炼文本模型；若切本地 Ollama，则文本也不出本机。
- **旁路 1**：用户音频 + 目标文本 → 服务端 GOP 引擎（CPU）→ 音素/单词/句子评分。
- **旁路 2**：用户英文文本 → 文本纠错模型 → 语法/表达纠错 JSON。
- **虚拟人**：客户端本地渲染；服务端只下发 TTS 音频、文本、对话状态与情绪标签，口型由客户端基于播放音频/文本驱动。服务端不提供 3D 渲染算力。
- **存储**：服务端 PostgreSQL 保存用户、学习记录、会话、设置、Token 用量；客户端仅保存本地设置与少量缓存。
- **网络接入**：家庭 LAN + Tailscale 私有网络 + 自签名 TLS；不做服务端接口鉴权；`~/sources/Bifrost-Bridge` 作为 TLS 终止反向代理（路径/Host 路由，支持 WebSocket 隧道），对外 HTTPS/WSS 入口监听如 `:8443`，转发到内部网关 `127.0.0.1:8088` 与 TTS `127.0.0.1:8001`；如客户端需要直接访问 8088/8001，则同样用私有 CA 签发的证书启用 TLS；Fun-ASR `8000` 默认仅由本机网关内部调用。

---

## 3. 技术选型

| 模块 | 选型 | 说明 |
|---|---|---|
| 客户端外壳 | **Tauri 2**（Rust + Web 前端） | 覆盖 macOS / Android / iOS；不选 Electron（移动端不可用）；M0 验证移动端音频与 WebGL2 |
| 客户端 UI | React/Vue/Svelte 等 Web 前端（待定） | 与 Tauri 2 生态兼容 |
| 2D 虚拟人 | PixiJS / Canvas / 轻量 WebGL | 低端设备默认/降级方案 |
| 3D 虚拟人 | Three.js + WebGL2 + VRM/glTF 资源 | 客户端渲染，骨骼/Blendshape 驱动，不依赖 WebGPU；低端机降级 |
| 客户端音频 | 平台原生/Rust 插件优先（AVAudioEngine / AAudio / 平台音频 API），Web Audio 兜底 | 16k 采集、24k 播放、低延迟、AEC、路由与打断本地停播 |
| 本地 VAD | 客户端轻量 VAD（WebRTC VAD/Silero/原生） | 负责端点检测与打断；服务端 Fun-ASR 亦自带 FSMN-VAD |
| 服务端网关/BFF | TypeScript (Node.js + Express) + WebSocket，内部监听 `:8088` | 复用已有语音服务的网络接口；会话编排、限流、取消、DB 访问；MVP 不做接口鉴权；TLS 由 Bifrost 终止或服务自身启用 |
| 客户端接入 | LAN / Tailscale + 自签名 TLS（HTTPS/WSS）；可选 Bifrost-Bridge 反向代理 | 默认访问 `https://<server>:8443` / `wss://<server>:8443/ws`（Bifrost TLS 终止）；客户端内置私有 CA 公钥证书校验服务器；手机 App 需登录鉴权 |
| 反向代理 | 复用 `~/sources/Bifrost-Bridge` | TLS 终止（`private_key` + `certificate`）、HTTP 与 WebSocket 转发（同一监听端口）、Path/Host 谓词路由、路径前缀剥离 |
| 远程接入 | Tailscale | 手机端加入 tailnet 后访问本机 TLS 入口；不做端口映射公网 |
| TLS/证书 | 自建私有 CA + 服务器叶子证书 | CA 根证书内置客户端随 App 发布；CA 私钥/服务器私钥仅存服务端；叶子证书 SAN 覆盖 LAN IP/主机名/Tailscale IP/MagicDNS；支持轮换/续期 |
| 本地 ASR | 复用 `~/ai/fun-asr`（Fun-ASR-Nano-2512，可选 Qwen3-ASR） | 默认 `127.0.0.1:8000`；`WS /ws` 流式，16k PCM16 |
| 本地 TTS | 复用 `~/ai/tts`（Qwen3-TTS 1.7B） | 内部 `:8001`；`POST /tts/stream`，24k PCM16LE，句子级流式；补充取消接口（带 `requestId`）；对外经 Bifrost HTTPS 或启用 TLS 直连 |
| 对话 LLM | 百炼文本模型（如 `qwen3.7-plus` / `qwen3.8-flash`，以实际可用为准） | 仅文本；API Key 仅存服务端；可选本地 Ollama 回退 |
| 后台纠错 | 百炼文本模型 | 仅处理文本，成本低 |
| 发音评测 | GOP 引擎（服务端 CPU 旁路） | 音素/单词/句子/整体评分；需验证英文口音适配与授权 |
| 本地存储 | **服务端 PostgreSQL**；客户端本地设置缓存 | 学习记录以服务端为准，多端一致；不使用 SQLite |
| 实时协议 | WSS：JSON 控制帧 + 二进制 PCM 音频帧 | 上行 16k PCM16 单声道，下行 24k PCM16LE 单声道；TLS 由 Bifrost 终止或服务自身终止 |
| 云端语音模型 | 非 MVP 依赖；可选实验模式 | 仅在本地链路延迟/效果实测不达标时评估；会引入音频上传与 Credits |

---

## 4. 模块设计

### 4.1 客户端采集、播放与渲染

- 采集 16kHz/16bit 单声道 PCM；移动端处理系统音频会话/中断/蓝牙耳机路由；
- 本地 VAD 做语音活动检测与端点判断；检测到用户说话时立即本地停止 TTS 播放（目标 ≤300ms），再向服务端发送 `interrupt`；
- 环形缓冲区支持打断与短音频回放；
- 上行经 WSS 二进制帧发送（LAN/Tailscale + 自签名 TLS）；下行 24k PCM16LE 流式播放，需重采样/缓冲适配设备采样率；
- 扬声器播放采用流式缓冲；优先提示使用耳机，配合平台 AEC 降低回声误触发；
- 客户端负责字幕、纠错卡片、波形/频谱对比；
- 虚拟人 2D/3D 渲染、口型/表情驱动全部在客户端：
  - 状态：idle / listening / thinking / speaking / encouraging；
  - 口型：基于播放音频包络 + 文本/音素近似 viseme 或 Blendshape 映射，延迟 ≤200ms；
  - 画质档位：桌面 60fps、移动端 ≥30fps；限制设备像素比、减少后处理、低端设备降级 2D；
  - 语音播放与虚拟人动画共享同一客户端时钟，避免口型超前/滞后。

### 4.2 服务端网关与实时编排

- 维护会话状态：idle / listening / thinking / speaking；
- 为每轮交互分配 `turnId`，统一串联 ASR partial/final、LLM 文本流、TTS 音频流；
- 用户说话时：客户端上传音频帧 → 网关转发 Fun-ASR `/ws`；收到 final 文本后调用文本 LLM（流式）；
- LLM 输出按短句/短分句切分，**优先将第一个短分句送入 Qwen3-TTS `/tts/stream`**，边合成边下发，降低首音频延迟；
- 下发 `tts.audio.start`（含 turnId、seq、采样率、格式）后跟二进制 PCM 帧；句子结束发 `tts.audio.end`；
- 打断：客户端本地立即停播并发送 `interrupt`；网关取消该 `turnId` 的 LLM 流与 TTS 流：关闭到 TTS 的 HTTP 流并调用已确认补充的 TypeScript TTS 适配器的取消接口，停止排队/生成中的请求，丢弃后续分片；
- 并发：现有 Qwen3-TTS 为 GPU 串行锁，同一时刻仅一个合成任务；MVP 单用户，网关做队列与取消优先级；多客户端时排队并前端提示；
- 超时与降级：ASR/LLM/TTS 任一步失败返回明确错误事件；LLM 失败可降级为模板/本地 LLM；TTS 失败可先显示文本；断线重连后恢复会话状态；
- 旁路：同一段用户音频并行送 GOP；用户文本送纠错；结果异步推送，不阻塞主链路。

### 4.3 本地 ASR/TTS 集成

**Fun-ASR（`~/ai/fun-asr`）**

- 地址：`ws://127.0.0.1:8000/ws`（网关内部访问）；
- 输入：PCM16 单声道 16kHz；
- 输出：partial + final 文本（含 VAD 分段）；
- 支持离线/流式及说话人分离，MVP 只用流式转写；
- 健康检查：`GET /health`；启动后预热模型，避免首轮冷启动。

**Qwen3-TTS（`~/ai/tts`）**

- 内部地址：`http://127.0.0.1:8001/tts/stream`；对外经 Bifrost TLS 入口 `https://<server>:8443/tts/stream`（如直连 `:8001`，需为该端口启用同 CA 签发的 TLS）；服务接口不做鉴权；
- 请求 JSON：`text`、`language`（如 `English`）、`requestId`（用于取消/幂等）、可选 `instruct`/voice 选择（结合 `GET /voices`）；
- 响应：`X-Sample-Rate: 24000`、`X-Format: pcm16le`，按句返回 PCM 分片；
- 注意：GPU 推理串行锁，一次只服务一个合成请求；模型按分片输出，首句首音频约 1–2s；
- **取消接口（由 TypeScript TTS 适配器提供）**：新增如 `POST /tts/cancel`（或 `POST /tts/requests/{requestId}/cancel`），按 `requestId` 取消排队中或生成中的任务；适配器移除排队任务或关闭上游流，推理服务在分片间检查停止标记；网关在 `interrupt` 时调用并同时关闭流，避免继续占用 GPU；
- 网关需实现：请求排队、取消、首分句优先、固定问候/示范句缓存、健康检查；
- 口音/语速：需验证现有 `voices.json` 与 instruct 能否满足美式/英式与慢/正常/快语速，作为 M0/M1 验收项。

**首音频延迟预算（需 M0 实测校准）**

| 环节 | 预估值 |
|---|---|
| 客户端 VAD 端点等待 | 200–500ms |
| 网络 RTT（局域网/远程） | 5–50ms / 50–150ms |
| Fun-ASR 流式 final | 100–300ms |
| 文本 LLM 首 Token（云端） | 300–800ms |
| Qwen3-TTS 首短分句首音频 | 1–2s |
| 播放缓冲 | 50–150ms |
| **合计（局域网）** | **约 2.0–3.5s** |

当前验收口径为**首音频 ≤4s**（LAN/Tailscale），上表预算有充足余量；仍通过首短句合成、LLM 流式、缓存预热尽量压缩到 2–3s；若实测超过 4s，再评估可选云端实时语音模式，而不是默认替换本地链路。

### 4.4 文本对话 LLM

- 默认百炼文本模型（Token Plan），仅发送文本；
- System Prompt 设定英语陪练角色、短句回复、鼓励式反馈；
- 流式输出，网关按句切分后送 TTS；
- 对话上下文保留最近 N 轮，控制 Token 与延迟；
- 输出文本同步给字幕与后台纠错模块；
- 可选本地 Ollama：仅在服务端显存有余额时启用，需评估与 Fun-ASR/Qwen3-TTS 的显存竞争与延迟；不可用时自动切回百炼文本；
- API Key 仅存服务端环境变量/安全配置，客户端不可见。

### 4.5 发音评测旁路

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as 客户端
    participant GW as 服务端网关
    participant G as GOP引擎(CPU)
    participant DB as 服务端 PostgreSQL
    U->>C: 说英语/跟读
    C->>GW: 音频 + 目标文本(HTTPS/WSS)
    GW->>G: 音频 + 目标文本
    G-->>GW: 音素/单词/句子/整体评分
    GW->>DB: 写入 attempts/phoneme_stats
    GW-->>C: 评分 + 低分音素 + 建议
```

- 输入：用户音频、目标文本、口音/严格度；
- 输出：phoneme/word/sentence/overall 分数、IPA/ARPAbet、低分音素；
- 运行在服务端 CPU，不占显存；
- 与对话主链路并行，不阻塞语音回复；
- 评测结果异步渲染，客户端标红音素并展示建议。

### 4.6 纠错双通道

**前台通道**：本地 ASR/TTS + 文本 LLM 正常陪聊。  
**后台通道**：文本模型只接收用户英文原文，输出 JSON：

```json
{
  "errors": [
    {
      "type": "grammar",
      "severity": "L2",
      "original": "I go to school yesterday",
      "suggestion": "I went to school yesterday",
      "explanation": "yesterday 表示过去，动词用过去式",
      "follow_up": "I went to school yesterday."
    }
  ]
}
```

- L1：回复开头温和重述；
- L2：纠错卡片展示；
- L3：仅卡片展示，不打断；
- 每轮最多 2 条；
- 纠错请求只发送文本，不回传完整音频。

### 4.7 虚拟人（客户端渲染）

- MVP：客户端 2D 分层形象，口型、眨眼、表情；
- 3D：客户端 Three.js + WebGL2 渲染 VRM/glTF 轻量模型，骨骼/Blendshape 驱动；
- 输入：TTS 音频流、字幕文本、对话状态、情绪标签；
- 状态：idle / listening / thinking / speaking / encouraging；
- 口型与客户端播放音频包络/viseme 对齐；字幕与虚拟人同屏；
- 不采用服务端流式生成式 3D（DyStream/AVTR 类），避免占用服务端 GPU 与破坏隐私；
- 画质与性能：设备分档（桌面高/中、移动中/低），低端设备切 2D；提供“虚拟人关闭/仅字幕”模式以省电。

### 4.8 内容与复习

- 单词/句子内容存服务端 PostgreSQL（或静态 JSON 由服务端导入 PostgreSQL）；
- 标准发音由本地 TTS 生成并缓存音频文件；
- 每日任务按难度与历史低分音素生成；
- 低分音素按出现频率排序；
- 纠错表达加入复习队列；
- 复习结果回写掌握度；
- 客户端按需拉取每日任务与历史，不重复上传音频。

### 4.9 数据与存储

服务端 PostgreSQL 表（多端共享；推荐使用 `TIMESTAMPTZ`、`JSONB`、外键与迁移脚本管理）：

| 表 | 字段 |
|---|---|
| users | id, name, level, accent, password_hash, created_at |
| devices | id, user_id, name, platform, last_seen_at |
| auth_sessions | id, user_id, device_id, expires_at, created_at |
| words | id, text, phonetic, meaning, example, audio_path |
| sentences | id, text, translation, audio_path, difficulty |
| attempts | id, user_id, target_type, target_id, audio_path, score_json JSONB, created_at |
| phoneme_stats | user_id, phoneme, avg_score, error_count, updated_at |
| corrections | id, user_id, original, suggestion, severity, mastered, created_at |
| sessions | id, user_id, mode, started_at, ended_at, token_usage_json JSONB |
| settings | id, scope, key, value JSONB |

- PostgreSQL 通过连接池访问；表结构用迁移脚本管理；
- App 登录账号凭据以哈希存储，登录会话/设备信息存 PostgreSQL；服务端业务接口在 MVP 不做接口鉴权（依赖 LAN/Tailscale 边界）；
- 客户端本地保存：服务端地址/TLS 入口（如 `https://<server>:8443`）、内置私有 CA 证书/pin、App 登录会话、UI 设置、少量内容缓存；
- 原始录音默认只保留短期（可配置为评测后清理）；支持删除记录与清理音频；
- 服务端 PostgreSQL 数据库支持导出/备份（`pg_dump`）。

### 4.10 自签名 TLS、证书分发与客户端信任

**证书体系（推荐私有 CA，而非单张自签名叶子证书）**

- 离线生成私有根 CA（Root CA）及密钥，Root CA 长期有效（如 10 年）；
- 用 Root CA 签发服务器叶子证书（如 1 年有效），SAN 至少包含：LAN IP、服务器主机名、Tailscale IP、Tailscale MagicDNS 名称；
- 服务器私钥与 CA 私钥只保存在服务端（权限受限/安全存储），**绝不提交仓库、不打包进客户端**；
- 发布 App 时将 Root CA **公钥证书**（或对 CA 的 SPKI pin）内置到客户端；这是公开信息，被提取不构成私钥泄露；
- 续期/轮换：叶子证书到期前重叠续期；更换 Root CA 时客户端保留旧/新双 CA 信任一个过渡版本；服务端可通过 `/health` 暴露证书指纹/有效期供客户端与监控检查。

**TLS 终止方式**

- 推荐由 Bifrost-Bridge 对外终止 TLS（`listen_addr` 如 `0.0.0.0:8443`，配置 `private_key` 与 `certificate`），经 HTTPS/WSS 转发到内部网关 `127.0.0.1:8088` 与 TTS `127.0.0.1:8001`（回环 HTTP）；
- 若不使用 Bifrost，可在网关和 TTS 适配器上配置 Node.js HTTPS 证书与私钥，使 8088/8001 直接提供 HTTPS/WSS；
- 客户端所有 API/WS 请求统一走 TLS 入口，证书校验失败、过期、SAN 不匹配时拒绝连接并提示，不得静默降级为明文。

**客户端信任实现与挑战**

- Tauri 2 原生 Rust HTTP/WS 客户端（如 reqwest/rustls）可显式加载内置 Root CA 并校验证书链与主机名；这是推荐的服务器 I/O 路径；
- WebView 中的 `fetch`/WebSocket 直连远程 `https://` 通常使用系统信任库，**不会自动信任 App 内置的 CA**。可选方案：
  1. 推荐：Tauri 壳加载本地/缓存的安全 Web UI，所有服务端 HTTP/WS 经原生 bridge 走内置 CA 校验；Web 层只通过 bridge/IPC 通信；
  2. 若必须让 WebView 直接打开远程 `https://<server>:8443`：需在 iOS/Android/macOS 做平台级证书信任处理（如 URLSession/WKWebView 的 server trust 处理、Android network security config 或手动安装 CA），并配置相应平台权限；
  3. PWA/浏览器：用户需在系统安装并“信任”Root CA（iOS 安装描述文件后在“证书信任设置”中开启；Android 安装用户 CA；macOS Keychain 信任）；否则地址栏会报证书错误，且 secure context 能力（麦克风/Service Worker）不可用；
- 安全边界：TLS 防窃听/防篡改，服务端接口在 MVP 仍不做接口鉴权；依赖 Tailscale ACL + App 登录 + 不暴露公网控制访问来源。

**App 内“信任/安装证书”自动引导能力矩阵（能做到什么、做不到什么）**

| 平台 | 能否自动弹出安装/信任 | 实现方式与限制 | 推荐策略 |
|---|---|---|---|
| macOS（Tauri） | 可以触发系统授权弹窗，用户输入管理员密码确认 | 原生 helper 调用 `security add-trusted-cert` 将 Root CA 加入系统钥匙串并设为信任；或用 WKWebView 的 server-trust 回调仅对本 App 信任；不能无声完成，必须用户授权 | 默认原生 Rust bridge 使用内置 CA（无需安装系统证书）；用户点击“安装证书”时再弹系统授权 |
| Android（Tauri/WebView） | 可以拉起系统 CA 安装器，但必须用户确认 | 通过系统 CA 安装 Intent（如 `KeyChain.createInstallIntent()` / CA 证书安装设置页）让用户确认，通常还要求设置锁屏；Android 7+ App 默认不信任用户 CA，需要在 network security config 中允许 user CA，或让原生 bridge 用内置 CA 校验 | 默认原生 bridge 校验；WebView 直连时配置信任用户 CA 并弹出系统安装引导 |
| iOS（Tauri/WKWebView） | **不能**自动安装或自动开启根证书信任 | 系统禁止 App 静默安装/信任配置描述文件；可提供 `.mobileconfig`/CA 证书下载链接或用 Safari/系统入口打开，但用户必须到“设置 → 通用 → 关于本机 → 证书信任设置”手动开启完全信任；App 内 WKWebView 可通过 `WKNavigationDelegate` 的 server-trust 挑战用内置 CA 做 App 级校验（需原生插件实现，且 ATS 可能需例外配置） | 默认原生 bridge 校验；证书向导提供下载 + 分步图文/深链引导 + 安装后复检；不要承诺一键自动信任 |
| 浏览器 / PWA | **不能**自动安装/信任 | 浏览器只使用系统/浏览器信任库；iOS Safari 同样需安装描述文件并手动开启信任；Android/桌面浏览器需导入 CA 到系统/浏览器信任库；未信任前无 secure context，麦克风/Service Worker 不可用 | 提供证书下载、平台分步说明与状态判断；仅作为可选访问方式，不把 PWA 作为主要交付形态 |

**证书信任向导交互（FR-09 配套）**

- 首次连接/版本检查前发现证书不受信时，弹出可关闭的说明页：展示服务器地址、CA 名称、SHA-256 指纹、用途与风险；
- 按钮“安装/信任证书”：按平台拉起系统安装/授权流程或打开下载引导；安装后自动重新发起 TLS 握手复检，状态变为已信任后继续；
- 用户拒绝/取消：保持 TLS 校验失败状态并给出明确错误，不降级明文；
- 安装系统根 CA 会让设备上其他 App/浏览器也信任该 CA，向导需明确提示该影响；更安全的方式是使用 App 内置 CA 的原生 bridge 校验，仅在需要浏览器/PWA/WebView 直连时再安装到系统；
- 任何平台都不尝试绕过系统确认或静默安装（iOS 上也不可行），并遵守 App Store/Play 对证书处理的要求。

### 4.11 版本检查、远程 Web 加载与强制升级

**三层版本**

| 版本 | 所属 | 变更影响 |
|---|---|---|
| `shellVersion` | Tauri App 二进制（Rust/原生壳） | 升级需通过 App Store/TestFlight/Play/macOS updater/侧载 |
| `webBundleVersion` | 远程/缓存 Web SPA 资源包 | 可随服务端发布；需声明兼容的壳范围与 API 版本 |
| `apiVersion` | 服务端 HTTP/WSS API | 破坏性变更提升主版本，并提高 `minShellVersion` |

**版本检查接口（稳定契约，不随业务 API 破坏性变更）**

- `GET /api/meta`：返回当前服务端版本元数据（无需鉴权，供健康检查/诊断）；
- `POST /api/version/check`：客户端提交 `{shellVersion, platform, webBundleVersion, apiVersion}`，服务端返回兼容判定与更新动作：

```json
{
  "apiVersion": "2.3",
  "minShellVersion": "1.2.0",
  "latestShellVersion": "1.4.0",
  "compatible": false,
  "action": "force_update_shell",
  "updateUrl": "https://example/update",
  "message": "当前客户端版本过旧，请升级后继续使用",
  "webBundle": {
    "version": "2026.12.24.1",
    "url": "https://<server>:8443/web/2026.12.24.1/",
    "sha256": "...",
    "minShellVersion": "1.2.0",
    "maxShellVersion": "1.9.99",
    "apiVersion": "2.3"
  }
}
```

- `action` 取值：`ok`、`update_web`（壳兼容但 Web 包不匹配）、`force_update_shell`（壳过旧/API 不兼容）、`maintenance`；
- 不兼容请求：服务端 HTTP 返回 `426 Upgrade Required` + JSON；WSS 使用自定义关闭码（如 `4001`）或 `error` 事件告知版本不兼容，客户端不得继续业务调用。

**Tauri 壳的启动门禁（不可绕过）**

1. 启动/恢复前台/重连时先执行版本检查（壳原生逻辑，不依赖远程 Web 页面）；
2. 若 `shellVersion < minShellVersion` 或 API 不兼容：
   - 不加载远程 Web 主界面，进入**本地壳内置强制升级页**；
   - 展示当前/最低/最新版本、平台更新指引（macOS 自动更新或安装包；iOS App Store/TestFlight；Android 商店/APK 侧载）；
   - 禁止 dismiss/继续；保留“重试检查”“复制诊断信息”“导出/备份数据”入口；
   - 服务端 Web 资源损坏/不可用时升级页仍正常显示；
3. 若壳兼容但 `webBundleVersion` 不匹配或校验失败：
   - 先尝试拉取服务端返回的兼容 Web 包，校验 `sha256`、清单签名/版本范围后保存到本地版本化目录并加载；
   - 拉取/校验失败回退到最近一次校验通过的本地缓存 Web 包；
   - 无可用缓存时显示本地错误与重试页，不能白屏；
4. 若服务端不可达/Tailscale 未连通：
   - 显示离线/不可达页，**不触发强制升级**；允许访问本地缓存界面/设置/诊断；
   - 恢复连接后重新执行版本检查；
5. 加载远程 Web 前由壳校验其 manifest（版本、`minShellVersion`/`maxShellVersion`、`apiVersion`、hash）；Web 页面自身也可调用版本检查做二次提示，但**安全门禁在本地壳**，不能由页面自行绕过。

**兼容性与发布策略**

- 服务端保留至少一个“当前 + 一个兼容旧壳”的 API/Web 资源窗口；破坏性修改才提升 `minShellVersion`；
- 客户端/服务端指标记录 `shellVersion`、`webBundleVersion`、`apiVersion`、强制升级触发次数与平台分布；
- Web 资源版本化路径（如 `/web/<version>/`）与 manifest，便于回滚与按壳版本下发兼容包；
- macOS 桌面可接 Tauri updater；移动端无法静默强升，必须引导用户操作；强制升级不得删除服务端 PostgreSQL 数据。

---

## 5. 关键时序

### 5.1 对话与打断

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as 客户端(VAD/播放/虚拟人)
    participant GW as 服务端网关
    participant ASR as Fun-ASR
    participant LLM as 文本LLM
    participant TTS as Qwen3-TTS
    U->>C: 语音输入
    C->>GW: WSS 音频帧(16k PCM16)（经 Bifrost TLS）
    GW->>ASR: WS 音频流
    ASR-->>GW: partial/final 文本
    GW->>LLM: 文本 + 上下文
    LLM-->>GW: 文本流
    GW->>TTS: 首个短分句 /tts/stream(requestId)
    TTS-->>GW: 24k PCM16LE 分片
    GW-->>C: tts.audio 分片 + 字幕
    C->>C: 播放 + 驱动虚拟人口型
    U->>C: 打断说话
    C->>C: 本地立即停播(<300ms)
    C->>GW: interrupt(turnId)
    GW->>LLM: 取消流
    GW->>TTS: /tts/cancel(requestId) + 关闭流
    C->>C: 切换倾听状态
```

### 5.2 跟读评分

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as 客户端
    participant GW as 服务端网关
    participant G as GOP引擎(CPU)
    participant D as 服务端 PostgreSQL
    U->>C: 跟读录音
    C->>GW: 音频 + 目标文本
    GW->>G: 评测
    G-->>GW: 四粒度评分 + 低分音素
    GW->>D: 写入 attempts/phoneme_stats
    GW-->>C: 评分 + 建议
    C-->>U: 标红 + 建议 + 重录
```

### 5.3 跨端访问与远程接入

```mermaid
flowchart LR
    APP["客户端 macOS/iOS/Android<br/>内置私有 CA 公钥证书"] -->|"LAN / Tailscale<br/>HTTPS/WSS（自签私有 CA）"| PROXY["Bifrost-Bridge :8443<br/>TLS 终止 + 路径路由"]
    PROXY --> GW["服务端网关 127.0.0.1:8088"]
    PROXY --> TTS["Qwen3-TTS 127.0.0.1:8001"]
    GW --> ASR["Fun-ASR 127.0.0.1:8000"]
    GW --> TTS
    GW --> DB[(PostgreSQL)]
```

- 家庭局域网/远程：客户端访问 `https://<server>:8443`（网关 API/WS）与 `https://<server>:8443/tts/...`（TTS），TLS 由 Bifrost-Bridge 终止；内部 `127.0.0.1:8088` 与 `127.0.0.1:8001` 保持回环 HTTP；服务接口不做鉴权；
- 远程/手机访问：手机加入 Tailscale tailnet，通过 Tailscale IP/MagicDNS 访问本机 TLS 入口；不做公网端口映射；
- 反代：`~/sources/Bifrost-Bridge` 配置 `listen_addr: 0.0.0.0:8443`、`private_key`、`certificate`，按 Path/Host 谓词把 `/api/**`、`/ws`、`/health` 转到 `127.0.0.1:8088`，把 `/tts`、`/tts/**`、`/voices` 转到 `127.0.0.1:8001`（WebSocket 与 HTTP 共用监听端口，Bifrost 已支持 Upgrade 隧道与 TLS 终止）；
- Fun-ASR `8000` 默认仅本机网关访问；PostgreSQL 仅本机访问；
- 手机 App 启动后必须登录鉴权（App 层账号登录），后端接口本身不做接口级鉴权；客户端必须使用内置 CA 校验服务器 TLS 证书；
- 安全边界：LAN/Tailscale + 自签名 TLS + Tailscale ACL + App 登录；浏览器/PWA 需先安装并信任 CA 才能消除证书告警并获得 secure context；后续若需公网访问再补接口鉴权与公网 CA 证书。

### 5.4 启动版本门禁

```mermaid
sequenceDiagram
    participant S as Tauri本地壳
    participant GW as 服务端网关
    participant W as Web资源/缓存
    S->>S: 显示本地启动/加载页
    S->>GW: POST /api/version/check(shellVersion, webBundleVersion)
    alt 壳版本过低/API不兼容
        GW-->>S: action=force_update_shell / 426
        S->>S: 显示本地强制升级页（不加载远程Web）
    else 壳兼容但Web包不匹配
        GW-->>S: action=update_web + webBundle清单
        S->>GW: 拉取兼容Web包并校验hash/版本范围
        alt 成功
            S->>W: 保存到本地版本目录并加载
        else 失败/无网络
            S->>W: 回退最近可用缓存或显示重试页
        end
    else 完全兼容
        S->>W: 加载本地/远程Web界面
    end
    Note over S,GW: 服务端不可达显示离线页，不触发强制升级
```

---

## 6. 接口设计

### 6.1 WSS 协议

连接：`wss://<server>:8443/ws`（经 Bifrost-Bridge TLS 终止；LAN/Tailscale 均可访问）。服务端接口不做接口鉴权，不要求 token；客户端需信任内置私有 CA 并校验服务器证书。  
帧类型：JSON 文本控制帧 + 二进制音频帧。

二进制音频帧建议使用固定头 + PCM 负载（降低 base64 开销）：

```text
header: type(u8) | turnId(u32) | seq(u32) | sampleRate(u32) | channels(u8) | reserved(3B)
payload: PCM16LE
type: 1=mic(上行 16kHz 单声道), 2=tts(下行 24kHz 单声道)
```

客户端 → 服务端（JSON）：

```json
{"type":"session.start","userId":"u1","deviceId":"d1","mode":"chat","accent":"en-US","audioFormat":"pcm16k"}
{"type":"audio.commit","turnId":3}
{"type":"interrupt","turnId":3}
{"type":"evaluation.request","turnId":3,"targetText":"I think this is great.","accent":"en-US","strictness":"adult"}
{"type":"session.end"}
```

> 音频本身通过二进制帧上行；`audio.commit` 表示用户本轮语音结束，便于网关触发 final/LLM。

服务端 → 客户端（JSON）：

```json
{"type":"asr.partial","turnId":3,"text":"I go to..."}
{"type":"asr.final","turnId":3,"text":"I go to school yesterday"}
{"type":"llm.text.delta","turnId":3,"text":"Nice! "}
{"type":"llm.text","turnId":3,"text":"Nice! What did you do there?"}
{"type":"tts.audio.start","turnId":3,"seq":1,"sampleRate":24000,"format":"pcm16le"}
{"type":"tts.audio.end","turnId":3,"seq":1}
{"type":"correction","turnId":3,"errors":[...]}
{"type":"evaluation.result","turnId":3,"overall":82}
{"type":"state","value":"speaking"}
{"type":"error","code":"TTS_BUSY","message":"..."}
```

### 6.2 HTTP API（对外 TLS 入口 `https://<server>:8443`，内部网关 `:8088`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 网关及依赖服务健康状态（ASR/TTS/LLM/PostgreSQL） |
| GET | `/api/meta` | 服务端版本元数据（apiVersion、minShellVersion、Web 资源清单、更新地址） |
| POST | `/api/version/check` | 客户端壳/Web/API 版本兼容检查；不兼容返回动作或 426 |
| POST | `/api/auth/login` | App 登录，校验账号并创建 App 会话 |
| POST | `/api/auth/logout` | 退出登录 |
| GET | `/api/auth/me` | 当前登录用户/设备信息（App 层会话） |
| GET | `/api/daily-plan` | 获取每日单词/句子 |
| POST | `/api/pronunciation/evaluate` | 服务端 GOP 评测 |
| POST | `/api/correction/check` | 后台文本纠错 |
| GET | `/api/history` | 学习记录 |
| POST | `/api/review/start` | 开始复习 |
| PUT | `/api/settings` | 更新设置 |

> 客户端通过 Bifrost TLS 入口访问（默认 `https://<server>:8443`）；内部 8088/8001 保持回环 HTTP，也可按需启用 TLS 直连。后端接口不做接口级鉴权/Bearer 校验；App 登录态由客户端与 `/api/auth/*` 管理，用于 App 层门禁与用户隔离；网络边界依赖 LAN/Tailscale + 自签名 TLS；若后续暴露公网，再在 Bifrost/网关层增加接口鉴权与公网 CA 证书。所有业务 API/WS 在版本不兼容时返回 HTTP 426 或 WSS 关闭码 `4001`；`/api/meta` 与 `/api/version/check` 作为稳定契约优先保证可用。

### 6.3 发音评测请求示例

```json
{
  "targetText": "I think this is great.",
  "audioFormat": "pcm16k",
  "accent": "en-US",
  "strictness": "adult"
}
```

响应：

```json
{
  "overall": 82,
  "sentence": 80,
  "words": [
    {"word":"think","score":65,"phonemes":[{"ipa":"θ","score":58},{"ipa":"ɪ","score":80}]}
  ],
  "lowPhonemes": ["θ"],
  "suggestions": ["θ 需要舌尖轻触上齿，气流从缝隙送出"]
}
```

### 6.4 既有服务内部接口

| 依赖 | 地址 | 协议/格式 |
|---|---|---|
| Fun-ASR | `ws://127.0.0.1:8000/ws` | 上行 PCM16 单声道 16kHz；下行 partial/final 文本 |
| Fun-ASR 健康 | `GET http://127.0.0.1:8000/health` | 状态检查 |
| Qwen3-TTS（内部适配器） | `POST http://127.0.0.1:8001/tts/stream` | JSON 请求（含 `requestId`）；响应 `X-Sample-Rate: 24000`、`X-Format: pcm16le`，句子级 PCM 分片 |
| Qwen3-TTS（对外） | `POST https://<server>:8443/tts/stream`（或启用 TLS 的 `:8001`） | 经 Bifrost TLS 终止；客户端校验私有 CA |
| Qwen3-TTS 取消 | `POST http://127.0.0.1:8001/tts/cancel`（拟新增，对外经 TLS 入口） | JSON `{"requestId":"..."}`；取消排队中/生成中的请求；与关闭流双保险 |
| Qwen3-TTS 健康/音色 | `GET /health`、`GET /voices` | 状态与音色列表 |
| 百炼文本 | HTTPS（服务端出站） | OpenAI 兼容文本对话接口；仅文本；Key 在服务端 |
| PostgreSQL | 本机 `127.0.0.1:5432`（或本机 socket） | 业务数据持久化；连接池访问 |

Bifrost-Bridge 反代配置示意（`reverse` 模式，TLS 终止，WebSocket 与 HTTP 同端口）：

```json
{
  "mode": "Reverse",
  "listen_addr": "0.0.0.0:8443",
  "private_key": "/path/to/server.key",
  "certificate": "/path/to/server.crt",
  "reverse_proxy_routes": [
    {
      "id": "gateway",
      "target": "http://127.0.0.1:8088",
      "predicates": [
        { "type": "Path", "patterns": ["/api/**", "/ws", "/health"] }
      ]
    },
    {
      "id": "tts",
      "target": "http://127.0.0.1:8001",
      "predicates": [
        { "type": "Path", "patterns": ["/tts", "/tts/**", "/voices"] }
      ]
    }
  ]
}
```

> `server.crt` 为私有 Root CA 签发的服务器叶子证书（含 SAN），`server.key` 仅存服务端；Bifrost 配置 TLS 后客户端必须使用 `https://`/`wss://`。实际监听端口/路由前缀按部署调整；如不使用 Bifrost，可在 8088/8001 上直接启用 TLS。

---

## 7. Prompt 设计

### 7.1 对话 System Prompt

```text
你是英语口语陪练虚拟人。用简单、自然的英语与用户对话。
每次回复 1-3 个短句，语速适合学习者。
优先鼓励，不每轮纠错。用户表达不清时，用确认式重述。
不要输出语法讲解长文；纠错由后台卡片展示。
```

### 7.2 后台纠错 Prompt

```text
你是英语表达纠错器。只检查用户英文原文的语法、词序、搭配、礼貌程度。
输出 JSON：errors[]，每条包含 type、severity、original、suggestion、explanation、follow_up。
severity: L1 语义改变，L2 明显语法错误，L3 小问题。
每轮最多 2 条。不要改写用户原意。
```

---

## 8. 评分与纠正策略

| 分数 | 反馈 |
|---|---|
| 90–100 | 优秀，鼓励 |
| 75–89 | 良好，指出 1 个可改进音素 |
| 60–74 | 及格，标红低分音素并给建议 |
| <60 | 建议重录，拆解音素练习 |

- 音素低分阈值可按严格度配置；
- 纠错按 L1/L2/L3 分级；
- 每轮最多展示 2 条，避免信息过载；
- 低分音素进入复习队列。

---

## 9. 部署与资源分配

### 9.1 服务端（本机 Linux + RTX 5080 16GB）

| 模块 | 位置 | 资源 |
|---|---|---|
| Bifrost-Bridge 反代/TLS 终止 | 本机 `:8443`（HTTPS/WSS） | 配置私有 CA 签发的服务器证书 `server.crt`/`server.key`；仅服务端持有私钥 |
| 网关/BFF + 会话编排 | 本机 `127.0.0.1:8088`（内部 HTTP） | CPU/内存；不做接口鉴权 |
| Fun-ASR（Fun-ASR-Nano-2512 + VAD/说话人） | 本机 GPU，`127.0.0.1:8000` | 显存占用需 M0 实测；默认由网关内部访问 |
| Qwen3-TTS（1.7B） | 本机 GPU，`127.0.0.1:8001` | 显存占用需 M0 实测；GPU 串行锁；新增取消接口 |
| 发音评测 GOP | 本机 CPU | 不占显存 |
| 文本 LLM | 百炼云端（默认） | 仅文本 Token；本地 Ollama 仅显存有余时可选 |
| 文本纠错 | 百炼文本 | 低 Token 开销 |
| 虚拟人 2D/3D 渲染 | **客户端** | 服务端 0 GPU |
| 学习数据/用户/会话 | **本机 PostgreSQL** | 磁盘；连接池；`pg_dump` 备份 |
| 远程接入 | Tailscale | 手机端加入 tailnet；不做公网端口映射 |
| 私有 CA / 证书签发 | 本机服务端（离线 CA 更佳） | Root CA 私钥 + 服务器叶子证书；仅公钥证书内置客户端随 App 发布 |

显存预算原则：先实测 Fun-ASR + Qwen3-TTS 常驻占用，确保 ≤16GB 并留出安全余量；GOP 固定放 CPU；默认不在服务端加载本地对话 LLM；禁止在服务端加载 3D 生成/渲染模型。

### 9.2 客户端（Android / iOS / macOS）

| 平台 | 建议 |
|---|---|
| macOS | Tauri 2 桌面客户端；3D VRM 目标 60fps；可作为首选开发验证平台 |
| iOS | Tauri 2 + WKWebView；使用原生音频会话/AEC；中高端机跑轻量 3D，低端机 2D 降级 |
| Android | Tauri 2 + System WebView；注意厂商 WebView 版本差异；原生音频插件兜底；中端机 30fps 目标 |

客户端渲染放在本地，但需要真机验证 WebGL2 性能、发热、耗电与内存；提供画质档位与“仅字幕/2D”模式。

### 9.3 网络与远程访问

- 家庭 LAN/Tailscale 裸机运行：**启用自签名 TLS（私有 CA），不做服务端接口鉴权**；客户端访问 `https://<server>:8443` 与 `wss://<server>:8443/ws`，TLS 由 Bifrost-Bridge 终止后转发到内部 8088/8001；如需直连 8088/8001，也可为其启用同 CA 签发的 TLS；
- 远程/手机访问：使用 Tailscale 加入同一 tailnet 后访问本机 TLS 入口；不将端口映射到公网；
- 证书分发：发布 App 时内置 Root CA 公钥证书（或 SPKI pin）；客户端校验服务器证书链、SAN、有效期；CA 私钥与服务器私钥仅存服务端；浏览器/PWA 用户需安装并信任 CA 证书；
- 手机 App 自身需要登录鉴权（App 层登录，见 4.9/6.2），后端 8088/8001 接口本身不做鉴权；通过 Tailscale ACL 限制可访问设备；
- Fun-ASR（8000）默认由本机网关内部访问，不要求客户端直连；PostgreSQL 仅本机访问；
- 若未来需要公网访问或更严格隔离，再在 Bifrost/网关层增加接口鉴权、限流与公网 CA 证书（ACME）。

### 9.4 可选增强路径

- **本地 LLM 回退**：服务端 Ollama 加载小参数模型；仅在显存余量充足时启用，否则默认百炼文本；
- **云端实时语音实验模式**：仅当实测表明本地链路延迟超过 4s 或自然度明显不达标时评估；需接受音频上传云端、音频 Credits 与隐私告知；作为开关/对比，不替代默认本地链路。

---

## 10. 成本与限流

- 默认只有百炼文本 Token 计费（对话 + 纠错）；
- 本地 Fun-ASR / Qwen3-TTS 无按次调用费用，仅有本机 GPU 电费与维护成本；
- 不再有默认云端音频输出 Credits；
- 对话上下文限制最近 N 轮，回复限制 1–3 短句；
- 后台纠错按需触发/节流，避免每轮多次调用；
- 监控指标：每会话文本 Token、纠错调用次数、各段延迟、TTS 排队时长；
- 设置日预算与告警；
- Token Plan 专属 Key 与普通 Key 不混用，仅存服务端；
- 若未来启用云端实时语音实验模式，需单独核算音频 Credits 并默认关闭。

---

## 11. 安全与隐私

- 音频默认只在用户本机服务端/局域网处理，不上传百炼；
- 仅转写后的文本发送百炼文本模型；首次启用时明确告知，用户可切本地 Ollama；
- 按用户口径，MVP 在家庭 LAN/Tailscale 裸机运行：**启用自签名 TLS（私有 CA），不做服务端接口鉴权**；不将 8088/8001/8000 或 PostgreSQL 端口映射到公网；依赖 Tailscale 私有网络 + ACL + TLS 作为边界；
- 证书安全：Root CA 私钥与服务器叶子私钥仅存服务端，不提交仓库/不进客户端；发布 App 仅内置 Root CA 公钥证书或 SPKI pin；客户端校验证书链、SAN、有效期，禁止静默降级明文；支持证书续期/轮换与过期告警；
- TLS 终止由 Bifrost-Bridge 负责（或 8088/8001 自身启用 TLS）；内部回环服务 HTTP 仅本机监听；客户端也可直连启用 TLS 的服务端口，但仍不做接口级鉴权；
- 手机 App 强制登录鉴权，账号密码哈希存储于 PostgreSQL，会话可退出/失效；浏览器/PWA 使用需在系统安装并信任 CA 证书；
- API Key 存服务端环境变量/安全存储，不写客户端明文；
- 日志脱敏，不记录完整音频与敏感文本；
- 支持删除学习记录、对话历史与原始录音；PostgreSQL 支持备份/导出；
- 纠错内容仅用于学习，不用于训练；
- 儿童模式需家长授权与更严格内容过滤；
- 若后续开放公网访问，必须先在 Bifrost/网关层补充接口鉴权，并改用公网 CA 证书/ACME（或维持自签但要求客户端 pin 分发）。

---

## 12. 测试与评估

| 测试 | 指标 |
|---|---|
| M0 真机验证 | Tauri 2 三端录音/播放/AEC/权限；WebGL2 3D 帧率、发热、内存；内置私有 CA 校验 HTTPS/WSS |
| 本地语音链路 | Fun-ASR + Qwen3-TTS + 文本 LLM 端到端首音频延迟（LAN/Tailscale 分别测，验收 ≤4s）；打断 ≤300ms；`/tts/cancel` 是否真正停止排队/生成中的 TTS |
| 服务端资源 | Fun-ASR/Qwen3-TTS 显存实测；并发/排队/取消；连续 30 分钟对话无 OOM/崩溃；PostgreSQL 连接池与备份 |
| 网络与 TLS 接入 | 手机通过 Tailscale 访问 `https://<server>:8443`、`wss://<server>:8443/ws`；Bifrost-Bridge TLS 终止 + HTTP/WebSocket 反代可用；客户端内置 CA 校验成功、错误/过期/SAN 不匹配被拒绝；可选直连 8088/8001 TLS；确认未映射公网 |
| 证书信任向导 | macOS 触发管理员授权安装/信任；Android 拉起系统 CA 安装器并确认后复检；iOS 提供描述文件/CA 下载与分步引导且正确检测信任状态（不静默安装）；用户拒绝后不降级明文；浏览器/PWA 指引与复检；展示 CA 指纹与安全提示 |
| 版本检查与强制升级 | `minShellVersion` 提升/API 不兼容时旧壳进入本地强制升级页且无法绕过；远程 Web 版本不匹配时可拉取兼容包或回退缓存不白屏；Web 清单 hash/版本范围校验失败拒绝加载；服务端不可达不误判强制升级；HTTP 426 / WSS 4001 行为正确；升级流程不删除 PostgreSQL 数据 |
| 发音评测 | 单词级对齐 ≥ 90%；服务端中位延迟 ≤500ms；低分音素可解释 |
| 纠错质量 | 抽样准确率 ≥ 80%；不阻塞对话；仅文本外发 |
| 虚拟人 | 口型延迟 ≤200ms；桌面 60fps / 移动 ≥30fps；降级 2D 正常 |
| 稳定性 | 断网/服务端重启/客户端切后台后恢复；错误提示明确；PostgreSQL 数据不丢失 |
| 成本 | 每会话百炼文本 Token 在预算内；无意外音频/云端语音调用 |
| 隐私与安全 | 无明文 Key；服务端仅 LAN/Tailscale 可达、未暴露公网；TLS 证书链/主机名校验通过且私钥不在客户端/仓库；App 未登录不可进入；音频不长期留存；接口无鉴权风险为 MVP 接受项 |

---

## 13. 迭代计划

1. **M0**：C/S 可行性验证——Tauri 2 三端音频/WebGL2 spike；私有 CA + 服务器叶子证书签发、Bifrost-Bridge TLS 终止（`:8443`）、客户端内置 CA 校验验证；服务端网关 `:8088` + PostgreSQL 表结构/迁移；Tailscale 与 Bifrost-Bridge 接入；`/api/meta`、`/api/version/check` 与本地强制升级页/Web 缓存回退原型；接入现有 Fun-ASR/Qwen3-TTS；TypeScript TTS 适配器补充取消接口；实测延迟、显存与取消行为；
2. **M1**：本地语音对话闭环——客户端 VAD → Fun-ASR → 百炼文本 LLM → Qwen3-TTS → 客户端播放/字幕/虚拟人占位；打断链路与 TTS 取消；基本 App 登录；壳/Web/API 版本握手与强制升级联调；
3. **M2**：GOP 发音评测旁路 + 单词/句子评分 + 客户端标红（结果写 PostgreSQL）；
4. **M3**：后台文本纠错 + 卡片 + 复习队列；
5. **M4**：每日任务 + PostgreSQL 学习记录 + App 登录完善/会话管理 + 多端同步/导出；
6. **M5**：客户端 2D/3D 虚拟人口型与状态、画质分档与移动端优化；
7. **M6**：可选增强——云端实时语音对比实验 / 本地 Ollama 回退 / 更高精度客户端 3D 形象。

---

## 14. 开放问题

- 本地链路实测首音频延迟能否稳定在 4s 内（LAN/Tailscale）？Qwen3-TTS 首句 1–2s 是主要瓶颈，仍需用首短分句/预热/缓存优化并记录分位值；
- Fun-ASR（含 VAD/说话人）与 Qwen3-TTS 同时常驻 16GB 显存的真实占用是多少？是否还有空间运行本地 LLM？
- TypeScript TTS 适配器的取消接口的实现细节：`/tts/stream` 增加 `requestId`，新增 `/tts/cancel`；需明确取消粒度（立即中止 vs 当前分片结束）、排队取消语义与串行锁释放；
- Tauri 2 在 Android/iOS 上的麦克风采集延迟、回声消除、后台切换与 WebGL2 3D 性能是否满足要求？是否需要原生音频插件或按平台分别实现？
- 现有 `voices.json` 与 Qwen3-TTS instruct 是否能提供可用的美式/英式音色与慢/正常/快语速控制？
- GOP 引擎选型/授权/英文口音适配与严格度阈值需校准；
- 手机 App 登录方式（账号密码/配对码/桌面端登录）、PostgreSQL 用户与会话表迁移方案需定稿；
- Bifrost-Bridge TLS 入口端口（默认 8443）、路径路由、WebSocket 超时与 Tailscale ACL 策略需定稿；证书 SAN 列表、续期/轮换流程与 CA 私钥保管方式需定稿；
- 自签名 CA 在 Tauri WebView 中的信任方式：由原生 bridge 代理全部 HTTP/WS（推荐）还是 WebView 直连远程 HTTPS（需平台信任处理/用户安装 CA）需在 M0 验证；
- 证书信任向导的平台实现细节（macOS `security add-trusted-cert`/管理员授权、Android `KeyChain.createInstallIntent` + network security config、iOS `.mobileconfig`/WKWebView server-trust 插件与 ATS 例外）需在 M0 真机验证；
- 版本治理细节：`minShellVersion` 提升策略、兼容窗口、Web 资源版本化/签名/回滚、更新分发渠道（App Store/TestFlight/Play/APK 侧载/macOS updater）与强制升级页文案/灰度方案需定稿；
- 3D 形象资源（VRM/RPM 等）的授权、面数预算与 viseme/Blendshape 映射方案需验证；
- 后台纠错是否每轮触发，需按文本 Token 与体验平衡；
- 是否需要在某些场景提供云端实时语音实验模式，需以实测延迟、自然度、成本与隐私综合决策。
