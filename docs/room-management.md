# Persönliche Meet-Räume und Raumverwaltung

## Bedienung

Nach Anmeldung mit dem bestehenden Ananta-Konto erscheinen unter **Meine Räume** alle von diesem Konto erstellten registrierten öffentlichen und privaten Räume. Mit einer angenommenen Einmal-Einladung werden Räume unter **Meine Einladungen** wiedergefunden. Der Raum bleibt auch ohne Teilnehmer und nach einem Neustart im konfigurierten Raumverzeichnis; WebRTC-Mitgliedschaft, Peer-IDs, Medien und Chat bleiben flüchtig.

* **Raum verwalten** ist für Eigentümer auch ohne aktive Signaling-Verbindung verfügbar. Name und Sichtbarkeit sind änderbar.
* **Neue Einmal-Einladung** erzeugt einen Link mit Fragment-Token, der nicht im HTTP-URL-Request erscheint. Der Link gilt sieben Tage, ist einmalig nutzbar und kann bis zur Annahme widerrufen werden. Empfänger melden sich mit ihrem eigenen Konto an und klicken auf **Einladung annehmen**. Alte private Raumcode-Links sind keine Einladungsberechtigung; der Owner muss einen neuen Link erstellen.
* **Entfernen** trennt den aktiven Teilnehmer und entzieht eine eventuell vorhandene dauerhafte Einladung. Ein öffentlicher Raum kann danach erneut betreten werden; ein privater erfordert erneut eine Einladung.
* **Sperren** trennt alle aktiven Geräte des Kontos in diesem Raum und verhindert auch neue Tickets, alte noch nicht eingelöste Tickets und weitere Einladungsannahme. **Entsperren** hebt nur die Sperre auf: öffentliche Räume können wieder betreten werden, private Räume brauchen eine neue Einladung. Sperren sind pro Raum und Konto, nicht global.
* In der Verwaltung erscheinen dauerhaft eingeladene/gesperrte Konten und aktuelle authentifizierte Besucher. Normale öffentliche Besucher, die den Raum verlassen haben, werden nicht dauerhaft als Teilnehmerregister gespeichert. Eine Person mit einer öffentlichen Besucherrolle kann selbst keine Verwaltung durchführen. Eine dauerhafte Raum-Löschfunktion ist nicht Teil dieses Releases. Es gibt keine automatische globale Administratorrolle oder delegierte Room-Admin-Rolle.
* **Second Brain öffnen** ist auf eigenen privaten Raumkarten verfügbar. Es öffnet denselben Raum und den vorhandenen lokalen Second-Brain-Launcher. Die private Geräteadresse, Dokumente, OCR-Ergebnisse und Agentenfragen werden nicht an andere Teilnehmer gesendet. Eine Agenten-Anbindung zum privaten RAG im Raum ist hier nicht implementiert. Die Kamera bleibt die separate private Tailnet-App.

## Authentisierung, Store und API

Der einzige Owner-Principal bleibt der von verifizierten OIDC-Claims abgeleitete kanonische Issuer|Subject, nicht ein Anzeigename oder eine vom Client gelieferte Benutzerkennung. Neuer Scope: unveränderter RoomDirectoryStore plus zwei neue SQLite-Tabellen mit Foreign Keys. Der Store schreibt Einladungs-Digests mit Ablaufzeit sowie Status (invited/banned) und verifizierte Kontobindungen; weder Link-Klartext noch Peer-ID oder Medien werden persistiert. Ohne konfigurierte ROOM_DIRECTORY_DB bleiben Test- und Dev-Verzeichnisse flüchtig. Mit konfigurierter DB werden registrierte Räume nicht idle-geprunt. Maximal 100 registrierte Räume pro Owner (konfigurierbar), 1000 ACL-Einträge und 50 offene Einmal-Einladungen pro Raum. Keine automatische Rückgewinnung bereits vor diesem Release gelöschter Einträge und keine erratene Eigentümerschaft.

