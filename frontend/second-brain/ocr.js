"use strict";
// Local, preliminary recognition only; never uploads an image or stores plaintext.
window.SB_OCR=(()=>{
 let active=null,generation=0,serial=Promise.resolve();
 const results=new WeakMap();
 const el=id=>document.getElementById(id);
 const progress=v=>{el("ocr-progress").value=Math.max(0,Math.min(100,v))};
 const status=(text,bad=false)=>{el("ocr-status").textContent=text;el("ocr-status").className=bad?"warn":"ok"};
 const sha=async file=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",await file.arrayBuffer()))].map(x=>x.toString(16).padStart(2,"0")).join("");
 let render=()=>{};
 function bind(callback){render=callback;}
 function cancel(message="Vor-OCR abgebrochen. Original bleibt erhalten."){
   generation++;active=null; // Do not terminate an in-flight Tesseract job mid-postMessage; its owner closes it.
   el("ocr-cancel").disabled=true;el("ocr-run").disabled=false;
   progress(0);status(message);
 }
 // The Beleglabor's original non-destructive image transform, adapted to the private raster.
 const defaults={tilt:0,turn:0,light:100,contrast:100,soft:0,gray:false};
 let settingsProvider=()=>({adjust:{...defaults},zones:[],mode:"whole"});
 function bindSettings(fn){settingsProvider=fn}
 function adjusted(a){return Object.keys(defaults).some(k=>a[k]!==defaults[k])}
 function rotation(a,w,h){
   const radians=(a.turn+a.tilt)*Math.PI/180,c=Math.cos(radians),s=Math.sin(radians);
   const width=Math.ceil(Math.abs(w*c)+Math.abs(h*s)-1e-7),height=Math.ceil(Math.abs(h*c)+Math.abs(w*s)-1e-7);
   return {width,height,matrix:new DOMMatrix([c,s,-s,c,width/2-c*w/2+s*h/2,height/2-s*w/2-c*h/2])}
 }
 async function canvas(file,adjust=defaults){
   const a={...defaults,...adjust},image=await createImageBitmap(file,{imageOrientation:"from-image"});
   try{
     const scale=Math.min(1,2200/Math.max(image.width,image.height));
     const pristine=document.createElement("canvas");pristine.width=Math.max(1,Math.round(image.width*scale));pristine.height=Math.max(1,Math.round(image.height*scale));
     pristine.getContext("2d",{alpha:false}).drawImage(image,0,0,pristine.width,pristine.height);
     const {matrix,width,height}=rotation(a,pristine.width,pristine.height),c=document.createElement("canvas");c.width=width;c.height=height;
     const ctx=c.getContext("2d",{alpha:false});ctx.fillStyle="#fff";ctx.fillRect(0,0,width,height);ctx.setTransform(matrix);
     ctx.filter="brightness("+a.light+"%) contrast("+a.contrast+"%) grayscale("+(a.gray?1:0)+") blur("+a.soft+"px)";
     ctx.drawImage(pristine,0,0);ctx.resetTransform();ctx.filter="none";pristine.width=pristine.height=1;
     return {canvas:c,originalWidth:image.width,originalHeight:image.height,adjust:a};
   }finally{image.close()}
 }
 async function preview(file,adjust=defaults){
   const input=await canvas(file,adjust),c=input.canvas;
   const blob=await new Promise(ok=>c.toBlob(ok,"image/png"));const r={blob,width:c.width,height:c.height,originalWidth:input.originalWidth,originalHeight:input.originalHeight};c.width=c.height=1;return r;
 }
 function invalidate(file){results.delete(file)}
 // Genuine Tesseract blocks/paragraphs/lines/words; no layout heuristics or synthetic boxes.
 function geometry(data,w,h,ow,oh,layout,adjust=defaults){
   const out={v:1,source:"tesseract.js6-blocks",coordinate_space:adjusted(adjust)?"ocr-processed-image-pixels":"ocr-oriented-image-pixels",
     original_width:ow,original_height:oh,layout,preprocessing:adjust,mode:"whole",zones:[],status:"no_regions",regions:[],truncated:false};
   if(typeof data.rotateRadians==="number"&&Math.abs(data.rotateRadians)>0.000001){
     out.status="unmapped";return out;
   }
   const groups={block:[],paragraph:[],line:[],word:[]};
   for(const b of Array.isArray(data.blocks)?data.blocks:[]){
     groups.block.push(b);
     for(const p of Array.isArray(b.paragraphs)?b.paragraphs:[]){
       groups.paragraph.push(p);
       for(const l of Array.isArray(p.lines)?p.lines:[]){
         groups.line.push(l);
         for(const word of Array.isArray(l.words)?l.words:[])groups.word.push(word);
       }
     }
   }
   const limit={block:100,paragraph:150,line:300,word:800},prefix={block:"b",paragraph:"p",line:"l",word:"w"};
   const encoder=new TextEncoder();let bytes=0;
   for(const kind of Object.keys(groups)){
     let count=0;
     for(const r of groups[kind]){
       if(count>=limit[kind]){out.truncated=true;break}
       const text=typeof r.text==="string"?Array.from(r.text.trim()).slice(0,250).join(""):"";
       const box=r.bbox?["x0","y0","x1","y1"].map(k=>r.bbox[k]):[];
       if(!text||typeof r.confidence!=="number"||!Number.isFinite(r.confidence)||r.confidence<0||r.confidence>100||
          box.length!==4||!box.every(Number.isInteger)||box[0]<0||box[1]<0||box[2]>w||box[3]>h||box[0]>=box[2]||box[1]>=box[3])continue;
       const item={id:prefix[kind]+count,kind,bbox:box,confidence:r.confidence,text};
       const size=encoder.encode(JSON.stringify(item)).length+1;
       if(bytes+size>92*1024){out.truncated=true;break}
       bytes+=size;out.regions.push(item);count++;
     }
   }
   if(out.regions.length)out.status="ok";
   return out;
 }
 function run(files,force=false){
   cancel("Vor-OCR startet lokal …");
   const id=generation;
   const languages=el("ocr-lang").value.split("+"),layout=el("ocr-layout").value;
   const pending=files.filter(f=>f.type!=="application/pdf"&&(force||!results.has(f)));
   if(!pending.length){status("Keine ungescannten Fotos. PDFs werden später am Framework erkannt.");return Promise.resolve()}
   el("ocr-cancel").disabled=false;el("ocr-run").disabled=true;
   // Serialize workers. Cancellation immediately discards results; an in-flight local job finishes
   // before its own worker closes and the latest queued request starts.
   const job=serial.catch(()=>{}).then(()=>perform(pending,id,languages,layout));
   serial=job;return job;
 }
 async function perform(pending,id,languages,layout){
   if(id!==generation)return;
   const root=new URL("ocr/",location.href).href;
   let worker=null;
   try{
     worker=await Tesseract.createWorker(languages.join("+"),1,{
       workerPath:root+"worker.min.js",corePath:root,langPath:root,
       workerBlobURL:false,cacheMethod:"none",gzip:true,
       logger:m=>{if(id===generation){progress(Math.round((m.progress||0)*100));status("Vor-OCR: "+m.status+" · "+Math.round((m.progress||0)*100)+"%")}}
     });
     if(id!==generation)return
     active=worker;
     await worker.setParameters({tessedit_pageseg_mode:{sparse:"11",auto:"3",block:"6",line:"7"}[layout]||"11"});
     for(const [i,file] of pending.entries()){
       if(id!==generation)break;
       status("Foto "+(i+1)+" von "+pending.length+" · lokal erkennen …");
       const config=settingsProvider(file)||{},adjust={...defaults,...config.adjust},input=await canvas(file,adjust),c=input.canvas;
       let data,g,text,confidence;
       if(config.mode==="zones"&&config.zones?.length){
         g=geometry({blocks:[]},c.width,c.height,input.originalWidth,input.originalHeight,layout,adjust);g.mode="zones";
         const textParts=[],scores=[],counts={block:0,paragraph:0,line:0,word:0},prefix={block:"b",paragraph:"p",line:"l",word:"w"},limits={block:100,paragraph:150,line:300,word:800};
         let bytes=0;const encoder=new TextEncoder();
         for(const zone of config.zones.slice(0,20)){
           if(id!==generation)break;
           const x=Math.max(0,Math.floor(zone.x*c.width)),y=Math.max(0,Math.floor(zone.y*c.height));
           const right=Math.min(c.width,Math.ceil((zone.x+zone.w)*c.width)),bottom=Math.min(c.height,Math.ceil((zone.y+zone.h)*c.height));
           if(right<=x||bottom<=y)continue;
           // Original Beleglabor uses a 24 px white margin for true crop OCR.
           const margin=24,crop=document.createElement("canvas");crop.width=right-x+2*margin;crop.height=bottom-y+2*margin;
           const ctx=crop.getContext("2d",{alpha:false});ctx.fillStyle="#fff";ctx.fillRect(0,0,crop.width,crop.height);ctx.drawImage(c,x,y,right-x,bottom-y,margin,margin,right-x,bottom-y);
           const result=await worker.recognize(crop,{rotateAuto:false},{text:true,blocks:true});data=result.data;
           const ztext=String(data.text||"").trim().slice(0,1500),score=typeof data.confidence==="number"&&Number.isFinite(data.confidence)&&data.confidence>=0&&data.confidence<=100?data.confidence:null;
           g.zones.push({id:zone.id,label:String(zone.name).slice(0,60),bbox:[x,y,right,bottom],confidence:score,text:ztext});
           textParts.push(zone.name+": "+ztext);if(score!==null&&ztext)scores.push(score);
           const actual=geometry(data,crop.width,crop.height,crop.width,crop.height,layout);
           for(const r of actual.regions){
             const box=[r.bbox[0]-margin+x,r.bbox[1]-margin+y,r.bbox[2]-margin+x,r.bbox[3]-margin+y];
             if(box[0]<x||box[1]<y||box[2]>right||box[3]>bottom||counts[r.kind]>=limits[r.kind])continue;
             const item={...r,id:prefix[r.kind]+counts[r.kind],bbox:box};const size=encoder.encode(JSON.stringify(item)).length+1;
             if(bytes+size>60*1024){g.truncated=true;break}bytes+=size;counts[r.kind]++;g.regions.push(item)
           }
           crop.width=crop.height=1;
         }
         if(g.regions.length)g.status="ok";
         text=textParts.join("\n").slice(0,20000);confidence=scores.length?scores.reduce((a,b)=>a+b,0)/scores.length:0;
       }else{
         const result=await worker.recognize(c,{rotateAuto:false},{text:true,blocks:true});data=result.data;
         text=String(data.text||"").slice(0,20000);confidence=Math.max(0,Math.min(100,Number(data.confidence)||0));
         g=geometry(data,c.width,c.height,input.originalWidth,input.originalHeight,layout,adjust);
       }
       if(id!==generation)break;
       const meta={engine:"tesseract.js",version:"6.0.1/core-6.0.0",languages,language_data:"Debian 1:4.1.0-2",
         confidence,text,original_sha256:await sha(file),width:c.width,height:c.height,kind:"preliminary",geometry:g};
       if(id!==generation)break;
       results.set(file,meta);render();
       c.width=c.height=1;
     }
     if(id===generation){progress(100);status("Vor-OCR abgeschlossen. Text ist vorläufig; das Original bleibt unverändert.");}
   }catch(e){if(id===generation)status("Lokale Vor-OCR nicht verfügbar. Original kann trotzdem verschlüsselt werden.",true)}
   finally{if(worker){if(active===worker)active=null;try{await worker.terminate()}catch{}}
     if(id===generation){el("ocr-cancel").disabled=true;el("ocr-run").disabled=false}}
 }
 return {run,cancel,bind,bindSettings,preview,invalidate,defaults,rotation,adjusted,get:file=>results.get(file),busy:()=>!el("ocr-cancel").disabled};
})();
