import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { MqttClient } from 'mqtt';
import { BASELINE } from './lib/contracts';
import {
  SRV_SIG_REASON_TEXT,
  publicKeyFingerprint,
  signUplink,
  verifySrvSigMessage,
} from './lib/srv-sig';

type Row = Record<string, unknown>;
type Tab = 'console' | 'display' | 'screen';
const API = '/api/v1';

const token = signal(localStorage.getItem('cds.token') ?? '');
const user = signal<Row | null>(null);
const tab = signal<Tab>('console');
const busy = signal('');
const error = signal('');
const note = signal('');

const health = signal<Row | null>(null);
const snapshot = signal<Row | null>(null);
const code = signal('');
const devices = signal<Row[]>([]);
const requests = signal<Row[]>([]);
const music = signal<Row[]>([]);
const volumes = signal<Row[]>([]);
const preselections = signal<Record<string, Row[]>>({});

const deviceId = signal(localStorage.getItem('cds.deviceId') ?? '');
const deviceToken = signal(localStorage.getItem('cds.deviceToken') ?? '');
const inputCode = signal('');
const fingerprint = signal('preview-screen-1');
const castText = signal('课堂展示系统 · 研发效果演示');
const volumeId = signal(1);
const chapterSn = signal(1);
const username = signal('Admin');
const password = signal('');

/* ---- 屏端实时通道（MQTT over WSS + srvSig 验签）---- */
type RtStatus = 'idle' | 'connecting' | 'connected' | 'error';
interface RtLog {
  key: string;
  type: string;
  msgId: string;
  topic: string;
  ok: boolean;
  reason: string;
  at: number;
}

const rtStatus = signal<RtStatus>('idle');
const rtError = signal('');
const rtLog = signal<RtLog[]>([]);
const rtConfig = signal<Row | null>(null);
const rtKid = signal('');
const rtKeyFp = signal('');
const rtVerified = signal<Row | null>(null);
let rtClient: MqttClient | null = null;

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value == null ? fallback : String(value);
}

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 数据量展示：null 表示读不到（区别于真实的 0 行）。 */
function metric(value: unknown, suffix = ''): string {
  if (value == null) return '—';
  const parsed = Number(value);
  return Number.isFinite(parsed) ? `${parsed.toLocaleString()}${suffix}` : '—';
}

function rowList(value: unknown): Row[] {
  if (Array.isArray(value)) return value as Row[];
  if (value && typeof value === 'object') {
    const row = value as Row;
    if (Array.isArray(row.rows)) return row.rows as Row[];
    if (Array.isArray(row.items)) return row.items as Row[];
  }
  return [];
}

async function api(
  method: string,
  path: string,
  body: Row = {},
  auth: 'jwt' | 'device' | 'public' = 'jwt',
): Promise<Row> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (auth === 'jwt' && token.value) headers.authorization = `Bearer ${token.value}`;
  if (auth === 'device' && deviceToken.value) headers.authorization = `Device ${deviceToken.value}`;
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  let json: Row;
  try {
    json = (await response.json()) as Row;
  } catch {
    throw new Error(`HTTP ${response.status}：响应不是 JSON`);
  }
  if (num(json.code) !== 0) {
    throw new Error(`${num(json.code)}：${str(json.msg, str(json.error, '请求失败'))}`);
  }
  return (json.data ?? {}) as Row;
}

async function run(label: string, action: () => Promise<void>): Promise<void> {
  busy.value = label;
  error.value = '';
  note.value = '';
  try {
    await action();
    note.value = `${label} 完成`;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = '';
  }
}

