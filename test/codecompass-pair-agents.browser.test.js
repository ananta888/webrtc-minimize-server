import assert from "node:assert/strict";
import test from "node:test";
import {generateKeyPairSync,randomBytes} from "node:crypto";
import {SignJWT,createLocalJWKSet,exportJWK} from "jose";
import {chromium,firefox} from "playwright";
import {createAppServer} from "../src/server.js";
import {createOidcVerifier} from "../src/oidc-verifier.js";

test("authenticated encrypted Pair directly links two real viewers, opt-in and revoke, optional actual local model", {timeout:300000}, async t=>{
  const viewer=process.env.CC_VIEWER_HTML;
  if(!viewer){t.skip("Set CC_VIEWER_HTML to the verified standalone viewer");return}
  const model=process.env.CC_BROWSER_MODEL;
  const issuer="https://synthetic-identity.example/realm/test";
  const keys=generateKeyPairSync("ed25519");
  const config={host:"127.0.0.1",port:0,publicOrigin:"",stunUrls:[],turnServers:[],
    maxRoomParticipants:20,roomIdleTtlMs:60000,signalRateLimit:120,pairWorkspaceEnabled:false,
    mediaE2eeMode:"required",authMode:"required",oidcIssuer:issuer,oidcAudience:"human",oidcClientId:"human",
    oidcAlgorithms:["EdDSA"]};
  const oidcVerifier=createOidcVerifier(config,{jwks:createLocalJWKSet({keys:[await exportJWK(keys.publicKey)]})});
  const app=createAppServer({config,oidcVerifier});
  await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});
  const origin="http://127.0.0.1:"+app.server.address().port;
  const room="pair-"+randomBytes(9).toString("hex");
  const browsers=await Promise.all([chromium.launch({headless:true}),firefox.launch({headless:true})]);
  t.after(async()=>{for(const b of browsers)await b.close();for(const socket of app.webSocketServer.clients)socket.terminate();app.server.closeAllConnections();await new Promise(r=>app.server.close(r))});
  const contexts=await Promise.all(browsers.map(b=>b.newContext({viewport:{width:1320,height:820},permissions:[]})));
  const pages=[],popups=[],errors=[],network=[];
  for(const [i,c] of contexts.entries()){
    const token=await new SignJWT({preferred_username:"pair-test-"+i}).setIssuer(issuer).setAudience("human").setSubject("peer-"+i)
      .setIssuedAt().setExpirationTime("10m").setProtectedHeader({alg:"EdDSA"}).sign(keys.privateKey);
    await c.addInitScript(token=>{
      if(location.pathname==="/")sessionStorage.setItem("webrtc.oidc.access-token",token);
      if(navigator.mediaDevices)for(const m of ["getUserMedia","getDisplayMedia"])navigator.mediaDevices[m]=()=>{throw Error("capture forbidden")};
    },token);
    await c.route("**/*",r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin){network.push({host:u.hostname,method:r.request().method()});return r.abort()}
      if(u.pathname==="/codecompass/")return r.fulfill({path:viewer,contentType:"text/html"});
      if(u.pathname.startsWith("/codecompass/api/")){
        if(r.request().method()==="POST"){network.push({host:"shared",method:"POST"});return r.abort()}
        if(u.pathname.endsWith("/auth/session"))return r.fulfill({json:{authenticated:true,roles:[],factor:5}});
        return r.fulfill({status:404,body:""});
      }
      return r.continue()
    });
    c.on("page",p=>p.on("pageerror",e=>errors.push(String(e))));
    const p=await c.newPage();pages.push(p);
    await p.goto(origin+"/?room="+room+"&mode=pair");
    await p.locator("#display-name").fill("Pair test "+i);await p.locator("#room-id").fill(room);
    await p.locator('input[name="room-mode"][value="pair"]').check();
    await p.locator("#join-room").click();
    await p.locator("#connection-status",{hasText:"Signaling verbunden"}).waitFor({timeout:20000});
  }
  for(const [i,p] of pages.entries()){
    await p.locator("#codecompass-navigation").click();
    const panel=p.locator("app-codecompass-room-panel");await panel.locator("summary").click();
    const button=panel.getByRole("button",{name:"Pair-Agenten öffnen",exact:true});
    await button.waitFor();await p.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Pair-Agenten öffnen"&&!b.disabled),{},{timeout:30000});
    const opened=contexts[i].waitForEvent("page");await button.click();
    const popup=await opened;popups.push(popup);
    await popup.waitForURL("**/codecompass/#analysis");
    await popup.getByRole("button",{name:"Zusammenarbeit erlauben",exact:true}).waitFor({timeout:20000});
    assert.equal(await popup.evaluate(()=>sessionStorage.getItem("webrtc.oidc.access-token")),null,"no Meet access token in viewer");
  }
  const [a,b]=popups;
  const openA=a.getByRole("button",{name:"Zusammenarbeit erlauben",exact:true});
  await openA.click();
  const send=a.getByRole("button",{name:"Aufgabe senden",exact:true});
  assert.equal(await send.isDisabled(),true);
  await b.getByRole("button",{name:"Zusammenarbeit erlauben",exact:true}).click();
  await a.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Aufgabe senden"&&!b.disabled),{},{timeout:20000});
  if(model){
    await b.getByRole("button",{name:"Browser-Modell einrichten",exact:true}).click();
    const details=b.locator("cc-chat details.setup");
    await details.waitFor({state:"visible"});
    if(!(await details.evaluate(el=>el.open)))await details.locator("summary").click();
    await b.locator('select[aria-label="Modell"]').selectOption("mini");
    await b.getByLabel("Basismodell 0,6B").setInputFiles(model);
    assert.equal(await b.getByLabel("LoRA",{exact:true}).inputValue(),"");
    await b.getByLabel("KI-Einstellungen schließen").click();
    await b.getByRole("button",{name:"Browser-Modell laden",exact:true}).click();
    try{await b.locator("cc-chat [role=status]").filter({hasText:/Browser-Modell geladen|Browser-Modell konnte nicht/}).waitFor({timeout:150000});assert.match(await b.locator("cc-chat [role=status]").allTextContents().then(x=>x.join(" ")),/Browser-Modell geladen · bereit/);}
    catch(e){console.log("browser warm-up status",await b.locator("cc-chat [role=status]").allTextContents());throw e}
    console.log("Browser Qwen warm-up complete on receiving Firefox only");
  }
  const integral=process.env.CC_MODEL_CHALLENGE==="integral";
  await a.getByLabel("Meet-Aufgabe").fill(integral?"Wenn das Integral von 0 bis 2 den Wert 2 hat, wie lautet der Wert des Integrals von 2 bis 0? Antworte nur mit der Zahl.":"Was ist 1+1? Antworte nur mit der Zahl.");
  await send.click();
  await b.getByText("Andere Person fragt · ungeprüft",{exact:true}).waitFor();
  assert.equal(await b.getByRole("button",{name:"Antwort freigeben",exact:true}).count(),0);
  if(model){
    await b.getByRole("button",{name:/lokal bearbeiten/}).click();
    await b.getByRole("button",{name:"Antwort freigeben",exact:true}).waitFor({timeout:150000});
    await b.getByRole("button",{name:"Antwort freigeben",exact:true}).click();
    const response=a.locator(".received");await response.waitFor();
    const text=await response.innerText();
    const receipt=await a.getByText(/Ausführung laut Pair-Gerät/).innerText();
    console.log("Real local model result:",text.slice(0,200),receipt);
    if(integral)assert.match(text,/(?:−|-|minus)\s*2/i);else assert.match(text.trim(),/^(?:1\s*\+\s*1\s*=\s*)?2[.!]?$/);
    assert.match(receipt,/Browser-Qwen.*bereits geladen.*ms/);
  }else{
    await b.getByRole("button",{name:"Auftrag abbrechen",exact:true}).click();
    await a.getByLabel("Meet-Aufgabe").waitFor();
  }
  await b.getByRole("button",{name:"Freigabe beenden",exact:true}).click();
  await a.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Aufgabe senden"&&b.disabled),{},{timeout:15000});
  await b.getByRole("button",{name:"Zusammenarbeit erlauben",exact:true}).click();
  await a.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Aufgabe senden"&&!b.disabled),{},{timeout:15000});
  await pages[1].locator("app-codecompass-room-panel").getByRole("button",{name:"Pair-Agenten trennen",exact:true}).click();
  await b.getByRole("button",{name:"Freigabe beenden",exact:true}).waitFor({state:"hidden",timeout:10000});
  await a.waitForFunction(()=>[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Aufgabe senden"&&b.disabled),{},{timeout:15000});
  await pages[1].locator(".nav-item",{hasText:"Live"}).click();
  await pages[1].locator("#leave-room").click();
  await a.getByRole("button",{name:"Freigabe beenden",exact:true}).waitFor({state:"hidden",timeout:10000});
  assert.deepEqual(network.filter(x=>x.method==="POST"),[],"no external or shared inference POST");
  assert.deepEqual(errors,[]);
  console.log("Same-machine Chromium/Firefox real authenticated encrypted transport, explicit opt-in, revoke and no paid calls PASS; local model "+(model?"executed":"not executed"));
});
