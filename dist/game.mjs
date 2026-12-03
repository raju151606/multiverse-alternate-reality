import {lives,places,people,actions,START,END,day,hour,time,money,copy,initial,opportunities,unavailable,log,advance,perform,routine,visibleNews,availablePeople,offers} from './world.mjs';

const paths={
  orbit:'<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="11" ry="4" transform="rotate(-35 12 12)"/><circle cx="12" cy="12" r="2" fill="currentColor"/>',
  person:'<circle cx="12" cy="7" r="3.2"/><path d="M5 21v-3a7 7 0 0 1 14 0v3"/>',
  people:'<circle cx="9" cy="7" r="3"/><path d="M2 20v-2a7 7 0 0 1 14 0v2M16 4a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5v2"/>',
  chevron:'<path d="m6 9 6 6 6-6"/>',
  pin:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  city:'<path d="M3 21h18M5 21V7l7-3v17m0-11 7 2v9M8 10v1m0 3v1m0 3v1m8-4v2"/>',
  home:'<path d="m3 11 9-8 9 8M5 10v11h14V10M10 21v-6h4v6"/>',
  train:'<rect x="5" y="3" width="14" height="15" rx="3"/><path d="M5 10h14m-11 8-3 4m11-4 3 4m-10-7h.01m6 0h.01"/>',
  civic:'<path d="m3 9 9-6 9 6H3Zm2 12h14m-16 0h18M7 10v8m5-8v8m5-8v8"/>',
  compass:'<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
  wallet:'<path d="M19 8V5H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v10H5a2 2 0 0 1-2-2V7m18 6h-5v4h5"/>',
  bolt:'<path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2m0-14-2 2M7 17l-2 2"/>',
  moon:'<path d="M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z"/>',
  cup:'<path d="M4 10h13v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5v-4Zm13 1h2a2 2 0 0 1 0 4h-2M5 22h12M9 7c2-2-2-3 0-5m4 5c2-2-2-3 0-5"/>',
  phone:'<path d="M8 3H5c-1 0-2 1-2 2 0 8 8 16 16 16 1 0 2-1 2-2v-3l-5-2-2 2a13 13 0 0 1-6-6l2-2-2-5Z"/>',
  case:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3M3 12c5 3 13 3 18 0m-9 1v3"/>',
  book:'<path d="M12 6c-3-3-6-3-10-2v15c4-1 7-1 10 2 3-3 6-3 10-2V4c-4-1-7-1-10 2v15"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  fast:'<path d="m3 5 9 7-9 7V5Zm9 0 9 7-9 7V5Z"/>',
  play:'<path d="m7 4 13 8-13 8V4Z" fill="currentColor"/>',
  branch:'<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10m12-10c0 6-12 1-12 10"/>',
  pause:'<path d="M8 5v14m8-14v14" stroke-width="4"/>'
};
const icon = id => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(paths[id]??'')+'</svg>';
const $ = selector => document.querySelector(selector);
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML=icon(el.dataset.icon);
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const parents=lives.map((_,i)=>({id:i,parent:null,name:'Original life',start:START,archived:false,state:initial(i)}));
const key='multiverse-delhi-2007-v1';
const fallback={active:0,next:3,branches:parents,selected:[0,1,2]};
let game=fallback;
try {
  const saved=JSON.parse(localStorage.getItem(key));
  if (saved?.branches?.some(b=>b.id===saved.active&&!b.archived)) game=saved;
} catch {}
let tab='world', tick=null, notice='', comparison=null, storageError=false;
const weekdays=['MON','TUE','WED','THU','FRI','SAT','SUN'];
const dialog=$('#dialog');
let trigger=null;
const branch=()=>game.branches.find(b=>b.id===game.active);
const state=()=>branch().state;
const save=()=>{
  try {localStorage.setItem(key,JSON.stringify(game));}
  catch {storageError=true;}
};
function sync(msg='') {
  notice=msg;
  save();
  render();
  if (!tick && document.activeElement===document.body) $('#advance').focus({preventScroll:true});
}

