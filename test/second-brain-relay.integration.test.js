import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {SignJWT,createLocalJWKSet,exportJWK} from "jose";
import {createOidcVerifier} from "../src/oidc-verifier.js";
import {createAppServer} from "../src/server.js";
import {DatabaseSync} from "node:sqlite";
const b64=x=>Buffer.from(x).toString("base64url");
const aad=(room,id,direction)=>Buffer.from(JSON.stringify(["ananta-second-brain-v1",room,id,direction]));
function derive(privateKey,publicKey,room,id,direction){
 return Buffer.from(crypto.hkdfSync("sha256",crypto.diffieHellman({privateKey,publicKey}),Buffer.alloc(32),aad(room,id,direction),32));
}
function seal(key,value,context){
 const iv=crypto.randomBytes(12),c=crypto.createCipheriv("aes-256-gcm",key,iv);c.setAAD(context);
 return {iv:b64(iv),ciphertext:b64(Buffer.concat([c.update(JSON.stringify(value)),c.final(),c.getAuthTag()]))};
}
function open(key,value,context){
 const bytes=Buffer.from(value.ciphertext,"base64url"),d=crypto.createDecipheriv("aes-256-gcm",key,Buffer.from(value.iv,"base64url"));d.setAAD(context);d.setAuthTag(bytes.subarray(-16));
 return JSON.parse(Buffer.concat([d.update(bytes.subarray(0,-16)),d.final()]));
}
const jwk=pair=>({...pair.publicKey.export({format:"jwk"}),ext:true});
test("private room relay real OIDC, one-time enrollment, opaque authenticated E2E and persistent revoke", {timeout:30000},async t=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),"sb-relay-test-")),roomDirectoryDb=path.join(temp,"rooms.sqlite");
 const issuer="https://synthetic-identity.example/realm/test",sign=crypto.generateKeyPairSync("ed25519");
 const config={host:"127.0.0.1",port:0,publicOrigin:"",stunUrls:[],turnServers:[],maxRoomParticipants:20,roomIdleTtlMs:1000,signalRateLimit:120,authMode:"required",mediaE2eeMode:"required",oidcIssuer:issuer,oidcAudience:"human",oidcClientId:"human",oidcAlgorithms:["EdDSA"],roomDirectoryDb,secondBrainRelayEnabled:true};
 const oidcVerifier=createOidcVerifier(config,{jwks:createLocalJWKSet({keys:[await exportJWK(sign.publicKey)]})});
 let app,origin;
 async function start(){app=createAppServer({config,oidcVerifier});await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});origin="http://127.0.0.1:"+app.server.address().port}
 async function stop(){if(!app)return;for(const socket of app.webSocketServer.clients)socket.terminate();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app=null}
 await start();t.after(async()=>{await stop();await fs.rm(temp,{recursive:true,force:true})});
 const token=subject=>new SignJWT({preferred_username:"same"}).setIssuer(issuer).setAudience("human").setSubject(subject).setIssuedAt().setExpirationTime("10m").setProtectedHeader({alg:"EdDSA"}).sign(sign.privateKey);
 const a=await token("owner"),b=await token("guest");
 const req=async(method,url,auth,body,extra={})=>{
  const r=await fetch(origin+url,{method,headers:{...(auth?{authorization:"Bearer "+auth}:{}),...(body?{"content-type":"application/json"}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,body:await r.json()};
 };
 const room=(await req("POST","/api/rooms",a,{mode:"room",title:"Synthetic private",visibility:"private"})).body.roomId;
 const publicRoom=(await req("POST","/api/rooms",a,{mode:"room",title:"Synthetic public",visibility:"public"})).body.roomId;
 const base="/api/second-brain/rooms/"+room,bridge="/api/second-brain/bridge/";
 assert.equal((await req("GET",base+"/connection")).status,401);
 assert.equal((await req("GET",base+"/connection",b)).status,403);
 assert.equal((await req("POST","/api/second-brain/rooms/"+publicRoom+"/enrollment",a,{})).status,403);
 assert.equal((await req("POST",base+"/enrollment",a,{},{"origin":"https://untrusted.invalid"})).status,403);
 const invitation=await req("POST","/api/rooms/"+room+"/invite",a,{});
 const invite=new URLSearchParams(new URL(invitation.body.inviteUrl).hash.slice(1)).get("roomInvite");
 assert.equal((await req("POST","/api/rooms/"+room+"/claim",b,{token:invite})).status,200);
 assert.equal((await req("GET",base+"/connection",b)).status,403);
 const enrollment=await req("POST",base+"/enrollment",a,{});assert.equal(enrollment.status,200);
 const device=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),receipt=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"});
 const keys={publicKey:jwk(device),receiptKey:{spki:receipt.publicKey.export({format:"der",type:"spki"}).toString("base64")}};
 const paired=await req("POST",bridge+"enroll",null,{code:enrollment.body.code,...keys});assert.equal(paired.status,200);assert.equal(paired.body.roomId,room);
 const secret=paired.body.credential;
 assert.equal((await req("POST",bridge+"enroll",null,{code:enrollment.body.code,...keys})).status,403);
 assert.equal((await req("POST",bridge+"poll",secret,{},{"origin":origin})).status,403);
 const connection=await req("GET",base+"/connection",a);assert.equal(connection.body.online,true);assert.deepEqual(connection.body.receiptKey,keys.receiptKey);
 const browser=crypto.generateKeyPairSync("ec",{namedCurve:"prime256v1"}),id=b64(crypto.randomBytes(16));
 const payload={action:"capture/import",payload:{synthetic:"document text never on relay storage",pages:["abc","def"]}};
 const crypt=seal(derive(browser.privateKey,device.publicKey,room,id,"request"),payload,aad(room,id,"request"));
 const submitted=await req("POST",base+"/requests",a,{id,senderKey:jwk(browser),...crypt});assert.equal(submitted.status,202);
 assert.equal((await req("GET",base+"/requests/"+id,b)).status,403);
 assert.equal((await req("POST",bridge+"poll","A".repeat(43),{})).status,401);
 const job=(await req("POST",bridge+"poll",secret,{})).body.request;assert.equal(job.id,id);assert.deepEqual(open(derive(device.privateKey,browser.publicKey,room,id,"request"),job,aad(room,id,"request")),payload);
 assert.equal((await req("POST",bridge+"poll",secret,{})).body.request,null);
 assert.equal((await req("GET",base+"/requests/"+id,a)).body.state,"delivered");
 const answer={status:200,body:{receipt:"synthetic receipt"}};
 const encrypted=seal(derive(device.privateKey,browser.publicKey,room,id,"response"),answer,aad(room,id,"response"));
 assert.equal((await req("POST",bridge+"result",secret,{id,...encrypted})).status,200);
 const response=await req("GET",base+"/requests/"+id,a);assert.deepEqual(open(derive(browser.privateKey,device.publicKey,room,id,"response"),response.body,aad(room,id,"response")),answer);
 assert.throws(()=>open(derive(browser.privateKey,device.publicKey,room,id,"request"),response.body,aad(room,id,"request")));
 assert.equal((await req("POST",base+"/requests/"+id+"/ack",a,{})).status,200);
 assert.equal((await req("POST",base+"/requests",a,{id,senderKey:jwk(browser),...crypt})).status,409);
 const pendingId=b64(crypto.randomBytes(16)),pending=seal(derive(browser.privateKey,device.publicKey,room,pendingId,"request"),payload,aad(room,pendingId,"request"));
 assert.equal((await req("POST",base+"/requests",a,{id:pendingId,senderKey:jwk(browser),...pending})).status,202);
 assert.equal((await req("POST",base+"/requests/"+pendingId+"/cancel",b,{})).status,403);
 assert.equal((await req("POST",base+"/requests/"+pendingId+"/cancel",a,{})).status,200);
 assert.equal((await req("POST",bridge+"poll",secret,{})).body.request,null);
 const metadata=new DatabaseSync(roomDirectoryDb+".second-brain.sqlite");const persisted=JSON.stringify(metadata.prepare("SELECT * FROM sb_bindings").all())+JSON.stringify(metadata.prepare("SELECT * FROM sb_replay").all());metadata.close();assert.ok(!persisted.includes(secret)&&!persisted.includes(crypt.ciphertext)&&!persisted.includes(payload.payload.synthetic));
 await new Promise(r=>setTimeout(r,1100));await stop();await start();
 const restored=await req("GET",base+"/connection",a);assert.equal(restored.body.connected,true);assert.equal(restored.body.online,false);assert.equal((await req("POST",bridge+"poll",secret,{})).status,200);
 assert.equal((await req("POST",base+"/requests",a,{id,senderKey:jwk(browser),...crypt})).status,409);
 assert.equal((await req("PATCH","/api/rooms/"+room,a,{visibility:"public"})).status,200);
 assert.equal((await req("POST",bridge+"poll",secret,{})).status,401);
 assert.equal((await req("PATCH","/api/rooms/"+room,a,{visibility:"private"})).status,200);
 assert.equal((await req("GET",base+"/connection",a)).body.connected,false);
 // Distinct named associations are not calls/Pair participants; only owner can manage.
 const room2=(await req("POST","/api/rooms",a,{mode:"room",title:"Synthetic private two",visibility:"private"})).body.roomId;
 const base2="/api/second-brain/rooms/"+room2;
 async function bind(base){const e=await req("POST",base+"/enrollment",a,{});assert.equal(e.status,200);const j=await req("POST",bridge+"enroll",null,{code:e.body.code,...keys});assert.equal(j.status,200);return j.body.credential}
 const old=await bind(base),fresh=await bind(base2);
 assert.equal((await req("POST",base+"/agents",b,{role:"Ananta",action:"link",managed:true})).status,403);
 assert.equal((await req("POST",base+"/agents",a,{role:"invalid",action:"link",managed:true})).status,400);
 assert.equal((await req("POST",base+"/agents",a,{role:"Ananta",action:"link",managed:true})).status,200);
 assert.equal((await req("POST",base+"/agents",a,{role:"Infinity",action:"link",managed:false})).status,200);
 assert.deepEqual((await req("GET","/api/second-brain/agents",a)).body.links,{Ananta:room,Infinity:room});
 assert.deepEqual((await req("GET","/api/second-brain/agents",b)).body.links,{});
 assert.deepEqual((await req("GET",base+"/connection",a)).body.agents,[{role:"Ananta",state:"framework-online"},{role:"Infinity",state:"framework-online"}]);
 assert.equal((await req("POST",base2+"/agents",a,{role:"Ananta",action:"link",managed:true})).status,200);
 assert.equal((await req("POST",bridge+"poll",old,{})).status,200); // Infinity still needs it
 assert.deepEqual((await req("GET","/api/second-brain/agents",a)).body.links,{Ananta:room2,Infinity:room});
 const gone=await req("POST",base+"/agents",a,{role:"Infinity",action:"unlink"});assert.equal(gone.body.releasedRoom,room);
 assert.equal((await req("POST",bridge+"poll",old,{})).status,401);
 assert.equal((await req("POST",bridge+"poll",fresh,{})).status,200);
 await stop();await start();
 assert.deepEqual((await req("GET","/api/second-brain/agents",a)).body.links,{Ananta:room2});
 assert.deepEqual((await req("GET",base2+"/connection",a)).body.agents,[{role:"Ananta",state:"assigned"}]);
 // Link to manual bridge does not treat it as native-owned and does not revoke it.
 const manual=await bind(base);
 assert.equal((await req("POST",base+"/agents",a,{role:"Luna",action:"link",managed:false})).status,200);
 assert.equal((await req("POST",base+"/agents",a,{role:"Luna",action:"unlink"})).body.releasedRoom,null);
 assert.equal((await req("POST",bridge+"poll",manual,{})).status,200);
});