* GET /api/rooms: publicRooms, ownRooms und invitedRooms; private Metadaten nur Owner bzw. eingeladenem Konto.
* GET /api/rooms/{roomId}/members: owner-only Verwaltung; opaque memberId, Displayname, Status, aktuelle Aktivität, offene Einladung-IDs/Ablauf. Keine Principals im Response.
* POST /api/rooms/{roomId}/invite mit leerem Objekt: Owner erstellt Einladung. Mit revokeId: Owner widerruft offene Einladung.
* POST /api/rooms/{roomId}/claim mit token: authentifizierter Empfänger akzeptiert einmalig; kein OIDC-Token in URL.
* POST /api/rooms/{roomId}/members mit memberId und action (kick, ban, unban): Owner-only. Der Owner ist kein moderierbarer Teilnehmer. Sperre wird vor Ticket-Ausgabe und vor WebSocket-Membership geprüft. Wechsel public -> private trennt nicht berechtigte Human-Peers. Der weiterhin getrennte Machine-Grant-Pfad bedarf bereits einer kryptografisch geprüften, explizit raumgebundenen Hub-Autorisierung.
* Ein unbekannter normaler generierter Room-Code in einer produktiven, OIDC-pflichtigen persistenten Installation wird nicht als alter privater Raum wiederhergestellt. Owner muss neuen Raum erstellen; keine stillschweigende Öffnung.

## Upgrade / Rollback

Schema 1 -> 2 fügt zwei Tabellen hinzu und behält bestehende Raum-ID, Titel, Sichtbarkeit und Owner-Principal. Vor dem Serverwechsel konsistentes SQLite-Backup serverseitig erstellen und Verzeichnispersistenz, Container-Umgebung, Ports, Mounts und Networks sichern; keine Daten aus echten Räumen veröffentlichen. Der alte Server akzeptiert Schema 2 absichtlich nicht. Rückkehr zur v1-Instanz ist nur direkt vor neuen v2-Schreibvorgängen mit geprüftem v1-Backup sicher. Nach echten v2-Schreibvorgängen nicht still zurücksichern (neue Einladungen/Räume/Sperren würden verloren gehen), sondern Fehler forward-fixen oder vom Owner genehmigt und mit gesicherter v2-Kopie abgleichen.

Das wiederverwendbare Image wird aus der unveränderten bisherigen Runtime-Basis gebaut; nur Browser-Assets, NOTICE und die beiden Backend-Module room-directory.js und server.js werden ersetzt. Keine Änderungen an TURN, Media, Machine Trust, Keycloak, CodeCompass-Gateway oder den privaten Scanner-Endpunkten.

## Teststand

Isolierte v1-Datenbankmigration, künstliches Überschreiten des Idle-Timeouts, Neustart, Konto-/Owner-/Fremdzugriff, Einmal-Token/Expiry/Widerruf, Kick/Ban/Unban, öffentliche Sperren und alte Ticket-Race wurden mit künstlichen Testidentitäten geprüft. Echter desktop Chromium und mobiler Firefox: private Raumkarte erstellen, nach Leerlauf/Reload wiederfinden, Link erhalten, als zweites Konto annehmen, tatsächlich per WebSocket beitreten, im getrennten Owner-Browser sperren, Einladung verschwindet, entsperren ohne private Berechtigung und Owner in neuer Session mit identischer Raum-ID bestätigt. Kein Capture, keine Provider-Aufrufe und keine echten persönlichen Daten. Das ist noch keine Abnahme des produktiven Keycloak-/Oracle-Rollouts.

### Abschluss der Kandidatenprüfung, 28.12.2026