const portrait=i=>'<span class="portrait p'+i+'" aria-hidden="true"></span>';
const symbol=(id,cls='')=>'<span class="'+cls+'">'+icon(id)+'</span>';
const stat=(id,label,value)=>'<div class="stat"><span>'+icon(id)+label+'</span><strong>'+value+'</strong></div>';
const button=(cmd,value,label,style='secondary')=>'<button class="'+style+'" data-command="'+cmd+'" data-value="'+value+'">'+label+'</button>';
const item=(source,title,body)=>'<article class="item"><div class="source">'+source+'</div><h3>'+title+'</h3><p>'+body+'</p></article>';

function render() {
  const s=state();
  const life=lives[s.life];
  const place=places[s.place];
  $('#identity').innerHTML='<span class="section-label">YOUR LIFE</span><div class="identity-row">'+portrait(s.life)+'<div><h2>'+life.name+'</h2><p>'+(s.rank??life.role)+' · '+life.age+'</p></div></div>'+
    stat('wallet','Cash',money(s.cash))+stat('bolt','Energy',s.energy+'%')+'<div class="energy" aria-hidden="true"><b style="width:'+s.energy+'%"></b></div>';
  $('#districts').innerHTML=Object.entries(places).map(([key,p])=>'<button class="place '+(key===s.place?'current':'')+'" data-command="place" data-value="'+key+'" '+(key===s.place?'aria-current="location"':'')+'>'+symbol(p.icon)+'<span>'+p.name+'</span><small>'+(key===s.place?'HERE':p.minutes+'m')+'</small></button>').join('');
  const night=hour(s)>=19||hour(s)<6;
  $('#scene').dataset.place=s.place;
  $('#scene').dataset.night=night;
  $('#district-label').textContent=place.name.toUpperCase();
  $('#weather').innerHTML=icon(night?'moon':'sun')+(night?'9°C · NIGHT':'12°C · WINTER HAZE');
  $('#scene-kicker').textContent=place.label;
  $('#scene-title').textContent=place.name;
  $('#scene-description').textContent=night ? {circle:'Most shutters are down. A few lights remain on beneath the colonnade.',home:'Light spills into the lane from the houses. The upstairs radio is quiet.',market:'Buses idle under the lamps. The last passengers of the evening wait by the gate.',civic:'The municipal offices are closed. Steel shutters line the street.'}[s.place] : place.text;
  $('#scene-index').textContent=place.index+' / 2007';
  $('#slot').textContent=hour(s)<6?'BEFORE DAWN':hour(s)<12?'MORNING':hour(s)<17?'AFTERNOON':hour(s)<21?'EVENING':'NIGHT';
  $('#actions').innerHTML=opportunities(s).map(id=>{
    const a=actions[id], disabled=unavailable(s,id);
    return '<button class="action" data-command="action" data-value="'+id+'"'+(disabled?' aria-disabled="true"':'')+'>'+symbol(a.icon,'action-icon')+'<span class="action-copy"><strong>'+a.title+'</strong><small>'+(disabled||a.desc)+'</small></span></button>';
  }).join('');
  const feedback=storageError?'Progress is saved only while this tab stays open.':notice;
  if ($('#feedback').textContent!==feedback) $('#feedback').textContent=feedback;
  $('#clock').textContent=time(s);
  $('#date').textContent=weekdays[day(s)-1]+' '+day(s)+' JAN 2007';
  $('#week').innerHTML=weekdays.map((d,i)=>'<div class="day '+(i+1===day(s)?'active':i+1<day(s)?'past':'')+'" '+(i+1===day(s)?'aria-current="date"':'')+'><small>'+d+'</small>'+String(i+1).padStart(2,'0')+'</div>').join('');
  $('#advance').disabled=s.minute===END;
  $('#auto').classList.toggle('active',Boolean(tick));
  $('#auto').setAttribute('aria-label',tick?'Pause fast-forward':'Schedule and fast-forward');
  $('#auto').innerHTML=icon(tick?'pause':'fast');
  for (const btn of document.querySelectorAll('[data-command=tab]')) {
    btn.classList.toggle('selected',btn.dataset.value===tab);
    btn.setAttribute('aria-pressed',btn.dataset.value===tab);
  }
  renderActivity(s);
}

