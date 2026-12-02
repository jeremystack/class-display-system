export const BASELINE = 'V3.0.1 / prototype V2.3.11 / CO-001' as const;

export const SCENES = ['standby', 'music', 'article', 'cast'] as const;
export type Scene = (typeof SCENES)[number];

export const TERMINAL_CONNECTED_LIMIT = 4;
export const PRESENCE_STALE_SECONDS = 75;
export const BIND_REQUEST_TTL_SECONDS = 60;
export const CAST_UNDO_TTL_SECONDS = 3;

import mqttTypes from '../../schemas/mqtt.types.json';

export function isScene(value: string): value is Scene {
  return (SCENES as readonly string[]).includes(value);
}

/** MQTT 类型注册表（schemas/mqtt.types.json 是唯一真相源）。 */
export const MQTT_TYPES: readonly string[] = mqttTypes.types.map((t) => t.type);
export const DOWNLINK_TYPES: readonly string[] = mqttTypes.types
  .filter((t) => t.direction === 'down')
  .map((t) => t.type);
export const UPLINK_TYPES: readonly string[] = mqttTypes.types
  .filter((t) => t.direction === 'up')
  .map((t) => t.type);

/** CO-001 §2.3：pageMap 10 字段；前 7 个是兼容旧回报的字段集。 */
export const PAGE_MAP_FIELDS = [
  'anchor', 'unit', 'pageIndex', 'pageCount',
  'sectionIndex', 'sectionCount', 'viewLines',
  'subPage', 'subCount', 'src',
] as const;
export const PAGE_MAP_LEGACY_FIELDS = PAGE_MAP_FIELDS.slice(0, 7);

export const ARTICLE_STEP_DIRECTIONS = ['next', 'prev'] as const;
export const PRESELECTION_SCENES = ['music', 'article', 'cast'] as const;
export const CAST_CONTENT_TYPES = ['text', 'image', 'pdf'] as const;
export const PLAYER_STAGES = ['none', 'bg', 'title', 'lyric'] as const;
export const PLAYER_STATES = ['idle', 'playing', 'paused', 'ended'] as const;
export const TO_WILDCARD = '*';

/** CO-001 §2.6：to 是唯一目标字段，target / all 一律作废。 */
export function isToField(value: string): boolean {
  return value !== 'all' && /^(\*|[A-Za-z0-9_-]+)$/.test(value);
}
