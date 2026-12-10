/*! Selected educational models adapted from 3ducation. See docs/edu-labs-NOTICE.md.
MIT License

Copyright (c) 2026 3ducation contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
(function () {
  'use strict';
  var seq = 0, R = Math.PI / 180;
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function fmt(x, p) { return String(Number(x.toFixed(p == null ? 2 : p))).replace('.', ','); }
  function polar(cx, cy, radius, theta) { return [cx + radius * Math.cos(theta), cy - radius * Math.sin(theta)]; }
  function pstr(p) { return p[0].toFixed(2) + ',' + p[1].toFixed(2); }
  function line(a, b, cls) { return '<line x1="' + a[0] + '" y1="' + a[1] + '" x2="' + b[0] + '" y2="' + b[1] + '" class="' + cls + '"/>'; }
  function polygon(ps, cls) { return '<polygon points="' + ps.map(pstr).join(' ') + '" class="' + cls + '"/>'; }
  function circle(x, y, radius, cls) { return '<circle cx="' + x + '" cy="' + y + '" r="' + radius + '" class="' + cls + '"/>'; }
  function rect(x, y, w, h, cls) { return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" class="' + cls + '"/>'; }
  function text(x, y, t) { return '<text x="' + x + '" y="' + y + '" class="edu-lab-viz-label">' + t + '</text>'; }
  function control(label, min, max, step, value) { return {label:label,min:min,max:max,step:step,value:value}; }
  function output(image, detail, caption) { return {image:image, detail:detail, caption:caption || detail}; }

  /* 3ducation Pythagoras: square construction on each side of a right triangle. */
  function sideSquare(a, b) {
    var dx = b[0] - a[0], dy = b[1] - a[1];
    return [a, b, [b[0]-dy,b[1]+dx], [a[0]-dy,a[1]+dx]];
  }
  function pythagoras(v) {
    var a=v[0], b=v[1], c2=a*a+b*b, k=67/Math.max(a,b);
    var o=[160,143], p=[160-a*k,143], q=[160,143-b*k];
    return output(
      polygon(sideSquare(p,o),'edu-lab-a') + polygon(sideSquare(o,q),'edu-lab-b') +
      polygon(sideSquare(q,p),'edu-lab-c') + polygon([p,o,q],'edu-lab-shape') +
      line([150,143],[150,133],'edu-lab-stroke')+line([150,133],[160,133],'edu-lab-stroke'),
      'a² + b² = ' + a*a + ' + ' + b*b + ' = ' + c2 + ' = c². Gipotenuza: ' + fmt(Math.sqrt(c2)) + '.');
  }
  function similarity(v) {
    var k=v[0], p=[[0,0],[66,0],[16,-46]];
    function translate(m,x) { return p.map(function(q){return [x+q[0]*m,168+q[1]*m];}); }
    return output(polygon(translate(1,26),'edu-lab-a')+polygon(translate(k,119),'edu-lab-b')+
      text(48,193,'I')+text(143,193,'II'),
      'Mos burchaklar teng. Tomonlar va perimetr nisbati: ' + fmt(k) +
      '. Yuzalar nisbati: ' + fmt(k*k) + '.');
  }
  function fractions(v) {
    var a=Math.min(v[0],v[1]), b=v[1], c=Math.min(v[2],v[3]), d=v[3], image='';
    function row(n,m,y,key) {
      var i, w=304/m, s='';
      for (i=0;i<m;i+=1) { s+=rect(18+i*w,y,w-2,42,i<n?key:'edu-lab-empty'); }
      return s+text(18,y+65,n+'/'+m);
    }
    image = row(a,b,35,'edu-lab-a')+row(c,d,124,'edu-lab-b');
    return output(image, a+'/'+b + ' ' + (a*d === c*b ? '=' : a*d > c*b ? '>' : '<') + ' '+c+'/'+d+
      '. Butunlar bir xil. Surat maxrajdan katta bo‘lsa, model uni maxraj bilan tenglashtiradi.');
  }
  function graph(v) {
    var m=v[0], b=v[1], img='', i;
    function xy(x,y){return [170+x*13,114-y*13];}
    for(i=-7;i<=7;i+=1) {
      img+=line(xy(i,-7),xy(i,7),i===0?'edu-lab-axis':'edu-lab-grid')+
        line(xy(-7,i),xy(7,i),i===0?'edu-lab-axis':'edu-lab-grid');
    }
    var candidates=[[-7,b-7*m],[7,b+7*m]];
    if(m!==0)candidates=candidates.concat([[(-7-b)/m,-7],[(7-b)/m,7]]);
    var visible=candidates.filter(function(q){return q[0]>=-7.0001&&q[0]<=7.0001&&q[1]>=-7.0001&&q[1]<=7.0001;});
    visible.sort(function(a,b){return a[0]-b[0];});
    if(visible.length>1)img+=line(xy(visible[0][0],visible[0][1]),xy(visible[visible.length-1][0],visible[visible.length-1][1]),'edu-lab-function');
    var q=xy(0,b);
    return output(img+circle(q[0],q[1],5,'edu-lab-point')+text(267,118,'x')+text(177,24,'y')+text(175,130,'0'),
      'y = '+fmt(m)+'x '+(b<0?'− ':'+ ')+fmt(Math.abs(b))+'. y o‘qi bilan kesishish: (0; '+fmt(b)+').');
  }
  var cycleLabels=['Bug‘lanish','Kondensatsiya','Yog‘in','Yer usti oqimi'];
  var cycleDescriptions=[
    'Quyosh energiyasi suvning bir qismini bug‘ga aylantiradi va bug‘ atmosferaga ko‘tariladi.',
    'Nam havo soviganda suv bug‘ining bir qismi tomchilarga aylanib, bulut hosil qiladi.',
    'Bulutdagi tomchi yoki muz zarrachalari kattalashib, yomg‘ir yoki qor bo‘lib yerga tushadi.',
    'Suvning bir qismi yer ustida oqib daryo va suv havzalariga qaytadi. Bir qismi tuproqqa shimiladi.'
  ];
  function water(v) {
    var stage=v[0]-1, key=function(i){return i===stage?'edu-lab-current':'edu-lab-muted';};
    return output(rect(18,148,304,45,'edu-lab-water')+
      polygon([[132,148],[250,66],[322,148]],'edu-lab-land')+
      circle(57,46,19,'edu-lab-sun')+circle(159,53,18,'edu-lab-cloud')+
      circle(176,47,21,'edu-lab-cloud')+circle(196,55,15,'edu-lab-cloud')+
      '<path d="M89 142 Q75 109 110 70 l-9 2 m9 -2 l-2 10" class="'+key(0)+'"/>'+
      '<path d="M133 77 Q145 64 151 52 l-8 4 m8 -4 l-2 9" class="'+key(1)+'"/>'+
      '<path d="M194 76 l16 48 l-7 -5 m7 5 l3 -9" class="'+key(2)+'"/>'+
      '<path d="M240 130 Q205 166 141 168 l8 -6 m-8 6 l8 5" class="'+key(3)+'"/>'+
      text(22,214,cycleLabels[stage]), cycleLabels[stage]+': '+cycleDescriptions[stage]);
  }
  var moonNames=['Yangi oy','O‘suvchi hilol','Birinchi chorak','O‘suvchi bo‘rtma oy','To‘lin oy','Kamayuvchi bo‘rtma oy','So‘nggi chorak','Kamayuvchi hilol'];
  /* 3ducation moon phase: choose the nearest cardinal or intermediate phase on the circle. */
  function phaseFor(deg) {
    return moonNames[Math.floor(((deg % 360 + 360) % 360 + 22.5) / 45) % 8];
  }
  function moon(v) {
    var a=v[0]*R, f=(1-Math.cos(a))/2, p=polar(115,108,51,Math.PI-a);
    var bx=253, by=108, radius=42, forward=v[0]<=180?1:0;
    var bend=Math.abs(1-2*f)*radius, sweep=f>0.5?forward:1-forward;
    var path='M'+bx+','+(by-radius)+' A'+radius+','+radius+' 0 0 '+forward+' '+bx+','+(by+radius)+
      (bend<0.001?' L'+bx+','+(by-radius):' A'+bend+','+radius+' 0 0 '+sweep+' '+bx+','+(by-radius))+' Z';
    var illuminated = f<=1e-9?'':f>=1-1e-9?circle(bx,by,radius,'edu-lab-lit'):'<path d="'+path+'" class="edu-lab-lit"/>';
    return output(circle(115,108,51,'edu-lab-orbit')+circle(22,108,16,'edu-lab-sun')+
      line([40,98],[67,98],'edu-lab-light')+line([40,118],[67,118],'edu-lab-light')+
      circle(115,108,14,'edu-lab-water')+circle(p[0],p[1],7,'edu-lab-lit')+
      circle(bx,by,radius,'edu-lab-disk')+illuminated+
      text(8,185,'Quyosh')+text(105,185,'Yer')+text(212,185,'Yerdan ko‘rinishi'),
      phaseFor(v[0])+'. Ko‘rinadigan yoritilgan qism: '+fmt(f*100,1)+'%. Model masshtabda emas.');
  }
  function seasons(v) {
    var angle=v[0], latitude=v[1], dec=23.44*Math.sin(angle*R);
    var q=clamp(-Math.tan(latitude*R)*Math.tan(dec*R),-1,1);
    var hours=24*Math.acos(q)/Math.PI, p=polar(170,109,78,angle*R);
    var top=polar(p[0],p[1],20,Math.PI*(90-23.44)/180), bottom=[2*p[0]-top[0],2*p[1]-top[1]];
    return output(circle(170,109,78,'edu-lab-orbit')+circle(170,109,24,'edu-lab-sun')+
      circle(p[0],p[1],14,'edu-lab-water')+line(top,bottom,'edu-lab-axis')+
      text(25,213,'0°: mart · 90°: iyun · 180°: sentabr · 270°: dekabr'),
      'Quyosh og‘ishi: '+fmt(dec,1)+'°. Kunduzi taxminan '+fmt(hours,1)+
      ' soat. Atmosfera sinishi va relyef hisobga olinmagan.');
  }

  var modules = {
    'edu-pythagoras': { controls:[control('Katet a',1,16,1,3),control('Katet b',1,16,1,4)], draw:pythagoras },
    'edu-similar-triangles': { controls:[control('Masshtab k',0.5,3,0.1,1.6)], draw:similarity },
    'edu-fraction-wall': { controls:[control('Birinchi surat',0,12,1,1),control('Birinchi maxraj',1,12,1,2),control('Ikkinchi surat',0,12,1,2),control('Ikkinchi maxraj',1,12,1,4)], draw:fractions },
    'edu-line-grapher': { controls:[control('Qiyalik m',-4,4,0.25,1),control('Kesishish b',-6,6,0.25,0)], draw:graph },
    'edu-water-cycle': { controls:[control('Aylanish bosqichi',1,4,1,1)], draw:water, labels:cycleLabels },
    'edu-moon-phases': { controls:[control('Orbitadagi holati (°)',0,360,1,0)], draw:moon },
    'edu-seasons': { controls:[control('Yil holati (°)',0,360,1,90),control('Kenglik: janub −, shimol + (°)',-89,89,1,40)], draw:seasons }
  };
  function mount(root, def) {
    var uid='edu-lab-'+(++seq), i, c, s='';
    for(i=0;i<def.controls.length;i+=1){
      c=def.controls[i];
      s+='<label for="'+uid+'-'+i+'">'+c.label+' <strong data-edu-val="'+i+'"></strong>'+
        '<input type="range" id="'+uid+'-'+i+'" min="'+c.min+'" max="'+c.max+'" step="'+c.step+'" value="'+c.value+'"></label>';
    }
    root.innerHTML='<svg viewBox="0 0 340 224" class="edu-lab-svg" role="img" aria-label="Simulyatsiya chizmasi"></svg>'+
      '<p class="edu-lab-result" aria-live="polite"></p><div class="edu-lab-controls">'+s+'</div>'+
      '<button type="button" class="edu-lab-reset">Boshlang‘ich holatga qaytarish</button>';
    var sliders=root.querySelectorAll('input'), vals=root.querySelectorAll('[data-edu-val]');
    var svg=root.querySelector('svg'), result=root.querySelector('.edu-lab-result');
    function update() {
      var v=[], j, val, label;
      for(j=0;j<sliders.length;j+=1){
        c=def.controls[j];
        val=clamp(Number(sliders[j].value),c.min,c.max);
        v.push(val);
        label=def.labels?def.labels[val-1]:fmt(val);
        vals[j].textContent=label;
        sliders[j].setAttribute('aria-valuetext',label);
      }
      var scene=def.draw(v);
      svg.innerHTML=scene.image;
      svg.setAttribute('aria-label',scene.caption);
      if(result.textContent!==scene.detail)result.textContent=scene.detail;
    }
    for (i=0;i<sliders.length;i+=1) {
      sliders[i].addEventListener('input',update);
      sliders[i].addEventListener('change',update);
    }
    root.querySelector('button').addEventListener('click',function(){
      for(var j=0;j<sliders.length;j+=1)sliders[j].value=def.controls[j].value;
      update();
    });
    update();
    root.className+=(root.className?' ':'')+'edu-lab';
    root.setAttribute('data-edu-ready','true');
  }
  function setup() {
    var roots=document.querySelectorAll('[data-edu-lab]');
    for(var i=0;i<roots.length;i+=1){
      var root=roots[i], id=root.getAttribute('data-edu-lab');
      if(!root.hasAttribute('data-edu-ready')&&Object.prototype.hasOwnProperty.call(modules,id))mount(root,modules[id]);
    }
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setup);else setup();
}());