function renderActivity(s) {
  let content='';
  if (tab==='world') {
    const news=visibleNews(s);
    content='<h2 class="panel-title">Around you</h2><p class="tab-copy">News from the street, the papers and the radio.</p>'+
      news.map((n,i)=>'<article class="item"><button data-command="news" data-value="'+i+'"><div class="source">'+n.source+' · JAN '+n.day+'</div><h3>'+n.title+'</h3><p>'+n.summary+'</p></button></article>').join('');
  } else if (tab==='people') {
    content='<h2 class="panel-title">People you know</h2><p class="tab-copy">Speak to someone nearby, or call a contact.</p>'+
      availablePeople(s).map(([id,p])=>'<article class="item"><button data-command="person" data-value="'+id+'"><div class="source">'+(p.place===s.place?'HERE':id==='family'||s.ties[id]?'BY PHONE':places[p.place].name.toUpperCase())+'</div><h3>'+p.name+'</h3><p>'+p.role+' · '+(s.ties[id]>=5?'Close':s.ties[id]?'Familiar':'New encounter')+'</p></button></article>').join('');
  } else {
    content='<h2 class="panel-title">Your journal</h2><p class="tab-copy">'+lives[s.life].goal+'</p>'+
      offers(s).map(p=>item('OPEN APPOINTMENT',p.title,p.summary+' Available through Jan '+day({minute:p.until})+' at '+time({minute:p.until})+'.')).join('')+
      (s.log.length?s.log.map(entry=>item(entry.when,entry.title,entry.detail)).join(''):item('MON 1 JAN','A fresh week','Your decisions and their consequences will appear here.'));
  }
  $('#activity').innerHTML=content;
}
function show(category,title,body) {
  if (!dialog.open) trigger=document.activeElement;
  $('#dialog-content').innerHTML='<div class="dialog-head"><div><span class="section-label">'+category+'</span><h2 id="dialog-title">'+title+'</h2></div><button aria-label="Close" data-command="close">×</button></div>'+body;
  dialog.setAttribute('aria-labelledby','dialog-title');
  if (!dialog.open) dialog.showModal();
}
const intro = copy=>'<p class="dialog-copy">'+copy+'</p>';
const options = content=>'<div class="dialog-options">'+content+'</div>';
const option = (cmd,value,name,summary,leading='',disabled=false)=>'<button class="option" data-command="'+cmd+'" data-value="'+value+'" '+(disabled?'disabled':'')+'>'+leading+'<span class="main"><strong>'+name+'</strong><small>'+summary+'</small></span></button>';
const close = ()=>{if(dialog.open) dialog.close();};
dialog.addEventListener('close',()=>{if(trigger?.isConnected) trigger.focus();});
dialog.addEventListener('click',e=>{if (e.target===dialog) close();});

