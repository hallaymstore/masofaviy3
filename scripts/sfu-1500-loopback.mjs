#!/usr/bin/env node
// Isolated SFU capacity calibration. Binds only 127.0.0.1. No LMS URL, login, WebRTC/TURN, or production traffic.
import dgram from 'node:dgram';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { createWorker } from 'mediasoup';

const seconds=Number(process.argv[2]??12), count=Number(process.argv[3]??2), mode=String(process.argv[4]??'stage'), rooms=Number(process.argv[5]??50);
if(!Number.isInteger(seconds)||seconds<3||seconds>4800||!Number.isInteger(count)||count<1||count>2||!['stage','gallery'].includes(mode)||!Number.isInteger(rooms)||rooms<1||rooms>50)throw Error('Usage: node sfu-1500-loopback.mjs [3–4800 seconds] [1–2 workers] [stage|gallery] [1–50 rooms]');
const schedule=Array(rooms).fill(30);
const tracks = [
  { kind:'audio', mimeType:'audio/opus', clockRate:48000, payloadType:111, channels:2, bytes:60, delta:960, period:20 },
  { kind:'video', mimeType:'video/VP8', clockRate:90000, payloadType:96, bytes:600, delta:1800, period:20 }
];
const codecs=tracks.map(({kind,mimeType,clockRate,channels})=>({kind,mimeType,clockRate,...(channels?{channels}:{})}));
const sender = dgram.createSocket('udp4');
const sink = dgram.createSocket({type:'udp4',recvBufferSize:4_194_304});
const state=[];
let incomingPackets=0, incomingBytes=0, packets=0, sendErrors=0;
let timer;
const ready = once(sink,'listening');
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
function rtp(track,ssrc){
 const b=Buffer.alloc(track.bytes);
 b[0]=0x80; b[1]=0x80|track.payloadType; b.writeUInt32BE(ssrc,8);
 if(track.kind==='video'){b[12]=0x10;b[13]=0x10;b[16]=0x9d;b[17]=0x01;b[18]=0x2a;b[19]=0x10;b[21]=0x10;}
 else {b[12]=0xf8;b[13]=0xff;b[14]=0xfe;}
 return b;
}
const localhost='127.0.0.1';
// Different ports are self-selected by the operating system and never leave loopback.
sink.on('message',msg=>{if(msg.length>=12 && (msg[0]&0xc0)===0x80 && (msg[1]<192 || msg[1]>223)){incomingPackets++;incomingBytes+=msg.length;}});
try{
 sink.bind(0,localhost);await ready;
 for(let j=0;j<count;j++)state.push({worker:await createWorker({logLevel:'error'}),viewers:0,streams:[]});
 for(const [i,n] of schedule.entries()){
  const slot=[...state].sort((a,b)=>a.viewers-b.viewers)[0];slot.viewers+=n;
  const router=await slot.worker.createRouter({mediaCodecs:codecs});
  const upstream=await router.createPlainTransport({listenInfo:{protocol:'udp',ip:localhost},rtcpMux:true,comedia:true});
  const publishers=[];
  for(let k=0;k<3;k++){
   const group=[];
   for(const [j,t] of tracks.entries()){
    const ssrc=100_000+i*10+k*2+j;
    const producer=await upstream.produce({kind:t.kind,rtpParameters:{codecs:[{mimeType:t.mimeType,payloadType:t.payloadType,clockRate:t.clockRate,...(t.channels?{channels:t.channels}:{})}],encodings:[{ssrc}]}});
    const stream={...t,port:upstream.tuple.localPort,seq:0,stamp:0,b:rtp(t,ssrc),next:0,sent:0,fanout:0};
    slot.streams.push(stream);group.push({producer,stream});
   }
   publishers.push(group);
  }
  for(let j=0;j<n;j++){
   const t=await router.createPlainTransport({listenInfo:{protocol:'udp',ip:localhost},rtcpMux:true,comedia:false});
   await t.connect({ip:localhost,port:sink.address().port});
   const view=mode==='gallery'?publishers.filter((_p,k)=>k!==j):[publishers[j===0?1:0]];
   for(const {producer,stream} of view.flat()){await t.consume({producerId:producer.id,rtpCapabilities:router.rtpCapabilities,paused:false});stream.fanout++;}
  }
 }
 const streams=state.flatMap(s=>s.streams);
 const t0=performance.now();
 for(const s of streams)s.next=t0;
 timer=setInterval(()=>{
  const now=performance.now();
  for(const s of streams){
   if(now<s.next)continue;
   s.next+=s.period;if(s.next<now-50)s.next=now+s.period;
   const b=Buffer.from(s.b);
   b.writeUInt16BE(s.seq++&65535,2);b.writeUInt32BE(s.stamp>>>0,4);s.stamp+=s.delta;
   sender.send(b,s.port,localhost,e=>{if(e)sendErrors++;});packets++;s.sent++;
  }
 },2);
 await delay(1500);
 const base=await Promise.all(state.map(s=>s.worker.getResourceUsage()));
 const expected=()=>streams.reduce((sum,s)=>sum+s.sent*s.fanout,0);
 const expected0=expected(),p0=incomingPackets,b0=incomingBytes,o0=packets,start=performance.now();
 await delay(seconds*1000);
 const elapsed=(performance.now()-start)/1000;
 const end=await Promise.all(state.map(s=>s.worker.getResourceUsage()));
 const received=incomingPackets-p0,expectedPackets=expected()-expected0;
 const receivePct=+(100*received/expectedPackets).toFixed(2);
 if(sendErrors||!received)throw Error('Loopback packet flow not demonstrated');
 console.log(JSON.stringify({scope:'loopback RTP only, not production WebRTC capacity',mode,rooms,participants:rooms*30,listeners:rooms*27,publishers:rooms*3,simulatedTracks:rooms*6,seconds:+elapsed.toFixed(2),sentPackets:packets-o0,receivedPackets:received,expectedPackets,receivePct,egressMbps:+((incomingBytes-b0)*8/1_000_000/elapsed).toFixed(1),workers:end.map((x,i)=>({viewers:state[i].viewers,cpuPct:+(((x.ru_utime-base[i].ru_utime)+(x.ru_stime-base[i].ru_stime))/10/elapsed).toFixed(1),maxRssMb:+(x.ru_maxrss/1024).toFixed(1)}))},null,2));
}finally{
 if(timer)clearInterval(timer);
 for(const s of state)s.worker.close();
 try{sender.close()}catch{}
 try{sink.close()}catch{}
}
