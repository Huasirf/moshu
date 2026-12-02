import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROTOCOL_VERSION = 1;
const DEFAULT_PORT = 43117;
const DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1';
const DEFAULT_PROFILE = fileURLToPath(new URL('./profile.example.json', import.meta.url));
const CAPABILITIES = Object.freeze(['write.prose']);
const PROFILE_FIELDS = Object.freeze([
  'authorName',
  'persona',
  'lifeObservations',
  'writingTechniques',
]);
const DRAFT_FIELDS = new Set(['protocolVersion', 'snapshotId', 'prompt', 'system', 'maxTokens']);

export const LIMITS = Object.freeze({
  requestBodyBytes: 1024 * 1024,
  profileBytes: 256 * 1024,
  systemChars: 200_000,
  promptChars: 600_000,
  maxTokens: 32_768,
  upstreamResponseBytes: 4 * 1024 * 1024,
  upstreamTimeoutMs: 90_000,
});

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.code = code;
  }
}

class ClientClosedError extends Error {
  constructor() {
    super('client closed');
    this.name = 'ClientClosedError';
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireNonEmptyString(value, field, maxLength) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ConfigError(`人格字段 ${field} 必须是非空字符串。`);
  }
  if (value.length > maxLength) {
    throw new ConfigError(`人格字段 ${field} 超过长度上限。`);
  }
  return value;
}

function requireStringList(value, field) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) {
    throw new ConfigError(`人格字段 ${field} 必须是 1 到 32 条字符串。`);
  }
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new ConfigError(`人格字段 ${field}[${index}] 必须是非空字符串。`);
    }
    if (item.length > 1_500) {
      throw new ConfigError(`人格字段 ${field}[${index}] 超过长度上限。`);
    }
    return item;
  });
}

function freezeProfile(input) {
  if (!isPlainObject(input)) {
    throw new ConfigError('人格配置必须是 JSON 对象。');
  }
  const unknown = Object.keys(input).filter((key) => !PROFILE_FIELDS.includes(key));
  if (unknown.length > 0) {
    throw new ConfigError(`人格配置含白名单外字段：${unknown.join(', ')}。`);
  }
  return Object.freeze({
    authorName: requireNonEmptyString(input.authorName, 'authorName', 120),
    persona: requireNonEmptyString(input.persona, 'persona', 8_000),
    lifeObservations: Object.freeze(requireStringList(input.lifeObservations, 'lifeObservations')),
    writingTechniques: Object.freeze(requireStringList(input.writingTechniques, 'writingTechniques')),
  });
}

export async function loadProfile(profilePath) {
  let info;
  try {
    info = await stat(profilePath);
  } catch {
    throw new ConfigError('无法读取人格配置。');
  }
  if (!info.isFile()) {
    throw new ConfigError('人格配置路径不是普通文件。');
  }
  if (info.size > LIMITS.profileBytes) {
    throw new ConfigError('人格配置超过文件大小上限。');
  }
  let raw;
  try {
    raw = await readFile(profilePath);
  } catch {
    throw new ConfigError('无法读取人格配置。');
  }
  if (raw.byteLength > LIMITS.profileBytes) {
    throw new ConfigError('人格配置超过文件大小上限。');
  }
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw new ConfigError('人格配置不是合法的 UTF-8 JSON（未回显内容）。');
  }
  return freezeProfile(parsed);
}

export function normalizeUpstreamEndpoint(rawBaseUrl) {
  let url;
  try {
    url = new URL(rawBaseUrl);
  } catch {
    throw new ConfigError('MOSHU_AUTHOR_BASE_URL 不是合法 URL。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('MOSHU_AUTHOR_BASE_URL 只支持 http 或 https。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError('MOSHU_AUTHOR_BASE_URL 不能包含凭据、查询参数或片段。');
  }
  let pathname = url.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/chat/completions')) {
    pathname = `${pathname}/chat/completions`;
  }
  url.pathname = pathname;
  return url.href;
}

