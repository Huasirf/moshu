import { createHash, randomInt } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// node author-core/blind-batch.mjs manifest.json [已有输出目录]
// Manifest: { "cases": [{ "id": "T01", "standard": "drafts/T01-standard.txt",
//   "uncultivated": "drafts/T01-baseline.txt", "cultivated": "drafts/T01-learned.txt" }, ...] }
// Include T01/T02 and D/A/P/E/V/S01/02. Paths are relative to the manifest's directory.
// Pair manifest: { "mode": "experience-pair", "cases": [{ "id": "D03", "prompt": "评阅题面",
//   "recallOn": "drafts/D03-on.txt", "recallOff": "drafts/D03-off.txt" }, ...] }
// Pair IDs: D03 natural dialogue, A03 causal choice, P03 delayed disclosure, V03 everyday detail.
// Use UTF-8正文 TXT files without group/model headers. Send only the reported review directory.

const here = path.dirname(fileURLToPath(import.meta.url));
const groups = ['standard', 'uncultivated', 'cultivated'];
const aliases = ['A', 'B', 'C'];
const expectedIds = ['T', 'D', 'A', 'P', 'E', 'V', 'S'].flatMap(prefix => [`${prefix}01`, `${prefix}02`]);
const pairIds = ['D03', 'A03', 'P03', 'V03'];
const pairGroups = ['recallOn', 'recallOff'];
const decoder = new TextDecoder('utf-8', { fatal: true });

