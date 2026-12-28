import assert from "node:assert/strict";
import test from "node:test";
import {generateKeyPairSync} from "node:crypto";
import {SignJWT,createLocalJWKSet,exportJWK} from "jose";
import {chromium,firefox} from "playwright";
import {createAppServer} from "../src/server.js";
import {createOidcVerifier} from "../src/oidc-verifier.js";

test("private Second Brain launcher is independent of rooms and stores only validated local launch address", {timeout:60000},async t=>{
  const issuer="https://synthetic-identity.example/realm/test",keys=generateKeyPairSync("ed25519");
  const config={host:"127.0.0.1",port:0,publicOrigin:"",stunUrls:[],turnServers:[],
    maxRoomParticipants:20,roomIdleTtlMs:60000,signalRateLimit:120,authMode:"required",mediaE2eeMode:"required",
    oidcIssuer:issuer,oidcAudience:"human",oidcClientId:"human",oidcAlgorithms:["EdDSA"]};
  const oidcVerifier=createOidcVerifier(config,{jwks:createLocalJWKSet({keys:[await exportJWK(keys.publicKey)]})});
  const app=createAppServer({config,oidcVerifier});
  await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});
  const origin="http://127.0.0.1:"+app.server.address().port;
  const browsers=await Promise.all([chromium.launch({headless:true}),firefox.launch({headless:true})]);
  t.after(async()=>{for(const b of browsers)await b.close();for(const socket of app.webSocketServer.clients)socket.terminate();app.server.closeAllConnections();await new Promise(r=>app.server.close(r))});
  const token=await new SignJWT({preferred_username:"synthetic-test"}).setIssuer(issuer).setAudience("human").setSubject("test-user")
    .setIssuedAt().setExpirationTime("10m").setProtectedHeader({alg:"EdDSA"}).sign(keys.privateKey);
  for(const [browser,width] of [[browsers[0],1320],[browsers[1],390]]){
    const c=await browser.newContext({viewport:{width,height:820}});
    const p=await c.newPage(),errors=[],leaks=[];
    p.on("pageerror",e=>errors.push(String(e)));
    p.on("request",r=>{if(r.url().includes("example-tail.ts.net")||r.url().includes(":17696"))leaks.push(r.url())});
    await p.goto(origin+"/?section=second-brain");
    await p.getByRole("heading",{name:"Privates Second Brain",exact:true}).waitFor();
    assert.equal(await p.getByRole("link",{name:/Lokales Second Brain öffnen/}).count(),0);
    await p.addInitScript(token=>sessionStorage.setItem("webrtc.oidc.access-token",token),token);
    await p.reload();
    await p.getByRole("heading",{name:"Second Brain",exact:true}).waitFor();
    assert.match(await p.locator("#connection-status").innerText(),/Nicht verbunden/);
    await p.getByText("Weitere Verbindungen und lokale Kamera",{exact:true}).click();
    const local=p.getByRole("link",{name:/Lokales Second Brain öffnen/});
    assert.equal(await local.getAttribute("href"),"http://127.0.0.1:17696/");
    assert.equal(await local.getAttribute("rel"),"noopener noreferrer");
    const addr=p.getByLabel("Deine private Kamera-Adresse");
    await addr.fill("https://example.com/?token=do-not-store");
    assert.equal(await p.getByRole("button",{name:"Auf diesem Browser speichern"}).isDisabled(),true);
    await addr.fill("https://my-device.example-tail.ts.net:9443/");
    await p.getByRole("button",{name:"Auf diesem Browser speichern"}).click();
    const mobile=p.getByRole("link",{name:/Private Briefkamera öffnen/});await mobile.waitFor();
    assert.equal(await mobile.getAttribute("href"),"https://my-device.example-tail.ts.net:9443/");
    assert.equal(await mobile.getAttribute("referrerpolicy"),"no-referrer");
    assert.equal(await mobile.getAttribute("rel"),"noopener noreferrer");
    await p.reload();await p.getByText("Weitere Verbindungen und lokale Kamera",{exact:true}).click();await mobile.waitFor();
    await p.getByRole("button",{name:"Adresse entfernen"}).click();
    await mobile.waitFor({state:"hidden"});
    assert.deepEqual(leaks,[]);assert.deepEqual(errors,[]);
    await p.locator("#codecompass-navigation").click();
    await p.getByText("Dieser Browser-Tab hat aktuell keine aktive Raumverbindung.",{exact:false}).waitFor();
    await c.close();
  }
});

