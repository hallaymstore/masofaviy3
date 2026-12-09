import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth/session.js';
import { config } from '../config.js';
import { esc, renderAppShell } from './ui-renderer.js';

type LessonTopic = { id: string; title: string; summary: string; points: string[]; formula?: string };

const PHYSICS_25: { title: string; subtitle: string; topics: LessonTopic[]; control: string[]; problems: Array<{ id: string; title: string; question: string; steps: string[]; answer: string }> } = {
  title: '25-BOB. YORUG‘LIKNING ELEKTROMAGNIT TABIATI. INTERFERENSIYA VA DIFRAKSIYA',
  subtitle: 'Fizika · To‘lqin optikasi · Interaktiv auditoriya mashg‘uloti',
  topics: [
    { id: '25-1', title: '25.1. Yorug‘likning tabiati. Geometrik optika qonunlari', summary: 'Yorug‘lik elektromagnit to‘lqin bo‘lib, kvant xossalarini ham namoyon qiladi. Geometrik optika to‘lqin uzunligi o‘lchamlarga nisbatan juda kichik bo‘lgan sharoitda qo‘llanadi.', points: ['Yorug‘lik vakuumda c ≈ 3·10⁸ m/s tezlikda tarqaladi.', 'Bir jinsli muhitda yorug‘lik to‘g‘ri chiziq bo‘ylab tarqaladi.', 'Qaytish qonuni: tushish burchagi qaytish burchagiga teng.', 'Sinish qonuni: n₁ sin α = n₂ sin β.', 'Yorug‘lik yo‘llarining mustaqilligi va qaytuvchanligi geometrik optikaning muhim prinsiplaridir.'], formula: 'n₁ sin α = n₂ sin β;  n = c / v' },
    { id: '25-2', title: '25.2. Yorug‘lik to‘lqinlari. Intensivlik. Kogerentlik', summary: 'Yorug‘lik to‘lqinining elektr va magnit maydonlari o‘zaro perpendikulyar bo‘lib, tarqalish yo‘nalishiga ko‘ndalang tebranadi.', points: ['Monoxromatik to‘lqin bitta chastota va to‘lqin uzunligi bilan tavsiflanadi.', 'Intensivlik birlik yuzadan birlik vaqtda o‘tuvchi energiya bilan bog‘liq.', 'Nuqtaviy manba uchun ideal sharoitda I ∝ 1/r².', 'Kogerent to‘lqinlar chastotasi bir xil va fazalar farqi vaqt bo‘yicha o‘zgarmas bo‘ladi.', 'Interferensiyaning barqaror kuzatilishi uchun kogerent manbalar zarur.'], formula: 'I ∝ A²;  I = P / S;  Δφ = const' },
    { id: '25-3', title: '25.3. Yorug‘lik interferensiyasi va Yung tajribasi', summary: 'Ikki kogerent yorug‘lik to‘lqini ustma-ust tushganda natijaviy intensivlikning fazoda qayta taqsimlanishi interferensiya deyiladi.', points: ['Yung tajribasida bitta manbadan chiqqan nur ikki tor tirqish orqali ikkita kogerent to‘lqinga ajratiladi.', 'Yo‘l farqi Δ = d sin θ bo‘lib, kichik burchaklarda Δ ≈ dx/L.', 'Yorug‘ maksimumlar Δ = mλ shartda, minimumlar Δ = (m + 1/2)λ shartda hosil bo‘ladi.', 'Polosa kengligi to‘lqin uzunligi va ekrangacha masofaga to‘g‘ri, tirqishlar oralig‘iga teskari proporsional.'], formula: 'Δx = Lλ / d;  I(x) = I₀ cos²(πdx / Lλ)' },
    { id: '25-4', title: '25.4. Yupqa pardalarda interferensiya. Nyuton halqalari', summary: 'Yupqa qatlamning ikki sirtidan qaytgan nurlar o‘zaro interferensiyalashadi. Qaytishda fazaning π ga o‘zgarishi maksimum va minimum shartlariga ta’sir qiladi.', points: ['Parda qalinligi va sindirish ko‘rsatkichi interferension manzarani belgilaydi.', 'Bir marta faza π ga o‘zgargan qaytgan nurlar uchun qaytgan yorug‘lik minimumi 2nt = mλ shart bilan ifodalanishi mumkin.', 'Nyuton halqalari yassi plastinka va egri sirt orasidagi yupqa havo qatlamida hosil bo‘ladi.', 'Halqalar radiusi qatlam qalinligiga bog‘liq; markaziy nuqta sharoitga qarab yorug‘ yoki qorong‘i bo‘lishi mumkin.'], formula: '2nt cos r = mλ  (fazaviy chegaraviy shartni hisobga olgan holda)' },
    { id: '25-5', title: '25.5. Interferometrlar va gidroenergetikada optik monitoring', summary: 'Interferometrlar juda kichik optik yo‘l farqlarini o‘lchaydi. Bu imkoniyat deformatsiya, tebranish va sirt siljishini kontaktsiz kuzatishda qo‘llanadi.', points: ['Interferometr ikki yoki undan ortiq optik yo‘lni taqqoslaydi.', 'Michelson interferometrida ko‘zgulardan qaytgan nurlar qayta qo‘shiladi.', 'Optik yo‘lning λ/2 ga o‘zgarishi odatda bitta interferension polosaga siljishga mos keladi.', 'Gidrotexnik inshootlarda optik sensorlar konstruksiya deformatsiyasi va vibratsiyasini kuzatishda qo‘llanishi mumkin.', 'Amaliy tizimda kalibrlash, harorat kompensatsiyasi va xavfsiz sensor joylashuvi muhim.'], formula: 'Δ = mλ;  ko‘zgu siljishi: Δl = mλ / 2' },
    { id: '25-6', title: '25.6. Yorug‘lik difraksiyasi. Gyuygens–Frenel prinsipi', summary: 'Yorug‘lik to‘siq yoki tirqish chetlaridan o‘tganda geometrik soyaga kirib borishi difraksiya deyiladi.', points: ['Gyuygens prinsipiga ko‘ra to‘lqin frontining har bir nuqtasi ikkilamchi to‘lqinlar manbai sifatida qaraladi.', 'Frenel ikkilamchi to‘lqinlarning faza va amplitudalar bo‘yicha qo‘shilishini hisobga oladi.', 'Tirqish o‘lchami to‘lqin uzunligi bilan taqqoslanadigan bo‘lsa difraksiya yaqqol namoyon bo‘ladi.', 'Frenel difraksiyasi yaqin zona, Fraungofer difraksiyasi uzoq zona yoki linza yordamida kuzatiladi.'], formula: 'Huygens–Fresnel: natijaviy maydon — ikkilamchi to‘lqinlar superpozitsiyasi' },
    { id: '25-7', title: '25.7. Tirqishdagi difraksiya. Difraksion panjara', summary: 'Ko‘p tirqishdan iborat optik element difraksion panjara deyiladi. Tirqishlardan kelgan to‘lqinlarning interferensiyasi tor va yorqin bosh maksimumlarni hosil qiladi.', points: ['Bir tirqish minimumlari a sin θ = mλ shart bilan aniqlanadi (m ≠ 0).', 'Panjara bosh maksimumlari d sin φ = mλ shartda kuzatiladi.', 'Maksimum tartibi m butun son, ko‘rinadigan maksimumlar uchun |mλ/d| ≤ 1.', 'Panjara tirqishlari soni N ortishi bilan maksimumlar torayadi.', 'Ajrata olish qobiliyati R = mN.'], formula: 'd sin φ = mλ;  R = λ / δλ = mN' },
    { id: '25-8', title: '25.8. Rentgen nurlari difraksiyasi. Vulf–Bregg formulasi', summary: 'Kristall atom tekisliklaridan sochilgan rentgen nurlari muayyan burchaklarda kuchayib, difraksion maksimumlarni hosil qiladi.', points: ['Rentgen nurlari to‘lqin uzunligi kristall panjarasi davri bilan bir tartibda bo‘lgani uchun kristall difraksiyasini kuzatish mumkin.', 'Qo‘shni tekisliklardan qaytgan nurlar yo‘l farqi 2d sin θ ga teng.', 'Kuchayish sharti yo‘l farqi butun to‘lqin uzunliklariga teng bo‘lishidir.', 'Bregg difraksiyasi kristall tuzilishini tadqiq qilishda muhim usul hisoblanadi.'], formula: '2d sin θ = mλ' },
    { id: '25-9', title: '25.9. Golografiya haqida tushuncha', summary: 'Golografiya buyumdan kelgan to‘lqinning amplitudasi bilan birga fazasi haqidagi axborotni ham qayd etish va qayta tiklash usulidir.', points: ['Gologramma odatda tayanch va buyum to‘lqinlarining interferensiya manzarasi orqali yoziladi.', 'Qayta tiklashda mos yoritish golografik to‘lqin frontini hosil qiladi.', 'Golografik tasvir chuqurlik va parallaks taassurotini berishi mumkin.', 'Lazerning kogerentligi golografik yozuv uchun qulay sharoit yaratadi.'], formula: 'E = E₀ + Eᵣ;  I ∝ |E₀ + Eᵣ|²' },
    { id: '25-10', title: '25.10. Spektral asboblarning ajrata olish qobiliyati. Antirefleks qoplamalar', summary: 'Spektral asbobning ajrata olish qobiliyati bir-biriga yaqin spektr chiziqlarini alohida ko‘rsatish imkoniyatidir.', points: ['Spektral ajrata olish qobiliyati R = λ/δλ bilan aniqlanadi.', 'Difraksion panjarada ideal holatda R = mN.', 'Antirefleks qoplama sirtlardan qaytgan nurlar interferensiyasi orqali qaytishni kamaytiradi.', 'Bir qatlamli qoplamada normal tushish uchun chorak to‘lqin qalinligi t ≈ λ₀/(4n) tanlanadi.', 'Qoplama materiali va asos sindirish ko‘rsatkichlari moslashtirilishi kerak.'], formula: 'R = λ / δλ;  t = λ₀ / (4n)' }
  ],
  control: [
    'Yorug‘likning elektromagnit tabiati deganda nima tushuniladi?',
    'Geometrik optika qaysi sharoitda qo‘llanadi?',
    'Yorug‘likning qaytish qonunini ta’riflang.',
    'Snell qonunidagi n₁, n₂, α va β kattaliklarini izohlang.',
    'Kogerent manbalar qanday shartlarni qanoatlantiradi?',
    'Yorug‘lik intensivligi amplitudaga qanday bog‘liq?',
    'Yung tajribasida ikkita kogerent nur qanday hosil qilinadi?',
    'Interferension maksimum va minimum shartlarini yozing.',
    'Yung tajribasida polosa kengligi qaysi kattaliklarga bog‘liq?',
    'Yupqa pardalarda qaytgan nurlar nima sababdan interferensiyalashadi?',
    'Nyuton halqalari qanday optik qatlamda hosil bo‘ladi?',
    'Interferometr qanday fizik kattaliklarni o‘lchashda ishlatiladi?',
    'Gyuygens–Frenel prinsipining mazmuni nimadan iborat?',
    'Difraksion panjara maksimumlari shartini yozing.',
    'Vulf–Bregg formulasi kristallning qaysi xususiyatini o‘rganishga yordam beradi?'
  ],
  problems: [
    { id: '25.1', title: '25.1 · Muhitdagi yorug‘lik tezligi', question: 'Sindirish ko‘rsatkichi n = 1,5 bo‘lgan shaffof muhitda yorug‘likning tarqalish tezligini toping. c = 3·10⁸ m/s.', steps: ['Asosiy bog‘lanish: n = c/v.', 'Tezlikni ajratamiz: v = c/n.', 'Qiymatlarni qo‘yamiz: v = 3·10⁸ / 1,5.'], answer: 'v = 2·10⁸ m/s.' },
    { id: '25.2', title: '25.2 · Yorug‘lik intensivligi', question: 'Nuqtaviy manbagacha bo‘lgan masofa 2 m dan 4 m ga oshirildi. Ideal sharoitda intensivlik necha marta o‘zgaradi?', steps: ['Nuqtaviy manba uchun I ∝ 1/r².', 'Masofalar nisbati: r₂/r₁ = 4/2 = 2.', 'I₂/I₁ = (r₁/r₂)² = 1/4.'], answer: 'Intensivlik 4 marta kamayadi.' },
    { id: '25.3', title: '25.3 · Yung tajribasi', question: 'λ = 600 nm, L = 2 m va d = 0,5 mm. Interferension polosa kengligini toping.', steps: ['SI birliklariga o‘tkazamiz: λ = 6·10⁻⁷ m; d = 5·10⁻⁴ m.', 'Formula: Δx = Lλ/d.', 'Δx = 2·6·10⁻⁷ / 5·10⁻⁴.'], answer: 'Δx = 2,4·10⁻³ m = 2,4 mm.' },
    { id: '25.4', title: '25.4 · Yupqa parda', question: 'Normal tushishda n = 1,4 va λ = 560 nm. Chorak to‘lqinli antirefleks qatlam qalinligini toping.', steps: ['Chorak to‘lqin sharti: t = λ/(4n).', 't = 560 nm/(4·1,4).'], answer: 't = 100 nm.' },
    { id: '25.5', title: '25.5 · Interferometr', question: 'Michelson interferometrining ko‘zgusi 0,25 μm ga siljidi. λ = 500 nm bo‘lsa, nechta polosaga siljish mos keladi?', steps: ['Ko‘zgu siljiganda optik yo‘l farqi ikki baravar o‘zgaradi.', 'N = 2Δl/λ.', 'N = 2·0,25 μm/0,5 μm.'], answer: 'N = 1 ta polosa.' },
    { id: '25.6', title: '25.6 · Difraksiya', question: 'Tirqish kengligi a = 0,02 mm, λ = 500 nm. Birinchi minimum burchagi uchun sin θ ni toping.', steps: ['Bir tirqish minimumi: a sin θ = mλ.', 'Birinchi minimum uchun m = 1.', 'sin θ = λ/a = 5·10⁻⁷ / 2·10⁻⁵.'], answer: 'sin θ = 0,025; θ ≈ 1,43°.' },
    { id: '25.7', title: '25.7 · Difraksion panjara', question: 'Panjara davri d = 2 μm, λ = 500 nm. Birinchi tartibli maksimum burchagini toping.', steps: ['Panjara sharti: d sin φ = mλ.', 'm = 1 uchun sin φ = λ/d = 0,5/2 = 0,25.', 'φ = arcsin(0,25).'], answer: 'φ ≈ 14,5°.' },
    { id: '25.8', title: '25.8 · Bregg difraksiyasi', question: 'Kristall tekisliklari oralig‘i d = 0,2 nm, λ = 0,1 nm. Birinchi tartibli maksimum uchun θ ni toping.', steps: ['Bregg sharti: 2d sin θ = mλ.', 'm = 1: sin θ = 0,1/(2·0,2) = 0,25.', 'θ = arcsin(0,25).'], answer: 'θ ≈ 14,5°.' },
    { id: '25.9', title: '25.9 · Panjaraning ajrata olish qobiliyati', question: 'Difraksion panjarada N = 600 ta yoritilgan tirqish va m = 2 tartib mavjud. R ni toping.', steps: ['Ajrata olish qobiliyati: R = mN.', 'R = 2·600.'], answer: 'R = 1200.' }
  ]
};

