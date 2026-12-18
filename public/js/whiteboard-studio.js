(() => {
  const $ = id => document.getElementById(id);
  const root = $('studio');
  if (!root) return;
  const svg = $('surface'), marks = $('marks'), editor = $('editor');
  const NS = 'http://www.w3.org/2000/svg';
  const base = root.dataset.api;
  const validColor = value => /^#[0-9a-f]{6}$/i.test(value);
  const validPoint = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const limit = (n, low, high) => Math.max(low, Math.min(high, n));
  const status = text => { $('status').textContent = text; };
  const labels = {
    select:'Elementni tanlab suring. Matnni tahrirlash uchun ikki marta bosing.',
    pan:'Doska ko‘rinishini siljitish uchun suring.', text:'Matn yozish uchun doskaning istalgan joyini bosing.',
    note:'Izoh joyini bosing va yozing.', erase:'O‘chiriladigan elementni bosing.',
    image:'Rasm qo‘yiladigan joyni bosing va faylni tanlang.',
    dimension:'O‘lchash uchun boshlanish nuqtasidan oxirigacha torting.'
  };
  let board = null, items = [], tool = 'pen', selected = -1, gesture = null, editing = null;
  let past = [], future = [], camera = {x:0,y:0,k:1};
  let revision = 0, saved = 0, timer, pendingSave = null, switching = true;
  let rows = [], lastTap = null, imagePoint = null;
  function node(tag, attrs, parent) {
    const n = document.createElementNS(NS, tag);
    for (const [k,v] of Object.entries(attrs)) n.setAttribute(k, v);
    parent.append(n);
    return n;
  }
  function point(e) {
    const r = svg.getBoundingClientRect();
    return {x:camera.x+(e.clientX-r.left)/camera.k, y:camera.y+(e.clientY-r.top)/camera.k};
  }
  function bounds(el) {
    try { return el.getBBox(); } catch { return {x:0,y:0,width:0,height:0}; }
  }
  function updateView() {
    const w = Math.max(1,svg.clientWidth)/camera.k, h = Math.max(1,svg.clientHeight)/camera.k;
    svg.setAttribute('viewBox', [camera.x,camera.y,w,h].join(' '));
    for (const id of ['paper','ruling']) {
      const n = $(id);
      for (const [key,val] of Object.entries({x:camera.x,y:camera.y,width:w,height:h})) n.setAttribute(key,val);
    }
    $('fit').textContent = Math.round(camera.k*100)+'%';
    positionEditor();highlight();
  }
  function fit() {
    if (!items.length) {camera={x:0,y:0,k:1};updateView();return;}
    const b = bounds(marks), compact = matchMedia('(max-width:700px),(max-height:480px)').matches;
    const left=compact?22:142, top=62;
    const w=Math.max(40,svg.clientWidth-left-28), h=Math.max(40,svg.clientHeight-top-(compact?125:60));
    camera.k=limit(Math.min(w/Math.max(1,b.width),h/Math.max(1,b.height),1.5),0.05,4);
    camera.x=b.x-(left+(w-b.width*camera.k)/2)/camera.k;
    camera.y=b.y-(top+(h-b.height*camera.k)/2)/camera.k;
    updateView();
  }
  function zoom(factor, x=svg.clientWidth/2, y=svg.clientHeight/2) {
    const old=camera.k; camera.k=limit(old*factor,0.05,4);
    camera.x+=x/old-x/camera.k; camera.y+=y/old-y/camera.k; updateView();
  }
  function paper() {
    const color=$('paperColor').value, bg=$('background').value;
    $('paper').setAttribute('fill',color);
    $('gridPath').setAttribute('d',bg==='grid'?'M25 0H0V25':'M0 25H25');
    const rgb = [1,3,5].map(i=>parseInt(color.slice(i,i+2),16));
    $('gridPath').setAttribute('stroke',rgb[0]*.299+rgb[1]*.587+rgb[2]*.114>135?'#294b50':'#ffffff');
    $('gridPath').setAttribute('stroke-opacity', '.24');
    $('ruling').setAttribute('visibility',bg==='plain'?'hidden':'visible');
  }
  const metrics = document.createElement('canvas').getContext('2d');
  function textRows(o, size) {
    metrics.font=size+'px Arial';
    const result=[];
    for(const line of String(o.text||'').slice(0,500).split('\n')) {
      if(!o.legacyWrap){result.push(line);continue;}
      let row='';
      for(const word of line.split(/\s+/)){
        const candidate=row?row+' '+word:word;
        if(row && metrics.measureText(candidate).width>Math.max(10,1200-o.a.x-8)){result.push(row);row=word;}
        else row=candidate;
      }
      result.push(row);
    }
    return result;
  }
  function renderItem(o,i,parent) {
    if(!o||!validPoint(o.a))return;
    const a=o.a,b=validPoint(o.b)?o.b:a, color=validColor(o.color)?o.color:'#15263d';
    const width=limit(Number(o.width)||4,1,30);
    const group=node('g',{'data-index':i,fill:'none',stroke:color,'stroke-width':width,'stroke-linecap':'round','stroke-linejoin':'round'},parent);
    const path = d => node('path',{d},group);
    if(o.tool==='text'||o.tool==='note') {
      const size=limit(Number(o.font)||28,12,80), lines=textRows(o,size);
      const w=Math.max(12,...lines.map(s=>metrics.measureText(s).width));
      const note=o.tool==='note', pad=note?10:0;
      node('rect',{x:a.x-pad,y:a.y-pad,width:w+2*pad,height:lines.length*size*1.25+2*pad,rx:note?5:0,
        fill:note?'#fff1a8':'transparent',stroke:'none'},group);
      const t=node('text',{'font-family':'Arial, sans-serif','font-size':size,fill:color,stroke:'none','xml:space':'preserve'},group);
      lines.forEach((s,j)=>{node('tspan',{x:a.x,y:a.y+size*(.92+j*1.25)},t).textContent=s;});
      return group;
    }
    if(o.tool==='image'){
      if(typeof o.src==='string' && /^data:image\/(png|jpeg|webp);base64,/.test(o.src)){
        node('image',{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y),href:o.src},group);
      }
    } else if(o.tool==='rect'||o.tool==='circle'||o.tool==='triangle') {
      group.setAttribute('pointer-events','all');
      const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y),w=Math.abs(b.x-a.x),h=Math.abs(b.y-a.y);
      if(o.tool==='rect')node('rect',{x,y,width:w,height:h},group);
      if(o.tool==='circle')node('ellipse',{cx:x+w/2,cy:y+h/2,rx:w/2,ry:h/2},group);
      if(o.tool==='triangle')path('M'+(x+w/2)+' '+y+' L'+(x+w)+' '+(y+h)+' H'+x+' Z');
    } else if(o.tool==='pen'){
      const pts=Array.isArray(o.points)?o.points.filter(validPoint):[];
      if(!pts.some(p=>p.x!==a.x||p.y!==a.y))node('circle',{cx:a.x,cy:a.y,r:width/2,fill:color,stroke:'none'},group);
      else path('M'+a.x+' '+a.y+' '+pts.map(p=>'L'+p.x+' '+p.y).join(' '));
    } else {
      path('M'+a.x+' '+a.y+' L'+b.x+' '+b.y);
      function head(p,other) {
        const angle=Math.atan2(p.y-other.y,p.x-other.x), len=Math.min(16,Math.hypot(p.x-other.x,p.y-other.y)*.45);
        for(const offset of [-.47,.47])path('M'+p.x+' '+p.y+' l'+(-len*Math.cos(angle+offset))+' '+(-len*Math.sin(angle+offset)));
      }
      if(o.tool==='arrow'||o.tool==='dimension')head(b,a);
      if(o.tool==='dimension'){
        head(a,b);
        node('text',{x:(a.x+b.x)/2,y:(a.y+b.y)/2-10,fill:color,stroke:'none','text-anchor':'middle','font-size':20,'font-family':'Arial'},group).textContent=String(o.label||'').slice(0,60);
      }
    }
    return group;
  }
  function highlight() {
    const g=$('selection');g.replaceChildren();
    const el=marks.querySelector('[data-index="'+selected+'"]');
    if(!el)return;
    const b=bounds(el);
    node('rect',{x:b.x-5,y:b.y-5,width:b.width+10,height:b.height+10,fill:'none',stroke:'#078663','stroke-width':1.5,'stroke-dasharray':'5 4','vector-effect':'non-scaling-stroke'},g);
    const item=items[selected];
    if(['image','rect','circle','triangle'].includes(item.tool)){
      const radius=7/camera.k;
      node('circle',{id:'resize',cx:b.x+b.width,cy:b.y+b.height,r:radius,fill:'white',stroke:'#078663',
        'stroke-width':2,'vector-effect':'non-scaling-stroke','pointer-events':'all',cursor:'nwse-resize'},g);
    }
  }
  function draw() {
    marks.replaceChildren();
    items.forEach((item,i)=>renderItem(item,i,marks));
    if(gesture?.draft)renderItem(gesture.draft,-1,marks);
    highlight();
    $('undo').disabled=!past.length; $('redo').disabled=!future.length;
  }
  function checkpoint(state=items.slice()) {past.push(state);if(past.length>40)past.shift();future=[];}
  function changed() {
    revision++;status('Saqlanmagan o‘zgarishlar');clearTimeout(timer);
    timer=setTimeout(()=>save().catch(report),900);
  }
  function report(e){status(e.message||'Saqlashda xatolik');}
  async function request(url,method='GET',body) {
    const res=await fetch(url,{method,headers:{'Content-Type':'application/json','Accept':'application/json','X-CSRF-Token':root.dataset.csrf},body:body===undefined?undefined:JSON.stringify(body)});
    if(!res.ok){
      const err=await res.json().catch(()=>({}));
      if(res.status===409 && method==='PUT')$('copy').hidden=false;
      throw Error(err.message||'So‘rov bajarilmadi ('+res.status+')');
    }
    if(!res.headers.get('content-type')?.includes('application/json'))throw Error('Hisobingizga qayta kiring.');
    return res.json();
  }
  function assignBoard(b) {
    board=b;
    const url=new URL(location.href);url.searchParams.set('id',b.id);history.replaceState(null,'',url);
  }
  async function write() {
    while(saved!==revision){
      const epoch=revision;
      const title=$('title').value.trim()||'Yangi doska';
      const content={format:2,items:items.slice(),background:$('background').value,paperColor:$('paperColor').value,
        unit:$('unit').value,scale:Number($('scale').value)||1};
      if(!board)assignBoard(await request(base,'POST',{}));
      status('Saqlanmoqda…');
      const result=await request(base+'/'+board.id,'PUT',{title,content,version:board.version});
      board.version=result.version;board.title=title;saved=epoch;
      rows=[{id:board.id,title},...rows.filter(b=>b.id!==board.id)];renderList();
    }
    status('Saqlandi');
  }
  function save() {
    if(!pendingSave)pendingSave=write().finally(()=>{pendingSave=null;});
    return pendingSave;
  }
  function load(b) {
    const data=b?.content||{};
    board=null;
    if(b)assignBoard(b);
    else {const url=new URL(location.href);url.searchParams.delete('id');history.replaceState(null,'',url);}
    items=Array.isArray(data.items)?data.items.map(o=>o?.tool==='text'&&!data.format?{...o,legacyWrap:true}:o):[];
    $('title').value=b?.title||'Yangi doska';
    $('background').value=['plain','lines','grid'].includes(data.background)?data.background:'grid';
    $('paperColor').value=validColor(data.paperColor)?data.paperColor:'#ffffff';
    $('unit').value=data.unit||'cm';$('scale').value=data.scale||1;
    selected=-1;past=[];future=[];lastTap=null;gesture=null;revision=0;saved=0;$('copy').hidden=true;
    paper();draw();fit();renderList();status(b?'Saqlandi':'Yangi doska');
  }
  function renderList() {
    const list=$('list');list.replaceChildren();
    for(const b of rows){
      const button=document.createElement('button');button.textContent=b.title;
      button.setAttribute('aria-current',String(board?.id===b.id));
      button.onclick=()=>switchBoard(b.id);list.append(button);
    }
  }
  function panel(name,open) {
    const id=name==='library'?'libraryPanel':'settingsPanel';
    $(id).hidden=!open;$(name).setAttribute('aria-expanded',String(open));
  }
  async function switchBoard(id) {
    if(switching||gesture)return;
    finishText();switching=true;root.inert=true;
    try{
      if(pendingSave||saved!==revision)await save();
      const b=id?await request(base+'/'+id):await request(base,'POST',{});
      if(!id)rows.unshift({id:b.id,title:b.title});load(b);panel('library',false);
    }catch(e){report(e);}finally{switching=false;root.inert=false;}
  }
  function choose(mode) {
    finishText();tool=mode;selected=-1;svg.dataset.mode=mode;
    for(const btn of document.querySelectorAll('[data-tool]'))btn.setAttribute('aria-pressed',String(btn.dataset.tool===mode));
    $('hint').textContent=labels[mode]||(mode==='pen'?'Sichqoncha yoki barmoq bilan chizing.':'Shakl chizish uchun doska bo‘ylab torting.');highlight();
  }
  function selection(index) {
    selected=index;
    const o=items[index];if(o){
      if(validColor(o.color))$('color').value=o.color;
      for(const [id,value] of [['width',o.width],['font',o.font]])if(value&&Array.from($(id).options).some(x=>Number(x.value)===value))$(id).value=value;
      $('ink').style.background=$('color').value;
    }
    highlight();
  }
  function positionEditor() {
    if(!editing)return;
    const {a,font}=editing.item, x=(a.x-camera.x)*camera.k,y=(a.y-camera.y)*camera.k;
    editor.style.left=Math.max(0,Math.min(x-3,svg.clientWidth-115))+'px';
    editor.style.top=Math.max(0,Math.min(y-3,svg.clientHeight-76))+'px';
    editor.style.width=Math.max(112,Math.min(380,svg.clientWidth-parseFloat(editor.style.left)-4))+'px';
    editor.style.font=limit(font*camera.k,14,80)+'px/1.25 Arial';editor.style.color=editing.item.color;
  }
  function beginText(item,index=-1) {
    editing={item:{...item},index};editor.value=item.text||'';editor.hidden=false;
    positionEditor();editor.focus();editor.setSelectionRange(editor.value.length,editor.value.length);
    $('hint').textContent='Yangi qator — Enter. Yakunlash — Ctrl+Enter yoki doskani bosish.';
  }
  function finishText(cancel=false) {
    if(!editing)return;
    const {item,index}=editing, text=editor.value.trimEnd();editing=null;editor.hidden=true;
    if(!cancel && (text||index>=0) && text!==(item.text||'')){
      checkpoint();
      if(index<0)items.push({...item,text});
      else if(text)items[index]={...item,text,legacyWrap:false};
      else {items.splice(index,1);selected=-1;}
      draw();changed();
    }
    $('hint').textContent=labels[tool]||'Sichqoncha yoki barmoq bilan chizing.';
  }
  editor.onblur=()=>finishText();
  editor.onkeydown=e=>{
    if(e.key==='Escape'||(e.key==='Enter'&&(e.ctrlKey||e.metaKey))){e.preventDefault();finishText(e.key==='Escape');svg.focus();}
  };
  function translated(o,dx,dy) {
    const shift=p=>({x:p.x+dx,y:p.y+dy});
    const result={...o,a:shift(o.a)};
    if(validPoint(o.b))result.b=shift(o.b);
    if(Array.isArray(o.points))result.points=o.points.filter(validPoint).map(shift);
    return result;
  }
  function hitIndex(e) {
    const el=e.target.closest('[data-index]');return el?Number(el.getAttribute('data-index')):-1;
  }
  function removeSelected() {
    if(selected<0)return;checkpoint();items.splice(selected,1);selected=-1;draw();changed();
  }
  function amend(e) {
    const p=point(e),g=gesture;
    if(g.kind==='pan'){
      camera.x=g.camera.x-(e.clientX-g.clientX)/camera.k;camera.y=g.camera.y-(e.clientY-g.clientY)/camera.k;updateView();
    }else if(g.kind==='resize'){
      const w=Math.max(8,p.x-g.anchor.x);
      const h=g.original.tool==='image'?w*g.ratio:Math.max(8,p.y-g.anchor.y);
      g.moved={...g.original,a:g.anchor,b:{x:g.anchor.x+w,y:g.anchor.y+h}};
      updateItem(selected,g.moved);highlight();
    }else if(g.kind==='move'){
      g.moved=translated(g.original,p.x-g.start.x,p.y-g.start.y);
      updateItem(selected,g.moved);highlight();
    }else {
      const o=g.draft;o.b=p;
      if(o.tool==='pen'&&o.points.length<2000){
        const prev=o.points[o.points.length-1];
        if(Math.hypot(p.x-prev.x,p.y-prev.y)*camera.k>=1)o.points.push(p);
      }
      if(o.tool==='dimension'){
        const dist=Math.hypot(p.x-o.a.x,p.y-o.a.y);
        const unit=$('unit').value,val=unit==='px'?dist:dist/25*(Number($('scale').value)||1);
        o.label=Number(val.toFixed(2))+' '+unit;
      }
      updateItem(-1,o);
    }
  }
  function updateItem(index,item) {
    const old=marks.querySelector('[data-index="'+index+'"]');
    const n=renderItem(item,index,marks);if(old&&n)old.replaceWith(n);
  }
  svg.onpointerdown=e=>{
    if(switching||gesture||e.button>1)return;
    const index=hitIndex(e),p=point(e);
    if(editing){finishText();return;}
    e.preventDefault();svg.focus({preventScroll:true});panel('settings',false);panel('library',false);
    const mode=e.button===1?'pan':tool;
    if(mode==='select'&&e.target.id==='resize'&&selected>=0){
      const o=items[selected],a=o.a,b=o.b;
      gesture={kind:'resize',original:o,anchor:{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y)},ratio:Math.abs(b.y-a.y)/Math.max(1,Math.abs(b.x-a.x))};
    }else if(mode==='select'||mode==='erase'){
      selection(index);
      if(index<0)return;
      if(mode==='erase'){removeSelected();return;}
      if(lastTap && lastTap.index===index && performance.now()-lastTap.time<450 &&
        Math.hypot(e.clientX-lastTap.x,e.clientY-lastTap.y)<8 && ['text','note'].includes(items[index].tool)){
        lastTap=null;beginText(items[index],index);return;
      }
      lastTap={index,time:performance.now(),x:e.clientX,y:e.clientY};
      gesture={kind:'move',original:items[index],start:p};
    }else if(mode==='pan'){
      gesture={kind:'pan',camera:{...camera},clientX:e.clientX,clientY:e.clientY};
    }else{
      if((mode==='text'||mode==='note')&&index>=0&&items[index].tool===mode){beginText(items[index],index);return;}
      if(items.length>=1500){status('Doska to‘ldi. Yangi doska oching.');return;}
      if(mode==='image'){imagePoint={point:p,board};$('imageFile').value='';$('imageFile').click();return;}
      const item={tool:mode,a:p,color:$('color').value,width:Number($('width').value)};
      if(mode==='text'||mode==='note'){beginText({...item,font:Number($('font').value)});return;}
      item.b=p;if(mode==='pen')item.points=[p];
      gesture={kind:'draw',draft:item};
    }
    gesture.id=e.pointerId;svg.setPointerCapture(e.pointerId);
  };
  svg.onpointermove=e=>{if(gesture?.id===e.pointerId)amend(e);};
  function end(e,cancel) {
    if(gesture?.id!==e.pointerId)return;
    const g=gesture;
    if(!cancel)amend(e);
    gesture=null;
    if(g.kind==='move'){
      if(!cancel && Math.hypot(g.moved.a.x-g.original.a.x,g.moved.a.y-g.original.a.y)>.01){
        checkpoint();items[selected]=g.moved;changed();
      }
    }
    if(g.kind==='resize'&&!cancel){checkpoint();items[selected]=g.moved;changed();}
    if(g.kind==='draw'&&!cancel){checkpoint();items.push(g.draft);changed();}
    draw();
  }
  svg.onpointerup=e=>end(e,false);svg.onpointercancel=e=>end(e,true);
  svg.addEventListener('wheel',e=>{
    if(editing||gesture)return;e.preventDefault();
    const r=svg.getBoundingClientRect();zoom(e.deltaY<0?1.12:1/1.12,e.clientX-r.left,e.clientY-r.top);
  },{passive:false});
  function stepHistory(back) {
    const from=back?past:future,to=back?future:past;
    if(!from.length||gesture||switching)return;
    to.push(items.slice());items=from.pop();selected=-1;draw();changed();
  }
  for(const btn of document.querySelectorAll('[data-tool]'))btn.onclick=()=>{if(!gesture)choose(btn.dataset.tool);};
  for(const id of ['color','width','font'])$(id).onchange=()=>{
    $('ink').style.background=$('color').value;
    if(selected<0||switching)return;
    const value=id==='color'?$('color').value:Number($(id).value);
    checkpoint();items[selected]={...items[selected],[id]:value};draw();changed();
  };
  for(const id of ['background','paperColor','unit','scale'])$(id).onchange=()=>{
    if(switching)return;
    $('scale').value=limit(Number($('scale').value)||1,.01,10000);paper();changed();
  };
  $('title').oninput=()=>{if(!switching)changed();};
  $('undo').onclick=()=>stepHistory(true);$('redo').onclick=()=>stepHistory(false);
  $('minus').onclick=()=>zoom(1/1.25);$('plus').onclick=()=>zoom(1.25);$('fit').onclick=fit;
  $('clear').onclick=()=>{if(!switching&&items.length&&confirm('Joriy doskadagi elementlar tozalansinmi?')){checkpoint();items=[];selected=-1;draw();changed();}};
  for(const [name,other] of [['settings','library'],['library','settings']])$(name).onclick=()=>{
    panel(other,false);panel(name,$(name+'Panel').hidden);
  };
  $('new').onclick=()=>switchBoard(null);
  $('save').onclick=()=>{
    if(switching||gesture)return;finishText();
    if(!board&&revision===saved)changed();
    save().catch(report);
  };
  $('copy').onclick=async()=>{
    if(switching||pendingSave)return;
    switching=true;root.inert=true;
    try{
      const copy=await request(base,'POST',{});
      assignBoard(copy);$('copy').hidden=true;await save();
    }catch(e){report(e);}finally{switching=false;root.inert=false;}
  };
  $('full').onclick=async()=>{
    try{if(document.fullscreenElement)await document.exitFullscreen();else await root.requestFullscreen();}
    catch{status('Muharrir butun sahifada ochilgan.');}
  };
  $('imageFile').onchange=async e=>{
    const file=e.target.files[0], target=imagePoint;
    if(!file||!target)return;
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>12*1024*1024){status('PNG, JPEG yoki WebP rasm tanlang (12 MB gacha).');return;}
    const url=URL.createObjectURL(file);
    try {
      const img=new Image();img.src=url;await img.decode();
      if(target.board!==board||switching)return;
      const cv=document.createElement('canvas'), factor=Math.min(1,1000/Math.max(img.width,img.height));
      cv.width=Math.max(1,Math.round(img.width*factor));cv.height=Math.max(1,Math.round(img.height*factor));
      cv.getContext('2d').drawImage(img,0,0,cv.width,cv.height);
      const src=cv.toDataURL('image/webp',.74);
      if(new Blob([JSON.stringify(items),src]).size>820000||items.length>=1500){status('Rasm uchun doskada joy yetmaydi. Kichikroq rasm yoki yangi doska tanlang.');return;}
      const a=target.point, width=Math.min(cv.width,340/camera.k),height=width*cv.height/cv.width;
      checkpoint();items.push({tool:'image',a,b:{x:a.x+width,y:a.y+height},src});
      choose('select');selected=items.length-1;draw();changed();
    }catch{status('Rasmni ochib bo‘lmadi.');}finally{URL.revokeObjectURL(url);}
  };
  $('export').onclick=()=>{
    finishText();
    const out=svg.cloneNode(true);out.querySelector('#selection').remove();out.removeAttribute('id');
    const b=bounds(marks), pad=28;
    const x=items.length?b.x-pad:camera.x,y=items.length?b.y-pad:camera.y;
    const w=items.length?b.width+pad*2:svg.clientWidth/camera.k,h=items.length?b.height+pad*2:svg.clientHeight/camera.k;
    const factor=Math.min(2,4096/Math.max(w,h)),width=Math.max(1,Math.ceil(w*factor)),height=Math.max(1,Math.ceil(h*factor));
    out.setAttribute('viewBox',[x,y,w,h].join(' '));out.setAttribute('width',width);out.setAttribute('height',height);
    for(const rect of out.querySelectorAll('#ruling,#paper'))for(const [key,val] of Object.entries({x,y,width:w,height:h}))rect.setAttribute(key,val);
    const url=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(out)],{type:'image/svg+xml;charset=utf-8'}));
    const img=new Image();
    img.onload=()=>{
      URL.revokeObjectURL(url);
      const cv=document.createElement('canvas');cv.width=width;cv.height=height;cv.getContext('2d').drawImage(img,0,0);
      cv.toBlob(blob=>{if(!blob){status('PNG yaratilmadi');return;}
        const link=document.createElement('a');link.download=($('title').value.trim()||'Doska')+'.png';
        link.href=URL.createObjectURL(blob);link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      },'image/png');
    };
    img.onerror=()=>{URL.revokeObjectURL(url);status('PNG yaratilmadi');};img.src=url;
  };
  document.addEventListener('keydown',e=>{
    if(switching||gesture||e.target.closest('input,textarea,select'))return;
    const mod=e.ctrlKey||e.metaKey,key=e.key.toLowerCase();
    if(mod&&key==='z'){e.preventDefault();stepHistory(!e.shiftKey);}
    else if(mod&&key==='y'){e.preventDefault();stepHistory(false);}
    else if(mod&&key==='s'){e.preventDefault();$('save').click();}
    else if(key==='delete'||key==='backspace'){e.preventDefault();removeSelected();}
    else if(key==='escape'){panel('settings',false);panel('library',false);choose('select');}
    else if(selected>=0 && ['arrowleft','arrowright','arrowup','arrowdown'].includes(key)){
      e.preventDefault();const step=e.shiftKey?10:1;checkpoint();items[selected]=translated(items[selected],
        key==='arrowleft'?-step:key==='arrowright'?step:0,key==='arrowup'?-step:key==='arrowdown'?step:0);draw();changed();
    }
  });
  window.addEventListener('resize',updateView);
  window.addEventListener('beforeunload',e=>{if(saved!==revision||pendingSave||editing&&editor.value!==(editing.item.text||'')){e.preventDefault();e.returnValue='';}});
  async function init() {
    choose('pen');paper();updateView();
    rows=(await request(base)).boards;
    const id=new URL(location.href).searchParams.get('id')||rows[0]?.id;
    if(id){
      try{load(await request(base+'/'+id));}
      catch(e){load(null);report(e);}
    }else load(null);
    switching=false;
  }
  init().catch(e=>{report(e);});
})();
