import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { readFile, stat, writeFile } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';

export const RECEIPT_FORMAT = 'moshu-reading-receipt';
export const RECEIPT_VERSION = 1;

export const LIMITS = Object.freeze({
  responseBytes: 2 * 1024 * 1024,
  localFileBytes: 8 * 1024 * 1024,
  receiptBytes: 2 * 1024 * 1024,
  profileBytes: 256 * 1024,
  requestTimeoutMs: 15_000,
  redirects: 5,
  addressAttempts: 16,
  evidenceChars: 600,
});

const PROFILE_FIELDS = Object.freeze([
  'authorName',
  'persona',
  'lifeObservations',
  'writingTechniques',
]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SAFETY_CODES = new Set([
  'unsafe_url',
  'unsafe_dns',
  'invalid_redirect',
  'too_many_redirects',
]);

export class ReadingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReadingError';
    this.code = code;
  }
}

const BLOCKED_V4 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  BLOCKED_V4.addSubnet(address, prefix, 'ipv4');
}
const BLOCKED_V6 = new net.BlockList();
for (const [address, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001::', 32],
  ['2001:2::', 48],
  ['2001:10::', 28],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) {
  BLOCKED_V6.addSubnet(address, prefix, 'ipv6');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stripBrackets(address) {
  return address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
}

export function isPublicAddress(address, family = net.isIP(address)) {
  const host = stripBrackets(String(address));
  if (family === 4) {
    return net.isIP(host) === 4 && !BLOCKED_V4.check(host, 'ipv4');
  }
  if (family === 6) {
    if (host.includes('%') || host.includes('.')) {
      return false;
    }
    const first = Number.parseInt(host.split(':')[0] || '0', 16);
    if (!Number.isFinite(first) || (first & 0xe000) !== 0x2000) {
      return false;
    }
    return !BLOCKED_V6.check(host, 'ipv6');
  }
  return false;
}

export function validatePublicHttpsUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl).trim());
  } catch {
    throw new ReadingError('unsafe_url', 'URL 不是合法地址。');
  }
  if (url.protocol !== 'https:') {
    throw new ReadingError('unsafe_url', '只接受 HTTPS 公网 URL。');
  }
  if (url.username || url.password) {
    throw new ReadingError('unsafe_url', 'URL 不得包含用户名或密码。');
  }
  if (url.port !== '' && url.port !== '443') {
    throw new ReadingError('unsafe_url', '网络采集只连接 HTTPS 默认端口 443。');
  }
  if (url.href.length > 4096) {
    throw new ReadingError('unsafe_url', 'URL 过长。');
  }
  url.hash = '';
  const host = stripBrackets(url.hostname).toLowerCase();
  const family = net.isIP(host);
  if (family !== 0) {
    if (!isPublicAddress(host, family)) {
      throw new ReadingError('unsafe_url', 'URL 主机不是公网地址。');
    }
    return url;
  }
  const bareHost = host.endsWith('.') ? host.slice(0, -1) : host;
  if (
    bareHost.length === 0 ||
    bareHost.length > 253 ||
    !bareHost.includes('.') ||
    !/^[a-z0-9.-]+$/.test(bareHost) ||
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.lan')
  ) {
    throw new ReadingError('unsafe_url', 'URL 主机必须是可解析的公网域名。');
  }
  return url;
}

