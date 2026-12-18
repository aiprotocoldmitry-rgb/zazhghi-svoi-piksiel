const svg = document.querySelector('#heart');
const countEl = document.querySelector('#count');
const capacityEl = document.querySelector('#capacity');
const statusEl = document.querySelector('#status');
const hintEl = document.querySelector('#hint');
const toastEl = document.querySelector('#toast');
const recentList = document.querySelector('#recent-list');
const storyList = document.querySelector('#story-list');
const NS = 'http://www.w3.org/2000/svg';
const COLS = 12, ROWS = 10, CELL = 26;
const PIXEL_ROWS = [[0,1,2,9,10,11],[0,1,2,3,4,7,8,9,10,11],[0,1,2,3,4,5,6,7,8,9,10,11],[0,1,2,3,4,5,6,7,8,9,10,11],[0,1,2,3,4,5,6,7,8,9,10,11],[0,1,2,3,4,5,6,7,8,9,10,11],[0,1,2,3,4,5,6,7,8,9,10,11],[1,2,3,4,5,6,7,8,9,10],[2,3,4,5,6,7,8,9],[3,4,5,6,7,8]];
let selectedColor = '#ff3b70';
let contributed = false;
let checkingContributionStatus = true;
let participationStarted = false;
const viewerId = getViewerId();

