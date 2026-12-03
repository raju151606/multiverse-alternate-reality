export const lives = [
  {name:'Arjun Mehta', role:'Accounts clerk', age:26, cash:6850, goal:'A steadier income and time for family.', contact:'neha', duty:'A shift at Batra & Co.'},
  {name:'Kavita Rao', role:'Transport business owner', age:43, cash:48200, goal:'Keep her depot solvent and her word intact.', contact:'iqbal', duty:'Manage the depot'},
  {name:'Dev Malik', role:'Municipal councillor', age:54, cash:21600, goal:'Keep his ward functioning and his family close.', contact:'tara', duty:'Handle ward cases'}
];

export const places = {
  circle:{name:'Connaught Place', label:'CENTRAL DELHI • OUTER CIRCLE', index:'OUTER CIRCLE', icon:'city', minutes:20, text:'Shop shutters rise along the colonnade. A chai seller calls to the first office workers.'},
  home:{name:'Home', label:'RESIDENTIAL DELHI • YOUR NEIGHBOURHOOD', index:'RESIDENTIAL LANE', icon:'home', minutes:25, text:'Pressure cookers hiss behind half-open windows. Someone upstairs has the radio on.'},
  market:{name:'Kashmere Gate', label:'NORTH DELHI • BUS TERMINUS', index:'ISBT FORECOURT', icon:'train', minutes:35, text:'Drivers compare departure times over chai. A queue coils around the ticket window.'},
  civic:{name:'Town Hall', label:'OLD DELHI • CHANDNI CHOWK', index:'MUNICIPAL OFFICES', icon:'civic', minutes:40, text:'Inside the old municipal offices, petitioners wait with files tied in cotton tape.'}
};

export const people = {
  neha:{name:'Neha Sethi', role:'Former colleague', place:'circle', first:'You have a minute? I heard one of the firms upstairs needs someone who knows the books.'},
  iqbal:{name:'Iqbal Khan', role:'Depot dispatcher', place:'market', first:'The morning drivers want a predictable rota. They’re tired of finding out at the gate.'},
  tara:{name:'Tara Sen', role:'Ward clerk', place:'civic', first:'The drainage complaints keep piling up. I can show you what’s on the public register.'},
  family:{name:'Family', role:'At home', place:'home', first:'Will you be around for dinner this week? We can work around your hours.'},
  seller:{name:'Farida Ali', role:'Chai stall owner', place:'circle', first:'Regular or extra ginger? The Metro crowd has already gone through twice today.'}
};

