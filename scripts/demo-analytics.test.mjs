import {test} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFile} from 'node:fs/promises';
const code=await readFile(new URL('../analytics/demo-analytics.js',import.meta.url),'utf8');
function fixture({pathname='/custom-word-editor/',consent=true,host='demos.superdoc.dev',search='',hash='',dnt='0',gpc=false,optOut=false,consentAgeDays=0}={}){
 const listeners={},events=[],scripts=[],nodes=[],created=[],storage=new Map();let reloads=0;
 if(consent!==null)storage.set('superdoc_cookie_preferences',JSON.stringify({version:1,savedAt:Date.now()-consentAgeDays*86400000,analytics:consent,identification:false}));
 const el=(tag)=>({tag,style:{},contentWindow:{postMessage(message){if(message.type==='event')events.push(['event','superdoc_demo_event',message.payload]);}},setAttribute(){},append(...v){nodes.push(...v);for(const n of v)if(n.src?.endsWith('/demo-analytics-frame.html')){scripts.push(n);queueMicrotask(()=>listeners.message?.({origin:'https://www.superdoc.dev',source:n.contentWindow,data:{channel:'superdoc-demo-analytics-v1',type:'ready'}}));}},remove(){}});
 const document={readyState:'complete',visibilityState:'visible',head:{append:s=>scripts.push(s)},body:el(),createElement:tag=>{const n=el(tag);created.push(n);return n;},getElementById:()=>null,addEventListener:(k,f)=>{listeners['d:'+k]=f;},querySelectorAll:()=>[]};
 const window={document,superdocAnalyticsOptOut:optOut,location:{hostname:host,pathname,search,hash,origin:'https://'+host,href:'https://'+host+pathname+search+hash,reload:()=>reloads++},navigator:{doNotTrack:dnt,globalPrivacyControl:gpc},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},addEventListener:(k,f)=>{listeners[k]=f;}};
 vm.runInNewContext(code,{window,document,URL,URLSearchParams,Date,Set,Map,setTimeout,clearTimeout});
 if(scripts[0])listeners.message?.({origin:'https://www.superdoc.dev',source:scripts[0].contentWindow,data:{channel:'superdoc-demo-analytics-v1',type:'ready'}});
 return {window,scripts,nodes,created,events:()=>events,click:href=>listeners['d:click']?.({isTrusted:true,target:{closest:tag=>tag==='a'?{href}:null}}),emit:(detail)=>listeners['superdoc:demo']?.({detail}),documentOrigin:detail=>listeners['superdoc:demo-document-origin']?.({detail}),withdraw:()=>{storage.set('superdoc_cookie_preferences',JSON.stringify({version:1,savedAt:Date.now(),analytics:false}));listeners.storage({key:'superdoc_cookie_preferences'});return reloads;}};
}
test('production events are bounded and deduplicated, without private caller properties',()=>{const f=fixture();f.emit({action:'task_succeeded',capability:'review',prompt:'secret',room:'secret'});f.emit({action:'task_succeeded',capability:'review'});f.emit({action:'arbitrary',capability:'review'});assert.equal(f.scripts.length,1);assert.equal(f.events().filter(x=>x[2].action==='task_succeeded').length,1);assert.ok(!JSON.stringify(f.events()).includes('secret'));assert.equal(f.events()[0][2].page,'custom-word-editor');assert.equal(f.window.gtag,undefined);});
for(const opts of [{consent:false},{consent:false,consentAgeDays:200},{optOut:true},{dnt:'1'},{gpc:true},{host:'preview.pages.dev'},{search:'?room=private'},{hash:'#token'},{search:'?demo_entry=private'}])test('no provider or events for '+JSON.stringify(opts),()=>{const f=fixture(opts);f.emit({action:'task_succeeded',capability:'document'});assert.equal(f.scripts.length,0);assert.equal(f.events().length,0);});
test('consent withdrawal stops custom events and removes the isolated transport',()=>{const f=fixture();assert.equal(f.withdraw(),0);const n=f.events().length;f.emit({action:'task_succeeded',capability:'document'});assert.equal(f.events().length,n);});
test('task failures and successful operations remain distinct',()=>{const f=fixture();f.emit({action:'task_failed',capability:'review'});f.emit({action:'task_succeeded',capability:'review'});assert.equal(f.events().filter(x=>x[2].action.startsWith('task_')).length,2);});