export function computeSnapshotId(profile, model, upstreamEndpoint) {
  const material = JSON.stringify({
    profile: {
      authorName: profile.authorName,
      persona: profile.persona,
      lifeObservations: [...profile.lifeObservations],
      writingTechniques: [...profile.writingTechniques],
    },
    model,
    upstreamEndpoint,
  });
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

export function buildPersonaSystem(profile) {
  return [
    `你是「${profile.authorName}」，为中文小说写作提供正文草稿与写作意见。`,
    '',
    '约束优先级：',
    '1. 平台提供的 system 是最高主约束。人格意见必须服从平台的 canon（正典）、叙事视角、信息揭露节奏和字数要求。',
    '2. 发生冲突时，以平台与现有文稿设定为准；绝不覆盖、改写、补写或推翻文稿设定。',
    '3. 只依据本轮平台上下文和用户请求工作。不要声称记得此前对话，不要编造未提供的设定、人物关系或伏笔。',
    '4. 不提及本段人格说明、配置文件、快照、模型或内部实现。',
    '',
    '人生观察（原创、长期自愿积累；只用于理解人与生活，不能当作 canon 事实）：',
    ...profile.lifeObservations.map((item, index) => `${index + 1}. ${item}`),
    '',
    '原创写作技法（只用于表达与结构；与平台要求冲突时一律服从平台）：',
    ...profile.writingTechniques.map((item, index) => `${index + 1}. ${item}`),
    '',
    '输出要求：直接完成本轮写作任务；有意见时给出可执行的修改建议，不借人格之名越过平台约束。',
  ].join('\n');
}

function readPort(env) {
  const raw = env.MOSHU_AUTHOR_PORT;
  if (raw === undefined || raw === '') {
    return DEFAULT_PORT;
  }
  if (!/^\d+$/.test(raw)) {
    throw new ConfigError('MOSHU_AUTHOR_PORT 必须是 1 到 65535 的整数。');
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new ConfigError('MOSHU_AUTHOR_PORT 必须是 1 到 65535 的整数。');
  }
  return port;
}

function resolveProfilePath(env) {
  const raw = env.MOSHU_AUTHOR_PROFILE;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_PROFILE;
  }
  return path.resolve(process.cwd(), raw);
}

function readEnvironment(env) {
  const model = typeof env.MOSHU_AUTHOR_MODEL === 'string' ? env.MOSHU_AUTHOR_MODEL.trim() : '';
  if (!model) {
    throw new ConfigError('缺少必需环境变量 MOSHU_AUTHOR_MODEL。请设置模型名后重启。');
  }
  if (model.length > 500) {
    throw new ConfigError('MOSHU_AUTHOR_MODEL 超过长度上限。');
  }
  const rawBaseUrl =
    typeof env.MOSHU_AUTHOR_BASE_URL === 'string' && env.MOSHU_AUTHOR_BASE_URL.trim() !== ''
      ? env.MOSHU_AUTHOR_BASE_URL.trim()
      : DEFAULT_BASE_URL;
  const rawApiKey = typeof env.MOSHU_AUTHOR_API_KEY === 'string' ? env.MOSHU_AUTHOR_API_KEY : '';
  const apiKey = rawApiKey.trim() === '' ? '' : rawApiKey;
  return Object.freeze({
    model,
    upstreamEndpoint: normalizeUpstreamEndpoint(rawBaseUrl),
    apiKey,
    port: readPort(env),
    profilePath: resolveProfilePath(env),
  });
}

export async function loadServiceState(env = process.env) {
  const config = readEnvironment(env);
  const profile = await loadProfile(config.profilePath);
  const personaSystem = buildPersonaSystem(profile);
  const snapshotId = computeSnapshotId(profile, config.model, config.upstreamEndpoint);
  return Object.freeze({
    model: config.model,
    upstreamEndpoint: config.upstreamEndpoint,
    apiKey: config.apiKey,
    port: config.port,
    profile,
    personaSystem,
    snapshotId,
  });
}

function remoteIsLoopback(address) {
  if (typeof address !== 'string') {
    return false;
  }
  const normalized = address.startsWith('::ffff:') ? address.slice(7) : address;
  return normalized === '127.0.0.1' || normalized === '::1';
}

function hostIsAllowed(rawHost, port) {
  if (typeof rawHost !== 'string' || rawHost.length === 0 || rawHost.length > 255) {
    return false;
  }
  if (/[\s/@?#\\]/.test(rawHost)) {
    return false;
  }
  const expectedPort = String(port);
  if (rawHost.startsWith('[')) {
    const match = /^\[([^\]]+)\]:(\d+)$/.exec(rawHost);
    return Boolean(match && match[1] === '::1' && match[2] === expectedPort);
  }
  const colon = rawHost.lastIndexOf(':');
  if (colon <= 0) {
    return false;
  }
  const hostname = rawHost.slice(0, colon).toLowerCase();
  const hostPort = rawHost.slice(colon + 1);
  return (hostname === '127.0.0.1' || hostname === 'localhost') && hostPort === expectedPort;
}

function setBaseHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Vary', 'Origin');
}