function actionDialog(id) {
  const a=actions[id], s=state();
  const blocked=unavailable(s,id);
  const person=people[a.person];
  const details=[a.time+' min',a.cost?money(a.cost)+' cost':'',a.gain?money(a.gain)+' expected':'',a.spend>0?'−'+a.spend+' energy':'+'+(-a.spend)+' energy'].filter(Boolean);
  show(places[s.place].name.toUpperCase(),a.title,
    intro(a.desc+'.'+(person&&person.place===s.place?' “'+person.first+'”':''))+
    '<div class="mini muted">'+details.join(' · ')+'</div>'+
    '<div class="dialog-buttons">'+(blocked?'<span class="muted">'+blocked+'</span>':button('perform',id,'Do it','primary'))+button('close','','Back')+'</div>');
}
function personDialog(id) {
  const p=people[id], s=state();
  const summary=(s.ties[id]??0)>=5?'You know each other well.':s.ties[id]?'You have spoken before.':'You have just met.';
  const specific=opportunities(s).filter(k=>actions[k].person===id&&k!=='call').map(k=>option('action',k,actions[k].title,unavailable(s,k)||actions[k].desc)).join('');
  show(p.role.toUpperCase(),p.name,intro('“'+p.first+'”')+intro(summary)+options(
    option('talk',id,p.place===s.place?'Catch up':'Call', '15 min · '+(p.place===s.place?'In person':'₹2 by phone'),symbol(p.place===s.place?'person':'phone','action-icon'))+specific));
}
function lifeDialog() {
  show('JANUARY 2007','Switch life',intro('Each life has its own save and sees Delhi from a different position.')+options(lives.map((life,i)=>
    option('life',i,life.name,life.role+' · '+life.goal,portrait(i),i===state().life)).join('')));
}
function advanceDialog() {
  const s=state();
  show('TIME','Advance time',intro('Appointments interrupt a wait when they become available.')+options(
    option('wait',60,'Wait one hour','Stay where you are.')+
    option('wait',180,'Wait three hours','Let the world move on around you.')+
    option('wait',day(s)*1440+480-s.minute,'Wait until tomorrow','Resume at 08:00 or when the week ends.')));
}
function scheduleDialog() {
  const s=state();
  show('ROUTINES','Fast-forward',intro('Time moves in steps. Calls about appointments and unexpected costs pause the clock.')+options(
    option('duty','',s.duty?'Scheduled: '+lives[s.life].duty:'Schedule: '+lives[s.life].duty,s.duty?'Select to turn off the daily routine.':'Handle this work once a day when possible.')+
    option('fast','','Start fast-forward',s.duty?'Allow the daily routine to run.':'Advance time without scheduled work.',symbol('fast','action-icon'),s.minute===END)));
}
function treeRows(same) {
  const children=id=>same.filter(b=>b.parent===id);
  const row=(b,depth)=>'<div class="timeline-row '+(depth?'child':'')+'" style="margin-left:'+depth*12+'px"><div><strong>'+esc(b.name)+'</strong><br><small class="muted">Jan '+day({minute:b.start})+' · '+time({minute:b.start})+' start'+(b.archived?' · Archived':'')+'</small></div>'+
    (b.id===game.active?'<span class="source">PLAYING</span>':b.archived?button('restore',b.id,'Restore'):button('resume',b.id,'Resume'))+
    (b.id===game.active||b.archived||b.parent===null?'':button('archive',b.id,'Archive'))+'</div>';
  const walk=(items,depth)=>items.map(b=>row(b,depth)+walk(children(b.id),depth+1)).join('');
  return walk(children(null),0);
}
function lifeSummary(b,other) {
  const s=b.state;
  const differing=s.log.find(entry=>!other.state.log.some(e=>e.title===entry.title&&e.detail===entry.detail&&e.when===entry.when));
  return item(esc(b.name),'JAN '+day(s)+' · '+time(s),money(s.cash)+' cash · '+s.energy+'% energy<br>'+esc(s.rank??lives[s.life].role)+'<br>'+esc(differing?.title??'No unique journal entry yet.'));
}
function timelineDialog() {
  const b=branch(), same=game.branches.filter(x=>x.state.life===b.state.life);
  const others=same.filter(x=>x.id!==b.id);
  const other=others.find(x=>x.id===comparison)??others.at(-1);
  const diff=other?'<div class="compare-picker"><label for="compare">Compare with</label><select id="compare">'+others.map(x=>'<option value="'+x.id+'" '+(x.id===other.id?'selected':'')+'>'+esc(x.name)+'</option>').join('')+'</select></div><div class="compare">'+lifeSummary(b,other)+lifeSummary(other,b)+'</div>':'';
  show(lives[b.state.life].name.toUpperCase(),'Timelines',
    intro('Copy this moment to try a different decision, or start a new branch on January 1. Original progress is kept.')+
    '<div class="dialog-buttons">'+button('fork','now','Fork this moment','primary')+button('fork','start','Fork January 1')+'</div>'+
    '<div class="timeline-list">'+treeRows(same)+'</div>'+diff);
}
function switchBranch(id) {
  const b=game.branches.find(b=>b.id===id && !b.archived);
  if (!b) return;
  game.active=id;
  game.selected[b.state.life]=id;
  comparison=null;
  tab='world';
  close();
  sync();
}
function pause() {
  if(tick){clearInterval(tick);tick=null;}
}
function begin() {
  close();
  tick=setInterval(()=>{
    const s=state();
    const step=routine(s);
    if(step||s.minute===END){
      pause();
      if(step) tab='journal';
      sync(step||'January 7 has ended. Your timeline is saved.');
    } else sync('Fast-forwarding. Use pause to stop.');
  },750);
  sync('Fast-forwarding. Use pause to stop.');
}
document.addEventListener('change',e=>{
  if(e.target.id==='compare') {
    comparison=Number(e.target.value);
    timelineDialog();
    $('#compare').focus();
  }
});
document.addEventListener('click',e=>{
  const btn=e.target.closest('[data-command]');
  if (!btn) return;
  const {command,value}=btn.dataset;
  const s=state();
  if (command==='auto'&&tick) {pause();sync('Fast-forward paused.');return;}
  if (tick && command!=='tab') {pause();sync('Fast-forward paused.');trigger=btn;}
  switch(command) {
    case 'close': close();break;
    case 'lives': lifeDialog();break;
    case 'life': switchBranch(game.selected[Number(value)]);break;
    case 'place': {
      if(value===s.place) break;
      const p=places[value];
      if (s.minute+p.minutes>END) {sync('The week ends before you can get there.');break;}
      const old=s.minute;
      const event=advance(s,p.minutes,true);
      if (s.minute-old===p.minutes) s.place=value;
      if(event) tab='journal';
      sync(event||'Arrived at '+p.name+'.');
      const active=$('[data-command="place"][data-value="'+value+'"]');
      if(active) active.focus({preventScroll:true});
      break;
    }
    case 'tab': tab=value;render();break;
    case 'action': actionDialog(value);break;
    case 'perform': close();sync(perform(s,value));break;
    case 'person': personDialog(value);break;
    case 'talk': {
      const p=people[value], cost=p.place!==s.place?2:0;
      if (s.minute+15>END||s.cash<cost) {close();sync('This conversation is unavailable now.');break;}
      s.cash-=cost;
      s.ties[value]=Math.min(8,(s.ties[value]??0)+1);
      advance(s,15);
      const message=p.name+' makes time to catch up.';
      log(s,'Catching up',message);
      close();sync(message);break;
    }
    case 'news': {
      const n=visibleNews(s)[Number(value)];
      show(n.source,n.title,intro(n.summary)+intro(n.detail)+(n.link?'<a href="'+n.link+'" target="_blank" rel="noopener">Historical source</a>':''));
      break;
    }
    case 'advance': advanceDialog();break;
    case 'wait': {
      close();
      const event=advance(s,Number(value),true);
      if(event) tab='journal';
      sync(event||(s.minute===END?'January 7 has ended. Your timeline is saved.':'It is now '+time(s)+' on January '+day(s)+'.'));
      break;
    }
    case 'auto': scheduleDialog();break;
    case 'duty': s.duty=!s.duty;sync();scheduleDialog();break;
    case 'fast': begin();break;
    case 'timeline': timelineDialog();break;
    case 'fork': {
      const id=game.next++;
      game.branches.push({id,parent:game.active,name:'Branch '+(id-2),archived:false,start:value==='now'?s.minute:START,state:value==='now'?copy(s):initial(s.life)});
      switchBranch(id);sync('You’re now playing '+branch().name+'.');break;
    }
    case 'resume': switchBranch(Number(value));break;
    case 'archive':
    case 'restore': {
      const b=game.branches.find(x=>x.id===Number(value));
      if (b && b.id!==game.active) {b.archived=command==='archive';save();timelineDialog();}
      break;
    }
  }
});
render();