- Full prepare auf Node 22.24.0: 1832/1832 Frontend-Tests, Angular-Produktionsbuild, Leakage- und Go-Checks bestanden.
- Vollständige Node-Suite: 1819 Tests, 1790 bestanden, 7 fehlgeschlagen, 22 explizit übersprungen; keine Abbrüche. Sechs native Media-Tests (Director 2, Audio 2, Handoff 1, Chaos 1) reproduzierten bereits am exakten ursprünglichen 1757-Stand mit identischem „Sender aktiv“-Timeout. Der siebte Test verwendete einen privaten registrierten Raum, zu dem fünf Fremdkonten früher nur per Room-Code beigetreten sind. Das Fixture wurde auf tatsächliche Einmal-Einladungsannahme umgestellt; gezielter HTTP/WS-Rerun inkl. Federation und Raumverwaltung 4/4 bestanden. Die Media-Altfehler werden nicht hier geändert und die Vollsuite wird nicht als grün bezeichnet.
- Gezielter unabhängiger Node22-Browserlauf mit exakt ausgeliefertem R19-HTML (SHA-256 4d365fc1458cec7db414f440b67246f49b4162bd92510b073b8b2abf25433546): echte authentifizierte verschlüsselte Pair-Übertragung/Opt-in/Revoke, CodeCompass Presenter, Room-Management und privater Second-Brain-Launcher 4/4 bestanden, keine Skips, Exit 0. Kein neuer Modelllauf und kein Provider-POST.
- Image-Kandidat auf Basis des bisherigen Runtime-Images wurde isoliert auf dem Zielserver gestartet (synthetische SQLite, Netzwerk none, root/healthz/readyz HTTP 200). Isolierte serverlokale Kopie der bisherigen v1-DB nach v2 migriert, Integritätscheck bestanden: Raum-ID, Titel, Sichtbarkeit, Owner-Principal und created_at unverändert; nur der bestehende restore/pin updated_at-Zeitstempel geändert. Noch keine Produktivumschaltung oder neue persönliche Raumdaten durch diese isolierten Tests.

### Produktiver Rollout und öffentliche Abnahme, 28.12.2026

R1g ist auf https://webrtc.ananta.de/ produktiv. Das vorbereitete, gehashte Artefakt wurde in ein abgeleitetes Runtime-Image gebaut (sha256:27055331891e5d81f386cff7dc72d09d2b052afd464660612d30e10d981e63d9). Vor Umschaltung wurde die v1-Raumdatenbank konsistent gesichert; SQLite v2 und die exakten drei Runtime-Dateien sind live verifiziert. Die alte Instanz bleibt gestoppt für den dokumentierten Rollback. Meet root/healthz/readyz, CodeCompass und Wiki lieferten HTTP 200; CodeCompass-Web/API wurden nicht neu erstellt.

Öffentliche, schreibfreie Abnahme direkt über die HTTPS-URL:
- Anonymes GET /api/rooms: 200, ausschließlich öffentliche Räume, keine eigenen/eingeladenen/private Metadaten; Owner-Verwaltung auf öffentlichen und nicht vorhandenen Raumcodes 401.
- Echte Keycloak-Anmeldung eines temporären gewöhnlichen Testkontos in isoliertem Desktop-Chromium (1320px) und mobilem Firefox (390px), danach jeweils Reload: Meine Räume mit korrektem leerem Zustand und öffentliche Raumübersicht sichtbar, autorisierter GET erfolgreich. Verwaltung fremder/nicht vorhandener Räume 403/404; keine fremden Verwaltungskarten oder private Second-Brain-Schaltflächen.
- Keine Raum-Schreiboperation, Capture- oder KI-Provider-Anfrage; Browserfehler 0. Das temporäre Konto wurde durch bestätigten Keycloak-DELETE entfernt und seine lokalen/serverseitigen temporären Zugangsdaten gelöscht.

Die eigentlichen Owner-/Einladungs-/Kick-/Ban-Schreibfunktionen waren bereits in zwei isolierten Browsern und echter lokaler HTTP/WebSocket-/DB-Integration geprüft (siehe oben); in der Produktivabnahme wurde bewusst kein künstlicher Raum erstellt, da eine dauerhafte Raum-Löschfunktion nicht Teil dieses Releases ist. Persönliche Room-Daten eines bestehenden Nutzers wurden nicht eingesehen. Die sechs dokumentierten nativen Media-Baseline-Timeouts bleiben von dieser Freigabe unberührt.

