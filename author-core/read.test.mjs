import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import {
  collect,
  LIMITS,
  promote,
  ReadingError,
  RECEIPT_FORMAT,
  validatePublicHttpsUrl,
} from './read.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const READ_PATH = path.join(HERE, 'read.mjs');
const FIXED_NOW = new Date('2026-11-21T08:00:00.000Z');
const execFileAsync = promisify(execFile);

test('CommonJS 主程序导入阅读库或兼容入口时，不触发 CLI 与路径解析异常', async (t) => {
  const dir = await tempDir(t);
  for (const module of ['reading.mjs', 'read.mjs']) {
    const bundled = path.join(dir, module + '.cjs');
    await build({
      stdin: {
        contents: `import { validatePublicHttpsUrl } from './${module}'; console.log(validatePublicHttpsUrl('https://example.org/guide').hostname)`,
        resolveDir: HERE,
      },
      bundle: true, platform: 'node', format: 'cjs', outfile: bundled, logLevel: 'silent',
    });
    const { stdout, stderr } = await execFileAsync(process.execPath, [bundled]);
    assert.equal(stdout.trim(), 'example.org');
    assert.equal(stderr, '');
  }
});

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'moshou-read-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function lookupFor(records, calls = []) {
  return async (hostname) => {
    calls.push(hostname);
    const value = records[hostname];
    if (!value) {
      const error = new Error('ENOTFOUND');
      error.code = 'ENOTFOUND';
      throw error;
    }
    return value;
  };
}

function response(statusCode, body, headers = {}) {
  return { statusCode, body: Buffer.from(body), headers };
}

