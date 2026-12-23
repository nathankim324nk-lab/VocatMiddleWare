'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),os=require('node:os');
const html=fs.readFileSync(path.join(__dirname,'dist/index.html'),'utf8'),app=fs.readFileSync(path.join(__dirname,'dist/app.js'),'utf8'),core=fs.readFileSync(path.join(__dirname,'dist/exam-core.js'),'utf8');
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
function setup({config={},saved={},user={email:'test@example.com',email_verified:true},pref='on'}={}){
 const storage=new Map([['vocat-drive-config-v1',JSON.stringify(saved)],['vocat-keyboard-shortcuts-v1',pref]]);
 const doc={listeners:{},addEventListener(n,fn){this.listeners[n]=fn;},querySelectorAll(){return [];},createElement(tag){return new El(tag);}};
 class El{
  constructor(id){this.id=id;this.children=[];this.value='';this.textContent='';this.hidden=false;this.disabled=false;this.dataset={};this.listeners={};this.isConnected=true;this.className='';}
  append(...n){this.children.push(...n);} replaceChildren(...n){this.children=n;} setAttribute(){} addEventListener(n,fn){this.listeners[n]=fn;}
  focus(){doc.activeElement=this;} click(){if(!this.disabled&&!this.hidden)this.onclick?.();} reset(){} showModal(){this.open=true;} close(){this.open=false;this.listeners.close?.();}
  querySelectorAll(){return this.children.flatMap(row=>row.children.at(-1)?.children?.slice(0,1)||[]);} querySelector(){return this;}
  checkValidity(){return true;} closest(){return ['word','meaning','search','book','exam-answer','familiar','reference-day','reference-target'].includes(this.id)?this:null;}
  matches(){return this.className==='icon';} get selectedOptions(){return this.children.filter(n=>n.value===this.value);}
 }
 const els=Object.fromEntries(ids.map(id=>[id,new El(id)]));doc.getElementById=id=>els[id];
 els.book.append(Object.assign(new El('option'),{value:'one',textContent:'Test'}));els.book.value='one';
 let oauth,logins=0;
 const ctx={console,document:doc,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},initSqlJs:()=>Promise.resolve({}),confirm:()=>true,location:{protocol:'https:'},VOCAT_DRIVE_CONFIG:config,AbortSignal,fetch:async()=>({ok:true,json:async()=>user}),google:{accounts:{oauth2:{initTokenClient(opts){oauth=opts;return {requestAccessToken(){logins++;}};},hasGrantedAllScopes:()=>true}}}};
 ctx.window=ctx;ctx.addEventListener=()=>{};vm.createContext(ctx);vm.runInContext(core,ctx);vm.runInContext(app,ctx);
 function key(key,target=doc.activeElement||els['keyboard-help'],extra={}){let prevented=false;doc.listeners.keydown({key,target,preventDefault(){prevented=true;},...extra});return prevented;}
 function load(){vm.runInContext("model={quizWords:()=>[{id:'a',word:'personnel',meaning:'직원',familiar:-1}],words:()=>[{id:'a',word:'personnel',meaning:'직원'}]};render()",ctx);}
 return {els,doc,ctx,key,load,storage,get oauth(){return oauth},get logins(){return logins}};
}
test('keyboard navigation, input protection, IME, opt-out and exam',()=>{
 const s=setup();s.load();const {els,doc,key}=s;assert.equal(key('/'),true);assert.equal(doc.activeElement,els.search);
 assert.equal(key('t'),false);assert.equal(key('Escape'),true);assert.equal(doc.activeElement,els['keyboard-help']);
 assert.equal(key('n'),true);assert.equal(doc.activeElement,els.word);assert.equal(key('Enter',els.word,{isComposing:true}),false);
 assert.equal(key('Enter'),true);assert.equal(doc.activeElement,els.meaning);
 els.search.focus();assert.equal(key('ArrowDown'),true);assert.equal(doc.activeElement.className,'icon');assert.equal(key('ArrowUp'),true);assert.equal(doc.activeElement,els.search);
 key('Escape');assert.equal(key('t'),true);assert.equal(els['exam-dialog'].open,true);assert.equal(key('Enter',els['exam-mode'],{ctrlKey:true}),true);assert.equal(doc.activeElement,els['exam-answer']);
 assert.equal(key('Enter',els['exam-answer'],{ctrlKey:true}),true);assert.equal(doc.activeElement,els['exam-next']);els['exam-next'].click();assert.equal(doc.activeElement,els['exam-retry']);els['exam-close'].click();
 assert.equal(key('?'),true);els['keyboard-shortcuts'].checked=false;els['keyboard-shortcuts'].onchange();els['keyboard-close'].click();assert.equal(key('/'),false);assert.equal(s.storage.get('vocat-keyboard-shortcuts-v1'),'off');
});
const config={clientId:'example.apps.googleusercontent.com',apiKey:'fake-restricted-key',appId:'123456789'};
test('deployment config needs no email and verifies OAuth account; manual remains required',async()=>{
 const s=setup({config});assert.equal(s.els['client-id'].readOnly,true);s.els.login.click();assert.equal(s.logins,1);assert.equal(s.oauth.client_id,config.clientId);assert.equal(s.oauth.hint,undefined);
 await s.oauth.callback({access_token:'fake-token',expires_in:3600});assert.match(s.els['account-info'].textContent,/test@example.com/);assert.equal(s.storage.has('fake-token'),false);
 const bad=setup({config,saved:{account:'another@example.com'}});bad.els.login.click();await bad.oauth.callback({access_token:'fake-token',expires_in:3600});assert.equal(vm.runInContext('token',bad.ctx),null);
 const unverified=setup({config,user:{email:'test@example.com',email_verified:false}});unverified.els.login.click();await unverified.oauth.callback({access_token:'fake-token',expires_in:3600});assert.equal(vm.runInContext('token',unverified.ctx),null);
 const manual=setup();manual.els.login.click();assert.equal(manual.logins,0);assert.equal(manual.els.settings.open,true);
});
test('build exposes only allowlisted public values and rejects incomplete config',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vocat-config-'));
 try{fs.mkdirSync(path.join(dir,'scripts'));fs.mkdirSync(path.join(dir,'dist'));const script=path.join(dir,'scripts/build-drive-config.cjs');fs.copyFileSync(path.join(__dirname,'scripts/build-drive-config.cjs'),script);
 const env={VOCAT_GOOGLE_CLIENT_ID:config.clientId,VOCAT_GOOGLE_PICKER_API_KEY:config.apiKey,VOCAT_GOOGLE_PROJECT_NUMBER:config.appId,CLIENT_SECRET:'not-for-browser'};
 const run=env=>spawnSync(process.execPath,[script],{env});assert.equal(run(env).status,0);const output=fs.readFileSync(path.join(dir,'dist/drive-config.js'),'utf8');assert.ok(output.includes(config.clientId));assert.ok(!output.includes('not-for-browser'));assert.notEqual(run({VOCAT_GOOGLE_CLIENT_ID:config.clientId}).status,0);assert.equal(run({}).status,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});


test('word state selectors and form save mark changes dirty and forward all three states', async () => {
 const s = setup();
 vm.runInContext(`
  const testWords = [
   {id:'a', word:'alpha', meaning:'첫째', familiar:-1},
   {id:'b', word:'beta', meaning:'둘째', familiar:0},
   {id:'c', word:'gamma', meaning:'셋째', familiar:1}
  ];
  let lastSave;
  model = {
   words:()=>testWords,
   setFamiliar(id, book, value) {
    if (![-1, 0, 1].includes(value)) throw Error('invalid state');
    testWords.find(word=>word.id===id).familiar=value;
   },
   save(value) { lastSave=value; }
  };
  render();
 `, s.ctx);
 const picker = index => s.els.rows.children[index].children[0].children[0];
 assert.deepEqual([0, 1, 2].map(index => picker(index).value), ['-1', '0', '1']);
 assert.deepEqual(picker(0).children.map(option => option.textContent), ['미암기', '미분류', '암기 완료']);
 for (const state of [1, 0, -1]) {
  const control = picker(0);
  control.value = String(state);
  await control.onchange();
  assert.equal(vm.runInContext('testWords[0].familiar', s.ctx), state);
  assert.equal(vm.runInContext('dirty', s.ctx), true);
  assert.equal(picker(0).value, String(state));
 }
 const failedControl = picker(0);
 failedControl.value = '2';
 await failedControl.onchange();
 assert.equal(failedControl.value, '-1');
 assert.match(s.els.status.textContent, /invalid state/);
 // Editing a word fills its existing state. A new word can select a state as well.
 s.els.rows.children[2].children[2].children[0].onclick();
 assert.equal(s.els.familiar.value, '1');
 s.els.word.value = 'gamma';
 s.els.meaning.value = '셋째';
 s.els.familiar.value = '-1';
 s.els.form.onsubmit({preventDefault(){}});
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(vm.runInContext('lastSave.id', s.ctx), 'c');
 assert.equal(vm.runInContext('lastSave.familiar', s.ctx), -1);
 s.els.search.value = 'beta';
 vm.runInContext('render()', s.ctx);
 assert.equal(s.els.rows.children.length, 1);
 const filtered = picker(0);
 filtered.value = '1';
 await filtered.onchange();
 assert.equal(vm.runInContext('testWords[1].familiar', s.ctx), 1);
});


function loadSlides(s, { fail = false } = {}) {
 vm.runInContext(`
  const slideTestWords = [
   {id:'a', word:'alpha', meaning:'첫째', familiar:-1},
   {id:'b', word:'beta', meaning:'둘째', familiar:0},
   {id:'c', word:'gamma', meaning:'셋째', familiar:1}
  ];
  const slideWrites = [];
  model = {
   words: () => slideTestWords,
   setFamiliar(id, book, value) {
    ${fail ? "throw Error('state update failed');" : ''}
    slideWrites.push({id, book, value});
    slideTestWords.find(word => word.id === id).familiar = value;
   }
  };
  render();
 `, s.ctx);
}
const settleSlides = () => new Promise(resolve => setImmediate(resolve));

test('S opens slides; Q W E persist the requested states and advance; arrows revisit; Escape restores focus', async () => {
 const s = setup();
 loadSlides(s);
 s.els['keyboard-help'].focus();
 assert.equal(s.key('s'), true);
 assert.equal(s.els['slide-dialog'].open, true);
 assert.equal(s.els['slide-word'].textContent, 'alpha');
 assert.equal(s.doc.activeElement, s.els['slide-card']);
 assert.equal(s.els['slide-prev'].disabled, true);
 for (const [key, word, state] of [['q', 'alpha', 0], ['w', 'beta', -1], ['e', 'gamma', 1]]) {
  assert.equal(s.els['slide-word'].textContent, word);
  assert.equal(s.key(key), true);
  await settleSlides();
  assert.equal(vm.runInContext('slideWrites.at(-1).value', s.ctx), state);
  assert.equal(vm.runInContext('slideWrites.at(-1).book', s.ctx), 'one');
 }
 assert.equal(s.els['slide-finish'].hidden, false);
 assert.equal(s.els['slide-next'].disabled, true);
 assert.equal(s.els['slide-unclassified'].disabled, true);
 assert.equal(vm.runInContext('dirty', s.ctx), true);
 assert.equal(s.key('ArrowLeft'), true);
 assert.equal(s.els['slide-word'].textContent, 'gamma');
 assert.equal(s.els['slide-next'].disabled, false);
 assert.equal(s.key('Escape'), true);
 assert.equal(s.els['slide-dialog'].open, false);
 assert.equal(s.doc.activeElement, s.els['keyboard-help']);
 assert.equal(vm.runInContext('slideSession', s.ctx), null);
});

test('slide navigation can skip without changing state and physical keys work with Korean input layout', async () => {
 const s = setup();
 loadSlides(s);
 assert.equal(s.key('ㄴ', s.els['keyboard-help'], {code: 'KeyS'}), true);
 assert.equal(s.key('ArrowLeft'), true);
 assert.equal(s.els['slide-word'].textContent, 'alpha');
 assert.equal(s.key(' '), true);
 assert.equal(s.els['slide-word'].textContent, 'beta');
 assert.equal(vm.runInContext('dirty', s.ctx), false);
 assert.equal(s.key('ArrowLeft'), true);
 assert.equal(s.key('ㅂ', s.els['slide-card'], {code: 'KeyQ'}), true);
 await settleSlides();
 assert.equal(vm.runInContext('slideTestWords[0].familiar', s.ctx), 0);
 assert.equal(s.key('Enter'), true);
 assert.equal(s.els['slide-word'].textContent, 'gamma');
 assert.equal(vm.runInContext('slideWrites.length', s.ctx), 1);
});

test('slide shortcuts protect text entry, modifiers, IME, held keys, opt-out and other dialogs', async () => {
 const s = setup();
 loadSlides(s);
 assert.equal(s.key('s', s.els.word), false);
 assert.equal(s.els['slide-dialog'].open, undefined);
 assert.equal(s.key('s', s.els['keyboard-help'], {ctrlKey: true}), false);
 assert.equal(s.key('s', s.els['keyboard-help'], {isComposing: true}), false);
 assert.equal(s.key('s', s.els['keyboard-help']), true);
 for (const extra of [{ctrlKey: true}, {altKey: true}, {metaKey: true}, {isComposing: true}, {repeat: true}]) {
  assert.equal(s.key('q', s.els['slide-card'], extra), false);
 }
 assert.equal(s.key('q', s.els.word), false);
 assert.equal(s.key('t', s.els['slide-card']), false);
 assert.equal(s.els['exam-dialog'].open, undefined);
 await settleSlides();
 assert.equal(vm.runInContext('slideWrites.length', s.ctx), 0);
 s.key('Escape', s.els['slide-card']);
 const off = setup({pref:'off'});
 loadSlides(off);
 assert.equal(off.key('s'), false);
 off.els['slide-open'].click();
 assert.equal(off.els['slide-dialog'].open, true);
 assert.equal(off.key('q', off.els['slide-card']), false);
 assert.equal(off.key('ArrowRight', off.els['slide-card']), true);
 assert.equal(off.els['slide-word'].textContent, 'beta');
});

test('slide write failures preserve position and dirty flag; empty books do not open a slide', async () => {
 const s = setup();
 loadSlides(s, {fail:true});
 s.key('s', s.els['keyboard-help']);
 s.key('q');
 await settleSlides();
 assert.equal(s.els['slide-word'].textContent, 'alpha');
 assert.equal(vm.runInContext('slideSession.index', s.ctx), 0);
 assert.equal(vm.runInContext('dirty', s.ctx), false);
 assert.match(s.els['slide-feedback'].textContent, /state update failed/);
 assert.equal(s.els['slide-unclassified'].disabled, false);
 const empty = setup();
 vm.runInContext('model={words:()=>[]};render()', empty.ctx);
 empty.key('s', empty.els['keyboard-help']);
 assert.equal(empty.els['slide-dialog'].open, undefined);
 assert.match(empty.els.status.textContent, /단어가 없습니다/);
});


test('O alternates English and meaning covers, retains the choice across slides, and does not write DB', async () => {
 const s = setup();
 loadSlides(s);
 s.key('s', s.els['keyboard-help']);
 assert.equal(s.els['slide-word'].hidden, true);
 assert.equal(s.els['slide-word-mask'].hidden, false);
 assert.equal(s.els['slide-meaning'].hidden, false);
 assert.equal(s.els['slide-meaning-mask'].hidden, true);
 assert.equal(s.key('o'), true);
 assert.equal(s.els['slide-word'].hidden, false);
 assert.equal(s.els['slide-meaning'].hidden, true);
 assert.equal(s.els['slide-meaning-mask'].hidden, false);
 assert.equal(s.els.file.onclick, undefined);
 assert.equal(vm.runInContext('dirty', s.ctx), false);
 s.key('ArrowRight');
 assert.equal(s.els['slide-word'].textContent, 'beta');
 assert.equal(s.els['slide-meaning'].hidden, true);
 assert.equal(s.key('ㅐ', s.els['slide-card'], {code:'KeyO'}), true);
 assert.equal(s.els['slide-word'].hidden, true);
 assert.equal(s.els['slide-meaning'].hidden, false);
 s.key('w');
 await settleSlides();
 assert.equal(s.els['slide-word'].textContent, 'gamma');
 assert.equal(s.els['slide-word'].hidden, true);
 assert.equal(vm.runInContext('slideWrites.length', s.ctx), 1);
 s.key('Escape');
 s.key('s', s.els['keyboard-help']);
 assert.equal(s.els['slide-word'].hidden, true);
});

test('mask shortcut respects input, modifiers, held keys and opt-out; button remains available', () => {
 const s = setup();
 loadSlides(s);
 s.key('s', s.els['keyboard-help']);
 for (const extra of [{ctrlKey:true}, {altKey:true}, {metaKey:true}, {repeat:true}, {isComposing:true}]) {
  assert.equal(s.key('o', s.els['slide-card'], extra), false);
 }
 assert.equal(s.key('o', s.els.word), false);
 assert.equal(s.els['slide-word'].hidden, true);
 const off = setup({pref:'off'});
 loadSlides(off);
 off.els['slide-open'].click();
 assert.equal(off.key('o', off.els['slide-card']), false);
 off.els['slide-mask'].click();
 assert.equal(off.els['slide-word'].hidden, false);
 assert.equal(off.els['slide-meaning'].hidden, true);
 assert.equal(vm.runInContext('dirty', off.ctx), false);
});


function prepareReference(s) {
 s.ctx.TextDecoder = TextDecoder;
 vm.runInContext(`
  let pickerCancelled = false;
  let pickerSelection = 'reference-drive';
  let invalidReference = false;
  const pickerModes = [];
  const referenceImports = [];
  const referenceData = {
   day1: [{id:'source-a',word:'alpha',meaning:'첫째',familiar:0},{id:'source-b',word:'beta',meaning:'둘째',familiar:1}],
   day2: [{id:'source-c',word:'gamma',meaning:'셋째',familiar:0}]
  };
  const readonlyReference = {
   books:()=>[{id:'day1',name:'DAY01'},{id:'day2',name:'DAY02'}],
   words:book=>referenceData[book],
   close(){}
  };
  const referenceTargetModel = {
   books:()=>[{id:'one',name:'내 단어장'},{id:'two',name:'두 번째 단어장'}],
   words:()=>[],
   importWord(request) {
    if(referenceImports.some(saved=>saved.id===request.id && saved.book===request.book)) return {added:false};
    referenceImports.push(request);
    return {added:true,id:'new-destination-id',familiar:-1};
   }
  };
  model = referenceTargetModel;
  source = {id:'main-drive',name:'my-words.db'};
  dbName = 'my-words.db';
  token = 'test-token';
  expires = Date.now()+60000;
  email = 'test@example.com';
  picker = async mode => {
   if($('reference-dialog').open) throw Error('Picker must be outside modal');
   pickerModes.push(mode);
   return pickerCancelled ? null : {id:pickerSelection};
  };
  meta = async id=>({id,name:'noraengi.db',version:'1',size:'32',trashed:false});
  api = async()=>({arrayBuffer:async()=>{
   const bytes=new Uint8Array(32);
   const header=invalidReference?'invalid file':'SQLite format 3\\0';
   for(let index=0;index<header.length;index++)bytes[index]=header.charCodeAt(index);
   return bytes.buffer;
  }});
  VocatDB = class { constructor(){ return readonlyReference; } };
  render();
 `, s.ctx);
}

test('reference Picker opens a separate DB; Q imports without advancing; Enter skips; Day and destination are selectable', async () => {
 const s=setup();
 prepareReference(s);
 s.els['keyboard-help'].focus();
 assert.equal(s.key('r'),true);
 await settleSlides();
 assert.equal(s.els['reference-dialog'].open,true);
 assert.equal(vm.runInContext('pickerModes[0]',s.ctx),'reference');
 assert.equal(s.els['reference-day'].children.length,2);
 assert.equal(s.els['reference-word'].textContent,'alpha');
 assert.equal(vm.runInContext('model === referenceTargetModel',s.ctx),true);
 assert.equal(vm.runInContext('source.id',s.ctx),'main-drive');
 assert.equal(vm.runInContext('dbName',s.ctx),'my-words.db');
 assert.equal(vm.runInContext('dirty',s.ctx),false);
 assert.equal(s.key('q'),true);
 await settleSlides();
 assert.equal(vm.runInContext('referenceImports.length',s.ctx),1);
 assert.equal(vm.runInContext('referenceImports[0].source === readonlyReference',s.ctx),true);
 assert.equal(vm.runInContext('referenceImports[0].book',s.ctx),'one');
 assert.equal(vm.runInContext('referenceSession.index',s.ctx),0);
 assert.equal(s.els['reference-word'].textContent,'alpha');
 assert.equal(vm.runInContext('dirty',s.ctx),true);
 vm.runInContext('dirty=false',s.ctx);
 s.key('q');
 await settleSlides();
 assert.equal(vm.runInContext('referenceImports.length',s.ctx),1);
 assert.equal(vm.runInContext('dirty',s.ctx),false);
 assert.match(s.els['reference-feedback'].textContent,/이미 있습니다/);
 assert.equal(s.key('Enter'),true);
 assert.equal(s.els['reference-word'].textContent,'beta');
 assert.equal(vm.runInContext('referenceImports.length',s.ctx),1);
 s.els['reference-day'].value='day2';
 s.els['reference-day'].onchange();
 assert.equal(s.els['reference-word'].textContent,'gamma');
 s.els['reference-target'].value='two';
 s.els['reference-target'].onchange();
 s.key('ㅂ',s.els['reference-card'],{code:'KeyQ'});
 await settleSlides();
 assert.equal(vm.runInContext('referenceImports[1].book',s.ctx),'two');
 assert.equal(vm.runInContext('referenceImports[1].sourceBook',s.ctx),'day2');
 assert.equal(vm.runInContext('referenceData.day2[0].familiar',s.ctx),0);
 s.key('Escape');
 assert.equal(s.els['reference-dialog'].open,false);
 assert.equal(s.doc.activeElement,s.els['keyboard-help']);
});

test('reference cancellation and invalid files preserve current DB; replacing reference uses Picker outside modal', async()=>{
 const s=setup();
 prepareReference(s);
 vm.runInContext('pickerCancelled=true',s.ctx);
 s.els['reference-open'].click();
 await settleSlides();
 assert.equal(s.els['reference-dialog'].open,undefined);
 assert.equal(vm.runInContext('model === referenceTargetModel',s.ctx),true);
 vm.runInContext('pickerCancelled=false;invalidReference=true',s.ctx);
 s.els['reference-open'].click();
 await settleSlides();
 assert.match(s.els.status.textContent,/SQLite/);
 assert.equal(vm.runInContext('referenceModel',s.ctx),null);
 vm.runInContext("invalidReference=false;pickerSelection='main-drive'",s.ctx);
 s.els['reference-open'].click();
 await settleSlides();
 assert.match(s.els.status.textContent,/다른 참고 DB/);
 vm.runInContext("pickerSelection='reference-drive'",s.ctx);
 s.els['reference-open'].click();
 await settleSlides();
 vm.runInContext('pickerCancelled=true',s.ctx);
 await s.els['reference-pick'].onclick();
 assert.equal(s.els['reference-dialog'].open,true);
 assert.equal(s.els['reference-word'].textContent,'alpha');
 assert.equal(vm.runInContext('source.id',s.ctx),'main-drive');
});

test('reference keys respect input, IME, modifiers and held keys; O toggles source cover only', async()=>{
 const s=setup();
 prepareReference(s);
 s.els['reference-open'].click();
 await settleSlides();
 assert.equal(s.key('q',s.els['reference-target']),false);
 for(const extra of [{isComposing:true},{repeat:true},{ctrlKey:true},{altKey:true},{metaKey:true}]) {
  assert.equal(s.key('q',s.els['reference-card'],extra),false);
 }
 assert.equal(s.key('s',s.els['reference-card']),false);
 assert.equal(s.els['slide-dialog'].open,undefined);
 assert.equal(s.key('o',s.els['reference-card']),true);
 assert.equal(s.els['reference-word'].hidden,false);
 assert.equal(s.els['reference-meaning'].hidden,true);
 assert.equal(vm.runInContext('dirty',s.ctx),false);
 assert.equal(vm.runInContext('referenceImports.length',s.ctx),0);
});

test('M previews current book duplicates without writes; apply marks dirty and undo restores', async () => {
 const s = setup();
 vm.runInContext(`
  let mergeCalls = 0, undoCalls = 0;
  const candidates = [{ entries: [{ id:'a', word:'alpha', meaning:'첫째' }, { id:'b', word:'Alpha', meaning:'첫째' }], familiar:-1 }];
  model = {
   words:()=>[],
   duplicateGroups(book) { if (book !== 'one') throw Error('wrong book'); return candidates; },
   mergeDuplicates(book, groups) {
    if (book !== 'one' || groups !== candidates) throw Error('wrong preview');
    mergeCalls++; return { book, removed:1 };
   },
   undoDuplicateMerge(receipt) { if(receipt.book!=='one') throw Error('wrong receipt'); undoCalls++; }
  }; controls();
 `, s.ctx);
 s.els['merge-open'].focus();
 assert.equal(s.key('m'), true);
 await settleSlides();
 assert.equal(s.els['merge-dialog'].open, true);
 assert.equal(vm.runInContext('mergeCalls', s.ctx), 0);
 assert.equal(vm.runInContext('dirty', s.ctx), false);
 assert.match(s.els['merge-summary'].textContent, /1개 중복/);
 assert.match(s.els['merge-preview'].children[0].children[2].textContent, /미암기/);
 assert.equal(s.key('q'), false);
 s.els['merge-apply'].click(); await settleSlides();
 assert.equal(s.els['merge-dialog'].open, false);
 assert.equal(vm.runInContext('mergeCalls', s.ctx), 1);
 assert.equal(vm.runInContext('dirty', s.ctx), true);
 assert.equal(s.els['merge-undo'].hidden, false);
 assert.equal(s.doc.activeElement, s.els['merge-open']);
 s.els['merge-undo'].click(); await settleSlides();
 assert.equal(vm.runInContext('undoCalls', s.ctx), 1);
 assert.equal(s.els['merge-undo'].hidden, true);
});
test('merge dialog empty/cancel/failure paths do not write and shortcut protects input and composition', async () => {
 const s = setup();
 vm.runInContext(`model={words:()=>[],duplicateGroups:()=>[]};controls()`, s.ctx);
 assert.equal(s.key('m', s.els.word), false);
 assert.equal(s.key('m', s.els['merge-open'], { isComposing:true }), false);
 s.els['merge-open'].click(); await settleSlides();
 assert.equal(s.els['merge-apply'].disabled, true);
 assert.equal(s.key('Escape'), true);
 assert.equal(vm.runInContext('dirty', s.ctx), false);
 vm.runInContext(`model.duplicateGroups=()=>[{entries:[{word:'alpha',meaning:'뜻'},{word:'Alpha',meaning:'뜻'}],familiar:0}];model.mergeDuplicates=()=>{throw Error('forced merge failure')}`, s.ctx);
 s.els['merge-open'].click(); await settleSlides();
 s.els['merge-apply'].click(); await settleSlides();
 assert.equal(s.els['merge-dialog'].open, true);
 assert.match(s.els['merge-feedback'].textContent, /forced/);
 assert.equal(vm.runInContext('dirty', s.ctx), false);
 assert.equal(vm.runInContext('mergeReceipt', s.ctx), null);
 s.els['merge-close'].click();
 assert.equal(s.els['merge-dialog'].open, false);
});

test('exam displays and clears duplicate English hint across questions, filtering and wrong-only retry', () => {
 const s = setup();
 vm.runInContext(`
  examRows=[
   {id:'a',word:'conduct',meaning:'수행하다',familiar:-1},
   {id:'b',word:'Conduct',meaning:'행동',familiar:1},
   {id:'c',word:'alpha',meaning:'첫째',familiar:-1}
  ];
  Math.random=()=>0.999;
  examBegin(examRows,'-1');
 `, s.ctx);
 assert.equal(s.els['exam-hint'].hidden, false);
 assert.equal(s.els['exam-hint'].textContent, '영어 중복 단어 힌트: co…');
 assert.equal(s.els['exam-answer'].value, '');
 s.els['exam-answer'].value='co';
 s.els['exam-form'].onsubmit({preventDefault(){}});
 assert.match(s.els['exam-feedback'].textContent, /오답/);
 s.els['exam-next'].click();
 assert.equal(s.els['exam-hint'].hidden, true);
 assert.equal(s.els['exam-hint'].textContent, '');
 s.els['exam-answer'].value='alpha';
 s.els['exam-form'].onsubmit({preventDefault(){}});
 s.els['exam-next'].click();
 s.els['exam-retry'].click();
 assert.equal(s.els['exam-hint'].hidden, false);
 assert.match(s.els['exam-hint'].textContent, /co…/);
 assert.equal(vm.runInContext('dirty', s.ctx), false);
});
