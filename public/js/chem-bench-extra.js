/* HALLAYM EDU classroom bench: original implementation; water and model dye only. */
(function (global) {
  'use strict';
  function thermal(mc, tc, mh, th) {
    return {temperature:(mc*tc+mh*th)/(mc+mh), heat:4.184*mc*mh*(th-tc)/(mc+mh)};
  }
  function optical(c0, v0, added, path) {
    var c=c0*v0/(v0+added), a=.24*c*path;
    return { concentration:c, absorbance:a, transmission:Math.pow(10,-a) };
  }
  if (typeof module === 'object' && module.exports) module.exports={thermal:thermal,optical:optical};
  if (!global.document) return;
  var d=global.document, root=d.querySelector('[data-chem]');
  var id=root && root.getAttribute('data-chem');
  if (id!=='chem-calorimetry' && id!=='chem-colorimetry') return;
  var hot=id==='chem-calorimetry';
  var title=hot?'Kalorimetriya: suvning issiqlik muvozanati':'Kolorimetriya: suyultirish va yorug‘likning yutilishi';
  function make(tag,parent,text,cls){
    var node=d.createElement(tag); if(text)node.textContent=text;
    if(cls)node.className=cls; parent.appendChild(node); return node;
  }
  function button(host,name,fn){
    var x=make('button',host,name);x.type='button';x.addEventListener('click',fn);return x;
  }
  function fmt(x,n){return x.toFixed(n).replace('.',',');}
  var h=make('header',root,'','chem-head'), brand=make('div',h);
  make('p',brand,'HALLAYM EDU / KIMYO','chem-lab-label');
  make('h1',brand,title);
  var a=make('div',h,'','chem-actions'), mode=false, yaw=.67, pitch=-.3, moving=null;
  var b2=button(a,'2D',function(){view(false);}), b3=button(a,'3D',function(){view(true);});
  button(a,'↺ Ko‘rinishni tiklash',function(){yaw=.67;pitch=-.3;draw();});
  var grid=make('div',root,'','chem-grid'),stage=make('section',grid,'','chem-stage');
  var cv=make('canvas',stage);cv.tabIndex=0;cv.setAttribute('role','img');cv.setAttribute('aria-label',title+' sxemasi');
  var desc=make('small',stage);
  var panel=make('section',grid,'','chem-panel');make('h2',panel,'Sozlamalar va o‘lchovlar');
  var controls=make('div',panel,'','chem-controls'), metrics=make('p',panel,'','chem-result');
  metrics.setAttribute('aria-live','polite');var detail=make('p',panel,'','chem-info');
  var run=make('div',panel,'','chem-actions');
  var trial=button(run,hot?'Aralashtirish':'O‘lchash',function(){animate();});
  button(run,'Bekor qilish',function(){cancel();draw();});
  var logBox=make('details',root,'','chem-data');logBox.open=true;
  make('summary',logBox,'Tajriba jurnali (shu sahifada)');
  var log=make('ol',logBox);var wipe=button(logBox,'Jurnalni tozalash',function(){log.replaceChildren();});
  var work=make('details',root,'','chem-data');make('summary',work,'Yo‘riqnomali topshiriq');
  make('p',work,hot?'100 g sovuq va 100 g iliq suvni tanlang. Muvozanat haroratini oldindan hisoblang. Keyin iliq suv massasini ikki baravar oshirib, natijani solishtiring.':'Qo‘shimcha suv miqdorini o‘zgartirib, konsentratsiyani ikki baravar pasaytiring. Keyin yorug‘lik yo‘lini ikki baravar kattalashtirib, yutilish qanday o‘zgarishini kuzating.');
  var ctx=cv.getContext('2d'), W=1,H=1,U=1, t=0, started=0, raf=0, completed=false;
  var values=hot?[100,20,100,50]:[4,100,100,1];
  function slider(name, min,max,step,index) {
    var l=make('label',controls), o=make('span',l), i=make('input',l);
    i.type='range'; i.min=min;i.max=max;i.step=step;i.value=values[index];
    function label(){o.textContent=name+': '+fmt(values[index],step<1?1:0);}
    label();
    i.addEventListener('input',function(){cancel();values[index]=Number(i.value);label();draw();});
  }
  if(hot){
    slider('Sovuq suv massasi (g)',25,250,25,0);
    slider('Sovuq suv harorati (°C)',10,25,1,1);
    slider('Iliq suv massasi (g)',25,250,25,2);
    slider('Iliq suv harorati (°C)',30,55,1,3);
  }else{
    slider('Boshlang‘ich konsentratsiya (mmol/L)',1,6,.5,0);
    slider('Boshlang‘ich hajm (mL)',50,150,10,1);
    slider('Qo‘shilgan suv (mL)',0,250,10,2);
    slider('Yorug‘lik yo‘li (sm)',.5,2,.5,3);
  }
  function view(on) {
    mode=on;b2.setAttribute('aria-pressed',String(!on));b3.setAttribute('aria-pressed',String(on));
    cv.dataset.turn=String(on);
    desc.textContent=on?'Modelni sichqoncha, teginish yoki strelkalar bilan aylantiring.':'Tekis ko‘rinish. Fazoviy sxema uchun 3D ni tanlang.';
    draw();
  }
  function cancel(){global.cancelAnimationFrame(raf);raf=0;t=0;completed=false;trial.disabled=false;}
  function reading(){
    var f=(hot?thermal:optical).apply(null,values);
    return hot?'Muvozanat: '+fmt(f.temperature,1)+' °C. Issiqlik almashinuvi: '+fmt(f.heat,0)+' J.':
      'c = '+fmt(f.concentration,2)+' mmol/L · A = '+fmt(f.absorbance,3)+' · o‘tgan nur: '+fmt(f.transmission*100,1)+'%.';
  }
  function animate(){
    cancel();started=0;trial.disabled=true;
    raf=global.requestAnimationFrame(function step(ts){
      if(!started)started=ts;
      var finish=t=Math.min(1,(ts-started)/750);
      if(finish<1){draw();raf=global.requestAnimationFrame(step);return;}
      raf=0;completed=true;trial.disabled=false;draw();
      if(log.children.length>=8)log.lastElementChild.remove();
      var item=d.createElement('li');
      item.textContent=(hot?values[0]+' g, '+values[1]+' °C + '+values[2]+' g, '+values[3]+' °C. ':
        'c₀ '+fmt(values[0],1)+' mmol/L · '+values[1]+' + '+values[2]+' mL · '+fmt(values[3],1)+' sm. ')+reading();
      log.insertBefore(item,log.firstChild);
    });
  }
  function coord(x,y,z){
    if(!mode) return [W/2+x*U,H/2+y*U];
    var nx=x*Math.cos(yaw)+z*Math.sin(yaw), nz=z*Math.cos(yaw)-x*Math.sin(yaw);
    var nz2=y*Math.sin(pitch)+nz*Math.cos(pitch), k=10/(10-nz2);
    return [W/2+nx*U*k,H/2+(y*Math.cos(pitch)-nz*Math.sin(pitch))*U*k];
  }
  function path(p,color,edge){
    ctx.beginPath();p.forEach(function(q,i){var v=coord(q[0],q[1],q[2]);if(!i)ctx.moveTo(v[0],v[1]);else ctx.lineTo(v[0],v[1]);});
    if(color){ctx.closePath();ctx.fillStyle=color;ctx.fill();}
    if(edge){ctx.strokeStyle=edge;ctx.lineWidth=2;ctx.stroke();}
  }
  function label(text,x,y,z){
    var p=coord(x,y,z);ctx.font='13px system-ui';ctx.fillStyle='#dbe7f5';ctx.textAlign='center';ctx.fillText(text,p[0],p[1]);
  }
  function glass(x,w,fill,color){
    var l=x-w,r=x+w,z=.5, top=-.85,bot=1.24,y=bot-fill*(bot-top);
    if(mode){
      path([[r,y,z],[r,y,-z],[r,bot,-z],[r,bot,z]],color,'#7098b6');
      path([[l,y,z],[r,y,z],[r,y,-z],[l,y,-z]],color,'#7098b6');
    }
    path([[l,y,z],[r,y,z],[r,bot,z],[l,bot,z]],color,'#7098b6');
    path([[l,top,z],[l,bot,z],[r,bot,z],[r,top,z]],null,'#8bb0c8');
    if(mode)path([[l,top,z],[l,top,-z],[r,top,-z],[r,top,z]],null,'#8bb0c8');
    for(var k=1;k<5;k++)path([[r-.16,bot-.4*k,z+.03],[r,bot-.4*k,z+.03]],null,'#a3c3d9');
  }
  function draw(){
    if(!ctx)return;
    var bounds=cv.getBoundingClientRect(), dpr=Math.min(global.devicePixelRatio||1,2);
    W=Math.max(bounds.width,200);H=Math.max(bounds.height,180);U=Math.min(W/5.5,H/4.05);
    var pw=Math.round(W*dpr), ph=Math.round(H*dpr);
    if(cv.width!==pw||cv.height!==ph){cv.width=pw;cv.height=ph;}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#0b1323';ctx.fillRect(0,0,W,H);
    for(var i=9;i<W;i+=18)for(var j=9;j<H;j+=18){ctx.fillStyle='#20334b';ctx.fillRect(i,j,1.2,1.2);}
    if(hot){
      var f=thermal(values[0],values[1],values[2],values[3]);
      glass(-1.03,.63,(.24+.61*values[0]/250)*(1-.8*t),'#2c7da9');
      glass(1.03,.63,(.24+.61*values[2]/250)*(1-.8*t),'#b16946');
      if(t>0)glass(0,.57,.78*t,'#575d9f');
      label(values[1]+' °C',-1.03,-1.43,.5);label(values[3]+' °C',1.03,-1.43,.5);
      label('Sovuq',-1.03,1.56,.5);label('Iliq',1.03,1.56,.5);
      if(t>0)label(completed?fmt(f.temperature,1)+' °C':'Aralashma',0,1.85,.5);
      detail.textContent='Suvning solishtirma issiqlik sig‘imi: 4,184 J/(g·°C). Modelda idish va muhit issiqlik olmaydi; faqat suv aralashadi.';
    }else{
      var g=optical(values[0],values[1],values[2],values[3]), w=.32+.24*values[3];
      var fill=Math.min(.86,.27+(values[1]+values[2])/770);
      glass(0,w,fill,'rgba(90,47,149,'+(.28+.11*g.concentration)+')');
      if(t>0){
        var y=1.24-.8*fill;
        path([[-2.07,y,.56],[-w,y,.56]],null,'rgba(255,201,90,'+t+')');
        path([[w,y,.56],[2.07,y,.56]],null,'rgba(255,201,90,'+t*Math.max(.08,g.transmission)+')');
        label('Nur manbai',-1.66,-.79,.56);label('Detektor',1.66,-.79,.56);
      }
      label('Model eritma',0,1.73,.5);
      detail.textContent='Yutilish A = ε·l·c va o‘tish ulushi T = 10⁻ᴬ. Bu ideal virtual bo‘yoq; ε haqiqiy modda uchun kalibrlash qiymati emas.';
    }
    metrics.textContent=completed?reading():t?'Tajriba bajarilmoqda…':'Sozlamani tanlab «'+(hot?'Aralashtirish':'O‘lchash')+'» tugmasini bosing.';
  }
  cv.addEventListener('pointerdown',function(e){if(!mode)return;moving=[e.pointerId,e.clientX,e.clientY];cv.setPointerCapture(e.pointerId);});
  cv.addEventListener('pointermove',function(e){if(!moving||moving[0]!==e.pointerId)return;yaw+=(e.clientX-moving[1])*.013;pitch=Math.max(-1.33,Math.min(1.33,pitch+(e.clientY-moving[2])*.012));moving=[e.pointerId,e.clientX,e.clientY];draw();});
  ['pointerup','pointercancel','lostpointercapture'].forEach(function(e){cv.addEventListener(e,function(){moving=null;});});
  cv.addEventListener('keydown',function(e){
    if(!mode||e.key.indexOf('Arrow')!==0)return;
    if(e.key==='ArrowLeft')yaw-=.12; if(e.key==='ArrowRight')yaw+=.12;
    if(e.key==='ArrowUp')pitch=Math.max(-1.33,pitch-.12);
    if(e.key==='ArrowDown')pitch=Math.min(1.33,pitch+.12);e.preventDefault();draw();
  });
  if(global.ResizeObserver)new global.ResizeObserver(draw).observe(cv);else global.addEventListener('resize',draw);
  view(false);
}(typeof window==='undefined'?globalThis:window));