function withTimeout(promise, timeoutMs, error) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(error), Math.max(1, timeoutMs));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function defaultLookup(hostname) {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

function normalizeAddressRecords(value) {
  const records = Array.isArray(value) ? value : [value];
  return records.map((record) => {
    if (typeof record === 'string') {
      return { address: record, family: net.isIP(record) };
    }
    if (!isObject(record) || typeof record.address !== 'string') {
      return { address: '', family: 0 };
    }
    const address = stripBrackets(record.address);
    return { address, family: Number(record.family) || net.isIP(address) };
  });
}

async function resolvePublicAddresses(hostname, lookup, timeoutMs) {
  const host = stripBrackets(hostname);
  const literalFamily = net.isIP(host);
  if (literalFamily !== 0) {
    if (!isPublicAddress(host, literalFamily)) {
      throw new ReadingError('unsafe_url', '目标解析结果不是公网地址。');
    }
    return [{ address: host, family: literalFamily }];
  }

  let records;
  try {
    records = normalizeAddressRecords(
      await withTimeout(
        Promise.resolve().then(() => lookup(host)),
        timeoutMs,
        new ReadingError('dns_timeout', '公网域名解析超时。'),
      ),
    );
  } catch (error) {
    if (error instanceof ReadingError) {
      throw error;
    }
    throw new ReadingError('dns_failed', '无法解析公网域名。');
  }

  if (records.length === 0) {
    throw new ReadingError('dns_failed', '公网域名没有返回可用的地址记录。');
  }
  for (const record of records) {
    if (!isPublicAddress(record.address, record.family)) {
      throw new ReadingError('unsafe_dns', '域名解析包含非公网地址，已拒绝连接。');
    }
  }
  const unique = new Map(records.map((record) => [`${record.family}:${record.address}`, record]));
  return [...unique.values()].slice(0, LIMITS.addressAttempts);
}

function headerValue(headers, name) {
  const raw = headers?.[name] ?? headers?.[name.toLowerCase()] ?? headers?.[name.toUpperCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : '';
}

async function httpsTransport(request) {
  const url = request.url;
  const hostname = stripBrackets(url.hostname);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (!settled) {
        settled = true;
        callback(value);
      }
    };
    const req = https.request(
      {
        protocol: 'https:',
        hostname,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: request.headers,
        agent: false,
        signal: request.signal,
        autoSelectFamily: false,
        servername: net.isIP(hostname) === 0 ? hostname : undefined,
        lookup: (_host, options, callback) => {
          if (options?.all) {
            callback(null, [{ address: request.address, family: request.family }]);
          } else {
            callback(null, request.address, request.family);
          }
        },
      },
      (res) => {
        const declared = Number(headerValue(res.headers, 'content-length'));
        if (Number.isSafeInteger(declared) && declared > request.maxBytes) {
          res.destroy();
          finish(reject, new ReadingError('response_too_large', '响应超过大小上限。'));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > request.maxBytes) {
            res.destroy();
            finish(reject, new ReadingError('response_too_large', '响应超过大小上限。'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish(resolve, {
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on('aborted', () => {
          finish(reject, new ReadingError('network_failed', 'HTTPS 响应被中止。'));
        });
        res.on('error', () => {
          finish(reject, new ReadingError('network_failed', 'HTTPS 响应读取失败。'));
        });
      },
    );
    req.setTimeout(request.timeoutMs, () => {
      req.destroy(new ReadingError('request_timeout', 'HTTPS 请求超时。'));
    });
    req.on('error', (error) => {
      finish(
        reject,
        error instanceof ReadingError
          ? error
          : new ReadingError('network_failed', 'HTTPS 请求失败。'),
      );
    });
    req.end();
  });
}

async function fetchPublic(rawUrl, deps) {
  const transport = deps.transport ?? httpsTransport;
  const lookup = deps.lookup ?? defaultLookup;
  if (typeof transport !== 'function' || typeof lookup !== 'function') {
    throw new ReadingError('invalid_injection', 'transport 与 lookup 必须是函数。');
  }

  const timeoutMs = deps.timeoutMs ?? LIMITS.requestTimeoutMs;
  const deadline = Date.now() + timeoutMs;
  let current = validatePublicHttpsUrl(rawUrl);
  const redirects = [];

  for (let hop = 0; hop <= LIMITS.redirects; hop += 1) {
    deps.signal?.throwIfAborted();
    if (deps.allowUrl && !deps.allowUrl(current)) {
      throw new ReadingError('source_not_allowed', '该来源在作者的联网设置中未启用。');
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new ReadingError('request_timeout', 'HTTPS 采集超过总时限。');
    }
    const addresses = await resolvePublicAddresses(current.hostname, lookup, remaining);
    deps.signal?.throwIfAborted();
    let response;
    let lastError;

    for (const address of addresses) {
      deps.signal?.throwIfAborted();
      const requestRemaining = deadline - Date.now();
      if (requestRemaining <= 0) {
        break;
      }
      try {
        response = await withTimeout(
          Promise.resolve().then(() =>
            transport({
              url: new URL(current.href),
              address: address.address,
              family: address.family,
              headers: {
                accept: 'text/html,application/json;q=0.9,*/*;q=0.1',
                'accept-encoding': 'identity',
                connection: 'close',
                'user-agent': 'MoShuReader/1.0 (local source receipt)',
              },
              timeoutMs: requestRemaining,
              maxBytes: LIMITS.responseBytes,
              signal: deps.signal,
            }),
          ),
          requestRemaining,
          new ReadingError('request_timeout', 'HTTPS 采集超时。'),
        );
        break;
      } catch (error) {
        deps.signal?.throwIfAborted();
        lastError = error;
        if (error?.code === 'response_too_large') {
          throw error;
        }
      }
    }
    if (!response) {
      throw lastError instanceof ReadingError
        ? lastError
        : new ReadingError('network_failed', 'HTTPS 请求失败。');
    }
    if (!isObject(response) || !Number.isInteger(Number(response.statusCode))) {
      throw new ReadingError('network_failed', 'HTTPS 响应格式无效。');
    }

    let body;
    if (Buffer.isBuffer(response.body) || response.body instanceof Uint8Array) {
      body = Buffer.from(response.body);
    } else if (typeof response.body === 'string') {
      body = Buffer.from(response.body, 'utf8');
    } else {
      throw new ReadingError('network_failed', 'HTTPS 响应正文格式无效。');
    }
    if (body.length > LIMITS.responseBytes) {
      throw new ReadingError('response_too_large', '响应超过大小上限。');
    }

    const statusCode = Number(response.statusCode);
    if (REDIRECT_STATUSES.has(statusCode)) {
      const location = headerValue(response.headers, 'location');
      if (!location) {
        throw new ReadingError('invalid_redirect', '重定向响应缺少 Location。');
      }
      if (hop === LIMITS.redirects) {
        throw new ReadingError('too_many_redirects', '重定向次数超过上限。');
      }
      let next;
      try {
        next = new URL(location, current.href);
      } catch {
        throw new ReadingError('invalid_redirect', '重定向目标不是合法 URL。');
      }
      const from = current.href;
      current = validatePublicHttpsUrl(next.href);
      redirects.push({ from, to: current.href });
      continue;
    }

    return {
      statusCode,
      headers: response.headers ?? {},
      body,
      finalUrl: current.href,
      redirects,
    };
  }
  throw new ReadingError('too_many_redirects', '重定向次数超过上限。');
}

function nowIso(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value === undefined ? new Date() : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ReadingError('invalid_clock', '无法生成获取时间。');
  }
  return date.toISOString();
}

function clip(value, max = LIMITS.evidenceChars) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function decodeEntities(text) {
  const named = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"' };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      try {
        return Number.isInteger(code) ? String.fromCodePoint(code) : whole;
      } catch {
        return whole;
      }
    }
    return named[entity.toLowerCase()] ?? whole;
  });
}

