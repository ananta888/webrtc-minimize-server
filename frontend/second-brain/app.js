"use strict";
(async()=>{
const relay=await createSecondBrainRelay();
const scope=relay.scope;
document.querySelector("main").hidden=false;
const $=id=>document.getElementById(id);
const token="";
const isFramework=false;
if(!isFramework)$("vault-section").hidden=true;
const AAD=new TextEncoder().encode("ananta-second-brain-letter-v1");
const LIMIT=16*1024*1024;
function say(id,t,bad=false){const e=$(id);e.textContent=t;e.className=bad?"warn":"ok"}
function node(tag,text){const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e}
function card(parent,title){const e=node("div");e.className="card";if(title)e.append(node("strong",title));parent.append(e);return e}
function btn(parent,title,fn){const b=node("button",title);b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){say("capture-status",e.message,true)}finally{b.disabled=false}};parent.append(b);return b}
function b64(arr){let s="";for(let i=0;i<arr.length;i+=0x8000)s+=String.fromCharCode(...arr.subarray(i,i+0x8000));return btoa(s)}
const dbp=new Promise((resolve,reject)=>{const r=indexedDB.open("sb-meet-queue-"+scope,1);r.onupgradeneeded=()=>r.result.createObjectStore("q",{keyPath:"id"});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
async function tx(mode,fn){const db=await dbp;return new Promise((res,rej)=>{const t=db.transaction("q",mode);const r=fn(t.objectStore("q"));t.oncomplete=()=>res(r.result);t.onerror=()=>rej(t.error)})}
function download(file){const a=node("a");const u=URL.createObjectURL(file);a.href=u;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),3000)}
const pendingPages=[];
const previewUrls=[],cameraInfo=new WeakMap(),pageStates=new WeakMap();
let activeIndex=0,renderGeneration=0,lab=null,resultTab="list",drawing=false,zoom=1,selectedPanel="scan";
const svgNS="http://www.w3.org/2000/svg";
function state(file){let s=pageStates.get(file);if(!s){s={adjust:{...SB_OCR.defaults},zones:[],mode:"whole",ow:0,oh:0};pageStates.set(file,s)}return s}
function active(){return pendingPages[activeIndex]}
function showPanel(k,load=true){if(k==="vault"&&!isFramework)return;selectedPanel=k;
 if(k!=="scan"&&SB_CAMERA.active)SB_CAMERA.stop("Kamera beim Verlassen des Labors ausgeschaltet.");
 $("scanner-panel").hidden=k!=="scan";$("storage-panel").hidden=k!=="storage";$("vault-section").hidden=k!=="vault";$("research-panel").hidden=k!=="research";$("documents-panel").hidden=k!=="documents";if(k!=="documents")clearDocuments();if(k!=="research"){$("private-results").replaceChildren();$("private-query-status").textContent="";}
 for(const n of ["scan","storage","documents","research","vault"])$("nav-"+n).setAttribute("aria-pressed",String(k===n));
 $("storage-draft").textContent=pendingPages.length+" offene Seite(n) im Arbeitsspeicher. Gespeicherte Pakete bleiben bei Aktualisierung erhalten.";
 if(k==="scan")showPages();if(k==="documents"&&load)loadDocuments();
}
$("nav-vault").hidden=!isFramework;for(const k of ["scan","storage","documents","research","vault"])$("nav-"+k).onclick=()=>showPanel(k);
let documentRows=[],documentGeneration=0,documentUrls=[];
function clearDocuments(){
 documentGeneration++;documentRows=[];for(const url of documentUrls)URL.revokeObjectURL(url);documentUrls=[];
 $("private-documents").replaceChildren();$("private-detail").replaceChildren();$("documents-status").textContent="";
}
async function documentsCall(body,binary=false){
 const result=await relay.call("capture/documents",body);
 return binary?new Blob([from64(result.binary)],{type:result.mime}):result;
}
function renderDocuments(){
 const term=$("document-filter").value.toLocaleLowerCase("de"),target=$("private-documents");target.replaceChildren();
 const rows=documentRows.filter(d=>[d.filename,d.meta?.sender?.value,d.meta?.subject?.value,d.meta?.category].some(x=>String(x||"").toLocaleLowerCase("de").includes(term)));
 if(!rows.length)target.append(node("p",documentRows.length?"Keine Treffer.":"Noch keine Dokumente vorhanden."));
 for(const d of rows){const c=card(target,d.filename);showMeta(c,{...d.meta,deadline_candidates:d.meta.deadline_candidates||[]});c.append(node("small",(d.meta.page_count||1)+" Seite(n) · Semantik: "+d.semantic));btn(c,"Öffnen",()=>showPrivateDocument(d.id))}
}
async function loadDocuments(){
 const gen=++documentGeneration;say("documents-status","Lade deine private Ablage …");
 try{const j=await documentsCall({action:"list"});if(gen!==documentGeneration||selectedPanel!=="documents")return;documentRows=j.documents;renderDocuments();say("documents-status",documentRows.length+" Dokument(e) · Framework verbunden.")}
 catch(e){if(gen===documentGeneration&&selectedPanel==="documents")say("documents-status",e.message,true)}
}
function docAction(parent,title,question,run){
 const box=card(parent,title);const b=btn(box,title,()=>{b.hidden=true;box.append(node("p",question));btn(box,"Abbrechen",()=>{box.remove()});btn(box,"Ausdrücklich bestätigen",async()=>{try{await run();box.remove()}catch(e){say("documents-status",e.message,true)}})});
}
async function showPrivateDocument(id){
 const gen=++documentGeneration;for(const url of documentUrls)URL.revokeObjectURL(url);documentUrls=[];
 const target=$("private-detail");target.replaceChildren();say("documents-status","Lade Original und OCR …");
 try{
 const d=await documentsCall({action:"detail",id});if(gen!==documentGeneration||selectedPanel!=="documents")return;
 const c=card(target,d.filename);showMeta(c,{...d.meta,deadline_candidates:d.meta.deadline_candidates||[]});
 const imagebox=card(c,"Originalvorschau"),pages=Math.min(10,d.meta.page_count||1);
 const preview=async(page)=>{try{const blob=await documentsCall({action:"page",id,page},true);if(gen!==documentGeneration||selectedPanel!=="documents")return;for(const url of documentUrls)URL.revokeObjectURL(url);documentUrls=[];const url=URL.createObjectURL(blob);documentUrls.push(url);const img=node("img");img.src=url;img.alt="Original Seite "+page;imagebox.querySelector(".private-preview")?.remove();const wrap=node("div");wrap.className="private-preview";wrap.append(img);imagebox.append(wrap)}catch{say("documents-status","Seitenvorschau nicht verfügbar. Original kann heruntergeladen werden.",true)}};
 for(let page=1;page<=pages;page++)btn(imagebox,"Seite "+page,()=>preview(page));
 btn(imagebox,"Original herunterladen",async()=>{try{const blob=await documentsCall({action:"original",id},true);download(new File([blob],d.filename,{type:"application/octet-stream"}))}catch(e){say("documents-status",e.message,true)}});
 const text=node("pre",d.text);text.className="quote";c.append(text);
 docAction(c,"Semantisch indexieren","Erkannten Text zusätzlich im lokalen CPU-LightRAG-Index freigeben?",async()=>{const r=await documentsCall({action:"index",id,confirm:id});say("documents-status",r.status||"Indexauftrag erteilt.");await loadDocuments()});
 docAction(c,"Semantik entfernen","Nur den semantischen Indexeintrag dieses Dokuments entfernen?",async()=>{const r=await documentsCall({action:"remove-index",id,confirm:id});say("documents-status",r.status||"Indexentfernung angefordert.");await loadDocuments()});
 for(const v of d.meta.deadline_candidates||[])docAction(c,"Fristvorschlag "+v.value,"Frist am Original geprüft? Nur bestätigtes Datum wird an privates n8n übergeben, kein Termin automatisch angelegt.",async()=>{const r=await documentsCall({action:"deadline",id,due_date:v.value,confirm:id});say("documents-status","Vorschlag: "+String(r.proposal?.remind_on||"kein bestätigter Vorschlag"))});
 docAction(c,"Dokument löschen","Dieses Dokument und lokales Original endgültig löschen? Frühere Sicherungen bleiben erhalten.",async()=>{await documentsCall({action:"delete",id,confirm:id});target.replaceChildren();await loadDocuments()});
 say("documents-status","Dokument geladen. OCR und Fristen bitte am Original prüfen.");
 await preview(1);
 }catch(e){if(gen===documentGeneration&&selectedPanel==="documents")say("documents-status",e.message,true)}
}
$("documents-refresh").onclick=()=>loadDocuments();
$("document-filter").oninput=()=>renderDocuments();
let researchGeneration=0;
for(const b of document.querySelectorAll("[data-private-agent]"))b.onclick=async()=>{
 const question=$("private-question").value.trim(),target=$("private-results"),buttons=[...document.querySelectorAll("[data-private-agent]")];
 if(!question){say("private-query-status","Bitte eine Frage eingeben.",true);return}
 const gen=++researchGeneration;target.replaceChildren();buttons.forEach(x=>x.disabled=true);
 say("private-query-status",b.dataset.privateAgent+" sucht in deinen lokalen Quellen …");
 try{
  const j=await relay.call("capture/query",{query:question,agent:b.dataset.privateAgent});
  if(gen!==researchGeneration||selectedPanel!=="research")return;
  target.append(node("strong",j.agent+" · "+j.mode));
  if(j.agent==="Luna")target.append(node("p","OCR und abgeleitete Fristen sind unbestätigt. Prüfe jede Fundstelle am Original."));
  if(!j.sources.length)target.append(node("p","Keine Treffer, keine Antwort erzeugt."));
  for(const item of j.sources){const c=card(target,item.source+" · "+(item.page?"Seite "+item.page:"Abschnitt "+((item.part||0)+1))+" · "+(item.retrieval==="semantic"?"BGE-M3 / LightRAG":"FTS5"));const q=node("p",item.quote);q.className="quote";c.append(q);if(/^[a-f0-9]{64}$/.test(item.id||""))btn(c,"Dokument öffnen",async()=>{showPanel("documents",false);await loadDocuments();await showPrivateDocument(item.id)})}
  say("private-query-status","Recherche abgeschlossen.");
 }catch(e){if(selectedPanel==="research")say("private-query-status",e.message||"Framework nicht erreichbar.",true)}finally{buttons.forEach(x=>x.disabled=false)}
};
$("storage-shortcut").onclick=()=>showPanel("storage");$("save").onclick=()=>showPanel("storage");
$("open").onclick=()=>$("capture").click();
function removePage(file){const i=pendingPages.indexOf(file);if(i<0)return false;if(SB_OCR.busy())SB_OCR.cancel();pendingPages.splice(i,1);activeIndex=Math.max(0,Math.min(activeIndex,pendingPages.length-1));showPages();return true}
function setControls(s){
 const a=s?.adjust||SB_OCR.defaults;
 for(const k of ["tilt","light","contrast","soft"])$(k).value=a[k];
 $("gray").setAttribute("aria-pressed",String(a.gray));
 $("deg").textContent=+(a.turn+a.tilt).toFixed(1)+"°";$("pct").textContent=a.contrast+" %";$("lightVal").textContent=a.light+" %";$("blurValue").textContent=a.soft+" px";
 $("modes").value=s?.mode||"whole";$("zoneCount").textContent=(s?.zones.length||0)+" Rahmen";
 $("draw").setAttribute("aria-pressed",String(drawing));$("draw").textContent=drawing?"Abbrechen":"+ Rahmen ziehen";
 const editor=$("zone-editor");editor.replaceChildren();
 for(const z of s?.zones||[]){
   const row=node("div");row.className="field";const input=node("input");input.value=z.name;input.maxLength=60;input.setAttribute("aria-label","Zonenname");
   input.onchange=()=>{z.name=input.value.trim().slice(0,60)||z.id;invalidateActive("Zonenname geändert · neu scannen.")};
   row.append(input);btn(row,"×",()=>{s.zones=s.zones.filter(x=>x!==z);invalidateActive("Zone entfernt · neu scannen.")});editor.append(row);
 }
}
function invalidateActive(message){const f=active();if(!f)return;if(SB_OCR.busy())SB_OCR.cancel();SB_OCR.invalidate(f);drawing=false;say("ocr-status",message);showPages()}
function moveFrames(s,before,after){
 if(!s.ow||!s.oh)return;
 const scale=Math.min(1,2200/Math.max(s.ow,s.oh)),w=Math.max(1,Math.round(s.ow*scale)),h=Math.max(1,Math.round(s.oh*scale));
 const from=SB_OCR.rotation(before,w,h),to=SB_OCR.rotation(after,w,h),clip=v=>Math.max(0,Math.min(1,v));
 for(const q of s.zones){const {x,y,w,h}=q;
   q.anchors??=[[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(([u,v])=>from.matrix.inverse().transformPoint({x:u*from.width,y:v*from.height}));
   const pts=q.anchors.map(p=>to.matrix.transformPoint(p)),xs=pts.map(p=>p.x/to.width),ys=pts.map(p=>p.y/to.height);
   const l=clip(Math.min(...xs)),t=clip(Math.min(...ys));Object.assign(q,{x:l,y:t,w:clip(Math.max(...xs))-l,h:clip(Math.max(...ys))-t})
 }
}
function modify(change){
 const f=active();if(!f)return;const s=state(f),before=s.adjust,a={...before,...change};
 if(before.turn!==a.turn||before.tilt!==a.tilt)moveFrames(s,before,a);
 s.adjust=a;invalidateActive("Bild geändert · Original unverändert · neu scannen.")
}
for(const k of ["tilt","light","contrast","soft"])$(k).onchange=()=>modify({[k]:Number($(k).value)});
$("clean").onclick=()=>modify({...SB_OCR.defaults});
$("left90").onclick=()=>{const f=active();if(f)modify({turn:(state(f).adjust.turn+270)%360})};
$("right90").onclick=()=>{const f=active();if(f)modify({turn:(state(f).adjust.turn+90)%360})};
$("gray").onclick=()=>{const f=active();if(f)modify({gray:!state(f).adjust.gray})};
$("modes").onchange=()=>{const f=active();if(f){state(f).mode=$("modes").value;invalidateActive("Verfahren geändert · neu scannen.")}};
$("ocr-lang").onchange=$("ocr-layout").onchange=()=>invalidateActive("OCR-Einstellung geändert · neu scannen.");
$("draw").onclick=()=>{const f=active();if(!f)return;if(SB_OCR.busy())SB_OCR.cancel();drawing=!drawing;if(drawing){state(f).mode="zones";$("scan-display").value="processed"}showPages()};
$("clearZones").onclick=()=>{const f=active();if(f&&state(f).zones.length&&confirm("Alle Rahmen dieser Seite bewusst entfernen?")){state(f).zones=[];invalidateActive("Rahmen entfernt.")}};
function zoneOverlay(surface,s,file){
 const layer=document.createElementNS(svgNS,"svg");layer.setAttribute("viewBox","0 0 1000 1000");layer.setAttribute("preserveAspectRatio","none");layer.classList.add("zone-layer");layer.classList.toggle("drawing",drawing);surface.append(layer);
 const rect=(z)=>{const r=document.createElementNS(svgNS,"rect");for(const [k,v] of Object.entries({x:z.x*1000,y:z.y*1000,width:z.w*1000,height:z.h*1000}))r.setAttribute(k,String(v));return r};
 for(const z of s.zones){const r=rect(z),t=document.createElementNS(svgNS,"text");t.setAttribute("x",String(z.x*1000));t.setAttribute("y",String(Math.max(15,z.y*1000)));t.setAttribute("font-size","16");t.textContent=z.name;layer.append(r,t)}
 let draft=null;
 const point=e=>{const r=layer.getBoundingClientRect(),clip=x=>Math.max(0,Math.min(1,x));return [clip((e.clientX-r.left)/r.width),clip((e.clientY-r.top)/r.height)]};
 layer.onpointerdown=e=>{if(!drawing)return;layer.setPointerCapture(e.pointerId);const r=rect({x:0,y:0,w:0,h:0});layer.append(r);draft={node:r,start:point(e)}};
 layer.onpointermove=e=>{if(!draft)return;const [x,y]=point(e),[a,b]=draft.start;const q={x:Math.min(x,a),y:Math.min(y,b),w:Math.abs(x-a),h:Math.abs(y-b)};draft.q=q;for(const [k,v] of Object.entries({x:q.x*1000,y:q.y*1000,width:q.w*1000,height:q.h*1000}))draft.node.setAttribute(k,String(v))};
 layer.onpointerup=e=>{if(!draft)return;layer.onpointermove(e);const q=draft.q;if(q&&q.w>.008&&q.h>.006&&s.zones.length<20){let n=1;while(s.zones.some(x=>x.id==="z"+n))n++;s.zones.push({id:"z"+n,name:"feld_"+n,...q});s.mode="zones";invalidateActive("Rahmen gezeichnet · Zonen-OCR starten.")}else{draft.node.remove();draft=null}};
 layer.onpointercancel=()=>{if(draft)draft.node.remove();draft=null};
}
function resultView(pre){
 const out=$("out"),fields=$("list"),selected=$("selected-region"),legend=$("geometry-legend");
 for(const b of document.querySelectorAll("#tabs [data-tab]"))b.setAttribute("aria-pressed",String(b.dataset.tab===resultTab));
 fields.hidden=resultTab!=="list";selected.hidden=resultTab!=="list";legend.hidden=resultTab!=="list";out.hidden=resultTab==="list";
 out.textContent=resultTab==="json"?JSON.stringify(pre||{},null,2):pre?.text||"Noch kein Text erkannt.";
}
for(const b of document.querySelectorAll("#tabs [data-tab]"))b.onclick=()=>{resultTab=b.dataset.tab;resultView(active()?SB_OCR.get(active()):null)};
$("copy").onclick=async()=>{const f=active(),pre=f&&SB_OCR.get(f);if(!pre)return;if(!confirm("Erkannten Klartext oder JSON bewusst in deine Zwischenablage kopieren?"))return;try{await navigator.clipboard.writeText(resultTab==="text"?pre.text:JSON.stringify(pre,null,2));say("ocr-status","Lokal in Zwischenablage kopiert.")}catch{say("ocr-status","Kopieren nicht verfügbar.",true)}};
function fit(v){zoom=Math.max(1,Math.min(3,v));$("fit").textContent=zoom===1?"Einpassen":Math.round(zoom*100)+" % · Fit";lab?.setZoom(zoom);if(zoom===1)$("view").scrollTo(0,0)}
$("minus").onclick=()=>fit(zoom-0.25);$("plus").onclick=()=>fit(zoom+0.25);$("fit").onclick=()=>fit(1);
$("gran").onchange=()=>lab?.setKind($("gran").value);
$("backPage").onclick=()=>{if(activeIndex>0){activeIndex--;zoom=1;showPages()}};
$("forwardPage").onclick=()=>{if(activeIndex+1<pendingPages.length){activeIndex++;zoom=1;showPages()}};
$("page-remove").onclick=()=>{const f=active();if(f)removePage(f)};
new ResizeObserver(()=>{if(selectedPanel==="scan"&&lab)lab.setZoom(zoom)}).observe($("view"));
async function showPages(){
 const generation=++renderGeneration;for(const u of previewUrls)URL.revokeObjectURL(u);previewUrls.length=0;lab=null;
 const target=$("pages");target.replaceChildren();$("list").replaceChildren();$("selected-region").replaceChildren();$("geometry-legend").replaceChildren();
 const file=active(),s=file?state(file):null,pre=file?SB_OCR.get(file):null;
 $("paperArea").classList.toggle("has-pages",!!file);$("currentDoc").textContent=file?file.name+" · "+pendingPages.length+" Seite(n)":"Noch kein Dokument";
 $("pageNo").textContent=pendingPages.length?(activeIndex+1)+" / "+pendingPages.length:"0 / 0";
 $("backPage").disabled=activeIndex===0;$("forwardPage").disabled=activeIndex+1>=pendingPages.length;$("page-remove").disabled=!file;
 setControls(s);resultView(pre);SB_CAMERA.update();
 if(!file){target.append(node("p","Eigene Datei öffnen oder Kamera starten."));return}
 const display=$("scan-display").value;

 if(file.type==="application/pdf"){target.append(node("p","PDF wird am Framework lokal verarbeitet."));return}
 if(display==="text"){const t=node("pre",pre?.text||"Noch kein Text erkannt.");t.className="quote";target.append(t);return}
 let blob=file,shownPre=pre;
 const processed=display==="processed"||(display==="overlay"&&SB_OCR.adjusted(s.adjust));
 if(processed){
   try{const img=await SB_OCR.preview(file,s.adjust);if(generation!==renderGeneration)return;blob=img.blob;s.ow=img.originalWidth;s.oh=img.originalHeight;if(!shownPre)shownPre={width:img.width,height:img.height}}
   catch{target.append(node("p","OCR-Bildvorschau nicht verfügbar."));return}
 }
 const url=URL.createObjectURL(blob);previewUrls.push(url);
 const outer=SB_GEOMETRY.render(url,shownPre,{scrollParent:$("view")});outer.classList.add("lab-overlay");target.append(outer);lab=outer.lab;
 lab.heading.hidden=true;lab.tools.hidden=true;
 $("geometry-legend").append(lab.legend,lab.caption);$("selected-region").append(lab.info);$("list").append(lab.list);
 lab.setKind($("gran").value);lab.setOverlay(display==="overlay");
 lab.img.addEventListener("load",()=>{if(generation!==renderGeneration)return;if(!processed){s.ow=lab.img.naturalWidth;s.oh=lab.img.naturalHeight}fit(zoom)});
 if(lab.img.complete&&lab.img.naturalWidth){if(!processed){s.ow=lab.img.naturalWidth;s.oh=lab.img.naturalHeight}fit(zoom)}
 if(display!=="image")zoneOverlay(lab.surface,s,file);
 resultView(pre)
}
SB_OCR.bind(showPages);SB_OCR.bindSettings(file=>state(file));
function appendFiles(files){
 if(!files.length)return false;
 for(const f of files)if(f.size<1||!["image/jpeg","image/png","image/webp","application/pdf"].includes(f.type))throw Error("Nur JPG/PNG/WEBP/PDF.");
 const proposed=[...pendingPages,...files];
 if(proposed.length>10||proposed.reduce((n,f)=>n+f.size,0)>LIMIT||proposed.length>1&&proposed.some(f=>f.type==="application/pdf"))throw Error("Maximal 10 Fotoseiten / 16 MB insgesamt; PDF separat. Original wurde nicht verkleinert.");
 pendingPages.push(...files);activeIndex=pendingPages.length-1;zoom=1;$("scan-display").value="overlay";showPages();return true;
}
function autoScan(){if($("ocr-auto").checked)SB_OCR.run([...pendingPages])}
function addSelected(){const files=[...$("capture").files];if(!files.length)return false;const changed=appendFiles(files);$("capture").value="";return changed}
function selected(){try{const changed=addSelected();say("capture-status",pendingPages.length+" Seite(n) im Arbeitsspeicher, noch nicht abgelegt.");if(changed)autoScan()}catch(e){$("capture").value="";say("capture-status",e.message,true)}}
SB_CAMERA.bind({add(file,meta){cameraInfo.set(file,meta);appendFiles([file]);autoScan()},remove:removePage,contains:file=>pendingPages.includes(file)});
$("scan-display").onchange=()=>{drawing=false;showPages()};
$("capture").onchange=selected;$("add-page").onclick=selected;
$("ocr-run").onclick=()=>{try{addSelected();const f=active();if(!f)throw Error("Zuerst eine Datei oder Kameraaufnahme wählen.");drawing=false;SB_OCR.run([f],true)}catch(e){say("ocr-status",e.message,true)}};
$("ocr-cancel").onclick=()=>SB_OCR.cancel();
showPages();
async function buildPayload(files){
 if(!isSecureContext||!crypto.subtle)throw Error("Sicherer Kontext (HTTPS oder localhost) erforderlich.");
 if(!files.length||files.length>10||files.reduce((n,f)=>n+f.size,0)>LIMIT)throw Error("1–10 Seiten, insgesamt bis 16 MB.");
 const pages=[];
 for(const file of files){const page={mime:file.type,data:b64(new Uint8Array(await file.arrayBuffer()))};const pre=SB_OCR.get(file);if(pre)page.preliminary_ocr=pre;pages.push(page)}
 return new TextEncoder().encode(JSON.stringify({filename:files[0].name,pages}));
}
async function encryptFile(files,password){
 if(!isSecureContext||!crypto.subtle)throw Error("Sicherer Kontext (HTTPS oder localhost) erforderlich.");
 if(password.length<12)throw Error("Mindestens 12 Zeichen.");
 if(!files.length||files.length>10||files.reduce((n,f)=>n+f.size,0)>LIMIT)throw Error("1–10 Seiten, insgesamt bis 16 MB.");
 const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
 const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveKey"]);
 const key=await crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:600000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,["encrypt"]);
 const payload=await buildPayload(files);
 const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:AAD},key,payload));
 return {v:1,kdf:"PBKDF2-SHA256",iterations:600000,cipher:"AES-256-GCM",salt:b64(salt),iv:b64(iv),ciphertext:b64(encrypted)};
}
function canon(v){return JSON.stringify(v,Object.keys(v).sort())}
async function hashPack(pack){return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canon(pack))))].map(x=>x.toString(16).padStart(2,"0")).join("")}
function from64(s){return Uint8Array.from(atob(s),x=>x.charCodeAt(0))}
async function verifyReceipt(receipt){
 const body=receipt?.body;
 if(!body||Object.keys(body).sort().join(",")!=="envelope_sha256,indexed,pages,v"||body.v!==1||body.indexed!==true||!Number.isInteger(body.pages)||body.pages<1||body.pages>10||!/^([a-f0-9]{64})$/.test(body.envelope_sha256))throw Error("Importbeleg ungültig.");
 const receiptKey=await relay.receiptKey();
 const key=await crypto.subtle.importKey("spki",from64(receiptKey.spki),{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
 const ok=await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key,from64(receipt.signature),new TextEncoder().encode(canon(body)));
 if(!ok)throw Error("Importbeleg nicht vom Framework signiert.");
 const rows=await tx("readonly",o=>o.getAll());
 const row=rows.find(x=>x.hash===body.envelope_sha256);
 if(!row)throw Error("Kein entsprechendes Paket in dieser Warteschlange.");
 row.received=true;row.receipt=receipt;if(row.direct)delete row.pack;
 await tx("readwrite",o=>o.put(row));await showQueue();
 say("capture-status","Importbeleg gültig: "+body.pages+" Seite(n) dauerhaft lokal indexiert. Warteschlange kann jetzt geleert werden.");
}
$("verify-receipt").onclick=async()=>{try{const f=$("receipt").files[0];if(!f||f.size>4096)throw Error("Gültigen Importbeleg wählen.");await verifyReceipt(JSON.parse(await f.text()))}catch(e){say("capture-status",e.message,true)}};
$("secure").textContent=isSecureContext&&crypto.subtle?"Sicherer Browserkontext · private Übertragung":"Kein sicherer Browserkontext. Nur HTTPS oder localhost verwenden.";
$("encrypt").onclick=async()=>{const pass=$("pass").value;const b=$("encrypt");b.disabled=true;try{addSelected();if(!pendingPages.length)throw Error("Datei auswählen.");if(pass!==$("repeat").value)throw Error("Passphrasen stimmen nicht überein.");if(SB_CAMERA.active)SB_CAMERA.stop("Kamera für die Verschlüsselung ausgeschaltet.");if(SB_OCR.busy())SB_OCR.cancel("Vor-OCR beendet; bereits fertige Ergebnisse werden verschlüsselt.");say("capture-status","Verschlüssele lokal …");const pack=await encryptFile(pendingPages,pass);const id=crypto.randomUUID(),hash=await hashPack(pack);await tx("readwrite",s=>s.add({id,hash,pack,received:false}));pendingPages.length=0;activeIndex=0;showPages();showPanel("storage");$("capture").value="";$("pass").value="";$("repeat").value="";say("capture-status","Nur Chiffretext offline gespeichert · auf diesem Gerät eingereiht. Noch nicht empfangen/indexiert.");await showQueue()}catch(e){say("capture-status",e.message,true)}finally{b.disabled=false}};
let sending=false;
const encryptedOption=$("optional-encryption");
try{encryptedOption.checked=localStorage.getItem("sb-meet-optional-encryption-"+scope)==="yes"}catch{}
function applyMode(){
 $("encryption-fields").hidden=!encryptedOption.checked;
 $("send-direct").hidden=encryptedOption.checked;
}
encryptedOption.onchange=()=>{try{localStorage.setItem("sb-meet-optional-encryption-"+scope,encryptedOption.checked?"yes":"no")}catch{}applyMode()};
applyMode();
async function sendPending(force=false){
 if(sending||!navigator.onLine||!isSecureContext||(isFramework&&!token))return;
 sending=true;
 try{
  const rows=await tx("readonly",o=>o.getAll());
  for(const row of rows.filter(x=>x.direct&&!x.received&&x.pack&&(force||!x.blocked))){
   say("capture-status","Übertrage zum Framework · lokale OCR läuft …");
   try{
    const j=await relay.call("capture/import",{package:row.pack});
    await verifyReceipt(j.receipt);
   }catch(e){say("capture-status",e.message.includes("Scan lokal")?e.message:"Noch nicht bestätigt · Scan lokal gespeichert. Später erneut versuchen.",true);break}
  }
 }finally{sending=false;await showQueue()}
}
$("send-direct").onclick=async()=>{
 const b=$("send-direct");b.disabled=true;
 try{
  addSelected();if(!pendingPages.length)throw Error("Datei oder Foto auswählen.");
  if(SB_CAMERA.active)SB_CAMERA.stop("Kamera für die Ablage ausgeschaltet.");
  if(SB_OCR.busy())SB_OCR.cancel("Vor-OCR beendet; fertige Ergebnisse werden übernommen.");
  const pack={v:2,kind:"direct",payload:b64(await buildPayload(pendingPages))};
  const id=crypto.randomUUID(),hash=await hashPack(pack);
  await tx("readwrite",s=>s.add({id,hash,pack,direct:true,received:false}));
  pendingPages.length=0;activeIndex=0;showPages();showPanel("storage");$("capture").value="";
  say("capture-status","Scan lokal gespeichert · warte auf bestätigten Framework-Import.");
  await showQueue();await sendPending(true);
 }catch(e){say("capture-status",e.message,true)}finally{b.disabled=false}
};
for(const k of ["storage-shortcut","save"])$(k).onclick=()=>{showPanel("storage");if(!encryptedOption.checked)$("send-direct").click()};
async function showQueue(){
 const q=$("queue");q.replaceChildren();let all;
 try{all=await tx("readonly",s=>s.getAll())}catch{say("capture-status","Offline-Speicher nicht verfügbar.",true);return}
 if(!all.length)q.append(node("p","Keine Pakete in der Warteschlange."));
 for(const row of all){
  if(!row.hash&&row.pack){row.hash=await hashPack(row.pack);await tx("readwrite",s=>s.put(row))}
  const c=card(q,(row.direct?"Direkter Scan ":"Verschlüsseltes Paket ")+row.id.slice(0,8));
  c.append(node("p",row.received?"Dauerhaft lokal indexiert · Importbeleg geprüft":row.direct?"Auf diesem Gerät gespeichert · noch nicht bestätigt":row.exported?"Manuell exportiert · Empfang/Indexierung noch nicht bestätigt":"Auf diesem Gerät eingereiht · nicht empfangen"));
  if(row.direct&&!row.received){btn(c,"Erneut übertragen",()=>sendPending(true));}
  if(!row.direct&&row.pack){
   const file=()=>new File([JSON.stringify(row.pack)],"brief-"+row.id+".sbpack",{type:"application/octet-stream"});
   const exported=async()=>{row.exported=true;await tx("readwrite",s=>s.put(row));await showQueue()};
   btn(c,"Herunterladen",async()=>{download(file());await exported()});
   if(navigator.share&&navigator.canShare?.({files:[file()]}))btn(c,"Teilen",async()=>{try{await navigator.share({files:[file()],title:"Verschlüsselter Brief"});await exported()}catch(e){if(e.name!=="AbortError")throw e}});

  }
  const remove=btn(c,"Aus Warteschlange entfernen",async()=>{if(row.received&&confirm("Bestätigt indexiert. Nur den lokalen Warteschlangeneintrag entfernen?")){await tx("readwrite",s=>s.delete(row.id));await showQueue()}});remove.disabled=!row.received;
 }
}
window.addEventListener("online",()=>sendPending());document.addEventListener("visibilitychange",()=>{if(!document.hidden)sendPending()});
setInterval(()=>{if(!document.hidden)sendPending()},15000);
function showMeta(p,m){p.append(node("small",m.ocr+" · Kategorie: "+m.category+" (Vorschlag)"));for(const [title,field] of [["Absender",m.sender],["Datum",m.date],["Betreff",m.subject]])if(field){p.append(node("p",title+": "+field.value));const q=node("small",field.evidence+" · "+field.confidence);p.append(q)}for(const d of m.deadline_candidates){const x=node("p","Mögliche Frist: "+d.value+" · "+d.evidence);x.className="warn";p.append(x)}}
function hasDrafts(){return pendingPages.length>0||SB_CAMERA.active||!$("camera-stop").disabled||SB_OCR.busy()||
 [...document.querySelectorAll('input[type="file"]')].some(x=>x.files?.length)||
 [...document.querySelectorAll('input[type="password"]')].some(x=>x.value.length>0);}
let swRegistration=null;
function updateMessage(text){$("update-status").textContent=text;}
window.addEventListener("beforeunload",e=>{if(hasDrafts()){e.preventDefault();e.returnValue="";}});
$("update-app").onclick=async()=>{
 if(hasDrafts()){updateMessage("Aktualisierung zurückgestellt: Bitte offene Fotos/Dateien zuerst ablegen, importieren oder bewusst entfernen. Kein Entwurf gelöscht.");return}
 if(!navigator.onLine){updateMessage("Offline: Aktualisierung später online starten. Warteschlange bleibt erhalten.");return}
 const b=$("update-app");b.disabled=true;updateMessage("Neue Version prüfen …");
 try{
   const r=await fetch("./release.json",{cache:"no-store"});
   if(!r.ok)throw Error("Release nicht erreichbar");
   const release=await r.json();if(!Number.isInteger(release.version)||release.version<1)throw Error("Release nicht gültig");
   if(swRegistration)await swRegistration.update();
   if(hasDrafts()){updateMessage("Entwurf inzwischen begonnen. Kein Neustart.");return}
   const url=new URL(location.href);url.searchParams.set("v",String(release.version));
   updateMessage("Aktualisiere Ansicht. Bereits gespeicherte Pakete bleiben erhalten.");
   if(url.href===location.href)location.reload();else location.replace(url.href);
 }catch(e){updateMessage("Aktualisierung derzeit nicht erreichbar. Kein Neustart; Daten bleiben erhalten.");}
 finally{b.disabled=false}
};
showQueue().then(()=>sendPending());if("serviceWorker" in navigator&&isSecureContext)navigator.serviceWorker.register("sw.js",{scope:"/second-brain/"}).then(r=>{swRegistration=r}).catch(()=>{});


})().catch(error=>{document.querySelector("main")?.replaceChildren();document.querySelector("#capture-status").textContent=error.message||"Bitte über den eigenen privaten Meet-Raum öffnen.";});