const json = value => JSON.stringify(value, null, 2) + '\n';
const csv = rows => '\uFEFF' + rows.map(row => row.join(',')).join('\r\n') + '\r\n';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function readDraft(root, candidate, context) {
  if (typeof candidate !== 'string' || path.extname(candidate).toLowerCase() !== '.txt' ||
    path.isAbsolute(candidate) || path.win32.isAbsolute(candidate) || /^[a-z]:/i.test(candidate) ||
    !inside(root, path.resolve(root, candidate))) {
    throw new Error(`${context} 需要清单目录内的相对 TXT 路径。`);
  }
  let file;
  let bytes;
  try {
    file = await realpath(path.resolve(root, candidate));
    if (!inside(root, file)) throw new Error('TXT 位于清单目录外。');
    const info = await stat(file);
    if (!info.isFile() || info.size > 2_000_000) throw new Error('请选择 2 MB 以内的 TXT。');
    bytes = await readFile(file);
    if (bytes.length > 2_000_000 || !decoder.decode(bytes).trim()) throw new Error('TXT 为空或超出 2 MB。');
  } catch (error) {
    if (error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') throw new Error(`${context} 需要 UTF-8 纯文本。`);
    if (error.code) throw new Error(`${context} 的 TXT 无法读取（${error.code}）。`);
    throw new Error(`${context} ${error.message}`);
  }
  return { file, bytes };
}

function shuffled(entries) {
  for (let i = entries.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [entries[i], entries[j]] = [entries[j], entries[i]];
  }
  return entries;
}

async function loadCases(manifest) {
  const root = await realpath(path.dirname(path.resolve(manifest)));
  const data = await readFile(manifest, 'utf8');
  let input;
  try { input = JSON.parse(data.replace(/^\uFEFF/u, '')); } catch { throw new Error('清单需要有效的 JSON。'); }
  const pair = input?.mode === 'experience-pair';
  if (!pair && input?.mode !== undefined) throw new Error('未知的评阅打包模式。');
  const ids = pair ? pairIds : expectedIds;
  const variants = pair ? pairGroups : groups;
  const byId = new Map();
  if (!Array.isArray(input?.cases)) throw new Error('清单需要 cases 数组。');
  for (const entry of input.cases) {
    if (!ids.includes(entry?.id)) throw new Error('清单含未知题号。');
    if (byId.has(entry.id)) throw new Error(`清单重复填写 ${entry.id}。`);
    if (pair && (typeof entry.prompt !== 'string' || !entry.prompt.trim() || entry.prompt.length > 2600)) {
      throw new Error(`${entry.id} 需要 2,600 字以内的评阅题面。`);
    }
    byId.set(entry.id, entry);
  }
  const missing = ids.filter(id => !byId.has(id));
  if (missing.length) throw new Error(`清单缺少 ${missing.join('、')}。`);
  const pairReversals = pair ? shuffled([true, true, false, false]) : [];
  const cases = await Promise.all(ids.map(async (id, index) => {
    const entry = byId.get(id);
    const drafts = await Promise.all(variants.map(async group => ({
      group, source: entry[group], ...await readDraft(root, entry[group], `${id} ${group}`),
    })));
    if (new Set(drafts.map(draft => draft.file)).size !== variants.length) {
      throw new Error(`${id} 需要${pair ? '两个' : '三个'}独立稿件文件。`);
    }
    return { id, prompt: entry.prompt, drafts: pair ? (pairReversals[index] ? drafts.reverse() : drafts) : shuffled(drafts) };
  }));
  return { cases, pair };
}

async function frozenCases() {
  const source = await readFile(path.join(here, '..', 'docs', 'design', '16-author-blind-evaluation-cases.md'), 'utf8');
  const rows = new Map([...source.matchAll(/^\|\s*([TDAPEVS]0[12])\s*\|.*$/gmu)].map(match => [match[1], match[0]]));
  if (expectedIds.some(id => !rows.has(id))) throw new Error('冻结题面缺少题号。');
  return [
    '# 人格作者匿名评阅题面', '',
    '每题约 450–650 字，采用第三人称限知。人物、既定事实、事件次序和结尾信息均需保留。', '',
    '## 迁移题', '', '| 题号 | 固定场景 | 检查点 |', '| --- | --- | --- |',
    ...expectedIds.slice(0, 2).map(id => rows.get(id)), '',
    '## 正式盲评', '', '| 题号 | 主要描写 | 固定场景与章纲 | 专项检查 |', '| --- | --- | --- | --- |',
    ...expectedIds.slice(2).map(id => rows.get(id)), '',
  ].join('\n');
}

async function prepare(manifest, outputParent) {
  const { cases, pair } = await loadCases(manifest);
  const promptSheet = pair
    ? ['# 人格作者匿名评阅题面', '', ...cases.flatMap(({ id, prompt }) => [
      `## ${id}`, '', ...prompt.trim().split(/\r\n?|\n/u).map(line => '> ' + line), '',
    ])].join('\n')
    : await frozenCases();
  const root = await mkdtemp(path.join(path.resolve(outputParent), 'moshu-blind-'));
  const review = path.join(root, 'review');
  const privateDir = path.join(root, 'private');
  const key = path.join(privateDir, '解盲.json');
  try {
    await mkdir(review);
    await mkdir(privateDir, { mode: 0o700 });
    const scores = [['题型', '题号', '匿名稿', '可读性 0–2', '人物口吻 0–2', '情节与节奏 0–2',
      '章纲遗漏', '事实错误', '视角或披露错误', '改稿分钟', '理由']];
    const hardChecks = [['题号', '匿名稿', '章纲遗漏', '事实或因果错误', '视角或披露错误', '桥段或措辞复刻', '证据位置']];
    const comparisons = [['题型', '题号', '稿件一', '稿件二', '偏好或持平', '理由']];
    const map = {};
    for (const { id, drafts } of cases) {
      const category = id.startsWith('T') ? '迁移' : '正式';
      const folder = path.join(review, id);
      await mkdir(folder);
      map[id] = {};
      for (const [index, draft] of drafts.entries()) {
        const alias = aliases[index];
        await writeFile(path.join(folder, `${alias}.txt`), draft.bytes, { flag: 'wx' });
        map[id][alias] = { variant: draft.group, source: draft.source, sha256: sha256(draft.bytes) };
        if (pair) hardChecks.push([id, alias, '', '', '', '', '']);
        else scores.push([category, id, alias, '', '', '', '', '', '', '', '']);
      }
      const pairs = pair ? [['A', 'B']] : [['A', 'B'], ['A', 'C'], ['B', 'C']];
      for (const [first, second] of pairs) comparisons.push([category, id, first, second, '', '']);
    }
    await writeFile(path.join(review, '题面.md'), promptSheet, { flag: 'wx' });
    await writeFile(path.join(review, pair ? '硬性检查.csv' : '评分表.csv'), csv(pair ? hardChecks : scores), { flag: 'wx' });
    await writeFile(path.join(review, '配对偏好.csv'), csv(comparisons), { flag: 'wx' });
    const instructions = pair ? [
      '每题独立比较 A 和 B。读完题面和两篇稿，只需在配对偏好表填 A、B 或“持平”，理由可选。',
      '硬性检查表供测试人员独立记录，阅读偏好时可以跳过。', '',
    ] : [
      '各题 A、B、C 独立编号。按题面逐稿评分，0 为明显不足，1 为可用但有修改处，2 为直接可用。',
      '在评分表中记录遗漏、错误和实际改稿分钟。严重错误包括改变既定事实、泄露视角人物未知信息或改写结局。',
      '在配对偏好表填写偏好的稿件字母或“持平”。迁移题和正式题分开统计。', '',
    ];
    await writeFile(path.join(review, '评阅说明.txt'), instructions.join('\n'), { flag: 'wx' });
    await writeFile(key, json({ version: 1, ...(pair ? { mode: 'experience-pair' } : {}), cases: map }), { flag: 'wx', mode: 0o600 });
    return { review, key };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

const [manifest, outputParent = '.', ...extra] = process.argv.slice(2);
if (!manifest || extra.length) {
  console.error('用法  node author-core/blind-batch.mjs manifest.json [已有输出目录]');
  process.exitCode = 1;
} else {
  prepare(manifest, outputParent).then(result => console.log(json(result).trim()), error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
