(() => {
'use strict';
const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];
const pad=n=>String(n).padStart(2,'0');
const ymd=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const okDate=s=>/^\d{4}-\d{2}-\d{2}$/.test(s);
const parse=s=>{const p=s.split('-').map(Number);return new Date(p[0],p[1]-1,p[2])};
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const WD=new Intl.DateTimeFormat('en-GB',{weekday:'long'});
const WS=new Intl.DateTimeFormat('en-GB',{weekday:'short'});
const DM=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short'});
const TM=new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});
const tm=ms=>TM.format(new Date(ms));
const at=(date,hm)=>{const d=parse(date),p=hm.split(':').map(Number);d.setHours(p[0],p[1],0,0);return d.getTime()};
const dueAt=t=>t.snz||(t.time?at(t.date,t.time):0);
const rid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const pid=()=>Math.random().toString(36).slice(2,9);
const bootAt=Date.now();
const ICON={
 bell:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
 edit:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
 del:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15"/><path d="M10 7V4.5h4V7"/><path d="M6.5 7l1 13h9l1-13"/></svg>',
 flag:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h12l-2.5 4L17 12H5"/></svg>',
 todo:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M8 12.5l2.8 2.8L16.5 9"/></svg>',
 x:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
 team:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M14.5 14.6a4.5 4.5 0 0 1 6 4.4"/></svg>',
 sheet:'<svg viewBox="0 0 132 84" aria-hidden="true"><rect x="2" y="2" width="128" height="80" rx="10"/><path d="M2 22h128M36 2v80M64 2v80M92 2v80"/><path d="M12 36l5 5 9-10"/><path d="M44 38h12M72 38h12M100 38h20M44 58h12M72 58h12M100 58h14"/><rect x="11" y="52" width="14" height="14" rx="3"/></svg>'
};

/* ---------- talking to the server ---------- */
async function api(method,url,body){
 const opt={method,credentials:'same-origin',headers:{}};
 if(method!=='GET'){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(body||{})}
 let r;
 try{r=await fetch(url,opt)}catch(e){const err=new Error('You seem to be offline. Check your connection and try again.');err.status=0;throw err}
 let j=null;
 try{j=await r.json()}catch(e){}
 if(!r.ok){const err=new Error((j&&j.error)||'Something went wrong. Please try again.');err.status=r.status;throw err}
 return j||{};
}

/* ---------- toast ---------- */
let toastT;
function toast(msg,undo){
 const el=$('#toast');el.textContent='';
 const s=document.createElement('span');s.textContent=msg;el.append(s);
 if(undo){const b=document.createElement('button');b.type='button';b.textContent='Undo';b.addEventListener('click',()=>{undo();el.hidden=true});el.append(b)}
 el.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>{el.hidden=true},6000);
}

/* ---------- data: kept on the server, one request per change ---------- */
let me=null;
function setNet(ok){$('#net').hidden=ok}
function makeStore(coll,clean,body){
 const S={items:new Map(),tm:{},q:{},ver:{},dirty:new Set(),onchange:()=>{}};
 S.load=async()=>{
  try{
   const j=await api('GET','/api/'+coll);
   const m=new Map();
   (j.items||[]).forEach(x=>{const t=clean(x);if(t)m.set(t.id,t)});
   S.dirty.forEach(id=>{const t=S.items.get(id);if(t)m.set(id,t);else m.delete(id)}); // keep changes not saved yet
   S.items=m;S.onchange(true);setNet(true);
  }catch(e){if(e.status===401)expired();else setNet(false)}
 };
 S.commit=id=>{
  clearTimeout(S.tm[id]);delete S.tm[id];
  if(!me)return Promise.resolve();
  const v=S.ver[id],t=S.items.get(id),req=t?['PUT',body(t)]:['DELETE',{}];
  S.q[id]=(S.q[id]||Promise.resolve()).then(()=>api(req[0],'/api/'+coll+'/'+id,req[1])).then(()=>{
   if(S.ver[id]===v)S.dirty.delete(id);setNet(true);
  },e=>{
   if(e.status===401)return expired();
   if(e.status===0||e.status>=500||e.status===429){setNet(false);if(!S.tm[id])S.tm[id]=setTimeout(()=>S.commit(id),10000)}
   else{if(S.ver[id]===v)S.dirty.delete(id);toast(e.message)}
  });
  return S.q[id];
 };
 S.touch=(id,lazy)=>{
  S.ver[id]=(S.ver[id]||0)+1;S.dirty.add(id);clearTimeout(S.tm[id]);
  if(lazy)S.tm[id]=setTimeout(()=>S.commit(id),700);else{delete S.tm[id];S.commit(id)}
 };
 S.put=(t,lazy)=>{S.items.set(t.id,t);S.touch(t.id,lazy);S.onchange(false)};
 S.drop=id=>{S.items.delete(id);S.touch(id,false);S.onchange(false)};
 S.restore=t=>S.put(t);
 S.flushAll=()=>Object.keys(S.tm).forEach(id=>S.commit(id));
 S.settle=()=>Promise.allSettled(Object.values(S.q));
 S.reset=()=>{Object.values(S.tm).forEach(clearTimeout);S.tm={};S.q={};S.ver={};S.dirty.clear();S.items=new Map()};
 return S;
}
function cleanTask(x){
 if(!x||typeof x!=='object')return null;
 const id=String(x.id||'');
 if(!/^[A-Za-z0-9_-]{1,60}$/.test(id)||!okDate(x.date))return null;
 return{id,text:String(x.text||'').slice(0,500),date:x.date,time:/^\d{2}:\d{2}$/.test(x.time)?x.time:'',done:!!x.done,fired:!!x.fired,snz:Number(x.snz)||0,created:Number(x.created)||0,team:teamId(x.team),tr:!!x.tr};
}
const teamId=v=>/^[A-Za-z0-9_-]{1,60}$/.test(String(v||''))?String(v):'';
const taskBody=t=>({text:t.text,date:t.date,time:t.time,done:t.done,fired:t.fired,snz:t.snz,created:t.created,team:t.team||'',tr:!!(t.team&&t.tr)});
const KINDS={meeting:'Meeting',discussion:'Discussion',thought:'Thought',casual:'Casual'};
const KIND_IDS=Object.keys(KINDS);
function cleanNote(x){
 if(!x||typeof x!=='object')return null;
 const id=String(x.id||'');
 if(!/^[A-Za-z0-9_-]{1,60}$/.test(id))return null;
 const created=Number(x.created)||Date.now();
 const points=(Array.isArray(x.points)?x.points:[]).slice(0,150).filter(p=>p&&typeof p==='object').map(p=>({id:/^[a-z0-9]{1,16}$/.test(p.id)?p.id:pid(),t:String(p.t||'').slice(0,300),imp:!!p.imp,todo:!!p.todo,at:Number(p.at)||0}));
 const body=String(x.body||'').slice(0,30000),lc=body.split('\n').length;
 const checks=[...new Set((Array.isArray(x.checks)?x.checks:[]).filter(i=>Number.isInteger(i)&&i>=0&&i<lc))].sort((a,b)=>a-b);
 return{id,kind:KIND_IDS.includes(x.kind)?x.kind:'thought',title:String(x.title||'').slice(0,200),body,checks,points,imp:!!x.imp,created,updated:Number(x.updated)||created,team:teamId(x.team)};
}
const noteBody=n=>({kind:n.kind,title:n.title,body:n.body,checks:n.checks||[],points:n.points.map(p=>({id:p.id,t:p.t,imp:p.imp,todo:p.todo,at:p.at})),imp:n.imp,created:n.created,updated:n.updated,team:n.team||''});
// your own state of a team reminder someone else set (when it rang, a snooze)
function cleanRstate(x){
 if(!x||typeof x!=='object')return null;
 const id=String(x.id||'');
 if(!/^[A-Za-z0-9_-]{1,60}$/.test(id))return null;
 return{id,at:Number(x.at)||0,fired:!!x.fired,snz:Number(x.snz)||0};
}
const T=makeStore('tasks',cleanTask,taskBody);
const N=makeStore('notes',cleanNote,noteBody);
const R=makeStore('rstate',cleanRstate,r=>({at:r.at,fired:r.fired,snz:r.snz}));

