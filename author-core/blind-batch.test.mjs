import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('./blind-batch.mjs', import.meta.url));
const launch = promisify(execFile);
const groups = ['standard', 'uncultivated', 'cultivated'];
const cases = ['T01', 'T02', 'D01', 'D02', 'A01', 'A02', 'P01', 'P02', 'E01', 'E02', 'V01', 'V02', 'S01', 'S02'];
const pairGroups = ['recallOn', 'recallOff'];
const pairCases = ['D03', 'A03', 'P03', 'V03'];

async function fixture(t, pair = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'moshu-blind-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'input');
  const output = path.join(root, 'output');
  await mkdir(input);
  await mkdir(output);
  await mkdir(path.join(input, 'drafts'));
  const manifest = { ...(pair ? { mode: 'experience-pair' } : {}), cases: [] };
  const expected = new Map();
  for (const id of pair ? pairCases : cases) {
    const entry = { id, ...(pair ? { prompt: `本题 ${id} 的场景。\r\n结尾仍未知。` } : {}) };
    for (const [index, variant] of (pair ? pairGroups : groups).entries()) {
      const file = `drafts/${id}-${variant}.txt`;
      const draft = `  ${id} 本题的第${index + 1}份合成稿。\r\n第二段。\r\n`;
      entry[variant] = file;
      expected.set(file, draft);
      await writeFile(path.join(input, file), draft);
    }
    manifest.cases.push(entry);
  }
  const manifestPath = path.join(input, 'manifest.json');
  return { root, input, output, manifest, expected,
    writeManifest: () => writeFile(manifestPath, JSON.stringify(manifest)),
    run: () => launch(process.execPath, [cli, manifestPath, output]),
  };
}

