(function (root) {
  'use strict';
  var CONNECTORS = [
    ['battery-plus', 'Manba +'], ['battery-minus', 'Manba −'],
    ['switch-in', 'Kalit kirishi'], ['switch-out', 'Kalit chiqishi'],
    ['lamp-in', 'Lampa A'], ['lamp-out', 'Lampa B']
  ];
  var LINKS = [
    { id:'feed', from:'battery-plus', to:'switch-in', text:'Manba + → kalit kirishi', path:'M220 420 C173 378 101 405 117 298 C121 279 138 266 174 254' },
    { id:'load', from:'switch-out', to:'lamp-in', text:'Kalit chiqishi → lampa A', path:'M332 254 C371 242 356 309 404 319 C430 325 461 311 478 288' },
    { id:'return', from:'lamp-out', to:'battery-minus', text:'Lampa B → manba −', path:'M643 288 C691 334 666 449 602 482 C491 532 332 543 236 532 C187 530 128 499 131 420' }
  ];
  function validLink(a,b) {
    for(var i=0;i<LINKS.length;i++) {
      var x=LINKS[i]; if((x.from===a&&x.to===b)||(x.from===b&&x.to===a))return x.id;
    }
    return null;
  }
  function calculate(volts,ohms,closed,connected) {
    var complete=LINKS.every(function (link) {return connected.indexOf(link.id)>=0;});
    var flows=complete&&!!closed;
    var current=flows?volts/ohms:0;
    return {complete:complete,flows:flows,volts:volts,loadVolts:complete?(flows?volts:0):null,amps:current,watts:current*current*ohms};
  }
  function fmt(n,d) {return Number(n).toFixed(d).replace('.',',');}
  function clamp(n,a,b){return Math.min(b,Math.max(a,n));}
  function put(p,t,c,s){var n=p.ownerDocument.createElement(t);if(c)n.className=c;if(s!==undefined)n.appendChild(p.ownerDocument.createTextNode(s));p.appendChild(n);return n;}
  function text(n,s){while(n.firstChild)n.removeChild(n.firstChild);n.appendChild(n.ownerDocument.createTextNode(s));}
  function on(el,name,fn){if(el.addEventListener)el.addEventListener(name,fn,false);else if(el.attachEvent)el.attachEvent('on'+name,fn);}
  function btn(p,s,label){var b=put(p,'button','lcb-button',s);b.type='button';if(label)b.setAttribute('aria-label',label);return b;}
  function filterToken(str,token,on){var parts=String(str||'').split(/\s+/).filter(function(x){return x&&x!==token;});if(on)parts.push(token);return parts.join(' ');}
  function cssToken(el,token,isOn){if(el)el.setAttribute('class',filterToken(el.getAttribute('class'),token,isOn));}
  function readout(p,id,title){var item=put(p,'div','lcb-metric');put(item,'dt','',title);var n=put(item,'dd','', '—');n.setAttribute('data-circuit-reading',id);return n;}
  function slider(p,name,start,min,max,unit,notify){
    var l=put(p,'label','lcb-control');put(l,'span','lcb-control-label',name);
    var v=put(l,'output','lcb-control-val',start+' '+unit);
    var i=put(l,'input','lcb-range');i.setAttribute('type','range');i.setAttribute('min',String(min));i.setAttribute('max',String(max));i.setAttribute('step','1');i.setAttribute('aria-label',name);i.value=String(start);var n=start;
    function change(ev){var x=Number(i.value);if(isFinite(x)&&i.value!=='')n=clamp(Math.round(x),min,max);if(ev&&ev.type==='change')i.value=String(n);text(v,n+' '+unit);notify();}
    on(i,'change',change);on(i,'input',change);return function(){return n;};
  }
  function port(id,label,x,y,positive) {
    return '<g data-circuit-port="'+id+'" aria-label="'+label+'" tabindex="0" role="button" class="lcb-s-port" transform="translate('+x+' '+y+')">'+
      '<circle class="lcb-svg-port-ring" r="16" fill="#293037" stroke="'+(positive?'#f9815c':'#88b3cc')+'" stroke-width="4"/>'+
      '<circle r="9" fill="#10151a"/><circle r="4" fill="'+(positive?'#ff8159':'#90d7f8')+'"/></g>';
  }

  var privateSerial=0;
  function scene(prefix) {
    var gradient=function(id, stops) {return '<linearGradient id="'+prefix+id+'" x2="0%" y2="100%">'+stops.map(function (t) {return '<stop offset="'+t[0]+'" stop-color="'+t[1]+'"/>';}).join('')+'</linearGradient>';};
    var fill=function(id){return 'url(#'+prefix+id+')';};
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1040 620" class="lcb-svg" role="group" aria-label="Virtual elektr stendi: manba, kalit, lampa va o‘lchagich">' +
      '<defs>'+gradient('table', [['0%','#394654'],['100%','#222937']])+gradient('orange',[['0%','#f4a044'],['100%','#a74b28']])+gradient('steel',[['0%','#7f8b98'],['100%','#3e4953']])+gradient('panel',[['0%','#39414b'],['100%','#151c23']])+
      '<radialGradient id="'+prefix+'light"><stop offset="0%" stop-color="#fff9bd"/><stop offset="45%" stop-color="#ffd665" stop-opacity=".58"/><stop offset="100%" stop-color="#ff9650" stop-opacity="0"/></radialGradient>'+
      '<pattern id="'+prefix+'mat" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M22 0H0V22" fill="none" stroke="#bbc6cd" stroke-opacity=".08"/></pattern></defs>'+
      '<rect width="1040" height="620" rx="18" fill="#1b242d"/><rect x="11" y="12" width="1018" height="596" rx="16" fill="'+fill('orange')+'"/>'+
      '<rect x="26" y="27" width="988" height="566" rx="12" fill="'+fill('table')+'"/><rect x="26" y="27" width="988" height="566" rx="12" fill="'+fill('mat')+'"/>'+
      '<path d="M595 58H965M59 554H722" stroke="#6e7e89" stroke-opacity=".47" stroke-width="1"/>'+
      '<text x="60" y="74" class="lcb-caption">HALLAYM · VIRTUAL ELEKTR STENDI</text>'+
      '<text x="60" y="573" class="lcb-caption lcb-muted">O‘QUV MODELI • 1–12 V • FAQAT VIRTUAL ULASH</text>'+
      '<circle cx="48" cy="49" r="5" fill="#f9aa59"/><circle cx="992" cy="49" r="5" fill="#f9aa59"/><circle cx="48" cy="571" r="5" fill="#f9aa59"/><circle cx="992" cy="571" r="5" fill="#f9aa59"/>'+
      '<g class="lcb-shadow" fill="#121821" opacity=".45"><rect x="79" y="331" width="215" height="140" rx="16"/><rect x="136" y="141" width="247" height="151" rx="14"/><rect x="444" y="144" width="246" height="191" rx="18"/><rect x="752" y="118" width="214" height="339" rx="29"/></g>'+
      '<g aria-hidden="true"><rect x="79" y="320" width="215" height="138" rx="16" fill="'+fill('orange')+'"/><rect x="90" y="331" width="193" height="113" rx="10" fill="'+fill('panel')+'"/>'+
      '<text x="188" y="357" class="lcb-instrument" text-anchor="middle">DC MANBA</text><rect x="120" y="367" width="134" height="33" rx="4" fill="#131d22" stroke="#697880"/><text x="187" y="392" data-circuit-svg="supply" text-anchor="middle" class="lcb-digit">6,0 V</text><text x="131" y="439" text-anchor="middle" class="lcb-port-mark">−</text><text x="220" y="439" text-anchor="middle" class="lcb-port-mark">+</text></g>'+
      '<g aria-hidden="true"><rect x="125" y="129" width="247" height="151" rx="14" fill="'+fill('steel')+'"/><rect x="135" y="140" width="227" height="130" rx="10" fill="'+fill('panel')+'"/>'+
      '<text x="249" y="169" class="lcb-instrument" text-anchor="middle">KALIT</text><path d="M174 254v-42h28 M332 254v-42h-30" fill="none" stroke="#96a5af" stroke-width="8" stroke-linejoin="round"/>'+
      '<path data-circuit-svg="blade" d="M201 212L303 180" fill="none" stroke="#ffaf62" stroke-width="9" stroke-linecap="round"/><circle cx="201" cy="212" r="9" fill="#e7a16b"/><circle cx="303" cy="212" r="9" fill="#97abba"/>'+
      '<text x="249" y="244" data-circuit-svg="switch-status" class="lcb-caption" text-anchor="middle">OCHIQ</text></g>'+
      '<g aria-hidden="true"><rect x="436" y="135" width="246" height="189" rx="18" fill="'+fill('steel')+'"/><rect x="447" y="146" width="224" height="166" rx="11" fill="'+fill('panel')+'"/>'+
      '<circle cx="558" cy="213" r="86" data-circuit-svg="glow" fill="'+fill('light')+'" opacity="0"/><path d="M478 288v-37h63 M643 288v-37h-63" fill="none" stroke="#95a3a9" stroke-width="6"/>'+
      '<text x="557" y="174" class="lcb-instrument" text-anchor="middle">LAMPA</text><path d="M541 250v-15c-10-6-17-15-17-28 0-18 14-32 33-32s33 14 33 32c0 13-7 22-17 28v15z" fill="#7893a2" fill-opacity=".52" stroke="#b8d1db" stroke-width="3"/>'+
      '<path d="M547 255h21 M547 261h21 M550 267h15" fill="none" stroke="#bbc2be" stroke-width="4" stroke-linecap="round"/>'+
      '<path data-circuit-svg="filament" d="M549 238l-4-24 7 5 5-9 5 9 7-5-4 24" fill="none" stroke="#eaa36b" stroke-width="2" stroke-linejoin="round"/><text x="557" y="294" data-circuit-svg="resistance" text-anchor="middle" class="lcb-caption">30 Ω</text></g>'+
      '<g aria-hidden="true"><rect x="742" y="106" width="214" height="339" rx="29" fill="'+fill('orange')+'"/><rect x="754" y="118" width="190" height="314" rx="24" fill="'+fill('panel')+'"/>'+
      '<text x="849" y="148" class="lcb-instrument" text-anchor="middle">O‘LCHAGICH</text><path d="M776 218Q849 153 922 218" fill="none" stroke="#f4ac6b" stroke-width="2" stroke-dasharray="3 5"/>'+
      '<path data-circuit-svg="needle" d="M849 229L849 176" stroke="#ffbc66" stroke-width="4" stroke-linecap="round" transform="rotate(-63 849 229)"/><circle cx="849" cy="229" r="6" fill="#d9a075"/>'+
      '<rect x="774" y="244" width="150" height="63" rx="6" fill="#9cbf9f" stroke="#010806" stroke-width="4"/><text x="849" y="280" text-anchor="middle" data-circuit-svg="meter" class="lcb-meter">0,000 A</text><text x="849" y="299" text-anchor="middle" data-circuit-svg="meter-mode" class="lcb-meter-mode">TOK</text>'+
      '<circle cx="849" cy="357" r="28" fill="#61747c" stroke="#283945" stroke-width="4"/><path data-circuit-svg="dial" d="M849 357v-21" stroke="#fa9b63" stroke-width="4" stroke-linecap="round" transform="rotate(0 849 357)"/><text x="814" y="358" class="lcb-port-mark">A</text><text x="881" y="358" class="lcb-port-mark">V</text><text x="846" y="397" class="lcb-port-mark">W</text></g>'+
      LINKS.map(function (e) {return '<g class="lcb-wire" data-circuit-wire="'+e.id+'" visibility="hidden" aria-hidden="true"><path d="'+e.path+'" class="lcb-lead-base"/><path d="'+e.path+'" class="lcb-lead-color"/><path d="'+e.path+'" class="lcb-flow"/></g>';}).join('')+
      port('battery-plus','Manba +',220,420,true)+port('battery-minus','Manba −',131,420,false)+
      port('switch-in','Kalit kirishi',174,254,true)+port('switch-out','Kalit chiqishi',332,254,true)+
      port('lamp-in','Lampa A',478,288,true)+port('lamp-out','Lampa B',643,288,false)+
      '</svg>';
  }

  function mount(host) {
    if(host.getAttribute('data-circuit-mounted')==='yes')return;
    host.setAttribute('data-circuit-mounted','yes');
    host.className+=(host.className?' ':'')+'lcb';
    var heading=put(host,'div','lcb-heading');
    put(heading,'p','lcb-kicker','FIZIKA LABORATORIYASI · ELEKTR');
    put(heading,'h3','', 'Doimiy tok zanjirini yig‘ish');
    put(heading,'p','lcb-intro','Klemmalarni ulang, kalitni yoping va virtual o‘lchagichda Ohm qonunini tekshiring.');
    var layout=put(host,'div','lcb-layout');
    var visual=put(layout,'div','lcb-visual');
    var art=put(visual,'div','lcb-art');
    var prefix='lcb'+(++privateSerial)+'-';
    if(host.ownerDocument.createElementNS&&art.querySelector){art.innerHTML=scene(prefix);}
    if(!art.querySelector||!art.querySelector('svg')) {
      art.style.display='none';put(visual,'p','lcb-note','Grafik mavjud emas. Pastdagi klemmalar va o‘lchagich bilan tajribani davom ettiring.');
    }
    put(visual,'p','lcb-note','Sxema model ichida ishlaydi. Kuchlanish ideal manbaga tegishli; lampa ideal rezistiv yuk sifatida modellashtirilgan.');
    var guide=put(layout,'div','lcb-guide');
    put(guide,'h4','', 'Ulash tartibi');
    var checks=put(guide,'ol','lcb-steps');
    var checkNodes=LINKS.map(function (x){return put(checks,'li','',x.text);});
    put(checks,'li','','Kalitni yoping va A, V yoki W ni tanlang.');
    put(guide,'p','lcb-note','Sinov: 6 V da 30 Ω va 60 Ω natijalarini yozing. Nega tok ikki baravar kamaydi?');
    var terms=put(host,'fieldset','lcb-ports');
    put(terms,'legend','','Klemmalar: boshlanish va tugash nuqtasini tanlang');
    var outputs=put(host,'dl','lcb-metrics');
    var vReading=readout(outputs,'volts','Manba kuchlanishi (V)');
    var lReading=readout(outputs,'load-volts','Lampa kuchlanishi (V)');
    var iReading=readout(outputs,'amps','Zanjirdagi tok (A)');
    var pReading=readout(outputs,'watts','Lampa quvvati (W)');
    var controls=put(host,'div','lcb-controls');
    var voltage=slider(controls,'Manba kuchlanishi',6,1,12,'V',update);
    var resistance=slider(controls,'Lampa qarshiligi',30,5,100,'Ω',update);
    var action=put(host,'div','lcb-actions');
    var toggle=btn(action,'Kalitni yopish');
    var reset=btn(action,'Ulanishni tozalash');
    var save=btn(action,'Natijani jadvalga olish');
    var meterLabel=put(action,'label','lcb-meter-label','O‘lchagich ');
    var mode=put(meterLabel,'select','lcb-select');
    [['current','Tok (A)'],['voltage','Lampa kuchlanishi (V)'],['power','Quvvat (W)']].forEach(function (x){var o=put(mode,'option','',x[1]);o.value=x[0];});
    var status=put(host,'p','lcb-status','Zanjir ulanmagan.');
    status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    var tableWrap=put(host,'div','lcb-table-wrap');
    var tbl=put(tableWrap,'table','lcb-log');
    put(tbl,'caption','', 'Shu sahifadagi o‘lchashlar');
    var head=put(put(tbl,'thead'),'tr');
    ['T/r','Manba V','Qarshilik Ω','Lampa V','Tok A','Quvvat W'].forEach(function(x){var th=put(head,'th','',x);th.scope='col';});
    var rows=put(tbl,'tbody');
    var selected='',connected=[],closed=false,last;
    var termBtns={};
    CONNECTORS.forEach(function(part){
      var native=btn(terms,part[1]);termBtns[part[0]]=native;
      on(native,'click',function(){choose(part[0]);});
      var special=art.querySelector&&art.querySelector('[data-circuit-port="'+part[0]+'"]');
      if(special){
        on(special,'click',function(){choose(part[0]);});
        on(special,'keydown',function(e){
          var key=e.key||e.keyCode;
          if(key==='Enter'||key===' '||key===13||key===32){if(e.preventDefault)e.preventDefault();choose(part[0]);}
        });
      }
    });

    function svg(name){return art.querySelector&&art.querySelector('[data-circuit-svg="'+name+'"]');}
    function svgText(name,label){var x=svg(name);if(x)text(x,label);}
    function svgAttr(name,key,value){var x=svg(name);if(x)x.setAttribute(key,String(value));}
    function announce(s){text(status,s);}
    function ambient(){
      if(last.flows)return 'Zanjir yopiq. Lampa yonmoqda; tok va quvvat o‘lchandi.';
      if(last.complete)return 'Ulanish to‘liq. Tok o‘tishi uchun kalitni yoping.';
      return 'Zanjir ochiq: 3 ulanishdan '+connected.length+' tasi ulandi.';
    }
    function update() {
      last=calculate(voltage(),resistance(),closed,connected);
      text(vReading,fmt(last.volts,1));text(lReading,last.loadVolts===null?'—':fmt(last.loadVolts,1));
      text(iReading,fmt(last.amps,3));text(pReading,fmt(last.watts,2));
      text(toggle,closed?'Kalitni ochish':'Kalitni yopish');toggle.setAttribute('aria-pressed',closed?'true':'false');
      svgText('supply',fmt(last.volts,1)+' V');svgText('resistance',resistance()+' Ω');
      svgText('switch-status',closed?'YOPIQ':'OCHIQ');
      svgAttr('blade','d',closed?'M201 212L303 212':'M201 212L303 180');
      svgAttr('glow','opacity',Math.min(0.98,Math.sqrt(last.watts/8)));
      svgAttr('filament','stroke',last.flows?'#fff4a1':'#eaa36b');
      var observed=last.amps, max=2.4, meterName='TOK', unit=' A', digits=3, dial=0;
      if(mode.value==='voltage'){observed=last.loadVolts;max=12;meterName='LAMPA KUCHLANISHI';unit=' V';digits=1;dial=43;}
      if(mode.value==='power'){observed=last.watts;max=28.8;meterName='QUVVAT';unit=' W';digits=2;dial=132;}
      svgText('meter',observed===null?'—':fmt(observed,digits)+unit);svgText('meter-mode',meterName);
      svgAttr('needle','transform','rotate('+(-63+126*(observed===null?0:clamp(observed/max,0,1)))+' 849 229)');
      svgAttr('dial','transform','rotate('+dial+' 849 357)');
      cssToken(art,'lcb-current-on',last.flows);
      LINKS.forEach(function(x,i){
        var wire=art.querySelector&&art.querySelector('[data-circuit-wire="'+x.id+'"]');
        var linked=connected.indexOf(x.id)>=0;
        if(wire)wire.setAttribute('visibility',linked?'visible':'hidden');
        text(checkNodes[i],(linked?'✓ ':'')+x.text);cssToken(checkNodes[i],'lcb-connected',linked);
      });
      CONNECTORS.forEach(function(x){
        var id=x[0],isSelected=selected===id,b=termBtns[id];
        if(b){b.setAttribute('aria-pressed',isSelected?'true':'false');cssToken(b,'lcb-selected',isSelected);}
        var imagePort=art.querySelector&&art.querySelector('[data-circuit-port="'+id+'"]');
        if(imagePort){imagePort.setAttribute('aria-pressed',isSelected?'true':'false');cssToken(imagePort,'lcb-selected',isSelected);}
      });
    }
    function choose(id){
      if(!selected){selected=id;update();announce('Birinchi klemma tanlandi. Ikkinchi nuqtani tanlang.');return;}
      if(selected===id){selected='';update();announce('Tanlov bekor qilindi.');return;}
      var wire=validLink(selected,id);selected='';
      if(!wire){update();announce('Bu juftlik modelda ulanmaydi. Yo‘riqnomadagi uch yo‘ldan birini tanlang.');return;}
      var p=connected.indexOf(wire);
      if(p>=0){connected.splice(p,1);update();announce('Sim ajratildi. '+ambient());}
      else{connected.push(wire);update();announce('Sim ulandi. '+ambient());}
    }
    on(toggle,'click',function(){closed=!closed;update();announce(ambient());});
    on(reset,'click',function(){closed=false;connected=[];selected='';update();announce('Ulanishlar tozalandi. Jadvaldagi o‘lchashlar saqlandi.');});
    on(mode,'change',function(){update();announce(mode.options[mode.selectedIndex].textContent+' rejimi tanlandi.');});
    on(save,'click',function(){
      if(!last.complete){announce('Natijani olishdan oldin uch simni ulang.');return;}
      if(rows.children.length>=20){announce('Bu sahifada eng ko‘pi bilan 20 ta o‘lchash yoziladi.');return;}
      var tr=put(rows,'tr');
      [rows.children.length,fmt(last.volts,1),resistance(),fmt(last.loadVolts,1),fmt(last.amps,3),fmt(last.watts,2)].forEach(function(val){put(tr,'td','',String(val));});
      announce('Natija jadvalga olindi.');
    });
    update();
  }
  root.HallaymCircuitBench={mount:mount,validLink:validLink,calculate:calculate};
  if(!root.document||!root.document.querySelectorAll)return;
  function boot(){var posters=root.document.querySelectorAll('[data-lecture-instrument="circuit-bench"]');for(var i=0;i<posters.length;i++)mount(posters[i]);}
  if(root.document.readyState==='loading')on(root.document,'DOMContentLoaded',boot);else boot();
})(typeof window==='undefined'?{}:window);