/* ---------- teams and what they share with you ---------- */
// SH.tasks / SH.notes: items other members shared with your teams, keyed "owner:id". You can see them, not change them.
const SH={teams:[],tasks:new Map(),notes:new Map()};
const teamById=id=>id?SH.teams.find(t=>t.id===id):null;
const sharedTeam=x=>x.inc?{name:x.teamName}:teamById(x.team); // the team an item is shared with, if any
const taskByKey=k=>T.items.get(k)||SH.tasks.get(k);
const noteByKey=k=>N.items.get(k)||SH.notes.get(k);
async function loadShared(){
 try{
  const j=await api('GET','/api/shared');
  SH.teams=Array.isArray(j.teams)?j.teams:[];
  const tk=new Map(),nt=new Map();
  const tag=(o,x)=>{o.inc=true;o.owner=String(x.owner||'');o.by=String(x.by||'Someone');o.teamName=String(x.teamName||'');o.key=o.owner+':'+o.id;return o};
  (j.tasks||[]).forEach(x=>{const t=cleanTask(x);if(t&&x.owner){tag(t,x);tk.set(t.key,t)}});
  (j.notes||[]).forEach(x=>{const n=cleanNote(x);if(n&&x.owner){tag(n,x);nt.set(n.key,n)}});
  SH.tasks=tk;SH.notes=nt;shOk=true;
  const now=Date.now();
  tk.forEach(t=>{const b=t.time?at(t.date,t.time):0,s=seen.get(t.key);if(!s||s.base!==b)seen.set(t.key,{base:b,at:now})});
  teamsChanged();renderNotes(true);setNet(true);
 }catch(e){if(e.status===401)expired();else setNet(false)}
}
// Team reminders someone else set ring at the time they chose. Snoozing or dismissing
// only changes it for you; that state lives in R, keyed by owner and task.
const rKey=t=>(t.owner.replace(/-/g,'')+'_'+t.id).slice(0,60);
const seen=new Map(); // when this page first saw each team reminder time, so old times found later stay quiet
function incState(t){
 const base=t.time?at(t.date,t.time):0,r=R.items.get(rKey(t));
 if(r&&r.at===base)return{base,due:r.snz||base,fired:r.fired,snz:r.snz};
 return{base,due:base,fired:false,snz:0};
}
function pruneR(){
 if(!shOk)return;
 const keep=new Set([...SH.tasks.values()].map(rKey));
 [...R.items.keys()].forEach(k=>{if(!keep.has(k))R.drop(k)});
}
let shOk=false;
function shareOpts(sel,val){
 sel.innerHTML='<option value="">Only me (private)</option>'+SH.teams.map(t=>`<option value="${esc(t.id)}">Team: ${esc(t.name)}</option>`).join('');
 sel.value=teamById(val)?val:'';
}
function teamsChanged(){
 const has=SH.teams.length>0;
 shareOpts($('#t-share'),$('#t-share').value);
 $('#t-sharebox').hidden=!has;$('#t-trbox').hidden=!$('#t-share').value;
 $('#tab-team').hidden=!has&&!SH.tasks.size;
 if(filter==='team'&&$('#tab-team').hidden)filter='all';
 $('#k-shared').hidden=!has&&!SH.notes.size;
 if(nf==='shared'&&$('#k-shared').hidden)nf='all';
 renderTeams();render();
}

/* ---------- log in / create account / reset ---------- */
let mode='login';
const af=$('#af');
const MODES={
 login:['Welcome back','Log in with the email or mobile number you signed up with.','Log in','Password','current-password'],
 signup:['Create your account','Use your email or mobile number and choose a password.','Create account','Choose a password','new-password'],
 reset:['Reset your password','Enter the recovery code you saved when you signed up, then choose a new password.','Set new password','New password','new-password']
};
function setErr(m){$('#a-err').textContent=m||''}
function setMode(m){
 mode=m;
 $$('.atabs button').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.am===(m==='reset'?'login':m))));
 $$('#af [data-for]').forEach(el=>{el.hidden=!el.dataset.for.split(' ').includes(m)});
 const t=MODES[m];
 $('#a-title').textContent=t[0];$('#a-sub').textContent=t[1];$('#a-go').textContent=t[2];$('#a-pw-l').textContent=t[3];$('#a-pw').autocomplete=t[4];
 setErr('');
}
const via=()=>document.querySelector('input[name=via]:checked').value;
function setVia(){
 const ph=via()==='phone',i=$('#a-id');
 i.type=ph?'tel':'email';i.inputMode=ph?'tel':'email';
 i.placeholder=ph?'+91 98765 43210':'you@example.com';
 $('#a-id-l').textContent=ph?'Mobile number':'Email address';
 $('#a-id-h').hidden=!ph;
}
$('.atabs').addEventListener('click',e=>{const b=e.target.closest('[data-am]');if(b){setMode(b.dataset.am);$('#a-id').focus()}});
$$('input[name=via]').forEach(r=>r.addEventListener('change',()=>{setVia();$('#a-id').value='';$('#a-id').focus()}));
$('#a-forgot').addEventListener('click',()=>{setMode('reset');$('#a-id').focus()});
$('#a-back').addEventListener('click',()=>{setMode('login');$('#a-id').focus()});
document.addEventListener('click',e=>{
 const b=e.target.closest('[data-show]');if(!b)return;
 const i=document.getElementById(b.dataset.show),hidden=i.type==='password';
 i.type=hidden?'text':'password';b.textContent=hidden?'Hide':'Show';
});
af.addEventListener('submit',async e=>{
 e.preventDefault();setErr('');
 const login=$('#a-id').value.trim(),pw=$('#a-pw').value,v=via();
 if(!login){setErr(v==='phone'?'Enter your mobile number.':'Enter your email address.');$('#a-id').focus();return}
 if(mode==='reset'&&!$('#a-code').value.trim()){setErr('Enter your recovery code.');$('#a-code').focus();return}
 if(mode==='login'){if(!pw){setErr('Enter your password.');$('#a-pw').focus();return}}
 else{
  if(pw.length<8){setErr('Use a password with at least 8 characters.');$('#a-pw').focus();return}
  if(pw!==$('#a-pw2').value){setErr('The two passwords do not match.');$('#a-pw2').focus();return}
 }
 const go=$('#a-go');go.disabled=true;
 try{
  const body={login,via:v,password:pw};
  if(mode==='signup')body.name=$('#a-name').value.trim();
  if(mode==='reset')body.code=$('#a-code').value;
  const j=await api('POST','/api/'+mode,body);
  const wasReset=mode==='reset';
  af.reset();setVia();setMode('login');
  $$('[data-show]').forEach(b=>{b.textContent='Show';document.getElementById(b.dataset.show).type='password'});
  await enter(j.user);
  if(j.recoveryCode)showCode(j.recoveryCode,wasReset);
 }catch(err){setErr(err.message)}
 finally{go.disabled=false}
});
function showCode(code,reset){
 $('#rc-h').textContent=reset?'Your new recovery code':'Save your recovery code';
 $('#rc-code').textContent=code;
 $('#rc').showModal();
}
$('#rc-copy').addEventListener('click',()=>{
 const c=$('#rc-code').textContent;
 try{navigator.clipboard.writeText(c).then(()=>toast('Recovery code copied'),()=>toast('Copy did not work. Please write the code down.'))}catch(e){toast('Copy did not work. Please write the code down.')}
});
$('#rc-ok').addEventListener('click',()=>$('#rc').close());
function fillPreview(){
 const d0=new Date(),d1=new Date();d1.setDate(d1.getDate()+1);
 const ds=[d0,d0,d1];
 $$('.pv-row').forEach((r,i)=>{const d=ds[i];r.querySelector('.pv-y').textContent=d.getFullYear();r.querySelector('.pv-d').textContent=DM.format(d);r.querySelector('.pv-w').textContent=WD.format(d)});
 const t1=new Date();t1.setHours(16,0,0,0);const t2=new Date();t2.setHours(10,30,0,0);
 const r=$$('.pv-r');r[1].textContent=TM.format(t1);r[2].textContent=TM.format(t2);
 $('.pv-ring span').textContent='Reminder · '+TM.format(t1);
}
/* ---------- loading screen ---------- */
// The 3D logo plays for at least about 1.7 seconds after the page opens, then fades away.
const ldEl=$('#loading'),calm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
let ldDone=false;
function hideLoader(){
 if(ldDone)return;ldDone=true;
 const wait=calm?0:Math.max(0,1700-performance.now());
 setTimeout(()=>{ldEl.classList.add('out');setTimeout(()=>{ldEl.hidden=true},500)},wait);
}
function showAuth(msg){
 hideLoader();$('#app').hidden=true;$('#auth').hidden=false;
 document.title='Planner';setErr(msg||'');
}
async function enter(user){
 me=user;
 hideLoader();$('#auth').hidden=true;$('#app').hidden=false;
 paintMe(user);(user.name||(user.kind==='email'?user.login:'')).trim().charAt(0).toUpperCase();
 T.reset();N.reset();R.reset();SH.teams=[];SH.tasks=new Map();SH.notes=new Map();teamsChanged();
 show();lastMin='';tick();
 await Promise.all([T.load(),N.load(),R.load(),loadShared()]);
 pruneR();pushSetup();
 if(view==='notes'&&!openId&&wide())openRecent();
 alertsNote();
}
function paintMe(user){
 const first=(user.name||(user.kind==='email'?user.login:'')).trim().charAt(0).toUpperCase();
 if(first)$('#av').textContent=first;
 else $('#av').innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>';
 $('#mn').textContent=user.name||user.login;
 const how=user.kind==='phone'?'Mobile number':'Email';
 $('#ac-name').textContent=user.name||user.login;
 $('#ac-login').textContent=user.name?how+': '+user.login:'Logged in with this '+how.toLowerCase();
}
function leave(msg){
 me=null;
 stopRing();rq.length=0;
 T.reset();N.reset();R.reset();SH.teams=[];SH.tasks=new Map();SH.notes=new Map();
 closeNote();
 $$('dialog[open]').forEach(d=>d.close());
 setMode('login');showAuth(msg);
}
function expired(){if(me)leave('Your session has ended. Please log in again.')}
async function logout(){
 N.flushAll();T.flushAll();R.flushAll();
 await Promise.all([N.settle(),T.settle(),R.settle(),pushOff()]);
 try{await api('POST','/api/logout',{})}catch(e){}
 leave('');
 toast('You are logged out.');
}