function renderProblem(problem: typeof PHYSICS_25.problems[number]): string {
  return '<article class="card il-problem"><h4>' + esc(problem.title) + '</h4><p>' + esc(problem.question) + '</p><button type="button" class="btn btn-sm" data-solution-toggle="' + esc(problem.id) + '">Yechim va javobni ko‘rish</button><div class="il-solution hidden" id="solution-' + esc(problem.id) + '"><ol>' + problem.steps.map((step) => '<li>' + esc(step) + '</li>').join('') + '</ol><b>' + esc(problem.answer) + '</b></div></article>';
}

export async function registerInteractiveLessonRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;
  app.get('/interactive-lessons', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const canView = ['talaba', 'oqituvchi', 'tyutor', 'dekan', 'dekan_orinbosari', 'kafedra_mudiri', 'rektor', 'prorektor', 'admin', 'superadmin'].includes(user.primaryRole)
      || user.permissions.has('library.view') || user.permissions.has('live.join') || user.permissions.has('live.host');
    if (!canView) return reply.code(403).send('Interaktiv ma’ruzalarga kirish uchun ruxsat yo‘q');

    const topicsHtml = PHYSICS_25.topics.map((topic) =>
      '<details class="card il-topic" id="' + esc(topic.id) + '"><summary><b>' + esc(topic.title) + '</b></summary><p>' + esc(topic.summary) + '</p><ul>' +
      topic.points.map((point) => '<li>' + esc(point) + '</li>').join('') +
      '</ul>' + (topic.formula ? '<div class="il-formula">' + esc(topic.formula) + '</div>' : '') + '</details>'
    ).join('');

    const controlHtml = PHYSICS_25.control.map((question, i) => '<li>' + (i + 1) + '. ' + esc(question) + '</li>').join('');
    const problemsHtml = PHYSICS_25.problems.map(renderProblem).join('');

    const quiz = [
      ['Yorug‘lik vakuumda qanday tezlikda tarqaladi?', ['3·10⁶ m/s', '3·10⁸ m/s', '3·10¹⁰ m/s', '1,5·10⁸ m/s'], 1],
      ['Snell qonuni qaysi ifoda bilan yoziladi?', ['n₁ sin α = n₂ sin β', 'n₁ cos α = n₂ cos β', 'α = β har doim', 'n = v/c'], 0],
      ['Kogerent to‘lqinlar uchun nima o‘zgarmas bo‘lishi kerak?', ['Amplituda', 'Fazalar farqi', 'Tezlik', 'Intensivlik'], 1],
      ['Intensivlik amplitudaga qanday bog‘liq?', ['I ∝ A', 'I ∝ A²', 'I ∝ 1/A', 'Bog‘liq emas'], 1],
      ['Yung tajribasida manbalar qanday bo‘lishi kerak?', ['Kogerent', 'Faqat oq yorug‘lik', 'Turli chastotali', 'Fazasi tasodifiy'], 0],
      ['Yung tajribasidagi polosa kengligi formulasi?', ['dλ/L', 'Lλ/d', 'Ld/λ', 'λ/(Ld)'], 1],
      ['Interferension maksimum sharti?', ['Δ=(m+1/2)λ', 'Δ=mλ', 'Δ=λ/4', 'Δ=0 doim'], 1],
      ['Interferension minimum sharti?', ['Δ=mλ', 'Δ=(m+1/2)λ', 'Δ=2mλ', 'Δ=d'], 1],
      ['Nuqtaviy manba intensivligi masofaga qanday bog‘liq?', ['I∝r²', 'I∝1/r²', 'I∝r', 'I o‘zgarmaydi'], 1],
      ['Nyuton halqalari qayerda kuzatiladi?', ['Yupqa qatlamda', 'Faqat vakuumda', 'Panjara ichida', 'Magnit maydonda'], 0],
      ['Interferometr nimani o‘lchashga sezgir?', ['Juda kichik optik yo‘l farqini', 'Faqat massani', 'Faqat haroratni', 'Elektr qarshiligini'], 0],
      ['Difraksiya qachon yaqqol ko‘rinadi?', ['Tirqish ≫ λ', 'Tirqish λ bilan taqqoslanadigan bo‘lsa', 'Faqat c=0 bo‘lsa', 'Faqat vakuumda'], 1],
      ['Difraksion panjara maksimum sharti?', ['d sin φ=mλ', 'd cos φ=mλ', '2d sin φ=λ', 'a sin φ=0'], 0],
      ['Panjara ajrata olish qobiliyati?', ['R=N/m', 'R=mN', 'R=λN', 'R=dN'], 1],
      ['Bregg formulasi?', ['d sin θ=mλ', '2d sin θ=mλ', '2n t=λ/4', 'n=c/v'], 1],
      ['Golografiya nimani qayd etadi?', ['Faqat intensivlikni', 'To‘lqinning amplitudasi va fazasi haqidagi axborotni', 'Faqat rangni', 'Faqat chastotani'], 1],
      ['Bir qatlamli antirefleks qoplamada odatiy optik qalinlik?', ['λ/2', 'λ/4', 'λ', '2λ'], 1],
      ['Rentgen difraksiyasi nimani o‘rganishda qo‘llanadi?', ['Kristall tuzilishini', 'Faqat suyuqlik rangini', 'Tovush tezligini', 'Elektr zaryadini'], 0],
      ['Michelson interferometrida ko‘zgu Δl ga siljisa optik yo‘l farqi qancha o‘zgaradi?', ['Δl', '2Δl', 'Δl/2', '4Δl'], 1],
      ['Panjara tirqishlari N ko‘payishi nimani oshiradi?', ['Ajrata olish qobiliyatini', 'Yorug‘lik tezligini', 'To‘lqin uzunligini', 'Sindirish ko‘rsatkichini'], 0]
    ];

    const quizHtml = quiz.map((item, i) => '<fieldset class="il-question" data-correct="' + item[2] + '"><legend>' + (i + 1) + '. ' + esc(String(item[0])) + '</legend>' +
      (item[1] as string[]).map((option, j) => '<label class="il-option"><input type="radio" name="quiz-' + i + '" value="' + j + '"><span>' + esc(option) + '</span></label>').join('') +
      '<small class="il-feedback" aria-live="polite"></small></fieldset>'
    ).join('');

    const bodyHtml = '<div class="hero-banner il-hero"><div><span class="badge badge-teal">Interaktiv Smartboard · 25-bob</span><h2>' + esc(PHYSICS_25.title) + '</h2><p class="section-sub">' + esc(PHYSICS_25.subtitle) + '</p><p>Bu bo‘lim platformaga kirgan talabalar va xodimlar uchun ochiq. O‘qituvchi auditoriyada katta ekranda namoyish qilishi, talabalar esa shaxsiy kabinetidan foydalanishi mumkin.</p></div><div class="il-tools"><button class="btn btn-sm" id="il-theme" type="button">◐ Mavzu</button><button class="btn btn-sm" id="il-marker" type="button">✎ Marker</button><button class="btn btn-sm btn-teal" id="il-fullscreen" type="button">⛶ To‘liq ekran</button></div></div>' +
      '<div id="il-presentation" class="il-presentation"><div class="il-layout"><nav class="il-toc"><b>Dars rejasi</b><a href="#il-overview">Kirish</a>' +
      PHYSICS_25.topics.map((t) => '<a href="#' + esc(t.id) + '">' + esc(t.title) + '</a>').join('') +
      '<a href="#il-sim-young">Yung simulyatori</a><a href="#il-sim-grating">Difraksion panjara</a><a href="#il-lab">L6 laboratoriya</a><a href="#il-problems">Masalalar</a><a href="#il-control">Nazorat savollari</a><a href="#il-quiz">20 ta tezkor test</a></nav>' +
      '<div class="il-content"><section class="card" id="il-overview"><h3>Maqsad va kutiladigan natijalar</h3><p>Ma’ruza yakunida talaba yorug‘likning to‘lqin tabiatini, interferensiya va difraksiya shartlarini tushuntiradi; Yung tajribasi, difraksion panjara va Bregg difraksiyasi bo‘yicha hisob-kitoblarni bajaradi.</p><div class="il-formula">Asosiy g‘oya: yorug‘lik to‘lqinlari superpozitsiyasi → interferensiya va difraksiya manzarasi.</div></section>' +
      topicsHtml +
      '<section class="card il-simulator" id="il-sim-young"><h3>Interaktiv simulyator 1 · Yung tajribasi</h3><p>To‘lqin uzunligi, tirqishlar masofasi va ekrangacha masofani o‘zgartiring. Rang, polosalar va intensivlik grafigi darhol qayta chiziladi.</p><div class="il-controls"><label>λ: <output id="y-lambda-out">550 nm</output><input id="y-lambda" type="range" min="380" max="760" value="550" step="5"></label><label>d: <output id="y-d-out">0,50 mm</output><input id="y-d" type="range" min="0.1" max="1.5" value="0.5" step="0.05"></label><label>L: <output id="y-L-out">2,0 m</output><input id="y-L" type="range" min="0.5" max="5" value="2" step="0.1"></label></div><div class="il-canvases"><canvas id="young-pattern" width="960" height="190" aria-label="Interferensiya polosalari"></canvas><canvas id="young-graph" width="960" height="120" aria-label="Intensivlik grafigi"></canvas></div><div class="il-result"><b>Polosa kengligi Δx:</b> <output id="y-result">2,20 mm</output><span id="y-color-label">Yashil-sariq yorug‘lik</span></div></section>' +
      '<section class="card il-simulator" id="il-sim-grating"><h3>Interaktiv simulyator 2 · Difraksion panjara</h3><div class="il-controls"><label>Panjara davri d: <output id="g-d-out">2,0 μm</output><input id="g-d" type="range" min="0.8" max="8" value="2" step="0.1"></label><label>λ: <output id="g-lambda-out">550 nm</output><input id="g-lambda" type="range" min="380" max="760" value="550" step="5"></label><label>Tirqishlar soni N: <output id="g-n-out">300</output><input id="g-n" type="range" min="20" max="1000" value="300" step="10"></label></div><label class="il-check"><input type="checkbox" id="g-white"> Oq yorug‘lik spektri</label><canvas id="grating-pattern" width="960" height="190" aria-label="Difraksion spektr"></canvas><div class="il-result"><b>Bosh maksimum:</b> <output id="g-angle">φ₁ = 16,0°</output><b>Ajrata olish qobiliyati:</b> <output id="g-resolution">R = 300</output></div></section>' +
      '<section class="card il-simulator" id="il-lab"><h3>L6 laboratoriya · Lazer va CD/DVD orqali λ ni aniqlash</h3><p>Disk izlari difraksion panjara vazifasini bajaradi. Ekrandagi markaziy maksimumdan yon maksimumgacha masofani va ekran masofasini kiriting.</p><div class="il-controls"><label>Disk turi<select id="lab-disc"><option value="1.6">CD · d = 1,60 μm</option><option value="0.74">DVD · d = 0,74 μm</option></select></label><label>Ekrangacha L (m)<input id="lab-L" type="number" min="0.1" max="10" step="0.01" value="1.5"></label><label>Maksimum siljishi x (mm)<input id="lab-x" type="number" min="1" max="1000" step="0.1" value="500"></label><label>Tartib m<input id="lab-m" type="number" min="1" max="5" step="1" value="1"></label></div><button type="button" class="btn btn-sm btn-teal" id="lab-calc">To‘lqin uzunligini hisoblash</button><div class="il-result" id="lab-result" aria-live="polite">Natija: qiymatlarni kiriting va hisoblang.</div></section>' +
      '<section id="il-problems"><h3>Namunaviy va mustaqil masalalar (25.1–25.9)</h3><p class="section-sub">Avval masalani doskada talabalar bilan yeching, keyin bosqichma-bosqich yechimni oching.</p>' + problemsHtml + '</section>' +
      '<section class="card" id="il-control"><h3>15 ta nazorat savoli</h3><ol>' + controlHtml + '</ol></section>' +
      '<section class="card" id="il-quiz"><h3>20 ta tezkor test</h3><p>Variantni belgilang. Har bir javob darhol tekshiriladi.</p><div id="il-quiz-list">' + quizHtml + '</div><div class="il-result"><b>Natija:</b> <output id="il-quiz-score">0 / 20</output><button type="button" class="btn btn-sm" id="il-quiz-reset">Testni qayta boshlash</button></div></section>' +
      '</div></div></div><canvas id="il-draw-layer" aria-label="Doska marker qatlami"></canvas>' +
      '<script src="' + bp + '/public/js/interactive-lessons.js?v=20261209a" defer></script>';
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'interactive-lessons', title: 'Interaktiv ma’ruzalar', bodyHtml });
  });
}
