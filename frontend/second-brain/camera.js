"use strict";
// Explicit, ephemeral device camera. No transport, recording, or network calls.
window.SB_CAMERA=(()=>{
 const $=id=>document.getElementById(id);
 const video=$("live-camera"),startBtn=$("camera-start"),stopBtn=$("camera-stop"),
       switchBtn=$("camera-switch"),snapBtn=$("camera-snapshot"),retakeBtn=$("camera-retake");
 let stream=null,facing="environment",generation=0,busy=false,last=null;
 let hooks={add:()=>{throw Error("Kamera nicht verbunden.")},remove:()=>false,contains:()=>false};
 const say=(text,bad=false)=>{$("camera-status").textContent=text;$("camera-status").className=bad?"warn":"ok"};
 function update(){
   const active=!!stream,ready=active&&video.readyState>=2&&video.videoWidth>0;
   startBtn.disabled=active||busy;startBtn.hidden=active;stopBtn.hidden=!active&&!busy;switchBtn.hidden=!active;snapBtn.hidden=!active;retakeBtn.hidden=!last||!hooks.contains(last);
   stopBtn.disabled=!active&&!busy;
   snapBtn.disabled=!ready||busy;
   retakeBtn.disabled=!last||!hooks.contains(last);
   video.closest(".camera-stage")?.classList.toggle("camera-active",active);video.hidden=!active;$("camera-guide").hidden=!active;$("camera-idle").hidden=active;
 }
 function bind(callbacks){hooks=callbacks;update()}
 function stop(message="Kamera aus. Aufgenommene Originale bleiben im Arbeitsspeicher."){
   generation++;
   if(stream){for(const track of stream.getTracks())track.stop()}
   stream=null;video.pause();video.srcObject=null;busy=false;
   switchBtn.disabled=true;update();say(message);
 }
 function details(){
   const track=stream?.getVideoTracks()[0],s=track?.getSettings?.()||{};
   const direction=s.facingMode==="environment"?"Rückkamera":s.facingMode==="user"?"Frontkamera":"Kamerarichtung nicht gemeldet";
   $("camera-resolution").textContent=video.videoWidth+" × "+video.videoHeight+" Live-Pixel · "+direction;
   update();
 }
 async function start(){
   if(stream||busy)return;
   if(!isSecureContext||!navigator.mediaDevices?.getUserMedia){
     say("Live-Kamera nur im sicheren Browserkontext verfügbar. Nutze die Datei-/Kameraauswahl unten.",true);return;
   }
   const id=++generation;busy=true;update();say("Kamerafreigabe anfragen …");
   let requested=null;
   try{
     try{requested=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:facing},width:{ideal:4032},height:{ideal:3024}}})}
     catch(e){if(e.name!=="OverconstrainedError")throw e;requested=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:facing}}})}
     if(id!==generation||document.hidden){for(const t of requested.getTracks())t.stop();return}
     stream=requested;video.srcObject=stream;video.hidden=false;await video.play();
     if(id!==generation)return;
     busy=false;details();say("Live-Kamera aktiv. Richte den ganzen Brief aus und tippe auf „Foto aufnehmen“.");
     const track=stream.getVideoTracks()[0];
     track.addEventListener("ended",()=>{if(stream?.getVideoTracks()[0]===track)stop("Kamera wurde getrennt. Datei-/Kameraauswahl bleibt verfügbar.")});
     try{const devices=await navigator.mediaDevices.enumerateDevices();if(id===generation)switchBtn.disabled=devices.filter(x=>x.kind==="videoinput").length<2}catch{switchBtn.disabled=false}
   }catch(e){
     if(requested)for(const t of requested.getTracks())t.stop();
     if(id!==generation)return;
     stop();
     const denied=e.name==="NotAllowedError"||e.name==="SecurityError";
     say(denied?"Kamerazugriff nicht erlaubt. Du kannst weiterhin ein Foto über die Datei-/Kameraauswahl öffnen.": "Live-Kamera nicht verfügbar. Nutze die Datei-/Kameraauswahl.",true);
   }finally{if(id===generation){busy=false;update()}}
 }
 async function snapshot(){
   if(!stream||busy||video.videoWidth<1)return;
   const id=generation;busy=true;update();say("Originalfoto aufnehmen …");
   try{
     let blob=null,method="Kamera-Foto";
     const track=stream.getVideoTracks()[0];
     if(typeof ImageCapture==="function"){
       try{
         const capture=new ImageCapture(track);
         let options;
         try{const caps=await capture.getPhotoCapabilities();if(caps.imageWidth?.max&&caps.imageHeight?.max)
              options={imageWidth:caps.imageWidth.max,imageHeight:caps.imageHeight.max}}
         catch{}
         try{blob=await capture.takePhoto(options)}catch{blob=await capture.takePhoto()}
       }catch{blob=null}
     }
     if(id!==generation)return;
     if(!blob){
       const c=document.createElement("canvas");
       c.width=video.videoWidth;c.height=video.videoHeight;
       c.getContext("2d",{alpha:false}).drawImage(video,0,0,c.width,c.height);
       blob=await new Promise(ok=>c.toBlob(ok,"image/jpeg",0.96));
       method="Videoframe in tatsächlicher Auflösung, JPEG 96%";
       c.width=c.height=1;
     }
     if(id!==generation)return;
     if(!blob||!["image/jpeg","image/png","image/webp"].includes(blob.type))throw Error("Kamera lieferte kein unterstütztes Foto.");
     const decoded=await createImageBitmap(blob),w=decoded.width,h=decoded.height;decoded.close();
     if(id!==generation)return;
     const ext={"image/jpeg":"jpg","image/png":"png","image/webp":"webp"}[blob.type];
     const file=new File([blob],"Kamera-"+new Date().toISOString().replace(/[:.]/g,"-")+"."+ext,{type:blob.type});
     hooks.add(file,{width:w,height:h,method});
     last=file;
     say("Original: "+w+" × "+h+" Pixel · "+(blob.size/1024/1024).toFixed(2)+" MB · "+method+". Keine nachträgliche Verkleinerung. Weitere Seite möglich.");
   }catch(e){if(id===generation)say(e.message||"Foto konnte nicht aufgenommen werden.",true)}
   finally{if(id===generation){busy=false;update()}}
 }
 startBtn.addEventListener("click",start);
 stopBtn.addEventListener("click",()=>stop());
 switchBtn.addEventListener("click",()=>{facing=facing==="environment"?"user":"environment";stop("Kamera wird gewechselt …");start()});
 snapBtn.addEventListener("click",snapshot);
 retakeBtn.addEventListener("click",()=>{if(last&&hooks.remove(last)){last=null;say("Letztes Kamerafoto aus der Vorschau entfernt. Nimm die Seite erneut auf.");update()}});
 video.addEventListener("loadedmetadata",details);video.addEventListener("resize",details);
 video.addEventListener("canplay",update);
 document.addEventListener("visibilitychange",()=>{if(document.hidden&&(stream||busy))stop("Kamera beim Verlassen der Ansicht ausgeschaltet.")});
 window.addEventListener("pagehide",()=>stop());window.addEventListener("beforeunload",()=>stop());
 update();
 return {bind,stop,update,get active(){return !!stream}};
})();
