import ts from 'typescript';

const names = ['gravity','collisions','waves','fields','chaos','fluid','cloth'];
function assert(condition, label) { if (!condition) throw new Error('Physics localization: '+label); }
const prop = (n, source) => ts.isPropertyAssignment(n) ? n.name.getText(source) : '';
const parse = (source, name) => ts.createSourceFile(name,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const apply = (source, edits) => edits.sort((a,b)=>b[0]-a[0]).reduce((out,[a,b,s])=>out.slice(0,a)+s+out.slice(b),source);
function contracts(source) { return source.match(/data-(?:tex|live|inline)="[^"]*"/g) || []; }

function localizedMath(source, group, prose) {
  const block = /^  math: `([\s\S]*?)`,/m;
  assert(block.test(source), 'math block missing in '+group);
  return source.replace(block, (raw) => {
    let p = 0;
    const localized = raw.replace(/<p>([\s\S]*?)<\/p>/g, (_, original) => {
      const replacement = prose[p++];
      assert(typeof replacement === 'string', group+' missing paragraph '+p);
      const inlines = [...original.matchAll(/<span data-tex="[^"]+" data-inline="true"><\/span>/g)].map(m=>m[0]);
      const constants = [...original.matchAll(/\$\{([A-Z_0-9]+)\}/g)].map(m=>m[1]);
      const localizedPara = replacement.replace(/%TEX(\d+)%/g, (_, i) => {
        assert(inlines[i] !== undefined, group+' unexpected inline formula'); return inlines[i];
      }).replace(/%([A-Z_0-9]+)%/g, (_, k) => {
        assert(constants.includes(k), group+' unexpected runtime constant'); return '+k+';
      });
      assert((localizedPara.match(/data-inline="true"/g)||[]).length === inlines.length, group+' inline formula dropped');
      for (const k of constants) assert(localizedPara.includes('+k+'),group+' constant dropped '+k);
      return '<p>'+localizedPara+'</p>';
    });
    assert(p === prose.length, group+' paragraph count '+p+' / '+prose.length);
    assert(JSON.stringify(contracts(raw)) === JSON.stringify(contracts(localized)), group+' equation bindings would change');
    return localized;
  });
}

function textTemplates(n, visit) {
  if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) visit(n);
  else if (ts.isConditionalExpression(n)) { textTemplates(n.whenTrue,visit);textTemplates(n.whenFalse,visit); }
}
function descriptor(n) {
  return ts.isTemplateExpression(n) ? n.head.text+n.templateSpans.map((s,i)=>'%'+i+'%'+s.literal.text).join('') : n.text;
}
function translationEdit(n, value, src, label) {
  assert(typeof value === 'string' && value.length > 0,label+' missing localized text');
  const expected = ts.isTemplateExpression(n) ? n.templateSpans.length : 0;
  const found = [...value.matchAll(/%(\d+)%/g)].map(m=>Number(m[1])).sort((x,y)=>x-y);
  assert(found.length === expected && found.every((k,i)=>k === i),label+' changed expression count / order map: '+descriptor(n));
  if (!expected) return [n.getStart(src),n.end,JSON.stringify(value)];
  const parts = value.split(/%(\d+)%/);
  const result = parts.map((v,i)=>i % 2 ? 'v['+Number(v)+']' : JSON.stringify(v));
  const args = n.templateSpans.map(s=>'String('+s.expression.getText(src)+')');
  return [n.getStart(src),n.end,'((...v) => '+result.join(' + ')+')('+args.join(',')+')'];
}

function localizeLive(source, group, messages) {
  const src = parse(source,group+'.js'), edits=[], unique=new Map();
  function walk(n, live=false) {
    live ||= prop(n,src) === 'mathLive';
    if (live && ['what','wait','text','note','plotLabel'].includes(prop(n,src))) {
      if (ts.isStringLiteralLike(n.initializer) || ts.isTemplateExpression(n.initializer)) {
        const original=descriptor(n.initializer);
        if (!unique.has(original)) unique.set(original,messages[unique.size]);
        edits.push(translationEdit(n.initializer,unique.get(original),src,group+' live text #'+unique.size));
      }
    }
    ts.forEachChild(n,n=>walk(n,live));
  }
  walk(src);
  assert(unique.size === messages.length,group+' live message count '+unique.size+' / '+messages.length);
  return apply(source,edits);
}

export function translatePhysicsMath(source, group, data) {
  assert(names.includes(group), 'unknown group '+group);
  return localizeLive(localizedMath(source,group,data.math[group]),group,data.live[group]);
}

export function translateExerciseNotes(source, values) {
  const src = parse(source,'experiments.js'), edits=[], counts={};
  function walk(n, activity='') {
    if (ts.isObjectLiteralExpression(n)) {
      const id = n.properties.find(p=>prop(p,src)==='id');
      if (id && ts.isStringLiteral(id.initializer)) activity=id.initializer.text;
    }
    if (prop(n,src) === 'note') {
      assert(values[activity] !== undefined, 'guided note references unknown activity '+activity);
      textTemplates(n.initializer, x => {
        const i=counts[activity]??0;
        edits.push(translationEdit(x,values[activity][i],src,'guided '+activity+' #'+(i+1)));
        counts[activity]=i+1;
      });
    }
    ts.forEachChild(n,n=>walk(n,activity));
  }
  walk(src);
  for (const [key,items] of Object.entries(values)) assert(counts[key] === items.length,'guided '+key+' note count');
  return apply(source,edits);
}

const storyHints = {
  gravity: 'Orbitalarni kuzating: aylanish, yaqinlashuv va ajralish paytidagi harakatlar o‘lchovlar bilan shu yerda chiqadi.',
  collisions: 'Sharlarni harakatga keltiring: urilish, gaz tarqalishi, issiqlik almashinuvi va energiya holati shu yerda chiqadi.',
  waves: 'To‘lqin tarqalishini kuzating: qaytish, sinish, interferensiya, so‘nish va rezonans hodisalari shu yerda chiqadi.',
  fields: 'Zaryad yoki zarrachalarni qo‘ying: ularning maydonda burilishi, siljishi va o‘lchovlari shu yerda chiqadi.',
  chaos: 'Mayatnik nusxalarini ishga tushiring: ular ajralishi, Puankare kesimi va normal modalar shu yerda ko‘rinadi.',
  fluid: 'Suyuqlikni quying, aralashtiring yoki yo‘liga to‘siq qo‘ying: oqim va energiya o‘lchovlari shu yerda chiqadi.',
  cloth: 'Matoni torting, yuk iling yoki qirqing: cho‘zilish, taranglik va uzilish hodisalari shu yerda chiqadi.'
};

export function localizeStoryHint(source, group) {
  const src=parse(source,group+'.js'), edits=[];
  function walk(n) {
    if (prop(n,src)==='storyHint' && ts.isStringLiteral(n.initializer) && storyHints[group]) {
      edits.push([n.initializer.getStart(src),n.initializer.end,JSON.stringify(storyHints[group])]);
    }
    ts.forEachChild(n,walk);
  }
  walk(src);
  return apply(source,edits);
}

const shell = {
  livemath: {
    'the same setting as on the Controls page':'Boshqaruv sahifasidagi parametr bilan bir xil',
    'Plot from the running simulation':'Joriy simulyatsiya grafigi',
    "text: 'Live'":"text: 'Jonli o‘lchov'",
    'from the running simulation':'simulyatsiyaning joriy qiymatlari',
    ': theory ':': nazariya ',
    ' · simulation ':' · simulyatsiya ',
    ' apart\x60':' farq\x60',
    'waiting for the run to show it':'o‘lchanishi kutilmoqda'
  },
  story: {
    'Story: \x24{now.title}':'Tajriba tarixi: \x24{now.title}',
    'Applied: \x24{f.label}':'Qo‘llandi: \x24{f.label}',
    '1 more like this':'Yana 1 ta shunday hodisa',
    '\x24{e.n - 1} more \x24{e.group}':'Yana \x24{e.n - 1} ta: \x24{e.group}',
    'Moments appear here as the run unfolds, newest first, each with what happened and why.':'Hodisalar sodir bo‘lganda shu yerda, eng yangisi tepada ko‘rinadi.',
    ' new in the story':' yangi hodisa',
    '\x24{VIEW_NAME[VIEWS[i]]} view':'\x24{VIEW_NAME[VIEWS[i]]} ko‘rinishi',
  },
  diagnostics: {
    'Running slower than requested':'Simulyatsiya belgilanganidan sekin ishlayapti',
    'Drawing is the bottleneck':'Tasvirlash sekinlikka sabab bo‘lmoqda',
    'This graphics tier is heavy here':'Tanlangan grafika sifati qurilmaga og‘irlik qilmoqda',
    'The simulation blew up and was restarted':'Hisoblash beqarorlashdi va sahna qayta ishga tushdi',
    'Some values became infinite or undefined, so the scene was rebuilt with the current settings. Pull the most extreme parameter back toward its notch to keep it stable.':'Ba’zi qiymatlar cheksiz yoki aniqlanmagan bo‘ldi. Sahna joriy sozlamalar bilan tiklandi. Chegaradagi parametrlarni odatiy qiymatlarga yaqinlashtiring.',
    'Use Auto':'Avtomatik sifat',
    'Applied: \x24{fx.label}':'Qo‘llandi: \x24{fx.label}',
    " : 'paused'":" : 'pauzada'",
  }
};

export function localizePhysicsShell(source, name) {
  for (const [from,to] of Object.entries(shell[name] ?? {})) source=source.replaceAll(from,to);
  return source;
}
