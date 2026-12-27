import { ChangeDetectionStrategy, Component, OnDestroy, computed, effect, signal, input } from "@angular/core";
import { RoomSessionService } from "../webrtc/room-session.service";
import { RoomModerationService } from "../webrtc/room-moderation.service";
import { PeerMeshService } from "../webrtc/peer-mesh.service";
import { acceptedCodeCompassView, CodeCompassViewOperation, encodeCodeCompassView } from "../webrtc/codecompass-view-overlay";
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
  </details>`,
  styles:[`.cc-panel{margin:.5rem 0;padding:.6rem;border:1px solid currentColor;border-radius:.5rem;overflow-wrap:anywhere}
  summary{cursor:pointer;font-weight:600}.cc-actions{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
  .cc-actions a,.cc-actions button{min-height:38px;display:inline-flex;align-items:center}
  small{display:block;margin-top:.4rem}`],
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
  constructor(private readonly session:RoomSessionService,private readonly moderation:RoomModerationService,private readonly mesh:PeerMeshService){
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
    this.timer=setInterval(()=>this.tick(),1000);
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
  ngOnDestroy():void{this.stopShare();this.stopFollow();clearInterval(this.timer);}
}
