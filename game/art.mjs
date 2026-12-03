import {buildings,districtSize,rooms,roomSize} from './map.mjs';

const colors={ink:'#282c27',road:'#77766b',chalk:'#b9ab83',pave:'#b7a48a',green:'#50654e'};
const fill=(ctx,color,x,y,w,h)=>{ctx.fillStyle=color;ctx.fillRect(Math.round(x),Math.round(y),w,h);};
function polygon(ctx,points,color){
  ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(...points[0]);for(const p of points.slice(1))ctx.lineTo(...p);
  ctx.closePath();ctx.fill();
}
function line(ctx,x,y,ex,ey,color,width=1){
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(ex,ey);ctx.stroke();
}
function ellipse(ctx,x,y,rx,ry,color){
  ctx.fillStyle=color;ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,Math.PI*2);ctx.fill();
}
function sign(ctx,text,x,y,size=10,color='#eee0bd'){
  ctx.textAlign='center';ctx.font='700 '+size+'px monospace';ctx.fillStyle=color;ctx.fillText(text,x,y);ctx.textAlign='start';
}
function seeded(seed){
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
}
function tree(ctx,x,y,s=1){
  ctx.save();ctx.translate(x,y);ctx.scale(s,s);
  ellipse(ctx,16,3,35,12,'#353a2951');
  fill(ctx,'#614936',-4,-25,8,27);fill(ctx,'#826149',-2,-24,3,25);
  polygon(ctx,[[-30,-21],[-34,-37],[-25,-47],[-23,-62],[-10,-70],[11,-71],[24,-61],[29,-48],[36,-38],[27,-20],[15,-15],[-4,-17],[-16,-13]],'#394d3c');
  polygon(ctx,[[-28,-28],[-28,-42],[-16,-49],[-17,-58],[-6,-66],[11,-65],[21,-59],[21,-47],[32,-38],[22,-25],[5,-28],[-7,-20],[-18,-24]],'#617450');
  polygon(ctx,[[-21,-40],[-13,-52],[-6,-51],[-3,-64],[10,-64],[17,-55],[11,-48],[-3,-48],[-11,-36]],'#7d8858');
  fill(ctx,'#9c9866',-11,-55,9,2);fill(ctx,'#4b6548',14,-35,11,5);fill(ctx,'#72815a',-23,-33,13,4);ctx.restore();
}
function lamp(ctx,x,y){
  ellipse(ctx,x+9,y,13,3,'#282c2650');
  fill(ctx,'#343f3c',x-2,y-42,3,43);fill(ctx,'#8b9884',x-1,y-39,1,38);
  fill(ctx,'#35423c',x-2,y-44,12,3);fill(ctx,'#d9c789',x+7,y-41,6,3);
}
function windowPane(ctx,x,y,w=26,h=28,accent='#837056'){
  fill(ctx,'#554b40',x-2,y-2,w+4,h+5);fill(ctx,'#495c57',x,y,w,h);
  fill(ctx,'#677d74',x+2,y+2,w-4,5);line(ctx,x+3,y+h-4,x+w-3,y+4,'#a2b3a28c');
  fill(ctx,accent,x+w/2-1,y,2,h);fill(ctx,accent,x,y+h/2,w,2);
  fill(ctx,'#4b4438',x-2,y+h+1,w+4,4);
}
function facade(ctx,b){
  const {x,y,w,h,door,wall,shade,roof}=b;
  polygon(ctx,[[x+w-5,y+8],[x+w+25,y+24],[x+w+36,y+h+16],[x+28,y+h+21],[x,y+h]],'#4e412945');
  fill(ctx,shade,x,y+36,w,h-36);
  fill(ctx,wall,x+6,y+38,w-12,h-47);
  fill(ctx,'#9d8266',x+6,y+h-10,w-12,10);
  fill(ctx,'#655649',x,y+33,w,9);
  polygon(ctx,[[x-7,y+33],[x+5,y],[x+w-5,y],[x+w+7,y+33]],roof);
  const random=seeded(x);
  for(let row=0;row<5;row++){
    const base=y+4+row*6;
    fill(ctx,'#2f2d2629',x+7,base,w-14,1);
    for(let xx=x+9+(row%2)*8;xx<x+w-9;xx+=15){
      fill(ctx,random()>.5?'#efc99428':'#242c2529',xx,base+1,random()*12+2,2);
      fill(ctx,'#252a2545',xx,base+2,1,5);
    }
  }
  fill(ctx,'#e5c6a0',x+7,y+44,w-14,3);
  for(let xx=x+16;xx<x+w-28;xx+=39) if(Math.abs(xx+13-door)>32)windowPane(ctx,xx,y+64,25,28,shade);
  for(let i=0;i<17;i++){
    const xx=x+10+random()*(w-22),yy=y+53+random()*(h-59);
    if(Math.abs(xx-door)>30)fill(ctx,random()>.45?'#55433429':'#ffdcaf4d',xx,yy,5+random()*9,2);
  }
  fill(ctx,'#514c3b',door-24,y+h-55,48,54);
  fill(ctx,'#25352c',door-16,y+h-49,32,48);
  fill(ctx,'#53624e',door-13,y+h-45,5,43);
  fill(ctx,'#98846b',door-23,y+h-5,46,5);
  fill(ctx,'#c7b18e',door-27,y+h,54,3);fill(ctx,'#896f5a',door-31,y+h+3,62,4);
  const panel=Math.min(w-30,b.sign.length*7+25);
  fill(ctx,'#685740',door-panel/2-2,y+46,panel+4,23);
  fill(ctx,b.id==='bank'?'#456254':b.id==='market'?'#74473a':'#514c41',door-panel/2,y+48,panel,18);
  sign(ctx,b.sign,door,y+61,b.id==='ward'?9:10);
  if(b.id==='market'||b.id==='office'){
    const color=b.id==='market'?'#a55542':'#67745c';
    for(let i=0;i<11;i++)polygon(ctx,[[door-56+i*10,y+92],[door-46+i*10,y+92],[door-45+i*10,y+105],[door-55+i*10,y+105]],i%2===0?color:'#d1b48a');
    fill(ctx,'#634e3d',door-55,y+105,110,3);
  }
  if(b.id==='ward'){
    const fx=x+w-35;
    fill(ctx,'#555b51',fx,y-13,2,39);
    fill(ctx,'#c47b49',fx+2,y-12,23,5);fill(ctx,'#eddfbc',fx+2,y-7,23,5);fill(ctx,'#5d805f',fx+2,y-2,23,5);
    fill(ctx,'#596376',fx+12,y-6,3,3);
  }
}
function scooter(ctx,x,y,color){
  ellipse(ctx,x+13,y+12,18,5,'#3438284d');
  for(const dx of [0,24]){ellipse(ctx,x+dx,y+9,6,6,'#2b302b');ellipse(ctx,x+dx,y+9,3,3,'#aaa28d');}
  polygon(ctx,[[x-3,y+4],[x+1,y-1],[x+8,y-1],[x+14,y+7],[x+19,y+7],[x+20,y-7],[x+24,y-10],[x+29,y-6],[x+25,y+3],[x+30,y+7],[x+28,y+9],[x+15,y+9],[x+10,y+7]],color);
  fill(ctx,'#474139',x+3,y-4,13,4);fill(ctx,'#f0d4a1',x+27,y-6,3,3);
}
function rickshaw(ctx,x,y){
  ellipse(ctx,x+21,y+13,30,7,'#35392d77');
  fill(ctx,'#32362c',x+3,y+7,7,11);fill(ctx,'#32362c',x+41,y+7,7,11);
  polygon(ctx,[[x,y+7],[x+4,y-15],[x+30,y-17],[x+42,y-7],[x+48,y-4],[x+50,y+9],[x+8,y+12]],'#537b5b');
  polygon(ctx,[[x+2,y-1],[x+5,y-18],[x+29,y-19],[x+39,y-8],[x+40,y-3],[x+32,y-5],[x+28,y-12],[x+6,y-11]],'#dfb65e');
  fill(ctx,'#313a30',x+10,y-10,14,10);fill(ctx,'#9bba9b',x+25,y-9,6,9);fill(ctx,'#e8dd9f',x+44,y-3,5,4);
  fill(ctx,'#73916c',x+4,y+3,36,2);
}
function outdoor(ctx){
  const {w,h}=districtSize;
  fill(ctx,'#8a8b72',0,0,w,h);
  fill(ctx,'#b2a284',19,62,1042,532);
  fill(ctx,'#989572',32,75,1016,506);
  fill(ctx,'#777b64',0,9,1080,48);fill(ctx,'#a08f73',0,54,1080,7);fill(ctx,'#4e5141',0,57,1080,4);
  for(let x=12;x<w;x+=37){fill(ctx,'#8c8067',x,28,31,23);fill(ctx,'#a19175',x,27,30,3);}
  fill(ctx,'#7c8066',0,603,1080,47);
  const r=seeded(2007);
  for(let i=0;i<3100;i++){
    const x=r()*w,y=r()*h;
    fill(ctx,['#f6deaf13','#554b3820','#b9a98555','#e4c8983b'][i%4],x,y,1+r()*6,1+r()*2);
  }
  for(const x of [324,700]){
    fill(ctx,'#a69880',x-12,70,68,528);fill(ctx,'#827d6e',x,70,43,528);
    line(ctx,x+4,70,x+4,599,'#aaa18b',2);line(ctx,x+40,70,x+40,599,'#aaa18b',2);
  }
  fill(ctx,'#d1bc96',0,247,w,150);
  fill(ctx,'#ac9d81',0,250,w,22);fill(ctx,'#93866e',0,268,w,7);
  fill(ctx,'#746f62',0,276,w,94);fill(ctx,'#8a8270',0,281,w,3);
  fill(ctx,'#988d76',0,369,w,5);fill(ctx,'#bbab8d',0,375,w,20);
  for(let x=0;x<w;x+=21){
    fill(ctx,'#8d7e6785',x,250,1,19);fill(ctx,'#8d7e6785',x+10,375,1,20);
    if(x%42===0)fill(ctx,'#c2ab795e',x+3,321,21,2);
  }
  for(let i=0;i<450;i++){
    const x=r()*w,y=281+r()*85;
    fill(ctx,i%3===0?'#4d4c402b':'#d2bb8b25',x,y,1+r()*5,1);
  }
  for(const x of [314,707]){
    for(let y=294;y<=350;y+=10)fill(ctx,'#cabc9c85',x,y,22,5);
  }
  fill(ctx,'#928e6f',425,414,236,161);fill(ctx,'#c9ae85',437,423,212,141);
  for(let i=0;i<23;i++)line(ctx,438+i*9,425,438+i*9,560,'#866c5a47');
  for(let y=434;y<563;y+=11)line(ctx,437,y,649,y,'#836a5540');
  fill(ctx,'#a38b69',472,465,153,55);fill(ctx,'#b49d76',479,472,139,41);
  fill(ctx,'#5b5643',510,438,54,6);fill(ctx,'#9b7c59',508,435,58,4);
  fill(ctx,'#5b5643',570,537,54,6);fill(ctx,'#9b7c59',568,535,58,4);
  fill(ctx,'#6e6450',467,492,6,22);fill(ctx,'#a4855e',464,489,7,27);
  sign(ctx,'AMALTAS CHOWK',545,498,10,'#5c5847');
  for(const b of buildings)facade(ctx,b);
  for(const [x,y,s] of [[51,249,1],[319,186,.73],[656,214,1.06],[1032,245,.9],[30,466,1],[405,551,.9],[637,549,.85],[674,448,.83],[1031,550,1.06],[382,106,.74],[1066,575,.72],[95,586,.75]])tree(ctx,x,y,s);
  for(const [x,y] of [[294,263],[596,264],[999,268],[136,376],[433,373],[740,379],[1001,379],[455,555],[645,423]])lamp(ctx,x,y);
  scooter(ctx,236,251,'#887f5b');scooter(ctx,795,249,'#735e54');scooter(ctx,927,565,'#7e6255');
  rickshaw(ctx,747,352);rickshaw(ctx,64,346);
  fill(ctx,'#70503d',316,391,42,10);fill(ctx,'#a67a55',316,387,42,6);
  fill(ctx,'#4b4739',318,399,4,8);fill(ctx,'#4b4739',353,399,4,8);
  polygon(ctx,[[305,374],[319,357],[355,357],[370,374]],'#a55848');
  polygon(ctx,[[319,357],[333,357],[329,374],[313,374]],'#d39765');
  polygon(ctx,[[346,357],[352,357],[365,374],[350,374]],'#d39765');
  fill(ctx,'#6b5742',336,373,3,15);fill(ctx,'#d8b98b',320,386,6,3);fill(ctx,'#d8b98b',348,386,5,3);
  sign(ctx,'CHAI',336,372,8);
  fill(ctx,'#615443',640,242,30,12);fill(ctx,'#afa583',640,240,30,4);
  for(let x=643;x<668;x+=6){fill(ctx,'#e2d3b3',x,239,5,5);fill(ctx,'#77735c',x+1,240,3,1);}
  fill(ctx,'#715846',81,230,23,21);fill(ctx,'#423d33',85,237,15,14);fill(ctx,'#d0a55c',82,231,21,6);
  sign(ctx,'PCO',92,236,6,'#4b4035');
  sign(ctx,'AMALTAS LANE',545,303,11,'#d6c5ab');
}
function room(ctx,id){
  const {w,h}=roomSize,r=rooms[id];
  fill(ctx,'#343b32',0,0,w,h);
  polygon(ctx,[[62,79],[651,79],[672,315],[653,334],[72,334],[57,312]],'#1b241c');
  fill(ctx,'#4d4638',67,73,584,251);
  fill(ctx,r.floor,76,86,564,231);
  for(let y=89;y<315;y+=12){
    fill(ctx,'#3c352742',76,y,564,1);
    for(let x=77+((y%24)*2);x<639;x+=34)fill(ctx,'#f3dcad29',x,y+1,1,11);
  }
  fill(ctx,r.wall,76,74,564,25);
  fill(ctx,'#716956',76,97,564,5);
  for(const x of [118,307,583]) windowPane(ctx,x,79,26,12,r.floor);
  fill(ctx,r.rug,239,221,241,63);fill(ctx,'#d4bf9967',245,227,229,51);fill(ctx,r.rug,248,230,223,45);
  for(let x=250;x<470;x+=12){fill(ctx,'#dfc99867',x,232,6,2);fill(ctx,'#dfc99867',x,271,6,2);}
  fill(ctx,'#786d56',329,310,58,13);fill(ctx,'#b5a581',329,309,58,4);
  fill(ctx,'#cab695',74,308,253,6);fill(ctx,'#cab695',389,308,253,6);
  fill(ctx,'#484235',326,301,4,20);fill(ctx,'#484235',386,301,4,20);
  for(const o of r.fixtures){
    const {x,y,w,h,icon}=o;
    fill(ctx,'#322f235a',x+5,y+9,w+6,h-2);
    fill(ctx,'#574c3c',x,y,w,h);fill(ctx,icon==='bed'?'#a59b8b':icon==='bench'?'#907457':'#a17b54',x+2,y+2,w-4,h-7);
    fill(ctx,'#caab79',x+2,y+2,w-4,2);
    fill(ctx,'#46382d',x+4,y+h-7,w-8,2);
    if(icon==='bed'){
      fill(ctx,'#d0c1a5',x+5,y+5,23,h-14);fill(ctx,'#557569',x+32,y+5,w-38,h-13);
      fill(ctx,'#6a8876',x+37,y+9,w-48,h-22);
    }
    if(icon==='desk'||icon==='counter'||icon==='notice'){
      for(let i=0;i<Math.min(6,Math.floor(w/35));i++){
        fill(ctx,'#e0cea5',x+10+i*30,y+7,13,9);fill(ctx,'#9c8c6e',x+12+i*30,y+11,8,1);
      }
      if(icon==='desk'){fill(ctx,'#464c45',x+w-29,y+14,18,10);fill(ctx,'#767f6c',x+w-27,y+12,14,3);}
    }
    if(icon==='table')ellipse(ctx,x+w/2,y+h/2-4,18,11,'#c6ae7d');
    if(icon==='goods')for(let i=0;i<7;i++)ellipse(ctx,x+10+i*14,y+15,5,5,['#ce9861','#738955','#b36a54'][i%3]);
  }
}
export function makeBackdrop(id){
  const c=document.createElement('canvas'),size=id?roomSize:districtSize;
  c.width=size.w;c.height=size.h;
  const ctx=c.getContext('2d'); ctx.imageSmoothingEnabled=false;
  if(id)room(ctx,id);else outdoor(ctx);
  return c;
}
export const playerLooks=[
  ['#b98264','#2d2725','#cad0b0','#3e5550'],
  ['#ad7857','#322824','#bc695a','#534458'],
  ['#a97c5d','#686861','#e0d2ae','#555749']
];
export function sprite(ctx,p,look,step=0,isPlayer=false,scale=1){
  const [skin,hair,top,bottom]=look;
  const stride=p.moving?Math.round(Math.sin(step/68)*2):0;
  const x=Math.round(p.x), y=Math.round(p.y);
  ctx.save();ctx.translate(x,y);ctx.scale(scale,scale);
  ellipse(ctx,1,0,9,3,'#252a2485');
  if(isPlayer){ctx.strokeStyle='#f0d092';ctx.lineWidth=1.5;ctx.beginPath();ctx.ellipse(0,0,10,3.5,0,0,Math.PI*2);ctx.stroke();}
  fill(ctx,'#292d29',-5,-8+stride,4,8);fill(ctx,'#292d29',1,-8-stride,4,8);
  fill(ctx,bottom,-4,-9+stride,3,6);fill(ctx,bottom,1,-9-stride,3,6);
  fill(ctx,'#292e28',-7,-20,14,13);
  fill(ctx,top,-5,-19,10,11);
  fill(ctx,skin,-7,-15-stride,2,6);fill(ctx,skin,5,-15+stride,2,6);
  fill(ctx,'#292d28',-5,-29,10,10);fill(ctx,skin,-4,-27,8,7);
  fill(ctx,hair,-4,-28,8,p.dir==='up'?8:3);
  if(p.dir!=='up'){
    if(p.dir!=='right')fill(ctx,'#43342e',-3,-24,1,1);
    if(p.dir!=='left')fill(ctx,'#43342e',2,-24,1,1);
  }
  fill(ctx,'#ecdaba70',-2,-19,4,1);ctx.restore();
}