/* Model coordinates and connectivity: ValenceLab (MIT), 3ce0868, with original numeric datasets cited below.
   This is a visualization of 13 neutral models only. No reaction, synthesis, uploads, or network. */
(function (g) {
  'use strict';
  if(!g.document)return;
  var d=g.document, root=d.querySelector('[data-chem="chem-molecule-gallery"]');
  if(!root)return;
  var data=[{"name":"Suv","formula":"H2O","cid":962,"kind":"cited-experimental","atoms":[["O",0,0,0,2.5369,-0.155],["H",0,0.757366,-0.586652,3.0739,0.155],["H",0,-0.757366,-0.586652,2,0.155]],"bonds":[[0,1,1,0],[0,2,1,0]]},{"name":"Kislorod","formula":"O2","cid":977,"kind":"cited-experimental","atoms":[["O",0,0,0.604,2,0],["O",0,0,-0.604,3,0]],"bonds":[[0,1,2,0]]},{"name":"Azot","formula":"N2","cid":947,"kind":"cited-experimental","atoms":[["N",0,0,0.549,2,0],["N",0,0,-0.549,3,0]],"bonds":[[0,1,3,0]]},{"name":"Karbonat angidrid","formula":"CO2","cid":280,"kind":"cited-experimental","atoms":[["C",0,0,0,0,0],["O",0,0,1.162,1,0],["O",0,0,-1.162,-1,0]],"bonds":[[0,1,2,0],[0,2,2,0]]},{"name":"Alanin","formula":"CH3CH(NH2)COOH","cid":5950,"kind":"pubchem-computed","atoms":[["O",1.4573,-1.0438,0.2682,5.135,-0.25],["O",1.2492,1.1165,-0.4047,4.269,1.25],["N",-1.4105,1.1507,0.1821,2.5369,0.25],["C",-0.7085,-0.1136,0.3937,3.403,-0.25],["C",-1.3345,-1.2,-0.4702,3.403,-1.25],["C",0.747,0.0903,0.0308,4.269,0.25],["H",-0.7666,-0.3737,1.4558,3.403,0.37],["H",-0.858,-2.1695,-0.2878,2.783,-1.25],["H",-2.4023,-1.3127,-0.2521,3.403,-1.87],["H",-1.2248,-0.9797,-1.5384,4.023,-1.25],["H",-2.3916,1.042,0.4376,2,-0.06],["H",-1.4071,1.3875,-0.8099,2.5369,0.87],["H",2.4062,-0.9341,0.0447,5.672,0.06]],"bonds":[[0,5,1,0],[0,12,1,0],[1,5,2,0],[2,3,1,0],[2,10,1,0],[2,11,1,0],[3,4,1,0],[3,5,1,0],[3,6,1,0],[4,7,1,0],[4,8,1,0],[4,9,1,0]]},{"name":"Glitsin","formula":"NH2CH2COOH","cid":750,"kind":"pubchem-computed","atoms":[["O",-1.6487,0.6571,-0.0104,2.5369,0.75],["O",-0.4837,-1.2934,-0.0005,3.403,-0.75],["N",1.9006,-0.0812,-0.009,5.135,0.25],["C",0.7341,0.7867,0.0079,4.269,0.75],["C",-0.5023,-0.0691,0.012,3.403,0.25],["H",0.7326,1.4215,-0.8824,4.6675,1.225],["H",0.7464,1.4088,0.9069,3.8705,1.225],["H",1.8743,-0.6844,-0.8301,5.672,0.56],["H",1.8887,-0.6969,0.8031,5.135,-0.37],["H",-2.4447,0.0839,-0.026,2,0.44]],"bonds":[[0,4,1,0],[0,9,1,0],[1,4,2,0],[2,3,1,0],[2,7,1,0],[2,8,1,0],[3,4,1,0],[3,5,1,0],[3,6,1,0]]},{"name":"Askorbin kislota (C vitamini)","formula":"C6H8O6","cid":54670067,"kind":"pubchem-computed","atoms":[["O",0.0932,-1.1066,0.6445,0.5357,5.0298],["O",-1.3436,0.0892,-1.3863,-1.5521,3.3548],["O",0.8392,2.3901,0.2844,0.2266,2.4608],["O",-3.8929,-0.204,-0.3326,-2.5521,5.0869],["O",3.022,0.5695,-0.6056,2.2957,3.133],["O",1.9915,-2.156,-0.1376,2.2957,5.3086],["C",-0.3397,0.2618,0.7853,-0.0521,4.2208],["C",-1.6059,0.4585,-0.033,-1.0521,4.2208],["C",0.8212,1.0265,0.2887,0.5357,3.4118],["C",-2.7464,-0.4082,0.4863,-1.5521,5.0869],["C",1.8077,0.2273,-0.1049,1.4867,3.7208],["C",1.3536,-1.1481,0.1108,1.4867,4.7208],["H",-0.5154,0.4609,1.8484,-0.438,4.9782],["H",-1.9162,1.5092,-0.0432,-1.6721,4.2208],["H",-2.4989,-1.4735,0.4351,-0.9695,5.2989],["H",-3.0013,-0.1462,1.5179,-1.6598,5.6974],["H",-1.0999,-0.8522,-1.3986,-2.1721,3.3548],["H",0.0039,2.6957,0.678,0.6415,2],["H",-4.6023,-0.7644,0.0257,-2.8621,5.6238],["H",3.5024,-0.2572,-0.7856,2.8621,3.3852]],"bonds":[[0,6,1,0],[0,11,1,0],[1,7,1,0],[1,16,1,0],[2,8,1,0],[2,17,1,0],[3,9,1,0],[3,18,1,0],[4,10,1,0],[4,19,1,0],[5,11,2,0],[6,7,1,0],[6,8,1,0],[6,12,1,0],[7,9,1,0],[7,13,1,0],[8,10,2,0],[9,14,1,0],[9,15,1,0],[10,11,1,0]]},{"name":"Limon kislotasi","formula":"C6H8O7","cid":311,"kind":"pubchem-computed","atoms":[["O",0.0296,0.2095,1.6069,4.769,-1.0005],["O",-0.8558,1.7979,-1.4962,6.001,-0.1345],["O",-1.3554,2.2689,0.6622,5.135,1.3655],["O",-2.3908,-2.3046,-0.7871,2.5369,-2.1345],["O",3.5351,-0.4033,-0.9273,2.269,1.5976],["O",-2.5559,-0.6265,0.7317,4.269,-2.1345],["O",2.5438,-1.1245,0.9835,2.269,-0.1345],["C",0.1007,0.362,0.1941,4.269,-0.1345],["C",-0.4905,-0.8791,-0.4971,3.403,-0.6345],["C",1.5374,0.7096,-0.2266,3.769,0.7315],["C",-0.765,1.5773,-0.1587,5.135,0.3655],["C",-1.9098,-1.2305,-0.1154,3.403,-1.6345],["C",2.5767,-0.3568,0.03,2.769,0.7315],["H",0.112,-1.7555,-0.2286,3.1909,-0.0519],["H",-0.4574,-0.7614,-1.5866,2.7924,-0.7422],["H",1.8842,1.608,0.3,4.3516,0.9436],["H",1.5589,0.9361,-1.3004,3.6613,1.3421],["H",0.462,0.9771,2.0186,4.459,-1.5375],["H",-1.4293,2.5669,-1.7015,6.538,0.1755],["H",-3.3078,-2.5252,-0.5172,2,-1.8245],["H",4.1914,-1.1116,-0.7546,2.579,2.1345]],"bonds":[[0,7,1,0],[0,17,1,0],[1,10,1,0],[1,18,1,0],[2,10,2,0],[3,11,1,0],[3,19,1,0],[4,12,1,0],[4,20,1,0],[5,11,2,0],[6,12,2,0],[7,8,1,0],[7,9,1,0],[7,10,1,0],[8,11,1,0],[8,13,1,0],[8,14,1,0],[9,12,1,0],[9,15,1,0],[9,16,1,0]]},{"name":"Glitserin","formula":"C3H5(OH)3","cid":753,"kind":"pubchem-computed","atoms":[["O",0.0235,-1.3493,0.2499,4.269,-0.595],["O",2.3988,-0.0044,-0.2369,6.001,0.405],["O",-2.4131,-0.0097,-0.2384,2.5369,0.405],["C",0.0001,-0.0124,-0.2555,4.269,0.405],["C",1.2544,0.698,0.2362,5.135,0.905],["C",-1.2637,0.6778,0.2447,3.403,0.905],["H",-0.0033,-0.0966,-1.3473,4.8059,0.095],["H",1.3076,0.7187,1.3298,5.5335,1.38],["H",1.3018,1.7246,-0.1387,4.7365,1.38],["H",-1.307,1.7136,-0.1066,3.8015,1.38],["H",-1.31,0.667,1.3389,3.0044,1.38],["H",0.0214,-1.3033,1.2213,3.7321,-0.905],["H",2.3408,-0.9155,0.0984,6.538,0.715],["H",-3.1917,0.4634,0.1016,2,0.715]],"bonds":[[0,3,1,0],[0,11,1,0],[1,4,1,0],[1,12,1,0],[2,5,1,0],[2,13,1,0],[3,4,1,0],[3,5,1,0],[3,6,1,0],[4,7,1,0],[4,8,1,0],[5,9,1,0],[5,10,1,0]]},{"name":"β-D-Glyukoza","formula":"C6H12O6","cid":64689,"kind":"pubchem-computed","atoms":[["O",-0.6679,1.1587,0.257,4.269,1],["O",-0.887,-2.4483,-0.3388,2.5369,-1],["O",1.8623,-2.0693,0.4696,4.269,-2],["O",2.8609,0.5414,-0.4619,6.001,-1],["O",1.1222,2.6552,0.2574,6.001,1],["O",-3.3742,0.9717,-0.1865,2.5369,2],["C",-0.3727,-1.247,0.23,3.403,-0.5],["C",1.0856,-1.0709,-0.194,4.269,-1],["C",-1.2211,-0.0621,-0.2375,3.403,0.5],["C",1.6082,0.3151,0.1839,5.135,-0.5],["C",0.6388,1.4132,-0.2534,5.135,0.5],["C",-2.655,-0.1577,0.274,2.5369,1],["H",-0.4248,-1.3522,1.3206,3.403,-1.12],["H",1.2066,-1.2487,-1.2697,4.8059,-1.31],["H",-1.2548,-0.0098,-1.3343,3.403,1.12],["H",1.7952,0.3598,1.2636,5.672,-0.19],["H",0.5967,1.5141,-1.344,5.135,1.12],["H",-2.6916,-0.1535,1.3685,1.9264,1.1077],["H",-3.1564,-1.0581,-0.0922,2.3249,0.4174],["H",-0.8514,-2.3615,-1.3066,2,-0.69],["H",1.4973,-2.9356,0.22,4.8059,-2.31],["H",2.7165,0.4989,-1.4227,6.538,-0.69],["H",1.4876,2.5033,1.1448,6.001,1.62],["H",-2.9192,1.7652,0.144,2,2.31]],"bonds":[[0,8,1,0],[0,10,1,0],[1,6,1,0],[1,19,1,0],[2,7,1,0],[2,20,1,0],[3,9,1,0],[3,21,1,0],[4,10,1,0],[4,22,1,0],[5,11,1,0],[5,23,1,0],[6,7,1,0],[6,8,1,0],[6,12,1,0],[7,9,1,0],[7,13,1,0],[8,11,1,0],[8,14,1,0],[9,10,1,0],[9,15,1,0],[10,16,1,0],[11,17,1,0],[11,18,1,0]]},{"name":"β-D-Fruktoza","formula":"C6H12O6","cid":439709,"kind":"pubchem-computed","atoms":[["O",0.0969,-0.985,-0.3283,5.0298,0.1816],["O",-1.2848,2.2653,0.3963,2.4608,0.4907],["O",-1.2261,-0.2491,1.4663,3.633,1.5784],["O",1.657,2.2105,-0.5584,3.133,-1.5784],["O",-2.5981,-1.8995,-0.3035,5.8031,1.4739],["O",2.6501,-2.1076,-0.0018,6.3031,-1.4739],["C",-0.5623,1.2641,-0.2921,3.4118,0.1816],["C",-1.0114,-0.1511,0.0574,4.2208,0.7694],["C",0.8972,1.219,0.1073,3.7208,-0.7694],["C",1.2908,-0.1764,-0.3638,4.7208,-0.7694],["C",-2.2691,-0.5747,-0.6849,4.8086,1.5784],["C",2.3597,-0.8156,0.5056,5.3086,-1.5784],["H",-0.6553,1.4558,-1.3688,2.9734,-0.2568],["H",1.0326,1.3617,1.1848,3.1085,-0.6724],["H",1.6312,-0.1721,-1.4067,5.3332,-0.6724],["H",-2.1268,-0.5598,-1.7701,4.9795,2.1744],["H",-3.1181,0.0639,-0.4237,4.2514,1.8502],["H",2.0191,-0.9341,1.5395,4.7514,-1.8502],["H",3.2806,-0.2254,0.5018,5.4795,-2.1744],["H",-0.8553,3.1168,0.2064,2,0.0758],["H",-0.7956,0.4955,1.9159,3.8852,2.1448],["H",1.5268,2.1065,-1.5162,3.3852,-2.1448],["H",-1.8389,-2.4656,-0.5252,6.1676,1.9755],["H",1.822,-2.6173,0.0024,6.6676,-1.9755]],"bonds":[[0,7,1,0],[0,9,1,0],[1,6,1,0],[1,19,1,0],[2,7,1,0],[2,20,1,0],[3,8,1,0],[3,21,1,0],[4,10,1,0],[4,22,1,0],[5,11,1,0],[5,23,1,0],[6,7,1,0],[6,8,1,0],[6,12,1,0],[7,10,1,0],[8,9,1,0],[8,13,1,0],[9,11,1,0],[9,14,1,0],[10,15,1,0],[10,16,1,0],[11,17,1,0],[11,18,1,0]]},{"name":"Kofein","formula":"C8H10N4O2","cid":2519,"kind":"pubchem-computed","atoms":[["O",0.47,2.5688,0.0006,3.7321,2],["O",-3.1271,-0.4436,-0.0003,2,-1],["N",-0.9686,-1.3125,0,3.7321,-1],["N",2.2182,0.1412,-0.0003,5.5443,0.8047],["N",-1.3477,1.0797,-0.0001,2.866,0.5],["N",1.4119,-1.9372,0.0002,5.5443,-0.8047],["C",0.8579,0.2592,-0.0008,4.5981,0.5],["C",0.3897,-1.0264,-0.0004,4.5981,-0.5],["C",0.0307,1.422,-0.0006,3.7321,1],["C",-1.9061,-0.2495,-0.0004,2.866,-0.5],["C",2.5032,-1.1998,0.0003,6.1279,0],["C",-1.4276,-2.696,0.0008,3.7321,-2],["C",3.1926,1.2061,0.0003,5.855,1.7553],["C",-2.2969,2.1881,0.0007,2,1],["H",3.5163,-1.5787,0.0008,6.7479,0],["H",-1.0451,-3.1973,-0.8937,3.1121,-2],["H",-2.5186,-2.7596,0.0011,3.7321,-2.62],["H",-1.0447,-3.1963,0.8957,4.3521,-2],["H",4.1992,0.7801,0.0002,6.4443,1.5626],["H",3.0468,1.8092,-0.8992,6.0476,2.3446],["H",3.0466,1.8083,0.9004,5.2656,1.9479],["H",-1.8087,3.1651,-0.0003,2.31,1.5369],["H",-2.9322,2.1027,0.8881,1.4631,1.31],["H",-2.9346,2.1021,-0.8849,1.69,0.4631]],"bonds":[[0,8,2,0],[1,9,2,0],[2,7,1,0],[2,9,1,0],[2,11,1,0],[3,6,1,0],[3,10,1,0],[3,12,1,0],[4,8,1,0],[4,9,1,0],[4,13,1,0],[5,7,1,0],[5,10,2,0],[6,7,2,0],[6,8,1,0],[10,14,1,0],[11,15,1,0],[11,16,1,0],[11,17,1,0],[12,18,1,0],[12,19,1,0],[12,20,1,0],[13,21,1,0],[13,22,1,0],[13,23,1,0]]},{"name":"Vanilin","formula":"C8H8O3","cid":1183,"kind":"pubchem-computed","atoms":[["O",2.2627,-0.987,0,0.619,4.5721],["O",2.3372,1.7917,0.0004,0.6189,2.572],["O",-3.6702,-0.303,0.0004,4.9491,4.072],["C",1.1085,-0.2634,-0.0001,1.485,4.0721],["C",-1.3066,-0.1985,-0.0002,3.217,4.072],["C",-0.1177,-0.9281,-0.0001,2.351,4.572],["C",1.146,1.1309,-0.0002,1.485,3.0721],["C",-1.269,1.1959,-0.0002,3.217,3.0721],["C",-0.0428,1.8606,-0.0001,2.351,2.5721],["C",-2.5853,-0.8912,-0.0001,4.083,4.572],["C",2.1371,-2.4077,0.0001,0.6189,5.572],["H",-0.2062,-2.0095,0,2.351,5.1921],["H",-2.1826,1.7848,-0.0002,3.754,2.7621],["H",-0.0279,2.9473,0,2.351,1.952],["H",-2.553,-1.994,-0.0004,4.0831,5.1921],["H",1.6477,-2.7702,-0.9105,1.2389,5.5721],["H",1.6479,-2.7701,0.9106,0.619,6.1921],["H",3.1516,-2.8203,0,-0.001,5.572],["H",2.1681,2.7496,0.0005,0.6189,1.9521]],"bonds":[[0,3,1,0],[0,10,1,0],[1,6,1,0],[1,18,1,0],[2,9,2,0],[3,5,1,1],[3,6,2,1],[4,5,2,1],[4,7,1,1],[4,9,1,0],[5,11,1,0],[6,8,1,1],[7,8,2,1],[7,12,1,0],[8,13,1,0],[9,14,1,0],[10,15,1,0],[10,16,1,0],[10,17,1,0]]}];
  function el(t,p,s,c){var x=d.createElement(t);if(s)x.textContent=s;if(c)x.className=c;p.appendChild(x);return x;}
  function btn(p,s,f){var x=el('button',p,s);x.type='button';x.addEventListener('click',f);return x;}
  function fmt(n,k){return n.toFixed(k).replace('.',',');}
  function formula(s){return s.replace(/\d/g,function(n){return '₀₁₂₃₄₅₆₇₈₉'[Number(n)];});}
  var model=data[0], pitch=-.25,yaw=.58,zoom=1,mode=false,hydrogen=true,labels=true,drag=null, screen=[];
  var h=el('header',root,'','chem-head'), mark=el('div',h);
  el('p',mark,'HALLAYM EDU / KIMYO','chem-lab-label');el('h1',mark,'Molekulalar galereyasi · ValenceLab');
  var a=el('div',h,'','chem-actions');
  var b2=btn(a,'2D',function(){view(false);}),b3=btn(a,'3D',function(){view(true);});
  btn(a,'↺ Ko‘rinishni tiklash',function(){pitch=-.25;yaw=.58;zoom=1;draw();});
  var layout=el('div',root,'','chem-grid'), stage=el('section',layout,'','chem-stage');
  var c=el('canvas',stage);c.tabIndex=0;c.setAttribute('role','img');c.setAttribute('aria-label','Molekula tuzilishi va atomlar orasidagi bog‘lar');
  var helper=el('small',stage);
  var panel=el('section',layout,'','chem-panel');
  el('h2',panel,'Molekula va o‘lchov');
  var select=el('select',el('label',panel,'Molekulani tanlang'));
  data.forEach(function(x,i){var o=el('option',select,x.name+' · '+formula(x.formula));o.value=String(i);});
  select.addEventListener('change',function(){model=data[Number(select.value)];selected=[];setAtoms();draw();});
  var formulaBox=el('p',panel,'','chem-result'), source=el('p',panel,'','chem-info');
  el('p',panel,'Ko‘k — azot, qizil — kislorod, kulrang — uglerod, oq — vodorod.','chem-note');
  var actions=el('div',panel,'','chem-actions');
  var btH=btn(actions,'Vodorod',function(){hydrogen=!hydrogen;btH.setAttribute('aria-pressed',String(hydrogen));selected=[];setAtoms();draw();});
  var btL=btn(actions,'Belgilar',function(){labels=!labels;btL.setAttribute('aria-pressed',String(labels));draw();});
  btH.setAttribute('aria-pressed','true');btL.setAttribute('aria-pressed','true');
  var measurement=el('details',panel,'','chem-data');measurement.open=true;
  el('summary',measurement,'Atomlar orasidagi masofa');
  var s1=el('select',el('label',measurement,'Birinchi atom')),s2=el('select',el('label',measurement,'Ikkinchi atom'));
  var result=el('p',measurement,'','chem-result');result.setAttribute('aria-live','polite');
  var selected=[];
  function setAtoms(){
    [s1,s2].forEach(function(s){s.replaceChildren();var a=el('option',s,'Tanlanmagan');a.value='';
      model.atoms.forEach(function(x,i){if(hydrogen||x[0]!=='H'){var o=el('option',s,x[0]+' · '+(i+1));o.value=String(i);}});
    });
  }
  function chooseMenus(){
    selected=[s1.value,s2.value].map(function(x){return x===''?-1:Number(x);});draw();
  }
  s1.addEventListener('change',chooseMenus);s2.addEventListener('change',chooseMenus);
  var tips=el('details',root,'','chem-data');el('summary',tips,'Tajriba uchun savollar');
  el('p',tips,'Suvni ochib O–H masofalarini o‘lchang. Karbonat angidridning 2D shaklini suvnikiga solishtiring. Glyukozada vodorodlarni yashirib, 3D modelni aylantiring.');
  el('p',tips,'Chizmadagi masofa atom markazlari orasida. 3D koordinatalar tajribaviy manba yoki hisoblangan konformerga asoslangan. Model masshtabda bo‘yalgan radius va elektron shaklini ifodalamaydi.');
  var ctx=c.getContext('2d'),W=1,H=1;
  function view(on){
    mode=on;b2.setAttribute('aria-pressed',String(!on));b3.setAttribute('aria-pressed',String(on));
    c.dataset.turn=String(on);
    helper.textContent=on?'Fazoviy model: tortib yoki strelkalar bilan aylantiring. +/− bilan o‘lchamni o‘zgartiring.':'Tekis bog‘lanish chizmasi. Atomlarni bosing yoki ro‘yxatdan tanlang.';
    draw();
  }
  function metrics(){
    formulaBox.textContent=model.name+' · '+formula(model.formula)+' · '+model.atoms.length+' atom';
    source.textContent=(model.kind==='cited-experimental'?'Tajriba koordinatalari':'Hisoblangan shakl')+(model.cid?' · PubChem CID '+model.cid:'');
    var i=selected[0],j=selected[1];
    if(i>=0&&j>=0){
      if(i===j){result.textContent='Ikki xil atom tanlang.';return;}
      var x=model.atoms[i],y=model.atoms[j],m=Math.hypot(x[1]-y[1],x[2]-y[2],x[3]-y[3]);
      result.textContent=x[0]+(i+1)+' – '+y[0]+(j+1)+': '+fmt(m,3)+' Å';
    }else result.textContent='O‘lchash uchun ikkita atom tanlang.';
  }
  var shades={C:'#647b9a',O:'#e65b67',N:'#5e97fb',H:'#dbe8f5'};
  function draw(){
    if(!ctx)return;
    var b=c.getBoundingClientRect(),dpi=Math.min(g.devicePixelRatio||1,2);W=Math.max(210,b.width);H=Math.max(180,b.height);
    var pw=Math.round(W*dpi),ph=Math.round(H*dpi);if(c.width!==pw||c.height!==ph){c.width=pw;c.height=ph;}
    ctx.setTransform(dpi,0,0,dpi,0,0);ctx.fillStyle='#0b1323';ctx.fillRect(0,0,W,H);
    for(var ix=12;ix<W;ix+=19)for(var iy=12;iy<H;iy+=19){ctx.fillStyle='#233750';ctx.fillRect(ix,iy,1,1);}
    var xyz=model.atoms.map(function(a){
      if(!mode)return [a[4],-a[5],0];
      var x=a[1]*Math.cos(yaw)+a[3]*Math.sin(yaw),z=a[3]*Math.cos(yaw)-a[1]*Math.sin(yaw);
      return [x,a[2]*Math.cos(pitch)-z*Math.sin(pitch),a[2]*Math.sin(pitch)+z*Math.cos(pitch)];
    });
    var xs=xyz.map(function(q){return q[0];}),ys=xyz.map(function(q){return q[1];});
    var l=Math.min.apply(null,xs),r=Math.max.apply(null,xs),top=Math.min.apply(null,ys),bot=Math.max.apply(null,ys);
    var midx=(l+r)/2,midy=(top+bot)/2,k=.8*Math.min(W/Math.max(2,r-l),H/Math.max(2,bot-top))*zoom;
    screen=xyz.map(function(q){return [W/2+(q[0]-midx)*k,H/2+(q[1]-midy)*k,q[2]];});
    function visible(i){return hydrogen||model.atoms[i][0]!=='H';}
    function line(x,y,color,width){
      ctx.beginPath();ctx.moveTo(x[0],x[1]);ctx.lineTo(y[0],y[1]);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
    }
    model.bonds.forEach(function(b){
      var i=b[0],j=b[1];if(!visible(i)||!visible(j))return;
      var x=screen[i],y=screen[j],dx=y[0]-x[0],dy=y[1]-x[1],n=Math.hypot(dx,dy)||1;
      for(var s=0;s<b[2];s++){
        var off=6*(s-(b[2]-1)/2);
        if(b[3] && s===1)ctx.setLineDash([4,3]);
        line([x[0]-dy/n*off,x[1]+dx/n*off],[y[0]-dy/n*off,y[1]+dx/n*off],'#9bb0c6',3);
        if(b[3]&&s===1)ctx.setLineDash([]);
      }
    });
    if (selected.length===2 && selected[0]>=0&&selected[1]>=0){ctx.setLineDash([5,4]);line(screen[selected[0]],screen[selected[1]],'#ffb966',2);ctx.setLineDash([]);}
    screen.map(function(p,i){return {p:p,i:i};}).sort(function(a,b){return a.p[2]-b.p[2];}).forEach(function(q){
      if(!visible(q.i))return;var p=q.p,s=model.atoms[q.i][0],radius=s==='H'?8:13;
      ctx.beginPath();ctx.arc(p[0],p[1],radius,0,Math.PI*2);
      var color=shades[s],gradient=ctx.createRadialGradient(p[0]-radius*.3,p[1]-radius*.36,0,p[0],p[1],radius);
      gradient.addColorStop(0,'#f8fcff');gradient.addColorStop(.39,color);gradient.addColorStop(1,'#30425c');
      ctx.fillStyle=mode?gradient:color;ctx.fill();
      if(selected.indexOf(q.i)!==-1){ctx.strokeStyle='#ffb966';ctx.lineWidth=2.8;ctx.stroke();}
      if(labels){ctx.font='bold 11px system-ui';ctx.fillStyle=s==='H'?'#17202f':'#fff';ctx.textAlign='center';ctx.fillText(s,p[0],p[1]+4);}
    });
    metrics();
  }
  function point(clientX,clientY){
    var box=c.getBoundingClientRect(),x=clientX-box.left,y=clientY-box.top,m=22,i0=-1;
    screen.forEach(function(p,i){if(!hydrogen&&model.atoms[i][0]==='H')return;var dist=Math.hypot(p[0]-x,p[1]-y);if(dist<m){m=dist;i0=i;}});
    if(i0<0)return;
    if(selected[0]>=0&&!(selected[1]>=0)&&selected[0]!==i0)selected=[selected[0],i0];else selected=[i0];
    s1.value=selected[0]>=0?String(selected[0]):'';s2.value=selected[1]>=0?String(selected[1]):'';draw();
  }
  c.addEventListener('pointerdown',function(e){drag={id:e.pointerId,x:e.clientX,y:e.clientY,total:0};if(mode)c.setPointerCapture(e.pointerId);});
  c.addEventListener('pointermove',function(e){if(!drag||drag.id!==e.pointerId)return;var dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.x=e.clientX;drag.y=e.clientY;drag.total+=Math.hypot(dx,dy);if(mode){yaw+=.014*dx;pitch=Math.max(-1.45,Math.min(1.45,pitch+.014*dy));draw();}});
  c.addEventListener('pointerup',function(e){if(drag&&drag.total<8)point(e.clientX,e.clientY);drag=null;});
  c.addEventListener('pointercancel',function(){drag=null;});
  c.addEventListener('keydown',function(e){
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-','='].includes(e.key))return;
    if(!mode && e.key.indexOf('Arrow')===0)return;
    e.preventDefault();if(e.key==='ArrowLeft')yaw-=.12;if(e.key==='ArrowRight')yaw+=.12;
    if(e.key==='ArrowUp')pitch=Math.max(-1.45,pitch-.12);if(e.key==='ArrowDown')pitch=Math.min(1.45,pitch+.12);
    if(e.key==='+'||e.key==='=')zoom=Math.min(1.3,zoom+.1);if(e.key==='-')zoom=Math.max(.5,zoom-.1);draw();
  });
  if(g.ResizeObserver)new g.ResizeObserver(draw).observe(c);else g.addEventListener('resize',draw);
  setAtoms();view(false);
}(typeof window==='undefined'?globalThis:window));
