'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {counts,select,Session,normalize}=require('./dist/exam-core.js');
const VocatDB=require('./dist/db-core.js');
const rows=[
 {id:'a',word:'personnel',meaning:'직원',familiar:-1},
 {id:'b',word:'conduct',meaning:'수행하다',familiar:0},
 {id:'c',word:'look after',meaning:'돌보다',familiar:1},
 {id:'d',word:'',meaning:'빈 단어',familiar:0},
 {id:'e',word:'empty',meaning:' ',familiar:0}
];
test('filters three familiarity states and excludes incomplete entries',()=>{
 assert.deepEqual(counts(rows),{all:3,'-1':1,'0':1,'1':1});
 assert.deepEqual(select(rows,'-1').map(r=>r.id),['a']);
 assert.deepEqual(select(rows,'0').map(r=>r.id),['b']);
 assert.deepEqual(select(rows,'1').map(r=>r.id),['c']);
});
test('answer once; case, spacing, skip, next, wrong-only retry',()=>{
 const session=new Session(rows,'all',()=>.999);
 assert.equal(session.current.word,'personnel');
 assert.equal(session.next(),false);
 assert.equal(session.answer(''),null);
 assert.equal(session.answer(' PERSONNEL ').correct,true);
 assert.equal(session.answer('wrong'),null);
 assert.equal(session.next(),true);
 assert.equal(session.answer('',true).correct,false);
 assert.equal(session.next(),true);
 assert.equal(session.answer('LOOK   AFTER').correct,true);
 assert.equal(session.next(),true);
 assert.equal(session.done,true);
 assert.equal(session.correctCount,2);
 assert.equal(session.wrong.length,1);
 assert.equal(new Session(session.wrong.map(r=>r.question)).current.word,'conduct');
 assert.equal(normalize('  Ａ  Ｂ '),'a b');
 assert.equal(new Session(rows,'1').answer('look').correct,false);
});
test('SQL quiz read uses selected book and excludes deleted words',()=>{
 const model=Object.create(VocatDB.prototype);
 model.rows=(sql,params)=>{assert.match(sql,/SELECT id,word,meaning,familiar FROM Corpus/);assert.match(sql,/vocabularyId=\?/);assert.match(sql,/COALESCE\(isDeleted,0\)=0/);assert.deepEqual(params,['book-one']);return rows.slice(0,3);};
 assert.equal(model.quizWords('book-one').length,3);
});


test('duplicate English words get two-letter hints even with different meanings or filtered states', () => {
 const source = [
  {id:'a', word:' Conduct ', meaning:'수행하다', familiar:-1},
  {id:'b', word:'ＣＯＮＤＵＣＴ', meaning:'행동', familiar:1},
  {id:'c', word:'personnel', meaning:'직원', familiar:-1},
  {id:'d', word:'staff', meaning:'직원', familiar:0},
  {id:'e', word:'personnel', meaning:' ', familiar:1},
 ];
 const before = JSON.stringify(source);
 const session = new Session(source, '-1', () => .999);
 assert.equal(session.current.hint, 'co');
 assert.equal(session.answer('co').correct, false);
 session.next();
 assert.equal(session.current.hint, '');
 assert.equal(JSON.stringify(source), before);
 const retry = new Session([session.wrong[0].question], 'all', () => .999, source);
 assert.equal(retry.current.hint, 'co');
 assert.equal(retry.answer('conduct').correct, true);
});
test('hints expose only up to two alphabet letters, not punctuation or the rest of the answer', () => {
 for (const [word, hint] of [["'re-enter",'re'],['look after','lo'],['A','a'],['123','']]) {
  const source = [{word,meaning:'뜻',familiar:0},{word,meaning:'다른 뜻',familiar:1}];
  const session = new Session(source, 'all', () => .999);
  assert.equal(session.current.hint, hint);
  assert.equal(session.questions[1].hint, hint);
 }
});