/* ---------- account dialog ---------- */
const acct=$('#acct');
$('#me-btn').addEventListener('click',()=>{$('#pw-err').textContent='';$('#del-err').textContent='';$('#nm-err').textContent='';$('#nm-in').value=me?me.name:'';acct.showModal()});
$('#nmf').addEventListener('submit',async e=>{
 e.preventDefault();
 const err=$('#nm-err');err.textContent='';
 try{const j=await api('POST','/api/profile',{name:$('#nm-in').value});me=j.user;paintMe(me);toast(me.name?'Your name is saved.':'Your name is removed.');loadShared()}
 catch(x){if(x.status===401&&x.message==='Please log in again.')return expired();err.textContent=x.message}
});
$('#ac-close').addEventListener('click',()=>acct.close());
$('#ac-out').addEventListener('click',()=>{acct.close();logout()});
$('#pwf').addEventListener('submit',async e=>{
 e.preventDefault();
 const cur=$('#pw-cur').value,nw=$('#pw-new').value,err=$('#pw-err');err.textContent='';
 if(!cur){err.textContent='Enter your current password.';return}
 if(nw.length<8){err.textContent='Use a new password with at least 8 characters.';return}
 try{await api('POST','/api/password',{current:cur,password:nw});e.target.reset();acct.close();toast('Your password has been changed.')}
 catch(x){if(x.status===401&&x.message==='Please log in again.')return expired();err.textContent=x.message}
});
$('#delf').addEventListener('submit',async e=>{
 e.preventDefault();
 const pw=$('#del-pw').value,err=$('#del-err');err.textContent='';
 if(!pw){err.textContent='Enter your password to confirm.';return}
 try{await api('DELETE','/api/account',{password:pw});e.target.reset();leave('');toast('Your account has been deleted.')}
 catch(x){if(x.status===401&&x.message==='Please log in again.')return expired();err.textContent=x.message}
});

/* ---------- to-do list ---------- */
const rowsEl=$('#rows');
let filter='all',term='';
const FILTERS=['today','upcoming','all','done','team'];
const match=(t,f,today)=>f==='today'?t.date===today:f==='upcoming'?(!t.done&&t.date>today):f==='done'?t.done:f==='team'?!!sharedTeam(t):true;
// when a task's reminder rings for you: your own tasks, and team tasks whose owner chose "Me and my team"
const dueFor=t=>t.inc?(t.tr?incState(t).due:0):dueAt(t);
function row(t,p,now,today){
 const inc=!!t.inc,key=inc?t.key:t.id,team=sharedTeam(t);
 const d=parse(t.date),due=inc?(t.time?incState(t).due:0):dueAt(t),rep=p&&p.date===t.date,late=!t.done&&t.date<today;
 const snoozed=inc?due!==(t.time?at(t.date,t.time):0):!!t.snz;
 let r;
 if(!due)r=inc?'':'<button type="button" class="set" data-a="time">+ Reminder</button>';
 else{
  const past=due<=now;
  const who=team?`<span class="who">${t.tr?'Rings for '+(inc?'you and the team':'you and your team'):'Rings for '+(inc?esc(t.by)+' only':'you only')}</span>`:'';
  const inner=`${ICON.bell}<span>${snoozed?'Snoozed to ':''}${tm(due)}</span>${!t.done&&past?'<small>· passed</small>':''}`;
  r=(inc?`<span class="rem ro${t.done||!t.tr?'':past?' past':' on'}">${inner}</span>`
   :`<button type="button" class="rem${t.done?'':past?' past':' on'}" data-a="time" aria-label="Change reminder">${inner}</button>`)+who;
 }
 const badge=team?`<span class="tm">${ICON.team}${esc(team.name)}</span>`:'';
 const by=inc?`<span class="by">From ${esc(t.by)} · only they can change it</span>`:'';
 return `<tr data-id="${esc(key)}" class="${rep?'rep':'first'}${t.done?' done':''}${inc?' inc':''}">
<td class="c"><label class="chk"><input type="checkbox" data-a="done"${t.done?' checked':''}${inc?' disabled':''} aria-label="${inc?'Done (only '+esc(t.by)+' can change this)':'Done'}"></label></td>
<td class="y" data-l="Year">${d.getFullYear()}</td>
<td class="d" data-l="Date">${DM.format(d)}</td>
<td class="w" data-l="Day"><span class="wl">${WD.format(d)}</span><span class="ws">${WS.format(d)}</span>${t.date===today?'<em>Today</em>':''}</td>
<td class="t"><span class="tx">${esc(t.text)}</span>${badge}${late?'<span class="late">Overdue</span>':''}${by}</td>
<td class="r">${r}</td>
<td class="a">${inc?'':`<button type="button" class="ib" data-a="edit" aria-label="Edit task">${ICON.edit}</button><button type="button" class="ib" data-a="del" aria-label="Delete task">${ICON.del}</button>`}</td>
</tr>`;
}
function empty(any){
 const [h,p]=!any?['Your list is empty','Type a task above, pick its date, and add a reminder time if you want a nudge.']
  :term?['No matches','No tasks contain “'+esc(term)+'”.']
  :filter==='today'?['Nothing for today','Pick today’s date above to add a task for today.']
  :filter==='upcoming'?['Nothing coming up','Tasks with a future date will show here.']
  :filter==='team'?['Nothing shared yet','Tasks you or your team members share with a team show here.']
  :['Nothing finished yet','Tick a task’s box when it’s done and it moves here.'];
 return `<tr class="empty"><td colspan="7"><div class="em">${ICON.sheet}<p><b>${h}</b><br>${p}</p></div></td></tr>`;
}
function render(){
 if(!me)return;
 const now=Date.now(),today=ymd(new Date()),own=[...T.items.values()],all=own.concat([...SH.tasks.values()]);
 FILTERS.forEach(f=>{$('#n-'+f).textContent=all.filter(t=>match(t,f,today)).length});
 $$('#tabs button').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.f===filter)));
 const s=term.toLowerCase();
 const list=all.filter(t=>match(t,filter,today)&&(!s||t.text.toLowerCase().includes(s)));
 // newest first: latest date at the top; within a day, the later time first
 list.sort((a,b)=>b.date.localeCompare(a.date)||(b.time||'99').localeCompare(a.time||'99')||b.created-a.created);
 const ae=document.activeElement,tr=ae&&rowsEl.contains(ae)?ae.closest('tr'):null,fid=tr&&tr.dataset.id,fa=ae&&ae.dataset&&ae.dataset.a;
 rowsEl.innerHTML=list.length?list.map((t,i)=>row(t,list[i-1],now,today)).join(''):empty(all.length>0);
 if(fid&&fa){const el=rowsEl.querySelector('tr[data-id="'+CSS.escape(fid)+'"] [data-a="'+fa+'"]');if(el)el.focus()}
 header(now,today,own,all);
 sndNote();
}
function header(now,today,own,all){
 const d=new Date(now);
 $('#h-y').textContent=d.getFullYear();
 $('#h-d').textContent=DM.format(d);
 $('#h-wl').textContent=WD.format(d);
 $('#h-ws').textContent=WS.format(d);
 $('#h-t').textContent=TM.format(d);
 const left=own.filter(t=>!t.done&&t.date===today).length;
 $('#h-left').textContent=left?left+' task'+(left>1?'s':'')+' left today':'Nothing left for today';
 const nx=all.filter(t=>!t.done&&dueFor(t)>now).sort((a,b)=>dueFor(a)-dueFor(b))[0];
 if(nx){
  const n=new Date(dueFor(nx)),tmw=new Date(d);tmw.setDate(tmw.getDate()+1);
  const when=ymd(n)===today?'today':ymd(n)===ymd(tmw)?'tomorrow':WS.format(n)+' '+DM.format(n);
  $('#h-next').textContent=tm(dueFor(nx))+' '+when+' — '+nx.text+(nx.inc?' (from '+nx.by+')':'');
 }else $('#h-next').textContent='none set';
}
T.onchange=()=>render();