test('匿名评阅包含十四道题、原稿不改、配对量表与独立解盲文件', async t => {
  const { output, expected, writeManifest, run } = await fixture(t);
  await writeManifest();
  const { review, key } = JSON.parse((await run()).stdout);
  assert.equal(path.dirname(path.dirname(review)), output);
  assert.equal(path.dirname(path.dirname(key)), path.dirname(review));
  assert.equal(path.basename(path.dirname(key)), 'private');
  const decoded = JSON.parse(await readFile(key, 'utf8'));
  assert.equal(decoded.version, 1);
  assert.deepEqual(Object.keys(decoded.cases), cases);
  for (const id of cases) {
    assert.deepEqual((await readdir(path.join(review, id))).sort(), ['A.txt', 'B.txt', 'C.txt']);
    const entries = Object.entries(decoded.cases[id]);
    assert.deepEqual(entries.map(([letter]) => letter), ['A', 'B', 'C']);
    assert.deepEqual(entries.map(([, item]) => item.variant).sort(), [...groups].sort());
    for (const [letter, { source, sha256 }] of entries) {
      const draft = await readFile(path.join(review, id, `${letter}.txt`));
      assert.equal(draft.toString('utf8'), expected.get(source));
      assert.equal(sha256, createHash('sha256').update(draft).digest('hex'));
    }
  }
  const scores = await readFile(path.join(review, '评分表.csv'), 'utf8');
  const pairs = await readFile(path.join(review, '配对偏好.csv'), 'utf8');
  const sheet = await readFile(path.join(review, '题面.md'), 'utf8');
  assert.match(scores, /\uFEFF题型,题号,匿名稿,可读性 0–2/u);
  assert.match(scores, /人物口吻 0–2,情节与节奏 0–2,章纲遗漏,事实错误,视角或披露错误,改稿分钟/u);
  assert.equal(scores.trim().split('\r\n').length, 43);
  assert.equal(pairs.trim().split('\r\n').length, 43);
  assert.match(scores, /迁移,T01,A/u);
  assert.match(pairs, /正式,V02,A,C/u);
  assert.match(sheet, /## 迁移题[\s\S]+## 正式盲评/u);
  assert.equal([...sheet.matchAll(/^\| [TDAPEVS]0[12] \|/gmu)].length, 14);
  const instructions = await readFile(path.join(review, '评阅说明.txt'), 'utf8');
  assert.doesNotMatch([scores, pairs, sheet, instructions].join('\n'), /drafts|standard|cultivated|解盲/u);
  assert(!(await readdir(review)).some(file => file.includes('解盲')));
  const repeat = JSON.parse((await run()).stdout);
  assert.notEqual(repeat.review, review);
  assert.notEqual(repeat.key, key);
});

test('清单拒绝缺题、重复题、绝对路径与目录外稿件，且不写出评阅包', async t => {
  const { root, input, output, manifest, writeManifest, run } = await fixture(t);
  const last = manifest.cases.pop();
  await writeManifest();
  await assert.rejects(run, /清单缺少 S02/u);
  manifest.cases.push(last, last);
  await writeManifest();
  await assert.rejects(run, /清单重复填写 S02/u);
  manifest.cases.pop();
  const outside = path.join(root, 'outside.txt');
  await writeFile(outside, '这份合成稿不在清单目录。');
  manifest.cases[0].standard = outside;
  await writeManifest();
  await assert.rejects(run, /T01 standard.*相对 TXT 路径/u);
  manifest.cases[0].standard = path.relative(input, outside);
  await writeManifest();
  await assert.rejects(run, /T01 standard.*相对 TXT 路径/u);
  assert.deepEqual(await readdir(output), []);
});

test('阅历匿名评阅生成四道 A/B 配对，另附独立硬性检查和私下解盲', async t => {
  const { expected, writeManifest, run } = await fixture(t, true);
  await writeManifest();
  const { review, key } = JSON.parse((await run()).stdout);
  const decoded = JSON.parse(await readFile(key, 'utf8'));
  assert.equal(decoded.mode, 'experience-pair');
  assert.deepEqual(Object.keys(decoded.cases), pairCases);
  const variantsInA = [];
  for (const id of pairCases) {
    assert.deepEqual((await readdir(path.join(review, id))).sort(), ['A.txt', 'B.txt']);
    const entries = Object.entries(decoded.cases[id]);
    assert.deepEqual(entries.map(([, item]) => item.variant).sort(), [...pairGroups].sort());
    variantsInA.push(decoded.cases[id].A.variant);
    for (const [letter, { source, sha256 }] of entries) {
      const draft = await readFile(path.join(review, id, `${letter}.txt`));
      assert.equal(draft.toString('utf8'), expected.get(source));
      assert.equal(sha256, createHash('sha256').update(draft).digest('hex'));
    }
  }
  assert.deepEqual(variantsInA.sort(), ['recallOff', 'recallOff', 'recallOn', 'recallOn']);
  const pairs = await readFile(path.join(review, '配对偏好.csv'), 'utf8');
  assert.deepEqual(pairs.trim().split('\r\n').slice(1), pairCases.map(id => `正式,${id},A,B,,`));
  const hardChecks = await readFile(path.join(review, '硬性检查.csv'), 'utf8');
  assert.match(hardChecks, /章纲遗漏,事实或因果错误,视角或披露错误,桥段或措辞复刻/u);
  assert.equal(hardChecks.trim().split('\r\n').length, 9);
  const sheet = await readFile(path.join(review, '题面.md'), 'utf8');
  assert.match(sheet, /## P03\n\n> 本题 P03 的场景。\n> 结尾仍未知。/u);
  const instructions = await readFile(path.join(review, '评阅说明.txt'), 'utf8');
  assert.doesNotMatch([pairs, hardChecks, sheet, instructions].join('\n'), /recallOn|recallOff|drafts|解盲/u);
  assert(!(await readdir(review)).some(file => /评分表|解盲/u.test(file)));
  assert.equal(path.basename(path.dirname(key)), 'private');
});

test('阅历清单验证题面和独立稿件，并允许两份实际生成稿相同', async t => {
  const { input, output, manifest, writeManifest, run } = await fixture(t, true);
  const first = manifest.cases[0];
  const { prompt, recallOn, recallOff } = first;
  first.prompt = '   ';
  await writeManifest();
  await assert.rejects(run, /D03.*评阅题面/u);
  first.prompt = prompt;
  first.recallOff = recallOn;
  await writeManifest();
  await assert.rejects(run, /D03 需要两个独立稿件文件/u);
  assert.deepEqual(await readdir(output), []);
  first.recallOff = recallOff;
  await writeFile(path.join(input, recallOff), await readFile(path.join(input, recallOn)));
  await writeManifest();
  const { key } = JSON.parse((await run()).stdout);
  const { cases: decoded } = JSON.parse(await readFile(key, 'utf8'));
  assert.equal(decoded.D03.A.sha256, decoded.D03.B.sha256);
});
