/**
 * Datei-Suchmaschine Pro — Automatisierter Playwright E2E-Test
 * Startet die lokale Flask-App auf einem freien Test-Port (5099),
 * öffnet sie im echten Edge/WebView2-Chromium-Engine und prüft:
 *  1. Start, Version, Hell-Fluent-Design & 0 JS-/Konsolenfehler
 *  2. Kompakte 1-Zeilen-Suchbereich-Ausrichtung (einheitliche 36px-Höhe)
 *  3. Neuer Ordner-Refresh-Button (#btn-nav-refresh): erkennt neue & gelöschte
 *     Unterordner/Dateien live von der Festplatte, bleibt dabei exakt im offenen Ordner!
 *  4. Mehrfachauswahl im Dateityp-Schnellfilter (Ordner + Bilder + Video + Audio)
 *  5. Echtes Album-Cover (Prince), Astronauten-GIF (1_Music), Multi-Cover-Wechsel (1/13)
 *     & Geometrie-Prüfung (Cover oben & Player-Extras unten NICHT abgeschnitten!)
 *  6. Kachelansicht (Grid) im Hell-Modus: lesbare dunkle Schriftfarbe (#0f172a)
 *
 * Aufruf: node tests/e2e_playwright.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Playwright global aus User-node_modules oder lokal laden
let playwright;
try {
  playwright = require('playwright');
} catch {
  playwright = require(path.join(os.homedir(), 'node_modules', 'playwright'));
}
const { chromium } = playwright;

const PORT = 5099;
const HTTPS_PORT = 5499;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WORKSPACE = process.cwd();
const SCREENSHOT_PATH = process.env.DSM_PW_SCREENSHOT || '';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (!cond) {
    failed += 1;
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}\n         ${err && err.message ? err.message : err}`);
  }
}

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`Testserver auf ${url} nicht innerhalb von ${timeoutMs}ms gestartet.`);
}

// 1x1 gültiges Minimal-JPEG als Testbild
const TINY_JPG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

function startTestServer() {
  const pyCode = [
    'import sys, app as m',
    `m._start_https_server_thread(https_port=${HTTPS_PORT})`,
    `m.app.run(host="0.0.0.0", port=${PORT}, debug=False, use_reloader=False)`
  ].join('; ');
  const proc = spawn('python', ['-c', pyCode], {
    cwd: WORKSPACE,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return proc;
}

async function main() {
  console.log(`\n=== Datei-Suchmaschine Pro — Playwright E2E-Suite (${BASE_URL}) ===`);
  const serverProc = startTestServer();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsm_pw_'));
  let browser;

  try {
    await waitForServer(`${BASE_URL}/api/system-info`);

    // Bevorzugt lokales Edge (identisch zu Windows WebView2), Fallback auf Playwright-Chromium
    try {
      browser = await chromium.launch({ channel: 'msedge', headless: true });
    } catch {
      browser = await chromium.launch({ headless: true });
    }

    const context = await browser.newContext({ viewport: { width: 1600, height: 960 } });
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    // ------------------------------------------------------------------
    // TEST 1: Laden, Version, Light-Fluent-Design & 0 JS-Fehler
    // ------------------------------------------------------------------
    await runTest('1. Startseite lädt fehlerfrei im Light-Fluent-Design', async () => {
      // App nutzt Hintergrund-Bridge-Poll (/api/bridge/poll), daher domcontentloaded statt networkidle!
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#header-version-tag', { timeout: 10000 });
      await page.waitForFunction(() => (document.getElementById('location-shortcuts')?.children.length || 0) > 0, { timeout: 10000 });
      const ver = (await page.locator('#header-version-tag').textContent() || '').trim();
      assert(/^v\d+\.\d+\.\d+$/.test(ver), `Unerwartete Version im Header: "${ver}"`);
      // Sicherstellen, dass Light-Mode aktiv ist (Standard-Vorgabe)
      await page.evaluate(() => {
        if (!document.documentElement.classList.contains('light') && typeof applyTheme === 'function') {
          applyTheme('light');
        }
      });
      const isLight = await page.evaluate(() => document.documentElement.classList.contains('light'));
      assert(isLight, 'Light-Mode sollte aktiv sein.');
      assert(pageErrors.length === 0, `Page-Errors beim Laden: ${pageErrors.join(' | ')}`);
      console.log(`         Version erkannt: ${ver}`);
    });

    // ------------------------------------------------------------------
    // TEST 2: Aufgeräumter Suchbereich (kein doppeltes Pfadfeld, einheitliche 36px-Zeile inkl. Aktualisieren — auch bei Minimalbreite)
    // ------------------------------------------------------------------
    await runTest('2. Aufgeräumter Suchbereich: kein doppeltes Pfadfeld, einheitliche 36px-Zeile (auch bei Minimalbreite)', async () => {
      const targetType = await page.locator('#target-directory').getAttribute('type');
      assert(targetType === 'hidden', `#target-directory sollte hidden sein (kein doppeltes Pfadfeld), war: ${targetType}`);
      const checkScopeRow = async (label) => {
        const boxes = await page.evaluate(() => {
          const group = document.getElementById('scope-selector-group');
          const btns = group
            ? Array.from(group.querySelectorAll(':scope > button, :scope > #cloud-shortcuts > *, :scope > div > button'))
                .filter(el => !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none')
            : [];
          return btns.map(el => {
            const r = el.getBoundingClientRect();
            return {
              id: el.id || (el.textContent || '').trim(),
              h: Math.round(r.height),
              y: Math.round(r.top),
            };
          });
        });
        assert(boxes.length >= 6, `${label}: Erwartet >=6 Quellen-Buttons in #scope-selector-group, gefunden: ${boxes.length}`);
        assert(!(await page.locator('#scope-btn-onedrive').count()), 'Button „Nur OneDrive“ sollte entfernt sein!');
        for (const b of boxes) {
          assert(b.h >= 34 && b.h <= 38, `${label}: ${b.id} Höhe=${b.h}px (erwartet ~36px)`);
          assert(Math.abs(b.y - boxes[0].y) <= 2, `${label}: ${b.id} y=${b.y} weicht von Zeile y=${boxes[0].y} ab (Umbruch!)`);
        }
      };
      await checkScopeRow('1600px');
      try {
        // Entspricht min_size=(1085, 660) abzüglich Windows-Rahmen (~16px) & Scrollbar (~17px)
        await page.setViewportSize({ width: 1050, height: 860 });
        await page.waitForTimeout(80);
        await checkScopeRow('1050px Minimalbreite');
      } finally {
        await page.setViewportSize({ width: 1600, height: 960 });
        await page.waitForTimeout(60);
      }
    });

    // ------------------------------------------------------------------
    // TEST 3: Live Ordner-Refresh-Button (#btn-scope-refresh & #btn-nav-refresh) + Inline-Pfad-Edit (✏️)
    // ------------------------------------------------------------------
    await runTest('3. Refresh-Button & Inline-Pfad (✏️) aktualisieren geladenen Unterordner live', async () => {
      const musikDir = path.join(tmpRoot, 'Plex', 'Musik');
      const albA = path.join(musikDir, 'Album_Alpha');
      const albB = path.join(musikDir, 'Album_Beta');
      const albC = path.join(musikDir, 'Album_Gamma_Neu');
      fs.mkdirSync(albA, { recursive: true });
      fs.mkdirSync(albB, { recursive: true });
      fs.writeFileSync(path.join(albA, '01. Song A.mp3'), Buffer.alloc(1024));
      fs.writeFileSync(path.join(albA, 'cover.jpg'), TINY_JPG);
      fs.writeFileSync(path.join(albB, '01. Song B.mp3'), Buffer.alloc(1024));

      // Root-Suche auf tmpRoot (simuliert Suche auf D:\ + Navigation in D:\Plex\Musik!)
      await page.fill('#search-query', '');
      await page.evaluate(p => {
        document.getElementById('target-directory').value = p;
        setSearchScope('folder', true);
      }, tmpRoot);
      await page.click('#btn-search');
      await page.waitForSelector('#explorer-nav-bar:not(.hidden)', { timeout: 10000 });
      await page.waitForSelector('#results-tbody tr', { timeout: 10000 });

      // Navigiere über Explorer-Zeilen in Plex -> Musik
      for (const seg of ['Plex', 'Musik']) {
        const row = page.locator('#results-tbody tr', { hasText: seg }).first();
        if (await row.count() > 0) {
          await row.click();
          await page.waitForTimeout(150);
        }
      }

      const crumbsBefore = await page.locator('#dsm-breadcrumbs').textContent();
      assert(crumbsBefore && crumbsBefore.includes('Musik'), `Erwartete Breadcrumb mit "Musik", bekam: ${crumbsBefore}`);
      assert(await page.locator('#btn-scope-refresh').isVisible(), 'Suchbereich Refresh-Button #btn-scope-refresh ist nicht sichtbar!');
      assert(await page.locator('#btn-nav-refresh').isVisible(), 'Explorer Refresh-Button #btn-nav-refresh ist nicht sichtbar!');

      const col1Header = (await page.locator('#results-thead th[data-col-key="name"]').textContent() || '').trim();
      assert(col1Header.startsWith('Ordnername'), `Erwartete Spalte "Ordnername", bekam: "${col1Header}"`);

      const rowsBefore = await page.locator('#results-tbody tr').count();
      assert(rowsBefore === 2, `Erwartete 2 Alben vor Refresh, bekam: ${rowsBefore}`);

      // LIVE-ÄNDERUNG AUF FESTPLATTE: Neues Album hinzufügen -> über Suchbereich-Button #btn-scope-refresh laden!
      fs.mkdirSync(albC, { recursive: true });
      fs.writeFileSync(path.join(albC, '01. Brandneuer Track.mp3'), Buffer.alloc(2048));

      await page.click('#btn-scope-refresh');
      await page.waitForFunction(
        () => document.querySelectorAll('#results-tbody tr').length === 3,
        { timeout: 10000 }
      );

      const crumbsAfterAdd = await page.locator('#dsm-breadcrumbs').textContent();
      assert(crumbsAfterAdd && crumbsAfterAdd.includes('Musik'), `Nach Refresh nicht mehr im Ordner Musik: ${crumbsAfterAdd}`);
      const tableTextAfterAdd = await page.locator('#results-tbody').textContent();
      assert(tableTextAfterAdd.includes('Album_Gamma_Neu'), 'Neues Album Album_Gamma_Neu wurde nach Refresh nicht angezeigt!');

      // LIVE-ÄNDERUNG 2: Neues Album wieder löschen -> über Explorer-Button #btn-nav-refresh laden!
      fs.rmSync(albC, { recursive: true, force: true });
      await page.click('#btn-nav-refresh');
      await page.waitForFunction(
        () => document.querySelectorAll('#results-tbody tr').length === 2,
        { timeout: 10000 }
      );

      // Inline-Pfad-Editor (✏️ + ✓ Öffnen-Button!) testen: direkt in albA springen per Button-Klick!
      await page.click('#btn-nav-edit-path');
      await page.waitForSelector('#dsm-inline-path-input:not(.hidden)', { timeout: 3000 });
      await page.waitForSelector('#btn-nav-apply-path:not(.hidden)', { timeout: 3000 });
      await page.fill('#dsm-inline-path-input', albA);
      await page.click('#btn-nav-apply-path');
      await page.waitForFunction(
        () => (document.getElementById('dsm-breadcrumbs')?.textContent || '').includes('Album_Alpha'),
        { timeout: 8000 }
      );
      const readoutAfterInline = (await page.locator('#scope-active-readout').textContent() || '').trim();
      assert(readoutAfterInline.includes('Album_Alpha'), `Suchbereich-Anzeige nicht gekoppelt: ${readoutAfterInline}`);

      // Nach oben (↑) über aktuellen Root hinaus -> muss live in Elternordner "Musik" laden!
      await page.click('#btn-nav-up');
      await page.waitForFunction(
        () => {
          const t = document.getElementById('dsm-breadcrumbs')?.textContent || '';
          return t.includes('Musik') && !t.includes('Album_Alpha');
        },
        { timeout: 8000 }
      );

      // Direkt-Pfad-Eingabe im OBEREN Suchfeld (#search-query) testen -> öffnet albB direkt!
      await page.fill('#search-query', albB);
      await page.press('#search-query', 'Enter');
      await page.waitForFunction(
        () => (document.getElementById('dsm-breadcrumbs')?.textContent || '').includes('Album_Beta'),
        { timeout: 8000 }
      );
      const queryAfterPath = await page.locator('#search-query').inputValue();
      assert(queryAfterPath === '', `Suchfeld sollte nach Pfad-Öffnung leer sein, war: "${queryAfterPath}"`);

      // Einheitliche Favoriten-Leiste testen: KEIN doppeltes #saved-searches-row oben,
      // und 1-Klick auf einen Ordner-Favoriten lädt SOFORT (auch bei leerem Suchfeld & Filter "Alle")!
      assert((await page.locator('#saved-searches-row').count()) === 0, 'Doppeltes #saved-searches-row oben sollte entfernt sein!');
      const favCount = await page.locator('#unified-favorites-list .fav-chip-folder').count();
      if (favCount > 0) {
        const firstFavBtn = page.locator('#unified-favorites-list .fav-chip-folder button:first-child').first();
        await firstFavBtn.click();
        await page.waitForFunction(
          () => document.querySelectorAll('#unified-favorites-list .fav-chip-folder.is-active-loc').length > 0,
          { timeout: 8000 }
        );
      }

      // Zurück auf tmpRoot für nachfolgende Tests
      await page.evaluate(p => { setLocation(p, false); }, tmpRoot);
      await page.waitForSelector('#results-tbody tr', { timeout: 8000 });
    });

    // ------------------------------------------------------------------
    // TEST 4: Mehrfachauswahl + intelligenter „Ordner + Audio“-Filter (nur Ordner mit Audio!)
    // ------------------------------------------------------------------
    await runTest('4. Mehrfachauswahl & Ordner+Audio zeigt NUR Ordner mit Audio-Inhalt', async () => {
      // Zusätzlichen Ordner OHNE Audio anlegen -> darf bei Ordner+Audio NICHT erscheinen!
      const nonAudioDir = path.join(tmpRoot, 'Docs_Ohne_Audio');
      fs.mkdirSync(nonAudioDir, { recursive: true });
      fs.writeFileSync(path.join(nonAudioDir, 'notiz.txt'), 'kein audio');

      // Erst Ordner + Audio testen
      await page.click('#category-filter-group .cat-pill[data-cat="all"]');
      await page.waitForTimeout(100);
      await page.click('#category-filter-group .cat-pill[data-cat="folder"]');
      await page.waitForTimeout(150);
      await page.click('#category-filter-group .cat-pill[data-cat="audio"]');
      await page.waitForFunction(
        () => (document.getElementById('category-filter-hint')?.textContent || '').includes('Audio enthalten'),
        { timeout: 6000 }
      );
      await page.waitForFunction(
        () => document.querySelectorAll('#results-tbody tr').length === 2,
        { timeout: 8000 }
      );
      const tbodyTxt = await page.locator('#results-tbody').textContent();
      assert(tbodyTxt.includes('Album_Alpha') && tbodyTxt.includes('Album_Beta'), `Erwartete Album_Alpha & Album_Beta, bekam: ${tbodyTxt}`);
      assert(!tbodyTxt.includes('Docs_Ohne_Audio'), `Ordner ohne Audio darf nicht erscheinen: ${tbodyTxt}`);
      assert(!tbodyTxt.includes('01. Song A.mp3'), `Einzelne MP3-Dateien dürfen bei Ordner+Audio nicht gemischt erscheinen!`);

      // Danach Bilder + Video dazuschalten -> Mehrfachauswahl aktiv prüfen
      for (const cat of ['image', 'video']) {
        await page.click(`#category-filter-group .cat-pill[data-cat="${cat}"]`);
        await page.waitForTimeout(120);
      }
      const activeCats = await page.evaluate(() =>
        Array.from(document.querySelectorAll('#category-filter-group .cat-pill.active')).map(b => b.dataset.cat)
      );
      for (const expected of ['folder', 'image', 'video', 'audio']) {
        assert(activeCats.includes(expected), `Kategorie "${expected}" sollte aktiv sein, aktiv: ${activeCats.join(',')}`);
      }
      assert(!activeCats.includes('all'), '"Alle" darf bei aktiver Mehrfachauswahl nicht aktiv sein.');
    });

    // ------------------------------------------------------------------
    // TEST 5: Kachelansicht (Grid) im Hell-Modus — Schriftkontrast
    // ------------------------------------------------------------------
    await runTest('5. Kachelansicht im Hell-Modus hat gut lesbare dunkle Schrift', async () => {
      await page.click('#btn-view-grid');
      try {
        await page.waitForSelector('#view-grid-wrapper:not(.hidden) .glass-card h4', { timeout: 8000 });
        const titleColor = await page.evaluate(() => {
          const h4 = document.querySelector('#view-grid-wrapper .glass-card h4');
          return h4 ? getComputedStyle(h4).color : '';
        });
        assert(titleColor === 'rgb(15, 23, 42)', `Erwartete dunkle Schrift rgb(15, 23, 42) im Hell-Modus, bekam: ${titleColor}`);
      } finally {
        await page.click('#btn-view-table');
        await page.waitForSelector('#view-table-wrapper:not(.hidden)', { timeout: 5000 });
      }
    });

    // ------------------------------------------------------------------
    // TEST 6: 1_Music Astronauten-GIF, Prince Album-JPG, Multi-Cover (1/13) & Player-Geometrie
    // ------------------------------------------------------------------
    const oneDriveMusic = 'C:\\Users\\01\\OneDrive\\1_Music';
    if (fs.existsSync(oneDriveMusic)) {
      await runTest('6. 1_Music Astronauten-GIF, Prince Album-JPG, Multi-Cover & unbeschnittener Player', async () => {
        // Filter zurück auf Audio und gesamten Ordner 1_Music laden
        await page.click('#category-filter-group .cat-pill[data-cat="all"]');
        await page.waitForTimeout(100);
        await page.click('#category-filter-group .cat-pill[data-cat="audio"]');
        await page.fill('#search-query', '');
        await page.evaluate(p => {
          document.getElementById('target-directory').value = p;
          setSearchScope('folder', true);
        }, oneDriveMusic);
        await page.click('#btn-search');
        await page.waitForSelector('#results-tbody tr', { timeout: 10000 });

        // 1_Music Banner -> Astronauten-GIF (da 1_Music kein eigenes JPG hat)
        await page.waitForFunction(
          () => (document.getElementById('dsm-album-banner-img')?.getAttribute('src') || '').includes('music-folder.gif'),
          { timeout: 6000 }
        );

        // Prince Zeile -> echtes Album-JPG geladen (naturalWidth > 0)
        const princeRow = page.locator('#results-tbody tr', { hasText: 'Prince - Up All Nite' }).first();
        assert(await princeRow.count() > 0, 'Prince-Albumzeile nicht gefunden.');
        await princeRow.scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
        const princeImgOk = await princeRow.locator('img.dsm-folder-thumb').evaluate(img =>
          img.complete && img.naturalWidth > 0 && img.src.includes('/api/folder-cover')
        );
        assert(princeImgOk, 'Prince Ordner-Cover-JPG wurde nicht geladen!');

        // Play auf Prince klicken -> Player öffnet mit unbeschnittenem Cover & Multi-Cover-Wechsel!
        await princeRow.locator('button[title*="abspielen"]').click();
        await page.waitForSelector('#dsm-mp-cover-img', { timeout: 10000 });
        await page.waitForTimeout(500);

        // Prüfe Multi-Cover-Pager (Prince hat 13 eindeutige Cover!)
        const pagerText = (await page.locator('#dsm-mp-cover-pos').textContent() || '').trim();
        assert(/^1 \/ \d+$/.test(pagerText), `Multi-Cover-Pager erwartet (z. B. 1 / 13), bekam: "${pagerText}"`);
        await page.click('.dsm-cover-pager button[title="Nächstes Cover"]');
        await page.waitForTimeout(250);
        const pagerAfter = (await page.locator('#dsm-mp-cover-pos').textContent() || '').trim();
        assert(/^2 \/ \d+$/.test(pagerAfter), `Nach Klick auf Nächstes Cover erwartet 2 / N, bekam: "${pagerAfter}"`);

        // Geometrie-Prüfung: Weder Cover oben noch Extras unten abgeschnitten!
        const geom = await page.evaluate(() => {
          const stage = document.getElementById('preview-pane-stage').getBoundingClientRect();
          const img = document.getElementById('dsm-mp-cover-img').getBoundingClientRect();
          const extras = document.querySelector('.dsm-mp-extras').getBoundingClientRect();
          return {
            stageTop: Math.round(stage.top),
            stageBottom: Math.round(stage.bottom),
            imgTop: Math.round(img.top),
            imgHeight: Math.round(img.height),
            extrasBottom: Math.round(extras.bottom),
          };
        });
        assert(geom.imgTop >= geom.stageTop - 2, `Cover oben abgeschnitten! imgTop=${geom.imgTop} < stageTop=${geom.stageTop}`);
        assert(geom.imgHeight >= 100, `Cover zu klein gerendert: ${geom.imgHeight}px`);
        assert(geom.extrasBottom <= geom.stageBottom + 2, `Player-Extras unten abgeschnitten! extrasBottom=${geom.extrasBottom} > stageBottom=${geom.stageBottom}`);
        console.log(`         Prince Multi-Cover: ${pagerText} -> ${pagerAfter} | Cover=${geom.imgHeight}px (unbeschnitten)`);

        // Sticky-Header-Check auch im gescrollten Zustand: Dateivorschau-Kopf bleibt unter #results-toolbar sichtbar!
        const stickyCheck = await page.evaluate(() => {
          const tb = document.getElementById('results-toolbar').getBoundingClientRect();
          const ph = document.getElementById('preview-pane-header').getBoundingClientRect();
          return { tbBottom: Math.round(tb.bottom), phTop: Math.round(ph.top) };
        });
        assert(stickyCheck.phTop >= stickyCheck.tbBottom - 2, `Preview-Header rutscht unter Toolbar! phTop=${stickyCheck.phTop} < tbBottom=${stickyCheck.tbBottom}`);

        if (SCREENSHOT_PATH) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForTimeout(200);
          await page.screenshot({ path: SCREENSHOT_PATH, fullPage: false });
          console.log(`         Screenshot gespeichert: ${SCREENSHOT_PATH}`);
        }
      });
    }

    // ------------------------------------------------------------------
    // TEST 7: iPhone-Ansicht (390x844 via WLAN-IP) + Remote-PDF-Öffnung
    // ------------------------------------------------------------------
    await runTest('7. iPhone-Ansicht (390x844): kein Überlauf/Überlappen & PDF direkt auf Gerät', async () => {
      const sysInfo = await fetch(`${BASE_URL}/api/system-info`).then(r => r.json());
      const lanIp = sysInfo.local_ip && sysInfo.local_ip !== '127.0.0.1' ? sysInfo.local_ip : '127.0.0.1';
      const lanUrl = `http://${lanIp}:${PORT}`;

      // 2-seitige Test-PDF erzeugen (um auch PDF-Seiten-Pager "Seite 1 / 2" vs "Datei 1/X" zu prüfen!)
      const pdfFile = path.join(tmpRoot, 'Test_Rechnung_iPhone.pdf');
      fs.writeFileSync(pdfFile, '%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] >>endobj\n4 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] >>endobj\nxref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000121 00000 n \n0000000195 00000 n \ntrailer<< /Size 5 /Root 1 0 R >>\nstartxref\n269\n%%EOF\n');

      // Echte 2-Blatt Excel-Testdatei (.xlsx) via gebündeltem SheetJS erzeugen
      const XLSX = require(path.join(WORKSPACE, 'static', 'vendor', 'xlsx.full.min.js'));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['Artikel-Nr', 'Bezeichnung', 'Menge'],
        ['7541.00001', 'Grossstapelauslage', 2],
        ['7531.00030', 'Antriebswelle', 4],
      ]), 'Stueckliste');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['Pruefpunkt', 'Status'],
        ['Riemenspanner', 'OK'],
      ]), 'Checkliste');
      const xlsxFile = path.join(tmpRoot, '7541_Grossstapelauslage.xlsx');
      fs.writeFileSync(xlsxFile, Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));

      // 1) Backend /api/view-file prüft inline PDF-Auslieferung
      const viewRes = await fetch(`${lanUrl}/api/view-file?path=${encodeURIComponent(pdfFile)}`);
      assert(viewRes.status === 200, `/api/view-file HTTP ${viewRes.status} erwartet 200`);
      const ct = (viewRes.headers.get('content-type') || '').toLowerCase();
      assert(ct.includes('application/pdf'), `Content-Type erwartet application/pdf, bekam: ${ct}`);
      const cd = (viewRes.headers.get('content-disposition') || '').toLowerCase();
      assert(!cd.includes('attachment'), `PDF darf nicht als attachment erzwungen werden, bekam: ${cd}`);

      // 1b) Backend /api/download prüft echten iOS-Download-Zwang (application/octet-stream + attachment + nosniff -> öffnet PDF NICHT im selben Fenster!)
      const dlRes = await fetch(`${lanUrl}/api/download?path=${encodeURIComponent(pdfFile)}`);
      assert(dlRes.status === 200, `/api/download HTTP ${dlRes.status} erwartet 200`);
      const dlCt = (dlRes.headers.get('content-type') || '').toLowerCase();
      const dlCd = (dlRes.headers.get('content-disposition') || '').toLowerCase();
      const dlNoSniff = (dlRes.headers.get('x-content-type-options') || '').toLowerCase();
      assert(dlCt.includes('application/octet-stream') && dlCd.includes('attachment') && dlNoSniff === 'nosniff', `Download-Header unsicher für iOS Safari: ct=${dlCt}, cd=${dlCd}, nosniff=${dlNoSniff}`);

      // 2) Backend /api/open-file über LAN-IP darf NICHT am PC starten, sondern liefert remote_open=true!
      if (lanIp !== '127.0.0.1') {
        const openRes = await fetch(`${lanUrl}/api/open-file`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: pdfFile }),
        });
        const openJson = await openRes.json();
        assert(openJson.success && openJson.remote_open === true, `Remote /api/open-file erwartet remote_open=true, bekam: ${JSON.stringify(openJson)}`);
      }

      // 3) iPhone 14 Viewport (390x844, leerer localStorage wie nach QR-Code-Scan!)
      const mCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const mPage = await mCtx.newPage();
      const mErrors = [];
      mPage.on('pageerror', e => mErrors.push(e.message));

      await mPage.goto(lanUrl, { waitUntil: 'networkidle' });
      await mPage.waitForSelector('#location-shortcuts button', { timeout: 10000 });
      await mPage.waitForTimeout(300);

      const layoutMetrics = await mPage.evaluate(() => {
        const doc = document.documentElement;
        const locBox = document.getElementById('location-shortcuts')?.getBoundingClientRect();
        const actBox = document.getElementById('location-shortcuts-actions')?.getBoundingClientRect();
        const header = document.querySelector('header')?.getBoundingClientRect();
        const mainCard = document.querySelector('#view-search .glass-card')?.getBoundingClientRect();
        return {
          innerWidth: window.innerWidth,
          scrollWidth: doc.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          isRemote: doc.classList.contains('is-remote-client'),
          isLight: doc.classList.contains('light'),
          headerRight: header ? Math.round(header.right) : 0,
          cardLeft: mainCard ? Math.round(mainCard.left) : 0,
          cardRight: mainCard ? Math.round(mainCard.right) : 0,
          locBottom: locBox ? Math.round(locBox.bottom) : 0,
          actTop: actBox ? Math.round(actBox.top) : 0,
        };
      });
      assert(layoutMetrics.scrollWidth <= 394, `iPhone Horizontal-Überlauf! scrollWidth=${layoutMetrics.scrollWidth} > 390`);
      assert(layoutMetrics.cardLeft >= 0 && layoutMetrics.cardRight <= 392, `Karten abgeschnitten! left=${layoutMetrics.cardLeft}, right=${layoutMetrics.cardRight}`);
      assert(layoutMetrics.actTop >= layoutMetrics.locBottom - 2, `Netzwerk-Pfad überlappt Festplatte (C:)! actTop=${layoutMetrics.actTop} < locBottom=${layoutMetrics.locBottom}`);
      if (lanIp !== '127.0.0.1') {
        assert(layoutMetrics.isRemote === true, 'html.is-remote-client fehlt bei Zugriff über WLAN-IP!');
        const remVer = await mPage.evaluate(() => {
          const b = document.getElementById('btn-remote-hard-reload');
          return {
            visible: b ? getComputedStyle(b).display !== 'none' : false,
            text: (b?.textContent || '').trim(),
            favCount: (state.savedPaths || []).length + (state.savedSearches || []).length,
            histCount: (state.searchHistory || []).length,
          };
        });
        assert(remVer.visible && /^v\d+\.\d+\.\d+/.test(remVer.text), `iPhone Versions-/Hard-Reload-Button fehlt: ${JSON.stringify(remVer)}`);
        // Getrennte Favoriten & History: Frisches iPhone startet OHNE Desktop-Favoriten/History!
        assert(remVer.favCount === 0 && remVer.histCount === 0, `iPhone darf Desktop-Favoriten/History nicht übernehmen: ${JSON.stringify(remVer)}`);
      }

      const iphoneShot1 = process.env.DSM_PW_IPHONE_SHOT || '';
      if (iphoneShot1) {
        await mPage.screenshot({ path: iphoneShot1, fullPage: false });
      }

      // 4) Suche im tmpRoot nach der Test-PDF -> Tabelle darf nicht überlaufen + Klick öffnet Mobile-Preview-Sheet
      await mPage.evaluate((dir) => setLocation(dir, false), tmpRoot);
      await mPage.waitForSelector('#results-tbody tr.result-row', { timeout: 10000 });
      await mPage.waitForTimeout(350);

      const tableOverflow = await mPage.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        rowCount: document.querySelectorAll('#results-tbody tr.result-row').length,
      }));
      assert(tableOverflow.rowCount >= 1, 'Test-PDF nicht in Ergebnistabelle auf iPhone gefunden');
      assert(tableOverflow.scrollWidth <= 394, `iPhone-Ergebnistabelle verursacht Überlauf: scrollWidth=${tableOverflow.scrollWidth}`);

      // 4b) Spaltenbreite per Finger-Drag auf iPhone breiter ziehen (Name-Spalte)
      const colDrag = await mPage.evaluate(() => {
        const th = document.querySelector('#results-thead th[data-col-key="name"]');
        const handle = th ? th.querySelector('.col-resize-handle') : null;
        if (!th || !handle) return { ok: false };
        const beforeW = Math.round(th.getBoundingClientRect().width);
        const r = handle.getBoundingClientRect();
        const startX = Math.round(r.left + r.width / 2);
        const startY = Math.round(r.top + r.height / 2);
        // Touch-Drag (+110px nach rechts) direkt über startColumnResize simulieren
        const mkTouchEvt = (type, x) => {
          const ev = new Event(type, { bubbles: true, cancelable: true });
          ev.touches = [{ clientX: x, clientY: startY }];
          return ev;
        };
        handle.dispatchEvent(mkTouchEvt('touchstart', startX));
        document.dispatchEvent(mkTouchEvt('touchmove', startX + 110));
        document.dispatchEvent(new Event('touchend', { bubbles: true }));
        const afterW = Math.round(th.getBoundingClientRect().width);
        return { ok: true, beforeW, afterW };
      });
      assert(colDrag.ok && colDrag.afterW >= colDrag.beforeW + 80, `Finger-Spaltenbreite ziehen (Name) fehlgeschlagen: ${JSON.stringify(colDrag)}`);

      // 4c) "Spalten"-Popover im Hochkant (390px) muss 100% im sichtbaren Bereich liegen (nicht links abgeschnitten!)
      await mPage.click('#btn-reset-columns');
      await mPage.waitForTimeout(180);
      const popBox = await mPage.evaluate(() => {
        const p = document.getElementById('column-picker-popover');
        if (!p || p.classList.contains('hidden')) return { open: false };
        const r = p.getBoundingClientRect();
        return { open: true, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
      });
      assert(popBox.open && popBox.left >= 4 && popBox.right <= 388, `Spalten-Popover auf iPhone Hochkant abgeschnitten: ${JSON.stringify(popBox)}`);
      await mPage.click('#btn-reset-columns');
      await mPage.waitForTimeout(120);

      // PDF-Zeile (nicht virtueller Ordner!) antippen -> Vollbild-Vorschau-Sheet mit "Im Vollbild öffnen" & "Herunterladen"
      const pdfRow = mPage.locator('#results-tbody tr.result-row:not(.dsm-folder-row)', { hasText: 'Test_Rechnung_iPhone.pdf' }).first();
      await pdfRow.waitFor({ timeout: 10000 });
      await pdfRow.click();
      await mPage.waitForTimeout(500);
      const previewInfo = await mPage.evaluate(() => {
        const pane = document.getElementById('preview-pane');
        const r = pane ? pane.getBoundingClientRect() : null;
        return {
          visible: pane ? !pane.classList.contains('hidden') : false,
          width: r ? Math.round(r.width) : 0,
          openLabel: (document.getElementById('btn-preview-open-app')?.textContent || '').trim(),
          expLabel: (document.getElementById('btn-preview-open-exp')?.textContent || '').trim(),
        };
      });
      assert(previewInfo.visible && previewInfo.width >= 380 && previewInfo.width <= 394, `Mobile Vorschau-Sheet nicht vollflächig: ${JSON.stringify(previewInfo)}`);
      if (lanIp !== '127.0.0.1') {
        assert(previewInfo.openLabel.includes('Vollbild') || previewInfo.openLabel.includes('Gerät'), `Remote Vorschau-Button erwartet "Im Vollbild öffnen", bekam: ${previewInfo.openLabel}`);
        assert(previewInfo.expLabel.includes('Herunterladen'), `Remote Download-Button erwartet "Herunterladen", bekam: ${previewInfo.expLabel}`);
      }

      const iphoneShot2 = process.env.DSM_PW_IPHONE_PDF_SHOT || '';
      if (iphoneShot2) {
        await mPage.screenshot({ path: iphoneShot2, fullPage: false });
      }

      // Vollbild in der mobilen PDF-Vorschau aktivieren UND über "Verkleinern"-Button wieder verlassen!
      await mPage.click('#btn-preview-fullscreen');
      await mPage.waitForTimeout(250);
      const fsOn = await mPage.evaluate(() => {
        const fab = document.getElementById('dsm-fs-exit-fab');
        const fit = document.getElementById('dsm-fs-fit-fab');
        const rot = document.getElementById('dsm-fs-rotate-fab');
        return {
          isFs: document.getElementById('preview-pane')?.classList.contains('dsm-fullscreen') || false,
          fabVisible: Boolean(fab),
          fitVisible: Boolean(fit),
          rotVisible: Boolean(rot),
          fabText: (fab?.textContent || '').trim(),
          fabH: fab ? Math.round(fab.getBoundingClientRect().height) : 0,
        };
      });
      assert(fsOn.isFs && fsOn.fabVisible && fsOn.fitVisible && fsOn.rotVisible && fsOn.fabText.includes('Zurück') && fsOn.fabH <= 36, `Kompaktes Vollbild-HUD (Drehen/Anpassen/Zurück) fehlt: ${JSON.stringify(fsOn)}`);

      // 2-Finger-Pinch-Zoom + 1-Finger-Verschieben auf der PDF testen!
      const pinchRes = await mPage.evaluate(() => {
        const canvas = document.getElementById('preview-pdf-canvas');
        const frame = canvas ? (canvas.closest('.preview-media-frame') || canvas.parentElement) : null;
        if (!canvas || !frame) return { ok: false };
        const r = frame.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const mkPinch = (type, halfSpan) => {
          const ev = new Event(type, { bubbles: true, cancelable: true });
          ev.touches = [
            { clientX: cx - halfSpan, clientY: cy },
            { clientX: cx + halfSpan, clientY: cy },
          ];
          return ev;
        };
        frame.dispatchEvent(mkPinch('touchstart', 40));
        frame.dispatchEvent(mkPinch('touchmove', 100)); // 2.5x spread!
        const endEv = new Event('touchend', { bubbles: true });
        endEv.touches = [];
        frame.dispatchEvent(endEv);
        const zoomPct = Number(canvas.dataset.zoomScale || 100);
        // 1-Finger-Verschieben im gezoomten Zustand
        const mkPan = (type, x, y) => {
          const ev = new Event(type, { bubbles: true, cancelable: true });
          ev.touches = [{ clientX: x, clientY: y }];
          return ev;
        };
        frame.dispatchEvent(mkPan('touchstart', cx, cy));
        frame.dispatchEvent(mkPan('touchmove', cx + 45, cy - 30));
        frame.dispatchEvent(endEv);
        const st = _dsmPdfZoomCtrl ? _dsmPdfZoomCtrl.getState() : { scale: 1, tx: 0, ty: 0 };
        return { ok: true, zoomPct, tx: Math.round(st.tx), ty: Math.round(st.ty) };
      });
      assert(pinchRes.ok && pinchRes.zoomPct >= 200 && (Math.abs(pinchRes.tx) >= 15 || Math.abs(pinchRes.ty) >= 10), `2-Finger-Pinch-Zoom/Pan auf PDF fehlgeschlagen: ${JSON.stringify(pinchRes)}`);

      // Auto-Hide nach ~1,9s prüfen + 1 Tipp zeigt Buttons wieder an!
      await mPage.waitForTimeout(2000);
      const hudFaded = await mPage.evaluate(() => document.getElementById('dsm-fs-exit-fab-wrap')?.classList.contains('dsm-fs-hud-faded') || false);
      assert(hudFaded === true, 'Vollbild-Buttons sollten sich nach ~1,8s automatisch ausblenden!');
      await mPage.click('#preview-pane-stage', { position: { x: 40, y: 120 } });
      await mPage.waitForTimeout(120);
      const hudShownAgain = await mPage.evaluate(() => !(document.getElementById('dsm-fs-exit-fab-wrap')?.classList.contains('dsm-fs-hud-faded')));
      assert(hudShownAgain === true, 'Einzeltipp auf PDF sollte Vollbild-Buttons wieder einblenden!');

      const iphoneFsShot = process.env.DSM_PW_IPHONE_FS_SHOT || '';
      if (iphoneFsShot) {
        await mPage.screenshot({ path: iphoneFsShot, fullPage: false });
      }

      await mPage.click('#dsm-fs-exit-fab');
      await mPage.waitForTimeout(250);
      const fsOff = await mPage.evaluate(() => ({
        isFs: document.getElementById('preview-pane')?.classList.contains('dsm-fullscreen') || false,
        fabGone: !document.getElementById('dsm-fs-exit-fab'),
        headerVisible: (() => {
          const h = document.getElementById('preview-pane-header');
          return h ? getComputedStyle(h).display !== 'none' : false;
        })(),
      }));
      assert(!fsOff.isFs && fsOff.fabGone && fsOff.headerVisible, `Vollbild konnte nicht sauber verkleinert werden: ${JSON.stringify(fsOff)}`);

      // 5) 90°-Drehen + PDF-Seiten-Pager ("Seite 1 / 2" -> "Seite 2 / 2") + klarer Zähler ("Datei 1/X") testen
      await mPage.waitForSelector('#btn-preview-rotate:not(.hidden)', { timeout: 5000 });
      await mPage.click('#btn-preview-rotate');
      await mPage.waitForTimeout(200);
      const rot90 = await mPage.evaluate(() => ({
        rot: document.getElementById('preview-pdf-canvas')?.dataset?.rotation || '',
        badge: (document.getElementById('preview-pane-badge')?.textContent || '').trim(),
        pos: (document.getElementById('preview-pane-pos')?.textContent || '').trim(),
        pager: (document.getElementById('dsm-pdf-pager')?.textContent || '').trim(),
      }));
      assert(rot90.rot === '90' && rot90.badge.includes('90°'), `PDF-Drehen um 90° fehlgeschlagen: ${JSON.stringify(rot90)}`);
      assert(rot90.pos.startsWith('Datei '), `Vorschau-Dateizähler erwartet "Datei X/Y", bekam: "${rot90.pos}"`);
      assert(rot90.pager.includes('Seite 1 / 2'), `PDF-Seiten-Pager erwartet "Seite 1 / 2", bekam: "${rot90.pager}"`);
      await mPage.click('#dsm-pdf-pager button[title="Nächste PDF-Seite"]');
      await mPage.waitForTimeout(200);
      const page2 = await mPage.evaluate(() => (document.getElementById('dsm-pdf-pager')?.textContent || '').trim());
      assert(page2.includes('Seite 2 / 2'), `PDF-Blättern auf Seite 2 fehlgeschlagen: "${page2}"`);

      // 6) iPhone QUERFORMAT (844x390) testen! Kein Sticky-Header/Toolbar-Überdecken, 2-Spalten-Vorschau, Alle-Ebenen links!
      await mPage.setViewportSize({ width: 844, height: 390 });
      await mPage.waitForTimeout(350);
      const landPreview = await mPage.evaluate(() => {
        const pane = document.getElementById('preview-pane')?.getBoundingClientRect();
        const hdr = document.getElementById('preview-pane-header')?.getBoundingClientRect();
        const st = document.getElementById('preview-pane-stage')?.getBoundingClientRect();
        const meta = document.getElementById('preview-pane-meta')?.getBoundingClientRect();
        const openBtn = document.getElementById('btn-preview-open-app')?.getBoundingClientRect();
        const dlBtn = document.getElementById('btn-preview-open-exp')?.getBoundingClientRect();
        return {
          paneH: pane ? Math.round(pane.height) : 0,
          hdrTop: hdr ? Math.round(hdr.top) : -1,
          stW: st ? Math.round(st.width) : 0,
          stH: st ? Math.round(st.height) : 0,
          metaLeft: meta ? Math.round(meta.left) : 0,
          metaRight: meta ? Math.round(meta.right) : 0,
          openRight: openBtn ? Math.round(openBtn.right) : 0,
          dlRight: dlBtn ? Math.round(dlBtn.right) : 0,
        };
      });
      assert(landPreview.hdrTop >= 0 && landPreview.hdrTop <= 6, `Querformat Preview-Header abgeschnitten/überdeckt: hdrTop=${landPreview.hdrTop}`);
      assert(landPreview.stW >= 420 && landPreview.stH >= 280, `Querformat PDF-Stage zu klein: ${landPreview.stW}x${landPreview.stH}`);
      assert(landPreview.metaLeft >= landPreview.stW - 4 && landPreview.dlRight <= 844, `Querformat 2-Spalten-Layout / Herunterladen abgeschnitten: ${JSON.stringify(landPreview)}`);

      const iphoneLandShot = process.env.DSM_PW_IPHONE_LAND_SHOT || '';
      if (iphoneLandShot) {
        await mPage.screenshot({ path: iphoneLandShot, fullPage: false });
      }

      // Vorschau im Querformat schließen & prüfen: Header/Toolbar NICHT sticky + "Alle Ebenen" links!
      await mPage.click('#preview-pane-header button[title="Vorschau schließen"]');
      await mPage.waitForTimeout(250);
      const landList = await mPage.evaluate(() => {
        const tbPos = getComputedStyle(document.getElementById('results-toolbar')).position;
        const hdrPos = getComputedStyle(document.querySelector('header')).position;
        const allBtn = document.querySelector('.dsm-subchip-all');
        const subRow = document.getElementById('explorer-subfolders-row');
        const allLeft = allBtn ? Math.round(allBtn.getBoundingClientRect().left) : -1;
        const rowLeft = subRow ? Math.round(subRow.getBoundingClientRect().left) : -1;
        const thCount = document.querySelectorAll('#results-thead th').length;
        const tdCount = document.querySelector('#results-tbody tr')?.querySelectorAll('td').length || 0;
        return {
          scrollWidth: document.documentElement.scrollWidth,
          tbPos,
          hdrPos,
          allLeft,
          rowLeft,
          thCount,
          tdCount,
        };
      });
      assert(landList.scrollWidth <= 848, `Querformat Listen-Überlauf: scrollWidth=${landList.scrollWidth}`);
      assert(landList.tbPos === 'static', `Querformat #results-toolbar darf NICHT sticky sein (bekam: ${landList.tbPos})`);
      assert(landList.hdrPos !== 'sticky', `Querformat header darf NICHT sticky sein (bekam: ${landList.hdrPos})`);
      assert(landList.thCount === landList.tdCount && landList.thCount >= 4, `Tabellenkopf/Zeilen-Spalten nach Drehung asynchron! th=${landList.thCount}, td=${landList.tdCount}`);
      if (landList.allLeft >= 0) {
        assert(Math.abs(landList.allLeft - landList.rowLeft) <= 20, `"Alle Ebenen" nicht links ausgerichtet: allLeft=${landList.allLeft}, rowLeft=${landList.rowLeft}`);
      }

      const iphoneLandListShot = process.env.DSM_PW_IPHONE_LAND_LIST_SHOT || '';
      if (iphoneLandListShot) {
        await mPage.screenshot({ path: iphoneLandListShot, fullPage: false });
      }

      // 7) Direkte In-App-Excel-Vorschau (.xlsx) im iPhone-Hochkant testen!
      await mPage.setViewportSize({ width: 390, height: 844 });
      await mPage.waitForTimeout(250);
      const xlRow = mPage.locator('#results-tbody tr.result-row:not(.dsm-folder-row)', { hasText: '7541_Grossstapelauslage.xlsx' }).first();
      await xlRow.waitFor({ timeout: 10000 });
      await xlRow.click();
      await mPage.waitForSelector('#dsm-excel-viewer .dsm-excel-table', { timeout: 10000 });
      await mPage.waitForTimeout(200);
      const xlCheck = await mPage.evaluate(() => ({
        tabs: Array.from(document.querySelectorAll('#dsm-excel-tabs .dsm-excel-tab')).map(b => b.textContent.trim()),
        bodyText: (document.getElementById('dsm-excel-table-wrap')?.textContent || ''),
      }));
      assert(xlCheck.tabs.length === 2 && xlCheck.bodyText.includes('Grossstapelauslage') && xlCheck.bodyText.includes('7541.00001'), `In-App Excel-Vorschau fehlgeschlagen: ${JSON.stringify(xlCheck)}`);
      // Zweites Tabellenblatt anklicken
      await mPage.click('#dsm-excel-tabs .dsm-excel-tab:nth-child(2)');
      await mPage.waitForTimeout(150);
      const xlSheet2 = await mPage.evaluate(() => (document.getElementById('dsm-excel-table-wrap')?.textContent || ''));
      assert(xlSheet2.includes('Riemenspanner'), `Excel-Tabellenblatt-Wechsel fehlgeschlagen: ${xlSheet2}`);
      const iphoneXlShot = process.env.DSM_PW_IPHONE_XL_SHOT || '';
      if (iphoneXlShot) {
        await mPage.click('#dsm-excel-tabs .dsm-excel-tab:nth-child(1)');
        await mPage.waitForTimeout(150);
        await mPage.screenshot({ path: iphoneXlShot, fullPage: false });
      }

      // 8) Echter Browser-Download beim Klick auf "Herunterladen" im normalen Safari-Modus (darf App-Seite NICHT verlassen!)
      if (lanIp !== '127.0.0.1') {
        const urlBeforeDl = mPage.url();
        const [dl] = await Promise.all([
          mPage.waitForEvent('download', { timeout: 10000 }),
          mPage.click('#btn-preview-open-exp'),
        ]);
        const suggestedName = dl.suggestedFilename();
        assert(suggestedName === '7541_Grossstapelauslage.xlsx', `Download-Dateiname erwartet 7541_Grossstapelauslage.xlsx, bekam: ${suggestedName}`);
        assert(mPage.url() === urlBeforeDl, `Download hat die App-Seite verlassen! vorher=${urlBeforeDl}, nachher=${mPage.url()}`);

        // 9) Header-Prüfung (iOS Safari/Chrome Fix!): Echter Office-MIME-Type + KEIN "no-store" / "Pragma: no-cache"
        const dlHead = await fetch(`${lanUrl}/api/download?path=${encodeURIComponent(xlsxFile)}`);
        assert(dlHead.status === 200, `/api/download HTTP ${dlHead.status}`);
        const dlCt = (dlHead.headers.get('content-type') || '').toLowerCase();
        const dlCc = (dlHead.headers.get('cache-control') || '').toLowerCase();
        assert(dlCt.includes('spreadsheetml.sheet'), `/api/download XLSX muss echten Excel-MIME senden, bekam: ${dlCt}`);
        assert(!dlCc.includes('no-store') && !dlHead.headers.get('pragma'), `/api/download darf kein no-store/pragma senden! cc=${dlCc}`);

        // 10) Apple CA-Zertifikat (/api/ios-cert) + Mobile-HTTPS-Setup (/api/mobile-setup) prüfen
        const certRes = await fetch(`${lanUrl}/api/ios-cert`);
        assert(certRes.status === 200, `/api/ios-cert HTTP ${certRes.status}`);
        const certCt = (certRes.headers.get('content-type') || '').toLowerCase();
        const certBuf = Buffer.from(await certRes.arrayBuffer());
        assert(certCt.includes('x-x509-ca-cert') && certBuf.length > 500 && certBuf[0] === 0x30, `Ungültiges iOS CA-DER-Zertifikat: ct=${certCt}, len=${certBuf.length}`);
        const setupRes = await fetch(`${lanUrl}/api/mobile-setup`);
        const setupHtml = await setupRes.text();
        assert(setupRes.status === 200 && setupHtml.includes('/api/ios-cert') && setupHtml.includes(`https://${lanIp}:${HTTPS_PORT}`), 'Mobile-HTTPS-Setup-Seite fehlerhaft');

        // 11) Echter lokaler HTTPS-Test (https://<lanIp>:5499) mit synchronem navigator.share({ files }) (wie in Apple Mail -> In Excel öffnen!)
        const httpsUrl = `https://${lanIp}:${HTTPS_PORT}`;
        const secCtx = await browser.newContext({
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          ignoreHTTPSErrors: true,
          userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        });
        await secCtx.addInitScript(() => {
          window.__dsmSharedCalls = [];
          navigator.canShare = (data) => Boolean(data && Array.isArray(data.files) && data.files.length > 0);
          navigator.share = (data) => {
            const f = data && data.files && data.files[0];
            window.__dsmSharedCalls.push({
              title: data?.title || '',
              fileName: f?.name || '',
              fileType: f?.type || '',
              fileSize: f?.size || 0,
            });
            return Promise.resolve();
          };
        });
        const secPage = await secCtx.newPage();
        const secErrors = [];
        secPage.on('pageerror', e => secErrors.push(e.message));
        await secPage.goto(httpsUrl, { waitUntil: 'networkidle' });
        await secPage.waitForSelector('#location-shortcuts button', { timeout: 10000 });
        await secPage.evaluate((dir) => setLocation(dir, false), tmpRoot);
        const secXlRow = secPage.locator('#results-tbody tr.result-row:not(.dsm-folder-row)', { hasText: '7541_Grossstapelauslage.xlsx' }).first();
        await secXlRow.waitFor({ timeout: 10000 });
        await secXlRow.click();
        await secPage.waitForSelector('#dsm-excel-viewer .dsm-excel-table', { timeout: 10000 });
        const secBtnText = ((await secPage.locator('#btn-preview-open-exp').textContent()) || '').trim();
        assert(secBtnText.includes('Teilen'), `Auf HTTPS erwartet Teilen-Button, bekam: "${secBtnText}"`);
        // 12) Direkter Microsoft-Office-Button ("In Excel") mit ms-excel:ofv|u|https://.../api/office/<token>/<name> + HEAD/OPTIONS/GET prüfen!
        await secPage.waitForFunction(() => {
          const a = document.getElementById('btn-preview-office-app');
          return a && !a.classList.contains('hidden') && (a.getAttribute('href') || '').startsWith('ms-excel:ofv|u|https://');
        }, { timeout: 6000 });
        const officeHref = await secPage.locator('#btn-preview-office-app').getAttribute('href');
        const officeLabel = ((await secPage.locator('#btn-preview-office-app').textContent()) || '').trim();
        assert(officeLabel.includes('In Excel') && !officeHref.includes('?'), `Ungültiger Excel-App-Link: label=${officeLabel}, href=${officeHref}`);
        // Server-Prüfung auf /api/office/<token>/<name> + Elternordner für WebDAV (OPTIONS DAV:1,2, PROPFIND 207 XML, HEAD, GET)
        const officeRel = officeHref.replace(/^ms-excel:ofv\|u\|https?:\/\/[^/]+/, '');
        const officeDirRel = officeRel.replace(/\/[^/]+$/, '/');
        const optRes = await fetch(`${lanUrl}${officeRel}`, { method: 'OPTIONS' });
        assert(optRes.status === 200 && (optRes.headers.get('dav') || '').includes('1'), `/api/office OPTIONS DAV erwartet 200+DAV, bekam ${optRes.status}`);
        const dirOptRes = await fetch(`${lanUrl}${officeDirRel}`, { method: 'OPTIONS' });
        assert(dirOptRes.status === 200 && (dirOptRes.headers.get('dav') || '').includes('1'), `/api/office dir OPTIONS fehlerhaft: ${dirOptRes.status}`);
        const pfRes = await fetch(`${lanUrl}${officeRel}`, { method: 'PROPFIND', headers: { Depth: '0' } });
        const pfXml = await pfRes.text();
        assert(pfRes.status === 207 && pfXml.includes('getcontentlength') && pfXml.includes('getetag'), `/api/office PROPFIND erwartet 207 XML, bekam ${pfRes.status}`);
        const dirPfRes = await fetch(`${lanUrl}${officeDirRel}`, { method: 'PROPFIND', headers: { Depth: '1' } });
        const dirPfXml = await dirPfRes.text();
        assert(dirPfRes.status === 207 && dirPfXml.includes('7541_Grossstapelauslage.xlsx'), `/api/office dir PROPFIND erwartet 207 + Datei, bekam ${dirPfRes.status}`);
        const headRes = await fetch(`${lanUrl}${officeRel}`, { method: 'HEAD' });
        assert(headRes.status === 200 && Number(headRes.headers.get('content-length') || 0) > 500 && (headRes.headers.get('content-type') || '').includes('spreadsheetml.sheet'), `/api/office HEAD fehlerhaft: status=${headRes.status}, len=${headRes.headers.get('content-length')}`);
        const getRes = await fetch(`${lanUrl}${officeRel}`, { method: 'GET' });
        assert(getRes.status === 200 && (await getRes.arrayBuffer()).byteLength > 500, `/api/office GET fehlerhaft: ${getRes.status}`);

        // 13) Race-Check: Beim Wechsel auf PDF darf der „In Excel“-Button NICHT stehen bleiben!
        await secPage.evaluate(() => togglePreviewPane(false));
        const secPdfRow = secPage.locator('#results-tbody tr.result-row:not(.dsm-folder-row)', { hasText: 'Test_Rechnung_iPhone.pdf' }).first();
        await secPdfRow.click();
        await secPage.waitForTimeout(250);
        const officeHiddenOnPdf = await secPage.evaluate(() => document.getElementById('btn-preview-office-app')?.classList.contains('hidden'));
        assert(officeHiddenOnPdf, 'In Excel-Button muss bei PDF wieder ausgeblendet sein!');
        await secPage.evaluate(() => togglePreviewPane(false));
        await secXlRow.click();
        await secPage.waitForSelector('#dsm-excel-viewer .dsm-excel-table', { timeout: 10000 });

        // 14) „Nur iPhone“-Button auf iPhone sichtbar -> Klick zeigt ruhige iPhone-Aktionsleiste (ohne sofortiges Apple-Popup!),
        //     Filter „Excel“ passt Button-Text an, geladene Dateien zeigen grünen „Auf PC übertragen“-Button oben + in Zeile + in Vorschau!
        await secPage.evaluate(() => togglePreviewPane(false));
        const iphoneBtnVisible = await secPage.evaluate(() => !document.getElementById('scope-btn-iphone')?.classList.contains('hidden'));
        assert(iphoneBtnVisible, '„Nur iPhone“-Button muss auf iPhone sichtbar sein!');
        await secPage.click('#scope-btn-iphone');
        await secPage.waitForSelector('#dsm-iphone-action-bar:not(.hidden)', { timeout: 5000 });
        // Prüfen: Excel-Filter aktualisiert Button-Text auf "Excel vom iPhone wählen" (OHNE Apple-Popup!)
        await secPage.evaluate(() => setCategoryFilter('excel'));
        await secPage.waitForTimeout(120);
        const xlPickLbl = ((await secPage.locator('#btn-iphone-pick-label').textContent()) || '').trim();
        assert(xlPickLbl.includes('Excel'), `Erwartet Excel-Auswahltext, bekam: "${xlPickLbl}"`);
        await secPage.evaluate(() => setCategoryFilter('all'));
        await secPage.waitForTimeout(100);
        const bcText = ((await secPage.locator('#dsm-breadcrumbs').textContent()) || '').trim();
        assert(bcText.includes('Auf meinem iPhone') && !bcText.includes('Dieser PC'), `iPhone-Breadcrumb darf nicht "Dieser PC" zeigen, bekam: "${bcText}"`);
        const ipInputCheck = await secPage.evaluate(() => {
          const inp = document.getElementById('iphone-local-file-input');
          const lbl = document.getElementById('btn-iphone-pick-files');
          return {
            tag: lbl?.tagName,
            forAttr: lbl?.getAttribute('for'),
            disp: inp ? getComputedStyle(inp).display : 'none',
            accept: inp?.getAttribute('accept') || '',
          };
        });
        assert(ipInputCheck.tag === 'LABEL' && ipInputCheck.forAttr === 'iphone-local-file-input' && ipInputCheck.disp !== 'none' && !ipInputCheck.accept, `iOS-Dateieingabe fehlerhaft: ${JSON.stringify(ipInputCheck)}`);
        await secPage.setInputFiles('#iphone-local-file-input', [xlsxFile, pdfFile]);
        await secPage.waitForTimeout(300);
        const ipRows = await secPage.locator('#results-tbody tr.result-row').count();
        assert(ipRows === 2, `Nur iPhone erwartet 2 geladene Dateien, bekam ${ipRows}`);
        const statCnt = ((await secPage.locator('#stat-count').textContent()) || '').trim();
        assert(statCnt === '2', `Treffer-Zähler erwartet "2", bekam "${statCnt}"`);
        const upAllVis = await secPage.evaluate(() => !document.getElementById('btn-iphone-upload-all')?.classList.contains('hidden'));
        assert(upAllVis, 'Grüner Button „Alle auf PC übertragen“ muss in iPhone-Aktionsleiste sichtbar sein!');
        const ipShot = process.env.DSM_PW_IPHONE_LOCAL_SHOT || '';
        if (ipShot) {
          await secPage.evaluate(() => {
            const bar = document.getElementById('dsm-iphone-action-bar');
            if (bar) bar.scrollIntoView({ behavior: 'instant', block: 'center' });
          });
          await secPage.waitForTimeout(150);
          await secPage.screenshot({ path: ipShot, fullPage: false });
        }
        await secPage.locator('#results-tbody tr.result-row', { hasText: '7541_Grossstapelauslage.xlsx' }).first().click();
        await secPage.waitForSelector('#dsm-excel-viewer .dsm-excel-table', { timeout: 10000 });
        // Grüner „Auf PC übertragen“-Button muss bei iPhone-Dateien sichtbar sein und sauber nach /api/upload-file hochladen!
        const upBtnVis = await secPage.evaluate(() => !document.getElementById('btn-preview-iphone-upload')?.classList.contains('hidden'));
        assert(upBtnVis, 'Button „Auf PC übertragen“ muss bei Nur-iPhone-Dateien sichtbar sein!');
        // Temporäres Zielverzeichnis auf tmpRoot lenken, damit kein Testmüll im echten OneDrive bleibt
        await secPage.evaluate((dir) => {
          state.onedriveInfo = state.onedriveInfo || {};
          state.onedriveInfo.transfer = { path: dir };
        }, tmpRoot);
        const [upResp] = await Promise.all([
          secPage.waitForResponse(r => r.url().includes('/api/upload-file') && r.request().method() === 'POST', { timeout: 8000 }),
          secPage.click('#btn-preview-iphone-upload'),
        ]);
        const upJson = await upResp.json();
        assert(upResp.status() === 200 && upJson.success && upJson.path && fs.existsSync(upJson.path), `iPhone->PC Upload fehlgeschlagen: ${JSON.stringify(upJson)}`);
        // Zurück zu tmpRoot: „Auf PC übertragen“-Button muss bei normalen PC-Dateien wieder ausgeblendet sein!
        await secPage.evaluate((dir) => { togglePreviewPane(false); setLocation(dir, false); }, tmpRoot);
        await secXlRow.waitFor({ timeout: 10000 });
        await secXlRow.click();
        await secPage.waitForSelector('#dsm-excel-viewer .dsm-excel-table', { timeout: 10000 });
        const upBtnHiddenOnPc = await secPage.evaluate(() => document.getElementById('btn-preview-iphone-upload')?.classList.contains('hidden'));
        assert(upBtnHiddenOnPc, 'Button „Auf PC übertragen“ darf bei PC-Dateien nicht sichtbar sein!');

        const secUrlBefore = secPage.url();
        await secPage.click('#btn-preview-open-exp');
        await secPage.waitForTimeout(250);
        const shared = await secPage.evaluate(() => window.__dsmSharedCalls || []);
        assert(
          shared.length === 1 && !shared[0].title && shared[0].fileName === '7541_Grossstapelauslage.xlsx'
            && shared[0].fileType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            && shared[0].fileSize > 500,
          `HTTPS navigator.share({ files }) fehlgeschlagen: ${JSON.stringify(shared)}`
        );
        assert(secPage.url() === secUrlBefore, `HTTPS Share hat App-Seite verlassen: ${secPage.url()}`);
        assert(secErrors.length === 0, `HTTPS-Modus JS-Fehler: ${secErrors.join(' | ')}`);
        await secCtx.close();
      }

      assert(mErrors.length === 0, `iPhone Page-Errors: ${mErrors.join(' | ')}`);
      await mCtx.close();
      console.log(`         iPhone (${lanUrl}): scrollWidth=${layoutMetrics.scrollWidth}px | locBottom=${layoutMetrics.locBottom} <= actTop=${layoutMetrics.actTop} | Preview=${previewInfo.openLabel}/${previewInfo.expLabel}`);
    });

    // ------------------------------------------------------------------
    // TEST 8: Keine unerwarteten JS-Fehler über die gesamte Sitzung
    // ------------------------------------------------------------------
    await runTest('8. Null unbehandelte JavaScript-Fehler während aller Aktionen', async () => {
      assert(pageErrors.length === 0, `Page-Errors: ${pageErrors.join(' | ')}`);
      // Filtere erwartete 204/Aborted-Netzwerk-Meldungen raus, echte Fehler bleiben hängen
      const realConsoleErrs = consoleErrors.filter(e => !/status of 204|net::ERR_ABORTED/i.test(e));
      assert(realConsoleErrs.length === 0, `Console-Errors: ${realConsoleErrs.join(' | ')}`);
    });

    console.log(`\n=== Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen ===\n`);
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { serverProc.kill('SIGTERM'); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