const tDate=$('#t-date'),tText=$('#t-text'),tTime=$('#t-time');
function readout(){$('#t-read').textContent=okDate(tDate.value)?parse(tDate.value).getFullYear()+' · '+WD.format(parse(tDate.value)):''}
tDate.addEventListener('input',readout);
tDate.addEventListener('change',readout);
function newTask(text,date,time,team,tr){
 const t={id:rid(),text:text.slice(0,500),date,time,done:false,fired:false,snz:0,created:Date.now(),team:team||'',tr:!!(team&&tr)};
 const due=dueAt(t);
 if(due&&due<Date.now()-6e4)t.fired=true;
 return t;
}
$('#add').addEventListener('submit',e=>{
 e.preventDefault();
 const text=tText.value.trim(),date=tDate.value,time=tTime.value.slice(0,5);
 if(!text){tText.focus();toast('Type your task first.');return}
 if(!okDate(date)){tDate.focus();toast('Pick a date for this task.');return}
 const team=$('#t-share').value,t=newTask(text,date,time,team,$('#t-tr').value==='1');
 if(!match(t,filter,ymd(new Date())))filter='all';
 if(term&&!text.toLowerCase().includes(term.toLowerCase())){term='';$('#q').value=''}
 T.put(t);
 tText.value='';tTime.value='';tText.focus();
 const d=parse(date);
 const tn=teamById(team);
 toast('Added for '+WS.format(d)+' '+DM.format(d)+' '+d.getFullYear()+(time?(t.fired?' · that time has already passed':' · reminder at '+tm(dueAt(t))):'')+(tn?' · shared with '+tn.name:''));
});
$('#t-share').addEventListener('change',e=>{$('#t-trbox').hidden=!e.target.value});
$('.quick').addEventListener('click',e=>{
 const b=e.target.closest('[data-q]');if(!b)return;
 const q=b.dataset.q;
 if(q[0]==='m'){
  const d=new Date(Date.now()+Number(q.slice(1))*6e4);
  tDate.value=ymd(d);tTime.value=pad(d.getHours())+':'+pad(d.getMinutes());
 }else{const d=new Date();d.setDate(d.getDate()+Number(q));tDate.value=ymd(d)}
 readout();
 if(!tText.value.trim())tText.focus();
});
$('#tabs').addEventListener('click',e=>{const b=e.target.closest('[data-f]');if(!b)return;filter=b.dataset.f;render()});
$('#q').addEventListener('input',e=>{term=e.target.value.trim();render()});
function removeTask(id){
 const t=T.items.get(id);if(!t)return;
 T.drop(id);
 toast('Task deleted',()=>T.restore(Object.assign({},t)));
}
rowsEl.addEventListener('click',e=>{
 const b=e.target.closest('button[data-a]');if(!b)return;
 const id=b.closest('tr').dataset.id,a=b.dataset.a;
 if(a==='del')removeTask(id);else openEd(id,a==='time'?'time':'text');
});
rowsEl.addEventListener('change',e=>{
 const c=e.target;if(c.dataset.a!=='done')return;
 const t=T.items.get(c.closest('tr').dataset.id);if(!t)return;
 T.put(Object.assign({},t,{done:c.checked}));
 if(c.checked)toast('Marked done',()=>{const x=T.items.get(t.id);if(x)T.put(Object.assign({},x,{done:false}))});
});
$('#clear').addEventListener('click',()=>{
 const d=[...T.items.values()].filter(t=>t.done);
 if(!d.length){toast('No finished tasks to clear.');return}
 d.forEach(t=>T.drop(t.id));
 toast('Cleared '+d.length+' finished task'+(d.length>1?'s':''),()=>d.forEach(t=>T.restore(Object.assign({},t))));
});

const ed=$('#ed');let edId=null;
function openEd(id,focus){
 const t=T.items.get(id);if(!t)return;
 edId=id;
 $('#e-text').value=t.text;$('#e-date').value=t.date;$('#e-time').value=t.time;$('#e-done').checked=t.done;
 shareOpts($('#e-share'),t.team);$('#e-tr').value=t.tr?'1':'0';
 $('#e-sharebox').hidden=!SH.teams.length;$('#e-trbox').hidden=!$('#e-share').value;
 ed.showModal();
 (focus==='time'?$('#e-time'):$('#e-text')).focus();
}
$('#edf').addEventListener('submit',e=>{
 e.preventDefault();
 const t=T.items.get(edId);if(!t){ed.close();return}
 const text=$('#e-text').value.trim(),date=$('#e-date').value,time=$('#e-time').value.slice(0,5);
 if(!text){$('#e-text').focus();return}
 if(!okDate(date)){$('#e-date').focus();return}
 const team=SH.teams.length?$('#e-share').value:(teamById(t.team)?t.team:'');
 const n=Object.assign({},t,{text:text.slice(0,500),date,time,done:$('#e-done').checked,team,tr:!!team&&$('#e-tr').value==='1'});
 if(date!==t.date||time!==t.time){n.snz=0;n.fired=!!time&&at(date,time)<Date.now()-6e4}
 ed.close();T.put(n);
});
$('#e-share').addEventListener('change',e=>{$('#e-trbox').hidden=!e.target.value});
$('#e-cancel').addEventListener('click',()=>ed.close());
$('#e-clear').addEventListener('click',()=>{$('#e-time').value='';$('#e-time').focus()});
$('#e-del').addEventListener('click',()=>{const id=edId;ed.close();removeTask(id)});