## R1h – persönliche eingebettete Dokumentenverwaltung

Unter **Second Brain** in Meet kann das Konto einen eigenen privaten Raum auswählen. Öffentliche und lediglich eingeladene Räume werden für diese persönliche Kopplung nicht angeboten. Die eigene Raumkarte „Second Brain öffnen“ wählt den gewählten Raum im bestehenden Meet-Lifecycle. Alternativ ist die Auswahl im Second-Brain-Panel ohne aktive Medienverbindung möglich.

1. Eigenen privaten Raum auswählen; falls nötig in „Räume“ anlegen.
2. Private Gerätewurzel HTTPS auf einem ts.net-Host, Port 9443, eintragen oder eine zuvor gespeicherte private Kamera-Adresse übernehmen.
3. **Mit diesem Raum koppeln**, dann **Dokumente hier öffnen**. Die Dokumentenverwaltung erscheint als isolierte Unterseite direkt in Meet. Die separate Briefkamera und lokale Windows-Ablage bleiben als Fallback unter „Weitere Verbindungen und lokale Kamera“ verfügbar.
4. Eine Kopplung kann raumweise entfernt werden. Wechseln des Raums, des Kontos oder Neuladen öffnet keine private Unterseite automatisch.

Das private Ziel wird ausschließlich lokal im Browser nach verifiziertem Ananta-Konto (Issuer/Subject) und Raum-ID gespeichert. Der Browser erzeugt aus validierter Gerätewurzel ausschließlich den festen Pfad /embedded.html. Kein URL-Token oder Query, keine Backend-Verbindung, kein PostMessage, kein Teilen der Daten mit Raumteilnehmern. Inaktive/andere Konten erhalten weder Frame noch Zustandswerte des vorherigen Kontos. Der gespeicherte Browserwert ist kein Geheimnis und kein Zugriffsmerkmal: Der private Tailnet-Dienst autorisiert jeden Zugriff separat. Eine öffentliche Freigabe ist nicht vorgesehen.

Nur die Meet-HTML-Shell erlaubt die zusätzliche frame-src-Quelle https://*.ts.net:9443/embedded.html; connect-src, Permissions-Policy, frame-ancestors und X-Frame-Options bleiben unverändert. Das cross-origin iframe nutzt sandbox allow-scripts allow-same-origin allow-downloads und no-referrer, ohne Kamera- oder Mikrofon-Delegation. Der private Dienst muss ausschließlich für diesen Pfad Meet als frame-ancestors erlauben. Wenn Tailscale oder Browser-Lokalnetz-Zugriff fehlen, muss der Nutzer sein legitimes Netzwerk verbinden/gegebenenfalls die Browserabfrage erlauben; separate Kamera bleibt verfügbar. Kein Proxy, kein öffentliches Vault-API.

Kandidatenprüfung mit exakt dem R19-Viewer: fünf echte Browserregressionen bestanden (Node22, keine Skips): verschlüsselte Pair-Übertragung, Presenter und Peer, langlebige verwaltete Räume, Standalone-Launcher, neue Einbettung. Desktop Chromium und mobiler Firefox wurden jeweils mit zwei verifizierten Test-Subjekten gleichen Anzeigenamens, zwei eigenen privaten Räumen, einem öffentlichen Raum und einem angenommenen fremden Raum geprüft. Gespeicherte Zielzuordnungen sind nach Reload erhalten, iframe öffnet nicht automatisch, fremde Konten/Räume sehen keinen Zielwert, Entkoppeln löscht lediglich die gewählte Verbindung. Der native Browser hat den synthetischen HTTPS-Inhalt im erlaubten Sandbox-Frame geladen; der Parent kann dessen DOM nicht lesen. Kein externer Zugriff, Mail-/Kamera-/KI-Aufruf oder privater Adresswert in Server-Payloads. Die echte private V11-Unterseite ist getrennt serverseitig geschützt; öffentliche Realabnahme nach Rollout ergänzt.
