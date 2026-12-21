const svg = document.querySelector('#heart');
const countEl = document.querySelector('#count');
const capacityEl = document.querySelector('#capacity');
const progressFill = document.querySelector('#progress-fill');
const statusEl = document.querySelector('#status');
const hintEl = document.querySelector('#hint');
const toastEl = document.querySelector('#toast');
const recentList = document.querySelector('#recent-list');
const storyList = document.querySelector('#story-list');
const storyUpload = document.querySelector('#story-upload');
const storyUploadHint = document.querySelector('#story-upload-hint');
const storyPhotoInput = document.querySelector('#story-photo');
const storyUploadButton = document.querySelector('#story-upload-button');
const storyUploadStatus = document.querySelector('#story-upload-status');
const linkCodeButton = document.querySelector('#link-code-create');
const linkCodeInput = document.querySelector('#link-code-input');
const linkAccountButton = document.querySelector('#link-account-apply');
const linkStatus = document.querySelector('#link-status');
const botStatus = document.querySelector('#bot-status');
const NS = 'http://www.w3.org/2000/svg';
const COLS = 14, ROWS = 11, CELL = 30, HEART_CAPACITY = 100;
// Two rounded lobes, a narrow cleft, full shoulders, and a tapered lower point.
// The occupied cells are mirrored exactly around the vertical centre line.
const HEART_ROWS = [
  [2,3,10,11],
  [1,2,3,4,9,10,11,12],
  [0,1,2,3,4,9,10,11,12,13],
  [0,1,2,3,4,5,8,9,10,11,12,13],
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13],
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13],
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13],
  [1,2,3,4,5,6,7,8,9,10,11,12],
  [2,3,4,5,6,7,8,9,10,11],
  [3,4,5,6,7,8,9,10],
  [6,7]
];
let selectedColor = '#ff3b70';
let contributed = false;
let checkingContributionStatus = true;
let participationStarted = false;
let submittingContribution = false;
let heartFull = false;
let identityLinked = false;