/* ---------- notes ---------- */
const nWrap=$('#notes-wrap'),nList=$('#nitems'),nEd=$('#ned'),pl=$('#n-points'),nLines=$('#n-lines');
let nf='all',nterm='',openId=null;
const nTitle=n=>n.title.trim()||(n.kind==='thought'?'Untitled thought':n.kind==='casual'?'Untitled casual information':'Untitled '+KINDS[n.kind].toLowerCase()+' note');
// casual information notes have no key points: any kept from another type stay hidden (and come back if it changes back)
const nPts=n=>n.kind==='casual'?[]:n.points;
const nPrev=n=>{const p=nPts(n).find(p=>p.t.trim());return(n.body.trim()||(p?p.t:'')).slice(0,160)};
const nImp=n=>n.imp||nPts(n).some(p=>p.imp);
const nTicks=n=>{const cs=new Set(n.checks||[]);let all=0,done=0;n.body.split('\n').forEach((l,i)=>{if(l.trim()){all++;if(cs.has(i))done++}});return[done,all]};
const nEmpty=n=>!n.title.trim()&&!n.body.trim()&&!n.points.some(p=>p.t.trim());
const nFind=n=>(n.title+' '+n.body+' '+nPts(n).map(p=>p.t).join(' ')).toLowerCase();
const wide=()=>matchMedia('(min-width:900px)').matches;
const nKey=n=>n.inc?n.key:n.id;
function nItem(n){
 const d=new Date(n.created),c=nPts(n).length,[td,ta]=nTicks(n),k=nKey(n),team=sharedTeam(n);
 const share=n.inc?`<span class="kt team">From ${esc(n.by)} · ${esc(n.teamName)}</span>`:team?`<span class="kt team">Shared · ${esc(team.name)}</span>`:'';
 return `<button type="button" class="ni" data-nid="${esc(k)}" aria-current="${k===openId}">
<span class="nd"><span>${d.getFullYear()}</span><span>${DM.format(d)}</span><span>${WS.format(d)}</span><span>${tm(n.created)}</span></span>
<span class="nt">${esc(nTitle(n))}</span>
<span class="np">${esc(nPrev(n))}</span>
<span class="nk"><span class="kt">${KINDS[n.kind]}</span>${share}${nImp(n)?'<span class="kt imp">Important</span>':''}${c?`<span class="pc">${c} point${c>1?'s':''}</span>`:''}${td?`<span class="pc">${td} of ${ta} done</span>`:''}</span>
</button>`;
}
function renderNotes(remote){
 const all=[...N.items.values(),...SH.notes.values()].sort((a,b)=>b.created-a.created);
 const cnt={all:all.length,meeting:0,discussion:0,thought:0,casual:0,imp:0,shared:0};
 all.forEach(n=>{cnt[n.kind]++;if(nImp(n))cnt.imp++;if(sharedTeam(n))cnt.shared++});
 Object.keys(cnt).forEach(k=>{$('#nc-'+k).textContent=cnt[k]});
 $$('#kinds button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.k===nf)));
 const s=nterm.toLowerCase();
 const list=all.filter(n=>(nf==='all'||(nf==='imp'?nImp(n):nf==='shared'?!!sharedTeam(n):n.kind===nf))&&(!s||nFind(n).includes(s)));
 const ae=document.activeElement,fid=ae&&nList.contains(ae)?ae.dataset.nid:null;
 nList.innerHTML=list.length?list.map(nItem).join(''):`<p class="nempty">${!all.length?'No notes yet. Start a meeting note, a discussion, a thought or casual information with the buttons above.':s?'No notes contain “'+esc(nterm)+'”.':'No notes of this type yet.'}</p>`;
 if(fid){const el=nList.querySelector('[data-nid="'+CSS.escape(fid)+'"]');if(el)el.focus()}
 $('#h-notes').textContent=all.length?all.length+' note'+(all.length>1?'s':'')+(cnt.imp?' · '+cnt.imp+' important':''):'No notes yet';
 if(openId&&!noteByKey(openId)){closeNote();return}
 if(remote&&openId&&!nEd.contains(document.activeElement))fillNote();
}
N.onchange=remote=>renderNotes(remote);
function stamp(n){
 const u=new Date(n.updated),when=(ymd(u)===ymd(new Date())?'':DM.format(u)+' ')+tm(n.updated);
 $('#n-saved').textContent=n.inc?'Last edited by '+n.by+' · '+when:'Saved automatically · last edited '+when;
}
function renderPoints(n){
 const ro=!!n.inc;
 pl.classList.toggle('ro',ro);
 pl.innerHTML=n.points.map(p=>`<li data-pid="${p.id}"${p.imp?' class="imp"':''}>
<span class="pt">${p.at?tm(p.at):''}</span>
<input class="ptx" type="text" maxlength="300" value="${esc(p.t)}" aria-label="Point"${ro?' readonly':''}>
${ro?'':`<button type="button" class="ib" data-pa="imp" aria-pressed="${p.imp}" aria-label="Important" title="Mark as important">${ICON.flag}</button>
<button type="button" class="ib" data-pa="todo" aria-pressed="${p.todo}" aria-label="Add to to-do list" title="${p.todo?'Added to your to-do list':'Add to today’s to-do list'}">${ICON.todo}</button>
<button type="button" class="ib" data-pa="del" aria-label="Remove point" title="Remove point">${ICON.x}</button>`}
</li>`).join('');
 $('#n-pempty').hidden=n.points.length>0||ro;
}
function fillNote(){
 const n=noteByKey(openId);if(!n)return;
 const ro=!!n.inc;
 $('#ned-empty').hidden=true;$('#ned-body').hidden=false;
 nEd.classList.toggle('ro',ro);
 $('#n-title').value=n.title;$('#n-title').readOnly=ro;
 $('#n-title').placeholder=n.kind==='casual'?'Title, for example Useful phone numbers':'Title, for example Weekly team meeting';
 $('#n-kp').hidden=n.kind==='casual';
 $$('input[name=nk]').forEach(r=>{r.checked=r.value===n.kind;r.disabled=ro});
 $('#n-imp').setAttribute('aria-pressed',String(n.imp));
 $('#n-imp').hidden=ro;$('#n-del').hidden=ro;$('#n-pform').hidden=ro;
 $('#n-sharebox').hidden=ro||!SH.teams.length;
 if(!ro)shareOpts($('#n-share'),n.team);
 $('#n-by').hidden=!ro;
 if(ro)$('#n-by').textContent='Shared by '+n.by+' with '+n.teamName+'. Only '+n.by+' can change this note.';
 const d=new Date(n.created);
 $('#m-y').textContent=d.getFullYear();$('#m-d').textContent=DM.format(d);
 $('#m-wl').textContent=WD.format(d);$('#m-ws').textContent=WS.format(d);$('#m-t').textContent=tm(n.created);
 stamp(n);renderPoints(n);renderLines(n);
}
function dropIfEmpty(id){const o=N.items.get(id);if(o&&nEmpty(o))N.drop(id)}
function openNote(id,focus){
 if(openId&&openId!==id){const old=openId;openId=null;dropIfEmpty(old)}
 openId=id;fullWarned=false;nWrap.classList.add('open');fillNote();renderNotes();
 if(!wide())$('#v-notes').scrollIntoView({block:'start'});
 if(focus)$('#n-title').focus();
}
function openRecent(){const r=[...N.items.values(),...SH.notes.values()].sort((a,b)=>b.created-a.created)[0];if(r)openNote(nKey(r))}
function closeNote(){
 openId=null;nWrap.classList.remove('open');
 $('#ned-body').hidden=true;$('#ned-empty').hidden=false;
}
function edit(fn,lazy){
 const n=N.items.get(openId);if(!n)return null;
 fn(n);n.updated=Date.now();N.put(n,lazy);stamp(n);return n;
}
$('.newn').addEventListener('click',e=>{
 const b=e.target.closest('[data-new]');if(!b)return;
 const now=Date.now(),n={id:rid(),kind:b.dataset.new,title:'',body:'',checks:[],points:[],imp:false,created:now,updated:now};
 nf='all';nterm='';$('#nq').value='';
 N.put(n);openNote(n.id,true);
});
nList.addEventListener('click',e=>{const b=e.target.closest('[data-nid]');if(b)openNote(b.dataset.nid)});
$('#kinds').addEventListener('click',e=>{const b=e.target.closest('[data-k]');if(!b)return;nf=b.dataset.k;renderNotes()});
$('#nq').addEventListener('input',e=>{nterm=e.target.value.trim();renderNotes()});
$('#n-back').addEventListener('click',()=>{N.flushAll();const id=openId;closeNote();dropIfEmpty(id);renderNotes();$('#v-notes').scrollIntoView({block:'start'})});
$('#n-title').addEventListener('input',e=>edit(n=>{n.title=e.target.value.slice(0,200)},true));
$('#n-share').addEventListener('change',e=>{const n=edit(n=>{n.team=e.target.value});if(n){renderNotes();const t=teamById(n.team);toast(t?'Shared with '+t.name:'Only you can see this note now')}});
$('#n-title').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('#n-point').focus()}});
/* Notes checklist: one tick box per line. Enter starts a new line; Backspace at
   the start of a line joins it to the line above. Saved as plain text lines
   (body) plus the numbers of the ticked lines (checks). */
