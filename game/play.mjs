import {lives,places,people,actions,START,END,day,hour,time,money,copy,initial,opportunities,unavailable,log,advance,perform,routine,visibleNews,offers} from './world.mjs';
import {districtSize,buildings,rooms,outdoorObjects,roomSize,streetStart,exitPoint,actorPlans,walkable,distance,route,pathPosition} from './map.mjs';
import {makeBackdrop,playerLooks,sprite} from './art.mjs';

const $=selector=>document.querySelector(selector);
const canvas=$('#view'), ctx=canvas.getContext('2d',{alpha:false}), dialog=$('#dialog');
const saveKey='multiverse-delhi-2007-character-v2';
const previousSave='multiverse-delhi-2007-v1';
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const escapeHTML=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const defaults=()=>({active:0,next:3,selected:[0,1,2],branches:lives.map((_,id)=>({id,parent:null,name:'Original life',start:START,archived:false,state:initial(id)}))});
function loadGame(){
  for(const key of [saveKey,previousSave]){
    try{
      const saved=JSON.parse(localStorage.getItem(key));
      if(saved?.branches?.some(b=>b.id===saved.active&&!b.archived)&&saved.selected?.length===3) return saved;
    }catch{}
  }
  return defaults();
}
const game=loadGame();
const current=()=>game.branches.find(b=>b.id===game.active);
const playerState=()=>current().state;
const exactPlaces=Object.fromEntries(buildings.map(b=>[b.id,b]));
const directions={w:'up',arrowup:'up',a:'left',arrowleft:'left',s:'down',arrowdown:'down',d:'right',arrowright:'right'};
const backdrop={};
const keysDown=new Set();
const touchDown=new Map();
let player,camera={x:0,y:0,w:720,h:430,scale:1,ox:0,oy:0},npc=[],targets=[],nearby=null;
let routePoints=[],autoTarget=null,prevFrame=0,worldStep=0,lastMinute=0,lastSave=0,toastTimer,arrivalTimer,fastTimer;
let width=0,height=0,storageFailed=false,compareId=null,pocketTab='journal',previousFocus=null,openedTarget=null;

