import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BookOpen,
  MessageCircle,
  GraduationCap,
  Send,
  History as Clock,
  Settings2,
  Mic,
  Square,
  ChevronLeft,
  ChevronRight,
  Volume2,
  Bookmark,
  Flame,
  Headphones,
  LogOut,
  Play,
  Repeat2,
  AudioLines,
  ArrowRight,
  Wifi,
} from 'lucide-react'
import {
  type Meta,
  type Settings,
  type History,
  type Score,
  type Card,
  type Correction,
  settings,
  bailianModels,
  ollamaModels,
} from '../shared'
import { AudioSession } from './audio'
import { Avatar } from './avatar'
import { api, download, platform, server, versions, resetSession } from './network'
import css from './style.css?inline'

type User = { name: string; userId: string; session: string }
type Plan = {
  words: (Card & { done: boolean })[]
  sentences: (Card & { done: boolean })[]
}
type Page = 'words' | 'sentences' | 'chat' | 'teacher' | 'review' | 'history' | 'settings'
const tabs = [
  ['words', '每日单词', BookOpen],
  ['sentences', '句子跟读', Headphones],
  ['chat', '自由对话', MessageCircle],
  ['teacher', '小学全科', GraduationCap],
  ['review', '复习', Repeat2],
  ['history', '学习记录', Clock],
] as const
const empty: History = {
  attempts: [],
  messages: [],
  corrections: [],
  stats: [],
  reviews: [],
  streak: 0,
  tokens: 0,
}
const states: Record<string, string> = {
  idle: '准备好了',
  listening: '正在聆听',
  thinking: '思考中',
  speaking: '正在说话',
  encouraging: '再试一次吧',
}
function Branding() {
  return (
    <div className="brand">
      <span>
        <AudioLines size={24} />
      </span>
      LangGuru
    </div>
  )
}
function Login({ login }: { login: (user: User) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="welcome">
      <Branding />
      <div className="login">
        <div className="intro">
          <img src="/tutor.png" alt="Mia" />
          <div>
            <strong>Hi, I’m Mia!</strong>
            <p>今天想聊点什么？</p>
          </div>
        </div>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            setBusy(true)
            try {
              const user = await api<User>('auth/login', {
                name: data.get('name'),
                password: data.get('password'),
                deviceId: localStorage.device,
                platform,
              })
              localStorage.session = user.session
              localStorage.userId = user.userId
              login(user)
            } catch (e) {
              setError(String(e))
              setBusy(false)
            }
          }}
        >
          <h1>欢迎回来</h1>
          <p>登录后继续学习</p>
          <label>
            用户名
            <input name="name" autoComplete="username" required />
          </label>
          <label>
            密码
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          <button className="primary" disabled={busy}>
            {busy ? '正在登录' : '登录'}
            <ArrowRight size={18} />
          </button>
          {error && <p role="alert">{error}</p>}
          <small>
            <Wifi size={14} />
            {server}
          </small>
        </form>
      </div>
    </div>
  )
}
function Feedback({
  score,
  practice,
  waves,
}: {
  score: Score
  practice: (text: string) => void
  waves: number[][]
}) {
  return (
    <section className="feedback" id="pronunciation" tabIndex={-1}>
      {score.recognized !== undefined ? (
        <>
          <h2>识别匹配</h2>
          <p>识别结果 · {score.recognized}</p>
          <p>按识别出的文字与原文的匹配程度计分，红色标出未匹配的字。</p>
        </>
      ) : (
        <>
          <h2>发音反馈</h2>
          <div className="metrics">
            {Object.entries({
              准确度: score.accuracy,
              流利度: score.fluency,
              完整度: score.completeness,
              重音: score.stress,
            }).map(([label, n]) => (
              <span key={label}>
                {label}
                <b>{n}</b>
              </span>
            ))}
          </div>
        </>
      )}
      {waves.map(
        (wave, i) =>
          wave.length > 0 && (
            <div key={i} className="wave">
              <small>{i ? '跟读' : '示范'}</small>
              {wave.map((v, j) => (
                <i key={j} style={{ height: Math.max(2, v * 34) }} />
              ))}
            </div>
          ),
      )}
      <div className="phonemes">
        {score.words.map((w, i) => (
          <button key={i} className={w.score < 75 ? 'low' : ''} onClick={() => practice(w.word)}>
            {w.word} {score.recognized === undefined && (w.omitted ? '· 漏读' : '· ' + w.score)}
            <small>
              {w.phonemes.map((p, j) => (
                <span key={j} className={p.low ? 'low' : ''}>
                  {p.ipa} {p.score}{' '}
                </span>
              ))}
            </small>
          </button>
        ))}
      </div>
      {score.recognized === undefined && score.suggestions.slice(0, 3).map((s) => <p key={s}>{s}</p>)}
      {score.recognized === undefined && score.words.some((w) => w.score < 75) && (
        <button
          onClick={() =>
            practice(
              score.words
                .filter((w) => w.score < 75)
                .map((w) => w.word)
                .join(' '),
            )
          }
        >
          只练错词
        </button>
      )}
    </section>
  )
}
function Select({
  label,
  value,
  options,
  set,
}: {
  label: string
  value: string
  options: Record<string, string>
  set: (value: string) => void
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        {Object.entries(options).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  )
}
function Preferences({
  prefs,
  save,
  logout,
  meta,
  manage,
  local,
  setLocal,
}: {
  prefs: Settings
  save: (s: Settings) => void
  logout: () => void
  meta: Meta
  manage: (action: string) => void
  local: Record<string, string>
  setLocal: (k: string, v: string) => void
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    void navigator.mediaDevices?.enumerateDevices().then(setDevices)
  }, [])
  const modelOptions = (models: readonly string[]) => ({
    '': '服务器默认',
    ...Object.fromEntries(models.map((model) => [model, model])),
  })
  const field = (key: keyof Settings, label: string, values: Record<string, string>) => (
    <Select
      label={label}
      value={String(prefs[key])}
      options={values}
      set={(v) => save({ ...prefs, [key]: key === 'count' ? Number(v) : v })}
    />
  )
  return (
    <section className="settings">
      <h2>学习设置</h2>
      {field('language', '学习语言', {
        en: '英语 · English',
        zh: '中文 · 普通话',
      })}
      {prefs.language === 'en' && field('accent', '口音', { 'en-US': '美式', 'en-GB': '英式' })}
      {field('speed', '语速', { slow: '慢', normal: '正常', fast: '快' })}
      {field('level', '学习水平', {
        beginner: '初级',
        intermediate: '中级',
        advanced: '高级',
      })}
      {prefs.language === 'en' &&
        field('strictness', '评分标准', {
          child: '儿童',
          adult: '成人',
          strict: '严格',
        })}
      {field('correction', '纠错强度', { low: '低', medium: '中', high: '高' })}
      {field('count', '每日单词数', {
        '5': '5',
        '6': '6',
        '7': '7',
        '8': '8',
        '9': '9',
        '10': '10',
      })}
      {field('provider', '文本模型', {
        bailian: '百炼',
        auto: '百炼 → 本地 Ollama（自动切换）',
        ollama: '本地 Ollama',
      })}
      {prefs.provider !== 'ollama' && field('bailianModel', '百炼模型', modelOptions(bailianModels))}
      {prefs.provider !== 'bailian' && field('ollamaModel', 'Ollama 模型', modelOptions(ollamaModels))}
      <label>
        每日 Token 预算
        <input
          type="number"
          min="100"
          max="1000000"
          defaultValue={prefs.budget}
          onBlur={(e) => save({ ...prefs, budget: Number(e.target.value) })}
        />
      </label>
      <h2>设备与显示</h2>
      <Select
        label="虚拟人"
        value={local.quality}
        options={{
          '2d': '2D',
          portrait: '3D · Mia',
          '3d': '3D · 自定义',
          off: '仅字幕',
        }}
        set={(v) => setLocal('quality', v)}
      />
      {local.quality === '3d' && (
        <label>
          自定义 GLB
          <input
            type="file"
            accept=".glb"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) setLocal('model', URL.createObjectURL(file))
            }}
          />
        </label>
      )}
      <Select
        label="字幕"
        value={local.caption}
        options={{ on: '开启', off: '关闭' }}
        set={(v) => setLocal('caption', v)}
      />
      {['audioinput', 'audiooutput'].map((kind) => (
        <Select
          key={kind}
          label={kind === 'audioinput' ? '麦克风' : '扬声器'}
          value={local[kind] || ''}
          options={{
            '': '系统默认',
            ...Object.fromEntries(
              devices.filter((d) => d.kind === kind && d.label).map((d) => [d.deviceId, d.label]),
            ),
          }}
          set={(v) => setLocal(kind, v)}
        />
      ))}
      <h2>服务器与数据</h2>
      <p>
        {server} · {server.startsWith('https:') ? 'TLS 已连接' : '本地开发'}
        <br />壳 {versions.shellVersion} · Web {versions.webBundleVersion} · API {meta.apiVersion}
      </p>
      <div className="actions">
        <button onClick={() => manage('export')}>导出记录</button>
        <button onClick={() => manage('backup')}>备份数据库</button>
        <button onClick={() => manage('delete')}>删除历史</button>
        <button onClick={logout}>
          <LogOut size={16} />
          退出登录
        </button>
      </div>
    </section>
  )
}
function Studio({ user, meta, logout }: { user: User; meta: Meta; logout: () => void }) {
  const id = user.userId,
    query = '?userId=' + id
  const [page, setPage] = useState<Page>('words')
  const [index, setIndex] = useState(0)
  const [plan, setPlan] = useState<Plan>({ words: [], sentences: [] })
  const [history, setHistory] = useState(empty)
  const [prefs, setPrefs] = useState(settings.parse({}))
  const [local, setDisplay] = useState<Record<string, string>>({
    quality: '2d',
    caption: 'on',
    ...JSON.parse(localStorage.display || '{}'),
  })
  const [custom, setCustom] = useState<Card>()
  const [state, setState] = useState('idle')
  const [running, setRunning] = useState(false)
  const [caption, setCaption] = useState('')
  const [transcript, setTranscript] = useState('')
  const [score, setScore] = useState<Score>()
  const [errors, setErrors] = useState<Correction[]>([])
  const [topic, setTopic] = useState('日常生活')
  const [notice, setNotice] = useState('')
  const [demo, setDemo] = useState(false)
  const audio = useRef<AudioSession | undefined>(undefined)
  const cards = page === 'words' ? plan.words : page === 'sentences' ? plan.sentences : history.reviews
  const card = custom ?? cards[index]
  const teacher = page === 'teacher'
  const chat = page === 'chat' || teacher
  const [question, setQuestion] = useState('')
  const [connecting, setConnecting] = useState(false)
  const busy = connecting || state === 'thinking' || state === 'speaking'
  const chinese = prefs.language === 'zh'
  const subtitle = teacher
    ? state === 'listening'
      ? '我在听，慢慢说。'
      : '想问什么都可以。'
    : chat
      ? caption || (chinese ? '聊聊吧！' : 'Let’s talk!')
      : score
        ? score.overall >= 75
          ? chinese
            ? '说得好！'
            : 'Good job!'
          : chinese
            ? '再试一次吧。'
            : 'Let’s try again.'
        : running
          ? chinese
            ? '我在听。'
            : 'I’m listening.'
          : chinese
            ? '轮到你了！'
            : 'Your turn!'
  const done = [...plan.words, ...plan.sentences].filter((item) => item.done).length
  const total = plan.words.length + plan.sentences.length
  const saving = useRef(Promise.resolve())
  const refreshId = useRef(0)
  const refresh = async () => {
    const request = ++refreshId.current
    await saving.current
    try {
      const [plan, history, prefs] = await Promise.all([
        api<Plan>('daily-plan' + query),
        api<History>('history' + query),
        api<Settings>('settings' + query),
      ])
      if (request !== refreshId.current) return
      setPlan(plan)
      setHistory(history)
      setPrefs(settings.parse(prefs))
      localStorage.plan = JSON.stringify(plan)
    } catch {
      setNotice('无法读取学习数据，请检查服务器连接。')
    }
  }
  useEffect(() => {
    void refresh()
    return () => audio.current?.close()
  }, [id])
  function stop() {
    audio.current?.close()
    audio.current = undefined
    setRunning(false)
    setDemo(false)
    setState('idle')
  }
  function navigate(page: Page, index = 0) {
    stop()
    setPage(page)
    setQuestion('')
    setIndex(index)
    setScore(undefined)
    setCustom(undefined)
    setCaption('')
    setTranscript('')
    setErrors([])
    setNotice('')
    void refresh()
  }
  function practice(text: string) {
    navigate('review')
    const lesson = [...plan.words, ...plan.sentences, ...history.reviews].find((card) => card.text === text)
    setCustom(lesson ?? { text, kind: 'review' })
  }
  function save(value: Settings) {
    setPrefs(value)
    refreshId.current++
    if (value.language !== prefs.language) {
      setPlan({ words: [], sentences: [] })
      setHistory(empty)
    }
    saving.current = saving.current
      .then(async () => {
        await api('settings', { userId: id, value }, 'PUT')
      })
      .catch(() => setNotice('保存失败，请重试。'))
  }
  function setLocal(key: string, value: string) {
    const updated = { ...local, [key]: value }
    setDisplay(updated)
    localStorage.display = JSON.stringify({ ...updated, model: undefined })
  }
  async function manage(action: string) {
    try {
      if (action === 'delete') {
        if (!confirm('确定永久删除所有学习记录、对话和复习任务吗？')) return
        await api('history' + query, undefined, 'DELETE')
        await refresh()
      } else if (action === 'backup') await download('backup', 'speakmate.dump', 'POST')
      else await download('export' + query, 'history.json')
    } catch {
      setNotice('操作失败，请检查连接。')
    }
  }
  async function review(text: string) {
    try {
      await api('review/start', { userId: id, text })
      setNotice('已加入复习')
      void refresh()
    } catch {
      setNotice('加入复习失败')
    }
  }
  function createAudio() {
    return new AudioSession(
      (event) => {
        if (event.type === 'state') {
          setState(event.value!)
          if (event.value === 'listening') {
            setCaption('')
            setErrors([])
            setTranscript('')
            setNotice('')
          }
        }
        if (event.type.startsWith('asr.')) setTranscript(event.text!)
        if (event.type === 'llm.fallback') setNotice('百炼暂不可用，正在使用本地 Ollama。')
        if (event.type === 'llm.text.delta') setCaption((old) => old + event.text)
        if (event.type === 'llm.text') {
          setCaption(event.text!)
          void refresh()
        }
        if (event.type === 'correction') setErrors(event.errors!)
        if (event.type === 'evaluation.result') {
          setScore(event.score!)
          setState('idle')
          setRunning(false)
          void refresh()
        }
        if (event.type === 'error') {
          if (!chat) stop()
          if (event.phrase) setCaption(event.phrase)
          setNotice(event.message!)
        }
      },
      (message) => {
        stop()
        setNotice(message)
      },
    )
  }
  async function record(text?: string) {
    if (running && !text) {
      stop()
      return
    }
    if (connecting) return
    setConnecting(true)
    try {
      await saving.current
      if (chat && prefs.provider !== 'ollama' && !prefs.cloudConsent) {
        if (!confirm('百炼将接收输入的文字或语音转写文本，用于对话和教学。音频仅在本地处理。是否继续？'))
          return
        try {
          await api('settings', { userId: id, value: { ...prefs, cloudConsent: true } }, 'PUT')
        } catch {
          setNotice('无法保存设置，请稍后重试。')
          return
        }
        setPrefs({ ...prefs, cloudConsent: true })
      }
      if (text) {
        setCaption('')
        setTranscript(text)
        setQuestion('')
        setNotice('')
        setState('thinking')
        const next = (audio.current ??= createAudio())
        await next.ask(id, text, local.audiooutput)
        return
      }
      if (demo || score) stop()
      setRunning(true)
      setScore(undefined)
      setNotice('')
      const next = (audio.current ??= createAudio())
      await next.start(
        {
          userId: id,
          mode: teacher ? 'teacher' : chat ? (topic === '日常生活' ? 'chat' : 'scene') : 'practice',
          topic,
          targetText: chat ? undefined : card.text,
        },
        local.audioinput,
        local.audiooutput,
      )
      setState('listening')
    } catch {
      stop()
      setNotice(text ? '无法发送问题，请检查服务器连接。' : '无法开始录音，请检查麦克风权限和服务器连接。')
    } finally {
      setConnecting(false)
    }
  }
  async function play(text: string, slow = false) {
    if (demo) {
      stop()
      return
    }
    setDemo(true)
    setNotice('')
    try {
      const session = (audio.current ??= createAudio())
      await session.listenExample(id, text, slow)
      const timer = setInterval(() => {
        if (!session.playing) {
          clearInterval(timer)
          setDemo(false)
        }
      }, 100)
    } catch {
      setDemo(false)
      if (audio.current) setNotice('示范音频暂不可用。')
    }
  }
  const active = page === 'words' || page === 'sentences' || chat || page === 'review'
  return (
    <>
      <header>
        <div className="bar">
          <Branding />
          <nav>
            {tabs.map(([key, label, Icon]) => (
              <button key={key} className={page === key ? 'current' : ''} onClick={() => navigate(key)}>
                <Icon size={18} />
                {label}
              </button>
            ))}
          </nav>
          <div className="account">
            <span>
              <Flame size={18} />
              {history.streak} 天
            </span>
            <button aria-label="设置" onClick={() => navigate('settings')}>
              <Settings2 size={20} />
            </button>
            <button className="initial" onClick={() => navigate('settings')}>
              {user.name[0].toUpperCase()}
            </button>
          </div>
        </div>
      </header>
      <main>
        {notice && (
          <button className="notice" onClick={() => setNotice('')}>
            {notice} ×
          </button>
        )}
        {page === 'settings' && <Preferences {...{ prefs, save, logout, meta, manage, local, setLocal }} />}
        {page === 'history' && (
          <section className="history">
            <h2>学习记录 · 最近 30 天</h2>
            <p>
              连续学习 {history.streak} 天 · 今日 Token {history.tokens} / {prefs.budget}
            </p>
            {!chinese && (
              <>
                <h3>常见错音</h3>
                <p>{history.stats.map((p) => p.phoneme + ' × ' + p.count).join('　') || '暂无错音'}</p>
              </>
            )}
            <h3>跟读记录</h3>
            {history.attempts.map((a, i) => (
              <button key={i} onClick={() => practice(a.target)}>
                {a.target}
                <b>
                  {a.score.recognized !== undefined ? '匹配 ' : ''}
                  {a.score.overall} 分
                </b>
                <small>{new Date(a.created_at).toLocaleDateString()}</small>
              </button>
            ))}
            <h3>小学全科</h3>
            {history.messages
              .filter((m) => m.mode === 'teacher')
              .map((m, i) => (
                <p key={i}>
                  <strong>{m.input}</strong>
                  <br />
                  {m.reply}
                </p>
              ))}
            <h3>对话</h3>
            {history.messages
              .filter((m) => m.mode !== 'teacher')
              .map((m, i) => (
                <p key={i}>
                  {m.input}
                  <br />
                  {m.reply}
                </p>
              ))}
            <h3>表达纠错</h3>
            {history.corrections.map((c, i) => (
              <button key={i} onClick={() => practice(c.suggestion)}>
                {c.original} → {c.suggestion}
              </button>
            ))}
          </section>
        )}
        {active && (
          <>
            <div className="heading">
              <div>
                <small>
                  {new Date().toLocaleDateString('zh-CN', {
                    month: 'long',
                    day: 'numeric',
                    weekday: 'long',
                  })}
                </small>
                <h1>{tabs.find((t) => t[0] === page)?.[1]}</h1>
              </div>
              {teacher ? (
                <Select
                  label="年级"
                  value={String(prefs.grade)}
                  options={{
                    1: '一年级',
                    2: '二年级',
                    3: '三年级',
                    4: '四年级',
                    5: '五年级',
                    6: '六年级',
                  }}
                  set={(grade) => {
                    navigate('teacher')
                    save({ ...prefs, grade: Number(grade) })
                  }}
                />
              ) : (
                <div className="progress">
                  <span>
                    今日进度{' '}
                    <b>
                      {done} / {total}
                    </b>
                  </span>
                  <div>
                    <i
                      style={{
                        width: total ? (done / total) * 100 + '%' : '0',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
            <section className={teacher ? 'studio teacher' : 'studio'}>
              <div className="lesson">
                {teacher ? (
                  <>
                    {transcript || caption ? (
                      <div className="answer">
                        {transcript && <p>{transcript}</p>}
                        <div>{caption || (state === 'thinking' ? '让我想想…' : '')}</div>
                      </div>
                    ) : (
                      <>
                        <h2>今天想问什么？</h2>
                        <div className="curiosity">
                          {[
                            '鱼会口渴吗？',
                            '如果地球突然停下来，会发生什么？',
                            '一公斤的棉花和一公斤的铁，谁更重？',
                          ].map((text) => (
                            <button key={text} disabled={busy} onClick={() => record(text)}>
                              {text}
                              <ChevronRight size={17} />
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    <form
                      className="question"
                      onSubmit={(e) => {
                        e.preventDefault()
                        if (question.trim() && !busy) void record(question.trim())
                      }}
                    >
                      <input
                        aria-label="向 Mia 提问"
                        placeholder="写下你的问题…"
                        value={question}
                        maxLength={400}
                        onChange={(e) => setQuestion(e.target.value)}
                      />
                      <button aria-label="发送问题" disabled={busy || !question.trim()}>
                        <Send size={20} />
                      </button>
                    </form>
                  </>
                ) : chat ? (
                  <>
                    <Select
                      label="对话场景"
                      value={topic}
                      options={{
                        日常生活: '日常生活',
                        咖啡店: '咖啡店',
                        旅行: '旅行',
                        面试: '面试',
                      }}
                      set={(v) => {
                        navigate('chat')
                        setTopic(v)
                      }}
                    />
                    <h2>{caption || (chinese ? '今天想聊点什么？' : 'What’s on your mind today?')}</h2>
                    <p>
                      {transcript ||
                        (chinese ? '点击麦克风，和 Mia 用普通话聊天。' : '点击麦克风，和 Mia 用英语聊天。')}
                    </p>
                  </>
                ) : card ? (
                  <>
                    <div className="counter">
                      <span>{custom ? '专项练习' : index + 1 + ' / ' + cards.length}</span>
                      {score && (
                        <button
                          className="result"
                          aria-live="polite"
                          onClick={() => {
                            const details = document.getElementById('pronunciation')!
                            details.focus({ preventScroll: true })
                            details.scrollIntoView({ block: 'start' })
                          }}
                        >
                          <strong>{score.overall} 分</strong>
                          {chinese ? '识别匹配' : '发音反馈'}
                          <ChevronRight size={16} />
                        </button>
                      )}
                      <button aria-label="加入复习" onClick={() => review(card.text)}>
                        <Bookmark size={19} />
                      </button>
                    </div>
                    <div className="word">
                      <h2 className={card.text.length > 14 ? 'sentence' : ''}>{card.text}</h2>
                      {card.pinyin && <span className="ipa">{card.pinyin}</span>}
                      {card.ipa && <span className="ipa">/{card.ipa}/</span>}
                      <p>{card.meaning}</p>
                    </div>
                    <div className="actions">
                      <button onClick={() => play(card.text)} disabled={running}>
                        <Volume2 size={18} />
                        {demo ? '停止播放' : '听示范'}
                      </button>
                      <button onClick={() => play(card.text, true)} disabled={running}>
                        慢速
                      </button>
                      {page === 'sentences' && (
                        <button disabled={running} onClick={() => play(cards.map((c) => c.text).join(' '))}>
                          整段
                        </button>
                      )}
                    </div>
                    {card.example && (
                      <div className="example">
                        <button aria-label="播放例句" onClick={() => play(card.example!)} disabled={running}>
                          <Play size={15} />
                        </button>
                        {card.example}
                      </div>
                    )}
                  </>
                ) : (
                  <p>{page === 'review' ? '今天没有待复习的内容。' : '正在加载今日任务…'}</p>
                )}
              </div>
              <div className="coach">
                <div className="badge">
                  <i /> Mia · {states[demo ? 'speaking' : state]}
                </div>
                {local.quality !== 'off' && (
                  <Avatar audio={audio} state={state} quality={local.quality} model={local.model} />
                )}
                {local.caption === 'on' && (!teacher || !caption) && (
                  <span className="subtitle">{subtitle}</span>
                )}
              </div>
            </section>
            <div className="controls">
              {!teacher && (
                <button
                  disabled={chat || (!custom && index === 0)}
                  onClick={() => navigate(page, custom ? 0 : index - 1)}
                >
                  <ChevronLeft size={18} />
                  {custom ? '返回' : '上一个'}
                </button>
              )}
              <button
                className={'mic ' + (running || (teacher && busy) ? 'active' : '')}
                disabled={connecting || (!chat && !card)}
                onClick={() => (teacher && busy ? stop() : record())}
              >
                {running || (teacher && busy) ? <Square size={21} fill="currentColor" /> : <Mic size={23} />}
                {running || (teacher && busy)
                  ? '停止'
                  : teacher
                    ? '语音提问'
                    : chat
                      ? '开始对话'
                      : score
                        ? '重新跟读'
                        : '开始跟读'}
              </button>
              {teacher ? (
                <button onClick={() => navigate('teacher')}>
                  <Repeat2 size={18} />
                  重新开始
                </button>
              ) : (
                <button
                  disabled={chat || index >= cards.length - 1}
                  onClick={() => navigate(page, index + 1)}
                >
                  下一个
                  <ChevronRight size={18} />
                </button>
              )}
            </div>
            {score && <Feedback score={score} practice={practice} waves={audio.current?.waves || []} />}
            {errors.map((error, i) => (
              <section key={i} className="feedback">
                <h3>
                  {error.original} → {error.suggestion}
                </h3>
                <p>{error.explanation}</p>
                <div className="actions">
                  <button onClick={() => practice(error.follow_up || error.suggestion)}>跟读正确表达</button>
                  <button onClick={() => review(error.suggestion)}>加入复习</button>
                </div>
              </section>
            ))}
          </>
        )}
      </main>
    </>
  )
}
function App({ meta }: { meta: Meta }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(!!localStorage.session)
  useEffect(() => {
    if (!localStorage.session) return
    api<User>('auth/me')
      .then(setUser)
      .catch(resetSession)
      .finally(() => setLoading(false))
  }, [])
  if (loading) return <p>正在验证登录状态…</p>
  return user ? (
    <Studio
      user={user}
      meta={meta}
      logout={() => {
        void api('auth/logout', {}).catch(() => {})
        resetSession()
        setUser(null)
      }}
    />
  ) : (
    <Login login={setUser} />
  )
}
export function mount(root: HTMLElement, meta: Meta) {
  localStorage.device ||= crypto.randomUUID()
  const styles = document.createElement('style')
  styles.textContent = css
  document.head.append(styles)
  createRoot(root).render(<App meta={meta} />)
}
