import type { AuthUser } from '../auth/session.js';
import type { RoleCode } from '../security/rbac.js';
export interface NavItem { href: string; label: string; ico: string; key: string; perm?: string }
export interface NavGroup { title: string; items: NavItem[] }
interface Workbench { title: string; summary: string; keys: readonly string[] }
const WORKBENCH: Record<RoleCode, Workbench> = {
  talaba: { title:'Bugun nima qilaman?',summary:'Jadvalni oching, darsga kiring yoki topshirig‘ingizni tekshiring.',keys:['schedule','live','courses','grades'] },
  oqituvchi: { title:'Bugungi darslarim',summary:'Darsni boshlang, davomatni tekshiring va jurnalni to‘ldiring.',keys:['live','attendance','grades','schedule'] },
  tyutor: { title:'Guruhlar bo‘yicha ishlar',summary:'Davomat, talaba murojaatlari va xizmat topshiriqlarini tekshiring.',keys:['attendance','comm','tasks','schedule'] },
  kafedra_mudiri: { title:'Kafedra darslari',summary:'Vakolatingizdagi darslar ijrosi, jadval va o‘qituvchilarni ko‘ring.',keys:['rector','schedule','directory','exams'] },
  dekan: { title:'Fakultet holati',summary:'Darslar ijrosi va guruhlar davomatini bir joydan tekshiring.',keys:['rector','attendance','schedule','tasks'] },
  dekan_orinbosari: { title:'Fakultetning kundalik ishlari',summary:'Bugungi jadval, davomat va talaba murojaatlarini tekshiring.',keys:['schedule','attendance','comm','rector'] },
  prorektor: { title:'O‘quv jarayoni ijrosi',summary:'Jadvaldagi darslar va nazorat ishlari holatini ko‘ring.',keys:['rector','schedule','exams','tasks'] },
  rektor: { title:'Universitet bo‘yicha nazorat',summary:'Darslar ijrosini ko‘ring, kerakli bo‘limga o‘ting va topshiriqlarni kuzating.',keys:['rector','tasks','directory','monitoring'] },
  kutubxonachi: { title:'Elektron kutubxona fondi',summary:'Resurslar fondi va xizmat topshiriqlariga tez o‘ting.',keys:['library','tasks','comm','schedule'] },
  texnik_xodim: { title:'Xizmatlar holati',summary:'Nosozliklar va xizmat topshiriqlarini tekshiring.',keys:['monitoring','bugs','tasks','schedule'] },
  admin: { title:'Akademik tizim boshqaruvi',summary:'Guruhlar, jadval va importni boshqaring; tizim holatini alohida ko‘ring.',keys:['manage','admin','tasks','monitoring'] },
  superadmin: { title:'Tizim va kirish huquqlari',summary:'Texnik holat, foydalanuvchilar va boshqaruv sozlamalariga tez o‘ting.',keys:['monitoring','manage','admin','profile'] }
};
type RoleContext = Pick<AuthUser,'actualRole'|'primaryRole'|'isPreviewRole'>;
export function roleWorkbench(user: RoleContext, groups: readonly NavGroup[]) {
  const items = groups.flatMap(g=>g.items);
  const actual = user.actualRole && user.actualRole===user.primaryRole && !user.isPreviewRole ? user.actualRole : '';
  const plan = Object.hasOwn(WORKBENCH,actual) ? WORKBENCH[actual as RoleCode] : undefined;
  if (!plan) return null;
  const byKey = new Map(items.map(i=>[i.key,i]));
  const links = plan.keys.flatMap(k=>byKey.has(k)?[byKey.get(k)!]:[]).slice(0,3);
  return links.length ? { ...plan, links } : null;
}
export function compactNavigation(user: RoleContext, groups: readonly NavGroup[]) {
  const shortcuts = roleWorkbench(user,groups)?.links ?? [];
  if(!shortcuts.length) return [...groups];
  const pinned=new Set(shortcuts.map(i=>i.key));
  const home=groups.flatMap(g=>g.items).find(i=>i.key==='home');
  if(home)pinned.add(home.key);
  return [{title:'Tezkor kirish',items:[...(home?[home]:[]),...shortcuts]},
    ...groups.map(g=>({title:g.title==='Bosh sahifa'?'Umumiy':g.title,items:g.items.filter(i=>!pinned.has(i.key))})).filter(g=>g.items.length)];
}
