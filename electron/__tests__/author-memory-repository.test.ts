import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthorMemoryRepository, type MemoryChange } from '../repositories/author-memory-repository';

const scope = (bookId: string | null = 'book-a') => ({ authorId: 'author-a', bookId });
const proposal = (sourceFingerprint: string, bookId: string | null = 'book-a') => ({
  ...scope(bookId),
  title: '纸船伏笔',
  text: '纸船伏笔在第三章和终章各回收一次。',
  kind: 'technique' as const,
  sourceLabel: '作者手记',
  sourceFingerprint,
});

describe('AuthorMemoryRepository', () => {
  let db: Database.Database;
  let repo: AuthorMemoryRepository;

  beforeEach(() => {
    db = new Database(':memory:');
    repo = new AuthorMemoryRepository(db);
  });

  afterEach(() => db.close());
  const change = (id: string, expectedRevision: number, action: MemoryChange['action'], extra: Partial<MemoryChange> = {}) =>
    repo.mutate(scope(), { id, expectedRevision, action, ...extra });

  it('同 fingerprint 在作用域内幂等，不同书互不干扰', () => {
    const first = repo.propose(proposal('same-fingerprint'));
    expect(first.status).toBe('candidate');
    const duplicate = repo.propose({ ...proposal('same-fingerprint'), title: '另一个标题', text: '另一段正文' });
    expect(duplicate).toEqual(first);
    const otherBook = repo.propose(proposal('same-fingerprint', 'book-b'));
    expect(otherBook.id).not.toBe(first.id);
    expect(repo.list(scope()).map(({ id }) => id)).toEqual([first.id]);
    expect(repo.list(scope('book-b')).map(({ id }) => id)).toEqual([otherBook.id]);
  });

  it('作者级检索仅在作者全局范围内命中，并隔离其他作者和书籍', () => {
    const global = repo.propose({ ...proposal('global', null), title: '叙述口吻', text: '叙述口吻保持清楚自然。' });
    const bookOnly = repo.propose({ ...proposal('book-only'), title: '叙述口吻', text: '叙述口吻适配本书。' });
    const anotherAuthor = repo.propose({
      ...proposal('another-author', null), authorId: 'author-b', title: '叙述口吻', text: '叙述口吻属于另一作者。',
    });
    for (const entry of [global, bookOnly, anotherAuthor]) {
      repo.mutate({ authorId: entry.authorId, bookId: entry.bookId }, {
        id: entry.id, expectedRevision: entry.revision, action: 'approve',
      });
    }

    expect(repo.search(scope(null), '叙述口吻').map(({ id }) => id)).toEqual([global.id]);
    expect(repo.search(scope('book-a'), '叙述口吻').map(({ id }) => id)).toEqual([bookOnly.id]);
    expect(repo.search({ authorId: 'author-b', bookId: null }, '叙述口吻').map(({ id }) => id)).toEqual([anotherAuthor.id]);
  });

  it('审议生效后可按中文搜索，禁用后不再显示', () => {
    const draft = repo.propose(proposal('search'));
    expect(repo.search(scope(), '纸船伏笔')).toHaveLength(0);
    const approved = change(draft.id, draft.revision, 'approve');
    expect(approved).not.toBeNull();
    expect(repo.search(scope(), '纸船伏笔').map(({ id }) => id)).toEqual([draft.id]);
    expect(repo.search(scope(null), '纸船伏笔')).toHaveLength(0);
    const disabled = change(draft.id, approved!.revision, 'disable');
    expect(disabled).not.toBeNull();
    expect(repo.search(scope(), '纸船伏笔')).toHaveLength(0);
    expect(repo.list(scope()).map(({ id }) => id)).toEqual([draft.id]);
  });

  it('CAS 拒绝旧修订，编辑后重建保持幂等', () => {
    const draft = repo.propose(proposal('edit'));
    const edited = change(draft.id, draft.revision, 'edit', {
      patch: { title: '纸船伏笔（改）', text: '纸船伏笔在终章回收。' },
    });
    expect(edited).not.toBeNull();
    expect(() => change(draft.id, draft.revision, 'approve')).toThrow(/AUTHOR_MEMORY_REVISION_CONFLICT/);
    expect(repo.list(scope())).toHaveLength(1);
    const approved = change(draft.id, edited!.revision, 'approve');
    expect(approved?.status).toBe('effective');
    expect(repo.rebuild()).toBe(1);
    expect(repo.rebuild()).toBe(1);
    expect(repo.search(scope(), '纸船伏笔').map(({ id }) => id)).toEqual([draft.id]);
  });

  it('重建索引时清除停用记录的残留索引项', () => {
    const draft = repo.propose(proposal('stale-index'));
    const approved = change(draft.id, draft.revision, 'approve');
    const disabled = change(draft.id, approved!.revision, 'disable');
    expect(disabled?.status).toBe('disabled');

    db.prepare('INSERT INTO author_memory_fts (memoryId, tokens) VALUES (?, ?)').run(draft.id, '纸船伏笔');
    expect(repo.search(scope(), '纸船伏笔')).toHaveLength(0);
    expect(repo.rebuild()).toBe(0);
    expect(repo.search(scope(), '纸船伏笔')).toHaveLength(0);
    expect(db.prepare('SELECT memoryId FROM author_memory_fts').all()).toEqual([]);
  });

  it('删除保留 tombstone，清除正文与来源并擦除历史 reason，重建不召回', () => {
    const draft = repo.propose({ ...proposal('delete'), sourceRef: 'note://42' });
    const approved = change(draft.id, draft.revision, 'approve', { reason: '审阅通过' });
    const deleted = change(draft.id, approved!.revision, 'delete', { reason: '作者撤销' });
    expect(deleted).not.toBeNull();
    const tombstone = repo.list(scope()).find(({ id }) => id === draft.id);
    expect(tombstone).toBeDefined();
    expect(tombstone?.text).toBeFalsy();
    expect(tombstone?.sourceRef).toBeFalsy();
    const history = repo.history(scope(), draft.id);
    expect(history.length).toBeGreaterThanOrEqual(3);
    expect(history.every(({ reason }) => !reason)).toBe(true);
    expect(repo.historyPage(scope(), { id: draft.id }).items).toEqual([
      { revision: 3, action: 'delete', at: deleted?.updatedAt, reason: null, snapshot: null, restoredFromRevision: null },
      { revision: 2, action: 'approve', at: approved?.updatedAt, reason: null, snapshot: null, restoredFromRevision: null },
      { revision: 1, action: 'propose', at: draft.updatedAt, reason: null, snapshot: null, restoredFromRevision: null },
    ]);
    expect(db.prepare('SELECT snapshotJson FROM author_memory_revisions WHERE memoryId = ?').all(draft.id))
      .toEqual([{ snapshotJson: null }, { snapshotJson: null }, { snapshotJson: null }]);
    expect(repo.rebuild()).toBe(0);
    expect(repo.search(scope(), '纸船伏笔')).toHaveLength(0);

    const copy = new Database(db.serialize());
    try {
      const reopened = new AuthorMemoryRepository(copy);
      expect(reopened.rebuild()).toBe(0);
      expect(reopened.search(scope(), '纸船伏笔')).toEqual([]);
      expect(reopened.historyPage(scope(), { id: draft.id }).items.every(item => !item.reason && !item.snapshot)).toBe(true);
    } finally {
      copy.close();
    }
  });

  it('试学审批幂等并保留拒绝决定，已删除的来源指纹不可重新导入', () => {
    const fingerprint = 'a'.repeat(64);
    const candidate = repo.proposeTrial({
      ...scope(), title: '动作与结果', text: '关键动作后紧接它改变的结果。', kind: 'technique',
      sourceLabel: '桌面样本', sourceRef: 'sha256:abc · L10-20', useWhen: '选择改变',
      counterexample: '例行动作一句带过', sourceFingerprint: 'unused-by-trial-import',
    }, fingerprint);
    expect(repo.reviewTrial({ trialId: candidate.id, ...scope(), trialRevision: candidate.revision,
      fingerprint, decision: 'approve', formalMemoryId: candidate.id })).toMatchObject({ repeated: false });
    expect(repo.reviewTrial({ trialId: candidate.id, ...scope(), trialRevision: candidate.revision,
      fingerprint, decision: 'approve', formalMemoryId: candidate.id })).toMatchObject({ repeated: true });
    expect(() => repo.reviewTrial({ trialId: candidate.id, ...scope(), trialRevision: candidate.revision + 1,
      fingerprint, decision: 'approve', formalMemoryId: candidate.id })).toThrow('AUTHOR_STYLE_TRIAL_REVISION_CONFLICT');
    const accepted = repo.list(scope()).find(item => item.id === candidate.id)!;
    expect(change(accepted.id, accepted.revision, 'delete')).toMatchObject({ status: 'deleted' });
    expect(() => repo.proposeTrial({
      ...scope(), title: candidate.title, text: candidate.text, kind: candidate.kind,
      sourceLabel: candidate.sourceLabel, sourceRef: candidate.sourceRef ?? undefined,
      useWhen: candidate.useWhen ?? undefined, counterexample: candidate.counterexample ?? undefined,
      sourceFingerprint: 'unused-by-trial-import',
    }, fingerprint)).toThrow('AUTHOR_MEMORY_FINGERPRINT_DELETED');
    expect(() => repo.reviewTrial({ trialId: candidate.id, ...scope(), trialRevision: candidate.revision,
      fingerprint, decision: 'reject' })).toThrow('AUTHOR_STYLE_TRIAL_ALREADY_REVIEWED');

    const rejected = repo.proposeTrial({
      ...scope(), title: '节奏停顿', text: '变化前停一下。', kind: 'technique',
      sourceLabel: '桌面样本', sourceFingerprint: 'unused-reject',
    }, 'b'.repeat(64));
    expect(repo.reviewTrial({ trialId: rejected.id, ...scope(), trialRevision: rejected.revision,
      fingerprint: 'b'.repeat(64), decision: 'reject' })).toMatchObject({ decision: 'reject', repeated: false });
    expect(repo.reviewTrial({ trialId: rejected.id, ...scope(), trialRevision: rejected.revision,
      fingerprint: 'b'.repeat(64), decision: 'reject' })).toMatchObject({ decision: 'reject', repeated: true });
    expect(() => repo.reviewTrial({ trialId: rejected.id, ...scope(), trialRevision: rejected.revision,
      fingerprint: 'b'.repeat(64), decision: 'approve' })).toThrow('AUTHOR_STYLE_TRIAL_ALREADY_REVIEWED');
  });

  it('审计可分页查看修改理由和当时内容，已知条目 ID 仍不能跨作用域读取', () => {
    const draft = repo.propose({ ...proposal('history'), sourceRef: 'note://42', useWhen: '结尾', counterexample: '开篇' });
    const edited = change(draft.id, draft.revision, 'edit', {
      patch: { title: '纸船回收', text: '纸船只在终章回收。' }, reason: '控制重复',
    });
    const approved = change(draft.id, edited!.revision, 'approve');
    const first = repo.historyPage(scope(), { id: draft.id, limit: 2 });
    expect(first.nextBeforeRevision).toBe(2);
    expect(first.items).toMatchObject([
      { revision: approved?.revision, action: 'approve', snapshot: { status: 'effective' } },
      { revision: 2, action: 'edit', reason: '控制重复', snapshot: { title: '纸船回收', text: '纸船只在终章回收。' } },
    ]);
    expect(repo.historyPage(scope(), { id: draft.id, limit: 2, beforeRevision: first.nextBeforeRevision! })).toEqual({
      nextBeforeRevision: null,
      items: [{ revision: 1, at: draft.createdAt, action: 'propose', reason: null, restoredFromRevision: null, snapshot: {
        title: draft.title, text: draft.text, status: 'candidate', kind: 'technique',
        sourceRef: 'note://42', sourceLabel: '作者手记', useWhen: '结尾', counterexample: '开篇',
      } }],
    });
    for (const wrongScope of [scope(null), scope('book-b'), { ...scope(), authorId: 'author-b' }]) {
      expect(repo.historyPage(wrongScope, { id: draft.id })).toEqual({ items: [], nextBeforeRevision: null });
    }
    expect(() => repo.historyPage(scope(), { id: draft.id, limit: 51 })).toThrow('AUTHOR_MEMORY_INVALID_HISTORY');
    expect(() => repo.historyPage(scope(), { id: draft.id, beforeRevision: 1.5 })).toThrow('AUTHOR_MEMORY_INVALID_HISTORY');
  });

  it('旧库升级保留审计和最后已知内容，早期内容缺失时保持为空', () => {
    const draft = repo.propose(proposal('legacy'));
    const edited = change(draft.id, draft.revision, 'edit', { patch: { text: '旧库最后所知正文' }, reason: '旧库原因' });
    db.exec('ALTER TABLE author_memory_revisions DROP COLUMN snapshotJson');
    db.exec('ALTER TABLE author_memory_revisions DROP COLUMN restoredFromRevision');

    repo = new AuthorMemoryRepository(db);
    repo = new AuthorMemoryRepository(db);
    const initial = repo.historyPage(scope(), { id: draft.id });
    expect(initial.items).toMatchObject([
      { revision: 2, reason: '旧库原因', snapshot: { text: '旧库最后所知正文' } },
      { revision: 1, snapshot: null },
    ]);
    expect(() => repo.restoreRevision(scope(), { id: draft.id, expectedRevision: 2, fromRevision: 1 }))
      .toThrow('AUTHOR_MEMORY_HISTORY_UNAVAILABLE');
    change(draft.id, edited!.revision, 'edit', { patch: { text: '升级后修订正文' } });
    expect(repo.historyPage(scope(), { id: draft.id }).items).toMatchObject([
      { revision: 3, snapshot: { text: '升级后修订正文' } },
      { revision: 2, snapshot: { text: '旧库最后所知正文' } },
      { revision: 1, snapshot: null },
    ]);
  });

  it('采用历史内容追加新修订，保留条目的当前生效状态和作用域', () => {
    const draft = repo.propose({ ...proposal('restore'), sourceRef: 'note://original' });
    const edited = change(draft.id, draft.revision, 'edit', { patch: { text: '改写另一句话', sourceRef: 'note://edit' } });
    const approved = change(draft.id, edited!.revision, 'approve');
    const request = { id: draft.id, expectedRevision: approved!.revision, fromRevision: 1 };
    expect(repo.restoreRevision(scope('book-b'), request)).toBeNull();
    const restored = repo.restoreRevision(scope(), request);
    expect(restored).toMatchObject({ revision: 4, text: draft.text, sourceRef: 'note://original', status: 'effective' });
    expect(repo.historyPage(scope(), { id: draft.id }).items[0]).toMatchObject({
      revision: 4, action: 'restore', restoredFromRevision: 1, snapshot: { status: 'effective', text: draft.text },
    });
    expect(repo.search(scope(), '纸船伏笔').map(({ id }) => id)).toEqual([draft.id]);
    expect(() => repo.restoreRevision(scope(), request)).toThrow('AUTHOR_MEMORY_REVISION_CONFLICT');

    const disabled = change(draft.id, restored!.revision, 'disable');
    const disabledRestored = repo.restoreRevision(scope(), { ...request, expectedRevision: disabled!.revision, fromRevision: 2 });
    expect(disabledRestored).toMatchObject({ revision: 6, text: edited!.text, status: 'disabled' });
    expect(repo.search(scope(), '改写另一句话')).toEqual([]);

    const deleted = change(draft.id, disabledRestored!.revision, 'delete');
    expect(() => repo.restoreRevision(scope(), { ...request, expectedRevision: deleted!.revision })).toThrow('AUTHOR_MEMORY_INVALID_TRANSITION');
    expect(repo.historyPage(scope(), { id: draft.id }).items.every(item => !item.snapshot)).toBe(true);
  });
});
