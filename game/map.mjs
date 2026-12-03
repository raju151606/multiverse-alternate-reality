export const districtSize={w:1080,h:650};
export const buildings=[
  {id:'home',name:'Home',sign:'24 • AMALTAS LANE',x:89,y:100,w:194,h:135,wall:'#caa072',shade:'#a67957',roof:'#a36b4a',door:184,place:'home',hint:'At home'},
  {id:'office',name:'Batra & Co.',sign:'BATRA & CO.',x:390,y:100,w:218,h:135,wall:'#d0b286',shade:'#a88763',roof:'#78695b',door:500,place:'circle',hint:'Accounts office'},
  {id:'bank',name:'Co-operative Bank',sign:'CO-OPERATIVE BANK',x:752,y:101,w:242,h:134,wall:'#b4b89c',shade:'#8e967f',roof:'#596e63',door:876,place:'circle',hint:'Neighbourhood branch'},
  {id:'market',name:'Amaltas Market',sign:'AMALTAS MARKET',x:83,y:413,w:231,h:138,wall:'#bf8d63',shade:'#9d684e',roof:'#985446',door:198,place:'market',hint:'Market and depot'},
  {id:'ward',name:'Ward Office',sign:'MUNICIPAL WARD OFFICE',x:763,y:407,w:229,h:144,wall:'#d0b696',shade:'#a18c71',roof:'#7e6361',door:874,place:'civic',hint:'Municipal office'}
];
export const rooms={
  home:{title:'Home',floor:'#a17e66',wall:'#b49a75',rug:'#767f68',fixtures:[
    {id:'bed',label:'Rest',x:151,y:123,w:92,h:43,icon:'bed',actions:['rest']},
    {id:'table',label:'Dining table',x:327,y:155,w:86,h:53,icon:'table',actions:['dinner']},
    {id:'desk',label:'Desk & telephone',x:532,y:120,w:88,h:38,icon:'desk',actions:['study','call']}
  ]},
  office:{title:'Batra & Co.',floor:'#8a8876',wall:'#aea98e',rug:'#777b60',fixtures:[
    {id:'ledger',label:'Accounts desk',x:168,y:121,w:103,h:45,icon:'desk',actions:['ledger']},
    {id:'interview',label:'Interview room',x:432,y:120,w:133,h:49,icon:'table',actions:['interviewAction']},
    {id:'bulletin',label:'Notice board',x:583,y:93,w:39,h:20,icon:'notice',actions:[]}
  ]},
  bank:{title:'Co-operative Bank',floor:'#918e78',wall:'#a9ad94',rug:'#667b68',fixtures:[
    {id:'teller',label:'Teller counter',x:228,y:126,w:232,h:32,icon:'counter',actions:[]},
    {id:'bench',label:'Waiting bench',x:101,y:188,w:48,h:67,icon:'bench',actions:[]}
  ]},
  market:{title:'Amaltas Market',floor:'#a98763',wall:'#bd9b75',rug:'#92795d',fixtures:[
    {id:'stall',label:'Grocer',x:148,y:121,w:118,h:47,icon:'goods',actions:[]},
    {id:'depot',label:'Depot dispatch desk',x:423,y:117,w:178,h:49,icon:'counter',actions:['depot','temp','pitch','delivery','shiftAction']},
    {id:'rota',label:'Drivers’ notice board',x:551,y:208,w:56,h:27,icon:'notice',actions:['observe']}
  ]},
  ward:{title:'Ward Office',floor:'#95917c',wall:'#b6a489',rug:'#7f766a',fixtures:[
    {id:'register',label:'Public register',x:142,y:122,w:116,h:40,icon:'desk',actions:['records']},
    {id:'service',label:'Ward counter',x:319,y:128,w:188,h:35,icon:'counter',actions:['petition','followPetition','lobby','visit','invite','hearingAction','inspectAction']},
    {id:'waiting',label:'Waiting bench',x:570,y:163,w:44,h:86,icon:'bench',actions:[]}
  ]}
};
export const outdoorObjects=[
  {id:'tea',label:'Chai stall',x:337,y:404,actions:['tea']},
  {id:'plaza',label:'Public square',x:548,y:492,actions:['outreach']},
  {id:'news',label:'Newspaper stand',x:654,y:258,actions:[]},
  {id:'phone',label:'STD / PCO booth',x:92,y:260,actions:['call']},
  {id:'market-board',label:'Depot notice board',x:302,y:573,actions:['observe']}
];
export const roomSize={w:716,h:350};
export const streetStart={x:454,y:316};
export const exitPoint={id:'exit',label:'Back to the street',x:358,y:306};
export const actorPlans=[
  {id:'neha',look:['#c18a72','#442c23','#77688b','#413a50'],path:[[461,247],[506,260],[569,274],[528,280],[470,267]],room:'office',inside:[[327,174],[350,187],[399,186],[462,182]],shift:[9,17],phase:23},
  {id:'seller',look:['#ad734e','#272322','#b77256','#463b52'],path:[[322,393],[377,391],[419,400],[374,428],[335,417]],phase:8},
  {id:'family',look:['#b78562','#39322b','#a78c5a','#483b48'],path:[[165,246],[233,250],[277,264],[216,287],[159,271]],room:'home',inside:[[304,232],[265,232],[297,216],[413,218],[443,235]],shift:[0,24],phase:4},
  {id:'iqbal',look:['#926041','#302c28','#778e73','#474a42'],path:[[180,564],[254,566],[284,580],[226,586]],room:'market',inside:[[386,184],[423,184],[505,192],[551,190]],shift:[7,18],phase:57},
  {id:'tara',look:['#ad785b','#302c29','#a97a6d','#5c464e'],path:[[823,571],[885,568],[947,580],[893,598]],room:'ward',inside:[[288,182],[342,182],[396,190],[464,184],[451,208]],shift:[8,18],phase:31},
  {id:'teller',label:'Shalini • bank clerk',look:['#bd8064','#352a25','#698a79','#3e534e'],path:[[862,248],[920,254],[951,272],[887,282]],room:'bank',inside:[[281,161],[332,166],[402,166],[444,165]],shift:[8,18],phase:16},
  {id:'shopper',label:'A shopper',look:['#a87554','#3c2a26','#b98a66','#554a48'],path:[[88,388],[171,393],[288,389],[396,396],[579,382],[662,368],[596,396],[375,394],[200,389]],phase:49},
  {id:'commuter',label:'A commuter',look:['#bd8365','#2d2827','#6e857d','#3f4650'],path:[[24,263],[204,266],[368,276],[530,257],[708,257],[941,258],[1040,258],[1040,375],[847,379],[640,370],[458,378],[228,381],[45,388]],phase:0},
  {id:'reader',label:'Mr. Das',look:['#a47655','#88837c','#b4a279','#453f45'],path:[[470,500],[509,450],[570,437],[613,461],[581,503],[523,512]],phase:94},
  {id:'student',label:'A student',look:['#bb7f61','#322a28','#ac6558','#46475d'],path:[[688,585],[711,409],[719,283],[697,246],[680,315],[647,424],[623,551],[655,590]],phase:50},
  {id:'driver',label:'A driver',look:['#946047','#2c2825','#c5a47b','#374541'],path:[[344,573],[370,477],[360,390],[298,382],[198,381],[73,388],[42,477],[50,583],[140,593],[260,586]],phase:111}
];
export function walkable(room,x,y){
  const bounds=room?roomSize:districtSize;
  if(x<12||x>bounds.w-12||y<12||y>bounds.h-12) return false;
  if(room){
    if(x<77||x>639||y<91||y>318) return false;
    return !rooms[room].fixtures.some(o=>x>o.x-7&&x<o.x+o.w+7&&y>o.y-4&&y<o.y+o.h+3);
  }
  return !buildings.some(b=>x>b.x-6&&x<b.x+b.w+6&&y>b.y-5&&y<b.y+b.h+2);
}
export const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
export function route(room,from,to){
  if(!walkable(room,to.x,to.y))return [];
  const grid=12, size=room?roomSize:districtSize, cols=Math.ceil(size.w/grid), rows=Math.ceil(size.h/grid);
  const point=i=>({x:(i%cols+.5)*grid,y:(Math.floor(i/cols)+.5)*grid});
  const get=p=>Math.floor(p.y/grid)*cols+Math.floor(p.x/grid);
  const start=get(from),target=get(to),path=[],seen=new Int32Array(cols*rows).fill(-2),queue=[start];
  seen[start]=-1;
  for(let i=0;i<queue.length;i++){
    const id=queue[i];
    if(id===target){
      let node=id;
      while(seen[node]>=0){
        path.push(point(node));
        node=seen[node];
      }
      path.reverse();
      path.push(to);
      return path;
    }
    const x=id%cols,y=Math.floor(id/cols);
    for(const [dx,dy] of [[0,-1],[1,0],[0,1],[-1,0]]){
      if(x+dx<0||x+dx>=cols||y+dy<0||y+dy>=rows) continue;
      const next=id+dx+dy*cols,p=point(next);
      if(seen[next]!==-2||(!walkable(room,p.x,p.y)&&next!==target)) continue;
      seen[next]=id;
      queue.push(next);
    }
  }
  return [];
}
export function pathPosition(path,phase){
  const edges=path.map((p,i)=>Math.hypot(path[(i+1)%path.length][0]-p[0],path[(i+1)%path.length][1]-p[1]));
  const length=edges.reduce((a,b)=>a+b,0);
  let left=((phase%length)+length)%length;
  let i=0;
  while(left>edges[i])left-=edges[i++];
  const [ax,ay]=path[i],[bx,by]=path[(i+1)%path.length],f=left/(edges[i]||1);
  return {x:ax+(bx-ax)*f,y:ay+(by-ay)*f,dir:Math.abs(bx-ax)>Math.abs(by-ay)?(bx>ax?'right':'left'):(by>ay?'down':'up')};
}