export const actions = {
  tea:{title:'Stop for chai', desc:'A hot cup and local talk', icon:'cup', time:20, cost:5, spend:3, person:'seller', result:'Farida puts on another kettle and tells you who has been asking about depot jobs.', learn:'depot'},
  call:{title:'Call home', desc:'Check in with family', icon:'phone', time:15, cost:2, spend:2, person:'family', result:'You agree on a time to catch up. At home, the evening feels easier to plan.'},
  referral:{title:'Ask about a better job', desc:'Speak with Neha Sethi', icon:'person', time:35, spend:6, person:'neha', result:'Neha agrees to introduce you to a bookkeeping firm.', schedule:'interview', repeat:'Neha has already put in a word. The firm will call when it has an opening.'},
  ledger:{title:'Work an office shift', desc:'Earn wages at Batra & Co.', icon:'case', time:240, spend:25, gain:350, result:'You balance the purchase ledger and collect ₹350 for the shift.'},
  pitch:{title:'Meet a freight client', desc:'Discuss rates and delivery', icon:'case', time:75, spend:18, person:'iqbal', result:'The client asks Iqbal to run checks before agreeing to a trial delivery.', schedule:'client', repeat:'Iqbal is handling this lead. The client will respond after the checks.'},
  lobby:{title:'Ask for a hearing', desc:'Raise a depot access issue', icon:'civic', time:70, spend:13, person:'tara', result:'Tara adds your request to the ward office’s hearing list. Residents can submit objections.', schedule:'hearing', repeat:'The hearing is already on the ward office’s docket.'},
  outreach:{title:'Hear from shopkeepers', desc:'Discuss street access', icon:'people', time:45, spend:12, person:'seller', result:'Several shopkeepers bring up loading hours. Farida offers to bring the group’s proposal to the ward office.', learn:'shops'},
  visit:{title:'Open ward hours', desc:'Hear a resident’s complaint', icon:'people', time:85, spend:19, person:'tara', result:'Residents give you dates and addresses for three waterlogging complaints.', learn:'drains', gain:0},
  invite:{title:'Request a site inspection', desc:'Put a case before engineers', icon:'civic', time:70, spend:15, person:'tara', result:'Tara forwards the inspection request to the zonal engineers.', schedule:'inspection', repeat:'The engineers already have the request.'},
  rest:{title:'Take a break', desc:'Recover some energy', icon:'moon', time:90, spend:-35, result:'You make something to eat and get a little rest.'},
  dinner:{title:'Spend time with family', desc:'Eat together at home', icon:'home', time:90, spend:-12, person:'family', cost:45, result:'Dinner runs long. You catch up without watching the clock.'},
  study:{title:'Practise bookkeeping', desc:'Work through a course booklet', icon:'book', time:105, spend:18, result:'The practice helps you spot errors faster. You have an example ready for an interview.', learn:'skills'},
  depot:{title:'Check the duty rota', desc:'Talk to drivers and dispatch', icon:'train', time:90, spend:18, person:'iqbal', gain:1200, result:'You cover an open route and take in ₹1,200 after operating costs.', learn:'rota'},
  temp:{title:'Ask about weekend work', desc:'Check with the dispatcher', icon:'case', time:45, spend:9, person:'iqbal', result:'Iqbal takes your number in case the depot needs temporary help.', schedule:'shift', repeat:'Iqbal already has your number.'},
  observe:{title:'Walk the forecourt', desc:'See how the queues move', icon:'compass', time:25, spend:4, result:'You see unloading buses block one of the exits. Drivers say it happens most days.', learn:'depot'},
  petition:{title:'File a resident’s petition',desc:'Ask the ward to review a public concern',icon:'civic',time:55,spend:12,person:'tara',result:'Tara registers your petition. The clerk will review it during the next petition window.',schedule:'petitionReply',repeat:'Your petition is already in the register.'},
  followPetition:{title:'Speak at the petition window',desc:'Show the clerk what you observed',icon:'civic',time:45,spend:10,person:'tara',result:'The clerk adds your evidence to the ward’s inspection list.',miss:'The clerk keeps the petition open and asks for a specific location and date.',opportunity:'petitionReply'},
  records:{title:'Consult the ward register', desc:'Read a public filing', icon:'book', time:45, spend:6, person:'tara', result:'You find a record of outstanding street access and drainage complaints.', learn:'drains'},
  dinnerLead:{title:'Go home for dinner', desc:'Keep a family commitment', icon:'home', time:105, spend:-12, person:'family', cost:55, result:'Your family had hoped you would make it. You stay until the tea is finished.'},
  interviewAction:{title:'Attend the interview', desc:'Present your bookkeeping experience', icon:'case', time:75, spend:15, person:'neha', result:'The hiring manager offers you a trial shift with a higher hourly rate.', miss:'The hiring manager wants someone with more practice and keeps your details.', opportunity:'interview'},
  delivery:{title:'Take the trial delivery', desc:'Allocate a vehicle and driver', icon:'train', time:120, spend:23, person:'iqbal', cost:1400, result:'The load arrives on schedule. The client pays ₹3,600.', miss:'A vehicle arrives late. The client pays ₹700 for the partial delivery.', opportunity:'client'},
  hearingAction:{title:'Make your case', desc:'Meet the ward office and residents', icon:'civic', time:85, spend:19, person:'tara', result:'The ward office agrees to test an earlier loading slot.', miss:'Residents object and the current loading hours stand.', opportunity:'hearing'},
  inspectAction:{title:'Join the inspection', desc:'Walk the sites with an engineer', icon:'civic', time:100, spend:23, person:'tara', result:'The engineer records two blocked drains for the maintenance crew.', miss:'The engineer asks for addresses and photos before filing a work order.', opportunity:'inspection'},
  shiftAction:{title:'Cover a depot shift', desc:'Check ticket stubs at the gate', icon:'train', time:180, spend:22, gain:280, result:'The afternoon buses go out on time and Iqbal pays you ₹280.', opportunity:'shift'}
};

