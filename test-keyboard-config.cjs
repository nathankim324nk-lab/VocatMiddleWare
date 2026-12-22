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
  checkValidity(){return true;} closest(){return ['word','meaning','search','book','exam-answer'].includes(this.id)?this:null;}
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
