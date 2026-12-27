import assert from "node:assert/strict";
import test from "node:test";
import { chromium, firefox } from "playwright";
import { createAppServer } from "../src/server.js";

test("CodeCompass example link passes through actual isolated peer chat, never auto-opens", { timeout: 45_000 }, async (t) => {
  const app = createAppServer({ config: {
    host:"127.0.0.1", port:0, publicOrigin:"", stunUrls:[], turnServers:[],
    maxRoomParticipants:20, roomIdleTtlMs:60_000, signalRateLimit:120,
    pairWorkspaceEnabled:false, mediaE2eeMode:"required",
  } });
  await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});
  const origin=`http://127.0.0.1:${app.server.address().port}`;
  t.after(async()=>{for(const socket of app.webSocketServer.clients)socket.terminate();await new Promise(r=>app.server.close(r))});
  const browser=await (process.env.CC_MEET_BROWSER==="firefox"?firefox:chromium).launch({headless:true});
  t.after(()=>browser.close());
  const a=await browser.newContext(), b=await browser.newContext();
  const host=await a.newPage(), peer=await b.newPage();
  for(const page of [host,peer])await page.addInitScript(()=>{window.__captures=0;for(const method of ['getUserMedia','getDisplayMedia'])if(navigator.mediaDevices?.[method])navigator.mediaDevices[method]=()=>{window.__captures++;return Promise.reject(new Error('capture forbidden in link test'))}});
  await host.goto(origin);
  await host.locator("#display-name").fill("CodeCompass sender");
  await host.locator("#create-room").click();
  await host.waitForFunction(()=>document.querySelector("#room-id").value.startsWith("room-"));
  const roomId=await host.locator("#room-id").inputValue();
  await host.locator("#codecompass-navigation").click();
  await host.getByText("Dieser Browser-Tab hat aktuell keine aktive Raumverbindung.",{exact:false}).waitFor();
  await host.getByRole("button",{name:"Ausgewähltem Raum beitreten und CodeCompass öffnen",exact:true}).click();
  await host.locator("#connection-status",{hasText:"Signaling verbunden"}).waitFor();
  await host.locator("app-codecompass-room-panel").locator("summary").click();
  await host.locator("app-codecompass-room-panel").getByText(/Meet-Raum · verbunden/).waitFor();
  assert.equal(await host.getByText("Dieser Browser-Tab hat aktuell keine aktive Raumverbindung.",{exact:false}).count(),0);
  await host.locator("app-codecompass-room-panel").locator("summary").click();
  await host.locator(".nav-item",{hasText:"Live"}).click();
  await peer.goto(`${origin}/?room=${roomId}`);
  await peer.locator("#display-name").fill("CodeCompass receiver");
  await peer.locator("#join-room").click();
  await host.locator("#chat-log").getByText("CodeCompass receiver: Peer-Chat verbunden").waitFor();
  const url="https://webrtc.ananta.de/codecompass/#analysis?"+new URLSearchParams({node:"lean:Lib/General/Algebra/DepthBounds.lean:37::exists_monomial_max_norm_coeff"});
  await host.locator("#chat-message").fill(url);
  await host.locator("#chat-form button").click();
  const link=peer.locator("#chat-log").getByRole("link",{name:"CodeCompass-Beispiel öffnen ↗"});
  await link.waitFor();
  assert.equal(await link.getAttribute("href"),url);
  assert.equal(await link.getAttribute("target"),"_blank");
  assert.equal(await link.getAttribute("rel"),"noopener noreferrer");
  const invalid="https://webrtc.ananta.de/codecompass/?key=synthetic-test";
  await host.locator("#chat-message").fill(invalid);
  await host.locator("#chat-form button").click();
  await peer.locator("#chat-log").getByText(invalid,{exact:true}).waitFor();
  assert.equal(await link.count(),1);
  assert.equal(b.pages().length,1);
  assert.ok(peer.url().startsWith(origin));
  assert.equal(await host.evaluate(()=>window.__captures),0);
  assert.equal(await peer.evaluate(()=>window.__captures),0);
  // The actual production viewer can be supplied for local acceptance. CI
  // otherwise uses only a same-origin public viewer fixture, without API keys.
  for(const ctx of [a,b])await ctx.route("**/codecompass/",r=>process.env.CC_VIEWER_HTML
    ? r.fulfill({path:process.env.CC_VIEWER_HTML,contentType:"text/html"})
    : r.fulfill({contentType:"text/html",body:"<html><title>CodeCompass fixture</title><body>Public viewer</body></html>"}));
  await host.locator("#codecompass-navigation").click();await peer.locator("#codecompass-navigation").click();
  const hp=host.locator("app-codecompass-room-panel"), pp=peer.locator("app-codecompass-room-panel");
  await hp.locator("summary").click();await pp.locator("summary").click();
  assert.equal(await pp.getByRole("button",{name:"Ansicht teilen",exact:true}).count(),0);
  const openedHost=a.waitForEvent("page");
  await hp.getByRole("button",{name:"Ansicht teilen",exact:true}).click();
  const hostViewer=await openedHost;
  await hostViewer.waitForURL("**/codecompass/#guide");
  await pp.getByRole("button",{name:"Presenter folgen",exact:true}).waitFor();
  assert.equal(b.pages().length,1,"follow must not auto-open");
  const openedPeer=b.waitForEvent("page");
  await pp.getByRole("button",{name:"Presenter folgen",exact:true}).click();
  const peerViewer=await openedPeer;
  await peerViewer.waitForURL("**/codecompass/#guide");
  const hash="#analysis?"+new URLSearchParams({node:"lean:Lib/General/Algebra/DepthBounds.lean:37::exists_monomial_max_norm_coeff"});
  await hostViewer.evaluate(hash=>location.hash=hash,hash);
  try { await peerViewer.waitForFunction(hash=>location.hash===hash,hash,{timeout:15000}); }
  catch(e){ console.log("follow diagnostics",{host:hostViewer.url(),peer:peerViewer.url(),sender:await hp.textContent(),receiver:await pp.textContent()});throw e; }
  if(process.env.CC_VIEWER_HTML)await peerViewer.getByText("exists_monomial_max_norm_coeff",{exact:true}).first().waitFor({timeout:15000});
  await hp.getByRole("button",{name:"Teilen beenden",exact:true}).click();
  await pp.getByRole("button",{name:"Folgen beenden",exact:true}).waitFor({state:"hidden",timeout:10000});
  await hostViewer.evaluate(()=>location.hash="#zeta");
  await peerViewer.waitForTimeout(1400);
  assert.ok(peerViewer.url().endsWith(hash),"stopped follow keeps own viewer unchanged");
  const againHost=a.waitForEvent("page");
  await hp.getByRole("button",{name:"Ansicht teilen",exact:true}).click();
  await (await againHost).waitForURL("**/codecompass/#guide");
  await pp.getByRole("button",{name:"Presenter folgen",exact:true}).waitFor();
  const againPeer=b.waitForEvent("page");
  await pp.getByRole("button",{name:"Presenter folgen",exact:true}).click();
  const viewer2=await againPeer;
  await viewer2.waitForURL("**/codecompass/#guide");
  await host.locator(".nav-item",{hasText:"Live"}).click();
  await host.locator("#leave-room").click();
  await pp.getByRole("button",{name:"Folgen beenden",exact:true}).waitFor({state:"hidden",timeout:10000});
  assert.equal(await pp.getByRole("link",{name:"Geteilte Ansicht einzeln öffnen"}).count(),0);


});