const rowsOf=()=>[...nLines.children],taOf=r=>r.querySelector('.lt'),ckOf=r=>r.querySelector('input');
function lineRow(t,done,ro){
 const r=document.createElement('div');r.className='ln';r.setAttribute('role','listitem');
 r.innerHTML='<label class="chk"><input type="checkbox"></label><textarea class="lt" rows="1" enterkeyhint="enter"></textarea>';
 taOf(r).value=t;ckOf(r).checked=!!done;
 if(ro){taOf(r).readOnly=true;ckOf(r).disabled=true}
 tidyRow(r);return r;
}
function tidyRow(r){
 const done=ckOf(r).checked,empty=!taOf(r).value.trim();
 r.classList.toggle('done',done);r.classList.toggle('empty',empty);
 ckOf(r).setAttribute('aria-label',done?'Done, tap to untick':'Tick when done');
}
function growLine(ta){if(!ta.offsetParent)return;ta.style.height='auto';ta.style.height=ta.scrollHeight+'px'}
const growLines=()=>rowsOf().forEach(r=>growLine(taOf(r)));
function relabel(){
 const rs=rowsOf();
 rs.forEach((r,i)=>{const ta=taOf(r);ta.setAttribute('aria-label','Line '+(i+1));ta.placeholder=rs.length===1&&i===0&&!ta.readOnly?'Type a line, press Enter for the next one. Tick the box when it’s done.':''});
}
function renderLines(n){
 const cs=new Set(n.checks||[]);
 nLines.replaceChildren(...n.body.split('\n').map((t,i)=>lineRow(t,cs.has(i),!!n.inc)));
 relabel();growLines();
}
let fullWarned=false;
function saveLines(lazy){
 let body='';const checks=[];
 rowsOf().forEach((r,i)=>{if(i)body+='\n';body+=taOf(r).value;if(ckOf(r).checked)checks.push(i)});
 if(body.length>30000){body=body.slice(0,30000);if(!fullWarned){fullWarned=true;toast('This note is full. Start a new note for more lines.')}}
 const lc=body.split('\n').length;
 edit(n=>{n.body=body;n.checks=checks.filter(i=>i<lc)},lazy);
}
function caretTo(r,pos){const ta=taOf(r);ta.focus();const p=Math.min(pos,ta.value.length);ta.setSelectionRange(p,p)}
function joinRows(a,b){
 const ta=taOf(a),at=ta.value.length;
 if(!ta.value.trim())ckOf(a).checked=ckOf(b).checked;
 ta.value+=taOf(b).value;b.remove();
 tidyRow(a);growLine(ta);relabel();caretTo(a,at);saveLines(false);
}
nLines.addEventListener('input',e=>{
 const ta=e.target;if(!ta.classList.contains('lt'))return;
 const r=ta.closest('.ln');
 if(!/[\r\n]/.test(ta.value)){tidyRow(r);growLine(ta);saveLines(true);return}
 // Enter (or pasted lines): split this line into one row per line.
 const parts=ta.value.replace(/\r\n?/g,'\n').split('\n');
 let k=0,off=ta.selectionStart;
 while(k<parts.length-1&&off>parts[k].length){off-=parts[k].length+1;k++}
 const made=[r],wasDone=ckOf(r).checked;
 ta.value=parts[0];
 for(let i=1;i<parts.length;i++){const nr=lineRow(parts[i],false);made[i-1].after(nr);made.push(nr)}
 if(wasDone&&!parts[0].trim()){ckOf(r).checked=false;ckOf(made[1]).checked=true}
 made.forEach(x=>{tidyRow(x);growLine(taOf(x))});
 relabel();caretTo(made[k],off);saveLines(false);
});
nLines.addEventListener('change',e=>{
 if(e.target.type!=='checkbox')return;
 tidyRow(e.target.closest('.ln'));saveLines(false);
});
nLines.addEventListener('keydown',e=>{
 const ta=e.target;if(!ta.classList.contains('lt')||e.isComposing||ta.readOnly)return;
 const r=ta.closest('.ln'),s=ta.selectionStart,en=ta.selectionEnd,len=ta.value.length;
 const prev=r.previousElementSibling,next=r.nextElementSibling,oneLine=ta.scrollHeight<=44;
 if(e.key==='Backspace'&&s===0&&en===0&&prev){e.preventDefault();joinRows(prev,r)}
 else if(e.key==='Delete'&&s===len&&en===len&&next){e.preventDefault();joinRows(r,next)}
 else if(e.key==='ArrowUp'&&prev&&s===en&&(oneLine||s===0)){e.preventDefault();caretTo(prev,s)}
 else if(e.key==='ArrowDown'&&next&&s===en&&(oneLine||s===len)){e.preventDefault();caretTo(next,s)}
});
// A tap on the empty space under the lines puts the cursor at the end of the last line.
nLines.addEventListener('click',e=>{if(e.target===nLines){const l=rowsOf().pop();if(l)caretTo(l,Infinity)}});
let growRaf=0;
addEventListener('resize',()=>{cancelAnimationFrame(growRaf);growRaf=requestAnimationFrame(()=>{if(openId)growLines()})});
nEd.addEventListener('focusout',()=>N.flushAll());
$('#kseg').addEventListener('change',e=>{if(e.target.name==='nk'){edit(n=>{n.kind=e.target.value});fillNote()}});
$('#n-imp').addEventListener('click',()=>{const n=edit(n=>{n.imp=!n.imp});if(n)$('#n-imp').setAttribute('aria-pressed',String(n.imp))});
$('#n-del').addEventListener('click',()=>{
 const n=N.items.get(openId);if(!n)return;
 const copy=JSON.parse(JSON.stringify(n));
 N.drop(n.id);
 if(nEmpty(copy))return;
 toast('Note deleted',()=>{const r=cleanNote(copy);if(r){N.restore(r);openNote(r.id)}});
});
$('#n-pform').addEventListener('submit',e=>{
 e.preventDefault();
 const inp=$('#n-point'),t=inp.value.trim();if(!t)return;
 const n=N.items.get(openId);if(!n)return;
 if(n.points.length>=150){toast('This note is full. Start a new note for more points.');return}
 edit(n=>{n.points.push({id:pid(),t:t.slice(0,300),imp:false,todo:false,at:Date.now()})});
 inp.value='';renderPoints(N.items.get(openId));inp.focus();
});
pl.addEventListener('input',e=>{
 if(!e.target.classList.contains('ptx'))return;
 const id=e.target.closest('li').dataset.pid;
 edit(n=>{const p=n.points.find(p=>p.id===id);if(p)p.t=e.target.value.slice(0,300)},true);
});
pl.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.classList.contains('ptx')){e.preventDefault();$('#n-point').focus()}});
pl.addEventListener('click',e=>{
 const b=e.target.closest('[data-pa]');if(!b)return;
 const n=N.items.get(openId);if(!n)return;
 const id=b.closest('li').dataset.pid,a=b.dataset.pa,i=n.points.findIndex(p=>p.id===id);if(i<0)return;
 const p=n.points[i];
 if(a==='todo'){
  const text=p.t.trim();if(!text){toast('Type the point first.');return}
  T.put(newTask(text,ymd(new Date()),''));
  edit(n=>{n.points[i].todo=true});
  toast('Added to today’s to-do list');
 }else if(a==='imp')edit(n=>{n.points[i].imp=!n.points[i].imp});
 else if(a==='del'){
  const cp=Object.assign({},p),nid=n.id;
  edit(n=>{n.points.splice(i,1)});
  toast('Point removed',()=>{const m=N.items.get(nid);if(!m)return;m.points.splice(Math.min(i,m.points.length),0,cp);m.updated=Date.now();N.put(m);if(openId===nid)renderPoints(m)});
 }
 renderPoints(N.items.get(openId));
 const again=pl.querySelector('li[data-pid="'+id+'"] [data-pa="'+a+'"]');
 if(again)again.focus();else $('#n-point').focus();
});

