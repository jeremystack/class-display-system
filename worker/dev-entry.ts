/**
 * 预览服务的打包入口：把真实 Worker handler 与内存 Store 暴露给 Node。
 * 仅供本地 / 预览部署使用，不改变 worker/index.ts 的生产入口。
 */
export { handleRequest } from './index';
export { MemoryStore } from './lib/store';
export { ENDPOINTS } from './lib/router';
export { BASELINE, SCENES, TERMINAL_CONNECTED_LIMIT } from '../src/lib/contracts';
export { ERROR_REGISTRY_VERSION, REST_ERRORS, MQTT_ERRORS } from '../src/lib/errors';
export type { Env, Store, TableName } from './types';
