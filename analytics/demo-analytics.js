/* Bounded public demo measurements. No document or session data is read. */
(() => {
  const w = window, d = document, KEY = 'superdoc_cookie_preferences';
  const routes = {'/':'gallery','/custom-word-editor/':'custom-word-editor','/collab/':'agentic-collaboration','/builder/':'template-builder-api-v2','/docrag/':'docrag','/version-history/':'version-history','/pageless-word-editing/':'pageless-word-editing'};
  const hosted = {'https://viclaw.superdoc.dev/':'redline-desk'};
  const galleryTargets = new Set([...Object.values(routes), ...Object.values(hosted)]);
  const linkTarget = (url) => hosted[url.href] || (url.origin===w.location.origin ? routes[url.pathname.replace(/\/*$/, '/')] : undefined);
  const path = w.location.pathname.replace(/\/*$/, '/'), example = routes[path];
  const actions = new Set(['exposed','option_exposed','selected','load_started','ready','load_failed','explored','edit_observed','review_action','field_edited','ai_started','ai_succeeded','ai_failed','export_requested','export_completed','export_failed','task_started','task_succeeded','task_failed','source_clicked','docs_clicked','build_opened','build_copied','citation_opened']);
  const capabilities = new Set(['none','document','review','fields','ai','collaboration','version_history','answer']);
  const FRAME_ORIGIN='https://www.superdoc.dev';
  const seen = new Set(); let loaded = false, granted = false, exposureTimer, frame=null, frameReady=false, initialized=false, blocked=false; const pending=[]; let origin='builtin_example'; let reobserve=()=>{};
  const privateSignal = () => w.navigator.globalPrivacyControl === true || w.superdocAnalyticsOptOut === true || [w.navigator.doNotTrack,w.doNotTrack].some(v=>['1','yes'].includes(String(v).toLowerCase()));
  const cleanUrl=url=>!url.hash&&[...new URLSearchParams(url.search)].every(([k,v])=>k==='demo_entry'&&['homepage','gallery'].includes(v));
  const bootAllowed=w.location.hostname==='demos.superdoc.dev'&&!!example&&cleanUrl(w.location);
  const initialEntry=new URLSearchParams(w.location.search).get('demo_entry');
  const publicSurface=()=>bootAllowed&&!blocked&&w.location.pathname.replace(/\/*$/, '/')===path&&!w.location.hash;
  function post(type,payload){frame?.contentWindow?.postMessage({channel:'superdoc-demo-analytics-v1',type,...(payload?{payload}:{})},FRAME_ORIGIN);}
  function stop(){granted=false;clearTimeout(exposureTimer);pending.length=0;post('disable');frame?.remove();frame=null;frameReady=false;loaded=false;}
  const preference = () => {try{const c=JSON.parse(w.localStorage.getItem(KEY)),age=Date.now()-c.savedAt;return c?.version===1&&typeof c.analytics==='boolean'&&(c.analytics===false||(age>=0&&age<180*86400000))?c:null;}catch{return null;}};
  function emit(action, capability='none', target=example) {
    if (!granted || privateSignal() || !publicSurface() || !actions.has(action) || !capabilities.has(capability) || !galleryTargets.has(target)) return false;
    if (target==='redline-desk'&&(example!=='gallery'||!['selected','option_exposed','source_clicked','docs_clicked'].includes(action))) return false;
    if (example==='pageless-word-editing'&&origin==='visitor_file') return false;
    const key=[target,action,capability].join(':'); if(seen.has(key))return false;
    const payload={page:example,example_id:target,document_origin:origin,entry:initialEntry==='homepage'?'homepage':initialEntry==='gallery'?'selection':'direct_link',action,capability};
    if(frameReady)post('event',payload);else if(pending.length<100)pending.push(payload);else return false;
    seen.add(key);return true;
  }
  function apply(c) {
    granted=c?.analytics!==false&&!privateSignal()&&!!publicSurface();
    if(!granted){stop();return;}
    if(loaded)return;loaded=true;
    frame=d.createElement('iframe');frame.hidden=true;frame.title='Optional demo analytics';frame.referrerPolicy='no-referrer';frame.setAttribute('sandbox','allow-scripts allow-same-origin');frame.src=FRAME_ORIGIN+'/demo-analytics-frame.html';d.body.append(frame);
    emit('load_started'); reobserve(); if(d.visibilityState==='visible')exposureTimer=setTimeout(()=>{if(d.visibilityState==='visible')emit('exposed');},1000);
  }
  function start(){
    if(!publicSurface())return;
    initialized=true;apply(preference());
    d.addEventListener('click',e=>{
      if(!e.isTrusted)return;const a=e.target.closest?.('a');
      if(a){try{const url=new URL(a.href,w.location.href),target=linkTarget(url);if(target&&target!=='gallery'){emit('selected','none',target);if(url.origin===w.location.origin&&!url.search&&!url.hash){url.searchParams.set('demo_entry','gallery');a.href=url.href;}}else if(url.hostname==='github.com'||url.hostname==='docs.superdoc.dev'){const card=a.closest('.demo-card'),live=card?.querySelector('.card-main-link');let id=example;try{if(live)id=linkTarget(new URL(live.href));}catch{}emit(url.hostname==='github.com'?'source_clicked':'docs_clicked','none',id);}}catch{}}
      const button=e.target.closest?.('button');if(button){if(button.hasAttribute('data-build-dialog')||button.textContent.trim()==='Build this')emit('build_opened','none',button.getAttribute('data-build-dialog')?.replace(/^build-/, '')||example);}
    });
    d.addEventListener('visibilitychange',()=>{clearTimeout(exposureTimer);if(d.visibilityState==='visible')exposureTimer=setTimeout(()=>emit('exposed'),1000);});
    d.addEventListener('change',e=>{if(example!=='pageless-word-editing'&&e.isTrusted&&e.target?.type==='file')origin='visitor_file';});
    d.addEventListener('input',e=>{if(e.isTrusted&&e.target.closest?.('[contenteditable="true"],[data-editor-host="v2"][role="textbox"]'))emit('edit_observed','document');});
    if(example==='gallery'&&w.IntersectionObserver){const timers=new Map();const observer=new IntersectionObserver(entries=>{for(const item of entries){clearTimeout(timers.get(item.target));if(item.isIntersecting&&item.intersectionRatio>=.5)timers.set(item.target,setTimeout(()=>{if(d.visibilityState==='visible'){const a=item.target.querySelector('a[href]');try{emit('option_exposed','none',linkTarget(new URL(a.href)));}catch{}}},1000));}},{threshold:[0,.5]});reobserve=()=>{observer.disconnect();d.querySelectorAll('.demo-card').forEach(el=>observer.observe(el));};reobserve();d.addEventListener('visibilitychange',()=>{if(d.visibilityState!=='visible'){for(const t of timers.values())clearTimeout(t);}else reobserve();});}
  }
  // Generated demo-room setup happens before start. Incoming private links
  // never enable measurement. Later private navigation stops measurements without changing
  // application navigation or sending the new URL to the vendor frame.
  for(const method of ['pushState','replaceState']){
    const original=w.history?.[method]?.bind(w.history);if(!original)continue;
    w.history[method]=function(state,title,url){
      if(initialized&&url){const next=new URL(url,w.location.href);if(next.origin!==w.location.origin||next.pathname.replace(/\/*$/, '/')!==path||!cleanUrl(next)){blocked=true;stop();}}
      return original(state,title,url);
    };
  }
  w.addEventListener('hashchange',()=>{if(w.location.hash){blocked=true;stop();}});
  w.addEventListener('message',event=>{
    if(event.origin!==FRAME_ORIGIN||event.source!==frame?.contentWindow||event.data?.channel!=='superdoc-demo-analytics-v1'||event.data.type!=='ready'||!granted)return;
    frameReady=true;post('enable');for(const payload of pending.splice(0))post('event',payload);
  });
  w.addEventListener('superdoc:demo',e=>{try{
    const target=e.detail?.example||example;
    if((example==='pageless-word-editing'||target==='pageless-word-editing')&&target!==example)return;
    emit(e.detail?.action,e.detail?.capability,target);
  }catch{}});
  w.addEventListener('superdoc:demo-document-origin',e=>{
    if(example==='pageless-word-editing'&&['builtin_example','visitor_file'].includes(e.detail))origin=e.detail;
  });
  w.addEventListener('storage',e=>{if(e.key===KEY||e.key===null)apply(preference());});
  w.addEventListener('pageshow',e=>{if(e.persisted)apply(preference());});
  if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();
