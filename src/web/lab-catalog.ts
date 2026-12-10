import { EDU_LAB_ENTRIES, type EduLabId } from './edu-labs-data.js';
import { PHYSICS_UZ_DATA } from './physics-uz-data.js';
import { TOPIC_SIMULATIONS } from './topic-simulation-registry.js';

export const LAB_CATEGORIES = {
  fizika: 'Fizika',
  kimyo: 'Kimyo',
  geometriya: 'Geometriya',
  matematika: 'Matematika',
  astronomiya: 'Astronomiya',
  'yer-fanlari': 'Yer fanlari',
  boshqa: 'Boshqa',
} as const;

export type LabCategory = keyof typeof LAB_CATEGORIES;
type TopicLabKind = 'interference' | 'market-equilibrium' | 'keynesian-cross' | 'sampling-mean';
export type PhysicsActivity = (typeof PHYSICS_UZ_DATA)[number];
export type LabId = EduLabId | PhysicsActivity['id'] | TopicLabKind | 'circuit-bench' | 'ph-indicator' | 'triangle-angles' | 'chem-elements' | 'chem-molecules' | 'chem-polarity' | 'chem-density' | 'physics-snells-law' | 'physics-hookes-law' | 'chem-colorimetry' | 'chem-calorimetry' | 'chem-molecule-gallery';
export type LabEntry = {
  id: LabId;
  title: string;
  subject: LabCategory;
  description: string;
  search: string;
  steps: readonly string[];
  pilot: boolean;
  physics?: PhysicsActivity;
};
const topic = (id: TopicLabKind, subject: LabCategory, search: string, steps: readonly string[]): LabEntry => ({
  id, subject, search, steps, title: TOPIC_SIMULATIONS[id].title, description: TOPIC_SIMULATIONS[id].description, pilot: false,
});

