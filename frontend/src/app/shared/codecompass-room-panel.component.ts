import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, signal, input } from "@angular/core";
import { RoomSessionService } from "../webrtc/room-session.service";
import { RoomModerationService } from "../webrtc/room-moderation.service";
import { PeerMeshService } from "../webrtc/peer-mesh.service";
import { acceptedCodeCompassView, CodeCompassViewOperation, encodeCodeCompassView } from "../webrtc/codecompass-view-overlay";
import { RuntimeConfigService } from "../core/runtime-config.service";
import { OidcAuthService } from "../auth/oidc-auth.service";
import { pairContext, samePair, pairPacket, PairContext } from "../webrtc/codecompass-pair-overlay";
import { codecompassRoomLink } from "./codecompass-room-link";

const canonical = "https://webrtc.ananta.de/codecompass/";
const timeoutMs = 5500;

/** Same-origin, user-opened viewer only; sender publishes public navigation only. */
@Component({
  selector: "app-codecompass-room-panel", standalone: true, changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<details class="cc-panel">
    <summary>CodeCompass im Raum @if(sharing()){ · teilst du } @if(following()){ · du folgst }</summary>
    <p><b>{{ roomTitle() }}</b> · {{ roomLabel() }} · verbunden</p>
    <p>Nur öffentliche Ansicht und ausgewählter Lean-Knoten. Keine Chats, Schlüssel, Lernprofile oder Bildschirmaufnahme.</p>
    <div class="cc-actions">
      <a href="https://webrtc.ananta.de/codecompass/#guide" target="_blank" rel="noopener noreferrer">CodeCompass öffnen</a>
      @if (canShare() && !sharing()) { <button type="button" (click)="startShare()">Ansicht teilen</button> }
      @if (sharing()) { <button type="button" (click)="stopShare()">Teilen beenden</button> }
      @if (latest() && !following() && !sharing()) { <button type="button" (click)="startFollow()">Presenter folgen</button> }
      @if (following()) { <button type="button" (click)="stopFollow()">Folgen beenden</button> }
    </div>
    @if (latest() && !sharing()) {
      <a [href]="latest()!.url" target="_blank" rel="noopener noreferrer">Geteilte Ansicht einzeln öffnen</a>
    }
    <small role="status">{{ displayStatus() }}</small>
    @if (session.mode()==="pair") {
      <div class="cc-pair">
        <b>Lokale Pair-Agenten</b>
        <p>Beide Geräte öffnen ihr eigenes CodeCompass und erlauben die Zusammenarbeit ausdrücklich. Nur eine eingegebene öffentliche Aufgabe und eine bestätigte Antwort werden übertragen. Kein Server-Modell, keine gemeinsamen Schlüssel.</p>
        @if (pairActive()) {<button type="button" (click)="stopPair()">Pair-Agenten trennen</button>}
        @else {<button type="button" [disabled]="!pair()" (click)="startPair()">Pair-Agenten öffnen</button>}
        <small aria-live="polite">{{ pairNote() }}</small>
      </div>
    }
  </details>`,
  styles:[`.cc-panel{margin:.5rem 0;padding:.6rem;border:1px solid currentColor;border-radius:.5rem;overflow-wrap:anywhere}
  summary{cursor:pointer;font-weight:600}.cc-actions{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
  .cc-actions a,.cc-actions button{min-height:38px;display:inline-flex;align-items:center}
  small{display:block;margin-top:.4rem}.cc-pair{border-top:1px solid currentColor;margin-top:.6rem;padding-top:.6rem}.cc-pair button{min-height:40px}`],
})
export class CodeCompassRoomPanelComponent implements OnDestroy {
  readonly roomTitle=input("");
  readonly roomLabel=computed(()=>this.session.mode()==="pair"?"Pair · 2 Geräte":"Meet-Raum");
  readonly sharing = signal(false);
  readonly following = signal(false);
  readonly latest = signal<{url:string;at:number} | null>(null);
  readonly status = signal("Raumverbindung prüfen.");
  readonly presenter = computed(() => {
    const epoch=this.mesh.membershipEpoch();
    if (!this.session.joined() || !this.mesh.overlayReady() || epoch < 1 || this.moderation.membershipEpoch()!==epoch) return "";
    const members=this.moderation.participants();
    const p=this.moderation.presenterPeerId() || members.find(m=>m.role==="owner")?.peerId || "";
    return p && members.some(m=>m.peerId===p) ? p : "";
  });
  readonly canShare = computed(()=>!!this.presenter() && this.presenter()===this.session.peerId() && !this.mesh.machineReceive.isMachine(this.session.peerId()));
  readonly displayStatus=computed(()=>{
    if(this.sharing()||this.following()||this.latest())return this.status();
    if(!this.session.joined())return "Dieser Tab ist nicht verbunden.";
    if(!this.mesh.overlayReady()||this.mesh.membershipEpoch()<1)return "Du bist beigetreten. Warte auf die verschlüsselte Datenverbindung eines weiteren Teilnehmers.";
    if(!this.presenter())return "Raumverbindung steht. Raumrollen werden noch abgeglichen.";
    if(this.canShare())return "Du bist Presenter bzw. Raum-Owner. Ansicht teilen ist möglich.";
    return "Du bist verbunden. Sobald der Presenter die Ansicht teilt, kannst du freiwillig folgen.";
  });
  readonly pairActive=signal(false);
  readonly pairNote=signal("Warte auf den verschlüsselten, authentifizierten Pair-Partner.");
  readonly pair=computed(()=>{
    const conf=this.config.value();
    const own=this.session.peerId(), peers=this.mesh.peerChoices().map(p=>p.id);
    return pairContext({requiredAuth:conf?.auth.mode==="required",requiredE2ee:conf?.mediaE2ee.mode==="required",
      authenticated:this.auth.authenticated(),joined:this.session.joined(),mode:this.session.mode(),room:this.session.roomId(),
      own,peers,members:this.moderation.participants().map(p=>p.peerId),
      machine:this.mesh.machineReceive.isMachine(own)||peers.some(p=>this.mesh.machineReceive.isMachine(p)),
      overlayReady:this.mesh.overlayReady(),membershipEpoch:this.mesh.membershipEpoch(),
      moderationEpoch:this.moderation.membershipEpoch(),routeEpoch:this.mesh.routeEpoch()});
  });
  private pairLink?:{context:PairContext;popup:Window;controller:AbortController;expires:number;opened:number;
    doc?:Document;attached?:boolean;beforeStop?:()=>void;receive?:(bytes:Uint8Array)=>void;lastDelivery:number;inflight:number};
  private popup:Window|null=null;
  private roomKey="";
  private epochKey="";
  private seq=0;
  private readonly receivedSeq=new Map<string,number>();
  private lastDelivery=0;
  private lastSentAt=0;
  private lastUrl="";
  private lastApplied="";
  private followOpenedAt=0;
  private followReady=false;
  private currentEpoch=0;
  private readonly timer:ReturnType<typeof setInterval>;
  constructor(readonly session:RoomSessionService,private readonly moderation:RoomModerationService,private readonly mesh:PeerMeshService,
      private readonly config:RuntimeConfigService,private readonly auth:OidcAuthService){
    effect(()=>{
      const epoch=this.mesh.membershipEpoch(), p=this.presenter();
      const epochKey=this.session.joined() ? this.session.roomId()+":"+epoch : "";
      if(epochKey!==this.epochKey){this.epochKey=epochKey;this.seq=0;this.receivedSeq.clear();}
      const key=epochKey && p ? epochKey+":"+p : "";
      if(key!==this.roomKey){
        this.roomKey=key; this.lastSentAt=0;this.lastUrl="";
        this.currentEpoch=epoch;this.sharing.set(false);this.following.set(false);this.popup=null;this.latest.set(null);
        this.status.set(key?"Bereit. Freigabe und Folgen sind freiwillig.":"Raumverbindung oder Moderation noch nicht bereit.");
      }
      if(!this.session.joined()){this.lastDelivery=0;return;}
      const known=new Set(this.mesh.peerChoices().filter(peer=>!this.mesh.machineReceive.isMachine(peer.id)).map(peer=>peer.id));
      for(const d of this.mesh.overlayDeliveries()){
        if(d.id<=this.lastDelivery)continue;
        this.lastDelivery=d.id;
        const op=acceptedCodeCompassView(d,{room:this.session.roomId(),epoch,presenter:p,known,lastSeq:this.receivedSeq.get(p)??0});
        if(!op)continue;
        this.receivedSeq.set(p,op.seq);
        if(op.kind==="stop"){this.latest.set(null);this.stopFollow();continue;}
        this.latest.set({url:op.url,at:Date.now()});
        this.status.set("Öffentliche Ansicht empfangen.");
        if(this.following())this.applyFollow(op.url);
      }
    });
    effect(()=>{
      const available=this.pair(),deliveries=this.mesh.overlayDeliveries();
      const p=this.pairLink;
      if(!p){this.pairNote.set(available?"Bereit. Öffne dein eigenes CodeCompass für dieses Pair.":"Warte auf den verschlüsselten, authentifizierten Pair-Partner.");return;}
      if(!samePair(available,p.context)||!this.pairCurrent(p)){this.stopPair("Pair-Verbindung oder Freigabe erloschen.");return;}
      for(const d of deliveries){
        if(d.id<=p.lastDelivery)continue;
        p.lastDelivery=d.id;
        if(!p.receive||d.trafficClass!=="event"||d.originPeerId!==p.context.remotePeerId)continue;
        const bytes=pairPacket(d.data,p.context,true);
        if(bytes&&this.pairCurrent(p))try{p.receive(bytes);}catch{this.stopPair("Viewer-Verbindung wurde beendet.");return;}
      }
    });
    this.timer=setInterval(()=>{this.tick();this.tickPair();},1000);
  }
  private pairCurrent(p:NonNullable<CodeCompassRoomPanelComponent["pairLink"]>):boolean{
    if(this.pairLink!==p||p.controller.signal.aborted||Date.now()>=p.expires||
      Number(this.auth.claims()?.["exp"]||0)*1000<=Date.now()||!samePair(this.pair(),p.context))return false;
    try{
      if(p.popup.closed)return false;
      if(!p.doc)return Date.now()-p.opened<15000;
      return p.popup.document===p.doc&&p.popup.location.origin===location.origin&&
        ["/codecompass/","/codecompass/lean-3d.html"].includes(p.popup.location.pathname)&&!p.popup.location.search;
    }catch{return false}
  }
  startPair():void{
    const context=this.pair(),target=this.sameOriginUrl(canonical+"#analysis");
    if(!context||!target||this.pairLink)return;
    const popup=window.open("about:blank","_blank");
    if(!popup){this.pairNote.set("Popup blockiert. Keine Freigabe.");return;}
    // New tab gets no copied Meet credentials. Its own BFF/SSO may log it in.
    try{
      popup.opener=null;
      for(const key of Object.keys(popup.sessionStorage))if(key.startsWith("webrtc.oidc."))popup.sessionStorage.removeItem(key);
      popup.location.replace(target);
    }catch{popup.close();this.pairNote.set("Viewer konnte nicht sicher geöffnet werden.");return;}
    this.pairLink={context,popup,controller:new AbortController(),expires:Date.now()+10*60_000,opened:Date.now(),
      lastDelivery:this.mesh.overlayDeliveries().at(-1)?.id??0,inflight:0};
    this.pairActive.set(true);this.pairNote.set("Öffne CodeCompass. Beide Geräte müssen im Viewer die Zusammenarbeit erlauben.");
  }
  stopPair(reason="Pair-Agenten getrennt. Erneute Freigabe erforderlich."):void{
    const p=this.pairLink;if(!p)return;
    if(this.pairCurrent(p))try{p.beforeStop?.()}catch{}
    this.pairLink=undefined;this.pairActive.set(false);p.receive=undefined;p.beforeStop=undefined;
    p.controller.abort();this.pairNote.set(reason);
  }
  private tickPair():void{
    const p=this.pairLink;
    if(!p)return;
    if(!this.pairCurrent(p)){this.stopPair("Pair-Verbindung oder Freigabe erloschen.");return;}
    if(p.receive)return;
    if(p.attached){this.stopPair("Viewer hat die Verbindung beendet.");return;}
    if(Date.now()-p.opened>=15000){this.stopPair("CodeCompass konnte nicht verbunden werden.");return;}
    try{
      const doc=p.popup.document;
      if(p.popup.location.origin!==location.origin||!["/codecompass/","/codecompass/lean-3d.html"].includes(p.popup.location.pathname)||
        p.popup.location.search||!doc.querySelector("cc-chat"))return;
      p.doc=doc;
      const owner=this;
      const detail={room:p.context.room,membership:{validation:"meet-overlay-membership-v1",
        localPeerId:p.context.localPeerId,remotePeerId:p.context.remotePeerId,membershipEpoch:p.context.membershipEpoch,
        routeEpoch:p.context.routeEpoch,expiresAtMs:p.expires},revoked:p.controller.signal,
        authorized:()=>owner.pairCurrent(p),
        onStopping:(cb:()=>void)=>{if(owner.pairCurrent(p)&&typeof cb==="function")p.beforeStop=cb;return()=>{if(p.beforeStop===cb)p.beforeStop=undefined}},
        data:{get bufferedAmount(){return p.inflight*4096;},
          sendOpaque:async(bytes:Uint8Array)=>{
            const packet=pairPacket(bytes,p.context,false);
            if(!packet||!owner.pairCurrent(p)||p.inflight>=2)return false;
            p.inflight++;
            try{return await owner.mesh.sendOverlayData(p.context.remotePeerId,packet,"event")&&owner.pairCurrent(p);}
            catch{return false}finally{p.inflight--}
          }},
        receive:(cb:(bytes:Uint8Array)=>void)=>{
          if(!owner.pairCurrent(p)||typeof cb!=="function")return()=>{};
          p.attached=true;p.receive=cb;p.lastDelivery=owner.mesh.overlayDeliveries().at(-1)?.id??0;
          return()=>{if(p.receive===cb){p.receive=undefined;queueMicrotask(()=>{if(owner.pairLink===p)owner.stopPair("Viewer hat die Verbindung beendet.");});}};
        }};
      const event=doc.createEvent("CustomEvent");event.initCustomEvent("codecompass-meet",false,false,detail);
      p.popup.dispatchEvent(event);
      if(p.receive)this.pairNote.set("Viewer verbunden. Freigabe und Aufgaben erfolgen ausschließlich dort.");
    }catch{this.stopPair("Viewer nicht mehr erreichbar.");}
  }
  private sameOriginUrl(url:string):string|null {
    const valid=codecompassRoomLink(url);
    if(!valid)return null;
    // Localhost is the existing isolated development/test origin; no remote
    // site or different user-selected origin is ever navigated implicitly.
    if(location.origin!=="https://webrtc.ananta.de" && !["localhost","127.0.0.1"].includes(location.hostname))return null;
    const target=new URL(valid);
    return location.origin+"/codecompass/"+target.hash;
  }
  private open(url:string):boolean{
    const target=this.sameOriginUrl(url);
    if(!target){this.status.set("Für Folgen die gemeinsame Meet-Serveradresse verwenden.");return false;}
    const popup=window.open(target,"_blank");
    if(!popup){this.status.set("Popup blockiert. Freigabe nicht gestartet.");return false;}
    try {popup.opener=null;} catch {}
    this.popup=popup;return true;
  }
  private readPopup():string|null{
    try{
      const p=this.popup;
      if(!p||p.closed||p.location.origin!==location.origin||p.location.search||!["/codecompass/","/codecompass/lean-3d.html"].includes(p.location.pathname))return null;
      return codecompassRoomLink(canonical+p.location.hash);
    }catch{return null;}
  }
  startShare():void{
    if(!this.canShare()||!this.open(canonical+"#guide"))return;
    this.following.set(false);this.sharing.set(true);this.lastSentAt=Date.now();this.lastUrl="";
    this.status.set("Teilen aktiviert. Warte auf die öffentliche Viewer-Ansicht.");
  }
  stopShare():void{
    if(this.sharing()&&this.canShare())this.fanout("stop","");
    this.sharing.set(false);this.popup=null;this.status.set("Ansichtsfreigabe beendet.");
  }
  startFollow():void{
    const m=this.latest();
    if(!m||Date.now()-m.at>timeoutMs||!this.presenter()||!this.open(m.url))return;
    this.following.set(true);this.lastApplied=m.url;this.followOpenedAt=Date.now();this.followReady=false;this.status.set("Du folgst der geteilten Ansicht. Jederzeit beenden.");
  }
  stopFollow():void{
    const active=this.following();
    this.following.set(false);this.popup=null;this.lastApplied="";this.followReady=false;
    if(active)this.status.set("Folgen beendet. Dein Viewer bleibt geöffnet.");
  }
  private applyFollow(url:string):void{
    if(url===this.lastApplied)return;
    const current=this.readPopup(), target=this.sameOriginUrl(url);
    if(!target||!this.popup){this.stopFollow();return;}
    if(!current){if(this.followReady||Date.now()-this.followOpenedAt>10000)this.stopFollow();return;}
    try{
      // Do not navigate over the participant's own change away from last followed view.
      if(current!==this.lastApplied){this.stopFollow();return;}
      this.popup.location.href=target;this.lastApplied=url;
    } catch {this.stopFollow();}
  }
  private tick():void{
    if(this.sharing()){
      if(!this.canShare()||this.currentEpoch!==this.mesh.membershipEpoch()){this.stopShare();return;}
      const url=this.readPopup();
      // Allow the initial local viewer a bounded startup interval, but stop
      // on later external navigation/close instead of retaining access.
      if(!url){if(this.lastUrl||Date.now()-this.lastSentAt>5000)this.stopShare();return;}
      if(url!==this.lastUrl||Date.now()-this.lastSentAt>=2000){
        this.fanout("state",url);this.lastUrl=url;this.lastSentAt=Date.now();
        this.status.set("Öffentliche Ansicht wird im Raum geteilt.");
      }
    }
    if(this.following()){
      const current=this.readPopup();
      if(current===this.lastApplied){
        this.followReady=true;
        const pending=this.latest();
        if(pending&&pending.url!==this.lastApplied)this.applyFollow(pending.url);
      }else if(this.followReady||Date.now()-this.followOpenedAt>10000)this.stopFollow();
    }
    const m=this.latest();
    if(m&&Date.now()-m.at>timeoutMs){this.latest.set(null);this.stopFollow();this.status.set("Freigabe nicht mehr erreichbar.");}
  }
  private fanout(kind:"state"|"stop",url:string):void{
    if(!this.canShare())return;
    const op:CodeCompassViewOperation={version:1,type:"cc-view",room:this.session.roomId(),
      membershipEpoch:this.mesh.membershipEpoch(),authorPeerId:this.session.peerId(),seq:++this.seq,kind,url};
    const bytes=encodeCodeCompassView(op);
    if(bytes.byteLength>2048)return;
    for(const peer of this.mesh.peerChoices())if(!this.mesh.machineReceive.isMachine(peer.id))void this.mesh.sendOverlayData(peer.id,bytes,"event");
  }
  ngOnDestroy():void{this.stopPair();this.stopShare();this.stopFollow();clearInterval(this.timer);}
}