function readableText(value) {
  return decodeEntities(String(value ?? '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractHtml(html) {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  const title = titleMatch ? readableText(titleMatch[1]) : '';
  const visible = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed|noembed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, ' ');
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(visible);
  const body = (bodyMatch ? bodyMatch[1] : visible)
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/main|\/header|\/footer|\/blockquote|\/pre)\b[^>]*>/gi, '\n');
  return { title, text: readableText(body), body };
}

function extractPublicLinks(body, baseUrl, allowUrl) {
  const links = new Set();
  for (const anchor of body.matchAll(/<a\s+(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const target = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(anchor[0]);
    const value = decodeEntities(target?.[1] ?? target?.[2] ?? target?.[3] ?? '').trim();
    if (!value || value.startsWith('#') || value.length > 600) continue;
    try {
      const url = validatePublicHttpsUrl(new URL(value, baseUrl).href);
      const path = decodeURIComponent(url.pathname);
      if (/\b(?:private|token|auth|login|signature|session|secret|signed|account|profile)\b/i.test(path) ||
        /[\p{Cc}\p{Cf}]/u.test(path) || allowUrl?.(url) === false) continue;
      const identifiers = [...url.searchParams].filter(([key, item]) =>
        ['id', 'article', 'doc', 'page', 'p'].includes(key) && /^[a-zA-Z0-9_-]{1,64}$/.test(item));
      url.search = '';
      for (const [key, item] of identifiers) url.searchParams.append(key, item);
      links.add(url.href);
      if (links.size >= 12) break;
    } catch { /* Ineligible link. */ }
  }
  return [...links];
}

function decodeWebBuffer(buffer, headers) {
  const contentType = headerValue(headers, 'content-type');
  if (contentType && !/^(text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
    throw new ReadingError('web_unreadable', '目标不是可读取的 HTML 网页。');
  }
  const head = buffer.subarray(0, 4096).toString('latin1');
  const declared = /charset\s*=\s*["']?([^;"'\s/>]+)/i.exec(contentType)?.[1];
  const meta = /<meta\b[^>]*charset\s*=\s*["']?([^"'\s/>;]+)/i.exec(head)?.[1];
  let charset = String(declared || meta || 'utf-8').toLowerCase();
  if (charset === 'gbk' || charset === 'gb2312') {
    charset = 'gb18030';
  }
  if (!/^[a-z0-9._-]{1,40}$/.test(charset)) {
    throw new ReadingError('web_unreadable', '网页声明了无效字符集。');
  }
  try {
    return new TextDecoder(charset, { fatal: true }).decode(buffer);
  } catch {
    throw new ReadingError('web_unreadable', `网页无法按 ${charset} 解码为文本。`);
  }
}

function makeSource({ id, kind, source, originalUrl = null, localFileName = null, now }) {
  return {
    id,
    kind,
    status: 'failed',
    source,
    originalUrl,
    requestedFinalUrl: null,
    localFileName,
    localBytes: null,
    retrievedAt: nowIso(now),
    coverage: { read: [], unread: [] },
    evidence: [],
    gaps: [],
    error: null,
  };
}

function failSource(source, error, gap) {
  const safe = error instanceof ReadingError
    ? { code: error.code, message: error.message }
    : { code: 'unexpected', message: '采集失败（未回显外部内容）。' };
  source.status = 'failed';
  source.error = safe;
  if (gap) {
    source.gaps.push(gap);
  }
  return source;
}

function finishSource(source) {
  if (source.error) {
    source.status = 'failed';
  } else if (source.evidence.length === 0) {
    source.status = 'failed';
    source.error = { code: 'unreadable', message: '没有取得可读的短证据。' };
  } else {
    source.status = source.gaps.length > 0 ? 'partial' : 'ok';
  }
  return source;
}

function parseBilibiliUrl(url) {
  if (url.hostname.toLowerCase() !== 'www.bilibili.com') {
    return null;
  }
  if (!url.pathname.startsWith('/video/')) {
    return null;
  }
  const match = /^\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/.exec(url.pathname);
  if (!match) {
    throw new ReadingError('bilibili_unreadable', 'B站视频 URL 中没有可识别的 BV 号。');
  }
  const rawPage = url.searchParams.get('p');
  const pageNumber = rawPage && /^\d+$/.test(rawPage) ? Number(rawPage) : 1;
  return {
    bvid: match[1],
    pageNumber: Number.isSafeInteger(pageNumber) && pageNumber > 0 ? pageNumber : 1,
    invalidPage: Boolean(rawPage) && (!/^\d+$/.test(rawPage) || pageNumber < 1),
  };
}

function parseJsonBuffer(buffer, label) {
  try {
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, ''),
    );
  } catch {
    throw new ReadingError('invalid_json', `${label}不是可读的 UTF-8 JSON。`);
  }
}

async function collectBilibili(url, id, deps) {
  const parsed = parseBilibiliUrl(validatePublicHttpsUrl(url));
  const source = makeSource({
    id,
    kind: 'bilibili',
    source: url,
    originalUrl: url,
    now: deps.now,
  });
  source.bvid = parsed.bvid;
  source.pageNumber = parsed.pageNumber;
  source.partName = null;
  source.coverage.unread.push(
    '音视频内容（未播放、未观看）',
    'B站字幕与弹幕（未请求、未获取）',
    '评论、登录后内容及其他页面区域（未读取）',
  );
  if (parsed.invalidPage) {
    source.gaps.push('URL 的 p 参数无效，分P按 1 处理。');
  }

  try {
    const apiUrl = new URL('https://api.bilibili.com/x/web-interface/view');
    apiUrl.searchParams.set('bvid', parsed.bvid);
    const response = await fetchPublic(apiUrl.href, deps);
    source.requestedFinalUrl = response.finalUrl;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new ReadingError(
        'bilibili_http',
        `B站公开接口返回 HTTP ${response.statusCode}（可能触发访问限制）。`,
      );
    }
    const payload = parseJsonBuffer(response.body, 'B站公开接口响应');
    if (!isObject(payload) || payload.code !== 0 || !isObject(payload.data)) {
      const code = isObject(payload) ? payload.code : 'unknown';
      const message = isObject(payload) ? clip(payload.message, 120) : '';
      throw new ReadingError(
        'bilibili_api',
        `B站公开接口返回错误（code ${code}）${message ? `：${message}` : '。'}`,
      );
    }
    const title = readableText(payload.data.title);
    if (title) {
      source.evidence.push({ locator: 'title', text: clip(title) });
      source.coverage.read.push('公开标题');
    } else {
      source.gaps.push('公开标题为空或未返回。');
    }

    const pages = Array.isArray(payload.data.pages) ? payload.data.pages : [];
    const page = pages[parsed.pageNumber - 1];
    if (isObject(page)) {
      const partName = readableText(page.part);
      if (partName) {
        source.partName = clip(partName, 200);
        source.evidence.push({ locator: 'part', text: source.partName });
        source.coverage.read.push('分P名称');
      }
    } else if (parsed.pageNumber > 1) {
      source.gaps.push('没有取得所请求分P的名称。');
    }

    const description = readableText(payload.data.desc);
    if (description && !/^[-—–]+$/.test(description)) {
      source.evidence.push({ locator: 'description', text: clip(description) });
      source.coverage.read.push('公开简介');
    } else {
      source.gaps.push('公开简介为空、仅含占位符或未返回。');
    }
    if (source.evidence.length === 0) {
      throw new ReadingError(
        'bilibili_unreadable',
        'B站公开接口没有返回可读的标题、分P名或简介。',
      );
    }
  } catch (error) {
    if (error instanceof ReadingError && SAFETY_CODES.has(error.code)) {
      throw error;
    }
    failSource(source, error, 'B站公开标题与简介未取得。');
  }
  return finishSource(source);
}

async function collectWeb(url, id, deps) {
  const source = makeSource({ id, kind: 'web', source: url, originalUrl: url, now: deps.now });
  source.coverage.unread.push(
    '脚本、动态渲染内容与音视频（未执行、未播放）',
    '登录后内容、Cookies 与个性化数据（未使用）',
  );
  try {
    const response = await fetchPublic(url, deps);
    source.requestedFinalUrl = response.finalUrl;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new ReadingError('web_http', `网页返回 HTTP ${response.statusCode}。`);
    }
    const html = decodeWebBuffer(response.body, response.headers);
    const page = extractHtml(html);
    if (deps.includeLinks) source.links = extractPublicLinks(page.body, response.finalUrl, deps.allowUrl);
    if (page.title) {
      source.evidence.push({ locator: 'title', text: clip(page.title) });
      source.coverage.read.push('页面标题');
    } else {
      source.gaps.push('网页没有可读标题。');
    }
    if (page.text) {
      source.evidence.push({ locator: 'body', text: clip(page.text) });
      source.coverage.read.push('HTML 可读正文短摘录');
    } else {
      source.gaps.push('HTML 中没有可读正文短摘录。');
    }
    if (!page.title && !page.text) {
      throw new ReadingError('web_unreadable', '网页没有可读取的标题或正文（不执行脚本）。');
    }
  } catch (error) {
    if (error instanceof ReadingError && SAFETY_CODES.has(error.code)) {
      throw error;
    }
    failSource(source, error, '网页标题或正文未完整取得。');
  }
  return finishSource(source);
}

function decodeLocalBuffer(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
  } catch {
    throw new ReadingError('local_unreadable', '本地文件不是可读的 UTF-8 文本。');
  }
}