/* ---------- team page ---------- */
const tList=$('#tlist');
function renderTeams(){
 if(!me)return;
 const n=SH.teams.length;
 $('#h-team').textContent=n?'You are in '+n+' team'+(n>1?'s':''):'Share tasks and notes with your team';
 if(!n){
  tList.innerHTML=`<div class="tbox tempty">${ICON.team}<b>You are not in a team yet</b><p>Create a team and send its code to your team members, or join a team with a code someone sent you.</p></div>`;
  return;
 }
 const nT=id=>[...T.items.values()].filter(t=>t.team===id).length+[...SH.tasks.values()].filter(t=>t.team===id).length;
 const nN=id=>[...N.items.values()].filter(x=>x.team===id).length+[...SH.notes.values()].filter(x=>x.team===id).length;
 tList.innerHTML=SH.teams.map(t=>`<div class="tbox tcard" data-tid="${esc(t.id)}">
<div class="th"><h2>${esc(t.name)}</h2>${t.owner?'<span class="kt">You own this team</span>':''}</div>
<div class="tcode"><span>Team code</span><b>${esc(t.code)}</b><button type="button" class="ghost" data-ta="copy">Copy code</button>${t.owner?'<button type="button" class="ghost" data-ta="code">New code</button>':''}</div>
<p class="sm">Send this code to people you want in the team. ${nT(t.id)} shared task${nT(t.id)===1?'':'s'} · ${nN(t.id)} shared note${nN(t.id)===1?'':'s'}</p>
<h3>Members (${t.members.length})</h3>
<ul class="mem">${t.members.map(m=>`<li><span class="av s">${esc((m.name||'?').trim().charAt(0).toUpperCase()||'?')}</span><span class="mname">${esc(m.name)}${m.you?' <small>(you)</small>':''}${m.owner?' <span class="own">Owner</span>':''}</span>${t.owner&&!m.you?`<button type="button" class="lnk" data-ta="rm" data-uid="${esc(m.uid)}" data-name="${esc(m.name)}">Remove</button>`:''}</li>`).join('')}</ul>
<div class="acts"><button type="button" class="ghost" data-ta="leave">Leave team</button>${t.owner?'<button type="button" class="ghost danger" data-ta="del">Delete team</button>':''}</div>
</div>`).join('');
}
async function teamCall(method,url,body,msg){
 try{
  const j=await api(method,url,body||{});
  if(j.teams){SH.teams=j.teams}
  await Promise.all([T.load(),N.load()]);
  await loadShared();
  if(msg)toast(msg);
  return j;
 }catch(x){if(x.status===401&&x.message==='Please log in again.')expired();else toast(x.message);return null}
}
tList.addEventListener('click',async e=>{
 const b=e.target.closest('[data-ta]');if(!b)return;
 const card=b.closest('[data-tid]'),id=card.dataset.tid,t=teamById(id);if(!t)return;
 const a=b.dataset.ta,u='/api/teams/'+encodeURIComponent(id);
 if(a==='copy'){
  try{await navigator.clipboard.writeText(t.code);toast('Team code copied: '+t.code)}
  catch(x){toast('Team code: '+t.code)}
 }
 else if(a==='code'){if(confirm('Make a new code for '+t.name+'? The old code stops working. People already in the team stay in it.'))teamCall('POST',u+'/code',{},'New team code made.')}
 else if(a==='rm'){if(confirm('Remove '+b.dataset.name+' from '+t.name+'? What they shared with the team becomes private to them.'))teamCall('DELETE',u+'/members/'+encodeURIComponent(b.dataset.uid),{},b.dataset.name+' was removed.')}
 else if(a==='leave'){if(confirm('Leave '+t.name+'? What you shared with this team becomes private, and you stop seeing what others shared.'))teamCall('POST',u+'/leave',{},'You left '+t.name+'.')}
 else if(a==='del'){if(confirm('Delete '+t.name+' for everyone? Everything shared with it becomes private to the person who made it.'))teamCall('DELETE',u,{},t.name+' was deleted.')}
});
$('#tc-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const err=$('#tc-err'),name=$('#tc-name').value.trim();err.textContent='';
 if(!name){err.textContent='Give your team a name.';$('#tc-name').focus();return}
 try{const j=await api('POST','/api/teams',{name});SH.teams=j.teams;$('#tc-name').value='';await loadShared();const t=teamById(j.team);toast('Team created. Send its code '+(t?t.code:'')+' to your team members.')}
 catch(x){if(x.status===401&&x.message==='Please log in again.')return expired();err.textContent=x.message}
});
$('#tj-form').addEventListener('submit',async e=>{
 e.preventDefault();
 const err=$('#tj-err'),code=$('#tj-code').value.trim();err.textContent='';
 if(!code){err.textContent='Enter the team code.';$('#tj-code').focus();return}
 try{const j=await api('POST','/api/teams/join',{code});SH.teams=j.teams;$('#tj-code').value='';await loadShared();toast('You joined '+j.name+'.')}
 catch(x){if(x.status===401&&x.message==='Please log in again.')return expired();err.textContent=x.message}
});