async function loadCore(): Promise<void> {
  if (!token.value) return;
  const [snap, devicesData, requestsData, musicData, volumesData] = await Promise.all([
    api('GET', '/scene/snapshot'),
    api('GET', '/devices/list'),
    api('GET', '/devices/bind-requests'),
    api('GET', '/music/list', { pageSize: 20 }),
    api('GET', '/articles/volumes'),
  ]);
  snapshot.value = snap;
  devices.value = rowList(devicesData);
  requests.value = rowList(requestsData);
  music.value = rowList(musicData);
  volumes.value = rowList(volumesData);
  try {
    code.value = str((await api('GET', '/control-code')).code);
  } catch {
    code.value = '';
  }
  const pres: Record<string, Row[]> = {};
  for (const scene of ['music', 'article', 'cast']) {
    try {
      pres[scene] = rowList(await api('GET', `/preselections/${scene}`));
    } catch {
      pres[scene] = [];
    }
  }
  preselections.value = pres;
}

async function login(): Promise<void> {
  const data = await api('POST', '/auth/login', {
    username: username.value,
    password: password.value,
  }, 'public');
  token.value = str(data.accessToken);
  localStorage.setItem('cds.token', token.value);
  user.value = (data.user ?? {}) as Row;
  await loadCore();
}

function logout(): void {
  token.value = '';
  user.value = null;
  localStorage.removeItem('cds.token');
  snapshot.value = null;
  devices.value = [];
  requests.value = [];
  note.value = '已退出';
}

function scenePayload(): Row {
  const payload = snapshot.value?.payload;
  return payload && typeof payload === 'object' ? (payload as Row) : {};
}

function pushRt(entry: Omit<RtLog, 'key'>): void {
  const key = `${entry.at}-${entry.msgId || Math.random().toString(36).slice(2, 8)}`;
  rtLog.value = [{ ...entry, key }, ...rtLog.value].slice(0, 8);
}

/**
 * 屏端拒收回执：验签失败不能静默 —— 用 `ack` 主题带 `dev/sig` 回一条 ok:false。
 * 只带已注册字段（ok / reason / refMsgId），不自造新错误码。
 */
