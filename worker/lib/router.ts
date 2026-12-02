import catalog from '../../schemas/rest.endpoints.json';
import type { Handler, Row } from '../types';

export interface EndpointInfo {
  method: string;
  path: string;
  auth: string;
  status: string;
  mqtt: string | null;
  errors: number[];
  group: string;
}

export interface Route {
  endpoint: EndpointInfo;
  pattern: RegExp;
  paramNames: string[];
  handler: Handler;
}

export type HandlerMap = Record<string, Handler>;

export const endpointKey = (method: string, path: string): string => `${method} ${path}`;

export const ENDPOINTS: EndpointInfo[] = catalog.endpoints as unknown as EndpointInfo[];

function compile(path: string): { pattern: RegExp; paramNames: string[] } {
  const paramNames: string[] = [];
  const source = path
    .split('/')
    .map((segment) => {
      if (segment.startsWith('{') && segment.endsWith('}')) {
        paramNames.push(segment.slice(1, -1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { pattern: new RegExp(`^${source}$`), paramNames };
}

export function buildRoutes(handlers: HandlerMap): Route[] {
  return ENDPOINTS.map((endpoint) => {
    const key = endpointKey(endpoint.method, endpoint.path);
    const handler = handlers[key];
    if (!handler) {
      throw new Error(`missing handler: ${key}`);
    }
    const { pattern, paramNames } = compile(endpoint.path);
    return { endpoint, pattern, paramNames, handler };
  });
}

export function missingHandlerKeys(handlers: HandlerMap): string[] {
  return ENDPOINTS.filter((endpoint) => !handlers[endpointKey(endpoint.method, endpoint.path)])
    .map((endpoint) => endpointKey(endpoint.method, endpoint.path));
}

export function matchRoute(
  routes: Route[],
  method: string,
  path: string,
): { route: Route; params: Record<string, string> } | null {
  for (const route of routes) {
    if (route.endpoint.method !== method) {
      continue;
    }
    const match = route.pattern.exec(path);
    if (!match) {
      continue;
    }
    const params: Record<string, string> = {};
    route.paramNames.forEach((name, index) => {
      params[name] = decodeURIComponent(match[index + 1]);
    });
    return { route, params };
  }
  return null;
}

export function bodyFromQuery(url: URL): Row {
  const row: Row = {};
  url.searchParams.forEach((value, key) => {
    row[key] = value;
  });
  return row;
}