test("owner-selected private room embedding is account-and-room local, explicit, sandboxed and CSP constrained",{timeout:90000},async t=>{
  const issuer="https://synthetic-identity.example/realm/test",keys=generateKeyPairSync("ed25519");
  const config={host:"127.0.0.1",port:0,publicOrigin:"",stunUrls:[],turnServers:[],
    maxRoomParticipants:20,roomIdleTtlMs:60000,signalRateLimit:120,authMode:"required",mediaE2eeMode:"required",
    oidcIssuer:issuer,oidcAudience:"human",oidcClientId:"human",oidcAlgorithms:["EdDSA"]};
  const oidcVerifier=createOidcVerifier(config,{jwks:createLocalJWKSet({keys:[await exportJWK(keys.publicKey)]})});
  const app=createAppServer({config,oidcVerifier});
  await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});
  const origin="http://127.0.0.1:"+app.server.address().port;
  const browsers=await Promise.all([chromium.launch({headless:true}),firefox.launch({headless:true})]);
  t.after(async()=>{for(const b of browsers)await b.close();for(const socket of app.webSocketServer.clients)socket.terminate();app.server.closeAllConnections();await new Promise(r=>app.server.close(r))});
  const makeToken=subject=>new SignJWT({preferred_username:"same-display-name"}).setIssuer(issuer).setAudience("human").setSubject(subject)
    .setIssuedAt().setExpirationTime("10m").setProtectedHeader({alg:"EdDSA"}).sign(keys.privateKey);
  const a=await makeToken("account-a"),b=await makeToken("account-b");
  const request=async(token,path,method="GET",payload)=>fetch(origin+path,{method,headers:{authorization:"Bearer "+token,"content-type":"application/json"},...(payload?{body:JSON.stringify(payload)}:{})});
  const create=async(token,title,visibility="private")=>{const r=await request(token,"/api/rooms","POST",{mode:"room",title,visibility});assert.equal(r.status,201);return (await r.json()).roomId};
  const one=await create(a,"A private one"),two=await create(a,"A private two"),pub=await create(a,"A public","public"),other=await create(b,"B private");
  const headers=(await fetch(origin)).headers;
  assert.match(headers.get("content-security-policy"),/frame-src 'self' https:\/\/\*\.ts\.net:9443\/embedded\.html(?:;|$)/);
  assert.match(headers.get("permissions-policy"),/camera=\(self\)/);
  assert.doesNotMatch((await fetch(origin+"/config")).headers.get("content-security-policy"),/frame-src/);
    const inviteToken=new URLSearchParams(new URL((await (await request(a,"/api/rooms/"+two+"/invite","POST",{})).json()).inviteUrl).hash.slice(1)).get("roomInvite");
  assert.ok(inviteToken);
  assert.equal((await request(b,"/api/rooms/"+two+"/claim","POST",{token:inviteToken})).status,200);

  const firstUrl="https://my-device.example-tail.ts.net:9443/embedded.html",secondUrl="https://other-device.example-tail.ts.net:9443/embedded.html";
  for(const [browser,width] of [[browsers[0],1320],[browsers[1],390]]){
    const c=await browser.newContext({viewport:{width,height:820}});
    const p=await c.newPage(),errors=[],leaks=[],frameRequests=[];
    p.on("pageerror",e=>errors.push(String(e)));
    p.on("request",r=>{if(r.url().includes("example-tail.ts.net")&&r.url()!==firstUrl&&r.url()!==secondUrl)leaks.push("unexpected private endpoint");if(r.url().startsWith(origin)&&r.postData()?.includes("example-tail.ts.net"))leaks.push("private address in server payload")});
    await c.route("https://*.example-tail.ts.net:9443/**",route=>{
      const url=route.request().url();frameRequests.push(url);
      if(url===firstUrl||url===secondUrl)return route.fulfill({status:200,contentType:"text/html",body:"<!doctype html><h1>Isolierte Dokumentenansicht</h1>"});
      return route.abort();
    });
    try{
      await p.goto(origin+"/?section=second-brain");
      await p.getByRole("heading",{name:"Privates Second Brain",exact:true}).waitFor();
      await p.evaluate(token=>sessionStorage.setItem("webrtc.oidc.access-token",token),a);await p.reload();
      assert.equal((await (await request(a,"/api/rooms")).json()).ownRooms.length,3);
      await p.getByRole("heading",{name:"Second Brain",exact:true}).waitFor({timeout:5000});
      const selector=p.getByLabel("Dein eigener privater Raum");
      await selector.locator("option",{hasText:"A private two"}).waitFor({state:"attached",timeout:6000}).catch(async e=>{console.log("room test options:",await selector.locator("option").allTextContents(), "errors",errors, "page error",await p.locator("#app-error").allTextContents());throw e});
      assert.deepEqual((await selector.locator("option").evaluateAll(els=>els.map(x=>x.value))).sort(),["",one,two].sort());
      await selector.selectOption(one);
      await p.getByText("Alternative Verbindung über Tailscale",{exact:true}).click();
      const addr=p.getByLabel("Private Second-Brain-Adresse");
      await addr.fill("https://example.com:9443/");assert.equal(await p.getByRole("button",{name:"Mit diesem Raum koppeln"}).isDisabled(),true);
      await addr.fill("https://my-device.example-tail.ts.net:9443/");await p.getByRole("button",{name:"Mit diesem Raum koppeln"}).click();
      assert.equal(frameRequests.length,0);
      await p.getByRole("button",{name:"Dokumente hier öffnen"}).click();
      const frame=p.locator('iframe[title="Private Second-Brain-Dokumentenverwaltung"]');await frame.waitFor();
      assert.equal(await frame.getAttribute("src"),firstUrl);assert.equal(await frame.getAttribute("sandbox"),"allow-scripts allow-same-origin allow-downloads");assert.equal(await frame.getAttribute("referrerpolicy"),"no-referrer");assert.equal(await frame.getAttribute("allow"),"local-network");
      await p.frameLocator('iframe[title="Private Second-Brain-Dokumentenverwaltung"]').getByRole("heading",{name:"Isolierte Dokumentenansicht"}).waitFor();
      assert.equal(await frame.evaluate(f=>f.contentDocument===null),true);
      await selector.selectOption(two);await frame.waitFor({state:"detached"});
      assert.equal(await addr.inputValue(),"");
      await addr.fill("https://other-device.example-tail.ts.net:9443/");await p.getByRole("button",{name:"Mit diesem Raum koppeln"}).click();
      await p.getByRole("button",{name:"Dokumente hier öffnen"}).click();await frame.waitFor();assert.equal(await frame.getAttribute("src"),secondUrl);
      await p.reload();await selector.locator("option",{hasText:"A private two"}).waitFor({state:"attached"});await p.getByText("Alternative Verbindung über Tailscale",{exact:true}).click();await p.waitForFunction(()=>document.querySelector("#sb-room-url")?.value.includes("other-device"));
      assert.equal(await frame.count(),0);
      await selector.selectOption(one);assert.equal(await addr.inputValue(),"https://my-device.example-tail.ts.net:9443/");
      await p.getByRole("button",{name:"Dokumente hier öffnen"}).click();await frame.waitFor();
      await p.evaluate(token=>sessionStorage.setItem("webrtc.oidc.access-token",token),b);await p.reload();
      await selector.locator("option",{hasText:"B private"}).waitFor({state:"attached"});
      assert.deepEqual(await selector.locator("option").evaluateAll(els=>els.map(x=>x.value)),["",other]);
      assert.equal(await frame.count(),0);await selector.selectOption(other);await p.getByText("Alternative Verbindung über Tailscale",{exact:true}).click();assert.equal(await addr.inputValue(),"");
      await p.evaluate(token=>sessionStorage.setItem("webrtc.oidc.access-token",token),a);await p.reload();
      await selector.locator("option",{hasText:"A private one"}).waitFor({state:"attached"});await selector.selectOption(one);await p.getByText("Alternative Verbindung über Tailscale",{exact:true}).click();
      assert.equal(await addr.inputValue(),"https://my-device.example-tail.ts.net:9443/");
      await p.getByRole("button",{name:"Kopplung entfernen"}).click();await p.waitForFunction(()=>document.querySelector("#sb-room-url")?.value==="");
      await selector.selectOption(two);assert.equal(await addr.inputValue(),"https://other-device.example-tail.ts.net:9443/");
      assert.equal(await frame.count(),0);assert.ok(frameRequests.includes(firstUrl)&&frameRequests.includes(secondUrl));
      assert.deepEqual(leaks,[]);assert.deepEqual(errors,[]);
    }finally{await c.close()}
  }
});
