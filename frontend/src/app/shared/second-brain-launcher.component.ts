import {ChangeDetectionStrategy,Component,effect,input,signal,computed,inject,untracked} from "@angular/core";
import {DomSanitizer} from "@angular/platform-browser";
import type {RoomSummary} from "../rooms/room-directory.service";
import {OidcAuthService} from "../auth/oidc-auth.service";

/** Only a deliberately configured root URL on the user's own tailnet.
 * Never send HTTP requests, account information or room state from Meet. */
export function privateCaptureUrl(raw:string):string|null{
  if(typeof raw!=="string"||raw.length>240||raw!==raw.trim()||/[\u0000-\u0020\u007f]/u.test(raw))return null;
  try{
    const url=new URL(raw);
    if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.pathname!=="/"||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/u.test(url.hostname)||
      (url.port!==""&&url.port!=="9443"))return null;
    return url.origin+"/";
  }catch{return null}
}
/** Embedded access uses exactly the dedicated protected port and a fixed page. */
export function privateEmbeddedUrl(raw:string):string|null{
  const valid=privateCaptureUrl(raw);
  if(!valid || new URL(valid).port!=="9443")return null;
  return new URL("/embedded.html",valid).href;
}

@Component({selector:"app-second-brain-launcher",standalone:true,changeDetection:ChangeDetectionStrategy.OnPush,
  template:`<section class="sb" aria-label="Privates Second Brain">
    <p class="eyebrow">Persönlicher Wissensspeicher</p>
    <h1>Second Brain</h1>
    <p>Dokumente, Briefe und deine drei Agenten direkt in Meet nutzen. Die Verbindung bleibt persönlich, auch wenn du jemanden in deinen Raum einlädst.</p>
    <div class="card">
      <h2>Raum und Verbindung wählen</h2>
      <label for="sb-room">Dein eigener privater Raum</label>
      <select id="sb-room" [value]="selectedRoomId()" (change)="chooseRoom($any($event.target).value)">
        <option value="">Raum auswählen</option>
        @for(room of privateRooms();track room.roomId){<option [value]="room.roomId">{{room.title}}</option>}
      </select>
      @if(!privateRooms().length){<p>Erstelle unter „Räume“ zuerst deinen eigenen privaten Raum. Eingeladene und öffentliche Räume erhalten keinen Zugriff auf deine private Ablage.</p>}
      @if(selectedRoom()){
        <p>Gewählter Raum: <strong>{{selectedRoom()?.title}}</strong>. Andere Raumteilnehmer erhalten keinen Zugriff.</p>
        <section class="card">
          <h2>Direkt über Meet – ohne Tailscale</h2>
          <p>Dokumente, Kamera und OCR über diese Website. Die private Framework-Bridge verbindet sich ausgehend und übermittelt verschlüsselte Daten. Bei ausgeschaltetem Framework kannst du weiterhin fotografieren und lokal ablegen.</p>
          <p aria-live="polite">{{relayNotice()}}</p>
          @if(relayAgents().length){<section aria-label="Gekoppelte Schlangen"><h3>Gekoppelte Schlangen</h3><p>Persönliche Second-Brain-Verbindungen. Keine Call- oder Pair-Teilnehmer und keine zusätzlichen Dokumentfreigaben.</p>
            @for(agent of relayAgents();track agent.role){<div class="actions"><strong>{{agent.role}}</strong><span> {{agent.state==="framework-online"?"zugeordnet · Framework online":"zugeordnet · Framework offline"}}</span><button type="button" [disabled]="relayBusy()" (click)="unlinkAgent(agent.role)">Zuordnung lösen</button></div>}
          </section>}
          @if(relayAvailable()){
            <div class="actions">
              @if(!relayConnected()){<button type="button" (click)="createEnrollment()" [disabled]="relayBusy()">Framework koppeln</button>}
              @else{<button type="button" (click)="revokeRelay()" [disabled]="relayBusy()">Framework entkoppeln</button>}
              <button type="button" (click)="refreshRelay()" [disabled]="relayBusy()">Verbindung aktualisieren</button>
              @if(meetFrame()){<button type="button" (click)="closeMeetFrame()">Beleglabor schließen</button>}
              @else{<button class="primary" type="button" (click)="openMeetFrame()">Beleglabor hier öffnen</button>}
            </div>
            @if(relayCode()){
              <label for="sb-enrollment">Einmaliger Kopplungscode (10 Minuten)</label>
              <input id="sb-enrollment" readonly autocomplete="off" [value]="relayCode()">
              <small>Gib diesen Code nur in deiner privaten Framework-Bridge ein. Niemandem weitergeben. Danach Verbindung aktualisieren.</small>
            }
          }
        </section>
        <details class="card"><summary>Alternative Verbindung über Tailscale</summary>
        <label for="sb-room-url">Private Second-Brain-Adresse</label>
        <input id="sb-room-url" type="url" autocomplete="off" spellcheck="false" maxlength="240" placeholder="https://gerät.tailnet.ts.net:9443/" [value]="roomInput()" (input)="roomInput.set($any($event.target).value)">
        @if(capture()&&embeddedCandidate(capture()!)){<button type="button" (click)="useSavedAddress()">Gespeicherte Kamera-Adresse verwenden</button>}
        <div class="actions">
          <button type="button" [disabled]="!roomCandidate()" (click)="bind()">Mit diesem Raum koppeln</button>
          @if(binding()){<button type="button" (click)="disconnect()">Kopplung entfernen</button>}
        </div>
        @if(roomInput()&&!roomCandidate()){<small>Nur die private HTTPS-Wurzeladresse auf ts.net:9443, ohne Pfad, Schlüssel, Query oder Fragment.</small>}
        @if(binding()){
          <p>Verbindung gespeichert. Öffne die Dokumentenansicht, um deinen privaten Server direkt zu erreichen.</p>
          <div class="actions">
            @if(frameSource()){<button type="button" (click)="hide()">Dokumentenansicht schließen</button>}
            @else{<button class="primary" type="button" (click)="open()">Dokumente hier öffnen</button>}
            <a class="action" [href]="binding()!" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Briefkamera separat öffnen ↗</a>
          </div>
        }
        <small aria-live="polite">{{roomNote()}}</small></details>
      }
    </div>
    @if(meetFrame();as source){
      <section class="embedded" aria-label="Meet Beleglabor">
        <iframe title="Meet Second-Brain-Beleglabor" [src]="source" sandbox="allow-scripts allow-same-origin allow-downloads" referrerpolicy="no-referrer" allow="camera"></iframe>
        <small>Diese First-Party-Ansicht wird von Meet bereitgestellt. Dokumente gehen ausschließlich als Chiffretext durch den Relay-Dienst; Kamera erst nach deinem Klick.</small>
      </section>
    }
    @if(frameSource();as source){
      <section class="embedded" aria-label="Eingebettete private Dokumentenverwaltung">
        <iframe title="Private Second-Brain-Dokumentenverwaltung" [src]="source" sandbox="allow-scripts allow-same-origin allow-downloads" referrerpolicy="no-referrer" allow="local-network"></iframe>
        <small aria-live="polite">{{networkNotice()}}</small><small>Falls die Dokumentenansicht leer bleibt: Tailscale verbinden. Im Browser bei webrtc.ananta.de über die Website-Informationen / Website-Einstellungen den Zugriff aufs lokale Netzwerk erlauben (falls angeboten), dann die Dokumentenansicht schließen und erneut öffnen. Die Erlaubnis wird nie automatisch erteilt. Alternativ nutze die separate Briefkamera. Meet kann deine Dokumente im eingebetteten Fenster weder lesen noch weitergeben.</small>
      </section>
    }
    <details class="card"><summary>Weitere Verbindungen und lokale Kamera</summary>
      <h2>Am Framework / Windows</h2><p>Lokale Briefablage, OCR, Suche und Quellen.</p>
      <a class="action" href="http://127.0.0.1:17696/" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Lokales Second Brain öffnen ↗</a>
      <h2>Auf Android / Tailscale</h2><p>Nur die eigene private HTTPS-Adresse im Tailnet verwenden, keine öffentliche Funnel-Freigabe.</p>
      <label for="sb-capture-url">Deine private Kamera-Adresse</label>
      <input id="sb-capture-url" type="url" autocomplete="off" spellcheck="false" maxlength="240" placeholder="https://gerät.tailnet.ts.net:9443/" [value]="captureInput()" (input)="captureInput.set($any($event.target).value)">
      <div class="actions"><button type="button" [disabled]="!candidate()" (click)="save()">Auf diesem Browser speichern</button>
      @if(capture()){<button type="button" (click)="clear()">Adresse entfernen</button>}</div>
      @if(captureInput()&&!candidate()){<small>Nur HTTPS-Wurzeladresse eines Tailnet-Geräts (ts.net, Port 443 oder 9443), ohne Schlüssel, Query oder Fragment.</small>}
      @if(capture();as target){<p><a class="action" [href]="target" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Private Briefkamera öffnen ↗</a></p>}
      <small aria-live="polite">{{note()}}</small>
    </details>
    <p class="notice">Meet speichert die Verbindung pro privatem Raum und Konto. Die Dokumentinhalte sind während der Relay-Übertragung Ende-zu-Ende verschlüsselt, nie Teil eines Raumchats oder Pair. Scan-Warteschlangen bleiben nach Konto und Raum getrennt auf diesem Browser, bis das Framework den signierten Importbeleg bestätigt.</p>
  </section>`,
  styles:[`.sb{width:min(100%,1150px);margin:1rem auto;padding:1rem;box-sizing:border-box;overflow-wrap:anywhere;min-width:0}.sb h1{font-size:clamp(1.7rem,4vw,2.4rem);margin:.3rem 0}.sb h2{font-size:1.15rem;margin:.5rem 0}.card{padding:1rem;margin:1rem 0;border:1px solid currentColor;border-radius:.75rem}.sb input,.sb select{box-sizing:border-box;width:100%;margin:.5rem 0;min-height:44px;padding:.65rem;border-radius:.5rem;font:inherit;color:inherit;background:inherit}.actions{display:flex;flex-wrap:wrap;gap:.5rem}.sb button,.action{display:inline-flex;align-items:center;min-height:44px;border:1px solid currentColor;padding:.55rem .8rem;border-radius:.5rem;font:inherit;color:inherit;background:transparent;vertical-align:middle}.sb button:disabled{opacity:.5}.sb small{display:block;line-height:1.5}.notice{font-size:.92rem;line-height:1.55}.eyebrow{text-transform:uppercase;letter-spacing:.08em}.embedded{min-width:0}.embedded iframe{display:block;width:100%;min-height:70vh;height:clamp(600px,80vh,1000px);border:1px solid currentColor;border-radius:.5rem;box-sizing:border-box}.sb summary{cursor:pointer;min-height:44px;display:flex;align-items:center}.sb button.primary{font-weight:700}`]
})
export class SecondBrainLauncherComponent{
  readonly identityKey=input.required<string>();
  readonly rooms=input<readonly RoomSummary[]>([]);
  readonly preferredRoomId=input("");
  readonly privateRooms=computed(()=>this.rooms().filter(r=>r.owned&&r.visibility==="private"&&/^room-[a-f0-9]{18}$/u.test(r.roomId)));
  readonly selectedRoomId=signal("");
  readonly selectedRoom=computed(()=>this.privateRooms().find(r=>r.roomId===this.selectedRoomId())||null);
  readonly privateRoomId=computed(()=>this.selectedRoom()?.roomId||"");
  readonly captureInput=signal("");
  readonly capture=signal<string|null>(null);
  readonly note=signal("");
  readonly candidate=computed(()=>privateCaptureUrl(this.captureInput().trim()));
  readonly roomInput=signal("");
  readonly binding=signal<string|null>(null);
  readonly roomNote=signal("");
  readonly networkNotice=signal("");
  readonly roomCandidate=computed(()=>privateEmbeddedUrl(this.roomInput().trim())?privateCaptureUrl(this.roomInput().trim()):null);
  readonly embeddedCandidate=privateEmbeddedUrl;
  private readonly sanitizer=inject(DomSanitizer);
  private readonly auth=inject(OidcAuthService);
  readonly relayAvailable=signal(false);
  readonly relayConnected=signal(false);
  readonly relayNotice=signal("Verbindung noch nicht ausgewählt.");
  readonly relayAgents=signal<{role:string;state:string}[]>([]);
  readonly relayBusy=signal(false);
  readonly relayCode=signal("");
  private readonly relayOpened=signal<{identity:string;room:string}|null>(null);
  readonly meetFrame=computed(()=>{
    const opened=this.relayOpened(),roomId=this.privateRoomId();
    if(!opened||!roomId||opened.identity!==this.identityKey()||opened.room!==roomId)return null;
    return this.sanitizer.bypassSecurityTrustResourceUrl("/second-brain/?room="+encodeURIComponent(roomId));
  });
  private readonly opened=signal<{identity:string;room:string;url:string}|null>(null);
  readonly frameSource=computed(()=>{
    const opened=this.opened(),roomId=this.privateRoomId(),bound=this.binding();
    if(!opened||!roomId||!bound||opened.identity!==this.identityKey()||opened.room!==roomId||opened.url!==privateEmbeddedUrl(bound))return null;
    return this.sanitizer.bypassSecurityTrustResourceUrl(opened.url);
  });
  private seenIdentity="";
  private seenPreferred="";
  private loadedRoom="";
  private key(){return "ananta.second-brain.launch.v1:"+this.identityKey();}
  private selectionKey(){return "ananta.second-brain.selected-room.v1:"+this.identityKey();}
  private roomKey(room:string){return "ananta.second-brain.room.v1:"+JSON.stringify([this.identityKey(),room]);}
  private read(key:string):string|null{try{return localStorage.getItem(key)}catch{return null}}
  private write(key:string,value:string|null):boolean{try{if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);return true}catch{return false}}
  constructor(){
    effect(onCleanup=>{
      const room=this.privateRoomId(),identity=this.identityKey();
      if(!room||!identity)return;
      const timer=setInterval(()=>{if(this.privateRoomId()===room&&this.identityKey()===identity&&!this.relayBusy())void this.refreshRelay()},10000);
      onCleanup(()=>clearInterval(timer));
    });
    effect(()=>{
      const identity=this.identityKey(),rooms=this.privateRooms(),preferred=this.preferredRoomId();
      untracked(()=>{
        const accountChanged=identity!==this.seenIdentity;
        if(accountChanged){
          this.seenIdentity=identity;this.seenPreferred="";
          const stored=identity?privateCaptureUrl(this.read(this.key())||""):null;
          this.capture.set(stored);this.captureInput.set(stored||"");this.note.set("");
          this.selectedRoomId.set("");this.loadedRoom="";this.hide();
        }
        const valid=(id:string)=>identity&&rooms.some(r=>r.roomId===id);
        const selected=this.selectedRoomId();
        let next=valid(selected)?selected:"";
        if(preferred!==this.seenPreferred&&valid(preferred))next=preferred;
        else if(!next){const prior=this.read(this.selectionKey())||"";if(valid(prior))next=prior;}
        if(!preferred||valid(preferred))this.seenPreferred=preferred;
        if(next!==this.loadedRoom||accountChanged){this.activate(next);}
      });
    })
  }
  private activate(room:string){
    this.hide();this.selectedRoomId.set(room);this.loadedRoom=room;
    const raw=room?this.read(this.roomKey(room)):null;
    const bound=raw&&privateEmbeddedUrl(raw)?privateCaptureUrl(raw):null;
    this.binding.set(bound);this.roomInput.set(bound||"");this.roomNote.set("");
    this.closeMeetFrame();this.relayCode.set("");this.relayConnected.set(false);this.relayAgents.set([]);this.relayAvailable.set(false);this.relayBusy.set(false);this.relayNotice.set("Verbindung wird geprüft.");
    if(room)void this.refreshRelay();
  }
  chooseRoom(room:string){
    if(room&&!this.privateRooms().some(r=>r.roomId===room))return;
    if(!this.identityKey())return;
    this.write(this.selectionKey(),room||null);this.activate(room);
  }
  private async relayRequest(operation:string,body?:Record<string,unknown>){
    const room=this.selectedRoom(),identity=this.identityKey();if(!room||!identity)return null;
    const token=this.auth.accessToken();if(!token)return null;
    this.relayBusy.set(true);
    try{
      const response=await fetch("/api/second-brain/rooms/"+room.roomId+"/"+operation,{
        method:body===undefined?"GET":"POST",headers:{Authorization:"Bearer "+token,...(body===undefined?{}:{"Content-Type":"application/json"})},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),credentials:"omit",cache:"no-store"
      });
      if(this.identityKey()!==identity||this.selectedRoom()?.roomId!==room.roomId)return null;
      if(!response.ok){this.relayAvailable.set(false);this.relayNotice.set(response.status===404?"Direkte Meet-Verbindung noch nicht bereit.":"Verbindung gerade nicht verfügbar.");return null}
      const value=await response.json();return this.identityKey()===identity&&this.selectedRoom()?.roomId===room.roomId?value:null;
    }catch{if(this.identityKey()===identity&&this.selectedRoom()?.roomId===room.roomId)this.relayNotice.set("Verbindung gerade nicht erreichbar.");return null}
    finally{if(this.identityKey()===identity&&this.selectedRoom()?.roomId===room.roomId)this.relayBusy.set(false)}
  }
  async refreshRelay(){const result=await this.relayRequest("connection");if(result){this.relayAvailable.set(true);this.relayConnected.set(result.connected===true);this.relayAgents.set(Array.isArray(result.agents)?result.agents.filter((a:{role?:string;state?:string})=>["Ananta","Infinity","Luna"].includes(a.role||"")&&["framework-online","assigned"].includes(a.state||"")):[]);if(result.connected)this.relayCode.set("");this.relayNotice.set(result.connected?(result.online?"Framework verbunden.":"Framework gekoppelt, gerade offline. Scans können lokal vorgemerkt werden."):"Noch kein Framework gekoppelt. Beleglabor kann trotzdem zum Scannen geöffnet werden.");}}
  async unlinkAgent(role:string){if(!["Ananta","Infinity","Luna"].includes(role)||!confirm("Zuordnung dieser Schlange zum Raum lösen? Eine automatisch eingerichtete Framework-Verbindung wird nur entfernt, wenn keine weitere Schlange sie benötigt."))return;const result=await this.relayRequest("agents",{role,action:"unlink"});if(result){await this.refreshRelay()}}
  async createEnrollment(){const result=await this.relayRequest("enrollment",{});if(result&&typeof result.code==="string")this.relayCode.set(result.code)}
  async revokeRelay(){if(!confirm("Diese private Framework-Kopplung entfernen? Deine bereits gespeicherten Scans bleiben auf diesem Browser."))return;const result=await this.relayRequest("disconnect",{});if(result){this.closeMeetFrame();await this.refreshRelay()}}
  openMeetFrame(){const room=this.selectedRoom();if(room&&this.relayAvailable()){this.hide();this.relayOpened.set({identity:this.identityKey(),room:room.roomId})}}
  closeMeetFrame(){this.relayOpened.set(null)}
  useSavedAddress(){const address=this.capture();if(address&&privateEmbeddedUrl(address))this.roomInput.set(address)}
  bind(){
    const room=this.selectedRoom(),valid=this.roomCandidate();
    if(!room||!valid||!this.identityKey())return;
    this.hide();this.binding.set(valid);this.roomInput.set(valid);
    const persisted=this.write(this.roomKey(room.roomId),valid);
    this.write(this.selectionKey(),room.roomId);
    this.roomNote.set(persisted?"Gekoppelt. Noch keine Verbindung aufgebaut.":"Nur für diese Ansicht gekoppelt; Browser-Speicherung ist nicht verfügbar.");
  }
  disconnect(){
    const room=this.selectedRoom();if(!room)return;
    this.hide();this.write(this.roomKey(room.roomId),null);this.binding.set(null);this.roomInput.set("");this.roomNote.set("Kopplung entfernt.");
  }
  open(){
    const room=this.selectedRoom(),bound=this.binding(),identity=this.identityKey();
    const url=bound?privateEmbeddedUrl(bound):null;
    if(room&&url&&identity){
      this.closeMeetFrame();this.opened.set({identity,room:room.roomId,url});
      void this.checkNetworkPermission(identity,room.roomId,url);
    }
  }
  private async checkNetworkPermission(identity:string,room:string,url:string){
    this.networkNotice.set("Für den Zugriff auf dein privates Gerät kann der Browser eine einmalige Netzwerkerlaubnis verlangen.");
    if(!navigator.permissions?.query)return;
    try{
      // Query only: do not prompt, request or auto-grant permissions.
      const status=await navigator.permissions.query({name:"local-network" as PermissionName});
      const update=()=>{
        const active=this.opened();
        if(!active||active.identity!==identity||active.room!==room||active.url!==url)return;
        this.networkNotice.set(status.state==="granted"?"Browser-Netzwerkerlaubnis vorhanden; private Geräteverbindung wird separat geprüft.":status.state==="denied"?"Browser-Netzwerkerlaubnis ist blockiert. Erlaube den lokalen Netzwerkzugriff in den Website-Einstellungen, wenn du diese private Verbindung nutzen möchtest.":"Browser-Netzwerkerlaubnis steht aus. Bestätige die Abfrage im Browser, wenn du diese private Verbindung nutzen möchtest.");
      };
      update();
    }catch{/* Unsupported permission-query feature: keep manual prompt guidance. */}
  }
  hide(){this.opened.set(null);this.networkNotice.set("")}
  save(){
    const valid=this.candidate();
    if(!valid||!this.identityKey())return;
    this.note.set(this.write(this.key(),valid)?"Adresse nur in diesem Browser gespeichert. Nicht auf Erreichbarkeit geprüft.":"Nur für diese Ansicht gesetzt; Browser-Speicherung ist nicht verfügbar.");
    this.capture.set(valid);this.captureInput.set(valid);
  }
  clear(){
    this.write(this.key(),null);this.capture.set(null);this.captureInput.set("");this.note.set("Adresse entfernt.");
  }
}