const menus = {
  circle:[['referral','ledger','tea'],['pitch','tea','call'],['outreach','tea','call']],
  home:[['study','dinner','rest'],['dinner','rest','call'],['dinnerLead','rest','call']],
  market:[['temp','observe','call'],['depot','pitch','observe'],['observe','outreach','call']],
  civic:[['records','call','tea'],['lobby','records','call'],['visit','invite','records']]
};
const opening = {
  interview:{title:'Interview invitation', summary:'Neha says the firm is ready to see you in Connaught Place.', action:'interviewAction', place:'circle', delay:18},
  client:{title:'A trial delivery', summary:'Iqbal says the client has one shipment ready to assign.', action:'delivery', place:'market', delay:17},
  hearing:{title:'Depot hearing scheduled', summary:'Tara has a hearing slot at Town Hall. Nearby residents will attend.', action:'hearingAction', place:'civic', delay:20},
  inspection:{title:'Engineers are available', summary:'A zonal engineer can meet you at Town Hall for a site visit.', action:'inspectAction', place:'civic', delay:18},
  petitionReply:{title:'Petition review',summary:'The ward clerk has a slot to hear you at the Ward Office.',action:'followPetition',place:'civic',delay:18},
  shift:{title:'Depot cover needed', summary:'Iqbal can offer you a paid shift at Kashmere Gate.', action:'shiftAction', place:'market', delay:15}
};

export const bulletins = [
  {day:1, source:'AT THE STALL • LOCAL', title:'The city wakes under a winter haze', summary:'Drivers on the Outer Circle are taking it slow. Farida is already serving tea.', detail:'Fictional neighbourhood bulletin for this scenario.'},
  {day:1, source:'TRANSIT • DELHI', title:'The Metro is part of the morning commute', summary:'Passengers stream out at Rajiv Chowk and head for the offices around Connaught Place.', detail:'Rajiv Chowk was already open by 2007. The crowd described here is part of the fictional scenario.', link:'https://www.delhimetrorail.com/'},
  {day:2, source:'SPORT • RADIO', title:'India face South Africa in Cape Town', summary:'The third Test starts today. You catch the news on the radio.', detail:'Historical anchor. The third Test of the 2006–07 series ran 2–6 January 2007 at Newlands.', link:'https://en.wikipedia.org/wiki/Indian_cricket_team_in_South_Africa_in_2006%E2%80%9307#Test_series'},
  {day:3, source:'DEPOT NOTICE • LOCAL', title:'Drivers ask for earlier rotas', summary:'Iqbal posts a new sign-up sheet at the depot.', detail:'Fictional world development. Iqbal posts the notice even if you stay home.', place:'market'},
  {day:4, source:'WARD REGISTER • LOCAL', title:'Residents file street access complaints', summary:'Tara adds the latest petitions to the public register.', detail:'Fictional world development. Available when you visit Town Hall or learn about the complaints.', place:'civic', learn:'drains'},
  {day:6, source:'SPORT • RADIO', title:'South Africa take the Test series', summary:'South Africa win in Cape Town by five wickets and take the series 2–1.', detail:'Historical anchor. The match ended on 6 January 2007.', link:'https://en.wikipedia.org/wiki/Indian_cricket_team_in_South_Africa_in_2006%E2%80%9307#Test_series'}
];

