"use strict";
window.createSecondBrainRelay=async function(){
  const room=new URLSearchParams(location.search).get("room")||"";
  if(!/^room-[a-f0-9]{18}$/.test(room))throw new Error("Öffne das Beleglabor aus deinem eigenen privaten Meet-Raum.");
  const root="/api/second-brain/rooms/"+room+"/";
  const enc=new TextEncoder(),dec=new TextDecoder();
  const b64=bytes=>{let s="";for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")};
  const un64=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0));
  const signals=new AbortController();
  let pending=null;
  window.addEventListener("pagehide",()=>{
    if(pending){
      // Release relay memory using only this request's original owner token. A local
      // action already executing may finish, so the queued scan remains until receipt.
      fetch(root+"requests/"+pending.id+"/cancel",{method:"POST",headers:{Authorization:"Bearer "+pending.token,"Content-Type":"application/json"},body:"{}",credentials:"omit",cache:"no-store",keepalive:true}).catch(()=>{});
      pending=null;
    }
    signals.abort();
  },{once:true});
  async function api(endpoint,body){
    const token=sessionStorage.getItem("webrtc.oidc.access-token");
    if(!token)throw new Error("Bitte erneut mit deinem Ananta-Konto anmelden.");
    const r=await fetch(root+endpoint,{method:body===undefined?"GET":"POST",headers:{Authorization:"Bearer "+token,...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)}),credentials:"omit",cache:"no-store",signal:signals.signal});
    if(!r.ok){const e=new Error(r.status===401||r.status===403?"Bitte Raumkonto und Anmeldung prüfen.":r.status===429?"Framework gerade beschäftigt.":r.status===503?"Framework noch nicht verbunden.":"Private Verbindung derzeit nicht verfügbar.");e.status=r.status;throw e}
    return r.json();
  }
  let connection=await api("connection");
  const scope=connection.scope;
  if(!/^[A-Za-z0-9_-]{43}$/.test(scope||""))throw new Error("Privater Raum konnte nicht bestätigt werden.");
  let receiptKey=connection.receiptKey||null;
  async function refresh(){
    connection=await api("connection");
    if(connection.scope!==scope){signals.abort();document.querySelector("main")?.replaceChildren();throw new Error("Raum/Konto geändert. Bitte neu öffnen.")}
    if(connection.receiptKey)receiptKey=connection.receiptKey;
    return connection;
  }
  const context=(id,direction)=>enc.encode(JSON.stringify(["ananta-second-brain-v1",room,id,direction]));
  async function derive(shared,id,direction){
    const material=await crypto.subtle.importKey("raw",shared,"HKDF",false,["deriveKey"]);
    return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:new Uint8Array(32),info:context(id,direction)},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  }
  let busy=false;
  async function call(action,payload){
    if(busy)throw new Error("Eine private Aktion läuft bereits.");
    busy=true;
    try{
      const current=await refresh();
      if(!current.connected||!current.online)throw new Error("Framework noch nicht verbunden.");
      const pair=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},false,["deriveBits"]);
      const sender=await crypto.subtle.exportKey("jwk",pair.publicKey);
      const peer=await crypto.subtle.importKey("jwk",current.publicKey,{name:"ECDH",namedCurve:"P-256"},false,[]);
      const shared=await crypto.subtle.deriveBits({name:"ECDH",public:peer},pair.privateKey,256);
      const id=b64(crypto.getRandomValues(new Uint8Array(16))),iv=crypto.getRandomValues(new Uint8Array(12));
      const key=await derive(shared,id,"request");
      const plain=enc.encode(JSON.stringify({action,payload}));
      if(plain.length>46*1024*1024)throw new Error("Paket zu groß. Bitte weniger Seiten pro Scan verwenden.");
      const sealed=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:context(id,"request")},key,plain);
      const requestToken=sessionStorage.getItem("webrtc.oidc.access-token");
      pending={id,token:requestToken};
      const accepted=await api("requests",{id,senderKey:{kty:sender.kty,crv:sender.crv,x:sender.x,y:sender.y,ext:true},iv:b64(iv),ciphertext:b64(new Uint8Array(sealed))});
      for(let attempts=0;attempts<480&&Date.now()<accepted.expiresAt;attempts++){
        if(signals.signal.aborted)throw new Error("Privater Raum geschlossen.");
        const response=await api("requests/"+id);
        if(response.state==="ready"){
          const result=await crypto.subtle.decrypt({name:"AES-GCM",iv:un64(response.iv),additionalData:context(id,"response")},await derive(shared,id,"response"),un64(response.ciphertext));
          const value=JSON.parse(dec.decode(result));
          await api("requests/"+id+"/ack",{}).catch(()=>{});pending=null;
          const verified=await refresh();
          if(verified.bridgeId!==current.bridgeId)throw new Error("Kopplung inzwischen geändert, Ergebnis nicht übernommen.");
          receiptKey=current.receiptKey;
          if(value.status!==200){const e=new Error(value.body?.error||"Framework-Aktion derzeit nicht möglich.");e.status=value.status;throw e}
          return value.body;
        }
        await new Promise(r=>setTimeout(r,2000));
      }
      throw new Error("Framework-Antwort noch nicht bestätigt. Scan bleibt auf diesem Gerät gespeichert.");
    }finally{busy=false;pending=null}
  }
  return {scope,call,refresh,receiptKey:async()=>{await refresh();if(!receiptKey)throw new Error("Prüfschlüssel nicht verfügbar.");return receiptKey},initial:connection};
};