function getViewerId(){
  let id = localStorage.getItem('pixel-heart-viewer');
  if(!id){ id = crypto.randomUUID(); localStorage.setItem('pixel-heart-viewer',id); }
  return id;
}
const inviteUrl = new URL(location.href);
const incomingReferrerId = inviteUrl.searchParams.get('ref');
if(incomingReferrerId && /^[a-f0-9-]{16,80}$/i.test(incomingReferrerId) && incomingReferrerId !== viewerId){
  localStorage.setItem('pixel-heart-pending-referrer', incomingReferrerId);
  inviteUrl.searchParams.delete('ref');
  history.replaceState({},'',inviteUrl.pathname+inviteUrl.search+inviteUrl.hash);
}
let pendingReferrerId = localStorage.getItem('pixel-heart-pending-referrer') || '';
function buildHeart(){
  const frag = document.createDocumentFragment();
  let index = 0;
  for(let row=0; row<PIXEL_ROWS.length; row++){
    for(const col of PIXEL_ROWS[row]){
      const rect = document.createElementNS(NS,'rect');
      rect.setAttribute('x',col*CELL+1);
      rect.setAttribute('y',row*CELL+1);
      rect.setAttribute('width',CELL-2);
      rect.setAttribute('height',CELL-2);
      rect.setAttribute('rx','4');
      rect.setAttribute('class','cell');
      const cellIndex = index;
      rect.dataset.index=cellIndex;
      rect.setAttribute('fill','#160d16');
      rect.setAttribute('tabindex','0');
      rect.setAttribute('role','button');
      rect.setAttribute('aria-label',`Пиксель ${cellIndex+1} из 100`);
      rect.addEventListener('click',()=>contribute(cellIndex));
      rect.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();contribute(cellIndex)}});
      frag.append(rect);
      index++;
    }
  }
  svg.setAttribute('viewBox',`0 0 ${COLS*CELL} ${ROWS*CELL}`);
  svg.setAttribute('preserveAspectRatio','xMidYMid meet');
  const ribbon = document.createElementNS(NS,'path');
  ribbon.setAttribute('class','ribbon');
  ribbon.setAttribute('d','M 3 130 C 50 42, 98 206, 154 126 S 258 66, 309 130');
  const ribbonMotion = document.createElementNS(NS,'animate');
  ribbonMotion.setAttribute('attributeName','d');
  ribbonMotion.setAttribute('dur','16s');
  ribbonMotion.setAttribute('repeatCount','indefinite');
  ribbonMotion.setAttribute('values','M 3 130 C 50 42, 98 206, 154 126 S 258 66, 309 130;M 3 132 C 54 205, 96 48, 154 130 S 258 200, 309 118;M 3 130 C 50 42, 98 206, 154 126 S 258 66, 309 130');
  ribbon.append(ribbonMotion);
  frag.append(ribbon);
  svg.append(frag);
}
function buildHeart(){
  const frag = document.createDocumentFragment();
  for(let row=0; row<ROWS; row++) for(let col=0; col<COLS; col++){
    const isTopRow = row < TOP_ROWS;
    const logicalRow = isTopRow ? row : row - TOP_ROWS;
    const index = isTopRow ? OLD_CELL_COUNT + row*COLS + col : logicalRow*COLS + col;
    const centerY = isTopRow ? -50 + row*CELL : 10 + logicalRow*CELL;
    const x = 5 + col*CELL, y = centerY - CELL/2;
    if(!insideHeart(x+CELL/2,y+CELL/2)) continue;
    centers.push({index,x:x+CELL/2,y:y+CELL/2});
    const rect = document.createElementNS(NS,'rect');
    rect.setAttribute('x',x);rect.setAttribute('y',y);rect.setAttribute('width',CELL-1);rect.setAttribute('height',CELL-1);rect.setAttribute('rx','2');rect.setAttribute('class','cell');rect.dataset.index=index;rect.setAttribute('fill','#160d16');rect.setAttribute('tabindex','0');rect.setAttribute('role','button');rect.setAttribute('aria-label',`Ячейка ${index+1}`);
    rect.addEventListener('click',()=>contribute(index));
    rect.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();contribute(index)}});
    frag.append(rect);
  }
  svg.append(frag);
  if(centers.length){
    const left=Math.min(...centers.map(p=>p.x-4.5));
    const right=Math.max(...centers.map(p=>p.x+4.5));
    const top=Math.min(...centers.map(p=>p.y-4.5));
    const bottom=Math.max(...centers.map(p=>p.y+4.5));
    const pad=18;
    svg.setAttribute('viewBox',`${left-pad} ${top-pad} ${right-left+pad*2} ${bottom-top+pad*2}`);
    svg.setAttribute('preserveAspectRatio','xMidYMid meet');
  }
}
function toast(message){toastEl.textContent=message;toastEl.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>toastEl.classList.remove('show'),3000)}
function blend(hexes){
  if(!hexes.length)return '#65394f';
  const sums=[0,0,0];let total=0;
  for(const item of hexes){const c=item.color;const n=item.count;total+=n;for(let i=0;i<3;i++)sums[i]+=parseInt(c.slice(1+i*2,3+i*2),16)*n;}
  return '#'+sums.map(v=>Math.round(v/total).toString(16).padStart(2,'0')).join('');
}
function render(data){
  const participants=Number(data.participants);
  countEl.textContent=participants.toLocaleString('ru-RU');
  if(capacityEl)capacityEl.textContent='Свободно пикселей: '+Math.max(0,Number(data.remaining??0)).toLocaleString('ru-RU');
  svg.classList.toggle('lit',participants>0);
  const energy=Math.min(1,participants/100);
  document.documentElement.style.setProperty('--heart-energy',String(energy));
  document.documentElement.style.setProperty('--heart-glow',(3+energy*12)+'px');
  const groups=new Map();for(const item of data.cells){if(!groups.has(item.cellIndex))groups.set(item.cellIndex,[]);groups.get(item.cellIndex).push(item)}
  svg.querySelectorAll('.cell').forEach(cell=>{
    const items=groups.get(Number(cell.dataset.index));
    cell.dataset.occupied=items?'1':'0';
    cell.setAttribute('aria-disabled',items?'true':'false');
    cell.style.cursor=items?'not-allowed':'pointer';
    if(items){cell.setAttribute('fill',blend(items));cell.style.filter='drop-shadow(0 0 2px '+blend(items)+')';cell.style.opacity='1'}
  });
}
const colorNames={'#ff3b70':'рубин','#ff8a3d':'янтарь','#ffd447':'золото','#53d6a5':'изумруд','#42bfff':'лазурь','#8d73ff':'аметист','#f3f0e8':'жемчуг'};
async function refreshRecent(){
  if(!recentList)return;
  try{
    const response=await fetch('/api/recent');if(!response.ok)throw new Error();
    const data=await response.json();
    recentList.replaceChildren();
    if(!data.recent?.length){recentList.innerHTML='<span class="recent-empty">Первые цвета скоро появятся здесь</span>';return;}
    for(const item of data.recent){
      const chip=document.createElement('span');chip.className='recent-chip';
      const dot=document.createElement('i');dot.className='recent-dot';dot.style.background=item.color;dot.style.color=item.color;
      const label=document.createElement('span');label.textContent='Инкогнито · '+(colorNames[item.color]||'свой цвет');
      chip.append(dot,label);recentList.append(chip);
    }
  }catch{recentList.innerHTML='<span class="recent-empty">Лента временно недоступна</span>';}
}
async function refreshStory(){
  if(!storyList)return;
  try{
    const response=await fetch('/api/story');
    if(!response.ok)throw new Error();
    const data=await response.json();
    storyList.replaceChildren();
    if(!data.stories?.length){storyList.innerHTML='<span class="recent-empty">Первые фотографии появятся здесь</span>';return;}
    for(const item of data.stories){
      const figure=document.createElement('figure');figure.className='story-item';
      const img=document.createElement('img');img.src=item.url;img.alt='Фотография участника общей истории';img.loading='lazy';
      figure.append(img);storyList.append(figure);
    }
  }catch{storyList.innerHTML='<span class="recent-empty">Фотоистория пока не подключена</span>';}
}
async function refresh(){try{const r=await fetch('/api/heart');if(!r.ok)throw new Error();render(await r.json());statusEl.textContent='Сердце онлайн';await refreshRecent();await refreshStory();}catch{statusEl.textContent='Нет связи с сервером';}}
async function contribute(cellIndex){
  if(!participationStarted){toast('Сначала нажми «Участвовать».');return;}
  const cell=svg.querySelector('.cell[data-index="'+cellIndex+'"]');
  if(cell?.dataset.occupied==='1'){toast('Этот пиксель уже зажжён. Выбери свободный.');return;}
  if(checkingContributionStatus){toast('Проверяем твой вклад…');return;}
  if(contributed){toast('Твой вклад уже здесь ❤️');return;}
  hintEl.textContent='Сохраняем твой цвет…';
  try{
    const r=await fetch('/api/contribute',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({viewerId,cellIndex,color:selectedColor,referrerId:pendingReferrerId})});
    const result=await r.json();
    if(!r.ok){if(r.status===409&&!result.full&&result.code!=='CELL_TAKEN'){contributed=true;localStorage.setItem('pixel-heart-contributed','1');participateButton.disabled=true;participateButton.textContent='Ты уже участвуешь';}if(result.full||result.code==='CELL_TAKEN'){await refresh();}throw new Error(result.error||'Не удалось сохранить вклад.');}
    contributed=true;localStorage.setItem('pixel-heart-contributed','1');participateButton.disabled=true;participateButton.textContent='Ты уже участвуешь';pendingReferrerId='';localStorage.removeItem('pixel-heart-pending-referrer');hintEl.textContent='Ты стал частью общего сердца. Спасибо!';toast('Твой цвет теперь в общем сердце ❤️');await refresh();
  }catch(e){hintEl.textContent='Выбери ячейку, чтобы оставить свой цвет';toast(e.message||'Ошибка соединения. Попробуй ещё раз.');}
}
document.querySelectorAll('.swatch').forEach(button=>button.addEventListener('click',()=>{selectedColor=button.dataset.color;document.querySelectorAll('.swatch').forEach(b=>b.classList.toggle('active',b===button));if(participationStarted){hintEl.textContent='Цвет выбран. Коснись свободного пикселя сердца.';svg.scrollIntoView({behavior:'smooth',block:'center'});}}));
const participateButton=document.querySelector('#participate');
participateButton.addEventListener('click',()=>{
  if(checkingContributionStatus){toast('Проверяем твой вклад…');return;}
  if(contributed){toast('Твой вклад уже в сердце ❤️');return;}
  participationStarted=true;
  participateButton.textContent='Выбери цвет и пиксель';
  participateButton.setAttribute('aria-pressed','true');
  hintEl.textContent='Выбери цвет ниже, затем коснись свободного пикселя сердца.';
  document.querySelector('#palette').scrollIntoView({behavior:'smooth',block:'center'});
});
const inviteButton=document.querySelector('#invite');
inviteButton.addEventListener('click',async()=>{
  const personalUrl=new URL(location.href);personalUrl.searchParams.set('ref',viewerId);
  const shareData={title:'Зажги свой пиксель',text:'Оставь свой цвет в общем сердце. Вместе мы создаём одно большое сердце.',url:personalUrl.toString()};
  try{
    if(navigator.share){await navigator.share(shareData);return;}
    if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(personalUrl.toString());toast('Твоя ссылка-приглашение скопирована!');return;}
    const field=document.createElement('textarea');field.value=personalUrl.toString();field.setAttribute('readonly','');field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();const copied=document.execCommand('copy');field.remove();toast(copied?'Ссылка скопирована. Отправь её друзьям!':'Не удалось скопировать ссылку.');
  }catch(error){if(error?.name!=='AbortError')toast('Не удалось поделиться ссылкой.');}
});
contributed=localStorage.getItem('pixel-heart-contributed')==='1';
if(contributed)hintEl.textContent='Твой вклад уже хранится в сердце';
async function checkContributionStatus(){
  try{
    const response=await fetch('/api/contribution-status?viewerId='+encodeURIComponent(viewerId));
    if(response.ok){const result=await response.json();contributed=Boolean(result.contributed);if(contributed)localStorage.setItem('pixel-heart-contributed','1');}
  }catch{}
  checkingContributionStatus=false;
  participateButton.disabled=contributed;
  if(contributed){participateButton.textContent='Ты уже участвуешь';hintEl.textContent='Твой вклад уже хранится в сердце';}
}
buildHeart();refresh();checkContributionStatus();setInterval(refresh,15000);