export const START = 8 * 60 + 10;
export const END = 7 * 1440 - 1;
export const day = s => 1 + Math.floor(s.minute / 1440);
export const hour = s => Math.floor(s.minute % 1440 / 60);
export const time = s => [hour(s),s.minute % 60].map(n => String(n).padStart(2,'0')).join(':');
export const money = n => '₹' + n.toLocaleString('en-IN');
export const copy = value => structuredClone(value);
export const stamp = s => 'JAN ' + day(s) + ' · ' + time(s);
export const initial = life => ({
  life, minute:START, place:'circle', cash:lives[life].cash, energy:86,
  ties:{[lives[life].contact]:2, family:3}, knowledge:[], pending:[], log:[],
  duty:false, daysAtWork:[], rank:null, changes:[]
});

export const opportunities = s => [
  ...s.pending.filter(p => p.status === 'ready' && opening[p.id].place === s.place).map(p => opening[p.id].action),
  ...menus[s.place][s.life]
];

export function unavailable(s,id) {
  const a=actions[id];
  if (s.minute + a.time > END) return 'The week ends before this can finish.';
  if (s.cash < (a.cost ?? 0)) return 'There is not enough cash on hand.';
  if (s.energy < a.spend) return 'You need to rest first.';
  if (a.opportunity && s.pending.find(p=>p.id===a.opportunity)?.until < s.minute + a.time) return 'The appointment ends before this can finish.';
  if (['ledger','depot','visit','records','invite','lobby','petition'].includes(id) && (hour(s) < 8 || hour(s) >= 18)) return 'Available during the day, 08:00–18:00.';
  if (['depot','ledger','visit'].includes(id) && s.daysAtWork.includes(day(s))) return 'You have already handled your work for today.';
  return '';
}

export function log(s,title,detail) {
  s.log.unshift({when:stamp(s),title,detail});
}

export function advance(s, minutes, interrupt = false) {
  let limit=Math.min(s.minute+minutes,END);
  let interruption='';
  const next=s.pending.filter(p=>p.status==='pending' && p.due<=limit).sort((a,b)=>a.due-b.due)[0];
  if (interrupt && next) limit = next.due;
  const before=day(s);
  s.minute=limit;
  for (let date=before+1;date<=day(s);date++) {
    s.energy=Math.min(100,s.energy+50);
    if (date===4 && s.life===1 && !s.knowledge.includes('rota')) {
      const expense=Math.min(650,s.cash);
      s.cash-=expense;
      log(s,'A route ran short', 'Drivers rearranged the morning rota. Cover cost ' + money(expense) + '.');
      if (interrupt) interruption='The depot calls about an unstaffed route.';
    }
    if (date===5 && (s.ties.family??0)<4) {
      s.ties.family=Math.max(0,(s.ties.family??0)-1);
      log(s,'Family plans changed','Dinner went ahead while you were out.');
    }
  }
  for (const p of s.pending) {
    const offer=opening[p.id];
    if (p.status==='pending' && p.due<=limit) {
      p.status='ready';
      log(s,offer.title,offer.summary);
      if (interrupt) interruption=offer.title+' · check Journal.';
    }
    if (p.status==='ready' && p.until<limit) {
      p.status='expired';
      log(s,'Window closed',offer.title+' went ahead without you.');
    }
  }
  return interruption;
}