let sessionReferralToken = '';
let sessionReady = false;
const inviteUrl = new URL(location.href);
const incomingReferrerId = inviteUrl.searchParams.get('ref');
if(incomingReferrerId && /^[A-Za-z0-9_-]{40,100}$/.test(incomingReferrerId)){
  localStorage.setItem('pixel-heart-pending-referrer', incomingReferrerId);
  inviteUrl.searchParams.delete('ref');
  history.replaceState({},'',inviteUrl.pathname+inviteUrl.search+inviteUrl.hash);
}
let pendingReferrerId = localStorage.getItem('pixel-heart-pending-referrer') || '';
async function ensureSession(){
  if(sessionReady)return;
  const response=await fetch('/api/session');
  if(!response.ok)throw new Error('Не удалось создать сессию.');
  sessionReady=true;
}
async function getSessionReferralToken(){
  if(sessionReferralToken)return sessionReferralToken;
  await ensureSession();
  const response=await fetch('/api/referral-link');
  if(!response.ok)throw new Error('Не удалось подготовить ссылку.');
  const data=await response.json();
  sessionReferralToken=data.referralToken;
  if(pendingReferrerId===sessionReferralToken){
    pendingReferrerId='';
    localStorage.removeItem('pixel-heart-pending-referrer');
  }
  return sessionReferralToken;
}
function buildHeart(){
  const frag = document.createDocumentFragment();
  let index = 0;
  const gridWidth = COLS * CELL;
  const gridHeight = ROWS * CELL;
  const offsetX = (480 - gridWidth) / 2;
  const offsetY = (420 - gridHeight) / 2;
  for(let row=0; row<ROWS; row++){
    for(const col of HEART_ROWS[row]){
      const x = offsetX + col * CELL;
      const y = offsetY + row * CELL;
      const rect = document.createElementNS(NS,'rect');
      rect.setAttribute('x',x+1);
      rect.setAttribute('y',y+1);
      rect.setAttribute('width',CELL-2);
      rect.setAttribute('height',CELL-2);
      rect.setAttribute('rx','1');
      rect.setAttribute('class','cell');
      const cellIndex = index++;
      rect.dataset.index=cellIndex;
      rect.setAttribute('fill','#050505');
      rect.setAttribute('aria-label',`Пиксель ${cellIndex+1} из ${HEART_CAPACITY}`);
      frag.append(rect);
    }
  }
  if(index!==HEART_CAPACITY)throw new Error('Heart geometry has '+index+' cells; expected '+HEART_CAPACITY+'.');
  svg.setAttribute('viewBox','0 0 480 400');
  svg.setAttribute('width','480');
  svg.setAttribute('height','400');
  svg.setAttribute('preserveAspectRatio','xMidYMid meet');

  const ribbonPath = 'M -12 314 C 42 388, 92 390, 150 388 S 332 394, 390 350 S 456 258, 492 194';
  const ribbon = document.createElementNS(NS,'path');
  ribbon.setAttribute('class','ribbon');
  ribbon.setAttribute('d',ribbonPath);
  const ribbonMotion = document.createElementNS(NS,'animate');
  ribbonMotion.setAttribute('attributeName','d');
  ribbonMotion.setAttribute('dur','24s');
  ribbonMotion.setAttribute('repeatCount','indefinite');
  ribbonMotion.setAttribute('calcMode','spline');
  ribbonMotion.setAttribute('keyTimes','0;0.5;1');
  ribbonMotion.setAttribute('keySplines','.42 0 .58 1;.42 0 .58 1');
  ribbonMotion.setAttribute('values',
    'M -12 314 C 42 388, 92 390, 150 388 S 332 394, 390 350 S 456 258, 492 194;'+
    'M -12 314 C 48 350, 92 370, 150 372 S 330 372, 390 330 S 456 230, 492 194;'+
    'M -12 314 C 42 388, 92 390, 150 388 S 332 394, 390 350 S 456 258, 492 194');
  ribbon.append(ribbonMotion);
  frag.append(ribbon);

  // A few restrained ruby-like diamond glints, attached to the moving red thread.
  const gems = [
    {x:70,y:376,s:6},
    {x:245,y:389,s:8},
    {x:420,y:320,s:6}
  ];
  for(const gem of gems){
    const group=document.createElementNS(NS,'g');
    group.setAttribute('class','heart-gem');
    group.setAttribute('transform',`translate(${gem.x} ${gem.y})`);
    const stone=document.createElementNS(NS,'path');
    stone.setAttribute('d',`M 0 ${-gem.s} L ${gem.s*.72} 0 L 0 ${gem.s} L ${-gem.s*.72} 0 Z`);
    stone.setAttribute('class','gem-stone');
    const facet=document.createElementNS(NS,'path');
    facet.setAttribute('d',`M 0 ${-gem.s} L 0 ${gem.s} M ${-gem.s*.72} 0 L ${gem.s*.72} 0`);
    facet.setAttribute('class','gem-facet');
    group.append(stone,facet);
    frag.append(group);
  }
  svg.append(frag);
}
function toast(message){toastEl.textContent=message;toastEl.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>toastEl.classList.remove('show'),3000)}
function updateStoryUploadVisibility(){
  if(storyUpload)storyUpload.hidden=!contributed;
  if(storyUploadHint)storyUploadHint.hidden=contributed;
}
function blend(hexes){
  if(!hexes.length)return '#65394f';
  const sums=[0,0,0];let total=0;
  for(const item of hexes){const c=item.color;const n=item.count;total+=n;for(let i=0;i<3;i++)sums[i]+=parseInt(c.slice(1+i*2,3+i*2),16)*n;}
  return '#'+sums.map(v=>Math.round(v/total).toString(16).padStart(2,'0')).join('');
}
function render(data){
  const participants=Number(data.participants);
  countEl.textContent=participants.toLocaleString('ru-RU');
  const progressFill=document.querySelector('#progress-fill');
  if(progressFill)progressFill.style.width=(Math.min(100,participants)/HEART_CAPACITY*100)+'%';
  if(capacityEl)capacityEl.textContent='Свободно: '+Math.max(0,Number(data.remaining??0)).toLocaleString('ru-RU');
  if(progressFill)progressFill.style.width=(Math.min(HEART_CAPACITY,participants)/HEART_CAPACITY*100)+'%';
  heartFull = Number(data.remaining ?? 0) <= 0;
  if(participateButton){
    participateButton.disabled=checkingContributionStatus||contributed||heartFull||!identityLinked;
    if(heartFull&&!contributed){participateButton.textContent='Сердце заполнено';hintEl.textContent='Все пиксели уже зажжены. Спасибо каждому участнику!';document.querySelectorAll('.swatch').forEach(button=>button.disabled=true);}
  }
  svg.classList.toggle('lit',participants>0);
  const energy=Math.min(1,participants/HEART_CAPACITY);
  document.documentElement.style.setProperty('--heart-energy',String(energy));
  document.documentElement.style.setProperty('--heart-glow',(3+energy*12)+'px');
  document.documentElement.style.setProperty('--heart-pulse-duration',(5-energy*2.5)+'s');
  const groups=new Map();for(const item of data.cells){if(!groups.has(item.cellIndex))groups.set(item.cellIndex,[]);groups.get(item.cellIndex).push(item)}
  svg.querySelectorAll('.cell').forEach(cell=>{
    const items=groups.get(Number(cell.dataset.index));
    cell.dataset.occupied=items?'1':'0';
    cell.setAttribute('aria-disabled',items?'true':'false');
    cell.style.cursor='default';
    if(items){cell.setAttribute('fill',blend(items));cell.style.filter='drop-shadow(0 0 2px '+blend(items)+')';cell.style.opacity='1'}
  });
}
const colorNames={'#ff3b70':'рубин','#ff8a3d':'янтарь','#ffd447':'золото','#53d6a5':'изумруд','#42bfff':'лазурь','#8d73ff':'аметист','#b9e8ff':'алмаз','#f3f0e8':'жемчуг'};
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
      const label=document.createElement('span');label.textContent='Инкогнито. Цвет: '+(colorNames[item.color]||'свой цвет');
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
async function contribute(){
  if(!participationStarted){toast('Сначала нажми «Участвовать».');return;}
  if(heartFull){toast('Все пиксели уже зажжены.');return;}
  if(submittingContribution){return;}
  if(checkingContributionStatus){toast('Проверяем твой вклад…');return;}
  if(contributed){toast('Твой вклад уже здесь ❤️');return;}
  submittingContribution=true;
  document.querySelectorAll('.swatch').forEach(button=>button.disabled=true);
  hintEl.textContent='Зажигаем твой пиксель…';
  try{
    await ensureSession();
    const r=await fetch('/api/contribute',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({color:selectedColor,referrerToken:pendingReferrerId})});
    const result=await r.json();
    if(!r.ok){if(r.status===409&&!result.full&&result.code!=='CELL_TAKEN'){contributed=true;localStorage.setItem('pixel-heart-contributed','1');updateStoryUploadVisibility();participateButton.disabled=true;participateButton.textContent='Ты уже участвуешь';}if(result.full||result.code==='CELL_TAKEN'){await refresh();}throw new Error(result.error||'Не удалось сохранить вклад.');}
    contributed=true;localStorage.setItem('pixel-heart-contributed','1');updateStoryUploadVisibility();participateButton.disabled=true;participateButton.textContent='Ты уже участвуешь';pendingReferrerId='';localStorage.removeItem('pixel-heart-pending-referrer');hintEl.textContent='Ты стал частью общего сердца. Спасибо!';toast('Твой цвет теперь в общем сердце ❤️');await refresh();
  }catch(e){hintEl.textContent='Выбери цвет, чтобы зажечь свой пиксель';toast(e.message||'Ошибка соединения. Попробуй ещё раз.');}
  finally{submittingContribution=false;document.querySelectorAll('.swatch').forEach(button=>button.disabled=contributed||heartFull);}
}
document.querySelectorAll('.swatch').forEach(button=>button.addEventListener('click',()=>{selectedColor=button.dataset.color;document.querySelectorAll('.swatch').forEach(b=>b.classList.toggle('active',b===button));if(participationStarted&&!contributed){hintEl.textContent='Зажигаем твой пиксель…';contribute();}}));
storyUploadButton?.addEventListener('click',async()=>{
  const file=storyPhotoInput?.files?.[0];
  if(!file){toast('Сначала выбери фотографию.');return;}
  if(file.size>10*1024*1024){toast('Размер фотографии не должен превышать 10 МБ.');return;}
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)){toast('Поддерживаются JPEG, PNG и WebP.');return;}
  storyUploadButton.disabled=true;
  storyUploadStatus.textContent='Загружаем фотографию…';
  try{
    await ensureSession();
    const response=await fetch('/api/story/upload',{method:'POST',headers:{'content-type':file.type},body:file});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||'Не удалось загрузить фотографию.');
    storyPhotoInput.value='';
    storyUploadStatus.textContent='Фотография добавлена в общую историю ❤️';
    await refreshStory();
  }catch(error){
    storyUploadStatus.textContent=error.message||'Ошибка загрузки. Попробуй ещё раз.';
  }finally{
    storyUploadButton.disabled=false;
  }
});

