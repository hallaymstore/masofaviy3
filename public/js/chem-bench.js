(function () {
  'use strict';
  var root = document.querySelector('[data-chem]');
  if (!root) return;
  var mode = root.getAttribute('data-chem');
  var titles = {
    'chem-elements':'Davriy jadval va atomlar', 'chem-molecules':'Molekulalar va bog‘lanishlar',
    'chem-polarity':'Qutblilik va eruvchanlik', 'chem-density':'Zichlik stendi', 'ph-indicator':'pH va universal indikator',
    'physics-snells-law':'Yorug‘likning sinishi', 'physics-hookes-law':'Prujina cho‘zilishi'
  };
  if (!titles[mode]) return;
  function el(tag, parent, text, cls) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    if (parent) parent.appendChild(node);
    return node;
  }
  function button(parent,title,callback) {
    var b = el('button',parent,title);
    b.type = 'button'; b.addEventListener('click',callback); return b;
  }
  function select(parent,title,rows,callback) {
    var label = el('label',parent,title), s = el('select',label);
    rows.forEach(function (entry, i) { var o = el('option',s,entry); o.value=String(i); });
    s.addEventListener('change',function(){callback(Number(s.value));draw();}); return s;
  }
  function slider(parent,title,min,max,step,initial,callback) {
    var label=el('label',parent), caption=el('span',label), input=el('input',label);
    input.type='range'; input.min=min; input.max=max; input.step=step;input.value=initial;
    function update(){caption.textContent=title+': '+input.value;callback(Number(input.value));draw();}
    caption.textContent=title+': '+initial; input.addEventListener('input',update);return input;
  }
  function number(n,d) { return n.toFixed(d).replace('.',','); }
  var head=el('header',root,null,'chem-head'), brand=el('div',head);
  el('p',brand,'HALLAYM EDU / '+(mode.indexOf('physics-')===0?'FIZIKA':'KIMYO'),'chem-lab-label'); el('h1',brand,titles[mode]);
  var actions=el('div',head,null,'chem-actions');
  var mode3=false, yaw=.67, pitch=-.46, scale=1, dragging=null, showLabels=true;
  var btn2=button(actions,'2D',function(){view(false);}),btn3=button(actions,'3D',function(){view(true);});
  button(actions,'↺ Ko‘rinishni tiklash',function(){yaw=.67;pitch=-.46;scale=1;draw();});
  var grid=el('div',root,null,'chem-grid'), stage=el('section',grid,null,'chem-stage');
  var c=el('canvas',stage);c.tabIndex=0;c.setAttribute('role','img');c.setAttribute('aria-label',titles[mode]+' tasviri');
  var hint=el('small',stage), panel=el('section',grid,null,'chem-panel');
  el('h2',panel,'Boshqaruv va natija');
  var controls=el('div',panel,null,'chem-controls'), result=el('p',panel,null,'chem-result');
  result.setAttribute('role','status');
  var info=el('p',panel,null,'chem-info'), ctx=c.getContext('2d'), W,H,U, currentAtom=5, currentMolecule=0, solvent=0, solute=0, mass=60, volume=100, ph=7;
  var periodic=window.HallaymElements || [], elementButtons=[];
  function view(on) {
    mode3=on;btn2.setAttribute('aria-pressed',String(!on));btn3.setAttribute('aria-pressed',String(on));c.dataset.turn=String(on);
    hint.textContent=on?'Modelni tortib yoki strelkalar bilan aylantiring. + va − bilan yaqinlashtiring.':'Tekis ko‘rinish. Fazoviy model uchun 3D ni tanlang.';
    draw();
  }
  var legendToggle=button(panel,'Belgilarni yashirish',function(){showLabels=!showLabels;legendToggle.textContent=showLabels?'Belgilarni yashirish':'Belgilarni ko‘rsatish';draw();});
  function coord(v, force) {
    var a=v[0],b=v[1],z=v[2] || 0;
    if (!mode3 && !force) return [W/2+a*U,H/2+b*U,z*U,1];
    var X=a*Math.cos(yaw)+z*Math.sin(yaw), Z=z*Math.cos(yaw)-a*Math.sin(yaw), Y=b*Math.cos(pitch)-Z*Math.sin(pitch);
    var depth=b*Math.sin(pitch)+Z*Math.cos(pitch), k=6/(6-depth);
    return [W/2+X*U*k*scale,H/2+Y*U*k*scale,depth,k*scale];
  }
  function line(a,b,color,width) {
    ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.strokeStyle=color;ctx.lineWidth=width || 1;ctx.stroke();
  }
  function poly(points,fill,stroke) {
    ctx.beginPath();points.forEach(function(p,i){if(i)ctx.lineTo(p[0],p[1]);else ctx.moveTo(p[0],p[1]);});ctx.closePath();
    ctx.fillStyle=fill;ctx.fill(); if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=1;ctx.stroke();}
  }
  function sphere(p,r,color,label) {
    var radius=Math.max(1,r*p[3]);
    var g=ctx.createRadialGradient(p[0]-radius*.34,p[1]-radius*.4,0,p[0],p[1],radius);
    g.addColorStop(0,'#ebfaff');g.addColorStop(.31,color);g.addColorStop(1,'#172a46');
    ctx.beginPath();ctx.arc(p[0],p[1],radius,0,Math.PI*2);ctx.fillStyle=g;ctx.fill();
    if(label && showLabels) {ctx.fillStyle='#fff';ctx.font='bold 13px system-ui';ctx.textAlign='center';ctx.fillText(label,p[0],p[1]+4);}
  }
  function note(text) {ctx.font='12px system-ui';ctx.fillStyle='#bacce0';ctx.textAlign='left';ctx.fillText(text,12,H-12);}
  function backdrop() {
    ctx.fillStyle='#0b1323';ctx.fillRect(0,0,W,H);
    for(var x=12;x<W;x+=19)for(var y=11;y<H;y+=19){ctx.fillStyle='#20334b';ctx.fillRect(x,y,1.1,1.1);}
  }
  function atom() {
    var atomData=periodic[currentAtom];
    if(!atomData) return;
    var shells=atomData[6] || [], beads=[];
    shells.forEach(function(n,i) {
      var r=.47+(i+1)*1.54/shells.length;
      var pts=[];
      for(var k=0;k<=60;k++){
        var a=k*Math.PI/30;
        pts.push(coord([Math.cos(a)*r,Math.sin(a)*r,0]));
      }
      for(var j=1;j<pts.length;j++)line(pts[j-1],pts[j],'#497796',.8);
      for(var q=0;q<n;q++){
        var angle=(q/n+i*.16)*Math.PI*2;
        beads.push(coord([Math.cos(angle)*r,Math.sin(angle)*r,0]));
      }
    });
    beads.sort(function(a,b){return a[2]-b[2];}).forEach(function(p){if(p[2]<0)sphere(p,4.4,'#60ead5');});
    sphere(coord([0,0,0]),18,'#ff9357',atomData[0]);
    beads.forEach(function(p){if(p[2]>=0)sphere(p,4.4,'#60ead5');});
    result.textContent=atomData[1]+' ('+atomData[0]+') · Z = '+atomData[3];
    info.textContent='Protonlar: '+atomData[3]+' · Neytral atomda elektronlar: '+atomData[3]+'. Qobiqlar: '+(shells.length?shells.join(' / '):'ma’lumot yo‘q')+'.';
    note('Elektron qobiqlari · sxematik model');
  }
  var hColor='#a5c9f7',oColor='#ff596a',carbon='#7689a8',nitrogen='#678aff';
  var ang=104.5*Math.PI/360, tetra=1/Math.sqrt(3);
  var molecules=[
    { name:'Suv · H₂O', angle:'104,5°', shape:'Egilgan va qutbli', atoms:[[0,0,0,'O',oColor],[-1.7*Math.sin(ang),1.7*Math.cos(ang),0,'H',hColor],[1.7*Math.sin(ang),1.7*Math.cos(ang),0,'H',hColor]] },
    { name:'Karbonat angidrid · CO₂', angle:'180°', shape:'Chiziqli, simmetrik va qutbsiz', double:true, atoms:[[0,0,0,'C',carbon],[-1.6,0,0,'O',oColor],[1.6,0,0,'O',oColor]] },
    { name:'Metan · CH₄', angle:'109,5°', shape:'Tetraedr va qutbsiz', atoms:[[0,0,0,'C',carbon],[tetra*1.6,tetra*1.6,tetra*1.6,'H',hColor],[-tetra*1.6,-tetra*1.6,tetra*1.6,'H',hColor],[-tetra*1.6,tetra*1.6,-tetra*1.6,'H',hColor],[tetra*1.6,-tetra*1.6,-tetra*1.6,'H',hColor]] },
    { name:'Ammiak · NH₃', angle:'taxminan 107°', shape:'Uchburchak piramida va qutbli', atoms:[[0,0,0,'N',nitrogen],[0,.6,1.5,'H',hColor],[1.299,.6,-.75,'H',hColor],[-1.299,.6,-.75,'H',hColor]] }
  ];
  function molecule() {
    var m=molecules[currentMolecule], middle=coord(m.atoms[0]);
    var atoms=m.atoms.map(function(a,i){
      var v=a;
      if(!mode3 && currentMolecule>=2 && i) {var phi=(Math.PI*2*(i-1)/(m.atoms.length-1))-Math.PI/2; v=[1.65*Math.cos(phi),1.65*Math.sin(phi),0];}
      return {p:coord(v),v:a,i:i};
    });
    atoms.forEach(function(a){
      if(!a.i)return;
      if(m.double){
        var dx=a.p[0]-middle[0],dy=a.p[1]-middle[1],l=Math.hypot(dx,dy)||1;
        var off=[-dy*4/l,dx*4/l];
        for(var side=-1;side<=1;side+=2)line([middle[0]+side*off[0],middle[1]+side*off[1]],[a.p[0]+side*off[0],a.p[1]+side*off[1]],'#a3b2c6',3);
      }else line(middle,a.p,'#a3b2c6',4);
    });
    atoms.sort(function(a,b){return a.p[2]-b.p[2];}).forEach(function(a){sphere(a.p,a.v[3]==='H'?14:24,a.v[4],a.v[3]);});
    result.textContent=m.angle;
    info.textContent=m.shape+'. 2D da sxema, 3D da fazoviy shakl ko‘rsatiladi.';
    note('Bog‘lanish burchagi · model masshtabda emas');
  }
  function liquid(y,fill,levels) {
    var front=[[-1.65,y,.72],[1.65,y,.72],[1.65,1.48,.72],[-1.65,1.48,.72]].map(function(v){return coord(v);});
    if(mode3) {
      poly([[1.65,y,.72],[1.65,y,-.72],[1.65,1.48,-.72],[1.65,1.48,.72]].map(function(v){return coord(v);}),fill,'#617895');
      poly([[-1.65,y,-.72],[1.65,y,-.72],[1.65,y,.72],[-1.65,y,.72]].map(function(v){return coord(v);}),fill,'#869ab2');
    }
    poly(front,fill,'#7a90ac');
    var outline=[[-1.65,-1.52,.72],[-1.65,1.48,.72],[1.65,1.48,.72],[1.65,-1.52,.72]].map(function(v){return coord(v);});
    for(var i=1;i<outline.length;i++)line(outline[i-1],outline[i],'#9ab7d3',1.5);
    if(levels) for(var k=0;k<4;k++){var gy=-1.05+k*.61;line(coord([1.32,gy,.78]),coord([1.61,gy,.78]),'#b7d8eb',1);}
  }
  function acidity() {
    var palette=['#e64652','#f05042','#f3693e','#fa8a43','#fcb943','#efd65a','#8ec55f','#36ae68','#2ea785','#339c8e','#3286a1','#426ba7','#525ca2','#674e9c','#8a4b99'];
    liquid(-.57,palette[Math.round(ph)],true);
    var xp=coord([0,.48,.8]);ctx.font='bold 24px system-ui';ctx.textAlign='center';ctx.fillStyle='#fff';ctx.fillText('pH '+number(ph,1),xp[0],xp[1]);
    result.textContent=ph<7?'Kislotali':ph>7?'Ishqoriy':'Neytral';
    info.textContent='25 °C atrofidagi suvli eritma modeli. Indikator rangi taxminiy, haqiqiy o‘lchov emas.';
    note('pH 0–14 · rang shkalasi');
  }
  function rand(i){var n=Math.sin((i+17)*78.233)*43758.5453;return n-Math.floor(n);}
  function polarity() {
    var mixed=(solvent===0 && solute<2) || (solvent===1 && solute===2);
    liquid(-.55,solvent===0?'#294c73':'#685633',false);
    var particles=[];
    for(var i=0;i<32;i++){
      var x=(rand(i)-.5)*2.8, y=mixed?-.35+rand(i+100)*1.55:solute===2?-.58+rand(i+100)*.23:1.12+rand(i+100)*.2, z=(rand(i+200)-.5)*1.13;
      particles.push({p:coord([x,y,z]),index:i});
    }
    particles.sort(function(a,b){return a.p[2]-b.p[2];}).forEach(function(t){
      var ion=mixed&&solute===0;
      sphere(t.p,ion?3.7:5,ion?(t.index%2?'#70d0eb':'#ed9270'):solute===2?'#f3bc5f':'#ede3b6');
    });
    result.textContent=mixed?'Tarqaladi':solute===2?'Sirt qatlami':'Deyarli erimaydi';
    info.textContent=solvent===0&&solute===0?'Tuz ionlarga ajralib suvda tarqaladi.':solvent===0&&solute===1?'Shakar molekulalari butun holda suvda tarqaladi.':solvent===0?'Moy va suv qatlamlarga ajraladi.':mixed?'Moy moy bilan aralashadi.':'Tuz yoki shakar moyda odatda juda kam eriydi.';
    note('Sifat modeli · zarracha soni haqiqiy miqdor emas');
  }
  function density() {
    var rho=mass/volume, n=Math.abs(rho-1)<.000001;
    liquid(-.35,'#274c70',true);
    var size=.32+.29*Math.cbrt(volume/100), bottom=rho<1?-.35+size*2*rho:n?.55:1.45, top=bottom-size*2;
    var v1=[[-size,top,.68],[size,top,.68],[size,bottom,.68],[-size,bottom,.68]];
    if(mode3){
      poly([[size,top,.68],[size,top,-.29],[size,bottom,-.29],[size,bottom,.68]].map(function(v){return coord(v);}), '#ac6738','#ffcb8c');
      poly([[-size,top,-.29],[size,top,-.29],[size,top,.68],[-size,top,.68]].map(function(v){return coord(v);}), '#edb67b','#ffcb8c');
    }
    poly(v1.map(function(v){return coord(v);}), '#df9460','#ffe0ae');
    result.textContent=number(rho,2)+' g/sm³ · '+(n?'muallaq':rho<1?'suzadi':'cho‘kadi');
    info.textContent='ρ = massa / hajm. Modelda suv zichligi 1,00 g/sm³.'+(rho<1?' Botgan ulush: '+number(rho*100,0)+'%.':'');
    note('Zichlik va suzuvchanlik · tekis muvozanat');
  }
  var degrees=45, firstMedium=0, nextMedium=1, nValues=[1,1.333,1.5], springMass=.25, stiffness=20;
  function snell(){
    var i=degrees*Math.PI/180, a=nValues[firstMedium]*Math.sin(i)/nValues[nextMedium], total=a>1, refracted=total?0:Math.asin(a);
    var O=coord([0,0,0]), plane=[[-2.15,0,-.75],[2.15,0,-.75],[2.15,0,.75],[-2.15,0,.75]];
    if(mode3) poly(plane.map(function(v){return coord(v);}), '#25415b','#6295ae');
    else {ctx.fillStyle='#143254';ctx.fillRect(0,H/2,W,H/2);line(coord([-2.15,0,0]),coord([2.15,0,0]),'#6295ae',2);}
    line(coord([0,-1.85,0]),coord([0,1.85,0]),'#8495ae',1);
    line(coord([-Math.sin(i)*1.8,-Math.cos(i)*1.8,0]),O,'#ffbf62',4);
    line(O,coord([Math.sin(i)*1.8,-Math.cos(i)*1.8,0]),'#ed7993',total?4:1.5);
    if(!total)line(O,coord([Math.sin(refracted)*1.8,Math.cos(refracted)*1.8,0]),'#6df5d5',4);
    result.textContent=total?'To‘la ichki qaytish':'Sinish burchagi: '+number(refracted*180/Math.PI,1)+'°';
    info.textContent='n₁ = '+nValues[firstMedium]+' · n₂ = '+nValues[nextMedium]+'. Sariq: tushuvchi, pushti: qaytuvchi, yashil: singan nur.';
    note('Burchaklar sirtga tik normaldan o‘lchanadi');
  }
  function hooke(){
    var dx=springMass*9.81/stiffness, top=-1.78, end=-.91+Math.min(dx,.7)*2.8;
    line(coord([-.8,top,0]),coord([.8,top,0]),'#94adcc',5);
    line(coord([0,top,0]),coord([0,top+.14,0]),'#c5d4eb',2);
    var prev=coord([0,top+.14,0]);
    for(var i=1;i<=88;i++){
      var a=i*Math.PI/5.5;
      var point=coord([.29*Math.sin(a),top+.14+(end-top-.14)*i/88,.29*(1-Math.cos(a))]);
      line(prev,point,'#ffbf62',2.8);prev=point;
    }
    var bottom=end+.33;
    if(mode3)poly([[.45,end,0],[.45,end,.6],[.45,bottom,.6],[.45,bottom,0]].map(function(v){return coord(v);}), '#aa654c','#fbb088');
    poly([[-.45,end,.6],[.45,end,.6],[.45,bottom,.6],[-.45,bottom,.6]].map(function(v){return coord(v);}), '#cd835f','#fbb088');
    result.textContent='Cho‘zilish: '+number(dx*100,1)+' sm';
    info.textContent='Statik muvozanat: Δx = mg/k. g = 9,81 m/s². Model prujinaning elastik chegarasi ichida.';
    note('Prujina harakati · sxematik tasvir');
  }
  function draw() {
    if(!ctx)return;
    var rect=c.getBoundingClientRect(), dpr=Math.min(window.devicePixelRatio||1,2);
    W=Math.max(240,rect.width);H=Math.max(200,rect.height);U=Math.min(W,H)*.188;
    var pw=Math.round(W*dpr),phx=Math.round(H*dpr);
    if(c.width!==pw||c.height!==phx){c.width=pw;c.height=phx;}
    ctx.setTransform(dpr,0,0,dpr,0,0);backdrop();
    if(mode==='chem-elements')atom();else if(mode==='chem-molecules')molecule();
    else if(mode==='chem-polarity')polarity();else if(mode==='chem-density')density();else if(mode==='physics-snells-law')snell();else if(mode==='physics-hookes-law')hooke();else acidity();
  }
  if(mode==='chem-elements'){
    var chooser=select(controls,'Element',periodic.map(function(e){return e[3]+'. '+e[0]+' · '+e[1];}),chooseElement);chooser.value='5';
    var details=el('details',root,null,'chem-data');details.open=true;
    el('summary',details,'Davriy jadval · 118 element');
    var lab=el('label',details,'Element qidirish ');
    var query=el('input',lab);query.type='search';query.placeholder='Belgisi, nomi yoki raqami';
    var horizontal=el('div',details,null,'chem-scroll'), table=el('div',horizontal,null,'chem-elements');
    var matches=el('small',details,'118 ta element');matches.setAttribute('aria-live','polite');
    periodic.forEach(function(e,i){
      var b=button(table,e[0],function(){chooseElement(i);draw();});
      el('small',b,String(e[3]));b.style.gridColumn=String(e[4]);b.style.gridRow=String(e[5]);
      b.title=e[1];b.setAttribute('aria-label',e[1]+' ('+e[0]+'), '+e[3]);elementButtons.push(b);
    });
    query.addEventListener('input',function(){
      var q=query.value.toLowerCase().trim(), found=0;
      periodic.forEach(function(e,i){
        var yes=!q||(/^\d+$/.test(q)?String(e[3])===q:e.slice(0,3).join(' ').toLowerCase().indexOf(q)!==-1);
        elementButtons[i].hidden=!yes;if(yes)found++;
      });
      matches.textContent=found+' ta element';
    });
    function chooseElement(i) {currentAtom=i;chooser.value=String(i);elementButtons.forEach(function(b,j){b.setAttribute('aria-pressed',String(i===j));});}
    chooseElement(5);
    el('small',panel,'Bohr uslubidagi tasvir. Elektronlar aslida aniq aylana yo‘llardan yurmaydi. Og‘ir elementlardagi konfiguratsiyalar nazariy bo‘lishi mumkin.','chem-note');
  }else if(mode==='chem-molecules'){
    select(controls,'Molekula',molecules.map(function(m){return m.name;}),function(i){currentMolecule=i;});
  }else if(mode==='chem-polarity'){
    select(controls,'Erituvchi',['Suv','Moy'],function(i){solvent=i;});
    select(controls,'Qo‘shiladigan modda',['Osh tuzi','Shakar','Moy'],function(i){solute=i;});
  }else if(mode==='chem-density'){
    slider(controls,'Massa (g)',10,200,5,mass,function(v){mass=v;});
    slider(controls,'Hajm (sm³)',20,170,5,volume,function(v){volume=v;});
  }else if(mode==='physics-snells-law'){
    var media=['Havo','Suv','Shisha'];
    select(controls,'Birinchi muhit',media,function(i){firstMedium=i;});
    var next=select(controls,'Ikkinchi muhit',media,function(i){nextMedium=i;});next.value='1';
    slider(controls,'Tushish burchagi (°)',0,89,1,degrees,function(v){degrees=v;});
  }else if(mode==='physics-hookes-law'){
    slider(controls,'Massa (kg)',.05,.5,.05,springMass,function(v){springMass=v;});
    slider(controls,'Bikrlik (N/m)',8,40,1,stiffness,function(v){stiffness=v;});
  }else{
    var phInput=slider(controls,'pH',0,14,.1,ph,function(v){ph=v;});
    var phLabel=phInput.parentElement.firstChild;
    select(controls,'Virtual namuna',['Neytral (7)','Kislotali (3)','Ishqoriy (10)'],function(i){ph=[7,3,10][i];phInput.value=ph;phLabel.textContent='pH: '+ph;});
  }
  c.addEventListener('pointerdown',function(e){if(!mode3)return;dragging=[e.pointerId,e.clientX,e.clientY];c.setPointerCapture(e.pointerId);});
  c.addEventListener('pointermove',function(e){if(!dragging||dragging[0]!==e.pointerId)return;yaw+=(e.clientX-dragging[1])*.013;pitch=Math.max(-1.42,Math.min(1.42,pitch+(e.clientY-dragging[2])*.013));dragging=[e.pointerId,e.clientX,e.clientY];draw();});
  ['pointerup','pointercancel','lostpointercapture'].forEach(function(event){c.addEventListener(event,function(){dragging=null;});});
  c.addEventListener('keydown',function(e){
    if(!mode3||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-','='].includes(e.key))return;
    e.preventDefault(); if(e.key==='ArrowLeft')yaw-=.09;if(e.key==='ArrowRight')yaw+=.09;
    if(e.key==='ArrowUp')pitch=Math.max(-1.42,pitch-.09);if(e.key==='ArrowDown')pitch=Math.min(1.42,pitch+.09);
    if(e.key==='+'||e.key==='=')scale=Math.min(1.65,scale+.09);if(e.key==='-')scale=Math.max(.65,scale-.09);draw();
  });
  if(window.ResizeObserver) new ResizeObserver(draw).observe(c);
  else window.addEventListener('resize',draw);
  view(false);
}());
