import {ChangeDetectionStrategy,Component,effect,input,signal,computed} from "@angular/core";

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

@Component({selector:"app-second-brain-launcher",standalone:true,changeDetection:ChangeDetectionStrategy.OnPush,
  template:`<section class="sb" aria-label="Privates Second Brain">
    <p class="eyebrow">Persönlicher Wissensspeicher</p>
    <h1>Second Brain</h1>
    <p>Ananta, Infinity und Luna greifen über die private Geräteanbindung auf dieselbe lokale Ablage zu. Hier öffnest du deine eigene Instanz, unabhängig vom Meet-Raum.</p>
    <div class="card"><h2>Am Framework / Windows</h2><p>Öffne die lokale Briefablage, OCR, Suche und Quellen. Die private Anwendung benötigt ggf. ihre eigene lokale Entsperrung.</p>
      <a class="action" href="http://127.0.0.1:17696/" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Lokales Second Brain öffnen ↗</a></div>
    <div class="card"><h2>Auf Android / Tailscale</h2><p>Die Kamera-Erfassung verschlüsselt Briefe vor der Ablage. Verwende nur die eigene private HTTPS-Adresse im Tailnet, niemals eine öffentliche Funnel-Freigabe. Der erste Aufruf muss online erfolgen; zwischengespeicherte Briefe können offline weiter erfasst werden, sofern das Gerät die PWA-Daten behalten hat.</p>
      <label for="sb-capture-url">Deine private Kamera-Adresse</label>
      <input id="sb-capture-url" type="url" autocomplete="off" spellcheck="false" maxlength="240" placeholder="https://gerät.tailnet.ts.net:9443/" [value]="captureInput()" (input)="captureInput.set($any($event.target).value)">
      <div class="actions"><button type="button" [disabled]="!candidate()" (click)="save()">Auf diesem Browser speichern</button>
      @if(capture()){<button type="button" (click)="clear()">Adresse entfernen</button>}</div>
      @if(captureInput()&&!candidate()){<small>Nur HTTPS-Wurzeladresse eines Tailnet-Geräts (ts.net, Port 443 oder 9443), ohne Schlüssel, Query oder Fragment.</small>}
      @if(capture();as target){<p><a class="action" [href]="target" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Private Briefkamera öffnen ↗</a></p>}
      <small aria-live="polite">{{note()}}</small></div>
    <p class="notice">Meet speichert nur die gewählte Startadresse auf diesem Browser. Keine Dokumente, keine Anmeldungstokens oder Schlüssel werden über Meet, Raumchat oder Pair übertragen. Es werden keine Zugriffe im Hintergrund gestartet. Die tatsächliche Verbindung, Synchronisation und Entsperrung erfolgen in deiner privaten Instanz.</p>
  </section>`,
  styles:[`.sb{max-width:760px;margin:1rem auto;padding:1rem;box-sizing:border-box;overflow-wrap:anywhere}.sb h1{font-size:clamp(1.7rem,4vw,2.4rem);margin:.3rem 0}.sb h2{font-size:1.15rem;margin:.25rem 0 .5rem}.card{padding:1rem;margin:1rem 0;border:1px solid currentColor;border-radius:.75rem}.sb input{box-sizing:border-box;width:100%;margin:.5rem 0;min-height:44px;padding:.65rem;border-radius:.5rem;font:inherit}.actions{display:flex;flex-wrap:wrap;gap:.5rem}.sb button,.action{display:inline-flex;align-items:center;min-height:44px;border:1px solid currentColor;padding:.55rem .8rem;border-radius:.5rem;font:inherit;color:inherit;background:transparent;vertical-align:middle}.sb button:disabled{opacity:.5}.sb small{display:block;line-height:1.5}.notice{font-size:.92rem;line-height:1.55}.eyebrow{text-transform:uppercase;letter-spacing:.08em}`]
})
export class SecondBrainLauncherComponent{
  readonly identityKey=input.required<string>();
  readonly captureInput=signal("");
  readonly capture=signal<string|null>(null);
  readonly note=signal("");
  readonly candidate=computed(()=>privateCaptureUrl(this.captureInput().trim()));
  private key(){return "ananta.second-brain.launch.v1:"+this.identityKey();}
  constructor(){
    effect(()=>{
      const k=this.key();let stored:string|null=null;
      try{stored=privateCaptureUrl(localStorage.getItem(k)||"")}catch{}
      this.capture.set(stored);this.captureInput.set(stored||"");this.note.set("");
    })
  }
  save(){
    const valid=this.candidate();
    if(!valid||!this.identityKey())return;
    try{localStorage.setItem(this.key(),valid);this.note.set("Adresse nur in diesem Browser gespeichert. Nicht auf Erreichbarkeit geprüft.")}
    catch{this.note.set("Nur für diese Ansicht gesetzt; Browser-Speicherung ist nicht verfügbar.")}
    this.capture.set(valid);this.captureInput.set(valid);
  }
  clear(){
    try{localStorage.removeItem(this.key())}catch{}
    this.capture.set(null);this.captureInput.set("");this.note.set("Adresse entfernt.");
  }
}