async function refreshIntegrationStatus(){
  if(!botStatus)return;
  try{
    const response=await fetch('/api/integrations');
    const data=await response.json();
    const active=[];
    if(data.telegram)active.push('Telegram webhook активен');
    if(data.vk)active.push('переменные VK заданы');
    botStatus.textContent=active.length?active.join(' · '):'Telegram и VK ещё не подключены';
  }catch{botStatus.textContent='Статус ботов недоступен';}
}
linkCodeButton?.addEventListener('click',async()=>{
  linkCodeButton.disabled=true;
  if(linkStatus)linkStatus.textContent='Создаём одноразовый код…';
  try{
    await ensureSession();
    const response=await fetch('/api/link-code',{method:'POST'});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'Не удалось создать код.');
    if(linkStatus)linkStatus.textContent='Твой код: '+data.code+'. Отправь боту команду /link '+data.code+'. Код действует десять минут.';
  }catch(error){if(linkStatus)linkStatus.textContent=error.message||'Ошибка соединения.';}
  finally{linkCodeButton.disabled=false;}
});
linkAccountButton?.addEventListener('click',async()=>{
  const code=(linkCodeInput?.value||'').trim();
  if(!code){if(linkStatus)linkStatus.textContent='Введи код, который прислал бот.';return;}
  linkAccountButton.disabled=true;
  if(linkStatus)linkStatus.textContent='Связываем аккаунты…';
  try{
    await ensureSession();
    const response=await fetch('/api/link-account',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'Не удалось связать аккаунты.');
    if(linkStatus)linkStatus.textContent='Аккаунты связаны. Теперь сайт и бот распознают один вклад ❤️';
    if(linkCodeInput)linkCodeInput.value='';
    await checkContributionStatus();
    await refresh();
  }catch(error){if(linkStatus)linkStatus.textContent=error.message||'Ошибка соединения.';}
  finally{linkAccountButton.disabled=false;}
});
const participateButton=document.querySelector('#participate');
participateButton.addEventListener('click',()=>{
  if(checkingContributionStatus){toast('Проверяем твой вклад…');return;}
  if(contributed){toast('Твой вклад уже в сердце ❤️');return;}
  if(heartFull){toast('Все пиксели уже зажжены.');return;}
  participationStarted=true;
  participateButton.textContent='Выбери цвет';
  participateButton.setAttribute('aria-pressed','true');
  hintEl.textContent='Выбери цвет — он сразу зажжёт один свободный пиксель.';
  document.querySelector('#palette').scrollIntoView({behavior:'smooth',block:'center'});
});
const inviteButton=document.querySelector('#invite');
inviteButton.addEventListener('click',async()=>{
  let referralToken;
  try{referralToken=await getSessionReferralToken();}catch{toast('Не удалось подготовить ссылку. Попробуй ещё раз.');return;}
  const personalUrl=new URL(location.href);personalUrl.searchParams.set('ref',referralToken);
  const shareData={title:'Зажги свой пиксель',text:'Оставь свой цвет в общем сердце. Вместе мы создаём одно большое сердце.',url:personalUrl.toString()};
  try{
    if(navigator.share){await navigator.share(shareData);return;}
    if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(personalUrl.toString());toast('Твоя ссылка-приглашение скопирована!');return;}
    const field=document.createElement('textarea');field.value=personalUrl.toString();field.setAttribute('readonly','');field.style.position='fixed';field.style.opacity='0';document.body.append(field);field.select();const copied=document.execCommand('copy');field.remove();toast(copied?'Ссылка скопирована. Отправь её друзьям!':'Не удалось скопировать ссылку.');
  }catch(error){if(error?.name!=='AbortError')toast('Не удалось поделиться ссылкой.');}
});
contributed=localStorage.getItem('pixel-heart-contributed')==='1';
if(contributed)hintEl.textContent='Твой вклад уже хранится в сердце';
updateStoryUploadVisibility();
async function checkContributionStatus(){
  try{
    await ensureSession();
    const [response,linkResponse]=await Promise.all([fetch('/api/contribution-status'),fetch('/api/link-status')]);
    if(response.ok){const result=await response.json();contributed=Boolean(result.contributed);if(contributed)localStorage.setItem('pixel-heart-contributed','1');}
    if(linkResponse.ok){const link=await linkResponse.json();identityLinked=Boolean(link.linked);if(linkStatus&&identityLinked)linkStatus.textContent='Связано: '+(link.platforms||[]).map(p=>p==='telegram'?'Telegram':'VK').join(' и ')+'. Один аккаунт — один пиксель.';}
  }catch{}
  checkingContributionStatus=false;
  participateButton.disabled=contributed||heartFull||!identityLinked;
  if(contributed){participateButton.textContent='Ты уже участвуешь';hintEl.textContent='Твой вклад уже хранится в сердце';document.querySelectorAll('.swatch').forEach(button=>button.disabled=true);}
  else if(heartFull){participateButton.textContent='Сердце заполнено';}
  else if(!identityLinked){participateButton.textContent='Сначала свяжи аккаунт';hintEl.textContent='Свяжи сайт с Telegram или VK ниже, чтобы участие было единым и повторный пиксель был невозможен.';}
  updateStoryUploadVisibility();
}
buildHeart();refresh();checkContributionStatus();refreshIntegrationStatus();setInterval(refresh,15000);setInterval(checkContributionStatus,15000);
