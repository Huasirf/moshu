import { randomInt } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Each run has its own directory. The reader receives only A.txt and B.txt.
async function prepare([standard, persona, parent = '.']) {
  if (!standard || !persona || path.resolve(standard) === path.resolve(persona)) {
    throw new Error('用法：node author-core/blind.mjs 标准稿.txt 人格稿.txt [已存在的输出目录]');
  }
  const entries = [{ path: standard, writer: 'standard' }, { path: persona, writer: 'persona' }];
  for (const entry of entries) {
    const info = await stat(entry.path);
    if (!info.isFile() || info.size > 2_000_000) throw new Error('请选择 2 MB 以内的两份章节正文 TXT。');
    entry.text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(entry.path)).trim();
    if (!entry.text) throw new Error('候选正文为空。');
  }
  if (entries[0].text === entries[1].text) throw new Error('两份候选内容相同。');
  if (randomInt(2)) entries.reverse();
  const folder = await mkdtemp(path.join(path.resolve(parent), 'moshu-ab-'));
  const labels = ['A', 'B'];
  for (const [i, entry] of entries.entries()) {
    await writeFile(path.join(folder, labels[i] + '.txt'), entry.text + '\n', { flag: 'wx' });
  }
  const key = Object.fromEntries(entries.map((entry, i) => [labels[i], { writer: entry.writer, file: path.basename(entry.path) }]));
  await writeFile(path.join(folder, '解盲.json'), JSON.stringify(key, null, 2) + '\n', { flag: 'wx' });
  console.log(folder);
}

prepare(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
