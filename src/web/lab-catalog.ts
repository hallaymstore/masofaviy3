import { PHYSICS_UZ_DATA } from './physics-uz-data.js';
import { TOPIC_SIMULATIONS } from './topic-simulation-registry.js';

export const LAB_CATEGORIES = {
  fizika: 'Fizika',
  kimyo: 'Kimyo',
  geometriya: 'Geometriya',
  boshqa: 'Boshqa',
} as const;

export type LabCategory = keyof typeof LAB_CATEGORIES;
type TopicLabKind = 'interference' | 'market-equilibrium' | 'keynesian-cross' | 'sampling-mean';
export type PhysicsActivity = (typeof PHYSICS_UZ_DATA)[number];
export type LabId = PhysicsActivity['id'] | TopicLabKind | 'circuit-bench' | 'ph-indicator' | 'triangle-angles';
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
  topic('interference', 'fizika', 'optika fizika interferensiya yung tirqish polosa to‘lqin lazer nur',
    ['Bitta parametrni o‘zgartiring.', 'Ekrandagi polosa oralig‘ini qayd eting.', 'Boshqa parametrni o‘zgartirib natijalarni taqqoslang.']),
  {
    id: 'ph-indicator', title: 'pH va universal indikator', subject: 'kimyo', pilot: true,
    description: 'Virtual eritmaning pH qiymatini o‘zgartirib, indikator rangiga va kislotalik darajasiga qanday ta’sir qilishini kuzating.',
    search: 'kimyo ph pi ash kislota ishqor neytral universal indikator eritma lakmus rang',
    steps: ['Virtual eritma yoki pH qiymatini tanlang.', 'Indikator rangini kuzating.', 'Natijani kislotali, neytral yoki ishqoriy deb tasniflang.'],
  },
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
