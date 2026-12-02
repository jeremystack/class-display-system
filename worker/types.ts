/** Worker 运行时类型。生产用 D1Store，测试用 MemoryStore；两者实现同一接口。 */

export type Row = Record<string, unknown>;

export type TableName =
  | 'users' | 'refresh_tokens' | 'devices' | 'control_codes'
  | 'device_bindings' | 'device_bind_requests' | 'device_bind_events' | 'device_presence'
  | 'scene_snapshot' | 'scene_styles' | 'preselections' | 'playback_state' | 'audio_leases'
  | 'books' | 'verses' | 'music_categories' | 'music_items' | 'playlists' | 'playlist_items'
  | 'standby_assets' | 'cast_assets' | 'cast_undo' | 'outbox_events' | 'audit_log'
  | 'security_counters' | 'signing_keys' | 'import_issues' | 'schema_meta';

export type BatchOp =
  | { op: 'insert'; table: TableName; row: Row }
  | { op: 'update'; table: TableName; where: Row; patch: Row }
  | { op: 'replace'; table: TableName; key: Row; row: Row }
  | { op: 'remove'; table: TableName; where: Row };

export interface ListOptions {
  limit?: number;
  offset?: number;
}

export interface Store {
  get(table: TableName, where: Row): Promise<Row | null>;
  list(table: TableName, where?: Row, options?: ListOptions): Promise<Row[]>;
  count(table: TableName, where?: Row): Promise<number>;
  insert(table: TableName, row: Row): Promise<void>;
  update(table: TableName, where: Row, patch: Row): Promise<void>;
  replace(table: TableName, key: Row, row: Row): Promise<void>;
  remove(table: TableName, where: Row): Promise<void>;
  batch(ops: BatchOp[]): Promise<void>;
}

export interface D1Prepared {
  bind(...values: unknown[]): D1Prepared;
  all(): Promise<{ results: Row[] }>;
  first(): Promise<Row | null>;
  run(): Promise<unknown>;
}

export interface D1Like {
  prepare(sql: string): D1Prepared;
  batch(statements: D1Prepared[]): Promise<unknown>;
}

export interface AuthIdentity {
  kind: 'public' | 'jwt' | 'device' | 'internal';
  username?: string;
  role?: 'teacher' | 'admin';
  deviceId?: string;
  userId?: string;
}

export interface QueueProducer {
  sendBatch(messages: Array<{ body: unknown }>): Promise<void>;
}

export interface Env {
  DB?: D1Like;
  ASSETS?: unknown;
  OUTBOX_QUEUE?: QueueProducer;
  /** 控制码读缓存（KV）；未绑定时全链路回落 D1。 */
  CONTROL_CODES?: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
    delete(key: string): Promise<void>;
  };
  CONTROL_CODE_CACHE_TTL_SECONDS?: string;
  /** 屏端验签用公钥（base64 raw 32 字节）；与 SRV_SIG_PRIVATE_KEY 成对。 */
  SRV_SIG_PUBLIC_KEY?: string;
  /** 屏端专用 MQTT 凭据：与 Worker 发布账号分离，避免把发布权限下发给教室设备。 */
  EMQX_SCREEN_USERNAME?: string;
  EMQX_SCREEN_PASSWORD?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  CF_R2_BUCKET?: string;
  R2_ENDPOINT?: string;
  EMQX_HOST?: string;
  EMQX_WSS_URL?: string;
  EMQX_USERNAME?: string;
  EMQX_PASSWORD?: string;
  EMQX_TOPIC_PREFIX?: string;
  DEV_SIG_MODE?: string;
  EMQX_HTTP_AUTHN_SECRET?: string;
  /** EMQX HTTP API 基址，可带或不带 `/api/v5`，发布时自动归一。 */
  EMQX_API_URL?: string;
  /** 自建 EMQX 的 Bearer Token；EMQX Cloud 的 API Key 用下面两个字段。 */
  EMQX_API_TOKEN?: string;
  /** EMQX Cloud API Key：App ID（Basic 用户名）。 */
  EMQX_API_APP_ID?: string;
  /** EMQX Cloud API Key：App Secret（Basic 口令）。 */
  EMQX_API_APP_SECRET?: string;
  SRV_SIG_KEY_ID?: string;
  SRV_SIG_PRIVATE_KEY?: string;
  DEVICE_TOKEN_PEPPER?: string;
  CONTROL_CODE_PEPPER?: string;
  REFRESH_TOKEN_PEPPER?: string;
  BOOTSTRAP_ADMIN_USERNAME?: string;
  BOOTSTRAP_ADMIN_PASSWORD?: string;
  JWT_ACCESS_SECRET?: string;
  JWT_REFRESH_SECRET?: string;
  PBKDF2_ITERATIONS?: string;
  JWT_ACCESS_TTL_SECONDS?: string;
  JWT_REFRESH_TTL_SECONDS?: string;
  TERMINAL_CONNECTED_LIMIT?: string;
  PRESENCE_STALE_SECONDS?: string;
  BIND_REQUEST_TTL_SECONDS?: string;
  BIND_FAIL_LOCK_SECONDS?: string;
  LOGIN_FAIL_LOCK_SECONDS?: string;
  CAST_UNDO_TTL_SECONDS?: string;
  AUDIO_LEASE_TTL_SECONDS?: string;
  OUTBOX_RETRY_BASE_SECONDS?: string;
  OUTBOX_MAX_ATTEMPTS?: string;
  R2_PUBLIC_BASE_URL?: string;
  R2_STANDBY_PREFIX?: string;
  R2_CAST_PREFIX?: string;
  STANDBY_PRESIGN_TTL_SECONDS?: string;
  CAST_PRESIGN_TTL_SECONDS?: string;
  MUSIC_LIST_URL?: string;
}

export interface Ctx {
  env: Env;
  store: Store;
  request: Request;
  url: URL;
  params: Record<string, string>;
  body: Row;
  rawBody: string;
  auth: AuthIdentity;
  nowSec: number;
  ops: BatchOp[];
  /** 失败也需要落库的副作用（限流计数）；router 在异常路径单独提交。 */
  errorOps: BatchOp[];
  /** 幂等登记一条 outbox 事件，与业务写入一起提交。 */
  enqueue(
    eventType: string,
    aggregate: string,
    aggregateId: string,
    payload: Row,
    dedupeKey: string,
  ): Promise<void>;
  /** 写审计，与业务写入一起提交。 */
  audit(action: string, targetType: string, targetId: string, detail?: Row): void;
  /**
   * 提交后副作用（如 KV 镜像写入）。只在 `store.batch()` 成功之后执行，
   * 保证缓存永不超前于 D1 权威源；单个任务失败不影响响应。
   */
  afterCommit: Array<() => Promise<void>>;
  /** 业务写入成功后投递 Queue；不进 D1 事务，失败由 Cron 兜底重投。 */
  queueMessages: string[];
}

export interface HandlerResult {
  data?: Row | null;
  code?: number;
  msg?: string;
  error?: string;
  headers?: Record<string, string>;
}

export type Handler = (ctx: Ctx) => Promise<HandlerResult> | HandlerResult;