function cleanCaption(text) {
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const lines = [];
  for (const block of blocks) {
    const blockLines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    if (blockLines.length === 0) {
      continue;
    }
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/i.test(blockLines[0])) {
      continue;
    }
    const arrow = blockLines.findIndex((line) => line.includes('-->'));
    if (arrow < 0) {
      continue;
    }
    const cue = readableText(blockLines.slice(arrow + 1).join(' '));
    if (cue && cue !== lines.at(-1)) {
      lines.push(cue);
    }
  }
  return lines.join(' ');
}

async function collectLocal(file, options, deps) {
  const name = path.basename(String(file));
  const source = makeSource({
    id: options.id,
    kind: options.kind,
    source: name,
    originalUrl: options.originalUrl ?? null,
    localFileName: name,
    now: deps.now,
  });
  source.coverage.unread.push(
    options.kind === 'local_text'
      ? '该本地文件之外的资料（未读取）'
      : '音视频内容（未读取）；字幕与音画是否同步（未核验）',
  );
  try {
    const extension = path.extname(name).toLowerCase();
    const allowed = options.kind === 'authorized_transcript'
      ? new Set(['.srt', '.vtt'])
      : new Set(['.txt', '.srt', '.vtt']);
    if (!allowed.has(extension)) {
      throw new ReadingError(
        'local_file_type',
        options.kind === 'authorized_transcript'
          ? '授权字幕只接受 .srt 或 .vtt 文件。'
          : '本地素材只接受 .txt、.srt 或 .vtt 文件。',
      );
    }
    let info;
    try {
      info = await stat(file);
    } catch {
      throw new ReadingError('local_read', '无法读取本地素材文件。');
    }
    if (!info.isFile()) {
      throw new ReadingError('local_read', '本地素材路径不是普通文件。');
    }
    if (info.size > LIMITS.localFileBytes) {
      throw new ReadingError('local_too_large', '本地素材超过 8 MiB 上限。');
    }
    let bytes;
    try {
      bytes = await readFile(file);
    } catch {
      throw new ReadingError('local_read', '无法读取本地素材文件。');
    }
    if (bytes.length > LIMITS.localFileBytes) {
      throw new ReadingError('local_too_large', '本地素材超过 8 MiB 上限。');
    }
    source.localBytes = bytes.length;
    const text = decodeLocalBuffer(bytes);
    const content = extension === '.txt' ? readableText(text) : cleanCaption(text);
    if (!content) {
      throw new ReadingError('local_unreadable', '本地素材没有可读取的文本。');
    }
    source.evidence.push({
      locator: extension === '.txt' ? 'text' : 'subtitle',
      text: clip(content),
    });
    source.coverage.read.push(
      extension === '.txt' ? '本地文本内容' : '本地字幕可见文本',
      `UTF-8 文件字节数 ${bytes.length}`,
    );
  } catch (error) {
    failSource(source, error, '本地素材文本未取得。');
  }
  return finishSource(source);
}

