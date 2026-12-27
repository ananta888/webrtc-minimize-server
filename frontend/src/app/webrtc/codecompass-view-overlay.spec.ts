import { describe, expect, it } from "vitest";
import { acceptedCodeCompassView, CodeCompassViewOperation, encodeCodeCompassView, parseCodeCompassView } from "./codecompass-view-overlay";
const peer="1234567890abcdef", other="abcdef1234567890";
const op:CodeCompassViewOperation={version:1,type:"cc-view",room:"room-test",membershipEpoch:4,authorPeerId:peer,seq:7,kind:"state",url:"https://webrtc.ananta.de/codecompass/#guide"};
const ctx={room:"room-test",epoch:4,presenter:peer,known:new Set([peer,other]),lastSeq:6};
const delivery={originPeerId:peer,trafficClass:"event",data:encodeCodeCompassView(op)};
describe("CodeCompass view overlay",()=>{
 it("binds view and explicit stop to authorized presenter, room and membership",()=>{
  expect(acceptedCodeCompassView(delivery,ctx)).toEqual(op);
  const stop={...op,kind:"stop" as const,url:"",seq:8};
  expect(acceptedCodeCompassView({...delivery,data:encodeCodeCompassView(stop)},ctx)).toEqual(stop);
 });
 it("rejects foreign, replayed, unknown, stale and cross-room messages",()=>{
  for(const bad of [{...ctx,epoch:5},{...ctx,room:"other"},{...ctx,presenter:other},{...ctx,known:new Set<string>()},{...ctx,lastSeq:7}])
   expect(acceptedCodeCompassView(delivery,bad)).toBeNull();
  expect(acceptedCodeCompassView({...delivery,originPeerId:other},ctx)).toBeNull();
  expect(acceptedCodeCompassView({...delivery,trafficClass:"bulk"},ctx)).toBeNull();
  for(const bad of [{...op,url:"https://evil.example/"},{...op,url:"https://webrtc.ananta.de/codecompass/?key=x"},{...op,kind:"stop"},{...op,extra:"secret"},{...op,seq:0}])
   expect(parseCodeCompassView(new TextEncoder().encode(JSON.stringify(bad)))).toBeNull();
  expect(parseCodeCompassView(new Uint8Array(2049))).toBeNull();
 });
});
