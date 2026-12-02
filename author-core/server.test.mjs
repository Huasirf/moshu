import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LIMITS } from './server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const SERVER_PATH = path.join(HERE, 'server.mjs');
const PROFILE_PATH = path.join(HERE, 'profile.example.json');
const MODEL = 'moshou-test-model';
const API_KEY = 'test-key-never-echo-7f3c91';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function childEnvironment(overrides = {}) {
  const env = {};
  const inherited = [
    'SystemRoot',
    'WINDIR',
    'ComSpec',
    'PATHEXT',
    'PATH',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ];
  for (const key of inherited) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return { ...env, ...overrides };
}

async function reservePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(predicate, timeoutMs = 4_000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await delay(intervalMs);
  }
  throw new Error('等待条件超时。');
}

function normalizeEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  let pathname = url.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/chat/completions')) {
    pathname = `${pathname}/chat/completions`;
  }
  url.pathname = pathname;
  return url.href;
}

function expectedSnapshot(profile, model, baseUrl) {
  const material = JSON.stringify({
    profile: {
      authorName: profile.authorName,
      persona: profile.persona,
      lifeObservations: profile.lifeObservations,
      writingTechniques: profile.writingTechniques,
    },
    model,
    upstreamEndpoint: normalizeEndpoint(baseUrl),
  });
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

async function startAuthor({ baseUrl, model = MODEL, apiKey = '', profile, port } = {}) {
  const listenPort = port ?? (await reservePort());
  const env = childEnvironment({
    MOSHU_AUTHOR_MODEL: model,
    MOSHU_AUTHOR_BASE_URL: baseUrl,
    MOSHU_AUTHOR_PORT: String(listenPort),
  });
  if (apiKey) {
    env.MOSHU_AUTHOR_API_KEY = apiKey;
  }
  if (profile) {
    env.MOSHU_AUTHOR_PROFILE = profile;
  }

  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  const author = {
    child,
    port: listenPort,
    baseUrl: `http://127.0.0.1:${listenPort}`,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    async stop() {
      if (child.exitCode !== null) {
        await exited;
        return;
      }
      child.kill('SIGTERM');
      await Promise.race([exited, delay(4_000)]);
      if (child.exitCode === null) {
        child.kill();
        await Promise.race([exited, delay(1_000)]);
      }
    },
  };

  try {
    await waitFor(async () => {
      if (child.exitCode !== null) {
        throw new Error(`服务提前退出：${stderr.slice(-2_000)}`);
      }
      try {
        const response = await fetch(`${author.baseUrl}/v1/capabilities`);
        return response.ok;
      } catch {
        return false;
      }
    });
  } catch (error) {
    await author.stop();
    throw error;
  }
  return author;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

async function startFakeUpstream(handler = async () => {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const call = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: null,
      rawBody: '',
      aborted: false,
    };
    calls.push(call);
    req.once('aborted', () => {
      call.aborted = true;
    });
    res.once('close', () => {
      if (!res.writableEnded) {
        call.aborted = true;
      }
    });

    void (async () => {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      call.rawBody = Buffer.concat(chunks).toString('utf8');
      try {
        call.body = JSON.parse(call.rawBody);
      } catch {
        call.body = null;
      }
      await handler(req, res, call, calls);
    })().catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'fake upstream failure' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  return {
    server,
    port,
    calls,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections?.();
      await closed;
    },
  };
}

function rawRequest(port, { method = 'GET', requestPath = '/v1/capabilities', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: requestPath,
        headers: {
          Host: `127.0.0.1:${port}`,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.once('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

async function postDraft(author, body) {
  const response = await fetch(`${author.baseUrl}/v1/draft`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}

async function runChildToExit(overrides, timeoutMs = 5_000) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: childEnvironment(overrides),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const result = await exited;
  clearTimeout(timer);
  return { ...result, stdout, stderr };
}

test('能力接口返回协议、作者、模型和可复核的快照', async (t) => {
  const upstream = await startFakeUpstream();
  t.after(() => upstream.close());
  const profile = JSON.parse(await readFile(PROFILE_PATH, 'utf8'));
  const author = await startAuthor({ baseUrl: upstream.baseUrl, apiKey: API_KEY });
  t.after(() => author.stop());

  const response = await fetch(`${author.baseUrl}/v1/capabilities`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const capabilities = await response.json();
  const snapshotId = expectedSnapshot(profile, MODEL, upstream.baseUrl);

  assert.deepEqual(capabilities, {
    protocolVersion: 1,
    capabilities: ['write.prose'],
    snapshotId,
    authorName: profile.authorName,
    model: MODEL,
  });
  assert.match(capabilities.snapshotId, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(capabilities).includes(API_KEY), false);
  assert.equal(upstream.calls.length, 0);
});

test('快照随人格、模型和端点变化，但不随 API 密钥变化', async (t) => {
  const upstream = await startFakeUpstream();
  t.after(() => upstream.close());
  const profile = JSON.parse(await readFile(PROFILE_PATH, 'utf8'));

  const first = await startAuthor({
    baseUrl: upstream.baseUrl,
    apiKey: 'first-test-key',
  });
  const firstCapabilities = await (await fetch(`${first.baseUrl}/v1/capabilities`)).json();
  await first.stop();

  const second = await startAuthor({
    baseUrl: upstream.baseUrl,
    apiKey: 'second-test-key',
  });
  const secondCapabilities = await (await fetch(`${second.baseUrl}/v1/capabilities`)).json();
  await second.stop();

  assert.equal(secondCapabilities.snapshotId, firstCapabilities.snapshotId);
  assert.equal(firstCapabilities.snapshotId, expectedSnapshot(profile, MODEL, upstream.baseUrl));

  const changedModel = `${MODEL}-v2`;
  const modelVariant = await startAuthor({
    baseUrl: upstream.baseUrl,
    model: changedModel,
  });
  const modelCapabilities = await (await fetch(`${modelVariant.baseUrl}/v1/capabilities`)).json();
  await modelVariant.stop();

  assert.notEqual(modelCapabilities.snapshotId, firstCapabilities.snapshotId);
  assert.equal(
    modelCapabilities.snapshotId,
    expectedSnapshot(profile, changedModel, upstream.baseUrl),
  );

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'moshou-author-profile-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const changedProfile = {
    ...profile,
    persona: `${profile.persona}\n测试变体。`,
  };
  const changedProfilePath = path.join(tempDir, 'profile.json');
  await writeFile(changedProfilePath, JSON.stringify(changedProfile), 'utf8');

  const profileVariant = await startAuthor({
    baseUrl: upstream.baseUrl,
    profile: changedProfilePath,
  });
  const profileCapabilities = await (await fetch(`${profileVariant.baseUrl}/v1/capabilities`)).json();
  await profileVariant.stop();

  assert.notEqual(profileCapabilities.snapshotId, firstCapabilities.snapshotId);
  assert.equal(
    profileCapabilities.snapshotId,
    expectedSnapshot(changedProfile, MODEL, upstream.baseUrl),
  );
  assert.equal(upstream.calls.length, 0);
});

test('平台 system 逐字继承，人格约束排在中间，且不会串联历史', async (t) => {
  const upstream = await startFakeUpstream(async (_req, res) => {
    sendJson(res, 200, {
      choices: [{ message: { role: 'assistant', content: '雨停在屋檐下。' } }],
    });
  });
  t.after(() => upstream.close());
  const author = await startAuthor({ baseUrl: upstream.baseUrl, apiKey: API_KEY });
  t.after(() => author.stop());

  const capabilities = await (await fetch(`${author.baseUrl}/v1/capabilities`)).json();
  const platformSystem =
    'CANON: 林舟只知其兄失踪。\n视角: 第三人称限知。\n披露: 不得揭示幕后组织。\n字数: 500 字。';
  const firstPrompt = '写一场夜雨中的会面。';

  const first = await postDraft(author, {
    protocolVersion: 1,
    snapshotId: capabilities.snapshotId,
    prompt: firstPrompt,
    system: platformSystem,
    maxTokens: 777,
  });

  assert.equal(first.status, 200);
  assert.deepEqual(first.json, {
    snapshotId: capabilities.snapshotId,
    text: '雨停在屋檐下。',
    model: MODEL,
  });
  assert.equal(upstream.calls.length, 1);
  const firstCall = upstream.calls[0];
  assert.equal(firstCall.method, 'POST');
  assert.equal(firstCall.url, '/v1/chat/completions');
  assert.equal(firstCall.headers.authorization, `Bearer ${API_KEY}`);
  assert.match(firstCall.headers['content-type'], /^application\/json/);
  assert.equal(firstCall.body.model, MODEL);
  assert.equal(firstCall.body.stream, false);
  assert.equal(firstCall.body.max_tokens, 777);
  assert.equal(firstCall.body.messages.length, 3);
  assert.deepEqual(firstCall.body.messages[0], { role: 'system', content: platformSystem });
  assert.deepEqual(firstCall.body.messages[2], { role: 'user', content: firstPrompt });
  assert.equal(firstCall.body.messages[1].role, 'system');
  for (const phrase of ['墨枢执笔', 'canon', '视角', '信息揭露', '字数', '绝不覆盖', '本轮']) {
    assert.equal(firstCall.body.messages[1].content.includes(phrase), true, phrase);
  }
  assert.equal(firstCall.body.messages[1].content.includes(firstPrompt), false);

  const secondPrompt = '改成清晨，但保留人物关系。';
  const secondSystem = 'CANON: 林舟只知其兄失踪。\n视角: 第三人称限知。\n字数: 300 字。';
  const second = await postDraft(author, {
    protocolVersion: 1,
    snapshotId: capabilities.snapshotId,
    prompt: secondPrompt,
    system: secondSystem,
  });

  assert.equal(second.status, 200);
  assert.equal(upstream.calls.length, 2);
  const secondMessages = upstream.calls[1].body.messages;
  assert.equal(secondMessages.length, 3);
  assert.deepEqual(secondMessages[0], { role: 'system', content: secondSystem });
  assert.deepEqual(secondMessages[2], { role: 'user', content: secondPrompt });
  assert.equal(JSON.stringify(secondMessages).includes(firstPrompt), false);
  assert.equal(JSON.stringify(secondMessages).includes(platformSystem), false);
  assert.equal('max_tokens' in upstream.calls[1].body, false);
});

test('快照不一致、未知字段与非法协议不会触达上游', async (t) => {
  const upstream = await startFakeUpstream();
  t.after(() => upstream.close());
  const author = await startAuthor({ baseUrl: upstream.baseUrl, apiKey: API_KEY });
  t.after(() => author.stop());
  const capabilities = await (await fetch(`${author.baseUrl}/v1/capabilities`)).json();

  const mismatch = await postDraft(author, {
    protocolVersion: 1,
    snapshotId: '0'.repeat(64),
    prompt: '不应发送',
    system: '不应发送',
  });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.json.error.code, 'snapshot_mismatch');
  assert.equal(mismatch.text.includes(API_KEY), false);

  const unknown = await postDraft(author, {
    protocolVersion: 1,
    snapshotId: capabilities.snapshotId,
    prompt: '不应发送',
    system: '不应发送',
    upstreamUrl: 'http://evil.example/v1',
    apiKey: 'platform-key-must-not-be-used',
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error.code, 'unknown_field');
  assert.equal(upstream.calls.length, 0);

  const protocol = await postDraft(author, {
    protocolVersion: 2,
    snapshotId: capabilities.snapshotId,
    prompt: '不应发送',
    system: '不应发送',
  });
  assert.equal(protocol.status, 400);
  assert.equal(protocol.json.error.code, 'unsupported_protocol');
  assert.equal(upstream.calls.length, 0);
});

test('上游错误、无效响应与重定向均被通用化且不跟随跳转', async (t) => {
  const privateMarker = 'upstream-private-body-marker';
  let redirectHits = 0;
  const upstream = await startFakeUpstream(async (_req, res, call) => {
    if (call.url === '/v1/redirect-target') {
      redirectHits += 1;
      sendJson(res, 200, { choices: [{ message: { content: '不应到达' } }] });
      return;
    }
    const prompt = call.body?.messages?.[2]?.content;
    if (prompt === '触发500') {
      sendJson(res, 500, { error: privateMarker, prompt });
      return;
    }
    if (prompt === '触发重定向') {
      res.writeHead(302, { Location: '/v1/redirect-target' });
      res.end();
      return;
    }
    if (prompt === '触发坏JSON') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{not-json');
      return;
    }
    if (prompt === '触发断连') {
      call.socketDestroyed = true;
      res.destroy();
      return;
    }
    sendJson(res, 200, {
      choices: [{ message: { role: 'assistant', content: '正常文本' } }],
    });
  });
  t.after(() => upstream.close());
  const author = await startAuthor({ baseUrl: upstream.baseUrl, apiKey: API_KEY });
  t.after(() => author.stop());
  const capabilities = await (await fetch(`${author.baseUrl}/v1/capabilities`)).json();

  const baseRequest = {
    protocolVersion: 1,
    snapshotId: capabilities.snapshotId,
    system: '平台约束',
  };
  const success = await postDraft(author, { ...baseRequest, prompt: '正常' });
  assert.equal(success.status, 200);
  assert.equal(success.json.text, '正常文本');

  for (const prompt of ['触发500', '触发重定向', '触发坏JSON', '触发断连']) {
    const failed = await postDraft(author, { ...baseRequest, prompt });
    assert.equal(failed.status, 502, prompt);
    assert.equal(failed.json.error.code, 'upstream_error', prompt);
    assert.equal(failed.text.includes(API_KEY), false, prompt);
    assert.equal(failed.text.includes(privateMarker), false, prompt);
    assert.equal(failed.text.includes(prompt), false, prompt);
  }

  assert.equal(redirectHits, 0);
  assert.equal(upstream.calls.length, 5);
  for (const call of upstream.calls) {
    assert.equal(call.url, '/v1/chat/completions');
  }
  const callsByPrompt = new Map(
    upstream.calls.map((call) => [call.body?.messages?.[2]?.content, call]),
  );
  assert.equal(callsByPrompt.get('正常').aborted, false);
  assert.equal(callsByPrompt.get('触发500').aborted, false);
  assert.equal(callsByPrompt.get('触发坏JSON').aborted, false);
  assert.equal(callsByPrompt.get('触发断连').aborted, true);
});

test('Host、Origin、Content-Type、未知字段与体积边界形成隔离', async (t) => {
  const upstream = await startFakeUpstream();
  t.after(() => upstream.close());
  const author = await startAuthor({ baseUrl: upstream.baseUrl });
  t.after(() => author.stop());
  const capabilities = await (await fetch(`${author.baseUrl}/v1/capabilities`)).json();

  const goodHost = await rawRequest(author.port, { headers: { Host: `localhost:${author.port}` } });
  assert.equal(goodHost.status, 200);

  const badHost = await rawRequest(author.port, { headers: { Host: `evil.example:${author.port}` } });
  assert.equal(badHost.status, 403);
  assert.equal(badHost.text.includes('evil.example'), false);

  const reboundHost = await rawRequest(author.port, {
    headers: { Host: `127.0.0.1:${author.port}.evil.example` },
  });
  assert.equal(reboundHost.status, 403);

  const origin = await rawRequest(author.port, {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(origin.status, 403);
  assert.equal(origin.headers['access-control-allow-origin'], undefined);

  const wrongType = await rawRequest(author.port, {
    method: 'POST',
    requestPath: '/v1/draft',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({
      protocolVersion: 1,
      snapshotId: capabilities.snapshotId,
      prompt: '不应发送',
      system: '不应发送',
    }),
  });
  assert.equal(wrongType.status, 415);

  const unknownField = await postDraft(author, {
    protocolVersion: 1,
    snapshotId: capabilities.snapshotId,
    prompt: '不应发送',
    system: '不应发送',
    apiKey: 'not-allowed',
  });
  assert.equal(unknownField.status, 400);
  assert.equal(unknownField.json.error.code, 'unknown_field');

  const tooLongPrompt = await postDraft(author, {
    protocolVersion: 1,
    snapshotId: capabilities.snapshotId,
    prompt: 'a'.repeat(LIMITS.promptChars + 1),
    system: '平台约束',
  });
  assert.equal(tooLongPrompt.status, 413);
  assert.equal(tooLongPrompt.json.error.code, 'prompt_too_large');

  const tooBigBody = await rawRequest(author.port, {
    method: 'POST',
    requestPath: '/v1/draft',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      protocolVersion: 1,
      snapshotId: capabilities.snapshotId,
      prompt: 'b'.repeat(LIMITS.requestBodyBytes),
      system: '平台约束',
    }),
  });
  assert.equal(tooBigBody.status, 413);
  assert.equal(tooBigBody.text.includes('b'.repeat(100)), false);

  const stillAlive = await fetch(`${author.baseUrl}/v1/capabilities`);
  assert.equal(stillAlive.status, 200);
  assert.equal(upstream.calls.length, 0);
});

test('下游客户端断开时中止上游请求', async (t) => {
  let seenResolve;
  const seen = new Promise((resolve) => {
    seenResolve = resolve;
  });
  const upstream = await startFakeUpstream(async (_req, res, call) => {
    seenResolve(call);
    setTimeout(() => {
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, 200, {
          choices: [{ message: { role: 'assistant', content: '迟到的文本' } }],
        });
      }
    }, 5_000).unref();
  });
  t.after(() => upstream.close());
  const author = await startAuthor({ baseUrl: upstream.baseUrl });
  t.after(() => author.stop());
  const capabilities = await (await fetch(`${author.baseUrl}/v1/capabilities`)).json();

  const requestBody = JSON.stringify({
    protocolVersion: 1,
    snapshotId: capabilities.snapshotId,
    prompt: '写一段等待。',
    system: '平台约束',
  });
  const req = http.request({
    host: '127.0.0.1',
    port: author.port,
    method: 'POST',
    path: '/v1/draft',
    headers: {
      Host: `127.0.0.1:${author.port}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(requestBody),
    },
  });
  req.once('error', () => {});
  req.end(requestBody);

  const upstreamCall = await seen;
  assert.equal(upstreamCall.body.messages[2].content, '写一段等待。');
  req.destroy();

  await waitFor(() => upstreamCall.aborted, 3_000);
  assert.equal(upstreamCall.aborted, true);
});

test('缺少模型或人格含白名单外字段时明确拒绝启动', async () => {
  const missingModel = await runChildToExit({
    MOSHU_AUTHOR_BASE_URL: 'http://127.0.0.1:9/v1',
    MOSHU_AUTHOR_PORT: String(await reservePort()),
  });
  assert.equal(missingModel.code, 1);
  assert.equal(missingModel.stderr.includes('MOSHU_AUTHOR_MODEL'), true);
  assert.equal(missingModel.stdout.includes('已启动'), false);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'moshou-author-invalid-'));
  try {
    const profile = JSON.parse(await readFile(PROFILE_PATH, 'utf8'));
    profile.chatHistory = ['不应加载'];
    const profilePath = path.join(tempDir, 'profile.json');
    await writeFile(profilePath, JSON.stringify(profile), 'utf8');
    const invalidProfile = await runChildToExit({
      MOSHU_AUTHOR_MODEL: MODEL,
      MOSHU_AUTHOR_BASE_URL: 'http://127.0.0.1:9/v1',
      MOSHU_AUTHOR_PORT: String(await reservePort()),
      MOSHU_AUTHOR_PROFILE: profilePath,
    });
    assert.equal(invalidProfile.code, 1);
    assert.equal(invalidProfile.stderr.includes('白名单外字段'), true);
    assert.equal(invalidProfile.stderr.includes('不应加载'), false);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