function receiptSummary(sources) {
  return {
    sourceCount: sources.length,
    readableSources: sources.filter((source) => source.evidence.length > 0).length,
    failedSources: sources.filter((source) => source.status === 'failed').length,
    unreadCount: sources.reduce((count, source) => count + source.coverage.unread.length, 0),
    gapCount: sources.reduce((count, source) => count + source.gaps.length, 0),
  };
}

async function writeNewJson(file, value) {
  if (typeof file !== 'string' || file.trim() === '') {
    throw new ReadingError('invalid_path', '缺少输出文件路径。');
  }
  const target = path.resolve(file);
  try {
    await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new ReadingError('out_exists', '输出文件已存在；为防覆盖，请换一个新路径。');
    }
    if (error?.code === 'ENOENT') {
      throw new ReadingError('invalid_path', '输出目录不存在。');
    }
    throw new ReadingError('write_failed', '无法写入输出文件。');
  }
  return target;
}

export async function collect(options, deps = {}) {
  if (!isObject(options)) {
    throw new ReadingError('invalid_args', 'collect 需要参数对象。');
  }
  const url = typeof options.url === 'string' && options.url.trim() !== '' ? options.url.trim() : '';
  const file = typeof options.file === 'string' && options.file.trim() !== '' ? options.file.trim() : '';
  if (Boolean(url) === Boolean(file)) {
    throw new ReadingError('invalid_args', 'collect 必须且只能提供 --url 或 --file。');
  }
  if (url) {
    validatePublicHttpsUrl(url);
  }
  if (options.transcript !== undefined && !url) {
    throw new ReadingError('invalid_args', '--transcript 只能与 B站 --url 一起使用。');
  }

  const sources = [];
  if (url) {
    const parsed = parseBilibiliUrl(validatePublicHttpsUrl(url));
    if (options.transcript !== undefined && !parsed) {
      throw new ReadingError('invalid_args', '--transcript 只能用于公开 B站视频 URL。');
    }
    sources.push(
      parsed
        ? await collectBilibili(url, 'source-1', deps)
        : await collectWeb(url, 'source-1', deps),
    );
    if (options.transcript !== undefined) {
      const transcript = String(options.transcript).trim();
      if (!transcript) {
        throw new ReadingError('invalid_args', '--transcript 需要一个本地字幕文件。');
      }
      sources.push(
        await collectLocal(
          transcript,
          { id: 'source-2', kind: 'authorized_transcript', originalUrl: url },
          deps,
        ),
      );
    }
  } else {
    const extension = path.extname(file).toLowerCase();
    sources.push(
      await collectLocal(
        file,
        { id: 'source-1', kind: extension === '.txt' ? 'local_text' : 'local_subtitle' },
        deps,
      ),
    );
  }

  const receipt = {
    format: RECEIPT_FORMAT,
    version: RECEIPT_VERSION,
    createdAt: nowIso(deps.now),
    sources,
    summary: receiptSummary(sources),
  };
  const output = options.out === undefined ? null : await writeNewJson(options.out, receipt);
  return {
    receipt,
    out: output,
    ok: sources.some((source) => source.evidence.length > 0),
  };
}

