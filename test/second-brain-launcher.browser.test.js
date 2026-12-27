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
    await p.reload();await mobile.waitFor();
    await p.getByRole("button",{name:"Adresse entfernen"}).click();
    await mobile.waitFor({state:"hidden"});
    assert.deepEqual(leaks,[]);assert.deepEqual(errors,[]);
    await p.locator("#codecompass-navigation").click();
    await p.getByText("Dieser Browser-Tab hat aktuell keine aktive Raumverbindung.",{exact:false}).waitFor();
    await c.close();
  }
});
