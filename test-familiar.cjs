'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const initSqlJs = require('./dist/vendor/sql-wasm.js');
const VocatDB = require('./dist/db-core.js');
const VocatExam = require('./dist/exam-core.js');
const sqlReady = initSqlJs({ locateFile: file => path.join(__dirname, 'dist/vendor', file) });
async function fixture() {
 const SQL = await sqlReady;
 const db = new SQL.Database();
 db.run(`
  CREATE TABLE Vocabulary(id TEXT PRIMARY KEY, name TEXT, total INTEGER, nFamiliar INTEGER,
   nUnfamiliar INTEGER, isDeleted INTEGER DEFAULT 0, updatedAt TEXT);
  CREATE TABLE Corpus(id TEXT PRIMARY KEY, vocabularyId TEXT NOT NULL, word TEXT, meaning TEXT,
   familiar INTEGER NOT NULL DEFAULT 0, isDeleted INTEGER DEFAULT 0,
   scheduledAt TEXT NOT NULL, updatedAt TEXT NOT NULL, createdAt TEXT NOT NULL,
   pronunciation TEXT, exampleSentence TEXT);
  CREATE TABLE QuizDetail(id TEXT PRIMARY KEY, corpusId TEXT, isCorrect INTEGER);
  INSERT INTO Vocabulary VALUES('book', 'Test', 3, 1, 1, 0, 'old');
  INSERT INTO Vocabulary VALUES('other', 'Other', 1, 1, 0, 0, 'old');
  INSERT INTO Corpus VALUES('a', 'book', 'alpha', '첫째', -1, 0, 'schedule', 'old', '2000-01-01 00:00:00.000Z', '발음', '예문');
  INSERT INTO Corpus VALUES('b', 'book', 'beta', '둘째', 0, 0, 'schedule', 'old', '2000-01-01 00:00:00.000Z', NULL, NULL);
  INSERT INTO Corpus VALUES('c', 'book', 'gamma', '셋째', 1, 0, 'schedule', 'old', '2000-01-01 00:00:00.000Z', NULL, NULL);
  INSERT INTO Corpus VALUES('deleted', 'book', 'gone', '삭제', 1, 1, 'schedule', 'old', '2000-01-01 00:00:00.000Z', NULL, NULL);
  INSERT INTO Corpus VALUES('other-word', 'other', 'other', '다른 단어장', 1, 0, 'schedule', 'old', '2000-01-01 00:00:00.000Z', NULL, NULL);
  INSERT INTO QuizDetail VALUES('quiz', 'a', 1);
 `);
 const bytes = db.export();
 db.close();
 return { SQL, editor: new VocatDB(SQL, bytes) };
}
function stats(editor) {
 return editor.rows('SELECT total, nFamiliar, nUnfamiliar FROM Vocabulary WHERE id = ?', ['book'])[0];
}
test('all three states persist through export and reopening with consistent counters', async () => {
 const { SQL, editor } = await fixture();
 const before = editor.rows('SELECT * FROM Corpus WHERE id = ?', ['a'])[0];
 try {
  for (const state of [0, 1, -1, 1]) {
   editor.setFamiliar('a', 'book', state);
   const reopened = new VocatDB(SQL, editor.export());
   try {
    assert.equal(reopened.words('book').find(word => word.id === 'a').familiar, state);
    assert.deepEqual(stats(reopened), { total: 3, nFamiliar: 1 + Number(state === 1), nUnfamiliar: Number(state === -1) });
    const after = reopened.rows('SELECT * FROM Corpus WHERE id = ?', ['a'])[0];
    for (const key of Object.keys(before).filter(key => !['familiar', 'updatedAt'].includes(key))) {
     assert.equal(after[key], before[key]);
    }
    assert.deepEqual(reopened.rows('SELECT * FROM QuizDetail'), [{ id: 'quiz', corpusId: 'a', isCorrect: 1 }]);
    assert.equal(reopened.rows('SELECT nFamiliar FROM Vocabulary WHERE id = ?', ['other'])[0].nFamiliar, 1);
    const examCounts = VocatExam.counts(reopened.quizWords('book'));
    assert.equal(examCounts['1'], 1 + Number(state === 1));
    assert.equal(examCounts['-1'], Number(state === -1));
   } finally { reopened.close(); }
  }
 } finally { editor.close(); }
});
test('save preserves omitted state and supports classified new words; deletion and undo recount', async () => {
 const { editor } = await fixture();
 try {
  editor.save({ id: 'a', book: 'book', word: 'edited', meaning: '수정' });
  assert.equal(editor.words('book').find(word => word.id === 'a').familiar, -1);
  const id = editor.save({ book: 'book', word: 'new', meaning: '새 단어', familiar: 1 });
  assert.deepEqual(stats(editor), { total: 4, nFamiliar: 2, nUnfamiliar: 1 });
  editor.setDeleted('a', 'book');
  assert.deepEqual(stats(editor), { total: 3, nFamiliar: 2, nUnfamiliar: 0 });
  editor.setDeleted('a', 'book', false);
  assert.deepEqual(stats(editor), { total: 4, nFamiliar: 2, nUnfamiliar: 1 });
  editor.setDeleted(id, 'book');
  assert.deepEqual(stats(editor), { total: 3, nFamiliar: 1, nUnfamiliar: 1 });
  editor.save({ id: 'a', book: 'book', word: 'edited', meaning: '수정', familiar: 0 });
  assert.deepEqual(stats(editor), { total: 3, nFamiliar: 1, nUnfamiliar: 0 });
 } finally { editor.close(); }
});
test('invalid, missing, deleted and wrong-book operations fail without writes; statistics failures roll back', async () => {
 const { editor } = await fixture();
 try {
  const before = editor.rows('SELECT * FROM Corpus ORDER BY id');
  for (const state of [2, -2, null, '1', '', NaN, Infinity, 0.5]) {
   assert.throws(() => editor.setFamiliar('a', 'book', state));
   assert.throws(() => editor.save({ id: 'a', book: 'book', word: 'bad', meaning: 'bad', familiar: state }));
  }
  for (const [id, book] of [['missing', 'book'], ['a', 'other'], ['deleted', 'book']]) {
   assert.throws(() => editor.setFamiliar(id, book, 0));
  }
  assert.deepEqual(editor.rows('SELECT * FROM Corpus ORDER BY id'), before);
  editor.db.run("CREATE TRIGGER fail_stats BEFORE UPDATE ON Vocabulary BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  assert.throws(() => editor.setFamiliar('a', 'book', 1));
  assert.throws(() => editor.save({ book: 'book', word: 'new', meaning: '새 단어', familiar: 1 }));
  assert.throws(() => editor.setDeleted('a', 'book'));
  assert.deepEqual(editor.rows('SELECT * FROM Corpus ORDER BY id'), before);
  assert.deepEqual(stats(editor), { total: 3, nFamiliar: 1, nUnfamiliar: 1 });
 } finally { editor.close(); }
});


test('reference import creates a new unfamiliar record with notes, preserving source and other target words', async () => {
 const { editor: source } = await fixture();
 const { SQL, editor: target } = await fixture();
 try {
  source.db.run('ALTER TABLE Corpus ADD COLUMN desc TEXT');
  target.db.run('ALTER TABLE Corpus ADD COLUMN desc TEXT');
  source.db.run("UPDATE Corpus SET familiar=1,desc='원본 분류: 빈출단어 / DAY01' WHERE id='a'");
  const sourceBefore = source.rows('SELECT * FROM Corpus ORDER BY id');
  const existingTarget = target.rows("SELECT * FROM Corpus WHERE id='other-word'")[0];
  const result = target.importWord({source, sourceBook:'book', id:'a', book:'other'});
  assert.equal(result.added, true);
  assert.notEqual(result.id, 'a');
  assert.equal(result.familiar, -1);
  const imported = target.rows('SELECT * FROM Corpus WHERE id=?',[result.id])[0];
  assert.equal(imported.word, 'alpha');
  assert.equal(imported.meaning, '첫째');
  assert.equal(imported.familiar, -1);
  assert.equal(imported.vocabularyId, 'other');
  assert.equal(imported.desc, '원본 분류: 빈출단어 / DAY01');
  assert.deepEqual(source.rows('SELECT * FROM Corpus ORDER BY id'), sourceBefore);
  assert.deepEqual(target.rows("SELECT * FROM Corpus WHERE id='other-word'")[0], existingTarget);
  const reopened = new VocatDB(SQL, target.export());
  try {
   assert.deepEqual(reopened.rows("SELECT total,nFamiliar,nUnfamiliar FROM Vocabulary WHERE id='other'")[0],{total:2,nFamiliar:1,nUnfamiliar:1});
   assert.equal(reopened.words('other').find(word=>word.id===result.id).familiar,-1);
  } finally { reopened.close(); }
 } finally { source.close(); target.close(); }
});

test('reference repeated import skips duplicates and preserves their learned state', async () => {
 const { editor: source } = await fixture();
 const { editor: target } = await fixture();
 try {
  const request={source,sourceBook:'book',id:'a',book:'other'};
  const first=target.importWord(request);
  target.save({id:first.id,book:'other',word:' ALPHA ',meaning:'첫째',familiar:1});
  const before=target.rows('SELECT * FROM Corpus ORDER BY id');
  const duplicate=target.importWord(request);
  assert.equal(duplicate.added,false);
  assert.equal(duplicate.id,first.id);
  assert.equal(duplicate.familiar,1);
  assert.deepEqual(target.rows('SELECT * FROM Corpus ORDER BY id'),before);
  // The same word in another destination book is allowed.
  const another=target.importWord({source,sourceBook:'book',id:'a',book:'book'});
  assert.equal(another.added,false); // Existing alpha in the original destination book.
 } finally { source.close(); target.close(); }
});

test('reference imports validate both books and roll back on statistics or note failures', async () => {
 const { editor: source } = await fixture();
 const { editor: target } = await fixture();
 try {
  const before=target.rows('SELECT * FROM Corpus ORDER BY id');
  for (const request of [
   {source,sourceBook:'book',id:'deleted',book:'other'},
   {source,sourceBook:'other',id:'a',book:'other'},
   {source,sourceBook:'book',id:'a',book:'missing'},
   {source:target,sourceBook:'book',id:'a',book:'other'}
  ]) assert.throws(()=>target.importWord(request));
  target.db.run("CREATE TRIGGER fail_import BEFORE UPDATE ON Vocabulary BEGIN SELECT RAISE(ABORT,'failure'); END");
  assert.throws(()=>target.importWord({source,sourceBook:'book',id:'a',book:'other'}));
  assert.deepEqual(target.rows('SELECT * FROM Corpus ORDER BY id'),before);
  target.db.run('DROP TRIGGER fail_import');
  source.db.run('ALTER TABLE Corpus ADD COLUMN desc TEXT');
  source.db.run("UPDATE Corpus SET desc='source note' WHERE id='a'");
  assert.throws(()=>target.importWord({source,sourceBook:'book',id:'a',book:'other'}));
  assert.deepEqual(target.rows('SELECT * FROM Corpus ORDER BY id'),before);
 } finally { source.close(); target.close(); }
});

async function duplicateFixture() {
 const result = await fixture();
 const { editor } = result;
 editor.db.run('ALTER TABLE Corpus ADD COLUMN desc TEXT');
 editor.db.run("UPDATE Corpus SET desc = '기존 메모' WHERE id = 'a'");
 editor.save({ book: 'book', word: ' ALPHA ', meaning: '첫째', familiar: 1, description: '새 메모' });
 const duplicate = editor.words('book').find(entry => entry.id !== 'a' && entry.word === 'ALPHA');
 editor.db.run('UPDATE Corpus SET pronunciation = ?, exampleSentence = ? WHERE id = ?', ['다른 발음', '다른 예문', duplicate.id]);
 editor.db.run('INSERT INTO QuizDetail VALUES(?, ?, ?)', ['duplicate-quiz', duplicate.id, 0]);
 return { ...result, duplicate };
}
test('duplicate merge normalizes text, merges notes and states, preserves IDs/history/unknown data and exports', async () => {
 const { editor, SQL, duplicate } = await duplicateFixture();
 try {
  editor.db.run('ALTER TABLE Corpus ADD COLUMN customData TEXT');
  editor.db.run("UPDATE Corpus SET customData = 'custom-' || id");
  const before = editor.rows('SELECT * FROM Corpus ORDER BY id');
  const quizzes = editor.rows('SELECT * FROM QuizDetail ORDER BY id');
  const preview = editor.duplicateGroups('book');
  assert.equal(preview.length, 1);
  assert.equal(preview[0].familiar, -1);
  const receipt = editor.mergeDuplicates('book', preview);
  assert.equal(receipt.removed, 1);
  assert.equal(editor.words('book').length, 3);
  const keep = editor.rows("SELECT * FROM Corpus WHERE id = 'a'")[0];
  assert.equal(keep.familiar, -1);
  assert.equal(keep.desc, '기존 메모\n새 메모');
  assert.equal(keep.exampleSentence, '예문\n다른 예문');
  assert.equal(keep.pronunciation, '발음\n다른 발음');
  assert.equal(keep.scheduledAt, 'schedule');
  assert.equal(keep.customData, 'custom-a');
  assert.equal(editor.rows('SELECT isDeleted FROM Corpus WHERE id = ?', [duplicate.id])[0].isDeleted, 1);
  assert.deepEqual(editor.rows('SELECT * FROM QuizDetail ORDER BY id'), quizzes);
  assert.deepEqual(stats(editor), { total: 3, nFamiliar: 1, nUnfamiliar: 1 });
  const reopened = new VocatDB(SQL, editor.export());
  try {
   assert.equal(reopened.duplicateGroups('book').length, 0);
   assert.deepEqual(reopened.rows('SELECT * FROM Corpus ORDER BY id'), editor.rows('SELECT * FROM Corpus ORDER BY id'));
   reopened.undoDuplicateMerge(receipt);
   assert.deepEqual(reopened.rows('SELECT * FROM Corpus ORDER BY id'), before);
   assert.equal(reopened.duplicateGroups('book').length, 1);
   assert.deepEqual(stats(reopened), { total: 4, nFamiliar: 2, nUnfamiliar: 1 });
  } finally { reopened.close(); }
 } finally { editor.close(); }
});
test('merge respects book boundaries, different meanings, deleted or incomplete words and state precedence', async () => {
 const { editor } = await fixture();
 try {
  editor.save({ book: 'book', word: 'alpha', meaning: '다른 뜻', familiar: 1 });
  editor.save({ book: 'other', word: 'alpha', meaning: '첫째', familiar: 1 });
  editor.db.run("UPDATE Corpus SET word = 'alpha', meaning = '첫째' WHERE id = 'deleted'");
  editor.db.run("UPDATE Corpus SET word = ' ' WHERE id = 'b'");
  assert.equal(editor.duplicateGroups('book').length, 0);
  assert.throws(() => editor.duplicateGroups('missing'));
  assert.throws(() => editor.mergeDuplicates('book', []), /없습니다/);
  editor.save({ book: 'book', word: 'ＧＡＭＭＡ', meaning: '셋째', familiar: 1 });
  let groups = editor.duplicateGroups('book');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].familiar, 1);
  editor.save({ book: 'book', word: 'gamma', meaning: '셋째', familiar: 0 });
  groups = editor.duplicateGroups('book');
  assert.equal(groups[0].familiar, 0);
  const other = editor.rows("SELECT * FROM Corpus WHERE vocabularyId = 'other'");
  editor.mergeDuplicates('book', groups);
  assert.deepEqual(editor.rows("SELECT * FROM Corpus WHERE vocabularyId = 'other'"), other);
  assert.equal(editor.words('book').find(entry => entry.word === 'gamma').familiar, 0);
 } finally { editor.close(); }
});
test('stale previews and undo after later edits fail without losing later changes', async () => {
 const { editor } = await duplicateFixture();
 try {
  const preview = editor.duplicateGroups('book');
  editor.setFamiliar('a', 'book', 0);
  const changed = editor.rows('SELECT * FROM Corpus');
  assert.throws(() => editor.mergeDuplicates('book', preview), /변경/);
  assert.deepEqual(editor.rows('SELECT * FROM Corpus'), changed);
  const receipt = editor.mergeDuplicates('book', editor.duplicateGroups('book'));
  editor.save({ id: 'a', book: 'book', word: 'alpha', meaning: '나중에 수정', familiar: 1 });
  const later = editor.rows('SELECT * FROM Corpus');
  assert.throws(() => editor.undoDuplicateMerge(receipt), /이후에 수정/);
  assert.deepEqual(editor.rows('SELECT * FROM Corpus'), later);
 } finally { editor.close(); }
});
test('merge and undo both roll back every affected row when updating statistics fails', async () => {
 const { editor } = await duplicateFixture();
 try {
  const before = editor.rows('SELECT * FROM Corpus ORDER BY id');
  const beforeStats = stats(editor);
  const original = editor.updateBookStats;
  editor.updateBookStats = () => { throw Error('forced failure'); };
  assert.throws(() => editor.mergeDuplicates('book', editor.duplicateGroups('book')), /forced/);
  assert.deepEqual(editor.rows('SELECT * FROM Corpus ORDER BY id'), before);
  assert.deepEqual(stats(editor), beforeStats);
  editor.updateBookStats = original;
  const receipt = editor.mergeDuplicates('book', editor.duplicateGroups('book'));
  const merged = editor.rows('SELECT * FROM Corpus ORDER BY id');
  const mergedStats = stats(editor);
  editor.updateBookStats = () => { throw Error('forced undo failure'); };
  assert.throws(() => editor.undoDuplicateMerge(receipt), /forced/);
  assert.deepEqual(editor.rows('SELECT * FROM Corpus ORDER BY id'), merged);
  assert.deepEqual(stats(editor), mergedStats);
 } finally { editor.close(); }
});