async function readJsonLimited(file, maxBytes, label) {
  let info;
  try {
    info = await stat(file);
  } catch {
    throw new ReadingError('file_read', `无法读取${label}。`);
  }
  if (!info.isFile()) {
    throw new ReadingError('file_read', `${label}路径不是普通文件。`);
  }
  if (info.size > maxBytes) {
    throw new ReadingError('file_too_large', `${label}超过大小上限。`);
  }
  let bytes;
  try {
    bytes = await readFile(file);
  } catch {
    throw new ReadingError('file_read', `无法读取${label}。`);
  }
  if (bytes.length > maxBytes) {
    throw new ReadingError('file_too_large', `${label}超过大小上限。`);
  }
  let value;
  try {
    value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''),
    );
  } catch {
    throw new ReadingError('file_json', `${label}不是合法的 UTF-8 JSON（未回显内容）。`);
  }
  return { value, bytes };
}

function validateProfile(profile) {
  if (!isObject(profile)) {
    throw new ReadingError('profile_invalid', '人格配置必须是 JSON 对象。');
  }
  const unknown = Object.keys(profile).filter((key) => !PROFILE_FIELDS.includes(key));
  if (unknown.length > 0) {
    throw new ReadingError('profile_invalid', `人格配置含白名单外字段：${unknown.join(', ')}。`);
  }
  if (
    typeof profile.authorName !== 'string' ||
    profile.authorName.trim() === '' ||
    profile.authorName.length > 120
  ) {
    throw new ReadingError('profile_invalid', 'authorName 必须是非空字符串且不超过 120 字符。');
  }
  if (
    typeof profile.persona !== 'string' ||
    profile.persona.trim() === '' ||
    profile.persona.length > 8_000
  ) {
    throw new ReadingError('profile_invalid', 'persona 必须是非空字符串且不超过 8000 字符。');
  }
  for (const field of ['lifeObservations', 'writingTechniques']) {
    const list = profile[field];
    if (!Array.isArray(list) || list.length === 0 || list.length > 32) {
      throw new ReadingError('profile_invalid', `${field} 必须是 1 到 32 条字符串。`);
    }
    for (const item of list) {
      if (typeof item !== 'string' || item.trim() === '' || item.length > 1_500) {
        throw new ReadingError('profile_invalid', `${field} 含无效或过长的条目。`);
      }
    }
  }
  return profile;
}