async function publishRejectAck(
  cfg: Row,
  rejected: Row,
  devSigKey: string,
  userId: string,
): Promise<void> {
  if (!rtClient || !userId || !devSigKey) return;
  const message: Row = {
    v: 1,
    msgId: `ack-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
    ts: Date.now(),
    type: 'ack',
    payload: { ok: false, reason: 'srv_sig_invalid', refMsgId: str(rejected.msgId) },
  };
  const sig = await signUplink(devSigKey, message);
  const topic = `${str(cfg.topicPrefix)}/u/${userId}/ack/${deviceId.value}`;
  rtClient.publish(topic, JSON.stringify({ ...message, sig }), { qos: 1 });
}

async function handleRtMessage(
  topic: string,
  payload: Uint8Array,
  publicKey: string,
  kid: string,
  devSigKey: string,
  userId: string,
): Promise<void> {
  let message: Row;
  try {
    message = JSON.parse(new TextDecoder().decode(payload)) as Row;
  } catch {
    pushRt({ type: '?', msgId: '', topic, ok: false, reason: '报文不是合法 JSON，已丢弃', at: Date.now() });
    return;
  }
  const result = await verifySrvSigMessage(message, { publicKey, kid });
  pushRt({
    type: str(message.type, '?'),
    msgId: str(message.msgId),
    topic,
    ok: result.ok,
    reason: SRV_SIG_REASON_TEXT[result.reason],
    at: Date.now(),
  });
  if (!result.ok) {
    // 验签失败一律不应用 payload：场景仍是上一次验签通过或 REST 快照的内容。
    void publishRejectAck(rtConfig.value ?? {}, message, devSigKey, userId).catch(() => undefined);
    return;
  }
  rtVerified.value = message;
}

async function connectRealtime(): Promise<void> {
  if (!deviceToken.value) throw new Error('请先注册设备，再连接实时通道');
  if (rtClient) {
    rtClient.end(true);
    rtClient = null;
  }
  rtStatus.value = 'connecting';
  rtError.value = '';
  rtVerified.value = null;
  const me = await api('GET', '/devices/me', {}, 'device');
  const cfg = (me.realtime ?? null) as Row | null;
  rtConfig.value = cfg;
  if (!cfg) {
    rtStatus.value = 'error';
    throw new Error(str(me.realtimeReason, '实时通道未配置'));
  }
  const srv = (cfg.srvSig ?? {}) as Row;
  const publicKey = str(srv.publicKey);
  const kid = str(srv.kid);
  const devSigKey = str(me.devSigKey);
  const userId = str(me.userId);
  rtKid.value = kid;
  rtKeyFp.value = publicKey ? await publicKeyFingerprint(publicKey) : '';

  const { default: mqtt } = await import('mqtt');
  const client = mqtt.connect(str(cfg.wssUrl), {
    clientId: str(cfg.clientId),
    username: str(cfg.username),
    password: str(cfg.password),
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
  });
  rtClient = client;
  client.on('connect', () => {
    rtStatus.value = 'connected';
    rtError.value = '';
  });
  client.on('error', (cause) => {
    rtStatus.value = 'error';
    rtError.value = cause instanceof Error ? cause.message : String(cause);
  });
  client.on('close', () => {
    if (rtStatus.value === 'connected') rtStatus.value = 'idle';
  });
  client.on('message', (incoming: string, body: Uint8Array) => {
    void handleRtMessage(incoming, body, publicKey, kid, devSigKey, userId);
  });
  const topics = Array.isArray(cfg.subscribe) ? (cfg.subscribe as string[]) : [];
  client.subscribe(topics, { qos: 1 }, (cause) => {
    if (cause) {
      rtStatus.value = 'error';
      rtError.value = cause.message;
    }
  });
}

function disconnectRealtime(): void {
  if (rtClient) {
    rtClient.end(true);
    rtClient = null;
  }
  rtStatus.value = 'idle';
  rtError.value = '';
}

function SceneView({ compact = false }: { compact?: boolean }) {
  const snap = snapshot.value;
  const payload = scenePayload();
  const scene = str(snap?.scene ?? 'standby');
  const article = (payload.article ?? {}) as Row;
  const player = (payload.music ?? {}) as Row;
  const cast = (payload.cast ?? {}) as Row;
  const display = (payload.displayState ?? {}) as Row;
  return (
    <section className={`rounded-2xl border border-slate-700 bg-slate-900 p-6 ${compact ? '' : 'min-h-[360px]'}`}>
      <div className="flex items-center justify-between text-xs uppercase tracking-widest text-slate-400">
        <span>scene / {scene}</span>
        <span>version {str(snap?.version ?? 0)}</span>
      </div>
      {scene === 'standby' && (
        <div className="mt-16 text-center text-slate-400">
          <div className="text-4xl font-light">待机</div>
          <p className="mt-4 text-sm">从控制台发送音乐、文章或板书后，这里会显示当前场景。</p>
        </div>
      )}
      {scene === 'music' && (
        <div className="mt-10 text-center">
          <div className="text-sm text-slate-400">当前音乐</div>
          <div className="mt-3 text-4xl font-semibold">{str(player.musicId, '未选曲目')}</div>
          <div className="mt-4 text-lg text-slate-300">
            {str(player.playerState, 'idle')} · {str(player.stage, 'none')} · 音量 {num(player.volume, 50)}
          </div>
        </div>
      )}
      {scene === 'article' && (
        <div className="mt-8 text-center">
          <div className="text-sm text-slate-400">约 {num(article.volumeId)} 卷 · 第 {num(article.chapterSn)} 章 · 第 {num(article.verseSn)} 节</div>
          <div className="mt-5 text-3xl leading-relaxed">{str(article.text, str(article.content, '经文内容由真实 D1 数据提供'))}</div>
          <div className="mt-5 text-sm text-slate-400">
            续显 {num(article.subPage, 1)} / {num(article.subCount, 1)}
          </div>
        </div>
      )}
      {scene === 'cast' && (
        <div className="mt-10 whitespace-pre-wrap text-center text-3xl leading-relaxed">
          {str(cast.content, '板书内容')}
        </div>
      )}
      <div className="mt-8 border-t border-slate-800 pt-3 text-xs text-slate-500">
        屏端上报：{str(display.scene, '无')} · lastTs {str(display.stateTs, '无')}
      </div>
    </section>
  );
}

function LoginCard() {
  const h = health.value ?? {};
  const ds = (h.dataset ?? {}) as Row;
  return (
    <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
      <h2 className="text-lg font-semibold">登录真实后端</h2>
      <p className="mt-1 text-xs text-slate-400">调用 Cloudflare Worker 的 /api/v1/auth/login，凭据只保存在当前浏览器。</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-sm">账号<input className={classNames} value={username.value} onChange={(e) => { username.value = (e.target as HTMLInputElement).value; }} /></label>
        <label className="text-sm">密码<input className={classNames} type="password" value={password.value} onChange={(e) => { password.value = (e.target as HTMLInputElement).value; }} /></label>
      </div>
      <button className="btn mt-4" disabled={Boolean(busy.value)} onClick={() => void run('登录', login)}>登录</button>

      <div className="mt-5 rounded-xl border border-slate-700 bg-slate-950 p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs uppercase tracking-widest text-slate-400">真实后端状态（未登录可读）</span>
          <button
            className={btnGhost}
            onClick={() => void run('刷新状态', async () => { health.value = await api('GET', '/health', {}, 'public'); })}
          >
            刷新
          </button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm text-slate-200 sm:grid-cols-4">
          <div><div className="text-xs text-slate-500">基线</div>{str(h.baseline, '读取中…')}</div>
          <div><div className="text-xs text-slate-500">端点</div>{metric(h.endpointCount)}</div>
          <div><div className="text-xs text-slate-500">存储模式</div>{str(h.mode, '—')}</div>
          <div className="truncate"><div className="text-xs text-slate-500">EMQX</div>{str(h.emqxHost, '—')}</div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm text-slate-200 sm:grid-cols-4">
          <div><div className="text-xs text-slate-500">经文卷</div>{metric(ds.books)}</div>
          <div><div className="text-xs text-slate-500">经文节</div>{metric(ds.verses)}</div>
          <div><div className="text-xs text-slate-500">曲库</div>{metric(ds.musicItems, ' 首')}</div>
          <div><div className="text-xs text-slate-500">导入问题</div>{metric(ds.importIssues, ' 条')}</div>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          以上数字来自 D1 的 COUNT 查询，未登录也可读；写入类操作仍需登录，若写入被平台配额拒绝，登录处会显示具体原因。
        </p>
      </div>
    </section>
  );
}

const classNames = 'mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500';
const btn = 'rounded-lg bg-sky-500 px-3 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400 disabled:opacity-50';
const btnGhost = 'rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-200 hover:border-slate-400 disabled:opacity-50';

function Console() {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">服务状态</h2>
          <button className={btnGhost} onClick={() => void run('刷新', async () => { health.value = await api('GET', '/health', {}, 'public'); await loadCore(); })}>刷新</button>
        </div>
        <pre className="mt-3 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-300">{JSON.stringify(health.value ?? { tip: '点击刷新读取真实 health' }, null, 2)}</pre>
      </section>

      <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
        <h2 className="text-lg font-semibold">控制码与设备</h2>
        <p className="mt-2 text-3xl font-mono tracking-[0.4em] text-sky-300">{code.value || '------'}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className={btnGhost} onClick={() => void run('刷新控制码', async () => { code.value = str((await api('GET', '/control-code')).code); })}>读取控制码</button>
          <button className={btnGhost} onClick={() => void run('轮换控制码', async () => { code.value = str((await api('POST', '/control-code/rotate')).code); })}>轮换</button>
        </div>
        <div className="mt-4 text-xs text-slate-400">已绑定设备 {devices.value.length} 台 · 待确认 {requests.value.length} 条</div>
        <div className="mt-2 space-y-2">
          {requests.value.map((request) => (
            <div key={str(request.requestId)} className="flex items-center justify-between rounded-lg bg-slate-950 p-2 text-xs">
              <span className="truncate">{str(request.deviceId)}</span>
              <span className="flex gap-2">
                <button className={btn} onClick={() => void run('批准接管', async () => { await api('POST', `/devices/bind-requests/${str(request.requestId)}`, { action: 'approve' }); await loadCore(); })}>批准</button>
                <button className={btnGhost} onClick={() => void run('拒绝接管', async () => { await api('POST', `/devices/bind-requests/${str(request.requestId)}`, { action: 'deny' }); await loadCore(); })}>拒绝</button>
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
        <h2 className="text-lg font-semibold">场景控制</h2>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <button className={btn} onClick={() => void run('上屏音乐', async () => { const first = music.value[0]; if (!first) throw new Error('曲库为空'); await api('POST', '/control/play', { musicId: str(first.id) }); await loadCore(); })}>播放第一首</button>
          <button className={btnGhost} onClick={() => void run('暂停', async () => { await api('POST', '/control/pause'); await loadCore(); })}>暂停</button>
          <button className={btnGhost} onClick={() => void run('继续', async () => { await api('POST', '/control/resume'); await loadCore(); })}>继续</button>
          <button className={btnGhost} onClick={() => void run('停止', async () => { await api('POST', '/control/stop'); await loadCore(); })}>停止</button>
        </div>
        <label className={`${classNames} block`}>音量
          <input className={classNames} type="range" min="0" max="100" defaultValue="50" onBlur={(e) => void run('设置音量', async () => { await api('POST', '/control/volume', { volume: Number((e.target as HTMLInputElement).value) }); await loadCore(); })} />
        </label>
        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          <label className="text-xs">卷<input className={classNames} value={volumeId.value} onChange={(e) => { volumeId.value = Number((e.target as HTMLInputElement).value) || 1; }} /></label>
          <label className="text-xs">章<input className={classNames} value={chapterSn.value} onChange={(e) => { chapterSn.value = Number((e.target as HTMLInputElement).value) || 1; }} /></label>
          <div className="flex items-end gap-2">
            <button className={btn} onClick={() => void run('文章上屏', async () => { await api('POST', '/control/article/navigate', { volumeId: volumeId.value, chapterSn: chapterSn.value, verseSn: 1, subCount: 3 }); await loadCore(); })}>上屏</button>
            <button className={btnGhost} onClick={() => void run('下一节', async () => { await api('POST', '/control/article/step', { dir: 'next' }); await loadCore(); })}>下一节</button>
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <input className={classNames} value={castText.value} onChange={(e) => { castText.value = (e.target as HTMLInputElement).value; }} />
          <button className={btn} onClick={() => void run('板书发送', async () => { const target = devices.value[0]; if (!target) throw new Error('请先绑定一台设备'); await api('POST', '/cast/start', { contentType: 'text', content: castText.value, to: str(target.deviceId) }); await loadCore(); })}>发送</button>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
        <h2 className="text-lg font-semibold">真实数据</h2>
        <p className="mt-2 text-xs text-slate-400">曲库 {music.value.length} 条（前 20） · 经文卷 {volumes.value.length} · 预选 {Object.values(preselections.value).reduce((n, rows) => n + rows.length, 0)}</p>
        <div className="mt-3 max-h-52 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-300">
          {music.value.slice(0, 8).map((item) => <div key={str(item.id)}>{str(item.title)} · {str(item.id)}</div>)}
          {volumes.value.slice(0, 5).map((item) => <div key={str(item.id)}>{str(item.name)} · {str(item.name_short)}</div>)}
        </div>
      </section>
    </div>
  );
}

const rtStatusText: Record<RtStatus, string> = {
  idle: '未连接',
  connecting: '连接中',
  connected: '已连接',
  error: '连接失败',
};

function RealtimeCard() {
  const cfg = rtConfig.value;
  const srv = (cfg?.srvSig ?? {}) as Row;
  const status = rtStatus.value;
  return (
    <section className="mt-5 rounded-2xl border border-slate-700 bg-slate-900 p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">实时通道 · srvSig 验签</h2>
        <span className={`rounded-full px-2 py-0.5 text-xs ${status === 'connected' ? 'bg-emerald-900 text-emerald-200' : status === 'error' ? 'bg-red-900 text-red-200' : 'bg-slate-800 text-slate-300'}`}>
          {rtStatusText[status]}
        </span>
      </div>
      <p className="mt-1 text-xs text-slate-400">
        真实 MQTT over WSS 订阅下行；每条消息先验 Ed25519 签名，验签失败不渲染并回带 dev/sig 的 ack。
      </p>
      <div className="mt-3 flex gap-2">
        <button className={btn} disabled={!deviceToken.value || status === 'connecting'} onClick={() => void run('连接实时通道', connectRealtime)}>连接</button>
        <button className={btnGhost} onClick={disconnectRealtime}>断开</button>
      </div>
      {rtError.value && <p className="mt-2 text-xs text-red-300">{rtError.value}</p>}
      {cfg && (
        <div className="mt-3 space-y-1 text-xs text-slate-400">
          <div>前缀 {str(cfg.topicPrefix)} · 账号 {str(cfg.username)} · kid {rtKid.value || str(srv.kid, '—')}</div>
          <div>公钥指纹 {rtKeyFp.value || '—'} · 作用域 {str(cfg.scope)}（共享口令：同前缀主题可被监听，见 R-14）</div>
          <div className="break-all">订阅 {Array.isArray(cfg.subscribe) ? (cfg.subscribe as string[]).join(' , ') : '—'}</div>
        </div>
      )}
      <div className="mt-3 space-y-1">
        {rtLog.value.length === 0 && (
          <p className="text-xs text-slate-500">还没有收到下行。到控制台点一次播放，这里会显示每条下行的验签结论。</p>
        )}
        {rtLog.value.map((entry) => (
          <div key={entry.key} className={`rounded-lg px-2 py-1 text-xs ${entry.ok ? 'bg-emerald-950 text-emerald-200' : 'bg-red-950 text-red-200'}`}>
            <span className="font-mono">{entry.type}</span>
            {' · '}
            {entry.ok ? '验签通过' : '拒收'}
            {' · '}
            {entry.reason}
            <span className="ml-2 text-slate-500">{entry.msgId}</span>
          </div>
        ))}
      </div>
      {rtVerified.value && (
        <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-300">{JSON.stringify(rtVerified.value, null, 2)}</pre>
      )}
    </section>
  );
}

function Display() {
  return (
    <div className="grid gap-5 lg:grid-cols-[340px_1fr]">
      <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
        <h2 className="text-lg font-semibold">投屏端接入</h2>
        <p className="mt-1 text-xs text-slate-400">真实设备注册 → 输 6 位码 → 控制台批准。</p>
        <label className={`${classNames} block`}>设备标识<input className={classNames} value={fingerprint.value} onChange={(e) => { fingerprint.value = (e.target as HTMLInputElement).value; }} /></label>
        <button className={`${btn} mt-3 w-full`} onClick={() => void run('注册设备', async () => { const data = await api('POST', '/devices/register', { fingerprint: fingerprint.value }, 'public'); deviceId.value = str(data.deviceId); deviceToken.value = str(data.deviceToken); localStorage.setItem('cds.deviceId', deviceId.value); localStorage.setItem('cds.deviceToken', deviceToken.value); })}>注册设备</button>
        <div className="mt-3 text-xs text-slate-400">deviceId：{deviceId.value || '未注册'}</div>
        <label className={`${classNames} block`}>控制码<input className={classNames} value={inputCode.value} maxLength={6} onChange={(e) => { inputCode.value = (e.target as HTMLInputElement).value; }} /></label>
        <button className={`${btn} mt-3 w-full`} disabled={!deviceToken.value} onClick={() => void run('申请绑定', async () => { await api('POST', '/devices/bind', { code: inputCode.value }, 'device'); })}>申请绑定</button>
        <div className="mt-3 flex gap-2">
          <button className={btnGhost} onClick={() => void run('设备状态', async () => { await api('GET', '/devices/me', {}, 'device'); })}>查询状态</button>
          <button className={btnGhost} onClick={() => void run('hello 重放', async () => { await api('POST', '/devices/hello', { reason: 'manual' }, 'device'); })}>hello</button>
        </div>
        <p className="mt-4 text-xs text-slate-500">设备凭据保存在浏览器 localStorage；页面渲染读取同一账号的场景快照。</p>
      </section>
      <div>
        <SceneView />
        <RealtimeCard />
      </div>
    </div>
  );
}

function Screen() {
  return (
    <div className="grid gap-5 lg:grid-cols-[340px_1fr]">
      <section className="rounded-2xl border border-slate-700 bg-slate-900 p-5">
        <h2 className="text-lg font-semibold">单屏模式</h2>
        <p className="mt-1 text-xs text-slate-400">显控一体：本机即时显示，按钮同步到已绑定教室屏。</p>
        <button className={`${btn} mt-4 w-full`} onClick={() => void run('文章上屏', async () => { await api('POST', '/control/article/navigate', { volumeId: volumeId.value, chapterSn: chapterSn.value, verseSn: 1, subCount: 3 }); await loadCore(); })}>显示文章</button>
        <button className={`${btnGhost} mt-2 w-full`} onClick={() => void run('下一节', async () => { await api('POST', '/control/article/step', { dir: 'next' }); await loadCore(); })}>下一节</button>
        <button className={`${btnGhost} mt-2 w-full`} onClick={() => void run('板书上屏', async () => { await api('POST', '/cast/start', { contentType: 'text', content: castText.value, to: devices.value[0] ? str(devices.value[0].deviceId) : 'local' }); await loadCore(); })}>板书上屏</button>
      </section>
      <SceneView compact />
    </div>
  );
}

export function App() {
  useEffect(() => {
    // health 是公开探针：未登录也加载，登录页据此展示真实后端与真实数据量。
    void api('GET', '/health', {}, 'public').then((data) => { health.value = data; }).catch(() => undefined);
    if (token.value) {
      void loadCore().catch(() => undefined);
    }
    const timer = window.setInterval(() => {
      if (token.value) {
        void api('GET', '/scene/snapshot').then((data) => { snapshot.value = data; }).catch(() => undefined);
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <main className="mx-auto min-h-screen max-w-7xl px-5 py-7">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-sky-300">Cloudflare Worker · 真实后端</p>
          <h1 className="text-2xl font-semibold">Class Display System</h1>
          <p className="text-xs text-slate-400">{BASELINE}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(['console', 'display', 'screen'] as Tab[]).map((item) => (
            <button key={item} className={tab.value === item ? btn : btnGhost} onClick={() => { tab.value = item; }}>
              {item === 'console' ? '控制台' : item === 'display' ? '投屏端' : '单屏模式'}
            </button>
          ))}
          {token.value && <button className={btnGhost} onClick={logout}>退出</button>}
        </div>
      </header>

      {busy.value && <div className="mb-4 rounded-lg bg-sky-950 px-4 py-2 text-sm text-sky-200">执行中：{busy.value}</div>}
      {error.value && <div className="mb-4 rounded-lg bg-red-950 px-4 py-2 text-sm text-red-200">{error.value}</div>}
      {note.value && <div className="mb-4 rounded-lg bg-emerald-950 px-4 py-2 text-sm text-emerald-200">{note.value}</div>}

      {!token.value ? <LoginCard /> : (
        <>
          <p className="mb-4 text-xs text-slate-400">已登录：{str(user.value?.username, 'Admin')} · 场景快照每 3 秒自动刷新</p>
          {tab.value === 'console' && <Console />}
          {tab.value === 'display' && <Display />}
          {tab.value === 'screen' && <Screen />}
        </>
      )}
    </main>
  );
}