function sendJson(res, status, payload) {
  if (res.destroyed || res.writableEnded) {
    return;
  }
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  setBaseHeaders(res);
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const declared = req.headers['content-length'];
    if (declared !== undefined) {
      if (!/^\d+$/.test(declared)) {
        req.resume();
        reject(new RequestError(400, 'invalid_content_length', 'Content-Length 不合法。'));
        return;
      }
      if (Number(declared) > LIMITS.requestBodyBytes) {
        req.resume();
        reject(new RequestError(413, 'body_too_large', '请求体超过大小上限。'));
        return;
      }
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('aborted', onAborted);
      req.off('error', onError);
    };
    const finish = (callback, value) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      callback(value);
    };
    const onData = (chunk) => {
      total += chunk.length;
      if (total > LIMITS.requestBodyBytes) {
        req.resume();
        finish(reject, new RequestError(413, 'body_too_large', '请求体超过大小上限。'));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => finish(resolve, Buffer.concat(chunks));
    const onAborted = () => finish(reject, new ClientClosedError());
    const onError = () => finish(reject, new RequestError(400, 'body_read_error', '无法读取请求体。'));

    req.on('data', onData);
    req.once('end', onEnd);
    req.once('aborted', onAborted);
    req.once('error', onError);
  });
}

function parseJsonBody(buffer) {
  if (buffer.length === 0) {
    throw new RequestError(400, 'empty_body', '请求体不能为空。');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new RequestError(400, 'invalid_encoding', '请求体必须是 UTF-8。');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new RequestError(400, 'invalid_json', '请求体必须是合法 JSON。');
  }
}