function validateReceipt(receipt) {
  if (
    !isObject(receipt) ||
    receipt.format !== RECEIPT_FORMAT ||
    receipt.version !== RECEIPT_VERSION ||
    !Array.isArray(receipt.sources) ||
    receipt.sources.length === 0
  ) {
    throw new ReadingError('receipt_invalid', '收据不是本工具生成的可追溯格式。');
  }
  for (const source of receipt.sources) {
    if (!isObject(source) || typeof source.kind !== 'string') {
      throw new ReadingError('receipt_invalid', '收据来源记录不完整。');
    }
  }
}

export async function promote(options) {
  if (!isObject(options)) {
    throw new ReadingError('invalid_args', 'promote 需要参数对象。');
  }
  const receiptFile = String(options.receipt ?? '').trim();
  const profileFile = String(options.profile ?? '').trim();
  const outFile = String(options.out ?? '').trim();
  const note = typeof options.note === 'string' ? options.note.trim() : '';
  const kind = options.kind;
  if (!receiptFile || !profileFile || !outFile) {
    throw new ReadingError('invalid_args', 'promote 需要 --receipt、--profile 与 --out。');
  }
  if (!note) {
    throw new ReadingError('invalid_args', '--note 必须是非空的原创笔记。');
  }
  if (note.length > 1_500) {
    throw new ReadingError('invalid_args', '--note 超过 1500 字符上限。');
  }
  if (kind !== 'observation' && kind !== 'technique') {
    throw new ReadingError('invalid_args', '--kind 只能是 observation 或 technique。');
  }
  const output = path.resolve(outFile);
  if (output === path.resolve(profileFile) || output === path.resolve(receiptFile)) {
    throw new ReadingError('out_exists', '输出必须是全新路径，不能覆盖输入的人格或收据。');
  }

  const receiptRead = await readJsonLimited(receiptFile, LIMITS.receiptBytes, '收据');
  validateReceipt(receiptRead.value);
  const profileRead = await readJsonLimited(profileFile, LIMITS.profileBytes, '人格配置');
  const profile = validateProfile(profileRead.value);
  const targetField = kind === 'observation' ? 'lifeObservations' : 'writingTechniques';
  if (profile[targetField].length >= 32) {
    throw new ReadingError('profile_full', `${targetField} 已达到 32 条上限。`);
  }

  const next = {
    authorName: profile.authorName,
    persona: profile.persona,
    lifeObservations: [...profile.lifeObservations],
    writingTechniques: [...profile.writingTechniques],
  };
  next[targetField].push(note);
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > LIMITS.profileBytes) {
    throw new ReadingError('profile_too_large', '新人格配置超过 256 KiB 上限。');
  }
  const out = await writeNewJson(outFile, next);

  return {
    profile: next,
    out,
    provenance: {
      receipt: path.resolve(receiptFile),
      receiptSha256: createHash('sha256').update(receiptRead.bytes).digest('hex'),
      sourceIds: receiptRead.value.sources.map((source, index) => (
        String(source.id ?? `source-${index + 1}`)
      )),
      sourceKinds: receiptRead.value.sources.map((source) => source.kind),
      noteSha256: createHash('sha256').update(note, 'utf8').digest('hex'),
      kind,
      field: targetField,
    },
  };
}
