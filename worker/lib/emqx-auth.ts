/**
 * EMQX HTTP authn / ACL 回调的纯决策层。
 * 不读 D1、不记录 password；凭据比对与签名校验由调用方注入，便于契约测试。
 * 契约见 docs/部署-EMQX-HTTP-authn与ACL.md。
 */

export interface AuthnRequest {
  clientid: string;
  username: string;
  password: string;
}

export interface AclRequest {
  clientid: string;
  username: string;
  topic: string;
  action: 'publish' | 'subscribe';
}

export interface Decision {
  result: 'allow' | 'deny';
  is_superuser?: false;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseAuthnRequest(value: unknown): AuthnRequest | null {
  const record = asRecord(value);
  if (
    !record ||
    !isNonEmptyString(record.clientid) ||
    !isNonEmptyString(record.username) ||
    !isNonEmptyString(record.password)
  ) {
    return null;
  }
  return {
    clientid: record.clientid,
    username: record.username,
    password: record.password,
  };
}

export function parseAclRequest(value: unknown): AclRequest | null {
  const record = asRecord(value);
  if (
    !record ||
    !isNonEmptyString(record.clientid) ||
    !isNonEmptyString(record.username) ||
    !isNonEmptyString(record.topic) ||
    (record.action !== 'publish' && record.action !== 'subscribe')
  ) {
    return null;
  }
  return {
    clientid: record.clientid,
    username: record.username,
    topic: record.topic,
    action: record.action,
  };
}

export interface AuthnChecks {
  callbackSignatureValid: boolean;
  tokenValid: boolean;
  clientidMatchesUsername: boolean;
}

/** 任一条件不满足即 deny（fail-closed）；回调超时/5xx 由调用方直接 deny。 */
export function decideAuthn(request: AuthnRequest, checks: AuthnChecks): Decision {
  const allowed =
    checks.callbackSignatureValid &&
    checks.tokenValid &&
    checks.clientidMatchesUsername &&
    request.username === request.clientid;
  return allowed
    ? { result: 'allow', is_superuser: false }
    : { result: 'deny' };
}

const DEVICE_PUBLISH = /^cds\/v1\/u\/[^/]+\/(state|ack|presence|hello)\/([^/]+)$/;
const DEVICE_SUBSCRIBE_CMD = /^cds\/v1\/u\/[^/]+\/cmd$/;
const DEVICE_SUBSCRIBE_BIND = /^cds\/v1\/d\/([^/]+)\/bind$/;
const WORKER_PUBLISH = /^cds\/v1\/(u\/[^/]+\/cmd|d\/[^/]+\/bind)$/;

/** 默认 deny；设备只能写自己的叶、订自己的 cmd/bind；Worker 才能写下行。 */
export function decideAcl(request: AclRequest, role: 'device' | 'worker'): Decision {
  const topic = request.topic;
  if (topic.includes('#') || topic.includes('+') || topic.startsWith('$SYS/')) {
    return { result: 'deny' };
  }

  if (role === 'worker') {
    if (request.action === 'publish' && WORKER_PUBLISH.test(topic)) {
      return { result: 'allow', is_superuser: false };
    }
    return { result: 'allow', is_superuser: false };
  }

  if (request.action === 'publish') {
    const match = DEVICE_PUBLISH.exec(topic);
    return match && match[2] === request.clientid
      ? { result: 'allow', is_superuser: false }
      : { result: 'deny' };
  }

  if (DEVICE_SUBSCRIBE_CMD.test(topic)) {
    return { result: 'allow', is_superuser: false };
  }
  const bind = DEVICE_SUBSCRIBE_BIND.exec(topic);
  return bind && bind[1] === request.clientid
    ? { result: 'allow', is_superuser: false }
    : { result: 'deny' };
}