export function perform(s,id) {
  const a=actions[id];
  const blocked=unavailable(s,id);
  if (blocked) return blocked;
  s.energy=Math.max(0,Math.min(100,s.energy-a.spend));
  s.cash+=(a.gain??0)-(a.cost??0);
  if (id==='ledger' && s.rank) s.cash+=100;
  if (a.person) s.ties[a.person]=Math.min(8,(s.ties[a.person]??0)+1);
  if (a.learn && !s.knowledge.includes(a.learn)) s.knowledge.push(a.learn);
  let result=id==='ledger' && s.rank?'Your trial pays ₹450 for the shift.':a.result;
  if (['depot','ledger','visit'].includes(id)) s.daysAtWork.push(day(s));
  if (a.schedule) {
    if (s.pending.some(p=>p.id===a.schedule)) result=a.repeat;
    else {
      const due=s.minute+a.time+opening[a.schedule].delay*60;
      s.pending.push({id:a.schedule,due,until:due+30*60,status:'pending'});
    }
  }
  if (a.opportunity) {
    s.pending.find(p=>p.id===a.opportunity).status='done';
    const knows=k=>s.knowledge.includes(k);
    if (id==='interviewAction') {
      if (knows('skills') || s.ties.neha>=5) s.rank='Trial bookkeeper';
      else result=a.miss;
    }
    if (id==='delivery') {
      s.cash+=knows('rota')?3600:700;
      if (!knows('rota')) result=a.miss;
    }
    if (id==='followPetition') {
      if(knows('drains')||knows('depot')) (s.changes??=[]).push({id,day:day(s)});
      else result=a.miss;
    }
    if (id==='hearingAction' || id==='inspectAction') {
      if (knows('drains')) (s.changes??=[]).push({id,day:day(s)});
      else result=a.miss;
    }
  }
  advance(s,a.time);
  log(s,a.title,result);
  return result;
}

export function routine(s) {
  const duty=['ledger','depot','visit'][s.life];
  let target=s.duty && !s.daysAtWork.includes(day(s)) && hour(s)>=8 && hour(s)<16 && !unavailable(s,duty);
  if (!target) {
    const nextMorning = (day(s)-(hour(s)<8?1:0))*1440 + 8*60 - s.minute;
    return advance(s,Math.min(nextMorning, (day(s)===3&&s.life===1&&!s.knowledge.includes('rota'))?1440-s.minute%1440:nextMorning),true);
  }
  const place=['circle','market','civic'][s.life];
  if (s.place!==place) {
    const old=s.minute;
    const interruption=advance(s,places[place].minutes,true);
    if (s.minute-old < places[place].minutes) return interruption;
    s.place=place;
    if (interruption) return interruption;
  }
  target=!unavailable(s,duty);
  if (target) {
    const imminent=s.pending.some(p=>p.status==='pending' && p.due<=s.minute+actions[duty].time);
    if (imminent) return advance(s,actions[duty].time,true);
    perform(s,duty);
  } else return advance(s,60,true);
  return '';
}

const outcomes = {
  followPetition:{title:'A resident’s petition enters the inspection list',summary:'The ward office posted the case reference this afternoon.',detail:'Fictional public notice generated after the clerk accepted your evidence.'},
  hearingAction:{title:'Ward office posts a loading-hours trial',summary:'A revised morning slot will be tested with residents and drivers.', detail:'This fictional public notice appears because your hearing changed the ward’s decision.'},
  inspectAction:{title:'Engineer files drainage work orders',summary:'Two drains are on the maintenance crew’s list.',detail:'This fictional public notice appears because you documented the complaints and joined the inspection.'}
};
export const visibleNews = s => [
  ...bulletins.filter(b=>b.day<=day(s)&&(!b.place||b.place===s.place||s.knowledge.includes(b.learn))),
  ...(s.changes??[]).filter(()=>s.place==='civic'||s.knowledge.includes('drains')).map(change=>({...outcomes[change.id],day:change.day,source:'WARD REGISTER • LOCAL'}))
].sort((a,b)=>b.day-a.day);
export const availablePeople = s => Object.entries(people).filter(([id,p])=>p.place===s.place||s.ties[id]);
export const offers = s => s.pending.filter(p=>p.status==='ready').map(p=>({...p,...opening[p.id]}));
