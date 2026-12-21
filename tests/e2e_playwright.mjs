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
    `m.app.run(host="127.0.0.1", port=${PORT}, debug=False, use_reloader=False)`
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
    // TEST 7: Keine unerwarteten JS-Fehler über die gesamte Sitzung
    // ------------------------------------------------------------------
    await runTest('7. Null unbehandelte JavaScript-Fehler während aller Aktionen', async () => {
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