// A manifest addition must exercise the real adapter, not silently install an inert script.
const manifest=JSON.parse(await readFile(new URL('../demos.json',import.meta.url),'utf8'));
const hosted=JSON.parse(await readFile(new URL('../hosted-demos.json',import.meta.url),'utf8'));
for(const demo of hosted){
 test(`hosted manifest demo ${demo.id} measures a bounded gallery selection`,()=>{
  const gallery=fixture({pathname:'/'});
  gallery.click(demo.liveDemoUri+'?room=private');
  assert.equal(gallery.events().some(e=>e[2].example_id===demo.id),false);
  gallery.click(demo.liveDemoUri);
  assert(gallery.events().some(e=>e[2].action==='selected'&&e[2].example_id===demo.id));
  gallery.emit({action:'task_succeeded',capability:'review',example:demo.id});
  assert.equal(gallery.events().some(e=>e[2].action==='task_succeeded'&&e[2].example_id===demo.id),false);
  const declined=fixture({pathname:'/',consent:false});declined.click(demo.liveDemoUri);
  assert.equal(declined.events().length,0);
 });
}
for(const demo of manifest){
 test(`published manifest demo ${demo.id} has bounded measurement coverage`,()=>{
  const f=fixture({pathname:demo.liveDemoUri});
  assert.equal(f.scripts.length,1,`${demo.id}: register its public route before release`);
  const start=f.events().find(e=>e[2].action==='load_started');
  assert.equal(start?.[2].example_id,demo.id,`${demo.id}: stable identity must match the published manifest`);
  f.emit({action:'ready',capability:'document'});
  assert.ok(f.events().some(e=>e[2].action==='ready'&&e[2].example_id===demo.id));
  const fresh=fixture({pathname:demo.liveDemoUri,consent:null});assert.equal(fresh.scripts.length,1,`${demo.id}: fresh public visitors use bounded measurement without a prompt`);
  const declined=fixture({pathname:demo.liveDemoUri,consent:false});declined.emit({action:'ready',capability:'document'});
  assert.equal(declined.scripts.length,0);assert.equal(declined.events().length,0);
 });
}
test('unregistered future routes cannot silently acquire a vendor transport',()=>{
 const f=fixture({pathname:'/future-unregistered-example/'});assert.equal(f.scripts.length,0);assert.equal(f.events().length,0);
});

test('pageless review uses its own bounded identity, with entry and privacy controls',()=>{
 const pathname='/pageless-word-editing/';
 const f=fixture({pathname,search:'?demo_entry=homepage'});
 f.emit({action:'task_succeeded',capability:'review',example:'pageless-word-editing',document:'PRIVATE'});
 f.emit({action:'task_succeeded',capability:'review',example:'version-history'});
 const events=f.events().filter(e=>e[2].action==='task_succeeded');
 assert.equal(events.length,1);
 assert.equal(events[0][2].entry,'homepage');
 assert.equal(events[0][2].example_id,'pageless-word-editing');
 assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
  f.documentOrigin('visitor_file');
  f.emit({action:'export_completed',capability:'document',filename:'PRIVATE'});
  assert.ok(!f.events().some(e=>e[2].action==='export_completed'));
  f.documentOrigin('builtin_example');
  f.emit({action:'export_completed',capability:'document'});
  assert.ok(f.events().some(e=>e[2].action==='export_completed'&&e[2].document_origin==='builtin_example'));
 f.withdraw();
  f.emit({action:'export_failed',capability:'document'});
  assert.ok(!f.events().some(e=>e[2].action==='export_failed'));
 for(const flags of [{dnt:'1'},{gpc:true},{hash:'#private'},{search:'?filename=private'}]){
  assert.equal(fixture({pathname,...flags}).scripts.length,0);
 }
});

for(const pathname of ['/',...manifest.map(d=>d.liveDemoUri)])for(const consent of [null,false,true]){
 test(`analytics adds no visible prompt or floating controls on ${pathname} with preference ${consent}`,()=>{
  const f=fixture({pathname,consent});
  assert.deepEqual(f.created.filter(n=>n.tag!=='iframe').map(n=>n.tag),[]);
  assert.equal(f.nodes.some(n=>/Allow analytics|Decline|Privacy settings|Help us improve/.test(n.textContent??'')),false);
 });
}

test('fresh public visitors emit bounded usage without any consent prompt or visible control',()=>{
 const f=fixture({consent:null});f.emit({action:'task_succeeded',capability:'document',prompt:'PRIVATE',filename:'PRIVATE'});
 assert.equal(f.scripts.length,1);assert.ok(f.events().some(x=>x[2].action==='task_succeeded'));
 assert.equal(f.created.filter(n=>n.tag!=='iframe').length,0);assert.doesNotMatch(JSON.stringify(f.events()),/PRIVATE/);
});