test('网页只记录标题、正文短证据与最终 URL，不执行脚本', async (t) => {
  const dir = await tempDir(t);
  const out = path.join(dir, 'web-receipt.json');
  const lookupCalls = [];
  const requests = [];
  const lookup = lookupFor(
    {
      'start.test': { address: '93.184.216.34', family: 4 },
      'article.test': { address: '2606:4700:4700::1111', family: 6 },
    },
    lookupCalls,
  );
  const html = `<!doctype html>
<html><head><title>示例 &amp; 观察</title><style>.hidden{display:none}</style></head>
<body><main><p>第一段 &lt;证据&gt;。</p><p>第二段。</p></main>
<script>window.secret = '不要记录';</script><noscript>也不记录</noscript></body></html>`;
  const transport = async (request) => {
    requests.push(request);
    if (request.url.href === 'https://start.test/begin') {
      return {
        statusCode: 302,
        headers: { location: 'https://article.test/page?from=1' },
        body: Buffer.alloc(0),
      };
    }
    return response(200, html, { 'content-type': 'text/html; charset=utf-8' });
  };

  const result = await collect(
    { url: 'https://start.test/begin', out },
    { lookup, transport, now: () => FIXED_NOW },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(lookupCalls, ['start.test', 'article.test']);
  assert.equal(requests[0].address, '93.184.216.34');
  assert.equal(requests[1].address, '2606:4700:4700::1111');
  assert.equal(requests[1].family, 6);
  assert.equal('authorization' in requests[0].headers, false);
  assert.equal('cookie' in requests[0].headers, false);

  const source = result.receipt.sources[0];
  assert.equal(source.kind, 'web');
  assert.equal(source.status, 'ok');
  assert.equal(source.originalUrl, 'https://start.test/begin');
  assert.equal(source.requestedFinalUrl, 'https://article.test/page?from=1');
  assert.equal(source.retrievedAt, FIXED_NOW.toISOString());
  assert.equal(source.evidence[0].text, '示例 & 观察');
  assert.match(source.evidence[1].text, /第一段 <证据>。\s*第二段。/);
  assert.doesNotMatch(JSON.stringify(source), /不要记录|也不记录|display:none/);
  assert.equal(source.coverage.unread.some((item) => item.includes('脚本')), true);

  const saved = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(saved.format, RECEIPT_FORMAT);
  assert.deepEqual(saved, result.receipt);
});

test('网页发现保留可访问的相对链接和公开定位，且不自动请求链接', async () => {
  const paths = [];
  const result = await collect({ url: 'https://page.test/guide/intro' }, {
    includeLinks: true,
    lookup: lookupFor({ 'page.test': { address: '93.184.216.34', family: 4 } }),
    allowUrl: (url) => url.hostname !== 'excluded.test',
    transport: async ({ url }) => {
      paths.push(url.pathname);
      return response(200, `<title>导航测试</title><body>
        <a href="../chapter?id=12&amp;session=secret#heading">下一章</a>
        <a href="https://www.bilibili.com/video/BV1xx411c7mD/?p=2&amp;track=secret">分 P</a>
        <a href="https://excluded.test/">范围之外</a>
        <a href="https://127.0.0.1/admin">本机</a>
        <a href="/login">登录</a>
        <script>var html = '<a href="/never">隐藏链接</a>'</script>
      </body>`, { 'content-type': 'text/html; charset=utf-8' });
    },
  });
  assert.deepEqual(result.receipt.sources[0].links, [
    'https://page.test/chapter?id=12',
    'https://www.bilibili.com/video/BV1xx411c7mD/?p=2',
  ]);
  assert.deepEqual(paths, ['/guide/intro']);
});

test('B站成功时只声明公开标题、分P名与简介，不宣称观看或取得字幕', async (t) => {
  const dir = await tempDir(t);
  const calls = [];
  const lookup = lookupFor(
    { 'api.bilibili.com': { address: '151.101.1.69', family: 4 } },
    calls,
  );
  const payload = {
    code: 0,
    data: {
      title: '公开标题',
      desc: '公开简介内容',
      pages: [
        { page: 1, part: '上集' },
        { page: 2, part: '下集' },
      ],
    },
  };
  let requested;
  const transport = async (request) => {
    requested = request;
    return response(200, JSON.stringify(payload), { 'content-type': 'application/json' });
  };

  const result = await collect(
    {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      out: path.join(dir, 'bili.json'),
    },
    { lookup, transport, now: () => FIXED_NOW },
  );

  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(
    requested.url.href,
    'https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD',
  );
  const source = result.receipt.sources[0];
  assert.equal(source.kind, 'bilibili');
  assert.equal(source.status, 'ok');
  assert.equal(source.bvid, 'BV1xx411c7mD');
  assert.equal(source.partName, '下集');
  assert.deepEqual(
    source.evidence.map((item) => item.text),
    ['公开标题', '下集', '公开简介内容'],
  );
  assert.equal(source.coverage.unread.some((item) => item.includes('未播放')), true);
  assert.equal(source.coverage.unread.some((item) => item.includes('字幕')), true);
  assert.doesNotMatch(JSON.stringify(source), /已观看|已取得字幕|转写完成/);
});

test('B站仅返回简介时保留真实简介并标记标题缺口', async (t) => {
  const dir = await tempDir(t);
  const lookup = lookupFor({ 'api.bilibili.com': { address: '151.101.1.69', family: 4 } });
  const transport = async () => response(
    200,
    JSON.stringify({
      code: 0,
      data: { title: '', desc: '接口实际返回的简介', pages: [] },
    }),
    { 'content-type': 'application/json' },
  );

  const result = await collect(
    {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      out: path.join(dir, 'bili-desc-only.json'),
    },
    { lookup, transport, now: () => FIXED_NOW },
  );

  const source = result.receipt.sources[0];
  assert.equal(source.status, 'partial');
  assert.deepEqual(source.evidence, [
    { locator: 'description', text: '接口实际返回的简介' },
  ]);
  assert.equal(source.coverage.read.includes('公开简介'), true);
  assert.equal(source.coverage.read.includes('公开标题'), false);
  assert.equal(source.gaps.some((item) => item.includes('标题')), true);
});

test('B站简介只有占位符时标记 partial 与缺口', async (t) => {
  const dir = await tempDir(t);
  const lookup = lookupFor({ 'api.bilibili.com': { address: '151.101.1.69', family: 4 } });
  const transport = async () => response(
    200,
    JSON.stringify({
      code: 0,
      data: { title: '只有公开标题', desc: '-', pages: [{ page: 1, part: '正片' }] },
    }),
    { 'content-type': 'application/json' },
  );

  const result = await collect(
    {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      out: path.join(dir, 'bili-partial.json'),
    },
    { lookup, transport, now: () => FIXED_NOW },
  );

  const source = result.receipt.sources[0];
  assert.equal(source.status, 'partial');
  assert.equal(source.gaps.some((item) => item.includes('简介')), true);
  assert.equal(source.coverage.read.includes('公开简介'), false);
});

test('B站失败仍可收录用户授权字幕，并把两个来源分开', async (t) => {
  const dir = await tempDir(t);
  const transcript = path.join(dir, 'authorized.vtt');
  await writeFile(
    transcript,
    `WEBVTT

NOTE 这不是字幕正文

00:00:01.000 --> 00:00:02.000
<c>第一句</c>

00:00:03.000 --> 00:00:04.000
第二句 &amp; 观察
`,
    'utf8',
  );
  const lookup = lookupFor({ 'api.bilibili.com': { address: '151.101.1.69', family: 4 } });
  const transport = async () => response(412, 'blocked', { 'content-type': 'text/plain' });

  const result = await collect(
    {
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      transcript,
      out: path.join(dir, 'with-transcript.json'),
    },
    { lookup, transport, now: () => FIXED_NOW },
  );

  assert.equal(result.ok, true);
  assert.equal(result.receipt.sources.length, 2);
  const [online, local] = result.receipt.sources;
  assert.equal(online.kind, 'bilibili');
  assert.equal(online.status, 'failed');
  assert.match(online.error.message, /HTTP 412/);
  assert.equal(online.coverage.unread.some((item) => item.includes('未播放')), true);
  assert.equal(local.kind, 'authorized_transcript');
  assert.equal(local.status, 'ok');
  assert.equal(local.originalUrl, 'https://www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(local.localFileName, 'authorized.vtt');
  assert.equal(local.evidence[0].text, '第一句 第二句 & 观察');
  assert.doesNotMatch(JSON.stringify(local.evidence), /00:00|-->|<c>|NOTE|WEBVTT/);
  assert.deepEqual(result.receipt.summary, {
    sourceCount: 2,
    readableSources: 1,
    failedSources: 1,
    unreadCount: 4,
    gapCount: 1,
  });
});

test('拒绝环回、URL 凭据、私有重定向与混合 DNS 记录', async () => {
  let transportCalls = 0;
  let lookupCalls = 0;
  const transport = async () => {
    transportCalls += 1;
    return {
      statusCode: 302,
      headers: { location: 'https://127.0.0.1/admin' },
      body: Buffer.alloc(0),
    };
  };

  await assert.rejects(
    collect(
      { url: 'https://127.0.0.1/private' },
      {
        transport,
        lookup: async () => {
          lookupCalls += 1;
          return [];
        },
      },
    ),
    (error) => error instanceof ReadingError && error.code === 'unsafe_url',
  );
  assert.equal(transportCalls, 0);
  assert.equal(lookupCalls, 0);

  await assert.rejects(
    collect({ url: 'https://user:pass@example.com/page' }, { transport }),
    /不得包含用户名或密码/,
  );
  assert.throws(
    () => validatePublicHttpsUrl('http://example.com/page'),
    /只接受 HTTPS/,
  );

  await assert.rejects(
    collect(
      { url: 'https://start.test/page' },
      {
        lookup: lookupFor({ 'start.test': { address: '93.184.216.34', family: 4 } }),
        transport,
      },
    ),
    (error) => error instanceof ReadingError && error.code === 'unsafe_url',
  );
  assert.equal(transportCalls, 1);

  await assert.rejects(
    collect(
      { url: 'https://mixed.test/page' },
      {
        lookup: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.8', family: 4 },
        ],
        transport,
      },
    ),
    (error) => error instanceof ReadingError && error.code === 'unsafe_dns',
  );
  assert.equal(transportCalls, 1);
});

test('CDN 多地址全量校验，仅尝试有界的公网地址', async () => {
  const records = Array.from({ length: 20 }, (_, i) => ({ address: '93.184.216.' + (i + 1), family: 4 }));
  const opts = { url: 'https://large-cdn.test/article' };
  let calls = 0;
  const result = await collect(opts, { lookup: async () => records, transport: async () => {
    calls++;
    return { statusCode: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<html><title>渡口</title><p>江水正涨。</p></html>') };
  } });
  assert.equal(result.receipt.sources[0].evidence[0].text, '渡口');
  assert.equal(calls, 1);
  await assert.rejects(collect(opts, { lookup: async () => [...records, { address: '10.0.0.1', family: 4 }], transport: async () => { calls++; } }), /非公网地址/);
  assert.equal(calls, 1);
  let attempts = 0;
  await collect(opts, { lookup: async () => records, transport: async () => { attempts++; throw Error('offline'); } });
  assert.equal(attempts, LIMITS.addressAttempts);
});

test('响应超限和不可读网页返回诚实失败记录', async (t) => {
  const dir = await tempDir(t);
  const lookup = lookupFor({ 'large.test': { address: '93.184.216.34', family: 4 } });
  const oversized = await collect(
    { url: 'https://large.test/page' },
    {
      lookup,
      transport: async () => ({
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.alloc(LIMITS.responseBytes + 1),
      }),
    },
  );
  assert.equal(oversized.ok, false);
  assert.equal(oversized.receipt.sources[0].status, 'failed');
  assert.equal(oversized.receipt.sources[0].error.code, 'response_too_large');

  const emptyHtml = await collect(
    { url: 'https://large.test/story', out: path.join(dir, 'empty.json') },
    {
      lookup,
      transport: async () => response(200, '<html><script>void 0</script></html>', {
        'content-type': 'text/html; charset=utf-8',
      }),
    },
  );
  assert.equal(emptyHtml.ok, false);
  assert.equal(emptyHtml.receipt.sources[0].status, 'failed');
  assert.match(emptyHtml.receipt.sources[0].error.message, /没有可读取|不执行脚本/);
});

test('promote 只追加显式笔记，保留四字段且绝不吸收本地素材原文', async (t) => {
  const dir = await tempDir(t);
  const sourcePath = path.join(dir, 'manuscript.txt');
  const receiptPath = path.join(dir, 'receipt.json');
  const profilePath = path.join(dir, 'old.json');
  const outPath = path.join(dir, 'new.json');
  const techniqueOut = path.join(dir, 'new-technique.json');
  const manuscript = '书稿原文禁止直接写入训练。这段只应留在收据证据里。';
  await writeFile(sourcePath, manuscript, 'utf8');
  const originalProfile = {
    authorName: '测试作者',
    persona: '只写原创内容。',
    lifeObservations: ['原有观察一。', '原有观察二。'],
    writingTechniques: ['原有技法一。'],
  };
  await writeFile(profilePath, JSON.stringify(originalProfile, null, 2), 'utf8');

  const collected = await collect(
    { file: sourcePath, out: receiptPath },
    { now: () => FIXED_NOW },
  );
  assert.equal(collected.ok, true);
  assert.match(collected.receipt.sources[0].evidence[0].text, /书稿原文禁止直接写入训练/);
  const receiptBefore = await readFile(receiptPath);
  const profileBefore = await readFile(profilePath);

  const note = '我观察到：人物越心虚，越会先责怪别人。';
  const promoted = await promote({
    receipt: receiptPath,
    note,
    kind: 'observation',
    profile: profilePath,
    out: outPath,
  });

  assert.deepEqual(Object.keys(promoted.profile), [
    'authorName',
    'persona',
    'lifeObservations',
    'writingTechniques',
  ]);
  assert.deepEqual(promoted.profile.lifeObservations, [
    ...originalProfile.lifeObservations,
    note,
  ]);
  assert.deepEqual(promoted.profile.writingTechniques, originalProfile.writingTechniques);
  assert.equal(promoted.profile.authorName, originalProfile.authorName);
  assert.equal(promoted.profile.persona, originalProfile.persona);
  assert.equal(promoted.provenance.receiptSha256.length, 64);
  assert.deepEqual(promoted.provenance.sourceIds, ['source-1']);
  assert.deepEqual(await readFile(profilePath), profileBefore);
  assert.deepEqual(await readFile(receiptPath), receiptBefore);
  assert.doesNotMatch(await readFile(outPath, 'utf8'), /书稿原文禁止直接写入训练/);

  const technique = await promote({
    receipt: receiptPath,
    note: '先写人物想隐瞒什么，再写他说了什么。',
    kind: 'technique',
    profile: profilePath,
    out: techniqueOut,
  });
  assert.equal(technique.profile.writingTechniques.at(-1), '先写人物想隐瞒什么，再写他说了什么。');
  assert.deepEqual(technique.profile.lifeObservations, originalProfile.lifeObservations);

  const outputBefore = await readFile(outPath);
  await assert.rejects(
    promote({ receipt: receiptPath, note, kind: 'observation', profile: profilePath, out: outPath }),
    (error) => error instanceof ReadingError && error.code === 'out_exists',
  );
  assert.deepEqual(await readFile(outPath), outputBefore);
});

test('CLI 可用本地合成素材完成 collect 与 promote，且不覆盖已有输出', async (t) => {
  const dir = await tempDir(t);
  const sourcePath = path.join(dir, 'notes.txt');
  const receiptPath = path.join(dir, 'cli-receipt.json');
  const profilePath = path.join(dir, 'cli-old.json');
  const outputPath = path.join(dir, 'cli-new.json');
  await writeFile(sourcePath, '自有素材：雨声会让人把沉默听成回答。', 'utf8');
  await writeFile(
    profilePath,
    JSON.stringify({
      authorName: 'CLI 作者',
      persona: '保持简洁。',
      lifeObservations: ['原有观察。'],
      writingTechniques: ['原有技法。'],
    }),
    'utf8',
  );

  const collected = await execFileAsync(
    process.execPath,
    [READ_PATH, 'collect', '--file', sourcePath, '--out', receiptPath],
    { cwd: ROOT, windowsHide: true },
  );
  const collectOutput = JSON.parse(collected.stdout);
  assert.equal(collectOutput.ok, true);
  assert.equal(collectOutput.sources[0].localFileName, 'notes.txt');

  const promoted = await execFileAsync(
    process.execPath,
    [
      READ_PATH,
      'promote',
      '--receipt',
      receiptPath,
      '--note',
      '我自己的观察：沉默也有重量。',
      '--kind',
      'observation',
      '--profile',
      profilePath,
      '--out',
      outputPath,
    ],
    { cwd: ROOT, windowsHide: true },
  );
  const promoteOutput = JSON.parse(promoted.stdout);
  assert.equal(promoteOutput.ok, true);
  assert.deepEqual(promoteOutput.profileFields, [
    'authorName',
    'persona',
    'lifeObservations',
    'writingTechniques',
  ]);
  const newProfile = JSON.parse(await readFile(outputPath, 'utf8'));
  assert.equal(newProfile.lifeObservations.at(-1), '我自己的观察：沉默也有重量。');

  await assert.rejects(
    execFileAsync(
      process.execPath,
      [READ_PATH, 'collect', '--file', sourcePath, '--out', receiptPath],
      { cwd: ROOT, windowsHide: true },
    ),
    (error) => error.code === 1 && /输出文件已存在/.test(error.stderr),
  );
});