export const LAB_ENTRIES: readonly LabEntry[] = [
  {
    id: 'circuit-bench', title: 'Elektr zanjiri stendi', subject: 'fizika', pilot: true,
    description: 'Oddiy elektr zanjirida kuchlanish, qarshilik va tok orasidagi bog‘lanishni virtual qurilmada tekshiring.',
    search: 'fizika elektr zanjir tok qarshilik kuchlanish om qonuni circuit voltmetr ampermetr rezistor',
    steps: ['Zanjir sozlamalarini tekshiring.', 'Bitta qiymatni o‘zgartirib, tok va o‘lchov natijasini taqqoslang.', 'Natijani Om qonuni bilan izohlang.'],
  },
  {
    id: 'physics-snells-law', title: 'Snell qonuni: yorug‘lik sinishi', subject: 'fizika', pilot: false,
    description: 'Tushish burchagi va muhitlarni almashtirib nur sinishi, qaytishi va kritik burchakni tekshiring.',
    search: 'fizika optika snell nur sinishi yorug‘lik suv shisha kritik burchak to‘la ichki qaytish',
    steps: ['Havodan suvga o‘tayotgan nurni kuzating.', 'Muhitlarni almashtiring.', 'Tushish burchagini kattalashtirib to‘la ichki qaytishni toping.'],
  },
  {
    id: 'physics-hookes-law', title: 'Guk qonuni: prujina cho‘zilishi', subject: 'fizika', pilot: false,
    description: 'Massani va prujina bikrligini o‘zgartirib, statik muvozanatda cho‘zilish qancha bo‘lishini o‘lchang.',
    search: 'fizika mexanika elastiklik prujina guk hooke qonuni bikrlik massa cho‘zilish',
    steps: ['Bikrlik o‘zgarmas holda massani oshiring.', 'Massani o‘zgartirmay bikrlikni oshiring.', 'Ko‘rsatkichni Δx = mg/k bilan solishtiring.'],
  },
  topic('interference', 'fizika', 'optika fizika interferensiya yung tirqish polosa to‘lqin lazer nur',
    ['Bitta parametrni o‘zgartiring.', 'Ekrandagi polosa oralig‘ini qayd eting.', 'Boshqa parametrni o‘zgartirib natijalarni taqqoslang.']),
  {
    id: 'ph-indicator', title: 'pH va universal indikator', subject: 'kimyo', pilot: false,
    description: 'Virtual eritmaning pH qiymatini o‘zgartirib, indikator rangiga va kislotalik darajasiga qanday ta’sir qilishini kuzating.',
    search: 'kimyo ph pi ash kislota ishqor neytral universal indikator eritma lakmus rang',
    steps: ['Virtual eritma yoki pH qiymatini tanlang.', 'Indikator rangini kuzating.', 'Natijani kislotali, neytral yoki ishqoriy deb tasniflang.'],
  },
  {
    id: 'chem-elements', title: 'Davriy jadval: 118 element va atom modeli', subject: 'kimyo', pilot: false,
    description: 'Elementni toping va elektron qobiqlarini 2D yoki aylantiriladigan 3D modelda solishtiring.', search: 'kimyo atom davriy jadval element proton elektron qobiq mendeleyev 118 uglerod kislorod vodorod natriy geliy temir oltin',
    steps: ['Vodorod va kislorodni navbat bilan tanlang.', 'Protonlar soni va elektron qobiqlarini solishtiring.', '3D modelni aylantiring.'],
  },
  {
    id: 'chem-molecules', title: 'Molekulalar va bog‘lanish burchaklari', subject: 'kimyo', pilot: false,
    description: 'Suv, karbonat angidrid, metan va ammiakning fazoviy shaklini tekshiring.', search: 'kimyo molekula vodorod suv h2o karbonat angidrid co2 metan ch4 ammiak nh3 kovalent bog‘lanish burchak geometriya',
    steps: ['Suv va karbonat angidridni tanlang.', 'Bog‘lanish burchaklarini solishtiring.', 'Metan va ammiak uchun 3D modelni aylantiring.'],
  },
  {
    id: 'chem-polarity', title: 'Qutblilik va eruvchanlik', subject: 'kimyo', pilot: false,
    description: 'Suv yoki moyda tuz, shakar va moyning tarqalishini zarracha modelida solishtiring.', search: 'kimyo kutblilik eruvchanlik eritma suv moy tuz shakar ion qutbli apolyar',
    steps: ['Suv va osh tuzini tanlang.', 'Shakarni tanlab, molekulalar butun qolishini solishtiring.', 'Moy va suvning qatlamlarini 2D va 3D da ko‘ring.'],
  },
  {
    id: 'chem-density', title: 'Zichlik: suzish va cho‘kish', subject: 'kimyo', pilot: false,
    description: 'Jismning massasini va hajmini o‘zgartirib suvda suzishi yoki cho‘kishini tekshiring.', search: 'kimyo zichlik massa hajm suv suzish cho‘kish arximed laboratoriya o‘lchov',
    steps: ['Hajm o‘zgarmagan holda massani oshiring.', 'Zichlik suvnikidan kichik, teng va katta holatlarni solishtiring.', '2D va 3D natijalarini tekshiring.'],
  },
  {
    id: 'chem-calorimetry', title: 'Kalorimetriya: suvning issiqlik muvozanati', subject: 'kimyo', pilot: false,
    description: 'Virtual iliq va sovuq suvning massasini hamda haroratini o‘zgartiring. Issiqlik muvozanatini tekshiring va natijani daftarga yozing.',
    search: 'kimyo fizika kalorimetr issiqlik energiya harorat suv kalorimetriya',
    steps: ['Ikki suv namunasini tanlang.', 'Muvozanat haroratini oldindan taxmin qiling.', 'Modelni yuriting va natijani taqqoslang.'],
  },
  {
    id: 'chem-colorimetry', title: 'Kolorimetriya: suyultirish va yorug‘likning yutilishi', subject: 'kimyo', pilot: false,
    description: 'Virtual rangli eritmada suyultirishning nur yutilishi va absorbansga ta’sirini kuzating.',
    search: 'kimyo kolorimetr absorbans yoruglik optik konsentratsiya suyultirish beer lambert kolorimetriya',
    steps: ['Modeldagi bo‘yoq konsentratsiyasini o‘zgartiring.', 'Suyultirishdan oldingi va keyingi absorbansni solishtiring.', 'Natijani tajriba daftariga yozing.'],
  },
  {
    id: 'chem-molecule-gallery', title: 'Molekulalar galereyasi: ValenceLab', subject: 'kimyo', pilot: false,
    description: '13 ta tanish molekulaning bog‘larini ko‘ring, atomlar orasidagi masofani o‘lchang va modellarni 3D da aylantiring.',
    search: 'kimyo valence suv azot kislorod glyukoza fruktoza vitamin molekula atom 2d 3d angstrom',
    steps: ['Suv molekulasini tanlang.', 'Ikki atomni belgilab masofani o‘lchang.', 'Boshqa molekula bilan shakl va bog‘larni solishtiring.'],
  },
  ...EDU_LAB_ENTRIES,
  {
    id: 'triangle-angles', title: 'Uchburchak burchaklari', subject: 'geometriya', pilot: true,
    description: 'Uchlarni siljitib, uchburchak shakli o‘zgarganda ichki burchaklar yig‘indisini tekshiring.',
    search: 'geometriya matematika uchburchak uchta burchak ichki yig‘indi gradus triangle',
    steps: ['Uchburchak uchlaridan birini siljiting.', 'Ichki burchaklar qanday o‘zgarganini ko‘ring.', 'Yig‘indini Yevklid geometriyasidagi 180° bilan solishtiring.'],
  },
  ...PHYSICS_UZ_DATA.map(physics => ({
    id: physics.id, title: physics.title, subject: 'fizika' as const, description: physics.description,
    search: physics.search + ' ' + physics.description + ' ' + physics.steps.join(' '), steps: physics.steps, pilot: false, physics,
  })),
  topic('market-equilibrium', 'boshqa', 'iqtisod moliya talab taklif muvozanat narx bozor mikroiqtisodiyot',
    ['Talab yoki taklif parametrini o‘zgartiring.', 'Muvozanat narxi va miqdorini solishtiring.', 'Tanqislik va ortiqchalikka misol toping.']),
  topic('keynesian-cross', 'boshqa', 'makroiqtisodiyot keyns xoch xarajat daromad multiplikator iste’mol',
    ['Avtonom xarajatni o‘zgartiring.', 'Muvozanat daromadi qayerga siljishini kuzating.', 'Iste’molga moyillik natijani qanday o‘zgartirishini izohlang.']),
  topic('sampling-mean', 'boshqa', 'statistika ehtimollik tanlama o‘rtacha namuna taqsimot',
    ['Kichik tanlama oling va o‘rtachani qayd eting.', 'Tanlama hajmini oshirib, bir necha marta takrorlang.', 'Natijalarni nazariy o‘rtacha bilan solishtiring.']),
];

