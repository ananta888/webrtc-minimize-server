import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {spawn,execFileSync} from "node:child_process";
import {chromium,firefox} from "playwright";
import {SignJWT,createLocalJWKSet,exportJWK} from "jose";
import {createOidcVerifier} from "../src/oidc-verifier.js";
import {createAppServer} from "../src/server.js";
const letters=process.env.SB_LETTERS_REPO||path.join(os.homedir(),"Projekte/Ananta/second-brain-pilot/letters");
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){const server=net.createServer();await new Promise(r=>server.listen(0,"127.0.0.1",r));const p=server.address().port;await new Promise(r=>server.close(r));return p}
test("Meet scanner without Tailnet: owner pairing, offline queue, genuine browser OCR and encrypted Python bridge import", {timeout:180000},async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"meet-sb-live-test-")),vault=path.join(temp,"vault"),port=await freePort();
  const env={...process.env,SB_VAULT:vault,SB_CLOUD:path.join(temp,"cloud"),SB_PORT:String(port)};
  const child=spawn("python3",[path.join(letters,"app.py")],{env,stdio:["ignore","ignore","ignore"]});
  let bridge;
  const issuer="https://synthetic-identity.example/realm/test",keys=crypto.generateKeyPairSync("ed25519");
  const config={host:"127.0.0.1",port:0,publicOrigin:"",stunUrls:[],turnServers:[],maxRoomParticipants:20,roomIdleTtlMs:1000,signalRateLimit:120,authMode:"required",mediaE2eeMode:"required",oidcIssuer:issuer,oidcAudience:"human",oidcClientId:"human",oidcAlgorithms:["EdDSA"],roomDirectoryDb:path.join(temp,"rooms.sqlite"),secondBrainRelayEnabled:true};
  const oidcVerifier=createOidcVerifier(config,{jwks:createLocalJWKSet({keys:[await exportJWK(keys.publicKey)]})});
  const app=createAppServer({config,oidcVerifier});
  await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});
  const origin="http://127.0.0.1:"+app.server.address().port;
  const browser=await chromium.launch({headless:true,args:["--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream"]});
  t.after(async()=>{await browser.close();bridge?.kill();child.kill();for(const socket of app.webSocketServer.clients)socket.terminate();app.server.closeAllConnections();await new Promise(r=>app.server.close(r));await fs.rm(temp,{recursive:true,force:true})});
  for(let i=0;i<30;i++){try{if((await fetch("http://127.0.0.1:"+port+"/receipt-key.json")).ok)break}catch{}await wait(300)}
  const token=subject=>new SignJWT({preferred_username:"same"}).setIssuer(issuer).setAudience("human").setSubject(subject).setIssuedAt().setExpirationTime("10m").setProtectedHeader({alg:"EdDSA"}).sign(keys.privateKey);
  const a=await token("owner"),b=await token("other");
  async function create(tok,title){const r=await fetch(origin+"/api/rooms",{method:"POST",headers:{authorization:"Bearer "+tok,"content-type":"application/json"},body:JSON.stringify({mode:"room",title,visibility:"private"})});assert.equal(r.status,201);return (await r.json()).roomId}
  const room=await create(a,"Owner synthetic"),other=await create(b,"Other synthetic");
  const response=await fetch(origin+"/second-brain/");assert.equal(response.status,200);assert.match(response.headers.get("content-security-policy"),/frame-ancestors 'self'/);assert.match(response.headers.get("permissions-policy"),/camera=\(self\), microphone=\(\)/);
  assert.equal((await fetch(origin+"/second-brain/receipt-key.json")).status,404);
  assert.equal((await fetch(origin+"/second-brain/api/status")).status,404);
  execFileSync("python3",["-c",`from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
out=Path(${JSON.stringify(temp)})
for i,lines in enumerate([["Absender: Musterverein Test","Datum: 12.12.2026","Betreff: Rechnung Testprojekt"],["Fortsetzung des Testbriefs","Bitte zahlen Sie bis 31.01.2027.","Betrag: 42,00 Euro."]]):
 im=Image.new("RGB",(1500,1000),"white");d=ImageDraw.Draw(im);f=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",44)
 for n,line in enumerate(lines):d.text((65,75+n*105),line,fill="black",font=f)
 im.save(out/("page"+str(i+1)+".png"))
`]);
  const c=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"}),p=await c.newPage(),errors=[],leaks=[],external=[];
  p.on("pageerror",e=>errors.push(String(e)));
  p.on("request",r=>{if(!r.url().startsWith(origin)&&!r.url().startsWith("blob:"))external.push(new URL(r.url()).origin);if(r.url().includes("/api/second-brain/")&&r.postData()?.includes("Musterverein"))leaks.push("plaintext")});
  await p.goto(origin+"/?section=second-brain");await p.getByRole("heading",{name:"Privates Second Brain",exact:true}).waitFor();await p.evaluate(token=>sessionStorage.setItem("webrtc.oidc.access-token",token),a);await p.reload();
  const selector=p.getByLabel("Dein eigener privater Raum");await selector.locator("option",{hasText:"Owner synthetic"}).waitFor({state:"attached"});await selector.selectOption(room);
  const openButton=p.getByRole("button",{name:"Beleglabor hier öffnen"});await openButton.waitFor();
  await openButton.click();const frame=p.frameLocator('iframe[title="Meet Second-Brain-Beleglabor"]');
  await frame.locator("#secure").waitFor();await frame.locator("#camera-start").click();await frame.locator("#camera-snapshot").click();await frame.locator("#camera-retake").waitFor();await frame.locator("#camera-retake").click();await frame.locator("#camera-stop").click();
  await frame.locator("#capture").setInputFiles([path.join(temp,"page1.png"),path.join(temp,"page2.png")]);
  await frame.locator("#ocr-status").filter({hasText:/Vor-OCR abgeschlossen/}).waitFor({timeout:60000}).catch(async e=>{console.log("OCR status",await frame.locator("#ocr-status").textContent(),"page errors",errors,"external",external);throw e});
  await frame.locator("#save").click();await frame.locator("#queue").getByText(/noch nicht bestätigt/).waitFor({timeout:15000});
  assert.equal((await fetch("http://127.0.0.1:"+port+"/api/status",{headers:{"X-SB-Token":(await fs.readFile(path.join(vault,"local-token"),"utf8")).trim()}}).then(r=>r.json())).count,0);
  await p.getByRole("button",{name:"Beleglabor schließen"}).click();await p.getByRole("button",{name:"Framework koppeln"}).click();
  const code=p.getByLabel("Einmaliger Kopplungscode (10 Minuten)");await code.waitFor();const secret=await code.inputValue();
  bridge=spawn("python3",[path.join(letters,"meet_bridge/test_driver.py"),origin,String(port),vault],{stdio:["pipe","ignore","ignore"]});bridge.stdin.end(secret+"\n");
  for(let i=0;i<20;i++){await p.getByRole("button",{name:"Verbindung aktualisieren"}).click();if(await p.getByText("Framework verbunden.",{exact:true}).count())break;await wait(500)}
  await p.getByText("Framework verbunden.",{exact:true}).waitFor();
  await openButton.click();await frame.locator("#nav-storage").click();
  await frame.locator("#queue").getByText(/Dauerhaft lokal indexiert/).waitFor({timeout:90000});
  await frame.locator("#nav-documents").click();await frame.locator("#private-documents").getByRole("button",{name:"Öffnen",exact:true}).first().waitFor({timeout:20000});
  await frame.locator("#private-documents").getByRole("button",{name:"Öffnen",exact:true}).first().click();await frame.locator("#private-detail").locator("pre").waitFor({timeout:15000}).catch(async e=>{console.log("Detail status",await frame.locator("#documents-status").textContent(),"detail",await frame.locator("#private-detail").textContent(),"errors",errors);throw e});
  assert.match(await frame.locator("#private-detail pre").textContent(),/42[,.]00 Euro/);
  await frame.locator("#private-detail .private-preview img").waitFor({timeout:20000});await frame.getByRole("button",{name:"Seite 2",exact:true}).click();await frame.locator("img[alt=\"Original Seite 2\"]").waitFor({timeout:20000});
  const download=c.waitForEvent("download");await frame.getByRole("button",{name:"Original herunterladen",exact:true}).click();assert.ok((await download).suggestedFilename());
  await frame.locator("#nav-research").click();await frame.locator("#private-question").fill("Fortsetzung Betrag");await frame.locator("[data-private-agent=Ananta]").click();await frame.locator("#private-results").getByText(/42,00 Euro/).first().waitFor({timeout:20000});
  await p.getByRole("button",{name:"Beleglabor schließen"}).click();
  await p.evaluate(token=>sessionStorage.setItem("webrtc.oidc.access-token",token),b);await p.reload();
  await selector.locator("option",{hasText:"Other synthetic"}).waitFor({state:"attached"});await selector.selectOption(other);await openButton.click();await frame.locator("#nav-storage").click();
  await frame.locator("#queue").getByText("Keine Pakete in der Warteschlange.").waitFor();
  assert.deepEqual(leaks,[]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
});
