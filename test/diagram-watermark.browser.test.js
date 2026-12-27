import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { createAppServer } from "../src/server.js";

test("existing bpmn.io watermark remains visible and unobstructed on desktop and mobile", {timeout:30000}, async t=>{
  const app=createAppServer({config:{host:"127.0.0.1",port:0,publicOrigin:"",stunUrls:[],turnServers:[],maxRoomParticipants:20,roomIdleTtlMs:60000,signalRateLimit:120,pairWorkspaceEnabled:false}});
  await new Promise((resolve,reject)=>{app.server.once("error",reject);app.server.listen(0,"127.0.0.1",resolve)});
  const origin=`http://127.0.0.1:${app.server.address().port}`;
  t.after(async()=>{for(const socket of app.webSocketServer.clients)socket.terminate();await new Promise(r=>app.server.close(r))});
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  for(const width of [1320,390]){
    const page=await browser.newPage({viewport:{width,height:820}});
    await page.goto(origin+"/?section=diagram");
    const mark=page.locator(".diagram-editor-host .bjs-powered-by");
    await mark.waitFor({state:"visible"});
    await mark.scrollIntoViewIfNeeded();
    const result=await mark.evaluate(el=>{
      const r=el.getBoundingClientRect(),at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2),css=getComputedStyle(el);
      return {url:el.getAttribute("href"),visible:r.width>0&&r.height>0&&css.visibility==="visible"&&Number(css.opacity)>0,uncovered:el===at||el.contains(at)};
    });
    assert.match(result.url,/^https?:\/\/bpmn\.io(?:\/|$)/);
    assert.ok(result.visible&&result.uncovered,JSON.stringify({width,result}));
    await page.close();
  }
});
