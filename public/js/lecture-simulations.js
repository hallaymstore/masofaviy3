(function (root) {
  'use strict';
  var PI = Math.PI;
  var TWO_PI = 2 * PI;
  var screenHalfMM = 12;
  var slitWidthM = 0.000055;

  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
  function number(value, digits) { return Number(value).toFixed(digits).replace('.', ','); }
  function sinc(x) { return Math.abs(x) < 0.000001 ? 1 : Math.sin(x) / x; }
  function optics(nm, separationMM, distanceM) {
    var waveM = nm / 1e9;
    var separationM = separationMM / 1000;
    return {
      spacingMM: 1000 * waveM * distanceM / separationM,
      intensity: function (yMM) {
        var a = Math.atan(yMM / 1000 / distanceM);
        var direction = Math.sin(a);
        var envelope = sinc(PI * slitWidthM * direction / waveM);
        var interference = Math.cos(PI * separationM * direction / waveM);
        return envelope * envelope * interference * interference;
      }
    };
  }
  function market(demand, cost, tax, trialPrice) {
    // Stylized inverse curves P_d = demand − Q and P_s = cost + tax + 0.6Q.
    var q = Math.max(0, (demand - cost - tax) / 1.6);
    var p = q > 0 ? demand - q : null;
    var demandAtPrice = Math.max(0, demand - trialPrice);
    var supplyAtPrice = Math.max(0, (trialPrice - cost - tax) / 0.6);
    return { q: q, price: p, sellerPrice: p === null ? null : p - tax,
      demandAtPrice: demandAtPrice, supplyAtPrice: supplyAtPrice, shortage: demandAtPrice - supplyAtPrice };
  }
  function node(parent, tag, cls, text) {
    var e = parent.ownerDocument.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.appendChild(parent.ownerDocument.createTextNode(text));
    parent.appendChild(e);
    return e;
  }
  function setText(e, text) {
    while (e.firstChild) e.removeChild(e.firstChild);
    e.appendChild(e.ownerDocument.createTextNode(text));
  }
  function bind(target, event, fn) {
    if (target.addEventListener) target.addEventListener(event, fn, false);
    else if (target.attachEvent) target.attachEvent('on' + event, fn);
  }
  function input(parent, label, min, max, step, initial, unit, onChange) {
    var l = node(parent, 'label', 'lsim-control');
    var value = initial;
    node(l, 'span', 'lsim-control-name', label);
    var output = node(l, 'span', 'lsim-control-value', number(initial, step < 1 ? 1 : 0) + unit);
    var control = node(l, 'input', 'lsim-range');
    control.setAttribute('type','range');
    control.setAttribute('min', String(min));
    control.setAttribute('max', String(max));
    control.setAttribute('step', String(step));
    control.setAttribute('aria-label', label);
    control.value = String(initial);
    function change() {
      var next = Number(String(control.value).replace(',', '.'));
      if (!isFinite(next) || control.value === '') next = value;
      value = clamp(Math.round(next / step) * step, min, max);
      setText(output, number(value, step < 1 ? 1 : 0) + unit);
      onChange();
    }
    bind(control, 'input', change);
    bind(control, 'change', function () { change(); control.value = String(value); });
    return function () { return value; };
  }
  function context(parent) {
    var container = node(parent, 'div', 'lsim-plot-frame');
    var canvas = node(container, 'canvas', 'lsim-plot');
    canvas.setAttribute('width','800');
    canvas.setAttribute('height','450');
    canvas.setAttribute('aria-hidden','true');
    var ctx = null;
    try { ctx = canvas.getContext && canvas.getContext('2d'); } catch (_) {}
    if (!ctx) {
      canvas.style.display = 'none';
      node(parent, 'p', 'lsim-note', 'Bu qurilmada grafik ishlamaydi. Sozlamalar va hisoblangan natijalar pastda ishlaydi.');
    }
    return ctx;
  }
  function metric(parent, name) {
    var block = node(parent,'div','lsim-metric');
    node(block,'dt','',name);
    return node(block,'dd','', '—');
  }
  function motionReduced(win) {
    return !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function animate(win, f) {
    return win.requestAnimationFrame ? win.requestAnimationFrame(f) : win.setTimeout(function () { f(Date.now()); }, 60);
  }
  function stopFrame(win, id) {
    if (win.cancelAnimationFrame && win.requestAnimationFrame) win.cancelAnimationFrame(id);
    else win.clearTimeout(id);
  }
  function line(c, x1, y1, x2, y2, color, width) {
    c.strokeStyle = color; c.lineWidth = width || 1;
    c.beginPath(); c.moveTo(x1,y1); c.lineTo(x2,y2); c.stroke();
  }
  function txt(c, text, x, y, color, size, align) {
    c.fillStyle = color; c.font = (size || 15) + 'px sans-serif'; c.textAlign = align || 'left'; c.fillText(text,x,y);
  }
  function rounding(c,x,y,w,h,color) {
    c.fillStyle = color;
    c.fillRect(x,y,w,h);
  }
  function base(c) {
    var grad = c.createLinearGradient(0,0,0,450);
    grad.addColorStop(0,'#102944'); grad.addColorStop(1,'#071626');
    rounding(c,0,0,800,450,grad);
  }
  function rgb(nm, alpha) {
    var r=0,g=0,b=0;
    if (nm < 440) { r=(440-nm)/40; b=1; }
    else if (nm < 490) { g=(nm-440)/50; b=1; }
    else if (nm < 510) { g=1; b=(510-nm)/20; }
    else if (nm < 580) { r=(nm-510)/70; g=1; }
    else if (nm < 645) { r=1; g=(645-nm)/65; }
    else { r=1; }
    return 'rgba(' + Math.round(130+r*125) + ',' + Math.round(100+g*155) + ',' + Math.round(105+b*150) + ',' + alpha.toFixed(3) + ')';
  }
  function circuit(c, nm, separationMM, distanceM, model, probe, t) {
    var cx=225, cy=153, screenX=744, screenY=153;
    var sep=26+(separationMM-0.2)/0.5*88;
    var y0=cy-sep/2, y1=cy+sep/2;
    base(c);
    txt(c,'OPTIK STEND  /  SXEMATIK KO‘RINISH',28,28,'#8da8bd',13);
    txt(c,'Koherent nur',28,70,'#a6bbcf',14);
    txt(c,'Ikki tirqish',190,70,'#a6bbcf',14);
    txt(c,'Detektor',765,70,'#a6bbcf',14,'right');
    for(var k=0;k<9;k++) {
      var waveX = 40 + ((k*20 + t*34) % 175);
      line(c,waveX,cy-42,waveX,cy+42,rgb(nm,0.43),2);
    }
    rounding(c,cx-3,74,6,156,'#546c83');
    rounding(c,cx-5,y0-3,10,6,'#12334d');
    rounding(c,cx-5,y1-3,10,6,'#12334d');
    c.save();
    c.beginPath(); c.rect(cx+3,74,screenX-cx-3,156); c.clip();
    var ysrc=[y0,y1];
    ysrc.forEach(function (y) {
      var speed = 2.2;
      for(var j=0;j<21;j++) {
        var p = ((j*26 + t*speed*16) % 525);
        c.strokeStyle=rgb(nm,Math.max(0.06,0.3-p/2270));
        c.lineWidth=1.2;
        c.beginPath(); c.arc(cx,y,p,-0.55,0.55); c.stroke();
      }
    });
    c.restore();
    for(var y=-75;y<=75;y+=2) {
      var v = model.intensity(y/75*screenHalfMM);
      rounding(c,screenX-14,screenY+y,28,2,rgb(nm,0.1+0.9*Math.pow(v,0.72)));
    }
    var marker = probe / screenHalfMM * 75;
    line(c,cx+4,y0,screenX-14,screenY+marker,'rgba(203,227,246,0.40)',1);
    line(c,cx+4,y1,screenX-14,screenY+marker,'rgba(203,227,246,0.40)',1);
    c.fillStyle='#fff'; c.beginPath(); c.arc(screenX,screenY+marker,3,0,TWO_PI); c.fill();
    txt(c,'L = '+number(distanceM,1)+' m',445,223,'#b7cfe1',13,'center');
    var ox=54, oy=391, w=706,h=122;
    [0,0.25,0.5,0.75,1].forEach(function (i) { line(c,ox,oy-i*h,ox+w,oy-i*h,'#233e56'); });
    [-12,-8,-4,0,4,8,12].forEach(function (i) {
      var px=ox+((i+screenHalfMM)/(2*screenHalfMM))*w;
      line(c,px,oy-h,px,oy,'#233e56');
      txt(c,String(i),px,oy+19,'#b7cfe1',13,'center');
    });
    c.beginPath();c.strokeStyle=rgb(nm,0.98);c.lineWidth=2.5;
    for(var i=0;i<=w;i+=2) {
      var coord=(i/w*2-1)*screenHalfMM;
      var intensity=model.intensity(coord);
      if(i===0)c.moveTo(ox+i,oy-intensity*h);else c.lineTo(ox+i,oy-intensity*h);
    }
    c.stroke();
    var mX=ox+(probe+screenHalfMM)/(2*screenHalfMM)*w;
    line(c,mX,oy-h,mX,oy,'#f5f8ff',1);
    txt(c,'I / I₀',17,268,'#b7cfe1',14);
    txt(c,'Ekrandagi y koordinata (mm)',ox+w,oy+39,'#b7cfe1',14,'right');
  }
  // World coordinates: x is normalized propagation distance, y is screen offset,
  // and z is normalized intensity. The physical units use separate scales.
  function depthView(parent) {
    var container = node(parent, 'div', 'lsim-plot-frame');
    var canvas = node(container, 'canvas', 'lsim-plot lsim-depth');
    canvas.setAttribute('width','800');
    canvas.setAttribute('height','400');
    canvas.setAttribute('aria-hidden','true');
    var gl = null;
    try { gl = canvas.getContext('webgl', {alpha:false, antialias:true}) || canvas.getContext('experimental-webgl'); } catch (_) {}
    if (!gl) { canvas.style.display='none'; return null; }
    var vCode='attribute vec3 pos; attribute float strength; uniform float az; uniform float el; varying float bright; void main(){vec3 q=pos; float xx=q.x*cos(az)-q.y*sin(az); float yy=q.x*sin(az)+q.y*cos(az); float sx=xx; float sy=q.z*cos(el)-yy*sin(el); float sz=q.z*sin(el)+yy*cos(el); float dz=4.6-sz; gl_Position=vec4(sx*1.9,sy*2.7,0.5*dz-0.47,dz); bright=strength;}';
    var fCode='precision mediump float; varying float bright; void main(){gl_FragColor=vec4(mix(vec3(0.11,0.32,0.43),vec3(0.50,0.95,0.88),bright),1.0);}';
    function shader(kind, code) {
      var s = gl.createShader(kind);
      if (!s) return null;
      gl.shaderSource(s,code); gl.compileShader(s);
      if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) {gl.deleteShader(s); return null;}
      return s;
    }
    var v=shader(gl.VERTEX_SHADER,vCode), f=shader(gl.FRAGMENT_SHADER,fCode), program=gl.createProgram();
    if(!v||!f||!program){canvas.style.display='none';return null;}
    gl.attachShader(program,v);gl.attachShader(program,f);gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS)){canvas.style.display='none';return null;}
    gl.deleteShader(v);gl.deleteShader(f);gl.useProgram(program);
    var pos=gl.getAttribLocation(program,'pos'), strength=gl.getAttribLocation(program,'strength');
    var az=gl.getUniformLocation(program,'az'), el=gl.getUniformLocation(program,'el');
    var buffer=gl.createBuffer();
    if(!buffer||pos<0||strength<0){canvas.style.display='none';return null;}
    gl.enable(gl.DEPTH_TEST);gl.clearColor(0.026,0.074,0.12,1);
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.enableVertexAttribArray(pos);gl.enableVertexAttribArray(strength);
    gl.vertexAttribPointer(pos,3,gl.FLOAT,false,16,0);gl.vertexAttribPointer(strength,1,gl.FLOAT,false,16,12);
    var key='', count=0, dead=false;
    canvas.addEventListener('webglcontextlost',function (event) {
      event.preventDefault();
      dead=true;canvas.style.display='none';
      node(parent,'p','lsim-note','3D kontekst uzildi. 2D grafik va hisob-kitob ishlashda davom etadi.');
    },false);
    return function(draw) {
      var angle=draw.angle,elevation=draw.elevation,nm=draw.nm,slit=draw.slit,distance=draw.distance;
      if(dead)return;
      var nextKey=nm+':'+slit+':'+distance;
      if(nextKey!==key) {
        var verts=[], grid=[],ix,iy;
        var columns=22, rows=80;
        function pt(gx,gy) {
          // Start at D/3 to avoid the visualization's near-slit singularity.
          var fraction=1/3+gx/columns*2/3;
          var offset=(gy/rows*2-1)*screenHalfMM;
          var brightness=optics(nm,slit,distance*fraction).intensity(offset);
          return [gx/columns*2.5-1.25,gy/rows*3-1.5,0.65*brightness-0.37,brightness];
        }
        for(ix=0;ix<=columns;ix++){grid[ix]=[];for(iy=0;iy<=rows;iy++)grid[ix][iy]=pt(ix,iy);}
        for(ix=0;ix<=columns;ix++)for(iy=0;iy<=rows;iy++){
          var a=grid[ix][iy];
          if(iy<rows)verts.push.apply(verts,a.concat(grid[ix][iy+1]));
          if(ix<columns&&iy%2===0)verts.push.apply(verts,a.concat(grid[ix+1][iy]));
        }
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(verts),gl.STATIC_DRAW);
        key=nextKey;count=verts.length/4;
      }
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(az,angle*PI/180);gl.uniform1f(el,elevation*PI/180);
      gl.drawArrays(gl.LINES,0,count);
    };
  }
  function interfere(host, win) {
    node(host,'h3','','Yung tajribasi: yorug‘lik interferensiyasi');
    node(host,'p','lsim-intro','To‘lqin uzunligi, tirqishlar oralig‘i va ekrangacha masofani o‘zgartiring. Detektor nuqtasidagi yorqinlikni toping.');
    var c=context(host);
    var controls=node(host,'div','lsim-controls');
    var toolbar=node(host,'div','lsim-actions');
    var result=node(host,'dl','lsim-metrics');
    var spacing=metric(result,'Yorug‘ chiziqlar oralig‘i (yaqinlashuv)');
    var intensity=metric(result,'Detektor nuqtasidagi nisbiy yorqinlik');
    var lambda=input(controls,'To‘lqin uzunligi',400,700,5,545,' nm',update);
    var slit=input(controls,'Tirqishlar oralig‘i',0.2,0.7,0.1,0.4,' mm',update);
    var dist=input(controls,'Ekrangacha masofa',0.5,2,0.1,1,' m',update);
    var detector=input(controls,'Detektor koordinatasi',-12,12,0.1,0,' mm',update);
    var current, running=false, frame=0, t=0,last=-1;
    var depth,depthControls,angle,elevation;
    var depthButton=node(toolbar,'button','lsim-btn','3D intensivlik sirtini ochish');depthButton.type='button';
    var toggle=node(toolbar,'button','lsim-btn','To‘lqin animatsiyasini boshlash');toggle.type='button';
    if(!c) toggle.style.display='none';
    node(host,'p','lsim-note','Model: λD/d — markazga yaqin zonadagi chiziqlar oralig‘i. Sekin animatsiya to‘lqin frontini ko‘rsatadi; ekran grafigi vaqt bo‘yicha o‘rtacha intensivlik.');
    function update() {
      current=optics(lambda(),slit(),dist());
      setText(spacing,number(current.spacingMM,2)+' mm');
      setText(intensity,number(100*current.intensity(detector()),1)+' %');
      if(c) circuit(c,lambda(),slit(),dist(),current,detector(),t);
      if(depth) depth({angle:angle(),elevation:elevation(),nm:lambda(),slit:slit(),distance:dist()});
    }
    bind(depthButton,'click',function () {
      var panel=node(host,'section','lsim-depth-panel');
      node(panel,'h4','','3D: tarqalish masofasi va intensivlik');
      depth=depthView(panel);
      depthButton.disabled=true;
      if(!depth){node(panel,'p','lsim-note','Bu qurilmada WebGL ishlamaydi. Interaktiv 2D chizma va hisob-kitob o‘zgarishsiz ishlaydi.');return;}
      node(panel,'p','lsim-note','Balandlik — nisbiy intensivlik. Uzun o‘q — tarqalish masofasi; eniga — ekrandagi siljish. Fizik masshtablar alohida.');
      depthControls=node(panel,'div','lsim-controls');
      angle=input(depthControls,'Yon burilish',-70,70,1,30,'°',update);
      elevation=input(depthControls,'Balandlik burchagi',10,80,1,45,'°',update);
      update();
    });
    function loop(now) {
      if(!running) return;
      if(last<0) last=now;
      t+=Math.min(0.07,(now-last)/1000);
      last=now;
      if(c) circuit(c,lambda(),slit(),dist(),current,detector(),t);
      frame=animate(win,loop);
    }
    function halt() {
      running=false;
      if(frame) stopFrame(win,frame);
      frame=0;last=-1;
      setText(toggle,'To‘lqin animatsiyasini boshlash');
      toggle.setAttribute('aria-pressed','false');
    }
    halt();
    bind(toggle,'click',function () {
      if(running) { halt(); return; }
      running=true;last=-1;
      setText(toggle,'To‘lqin animatsiyasini to‘xtatish');
      toggle.setAttribute('aria-pressed','true');
      frame=animate(win,loop);
    });
    bind(win,'pagehide',halt);
    bind(host.ownerDocument,'visibilitychange',function () { if (host.ownerDocument.hidden) halt(); });
    update();
  }
  function marketDiagram(c,a,cost,tax,trial,m) {
    var x=80,y=360,w=653,h=275,qMax=160,pMax=150;
    var xp=function(v){return x+clamp(v,0,qMax)/qMax*w;};
    var yp=function(v){return y-clamp(v,0,pMax)/pMax*h;};
    base(c);
    txt(c,'BOZOR GRAFIGI',28,32,'#8da8bd',13);
    for(var q=0;q<=qMax;q+=20){line(c,xp(q),y-h,xp(q),y,'#254058');txt(c,String(q),xp(q),y+23,'#adc2d6',15,'center');}
    for(var p=0;p<=pMax;p+=25){line(c,x,yp(p),x+w,yp(p),'#254058');txt(c,String(p),x-12,yp(p)+5,'#adc2d6',15,'right');}
    line(c,x,y,x+w,y,'#a9c5db',2);line(c,x,y,x,y-h,'#a9c5db',2);
    txt(c,'Narx',x,y-h-16,'#e2eef9',16);
    txt(c,'Miqdor (birlik)',x+w,y+47,'#e2eef9',16,'right');
    if(tax>0) line(c,x,yp(cost),xp(qMax),yp(cost+0.6*qMax),'#617c92',1.5);
    var supplyStart=cost+tax;
    var supplyEnd=Math.min(qMax,(pMax-supplyStart)/0.6);
    line(c,x,yp(a),xp(a),y,'#55caf5',3);
    line(c,x,yp(supplyStart),xp(supplyEnd),yp(supplyStart+0.6*supplyEnd),'#75efae',3);
    txt(c,'Talab',24,426,'#55caf5',16);txt(c,'Taklif',112,426,'#75efae',16);
    if(tax>0)txt(c,'Soliqsiz taklif',191,426,'#aac0d2',16);
    if(m.price!==null) {
      line(c,x,yp(m.price),xp(m.q),yp(m.price),'#7292a9',1);
      line(c,xp(m.q),yp(m.price),xp(m.q),y,'#7292a9',1);
      c.fillStyle='#fff8e8';c.beginPath();c.arc(xp(m.q),yp(m.price),6,0,TWO_PI);c.fill();
      txt(c,'E',xp(m.q)+13,yp(m.price)-9,'#fff8e8',17);
    }
    var v1=xp(m.demandAtPrice),v2=xp(m.supplyAtPrice),pY=yp(trial);
    line(c,x,pY,x+w,pY,'#36536b',1);
    line(c,v1,pY,v2,pY,'#ffcf78',3);
    rounding(c,v1-3,pY-3,6,6,'#55caf5');
    rounding(c,v2-3,pY-3,6,6,'#75efae');
    txt(c,'Sinov narxi',x+w-7,pY-8,'#ffcf78',14,'right');
  }
  function equilibrium(host, win) {
    node(host,'h3','','Bozor muvozanati: talab, taklif va soliq');
    node(host,'p','lsim-intro','Xaridor tayyor narxini, ishlab chiqarish xarajatini va soliqni o‘zgartiring. Tanlangan narxda taqchillik yoki ortiqcha taklifni kuzating.');
    var c=context(host);
    var controls=node(host,'div','lsim-controls');
    var result=node(host,'dl','lsim-metrics');
    var p=metric(result,'Muvozanat narxi (xaridor)');
    var q=metric(result,'Muvozanat miqdori');
    var s=metric(result,'Sotuvchiga qoladigan narx');
    var at=metric(result,'Sinov narxidagi talab / taklif');
    var gap=metric(result,'Sinov natijasi');
    var demand=input(controls,'Talabning boshlang‘ich narxi',40,120,1,86,' sh.b.',update);
    var cost=input(controls,'Taklifning boshlang‘ich xarajati',5,60,1,19,' sh.b.',update);
    var tax=input(controls,'Bir birlikka soliq',0,25,1,0,' sh.b.',update);
    var trial=input(controls,'Sinov narxi',5,100,1,45,' sh.b.',update);
    var frame=0,serial=0,displayed=null;
    node(host,'p','lsim-note','O‘quv modeli: xaridor narxi P = a − Q, soliqli taklif narxi P = c + t + 0,6Q. Ko‘rsatkichlar haqiqiy bozor narxlari emas.');
    function paint(vals){
      var m=market(vals[0],vals[1],vals[2],vals[3]);
      marketDiagram(c,vals[0],vals[1],vals[2],vals[3],m);
    }
    function update() {
      var vals=[demand(),cost(),tax(),trial()],m=market(vals[0],vals[1],vals[2],vals[3]);
      setText(p,m.price===null?'Savdo yo‘q':number(m.price,1)+' sh.b.');
      setText(q,number(m.q,1)+' birlik');
      setText(s,m.sellerPrice===null?'—':number(m.sellerPrice,1)+' sh.b.');
      setText(at,number(m.demandAtPrice,1)+' / '+number(m.supplyAtPrice,1)+' birlik');
      setText(gap,Math.abs(m.shortage)<0.01?'Talab va taklif teng':
        (m.shortage>0?'Taqchillik: ':'Ortiqcha taklif: ')+number(Math.abs(m.shortage),1)+' birlik');
      if(!c) return;
      if(frame) stopFrame(win,frame);
      serial++;
      if(!displayed||motionReduced(win)) {displayed=vals;paint(vals);return;}
      var from=displayed.slice(),id=serial,start=-1;
      function step(now) {
        if(id!==serial)return;
        if(start<0)start=now;
        var k=clamp((now-start)/280,0,1);
        var motion=1-Math.pow(1-k,3);
        displayed=from.map(function(v,i){return v+(vals[i]-v)*motion;});
        paint(displayed);
        if(k<1)frame=animate(win,step);else frame=0;
      }
      frame=animate(win,step);
    }
    bind(win,'pagehide',function(){serial++;if(frame)stopFrame(win,frame);});
    update();
  }
  function mount(container) {
    var win=container.ownerDocument.defaultView||root;
    if(container.getAttribute('data-lecture-simulation-ready')==='yes')return;
    var mode=container.getAttribute('data-lecture-simulation');
    if(mode!=='interference'&&mode!=='market-equilibrium')return;
    container.setAttribute('data-lecture-simulation-ready','yes');
    container.className+=(container.className?' ':'')+'lsim';
    if(mode==='interference')interfere(container,win);else equilibrium(container,win);
  }
  root.HallaymLectureSimulations={mount:mount,optics:optics,market:market};
  if(!root.document||!root.document.querySelectorAll)return;
  function boot(){var panels=root.document.querySelectorAll('[data-lecture-simulation]');for(var i=0;i<panels.length;i++)mount(panels[i]);}
  if(root.document.readyState==='loading')bind(root.document,'DOMContentLoaded',boot);else boot();
})(typeof window==='undefined'?{}:window);
