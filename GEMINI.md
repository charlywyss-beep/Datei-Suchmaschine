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
