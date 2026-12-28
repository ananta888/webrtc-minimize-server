import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {generateKeyPairSync} from "node:crypto";
import {SignJWT,createLocalJWKSet,exportJWK} from "jose";
import {chromium,firefox} from "playwright";
import {createAppServer} from "../src/server.js";
import {createOidcVerifier} from "../src/oidc-verifier.js";

test("durable personal rooms, invite claim, public/private owner management in desktop and mobile browsers", {timeout:90000}, async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"meet-room-browser-"));
  const issuer="https://synthetic-identity.example/realm/test",keys=generateKeyPairSync("ed25519");
  const config={host:"127.0.0.1",port:0,publicOrigin:"",stunUrls:[],turnServers:[],
    maxRoomParticipants:20,roomIdleTtlMs:1000,signalRateLimit:120,authMode:"required",mediaE2eeMode:"required",
    oidcIssuer:issuer,oidcAudience:"human",oidcClientId:"human",oidcAlgorithms:["EdDSA"],
    roomDirectoryDb:path.join(root,"directory.sqlite")};
  const oidcVerifier=createOidcVerifier(config,{jwks:createLocalJWKSet({keys:[await exportJWK(keys.publicKey)]})});
  const app=createAppServer({config,oidcVerifier});
  await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});
  const origin="http://127.0.0.1:"+app.server.address().port;
  const browsers=await Promise.all([chromium.launch({headless:true}),firefox.launch({headless:true})]);
  t.after(async()=>{for(const b of browsers)await b.close();for(const socket of app.webSocketServer.clients)socket.terminate();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));await fs.rm(root,{recursive:true,force:true})});
  async function account(i,name) {
    const token=await new SignJWT({preferred_username:name}).setIssuer(issuer).setAudience("human").setSubject(name)
      .setIssuedAt().setExpirationTime("10m").setProtectedHeader({alg:"EdDSA"}).sign(keys.privateKey);
    const context=await browsers[i].newContext({viewport:{width:i?390:1320,height:840}});
    await context.addInitScript(token=>{sessionStorage.setItem("webrtc.oidc.access-token",token);
      if(navigator.mediaDevices) for(const key of ["getUserMedia","getDisplayMedia"])navigator.mediaDevices[key]=()=>{throw Error("capture forbidden")};},token);
    await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await context.newPage();return {context,page};
  }
  const a=await account(0,"synthetic-owner"),b=await account(1,"synthetic-guest");
  const errors=[]; for(const item of [a,b])item.page.on("pageerror",error=>errors.push(String(error)));
  await a.page.goto(origin+"/");await a.page.locator("#new-room-title").fill("Synthetic Second Brain");
  await a.page.locator("#create-room").click();
  const owned=a.page.locator(".room-card.owned").filter({hasText:"Synthetic Second Brain"});
  await owned.waitFor();const roomId=await owned.locator("code").innerText();
  await new Promise(r=>setTimeout(r,1200));await a.page.reload();await owned.waitFor();
  await owned.getByRole("button",{name:"Raum verwalten",exact:true}).click();
  await owned.getByRole("button",{name:"Neue Einmal-Einladung",exact:true}).click();
  const invite=owned.getByLabel("Einmal-Einladungslink",{exact:true});await invite.waitFor();const url=await invite.inputValue();
  assert.match(url,/#roomInvite=/);
  await b.page.goto(origin+"/");assert.equal(await b.page.locator(".room-card").filter({hasText:"Synthetic Second Brain"}).count(),0);
  await b.page.goto(url);await b.page.getByRole("button",{name:"Einladung annehmen",exact:true}).click();
  const joinedRoom=b.page.locator("section[aria-labelledby=invited-rooms-heading] .room-card").filter({hasText:"Synthetic Second Brain"});
  await joinedRoom.waitFor();assert.equal(await b.page.getByRole("button",{name:"Raum verwalten",exact:true}).count(),0);
  await b.page.reload();await joinedRoom.waitFor();
  await joinedRoom.getByRole("button",{name:"Raum öffnen",exact:true}).click();
  await b.page.locator("#connection-status",{hasText:"Signaling verbunden"}).waitFor({state:"attached"});
  await owned.getByRole("button",{name:"Aktualisieren",exact:true}).click();
  await owned.getByText("synthetic-guest",{exact:true}).waitFor();
  await owned.getByRole("button",{name:"Sperren",exact:true}).click();
  await owned.getByRole("button",{name:"Entsperren",exact:true}).waitFor();
  await b.page.reload();await b.page.locator("#new-room-title").waitFor();
  await b.page.waitForFunction(()=>!document.querySelector("section[aria-labelledby=invited-rooms-heading]"));
  await owned.getByRole("button",{name:"Entsperren",exact:true}).click();
  await owned.getByRole("button",{name:"Entsperren",exact:true}).waitFor({state:"hidden"});
  await b.page.goto(origin+"/?room="+roomId+"&mode=room");
  await b.page.locator("#join-room").click();
  await b.page.getByText("room_invitation_required",{exact:false}).first().waitFor();
  // Re-login into a new browser session as same verified owner.
  await a.context.close();const relogin=await account(0,"synthetic-owner");await relogin.page.goto(origin+"/");
  const ownAfter=relogin.page.locator(".room-card.owned").filter({hasText:"Synthetic Second Brain"});
  await ownAfter.waitFor();assert.equal(await ownAfter.locator("code").innerText(),roomId);
  assert.deepEqual(errors,[]);
});