function save(){
  if(player){
    const {room,x,y,dir}=player;
    current().position={room,x,y,dir};
  }
  try{localStorage.setItem(saveKey,JSON.stringify(game));}
  catch{storageFailed=true;}
}
function spawn(){
  const remembered=current().position;
  player=remembered&&walkable(remembered.room,remembered.x,remembered.y)?
    {...remembered,moving:false}:{...streetStart,room:null,dir:'down',moving:false};
  routePoints=[];autoTarget=null;nearby=null;openedTarget=null;
  playerState().place=player.room?exactPlaces[player.room].place:'circle';
  setCamera(true);
  arrival();
  hud();
}
function hud(){
  const s=playerState();
  $('#life-name').textContent=lives[s.life].name+' · '+(s.rank??lives[s.life].role);
  $('#clock-time').textContent=(fastTimer?'≫ ':'')+time(s);
  $('#clock-date').textContent=['MON','TUE','WED','THU','FRI','SAT','SUN'][day(s)-1]+' '+day(s)+' JAN 2007';
  $('#signal').hidden=!offers(s).length;
}
function toast(message){
  clearTimeout(toastTimer);
  $('#feedback').textContent=message;
  toastTimer=setTimeout(()=>{$('#feedback').textContent='';},5800);
}
function arrival(){
  clearTimeout(arrivalTimer);
  $('#area-kicker').textContent=player.room?'AMALTAS LANE':'DELHI, INDIA · 2007';
  $('#area-name').textContent=player.room?rooms[player.room].title:'Amaltas Lane';
  $('#arrival').classList.remove('faded');
  arrivalTimer=setTimeout(()=>$('#arrival').classList.add('faded'),3200);
}
function sizeCanvas(){
  const rect=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);
  width=Math.round(rect.width*dpr);height=Math.round(rect.height*dpr);
  canvas.width=width;canvas.height=height;
  ctx.imageSmoothingEnabled=false;
  if(player)setCamera(true);
}
function setCamera(jump=false,dt=16){
  const size=player?.room?roomSize:districtSize;
  const aspect=width/Math.max(1,height);
  const w=Math.min(size.w,Math.max(333,aspect*(player?.room?345:468)));
  const h=Math.min(size.h,Math.max(271,w/Math.max(.35,aspect)));
  const x=clamp((player?.x??0)-w*.50,0,size.w-w);
  const y=clamp((player?.y??0)-h*.53,0,size.h-h);
  const fraction=jump?1:Math.min(1,dt*.014);
  camera.x+=(x-camera.x)*fraction;camera.y+=(y-camera.y)*fraction;
  camera.w=w;camera.h=h;
  camera.scale=Math.min(width/w,height/h);
  camera.ox=(width-w*camera.scale)/2;camera.oy=(height-h*camera.scale)/2;
}
function showPrompt(){
  const button=$('#prompt');
  if(dialog.open||fastTimer||!nearby){button.hidden=true;return;}
  button.hidden=false;
  const label=nearby.type==='door'?'Enter '+nearby.label:nearby.type==='actor'?'Talk to '+nearby.label:nearby.label;
  if(button.lastElementChild.textContent!==label)button.lastElementChild.textContent=label;
}
function presentActors(){
  const s=playerState(), clockHour=hour(s);
  return actorPlans.flatMap(a=>{
    const indoors=a.room&&clockHour>=a.shift[0]&&clockHour<a.shift[1];
    const room=indoors?a.room:null;
    if(room!==player.room) return [];
    if(!indoors&&clockHour<6&& !['driver','commuter'].includes(a.id))return [];
    const pos=pathPosition(indoors?a.inside:a.path,a.phase*10+worldStep*(indoors?.32:1)*.021+(s.minute%1440)*.83);
    return [{...pos,...a,id:'person:'+a.id,person:a.id,type:'actor',label:people[a.id]?.name??a.label,moving:!dialog.open}];
  });
}
function getTargets(){
  if(player.room)return [
    {...exitPoint,type:'exit'},...rooms[player.room].fixtures.map(f=>({...f,x:f.x+f.w/2,y:f.y+f.h+15,type:'object'})),...npc
  ];
  return [
    ...buildings.map(b=>({id:'door:'+b.id,room:b.id,label:b.name,x:b.door,y:b.y+b.h+10,type:'door'})),
    ...outdoorObjects.map(o=>({...o,type:'object'})),...npc
  ];
}
function findNear(){
  let closest=37,target=null;
  for(const t of targets){
    const d=distance(player,t);
    if(d<closest){closest=d;target=t;}
  }
  return target;
}
function paint(){
  const room=player.room,key=room??'outdoors';
  if(!backdrop[key])backdrop[key]=makeBackdrop(room);
  ctx.setTransform(1,0,0,1,0,0);
  ctx.fillStyle='#293026';ctx.fillRect(0,0,width,height);
  ctx.setTransform(camera.scale,0,0,camera.scale,camera.ox-Math.round(camera.x*camera.scale),camera.oy-Math.round(camera.y*camera.scale));
  ctx.drawImage(backdrop[key],0,0);
  if(routePoints.length){
    const p=routePoints.at(-1);ctx.strokeStyle='#e8cd8ac7';ctx.lineWidth=1;ctx.beginPath();ctx.ellipse(p.x,p.y,4,2,0,0,Math.PI*2);ctx.stroke();
  }
  const s=playerState();
  if(!room&&(hour(s)>=19||hour(s)<6)){
    ctx.fillStyle='#24345295';ctx.fillRect(0,0,districtSize.w,districtSize.h);
    for(const x of [184,500,876,198,874]){
      const y=x===198||x===874?557:242;
      const light=ctx.createRadialGradient(x,y,2,x,y,38);
      light.addColorStop(0,'#ead6a158');light.addColorStop(1,'#ead6a100');
      ctx.fillStyle=light;ctx.fillRect(x-38,y-38,76,76);
    }
  }
  if(!room&&hour(s)>16&&hour(s)<19){ctx.fillStyle='#b5694d30';ctx.fillRect(0,0,districtSize.w,districtSize.h);}
  const drawList=[...npc,{...player,look:playerLooks[s.life],isPlayer:true}].sort((a,b)=>a.y-b.y);
  for(const p of drawList)sprite(ctx,p,p.look,worldStep,p.isPlayer,p.isPlayer?1.17:1);
  if(nearby&&!dialog.open&&!fastTimer){
    const target=nearby,x=Math.round(target.x),y=Math.round(target.y)-(target.type==='actor'?38:15);
    ctx.fillStyle='#f6daa0';ctx.fillRect(x-2,y,5,3);ctx.fillRect(x-1,y+3,3,2);
  }
}
function step(dx,dy){
  if(!dx&&!dy){player.moving=false;return;}
  const nx=player.x+dx,ny=player.y+dy;
  const oldX=player.x,oldY=player.y;
  if(walkable(player.room,nx,player.y)) player.x=nx;
  if(walkable(player.room,player.x,ny)) player.y=ny;
  player.moving=oldX!==player.x||oldY!==player.y;
  player.dir=Math.abs(dx)>Math.abs(dy)?(dx<0?'left':'right'):(dy<0?'up':'down');
}
function motion(dt){
  const input=new Set([...keysDown,...touchDown.values()]);
  const x=Number(input.has('right'))-Number(input.has('left'));
  const y=Number(input.has('down'))-Number(input.has('up'));
  const speed=dt*.143;
  if(x||y){
    routePoints=[];autoTarget=null;
    const scale=Math.hypot(x,y);
    step(x*speed/scale,y*speed/scale);
  }else if(routePoints.length){
    const next=routePoints[0],dx=next.x-player.x,dy=next.y-player.y,d=Math.hypot(dx,dy);
    if(d<=speed){
      if(walkable(player.room,next.x,next.y)){player.x=next.x;player.y=next.y;}
      routePoints.shift();
    }else{
      step(dx*speed/d,dy*speed/d);
      if(!player.moving)routePoints.shift();
    }
    if(!routePoints.length&&autoTarget){
      const target=targets.find(t=>t.id===autoTarget);
      autoTarget=null;
      if(target&&distance(player,target)<39)interact(target);
    }
  }else player.moving=false;
}
function frame(now){
  const dt=Math.min(40,now-(prevFrame||now));
  prevFrame=now;
  if(!document.hidden&&!dialog.open&&!fastTimer){
    worldStep+=dt;
    lastMinute+=dt;
    if(lastMinute>=4500&&playerState().minute<END){
      lastMinute-=4500;
      const interruption=advance(playerState(),1,true);
      if(interruption)toast(interruption.replace(' · check Journal.',' · check your pocket.'));
      hud();
    }
    lastSave+=dt;
    if(lastSave>2400){save();lastSave=0;}
  }
  npc=presentActors();
  targets=getTargets();
  if(!dialog.open&&!fastTimer)motion(dt);else player.moving=false;
  nearby=findNear();
  setCamera(false,dt);
  showPrompt();
  paint();
  requestAnimationFrame(frame);
}
function changeRoom(id){
  const old=player.room, b=exactPlaces[id??old];
  player.room=id;
  player.x=id?358:b.door;player.y=id?286:b.y+b.h+17;
  player.dir=id?'up':'down';player.moving=false;
  playerState().place=id?b.place:'circle';
  routePoints=[];autoTarget=null;nearby=null;
  setCamera(true);
  arrival();
  save();
}
function approach(ev){
  if(dialog.open||fastTimer||ev.button!==0)return;
  canvas.focus({preventScroll:true});
  const rect=canvas.getBoundingClientRect();
  const dest={x:camera.x+((ev.clientX-rect.left)*width/rect.width-camera.ox)/camera.scale,y:camera.y+((ev.clientY-rect.top)*height/rect.height-camera.oy)/camera.scale};
  let target=null,d=20;
  for(const t of targets){
    const offset=t.type==='actor'?13:t.type==='door'?12:4;
    const delta=distance(dest,{x:t.x,y:t.y-offset});
    if(delta<d){d=delta;target=t;}
  }
  if(target&&distance(player,target)<39){interact(target);return;}
  const goal=target?{x:target.x,y:target.y}:dest;
  routePoints=route(player.room,player,goal);
  autoTarget=routePoints.length?target?.id??null:null;
}
function open(title,kicker,body,mode='local'){
  if(!dialog.open)previousFocus=document.activeElement;
  dialog.dataset.mode=mode;
  $('#dialog-content').innerHTML='<div class="dialog-head"><div><div class="eyebrow">'+kicker+'</div><h2 id="dialog-title">'+title+'</h2></div><button data-cmd="close" aria-label="Close">×</button></div>'+body;
  dialog.setAttribute('aria-labelledby','dialog-title');
  keysDown.clear();touchDown.clear();routePoints=[];autoTarget=null;
  if(!dialog.open)dialog.showModal();
}
const p=text=>'<p>'+text+'</p>';
const quote=text=>'<p class="quote">“'+text+'”</p>';
const list=text=>'<div class="list">'+text+'</div>';
const buttons=text=>'<div class="actions">'+text+'</div>';
const cmd=(command,label,value='',cls='secondary')=>'<button class="'+cls+'" data-cmd="'+command+'" data-value="'+value+'">'+label+'</button>';
const choice=(command,value,title,text='',disabled=false)=>'<button class="choice" data-cmd="'+command+'" data-value="'+value+'" '+(disabled?'disabled':'')+'><strong>'+title+'</strong>'+(text?'<small>'+text+'</small>':'')+'</button>';
const entry=(tag,title,text)=>'<article class="entry"><span class="meta">'+tag+'</span><strong>'+title+'</strong><p>'+text+'</p></article>';
const shut=()=>{if(dialog.open)dialog.close();};
function actionList(ids){
  const s=playerState();
  const place=player.room?exactPlaces[player.room].place:s.place;
  const allow=new Set([...opportunities({...s,place}),'call','tea','observe','records']);
  if(player.room==='ward'&&s.life===0)allow.add('petition');
  if(player.room==='home'&&s.life===2)allow.add('dinnerLead');
  if(player.room==='home')allow.add('dinner');
  if(s.life===1&&player.room==='market')allow.add('pitch');
  if(s.life===2&&!player.room)allow.add('outreach');
  if(s.life===1&&!player.room)allow.add('outreach');
  return [...new Set(ids)].filter(id=>allow.has(id)).map(id=>{
    const reason=unavailable(s,id);
    return choice('inspect',id,actions[id].title,reason||actions[id].desc,Boolean(reason));
  }).join('');
}
function context(t){
  openedTarget=t;
  if(t.id==='teller'||t.person==='teller'){bankDialog();return;}
  if(['news','bulletin','rota','market-board'].includes(t.id)&&!t.actions?.length){reading();return;}
  if(t.id==='stall'){
    const s=playerState();
    open('The grocer','AMALTAS MARKET',quote('Oranges are good this morning. Six rupees for one.')+list(choice('purchase','orange','Buy an orange','₹6 · recover 8 energy',s.cash<6||s.minute+5>END)));
    return;
  }
  if(t.type==='actor'){
    const person=people[t.person];
    const options={
      neha:player.room==='office'?['referral','interviewAction']:['referral'],
      iqbal:player.room==='market'?['depot','temp','pitch','delivery','shiftAction']:['temp'],
      tara:player.room==='ward'?['records','petition','followPetition','lobby','visit','invite','hearingAction','inspectAction']:[],
      seller:['tea','outreach'],family:['dinnerLead','dinner']
    }[t.person]??[];
    const greeting=person?.first??{
      commuter:'The crossing is easier down by the bank.',
      shopper:'The grocer’s already open if you need anything.',
      reader:'I leave the paper at the stand when I’m finished.',
      student:'I stop here on the walk to my classes.',
      driver:'Catch the dispatcher inside if you’re asking about a route.'
    }[t.person]??'Good morning.';
    open(t.label,person?.role?.toUpperCase()??'AMALTAS LANE',quote(greeting)+list(choice('talk',t.person,'Stop and talk','15 minutes',playerState().minute+15>END)+actionList(options)));
    return;
  }
  const local=t.id==='table'&&playerState().life===2?['dinnerLead','dinner']:t.actions??[];
  const available=actionList(local);
  const description={
    bed:'A quiet place to sleep off the morning.',table:'A chair is pulled out at the table.',desk:'A notebook and the house telephone are within reach.',
    ledger:'The purchase ledger is open on the desk.',interview:'An empty chair faces the long table.',
    depot:'Iqbal posts shifts and work orders here.',rota:'Drivers have pinned handwritten notes to the board.',
    register:'The register is open for anyone to inspect.',service:'Requests and hearings go through the ward clerk.',
    waiting:'Residents wait here to see the clerk.',bench:'A wooden bench faces the teller windows.',
    tea:'Ginger and cardamom drift across the lane.',plaza:'People stop here to talk between errands.',
    phone:'Use the public telephone to make a call.','market-board':'A handwritten dispatch notice hangs by the entrance.'
  }[t.id]??'';
  const extra=t.id==='plaza'||t.id==='rota'||t.id==='market-board'?choice('read','','Read the local notices'):t.id==='waiting'||t.id==='bench'?choice('wait','20','Sit for a while','20 minutes'):'';
  open(t.label,player.room?rooms[player.room].title.toUpperCase():'AMALTAS LANE',p(description)+list(available+extra)+(available||extra?'':p('There’s nothing to arrange here right now.')));
}
function interact(t=nearby){
  if(!t||dialog.open||fastTimer)return;
  if(t.type==='exit'){changeRoom(null);return;}
  if(t.type==='door'){changeRoom(t.room);return;}
  context(t);
}
function inspect(id){
  const a=actions[id],s=playerState(),reason=unavailable(s,id);
  const info=[a.time+' min',a.cost?money(a.cost)+' cost':'',a.gain?money(a.gain)+' base pay':'',a.spend>0?'−'+a.spend+' energy':a.spend<0?'+'+(-a.spend)+' energy':''].filter(Boolean).join(' · ');
  open(a.title,openedTarget?.label?.toUpperCase()??'AMALTAS LANE',p(a.desc)+p('<span class="meta">'+info+'</span>')+(reason?p(reason):buttons(cmd('perform','Go ahead',id,'primary')+cmd('back','Back'))));
}
function bankDialog(){
  const s=playerState();
  open('At the counter','CO-OPERATIVE BANK',quote('Will you be paying in or taking money out?')+
    '<div class="moneyline">On hand '+money(s.cash)+' · In the bank '+money(s.balance??0)+'</div>'+
    '<form id="bank-form" class="fields"><label>Amount (₹)<br><input class="field" type="number" name="amount" min="1" step="1" max="'+Math.max(s.cash,s.balance??0)+'" inputmode="numeric" required></label>'+
    '<button class="primary" type="submit" value="deposit">Deposit</button><button class="secondary" type="submit" value="withdraw">Withdraw</button></form>');
}
function reading(){
  const s=playerState(), items=visibleNews(s);
  open('The local notices','WHAT YOU CAN HEAR AROUND HERE',items.map((n,i)=>'<article class="entry"><button data-cmd="read-news" data-value="'+i+'"><span class="meta">'+n.source+'</span><strong>'+n.title+'</strong><p>'+n.summary+'</p></button></article>').join(''));
}
function playerLife(){
  const s=playerState();
  open('Switch life','DELHI · JANUARY 2007',p('Each person walks the same streets. Their work and relationships differ.')+list(lives.map((person,i)=>choice('life',i,person.name,person.role+' · '+person.goal,i===s.life)).join('')),'panel');
}
function timeDialog(){
  const s=playerState();
  open('Pass the time',time(s)+' · JAN '+day(s),list(
    choice('wait',60,'Wait here','1 hour',s.minute===END)+
    choice('wait',day(s)*1440+480-s.minute,'Wait until tomorrow','08:00 or the end of this week',s.minute===END)+
    choice('routine','',s.duty?'Scheduled · '+lives[s.life].duty:'Schedule · '+lives[s.life].duty,s.duty?'Select to clear the routine.':'Handle work once a day when possible.')+
    choice('fast','','Fast-forward',s.duty?'Run your routine and stop for important calls.':'Skip ahead and stop for important calls.',s.minute===END)),'panel');
}
function pocket(){
  const s=playerState();
  const tabs='<div class="tabs">'+['journal','contacts','timelines'].map(key=>cmd('pocket-tab',key[0].toUpperCase()+key.slice(1),key,key===pocketTab?'active':'')).join('')+'</div>';
  let body='';
  if(pocketTab==='journal'){
    body=offers(s).map(o=>entry('OPEN APPOINTMENT',o.title,o.summary)).join('')+
      (s.log.length?s.log.map(l=>entry(l.when,l.title,l.detail)).join(''):p('Notes on your decisions and what happens next will appear here.'));
  }else if(pocketTab==='contacts'){
    body=p('A few numbers you know. Calls cost ₹2.')+list(Object.keys(s.ties).filter(key=>people[key]).map(key=>choice('phone',key,people[key].name,people[key].role,s.cash<2||s.minute+15>END)).join(''));
  }else{
    const b=current(),others=game.branches.filter(x=>x.state.life===s.life&&x.id!==b.id);
    const other=others.find(x=>x.id===compareId)??others.at(-1);
    const row=(parent,depth=0)=>game.branches.filter(x=>x.state.life===s.life&&x.parent===parent).map(x=>
      '<div class="branch" style="margin-left:'+Math.min(3,depth)*11+'px"><strong>'+escapeHTML(x.name)+'</strong>'+
      (x.id===b.id?'<span class="meta">PLAYING</span>':x.archived?cmd('restore','Restore',x.id):cmd('resume','Resume',x.id)+(x.parent===null?'':cmd('archive','Archive',x.id)))+'</div>'+row(x.id,depth+1)).join('');
    const summary=(x,y)=>entry(escapeHTML(x.name),'JAN '+day(x.state)+' · '+time(x.state),
      money(x.state.cash)+' on hand · '+money(x.state.balance??0)+' in bank<br>'+
      escapeHTML(x.state.log.find(l=>!y.state.log.some(k=>k.when===l.when&&k.title===l.title&&k.detail===l.detail))?.title??'No unique journal entry yet.'));
    body=p('Fork the current moment or replay the week on a new branch.')+
      buttons(cmd('fork','Fork here','now','primary')+cmd('fork','Fork January 1','start'))+row(null)+
      (other?'<label class="moneyline">Compare with <select id="compare">'+others.map(x=>'<option value="'+x.id+'" '+(x.id===other.id?'selected':'')+'>'+escapeHTML(x.name)+'</option>').join('')+'</select></label><div class="compare">'+summary(b,other)+summary(other,b)+'</div>':'');
  }
  const stats=p('<span class="meta">'+money(s.cash)+' ON HAND · '+s.energy+'% ENERGY</span>');
  open('Pocket','YOUR NOTES AND NUMBERS',tabs+stats+body,'panel');
}
function update(message){
  save();hud();
  if(message)toast(message);
  else if(storageFailed)toast('This browser is blocking local saves. This session is still playable.');
}
function wait(minutes){
  const s=playerState();
  const event=advance(s,minutes,true);
  shut();update(event?event.replace(' · check Journal.',' · check your pocket.'):s.minute===END?'January 7 has ended. You can switch lives or branch from your pocket.':'It’s '+time(s)+' now.');
}
function stopFast(message){
  clearInterval(fastTimer);fastTimer=null;update(message);
}
function fastForward(){
  shut();
  lastMinute=0;
  fastTimer=setInterval(()=>{
    const s=playerState(),before=s.daysAtWork.length;
    const event=routine(s);
    worldStep+=490;
    if(s.daysAtWork.length>before){
      const work=['office','market','ward'][s.life];
      if(player.room!==work)changeRoom(work);
    }else if(player.room&&s.place!==exactPlaces[player.room].place)s.place=exactPlaces[player.room].place;
    if(event||s.minute===END){
      stopFast(event?event.replace(' · check Journal.',' · check your pocket.'):'January 7 has ended.');
    }else update();
  },750);
  hud();toast('Fast-forwarding · tap the clock or press T to stop.');
}
function switchLife(id){
  const b=game.branches.find(b=>b.id===id&&!b.archived);
  if(!b)return;
  save();game.active=b.id;game.selected[b.state.life]=b.id;compareId=null;
  shut();spawn();update();
}
canvas.addEventListener('pointerdown',approach);
window.addEventListener('resize',sizeCanvas);
window.addEventListener('blur',()=>{keysDown.clear();touchDown.clear();save();});
window.addEventListener('pagehide',save);
document.addEventListener('visibilitychange',()=>{if(document.hidden){keysDown.clear();touchDown.clear();save();}});
for(const btn of document.querySelectorAll('[data-move]')){
  btn.addEventListener('pointerdown',e=>{if(!dialog.open&&!fastTimer){btn.setPointerCapture(e.pointerId);touchDown.set(e.pointerId,btn.dataset.move);}});
  for(const name of ['pointerup','pointercancel','lostpointercapture'])btn.addEventListener(name,e=>touchDown.delete(e.pointerId));
}
window.addEventListener('keydown',e=>{
  const key=e.key.toLowerCase();
  if(dialog.open||e.altKey||e.metaKey||e.ctrlKey)return;
  if(directions[key]){e.preventDefault();if(!fastTimer)keysDown.add(directions[key]);return;}
  if(e.repeat)return;
  if(key==='t'||(key==='escape'&&fastTimer)){e.preventDefault();if(fastTimer)stopFast('Fast-forward paused.');else timeDialog();return;}
  if(fastTimer)return;
  if(key==='e'){e.preventDefault();interact();}
  else if(key==='l'){e.preventDefault();playerLife();}
  else if(key==='j'){e.preventDefault();pocket();}
});
window.addEventListener('keyup',e=>{if(directions[e.key.toLowerCase()])keysDown.delete(directions[e.key.toLowerCase()]);});
dialog.addEventListener('close',()=>{if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});});
dialog.addEventListener('click',e=>{if(e.target===dialog)shut();});
document.addEventListener('change',e=>{
  if(e.target.id==='compare'){compareId=Number(e.target.value);pocket();$('#compare').focus();}
});
document.addEventListener('submit',e=>{
  if(e.target.id!=='bank-form')return;
  e.preventDefault();
  const s=playerState(),amount=Number(new FormData(e.target).get('amount')),deposit=e.submitter?.value==='deposit';
  const balance=s.balance??0,available=deposit?s.cash:balance;
  if(hour(s)<8||hour(s)>=18){bankDialog();toast('The branch handles transactions from 08:00 to 18:00.');return;}
  if(!Number.isSafeInteger(amount)||amount<1||amount>available||s.minute+15>END){bankDialog();toast('That amount is unavailable for this transaction.');return;}
  s.balance=balance+(deposit?amount:-amount);s.cash+=deposit?-amount:amount;
  advance(s,15);
  const text=(deposit?'Deposited ':'Withdrew ')+money(amount)+'.';
  log(s,'At the bank',text);shut();update(text);
});
document.addEventListener('click',e=>{
  const button=e.target.closest('[data-cmd]');
  if(!button)return;
  const {cmd:command,value}=button.dataset,s=playerState();
  if(fastTimer){if(command==='time')stopFast('Fast-forward paused.');return;}
  switch(command){
    case 'close':shut();break;
    case 'interact':interact();break;
    case 'lives':playerLife();break;
    case 'life':switchLife(game.selected[Number(value)]);break;
    case 'time':timeDialog();break;
    case 'inspect':inspect(value);break;
    case 'back':if(openedTarget)context(openedTarget);else shut();break;
    case 'perform':shut();update(perform(s,value));break;
    case 'talk':
    case 'phone': {
      const name=people[value]?.name??actorPlans.find(a=>a.id===value)?.label??'Your neighbour';
      if(s.minute+15>END||(command==='phone'&&s.cash<2))break;
      if(command==='phone')s.cash-=2;
      if(people[value])s.ties[value]=Math.min(8,(s.ties[value]??0)+1);
      advance(s,15);
      const text=name+' made time to catch up.';
      log(s,'A conversation',text);shut();update(text);break;
    }
    case 'purchase':
      if(value==='orange'&&s.cash>=6&&s.minute+5<=END){
        s.cash-=6;s.energy=Math.min(100,s.energy+8);advance(s,5);
        log(s,'At the grocer','Bought an orange for ₹6.');shut();update('You eat the orange on the way out.');
      }
      break;
    case 'read':reading();break;
    case 'read-news':{
      const n=visibleNews(s)[Number(value)];
      if(n)open(n.title,n.source,p(n.summary)+p(n.detail)+(n.link?'<a href="'+n.link+'" rel="noopener" target="_blank">Read historical source</a>':''));
      break;
    }
    case 'wait':wait(Number(value));break;
    case 'routine':s.duty=!s.duty;update();timeDialog();break;
    case 'fast':fastForward();break;
    case 'pocket':pocket();break;
    case 'pocket-tab':pocketTab=value;pocket();break;
    case 'fork':{
      save();const id=game.next++;
      game.branches.push({id,parent:game.active,name:'Branch '+(id-2),start:value==='now'?s.minute:START,archived:false,state:value==='now'?copy(s):initial(s.life),position:value==='now'?copy(current().position):null});
      switchLife(id);toast('You’ve entered '+current().name+'.');break;
    }
    case 'resume':switchLife(Number(value));break;
    case 'archive':
    case 'restore':{
      const b=game.branches.find(x=>x.id===Number(value));
      if(b&&b.id!==game.active){b.archived=command==='archive';save();pocket();}
      break;
    }
  }
});
sizeCanvas();
spawn();
requestAnimationFrame(frame);
