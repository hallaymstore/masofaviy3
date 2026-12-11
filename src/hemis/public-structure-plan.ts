export interface PublicProgram {
  id: string | number; code: string; name: string; degree: string;
  facultyId: string | number | null; facultyCode: string; facultyName: string;
}
export type PublicFaculty = { key: string; sourceCode: string; name: string; aliases: string[] };
export type SafeProgram = { key: string; code: string; name: string; degree: 'bachelor'|'master'|'doctorate'; facultyKey: string };
const ident = (x: unknown): string => { const s=String(x??'').trim();return /^[0-9A-Za-z][0-9A-Za-z._/-]{0,79}$/.test(s)?s:'' };
export const matchName = (x: string) => x.normalize('NFKC').toLowerCase().replace(/[’‘ʻ']/g,"'").replace(/\s+/g,' ').trim();
export const programPair = (code: string, degree: string) => JSON.stringify([code.trim().toLowerCase(),degree]);
function degreeOf(x: string): SafeProgram['degree'] | null {
  const s=String(x).toLowerCase();
  if(s.includes('magistr')||s.includes('master'))return 'master';
  if(s.includes('bakalavr')||s.includes('bachelor'))return 'bachelor';
  if(s.includes('doktor')||s.includes('doctor'))return 'doctorate';
  return null
}
export function planPublicStructure(rows: PublicProgram[]) {
  const facultyMap=new Map<string,PublicFaculty>(), badFaculties=new Set<string>();
  const candidates:SafeProgram[]=[], counts=new Map<string,number>(), ids=new Map<string,number>();
  let invalid=0;
  for(const r of rows){
    const facultyId=ident(r.facultyId),sourceCode=ident(r.facultyCode),name=String(r.facultyName??'').trim();
    const fk=facultyId?'hemis-fac-'+facultyId:'';
    if(fk&&name&&name.length<=180){
      const p=facultyMap.get(fk);
      if(p&&(matchName(p.name)!==matchName(name)||(sourceCode&&p.sourceCode&&sourceCode!==p.sourceCode)))badFaculties.add(fk);
      if(!p||(!p.sourceCode&&sourceCode))facultyMap.set(fk,{key:fk,sourceCode,name,aliases:[fk,...(sourceCode?[sourceCode,'hemis-fac-'+sourceCode]:[])]});
    }
    const rawId=ident(r.id),code=ident(r.code),pname=String(r.name??'').trim(),degree=degreeOf(r.degree);
    // Count namespace collisions even if one row cannot otherwise be imported.
    const pair=code&&degree?programPair(code,degree):'';
    if(pair)counts.set(pair,(counts.get(pair)??0)+1);
    if(rawId)ids.set(rawId,(ids.get(rawId)??0)+1);
    if(!rawId||!code||!pname||pname.length>180||!degree||!fk||!name||name.length>180){invalid++;continue}
    candidates.push({key:'hemis-prog-'+rawId,code,name:pname,degree,facultyKey:fk});
  }
  const faculties=[...facultyMap.values()].filter(f=>!badFaculties.has(f.key));
  const programs=candidates.filter(p=>!badFaculties.has(p.facultyKey)&&counts.get(programPair(p.code,p.degree))===1&&ids.get(p.key.slice('hemis-prog-'.length))===1);
  return {faculties,programs,skippedSource:rows.length-programs.length,invalidSource:invalid,ambiguousFaculties:badFaculties.size};
}