/** Only catalogued IDs can enter the isolated simulator frame. */
export function labFramePath(entry: LabEntry): string {
  return (entry.physics ? '/lab/physics/' : '/lab/sim/') + encodeURIComponent(entry.id);
}

export function labCategory(value: unknown): LabCategory | 'all' {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LAB_CATEGORIES, value) ? value as LabCategory : 'all';
}

export function labEntry(value: unknown): LabEntry | undefined {
  return typeof value === 'string' ? LAB_ENTRIES.find(e => e.id === value) : undefined;
}

const labRoles = new Set(['talaba', 'oqituvchi', 'tyutor', 'dekan', 'dekan_orinbosari', 'kafedra_mudiri', 'rektor', 'prorektor', 'admin', 'superadmin']);
export function mayOpenLab(user: {primaryRole: string; permissions: ReadonlySet<string>}): boolean {
  return labRoles.has(user.primaryRole) || ['library.view','live.join','live.host'].some(permission => user.permissions.has(permission));
}

export function normalizeLabSearch(value: string): string {
  return value.toLowerCase().replace(/[\u0027\u0060\u2018\u2019\u02BB\u02BC\u201B]/g, '').replace(/[^a-zа-яёқғҳў0-9]+/g, ' ').trim();
}

export function labSearchMatches(entry: LabEntry, category: LabCategory | 'all', raw: string): boolean {
  const text = normalizeLabSearch(entry.title + ' ' + LAB_CATEGORIES[entry.subject] + ' ' + entry.search);
  return (category === 'all' || entry.subject === category) && normalizeLabSearch(raw).split(' ').every(token => text.includes(token));
}