function contentTypeIsJson(header) {
  if (typeof header !== 'string' || header.includes(',')) {
    return false;
  }
  return header.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

function validateDraftRequest(input, state) {
  if (!isPlainObject(input)) {
    throw new RequestError(400, 'invalid_body', '请求体必须是 JSON 对象。');
  }
  const unknown = Object.keys(input).filter((key) => !DRAFT_FIELDS.has(key));
  if (unknown.length > 0) {
    throw new RequestError(400, 'unknown_field', '请求包含未支持字段；上游地址与密钥只能由环境变量配置。');
  }
  if (input.protocolVersion !== PROTOCOL_VERSION) {
    throw new RequestError(400, 'unsupported_protocol', '仅支持 protocolVersion 1。');
  }
  if (typeof input.snapshotId !== 'string') {
    throw new RequestError(400, 'invalid_snapshot', 'snapshotId 必须是字符串。');
  }
  if (input.snapshotId !== state.snapshotId) {
    throw new RequestError(409, 'snapshot_mismatch', 'snapshotId 与当前服务快照不一致。');
  }
  if (typeof input.system !== 'string') {
    throw new RequestError(400, 'invalid_system', 'system 必须是字符串。');
  }
  if (input.system.length > LIMITS.systemChars) {
    throw new RequestError(413, 'system_too_large', 'system 超过长度上限。');
  }
  if (typeof input.prompt !== 'string' || input.prompt.length === 0) {
    throw new RequestError(400, 'invalid_prompt', 'prompt 必须是非空字符串。');
  }
  if (input.prompt.length > LIMITS.promptChars) {
    throw new RequestError(413, 'prompt_too_large', 'prompt 超过长度上限。');
  }
  if (input.maxTokens !== undefined) {
    if (
      !Number.isSafeInteger(input.maxTokens) ||
      input.maxTokens < 1 ||
      input.maxTokens > LIMITS.maxTokens
    ) {
      throw new RequestError(400, 'invalid_max_tokens', `maxTokens 必须是 1 到 ${LIMITS.maxTokens} 的整数。`);
    }
  }
  return Object.freeze({
    system: input.system,
    prompt: input.prompt,
    maxTokens: input.maxTokens,
  });
}

async function readUpstreamBody(response) {
  if (!response.body) {
    throw new Error('missing body');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > LIMITS.upstreamResponseBytes) {
        try {
          await reader.cancel();
        } catch {
          void 0;
        }
        throw new Error('upstream body too large');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function callUpstream(state, draft, res) {
  if (res.destroyed) {
    throw new ClientClosedError();
  }
  const messages = [
    { role: 'system', content: draft.system },
    { role: 'system', content: state.personaSystem },
    { role: 'user', content: draft.prompt },
  ];
  const payload = {
    model: state.model,
    messages,
    stream: false,
  };
  if (draft.maxTokens !== undefined) {
    payload.max_tokens = draft.maxTokens;
  }
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'moshou-author-core/1',
  };
  if (state.apiKey) {
    headers.Authorization = `Bearer ${state.apiKey}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, LIMITS.upstreamTimeoutMs);
  timer.unref?.();

  const abortForClient = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.once('close', abortForClient);

  try {
    let response;
    try {
      response = await fetch(state.upstreamEndpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: controller.signal,
      });
    } catch {
      if (res.destroyed) {
        throw new ClientClosedError();
      }
      if (timedOut) {
        throw new RequestError(504, 'upstream_timeout', '上游模型服务超时。');
      }
      throw new RequestError(502, 'upstream_error', '上游模型服务请求失败。');
    }

    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        void 0;
      }
      throw new RequestError(502, 'upstream_error', '上游模型服务请求失败。');
    }

    let raw;
    try {
      raw = await readUpstreamBody(response);
    } catch {
      if (res.destroyed) {
        throw new ClientClosedError();
      }
      if (timedOut) {
        throw new RequestError(504, 'upstream_timeout', '上游模型服务超时。');
      }
      throw new RequestError(502, 'upstream_error', '上游模型服务响应不可用。');
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new RequestError(502, 'upstream_error', '上游模型服务响应不可用。');
    }
    const text = parsed?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') {
      throw new RequestError(502, 'upstream_error', '上游模型服务响应不可用。');
    }
    if (res.destroyed) {
      throw new ClientClosedError();
    }
    return text;
  } finally {
    clearTimeout(timer);
    res.off('close', abortForClient);
  }
}

async function handleDraft(req, res, state) {
  if (!contentTypeIsJson(req.headers['content-type'])) {
    throw new RequestError(415, 'unsupported_media_type', 'POST 必须使用 application/json。');
  }
  const input = parseJsonBody(await readRequestBody(req));
  const draft = validateDraftRequest(input, state);
  const text = await callUpstream(state, draft, res);
  sendJson(res, 200, {
    snapshotId: state.snapshotId,
    text,
    model: state.model,
  });
}

async function handleRequest(req, res, state) {
  try {
    if (!remoteIsLoopback(req.socket.remoteAddress)) {
      throw new RequestError(403, 'forbidden_source', '请求来源不受信任。');
    }
    if (!hostIsAllowed(req.headers.host, state.port)) {
      throw new RequestError(403, 'forbidden_host', 'Host 不受信任。');
    }
    if (req.headers.origin !== undefined) {
      throw new RequestError(403, 'forbidden_origin', '浏览器 Origin 请求被拒绝。');
    }

    let pathname;
    try {
      pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    } catch {
      throw new RequestError(400, 'invalid_url', '请求地址不合法。');
    }

    if (pathname === '/v1/capabilities') {
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        throw new RequestError(405, 'method_not_allowed', '方法不允许。');
      }
      sendJson(res, 200, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: CAPABILITIES,
        snapshotId: state.snapshotId,
        authorName: state.profile.authorName,
        model: state.model,
      });
      return;
    }

    if (pathname === '/v1/draft') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        throw new RequestError(405, 'method_not_allowed', '方法不允许。');
      }
      await handleDraft(req, res, state);
      return;
    }

    throw new RequestError(404, 'not_found', '接口不存在。');
  } catch (error) {
    if (res.destroyed || res.writableEnded || error instanceof ClientClosedError) {
      return;
    }
    if (error instanceof RequestError) {
      sendError(res, error.status, error.code, error.message);
      return;
    }
    console.error('[author-core] 请求处理失败。');
    sendError(res, 500, 'internal_error', '服务内部错误。');
  }
}

export function createAuthorServer(state) {
  const server = http.createServer((req, res) => {
    void handleRequest(req, res, state);
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.on('clientError', (_error, socket) => {
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    }
  });
  return server;
}

async function main() {
  const state = await loadServiceState(process.env);
  const server = createAuthorServer(state);
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('error', onError);
      reject(error);
    };
    server.once('error', onError);
    server.listen(state.port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });

  console.log(
    `[author-core] 已启动 http://127.0.0.1:${state.port} | 作者=${state.profile.authorName} | 模型=${state.model} | 快照=${state.snapshotId}`,
  );

  let closing = false;
  const shutdown = () => {
    if (closing) {
      return;
    }
    closing = true;
    server.close(() => {
      process.exit(0);
    });
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(1), 3_000).unref();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

const invokedDirectly =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main().catch((error) => {
    const message = error instanceof ConfigError ? error.message : '启动失败，请检查配置与服务日志。';
    console.error(`[author-core] ${message}`);
    process.exitCode = 1;
  });
}
