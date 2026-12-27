import {describe,it,expect} from "vitest";
import {pairContext,pairPacket,samePair,PairState} from "./codecompass-pair-overlay";
const own="1234567890abcdef",other="abcdef1234567890";
const state:PairState={requiredAuth:true,requiredE2ee:true,authenticated:true,joined:true,mode:"pair",room:"pair-test",own,peers:[other],members:[own,other],machine:false,overlayReady:true,membershipEpoch:2,moderationEpoch:2,routeEpoch:3};
const c=pairContext(state)!;
const nonce="01234567-0123-0123-0123-0123456789ab",peerNonce="abcdefab-0123-0123-0123-0123456789ab";
const wire={v:"cc-pair-agent-1",room:c.room,epoch:3,from:own,to:other,type:"ask",id:nonce,text:"public example",membershipEpoch:2,senderConsent:nonce,recipientConsent:peerNonce};
const bytes=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v));
describe("pair agent authorization",()=>{
 it("binds exact authenticated, encrypted human pair and both epochs",()=>{
  expect(c).not.toBeNull();expect(samePair(pairContext(state),c)).toBe(true);
  for(const s of [{requiredAuth:false},{requiredE2ee:false},{authenticated:false},{joined:false},{mode:"room"},{machine:true},{overlayReady:false},{members:[own]},{peers:[other,"0123456789abcdef"]},{moderationEpoch:1},{routeEpoch:0}])expect(pairContext({...state,...s})).toBeNull();
  expect(samePair(pairContext({...state,routeEpoch:4}),c)).toBe(false)
 });
 it("only passes exact targeted bounded application envelopes",()=>{
  expect(Array.from(pairPacket(bytes(wire),c,false)!)).toEqual(Array.from(bytes(wire)));
  expect(pairPacket(bytes({...wire,from:other,to:own}),c,true)).not.toBeNull();
  for(const w of [{...wire,epoch:4},{...wire,membershipEpoch:1},{...wire,to:own},{...wire,room:"other"},{...wire,v:"cc-view"},{...wire,key:"private"},{...wire,text:"x".repeat(701)},{...wire,recipientConsent:""}])expect(pairPacket(bytes(w),c,false)).toBeNull();
  expect(pairPacket(bytes(wire),c,true)).toBeNull();expect(pairPacket(new Uint8Array(4097),c,false)).toBeNull();
  expect(pairPacket(bytes({...wire,type:"answer"}),c,false)).toBeNull()
 });
});
