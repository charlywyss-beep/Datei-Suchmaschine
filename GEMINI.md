# Projekt-Regeln: Datei-Suchmaschine Pro

## Verbindliche UI- & Player-Layout-Regeln (iPhone, iPad, Desktop)
1. **Garantierte Mindestabstände (Anti-Quetschen):**
   - Niemals negative `margin-top`-Werte oder `< 10 px` Lücken zwischen getrennten Bediengruppen (Titel ↔ Fortschrittsbalken ↔ Transport-Buttons ↔ Pillen-Zeile).
   - **Normal-Ansicht (Hoch & Quer mit Songliste):** mind. **`12 px`** Abstand zwischen Pause-/Transport-Buttons und der Pillen-Zeile darunter.
   - **Vollbild-Ansicht (Hoch & Quer):** mind. **`18 px`** zwischen Titel/Album und Fortschrittsbalken sowie mind. **`20 px`** zwischen Transport-Buttons und Pillen-Zeile.
   - **Querformat-Vollbild:** Fortschrittsbalken-/Transport-Block vertikal **mittig zum Cover**; Pillen-Zeile (`AirPlay`, `TV`, `Auto-Weiter`) deutlich weiter unten an der unteren Cover-Kante platziert.
2. **Kein Überlappen & kein Abschneiden (`Anti-Overflow`):**
   - Niemals `flex-wrap: nowrap` auf Pillen-Zeilen in engen Spalten (insbesondere iPhone Querformat mit Songliste rechts).
   - Jede Grid-/Flex-Spalte im Player nutzt `min-width: 0; max-width: 100%;` und bricht Pillen sauber nach Funktionsgruppen (`TV` | `Cover` + `Auto-Weiter`) um.
3. **Toggle-Buttons & einheitliche Player-Leiste:**
   - `Auto-Weiter` immer kurz (`⏭ Auto-Weiter`, ohne `: An`/`: Aus`): **Grün** wenn aktiv, **Rot** wenn aus.
   - Kein `Wach: An`-Button im Player (WakeLock läuft ggf. unsichtbar im Hintergrund).
   - Online-Player (Audio, Foto, Video) nutzen einheitlich den **`TV`**-Button (kein redundanter Safari-`AirPlay`-Button); `AirPlay` bleibt nur im **Offline-Musik-Player**.
4. **Pflicht-Verifikation vor jeder Auslieferung:**
   - Jede Änderung am Audio-/Foto-/Video-Player-Layout wird vor dem Abschluss auf exakte Geometrie (0 Überlappungen, 0 Clipping, Mindestabstände eingehalten) bei `393×852` (iPhone Hoch) und `852×393` (iPhone Quer) im Normal- und Vollbildmodus verifiziert.
5. **Versionsnummer bei jedem Build erhöhen:**
   - Bei jedem neuen Build (`Datei-Suchmaschine-Pro.exe`) muss `APP_VERSION` in `file_service.py` (sowie `DSM_SHELL_CACHE` in `static/sw.js`) zwingend hochgezählt werden (z. B. `v2.0.00` → `v2.0.01`), damit Desktop und iPhone/iPad die neue Version sofort eindeutig erkennen.
6. **Online- & Offline-Musik-Player zwingend optisch und geometrisch synchron halten:**
   - Änderungen am Design, Notch-Abstand, Cover-Format, Titelblock (Band/Album + blaue Song-Pille, dynamisch vertikal zentriert), oberer Querformat-Leiste (`← Zurück / ← Alben | Titel X / Y | Liste | ◐`), Slide-Over-`Liste` (exakt über der rechten Spalte ohne Cover-Überlappung/Durchblitzen), Kapsel-Pillen, spiegelbildlichen Hochkant-Vollbild-Kreisbuttons (`◐` oben links / `⤡` blau-weiß oben rechts) sowie Hintergrund-Fixierung (`100dvh`, Suchmaske darunter ausgeblendet) müssen **immer gleichzeitig** im Online-Player (`static/js/app.js` + `static/css/style.css`), im In-Page-Offline-Player (`templates/index.html` + `static/css/style.css`) und in der Offline-PWA (`templates/offline.html`) umgesetzt werden.
7. **Live-Vorschau in Chrome DevTools vor jedem UI-Build:**
   - Bei UI-/Layout-Änderungen keine Vorschau-Screenshots mehr im Chat erzeugen (außer auf ausdrücklichen Wunsch), sondern die Änderung direkt **live im geöffneten Chrome-DevTools-Fenster** (Desktop sowie bei Bedarf iPhone Hoch `393×852` & Quer `852×393`, Dark & Light) einspielen, die exakte Geometrie (0 Überlappungen, 0 Clipping, Mindestabstände) per Chrome DevTools verifizieren und auf Freigabe warten, bevor die neue `.exe` gebaut wird.
8. **Nach jedem Build Desktop-EXE aktualisieren & neu starten:**
   - Nach jedem neuen Build von `Datei-Suchmaschine-Pro.exe` immer den kurzen Einzeiler `powershell -File restart_desktop_exe.ps1` (mit `BypassSandbox: true` und `IsDaemon: true`, **niemals** lange `;`-Befehlsketten!) ausführen, um die laufende Instanz zu beenden, die neue `.exe` nach `C:\Users\01\Desktop\Datei-Suchmaschine-Pro.exe` zu kopieren und direkt neu zu starten, damit Desktop sowie iPhone/iPad im WLAN sofort auf die neue Version aktualisieren können.