/* ---------- pages ---------- */
let view='todo';
const VIEWS={todo:['My to-do list','To-do list'],notes:['My notes','Notes'],team:['My teams','Teams']};
function show(){
 view=location.hash==='#notes'?'notes':location.hash==='#team'?'team':'todo';
 $$('[data-v]').forEach(el=>{el.hidden=el.dataset.v!==view});
 $$('[data-nav]').forEach(a=>{if(a.dataset.nav===view)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 $('#h1').textContent=VIEWS[view][0];
 document.title=VIEWS[view][1]+' · Planner';
 if(view==='team')renderTeams();
 if(view==='notes'){if(!openId&&wide())openRecent();renderNotes();if(openId)growLines()}
 else if(openId){N.flushAll();const id=openId,n=N.items.get(id);if(n&&nEmpty(n)){closeNote();dropIfEmpty(id)}}
}
addEventListener('hashchange',()=>{if(me){show();window.scrollTo(0,0)}});

/* ---------- reminders ---------- */
let ac=null;
function sndNote(){
 const now=Date.now(),need=!!me&&!(ac&&ac.state==='running')&&([...T.items.values()].some(t=>!t.done&&dueAt(t)>now)||[...SH.tasks.values()].some(t=>!t.done&&dueFor(t)>now));
 $('#snd').hidden=!need;
}
function unlock(){
 try{
  if(!ac){const A=window.AudioContext||window.webkitAudioContext;if(A){ac=new A();ac.onstatechange=sndNote}}
  if(ac&&ac.state!=='running')ac.resume().then(sndNote,()=>{});
 }catch(e){}
 sndNote();
}
addEventListener('pointerdown',unlock,true);
addEventListener('keydown',unlock,true);
function chime(){
 if(!ac||ac.state!=='running')return;
 chimeInto(ac,ac.currentTime+.02);
}
// A loud alarm chime: as loud as the device's volume allows (the system volume still sets the
// limit; no website can go past it). Bright tones at the pitches the ear hears best, rung twice,
// then a compressor and a soft limiter bring it up to full level without crackling.
function chimeInto(ctx,t0){
 const comp=ctx.createDynamicsCompressor(),pre=ctx.createGain(),drive=ctx.createWaveShaper(),out=ctx.createGain();
 comp.threshold.value=-30;comp.knee.value=6;comp.ratio.value=12;comp.attack.value=.002;comp.release.value=.2;
 const n=1024,curve=new Float32Array(n),k=3;
 for(let i=0;i<n;i++){const x=i/(n-1)*2-1;curve[i]=Math.tanh(k*x)/Math.tanh(k)}
 drive.curve=curve;pre.gain.value=2.2;out.gain.value=.97;
 comp.connect(pre);pre.connect(drive);drive.connect(out);out.connect(ctx.destination);
 const wave=ctx.createPeriodicWave(new Float32Array([0,0,0,0,0]),new Float32Array([0,1,.5,.3,.18]));
 [[1568,0],[2093,.15],[2637,.3],[1568,.6],[2093,.75],[2637,.9]].forEach(([f,d])=>{
  const o=ctx.createOscillator(),g=ctx.createGain(),s=t0+d;
  o.setPeriodicWave(wave);o.frequency.value=f;
  g.gain.setValueAtTime(.0001,s);g.gain.exponentialRampToValueAtTime(1,s+.01);g.gain.exponentialRampToValueAtTime(.0001,s+.5);
  o.connect(g);g.connect(comp);o.start(s);o.stop(s+.55);
 });
}
const canNote='Notification' in window&&window.isSecureContext;
let swReg=null;
if('serviceWorker' in navigator&&window.isSecureContext){navigator.serviceWorker.register('/sw.js').then(r=>{swReg=r},()=>{})}
function alertsNote(){$('#alrt').hidden=!(me&&canNote&&Notification.permission==='default')}
$('#alrt-btn').addEventListener('click',()=>{
 try{Promise.resolve(Notification.requestPermission()).then(p=>{alertsNote();if(p==='granted'){toast('Pop-up alerts are on.');pushSetup()}else if(p==='denied')toast('Pop-up alerts are blocked. You can allow them in your browser’s site settings.')},alertsNote)}catch(e){alertsNote()}
});
async function notify(t){
 if(!(canNote&&Notification.permission==='granted'))return;
 const title=t.inc?'Team reminder from '+t.by:'Reminder';
 const opts={body:t.text,tag:'task-'+(t.inc?t.key:t.id),requireInteraction:true,vibrate:[300,150,300,150,300],icon:'/icon-192.png',badge:'/icon-192.png'};
 try{if(swReg){await swReg.showNotification(title,opts);return}}catch(e){}
 try{const n=new Notification(title,opts);n.onclick=()=>{window.focus();n.close()}}catch(e){}
}
/* ---------- reminder alerts from the server (Web Push) ---------- */
// With pop-up alerts allowed, the server also sends each reminder at its time, so it arrives even
// when this tab is closed, or paused or unloaded by the browser, as long as the browser is running.
// A running page checks in every minute, and tells the server about reminders it rang itself.
let pushEp='',lastBeat=0;
const canPush=canNote&&'serviceWorker' in navigator&&'PushManager' in window;
const keyBytes=k=>{const s=atob(k.replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(s,c=>c.charCodeAt(0))};
let pushing=null;
function pushSetup(){
 if(!me||!canPush||Notification.permission!=='granted')return Promise.resolve();
 if(pushing)return pushing;
 pushing=(async()=>{
  try{
   const reg=await navigator.serviceWorker.ready;
   const {key}=await api('GET','/api/push/key');
   const want=keyBytes(key);
   let sub=await reg.pushManager.getSubscription();
   if(sub){
    const have=sub.options&&sub.options.applicationServerKey?new Uint8Array(sub.options.applicationServerKey):null;
    if(!have||have.length!==want.length||have.some((b,i)=>b!==want[i])){await sub.unsubscribe();sub=null}
   }
   if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:want});
   const j=sub.toJSON();
   await api('POST','/api/push/subscribe',{endpoint:j.endpoint,keys:j.keys,tz:Intl.DateTimeFormat().resolvedOptions().timeZone});
   pushEp=j.endpoint;lastBeat=Date.now();
  }catch(e){pushEp=''}
  pushing=null;
 })();
 return pushing;
}
function beat(){
 if(!me||!pushEp||Date.now()-lastBeat<60000)return;
 lastBeat=Date.now();
 api('POST','/api/push/beat',{endpoint:pushEp}).then(j=>{if(j&&j.ok===false)pushSetup()},()=>{});
}
async function pushOff(){
 const ep=pushEp;pushEp='';
 if(!ep)return;
 try{await api('DELETE','/api/push/subscribe',{endpoint:ep})}catch(e){}
 try{const reg=await navigator.serviceWorker.ready,s=await reg.pushManager.getSubscription();if(s)await s.unsubscribe()}catch(e){}
}
// this page rang a reminder: the server then sends no alert for it to this browser
function rang(tag,at){if(me&&at)api('POST','/api/push/rang',pushEp?{tag,at,endpoint:pushEp}:{tag,at}).catch(()=>{})}
addEventListener('pageshow',e=>{if(e.persisted&&me)pushSetup()});
function closeNotes(id){try{if(swReg)swReg.getNotifications({tag:'task-'+id}).then(ns=>ns.forEach(n=>n.close()),()=>{})}catch(e){}}
$('#test').addEventListener('click',()=>{unlock();setTimeout(()=>{if(ac&&ac.state==='running'){chime();toast('That is the reminder chime.')}else toast('Sound is blocked in this browser; reminders will still pop up on screen.')},150)});

const rg=$('#ring'),rq=[];
let chimeAt=Infinity,chimeN=0;
function ring(id){if(!rq.includes(id))rq.push(id);if(!rg.open)showRing();else $('#ring-more').textContent=(rq.length-1)+' more waiting'}
function showRing(){
 while(rq.length&&!taskByKey(rq[0]))rq.shift();
 if(!rq.length){stopRing();return}
 const t=taskByKey(rq[0]),d=parse(t.date),team=sharedTeam(t);
 $('#ring-t').textContent=t.text;
 $('#ring-k').textContent=(t.inc?'Team reminder · ':'Reminder · ')+tm(dueFor(t))+' · '+WD.format(d)+' '+DM.format(d)+' '+d.getFullYear();
 $('#ring-from').hidden=!team;
 $('#ring-from').textContent=t.inc?'From '+t.by+' · '+t.teamName:team?'Also ringing for your team · '+team.name:'';
 rg.querySelector('[data-r="done"]').hidden=!!t.inc;
 $('#ring-more').textContent=rq.length>1?(rq.length-1)+' more waiting':'';
 if(!rg.open)rg.showModal();
 document.title='Reminder: '+t.text;
 chimeN=0;chimeAt=0;soundTick();
 try{if(navigator.vibrate)navigator.vibrate([300,150,300,150,300])}catch(e){}
 notify(t);
}
function soundTick(){
 if(!rg.open||Date.now()<chimeAt)return;
 chime();chimeN++;
 chimeAt=chimeN>=40?Infinity:Date.now()+(chimeN<15?3000:60000);
}
function stopRing(){chimeAt=Infinity;if(rg.open)rg.close();if(me)document.title=VIEWS[view][1]+' · Planner'}
function ringAct(a){
 const id=rq.shift(),t=taskByKey(id);
 closeNotes(id);
 if(t&&t.inc){
  if(a!=='x'&&a!=='done'){const s=Date.now()+Number(a)*6e4;R.put({id:rKey(t),at:incState(t).base,fired:false,snz:s});render();toast('Snoozed until '+tm(s))}
 }
 else if(t&&a==='done'){T.put(Object.assign({},t,{done:true}));toast('Marked done')}
 else if(t&&a!=='x'){const s=Date.now()+Number(a)*6e4;T.put(Object.assign({},t,{snz:s,fired:false}));toast('Snoozed until '+tm(s))}
 if(rq.length)showRing();else stopRing();
}
rg.addEventListener('click',e=>{const b=e.target.closest('[data-r]');if(b)ringAct(b.dataset.r)});
rg.addEventListener('cancel',e=>{e.preventDefault();ringAct('x')});
let lateAt=0;
function check(fresh){
 const now=Date.now();let late=false;
 for(const t of [...T.items.values()]){
  if(t.done||t.fired)continue;
  const due=dueAt(t);
  // ring only for times that arrive while this page is open (on screen or minimized)
  if(!due||due>now||due<bootAt-6e4||now-due>864e5)continue;
  // well past its time: this tab was probably paused, and the server may have sent it already
  if(pushEp&&!fresh&&now-due>12e4){late=true;continue}
  T.put(Object.assign({},t,{fired:true}));
  ring(t.id);rang('task-'+t.id,due);
 }
 // team reminders set by someone else for "me and my team"
 for(const t of [...SH.tasks.values()]){
  if(t.done||!t.tr||!t.time)continue;
  const st=incState(t);
  if(st.fired)continue;
  const s=seen.get(t.key),from=Math.max(bootAt,s&&s.base===st.base?s.at:0);
  if(!st.due||st.due>now||(!st.snz&&st.due<from-6e4)||now-st.due>864e5)continue;
  if(pushEp&&!fresh&&now-st.due>12e4){late=true;continue}
  R.put({id:rKey(t),at:st.base,fired:true,snz:st.snz});
  ring(t.key);rang('task-'+t.key,st.due);
 }
 if(late&&now-lateAt>3e4){lateAt=now;Promise.all([T.load(),R.load()]).then(()=>check(true),()=>check(true))}
}
let lastMin='';
function tick(){
 if(!me)return;
 const d=new Date(),k=ymd(d)+' '+d.getHours()+':'+d.getMinutes();
 if(k!==lastMin){lastMin=k;render()}
 check();soundTick();beat();
}
// a worker keeps time in minimized tabs, where page timers are slowed down
let wk=null;
try{
 wk=new Worker(URL.createObjectURL(new Blob(['setInterval(function(){postMessage(1)},1000)'],{type:'text/javascript'})));
 wk.onmessage=tick;wk.onerror=()=>{wk=null};
}catch(e){wk=null}
setInterval(()=>{if(!wk)tick()},1000);
// pick up changes made on your other devices
// team reminders are checked every 30 seconds even in a minimized tab, so they ring on time
let polls=0;
setInterval(()=>{
 if(!me)return;
 polls++;
 if(!document.hidden&&polls%2===0){T.load();N.load()}
 if(!document.hidden||SH.teams.length)loadShared();
},30000);
document.addEventListener('visibilitychange',()=>{
 if(!me)return;
 if(document.hidden)N.flushAll();
 else{tick();T.load();N.load();loadShared()}
});
addEventListener('pagehide',()=>{if(me){N.flushAll();T.flushAll();R.flushAll()}});

/* ---------- keyboard ---------- */
document.addEventListener('keydown',e=>{
 if(!me||e.key!=='/'||/^(INPUT|TEXTAREA)$/.test(e.target.tagName)||document.querySelector('dialog[open]'))return;
 e.preventDefault();
 if(view==='todo')tText.focus();else if(openId)$('#n-point').focus();
});

/* ---------- start ---------- */
tDate.value=ymd(new Date());readout();
setMode('login');setVia();fillPreview();
// A free server that has been quiet takes up to a minute to wake up. Until it answers,
// the loading screen keeps playing and the app asks again every few seconds.
(async()=>{
 const t0=Date.now(),NO='Cannot reach Planner right now. Check your connection, then reload the page.';
 const slow=setTimeout(()=>{$('#ld-msg').textContent='Waking up the server… after a quiet spell this can take up to a minute.'},4000);
 const done=()=>clearTimeout(slow);
 for(;;){
  try{
   const j=await api('GET','/api/me');
   if(j&&'user' in j){done();if(j.user)await enter(j.user);else showAuth('');return}
  }catch(e){
   if(e.status===0&&navigator.onLine===false){done();showAuth(NO);return}
   if(e.status>=400&&e.status<500){done();showAuth('');return}
  }
  if(Date.now()-t0>120000){done();showAuth(NO);return}
  await new Promise(r=>setTimeout(r,3000));
 }
})();
})();
