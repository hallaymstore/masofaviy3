import test from 'node:test';
import assert from 'node:assert/strict';
import { planPublicStructure } from '../hemis/public-structure-plan.js';

const a={id:1,code:'60410100',name:'Sinov iqtisod',degree:'Bakalavr',facultyId:11,facultyCode:'538-100',facultyName:'Sinov fakultet'};
test('source collisions are skipped, without losing independent faculties',()=>{
 const b={...a,id:2,facultyId:12,facultyCode:'538-101',facultyName:'Boshqa fakultet'};
 const c={...a,id:3,code:'60410200'};
 const out=planPublicStructure([a,b,c]);
 assert.equal(out.faculties.length,2);
 assert.deepEqual(out.programs.map(x=>x.key),['hemis-prog-3']);
 assert.equal(out.skippedSource,2);
});
test('missing faculty cannot suppress an ambiguous code collision',()=>{
 const out=planPublicStructure([a,{...a,id:2,facultyId:null,facultyName:''}]);
 assert.equal(out.programs.length,0);
 assert.equal(out.invalidSource,1);
});
test('conflicting faculty IDs and unknown degrees are not inferred',()=>{
 const out=planPublicStructure([a,{...a,id:2,code:'OTHER',facultyName:'Noto‘g‘ri nom'},{...a,id:3,code:'UNKNOWN',degree:'',facultyId:50}]);
 assert.equal(out.ambiguousFaculties,1);
 assert.equal(out.programs.length,0);
 assert.equal(out.faculties.length,1);
});
