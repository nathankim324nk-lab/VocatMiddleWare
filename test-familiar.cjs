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
  INSERT INTO Corpus VALUES('a', 'book', 'alpha', '첫째', -1, 0, 'schedule', 'old', 'created', '발음', '예문');
  INSERT INTO Corpus VALUES('b', 'book', 'beta', '둘째', 0, 0, 'schedule', 'old', 'created', NULL, NULL);
  INSERT INTO Corpus VALUES('c', 'book', 'gamma', '셋째', 1, 0, 'schedule', 'old', 'created', NULL, NULL);
  INSERT INTO Corpus VALUES('deleted', 'book', 'gone', '삭제', 1, 1, 'schedule', 'old', 'created', NULL, NULL);
  INSERT INTO Corpus VALUES('other-word', 'other', 'other', '다른 단어장', 1, 0, 'schedule', 'old', 'created', NULL, NULL);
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
