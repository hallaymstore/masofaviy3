import assert from 'node:assert/strict';
import test from 'node:test';
import { isLiveRoomHost, livePhase, liveScope, mayJoinLiveRoom, maySeeLiveRoom, type LiveActor, type LiveRoomAccess } from '../media/room-window.js';
function user(id:number, role:string, groupId:number|null, extra:Partial<LiveActor>={}):LiveActor {
  return {id,primaryRole:role,actualRole:role,groupId,isPreviewRole:false,permissions:new Set(),...extra};
}
const slot:LiveRoomAccess={host_user_id:'4',group_id:'1',schedule_id:3,status:'waiting',scheduled_start_at:'2026-12-14T08:30:00+05:00',scheduled_end_at:'2026-12-14T09:50:00+05:00'};
const start=Date.parse('2026-12-14T03:30:00Z'), end=Date.parse('2026-12-14T04:50:00Z');
const own=user(10,'talaba',1), other=user(11,'talaba',2), teacher=user(4,'oqituvchi',null);
test('own group only; ambiguous identity or missing group fails closed',()=>{
 assert(maySeeLiveRoom(own,slot)); assert(!maySeeLiveRoom(other,slot));
 assert(!maySeeLiveRoom(user(12,'talaba',null),slot));
 assert(!maySeeLiveRoom(user(4,'oqituvchi',null,{isPreviewRole:true}),slot));
 assert.equal(liveScope(user(10,'talaba',1,{actualRole:'admin'})).userId,null);
 assert(!maySeeLiveRoom(user(8,'talaba',1),{...slot,group_id:null}));
});
test('schedule opens for host at precise Tashkent boundary, not for students until host joins',()=>{
 assert.equal(livePhase(slot,start-1),'waiting');assert(!mayJoinLiveRoom(teacher,slot,start-1));
 assert.equal(livePhase(slot,start),'ready');assert(mayJoinLiveRoom(teacher,slot,start));
 assert(!mayJoinLiveRoom(own,slot,start));
 assert(mayJoinLiveRoom(own,{...slot,status:'active'},start));
 assert(!mayJoinLiveRoom(other,{...slot,status:'active'},start));
});
test('server refuses new joins at end, before start and if slot timestamps are missing',()=>{
 const a={...slot,status:'active'};
 assert(!mayJoinLiveRoom(own,a,start-1)); assert(mayJoinLiveRoom(own,a,end-1));
 assert(!mayJoinLiveRoom(own,a,end)); assert(!mayJoinLiveRoom(teacher,a,end));
 assert(!mayJoinLiveRoom(own,{...a,scheduled_start_at:null},start));
 assert(!mayJoinLiveRoom(own,{...a,status:'ended'},start));
});
test('role grants cannot act as the scheduled host',()=>{
 const admin=user(8,'superadmin',null,{permissions:new Set(['admin.dashboard','live.host'])});
 assert(maySeeLiveRoom(admin,slot));assert(!isLiveRoomHost(admin,slot));assert(!mayJoinLiveRoom(admin,slot,start));
 const unrelated=user(7,'oqituvchi',null,{permissions:new Set(['live.host'])});
 assert(!mayJoinLiveRoom(unrelated,{...slot,status:'active'},start));
});
