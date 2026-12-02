import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { collect, promote, ReadingError } from './reading.mjs';

export * from './reading.mjs';

const USAGE = `墨枢主题阅读收据（不调用模型、不登录、不写回书库）

采集：
  node author-core/read.mjs collect --url https://example.com/article --out receipt.json
  node author-core/read.mjs collect --file 自有素材.txt --out receipt.json
  node author-core/read.mjs collect --url https://www.bilibili.com/video/BV... \\
    --transcript 已授权字幕.vtt --out receipt.json

人工入选原创笔记：
  node author-core/read.mjs promote --receipt receipt.json \\
    --note "我自己的观察或技法" --kind observation|technique \\
    --profile old.json --out new.json

输出文件必须是不存在的新路径。`;

function requireCliValue(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ReadingError('invalid_args', `缺少 --${name}。`);
  }
  return value;
}

function collectSummary(result) {
  return {
    ok: result.ok,
    out: result.out,
    summary: result.receipt.summary,
    sources: result.receipt.sources.map((source) => ({
      id: source.id,
      kind: source.kind,
      status: source.status,
      requestedFinalUrl: source.requestedFinalUrl,
      localFileName: source.localFileName,
      evidenceCount: source.evidence.length,
      unreadCount: source.coverage.unread.length,
      gapCount: source.gaps.length,
      error: source.error,
    })),
  };
}

async function runCli(argv) {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    console.log(USAGE);
    return;
  }
  const command = argv[0];
  if (command !== 'collect' && command !== 'promote') {
    throw new ReadingError('invalid_args', '命令必须是 collect 或 promote。');
  }
  let values;
  try {
    ({ values } = parseArgs({
      args: argv.slice(1),
      options: {
        url: { type: 'string' },
        file: { type: 'string' },
        transcript: { type: 'string' },
        out: { type: 'string' },
        receipt: { type: 'string' },
        note: { type: 'string' },
        kind: { type: 'string' },
        profile: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new ReadingError('invalid_args', `参数错误：${error.message}`);
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }

  if (command === 'collect') {
    const out = requireCliValue(values.out, 'out');
    const result = await collect(
      {
        url: values.url,
        file: values.file,
        transcript: values.transcript,
        out,
      },
      {},
    );
    console.log(JSON.stringify(collectSummary(result), null, 2));
    if (!result.ok) {
      process.exitCode = 1;
    }
    return;
  }

  const result = await promote({
    receipt: requireCliValue(values.receipt, 'receipt'),
    note: requireCliValue(values.note, 'note'),
    kind: requireCliValue(values.kind, 'kind'),
    profile: requireCliValue(values.profile, 'profile'),
    out: requireCliValue(values.out, 'out'),
  });
  console.log(
    JSON.stringify(
      {
        ok: true,
        out: result.out,
        profileFields: Object.keys(result.profile),
        provenance: result.provenance,
      },
      null,
      2,
    ),
  );
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  runCli(process.argv.slice(2)).catch((error) => {
    const message = error instanceof Error ? error.message : '未知错误。';
    console.error(`[author-read] ${message}`);
    process.exitCode = error instanceof ReadingError && error.code === 'invalid_args' ? 2 : 1;
  });
}
