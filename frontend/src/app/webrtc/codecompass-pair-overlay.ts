export interface PairContext {
  room:string;localPeerId:string;remotePeerId:string;membershipEpoch:number;routeEpoch:number;
}
export interface PairState {
  requiredAuth:boolean;requiredE2ee:boolean;authenticated:boolean;joined:boolean;mode:string;
  room:string;own:string;peers:readonly string[];members:readonly string[];machine:boolean;
  overlayReady:boolean;membershipEpoch:number;moderationEpoch:number;routeEpoch:number;
}
const peer=/^[a-f0-9]{16}$/;
const uuid=/^[a-f0-9-]{36}$/;
const decoder=new TextDecoder('utf-8',{fatal:true});
export function pairContext(s:PairState):PairContext|null{
  const target=s.peers[0];
  if(!s.requiredAuth||!s.requiredE2ee||!s.authenticated||!s.joined||s.mode!=='pair'||s.machine||
     !s.overlayReady||!/^[a-z0-9-]{1,128}$/.test(s.room)||!peer.test(s.own)||!target||!peer.test(target)||
     target===s.own||s.peers.length!==1||s.members.length!==2||!s.members.includes(s.own)||!s.members.includes(target)||
     !Number.isSafeInteger(s.membershipEpoch)||s.membershipEpoch<1||s.moderationEpoch!==s.membershipEpoch||
     !Number.isSafeInteger(s.routeEpoch)||s.routeEpoch<1)return null;
  return {room:s.room,localPeerId:s.own,remotePeerId:target,membershipEpoch:s.membershipEpoch,routeEpoch:s.routeEpoch}
}
export function samePair(a:PairContext|null,b:PairContext):boolean{
  return !!a&&a.room===b.room&&a.localPeerId===b.localPeerId&&a.remotePeerId===b.remotePeerId&&
    a.membershipEpoch===b.membershipEpoch&&a.routeEpoch===b.routeEpoch
}
/** Only the dedicated, targeted, bounded application envelope. No other overlay
 * traffic, credentials or application state is handed to the viewer. */
export function pairPacket(bytes:Uint8Array,c:PairContext,inbound:boolean):Uint8Array|null{
  if(!ArrayBuffer.isView(bytes)||bytes.byteLength<1||bytes.byteLength>4096)return null;
  try{
    const copied=new Uint8Array(bytes);
    const m=JSON.parse(decoder.decode(copied));
    if(!m||typeof m!=='object'||Array.isArray(m)||m.v!=='cc-pair-agent-1'||m.room!==c.room||
      m.membershipEpoch!==c.membershipEpoch||m.epoch!==c.routeEpoch||
      m.from!==(inbound?c.remotePeerId:c.localPeerId)||m.to!==(inbound?c.localPeerId:c.remotePeerId)||
      typeof m.id!=='string'||!uuid.test(m.id)||typeof m.senderConsent!=='string'||!uuid.test(m.senderConsent)||
      typeof m.recipientConsent!=='string'||typeof m.text!=='string'||m.text.length>700||
      !['hello','ack','leave','ask','answer','cancel'].includes(m.type))return null;
    const keys=['v','room','epoch','from','to','type','id','text','membershipEpoch','senderConsent','recipientConsent'];
    if(m.type==='answer')keys.push('execution');
    if(Object.keys(m).length!==keys.length||Object.keys(m).some(k=>!keys.includes(k)))return null;
    if(m.type==='hello'){if(m.recipientConsent!==''||m.id!==m.senderConsent||m.text!=='')return null}
    else if(!uuid.test(m.recipientConsent))return null;
    if(['ack','leave'].includes(m.type)&&(m.id!==m.senderConsent||m.text!==''))return null;
    if(m.type==='cancel'&&m.text!=='')return null;
    if(['ask','answer'].includes(m.type)&&!m.text.trim())return null;
    if(m.type==='answer'){
      const e=m.execution;
      if(!e||Object.keys(e).length!==4||e.backend!=='browser-qwen'||typeof e.model!=='string'||!e.model||e.model.length>80||
         typeof e.warm!=='boolean'||!Number.isSafeInteger(e.elapsedMs)||e.elapsedMs<0||e.elapsedMs>180000)return null;
    }
    return copied
  }catch{return null}
}
