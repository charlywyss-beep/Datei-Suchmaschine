// ==========================================
// DATEI-SUCHMASCHINE PRO - FRONTEND ENGINE
// ==========================================

const REMOTE_FAV_PATHS_KEY = 'dsm_remote_saved_paths_v1';
const REMOTE_SAVED_SEARCHES_KEY = 'dsm_remote_saved_searches_v1';
const REMOTE_SEARCH_HISTORY_KEY = 'dsm_remote_search_history_v1';

function _remoteReadList(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function _remoteWriteList(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(Array.isArray(list) ? list : []));
  } catch (_) {}
}

function _remoteAddSearchHistory(query, category, directory, scope) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return _remoteReadList(REMOTE_SEARCH_HISTORY_KEY);
  const cat = String(category || 'all').trim();
  const dir = String(directory || '').trim();
  const sc = String(scope || '').trim().toLowerCase();
  const cur = _remoteReadList(REMOTE_SEARCH_HISTORY_KEY).filter(
    it => !(String(it.query || '').toLowerCase() === cleanQ.toLowerCase()
      && String(it.category || 'all') === cat
      && String(it.directory || '').toLowerCase() === dir.toLowerCase())
  );
  cur.unshift({
    id: 'rh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    query: cleanQ,
    category: cat,
    directory: dir,
    scope: sc,
    timestamp: new Date().toISOString()
  });
  const trimmed = cur.slice(0, 15);
  _remoteWriteList(REMOTE_SEARCH_HISTORY_KEY, trimmed);
  return trimmed;
}

function isRemoteClient() {
  const h = (window.location.hostname || '').toLowerCase();
  return Boolean(h && h !== '127.0.0.1' && h !== 'localhost' && h !== '::1' && h !== '[::1]');
}

function isMobileViewport() {
  return window.innerWidth <= 768 || (window.innerHeight <= 520 && window.innerWidth <= 1024);
}

function _dsmCanNativeFileShare() {
  return Boolean(window.isSecureContext && navigator.share && navigator.canShare);
}

function _applyRemoteClientModeUI() {
  const remote = isRemoteClient();
  document.documentElement.classList.toggle('is-remote-client', remote);
  if (!remote) return;
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
  setTimeout(() => { try { dsmRefreshRemoteOfflineBadge(); } catch (_) {} }, 150);
  const openAppBtn = document.getElementById('btn-preview-open-app');
  if (openAppBtn) {
    openAppBtn.innerHTML = '<i class="fa-solid fa-up-right-from-square"></i><span>Auf Gerät öffnen</span>';
    openAppBtn.title = 'Datei direkt auf diesem Gerät (iPhone / iPad / Browser) öffnen';
  }
  const openExpBtn = document.getElementById('btn-preview-open-exp');
  if (openExpBtn) {
    if (_dsmCanNativeFileShare()) {
      openExpBtn.innerHTML = '<i class="fa-solid fa-arrow-up-from-bracket"></i><span>In App öffnen</span>';
      openExpBtn.title = 'Wie bei einer E-Mail direkt in Excel, Word, PDF-App oder iPhone-Dateien öffnen';
    } else {
      openExpBtn.innerHTML = '<i class="fa-solid fa-download"></i><span>Herunterladen</span>';
      openExpBtn.title = 'Datei auf dieses Gerät herunterladen';
    }
  }
  const syncBtn = document.getElementById('btn-mobile-sync');
  if (syncBtn) {
    const lbl = syncBtn.querySelector('span');
    if (lbl) lbl.textContent = 'Upload zum PC';
    syncBtn.title = 'Foto oder Datei von diesem Gerät auf den PC übertragen';
  }
  // Auf iPhone / iPad: Cloud-Buttons ganz nach oben, „Ganzer PC“ & „Nur Netzwerk“ darunter platzieren
  const pcRow = document.getElementById('remote-pc-scope-row');
  const btnPc = document.getElementById('scope-btn-pc');
  const btnNet = document.getElementById('scope-btn-network');
  if (pcRow && btnPc && btnNet) {
    pcRow.classList.remove('hidden');
    pcRow.appendChild(btnPc);
    pcRow.appendChild(btnNet);
  }
}

const _dsmShareFileCache = new Map();
let _dsmReadyShareEntry = null;

function _dsmMimeForFilename(filename) {
  const ext = (filename && filename.includes('.')) ? filename.slice(filename.lastIndexOf('.')).toLowerCase() : '';
  const map = {
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
    '.xls': 'application/vnd.ms-excel',
    '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc': 'application/msword',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.rtf': 'application/rtf',
    '.pdf': 'application/pdf',
    '.epub': 'application/epub+zip',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.gif': 'image/gif', '.webp': 'image/webp', '.heic': 'image/heic',
    '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime',
    '.zip': 'application/zip',
  };
  return map[ext] || 'application/octet-stream';
}

function _dsmCacheShareFile(path, rawData) {
  if (!path || !rawData) return null;
  try {
    const filename = path.split(/[\\/]/).pop() || 'datei';
    const mime = _dsmMimeForFilename(filename);
    const file = new File([rawData], filename, { type: mime });
    if (_dsmShareFileCache.has(path)) _dsmShareFileCache.delete(path);
    _dsmShareFileCache.set(path, file);
    while (_dsmShareFileCache.size > 5) {
      const oldest = _dsmShareFileCache.keys().next().value;
      _dsmShareFileCache.delete(oldest);
    }
    return file;
  } catch (_) {
    return null;
  }
}

async function _dsmPrefetchShareFile(path) {
  if (!path || !_dsmCanNativeFileShare() || _dsmShareFileCache.has(path)) return;
  try {
    const resp = await fetch('/api/download?path=' + encodeURIComponent(path));
    if (!resp.ok) return;
    const buf = await resp.arrayBuffer();
    _dsmCacheShareFile(path, buf);
  } catch (_) {}
}

function dsmShowShareReadyBar(file) {
  _dsmReadyShareEntry = file;
  const bar = document.getElementById('dsm-share-ready-bar');
  const lbl = document.getElementById('dsm-share-ready-label');
  if (lbl && file) lbl.textContent = `„${file.name}“ bereit — jetzt in App öffnen`;
  if (bar) bar.classList.remove('hidden');
}

function dsmHideShareReadyBar() {
  _dsmReadyShareEntry = null;
  const bar = document.getElementById('dsm-share-ready-bar');
  if (bar) bar.classList.add('hidden');
}

function dsmTriggerReadyShareFile() {
  const file = _dsmReadyShareEntry;
  dsmHideShareReadyBar();
  if (!file || !navigator.share) return;
  // Reines { files: [file] } OHNE title/text -> iOS zeigt reine Dokument-Apps (Excel, Word, Numbers, Dateien) statt Text-Apps!
  const shareData = { files: [file] };
  try {
    navigator.share(shareData).catch((err) => {
      if (err && err.name !== 'AbortError') {
        showToast(`Öffnen fehlgeschlagen: ${err.message}`, 'error');
      }
    });
  } catch (_) {}
}

function _isAppleTouchDevice() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

async function hardReloadRemoteClient() {
  const icon = document.getElementById('remote-hard-reload-icon');
  if (icon) icon.classList.add('fa-spin');
  showToast('🔄 Harte Aktualisierung: Cache wird geleert…', 'info');
  try {
    if ('caches' in window && caches.keys) {
      const keys = await caches.keys();
      await Promise.all(keys.filter(k => !k.startsWith('dsm-offline-shell-')).map(k => caches.delete(k).catch(() => {})));
    }
    if ('serviceWorker' in navigator && window.isSecureContext) {
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (reg && reg.update) reg.update().catch(() => {});
    }
  } catch (_) {}
  // Cache-Busting-Parameter an URL hängen -> zwingt iOS Safari zu komplett frischem Reload!
  const url = new URL(window.location.href);
  url.searchParams.set('_r', String(Date.now()));
  window.location.replace(url.toString());
}

function isIosStandaloneMode() {
  try {
    const isIos = /iPad|iPhone|iPod/i.test(navigator.userAgent || '')
      || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    return Boolean(
      (window.navigator && window.navigator.standalone === true) ||
      (isIos && window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    );
  } catch (_) {
    return false;
  }
}

function downloadFileOnDevice(path) {
  if (!path) return;
  const filename = path.split(/[\\/]/).pop() || 'datei';
  const url = '/api/download?path=' + encodeURIComponent(path);

  // HTTPS (https://192.168.x.x:5443): Natives iOS „In Excel / Word / Standard-App / Dateien öffnen“-Menü wie bei E-Mail!
  if (_dsmCanNativeFileShare()) {
    const cachedFile = _dsmShareFileCache.get(path);
    if (cachedFile) {
      const shareData = { files: [cachedFile] };
      let canDo = true;
      try { canDo = navigator.canShare(shareData); } catch (_) { canDo = false; }
      if (canDo) {
        // 100% SYNCHRON im Klick-Handler -> kein iOS NotAllowedError, sofort natives Excel/Word/Dateien-Menü!
        navigator.share(shareData).catch((err) => {
          if (err && err.name === 'AbortError') return;
          window.location.assign(url);
        });
        return;
      }
    }

    // Datei noch nicht im RAM-Cache (z. B. Direktklick aus Tabelle oder Cloud-Datei): kurz laden und teilen!
    showToast(`⏳ „${filename}“ wird für App geladen…`, 'info');
    (async () => {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        const file = _dsmCacheShareFile(path, buf);
        if (file) {
          const shareData = { files: [file] };
          if (navigator.canShare(shareData)) {
            try {
              await navigator.share(shareData);
              return;
            } catch (shareErr) {
              if (shareErr && shareErr.name === 'AbortError') return;
              // Falls iOS den Klick-Kontext während des Cloud-Ladens ablaufen ließ: 1-Tipp Bereit-Button!
              if (shareErr && shareErr.name === 'NotAllowedError') {
                dsmShowShareReadyBar(file);
                return;
              }
            }
          }
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
      window.location.assign(url);
    })();
    return;
  }

  // HTTP-Modus (ohne HTTPS): Direkter synchroner Download mit echtem Office-MIME-Type (ohne Hinweis-Popup!)
  window.location.assign(url);
  showToast(`⬇️ „${filename}“ geladen — auf „Öffnen in…“ / ↓ tippen für Excel, Word oder Dateien.`, 'info');
}

let _dsmOfficeLinkSeq = 0;

function _dsmUpdateRemotePreviewOpenBtn(path) {
  if (!isRemoteClient()) return;
  const openAppBtn = document.getElementById('btn-preview-open-app');
  const openExpBtn = document.getElementById('btn-preview-open-exp');
  const officeBtn = document.getElementById('btn-preview-office-app');
  const ext = (path && path.includes('.')) ? path.slice(path.lastIndexOf('.')).toLowerCase() : '';
  const isExcel = ['.xlsx', '.xlsm', '.xls', '.ods'].includes(ext);
  const isWord = ['.docx', '.doc', '.rtf'].includes(ext);
  const isPpt = ['.pptx', '.ppt'].includes(ext);
  const isEpub = ext === '.epub';
  const isOffice = isExcel || isWord || isPpt;
  const isInAppViewable = ['.pdf', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.xlsx', '.xls', '.xlsm', '.ods', '.docx'].includes(ext);

  if (openAppBtn) {
    if (isEpub) {
      openAppBtn.innerHTML = '<i class="fa-solid fa-book-open"></i><span>In Bücher / App öffnen</span>';
      openAppBtn.title = 'Direkt in Apple Bücher oder einer anderen E-Book-App auf diesem Gerät öffnen';
    } else if (isInAppViewable) {
      const lbl = isOffice ? 'Vollbild' : 'Im Vollbild öffnen';
      openAppBtn.innerHTML = `<i class="fa-solid fa-expand"></i><span>${lbl}</span>`;
      openAppBtn.title = 'Direkt in der App im Vollbild anzeigen (sofort lesbar mit Zurück-Button!)';
    } else {
      openAppBtn.innerHTML = '<i class="fa-solid fa-up-right-from-square"></i><span>Auf Gerät öffnen</span>';
      openAppBtn.title = 'Datei direkt auf diesem Gerät (iPhone / iPad / Browser) öffnen';
    }
  }

  if (openExpBtn) {
    if (_dsmCanNativeFileShare()) {
      const expLbl = isOffice ? 'Teilen' : 'Teilen / Dateien';
      openExpBtn.innerHTML = `<i class="fa-solid fa-arrow-up-from-bracket"></i><span>${expLbl}</span>`;
      openExpBtn.title = 'Über iOS-Teilen-Menü in Dateien sichern, drucken oder versenden';
    } else {
      openExpBtn.innerHTML = '<i class="fa-solid fa-download"></i><span>Herunterladen</span>';
      openExpBtn.title = 'Datei auf dieses Gerät herunterladen';
    }
  }

  if (officeBtn) {
    if (!path || !isOffice) {
      ++_dsmOfficeLinkSeq;
      officeBtn.classList.add('hidden');
      officeBtn.removeAttribute('href');
    } else {
      const label = isExcel ? 'In Excel' : (isWord ? 'In Word' : 'In PowerPoint');
      const iconCls = isExcel ? 'fa-solid fa-file-excel' : (isWord ? 'fa-solid fa-file-word' : 'fa-solid fa-file-powerpoint');
      const colorCls = isExcel
        ? 'bg-emerald-600 hover:bg-emerald-500 border-emerald-500/60'
        : (isWord ? 'bg-blue-600 hover:bg-blue-500 border-blue-500/60' : 'bg-orange-600 hover:bg-orange-500 border-orange-500/60');
      officeBtn.className = `flex-1 px-2.5 py-1.5 rounded-lg ${colorCls} text-white border font-semibold transition flex items-center justify-center gap-1.5 whitespace-nowrap shadow-sm`;
      officeBtn.innerHTML = `<i class="${iconCls}"></i><span>${label}</span>`;
      officeBtn.title = `Direkt in der ${label.replace('In ', '')}-App auf diesem iPhone / iPad öffnen`;
      officeBtn.href = '#';
      const mySeq = ++_dsmOfficeLinkSeq;
      fetch('/api/office-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      })
        .then(r => r.json())
        .then(d => {
          if (mySeq !== _dsmOfficeLinkSeq) return;
          if (d && d.success && d.uri) {
            officeBtn.href = d.uri;
            officeBtn.classList.remove('hidden');
          } else {
            officeBtn.classList.add('hidden');
          }
        })
        .catch(() => {
          if (mySeq === _dsmOfficeLinkSeq) officeBtn.classList.add('hidden');
        });
    }
  }
}

function openEpubOnRemoteDevice(path) {
  if (!path) return;
  if (_dsmCanNativeFileShare()) {
    downloadFileOnDevice(path);
    return;
  }
  const viewUrl = '/api/view-file?path=' + encodeURIComponent(path);
  window.location.assign(viewUrl);
  const fn = path.split(/[\\/]/).pop() || 'Buch.epub';
  showToast(`📖 „${fn}“ wird für Apple Bücher / E-Book-App geladen…`, 'info');
}

function openFileOnRemoteDevice(path, forceBrowserTab = false) {
  if (!path) return;
  const ext = (path.includes('.') ? path.slice(path.lastIndexOf('.')).toLowerCase() : '');
  if (ext === '.epub') {
    openEpubOnRemoteDevice(path);
    return;
  }
  // Formate die iOS/Safari nicht nativ direkt abspielt (AVI/MKV/WMV) IMMER in unsere Live-Transcoding-Vorschau!
  const alwaysInAppExts = ['.avi', '.mkv', '.wmv', '.flv', '.ts', '.mpg', '.mpeg', '.vob'];
  // Auf iPhone/iPad: PDF, Bilder, Excel (.xlsx/.xls/.ods) & Word (.docx) IMMER in unserer sicheren App-Vorschau öffnen!
  const safeInAppExts = ['.pdf', '.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.xlsx', '.xls', '.xlsm', '.ods', '.docx'];
  if (alwaysInAppExts.includes(ext) || safeInAppExts.includes(ext)) {
    const wantFullscreen = Boolean(forceBrowserTab && safeInAppExts.includes(ext));
    state.activePreviewPath = path;
    if (!state.previewVisible) togglePreviewPane(true);
    const pane = document.getElementById('preview-pane');
    if (wantFullscreen && pane && !pane.classList.contains('dsm-fullscreen')) {
      dsmTogglePreviewFullscreen(false);
    }
    const alreadyLoadedSame = (
      (_dsmPreviewKind === 'pdf' && _dsmPdfState.path === path && document.getElementById('preview-pdf-canvas'))
      || (_dsmPreviewKind === 'image' && document.getElementById('dsm-img-target'))
      || (_dsmPreviewKind === 'excel' && document.getElementById('dsm-excel-viewer') && document.getElementById('dsm-excel-viewer').dataset.path === path)
      || (_dsmPreviewKind === 'word' && document.getElementById('dsm-word-viewer') && document.getElementById('dsm-word-viewer').dataset.path === path)
    );
    if (!alreadyLoadedSame) {
      loadPreviewPaneForPath(path, null, { allowCloud: true });
    } else if (wantFullscreen) {
      _dsmPokeFsHud(2200);
    }
    return;
  }
  downloadFileOnDevice(path);
}

let state = {
  currentFiles: [],
  allRawFiles: [],
  selectedFilePaths: new Set(),
  lastSelectedPath: null,
  currentCategory: 'all',
  selectedCategories: new Set(['all']),
  activeTab: 'search',
  viewMode: 'table',
  sortCol: 'name',
  sortAsc: true,
  searchScope: 'pc',
  systemLocations: [],
  savedPaths: [],
  networkPaths: [],
  allDrives: ['C:\\', 'D:\\'],
  onedrivePath: '',
  onedriveInfo: null,
  gitInfo: null,
  networkUrl: '',
  localIp: '',
  duplicateData: null,
  duplicateSelectedPaths: new Set(),
  lastDuplicateSelectedPath: null,
  renameFiles: [],
  currentRenameRule: 'replace',
  renamePreview: [],
  searchHistory: [],
  savedSearches: [],
  emailClient: 'thunderbird',
  sevenFolderOptions: [],
  activeTimeframe: '',
  activeSizePreset: '',
  previewVisible: false,
  activePreviewPath: '',
  targetModalPaths: [],
  targetModalMode: 'copy'
};

// Bei Orientierungswechsel (Hoch <-> Quer auf iPhone/iPad) PDF-Canvas & Vorschau-Breite sauber anpassen
let _dsmOrientTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(_dsmOrientTimer);
  _dsmOrientTimer = setTimeout(() => {
    if (state.previewVisible) {
      _applySavedPreviewPaneWidth();
      if (_dsmPreviewKind === 'pdf' && _dsmPdfState.doc && document.getElementById('preview-pdf-canvas')) {
        const st = document.getElementById('preview-pane-stage');
        const bg = document.getElementById('preview-pane-badge');
        _dsmRenderPdfCurrentPage(st, bg);
      }
    }
  }, 120);
});

// Initialisierung bei DOM-Ready
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  _applyRemoteClientModeUI();
  initSystemInfo();
  updateStickyHeaderPositions();
  // Lucide icons init if available
  if (window.lucide) {
    lucide.createIcons();
  }
  
  // Enter-Taste im Pfad-Eingabefeld löst ebenfalls sofortige Suche aus
  const dirInput = document.getElementById('target-directory');
  if (dirInput) {
    dirInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        executeSearch();
      }
    });
  }

  function _dsmAnyModalOpen() {
    const ids = [
      'modal-single-rename',
      'modal-cover-search',
      'modal-target-folder',
      'modal-icloud-ebooks-folder',
      'modal-apple-music-export',
      'modal-share',
      'modal-settings',
      'modal-save-path',
      'modal-add-network',
      'modal-onedrive-settings',
      'modal-gdrive-settings',
      'modal-git',
      'modal-mobile',
      'modal-confirm',
    ];
    return ids.some(id => {
      const el = document.getElementById(id);
      return Boolean(el && !el.classList.contains('hidden'));
    });
  }

  // Tastatur-Steuerung: Escape (Modals -> Vollbild -> Vorschau), Pfeile & Leertaste (Musik/Fotos)
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const modalOpen = _dsmAnyModalOpen();
    if (e.key === 'Escape') {
      const colPop = document.getElementById('column-picker-popover');
      if (colPop && !colPop.classList.contains('hidden')) { colPop.classList.add('hidden'); return; }
      if (modalOpen) {
        if (typeof closeSingleRenameModal === 'function') closeSingleRenameModal();
        if (typeof dsmCloseCoverSearchModal === 'function') dsmCloseCoverSearchModal();
        if (typeof closeSavePathModal === 'function') closeSavePathModal();
        if (typeof closeAddNetworkModal === 'function') closeAddNetworkModal();
        if (typeof closeOneDriveSettingsModal === 'function') closeOneDriveSettingsModal();
        if (typeof closeSettingsModal === 'function') closeSettingsModal();
        if (typeof closeGdriveSettingsModal === 'function') closeGdriveSettingsModal();
        if (typeof closeShareModal === 'function') closeShareModal();
        if (typeof closeTargetFolderModal === 'function') closeTargetFolderModal();
        if (typeof dsmCloseIcloudFolderModal === 'function') dsmCloseIcloudFolderModal();
        if (typeof dsmCloseAppleMusicExportModal === 'function') dsmCloseAppleMusicExportModal();
        if (typeof closeGitModal === 'function') closeGitModal();
        if (typeof closeMobileModal === 'function') closeMobileModal();
        return;
      }
      const pane = document.getElementById('preview-pane');
      if (pane && pane.classList.contains('dsm-fullscreen')) {
        if (typeof dsmTogglePreviewFullscreen === 'function') dsmTogglePreviewFullscreen(true);
        return;
      }
      if (state.previewVisible && typeof togglePreviewPane === 'function') togglePreviewPane(false);
      return;
    }
    if (!isEditing && !modalOpen && state.previewVisible && state.activePreviewPath) {
      if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (typeof dsmRotatePreview === 'function') {
          e.preventDefault();
          dsmRotatePreview(90);
          return;
        }
      }
      if (e.key === 'ArrowLeft' && !e.shiftKey) {
        e.preventDefault();
        if (typeof dsmStepPreview === 'function') dsmStepPreview(-1);
      } else if (e.key === 'ArrowRight' && !e.shiftKey) {
        e.preventDefault();
        if (typeof dsmStepPreview === 'function') dsmStepPreview(1);
      } else if (e.key === ' ' && tag !== 'BUTTON' && typeof dsmIsAudioActive === 'function' && dsmIsAudioActive()) {
        e.preventDefault();
        if (typeof dsmMusicTogglePlay === 'function') dsmMusicTogglePlay();
      }
    }
  });

  // Klick außerhalb schließt Spalten-Popover
  document.addEventListener('click', (e) => {
    const wrap = document.getElementById('column-picker-wrap');
    const pop = document.getElementById('column-picker-popover');
    if (pop && !pop.classList.contains('hidden') && wrap && !wrap.contains(e.target)) {
      pop.classList.add('hidden');
    }
  });
});

// ==========================================
// STICKY HEADER DOCKING ("hier anlaufen")
// ==========================================
function updateStickyHeaderPositions() {
  const header = document.querySelector('header');
  if (!header) return;
  const headerHeight = header.offsetHeight || 68;
  // Treffer-Leiste (#results-toolbar) scrollt weg; Ordner-Navigationsleiste & Vorschau-Pane docken direkt unter dem Haupt-Header an
  document.documentElement.style.setProperty('--header-height', `${headerHeight}px`);
  document.documentElement.style.setProperty('--sticky-table-top', `${headerHeight}px`);
  const previewPane = document.getElementById('preview-pane');
  if (previewPane && !previewPane.classList.contains('dsm-fullscreen')) {
    previewPane.style.top = `${headerHeight + 8}px`;
  }
}

function _dsmUseCompactActionMenu() {
  return window.innerWidth <= 768;
}

let _lastRenderedColSig = '';
window.addEventListener('resize', () => {
  updateStickyHeaderPositions();
  if (state.viewMode === 'table' && state.currentFiles && state.currentFiles.length > 0) {
    const nextSig = (typeof _getEffectiveDisplayColumnOrder === 'function')
      ? (_getEffectiveDisplayColumnOrder().join(',') + (_dsmUseCompactActionMenu() ? '|mobact' : '|deskact'))
      : '';
    if (nextSig && nextSig !== _lastRenderedColSig) {
      renderResults();
    } else {
      renderTableHeader();
    }
  }
});
window.addEventListener('scroll', updateStickyHeaderPositions, { passive: true });

// Systeminformationen (OneDrive etc.) laden
async function initSystemInfo() {
  try {
    const res = await fetch('/api/system-info');
    const data = await res.json();
    state.systemLocations = data.locations || [];
    if (isRemoteClient()) {
      // iPhone / iPad nutzen komplett eigene Favoriten & eigene Such-History (getrennt vom Desktop!)
      state.savedPaths = _remoteReadList(REMOTE_FAV_PATHS_KEY);
      state.searchHistory = _remoteReadList(REMOTE_SEARCH_HISTORY_KEY);
      state.savedSearches = _remoteReadList(REMOTE_SAVED_SEARCHES_KEY);
    } else {
      state.savedPaths = data.saved_paths || [];
      state.searchHistory = data.search_history || [];
      state.savedSearches = data.saved_searches || [];
    }
    state.networkPaths = data.network_paths || [];
    state.allDrives = data.all_drives || ['C:\\', 'D:\\'];
    state.onedriveInfo = data.onedrive_info || {};
    state.gitInfo = data.git_info || {};
    state.networkUrl = data.network_url || '';
    state.localIp = data.local_ip || '';
    state.httpsEnabled = Boolean(data.https_enabled);
    state.httpsUrl = data.https_url || '';
    state.mobileSetupUrl = data.mobile_setup_url || '';
    dsmUpdateConnModeUI();
    state.emailClient = data.email_client || 'thunderbird';
    const covSec = Math.max(3, Math.min(120, Number(data.cover_rotate_sec) || 7));
    state.coverRotateSec = covSec;
    if (typeof _dsmMusic !== 'undefined') _dsmMusic.coverRotateSec = covSec;
    if (typeof updateCoverRotateSecUI === 'function') updateCoverRotateSecUI();
    state.usbStickDir = data.usb_stick_dir || '';
    state.usbDrives = data.usb_drives || [];
    state.sevenFolderOptions = data.seven_folder_options || [];
    state.defaultView = data.default_view || null;
    state.viewPresets = (data.view_presets && typeof data.view_presets === 'object') ? data.view_presets : {};
    if (!state.viewPresets['1'] && state.defaultView) state.viewPresets['1'] = state.defaultView;
    if (typeof _syncZoomLabelFromBackend === 'function') _syncZoomLabelFromBackend();
    if (typeof renderViewPresetSlots === 'function') renderViewPresetSlots();

    // Version im Header aktualisieren
    const vTag = document.getElementById('header-version-tag');
    if (vTag && data.app_version) {
      vTag.textContent = data.app_version;
    }
    const remVTag = document.getElementById('remote-version-tag');
    if (remVTag && data.app_version) {
      remVTag.textContent = data.app_version;
    }
    const gitV = document.getElementById('git-modal-version');
    if (gitV && data.app_version) {
      gitV.textContent = data.app_version;
    }

    renderLocationShortcuts();
    renderSearchHistoryAndSaved();
    updateEmailClientUI();
    if (typeof _dsmLoadQuickFolderFavsFromBackend === 'function') _dsmLoadQuickFolderFavsFromBackend();

    // Brücke aus 7-Ordner-Pro / HTTP↔HTTPS-Wechsel: Direktziel via ?open_path=... oder ?open_offline=1
    const urlParams = new URLSearchParams(window.location.search);
    const openPath = (urlParams.get('open_path') || '').trim();
    const openOffline = urlParams.get('open_offline') === '1';
    if (openPath || openOffline) {
      try {
        window.history.replaceState({}, document.title, window.location.pathname);
      } catch (_e) {}
    }
    if (openPath) {
      setLocation(openPath, 'custom');
    } else if (isRemoteClient() && state.onedriveInfo?.personal?.exists && state.onedriveInfo?.personal?.path) {
      // Auf iPhone / iPad standardmäßig OneDrive Privat vorwählen (ohne sofortigen Scan/Download)
      const odPath = _normalizeUserFsPath(state.onedriveInfo.personal.path);
      const dirInput = document.getElementById('target-directory');
      setSearchScope('folder', true);
      if (dirInput) dirInput.value = odPath;
      if (typeof _dsmNav !== 'undefined') {
        _dsmNav.curDir = odPath;
        _dsmNav.rootDir = odPath;
        _dsmNav.allLevels = false;
      }
      syncActiveLocationUI(odPath);
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
    } else {
      // Standard-Suchverzeichnis: DIESER PC (Alle Laufwerke C:, D: etc.) — still ohne Toast initialisieren
      setSearchScope('pc', true);
      syncActiveLocationUI();
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
    }
    if (openOffline && typeof dsmOpenOfflineMusicModal === 'function') {
      setTimeout(() => dsmOpenOfflineMusicModal(), 90);
    }
    startBridgePollLoop();
    if (!window._usbFocusRefreshBound) {
      window._usbFocusRefreshBound = true;
      window.addEventListener('focus', refreshUsbStickShortcut);
    }
  } catch (err) {
    console.error('System-Info Fehler:', err);
  }
}

async function refreshUsbStickShortcut() {
  try {
    const res = await fetch('/api/usb-drives');
    if (!res.ok) return;
    const d = await res.json();
    const nextDir = d.usb_stick_dir || '';
    if (nextDir !== (state.usbStickDir || '')) {
      state.usbStickDir = nextDir;
      state.usbDrives = d.drives || [];
      renderLocationShortcuts();
    }
  } catch (_e) {}
}

const _bridgeClientId = 'sm_' + Math.random().toString(36).slice(2) + '_' + Date.now();
let _bridgePollTimer = null;

let _dsmRemotePcOnline = true;
let _dsmRemoteConnTimer = null;
let _dsmRemotePingBusy = false;

async function dsmCheckPcReachable(timeoutMs = 2200) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = null;
  try {
    const timeoutP = new Promise((resolve) => {
      timer = setTimeout(() => {
        try { if (ctrl) ctrl.abort(); } catch (_) {}
        resolve(false);
      }, timeoutMs);
    });
    const fetchP = fetch('/api/ping?t=' + Date.now(), {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      signal: ctrl ? ctrl.signal : undefined,
    })
      .then(async (res) => {
        if (!res || !res.ok) return false;
        const ct = (res.headers && res.headers.get('content-type')) || '';
        if (ct && !ct.toLowerCase().includes('json')) return false;
        const d = await res.json();
        return Boolean(d && (d.ok || typeof d.app_version === 'string'));
      })
      .catch(() => false);
    return await Promise.race([fetchP, timeoutP]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function dsmSetRemotePcOnlineState(isOnline, opts = {}) {
  if (!isRemoteClient()) return;
  const wasOnline = _dsmRemotePcOnline;
  _dsmRemotePcOnline = Boolean(isOnline);
  const banner = document.getElementById('remote-connection-banner');
  const notice = document.getElementById('remote-offline-notice');
  if (banner) banner.classList.toggle('hidden', _dsmRemotePcOnline);
  if (_dsmRemotePcOnline && notice) notice.classList.add('hidden');
  if (!_dsmRemotePcOnline && opts.showNoticeCard) {
    document.getElementById('search-spinner')?.classList.add('hidden');
    document.getElementById('empty-state')?.classList.add('hidden');
    if (notice) notice.classList.remove('hidden');
  }
  if (!wasOnline && _dsmRemotePcOnline && !opts.silent) {
    showToast('✓ Verbindung zum Heim-PC wiederhergestellt', 'success');
  } else if (wasOnline && !_dsmRemotePcOnline && opts.toastOnDrop) {
    showToast('⚠ Keine Verbindung zum Heim-PC (kein Heim-WLAN)', 'error');
  }
}

async function dsmRetryRemoteConnection(runSearchAfter = false) {
  const ok = await dsmCheckPcReachable(2200);
  dsmSetRemotePcOnlineState(ok, { showNoticeCard: !ok });
  if (ok) {
    if (runSearchAfter && typeof executeSearch === 'function') {
      executeSearch();
    }
  } else {
    showToast('⚠ Heim-PC noch nicht erreichbar – bitte Heim-WLAN aktivieren oder Offline Musik nutzen.', 'error');
  }
}

function dsmStartRemoteConnMonitor() {
  if (!isRemoteClient() || _dsmRemoteConnTimer) return;
  const checkNow = async (force = false) => {
    if (_dsmRemotePingBusy && !force) return;
    if (document.hidden && !force) return;
    _dsmRemotePingBusy = true;
    try {
      const ok = await dsmCheckPcReachable(2200);
      dsmSetRemotePcOnlineState(ok, { toastOnDrop: false });
    } finally {
      _dsmRemotePingBusy = false;
    }
  };
  window.addEventListener('offline', () => dsmSetRemotePcOnlineState(false, { toastOnDrop: true }));
  window.addEventListener('online', () => checkNow(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNow(true); });
  _dsmRemoteConnTimer = setInterval(() => checkNow(false), 5000);
}

function startBridgePollLoop() {
  if (isRemoteClient()) {
    dsmStartRemoteConnMonitor();
    return;
  }
  if (_bridgePollTimer) return;
  const pollOnce = async () => {
    try {
      const res = await fetch('/api/bridge/poll?client_id=' + encodeURIComponent(_bridgeClientId), { cache: 'no-store' });
      if (!res.ok) return;
      const d = await res.json();
      if (d && d.command) {
        if (d.command.open_path) {
          setLocation(d.command.open_path, 'custom');
          showToast(`Ordner aus 7-Ordner-Pro geladen: ${d.command.open_path}`, 'info');
        } else if (d.command.focus) {
          showToast('ℹ️ Datei-Suchmaschine ist bereits geöffnet.', 'info');
        }
        try { window.focus(); } catch (_e) {}
      }
    } catch (_e) {}
  };
  pollOnce();
  _bridgePollTimer = setInterval(pollOnce, 1800);
}

function toGermanDisplayPath(path) {
  if (!path || typeof path !== 'string') return path || '';
  return path.replace(/\\Documents\b/gi, '\\Dokumente').replace(/\/Documents\b/gi, '/Dokumente');
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let val = bytes;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(1)} ${units[i]}`;
}

// Erkennt, ob im Suchfeld direkt ein Ordner-/Laufwerkspfad (z. B. D:\Plex\Musik oder \\NAS\Share) eingegeben wurde
function _isDirectFsPathInput(raw) {
  const s = String(raw || '').trim().replace(/^["']+|["']+$/g, '');
  if (!s) return false;
  return /^[A-Za-z]:([\\/]|$)/.test(s) || /^\\\\[^\\]+\\[^\\]+/.test(s);
}

function _normalizeUserFsPath(raw) {
  let s = String(raw || '').trim().replace(/^["']+|["']+$/g, '');
  if (typeof _sanitizePathClient === 'function') s = _sanitizePathClient(s);
  s = s.replace(/\//g, '\\').trim();
  if (/^[A-Za-z]:$/.test(s)) s += '\\';
  while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1);
  return s;
}

// Markiert den aktuell aktiven Ort im Suchbereich & Favoriten (1:1 gekoppelt mit Explorer-Leiste)
function syncActiveLocationUI(overridePath) {
  const dirInputVal = document.getElementById('target-directory')?.value.trim() || '';
  const navCur = (typeof _dsmNormPath === 'function' && typeof _dsmNav !== 'undefined' && _dsmNav.curDir)
    ? _dsmNormPath(_dsmNav.curDir)
    : '';
  const activeRaw = overridePath !== undefined
    ? String(overridePath || '').trim()
    : (dirInputVal || navCur);
  const activeNorm = activeRaw && !_isScopePlaceholderPath(activeRaw)
    ? _normalizeUserFsPath(activeRaw).toLowerCase()
    : '';

  // Live-Anzeige oben rechts im Suchbereich aktualisieren
  const readout = document.getElementById('scope-active-readout');
  if (readout) {
    if (activeRaw && !_isScopePlaceholderPath(activeRaw)) {
      const disp = typeof toGermanDisplayPath === 'function' ? toGermanDisplayPath(_normalizeUserFsPath(activeRaw)) : activeRaw;
      readout.textContent = `Aktiv: ${disp}`;
      readout.title = disp;
    } else if (state.searchScope === 'onedrive') {
      readout.textContent = 'Aktiv: Nur OneDrive';
      readout.title = 'OneDrive (Privat & Geschäft)';
    } else if (state.searchScope === 'network') {
      readout.textContent = 'Aktiv: Nur Netzwerk';
      readout.title = 'Netzwerk (Freigaben & Netzlaufwerke)';
    } else {
      readout.textContent = 'Aktiv: Ganzer PC';
      readout.title = 'Alle lokalen Laufwerke (C:, D: ...)';
    }
  }

  // Alle Laufwerks-/Ordner-/Favoriten-Chips abgleichen (exakter Treffer, sonst längster Eltern-Favorit/-Ordner)
  const locEls = Array.from(document.querySelectorAll('[data-loc-path]'));
  locEls.forEach(el => el.classList.remove('is-active-loc'));
  if (!activeNorm) return;

  let exactMatches = [];
  let bestParent = null;
  let bestParentLen = -1;
  let bestParentIsFav = false;

  locEls.forEach(el => {
    const rawP = el.getAttribute('data-loc-path') || '';
    if (!rawP) return;
    const normP = _normalizeUserFsPath(rawP).toLowerCase();
    if (!normP) return;
    const isFav = el.getAttribute('data-loc-kind') === 'fav';
    if (normP === activeNorm) {
      exactMatches.push(el);
    } else {
      const prefix = normP.endsWith('\\') ? normP : (normP + '\\');
      if (activeNorm.startsWith(prefix)) {
        // Favoriten bei gleicher/längerer Tiefe gegenüber generischem Laufwerk bevorzugen
        if (normP.length > bestParentLen || (normP.length === bestParentLen && isFav && !bestParentIsFav)) {
          bestParent = el;
          bestParentLen = normP.length;
          bestParentIsFav = isFav;
        }
      }
    }
  });

  if (exactMatches.length > 0) {
    exactMatches.forEach(el => el.classList.add('is-active-loc'));
  } else if (bestParent) {
    bestParent.classList.add('is-active-loc');
  }
}

// Suchbereich (Scope) umschalten: pc, onedrive, network, folder
function setSearchScope(scope, silent = false) {
  const prevScope = state.searchScope;
  state.searchScope = scope;
  const dirInput = document.getElementById('target-directory');
  const btnPc = document.getElementById('scope-btn-pc');
  const btnOd = document.getElementById('scope-btn-onedrive');
  const btnNet = document.getElementById('scope-btn-network');
  const btnFold = document.getElementById('scope-btn-folder');

  // Alle zurücksetzen (kompakte 36px 1-Zeilen-Leiste; Split-Pille „Nur Netzwerk | +“ bleibt split!)
  [btnPc, btnOd, btnNet, btnFold].forEach(b => {
    if (!b) return;
    if (b === btnNet && b.classList.contains('scope-network-split')) {
      b.className = 'scope-btn scope-network-split ui-action-btn h-9 rounded-xl border border-slate-700 bg-slate-800/60 hover:bg-slate-800 text-slate-300 font-semibold text-xs inline-flex items-stretch transition whitespace-nowrap overflow-hidden';
    } else {
      b.className = 'scope-btn ui-action-btn h-9 px-3 rounded-xl border border-slate-700 bg-slate-800/60 hover:bg-slate-800 text-slate-300 font-semibold text-xs flex items-center gap-2 transition whitespace-nowrap';
    }
  });

  if (scope === 'pc') {
    if (btnPc) btnPc.className = 'scope-btn ui-action-btn active h-9 px-3 rounded-xl border border-indigo-500/50 bg-indigo-500/20 text-white font-bold text-xs flex items-center gap-2 transition shadow-sm whitespace-nowrap';
    if (dirInput) dirInput.value = 'Dieser PC (Alle Laufwerke)';
    if (!silent) {
      if (typeof _dsmNav !== 'undefined') { _dsmNav.curDir = ''; _dsmNav.rootDir = ''; }
      syncActiveLocationUI('Dieser PC (Alle Laufwerke)');
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
      const hasQueryOrFilter = Boolean(
        (document.getElementById('search-query')?.value.trim() || '') ||
        (state.currentCategory && state.currentCategory !== 'all') ||
        (document.getElementById('custom-extensions')?.value.trim() || '') ||
        (document.getElementById('filter-min-size')?.value.trim() || '') ||
        (document.getElementById('filter-date-from')?.value.trim() || '') ||
        (document.getElementById('filter-date-to')?.value.trim() || '')
      );
      if (hasQueryOrFilter) {
        executeSearch();
      } else {
        showToast('💻 Ganzer PC gewählt — Suchbegriff eingeben oder Laufwerk/Favorit anklicken', 'info');
      }
    }
  } else if (scope === 'onedrive') {
    if (btnOd) btnOd.className = 'scope-btn ui-action-btn active h-9 px-3 rounded-xl border border-sky-500/50 bg-sky-500/20 text-white font-bold text-xs flex items-center gap-2 transition shadow-sm whitespace-nowrap';
    if (dirInput) dirInput.value = 'OneDrive (Privat & Geschäft)';
    if (!silent) {
      if (typeof _dsmNav !== 'undefined') { _dsmNav.curDir = ''; _dsmNav.rootDir = ''; }
      syncActiveLocationUI('OneDrive (Privat & Geschäft)');
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
      executeSearch();
    }
  } else if (scope === 'network') {
    if (btnNet) {
      if (btnNet.classList.contains('scope-network-split')) {
        btnNet.className = 'scope-btn scope-network-split ui-action-btn active h-9 rounded-xl border border-emerald-500/50 bg-emerald-500/20 text-white font-bold text-xs inline-flex items-stretch transition shadow-sm whitespace-nowrap overflow-hidden';
      } else {
        btnNet.className = 'scope-btn ui-action-btn active h-9 px-3 rounded-xl border border-emerald-500/50 bg-emerald-500/20 text-white font-bold text-xs flex items-center gap-2 transition shadow-sm whitespace-nowrap';
      }
    }
    if (dirInput) dirInput.value = 'Netzwerk (Freigaben)';
    if (!silent) {
      if (typeof _dsmNav !== 'undefined') { _dsmNav.curDir = ''; _dsmNav.rootDir = ''; }
      syncActiveLocationUI('Netzwerk (Freigaben)');
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
      if (!(state.networkPaths || []).length) {
        // Noch keine Netzwerk-Freigabe hinterlegt -> nichts zu durchsuchen: direkt zum Hinzufügen führen
        showToast('🌐 Noch kein Netzwerk-Pfad hinterlegt — bitte zuerst „Netzwerk-Pfad +“ (z. B. \\\\NAS\\Freigabe oder Z:\\) hinzufügen.', 'info');
        if (typeof openAddNetworkModal === 'function') openAddNetworkModal();
      } else {
        executeSearch();
      }
    }
  } else if (scope === 'folder') {
    if (btnFold) btnFold.className = 'scope-btn ui-action-btn active h-9 px-3 rounded-xl border border-amber-500/50 bg-amber-500/20 text-white font-bold text-xs flex items-center gap-2 transition shadow-sm whitespace-nowrap';
    const curVal = dirInput ? dirInput.value.trim() : '';
    const isScopePlaceholder = (
      !curVal ||
      curVal.startsWith('Dieser PC (') ||
      curVal.startsWith('OneDrive (') ||
      curVal.startsWith('Netzwerk (') ||
      ['THIS_PC', 'ONEDRIVE_ALL', 'NETWORK'].includes(curVal)
    );
    if (dirInput && isScopePlaceholder) {
      dirInput.value = 'C:\\Users\\01\\Documents\\';
    }
  }
  syncActiveLocationUI();
}

// Rendert alle Schnellzugriff-Buttons:
// 1. Alles auf PC (Laufwerke C:, D:, E:, USB_Stick + PC-Ordner) -> 2. Netzwerk -> 3. Alles in Cloud -> 4. Neue Zeile: Gespeicherte Pfade
function renderLocationShortcuts() {
  const container = document.getElementById('location-shortcuts');
  if (!container) return;

  container.innerHTML = '';
  // Cloud-Quellen (OneDrive Privat/Geschäft, iCloud, Google Drive) stehen oben in der Quellen-Zeile
  const cloudBox = document.getElementById('cloud-shortcuts') || container;
  if (cloudBox !== container) cloudBox.innerHTML = '';

  const driveLocs = [];
  const pcFolderLocs = [];
  // Laufwerk von Google Drive (z. B. G:) nicht doppelt als normales Laufwerk anzeigen
  const gdriveRaw = (state.onedriveInfo?.gdrive?.path || state.systemLocations?.find(l => l.id === 'gdrive')?.path || '');
  const gdriveLetter = /^[A-Za-z]:/.test(gdriveRaw) ? gdriveRaw.slice(0, 2).toUpperCase() : '';
  (state.systemLocations || []).forEach(loc => {
    if (loc.id.startsWith('onedrive') || loc.id === 'transfer_hub' || loc.id === 'icloud_drive' || loc.id === 'gdrive') return;
    if (loc.id === 'c_drive' || loc.id.startsWith('drive_')) {
      if (gdriveLetter && String(loc.path || '').slice(0, 2).toUpperCase() === gdriveLetter) return;
      driveLocs.push(loc);
    } else {
      pcFolderLocs.push(loc);
    }
  });

  // 1a. Alle lokalen Laufwerke + PC-Ordner nach Laufwerksbuchstabe gruppieren (zuerst C: komplett, dann D:, ...)
  const getDriveKey = (p) => {
    const m = /^([A-Za-z]):/.exec(String(p || '').trim());
    return m ? `${m[1].toUpperCase()}:` : '';
  };
  const driveKeys = Array.from(new Set(
    [...driveLocs, ...pcFolderLocs].map(l => getDriveKey(l.path))
  )).sort((a, b) => {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    return a.localeCompare(b);
  });

  driveKeys.forEach((dk, dkIdx) => {
    if (dkIdx > 0) {
      const brk = document.createElement('span');
      brk.className = 'dsm-drive-break';
      brk.setAttribute('aria-hidden', 'true');
      container.appendChild(brk);
    }
    driveLocs.filter(l => getDriveKey(l.path) === dk).forEach(loc => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'loc-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition';
      btn.setAttribute('data-loc-path', loc.path || '');
      btn.setAttribute('data-loc-kind', 'drive');
      btn.innerHTML = `<i class="fa-solid fa-hard-drive text-slate-400"></i><span>${loc.name}</span>`;
      btn.onclick = () => setLocation(loc.path, false);
      container.appendChild(btn);
    });
    pcFolderLocs.filter(l => getDriveKey(l.path) === dk).forEach(loc => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'loc-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition';
      btn.setAttribute('data-loc-path', loc.path || '');
      btn.setAttribute('data-loc-kind', 'folder');
      let iconHtml = '<i class="fa-solid fa-folder text-blue-400"></i>';
      if (loc.icon === 'download') iconHtml = '<i class="fa-solid fa-download text-emerald-400"></i>';
      if (loc.icon === 'monitor') iconHtml = '<i class="fa-solid fa-desktop text-blue-400"></i>';
      if (loc.icon === 'image') iconHtml = '<i class="fa-solid fa-image text-purple-400"></i>';
      if (loc.icon === 'music') iconHtml = '<i class="fa-solid fa-music text-pink-400"></i>';

      btn.innerHTML = `${iconHtml}<span>${loc.name}</span>`;
      btn.onclick = () => setLocation(loc.path, false);
      container.appendChild(btn);
    });
  });

  // 1b. Dynamischer USB_Stick Schnell-Button direkt nach den lokalen Laufwerken
  if (state.usbStickDir) {
    const driveLabel = state.usbStickDir.slice(0, 2);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'loc-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-cyan-950/60 hover:bg-cyan-900/60 text-cyan-300 border border-cyan-700/80 transition shadow-sm';
    btn.setAttribute('data-loc-path', state.usbStickDir);
    btn.setAttribute('data-loc-kind', 'folder');
    btn.title = `USB-Stick Datenordner (${state.usbStickDir}) – erkennt Laufwerksbuchstaben automatisch`;
    btn.innerHTML = `<i class="fa-solid fa-hard-drive text-cyan-400"></i><span>USB_Stick (${driveLabel})</span>`;
    btn.onclick = async () => {
      await refreshUsbStickShortcut();
      setLocation(state.usbStickDir || `${driveLabel}\\USB_Stick`, false);
    };
    container.appendChild(btn);
  }

  // 2. Netzwerk-Pfade
  (state.networkPaths || []).forEach(net => {
    const wrap = document.createElement('div');
    wrap.className = 'loc-chip-wrap inline-flex items-center rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700/80 transition p-0.5 shadow-sm group';
    wrap.setAttribute('data-loc-path', net.path || '');
    wrap.setAttribute('data-loc-kind', 'network');
    wrap.innerHTML = `
      <button type="button" class="flex items-center gap-1 px-2 py-0.5 text-xs font-semibold text-slate-200 hover:text-white transition" title="${net.path}">
        <i class="fa-solid fa-network-wired text-emerald-400 text-[11px]"></i>
        <span>${net.name}</span>
      </button>
      <button type="button" class="px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-red-400 hover:bg-red-500/20 rounded transition" title="Diesen Netzwerkpfad löschen">
        <i class="fa-solid fa-xmark"></i>
      </button>
    `;
    wrap.querySelector('button:first-child').onclick = () => setLocation(net.path, false);
    wrap.querySelector('button:last-child').onclick = (e) => deleteNetworkPath(net.id, net.name, e);
    container.appendChild(wrap);
  });

  // 3. Alles in Cloud (OneDrive Privat, OneDrive Geschäft, iCloud Drive, Google Drive)
  const odPers = state.onedriveInfo?.personal;
  if (odPers && odPers.exists) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'loc-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-950/60 hover:bg-sky-900/60 text-sky-300 border border-sky-800/80 transition';
    btn.setAttribute('data-loc-path', odPers.path || '');
    btn.setAttribute('data-loc-kind', 'cloud');
    btn.title = 'Privates OneDrive';
    btn.innerHTML = `<i class="fa-solid fa-cloud text-sky-400"></i><span>OneDrive Privat</span>`;
    btn.onclick = () => setLocation(odPers.path, 'personal');
    cloudBox.appendChild(btn);
  }

  const odBiz = state.onedriveInfo?.business;
  const bizPath = odBiz?.path || '';
  const bizWrapper = document.createElement('div');
  bizWrapper.className = 'loc-chip-wrap dsm-cloud-chip inline-flex items-center rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700/80 transition p-0.5';
  bizWrapper.setAttribute('data-loc-path', odBiz?.exists ? bizPath : '');
  bizWrapper.setAttribute('data-loc-kind', 'cloud');
  bizWrapper.innerHTML = `
    <button type="button" class="flex items-center gap-1.5 px-2 py-0.5 text-xs font-semibold text-slate-200 hover:text-white transition" title="Geschäftliches OneDrive">
      <i class="fa-solid fa-building text-purple-400"></i>
      <span>OneDrive Geschäft</span>
    </button>
    <button type="button" onclick="openOneDriveSettingsModal()" class="px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-white hover:bg-slate-700/70 rounded transition" title="Geschäftlichen Pfad anpassen">
      <i class="fa-solid fa-gear"></i>
    </button>
  `;
  bizWrapper.querySelector('button').onclick = () => {
    if (odBiz?.exists) {
      setLocation(bizPath, 'business');
    } else {
      showToast('☁️ OneDrive Geschäft ist auf diesem PC noch nicht eingerichtet — Anmeldung siehe Fenster.', 'info');
      openOneDriveSettingsModal();
    }
  };
  cloudBox.appendChild(bizWrapper);

  const icloud = state.onedriveInfo?.icloud || state.systemLocations?.find(l => l.id === 'icloud_drive');
  if (icloud && icloud.exists) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'loc-btn flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-950/60 hover:bg-sky-900/60 text-sky-300 border border-sky-800/80 transition';
    btn.setAttribute('data-loc-path', icloud.path || '');
    btn.setAttribute('data-loc-kind', 'cloud');
    btn.title = 'iCloud Drive durchsuchen (Apple)';
    btn.innerHTML = `<i class="fa-brands fa-apple text-sky-300 text-sm"></i><span>iCloud Drive</span>`;
    btn.onclick = () => setLocation(icloud.path, 'icloud');
    cloudBox.appendChild(btn);
  }

  const gdrive = state.onedriveInfo?.gdrive || state.systemLocations?.find(l => l.id === 'gdrive');
  const gdriveWrapper = document.createElement('div');
  gdriveWrapper.className = 'loc-chip-wrap dsm-cloud-chip inline-flex items-center rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700/80 transition p-0.5 group';
  if (gdrive?.path) gdriveWrapper.setAttribute('data-loc-path', gdrive.path);
  gdriveWrapper.setAttribute('data-loc-kind', 'cloud');
  gdriveWrapper.innerHTML = `
    <button type="button" class="flex items-center gap-1.5 px-2 py-0.5 text-xs font-semibold text-slate-200 hover:text-white transition" title="${gdrive?.exists ? 'Google Drive durchsuchen: ' + gdrive.path : 'Google Drive Pfad einrichten'}">
      <i class="fa-brands fa-google-drive text-emerald-400"></i>
      <span>Google Drive</span>
    </button>
    <button type="button" onclick="openGdriveSettingsModal()" class="px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-white hover:bg-slate-700/70 rounded transition" title="Google Drive Pfad anpassen">
      <i class="fa-solid fa-gear"></i>
    </button>
  `;
  gdriveWrapper.querySelector('button').onclick = () => {
    if (gdrive?.exists) {
      setLocation(gdrive.path, 'gdrive');
    } else {
      openGdriveSettingsModal();
    }
  };
  cloudBox.appendChild(gdriveWrapper);

  // 4. Gemeinsame Favoriten-Leiste (Ordner-Favoriten + gespeicherte Suchen an EINEM Ort!)
  renderUnifiedFavorites();
  syncActiveLocationUI();
}

// Rendert ALLE Favoriten (Ordner-Favoriten UND gespeicherte Suchen) gebündelt in EINER Zeile!
function renderUnifiedFavorites() {
  const row = document.getElementById('unified-favorites-row');
  const list = document.getElementById('unified-favorites-list');
  if (!row || !list) return;

  list.innerHTML = '';

  const visibleFavs = (state.savedPaths || []).filter(
    fav => !(fav.id === 'fav_d_doc' && (state.systemLocations || []).some(l => l.id === 'd_documents'))
  );
  const savedSearches = state.savedSearches || [];

  if (visibleFavs.length === 0 && savedSearches.length === 0) {
    row.classList.add('hidden');
    return;
  }
  row.classList.remove('hidden');

  // 1) Ordner-Favoriten (1 Klick -> öffnet sofort diesen Ordner!)
  visibleFavs.forEach(fav => {
    const wrap = document.createElement('div');
    wrap.className = 'loc-chip-wrap fav-chip-folder inline-flex items-center rounded-lg border border-amber-500/50 bg-amber-950/40 p-0.5 shadow-sm group';
    wrap.setAttribute('data-loc-path', fav.path || '');
    wrap.setAttribute('data-loc-kind', 'fav');
    wrap.innerHTML = `
      <button type="button" class="flex items-center gap-1.5 px-2 py-0.5 text-xs font-bold text-amber-300 hover:text-white transition" title="Ordner-Favorit öffnen: ${escapeHtml(toGermanDisplayPath(fav.path))}">
        <i class="fa-solid fa-folder text-amber-400 text-[11px]"></i>
        <span>${escapeHtml(fav.name)}</span>
      </button>
      <button type="button" class="px-1.5 py-0.5 text-[11px] text-amber-400 hover:text-red-400 hover:bg-red-500/20 rounded transition" title="Diesen Ordner-Favorit löschen">
        <i class="fa-solid fa-xmark"></i>
      </button>
    `;
    wrap.querySelector('button:first-child').onclick = () => setLocation(fav.path, false, { scrollToResults: true });
    wrap.querySelector('button:last-child').onclick = (e) => deleteCustomPath(fav.id, fav.name, e);
    list.appendChild(wrap);
  });

  // 2) Gespeicherte Suchen (1 Klick -> Suchbegriff + Filter + Ordner sofort ausführen!)
  savedSearches.forEach(item => {
    const catLabel = getCategoryBadgeLabel(item.category);
    const scopeLabel = getScopeBadgeLabel(item.directory, item.scope);
    const chip = document.createElement('div');
    chip.className = 'loc-chip-wrap fav-chip-search inline-flex items-center rounded-lg border border-indigo-500/45 bg-indigo-950/40 hover:bg-indigo-900/45 p-0.5 shadow-sm transition overflow-hidden';

    const btnRun = document.createElement('button');
    btnRun.type = 'button';
    btnRun.className = 'flex items-center gap-1.5 px-2 py-0.5 text-xs font-semibold text-indigo-200 hover:text-white transition';
    btnRun.title = `Gespeicherte Suche starten: „${item.query}“${item.directory ? ' in ' + item.directory : ''}`;
    btnRun.innerHTML = `<i class="fa-solid fa-magnifying-glass text-indigo-400 text-[10px]"></i><span>${escapeHtml(item.name || item.query)}</span>` +
      (scopeLabel ? `<span class="text-[10px] px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 font-semibold">${escapeHtml(scopeLabel)}</span>` : '') +
      (catLabel ? `<span class="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 font-bold">${escapeHtml(catLabel)}</span>` : '');
    btnRun.onclick = () => applySavedOrHistorySearch(item.query, item.category || 'all', item.directory || '', item.scope || '', { scrollToResults: true });

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'px-1.5 py-0.5 text-[11px] text-indigo-300/80 hover:text-red-400 hover:bg-red-500/20 rounded transition';
    btnDel.title = 'Gespeicherte Suche entfernen';
    btnDel.innerHTML = '<i class="fa-solid fa-xmark"></i>';
    btnDel.onclick = (e) => {
      e.stopPropagation();
      deleteSavedSearch(item.id);
    };

    chip.appendChild(btnRun);
    chip.appendChild(btnDel);
    list.appendChild(chip);
  });

  syncActiveLocationUI();
}

// Netzwerk-Freigaben Modal Funktionen
function openAddNetworkModal() {
  document.getElementById('modal-add-network-path').classList.remove('hidden');
  setTimeout(() => document.getElementById('net-path-name').focus(), 100);
}

function closeAddNetworkModal() {
  document.getElementById('modal-add-network-path').classList.add('hidden');
}

async function submitAddNetworkPath() {
  const name = document.getElementById('net-path-name').value.trim();
  const dirPath = document.getElementById('net-path-dir').value.trim();

  if (!dirPath) {
    showToast('Bitte einen Netzwerk-Pfad eingeben', 'error');
    return;
  }

  try {
    const res = await fetch('/api/add-network-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name || dirPath, path: dirPath })
    });
    const d = await res.json();
    if (d.success) {
      state.networkPaths = d.network_paths || [];
      renderLocationShortcuts();
      showToast(`🌐 Netzwerk-Pfad "${name || dirPath}" gespeichert!`, 'success');
      closeAddNetworkModal();
    } else {
      showToast(d.error || 'Fehler beim Speichern', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function deleteNetworkPath(pathId, name, event) {
  if (event) event.stopPropagation();
  const confirmed = await showConfirmDialog({
    title: 'Netzwerkpfad entfernen',
    message: `Soll der Netzwerkpfad "${name}" wirklich aus den Favoriten entfernt werden?`,
    confirmText: 'Entfernen',
    cancelText: 'Abbrechen',
    type: 'warning'
  });
  if (!confirmed) return;

  try {
    const res = await fetch('/api/delete-network-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: pathId })
    });
    const d = await res.json();
    if (d.success) {
      state.networkPaths = d.network_paths || [];
      renderLocationShortcuts();
      showToast('Netzwerk-Pfad entfernt.', 'info');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

function _sanitizePathClient(raw) {
  let s = String(raw || '').trim().replace(/^["']+|["']+$/g, '');
  if (!s) return '';
  const re = /[A-Za-z]:[\\/]/g;
  const matches = [];
  let m;
  while ((m = re.exec(s)) !== null) matches.push(m.index);
  if (matches.length >= 2) {
    return s.slice(matches[matches.length - 1]).trim();
  }
  if (matches.length === 1 && matches[0] > 0) {
    return s.slice(matches[0]).trim();
  }
  return s;
}

function _isScopePlaceholderPath(raw) {
  const low = String(raw || '').trim().toLowerCase();
  return !low || [
    'onedrive (privat & geschäft)',
    'dieser pc',
    'ganzer pc',
    'alle laufwerke',
    'nur netzwerk',
    'netzwerk',
    'auf meinem iphone',
    'nur iphone',
    'onedrive_all',
    'this_pc'
  ].includes(low);
}

function _suggestFavoriteName(dirPath) {
  const clean = _sanitizePathClient(dirPath).replace(/[\\/]+$/, '');
  if (!clean) return '';
  const low = clean.toLowerCase();
  const od = state.onedriveInfo || {};
  const cloudRoots = [
    ['OneDrive Geschäft', od.business?.path],
    ['OneDrive', od.personal?.path || state.onedrivePath],
    ['iCloud Drive', od.icloud?.path],
    ['Google Drive', od.gdrive?.path]
  ];
  for (const [label, rootPath] of cloudRoots) {
    if (!rootPath) continue;
    const rClean = String(rootPath).replace(/[\\/]+$/, '');
    const rLow = rClean.toLowerCase();
    if (low === rLow) return label;
    if (low.startsWith(rLow + '\\')) {
      const rel = clean.slice(rClean.length + 1).replace(/^[\\/]+/, '');
      return rel ? `${label} \\ ${rel}` : label;
    }
  }
  // Fallback-Erkennung für typische Cloud-Ordnernamen
  const odIdx = low.indexOf('\\onedrive\\');
  if (odIdx >= 0) {
    const rel = clean.slice(odIdx + '\\onedrive\\'.length);
    return rel ? `OneDrive \\ ${rel}` : 'OneDrive';
  }
  const icIdx = low.indexOf('\\iclouddrive\\');
  if (icIdx >= 0) {
    const rel = clean.slice(icIdx + '\\iclouddrive\\'.length);
    return rel ? `iCloud Drive \\ ${rel}` : 'iCloud Drive';
  }
  const parts = clean.split('\\').filter(Boolean);
  let nameSuggest = parts[parts.length - 1] || clean;
  if (nameSuggest.toLowerCase() === 'documents') {
    nameSuggest = 'Dokumente';
  }
  const drv = clean.match(/^([A-Za-z]:)/);
  if (drv && !nameSuggest.endsWith(`(${drv[1].toUpperCase()})`)) {
    nameSuggest += ` (${drv[1].toUpperCase()})`;
  }
  return nameSuggest;
}

const DSM_QUICK_FAV_STORAGE_KEY = 'dsm_quick_folder_favs_v1';
let _dsmQuickFolderFavs = (() => {
  try {
    const raw = localStorage.getItem(DSM_QUICK_FAV_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (Array.isArray(arr)) return new Set(arr.map(p => String(p || '').trim().replace(/[\\/]+$/, '').toLowerCase()).filter(Boolean));
  } catch (_) {}
  return new Set();
})();

function _dsmNormQuickFavKey(dirPath) {
  return String(dirPath || '').trim().replace(/[\\/]+$/, '').toLowerCase();
}

function _dsmIsQuickFolderFav(dirPath) {
  const k = _dsmNormQuickFavKey(dirPath);
  return Boolean(k && _dsmQuickFolderFavs.has(k));
}

function _dsmPersistQuickFolderFavs() {
  const list = Array.from(_dsmQuickFolderFavs);
  try { localStorage.setItem(DSM_QUICK_FAV_STORAGE_KEY, JSON.stringify(list)); } catch (_) {}
  fetch('/api/quick-favorites', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ favorites: list })
  }).catch(() => {});
}

async function _dsmLoadQuickFolderFavsFromBackend() {
  try {
    const res = await fetch('/api/quick-favorites');
    if (!res.ok) return;
    const data = await res.json();
    if (data && Array.isArray(data.favorites)) {
      _dsmQuickFolderFavs = new Set(data.favorites.map(_dsmNormQuickFavKey).filter(Boolean));
      try { localStorage.setItem(DSM_QUICK_FAV_STORAGE_KEY, JSON.stringify(Array.from(_dsmQuickFolderFavs))); } catch (_) {}
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
      if (state.currentFiles && state.currentFiles.length > 0 && typeof renderResults === 'function') renderResults();
    }
  } catch (_) {}
}

function dsmGetSelectedSubfolderPaths() {
  const rows = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : [];
  const out = [];
  const seen = new Set();
  rows.forEach(r => {
    if (!r || !r.path) return;
    const isSub = Boolean(r._isVirtualFolder || r.is_dir);
    if (!isSub) return;
    const selected = r._isVirtualFolder
      ? (typeof dsmIsFolderFullySelected === 'function' && dsmIsFolderFullySelected(r.path))
      : state.selectedFilePaths.has(r.path);
    if (selected) {
      const k = _dsmNormQuickFavKey(r.path);
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push({ path: r.path, name: r.name || r.path.split('\\').pop() || 'Ordner' });
      }
    }
  });
  return out;
}

function _dsmSyncTopFavBtnState() {
  const btnFavTop = document.getElementById('btn-nav-save-fav');
  if (!btnFavTop) return;
  const lblSpan = btnFavTop.querySelector('span');
  const iconEl = btnFavTop.querySelector('i');
  btnFavTop.classList.remove('active', 'dsm-fav-add', 'dsm-fav-remove');
  if (lblSpan) lblSpan.textContent = 'Favorit';
  if (iconEl) iconEl.className = 'fa-solid fa-star text-amber-400';
  btnFavTop.title = 'Aktuellen Ordner als Favorit oben im Suchbereich speichern';
}

function _dsmSyncSelectAllCheckbox() {
  const cb = document.getElementById('select-all-checkbox');
  if (!cb) return;
  const scopeFiles = (typeof _dsmGetFilesInScope === 'function' && _dsmNav && _dsmNav.curDir)
    ? _dsmGetFilesInScope(_dsmNav.curDir, true)
    : (state.currentFiles || []);
  cb.checked = scopeFiles.length > 0 && scopeFiles.every(f => state.selectedFilePaths.has(f.path));
}

function _dsmKeepRowAnchored(anchorRow, prevTop) {
  if (!anchorRow || prevTop === null || !anchorRow.isConnected) return;
  const nextTop = anchorRow.getBoundingClientRect().top;
  const dy = nextTop - prevTop;
  if (Math.abs(dy) <= 1) return;
  const scrollBox = document.getElementById('results-table-scroll');
  if (scrollBox && scrollBox.scrollHeight > scrollBox.clientHeight + 2) {
    const before = scrollBox.scrollTop;
    scrollBox.scrollTop = Math.max(0, before + dy);
    const applied = scrollBox.scrollTop - before;
    const rem = dy - applied;
    if (Math.abs(rem) > 1 && (window.scrollY || 0) + rem >= 0) {
      try { window.scrollBy(0, rem); } catch (_) {}
    }
  } else if ((window.scrollY || 0) + dy >= 0) {
    try { window.scrollBy(0, dy); } catch (_) {}
  }
}

function _dsmSyncQuickFavIconsInPlace() {
  document.querySelectorAll('#results-tbody button[data-quick-fav-path]').forEach(btn => {
    const p = btn.getAttribute('data-quick-fav-path') || '';
    const isFav = _dsmIsQuickFolderFav(p);
    btn.className = `p-1.5 rounded-lg ${isFav ? 'text-amber-400 hover:bg-amber-500/20' : 'text-slate-400 hover:text-amber-400 hover:bg-amber-500/15'} transition`;
    btn.title = isFav ? 'Aus Schnellauswahl-Favoriten entfernen' : 'Als Favorit in die Schnellauswahl oben eintragen';
    const ic = btn.querySelector('i');
    if (ic) ic.className = `${isFav ? 'fa-solid' : 'fa-regular'} fa-star text-xs`;
  });
}

function dsmToggleQuickFolderFavorite(dirPath, displayName = '', triggerEl = null) {
  const k = _dsmNormQuickFavKey(dirPath);
  if (!k) return;
  const anchorRow = triggerEl ? triggerEl.closest('tr') : null;
  const prevTop = anchorRow ? anchorRow.getBoundingClientRect().top : null;
  const label = displayName || String(dirPath).split('\\').filter(Boolean).pop() || 'Ordner';
  if (_dsmQuickFolderFavs.has(k)) {
    _dsmQuickFolderFavs.delete(k);
    showToast(`☆ „${label}“ aus der Schnellauswahl entfernt.`, 'info');
  } else {
    _dsmQuickFolderFavs.add(k);
    showToast(`★ „${label}“ als Favorit in der Schnellauswahl eingetragen.`, 'success');
  }
  _dsmPersistQuickFolderFavs();
  _dsmSyncQuickFavIconsInPlace();
  if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
  if (typeof dsmRenderMediaBanner === 'function') dsmRenderMediaBanner();
  _dsmKeepRowAnchored(anchorRow, prevTop);
}

function dsmToggleSelectedSubfoldersAsQuickFav(explicitList = null) {
  const items = Array.isArray(explicitList) ? explicitList : dsmGetSelectedSubfolderPaths();
  if (!items.length) {
    showToast('Bitte zuerst ein oder mehrere Alben / Ordner anhaken.', 'info');
    return;
  }
  const allAlreadyFav = items.every(it => _dsmIsQuickFolderFav(it.path));
  items.forEach(it => {
    const k = _dsmNormQuickFavKey(it.path);
    if (!k) return;
    if (allAlreadyFav) _dsmQuickFolderFavs.delete(k);
    else _dsmQuickFolderFavs.add(k);
  });
  _dsmPersistQuickFolderFavs();
  const word = items.length === 1 ? `„${items[0].name}“` : `${items.length} Ordner`;
  showToast(
    allAlreadyFav
      ? `☆ ${word} aus der Schnellauswahl entfernt.`
      : `★ ${word} als Favorit in der Schnellauswahl eingetragen.`,
    allAlreadyFav ? 'info' : 'success'
  );
  _dsmSyncQuickFavIconsInPlace();
  if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
  if (typeof dsmRenderMediaBanner === 'function') dsmRenderMediaBanner();
}

function dsmSaveCurrentDirAsFavorite() {
  const navDir = typeof _dsmNormPath === 'function' ? _dsmNormPath(_dsmNav.curDir) : '';
  const targetDir = document.getElementById('target-directory')?.value.trim() || '';
  const curDir = navDir || (!_isScopePlaceholderPath(targetDir) ? _normalizeUserFsPath(targetDir) : '');
  if (!curDir) {
    showToast('Bitte zuerst einen konkreten Ordner wählen (z. B. Laufwerk oder Unterordner).', 'info');
    return;
  }
  openSavePathModal(curDir);
}

function openSavePathModal(overridePath) {
  let cur = overridePath ? String(overridePath).trim() : (document.getElementById('target-directory')?.value.trim() || '');
  const explorerDir = (typeof _dsmNormPath === 'function' && _dsmNav && _dsmNav.curDir) ? _dsmNormPath(_dsmNav.curDir) : '';
  if (!overridePath) {
    cur = _sanitizePathClient(cur);
    if (_isScopePlaceholderPath(cur) && explorerDir) {
      cur = explorerDir;
    } else if (explorerDir && cur && explorerDir.toLowerCase().startsWith(cur.replace(/[\\/]+$/, '').toLowerCase() + '\\')) {
      // Wenn im Explorer tiefer navigiert wurde (z. B. OneDrive -> 1_Music), diesen konkreten Ordner vorschlagen
      cur = explorerDir;
    }
  } else {
    cur = _sanitizePathClient(cur);
  }
  if (_isScopePlaceholderPath(cur)) cur = '';

  document.getElementById('save-path-dir').value = cur;
  document.getElementById('save-path-name').value = _suggestFavoriteName(cur);
  document.getElementById('modal-save-custom-path').classList.remove('hidden');
  setTimeout(() => document.getElementById('save-path-name').focus(), 100);
}

function closeSavePathModal() {
  document.getElementById('modal-save-custom-path').classList.add('hidden');
}

async function submitSaveCustomPath() {
  const rawDir = document.getElementById('save-path-dir').value.trim();
  const dirPath = _sanitizePathClient(rawDir);
  const name = document.getElementById('save-path-name').value.trim() || _suggestFavoriteName(dirPath);

  if (!dirPath || _isScopePlaceholderPath(dirPath)) {
    showToast('Bitte einen konkreten Ordnerpfad angeben (z. B. C:\\Users\\01\\OneDrive\\1_Music).', 'error');
    return;
  }

  if (isRemoteClient()) {
    const cur = _remoteReadList(REMOTE_FAV_PATHS_KEY);
    const normLow = dirPath.replace(/[\\/]+$/, '').toLowerCase();
    const filtered = cur.filter(p => String(p.path || '').replace(/[\\/]+$/, '').toLowerCase() !== normLow);
    filtered.push({
      id: 'rp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: name || dirPath,
      path: dirPath
    });
    _remoteWriteList(REMOTE_FAV_PATHS_KEY, filtered);
    state.savedPaths = filtered;
    renderLocationShortcuts();
    showToast(`⭐ Suchpfad "${name || dirPath}" auf diesem Gerät als Favorit gespeichert!`, 'success');
    closeSavePathModal();
    return;
  }

  try {
    const res = await fetch('/api/save-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name || dirPath, path: dirPath })
    });
    const d = await res.json();
    if (d.success) {
      state.savedPaths = d.saved_paths || [];
      renderLocationShortcuts();
      showToast(`⭐ Suchpfad "${name || dirPath}" als Favorit gespeichert!`, 'success');
      closeSavePathModal();
    } else {
      showToast(d.error || 'Fehler beim Speichern', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function deleteCustomPath(pathId, name, event) {
  if (event) event.stopPropagation();
  const confirmed = await showConfirmDialog({
    title: 'Suchpfad-Favorit entfernen',
    message: `Soll der gespeicherte Suchpfad "${name}" aus den Schnell-Buttons entfernt werden?`,
    confirmText: 'Entfernen',
    cancelText: 'Abbrechen',
    type: 'warning'
  });
  if (!confirmed) return;

  if (isRemoteClient()) {
    const next = _remoteReadList(REMOTE_FAV_PATHS_KEY).filter(p => p.id !== pathId && p.path !== pathId);
    _remoteWriteList(REMOTE_FAV_PATHS_KEY, next);
    state.savedPaths = next;
    renderLocationShortcuts();
    showToast('Pfad-Favorit auf diesem Gerät entfernt.', 'info');
    return;
  }

  try {
    const res = await fetch('/api/delete-saved-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: pathId })
    });
    const d = await res.json();
    if (d.success) {
      state.savedPaths = d.saved_paths || [];
      renderLocationShortcuts();
      showToast('Pfad-Favorit entfernt.', 'info');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

function deleteSavedPath(pathId, name, event) {
  return deleteCustomPath(pathId, name, event);
}

// ==========================================
// TAB-NAVIGATION
// ==========================================
function switchTab(tabName) {
  state.activeTab = tabName;

  // View Containers
  document.getElementById('view-search').classList.toggle('hidden', tabName !== 'search');
  document.getElementById('view-duplicates').classList.toggle('hidden', tabName !== 'duplicates');
  document.getElementById('view-rename').classList.toggle('hidden', tabName !== 'rename');

  // Nav Buttons
  document.getElementById('tab-search').classList.toggle('active', tabName === 'search');
  document.getElementById('tab-duplicates').classList.toggle('active', tabName === 'duplicates');
  document.getElementById('tab-rename').classList.toggle('active', tabName === 'rename');

  if (tabName === 'duplicates') {
    const activeDir = dsmGetActiveDupDir();
    dsmUpdateDupActiveDirBanner(activeDir);
    // Pfad automatisch aus dem aktuell geöffneten Ordner übernehmen & direkt prüfen, falls Ordner neu ist
    if (activeDir && state._lastDupScannedDir !== activeDir) {
      startDuplicateScanFromCurrentPath();
    }
  }

  if (tabName === 'rename') {
    const activeDir = dsmGetActiveDupDir(false);
    let nextList = [];
    if (state.selectedFilePaths.size > 0) {
      nextList = state.currentFiles.filter(f => state.selectedFilePaths.has(f.path));
    } else if (_dsmNav && _dsmNav.curDir && typeof _dsmGetFilesInScope === 'function') {
      nextList = _dsmGetFilesInScope(_dsmNav.curDir, _dsmNav.allLevels);
    }
    if (!nextList.length) {
      nextList = [...state.currentFiles];
    }
    const dirWrap = document.getElementById('rename-active-dir-badge');
    const dirLbl = document.getElementById('rename-active-dir-label');
    if (dirWrap && dirLbl) {
      if (state.selectedFilePaths.size > 0) {
        dirLbl.textContent = `${nextList.length} ausgewählte Dateien`;
        dirWrap.classList.remove('hidden');
      } else if (activeDir) {
        dirLbl.textContent = toGermanDisplayPath(activeDir);
        dirLbl.title = activeDir;
        dirWrap.classList.remove('hidden');
      } else {
        dirWrap.classList.add('hidden');
      }
    }
    if (nextList.length > 0) {
      state.renameFiles = nextList;
      const cntEl = document.getElementById('rename-selected-count');
      if (cntEl) cntEl.textContent = state.renameFiles.length;
      document.getElementById('rename-selection-bar')?.classList.add('hidden');
      updateRenameStudioLabels();
      renderRenameTrimSuggestions();
      renderRenameReplaceSuggestions();
      updateRenamePreview();
    }
  }
}

// ==========================================
// FILTER & SPEICHERORT-LOGIK
// ==========================================
function _getSelectedCategoriesList() {
  if (!(state.selectedCategories instanceof Set) || state.selectedCategories.size === 0) {
    const parsed = String(state.currentCategory || 'all').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    state.selectedCategories = new Set(parsed.length ? parsed : ['all']);
  }
  return Array.from(state.selectedCategories);
}

function _syncCategoryPillsUI() {
  const cats = state.selectedCategories instanceof Set ? state.selectedCategories : new Set(['all']);
  document.querySelectorAll('#category-filter-group .cat-pill').forEach(btn => {
    const c = (btn.dataset.cat || '').toLowerCase();
    btn.classList.toggle('active', cats.has(c));
  });
  const hint = document.getElementById('category-filter-hint');
  if (hint) {
    const fileCats = Array.from(cats).filter(c => c !== 'all' && c !== 'folder');
    if (cats.has('folder') && fileCats.length > 0) {
      const catLabels = {
        pdf: 'PDF', word: 'Word', excel: 'Excel', powerpoint: 'PowerPoint', access: 'Access',
        office: 'Office', image: 'Bilder', video: 'Video', audio: 'Audio', email: 'E-Mail',
        archive: 'Archive', setup: 'Program', code: 'Text'
      };
      const names = fileCats.map(c => catLabels[c] || c.toUpperCase()).join(' / ');
      hint.textContent = `Ordner-Filter aktiv: Zeigt nur Ordner, die ${names} enthalten`;
      hint.className = 'text-[11px] font-bold text-blue-500';
    } else {
      hint.textContent = 'Mehrfachauswahl möglich · Tipp: „Ordner“ + z. B. „Audio“ zeigt nur Ordner mit diesem Dateityp';
      hint.className = 'text-[11px] text-slate-400';
    }
  }
}

function _fileMatchesSingleCategory(f, cat) {
  if (!f) return false;
  const ext = (f.ext || '').replace(/^\./, '').toUpperCase();
  switch (cat) {
    case 'all': return true;
    case 'folder': return f.category === 'folder' || ext === 'ORDNER' || Boolean(f.is_dir);
    case 'pdf': return f.category === 'pdf' || ext === 'PDF';
    case 'word': return f.category === 'word' || ['DOCX', 'DOC', 'ODT', 'RTF'].includes(ext);
    case 'excel': return f.category === 'excel' || ['XLSX', 'XLS', 'CSV', 'ODS', 'XLSM'].includes(ext);
    case 'access': return f.category === 'access' || ['ACCDB', 'MDB', 'ACCDE', 'ACCDR'].includes(ext);
    case 'powerpoint': return f.category === 'powerpoint' || ['PPTX', 'PPT', 'PPSX', 'PPS', 'ODP'].includes(ext);
    case 'office': return ['pdf', 'word', 'excel', 'access', 'powerpoint'].includes(f.category) || ['PDF', 'DOCX', 'DOC', 'XLSX', 'XLS', 'CSV', 'ACCDB', 'MDB', 'ACCDE', 'ACCDR', 'PPTX', 'PPT', 'ODT', 'ODS'].includes(ext);
    case 'image': return f.category === 'image' || ['JPG', 'JPEG', 'PNG', 'WEBP', 'GIF', 'BMP', 'SVG', 'HEIC', 'TIFF', 'TIF'].includes(ext);
    case 'video': return f.category === 'video' || ['MP4', 'MKV', 'AVI', 'MOV', 'WMV', 'FLV', 'WEBM', 'M4V', 'MPG', 'MPEG', 'TS', 'M2TS', '3GP', 'VOB'].includes(ext);
    case 'audio': return f.category === 'audio' || ['MP3', 'WAV', 'FLAC', 'M4A', 'M4B', 'AAC', 'OGG', 'WMA', 'OPUS'].includes(ext);
    case 'email': return f.category === 'email' || ['MSG', 'EML', 'PST', 'OST', 'VCF', 'ICS'].includes(ext);
    case 'archive': return f.category === 'archive' || ['ZIP', 'RAR', '7Z', 'TAR', 'GZ'].includes(ext);
    case 'setup': return f.category === 'setup' || ['EXE', 'MSI', 'ISO', 'BAT', 'CMD', 'APPX', 'MSIX'].includes(ext);
    case 'code': return f.category === 'code' || ['TXT', 'SRT', 'VTT', 'SUB', 'NFO', 'CFG', 'INI', 'CONF', 'LOG', 'MD', 'PY', 'JS', 'JSON', 'HTML', 'CSS', 'XML', 'PS1', 'SQL', 'YML', 'YAML'].includes(ext);
    default: return f.category === cat;
  }
}

function applyClientCategoryFilter() {
  const emptyState = document.getElementById('empty-state');
  const tableWrapper = document.getElementById('view-table-wrapper');
  const gridWrapper = document.getElementById('view-grid-wrapper');
  const colWrap = document.getElementById('column-picker-wrap');
  const resultsToolbar = document.getElementById('results-toolbar');

  if (!state.allRawFiles || state.allRawFiles.length === 0) {
    state.currentFiles = [];
    const statCount = document.getElementById('stat-count');
    if (statCount) statCount.textContent = '0';
    const statSize = document.getElementById('stat-size');
    if (statSize) statSize.textContent = '0 B';
    if (emptyState) emptyState.classList.remove('hidden');
    if (tableWrapper) tableWrapper.classList.add('hidden');
    if (gridWrapper) gridWrapper.classList.add('hidden');
    document.getElementById('results-preview-bar')?.classList.add('hidden');
    if (typeof dsmUpdateEmptyStateMessage === 'function') dsmUpdateEmptyStateMessage();
    if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
    return;
  }

  const cats = _getSelectedCategoriesList();
  const hasTypeFolders = state.allRawFiles.some(f => f && f.is_type_folder);
  if (cats.includes('all') || cats.length === 0 || (hasTypeFolders && cats.includes('folder'))) {
    state.currentFiles = [...state.allRawFiles];
  } else {
    state.currentFiles = state.allRawFiles.filter(f => cats.some(c => _fileMatchesSingleCategory(f, c)));
  }

  // Zähler sofort aktualisieren
  const statCount = document.getElementById('stat-count');
  if (statCount) statCount.textContent = state.currentFiles.length;

  const statSize = document.getElementById('stat-size');
  if (statSize) {
    const totalBytes = state.currentFiles.reduce((acc, cur) => acc + (cur.size || 0), 0);
    statSize.textContent = formatBytes(totalBytes);
  }

  if (colWrap) colWrap.classList.toggle('hidden', state.viewMode === 'grid');

  if (state.currentFiles.length === 0) {
    if (emptyState) emptyState.classList.remove('hidden');
    if (tableWrapper) tableWrapper.classList.add('hidden');
    if (gridWrapper) gridWrapper.classList.add('hidden');
    document.getElementById('results-preview-bar')?.classList.add('hidden');
    if (typeof dsmUpdateEmptyStateMessage === 'function') dsmUpdateEmptyStateMessage();
    if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
  } else {
    if (emptyState) emptyState.classList.add('hidden');
    if (resultsToolbar) resultsToolbar.classList.remove('hidden');
    if (typeof dsmInitFolderNavFromResults === 'function') dsmInitFolderNavFromResults();
    applySorting();
    renderResults();
  }
}

function dsmUpdateEmptyStateMessage() {
  const titleEl = document.getElementById('empty-state-title');
  const descEl = document.getElementById('empty-state-desc');
  const actWrap = document.getElementById('empty-state-actions');
  const btnLbl = document.getElementById('btn-empty-reset-filter-lbl');
  if (!titleEl || !descEl) return;

  const rawDir = (typeof _dsmNav !== 'undefined' && _dsmNav.curDir)
    ? _dsmNav.curDir
    : (document.getElementById('target-directory')?.value.trim() || '');
  const displayDir = rawDir === 'THIS_PC'
    ? 'Dieser PC (Alle Laufwerke)'
    : (typeof toGermanDisplayPath === 'function' ? toGermanDisplayPath(rawDir) : rawDir);
  const query = (document.getElementById('search-query')?.value || '').trim();
  const cats = _getSelectedCategoriesList().filter(c => c !== 'all');
  const catLabels = {
    folder: 'Ordner', pdf: 'PDF', word: 'Word', excel: 'Excel', powerpoint: 'PowerPoint',
    access: 'Access', office: 'Office', image: 'Bilder', video: 'Video', audio: 'Audio',
    email: 'E-Mail', archive: 'Archive', setup: 'Program', code: 'Text',
  };
  const catText = cats.map(c => catLabels[c] || c.toUpperCase()).join(' + ');
  const hasFilter = cats.length > 0 || Boolean(query);

  titleEl.textContent = 'Keine Treffer gefunden';
  if (cats.length > 0) {
    const qNote = query ? ` und Suche „${query}“` : '';
    descEl.textContent = `In „${displayDir || 'diesem Bereich'}“ gibt es keine passenden Dateien für den aktiven Filter „${catText}“${qNote}.`;
    if (btnLbl) btnLbl.textContent = `Filter „${catText}“ zurücksetzen („Alle“ anzeigen)`;
  } else if (query) {
    descEl.textContent = `In „${displayDir || 'diesem Bereich'}“ wurden keine Dateien für „${query}“ gefunden.`;
    if (btnLbl) btnLbl.textContent = 'Suchbegriff zurücksetzen (alle Dateien anzeigen)';
  } else {
    descEl.textContent = `In „${displayDir || 'diesem Ordner'}“ wurden keine Dateien gefunden.`;
  }
  if (actWrap) actWrap.classList.toggle('hidden', !hasFilter);
}

function dsmResetFilterToAllFromEmpty() {
  state.selectedCategories = new Set(['all']);
  state.currentCategory = 'all';
  if (typeof _syncCategoryPillsUI === 'function') _syncCategoryPillsUI();
  const qInp = document.getElementById('search-query');
  if (qInp && qInp.value.trim()) qInp.value = '';
  executeSearch();
}

// ==========================================
// FLUENT SCHNELLFILTER (ZEITRAUM, DATUM, GRÖSSE)
// ==========================================
function _formatDateDE(d) {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function _formatDateISO(d) {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${yyyy}-${mm}-${dd}`;
}

function _updateQuickFilterPillsUI() {
  document.querySelectorAll('#fluent-quick-filters [data-zeitraum]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.zeitraum === state.activeTimeframe);
  });
  const minVal = (document.getElementById('filter-min-size')?.value || '').trim().toUpperCase().replace(/\s+/g, ' ');
  document.querySelectorAll('[data-size-preset]').forEach(btn => {
    const p = (btn.dataset.sizePreset || '').trim().toUpperCase();
    btn.classList.toggle('active', minVal !== '' && (minVal === p || state.activeSizePreset === p));
  });
  if (typeof updateQuickFiltersActiveBadge === 'function') updateQuickFiltersActiveBadge();
}

function setQuickTimeframe(key) {
  const fromEl = document.getElementById('filter-date-from');
  const toEl = document.getElementById('filter-date-to');
  const natFrom = document.getElementById('native-date-from');
  const natTo = document.getElementById('native-date-to');

  if (state.activeTimeframe === key) {
    state.activeTimeframe = '';
    if (fromEl) fromEl.value = '';
    if (toEl) toEl.value = '';
    if (natFrom) natFrom.value = '';
    if (natTo) natTo.value = '';
  } else {
    state.activeTimeframe = key;
    const now = new Date();
    let start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (key === 'week') {
      const day = (now.getDay() + 6) % 7; // Montag = 0
      start.setDate(start.getDate() - day);
    } else if (key === 'month') {
      start = new Date(now.getFullYear(), now.getMonth(), 1);
    } else if (key === 'year') {
      start = new Date(now.getFullYear(), 0, 1);
    }
    if (fromEl) fromEl.value = _formatDateDE(start);
    if (toEl) toEl.value = _formatDateDE(now);
    if (natFrom) natFrom.value = _formatDateISO(start);
    if (natTo) natTo.value = _formatDateISO(now);
  }
  _updateQuickFilterPillsUI();
  executeSearch();
}

function openNativeDatePicker(which) {
  const el = document.getElementById(which === 'from' ? 'native-date-from' : 'native-date-to');
  if (!el) return;
  try {
    if (typeof el.showPicker === 'function') {
      el.showPicker();
      return;
    }
  } catch (_e) {}
  el.click();
}

function syncFromNativeDate(which, isoVal) {
  if (!isoVal) return;
  const parts = isoVal.split('-');
  if (parts.length !== 3) return;
  const de = `${parts[2]}.${parts[1]}.${parts[0]}`;
  const target = document.getElementById(which === 'from' ? 'filter-date-from' : 'filter-date-to');
  if (target) target.value = de;
  state.activeTimeframe = '';
  _updateQuickFilterPillsUI();
  executeSearch();
}

function onDateTextChanged() {
  state.activeTimeframe = '';
  _updateQuickFilterPillsUI();
}

function onMinSizeInput() {
  state.activeSizePreset = '';
  _updateQuickFilterPillsUI();
}

function toggleMinSizePreset(preset) {
  const input = document.getElementById('filter-min-size');
  const normP = preset.trim().toUpperCase();
  if (state.activeSizePreset === normP) {
    state.activeSizePreset = '';
    if (input) input.value = '';
  } else {
    state.activeSizePreset = normP;
    if (input) input.value = preset;
  }
  _updateQuickFilterPillsUI();
  executeSearch();
}

function clearAllQuickFilters() {
  state.activeTimeframe = '';
  state.activeSizePreset = '';
  ['filter-date-from', 'filter-date-to', 'native-date-from', 'native-date-to', 'filter-min-size', 'max-size-input', 'custom-extensions'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  _updateQuickFilterPillsUI();
  if (state.allRawFiles && state.allRawFiles.length > 0) {
    executeSearch();
  }
}

function setCategoryFilter(category, btnElement) {
  const prevSearchedCat = state.lastSearchedCategory || 'all';
  if (!(state.selectedCategories instanceof Set)) {
    state.selectedCategories = new Set([state.currentCategory || 'all']);
  }

  const cat = String(category || 'all').toLowerCase();
  if (cat === 'all') {
    state.selectedCategories = new Set(['all']);
  } else {
    state.selectedCategories.delete('all');
    if (state.selectedCategories.has(cat)) {
      state.selectedCategories.delete(cat);
      if (state.selectedCategories.size === 0) {
        state.selectedCategories.add('all');
      }
    } else {
      state.selectedCategories.add(cat);
    }
  }

  const activeList = Array.from(state.selectedCategories);
  state.currentCategory = activeList.includes('all') ? 'all' : activeList.join(',');
  _syncCategoryPillsUI();

  const catLabels = {
    all: 'Alle', folder: 'Ordner', pdf: 'PDF', word: 'Word', excel: 'Excel',
    powerpoint: 'PowerPoint', access: 'Access', office: 'Office', image: 'Bilder',
    video: 'Video', audio: 'Audio', email: 'E-Mail', archive: 'Archive', setup: 'Program', code: 'Text'
  };
  const labelText = activeList.map(c => catLabels[c] || c.toUpperCase()).join(' + ');

  // Wenn vorherige Suche bereits ALLE Dateien (nicht am 3000er-Limit abgeschnitten!) geladen hat -> blitzschnell lokal filtern;
  // bei abgeschnittenem Großordner (z. B. OneDrive, C:, D:) immer direkt am Server mit dem gewählten Dateityp suchen!
  const prevCats = String(prevSearchedCat || 'all').split(',').map(s => s.trim().toLowerCase());
  const needsFolderRescan = activeList.includes('folder') || prevCats.includes('folder');
  if (
    state.allRawFiles
    && state.allRawFiles.length > 0
    && prevSearchedCat === 'all'
    && !state.lastSearchTruncated
    && !needsFolderRescan
  ) {
    applyClientCategoryFilter();
    if (state.currentFiles.length > 0 || state.currentCategory === 'all') {
      showToast(`Filter aktiv: ${labelText} (${state.currentFiles.length} von ${state.allRawFiles.length} Treffern)`, 'info');
      return;
    }
  }
  executeSearch();
}

let _activeSearchController = null;
let _activeSearchSeq = 0;

function cancelActiveSearch() {
  _activeSearchSeq += 1;
  if (_activeSearchController) {
    try { _activeSearchController.abort(); } catch (_) {}
    _activeSearchController = null;
  }
  const spinner = document.getElementById('search-spinner');
  if (spinner) spinner.classList.add('hidden');
  fetch('/api/search/cancel', { method: 'POST' }).catch(() => {});
}

function clearSearchQuery() {
  const inp = document.getElementById('search-query');
  const hadText = Boolean(inp && inp.value.trim());
  if (inp) {
    inp.value = '';
    inp.focus();
  }
  // Wenn gerade ein konkreter Ordner / Ergebnis offen war, sofort wieder den gesamten Ordnerinhalt anzeigen
  const dirVal = document.getElementById('target-directory')?.value.trim() || '';
  if (hadText && ((dirVal && !_isScopePlaceholderPath(dirVal)) || (state.currentFiles && state.currentFiles.length > 0))) {
    executeSearch();
  }
}

let _dsmScrollToResultsAfterSearch = false;

function dsmFocusResultsIntoView(opts = {}) {
  const resetTable = opts.resetTableScroll !== false;
  const scrollBox = document.getElementById('results-table-scroll');
  if (resetTable && scrollBox) scrollBox.scrollTop = 0;
  if (document.body.classList.contains('dsm-ipo-open') || document.documentElement.classList.contains('dsm-preview-fs-active')) return;
  const anchor = document.getElementById('dsm-results-sticky-nav')
    || document.getElementById('explorer-nav-bar')
    || document.getElementById('view-table-wrapper');
  if (!anchor || anchor.classList.contains('hidden')) return;
  const hdr = document.querySelector('header');
  const hdrH = (hdr && getComputedStyle(hdr).position === 'sticky') ? Math.ceil(hdr.getBoundingClientRect().height) : 0;
  const rect = anchor.getBoundingClientRect();
  const targetY = Math.max(0, Math.round((window.scrollY || 0) + rect.top - hdrH - 8));
  try {
    window.scrollTo({ top: targetY, behavior: opts.smooth ? 'smooth' : 'auto' });
  } catch (_) {
    try { window.scrollTo(0, targetY); } catch (_e) {}
  }
}

function setLocation(path, isOneDrive, opts = {}) {
  if (opts && opts.scrollToResults) _dsmScrollToResultsAfterSearch = true;
  const raw = String(path || '').trim();
  const dirInput = document.getElementById('target-directory');

  if (raw === 'THIS_PC' || raw.startsWith('Dieser PC (')) {
    setSearchScope('pc');
    return;
  }
  if (raw === 'NETWORK' || raw.startsWith('Netzwerk (')) {
    setSearchScope('network');
    return;
  }
  if (raw === 'ONEDRIVE_ALL' || raw.startsWith('OneDrive (')) {
    setSearchScope('onedrive');
    return;
  }

  // Konkreter Ordner, Laufwerk, Cloud-Pfad, Netzwerk-Share oder Favorit -> IMMER exakt übernehmen & SOFORT öffnen!
  const cleanPath = _normalizeUserFsPath(raw);
  if (!cleanPath) return;

  if (dirInput) {
    dirInput.value = cleanPath;
  }
  setSearchScope('folder', true);
  if (dirInput) {
    dirInput.value = cleanPath;
  }
  if (typeof _dsmNav !== 'undefined') {
    _dsmNav.curDir = cleanPath;
    _dsmNav.rootDir = cleanPath;
    _dsmNav.allLevels = false;
  }
  syncActiveLocationUI(cleanPath);
  if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();

  executeSearch();
}

function onOneDriveToggleChange() {
  const toggle = document.getElementById('toggle-only-onedrive');
  if (toggle && toggle.checked && state.onedrivePath) {
    document.getElementById('target-directory').value = state.onedrivePath;
  }
  executeSearch();
}

function toggleAdvancedFilters() {
  const filterBox = document.getElementById('advanced-filters');
  const chevron = document.getElementById('adv-chevron');
  const isHidden = filterBox.classList.contains('hidden');
  filterBox.classList.toggle('hidden', !isHidden);
  if (chevron) {
    chevron.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
  }
}

// ==========================================
// DATEISUCHE AUSFÜHREN
// ==========================================
async function executeSearch(opts = {}) {
  const silentRefresh = Boolean(opts && opts.silentRefresh);
  const quietToast = Boolean(opts && opts.quietToast);
  const keepHistory = Boolean(opts && opts.keepHistory);
  const queryInput = document.getElementById('search-query');
  let query = queryInput?.value.trim() || '';
  let directory = document.getElementById('target-directory')?.value.trim() || '';

  // Direkt-Pfad-Erkennung im oberen Suchfeld (z. B. "D:\Plex\Musik" oder "\\NAS\Share") -> direkt als Ordner öffnen!
  if (!silentRefresh && _isDirectFsPathInput(query)) {
    const cleanDir = _normalizeUserFsPath(query);
    if (cleanDir) {
      directory = cleanDir;
      query = '';
      if (queryInput) queryInput.value = '';
      const dirInput = document.getElementById('target-directory');
      if (dirInput) dirInput.value = cleanDir;
      setSearchScope('folder', true);
      if (dirInput) dirInput.value = cleanDir;
      if (typeof _dsmNav !== 'undefined') {
        _dsmNav.curDir = cleanDir;
        _dsmNav.rootDir = cleanDir;
        _dsmNav.allLevels = false;
      }
      syncActiveLocationUI(cleanDir);
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
      showToast(`📂 Ordner geöffnet: ${typeof toGermanDisplayPath === 'function' ? toGermanDisplayPath(cleanDir) : cleanDir}`, 'info');
    }
  }

  const onlyOneDrive = (state.searchScope === 'onedrive') || (document.getElementById('toggle-only-onedrive')?.checked ?? false);
  const customExts = document.getElementById('custom-extensions')?.value.trim() || '';
  const minSizeText = document.getElementById('filter-min-size')?.value.trim() || '';
  const maxSizeText = document.getElementById('max-size-input')?.value.trim() || '';
  const modifiedAfter = document.getElementById('filter-date-from')?.value.trim() || null;
  const modifiedBefore = document.getElementById('filter-date-to')?.value.trim() || null;

  if (!directory) {
    showToast('Bitte ein Suchverzeichnis angeben!', 'error');
    return;
  }

  // Eventuell noch laufende vorherige Suche sofort abbrechen
  if (_activeSearchController) {
    try { _activeSearchController.abort(); } catch (_) {}
  }
  const controller = new AbortController();
  _activeSearchController = controller;
  const mySeq = ++_activeSearchSeq;

  const refreshIcons = [document.getElementById('btn-nav-refresh-icon'), document.getElementById('btn-scope-refresh-icon')].filter(Boolean);
  const refreshBtns = [document.getElementById('btn-nav-refresh'), document.getElementById('btn-scope-refresh')].filter(Boolean);
  const prevSelected = silentRefresh ? new Set(state.selectedFilePaths) : null;

  if (silentRefresh) {
    refreshIcons.forEach(ic => ic.classList.add('fa-spin'));
    refreshBtns.forEach(b => { b.disabled = true; });
  } else {
    // UI Vorbereiten (Loading)
    document.getElementById('remote-offline-notice')?.classList.add('hidden');
    document.getElementById('search-spinner').classList.remove('hidden');
    document.getElementById('empty-state').classList.add('hidden');
    document.getElementById('results-toolbar').classList.add('hidden');
    document.getElementById('results-preview-bar')?.classList.add('hidden');
    document.getElementById('view-table-wrapper').classList.add('hidden');
    document.getElementById('view-grid-wrapper').classList.add('hidden');
    document.getElementById('search-spinner-path').textContent = `Verzeichnis: ${directory}`;
    state.selectedFilePaths.clear();
    updateSelectedCounter();
  }

  // Auf iPhone/iPad: Zuerst blitzschnelle Verbindungsprüfung (<20ms im WLAN, max. 2.2s ohne WLAN),
  // damit „Durchsuche Verzeichnis blitzschnell...“ bei ausgeschaltetem WLAN NIE endlos dreht!
  let remoteWatchdogTimer = null;
  let abortedByOffline = false;
  if (isRemoteClient()) {
    const pcOk = await dsmCheckPcReachable(2200);
    if (mySeq !== _activeSearchSeq) return;
    if (!pcOk) {
      dsmSetRemotePcOnlineState(false, { showNoticeCard: !silentRefresh });
      showToast('⚠ Keine Verbindung zum Heim-PC (kein Heim-WLAN)', 'error');
      refreshIcons.forEach(ic => ic.classList.remove('fa-spin'));
      refreshBtns.forEach(b => { b.disabled = false; });
      return;
    }
    dsmSetRemotePcOnlineState(true, { silent: true });
    // Falls WLAN mitten während einer langen Suche abbricht -> nach spätestens 4s sauber abbrechen
    remoteWatchdogTimer = setInterval(async () => {
      if (mySeq !== _activeSearchSeq) {
        clearInterval(remoteWatchdogTimer);
        return;
      }
      const stillOk = await dsmCheckPcReachable(2200);
      if (!stillOk && mySeq === _activeSearchSeq) {
        abortedByOffline = true;
        clearInterval(remoteWatchdogTimer);
        try { controller.abort(); } catch (_) {}
      }
    }, 4000);
  }

  try {
    const response = await fetch('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        directory: directory,
        scope: state.searchScope || 'pc',
        query: query,
        category: state.currentCategory,
        extensions: customExts,
        min_size_text: minSizeText,
        max_size_text: maxSizeText,
        modified_after: modifiedAfter,
        modified_before: modifiedBefore,
        only_onedrive: onlyOneDrive,
        max_results: 3000
      })
    });
    if (remoteWatchdogTimer) { clearInterval(remoteWatchdogTimer); remoteWatchdogTimer = null; }
    if (isRemoteClient()) dsmSetRemotePcOnlineState(true, { silent: true });

    const data = await response.json();
    if (mySeq !== _activeSearchSeq || data.cancelled) {
      return;
    }
    state.lastSearchedCategory = state.currentCategory || 'all';
    if (isRemoteClient()) {
      if (query && query.trim()) {
        state.searchHistory = _remoteAddSearchHistory(
          query.trim(),
          state.currentCategory || 'all',
          directory || '',
          state.searchScope || 'pc'
        );
      }
      state.savedSearches = _remoteReadList(REMOTE_SAVED_SEARCHES_KEY);
    } else {
      if (data.search_history) state.searchHistory = data.search_history;
      if (data.saved_searches) state.savedSearches = data.saved_searches;
    }
    renderSearchHistoryAndSaved();

    if (silentRefresh && opts.preserveDir !== undefined) {
      _dsmPendingNavPreserve = {
        dir: _dsmNormPath(opts.preserveDir),
        allLevels: Boolean(opts.preserveAllLevels),
        keepHistory: keepHistory,
      };
    } else {
      _dsmPendingNavPreserve = null;
    }

    state.allRawFiles = data.results || [];
    state.lastSearchTruncated = Boolean(
      data.truncated || (state.allRawFiles.length >= (Number(data.max_results) || 3000))
    );
    if (state.currentCategory && state.currentCategory !== 'all') {
      applyClientCategoryFilter();
    } else {
      state.currentFiles = [...state.allRawFiles];
    }

    if (prevSelected) {
      const validSet = new Set(state.currentFiles.map(f => f.path));
      state.selectedFilePaths = new Set([...prevSelected].filter(p => validSet.has(p)));
      updateSelectedCounter();
    }

    // Stats aktualisieren
    document.getElementById('stat-count').textContent = state.currentFiles.length;
    document.getElementById('stat-size').textContent = data.total_size_formatted || '0 B';
    document.getElementById('stat-time').textContent = `${data.elapsed_seconds || 0}s`;

    if (state.currentFiles.length === 0) {
      _dsmPendingNavPreserve = null;
      document.getElementById('view-table-wrapper')?.classList.add('hidden');
      document.getElementById('view-grid-wrapper')?.classList.add('hidden');
      document.getElementById('results-preview-bar')?.classList.add('hidden');
      state.activePreviewPath = '';
      if (state.previewVisible && typeof togglePreviewPane === 'function') togglePreviewPane(false);
      document.getElementById('empty-state').classList.remove('hidden');
      if (typeof dsmUpdateEmptyStateMessage === 'function') dsmUpdateEmptyStateMessage();
      // Explorer-Pfadleiste auch bei 0 Treffern sichtbar halten, damit man Pfad bearbeiten, nach oben wechseln oder aktualisieren kann!
      if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
      syncActiveLocationUI();
    } else {
      document.getElementById('results-toolbar').classList.remove('hidden');
      if (typeof dsmInitFolderNavFromResults === 'function') dsmInitFolderNavFromResults();
      _dsmPendingNavPreserve = null;
      updateStickyHeaderPositions();
      applySorting();
      renderResults();
      syncActiveLocationUI();
      if (_dsmScrollToResultsAfterSearch && !silentRefresh) {
        _dsmScrollToResultsAfterSearch = false;
        requestAnimationFrame(() => dsmFocusResultsIntoView({ resetTableScroll: true, smooth: false }));
      }
      if (silentRefresh && !quietToast) {
        const curName = _dsmNormPath(_dsmNav.curDir).split('\\').filter(Boolean).pop() || 'Ordner';
        const scopeCnt = _dsmGetFilesInScope(_dsmNav.curDir, true).length;
        showToast(`🔄 Ordner „${curName}“ aktualisiert (${scopeCnt} Einträge)`, 'success');
      }
    }
  } catch (err) {
    if (remoteWatchdogTimer) { clearInterval(remoteWatchdogTimer); remoteWatchdogTimer = null; }
    _dsmPendingNavPreserve = null;
    if (abortedByOffline && mySeq === _activeSearchSeq) {
      dsmSetRemotePcOnlineState(false, { showNoticeCard: !silentRefresh });
      showToast('⚠ Verbindung zum Heim-PC unterbrochen (kein Heim-WLAN)', 'error');
      return;
    }
    if (err && err.name === 'AbortError') {
      return;
    }
    if (mySeq !== _activeSearchSeq) {
      return;
    }
    if (isRemoteClient()) {
      const stillOk = await dsmCheckPcReachable(1500);
      if (!stillOk) {
        dsmSetRemotePcOnlineState(false, { showNoticeCard: !silentRefresh });
        showToast('⚠ Keine Verbindung zum Heim-PC (kein Heim-WLAN)', 'error');
        return;
      }
    }
    showToast(`Fehler bei der Suche: ${err.message}`, 'error');
    if (!silentRefresh) document.getElementById('empty-state').classList.remove('hidden');
  } finally {
    if (remoteWatchdogTimer) { clearInterval(remoteWatchdogTimer); remoteWatchdogTimer = null; }
    if (mySeq === _activeSearchSeq) {
      if (_activeSearchController === controller) {
        _activeSearchController = null;
      }
      document.getElementById('search-spinner').classList.add('hidden');
      refreshIcons.forEach(ic => ic.classList.remove('fa-spin'));
      refreshBtns.forEach(b => { b.disabled = false; });
    }
  }
}

// ==========================================
// SUCH-HISTORY & GESPEICHERTE SUCHEN
// ==========================================
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getCategoryBadgeLabel(cat) {
  const map = {
    folder: 'Ordner',
    pdf: 'PDF',
    word: 'Word',
    excel: 'Excel',
    access: 'Access',
    powerpoint: 'PowerPoint',
    office: 'Office',
    image: 'Bilder',
    video: 'Video',
    audio: 'Audio',
    email: 'E-Mail',
    archive: 'Archiv',
    setup: 'Program',
    code: 'Text'
  };
  const parts = String(cat || '').split(',').map(s => s.trim().toLowerCase()).filter(c => c && c !== 'all');
  if (!parts.length) return '';
  const labels = parts.map(c => map[c] || c.toUpperCase());
  return labels.length <= 2 ? labels.join('+') : `${labels[0]}+${labels.length - 1}`;
}

function getScopeBadgeLabel(directory, scope) {
  const sc = String(scope || '').trim().toLowerCase();
  const dir = String(directory || '').trim();
  const low = dir.toLowerCase();
  if (sc === 'onedrive' || low === 'onedrive (privat & geschäft)' || low === 'onedrive_all') {
    return '☁ OneDrive';
  }
  if (sc === 'network' || low.startsWith('netzwerk')) {
    return 'Netzwerk';
  }
  if (dir && !_isScopePlaceholderPath(dir)) {
    const nice = _suggestFavoriteName(dir);
    return nice.length > 22 ? nice.slice(0, 20) + '…' : nice;
  }
  return '';
}

function renderSearchHistoryAndSaved() {
  // Gespeicherte Suchen gebündelt in der EINEN gemeinsamen Favoriten-Leiste rendern
  if (typeof renderUnifiedFavorites === 'function') renderUnifiedFavorites();

  const panel = document.getElementById('search-history-panel');
  const recentRow = document.getElementById('recent-searches-row');
  const recentList = document.getElementById('recent-searches-list');
  if (!panel || !recentRow || !recentList) return;

  const saved = state.savedSearches || [];
  const history = state.searchHistory || [];

  // Letzte Suchen (Such-History — bereits angepinnte Suchen NICHT doppelt anzeigen!)
  recentList.innerHTML = '';
  const unpinnedHistory = history.filter(item => !saved.some(s =>
    (s.query || '').toLowerCase() === (item.query || '').toLowerCase() &&
    (s.category || 'all') === (item.category || 'all') &&
    (s.directory || '').toLowerCase() === (item.directory || '').toLowerCase() &&
    (s.scope || '') === (item.scope || '')
  ));
  if (unpinnedHistory.length > 0) {
    panel.classList.remove('hidden');
    recentRow.classList.remove('hidden');
    unpinnedHistory.slice(0, 12).forEach(item => {
      const catLabel = getCategoryBadgeLabel(item.category);
      const scopeLabel = getScopeBadgeLabel(item.directory, item.scope);

      const chip = document.createElement('div');
      chip.className = 'inline-flex items-center shrink-0 whitespace-nowrap rounded-lg border border-slate-700/80 bg-slate-900/90 hover:bg-slate-800 transition overflow-hidden';

      const btnRun = document.createElement('button');
      btnRun.type = 'button';
      btnRun.className = 'flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-300 hover:text-white transition whitespace-nowrap shrink-0';
      btnRun.title = `Erneut suchen: "${item.query}"${item.directory ? ' in ' + item.directory : ''}`;
      btnRun.innerHTML = `<i class="fa-solid fa-magnifying-glass text-slate-500 text-[10px] shrink-0"></i><span class="whitespace-nowrap shrink-0">${escapeHtml(item.query)}</span>` +
        (scopeLabel ? `<span class="text-[10px] px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 font-semibold whitespace-nowrap shrink-0">${escapeHtml(scopeLabel)}</span>` : '') +
        (catLabel ? `<span class="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 font-semibold whitespace-nowrap shrink-0">${escapeHtml(catLabel)}</span>` : '');
      btnRun.onclick = () => applySavedOrHistorySearch(item.query, item.category || 'all', item.directory || '', item.scope || '', { scrollToResults: true });
      chip.appendChild(btnRun);

      const btnPin = document.createElement('button');
      btnPin.type = 'button';
      btnPin.className = 'px-1.5 py-1 text-[10px] text-slate-500 hover:text-amber-400 hover:bg-amber-950/40 border-l border-slate-800 transition shrink-0';
      btnPin.title = 'In Favoriten anpinnen (bleibt auch bei „Verlauf leeren“ erhalten)';
      btnPin.innerHTML = '<i class="fa-regular fa-star"></i>';
      btnPin.onclick = (e) => {
        e.stopPropagation();
        pinHistorySearch(item.query, item.category || 'all', item.directory || '', item.scope || '');
      };
      chip.appendChild(btnPin);

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'px-1.5 py-1 text-[10px] text-slate-500 hover:text-red-400 hover:bg-red-950/40 border-l border-slate-800 transition shrink-0';
      btnDel.title = 'Aus Such-History entfernen';
      btnDel.innerHTML = '<i class="fa-solid fa-xmark"></i>';
      btnDel.onclick = (e) => {
        e.stopPropagation();
        deleteSearchHistoryItem(item.id);
      };
      chip.appendChild(btnDel);

      recentList.appendChild(chip);
    });
  } else {
    recentRow.classList.add('hidden');
    panel.classList.add('hidden');
  }
}

function applySavedOrHistorySearch(query, category, directory = '', scope = '', opts = {}) {
  if (opts && opts.scrollToResults) _dsmScrollToResultsAfterSearch = true;
  const input = document.getElementById('search-query');
  if (input) input.value = query || '';

  const targetCat = category || 'all';
  const parts = String(targetCat).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  state.selectedCategories = new Set(parts.length ? parts : ['all']);
  state.currentCategory = state.selectedCategories.has('all') ? 'all' : Array.from(state.selectedCategories).join(',');
  _syncCategoryPillsUI();

  // Konkreten gespeicherten Ordner IMMER vor abstraktem Scope (z. B. onedrive) priorisieren!
  const sc = String(scope || '').trim().toLowerCase();
  const dir = String(directory || '').trim();
  const dirInput = document.getElementById('target-directory');
  if (dir && !_isScopePlaceholderPath(dir)) {
    const cleanDir = _normalizeUserFsPath(dir);
    setSearchScope('folder', true);
    if (dirInput) dirInput.value = cleanDir;
    if (typeof _dsmNav !== 'undefined') { _dsmNav.curDir = cleanDir; _dsmNav.rootDir = cleanDir; }
    syncActiveLocationUI(cleanDir);
  } else if (sc === 'onedrive' || dir.toLowerCase() === 'onedrive (privat & geschäft)') {
    setSearchScope('onedrive', true);
  } else if (sc === 'network' || dir.toLowerCase().startsWith('netzwerk')) {
    setSearchScope('network', true);
  } else if (sc === 'pc') {
    setSearchScope('pc', true);
  }

  if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
  executeSearch();
}

async function saveCurrentSearch() {
  const query = document.getElementById('search-query')?.value.trim() || '';
  if (!query) {
    showToast('Bitte zuerst einen Suchbegriff eingeben, um ihn zu speichern!', 'error');
    document.getElementById('search-query')?.focus();
    return;
  }
  const curDir = document.getElementById('target-directory')?.value.trim() || '';
  await pinHistorySearch(query, state.currentCategory || 'all', curDir, state.searchScope || 'pc');
}

async function pinHistorySearch(query, category, directory = '', scope = '') {
  if (isRemoteClient()) {
    const cleanQ = String(query || '').trim();
    if (!cleanQ) return;
    const cur = _remoteReadList(REMOTE_SAVED_SEARCHES_KEY).filter(
      s => !(String(s.query || '').toLowerCase() === cleanQ.toLowerCase()
        && String(s.category || 'all') === String(category || 'all')
        && String(s.directory || '').toLowerCase() === String(directory || '').toLowerCase())
    );
    cur.unshift({
      id: 'rs_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      name: cleanQ,
      query: cleanQ,
      category: category || 'all',
      directory: directory || '',
      scope: scope || ''
    });
    _remoteWriteList(REMOTE_SAVED_SEARCHES_KEY, cur);
    state.savedSearches = cur;
    renderSearchHistoryAndSaved();
    showToast(`⭐ Suche "${cleanQ}" auf diesem Gerät als Favorit gespeichert!`, 'success');
    return;
  }
  try {
    const res = await fetch('/api/save-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: query,
        category: category || 'all',
        directory: directory || '',
        scope: scope || ''
      })
    });
    const d = await res.json();
    if (d.success) {
      state.savedSearches = d.saved_searches || [];
      renderSearchHistoryAndSaved();
      showToast(`⭐ Suche "${query}" dauerhaft gespeichert!`, 'success');
    } else {
      showToast(d.error || 'Suche konnte nicht gespeichert werden', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function deleteSavedSearch(id) {
  if (isRemoteClient()) {
    const next = _remoteReadList(REMOTE_SAVED_SEARCHES_KEY).filter(s => s.id !== id && s.query !== id);
    _remoteWriteList(REMOTE_SAVED_SEARCHES_KEY, next);
    state.savedSearches = next;
    renderSearchHistoryAndSaved();
    showToast('Gespeicherte Suche auf diesem Gerät entfernt.', 'info');
    return;
  }
  try {
    const res = await fetch('/api/delete-saved-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id })
    });
    const d = await res.json();
    if (d.success) {
      state.savedSearches = d.saved_searches || [];
      renderSearchHistoryAndSaved();
      showToast('Gespeicherte Suche entfernt.', 'info');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function deleteSearchHistoryItem(id) {
  if (isRemoteClient()) {
    const next = _remoteReadList(REMOTE_SEARCH_HISTORY_KEY).filter(h => h.id !== id);
    _remoteWriteList(REMOTE_SEARCH_HISTORY_KEY, next);
    state.searchHistory = next;
    renderSearchHistoryAndSaved();
    return;
  }
  try {
    const res = await fetch('/api/delete-search-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id })
    });
    const d = await res.json();
    if (d.success) {
      state.searchHistory = d.search_history || [];
      renderSearchHistoryAndSaved();
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function clearSearchHistory() {
  if (isRemoteClient()) {
    _remoteWriteList(REMOTE_SEARCH_HISTORY_KEY, []);
    state.searchHistory = [];
    renderSearchHistoryAndSaved();
    showToast('Such-History auf diesem Gerät geleert.', 'info');
    return;
  }
  try {
    const res = await fetch('/api/delete-search-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clear_all: true })
    });
    const d = await res.json();
    if (d.success) {
      state.searchHistory = [];
      renderSearchHistoryAndSaved();
      showToast('Such-History geleert.', 'info');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// ==========================================
// ERGEBNISSE RENDERN (TABELLE / KACHELN)
// ==========================================
function setViewMode(mode) {
  state.viewMode = mode;
  const btnTable = document.getElementById('btn-view-table');
  const btnGrid = document.getElementById('btn-view-grid');
  if (btnTable) {
    btnTable.classList.toggle('active', mode === 'table');
    btnTable.classList.toggle('bg-slate-700', mode === 'table');
    btnTable.classList.toggle('text-white', mode === 'table');
    btnTable.classList.toggle('text-slate-400', mode !== 'table');
  }
  if (btnGrid) {
    btnGrid.classList.toggle('active', mode === 'grid');
    btnGrid.classList.toggle('bg-slate-700', mode === 'grid');
    btnGrid.classList.toggle('text-white', mode === 'grid');
    btnGrid.classList.toggle('text-slate-400', mode !== 'grid');
  }
  const colWrap = document.getElementById('column-picker-wrap');
  if (colWrap) colWrap.classList.toggle('hidden', mode === 'grid');
  renderResults();
  requestAnimationFrame(() => {
    if (typeof _dsmScrollToActiveResult === 'function') _dsmScrollToActiveResult();
  });
}

// ==========================================
// DYNAMISCHE TABELLENSPALTEN (VERSCHIEBBAR + BREITE + AUSBLENDBAR WIE DOKUMENTEN-SUCHE PRO WEB)
// ==========================================
const COLUMN_LAYOUT_STORAGE_KEY = 'ds_column_layout_v2';
const DEFAULT_COLUMN_ORDER = [
  'name',
  'ext',
  'folder',
  'size',
  'modified',
  'dup_status',
  'category_label',
  'target_sub',
  'actions'
];
const DEFAULT_HIDDEN_COLS = ['dup_status', 'category_label', 'target_sub'];
const DEFAULT_COLUMN_WIDTHS = {
  name: 310,
  ext: 74,
  size: 102,
  dup_status: 120,
  category_label: 155,
  target_sub: 165,
  modified: 132,
  folder: 270,
  actions: 184
};

const COLUMN_META = {
  name: { label: 'Dateiname', sortKey: 'name', title: 'Nach Dateiname sortieren' },
  ext: { label: 'Typ', sortKey: 'ext', title: 'Nach Dateityp sortieren' },
  size: { label: 'Größe', sortKey: 'size', title: 'Nach Dateigröße sortieren' },
  dup_status: { label: 'Original / Duplikat', sortKey: 'dup_status', title: 'Nach Original / Duplikat sortieren' },
  category_label: { label: 'Erkannte Kategorie', sortKey: 'category_label', title: 'Nach Kategorie sortieren' },
  target_sub: { label: 'Zielordner', sortKey: 'target_sub', title: 'Nach Zielordner sortieren' },
  modified: { label: 'Geändert', sortKey: 'modified', title: 'Nach Änderungsdatum sortieren' },
  folder: { label: 'Ordnerpfad', sortKey: 'folder', title: 'Nach Ordnerpfad sortieren' },
  actions: { label: 'Aktionen', sortKey: null, title: 'Spalte per Ziehen verschieben' }
};

function _getColumnLayout() {
  if (!Array.isArray(state.columnOrder) || state.columnOrder.length !== DEFAULT_COLUMN_ORDER.length) {
    let loadedOrder = null;
    let loadedWidths = null;
    let loadedHidden = null;
    try {
      const raw = localStorage.getItem(COLUMN_LAYOUT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.order) && parsed.order.length === DEFAULT_COLUMN_ORDER.length &&
            DEFAULT_COLUMN_ORDER.every(k => parsed.order.includes(k))) {
          loadedOrder = parsed.order;
        }
        if (parsed.widths && typeof parsed.widths === 'object') {
          loadedWidths = parsed.widths;
        }
        if (Array.isArray(parsed.hidden)) {
          loadedHidden = parsed.hidden;
        }
      }
    } catch (_e) {}
    state.columnOrder = loadedOrder ? [...loadedOrder] : [...DEFAULT_COLUMN_ORDER];
    state.columnWidths = Object.assign({}, DEFAULT_COLUMN_WIDTHS, loadedWidths || {});
    state.hiddenCols = new Set(loadedHidden !== null ? loadedHidden : DEFAULT_HIDDEN_COLS);
  }
  if (!(state.hiddenCols instanceof Set)) {
    state.hiddenCols = new Set(DEFAULT_HIDDEN_COLS);
  }
  const visibleOrder = state.columnOrder.filter(k => !state.hiddenCols.has(k));
  return { order: visibleOrder, allOrder: state.columnOrder, widths: state.columnWidths, hidden: state.hiddenCols };
}

function _saveColumnLayout() {
  try {
    localStorage.setItem(COLUMN_LAYOUT_STORAGE_KEY, JSON.stringify({
      order: state.columnOrder || DEFAULT_COLUMN_ORDER,
      widths: state.columnWidths || DEFAULT_COLUMN_WIDTHS,
      hidden: Array.from(state.hiddenCols || [])
    }));
  } catch (_e) {}
}

function toggleColumnPickerPopover(ev) {
  if (ev) ev.stopPropagation();
  const pop = document.getElementById('column-picker-popover');
  const wrap = document.getElementById('column-picker-wrap');
  if (!pop) return;
  const opening = pop.classList.contains('hidden');
  pop.classList.toggle('hidden', !opening);
  if (opening) {
    renderColumnPickerList();
    // Dynamisch im sichtbaren Bereich halten (nie links oder rechts abgeschnitten, auch auf iPhone Hochkant!)
    pop.style.left = '';
    pop.style.right = '';
    pop.style.maxWidth = `${Math.max(200, window.innerWidth - 20)}px`;
    requestAnimationFrame(() => {
      const r = pop.getBoundingClientRect();
      const wrapR = wrap ? wrap.getBoundingClientRect() : null;
      if (r.left < 10) {
        pop.style.right = 'auto';
        const shift = wrapR ? Math.max(0, 10 - wrapR.left) : 0;
        pop.style.left = `${shift}px`;
      }
      const r2 = pop.getBoundingClientRect();
      if (r2.right > window.innerWidth - 10) {
        pop.style.left = 'auto';
        pop.style.right = '0px';
      }
    });
  }
}

function renderColumnPickerList() {
  const box = document.getElementById('column-picker-list');
  if (!box) return;
  const { allOrder, hidden } = _getColumnLayout();
  box.innerHTML = allOrder.map(k => {
    const meta = COLUMN_META[k] || { label: k };
    const checked = !hidden.has(k);
    const lockName = (k === 'name');
    return `
      <label class="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-blue-500/10 cursor-pointer select-none">
        <input type="checkbox" ${checked ? 'checked' : ''} ${lockName ? 'disabled' : ''} onchange="toggleColumnVisibility('${k}', this.checked)" class="rounded border-slate-600 text-blue-600 cursor-pointer">
        <span class="truncate font-medium">${escapeHtml(meta.label)}</span>
      </label>`;
  }).join('');
}

function toggleColumnVisibility(key, visible) {
  if (key === 'name') return;
  const { hidden } = _getColumnLayout();
  if (visible) hidden.delete(key);
  else hidden.add(key);
  _saveColumnLayout();
  renderResults();
}

function setColumnPreset(mode) {
  _getColumnLayout();
  if (mode === 'all') {
    state.hiddenCols = new Set();
  } else {
    state.hiddenCols = new Set(DEFAULT_HIDDEN_COLS);
  }
  _saveColumnLayout();
  renderColumnPickerList();
  renderResults();
  showToast(mode === 'all' ? 'Alle 9 Spalten (inkl. 7-Ordner) eingeblendet.' : 'Kompakte Übersicht aktiviert.', 'info');
}

const MOBILE_COL_WIDTHS_KEY = 'dsm_mobile_col_widths_v1';
function _getMobileColWidths() {
  try {
    const raw = localStorage.getItem(MOBILE_COL_WIDTHS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (_) {
    return {};
  }
}
function _saveMobileColWidths(map) {
  try {
    localStorage.setItem(MOBILE_COL_WIDTHS_KEY, JSON.stringify(map || {}));
  } catch (_) {}
}

function resetColumnLayout() {
  state.columnOrder = [...DEFAULT_COLUMN_ORDER];
  state.columnWidths = Object.assign({}, DEFAULT_COLUMN_WIDTHS);
  state.hiddenCols = new Set(DEFAULT_HIDDEN_COLS);
  try {
    localStorage.removeItem(COLUMN_LAYOUT_STORAGE_KEY);
    localStorage.removeItem(MOBILE_COL_WIDTHS_KEY);
  } catch (_e) {}
  renderColumnPickerList();
  renderResults();
  showToast('↺ Spalten auf übersichtliches Standard-Layout zurückgesetzt.', 'info');
}

function autoFitColumnWidth(ev, key) {
  if (ev) { ev.preventDefault(); ev.stopPropagation(); }
  const { order, widths } = _getColumnLayout();
  const colIdx = order.indexOf(key);
  if (colIdx < 0) return;
  const tdIndex = colIdx + 2; // 1 = checkbox
  let maxW = 72;
  const th = document.querySelector(`#results-thead th[data-col-key="${key}"]`);
  if (th) maxW = Math.max(maxW, Math.ceil(th.scrollWidth) + 20);
  const rows = document.querySelectorAll(`#results-tbody tr td:nth-child(${tdIndex})`);
  const limit = Math.min(rows.length, 80);
  for (let i = 0; i < limit; i++) {
    const td = rows[i];
    const txtLen = (td.textContent || '').trim().length;
    const est = Math.min(520, Math.max(76, txtLen * 7.2 + 42));
    maxW = Math.max(maxW, Math.ceil(est));
  }
  widths[key] = Math.min(520, Math.max(68, maxW));
  _saveColumnLayout();
  renderTableHeader();
}

function _getEffectiveDisplayColumnOrder() {
  const { order } = _getColumnLayout();
  if (window.innerWidth <= 640) {
    const mobilePreferred = ['name', 'size', 'actions'];
    const filtered = mobilePreferred.filter(k => k === 'name' || k === 'actions' || order.includes(k));
    return filtered.length ? filtered : ['name', 'actions'];
  }
  // Im konkreten Ordner (Pfad steht bereits oben in der Adressleiste!) die redundante Spalte "Ordnerpfad" weglassen
  const inConcreteFolder = Boolean(typeof _dsmNav !== 'undefined' && _dsmNav && _dsmNav.curDir && !_dsmNav.allLevels);
  let eff = inConcreteFolder ? order.filter(k => k !== 'folder') : [...order];
  // Bei sehr schmaler Tabellenbreite (z. B. iPad Querformat mit offener Vorschau rechts) optional "Geändert" ausblenden,
  // damit "Ordnername" / "Dateiname" immer eine gut lesbare Mindestbreite behält und "Aktionen" nie abgeschnitten wird!
  const scrollBox = document.getElementById('results-table-scroll') || document.getElementById('view-table-wrapper');
  const availW = scrollBox ? Math.floor(scrollBox.clientWidth || 0) : 0;
  if (availW > 0 && availW < 470 && eff.length > 4) {
    eff = eff.filter(k => k !== 'modified');
  }
  return eff.length ? eff : ['name', 'actions'];
}

let _dsmTableScrollResizeObs = null;
let _dsmTableScrollLastW = 0;
let _dsmTableScrollFitRaf = 0;

function _ensureResultsTableResizeObserver(scrollBox) {
  if (_dsmTableScrollResizeObs || !scrollBox || typeof ResizeObserver === 'undefined') return;
  _dsmTableScrollLastW = Math.floor(scrollBox.clientWidth || 0);
  _dsmTableScrollResizeObs = new ResizeObserver(() => {
    if (state.isResizingColumn || state.viewMode !== 'table') return;
    const w = Math.floor(scrollBox.clientWidth || 0);
    if (w <= 0 || Math.abs(w - _dsmTableScrollLastW) < 2) return;
    _dsmTableScrollLastW = w;
    if (_dsmTableScrollFitRaf) cancelAnimationFrame(_dsmTableScrollFitRaf);
    _dsmTableScrollFitRaf = requestAnimationFrame(() => {
      _dsmTableScrollFitRaf = 0;
      if (!state.isResizingColumn && state.viewMode === 'table' && state.currentFiles && state.currentFiles.length > 0) {
        const nextSig = _getEffectiveDisplayColumnOrder().join(',') + (_dsmUseCompactActionMenu() ? '|mobact' : '|deskact');
        if (nextSig !== _lastRenderedColSig) renderResults();
        else renderTableHeader();
      }
    });
  });
  _dsmTableScrollResizeObs.observe(scrollBox);
}

function renderTableHeader(displayList) {
  const thead = document.getElementById('results-thead');
  const colgroup = document.getElementById('results-colgroup');
  if (!thead || !colgroup) return;

  const { widths } = _getColumnLayout();
  const order = _getEffectiveDisplayColumnOrder();
  const isCompactMobile = window.innerWidth <= 640;
  const rows = Array.isArray(displayList)
    ? displayList
    : (typeof dsmGetDisplayRows === 'function' ? dsmGetDisplayRows() : state.currentFiles);
  const hasAnyFolders = rows.some(r => r && (r._isVirtualFolder || r.is_dir));
  const hasAnyFiles = rows.some(r => r && !r._isVirtualFolder && !r.is_dir);
  const dynamicNameLabel = (rows.length > 0 && hasAnyFolders && !hasAnyFiles)
    ? 'Ordnername'
    : (hasAnyFolders && hasAnyFiles ? 'Name' : 'Dateiname');
  const dynamicNameTitle = (dynamicNameLabel === 'Ordnername')
    ? 'Nach Ordnername sortieren'
    : (dynamicNameLabel === 'Name' ? 'Nach Name sortieren' : 'Nach Dateiname sortieren');

  const scopeFiles = (typeof _dsmGetFilesInScope === 'function' && _dsmNav && _dsmNav.curDir)
    ? _dsmGetFilesInScope(_dsmNav.curDir, true)
    : state.currentFiles;
  const allChecked = scopeFiles.length > 0 && scopeFiles.every(f => state.selectedFilePaths.has(f.path));

  // Spalten automatisch sauber auf die verfügbare Breite einpassen -> KEIN unnötiger seitlicher Scrollbalken!
  const scrollBox = document.getElementById('results-table-scroll') || document.getElementById('view-table-wrapper');
  if (scrollBox) {
    _ensureResultsTableResizeObserver(scrollBox);
    _dsmTableScrollLastW = Math.floor(scrollBox.clientWidth || 0);
  }
  const tableEl = scrollBox ? scrollBox.querySelector('table') : null;
  const availW = scrollBox ? Math.floor(scrollBox.clientWidth || 0) : 0;
  const remoteClient = isRemoteClient();
  const fixedMinMap = isCompactMobile
    ? { ext: 52, size: 72, modified: 90, actions: 70, dup_status: 76 }
    : (remoteClient
        ? { ext: 66, size: 78, modified: 92, actions: 104, dup_status: 84 }
        : { ext: 66, size: 80, modified: 108, actions: 168, dup_status: 88 });
  const tightFloorMap = remoteClient
    ? { ext: 60, size: 72, modified: 82, actions: 94, dup_status: 74 }
    : { ext: 60, size: 72, modified: 86, actions: 156, dup_status: 74 };
  const flexCols = new Set(['name', 'folder', 'category_label', 'target_sub']);
  const nameMinFloor = isCompactMobile
    ? 120
    : Math.min(260, Math.max(195, Math.floor((availW || 600) * 0.42)));
  const rawWidths = {};
  const chkColW = isCompactMobile ? 34 : 36;
  let totalRaw = chkColW;
  order.forEach(k => {
    const baseW = isCompactMobile
      ? (fixedMinMap[k] || 160)
      : Math.max(k === 'name' ? nameMinFloor : 54, Number(widths[k]) || DEFAULT_COLUMN_WIDTHS[k] || 120);
    rawWidths[k] = baseW;
    totalRaw += baseW;
  });

  const finalWidths = { ...rawWidths };
  if (isCompactMobile && availW > 200) {
    // Auf schmalen iPhones strikt auf 100% Bildschirmbreite fixieren -> kein horizontales Wackeln & kein Abschneiden von "Aktionen"!
    let fixedSum = chkColW;
    const activeFlex = [];
    order.forEach(k => {
      if (flexCols.has(k)) {
        activeFlex.push(k);
      } else {
        const fw = fixedMinMap[k] || 64;
        finalWidths[k] = fw;
        fixedSum += fw;
      }
    });
    const rem = Math.max(100, availW - fixedSum - 2);
    if (activeFlex.length > 0) {
      const perFlex = Math.floor(rem / activeFlex.length);
      activeFlex.forEach((k, i) => {
        finalWidths[k] = (i === activeFlex.length - 1) ? Math.max(100, rem - perFlex * i) : Math.max(100, perFlex);
      });
    }
  } else if (availW > 320) {
    // Spalten sauber auf exakt 100% Breite verteilen: Name erhält garantierte Mindestbreite, kein Abschneiden von Aktionen!
    let fixedSum = chkColW;
    let flexRawSum = 0;
    const activeFlex = [];
    order.forEach(k => {
      if (flexCols.has(k)) {
        activeFlex.push(k);
        flexRawSum += rawWidths[k];
      } else {
        const fw = totalRaw > availW
          ? Math.min(rawWidths[k], fixedMinMap[k] || rawWidths[k])
          : (fixedMinMap[k] ? Math.max(fixedMinMap[k], Math.min(rawWidths[k], fixedMinMap[k] + 24)) : rawWidths[k]);
        finalWidths[k] = fw;
        fixedSum += fw;
      }
    });
    const targetAvail = Math.max(240, availW - 1);
    const remForFlex = targetAvail - fixedSum;
    if (activeFlex.length === 1) {
      const onlyKey = activeFlex[0];
      if (remForFlex >= nameMinFloor) {
        finalWidths[onlyKey] = remForFlex;
      } else {
        // Hilfsspalten bis tightFloorMap sanft kürzen, damit Name seine Mindestbreite behält
        let need = nameMinFloor - remForFlex;
        const nonFlex = order.filter(k => !flexCols.has(k));
        nonFlex.forEach(k => {
          if (need <= 0) return;
          const floor = tightFloorMap[k] || 48;
          const cut = Math.min(need, Math.max(0, finalWidths[k] - floor));
          finalWidths[k] -= cut;
          fixedSum -= cut;
          need -= cut;
        });
        finalWidths[onlyKey] = Math.max(140, targetAvail - fixedSum);
      }
    } else if (activeFlex.length > 1 && flexRawSum > 0) {
      const minFlexNeeded = activeFlex.reduce((acc, k) => acc + (k === 'name' ? nameMinFloor : 80), 0);
      if (remForFlex >= minFlexNeeded) {
        let usedFlex = 0;
        activeFlex.forEach((k, i) => {
          const minK = k === 'name' ? nameMinFloor : 80;
          if (i === activeFlex.length - 1) {
            finalWidths[k] = Math.max(minK, remForFlex - usedFlex);
          } else {
            const share = Math.max(minK, Math.floor((rawWidths[k] / flexRawSum) * remForFlex));
            finalWidths[k] = share;
            usedFlex += share;
          }
        });
      } else {
        const usableW = Math.max(200, targetAvail - chkColW);
        const curSum = order.reduce((acc, k) => acc + finalWidths[k], 0);
        if (curSum > usableW) {
          const ratio = usableW / curSum;
          order.forEach(k => {
            const floor = k === 'name' ? Math.min(nameMinFloor, 180) : (flexCols.has(k) ? 68 : (tightFloorMap[k] || 48));
            finalWidths[k] = Math.max(floor, Math.floor(finalWidths[k] * ratio));
          });
        }
      }
    }
    // Exakten Rundungsüberhang (1–3px) sauber ausgleichen -> garantiert 0 horizontaler Scrollbalken!
    let finalSum = chkColW + order.reduce((acc, k) => acc + finalWidths[k], 0);
    if (finalSum > targetAvail && order.length > 0) {
      let overflow = finalSum - targetAvail;
      const shrinkOrder = [...order.filter(k => k !== 'name'), ...(order.includes('name') ? ['name'] : [])]
        .sort((a, b) => (a === 'name' ? 1 : (b === 'name' ? -1 : finalWidths[b] - finalWidths[a])));
      for (const k of shrinkOrder) {
        if (overflow <= 0) break;
        const floor = k === 'name' ? Math.min(nameMinFloor, 165) : (flexCols.has(k) ? 58 : (tightFloorMap[k] || 44));
        const canCut = Math.max(0, finalWidths[k] - floor);
        const cut = Math.min(canCut, overflow);
        finalWidths[k] -= cut;
        overflow -= cut;
      }
    }
  }

  if (tableEl) {
    tableEl.style.width = '100%';
    tableEl.style.minWidth = '0';
  }

  colgroup.innerHTML = `<col style="width: ${chkColW}px;">` + order.map(k => {
    return `<col data-col-key="${k}" style="width: ${finalWidths[k]}px;">`;
  }).join('');

  const thCells = order.map((key, idx) => {
    const baseMeta = COLUMN_META[key] || { label: key, sortKey: null, title: '' };
    const meta = (key === 'name')
      ? { ...baseMeta, label: dynamicNameLabel, title: dynamicNameTitle }
      : baseMeta;
    const isLast = idx === order.length - 1;
    const thCls = isLast ? 'th-cell-last' : 'th-cell';
    const clickAttr = meta.sortKey ? `onclick="sortResults('${meta.sortKey}')"` : '';
    let sortIconHtml = '';
    if (meta.sortKey) {
      if (state.sortCol === meta.sortKey) {
        sortIconHtml = state.sortAsc
          ? `<i class="fa-solid fa-sort-up ml-1 text-blue-500"></i>`
          : `<i class="fa-solid fa-sort-down ml-1 text-blue-500"></i>`;
      } else {
        sortIconHtml = `<i class="fa-solid fa-sort ml-1 opacity-60"></i>`;
      }
    }
    return `
      <th
        data-col-key="${key}"
        draggable="true"
        ondragstart="onColDragStart(event, '${key}')"
        ondragover="onColDragOver(event, '${key}')"
        ondragleave="onColDragLeave(event)"
        ondrop="onColDrop(event, '${key}')"
        ondragend="onColDragEnd(event)"
        ${clickAttr}
        class="${thCls} th-draggable py-2.5 px-2.5 text-center hover:text-white transition sticky z-20 bg-slate-950/95 whitespace-nowrap"
        style="top: 0"
        title="${meta.title} (Ziehen zum Verschieben · Rand ziehen für Breite)"
      >
        <span class="pointer-events-none">${meta.label} ${sortIconHtml}</span>
        <span class="col-resize-handle" draggable="false" onmousedown="startColumnResize(event, '${key}')" ontouchstart="startColumnResize(event, '${key}')" ondblclick="autoFitColumnWidth(event, '${key}')" onclick="event.stopPropagation()" title="Ziehen (Maus oder Finger): Breite · Doppelklick: Optimalbreite"></span>
      </th>
    `;
  }).join('');

  thead.innerHTML = `
    <tr class="bg-slate-950/95 backdrop-blur-md text-slate-300 font-semibold text-[11px] select-none">
      <th class="th-cell py-2.5 px-2 text-center sticky z-20 bg-slate-950/95" style="top: 0">
        <input type="checkbox" id="select-all-checkbox" ${allChecked ? 'checked' : ''} onchange="toggleSelectAll(this)" class="rounded border-slate-700 text-indigo-600 focus:ring-indigo-500 cursor-pointer" title="Alle auswählen / abwählen (Tipp: Umschalt+Klick wählt ganze Bereiche)">
      </th>
      ${thCells}
    </tr>
  `;
}

let _dragSourceColKey = null;
function onColDragStart(e, key) {
  if (state.isResizingColumn) {
    e.preventDefault();
    return;
  }
  _dragSourceColKey = key;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', key);
  }
  e.currentTarget.classList.add('th-dragging');
}

function onColDragOver(e, targetKey) {
  if (!_dragSourceColKey || _dragSourceColKey === targetKey) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  e.currentTarget.classList.add('th-drag-over');
}

function onColDragLeave(e) {
  e.currentTarget.classList.remove('th-drag-over');
}

function onColDrop(e, targetKey) {
  e.preventDefault();
  e.currentTarget.classList.remove('th-drag-over');
  if (!_dragSourceColKey || _dragSourceColKey === targetKey) return;

  const { allOrder } = _getColumnLayout();
  const fromIdx = allOrder.indexOf(_dragSourceColKey);
  const toIdx = allOrder.indexOf(targetKey);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;

  allOrder.splice(fromIdx, 1);
  allOrder.splice(toIdx, 0, _dragSourceColKey);
  _saveColumnLayout();

  state.justDraggedCol = true;
  setTimeout(() => { state.justDraggedCol = false; }, 120);
  renderResults();
  const movedLabel = COLUMN_META[_dragSourceColKey]?.label || _dragSourceColKey;
  showToast(`Spalte „${movedLabel}“ verschoben.`, 'info');
}

function onColDragEnd(e) {
  _dragSourceColKey = null;
  document.querySelectorAll('#results-thead th').forEach(th => {
    th.classList.remove('th-dragging', 'th-drag-over');
  });
}

function startColumnResize(e, key) {
  if (e.cancelable) e.preventDefault();
  e.stopPropagation();
  const colEl = document.querySelector(`#results-colgroup col[data-col-key="${key}"]`);
  const thEl = e.currentTarget.closest('th');
  const handle = e.currentTarget;
  const tableEl = thEl ? thEl.closest('table') : null;
  const scrollBox = document.getElementById('results-table-scroll') || document.getElementById('view-table-wrapper');
  if (!colEl || !thEl) return;

  const isTouch = Boolean(e.touches && e.touches.length > 0);
  const isCompactMob = window.innerWidth <= 640;
  state.isResizingColumn = true;
  state.justDraggedCol = true;
  handle.classList.add('resizing');
  const startX = isTouch ? e.touches[0].clientX : e.clientX;
  const startWidth = thEl.getBoundingClientRect().width;

  const _syncTableWidth = () => {
    if (!tableEl) return;
    const cols = Array.from(document.querySelectorAll('#results-colgroup col'));
    const sumW = cols.reduce((acc, c) => acc + (parseFloat(c.style.width) || 60), 0);
    const availW = scrollBox ? Math.floor(scrollBox.clientWidth || 0) : 0;
    if (isCompactMob || sumW > availW + 2) {
      tableEl.style.width = `${Math.max(availW, Math.round(sumW))}px`;
    } else {
      tableEl.style.width = '100%';
    }
  };

  const onMove = (moveEvt) => {
    const cx = (moveEvt.touches && moveEvt.touches.length > 0)
      ? moveEvt.touches[0].clientX
      : moveEvt.clientX;
    if (typeof cx !== 'number' || Number.isNaN(cx)) return;
    if (moveEvt.touches && moveEvt.cancelable) moveEvt.preventDefault();
    const minW = (key === 'name') ? 90 : 48;
    const nextW = Math.max(minW, Math.min(720, Math.round(startWidth + (cx - startX))));
    colEl.style.width = `${nextW}px`;
    if (isCompactMob) {
      const m = _getMobileColWidths();
      m[key] = nextW;
      _saveMobileColWidths(m);
    } else {
      const { widths } = _getColumnLayout();
      widths[key] = nextW;
    }
    _syncTableWidth();
  };

  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.removeEventListener('touchmove', onMove);
    document.removeEventListener('touchend', onUp);
    document.removeEventListener('touchcancel', onUp);
    handle.classList.remove('resizing');
    state.isResizingColumn = false;
    if (!isCompactMob) _saveColumnLayout();
    setTimeout(() => { state.justDraggedCol = false; }, 140);
  };

  if (isTouch) {
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onUp);
    document.addEventListener('touchcancel', onUp);
  } else {
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }
}

function _renderFileCellByKey(key, file, ctx) {
  const escPath = ctx.escPath;
  switch (key) {
    case 'name': {
      let leadingVisual = ctx.fileIcon;
      if (file.is_type_folder) {
        if (file.has_audio && !file.is_cloud_placeholder) {
          leadingVisual = `<img class="dsm-track-thumb" src="${_dsmCoverUrl('api/folder-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='<i class=\\'fa-solid fa-folder text-amber-400 text-base\\'></i>'">`;
        } else {
          leadingVisual = `<i class="fa-solid fa-folder text-amber-400 text-base"></i>`;
        }
      } else if (_dsmIsAudioFile(file) && !file.is_cloud_placeholder) {
        leadingVisual = `<span class="dsm-audio-thumb-slot inline-flex shrink-0" data-audio-thumb-path="${escapeHtml(file.path)}"><img class="dsm-track-thumb" src="${_dsmCoverUrl('api/audio-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='<i class=\\'fa-solid fa-file-audio text-teal-400 text-base\\'></i>'"></span>`;
      } else if (_dsmIsEpubFile(file) && !file.is_cloud_placeholder) {
        leadingVisual = `<img class="dsm-book-thumb" src="${_dsmCoverUrl('api/epub-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='<i class=\\'fa-solid fa-book-open text-amber-500 text-base\\'></i>'">`;
      }
      let matchBadge = '';
      if (file.is_type_folder && file.match_count) {
        const mc = file.match_counts && typeof file.match_counts === 'object' ? file.match_counts : null;
        const mcLabels = {
          audio: 'Audio', image: 'Bilder', video: 'Video', pdf: 'PDF', word: 'Word',
          excel: 'Excel', powerpoint: 'PowerPoint', access: 'Access', email: 'E-Mail',
          archive: 'Archive', setup: 'Program', code: 'Text'
        };
        let badgeTxt = `${file.match_count} ${(file.match_types && file.match_types.length === 1) ? file.match_types[0] : 'Treffer'}`;
        if (mc) {
          const parts = Object.entries(mc)
            .filter(([, n]) => n > 0)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([k, n]) => `${n} ${mcLabels[k] || k.toUpperCase()}`);
          if (parts.length > 0) badgeTxt = parts.join(' · ');
        }
        matchBadge = `<span class="inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-blue-500/15 text-blue-400 border border-blue-500/30 ml-1.5 shrink-0">${escapeHtml(badgeTxt)}</span>`;
      }
      const onlineBadge = file.is_cloud_placeholder
        ? `<span class="inline-flex items-center text-[10px] text-slate-400 bg-slate-700/30 px-1.5 py-0.5 rounded border border-slate-600/40 ml-1 shrink-0" title="Nur in der Cloud abgelegt — wird nicht automatisch heruntergeladen"><i class="fa-solid fa-cloud-arrow-down mr-1 text-[9px]"></i>Online</span>`
        : '';
      const rowTitle = file.is_type_folder
        ? `${file.name} (${file.match_count || 0} Treffer — Doppelklick: Ordner mit Inhalt öffnen · Klick: Vorschau)`
        : `${file.name} (Doppelklick: öffnen · Klick: Vorschau)`;
      return `
        <td class="py-1.5 px-3 font-medium text-slate-100 truncate" title="${escapeHtml(rowTitle)}">
          <span class="inline-flex items-center gap-2 max-w-full truncate">
            ${leadingVisual}
            <span class="truncate">${escapeHtml(file.name)}</span>
          </span>
          ${matchBadge}${ctx.cloudTag}${onlineBadge}
        </td>`;
    }
    case 'ext':
      return `
        <td class="py-1.5 px-2 text-center whitespace-nowrap">
          <span class="ext-badge text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-300 border border-slate-700/70">${escapeHtml(file.ext || 'DATEI')}</span>
        </td>`;
    case 'size':
      return `
        <td class="py-1.5 px-2.5 text-right text-slate-300 font-mono text-[11px] whitespace-nowrap">
          ${escapeHtml(file.size_formatted)}
        </td>`;
    case 'dup_status':
      return `
        <td class="py-1.5 px-2.5 text-center text-[11px] whitespace-nowrap">
          ${ctx.dupCellHtml}
        </td>`;
    case 'category_label':
      return `
        <td class="py-1.5 px-3 text-[11px] text-slate-300 truncate" title="${escapeHtml(ctx.catLabel)}">
          ${escapeHtml(ctx.catLabel)}
        </td>`;
    case 'target_sub':
      return `
        <td class="py-1.5 px-3 text-[11px] truncate" onclick="event.stopPropagation(); openTargetFolderModal(['${escPath}'])" title="Klicken zum Ändern oder direkt dorthin kopieren: ${escapeHtml(ctx.targetSub)}">
          <span class="cursor-pointer hover:underline text-blue-400 font-medium">${escapeHtml(ctx.targetSub)}</span>
        </td>`;
    case 'modified':
      return `
        <td class="py-1.5 px-2.5 text-center text-slate-400 whitespace-nowrap text-[11px]">
          ${escapeHtml(file.modified_formatted)}
        </td>`;
    case 'folder': {
      const dispFolder = toGermanDisplayPath(file.folder);
      return `
        <td class="py-1.5 px-3 text-slate-300 font-mono text-[11px] truncate cursor-pointer hover:text-yellow-400 transition" onclick="event.stopPropagation(); openFolder('${escPath}')" title="Im Windows Explorer öffnen: ${escapeHtml(dispFolder)}">
          ${escapeHtml(dispFolder)}
        </td>`;
    }
    case 'actions': {
      const remote = isRemoteClient();
      const compactMob = _dsmUseCompactActionMenu();
      if (compactMob && ctx.rowKey) {
        return `
          <td class="py-1.5 px-1.5 text-center action-cell whitespace-nowrap" onclick="event.stopPropagation()">
            <button type="button" onclick="dsmOpenRowActionSheet('${ctx.rowKey}')" class="dsm-row-menu-btn" title="Aktionen anzeigen" aria-label="Aktionen für ${escapeHtml(file.name)} öffnen">
              <i class="fa-solid fa-ellipsis"></i>
            </button>
          </td>`;
      }
      const isQuickFavDir = Boolean(file.is_dir && _dsmIsQuickFolderFav(file.path));
      const favDirBtnHtml = file.is_dir
        ? `<button data-quick-fav-path="${escapeHtml(file.path)}" onclick="dsmToggleQuickFolderFavorite('${escPath}', '${escapeJs(file.name || '')}', this)" class="p-1.5 rounded-lg ${isQuickFavDir ? 'text-amber-400 hover:bg-amber-500/20' : 'text-slate-400 hover:text-amber-400 hover:bg-amber-500/15'} transition" title="${isQuickFavDir ? 'Aus Schnellauswahl-Favoriten entfernen' : 'Als Favorit in die Schnellauswahl oben eintragen'}"><i class="${isQuickFavDir ? 'fa-solid' : 'fa-regular'} fa-star text-xs"></i></button>`
        : '';
      const songCoverBtnHtml = (!file.is_dir && _dsmIsAudioFile(file))
        ? `<button onclick="dsmOpenCoverSearchModal('${escPath}', false, '${escapeJs(file.name)}')" class="p-1.5 rounded-lg text-indigo-400 hover:text-indigo-300 hover:bg-indigo-500/20 transition" title="Cover für diesen einzelnen Song suchen &amp; zuweisen"><i class="fa-regular fa-image text-xs"></i></button>`
        : '';
      if (remote) {
        const dlBtn = !file.is_dir
          ? `<button onclick="downloadFileOnDevice('${escPath}')" class="p-1.5 rounded-lg text-emerald-500 hover:text-emerald-400 hover:bg-emerald-500/20 transition" title="Auf dieses Gerät herunterladen"><i class="fa-solid fa-download text-xs"></i></button>`
          : '';
        const folderInAppBtn = file.is_dir
          ? `<button onclick="dsmOpenTypeFolderInApp('${escPath}')" class="p-1.5 rounded-lg text-indigo-400 hover:text-indigo-300 hover:bg-indigo-500/20 transition" title="Ordner öffnen"><i class="fa-solid fa-arrow-right-to-bracket text-xs"></i></button>`
          : `<button onclick="state.activePreviewPath='${escPath}'; togglePreviewPane(true); loadPreviewPaneForPath('${escPath}');" class="p-1.5 rounded-lg text-slate-400 hover:text-blue-400 hover:bg-blue-500/15 transition" title="Vorschau anzeigen"><i class="fa-regular fa-eye text-xs"></i></button>`;
        return `
          <td class="py-1.5 px-1.5 text-right action-cell whitespace-nowrap" onclick="event.stopPropagation()">
            <div class="flex items-center justify-end gap-0.5">
              ${favDirBtnHtml}
              ${songCoverBtnHtml}
              ${dlBtn}
              ${folderInAppBtn}
            </div>
          </td>`;
      }
      const isMediaItem = Boolean(file.is_dir || _dsmIsAudioFile(file) || _dsmIsImageFile(file) || String(file.category || '').toLowerCase() === 'video');
      const openDocBtn = !isMediaItem
        ? `<button onclick="openFile('${escPath}')" class="p-1.5 rounded-lg text-blue-400 hover:text-blue-300 hover:bg-blue-500/20 transition" title="In ${getAppLabelForExt(file.ext)} öffnen"><i class="fa-solid fa-up-right-from-square text-xs"></i></button>`
        : '';
      const openInAppBtn = file.is_type_folder
        ? `<button onclick="dsmOpenTypeFolderInApp('${escPath}')" class="p-1.5 rounded-lg text-indigo-400 hover:text-indigo-300 hover:bg-indigo-500/20 transition" title="Ordner in Suchmaschine öffnen (enthaltene Dateien anzeigen)"><i class="fa-solid fa-arrow-right-to-bracket text-xs"></i></button>`
        : '';
      return `
        <td class="py-1.5 px-1.5 text-right action-cell whitespace-nowrap" onclick="event.stopPropagation()">
          <div class="flex items-center justify-end gap-0.5">
            ${favDirBtnHtml}
            ${openDocBtn}
            ${openInAppBtn}
            ${songCoverBtnHtml}
            <button onclick="openTargetFolderModal(['${escPath}'])" class="p-1.5 rounded-lg text-sky-400 hover:text-sky-300 hover:bg-sky-500/20 transition" title="Speicher-Ordner wählen &amp; kopieren/verschieben">
              <i class="fa-solid fa-folder-plus text-xs"></i>
            </button>
            <button onclick="openFolder('${escPath}')" class="p-1.5 rounded-lg text-yellow-400 hover:text-yellow-300 hover:bg-yellow-500/20 transition" title="Im Windows Explorer anzeigen">
              <i class="fa-solid fa-folder-open text-xs"></i>
            </button>
            <button onclick="openShareModal('${escPath}', '${escapeJs(file.name)}')" class="p-1.5 rounded-lg text-violet-400 hover:text-violet-300 hover:bg-violet-500/20 transition" title="Per Teams oder E-Mail senden">
              <i class="fa-solid fa-paper-plane text-xs"></i>
            </button>
            <button onclick="openSingleRename('${escPath}', '${escapeJs(file.name)}')" class="p-1.5 rounded-lg text-cyan-400 hover:text-cyan-300 hover:bg-cyan-500/20 transition" title="Umbenennen">
              <i class="fa-solid fa-pen text-xs"></i>
            </button>
            <button onclick="deleteSingleFile('${escPath}')" class="p-1.5 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-500/20 transition" title="In Windows-Papierkorb löschen">
              <i class="fa-solid fa-trash-can text-xs"></i>
            </button>
          </div>
        </td>`;
    }
    default:
      return `<td class="py-1.5 px-2"></td>`;
  }
}

function renderResults() {
  const tableWrapper = document.getElementById('view-table-wrapper');
  const gridWrapper = document.getElementById('view-grid-wrapper');
  const colWrap = document.getElementById('column-picker-wrap');
  if (colWrap) colWrap.classList.toggle('hidden', state.viewMode === 'grid');
  const tbody = document.getElementById('results-tbody');
  const emptyState = document.getElementById('empty-state');

  if (emptyState) {
    emptyState.classList.add('hidden');
  }
  const previewBar = document.getElementById('results-preview-bar');
  if (previewBar) {
    previewBar.classList.toggle('hidden', !(state.currentFiles && state.currentFiles.length > 0));
  }

  if (state.viewMode === 'table') {
    const scrollBox = document.getElementById('results-table-scroll');
    const prevScrollTop = scrollBox ? scrollBox.scrollTop : 0;
    const prevWinY = window.scrollY || 0;

    tableWrapper.classList.remove('hidden');
    gridWrapper.classList.add('hidden');
    if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
    const displayList = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : state.currentFiles;
    if (typeof dsmRenderMediaBanner === 'function') dsmRenderMediaBanner(displayList);
    renderTableHeader(displayList);

    const frag = document.createDocumentFragment();
    const order = _getEffectiveDisplayColumnOrder();
    const useCompactAct = _dsmUseCompactActionMenu();
    _lastRenderedColSig = order.join(',') + (useCompactAct ? '|mobact' : '|deskact');
    window._dsmRowActionData = new Map();

    displayList.forEach((file, rowIdx) => {
      if (file._isVirtualFolder) {
        const row = document.createElement('tr');
        const isDirSel = dsmIsFolderFullySelected(file.path);
        row.className = `result-row dsm-folder-row transition cursor-pointer select-none ${isDirSel ? 'selected' : ''}`;
        row.dataset.dirPath = file.path;
        row.onclick = () => dsmNavigateToDir(file.path);
        const escDir = escapeJs(file.path);
        const hasAudio = Boolean(file._hasDirectAudio || file._hasSubAudio);
        const hasVideo = Boolean(file._hasDirectVideo || file._hasSubVideo);
        const hasImage = Boolean(file._hasDirectImage || file._hasSubImage);
        const hasPlayableMedia = hasAudio || hasVideo || hasImage;
        const fallbackIconHtml = file._fallbackGif
          ? `<img class=\\'dsm-folder-thumb is-gif\\' src=\\'${file._fallbackGif}\\' alt=\\'\\'>`
          : `<i class=\\'fa-solid fa-folder text-amber-400 text-lg\\'></i>`;
        const thumbHtml = file._tryCover
          ? `<img class="dsm-folder-thumb" src="${_dsmCoverUrl('api/folder-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='${fallbackIconHtml}'">`
          : (file._fallbackGif
              ? `<img class="dsm-folder-thumb is-gif" src="${file._fallbackGif}" alt="" loading="lazy">`
              : `<i class="fa-solid fa-folder text-amber-400 text-lg"></i>`);
        const isQuickFav = _dsmIsQuickFolderFav(file.path);
        const favBtnHtml = `<button data-quick-fav-path="${escapeHtml(file.path)}" onclick="dsmToggleQuickFolderFavorite('${escDir}', '${escapeJs(file.name || '')}', this)" class="p-1.5 rounded-lg ${isQuickFav ? 'text-amber-400 hover:bg-amber-500/20' : 'text-slate-400 hover:text-amber-400 hover:bg-amber-500/15'} transition" title="${isQuickFav ? 'Aus Schnellauswahl-Favoriten entfernen' : 'Als Favorit in die Schnellauswahl oben eintragen'}"><i class="${isQuickFav ? 'fa-solid' : 'fa-regular'} fa-star text-xs"></i></button>`;
        const rowOffSaved = Boolean(isRemoteClient() && hasAudio && typeof _dsmIsAlbumSavedOffline === 'function' && _dsmIsAlbumSavedOffline(file.path));
        const offlineRowBtnHtml = (isRemoteClient() && hasAudio)
          ? `<button onclick="dsmHandleBannerOfflineBtn('${escDir}', '${escapeJs(file.name || '')}')" class="p-1.5 rounded-lg ${rowOffSaved ? 'text-emerald-400 hover:bg-emerald-500/20' : 'text-sky-400 hover:text-sky-300 hover:bg-sky-500/20'} transition" title="${rowOffSaved ? 'Offline bereit (tippen zum Öffnen)' : 'Album offline speichern'}"><i class="fa-solid ${rowOffSaved ? 'fa-circle-check' : 'fa-cloud-arrow-down'} text-xs"></i></button>`
          : '';
        const winExpBtnHtml = !isRemoteClient()
          ? `<button onclick="openFolder('${escDir}')" class="p-1.5 rounded-lg text-yellow-400 hover:text-yellow-300 hover:bg-yellow-500/20 transition" title="Im Windows Explorer öffnen"><i class="fa-solid fa-folder-open text-xs"></i></button>`
          : '';
        const copyMoveDirBtnHtml = `<button onclick="openTargetFolderModal(['${escDir}'])" class="p-1.5 rounded-lg text-sky-400 hover:text-sky-300 hover:bg-sky-500/20 transition" title="Ordner kopieren oder verschieben"><i class="fa-solid fa-folder-plus text-xs"></i></button>`;
        const delDirBtnHtml = !isRemoteClient()
          ? `<button onclick="deleteSingleFile('${escDir}', true)" class="p-1.5 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-500/20 transition" title="Ordner in Windows-Papierkorb löschen"><i class="fa-solid fa-trash-can text-xs"></i></button>`
          : '';
        const rowKey = `vf_${rowIdx}`;
        window._dsmRowActionData.set(rowKey, { kind: 'vfolder', file, hasAudio, hasVideo, hasImage, hasPlayableMedia, rowOffSaved, thumbHtml });
        const folderCells = order.map(k => {
          switch (k) {
            case 'name':
              return `<td class="py-1.5 px-3 font-semibold text-slate-100 truncate" title="${escapeHtml(file.name)} (${file._count} Einträge)">
                <span class="inline-flex items-center gap-2.5 max-w-full truncate">
                  ${thumbHtml}
                  <span class="truncate">${escapeHtml(file.name)}</span>
                </span>
              </td>`;
            case 'ext':
              return `<td class="py-1.5 px-2 text-center whitespace-nowrap"><span class="ext-badge text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-400 border border-blue-500/30">ORDNER</span></td>`;
            case 'size':
              return `<td class="py-1.5 px-2.5 text-right text-slate-300 font-mono text-[11px] whitespace-nowrap">${escapeHtml(file.size_formatted)}</td>`;
            case 'modified':
              return `<td class="py-1.5 px-2.5 text-center text-slate-400 whitespace-nowrap text-[11px]">${escapeHtml(file.modified_formatted || '—')}</td>`;
            case 'folder':
              return `<td class="py-1.5 px-3 text-slate-400 font-mono text-[11px] truncate">${escapeHtml(toGermanDisplayPath(file.folder || ''))}</td>`;
            case 'actions':
              if (useCompactAct) {
                return `<td class="py-1.5 px-1.5 text-center action-cell whitespace-nowrap" onclick="event.stopPropagation()">
                  <button type="button" onclick="dsmOpenRowActionSheet('${rowKey}')" class="dsm-row-menu-btn" title="Aktionen anzeigen" aria-label="Aktionen für ${escapeHtml(file.name)} öffnen">
                    <i class="fa-solid fa-ellipsis"></i>
                  </button>
                </td>`;
              }
              return `<td class="py-1.5 px-1.5 text-right action-cell whitespace-nowrap" onclick="event.stopPropagation()">
                <div class="flex items-center justify-end gap-0.5">
                  ${favBtnHtml}
                  ${offlineRowBtnHtml}
                  ${copyMoveDirBtnHtml}
                  <button onclick="dsmNavigateToDir('${escDir}')" class="p-1.5 rounded-lg text-blue-400 hover:text-blue-300 hover:bg-blue-500/20 transition" title="Ordner öffnen"><i class="fa-solid fa-arrow-right-to-bracket text-xs"></i></button>
                  ${winExpBtnHtml}
                  ${delDirBtnHtml}
                </div>
              </td>`;
            default:
              return `<td class="py-1.5 px-2 text-center text-slate-500 text-[11px]">—</td>`;
          }
        }).join('');
        row.innerHTML = `<td class="py-1.5 px-2 text-center" onclick="event.stopPropagation()"><input type="checkbox" ${isDirSel ? 'checked' : ''} onchange="dsmToggleSelectFolderFiles('${escDir}', this.checked, this)" class="rounded border-slate-700 text-indigo-600 cursor-pointer" title="Alle Treffer in diesem Ordner auswählen"></td>` + folderCells;
        frag.appendChild(row);
        return;
      }

      const isSelected = state.selectedFilePaths.has(file.path);
      const isPreviewActive = state.activePreviewPath === file.path
        || Boolean(_dsmMusic && _dsmMusic.currentPath === file.path)
        || Boolean(_dsmVidTv && _dsmVidTv.device && _dsmVidTv.path === file.path);
      const isDup = file.dup_status === 'Duplikat';
      const row = document.createElement('tr');
      row.className = `result-row transition cursor-pointer select-none ${isSelected ? 'selected' : ''} ${isPreviewActive ? 'active-preview-row' : ''} ${isDup && !isSelected && !isPreviewActive ? 'row-dup-highlight' : ''}`;
      row.dataset.filePath = file.path;
      row.onclick = (e) => handleResultRowClick(e, file);
      row.ondblclick = () => {
        if (file.is_type_folder) dsmOpenTypeFolderInApp(file.path);
        else if (file.is_dir) setLocation(file.path, false);
        else openFile(file.path);
      };

      const fileIcon = getCategoryIconHtml(file.category, file.ext);
      let cloudTag = '';
      if (file.is_gdrive || file.cloud_type === 'gdrive' || (file.path && (file.path.toLowerCase().includes('google drive') || file.path.toLowerCase().includes('meine ablage')))) {
        cloudTag = `<span class="inline-flex items-center text-[10px] text-emerald-300 bg-emerald-500/15 px-1.5 py-0.5 rounded border border-emerald-500/30 ml-1.5 font-semibold" title="In Google Drive gesichert"><i class="fa-brands fa-google-drive mr-1"></i>Drive</span>`;
      } else if (file.is_icloud || file.cloud_type === 'icloud' || (file.path && file.path.toLowerCase().includes('\\iclouddrive'))) {
        cloudTag = `<span class="inline-flex items-center text-[10px] text-sky-300 bg-sky-500/15 px-1.5 py-0.5 rounded border border-sky-500/30 ml-1.5 font-semibold" title="In iCloud Drive gesichert"><i class="fa-brands fa-apple mr-1"></i>iCloud</span>`;
      } else if (file.onedrive_type === 'personal') {
        cloudTag = `<span class="inline-flex items-center text-[10px] text-sky-400 bg-sky-500/10 px-1.5 py-0.5 rounded border border-sky-500/20 ml-1.5" title="In OneDrive Privat gesichert"><i class="fa-solid fa-cloud mr-1"></i>Privat</span>`;
      } else if (file.onedrive_type === 'business') {
        cloudTag = `<span class="inline-flex items-center text-[10px] text-purple-400 bg-purple-500/10 px-1.5 py-0.5 rounded border border-purple-500/20 ml-1.5" title="In OneDrive Geschäft gesichert"><i class="fa-solid fa-building mr-1"></i>Geschäft</span>`;
      } else if (file.is_onedrive) {
        cloudTag = `<span class="inline-flex items-center text-[10px] text-sky-400 bg-sky-500/10 px-1.5 py-0.5 rounded border border-sky-500/20 ml-1.5" title="OneDrive"><i class="fa-solid fa-cloud mr-1"></i>OneDrive</span>`;
      }

      const dupStatus = file.dup_status || '—';
      let dupCellHtml = `<span class="text-slate-400">—</span>`;
      if (dupStatus === 'Original') {
        dupCellHtml = `<span class="text-blue-500 font-semibold">Original</span>`;
      } else if (dupStatus === 'Duplikat') {
        dupCellHtml = `<span class="text-amber-500 font-semibold">Duplikat</span>`;
      } else if (dupStatus.includes('Cloud')) {
        dupCellHtml = `<span class="text-sky-500 font-medium whitespace-nowrap"><i class="fa-solid fa-cloud mr-1 text-[10px]"></i>Cloud</span>`;
      }

      const rowKey = `fi_${rowIdx}`;
      window._dsmRowActionData.set(rowKey, { kind: 'file', file, fileIcon });
      const ctx = {
        rowKey,
        escPath: escapeJs(file.path),
        fileIcon,
        cloudTag,
        dupCellHtml,
        catLabel: file.category_label || 'Unbekannt -> Inbox',
        targetSub: file.target_sub || '01_Eingang_Inbox'
      };

      const checkboxTd = `
        <td class="py-1.5 px-2 text-center" onclick="event.stopPropagation()">
          <input type="checkbox" ${isSelected ? 'checked' : ''} onclick="event.stopPropagation(); handleFileCheckboxClick(event, '${ctx.escPath}', this)" class="rounded border-slate-700 text-indigo-600 focus:ring-indigo-500 cursor-pointer" title="Auswählen (Umschalt+Klick für Bereich)">
        </td>
      `;
      row.innerHTML = checkboxTd + order.map(k => _renderFileCellByKey(k, file, ctx)).join('');
      frag.appendChild(row);
    });
    tbody.replaceChildren(frag);
    if (scrollBox && scrollBox.scrollTop !== prevScrollTop) scrollBox.scrollTop = prevScrollTop;
    if (Math.abs((window.scrollY || 0) - prevWinY) > 2) {
      try { window.scrollTo(0, prevWinY); } catch (_) {}
    }
  } else {
    // Grid View (Kachelansicht — mit Ordner-Cover, lesbarer Schrift im Hell- & Dunkelmodus und direktem Abspielen!)
    tableWrapper.classList.add('hidden');
    gridWrapper.classList.remove('hidden');
    if (typeof dsmRenderExplorerNavBar === 'function') dsmRenderExplorerNavBar();
    const displayList = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : state.currentFiles;
    gridWrapper.innerHTML = '';

    // Serien-/Film-/Video-Ordner automatisch im 2:3 Poster-Format darstellen (Musik bleibt 1:1 quadratisch)
    const _scopeForPoster = (typeof _dsmGetFilesInScope === 'function' && _dsmNav && _dsmNav.curDir)
      ? _dsmGetFilesInScope(_dsmNav.curDir, true)
      : (state.currentFiles || []);
    let _gridVidCnt = 0;
    let _gridAudCnt = 0;
    let _gridEpubCnt = 0;
    for (let _pi = 0; _pi < _scopeForPoster.length && _pi < 600; _pi++) {
      const _sf = _scopeForPoster[_pi];
      if (!_sf || _sf.is_dir || _sf._isVirtualFolder) continue;
      const _sc = String(_sf.category || '').toLowerCase();
      if (_sc === 'video' || /\.(mp4|m4v|mov|webm|mkv|avi|wmv|ts|m2ts)$/i.test(_sf.name || '')) _gridVidCnt++;
      else if (_sc === 'audio' || /\.(mp3|m4a|flac|wav|ogg|aac|wma)$/i.test(_sf.name || '')) _gridAudCnt++;
      else if (/\.epub$/i.test(_sf.name || '')) _gridEpubCnt++;
    }
    const _curDirHint = String((_dsmNav && _dsmNav.curDir) || '');
    const _isPosterGrid = (_gridVidCnt > 0 && _gridVidCnt >= _gridAudCnt) ||
      (_gridEpubCnt > 0 && _gridEpubCnt >= _gridAudCnt) ||
      (_gridAudCnt === 0 && /(?:^|[\\/])(serien|series|filme|movies|kino|tv[\s_-]?shows|videos?|b[üu]cher|books|ebooks?)(?:$|[\\/])/i.test(_curDirHint));
    gridWrapper.classList.toggle('dsm-poster-grid', _isPosterGrid);

    displayList.forEach((file) => {
      const escP = escapeJs(file.path);
      const isVirt = Boolean(file._isVirtualFolder);
      const isFolder = isVirt || Boolean(file.is_dir);
      const isAudio = !isFolder && _dsmIsAudioFile(file);
      const isImage = !isFolder && _dsmIsImageFile(file);
      const isVideo = !isFolder && (String(file.category || '').toLowerCase() === 'video' || /\.(mp4|m4v|mov|webm|mkv|avi|wmv)$/i.test(file.name || ''));
      const isEpub = !isFolder && _dsmIsEpubFile(file);
      const isActive = (state.activePreviewPath === file.path) || (_dsmMusic.currentPath === file.path);

      const card = document.createElement('div');
      card.className = `dsm-cover-tile ${isActive ? 'is-active' : ''}`;
      card.dataset.path = file.path;
      card.oncontextmenu = (ev) => {
        if (isAudio || isVideo || isFolder) {
          ev.preventDefault();
          ev.stopPropagation();
          dsmShowTileContextMenu(ev, file, isFolder, isAudio);
        }
      };
      card.onclick = (e) => {
        if (isVirt) {
          dsmNavigateToDir(file.path);
        } else if (file.is_type_folder) {
          dsmOpenTypeFolderInApp(file.path);
        } else if (file.is_dir) {
          setLocation(file.path, false);
        } else if (isAudio) {
          dsmPlaySingleAudioFile(file.path);
        } else {
          if (!state.previewVisible) togglePreviewPane(true);
          selectPreviewRow(file);
        }
      };

      const fallbackIcon = getCategoryIconHtml(isFolder ? 'folder' : file.category, isFolder ? 'ORDNER' : file.ext, true);
      let visualHtml = `<div class="dsm-tile-icon-stage">${fallbackIcon}</div>`;
      if (file.is_cloud_placeholder) {
        // Cloud-Platzhalter (iCloud / OneDrive Online / Google Drive): KEIN automatischer Bild-/Cover-Download!
        visualHtml = `<div class="dsm-tile-icon-stage">${fallbackIcon}<span class="dsm-tile-cloud-dot" title="Nur in der Cloud"><i class="fa-solid fa-cloud"></i></span></div>`;
      } else if (isFolder) {
        const gridFb = (isVirt && file._fallbackGif)
          ? `<img class=\\'dsm-tile-img is-gif\\' src=\\'${file._fallbackGif}\\' alt=\\'\\'>`
          : `<div class=\\'dsm-tile-icon-stage\\'><i class=\\'fa-solid fa-folder text-amber-400 text-5xl\\'></i></div>`;
        visualHtml = `<img class="dsm-tile-img" src="${_dsmCoverUrl('api/folder-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='${gridFb}'">`;
      } else if (isImage) {
        visualHtml = `<img class="dsm-tile-img" src="/api/preview?path=${encodeURIComponent(file.path)}" alt="" loading="lazy">`;
      } else if (isAudio) {
        visualHtml = `<img class="dsm-tile-img" src="${_dsmCoverUrl('api/audio-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=\\'dsm-tile-icon-stage\\'><i class=\\'fa-solid fa-music text-blue-400 text-5xl\\'></i></div>'">`;
      } else if (isVideo) {
        visualHtml = `<img class="dsm-tile-img" src="${_dsmCoverUrl('api/audio-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=\\'dsm-tile-icon-stage\\'><i class=\\'fa-solid fa-film text-rose-500 text-5xl\\'></i></div>'">`;
      } else if (isEpub) {
        visualHtml = `<img class="dsm-tile-img" src="${_dsmCoverUrl('api/epub-cover', file.path)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=\\'dsm-tile-icon-stage\\'><i class=\\'fa-solid fa-book-open text-amber-500 text-5xl\\'></i></div>'">`;
      }

      const rawTitle = file.name || '';
      const displayTitle = isFolder
        ? (typeof _dsmCleanAlbumTitle === 'function' ? _dsmCleanAlbumTitle(rawTitle) : rawTitle)
        : ((isAudio || isEpub) ? rawTitle.replace(/\.[^.]+$/, '') : rawTitle);

      const countBadge = (isVirt && Number(file._count || 0) > 0)
        ? `<span class="dsm-tile-count">${file._count}</span>`
        : '';

      const playIcon = (isFolder || isAudio || isVideo) ? 'fa-play' : 'fa-eye';
      const playTitle = isFolder
        ? 'Ordner sofort abspielen'
        : (isAudio ? 'Titel abspielen' : (isVideo ? 'Video abspielen' : 'Vorschau öffnen'));

      card.innerHTML = `
        <div class="dsm-tile-art">
          ${visualHtml}
          ${countBadge}
          <button type="button" class="dsm-tile-play-btn" title="${playTitle}" aria-label="${playTitle}">
            <i class="fa-solid ${playIcon}"></i>
          </button>
        </div>
        <div class="dsm-tile-caption">
          <div class="dsm-tile-title" title="${escapeHtml(rawTitle)}">${escapeHtml(displayTitle)}</div>
        </div>
      `;

      const playBtn = card.querySelector('.dsm-tile-play-btn');
      if (playBtn) {
        playBtn.onclick = (ev) => {
          ev.stopPropagation();
          if (isFolder) {
            dsmPlayFolderOrOpen(file.path, isVirt);
          } else if (isAudio) {
            dsmPlaySingleAudioFile(file.path);
          } else {
            if (!state.previewVisible) togglePreviewPane(true);
            selectPreviewRow(file);
          }
        };
      }

      gridWrapper.appendChild(card);
    });
  }
  updateStickyHeaderPositions();
}

// Kategorie anhand der Dateiendung ermitteln
function getCategoryForExt(ext) {
  const e = (ext || '').replace(/^\./, '').toUpperCase().trim();
  if (e === 'ORDNER' || e === 'DIR' || e === 'FOLDER') return 'folder';
  if (['PDF'].includes(e)) return 'pdf';
  if (['DOCX', 'DOC', 'ODT', 'RTF'].includes(e)) return 'word';
  if (['XLSX', 'XLS', 'CSV', 'ODS', 'XLSM', 'XLSB'].includes(e)) return 'excel';
  if (['ACCDB', 'MDB', 'ACCDE', 'ACCDR'].includes(e)) return 'access';
  if (['PPTX', 'PPT', 'ODP', 'PPSX'].includes(e)) return 'powerpoint';
  if (['JPG', 'JPEG', 'PNG', 'WEBP', 'GIF', 'BMP', 'SVG', 'ICO', 'HEIC', 'TIFF', 'TIF'].includes(e)) return 'image';
  if (['MP4', 'MKV', 'AVI', 'MOV', 'WMV', 'WEBM', 'M4V'].includes(e)) return 'video';
  if (['MP3', 'WAV', 'FLAC', 'M4A', 'AAC', 'OGG', 'WMA'].includes(e)) return 'audio';
  if (['MSG', 'EML', 'PST', 'OST', 'VCF', 'ICS'].includes(e)) return 'email';
  if (['ZIP', 'RAR', '7Z', 'TAR', 'GZ'].includes(e)) return 'archive';
  if (['EXE', 'MSI', 'ISO', 'BAT', 'CMD', 'APPX', 'MSIX'].includes(e)) return 'setup';
  if (['TXT', 'SRT', 'VTT', 'SUB', 'NFO', 'CFG', 'INI', 'CONF', 'LOG', 'MD', 'PY', 'JS', 'TS', 'JSON', 'HTML', 'CSS', 'XML', 'PS1', 'SQL', 'YML', 'YAML', 'ENV', 'TOML'].includes(e)) return 'code';
  return 'other';
}

// App-Bezeichnung ermitteln je nach Dateiendung
function getAppLabelForExt(ext) {
  const e = (ext || '').replace(/^\./, '').toLowerCase().trim();
  if (e === 'ordner' || e === 'dir' || e === 'folder') return 'Windows Explorer (Ordner)';
  if (e === 'pdf') return 'PDF X';
  if (e === 'epub') return 'E-Book-App';
  if (['accdb', 'mdb', 'accde', 'accdr'].includes(e)) return 'Microsoft Access';
  if (['docx', 'doc', 'rtf', 'odt'].includes(e)) return 'Microsoft Word';
  if (['xlsx', 'xls', 'csv', 'ods', 'xlsm', 'xlsb'].includes(e)) return 'Microsoft Excel';
  if (['pptx', 'ppt', 'ppsx', 'odp'].includes(e)) return 'PowerPoint';
  if (['msg', 'eml', 'pst', 'ost', 'vcf', 'ics'].includes(e)) return 'Outlook / Mail';
  if (['exe', 'msi', 'iso', 'cmd', 'appx', 'msix'].includes(e)) return 'Programm / Anwendung';
  if (['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'wma'].includes(e)) return 'Audio-Player';
  if (['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'flv', 'm4v'].includes(e)) return 'Video-Player';
  if (['srt', 'vtt', 'sub'].includes(e)) return 'Windows-Editor (Untertitel)';
  if (['txt', 'log', 'json', 'xml', 'md', 'ini', 'cfg', 'conf', 'nfo', 'yml', 'yaml', 'sql', 'bat', 'ps1', 'py', 'js', 'ts', 'html', 'css', 'env', 'toml'].includes(e)) return 'Windows-Editor';
  if (!e || e === 'datei') return 'Editor / Öffnen mit…';
  return 'Standard-App';
}

// Icon Helfer je nach Kategorie & Dateiendung
function getCategoryIconHtml(category, ext, large = false) {
  const sizeClass = large ? 'text-3xl' : 'text-base';
  const e = (ext || '').replace(/^\./, '').toUpperCase().trim();

  // Ordner / Verzeichnisse (Gelbes / goldenes Ordner-Symbol statt graues Blatt!)
  if (category === 'folder' || e === 'ORDNER' || e === 'DIR' || e === 'FOLDER') {
    return `<i class="fa-solid fa-folder text-amber-400 ${sizeClass}" title="Ordner / Verzeichnis"></i>`;
  }

  if (category === 'access' || ['ACCDB', 'MDB', 'ACCDE', 'ACCDR'].includes(e)) {
    return `<i class="fa-solid fa-database text-rose-500 ${sizeClass}" title="Microsoft Access Datenbank (.${e.toLowerCase()})"></i>`;
  }
  if (e === 'EPUB') {
    return `<i class="fa-solid fa-book-open text-amber-500 ${sizeClass}" title="E-Book (.epub)"></i>`;
  }
  if (['SRT', 'VTT', 'SUB'].includes(e)) {
    return `<i class="fa-solid fa-closed-captioning text-amber-400 ${sizeClass}" title="Untertitel-Textdatei (.${e.toLowerCase()})"></i>`;
  }
  if (category === 'powerpoint' || ['PPTX', 'PPT', 'PPSX', 'ODP'].includes(e)) {
    return `<i class="fa-solid fa-file-powerpoint text-orange-500 ${sizeClass}" title="PowerPoint (.${e.toLowerCase()})"></i>`;
  }
  if (category === 'video' || ['MP4', 'MKV', 'AVI', 'MOV', 'WMV', 'WEBM'].includes(e)) {
    return `<i class="fa-solid fa-file-video text-pink-400 ${sizeClass}" title="Video (.${e.toLowerCase()})"></i>`;
  }
  if (category === 'audio' || ['MP3', 'WAV', 'FLAC', 'M4A', 'AAC', 'OGG', 'WMA'].includes(e)) {
    return `<i class="fa-solid fa-file-audio text-teal-400 ${sizeClass}" title="Audio (.${e.toLowerCase()})"></i>`;
  }
  if (category === 'email' || ['MSG', 'EML', 'PST', 'OST', 'VCF', 'ICS'].includes(e)) {
    return `<i class="fa-solid fa-envelope text-sky-400 ${sizeClass}" title="E-Mail / Kontakt (.${e.toLowerCase()})"></i>`;
  }
  if (category === 'setup' || ['EXE', 'MSI', 'ISO', 'BAT', 'CMD', 'APPX', 'MSIX'].includes(e)) {
    return `<i class="fa-solid fa-box text-emerald-400 ${sizeClass}" title="Programme / Setup (.${e.toLowerCase()})"></i>`;
  }

  switch (category) {
    case 'folder':
      return `<i class="fa-solid fa-folder text-amber-400 ${sizeClass}" title="Ordner / Verzeichnis"></i>`;
    case 'pdf':
      return `<i class="fa-solid fa-file-pdf text-red-500 ${sizeClass}" title="PDF-Dokument"></i>`;
    case 'word':
      return `<i class="fa-solid fa-file-word text-blue-500 ${sizeClass}" title="Microsoft Word"></i>`;
    case 'excel':
      return `<i class="fa-solid fa-file-excel text-emerald-500 ${sizeClass}" title="Microsoft Excel"></i>`;
    case 'image':
      return `<i class="fa-solid fa-file-image text-purple-400 ${sizeClass}" title="Bild (${e})"></i>`;
    case 'archive':
      return `<i class="fa-solid fa-file-zipper text-yellow-500 ${sizeClass}" title="Archiv (${e})"></i>`;
    case 'code':
      return `<i class="fa-solid fa-file-lines text-cyan-400 ${sizeClass}" title="Text / Skript (${e})"></i>`;
    default:
      if (!e || e === 'DATEI') {
        return `<i class="fa-solid fa-file-circle-question text-slate-400 ${sizeClass}" title="Datei ohne Endung (wird bei Text im Editor geöffnet)"></i>`;
      }
      return `<i class="fa-solid fa-file text-slate-400 ${sizeClass}" title="Dateityp: .${e.toLowerCase()}"></i>`;
  }
}

// ==========================================
// AUSWAHL & SORTIERUNG
// ==========================================
function handleFileCheckboxClick(event, path, checkbox) {
  const shouldSelect = !!checkbox.checked;
  if (event && event.shiftKey && state.lastSelectedPath) {
    const anchorIdx = state.currentFiles.findIndex(f => f.path === state.lastSelectedPath);
    const currIdx = state.currentFiles.findIndex(f => f.path === path);
    if (anchorIdx >= 0 && currIdx >= 0) {
      const start = Math.min(anchorIdx, currIdx);
      const end = Math.max(anchorIdx, currIdx);
      for (let i = start; i <= end; i++) {
        if (shouldSelect) {
          state.selectedFilePaths.add(state.currentFiles[i].path);
        } else {
          state.selectedFilePaths.delete(state.currentFiles[i].path);
        }
      }
      if (window.getSelection) {
        try { window.getSelection().removeAllRanges(); } catch (_) {}
      }
    } else if (shouldSelect) {
      state.selectedFilePaths.add(path);
    } else {
      state.selectedFilePaths.delete(path);
    }
  } else {
    if (shouldSelect) {
      state.selectedFilePaths.add(path);
    } else {
      state.selectedFilePaths.delete(path);
    }
  }
  state.lastSelectedPath = path;
  const anchorRow = checkbox ? checkbox.closest('tr') : null;
  const prevTop = anchorRow ? anchorRow.getBoundingClientRect().top : null;
  updateSelectedCounter();
  if (state.viewMode === 'table') {
    document.querySelectorAll('#results-tbody tr[data-file-path]').forEach(tr => {
      const fp = tr.dataset.filePath || '';
      const sel = state.selectedFilePaths.has(fp);
      tr.classList.toggle('selected', sel);
      const cb = tr.querySelector('input[type="checkbox"]');
      if (cb && cb.checked !== sel) cb.checked = sel;
    });
    _dsmSyncSelectAllCheckbox();
    _dsmSyncTopFavBtnState();
    if (typeof dsmRenderMediaBanner === 'function') dsmRenderMediaBanner();
    _dsmKeepRowAnchored(anchorRow, prevTop);
  } else {
    renderResults();
  }
}

function handleResultRowClick(event, file) {
  if (event && event.shiftKey) {
    event.preventDefault();
    if (window.getSelection) {
      try { window.getSelection().removeAllRanges(); } catch (_) {}
    }
    const anchorPath = state.lastSelectedPath || state.activePreviewPath;
    const anchorIdx = anchorPath ? state.currentFiles.findIndex(f => f.path === anchorPath) : -1;
    const currIdx = state.currentFiles.findIndex(f => f.path === file.path);
    if (anchorIdx >= 0 && currIdx >= 0) {
      const start = Math.min(anchorIdx, currIdx);
      const end = Math.max(anchorIdx, currIdx);
      for (let i = start; i <= end; i++) {
        state.selectedFilePaths.add(state.currentFiles[i].path);
      }
    } else {
      state.selectedFilePaths.add(file.path);
    }
    state.lastSelectedPath = file.path;
    updateSelectedCounter();
    renderResults();
    return;
  }

  if (event && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (window.getSelection) {
      try { window.getSelection().removeAllRanges(); } catch (_) {}
    }
    if (state.selectedFilePaths.has(file.path)) {
      state.selectedFilePaths.delete(file.path);
    } else {
      state.selectedFilePaths.add(file.path);
    }
    state.lastSelectedPath = file.path;
    updateSelectedCounter();
    renderResults();
    return;
  }

  state.lastSelectedPath = file.path;
  if (isMobileViewport()) {
    if (file.is_type_folder) {
      dsmOpenTypeFolderInApp(file.path);
      return;
    }
    if (file.is_dir) {
      setLocation(file.path, false);
      return;
    }
    if (!state.previewVisible) {
      togglePreviewPane(true);
    }
    selectPreviewRow(file);
    return;
  }
  if (!state.previewVisible && window.innerWidth >= 1100) {
    togglePreviewPane(true);
  }
  selectPreviewRow(file);
}

function toggleSelectFile(path, checkbox) {
  handleFileCheckboxClick(null, path, checkbox);
}

function toggleSelectAll(masterCheckbox) {
  const scopeFiles = (typeof _dsmGetFilesInScope === 'function' && _dsmNav && _dsmNav.curDir)
    ? _dsmGetFilesInScope(_dsmNav.curDir, true)
    : state.currentFiles;
  if (masterCheckbox.checked) {
    scopeFiles.forEach(f => state.selectedFilePaths.add(f.path));
  } else {
    scopeFiles.forEach(f => state.selectedFilePaths.delete(f.path));
  }
  state.lastSelectedPath = null;
  updateSelectedCounter();
  renderResults();
}

function updateSelectedCounter() {
  const count = state.selectedFilePaths.size;
  const counterEl = document.getElementById('selected-counter');
  if (counterEl) {
    counterEl.textContent = `${count} ausgewählt`;
  }
  const renameBadge = document.getElementById('badge-rename-count');
  if (renameBadge) {
    renameBadge.textContent = count;
    renameBadge.classList.toggle('hidden', count === 0);
  }
  const sevenBadge = document.getElementById('badge-seven-folder-count');
  if (sevenBadge) {
    sevenBadge.textContent = count;
    sevenBadge.classList.toggle('hidden', count === 0);
  }
  const tfBadge = document.getElementById('badge-target-folder-count');
  const tfBtn = document.getElementById('btn-choose-target-folder');
  if (tfBadge) {
    tfBadge.textContent = count;
    tfBadge.classList.toggle('hidden', count === 0);
  }
  if (tfBtn) {
    tfBtn.classList.toggle('dsm-has-selection', count > 0);
  }
  const deleteBtn = document.getElementById('btn-delete-selected');
  const deleteCountEl = document.getElementById('delete-selected-count');
  if (deleteBtn) {
    if (deleteCountEl) {
      deleteCountEl.textContent = count;
    }
    deleteBtn.classList.toggle('hidden', count === 0);
  }
  const icloudEpubSplit = document.getElementById('dsm-icloud-epubs-split');
  const icloudEpubCountEl = document.getElementById('badge-icloud-epubs-count');
  if (icloudEpubSplit) {
    if (icloudEpubCountEl) icloudEpubCountEl.textContent = count;
    icloudEpubSplit.classList.toggle('hidden', count === 0);
  }
  if (count > 0 && !_dsmIcloudStatusFetched && typeof dsmEnsureIcloudTargetLoaded === 'function') {
    dsmEnsureIcloudTargetLoaded();
  }
  const bulkActions = document.getElementById('results-bulk-actions');
  if (bulkActions) {
    bulkActions.classList.toggle('has-icloud-epubs', count > 0);
  }
  updateStickyHeaderPositions();
}

function sortResults(column) {
  if (state.justDraggedCol || state.isResizingColumn) return;
  if (state.sortCol === column) {
    state.sortAsc = !state.sortAsc;
  } else {
    state.sortCol = column;
    state.sortAsc = true;
  }
  applySorting();
  renderResults();

  const colNames = {
    ext: 'Dateityp',
    name: 'Dateiname',
    folder: 'Gefunden in (Pfad)',
    size: 'Dateigröße',
    modified: 'Änderungsdatum',
    dup_status: 'Original / Duplikat',
    category_label: 'Erkannte Kategorie',
    target_sub: 'Zielordner'
  };
  const dirLabel = state.sortAsc ? 'aufsteigend ▲' : 'absteigend ▼';
  showToast(`Sortiert nach ${colNames[column] || column} (${dirLabel})`, 'info');
}

function applySorting() {
  state.currentFiles.sort((a, b) => {
    if (state.sortCol === 'ext') {
      const extA = ((a.ext && a.ext !== 'DATEI') ? a.ext : 'ZZZ_DATEI').toLowerCase();
      const extB = ((b.ext && b.ext !== 'DATEI') ? b.ext : 'ZZZ_DATEI').toLowerCase();
      if (extA < extB) return state.sortAsc ? -1 : 1;
      if (extA > extB) return state.sortAsc ? 1 : -1;
      const nameA = (a.name || '').toLowerCase();
      const nameB = (b.name || '').toLowerCase();
      return nameA.localeCompare(nameB, 'de');
    }

    if (state.sortCol === 'dup_status') {
      const rank = s => (s === 'Original' ? 0 : s === 'Duplikat' ? 1 : (s && s.includes('Cloud') ? 2 : 3));
      const rA = rank(a.dup_status);
      const rB = rank(b.dup_status);
      if (rA !== rB) return state.sortAsc ? (rA - rB) : (rB - rA);
      const gA = (a.dup_group || a.name || '').toLowerCase();
      const gB = (b.dup_group || b.name || '').toLowerCase();
      return gA.localeCompare(gB, 'de');
    }

    if (state.sortCol === 'size') {
      const sA = Number(a.size || 0);
      const sB = Number(b.size || 0);
      return state.sortAsc ? (sA - sB) : (sB - sA);
    }

    let valA = a[state.sortCol] ?? '';
    let valB = b[state.sortCol] ?? '';
    if (typeof valA === 'string' && typeof valB === 'string') {
      const cmp = valA.localeCompare(valB, 'de', { sensitivity: 'base' });
      if (cmp !== 0) return state.sortAsc ? cmp : -cmp;
      if (state.sortCol === 'name') {
        const dRank = s => (s === 'Original' ? 0 : s === 'Duplikat' ? 1 : 2);
        return dRank(a.dup_status) - dRank(b.dup_status);
      }
      return 0;
    }
    if (valA < valB) return state.sortAsc ? -1 : 1;
    if (valA > valB) return state.sortAsc ? 1 : -1;
    return 0;
  });
}

// ==========================================
// DATEIAKTIONEN: ÖFFNEN, ÖFFNEN MIT, BEARBEITEN, DRUCKEN, TEAMS, MAIL
// ==========================================
function triggerDesktopProtocol(url) {
  const a = document.createElement('a');
  a.href = url;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 1000);
}

async function openFile(path) {
  if (!path) return;
  // Auf iPhone / iPad / Remote-Browser im WLAN IMMER direkt auf dem Gerät öffnen, niemals auf dem PC!
  if (isRemoteClient()) {
    openFileOnRemoteDevice(path);
    return;
  }
  try {
    const res = await fetch('/api/open-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    });
    const d = await res.json();
    if (d.success) {
      if (d.remote_open && d.view_url) {
        openFileOnRemoteDevice(path);
        return;
      }
      if (d.use_browser_protocol && d.protocol_url) {
        triggerDesktopProtocol(d.protocol_url);
      }
      showToast(d.message || 'Datei wird in App geöffnet...', 'success');
    } else {
      showToast(d.error || 'Fehler beim Öffnen', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function openWith(path) {
  try {
    const res = await fetch('/api/open-with', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    });
    const d = await res.json();
    if (d.success) {
      showToast(d.message || 'Windows "App auswählen" geöffnet. Bitte Taskleiste beachten.', 'info');
    } else {
      showToast(d.error || 'Fehler beim Aufrufen', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function editFile(path) {
  try {
    const res = await fetch('/api/edit-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    });
    const d = await res.json();
    if (d.success) {
      showToast(d.message || 'Datei im Bearbeitungsprogramm geöffnet', 'info');
    } else {
      showToast(d.error || 'Fehler beim Bearbeiten', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function saveFileContent(path, content) {
  try {
    const res = await fetch('/api/save-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path, content: content })
    });
    const d = await res.json();
    if (d.success) {
      showToast('💾 Änderungen erfolgreich auf Festplatte gespeichert!', 'success');
      if (state.previewVisible && state.activePreviewPath === path) {
        loadPreviewPaneForPath(path);
      }
    } else {
      showToast(d.error || 'Fehler beim Speichern', 'error');
    }
  } catch (err) {
    showToast(`Fehler beim Speichern: ${err.message}`, 'error');
  }
}

async function openFolder(path) {
  if (!path) return;
  // Auf iPhone / iPad / Remote-Browser: Vollbild/Vorschau schließen und Ordner direkt in der Web-Ansicht öffnen!
  if (isRemoteClient()) {
    const hasExt = /\\[^\\]+\.[a-z0-9]{1,8}$/i.test(path);
    const targetDir = hasExt ? path.replace(/\\[^\\]+$/, '') : path;
    if (typeof dsmTogglePreviewFullscreen === 'function') dsmTogglePreviewFullscreen(true);
    if (state.previewVisible && typeof togglePreviewPane === 'function') togglePreviewPane(false);
    if (targetDir) {
      setLocation(targetDir, false);
      showToast('📂 Ordner wird direkt hier geöffnet…', 'info');
    }
    return;
  }
  try {
    const res = await fetch('/api/open-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    });
    const d = await res.json();
    if (d.success) {
      if (d.remote_folder && d.folder) {
        setLocation(d.folder, false);
        showToast('📂 Ordner wird direkt hier geöffnet…', 'info');
        return;
      }
      if (d.use_browser_protocol && d.protocol_url) {
        triggerDesktopProtocol(d.protocol_url);
      }
      showToast(d.message || 'Im Windows Explorer geöffnet', 'info');
    } else {
      showToast(d.error || 'Pfad konnte nicht geöffnet werden', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function printSingleFile(path) {
  try {
    showToast('Druckauftrag wird an Windows übergeben...', 'info');
    const res = await fetch('/api/print-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    });
    const d = await res.json();
    if (d.success) {
      showToast('Druckauftrag erfolgreich an Standarddrucker gesendet!', 'success');
    } else {
      showToast(d.error || 'Druckfehler', 'error');
    }
  } catch (err) {
    showToast(`Druckfehler: ${err.message}`, 'error');
  }
}

function printSearchResults() {
  window.print();
}

// MS Teams Integration: Datei in Clipboard ablegen für direktes Strg+V
async function copyTeams(path) {
  try {
    const res = await fetch('/api/copy-teams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    });
    const d = await res.json();
    if (d.success) {
      showToast('✨ Datei für Teams kopiert! Wechsle zu MS Teams und drücke einfach [Strg + V] zum Senden.', 'success', 6000);
    } else {
      showToast(d.error || 'Kopierfehler', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function sendEmail(path) {
  try {
    const clientLabel = getEmailClientLabel(state.emailClient);
    showToast(`Bereite E-Mail vor (${clientLabel})...`, 'info');
    const res = await fetch('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path, client: state.emailClient })
    });
    let d;
    try {
      d = await res.json();
    } catch (parseErr) {
      d = { success: false, error: 'Server-Antwort konnte nicht verarbeitet werden.' };
    }
    if (d.success) {
      if (d.web_url) {
        window.open(d.web_url, '_blank');
      }
      showToast(d.message || 'E-Mail geöffnet!', 'success', 6000);
    } else {
      showToast(d.error || 'Mail-Fehler', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// ==========================================
// E-MAIL CLIENT VERWALTUNG (Thunderbird, GMail, Outlook, Standard)
// ==========================================
function getEmailClientLabel(client) {
  switch (client) {
    case 'icloud': return 'Apple iCloud Mail';
    case 'gmail': return 'Google Mail (GMail)';
    case 'thunderbird': return 'Thunderbird';
    case 'outlook': return 'Outlook (klassisch)';
    case 'outlook_new': return 'Outlook (neu)';
    default: return 'Windows-Standard';
  }
}

function updateEmailClientUI() {
  const client = state.emailClient || 'gmail';

  // 1. Settings Modal
  const currentTextEl = document.getElementById('settings-email-current');
  if (currentTextEl) currentTextEl.textContent = getEmailClientLabel(client);

  const clients = ['gmail', 'icloud', 'thunderbird', 'outlook', 'outlook_new', 'default'];
  clients.forEach(c => {
    const btn = document.getElementById(`btn-email-${c}`);
    if (btn) {
      if (c === client) {
        btn.className = 'py-2 px-3 rounded-lg border border-indigo-500/60 bg-indigo-500/25 text-white font-bold flex items-center justify-center gap-2 transition text-xs shadow-sm active:scale-95';
      } else {
        btn.className = 'py-2 px-3 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 font-medium flex items-center justify-center gap-2 transition hover:bg-slate-800 text-xs active:scale-95';
      }
    }

    // 2. Share Modal Pills
    const pill = document.getElementById(`share-pill-${c}`);
    if (pill) {
      if (c === client) {
        pill.className = 'py-1 px-1.5 rounded-lg text-[11px] font-bold border border-indigo-500/60 bg-indigo-500/25 text-white flex items-center justify-center gap-1 transition shadow-sm';
      } else {
        pill.className = 'py-1 px-1.5 rounded-lg text-[11px] font-medium border border-slate-700 bg-slate-900 text-slate-400 hover:text-white hover:bg-slate-800 flex items-center justify-center gap-1 transition';
      }
    }
  });

  // 3. Share Modal Main Option
  const badgeEl = document.getElementById('share-email-badge');
  if (badgeEl) badgeEl.textContent = getEmailClientLabel(client);

  const descEl = document.getElementById('share-email-desc');
  if (descEl) {
    if (client === 'icloud') {
      descEl.textContent = 'Öffnet iCloud Mail im Browser & kopiert Datei für [Strg + V]';
    } else if (client === 'gmail') {
      descEl.textContent = 'Öffnet Google Mail im Browser & kopiert Datei für [Strg + V]';
    } else if (client === 'thunderbird') {
      descEl.textContent = 'Öffnet Thunderbird & kopiert Datei für [Strg + V]';
    } else if (client === 'outlook_new') {
      descEl.textContent = 'Öffnet neues Outlook & kopiert Datei für [Strg + V]';
    } else if (client === 'outlook') {
      descEl.textContent = 'Öffnet klassisches Outlook mit angehängter Datei';
    } else {
      descEl.textContent = 'Öffnet Standard-Mail-App & kopiert Datei für [Strg + V]';
    }
  }

  const iconEl = document.getElementById('share-email-icon');
  const iconBox = document.getElementById('share-email-icon-box');
  if (iconEl && iconBox) {
    if (client === 'icloud') {
      iconEl.className = 'fa-solid fa-cloud text-sky-400';
      iconBox.className = 'w-10 h-10 rounded-xl bg-sky-500/20 text-sky-400 flex items-center justify-center text-lg';
    } else if (client === 'gmail') {
      iconEl.className = 'fa-solid fa-envelope text-red-500';
      iconBox.className = 'w-10 h-10 rounded-xl bg-red-500/20 text-red-400 flex items-center justify-center text-lg';
    } else if (client === 'thunderbird') {
      iconEl.className = 'fa-solid fa-dove text-sky-400';
      iconBox.className = 'w-10 h-10 rounded-xl bg-sky-500/20 text-sky-400 flex items-center justify-center text-lg';
    } else if (client === 'outlook_new') {
      iconEl.className = 'fa-solid fa-envelope-open-text text-sky-400';
      iconBox.className = 'w-10 h-10 rounded-xl bg-sky-500/20 text-sky-400 flex items-center justify-center text-lg';
    } else if (client === 'outlook') {
      iconEl.className = 'fa-solid fa-envelope-open-text text-blue-400';
      iconBox.className = 'w-10 h-10 rounded-xl bg-blue-500/20 text-blue-400 flex items-center justify-center text-lg';
    } else {
      iconEl.className = 'fa-solid fa-desktop text-emerald-400';
      iconBox.className = 'w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-lg';
    }
  }
}

async function setEmailClient(client, showNotice = true) {
  state.emailClient = client;
  updateEmailClientUI();
  try {
    const res = await fetch('/api/set-email-client', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: client })
    });
    const d = await res.json();
    if (d.success && showNotice) {
      showToast(`Standard-Mail: ${getEmailClientLabel(client)} ausgewählt`, 'info');
    }
  } catch (err) {
    console.error('Fehler beim Speichern des Mail-Clients:', err);
  }
}

function updateCoverRotateSecUI() {
  const sec = Math.max(3, Math.min(120, Math.round(Number(state.coverRotateSec || (typeof _dsmMusic !== 'undefined' && _dsmMusic.coverRotateSec) || 7))));
  const badge = document.getElementById('settings-cover-sec-badge');
  if (badge) badge.textContent = `alle ${sec} Sek.`;
  const inp = document.getElementById('input-cover-rotate-sec');
  if (inp) inp.value = String(sec);
  document.querySelectorAll('#settings-cover-sec-presets .dsm-cover-sec-btn').forEach(btn => {
    btn.classList.toggle('is-active', Number(btn.dataset.coverSec) === sec);
  });
  const rotBtn = document.getElementById('dsm-mp-cover-rot');
  if (rotBtn) rotBtn.title = `Automatisches Wechseln zwischen Front-, Back- & Booklet-Covern (alle ${sec} Sek.)`;
}

async function setCoverRotateSec(seconds, showNotice = true) {
  const num = Number(seconds);
  const val = Math.max(3, Math.min(120, Number.isFinite(num) ? Math.round(num) : 7));
  state.coverRotateSec = val;
  if (typeof _dsmMusic !== 'undefined') _dsmMusic.coverRotateSec = val;
  updateCoverRotateSecUI();
  if (typeof _dsmSyncCoverTimer === 'function') _dsmSyncCoverTimer();
  try {
    const res = await fetch('/api/set-cover-rotate-sec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seconds: val })
    });
    const d = await res.json();
    if (d && d.success && showNotice) {
      showToast(`Cover-Wechsel: alle ${val} Sek. (Player & TV)`, 'info');
    }
  } catch (err) {
    console.error('Fehler beim Speichern der Cover-Wechsel-Zeit:', err);
  }
}

function applyCustomCoverRotateSec() {
  const inp = document.getElementById('input-cover-rotate-sec');
  const raw = inp ? parseInt(inp.value, 10) : 7;
  if (!Number.isFinite(raw)) {
    showToast('Bitte eine Zahl zwischen 3 und 120 Sekunden eingeben.', 'warning');
    return;
  }
  setCoverRotateSec(raw, true);
}

// ==========================================
// MODAL: TEILEN & VERSENDEN
// ==========================================
function openShareModal(path, filename) {
  document.getElementById('share-modal-path').value = path;
  document.getElementById('share-modal-filename').textContent = filename;
  updateEmailClientUI();
  document.getElementById('modal-share').classList.remove('hidden');
}

function closeShareModal() {
  document.getElementById('modal-share').classList.add('hidden');
}

function actionCopyTeamsFromModal() {
  const p = document.getElementById('share-modal-path').value;
  closeShareModal();
  copyTeams(p);
}

function actionSendEmailFromModal() {
  const p = document.getElementById('share-modal-path').value;
  closeShareModal();
  sendEmail(p);
}

function actionPrintFromModal() {
  const p = document.getElementById('share-modal-path').value;
  closeShareModal();
  printSingleFile(p);
}

function actionOpenWithFromModal() {
  const p = document.getElementById('share-modal-path').value;
  closeShareModal();
  openWith(p);
}

function actionEditFromModal() {
  const p = document.getElementById('share-modal-path').value;
  closeShareModal();
  editFile(p);
}

function openWithFromPreview() {
  if (currentPreviewPath) {
    openWith(currentPreviewPath);
  }
}

function editFileFromPreview() {
  if (currentPreviewPath) {
    editFile(currentPreviewPath);
  }
}

// ==========================================
// DATEI VORSCHAU MODAL
// ==========================================
// 7. VORSCHAU (EINZIGE SEITEN-VORSCHAU RECHTS)
// ==========================================
async function previewFile(path) {
  if (path) {
    openFile(path);
  }
}

// ==========================================
// EINZEL-UMBENENNUNG
// ==========================================
function dsmUpdateSingleRenamePreview() {
  const inp = document.getElementById('single-rename-input');
  const prevEl = document.getElementById('single-rename-preview-text');
  if (!inp || !prevEl) return;
  const raw = inp.value.trim();
  const isDir = inp.dataset.isDir === '1';
  const extLocked = inp.dataset.extLocked === '1';
  const lockedExt = inp.dataset.lockedExt || '';
  const finalName = (!isDir && extLocked && lockedExt) ? `${raw}${lockedExt}` : raw;
  prevEl.textContent = finalName || '—';
}

function dsmRenameToggleEditExt() {
  const inp = document.getElementById('single-rename-input');
  const badge = document.getElementById('single-rename-ext-badge');
  const btn = document.getElementById('btn-single-rename-edit-ext');
  if (!inp || inp.dataset.isDir === '1') return;
  const lockedExt = inp.dataset.lockedExt || '';
  if (!lockedExt) return;
  const currentlyLocked = inp.dataset.extLocked === '1';
  if (currentlyLocked) {
    inp.dataset.extLocked = '0';
    inp.value = `${inp.value}${lockedExt}`;
    if (badge) badge.classList.add('hidden');
    if (btn) btn.innerHTML = '<i class="fa-solid fa-lock-open text-[10px] mr-1"></i><span>Endung wieder schützen</span>';
  } else {
    const { stem, ext } = _splitFileExt(inp.value);
    if (ext) inp.dataset.lockedExt = ext;
    inp.dataset.extLocked = '1';
    inp.value = stem;
    if (badge) {
      badge.textContent = inp.dataset.lockedExt;
      badge.classList.remove('hidden');
    }
    if (btn) btn.innerHTML = '<i class="fa-solid fa-lock text-[10px] mr-1"></i><span>Endung ändern</span>';
  }
  dsmUpdateSingleRenamePreview();
  inp.focus();
}

function dsmRenameApplyQuickClean(mode) {
  const inp = document.getElementById('single-rename-input');
  if (!inp) return;
  const isDir = inp.dataset.isDir === '1';
  const origName = inp.dataset.origName || '';
  const { stem: origStem } = isDir ? { stem: origName } : _splitFileExt(origName);
  if (mode === 'reset') {
    inp.value = (inp.dataset.extLocked === '1' || isDir) ? origStem : origName;
  } else if (mode === 'brackets') {
    let s = inp.value;
    s = s.replace(/\s*[\(\[](?:[^()\[\]]*(?:kbit|kbps|aac|mp3|flac|wav|hq|hd|official|video|lyric|audio|cover|remix|remaster|intro|synth|bloodman|\d{4})[^()\[\]]*)[\)\]]/gi, ' ');
    s = s.replace(/\s*\([^)]*\)\s*$/g, ' ');
    s = s.replace(/\s*\[[^\]]*\]\s*$/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (s) inp.value = s;
  } else if (mode === 'underscores') {
    inp.value = inp.value.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  dsmUpdateSingleRenamePreview();
  inp.focus();
}

function openSingleRename(path, name) {
  const inp = document.getElementById('single-rename-input');
  const badge = document.getElementById('single-rename-ext-badge');
  const extBtn = document.getElementById('btn-single-rename-edit-ext');
  const origTextEl = document.getElementById('single-rename-orig-text');
  const btnBrackets = document.getElementById('btn-rename-clean-brackets');
  const btnUnder = document.getElementById('btn-rename-clean-underscores');
  const rec = (state.currentFiles || []).find(f => f.path === path) || (state.allRawFiles || []).find(f => f.path === path);
  const isDir = !!(rec && (rec.is_dir || String(rec.type || '').toUpperCase() === 'ORDNER'));
  const origName = name || path.split('\\').pop() || '';
  const { stem, ext } = isDir ? { stem: origName, ext: '' } : _splitFileExt(origName);

  document.getElementById('single-rename-oldpath').value = path;
  inp.dataset.origName = origName;
  inp.dataset.isDir = isDir ? '1' : '0';
  inp.dataset.lockedExt = ext || '';
  inp.dataset.extLocked = (!isDir && ext) ? '1' : '0';
  inp.value = (!isDir && ext) ? stem : origName;

  if (origTextEl) origTextEl.textContent = origName;
  if (badge) {
    badge.textContent = ext || '';
    badge.classList.toggle('hidden', isDir || !ext);
  }
  if (extBtn) {
    extBtn.classList.toggle('hidden', isDir || !ext);
    extBtn.innerHTML = '<i class="fa-solid fa-lock text-[10px] mr-1"></i><span>Endung ändern</span>';
  }
  if (btnBrackets) btnBrackets.classList.toggle('hidden', !/[\(\[\)\]]/.test(stem));
  if (btnUnder) btnUnder.classList.toggle('hidden', !stem.includes('_'));

  const titleEl = document.getElementById('single-rename-title');
  const labelEl = document.getElementById('single-rename-label');
  if (titleEl) titleEl.textContent = isDir ? 'Ordner umbenennen' : 'Datei umbenennen';
  if (labelEl) labelEl.textContent = isDir ? 'Neuer Ordnername:' : 'Neuer Dateiname (Endung geschützt):';

  dsmUpdateSingleRenamePreview();
  document.getElementById('modal-single-rename').classList.remove('hidden');
  // Sofort fokussieren (kein 100ms-Loch, in dem Leertaste/Pfeiltasten die Musik pausieren!)
  try {
    inp.focus();
    inp.select();
  } catch (_) {}
  requestAnimationFrame(() => {
    try {
      inp.focus();
      inp.select();
    } catch (_) {}
  });
}

function closeSingleRenameModal() {
  document.getElementById('modal-single-rename').classList.add('hidden');
}

function _splitFileExt(fname) {
  const s = (fname || '').trim();
  const dot = s.lastIndexOf('.');
  if (dot <= 0 || dot === s.length - 1) return { stem: s, ext: '' };
  return { stem: s.slice(0, dot), ext: s.slice(dot) };
}

async function submitSingleRename() {
  const oldPath = document.getElementById('single-rename-oldpath').value;
  const inp = document.getElementById('single-rename-input');
  let rawVal = inp.value.trim();
  if (!rawVal) {
    showToast('Bitte einen neuen Namen eingeben', 'error');
    return;
  }

  const isDir = inp.dataset.isDir === '1';
  const extLocked = inp.dataset.extLocked === '1';
  const lockedExt = inp.dataset.lockedExt || '';
  let newName = (!isDir && extLocked && lockedExt) ? `${rawVal}${lockedExt}` : rawVal;
  const origName = inp.dataset.origName || oldPath.split('\\').pop().split('/').pop() || '';
  const { ext: oldExt } = _splitFileExt(origName);
  const { ext: newExt } = _splitFileExt(newName);

  // Sicherheitsschutz für Dateiendungen (.mkv, .pdf, .docx, ...) – gilt nur für Dateien, nicht für Ordner
  if (!isDir && !extLocked && oldExt && newExt.toLowerCase() !== oldExt.toLowerCase()) {
    if (!newExt) {
      const keepExt = await showConfirmDialog({
        title: `Dateiendung „${oldExt}“ fehlt`,
        message: `Du hast die Dateiendung „${oldExt}“ entfernt. Ohne Endung kann Windows die Datei evtl. nicht mehr öffnen.`,
        detail: `Soll die Datei sicher mit der ursprünglichen Endung als „${newName}${oldExt}“ gespeichert werden?`,
        confirmText: `Mit ${oldExt} speichern`,
        cancelText: 'Zurück zum Bearbeiten',
        type: 'warning'
      });
      if (!keepExt) {
        inp.focus();
        return;
      }
      newName = `${newName}${oldExt}`;
    } else {
      const proceed = await showConfirmDialog({
        title: `Dateiendung ändern (${oldExt} → ${newExt})?`,
        message: `Achtung: Die Dateiendung wird von „${oldExt}“ auf „${newExt}“ geändert.`,
        detail: 'Durch das Ändern der Dateiendung kann die Datei unbrauchbar werden oder sich nicht mehr mit dem richtigen Programm öffnen lassen.',
        confirmText: `Trotzdem auf ${newExt} ändern`,
        cancelText: 'Abbrechen',
        type: 'warning'
      });
      if (!proceed) {
        inp.focus();
        return;
      }
    }
  }

  // Nur falls exakt die GERADE laufende Audiodatei umbenannt wird, Handle kurz für Windows freigeben & danach nahtlos fortsetzen!
  const audioEl = document.getElementById('dsm-global-audio');
  const oldLow = String(oldPath || '').toLowerCase();
  const isPlayingThisTrack = Boolean(
    !isDir && _dsmMusic && _dsmMusic.currentPath && _dsmMusic.currentPath.toLowerCase() === oldLow && audioEl
  );
  const wasPlayingSame = Boolean(isPlayingThisTrack && !audioEl.paused && !audioEl.ended);
  const resumeAt = (isPlayingThisTrack && Number.isFinite(audioEl.currentTime)) ? audioEl.currentTime : 0;
  if (isPlayingThisTrack) {
    try { audioEl.pause(); audioEl.removeAttribute('src'); audioEl.load(); } catch (_) {}
  }

  try {
    const res = await fetch('/api/rename-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: oldPath, new_name: newName })
    });
    const d = await res.json();
    if (d.success) {
      const newPath = d.new_path || (oldPath.slice(0, oldPath.lastIndexOf('\\') + 1) + newName);
      const finalExt = isDir ? 'ORDNER' : (_splitFileExt(newName).ext.replace(/^\./, '').toUpperCase() || '');

      const _patchList = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(item => {
          if (!item || !item.path) return;
          const pLow = String(item.path).toLowerCase();
          if (pLow === oldLow) {
            item.path = newPath;
            item.name = newName;
            if (!isDir && finalExt) item.ext = finalExt;
          } else if (isDir && pLow.startsWith(oldLow + '\\')) {
            item.path = newPath + item.path.slice(oldPath.length);
            if (item.folder && String(item.folder).toLowerCase().startsWith(oldLow)) {
              item.folder = newPath + item.folder.slice(oldPath.length);
            }
          }
        });
      };
      _patchList(state.currentFiles);
      _patchList(state.allRawFiles);
      if (_dsmMusic && Array.isArray(_dsmMusic.playlist)) _patchList(_dsmMusic.playlist);

      if (state.selectedFilePaths && state.selectedFilePaths.has(oldPath)) {
        state.selectedFilePaths.delete(oldPath);
        state.selectedFilePaths.add(newPath);
      }

      showToast(isDir ? 'Ordner erfolgreich umbenannt!' : 'Datei erfolgreich umbenannt!', 'success');
      closeSingleRenameModal();
      applySorting();
      renderResults();

      if (state.activePreviewPath && state.activePreviewPath.toLowerCase() === oldLow) {
        state.activePreviewPath = newPath;
        if (isPlayingThisTrack) {
          _dsmMusic.autoPlayPending = wasPlayingSame;
          _dsmMusic.currentPath = '';
          loadPreviewPaneForPath(newPath);
          if (resumeAt > 0.5 && audioEl) {
            const restorePos = () => {
              audioEl.removeEventListener('loadedmetadata', restorePos);
              try { audioEl.currentTime = resumeAt; } catch (_) {}
            };
            audioEl.addEventListener('loadedmetadata', restorePos);
          }
        } else {
          const nameEl = document.getElementById('preview-pane-name');
          if (nameEl) nameEl.textContent = newName;
        }
      }
    } else {
      if (isPlayingThisTrack) {
        _dsmMusic.autoPlayPending = wasPlayingSame;
        _dsmMusic.currentPath = '';
        loadPreviewPaneForPath(oldPath);
      }
      showToast(d.error || 'Fehler beim Umbenennen', 'error');
    }
  } catch (err) {
    if (isPlayingThisTrack) {
      _dsmMusic.autoPlayPending = wasPlayingSame;
      _dsmMusic.currentPath = '';
      loadPreviewPaneForPath(oldPath);
    }
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// In Windows Papierkorb werfen
async function deleteSingleFile(path, isDirHint = false) {
  const filename = path.split('\\').pop().split('/').pop();
  const matchObj = (state.currentFiles || []).find(f => f && f.path === path);
  const isDirItem = Boolean(isDirHint || (matchObj && matchObj.is_dir));
  const itemWord = isDirItem ? 'Ordner' : 'Datei';
  const confirmed = await showConfirmDialog({
    title: `${itemWord} in den Papierkorb verschieben`,
    message: `Soll ${isDirItem ? 'der Ordner' : 'die Datei'} "${filename}" sicher in den Windows-Papierkorb verschoben werden?`,
    detail: `Pfad: ${toGermanDisplayPath(path)}\n\n${isDirItem ? 'Der Ordner und sein Inhalt können' : 'Die Datei kann'} jederzeit aus dem Windows-Papierkorb wiederhergestellt werden.`,
    confirmText: 'In den Papierkorb',
    cancelText: 'Abbrechen',
    type: 'danger'
  });
  if (!confirmed) return;
  try {
    const res = await fetch('/api/delete-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [path] })
    });
    const d = await res.json();
    if (d.success && d.success.length > 0) {
      showToast(`${itemWord} in Papierkorb verschoben.`, 'info');
      const normDel = String(path || '').replace(/[\\/]+$/, '').toLowerCase();
      const _keepAfterDel = (f) => {
        if (!f || !f.path) return false;
        const fp = String(f.path).replace(/[\\/]+$/, '').toLowerCase();
        return fp !== normDel && !fp.startsWith(normDel + '\\');
      };
      state.currentFiles = state.currentFiles.filter(_keepAfterDel);
      if (state.allRawFiles) {
        state.allRawFiles = state.allRawFiles.filter(_keepAfterDel);
      }
      Array.from(state.selectedFilePaths).forEach(sp => {
        const sLow = String(sp || '').replace(/[\\/]+$/, '').toLowerCase();
        if (sLow === normDel || sLow.startsWith(normDel + '\\')) state.selectedFilePaths.delete(sp);
      });
      updateSelectedCounter();
      const statCount = document.getElementById('stat-count');
      if (statCount) statCount.textContent = state.currentFiles.length;
      const statSize = document.getElementById('stat-size');
      if (statSize) {
        const totalBytes = state.currentFiles.reduce((acc, cur) => acc + (cur.size || 0), 0);
        statSize.textContent = formatBytes(totalBytes);
      }
      renderResults();
    } else {
      showToast('Löschfehler aufgetreten', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// Massen-Löschen: Alle ausgewählten Dateien in den Windows-Papierkorb verschieben
async function deleteSelectedFiles() {
  const count = state.selectedFilePaths.size;
  if (count === 0) {
    showToast('Keine Dateien ausgewählt.', 'warning');
    return;
  }
  const pathsToDelete = Array.from(state.selectedFilePaths);
  const confirmed = await showConfirmDialog({
    title: `${count} Datei${count > 1 ? 'en' : ''} in den Papierkorb verschieben`,
    message: `Sollen wirklich alle ${count} ausgewählten Dateien sicher in den Windows-Papierkorb verschoben werden?`,
    detail: `Betroffene Dateien: ${count}\n\nDateien können jederzeit aus dem Windows-Papierkorb wiederhergestellt werden.`,
    confirmText: `${count} Datei${count > 1 ? 'en' : ''} löschen`,
    cancelText: 'Abbrechen',
    type: 'danger'
  });
  if (!confirmed) return;

  try {
    const res = await fetch('/api/delete-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: pathsToDelete })
    });
    const d = await res.json();
    if (d.success && d.success.length > 0) {
      const deletedCount = d.success.length;
      const deletedSet = new Set(d.success);
      state.currentFiles = state.currentFiles.filter(f => !deletedSet.has(f.path));
      if (state.allRawFiles) {
        state.allRawFiles = state.allRawFiles.filter(f => !deletedSet.has(f.path));
      }
      state.selectedFilePaths.clear();
      updateSelectedCounter();

      const statCount = document.getElementById('stat-count');
      if (statCount) statCount.textContent = state.currentFiles.length;
      const statSize = document.getElementById('stat-size');
      if (statSize) {
        const totalBytes = state.currentFiles.reduce((acc, cur) => acc + (cur.size || 0), 0);
        statSize.textContent = formatBytes(totalBytes);
      }

      const masterCb = document.getElementById('select-all-checkbox');
      if (masterCb) masterCb.checked = false;

      applySorting();
      renderResults();

      if (d.errors && d.errors.length > 0) {
        showToast(`${deletedCount} Datei(en) in den Papierkorb verschoben (${d.errors.length} Fehler).`, 'warning');
      } else {
        showToast(`🗑️ ${deletedCount} Datei(en) sicher in den Papierkorb verschoben!`, 'success');
      }
    } else {
      showToast(d.error || 'Fehler beim Löschen der ausgewählten Dateien.', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// ==========================================
// DOPPEL-ELIMINIERUNG (DUPLIKATE FINDEN)
// ==========================================
function dsmGetActiveDupDir(preferInput = false) {
  if (preferInput) {
    const inpVal = (document.getElementById('dup-target-dir-input')?.value || '').trim();
    if (inpVal && !_isScopePlaceholderPath(inpVal)) return inpVal;
  }
  const navDir = (_dsmNav && _dsmNav.curDir) ? _dsmNav.curDir.trim() : '';
  if (navDir && !_isScopePlaceholderPath(navDir)) return navDir;
  const rawTarget = (document.getElementById('target-directory')?.value || '').trim();
  if (rawTarget && !_isScopePlaceholderPath(rawTarget)) return rawTarget;
  return '';
}

function dsmUpdateDupActiveDirBanner(dir) {
  const inp = document.getElementById('dup-target-dir-input');
  if (!inp) return;
  if (dir) {
    inp.value = dir;
    inp.title = dir;
  }
}

async function dsmBrowseDupDir() {
  const curDir = dsmGetActiveDupDir(true);
  try {
    const res = await fetch('/api/browse-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initial_dir: curDir })
    });
    const d = await res.json();
    if (d && d.success && d.path) {
      dsmUpdateDupActiveDirBanner(d.path);
      state._lastDupScannedDir = d.path;
      runDuplicateDetection(d.path);
    }
  } catch (_) {
    showToast('Ordnerauswahl konnte nicht geöffnet werden.', 'error');
  }
}

async function analyzeDuplicatesFromSearch() {
  const activeDir = dsmGetActiveDupDir(false);
  dsmUpdateDupActiveDirBanner(activeDir);
  let list = [];
  if (_dsmNav && _dsmNav.curDir && typeof _dsmGetFilesInScope === 'function') {
    list = _dsmGetFilesInScope(_dsmNav.curDir, _dsmNav.allLevels);
  }
  if (!list.length) list = state.currentFiles || [];
  if (list.length === 0) {
    if (activeDir) {
      startDuplicateScanFromCurrentPath();
      return;
    }
    showToast('Führe zuerst eine Suche aus!', 'info');
    return;
  }
  if (state.activeTab !== 'duplicates') switchTab('duplicates');
  state._lastDupScannedDir = activeDir || '__search__';
  runDuplicateDetection(list);
}

function startDuplicateScanFromCurrentPath() {
  const dir = dsmGetActiveDupDir(true);
  dsmUpdateDupActiveDirBanner(dir);
  if (!dir) {
    showToast('Kein Ordner aktiv – bitte zuerst einen Ordner wählen.', 'info');
    return;
  }
  state._lastDupScannedDir = dir;
  runDuplicateDetection(dir);
}

function dsmSetDupMode(mode) {
  state.dupMode = (mode === 'same_name') ? 'same_name' : 'hash';
  const bHash = document.getElementById('btn-dup-mode-hash');
  const bName = document.getElementById('btn-dup-mode-name');
  if (bHash) bHash.classList.toggle('is-active', state.dupMode === 'hash');
  if (bName) bName.classList.toggle('is-active', state.dupMode === 'same_name');
  const dir = dsmGetActiveDupDir(true);
  if (dir) {
    state._lastDupScannedDir = dir;
    runDuplicateDetection(dir);
  }
}

async function runDuplicateDetection(target) {
  const spinner = document.getElementById('dup-spinner');
  const emptyState = document.getElementById('dup-empty-state');
  const statsBar = document.getElementById('dup-stats-bar');
  const groupsContainer = document.getElementById('dup-groups-container');
  const mode = state.dupMode === 'same_name' ? 'same_name' : 'hash';

  spinner.classList.remove('hidden');
  emptyState.classList.add('hidden');
  statsBar.classList.add('hidden');
  groupsContainer.innerHTML = '';
  state.duplicateSelectedPaths.clear();

  try {
    const isList = Array.isArray(target);
    const body = isList ? { files: target, mode } : { directory: target, mode };

    const res = await fetch('/api/find-duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    state.duplicateData = data;

    const btnM4a = document.getElementById('btn-dup-keep-m4a');
    const btnMp3 = document.getElementById('btn-dup-keep-mp3');
    const isSameName = mode === 'same_name';
    if (btnM4a) btnM4a.classList.toggle('hidden', !isSameName);
    if (btnMp3) btnMp3.classList.toggle('hidden', !isSameName);

    if (!data.sets || data.sets.length === 0) {
      emptyState.classList.remove('hidden');
      document.getElementById('badge-duplicates-count').classList.add('hidden');
    } else {
      statsBar.classList.remove('hidden');
      document.getElementById('dup-stat-groups').textContent = data.total_groups;
      document.getElementById('dup-stat-total-files').textContent = data.total_duplicate_files;
      document.getElementById('dup-stat-wasted').textContent = data.total_wasted_formatted;

      const badge = document.getElementById('badge-duplicates-count');
      badge.textContent = data.total_groups;
      badge.classList.remove('hidden');

      // Auto-Select: im Format-Modus standardmäßig M4A/FLAC behalten (MP3 markieren), sonst älteste behalten
      autoSelectDuplicates(isSameName ? 'keep_m4a' : 'keep_oldest');
    }
  } catch (err) {
    showToast(`Fehler bei Duplikat-Analyse: ${err.message}`, 'error');
    emptyState.classList.remove('hidden');
  } finally {
    spinner.classList.add('hidden');
  }
}

function autoSelectDuplicates(mode) {
  if (!state.duplicateData || !state.duplicateData.sets) return;

  state.duplicateSelectedPaths.clear();

  state.duplicateData.sets.forEach(group => {
    const files = [...group.files];

    if (mode === 'keep_oldest') {
      // Sortiere nach Erstellungsdatum (ältestes zuerst)
      files.sort((a, b) => (a.modified || '').localeCompare(b.modified || ''));
      // Behalte das erste (Index 0), markiere alle weiteren zum Löschen
      for (let i = 1; i < files.length; i++) {
        state.duplicateSelectedPaths.add(files[i].path);
      }
    } else if (mode === 'keep_newest') {
      files.sort((a, b) => (b.modified || '').localeCompare(a.modified || ''));
      for (let i = 1; i < files.length; i++) {
        state.duplicateSelectedPaths.add(files[i].path);
      }
    } else if (mode === 'keep_onedrive') {
      // Behalte OneDrive Datei falls vorhanden
      const oneDriveFile = files.find(f => f.is_onedrive);
      if (oneDriveFile) {
        files.forEach(f => {
          if (f.path !== oneDriveFile.path) {
            state.duplicateSelectedPaths.add(f.path);
          }
        });
      } else {
        // Fallback: keep oldest
        for (let i = 1; i < files.length; i++) {
          state.duplicateSelectedPaths.add(files[i].path);
        }
      }
    } else if (mode === 'keep_m4a' || mode === 'keep_mp3') {
      const wantExt = mode === 'keep_m4a' ? '.m4a' : '.mp3';
      const preferred = files.find(f => (f.name || '').toLowerCase().endsWith(wantExt))
        || (mode === 'keep_m4a' ? files.find(f => (f.name || '').toLowerCase().endsWith('.flac')) : null)
        || files[0];
      files.forEach(f => {
        if (preferred && f.path !== preferred.path) {
          state.duplicateSelectedPaths.add(f.path);
        }
      });
    } else if (mode === 'select_copy_names') {
      // Markiere Dateien mit '(1)', '(2)', '-1', '_1', 'Kopie', 'copy' (nur wenn mindestens ein sauberes Original übrig bleibt)
      const isCopyName = (nm) => {
        const stem = nm.replace(/\.[^.]+$/, '').toLowerCase();
        return /\(\d+\)\s*$/.test(stem)
          || /[-_\s]\d{1,2}$/.test(stem)
          || stem.includes('kopie')
          || /\bcopy\b/.test(stem);
      };
      const cleanExists = files.some(f => !isCopyName(f.name || ''));
      files.forEach(f => {
        if (isCopyName(f.name || '')) {
          if (cleanExists || files.indexOf(f) > 0) {
            state.duplicateSelectedPaths.add(f.path);
          }
        }
      });
    }
  });

  renderDuplicateGroups();
}

function renderDuplicateGroups() {
  const container = document.getElementById('dup-groups-container');
  container.innerHTML = '';

  state.duplicateData.sets.forEach(group => {
    const groupCard = document.createElement('div');
    groupCard.className = 'glass-card dsm-dup-group-card rounded-2xl border border-slate-800/80 bg-slate-900/50 p-4 space-y-2.5';

    let filesHtml = '';
    group.files.forEach(file => {
      const isMarked = state.duplicateSelectedPaths.has(file.path);
      filesHtml += `
        <div class="dsm-dup-row ${isMarked ? 'dsm-dup-row-del bg-red-500/10 border border-red-500/30' : 'dsm-dup-row-keep bg-slate-950/60 border border-slate-800'} flex items-center justify-between p-2.5 rounded-xl transition">
          <div class="flex items-center gap-3 flex-1 min-w-0 pr-4">
            <input type="checkbox" ${isMarked ? 'checked' : ''} onclick="handleDuplicateCheckboxClick(event, '${escapeJs(file.path)}', this)" class="rounded border-slate-600 text-red-600 focus:ring-red-500 cursor-pointer shrink-0" title="Auswählen (Umschalt+Klick für Bereich)">
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="dsm-dup-fname text-xs font-semibold text-slate-200 truncate" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
                ${file.ext ? `<span class="dsm-dup-badge-ext text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-bold uppercase">${escapeHtml(file.ext)}</span>` : ''}
                ${isMarked ? '<span class="dsm-dup-badge-del text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 font-bold">Löschen</span>' : '<span class="dsm-dup-badge-keep text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">Behalten</span>'}
                ${file.is_onedrive ? '<span class="dsm-dup-badge-od text-[10px] text-sky-400 bg-sky-500/10 px-1.5 py-0.5 rounded font-medium"><i class="fa-solid fa-cloud mr-0.5"></i> OneDrive</span>' : ''}
              </div>
              <p class="dsm-dup-fpath text-[11px] text-slate-400 font-mono truncate mt-0.5" title="${escapeHtml(file.path)}">${escapeHtml(toGermanDisplayPath(file.folder))}</p>
            </div>
          </div>
          <div class="flex items-center gap-3 text-xs shrink-0">
            <span class="dsm-dup-fdate text-slate-400 font-mono text-[11px]">${escapeHtml(file.size_formatted || '')}</span>
            <span class="dsm-dup-fdate text-slate-400 font-mono text-[11px]">${escapeHtml(file.modified_formatted)}</span>
            <div class="flex items-center gap-1">
              <button type="button" onclick="openFile('${escapeJs(file.path)}')" class="dsm-dup-act-btn p-1.5 rounded-lg text-blue-400 hover:text-blue-300" title="In ${escapeHtml(getAppLabelForExt(file.ext))} öffnen"><i class="fa-solid fa-play"></i></button>
              <button type="button" onclick="openFolder('${escapeJs(file.path)}')" class="dsm-dup-act-btn p-1.5 rounded-lg text-amber-400 hover:text-amber-300" title="Im Windows Explorer anzeigen"><i class="fa-solid fa-folder-open"></i></button>
            </div>
          </div>
        </div>
      `;
    });

    groupCard.innerHTML = `
      <div class="dsm-dup-group-hdr flex items-center justify-between pb-2 border-b border-slate-800">
        <div class="flex items-center gap-2 text-xs">
          <span class="dsm-dup-group-badge px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 font-bold">Gruppe #${group.group_id}</span>
          <span class="dsm-dup-group-meta text-slate-400 font-mono">${escapeHtml(group.file_size_formatted)}</span>
          <span class="text-slate-400">&bull;</span>
          <span class="dsm-dup-group-meta text-slate-400">${group.duplicate_count} identische Kopien</span>
        </div>
        <span class="dsm-dup-wasted text-xs text-amber-400 font-mono font-semibold">Verschwendet: ${escapeHtml(group.wasted_formatted)}</span>
      </div>
      <div class="space-y-2">
        ${filesHtml}
      </div>
    `;

    container.appendChild(groupCard);
  });

  const delBtn = document.getElementById('btn-delete-duplicates');
  if (delBtn) {
    delBtn.disabled = state.duplicateSelectedPaths.size === 0;
    delBtn.innerHTML = `<i class="fa-solid fa-trash-can"></i><span>${state.duplicateSelectedPaths.size} Duplikate in den Papierkorb werfen</span>`;
  }
}

function handleDuplicateCheckboxClick(event, path, checkbox) {
  const shouldSelect = !!checkbox.checked;
  if (event && event.shiftKey && state.lastDuplicateSelectedPath && state.duplicateData && Array.isArray(state.duplicateData.sets)) {
    const flatPaths = [];
    state.duplicateData.sets.forEach(g => (g.files || []).forEach(f => flatPaths.push(f.path)));
    const anchorIdx = flatPaths.indexOf(state.lastDuplicateSelectedPath);
    const currIdx = flatPaths.indexOf(path);
    if (anchorIdx >= 0 && currIdx >= 0) {
      const start = Math.min(anchorIdx, currIdx);
      const end = Math.max(anchorIdx, currIdx);
      for (let i = start; i <= end; i++) {
        if (shouldSelect) {
          state.duplicateSelectedPaths.add(flatPaths[i]);
        } else {
          state.duplicateSelectedPaths.delete(flatPaths[i]);
        }
      }
      if (window.getSelection) {
        try { window.getSelection().removeAllRanges(); } catch (_) {}
      }
    } else if (shouldSelect) {
      state.duplicateSelectedPaths.add(path);
    } else {
      state.duplicateSelectedPaths.delete(path);
    }
  } else if (shouldSelect) {
    state.duplicateSelectedPaths.add(path);
  } else {
    state.duplicateSelectedPaths.delete(path);
  }
  state.lastDuplicateSelectedPath = path;
  renderDuplicateGroups();
}

function toggleDuplicateSelection(path, checkbox) {
  handleDuplicateCheckboxClick(null, path, checkbox);
}

async function deleteSelectedDuplicates() {
  const count = state.duplicateSelectedPaths.size;
  if (count === 0) return;

  const countText = count === 1 ? '1 ausgewähltes Duplikat' : `${count} ausgewählte Duplikate`;
  const confirmed = await showConfirmDialog({
    title: 'Duplikate in den Papierkorb verschieben',
    message: `Möchten Sie ${countText} sicher in den Windows-Papierkorb verschieben?`,
    detail: 'Hinweis: Die Dateien werden nicht sofort gelöscht, sondern können bei Bedarf jederzeit aus dem Windows-Papierkorb wiederhergestellt werden.',
    confirmText: 'In den Papierkorb verschieben',
    cancelText: 'Abbrechen',
    type: 'danger'
  });
  if (!confirmed) return;

  try {
    const pathsToDelete = Array.from(state.duplicateSelectedPaths);
    const res = await fetch('/api/delete-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: pathsToDelete })
    });
    const d = await res.json();
    if (d.success) {
      showToast(`🎉 ${d.success.length} Duplikate erfolgreich in Papierkorb verschoben!`, 'success');
      // Duplikat-Ansicht aktualisieren
      if (Array.isArray(state.currentFiles)) {
        state.currentFiles = state.currentFiles.filter(f => !state.duplicateSelectedPaths.has(f.path));
        renderResults();
      }
      runDuplicateDetection(state.currentFiles);
    }
  } catch (err) {
    showToast(`Fehler beim Löschen: ${err.message}`, 'error');
  }
}

// ==========================================
// BATCH-UMBENENNUNG (MASSEN-UMBENENNUNG)
// ==========================================
function _getRenameItemKind() {
  const list = state.renameFiles || [];
  if (list.length === 0) return 'file';
  const dirCnt = list.filter(f => f.is_dir || String(f.type || '').toUpperCase() === 'ORDNER').length;
  if (dirCnt === list.length) return 'folder';
  if (dirCnt === 0) return 'file';
  return 'mixed';
}

function updateRenameStudioLabels() {
  const kind = _getRenameItemKind();
  const titleEl = document.getElementById('rename-studio-title');
  const subEl = document.getElementById('rename-studio-subtitle');
  const nounEl = document.getElementById('rename-selected-noun');
  const thOrig = document.getElementById('rename-th-orig');
  const thNew = document.getElementById('rename-th-new');
  if (kind === 'folder') {
    if (titleEl) titleEl.textContent = 'Massen- & Ordner-Umbenennung Studio';
    if (subEl) subEl.textContent = 'Ordnernamen nach flexiblen Regeln strukturiert anpassen mit Live-Vorschau vor dem Speichern.';
    if (nounEl) nounEl.textContent = 'Ordner';
    if (thOrig) thOrig.textContent = 'Ursprünglicher Ordnername';
    if (thNew) thNew.textContent = 'Neuer Ordnername';
  } else if (kind === 'mixed') {
    if (titleEl) titleEl.textContent = 'Massen-Umbenennung Studio';
    if (subEl) subEl.textContent = 'Datei- & Ordnernamen nach flexiblen Regeln strukturiert anpassen mit Live-Vorschau vor dem Speichern.';
    if (nounEl) nounEl.textContent = 'Einträge';
    if (thOrig) thOrig.textContent = 'Ursprünglicher Name';
    if (thNew) thNew.textContent = 'Neuer Name';
  } else {
    if (titleEl) titleEl.textContent = 'Massen- & Datei-Umbenennung Studio';
    if (subEl) subEl.textContent = 'Dateinamen nach flexiblen Regeln strukturiert anpassen mit Live-Vorschau vor dem Speichern.';
    if (nounEl) nounEl.textContent = 'Dateien';
    if (thOrig) thOrig.textContent = 'Ursprünglicher Dateiname';
    if (thNew) thNew.textContent = 'Neuer Dateiname';
  }
}

function openBatchRenameWithSelected() {
  if (state.selectedFilePaths.size === 0) {
    // Alle aktuellen Dateien nehmen falls keine selektiert
    state.renameFiles = [...state.currentFiles];
  } else {
    state.renameFiles = state.currentFiles.filter(f => state.selectedFilePaths.has(f.path));
  }

  document.getElementById('rename-selected-count').textContent = state.renameFiles.length;
  document.getElementById('rename-selection-bar')?.classList.add('hidden');
  updateRenameStudioLabels();
  switchTab('rename');
  renderRenameTrimSuggestions();
  renderRenameReplaceSuggestions();
  updateRenamePreview();
}

function setRenameRule(rule, btn) {
  state.currentRenameRule = rule;

  document.querySelectorAll('#rename-rules-tabs .rule-btn').forEach(b => {
    b.className = 'rule-btn px-4 py-2 rounded-xl text-xs font-semibold transition border border-slate-700 bg-slate-800/60 text-slate-300 hover:bg-slate-700';
  });
  if (btn) {
    btn.className = 'rule-btn active px-4 py-2 rounded-xl text-xs font-semibold transition border border-indigo-500/30 bg-indigo-500/20 text-indigo-300';
  }

  // Formulare umschalten
  document.getElementById('rule-form-replace').classList.toggle('hidden', rule !== 'replace');
  document.getElementById('rule-form-trim')?.classList.toggle('hidden', rule !== 'trim');
  document.getElementById('rule-form-prefix-suffix').classList.toggle('hidden', rule !== 'prefix_suffix');
  document.getElementById('rule-form-numbering').classList.toggle('hidden', rule !== 'numbering');
  document.getElementById('rule-form-date').classList.toggle('hidden', rule !== 'date');
  document.getElementById('rule-form-case').classList.toggle('hidden', rule !== 'case');

  if (rule === 'trim') renderRenameTrimSuggestions();
  updateRenamePreview();
}

let _renameSelectedSnippet = '';

function _stripTrailingExtFromSnippet(txt) {
  return (txt || '').replace(/\.[a-zA-Z0-9]{2,5}$/, '').trim();
}

function _loadSavedTrimPresets() {
  try {
    const arr = JSON.parse(localStorage.getItem('dsm_saved_trim_presets') || '[]');
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()) : [];
  } catch (_) { return []; }
}

function _saveTrimPresets(list) {
  try { localStorage.setItem('dsm_saved_trim_presets', JSON.stringify(list)); } catch (_) {}
}

function _loadIgnoredTrimTokens() {
  try {
    const arr = JSON.parse(localStorage.getItem('dsm_ignored_trim_tokens') || '[]');
    return new Set(Array.isArray(arr) ? arr.map(x => String(x).toLowerCase()) : []);
  } catch (_) { return new Set(); }
}

function _saveIgnoredTrimTokens(setObj) {
  try { localStorage.setItem('dsm_ignored_trim_tokens', JSON.stringify([...setObj])); } catch (_) {}
}

function saveCurrentTrimPreset() {
  const inp = document.getElementById('rename-trim-value');
  const val = (inp ? inp.value : '').trim();
  if (!val) {
    showToast('Bitte zuerst einen Text zum Speichern eingeben (z. B. .german)', 'warning');
    return;
  }
  const saved = _loadSavedTrimPresets();
  if (!saved.some(x => x.toLowerCase() === val.toLowerCase())) {
    saved.push(val);
    _saveTrimPresets(saved);
    // Falls er früher ausgeblendet wurde, wieder aktivieren
    const ignored = _loadIgnoredTrimTokens();
    if (ignored.delete(val.toLowerCase())) _saveIgnoredTrimTokens(ignored);
    showToast(`★ 1-Klick-Vorschlag „${val}“ gespeichert`, 'success');
  } else {
    showToast(`„${val}“ ist bereits gespeichert`, 'info');
  }
  renderRenameTrimSuggestions();
}

function deleteSavedTrimPreset(tok, ev) {
  if (ev) ev.stopPropagation();
  const saved = _loadSavedTrimPresets().filter(x => x.toLowerCase() !== String(tok).toLowerCase());
  _saveTrimPresets(saved);
  renderRenameTrimSuggestions();
  showToast(`Gespeicherter Vorschlag „${tok}“ gelöscht`, 'info');
}

function hideAutoTrimToken(tok, ev) {
  if (ev) ev.stopPropagation();
  const ignored = _loadIgnoredTrimTokens();
  ignored.add(String(tok).toLowerCase());
  _saveIgnoredTrimTokens(ignored);
  renderRenameTrimSuggestions();
  showToast(`Auto-Vorschlag „${tok}“ entfernt`, 'info');
}

function resetIgnoredTrimTokens() {
  _saveIgnoredTrimTokens(new Set());
  renderRenameTrimSuggestions();
  showToast('Alle ausgeblendeten Auto-Vorschläge wiederhergestellt', 'info');
}

function renderRenameTrimSuggestions() {
  const box = document.getElementById('rename-trim-suggestions');
  if (!box) return;
  const files = state.renameFiles || [];
  const saved = _loadSavedTrimPresets();
  const savedLower = new Set(saved.map(x => x.toLowerCase()));
  const ignored = _loadIgnoredTrimTokens();

  const tokenCounts = new Map();
  files.forEach(f => {
    const name = (f.name || '').replace(/\.[^.]+$/, '');
    const matches = name.match(/[._ -][a-zA-Z0-9]{2,16}/g) || [];
    const seenInFile = new Set();
    matches.forEach(m => {
      const low = m.toLowerCase();
      if (/^[._ -]s\d+e\d+$/i.test(low) || /^[._ -]\d{1,2}$/.test(low)) return;
      if (!seenInFile.has(low)) {
        seenInFile.add(low);
        tokenCounts.set(low, (tokenCounts.get(low) || 0) + 1);
      }
    });
  });

  const minCount = files.length >= 2 ? 2 : 1;
  const autoList = [...tokenCounts.entries()]
    .filter(([tok, cnt]) => cnt >= minCount && !savedLower.has(tok) && !ignored.has(tok))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7);

  if (saved.length === 0 && autoList.length === 0 && ignored.size === 0) {
    box.classList.add('hidden');
    return;
  }

  let html = '';
  if (saved.length > 0) {
    html += `<span class="text-[11px] font-semibold text-indigo-400 mr-1">★ Gespeichert:</span>`;
    html += saved.map(tok => `
      <span class="inline-flex items-center rounded-lg border border-indigo-500/50 bg-indigo-500/15 text-indigo-200 text-[11px] font-semibold overflow-hidden">
        <button type="button" onclick="applyTrimSuggestion('${escapeJs(tok)}')"
          class="px-2 py-1 hover:bg-indigo-500/25 transition"
          title="Schneidet alles ab „${escapeHtml(tok)}“ weg">
          ★ ✂ ab ${escapeHtml(tok)}
        </button>
        <button type="button" onclick="deleteSavedTrimPreset('${escapeJs(tok)}', event)"
          class="px-1.5 py-1 hover:bg-rose-500/30 hover:text-rose-200 transition border-l border-indigo-500/30"
          title="Gespeicherten Vorschlag „${escapeHtml(tok)}“ löschen">✕</button>
      </span>
    `).join('');
  }

  if (autoList.length > 0) {
    html += `<span class="text-[11px] font-semibold text-slate-400 ${saved.length ? 'ml-2' : ''} mr-1">1-Klick Vorschläge:</span>`;
    html += autoList.map(([tok, cnt]) => `
      <span class="inline-flex items-center rounded-lg border border-blue-500/40 bg-blue-500/10 text-blue-300 text-[11px] font-semibold overflow-hidden">
        <button type="button" onclick="applyTrimSuggestion('${escapeJs(tok)}')"
          class="px-2 py-1 hover:bg-blue-500/20 transition"
          title="Schneidet bei ${cnt} Datei(en) alles ab „${escapeHtml(tok)}“ weg">
          ✂ ab ${escapeHtml(tok)} <span class="opacity-65">(${cnt})</span>
        </button>
        <button type="button" onclick="hideAutoTrimToken('${escapeJs(tok)}', event)"
          class="px-1.5 py-1 hover:bg-rose-500/30 hover:text-rose-200 transition border-l border-blue-500/30"
          title="Vorschlag „${escapeHtml(tok)}“ dauerhaft entfernen">✕</button>
      </span>
    `).join('');
  }

  if (ignored.size > 0) {
    html += `<button type="button" onclick="resetIgnoredTrimTokens()" class="ml-1 px-2 py-1 rounded-lg text-[10px] text-slate-400 hover:text-slate-200 border border-slate-700/70 transition" title="${ignored.size} ausgeblendete Auto-Vorschläge wieder anzeigen">↺ Ausgeblendete (${ignored.size})</button>`;
  }

  box.innerHTML = html;
  box.classList.remove('hidden');
}

function applyTrimSuggestion(token) {
  const modeSel = document.getElementById('rename-trim-mode');
  const inp = document.getElementById('rename-trim-value');
  if (modeSel) modeSel.value = 'cut_from';
  if (inp) inp.value = token;
  onRenameTrimModeChange();
}

function _stripEpisodeTail(stem) {
  const s = (stem || '').trim();
  const m = s.match(/^(.*?)([._\-\s]*s\d{1,2}e\d{1,2}.*)$/i);
  if (m && m[1].length >= 2) {
    // Trennzeichen direkt vor s04e01 (z. B. "-") behalten, damit "4sf-det.grace.web.7p-" sauber ersetzt wird
    const sepMatch = m[2].match(/^([._\-\s]+)/);
    return m[1] + (sepMatch ? sepMatch[1] : '');
  }
  return s;
}

function _computeCommonRenamePrefix() {
  const files = state.renameFiles || [];
  if (files.length === 0) return '';
  const stems = files.map(f => {
    const isDir = !!(f.is_dir || String(f.type || '').toUpperCase() === 'ORDNER');
    const n = f.name || '';
    return isDir ? n : n.replace(/\.[^.]+$/, '');
  }).filter(Boolean);
  if (stems.length === 0) return '';
  if (stems.length === 1) return _stripEpisodeTail(stems[0]);

  // Auch bei gemischtem führenden "_" (z. B. "_4sf-..." und "4sf-...") gemeinsamen Teil finden
  const normStems = stems.map(s => s.replace(/^_+/, ''));
  let pref = normStems[0];
  for (let i = 1; i < normStems.length; i++) {
    let j = 0;
    const maxL = Math.min(pref.length, normStems[i].length);
    while (j < maxL && pref[j].toLowerCase() === normStems[i][j].toLowerCase()) j++;
    pref = pref.slice(0, j);
    if (!pref) break;
  }
  pref = pref.replace(/s\d+e\d*$/i, '').replace(/\d+$/, '');
  return pref.length >= 2 ? pref : '';
}

function renderRenameReplaceSuggestions() {
  const box = document.getElementById('rename-replace-suggestions');
  if (!box) return;
  const pref = _computeCommonRenamePrefix();
  if (!pref) {
    box.classList.add('hidden');
    return;
  }
  box.innerHTML = `<span class="text-[11px] font-semibold text-slate-400 mr-1">1-Klick übernehmen:</span>` +
    `<button type="button" onclick="applyReplaceSuggestion('${escapeJs(pref)}')" ` +
    `class="px-2.5 py-1 rounded-lg border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 text-[11px] font-semibold transition" ` +
    `title="Übernimmt „${escapeHtml(pref)}“ direkt ins Suchfeld">` +
    `🔍 Gemeinsamer Teil: „${escapeHtml(pref)}“</button>` +
    `<span class="text-[11px] text-slate-400 ml-1">(oder einfach unten einen Namen anklicken / markieren)</span>`;
  box.classList.remove('hidden');
}

function applyReplaceSuggestion(text) {
  const inp = document.getElementById('rename-search');
  if (inp) {
    inp.value = text;
    updateRenamePreview();
  }
  const repl = document.getElementById('rename-replace');
  if (repl) repl.focus();
}

function onRenameRowFilenameClick(origName, isDir) {
  // Nur wenn der Benutzer nicht gerade Text mit der Maus gezogen/markiert hat
  const sel = (window.getSelection ? window.getSelection().toString() : '').trim();
  if (sel.length >= 2) return;
  const stem = isDir ? (origName || '') : (origName || '').replace(/\.[^.]+$/, '');
  if (!stem) return;
  if (state.currentRenameRule === 'replace') {
    const pref = _computeCommonRenamePrefix();
    const val = pref || _stripEpisodeTail(stem);
    const inp = document.getElementById('rename-search');
    if (inp) {
      inp.value = val;
      updateRenamePreview();
      showToast(`Ins Suchfeld übernommen: „${val}“`, 'info');
    }
    const repl = document.getElementById('rename-replace');
    if (repl) repl.focus();
  }
}

function onRenameTableMouseUp() {
  const sel = (window.getSelection ? window.getSelection().toString() : '').trim();
  const bar = document.getElementById('rename-selection-bar');
  const lbl = document.getElementById('rename-selection-label');
  if (!bar || !lbl) return;
  const cleaned = _stripTrailingExtFromSnippet(sel);
  if (!cleaned || cleaned.length < 2 || cleaned.includes('\n')) {
    bar.classList.add('hidden');
    _renameSelectedSnippet = '';
    return;
  }
  _renameSelectedSnippet = cleaned;
  // Im Tab "Suchen & Ersetzen" markierten Text SOFORT automatisch ins Suchfeld übernehmen!
  if (state.currentRenameRule === 'replace') {
    const inpSearch = document.getElementById('rename-search');
    if (inpSearch) {
      inpSearch.value = cleaned;
      updateRenamePreview();
    }
  }
  const disp = cleaned.length > 40 ? `${cleaned.slice(0, 38)}…` : cleaned;
  lbl.textContent = state.currentRenameRule === 'replace'
    ? `Ins Suchfeld übernommen: „${disp}“`
    : `Markiert: „${disp}“`;
  bar.classList.remove('hidden');
}

function applySelectedTextToSearch() {
  if (!_renameSelectedSnippet) return;
  const repBtn = document.querySelector('#rename-rules-tabs button[onclick*="\'replace\'"]');
  setRenameRule('replace', repBtn);
  const inpSearch = document.getElementById('rename-search');
  if (inpSearch) inpSearch.value = _renameSelectedSnippet;
  document.getElementById('rename-selection-bar')?.classList.add('hidden');
  updateRenamePreview();
  const repl = document.getElementById('rename-replace');
  if (repl) repl.focus();
}

function applySelectedTextCutFrom() {
  if (!_renameSelectedSnippet) return;
  // Wenn ein langer Rest wie ".german.bdrip.x264-aida" markiert wurde, erstes Segment (".german") nehmen, damit alle Dateien erfasst werden
  const m = _renameSelectedSnippet.match(/^([._ -]?[a-zA-Z0-9]+)/);
  const cutToken = (m && m[1].length >= 2) ? m[1] : _renameSelectedSnippet;
  const trimBtn = document.querySelector('#rename-rules-tabs button[onclick*="\'trim\'"]');
  setRenameRule('trim', trimBtn);
  const modeSel = document.getElementById('rename-trim-mode');
  const inp = document.getElementById('rename-trim-value');
  if (modeSel) modeSel.value = 'cut_from';
  if (inp) inp.value = cutToken;
  document.getElementById('rename-selection-bar')?.classList.add('hidden');
  onRenameTrimModeChange();
}

function applySelectedTextRemove() {
  if (!_renameSelectedSnippet) return;
  const trimBtn = document.querySelector('#rename-rules-tabs button[onclick*="\'trim\'"]');
  setRenameRule('trim', trimBtn);
  const modeSel = document.getElementById('rename-trim-mode');
  const inp = document.getElementById('rename-trim-value');
  if (modeSel) modeSel.value = 'cut_remove';
  if (inp) inp.value = _renameSelectedSnippet;
  document.getElementById('rename-selection-bar')?.classList.add('hidden');
  onRenameTrimModeChange();
}

function onRenameTrimModeChange() {
  const mode = document.getElementById('rename-trim-mode')?.value || 'cut_remove';
  const lbl = document.getElementById('rename-trim-val-label');
  const inp = document.getElementById('rename-trim-value');
  if (lbl && inp) {
    if (mode === 'cut_remove') {
      lbl.textContent = 'Text zum Ausschneiden (wird entfernt):';
      inp.placeholder = 'z. B. acdc- oder (128kbit_AAC)';
    } else if (mode === 'cut_from') {
      lbl.textContent = 'Text ab dem abgeschnitten wird:';
      inp.placeholder = 'z. B. .720p oder _kopie';
    } else if (mode === 'cut_before') {
      lbl.textContent = 'Text ab dem behalten wird:';
      inp.placeholder = 'z. B. s01e oder 2026';
    } else if (mode === 'trim_end') {
      lbl.textContent = 'Anzahl Zeichen am Ende abschneiden:';
      inp.placeholder = 'z. B. 18';
    } else if (mode === 'trim_start') {
      lbl.textContent = 'Anzahl Zeichen am Anfang abschneiden:';
      inp.placeholder = 'z. B. 5';
    } else if (mode === 'max_len') {
      lbl.textContent = 'Maximale Zeichenlänge (ohne Endung):';
      inp.placeholder = 'z. B. 30';
    } else if (mode === 'folder_from_largest_file') {
      lbl.textContent = 'Optional ab Text abschneiden (leer = ganzer Dateiname):';
      inp.placeholder = 'Leer lassen, oder z. B. .german';
    } else if (mode === 'file_from_parent_folder') {
      lbl.textContent = 'Optional ab Text abschneiden (leer = ganzer Ordnername):';
      inp.placeholder = 'Leer lassen, oder z. B. .german';
    }
  }
  updateRenamePreview();
}

async function updateRenamePreview() {
  if (state.renameFiles.length === 0) return;

  const rule = state.currentRenameRule;
  let params = {};

  if (rule === 'replace') {
    params.search = document.getElementById('rename-search').value;
    params.replace = document.getElementById('rename-replace').value;
    params.case_sensitive = document.getElementById('rename-case-sensitive')?.checked ?? false;
  } else if (rule === 'trim') {
    params.mode = document.getElementById('rename-trim-mode')?.value || 'cut_from';
    params.value = document.getElementById('rename-trim-value')?.value || '';
    params.clean_sep = document.getElementById('rename-trim-clean-sep')?.checked ?? false;
  } else if (rule === 'prefix_suffix') {
    params.prefix = document.getElementById('rename-prefix').value;
    params.suffix = document.getElementById('rename-suffix').value;
  } else if (rule === 'numbering') {
    params.pattern = document.getElementById('rename-num-pattern').value;
    params.start_num = document.getElementById('rename-num-start').value;
    params.digits = document.getElementById('rename-num-digits').value;
  } else if (rule === 'date') {
    params.position = document.getElementById('rename-date-pos').value;
    params.format = document.getElementById('rename-date-fmt').value;
  } else if (rule === 'case') {
    params.mode = document.getElementById('rename-case-mode').value;
  }

  try {
    const res = await fetch('/api/batch-rename-preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: state.renameFiles,
        rule_type: rule,
        params: params
      })
    });
    const d = await res.json();
    state.renamePreview = d.preview || [];

    const tbody = document.getElementById('rename-preview-tbody');
    tbody.innerHTML = '';
    let changeCount = 0;

    state.renamePreview.forEach(item => {
      if (item.changed) changeCount++;
      const tr = document.createElement('tr');
      tr.className = 'border-b border-slate-800/60 hover:bg-slate-900/40';

      const statusBadge = item.conflict
        ? '<span class="inline-block whitespace-nowrap text-[10px] bg-red-500/20 text-red-300 px-2 py-0.5 rounded font-bold">Konflikt</span>'
        : item.changed
          ? '<span class="inline-block whitespace-nowrap text-[10px] bg-indigo-500/20 text-indigo-300 px-2 py-0.5 rounded font-bold">Ändert sich</span>'
          : '<span class="inline-block whitespace-nowrap text-[10px] text-slate-500">Unverändert</span>';

      const origIsDir = !!(state.renameFiles || []).find(f => f.path === item.original_path && (f.is_dir || String(f.type || '').toUpperCase() === 'ORDNER'));
      tr.innerHTML = `
        <td class="py-1.5 px-4 text-slate-400 truncate max-w-xs cursor-pointer hover:text-blue-400" title="${escapeHtml(item.original_name)} (Klick: ins Suchfeld übernehmen · Ziehen: Teil markieren)" onclick="onRenameRowFilenameClick('${escapeJs(item.original_name)}', ${origIsDir ? 'true' : 'false'})">${escapeHtml(item.original_name)}</td>
        <td class="py-1.5 px-4 font-semibold ${item.changed ? 'text-indigo-300' : 'text-slate-300'} truncate max-w-xs" title="${escapeHtml(item.new_name)}">
          ${escapeHtml(item.new_name)}
        </td>
        <td class="py-1.5 px-4 text-center whitespace-nowrap">${statusBadge}</td>
      `;
      tbody.appendChild(tr);
    });

    const kind = _getRenameItemKind();
    const nounPl = kind === 'folder' ? 'Ordner' : (kind === 'mixed' ? 'Einträge' : 'Dateien');
    document.getElementById('rename-change-count').textContent = `${changeCount} von ${state.renamePreview.length} ${nounPl} werden umbenannt`;
    document.getElementById('btn-execute-rename').disabled = changeCount === 0;
  } catch (err) {
    console.error('Rename Preview Fehler:', err);
  }
}

async function executeBatchRename() {
  if (!state.renamePreview || state.renamePreview.length === 0) return;

  const changedItems = state.renamePreview.filter(i => i.changed);
  if (changedItems.length === 0) {
    showToast('Keine Änderungen vorzunehmen.', 'info');
    return;
  }
  const kind = _getRenameItemKind();
  const nounPl = kind === 'folder' ? 'Ordner' : (kind === 'mixed' ? 'Einträge' : 'Dateien');
  const namesPl = kind === 'folder' ? 'Ordnernamen' : (kind === 'mixed' ? 'Namen' : 'Dateinamen');
  const confirmed = await showConfirmDialog({
    title: 'Massen-Umbenennung anwenden',
    message: `Möchten Sie wirklich ${changedItems.length} ${nounPl} umbenennen?`,
    detail: `Die neuen ${namesPl} werden direkt auf der Festplatte angewendet.`,
    confirmText: 'Jetzt umbenennen',
    cancelText: 'Abbrechen',
    type: 'warning'
  });
  if (!confirmed) return;

  try {
    const res = await fetch('/api/batch-rename-execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preview: state.renamePreview })
    });
    const d = await res.json();
    const okList = Array.isArray(d.success) ? d.success : [];
    const errList = Array.isArray(d.errors) ? d.errors : [];

    // Studio sauber zurücksetzen & schließen
    state.renameFiles = [];
    state.renamePreview = [];
    ['rename-search', 'rename-replace', 'rename-trim-value'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    state.selectedFilePaths.clear();
    const badgeEl = document.getElementById('badge-rename-count');
    if (badgeEl) {
      badgeEl.textContent = '0';
      badgeEl.classList.add('hidden');
    }
    const selCntEl = document.getElementById('rename-selected-count');
    if (selCntEl) selCntEl.textContent = '0';
    if (typeof updateSelectionUI === 'function') updateSelectionUI();

    switchTab('search');
    executeSearch();

    const nounSg = kind === 'folder' ? 'Ordner' : (kind === 'mixed' ? 'Eintrag' : 'Datei');
    if (okList.length > 0 && errList.length === 0) {
      await showConfirmDialog({
        title: 'Umbenennung erfolgreich',
        message: `${okList.length} ${okList.length === 1 ? nounSg : nounPl} erfolgreich umbenannt!`,
        detail: 'Alle neuen Namen wurden gespeichert und die Dateiliste aktualisiert.',
        confirmText: 'Schließen',
        hideCancel: true,
        type: 'success',
      });
    } else if (errList.length > 0) {
      const errDetail = errList.slice(0, 3).map(e => `${e.path || ''}: ${e.error || 'Fehler'}`).join(' · ');
      await showConfirmDialog({
        title: okList.length > 0 ? 'Umbenennung teilweise abgeschlossen' : 'Umbenennung fehlgeschlagen',
        message: `${okList.length} erfolgreich, ${errList.length} fehlgeschlagen.`,
        detail: errDetail,
        confirmText: 'Schließen',
        hideCancel: true,
        type: okList.length > 0 ? 'warning' : 'danger',
      });
    } else {
      showToast('Keine Dateien umbenannt.', 'info');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// ==========================================
// TOAST-NOTIFIKATIONSSYSTEM & HILFSFUNKTIONEN
// ==========================================
function showToast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  
  let bgClass = 'bg-slate-900 border-slate-700 text-slate-100';
  let icon = 'fa-info-circle text-sky-400';

  if (type === 'success') {
    bgClass = 'bg-slate-900 border-emerald-500/40 text-emerald-200';
    icon = 'fa-circle-check text-emerald-400';
  } else if (type === 'error') {
    bgClass = 'bg-slate-900 border-red-500/40 text-red-200';
    icon = 'fa-circle-exclamation text-red-400';
  }

  toast.className = `pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-xl border shadow-2xl text-xs max-w-md transition-all duration-300 transform translate-y-2 opacity-0 ${bgClass}`;
  toast.innerHTML = `
    <i class="fa-solid ${icon} text-base flex-shrink-0"></i>
    <span class="flex-1">${message}</span>
  `;

  container.appendChild(toast);
  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-2', 'opacity-0');
  });

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

function getCurrentThemeName() {
  return document.documentElement.classList.contains('light') ? 'light' : 'dark';
}

function initTheme() {
  const serverTheme = document.documentElement.classList.contains('light') ? 'light' : 'dark';
  const savedTheme = localStorage.getItem('suchmaschine_theme') || serverTheme || 'light';
  applyTheme(savedTheme, false);
}

function applyTheme(theme, showNotice = false) {
  const html = document.documentElement;
  const icon = document.getElementById('theme-icon');
  const btn = document.getElementById('theme-toggle-btn');

  if (theme === 'light') {
    html.classList.remove('dark');
    html.classList.add('light');
    if (icon) {
      icon.className = 'fa-solid fa-sun text-amber-500';
    }
    if (btn) {
      btn.title = 'Zu dunklem Design wechseln';
    }
  } else {
    html.classList.remove('light');
    html.classList.add('dark');
    if (icon) {
      icon.className = 'fa-solid fa-moon text-indigo-400';
    }
    if (btn) {
      btn.title = 'Zu hellem Design wechseln';
    }
  }
  localStorage.setItem('suchmaschine_theme', theme);
  updateSettingsThemeBtns();
  if (showNotice) {
    fetch('/api/bridge/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme })
    }).catch(() => {});
    showToast(theme === 'light' ? 'Helles Design aktiviert ☀️' : 'Dunkles Design aktiviert 🌙', 'info');
  }
}

function toggleTheme() {
  const isLight = document.documentElement.classList.contains('light');
  const newTheme = isLight ? 'dark' : 'light';
  applyTheme(newTheme, true);
}

function openSettingsModal() {
  updateSettingsThemeBtns();
  updateCoverRotateSecUI();
  dsmUpdateConnModeUI();
  const odEl = document.getElementById('settings-onedrive-personal-path');
  if (odEl && state.onedriveInfo?.personal?.path) {
    odEl.textContent = state.onedriveInfo.personal.path;
  }
  const icEl = document.getElementById('settings-icloud-path');
  if (icEl) {
    const icPath = state.onedriveInfo?.icloud?.path || state.icloudPath || '';
    if (icPath) icEl.textContent = icPath;
  }
  const urlEl = document.getElementById('settings-share-exe-url');
  if (urlEl) urlEl.textContent = dsmGetShareExeUrl();
  const el = document.getElementById('modal-settings');
  if (el) el.classList.remove('hidden');
}

function dsmGetShareExeUrl() {
  const remoteInput = document.getElementById('git-remote-input');
  const raw = (remoteInput && remoteInput.value ? remoteInput.value.trim() : '')
    || 'https://github.com/charlywyss-beep/Datei-Suchmaschine.git';
  const base = raw.replace(/\.git$/i, '').replace(/\/+$/, '');
  return `${base}/raw/main/Datei-Suchmaschine-Pro.exe`;
}

async function dsmCopyTextSafe(text) {
  const str = String(text || '');
  if (!str) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch (_) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, str.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch (_) {
    return false;
  }
}

async function dsmCopyShareDownloadLink() {
  const url = dsmGetShareExeUrl();
  const ok = await dsmCopyTextSafe(url);
  showToast(ok ? 'Download-Link kopiert — einfach in WhatsApp oder E-Mail einfügen!' : 'Link markiert — bitte manuell kopieren.', ok ? 'success' : 'info');
}

async function dsmCopyShareInviteText() {
  const url = dsmGetShareExeUrl();
  const msg = [
    'Hallo! Hier kannst du meine Datei-Suchmaschine Pro (Windows 10/11) direkt testen — ohne Installation:',
    '',
    'Download:',
    url,
    '',
    'Kurzanleitung (3 Schritte):',
    '1. Datei-Suchmaschine-Pro.exe herunterladen und doppelklicken.',
    '2. Beim ersten Start bei Windows SmartScreen auf „Weitere Informationen“ -> „Trotzdem ausführen“ klicken und bei der Firewall „Privates Netzwerk“ zulassen.',
    '3. Fertig! Für iPhone/iPad einfach oben rechts auf „iPad & iPhone“ klicken und den QR-Code scannen.',
    '',
    'Optional (nur für MKV-Filme am iPhone oder Foto-AirPlay): einmalig in PowerShell „winget install Gyan.FFmpeg“ ausführen.',
    '',
    'Hinweis für Mac:',
    'Die .exe startet direkt nur unter Windows 10/11. Läuft die App auf einem Windows-PC im selben WLAN, kannst du sie am Mac aber sofort ohne Installation in Safari über http://<PC-IP>:5005 nutzen.'
  ].join('\n');
  const ok = await dsmCopyTextSafe(msg);
  showToast(ok ? 'Einladung inkl. 3-Schritte-Anleitung kopiert!' : 'Konnte nicht automatisch kopiert werden.', ok ? 'success' : 'error');
}

function dsmToggleShareSteps() {
  const box = document.getElementById('settings-share-steps');
  const lbl = document.getElementById('lbl-share-toggle-steps');
  if (!box) return;
  const open = box.classList.toggle('hidden') === false;
  if (lbl) lbl.textContent = open ? 'Ablauf ausblenden ▴' : 'Ablauf anzeigen ▾';
}

function closeSettingsModal() {
  const el = document.getElementById('modal-settings');
  if (el) el.classList.add('hidden');
}

function updateSettingsThemeBtns() {
  const isLight = document.documentElement.classList.contains('light');
  const btnDark = document.getElementById('btn-theme-dark');
  const btnLight = document.getElementById('btn-theme-light');
  if (!btnDark || !btnLight) return;

  if (isLight) {
    btnLight.className = 'flex-1 py-2 px-3 rounded-lg border border-amber-500/50 bg-amber-500/20 text-amber-700 font-semibold flex items-center justify-center gap-2 shadow-sm transition';
    btnDark.className = 'flex-1 py-2 px-3 rounded-lg border border-slate-300 bg-slate-100 text-slate-600 hover:text-slate-900 font-medium flex items-center justify-center gap-2 transition';
  } else {
    btnDark.className = 'flex-1 py-2 px-3 rounded-lg border border-indigo-500/50 bg-indigo-500/20 text-white font-semibold flex items-center justify-center gap-2 shadow-sm transition';
    btnLight.className = 'flex-1 py-2 px-3 rounded-lg border border-slate-700 bg-slate-900 text-slate-400 hover:text-white font-medium flex items-center justify-center gap-2 transition';
  }
}

function dsmUpdateConnModeUI() {
  const card = document.getElementById('settings-https-card');
  if (!card) return;
  const isHttps = window.location.protocol === 'https:';
  const showCard = Boolean(state.httpsEnabled || isHttps);
  card.classList.toggle('hidden', !showCard);
  if (!showCard) return;

  const remote = isRemoteClient();
  const swWrap = document.getElementById('settings-conn-switch-wrap');
  const btnHttp = document.getElementById('btn-conn-mode-http');
  const btnHttps = document.getElementById('btn-conn-mode-https');
  const badge = document.getElementById('settings-https-status-badge');
  const urlLbl = document.getElementById('settings-https-url-label');
  const setupLink = document.getElementById('btn-settings-https-setup');

  if (swWrap) swWrap.classList.toggle('hidden', !remote);
  if (btnHttp) {
    btnHttp.classList.toggle('is-active', !isHttps);
    btnHttp.setAttribute('aria-pressed', String(!isHttps));
  }
  if (btnHttps) {
    btnHttps.classList.toggle('is-active', isHttps);
    btnHttps.setAttribute('aria-pressed', String(isHttps));
  }

  const host = window.location.hostname || state.localIp || '192.168.0.27';
  const httpUrl = state.networkUrl || `http://${host}:5005`;
  const httpsUrl = state.httpsUrl || `https://${host}:5443`;
  if (urlLbl) urlLbl.textContent = remote ? (isHttps ? httpsUrl : httpUrl) : `${httpUrl} · ${httpsUrl}`;

  if (badge) {
    if (!remote) {
      badge.textContent = 'HTTP + HTTPS bereit';
      badge.className = 'px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40';
    } else if (isHttps) {
      badge.textContent = 'Aktiv: HTTPS :5443';
      badge.className = 'px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40';
    } else {
      badge.textContent = 'Aktiv: HTTP :5005';
      badge.className = 'px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-blue-500/20 text-blue-300 border border-blue-500/40';
    }
  }

  if (setupLink) {
    if (remote) {
      setupLink.href = state.mobileSetupUrl || `${httpUrl.replace(/\/+$/, '')}/api/mobile-setup`;
      setupLink.onclick = null;
      const sp = setupLink.querySelector('span');
      if (sp) sp.textContent = 'Zertifikat für neues Gerät einrichten';
    } else {
      setupLink.href = '#';
      setupLink.onclick = (e) => {
        e.preventDefault();
        closeSettingsModal();
        openMobileSyncModal();
      };
      const sp = setupLink.querySelector('span');
      if (sp) sp.textContent = 'iPad & iPhone QR-Code öffnen';
    }
  }
}

async function dsmSwitchConnectionMode(targetMode, opts = {}) {
  const wantHttps = targetMode === 'https';
  if (!isRemoteClient()) {
    closeSettingsModal();
    openMobileSyncModal();
    return;
  }
  const curIsHttps = window.location.protocol === 'https:';
  if (wantHttps === curIsHttps) {
    showToast(
      wantHttps ? 'Bereits über HTTPS :5443 (Offline-Modus) verbunden.' : 'Bereits über HTTP :5005 (AirPlay-Modus) verbunden.',
      'info'
    );
    return;
  }
  if (wantHttps && !state.httpsEnabled && !state.httpsUrl) {
    showToast('HTTPS ist auf dem PC aktuell nicht aktiv.', 'warning');
    return;
  }

  // Schnelle Verbindungsprüfung: unterwegs (ohne Heim-WLAN) nicht in eine Safari-Fehlerseite laufen!
  if (typeof dsmCheckPcReachable === 'function') {
    const ok = await dsmCheckPcReachable(1500);
    if (!ok) {
      showToast('Umschalten nur im Heim-WLAN möglich – PC ist aktuell nicht erreichbar.', 'warning');
      return;
    }
  }

  const host = window.location.hostname || state.localIp || '192.168.0.27';
  const httpBase = (state.networkUrl || `http://${host}:5005`).replace(/\/+$/, '');
  const httpsBase = (state.httpsUrl || `https://${host}:5443`).replace(/\/+$/, '');
  const targetBase = wantHttps ? httpsBase : httpBase;

  const params = new URLSearchParams();
  if (opts && opts.openOffline) {
    params.set('open_offline', '1');
  } else {
    const curDir = (
      (typeof _dsmNav !== 'undefined' && _dsmNav.curDir) ||
      (document.getElementById('target-directory')?.value || '')
    ).trim();
    if (Array.isArray(state.results) && state.results.length > 0 && curDir && state.searchScope === 'folder') {
      params.set('open_path', curDir);
    }
  }
  const qs = params.toString();
  const targetUrl = `${targetBase}/${qs ? ('?' + qs) : ''}`;
  window.location.href = targetUrl;
}

function escapeHtml(text) {
  if (!text) return '';
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeJs(str) {
  if (!str) return '';
  return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

// ==========================================
// GITHUB UPDATE MODAL (MIT SYNC-STATUS & RETOUR-SICHERHEIT)
// ==========================================
function applyGitInfoToModal(data) {
  state.gitInfo = data;
  const appVer = data.version || 'v1.7.20';

  const topTagEl = document.getElementById('app-version-tag');
  if (topTagEl) topTagEl.textContent = appVer;
  const modalVerEl = document.getElementById('git-modal-version');
  if (modalVerEl) modalVerEl.textContent = appVer;
  const appVerEl = document.getElementById('git-app-version');
  if (appVerEl) appVerEl.textContent = appVer;

  document.getElementById('git-branch').textContent = data.branch || 'main';
  document.getElementById('git-last-commit').textContent = data.last_commit || 'Keine Commit-Information';

  const remoteInput = document.getElementById('git-remote-input');
  if (remoteInput) {
    remoteInput.value = data.remote_url || 'https://github.com/charlywyss-beep/Datei-Suchmaschine.git';
  }

  const exeLbl = document.getElementById('git-exe-download-label');
  if (exeLbl) {
    const sizeText = data.exe_size_mb ? ` (${data.exe_size_mb})` : '';
    exeLbl.textContent = `GitHub .exe laden${sizeText}`;
  }

  // Deutlicher Sync-Banner
  const banner = document.getElementById('git-sync-banner');
  const iconEl = document.getElementById('git-sync-icon');
  const titleEl = document.getElementById('git-sync-title');
  const detailEl = document.getElementById('git-sync-detail');
  const badgeEl = document.getElementById('git-version-badge');
  const pushBtn = document.getElementById('btn-run-git-push');

  if (banner && titleEl && detailEl && badgeEl && iconEl) {
    const st = data.sync_state || (data.is_git ? 'unknown' : 'no_git');
    titleEl.textContent = data.sync_title || (st === 'in_sync' ? `Auf dem neuesten Stand mit GitHub (${appVer})` : 'GitHub-Status konnte nicht vollständig gelesen werden');
    detailEl.textContent = data.sync_detail || '';

    if (st === 'local_newer' || st === 'local_ahead') {
      banner.className = 'git-sync-warn p-2.5 rounded-xl border border-amber-500/50 bg-amber-950/30 text-xs flex items-start gap-2.5';
      iconEl.className = 'fa-solid fa-triangle-exclamation text-base text-amber-400 mt-0.5 shrink-0';
      badgeEl.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 shrink-0';
      const refVer = data.remote_version || data.git_version || 'älter';
      badgeEl.textContent = st === 'local_newer' ? `Lokal ${appVer} > GitHub ${refVer}` : 'Ungesicherter Stand';
      if (pushBtn) {
        pushBtn.className = 'px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 border border-amber-500 text-white text-xs font-bold transition flex items-center gap-1.5 shadow-lg shadow-amber-600/25';
      }
    } else if (st === 'remote_newer') {
      banner.className = 'git-sync-info p-2.5 rounded-xl border border-sky-500/50 bg-sky-950/30 text-xs flex items-start gap-2.5';
      iconEl.className = 'fa-solid fa-cloud-arrow-down text-base text-sky-400 mt-0.5 shrink-0';
      badgeEl.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-300 border border-sky-500/40 shrink-0';
      badgeEl.textContent = `GitHub neuer (${data.remote_version || '+' + (data.behind || 1)})`;
      if (pushBtn) {
        pushBtn.className = 'px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold transition flex items-center gap-1.5';
      }
    } else if (st === 'in_sync') {
      banner.className = 'git-sync-ok p-2.5 rounded-xl border border-emerald-500/40 bg-emerald-950/25 text-xs flex items-start gap-2.5';
      iconEl.className = 'fa-solid fa-circle-check text-base text-emerald-400 mt-0.5 shrink-0';
      badgeEl.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shrink-0';
      badgeEl.textContent = `Synchron (${appVer})`;
      if (pushBtn) {
        pushBtn.className = 'px-3.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold transition flex items-center gap-1.5';
      }
    } else {
      banner.className = 'p-2.5 rounded-xl border border-slate-700 bg-slate-800/60 text-xs flex items-start gap-2.5';
      iconEl.className = 'fa-solid fa-circle-info text-base text-slate-400 mt-0.5 shrink-0';
      badgeEl.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-700 text-slate-200 shrink-0';
      badgeEl.textContent = st === 'offline' ? 'Offline' : (st === 'no_git' ? 'Kein Git' : 'Status unvollständig');
    }
  }

  // Commit-Historie für optionales Retour befüllen (aktuellsten Eintrag markieren)
  const sel = document.getElementById('git-rollback-select');
  if (sel) {
    sel.innerHTML = '';
    const hist = Array.isArray(data.history) ? data.history : [];
    if (hist.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'Keine Commit-Historie verfügbar';
      sel.appendChild(opt);
    } else {
      hist.forEach((item, idx) => {
        const opt = document.createElement('option');
        opt.value = item.hash;
        const label = idx === 0 ? '[Aktueller Commit] ' : '';
        opt.textContent = `${label}${item.short} — ${item.subject} (${item.date})`;
        if (idx === 1) opt.selected = true; // Praktisch: vorangehende Version vorauswählen
        sel.appendChild(opt);
      });
    }
  }
}

async function openGitUpdateModal() {
  document.getElementById('modal-git-update').classList.remove('hidden');
  loadUsbDrives();
  const pushBtn = document.getElementById('btn-run-git-push');
  if (pushBtn) {
    pushBtn.disabled = false;
    pushBtn.innerHTML = '<i class="fa-solid fa-arrow-up-from-bracket"></i><span>Stand nach GitHub hochladen</span>';
  }
  const updateBtn = document.getElementById('btn-run-git-update');
  if (updateBtn) {
    updateBtn.disabled = false;
    updateBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i><span>Jetzt von GitHub aktualisieren</span>';
  }
  try {
    const res = await fetch('/api/git-info');
    const data = await res.json();
    applyGitInfoToModal(data);
  } catch (err) {
    console.error('Git-Info Fehler:', err);
  }
}

async function runGitPush() {
  const btn = document.getElementById('btn-run-git-push');
  const logContainer = document.getElementById('git-log-container');
  const logOutput = document.getElementById('git-log-output');

  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Committe &amp; übertrage nach GitHub...</span>';
  logContainer.classList.remove('hidden');
  logOutput.textContent = 'Erstelle Commit (falls nötig) und führe "git push" nach GitHub aus...\n';

  try {
    const res = await fetch('/api/git-push', { method: 'POST' });
    const d = await res.json();
    logOutput.textContent = d.output || d.message || d.error || 'Fertig';

    if (d.success) {
      showToast(d.message || 'Stand erfolgreich nach GitHub übertragen!', 'success');
      btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Übertragen!</span>';
      if (d.git_info) {
        applyGitInfoToModal(d.git_info);
      } else {
        openGitUpdateModal();
      }
    } else {
      showToast(d.message || d.error || 'Upload fehlgeschlagen', 'error');
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-arrow-up-from-bracket"></i><span>Erneut versuchen</span>';
    }
  } catch (err) {
    logOutput.textContent = `Fehler: ${err.message}`;
    showToast(`Fehler: ${err.message}`, 'error');
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-arrow-up-from-bracket"></i><span>Stand nach GitHub hochladen</span>';
  }
}

function closeGitUpdateModal() {
  document.getElementById('modal-git-update').classList.add('hidden');
}

let _lastUsbDeployedDir = '';

function onUsbTargetChange() {
  const sel = document.getElementById('git-usb-target-select');
  const inp = document.getElementById('git-usb-custom-path');
  if (!sel || !inp) return;
  if (sel.value === '__custom__') {
    inp.classList.remove('hidden');
    inp.focus();
  } else {
    inp.classList.add('hidden');
  }
}

async function loadUsbDrives() {
  const sel = document.getElementById('git-usb-target-select');
  const inp = document.getElementById('git-usb-custom-path');
  if (!sel) return;
  try {
    const res = await fetch('/api/usb-drives');
    const data = await res.json();
    const drives = Array.isArray(data.drives) ? data.drives : [];
    sel.innerHTML = '';
    if (drives.length > 0) {
      drives.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.default_dir;
        const badge = d.has_exe ? ' (Update vorhanden)' : ' (Ordner wird erstellt)';
        opt.textContent = `${d.display} -> ${d.default_dir}${badge}`;
        if (idx === 0) opt.selected = true;
        sel.appendChild(opt);
      });
      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = 'Anderen Zielordner eingeben...';
      sel.appendChild(customOpt);
      if (inp) inp.classList.add('hidden');
    } else {
      const opt = document.createElement('option');
      opt.value = '__custom__';
      opt.textContent = 'Kein USB-Stick erkannt – Zielordner eingeben';
      opt.selected = true;
      sel.appendChild(opt);
      if (inp) inp.classList.remove('hidden');
    }
  } catch (err) {
    console.error('USB-Suche Fehler:', err);
  }
}

async function deployExeToUsb() {
  const btn = document.getElementById('btn-usb-deploy');
  const sel = document.getElementById('git-usb-target-select');
  const inp = document.getElementById('git-usb-custom-path');
  const statusEl = document.getElementById('git-usb-status');
  const statusTxt = document.getElementById('git-usb-status-text');

  let targetRoot = '';
  if (sel && sel.value && sel.value !== '__custom__') {
    targetRoot = sel.value;
  } else if (inp) {
    targetRoot = inp.value.trim();
  }
  if (!targetRoot) {
    showToast('Bitte USB-Stick einstecken oder einen Zielordner eingeben.', 'warning');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Kopiere auf USB...</span>';
  try {
    const res = await fetch('/api/usb-install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_root: targetRoot })
    });
    const d = await res.json();
    if (d.success) {
      _lastUsbDeployedDir = d.target_dir || '';
      if (statusEl && statusTxt) {
        statusTxt.textContent = d.message || `Abgelegt in ${d.target_dir}`;
        statusEl.classList.remove('hidden');
        statusEl.classList.add('flex');
      }
      showToast(d.message || 'EXE erfolgreich auf USB-Stick abgelegt!', 'success');
      loadUsbDrives();
    } else {
      showToast(d.error || 'Kopieren auf USB-Stick fehlgeschlagen.', 'error');
    }
  } catch (err) {
    showToast(`USB-Fehler: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-usb text-sm shrink-0"></i><span>Auf USB-Stick ablegen</span>';
  }
}

async function openDeployedUsbDir() {
  if (!_lastUsbDeployedDir) return;
  try {
    await fetch('/api/open-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: _lastUsbDeployedDir })
    });
  } catch (err) {}
}

async function saveGitRemote() {
  const url = document.getElementById('git-remote-input').value.trim();
  if (!url) {
    showToast('Bitte eine gültige Git-URL angeben', 'error');
    return;
  }
  try {
    const res = await fetch('/api/git-set-remote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ remote_url: url })
    });
    const d = await res.json();
    if (d.success) {
      showToast('GitHub Remote-Repository erfolgreich gespeichert!', 'success');
    } else {
      showToast(d.error || 'Fehler beim Speichern des Remotes', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

async function runGitUpdate() {
  const info = state.gitInfo || {};
  if (info.local_is_newer) {
    const confirmed = await showConfirmDialog({
      type: 'warning',
      title: 'Achtung: Lokale Version ist neuer als GitHub!',
      message: info.sync_title || `Die lokale Version (${info.version || ''}) ist neuer als der Stand auf GitHub.`,
      detail: 'Wenn Sie jetzt „von GitHub aktualisieren“ statt „Stand nach GitHub hochladen“, erhalten Sie eventuell einen älteren Stand oder lokale Änderungen blockieren das Pull. Möchten Sie wirklich von GitHub laden?',
      confirmText: 'Trotzdem von GitHub laden',
      cancelText: 'Abbrechen'
    });
    if (!confirmed) return;
  }

  const btn = document.getElementById('btn-run-git-update');
  const logContainer = document.getElementById('git-log-container');
  const logOutput = document.getElementById('git-log-output');

  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Aktualisiere von GitHub...</span>';
  logContainer.classList.remove('hidden');
  logOutput.textContent = 'Verbinde mit GitHub und führe "git pull" aus...\n';

  try {
    const res = await fetch('/api/git-update', { method: 'POST' });
    const d = await res.json();

    logOutput.textContent = d.output || d.message || d.error || 'Keine Rückmeldung';

    if (d.success) {
      if (d.already_up_to_date) {
        showToast(d.message || 'Bereits auf dem neuesten Stand!', 'info');
        btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Aktuell!</span>';
      } else if (d.self_updating) {
        showToast(d.message || 'Update geladen – App wird ersetzt und startet gleich neu...', 'success');
        btn.innerHTML = '<i class="fa-solid fa-arrows-rotate fa-spin"></i><span>Neustart läuft...</span>';
      } else {
        showToast('Erfolgreich auf den neuesten GitHub-Stand aktualisiert!', 'success');
        btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Aktuell!</span>';
        setTimeout(() => location.reload(), 2500);
      }
    } else {
      showToast(d.message || d.error || 'Update fehlgeschlagen', 'error');
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i><span>Erneut versuchen</span>';
    }
  } catch (err) {
    logOutput.textContent = `Fehler: ${err.message}`;
    showToast(`Update-Fehler: ${err.message}`, 'error');
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i><span>Jetzt von GitHub aktualisieren</span>';
  }
}

async function runGitRollback() {
  const sel = document.getElementById('git-rollback-select');
  const commitHash = sel ? sel.value : '';
  const commitLabel = sel && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex].textContent : '';
  if (!commitHash) {
    showToast('Bitte zuerst eine frühere Version auswählen.', 'error');
    return;
  }

  const confirmed = await showConfirmDialog({
    type: 'warning',
    title: 'Zurück zu einer früheren Version? (Retour)',
    message: `Möchten Sie den Programmstand wirklich auf diesen Commit zurücksetzen?\n\n${commitLabel}`,
    detail: 'Sicherheitsnetz: Ungesicherte lokale Änderungen werden automatisch im Git-Stash gesichert, Ihre Einstellungen (config.json) bleiben erhalten, und mit „Jetzt von GitHub aktualisieren“ können Sie später wieder vorwärts wechseln.',
    confirmText: 'Ja, Version wiederherstellen',
    cancelText: 'Abbrechen'
  });
  if (!confirmed) return;

  const btn = document.getElementById('btn-run-git-rollback');
  const logContainer = document.getElementById('git-log-container');
  const logOutput = document.getElementById('git-log-output');

  btn.disabled = true;
  const origHtml = btn.innerHTML;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Setze zurück...</span>';
  logContainer.classList.remove('hidden');
  logOutput.textContent = `Setze sicher zurück auf Commit ${commitHash.slice(0, 7)}...\n`;

  try {
    const res = await fetch('/api/git-rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commit_hash: commitHash })
    });
    const d = await res.json();
    logOutput.textContent = d.output || d.message || d.error || 'Fertig';
    if (d.success) {
      showToast(d.message || 'Auf frühere Version zurückgesetzt – starte neu...', 'success');
      setTimeout(() => location.reload(), 2500);
    } else {
      showToast(d.error || 'Zurücksetzen fehlgeschlagen', 'error');
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  } catch (err) {
    logOutput.textContent = `Fehler: ${err.message}`;
    showToast(`Fehler: ${err.message}`, 'error');
    btn.disabled = false;
    btn.innerHTML = origHtml;
  }
}

// ==========================================
// IPAD, IPHONE & DATENAUSTAUSCH MODAL
// ==========================================
function setMobileQrMode(mode) {
  const httpUrl = state.networkUrl || `http://${window.location.hostname}:5005`;
  const hasHttps = Boolean(state.httpsEnabled && state.httpsUrl);
  const useHttps = (mode === 'https') && hasHttps;
  const targetUrl = useHttps ? state.httpsUrl : httpUrl;

  const qrImg = document.getElementById('qr-code-img');
  const netLink = document.getElementById('mobile-network-link');
  const netLbl = document.getElementById('mobile-network-label');
  const caption = document.getElementById('mobile-qr-caption');
  const btnHttp = document.getElementById('btn-qr-mode-http');
  const btnHttps = document.getElementById('btn-qr-mode-https');

  if (qrImg) {
    qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(targetUrl)}`;
  }
  if (netLink) {
    netLink.href = targetUrl;
    const sp = netLink.querySelector('span');
    if (sp) sp.textContent = targetUrl;
  }
  if (netLbl) {
    netLbl.textContent = useHttps
      ? 'Direkte Adresse im WLAN (HTTPS):'
      : 'Direkte Adresse im WLAN (HTTP · AirPlay):';
  }
  if (caption) {
    caption.innerHTML = useHttps
      ? 'HTTPS für Offline-Start im Flugmodus scannen'
      : 'Mit Kamera vom <strong>iPad</strong> oder <strong>iPhone</strong> scannen';
  }
  if (btnHttp && btnHttps) {
    btnHttp.className = `px-2.5 py-1 rounded-md font-semibold transition whitespace-nowrap ${!useHttps ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:text-white'}`;
    btnHttps.className = `px-2.5 py-1 rounded-md font-semibold transition whitespace-nowrap ${useHttps ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:text-white'}`;
  }
}

function openMobileSyncModal() {
  const httpUrl = state.networkUrl || `http://${window.location.hostname}:5005`;
  const hasHttps = Boolean(state.httpsEnabled && state.httpsUrl);
  const swWrap = document.getElementById('mobile-qr-mode-switch');
  if (swWrap) swWrap.classList.toggle('hidden', !hasHttps);

  setMobileQrMode('http');

  const httpsBox = document.getElementById('mobile-https-box');
  if (httpsBox) {
    if (hasHttps) {
      httpsBox.classList.remove('hidden');
      const setupA = document.getElementById('mobile-https-setup-link');
      const httpsTxt = document.getElementById('mobile-https-url-text');
      const httpFb = document.getElementById('mobile-http-fallback-link');
      const setupUrl = state.mobileSetupUrl || (httpUrl + '/api/mobile-setup');
      if (setupA) {
        setupA.href = setupUrl;
        setupA.textContent = setupUrl;
      }
      if (httpsTxt) httpsTxt.textContent = state.httpsUrl;
      if (httpFb) {
        httpFb.href = httpUrl;
        httpFb.textContent = httpUrl;
      }
    } else {
      httpsBox.classList.add('hidden');
    }
  }

  document.getElementById('modal-mobile-sync').classList.remove('hidden');
}

function closeMobileSyncModal() {
  document.getElementById('modal-mobile-sync').classList.add('hidden');
}

// ==========================================
// TRANSFER-HUB & SYNC ANLEITUNG MODAL
// ==========================================
function openTransferGuideModal() {
  const m = document.getElementById('modal-transfer-guide');
  if (m) m.classList.remove('hidden');
}

function closeTransferGuideModal() {
  const m = document.getElementById('modal-transfer-guide');
  if (m) m.classList.add('hidden');
}

async function uploadMobileFile() {
  const fileInput = document.getElementById('mobile-upload-input');
  if (!fileInput.files || fileInput.files.length === 0) {
    showToast('Bitte eine Datei oder ein Foto auswählen!', 'error');
    return;
  }

  const formData = new FormData();
  formData.append('file', fileInput.files[0]);
  if (state.onedriveInfo?.transfer?.path) {
    formData.append('target_dir', state.onedriveInfo.transfer.path);
  }

  showToast('Übertrage Datei...', 'info');

  try {
    const res = await fetch('/api/upload-file', {
      method: 'POST',
      body: formData
    });
    const d = await res.json();
    if (d.success) {
      showToast(`✅ "${d.name}" erfolgreich übertragen! Liegt im Transfer-Hub.`, 'success');
      fileInput.value = '';
      closeMobileSyncModal();
      // Nur aktualisieren, wenn bereits eine aktive Ansicht geladen ist
      if (state.currentFiles && state.currentFiles.length > 0) {
        executeSearch();
      }
    } else {
      showToast(d.error || 'Übertragung fehlgeschlagen', 'error');
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// ==========================================
// ONEDRIVE GESCHÄFTLICH EINSTELLUNGEN
// ==========================================
function openOneDriveSettingsModal() {
  const input = document.getElementById('input-business-onedrive');
  if (input && state.onedriveInfo?.business?.path) {
    input.value = state.onedriveInfo.business.path;
  }
  document.getElementById('modal-onedrive-settings').classList.remove('hidden');
}

function closeOneDriveSettingsModal() {
  document.getElementById('modal-onedrive-settings').classList.add('hidden');
}

async function saveOneDriveSettings() {
  const bizPath = document.getElementById('input-business-onedrive').value.trim();
  if (!bizPath) {
    showToast('Bitte einen Pfad eingeben', 'error');
    return;
  }

  try {
    const res = await fetch('/api/save-onedrive-paths', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ business: bizPath })
    });
    const d = await res.json();
    if (d.success) {
      state.onedriveInfo = d.onedrive_info;
      showToast('Pfad für geschäftliches OneDrive gespeichert!', 'success');
      closeOneDriveSettingsModal();
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}


// ==========================================
// BESTÄTIGUNGS-MODAL (ZENTRIERT & MODERN)
// ==========================================
function showConfirmDialog({
  title = 'Bestätigung erforderlich',
  message = '',
  detail = '',
  confirmText = 'Bestätigen',
  cancelText = 'Abbrechen',
  hideCancel = false,
  type = 'danger' // 'danger', 'warning', 'success', 'info'
}) {
  return new Promise((resolve) => {
    const modal = document.getElementById('modal-confirm-dialog');
    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-message');
    const detailEl = document.getElementById('confirm-modal-detail');
    const iconContainer = document.getElementById('confirm-modal-icon-container');
    const iconEl = document.getElementById('confirm-modal-icon');
    const btnConfirm = document.getElementById('confirm-modal-btn-confirm');
    const btnCancel = document.getElementById('confirm-modal-btn-cancel');

    if (!modal) {
      resolve(window.confirm(`${title}\n\n${message}`));
      return;
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    if (detail) {
      detailEl.textContent = detail;
      detailEl.classList.remove('hidden');
    } else {
      detailEl.classList.add('hidden');
    }
    btnConfirm.innerHTML = `<i class="fa-solid fa-check"></i><span>${confirmText}</span>`;
    btnCancel.textContent = cancelText;
    btnCancel.classList.toggle('hidden', Boolean(hideCancel));

    if (type === 'danger') {
      iconContainer.className = 'w-12 h-12 rounded-2xl bg-rose-500/20 text-rose-400 border border-rose-500/30 flex items-center justify-center text-xl shrink-0';
      iconEl.className = 'fa-solid fa-trash-can';
      btnConfirm.className = 'px-5 py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-rose-500 hover:from-rose-500 hover:to-rose-400 text-white text-xs font-bold transition shadow-lg shadow-rose-600/30 flex items-center gap-2 active:scale-95';
    } else if (type === 'success') {
      iconContainer.className = 'w-12 h-12 rounded-2xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center text-xl shrink-0';
      iconEl.className = 'fa-solid fa-circle-check';
      btnConfirm.className = 'px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white text-xs font-bold transition shadow-lg shadow-emerald-600/30 flex items-center gap-2 active:scale-95';
    } else {
      iconContainer.className = 'w-12 h-12 rounded-2xl bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center text-xl shrink-0';
      iconEl.className = 'fa-solid fa-triangle-exclamation';
      btnConfirm.className = 'px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-600 to-amber-500 hover:from-amber-500 hover:to-amber-400 text-white text-xs font-bold transition shadow-lg shadow-amber-600/30 flex items-center gap-2 active:scale-95';
    }

    const cleanup = (result) => {
      modal.classList.add('hidden');
      btnConfirm.onclick = null;
      btnCancel.onclick = null;
      document.removeEventListener('keydown', handleKey);
      resolve(result);
    };

    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        cleanup(true);
      }
    };

    btnConfirm.onclick = () => cleanup(true);
    btnCancel.onclick = () => cleanup(false);
    document.addEventListener('keydown', handleKey);

    modal.classList.remove('hidden');
  });
}


function openGdriveSettingsModal() {
  const gdrive = state.onedriveInfo?.gdrive;
  const input = document.getElementById('input-gdrive-path');
  if (input && gdrive) {
    input.value = gdrive.path || 'G:\\Meine Ablage';
  }
  const modal = document.getElementById('modal-gdrive-settings');
  if (modal) modal.classList.remove('hidden');
}

function closeGdriveSettingsModal() {
  const modal = document.getElementById('modal-gdrive-settings');
  if (modal) modal.classList.add('hidden');
}

async function saveGdriveSettings() {
  const input = document.getElementById('input-gdrive-path');
  const path = input ? input.value.trim() : '';
  if (!path) {
    showToast('Bitte einen Pfad eingeben', 'warning');
    return;
  }
  try {
    const res = await fetch('/api/save-gdrive-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path })
    });
    const d = await res.json();
    if (d.success) {
      state.onedriveInfo = d.onedrive_info;
      renderLocationShortcuts();
      showToast('Google Drive Pfad erfolgreich gespeichert!', 'success');
      closeGdriveSettingsModal();
    }
  } catch (err) {
    showToast(`Fehler: ${err.message}`, 'error');
  }
}

// ==========================================
// BRÜCKE ZU 7-ORDNER-PRO
// ==========================================
async function sendToSevenFolder() {
  let paths = Array.from(state.selectedFilePaths || []);
  if (paths.length === 0) {
    const visiblePaths = (state.currentFiles || []).map(f => f.path).filter(Boolean);
    if (visiblePaths.length === 0) {
      await sendFolderToSevenFolder();
      return;
    }
    const ok = await showConfirmDialog({
      title: 'Alle Treffer an 7-Ordner-Pro übergeben?',
      message: `Es sind keine einzelnen Dateien markiert. Sollen alle ${visiblePaths.length} gefundenen Dateien an 7-Ordner-Pro zur Sortier-Vorschau übergeben werden?`,
      confirmText: `${visiblePaths.length} Dateien übergeben`,
      cancelText: 'Abbrechen',
      type: 'info'
    });
    if (!ok) return;
    paths = visiblePaths;
  }

  try {
    showToast('🚀 Starte 7-Ordner-Pro mit Übergabeliste...', 'info');
    const res = await fetch('/api/handoff-seven-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths, theme: getCurrentThemeName() })
    });
    const d = await res.json();
    if (d.success) {
      showToast(`✅ ${d.count} Dateien an 7-Ordner-Pro übergeben!`, 'success');
    } else {
      showToast(d.error || '7-Ordner-Pro konnte nicht gestartet werden', 'error');
    }
  } catch (err) {
    showToast(`Fehler bei Übergabe: ${err.message}`, 'error');
  }
}

async function sendFolderToSevenFolder() {
  const dirInput = document.getElementById('target-directory');
  const rawVal = dirInput ? dirInput.value.trim() : '';
  const isScopeLabel = (
    !rawVal ||
    rawVal.startsWith('Dieser PC (') ||
    rawVal.startsWith('OneDrive (') ||
    rawVal.startsWith('Netzwerk (') ||
    ['THIS_PC', 'ONEDRIVE_ALL', 'NETWORK'].includes(rawVal)
  );
  const payload = isScopeLabel ? { theme: getCurrentThemeName() } : { folder_path: rawVal, theme: getCurrentThemeName() };

  try {
    showToast('📂 Öffne 7-Ordner-Pro...', 'info');
    const res = await fetch('/api/handoff-seven-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const d = await res.json();
    if (d.success) {
      const info = d.folder ? ` (${d.folder})` : '';
      showToast(`✅ 7-Ordner-Pro gestartet${info}`, 'success');
    } else {
      showToast(d.error || '7-Ordner-Pro konnte nicht gestartet werden', 'error');
    }
  } catch (err) {
    showToast(`Fehler beim Start: ${err.message}`, 'error');
  }
}

// ==========================================
// RECHTE DATEIVORSCHAU-SEITENLEISTE (7-ORDNER-PRO & SPLIT)
// ==========================================
const PREVIEW_WIDTH_STORAGE_KEY = 'suchmaschine_preview_width_px';
let _previewSplitterBound = false;
let _previewLoadSeq = 0;

function _applySavedPreviewPaneWidth() {
  const pane = document.getElementById('preview-pane');
  const layout = document.getElementById('results-split-layout');
  if (!pane || !layout) return;
  if (isMobileViewport()) {
    pane.style.width = '100vw';
    return;
  }
  const maxW = Math.max(418, layout.clientWidth - 300);
  const saved = parseInt(localStorage.getItem(PREVIEW_WIDTH_STORAGE_KEY) || '', 10);
  if (Number.isFinite(saved) && saved >= 320 && saved <= maxW) {
    pane.style.width = `${saved}px`;
  } else {
    const defW = Math.min(maxW, 560, Math.max(418, Math.round(layout.clientWidth * 0.36)));
    pane.style.width = `${defW}px`;
  }
}

let _dsmFitPaneRaf = 0;
function _dsmFitPreviewPaneHeight() {
  const pane = document.getElementById('preview-pane');
  if (!pane) return;
  if (isMobileViewport() || pane.classList.contains('hidden') || pane.classList.contains('dsm-fullscreen')) {
    pane.style.removeProperty('max-height');
    pane.style.removeProperty('top');
    return;
  }
  const hdr = document.querySelector('header');
  const hdrH = (hdr && hdr.offsetHeight) ? hdr.offsetHeight : 64;
  const stickyTop = hdrH + 8;
  pane.style.top = `${stickyTop}px`;
  const availH = Math.max(360, window.innerHeight - stickyTop - 10);
  pane.style.maxHeight = `${availH}px`;
}
function _dsmScheduleFitPreviewPaneHeight() {
  if (_dsmFitPaneRaf) return;
  _dsmFitPaneRaf = requestAnimationFrame(() => {
    _dsmFitPaneRaf = 0;
    _dsmFitPreviewPaneHeight();
  });
}
window.addEventListener('resize', _dsmScheduleFitPreviewPaneHeight, { passive: true });
window.addEventListener('scroll', _dsmScheduleFitPreviewPaneHeight, { passive: true });

function _initPreviewSplitter() {
  if (_previewSplitterBound) return;
  const splitter = document.getElementById('preview-splitter');
  const pane = document.getElementById('preview-pane');
  const layout = document.getElementById('results-split-layout');
  if (!splitter || !pane || !layout) return;
  _previewSplitterBound = true;

  splitter.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    const startX = ev.clientX;
    const startWidth = pane.getBoundingClientRect().width;
    document.body.style.cursor = 'col-resize';
    document.body.classList.add('select-none');

    const onMove = (moveEv) => {
      const dx = startX - moveEv.clientX;
      const maxW = Math.max(360, layout.clientWidth - 280);
      const nextW = Math.max(320, Math.min(maxW, Math.round(startWidth + dx)));
      pane.style.width = `${nextW}px`;
      if (state.viewMode === 'table') renderTableHeader();
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.classList.remove('select-none');
      const finalW = Math.round(pane.getBoundingClientRect().width);
      localStorage.setItem(PREVIEW_WIDTH_STORAGE_KEY, String(finalW));
      if (state.viewMode === 'table') renderTableHeader();
      if (state.previewVisible && state.activePreviewPath && document.getElementById('preview-pdf-canvas')) {
        loadPreviewPaneForPath(state.activePreviewPath);
      }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
}

function togglePreviewMetaDetails(forceOpen = null) {
  const detailsEl = document.getElementById('preview-pane-meta-details');
  const chevEl = document.getElementById('icon-preview-meta-chevron');
  if (!detailsEl) return;
  const currentlyOpen = !detailsEl.classList.contains('hidden');
  const nextOpen = (typeof forceOpen === 'boolean') ? forceOpen : !currentlyOpen;
  detailsEl.classList.toggle('hidden', !nextOpen);
  if (chevEl) chevEl.style.transform = nextOpen ? 'rotate(180deg)' : '';
  try { localStorage.setItem('dsm_preview_meta_open', nextOpen ? '1' : '0'); } catch (_) {}
}

// Initialzustand Datei-Details in Vorschau (Standard: eingeklappt für mehr Platz für Cover & Vorschau)
document.addEventListener('DOMContentLoaded', () => {
  try {
    const saved = localStorage.getItem('dsm_preview_meta_open');
    if (saved === '1') togglePreviewMetaDetails(true);
  } catch (_) {}
});

function _dsmScrollToActiveResult() {
  const targetPath = (_dsmMusic && _dsmMusic.currentPath) || state.activePreviewPath || '';
  if (!targetPath) return;
  const displayList = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : (state.currentFiles || []);
  const targetIdx = displayList.findIndex(f => f && f.path === targetPath);
  if (targetIdx < 0) return;
  if (state.viewMode === 'grid') {
    const tiles = document.querySelectorAll('#view-grid-wrapper .dsm-cover-tile');
    tiles.forEach((t, i) => t.classList.toggle('is-active', i === targetIdx));
    const el = tiles[targetIdx];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  } else {
    const rows = document.querySelectorAll('#results-tbody tr.result-row');
    rows.forEach((r, i) => r.classList.toggle('active-preview-row', i === targetIdx));
    const el = rows[targetIdx];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  }
}

function togglePreviewPane(forceState = null, skipAutoLoad = false) {
  const next = forceState === null ? !state.previewVisible : Boolean(forceState);
  state.previewVisible = next;
  const pane = document.getElementById('preview-pane');
  const splitter = document.getElementById('preview-splitter');
  const btn = document.getElementById('btn-toggle-preview');
  if (!next) {
    if (typeof dsmStopImageSlideshow === 'function') dsmStopImageSlideshow(false);
    // Foto-AirPlay & TV-Cast sowie Musik bewusst NICHT trennen: beim Zurückgehen (X) & Ordnerwechsel bleibt die Verbindung zum TV/QLED erhalten!
    const keepMediaTitle = Boolean(
      (typeof _dsmMusic !== 'undefined' && _dsmMusic.currentPath) ||
      (typeof _dsmPhotoCast !== 'undefined' && (_dsmPhotoCast.airplayActive || _dsmPhotoCast.dlnaDevice))
    );
    if (!keepMediaTitle && typeof _dsmRestorePageTitle === 'function') _dsmRestorePageTitle();
    if (typeof dsmStopVideoPreview === 'function') dsmStopVideoPreview();
    if (pane) {
      pane.classList.remove('dsm-fullscreen', 'dsm-img-fs', 'dsm-slideshow-active', 'dsm-ss-hud-hidden');
      document.documentElement.classList.remove('dsm-preview-fs-active');
      if (typeof dsmToggleNormalLandList === 'function') dsmToggleNormalLandList(false);
      ['preview-pane-header', 'preview-pane-meta', 'dsm-mp-playlist'].forEach((id) => {
        const node = document.getElementById(id);
        if (node) node.style.removeProperty('display');
      });
      if (typeof _dsmSyncFullscreenExitFab === 'function') _dsmSyncFullscreenExitFab(pane, false);
    }
  }
  if (pane) pane.classList.toggle('hidden', !next);
  if (splitter) splitter.classList.toggle('hidden', !next);
  if (btn) btn.classList.toggle('active', next);
  if (typeof _dsmSyncMiniPlayer === 'function') _dsmSyncMiniPlayer();
  if (typeof _dsmFitSubchipsTwoRows === 'function') requestAnimationFrame(() => _dsmFitSubchipsTwoRows());
  if (!next) {
    requestAnimationFrame(() => _dsmScrollToActiveResult());
  }
  if (next) {
    _initPreviewSplitter();
    _applySavedPreviewPaneWidth();
    _dsmScheduleFitPreviewPaneHeight();
    if (!skipAutoLoad) {
      const list = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : (state.currentFiles || []);
      const visibleFiles = list.filter(f => f && !f.is_dir && !f._isVirtualFolder);
      const activeStillVisible = Boolean(
        state.activePreviewPath && visibleFiles.some(f => f.path === state.activePreviewPath)
      );
      if (!activeStillVisible) {
        const firstFile = visibleFiles[0] || (state.currentFiles || []).find(f => f && !f.is_dir);
        if (firstFile && firstFile.path) {
          state.activePreviewPath = firstFile.path;
          if (typeof _dsmIsAudioFile === 'function' && _dsmIsAudioFile(firstFile) && typeof _dsmGetScopeAudioFiles === 'function') {
            const curTracks = _dsmGetScopeAudioFiles(_dsmNav.curDir);
            if (curTracks.length > 0) _dsmMusic.playlist = curTracks;
          }
        }
      }
      if (state.activePreviewPath) {
        loadPreviewPaneForPath(state.activePreviewPath);
      }
    }
  }
  requestAnimationFrame(() => {
    if (state.viewMode === 'table' && state.currentFiles && state.currentFiles.length > 0) {
      renderTableHeader();
    }
  });
}

function selectPreviewRow(file, opts = null) {
  if (!file || !file.path) return;
  state.activePreviewPath = file.path;
  // Zeilen- & Kachel-Highlight schnell aktualisieren ohne DOM komplett neu aufzubauen
  const rows = document.querySelectorAll('#results-tbody tr.result-row');
  const tiles = document.querySelectorAll('#view-grid-wrapper .dsm-cover-tile');
  const displayList = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : state.currentFiles;
  displayList.forEach((f, idx) => {
    if (rows[idx]) {
      rows[idx].classList.toggle('active-preview-row', f.path === file.path);
    }
    if (tiles[idx]) {
      tiles[idx].classList.toggle('is-active', f.path === file.path);
    }
  });
  if (typeof dsmUpdatePreviewNavHeader === 'function') dsmUpdatePreviewNavHeader();
  if (state.previewVisible) {
    const allowCloud = Boolean((opts && opts.allowCloud) || (_dsmImgSlideshowRunning && _dsmSlideshowAllowCloud));
    loadPreviewPaneForPath(file.path, file, allowCloud ? { allowCloud: true } : null);
  }
}

let _dsmCloudFolderLoadAbort = false;

function dsmCancelCloudFolderLoad() {
  _dsmCloudFolderLoadAbort = true;
}

async function dsmPreloadCloudSlideshowFolder() {
  const imgs = (typeof _dsmGetSlideshowPool === 'function') ? _dsmGetSlideshowPool() : [];
  if (!imgs.length) return;
  const totalBytes = imgs.reduce((s, f) => s + (f.size || 0), 0);
  const sizeStr = (typeof formatBytes === 'function') ? formatBytes(totalBytes) : '';
  if (imgs.length > 60 || totalBytes > 150 * 1024 * 1024) {
    const ok = window.confirm(`Wirklich alle ${imgs.length} Bilder (${sizeStr}) aus der Cloud laden und als Diashow starten?`);
    if (!ok) return;
  }
  _dsmCloudFolderLoadAbort = false;
  const stage = document.getElementById('preview-pane-stage');
  const pane = document.getElementById('preview-pane');
  if (pane && pane.classList.contains('dsm-fullscreen') && typeof _dsmSyncFullscreenExitFab === 'function') {
    _dsmSyncFullscreenExitFab(pane, true);
  }
  const renderProgress = (done, total, curName) => {
    if (!stage) return;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    stage.innerHTML = `
      <div class="w-full p-5 flex flex-col items-center justify-center text-center space-y-3">
        <div class="w-12 h-12 rounded-2xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 text-xl">
          <i class="fa-solid fa-cloud-arrow-down fa-bounce"></i>
        </div>
        <div class="space-y-1 max-w-xs w-full">
          <div class="text-xs font-bold" style="color:inherit;">Ordner wird aus der Cloud geladen…</div>
          <div class="text-[11px] opacity-80 tabular-nums">${done} / ${total} Bilder (${pct}%)${sizeStr ? ' · ' + sizeStr : ''}</div>
          <div class="text-[10px] opacity-60 truncate">${escapeHtml(curName || '')}</div>
          <div class="w-full h-2 rounded-full bg-slate-800 overflow-hidden mt-2 border border-slate-700">
            <div class="h-full bg-blue-500 transition-all duration-150" style="width:${pct}%"></div>
          </div>
        </div>
        <div class="flex items-center justify-center gap-2 pt-1">
          <button type="button" onclick="dsmCancelCloudFolderLoad(); dsmTogglePreviewFullscreen(true);" class="px-3.5 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white border border-slate-500/70 text-xs font-semibold transition flex items-center gap-1.5">
            <i class="fa-solid fa-xmark"></i><span>Abbrechen &amp; Zurück</span>
          </button>
        </div>
      </div>`;
  };

  let done = 0;
  let nextIdx = 0;
  renderProgress(0, imgs.length, imgs[0]?.name || '');

  const worker = async () => {
    while (nextIdx < imgs.length && !_dsmCloudFolderLoadAbort) {
      const idx = nextIdx++;
      const f = imgs[idx];
      if (!f || !f.path) { done++; continue; }
      try {
        const res = await fetch('/api/preview?path=' + encodeURIComponent(f.path) + '&allow_cloud=1');
        if (res.ok) {
          await res.blob();
          f.is_cloud_placeholder = false;
        }
      } catch (_) {}
      done++;
      if (!_dsmCloudFolderLoadAbort) renderProgress(done, imgs.length, f.name || '');
    }
  };

  const workers = Array.from({ length: Math.min(3, imgs.length) }, () => worker());
  await Promise.all(workers);

  if (_dsmCloudFolderLoadAbort) {
    showToast(`Cloud-Laden abgebrochen (${done}/${imgs.length} geladen).`, 'info');
    return;
  }

  _dsmSlideshowAllowCloud = true;
  _dsmImgSlideshowRunning = true;
  if (pane) {
    pane.classList.add('dsm-fullscreen', 'dsm-img-fs', 'dsm-slideshow-active');
    if (typeof _dsmSyncFullscreenExitFab === 'function') _dsmSyncFullscreenExitFab(pane, true);
  }
  showToast(`✅ Alle ${imgs.length} Bilder geladen — Diashow gestartet!`, 'success');
  selectPreviewRow(imgs[0], { allowCloud: true });
}

function dsmEnableCloudSlideshow(path) {
  _dsmSlideshowAllowCloud = true;
  _dsmImgSlideshowRunning = true;
  const pane = document.getElementById('preview-pane');
  if (pane) {
    pane.classList.add('dsm-fullscreen', 'dsm-img-fs', 'dsm-slideshow-active');
    if (typeof _dsmSyncFullscreenExitFab === 'function') _dsmSyncFullscreenExitFab(pane, true);
  }
  showToast('☁️ Cloud-Diashow gestartet (lädt immer nur 1 Bild pro Schritt)', 'info');
  loadPreviewPaneForPath(path, null, { allowCloud: true });
}

function _dsmRenderCloudOnlyPreviewStage(stage, path, fileObj, badgeEl) {
  const pane = document.getElementById('preview-pane');
  if (pane) pane.classList.remove('has-media-preview');
  stage.classList.remove('has-media');
  _dsmPreviewKind = 'cloud_placeholder';
  const rotBtn = document.getElementById('btn-preview-rotate');
  if (rotBtn) rotBtn.classList.add('hidden');
  if (badgeEl) {
    badgeEl.textContent = 'Cloud (nur online)';
    badgeEl.classList.remove('hidden');
  }
  const isFs = Boolean(pane && pane.classList.contains('dsm-fullscreen'));
  if (isFs && typeof _dsmSyncFullscreenExitFab === 'function') {
    _dsmSyncFullscreenExitFab(pane, true);
  }
  const escP = escapeJs(path);
  const remote = isRemoteClient();
  const folderBtnLabel = remote ? 'Ordner öffnen' : 'Im Explorer zeigen';
  const extLow = ((fileObj && fileObj.ext) || (path.split('.').pop() || '')).toLowerCase().replace(/^\./, '');
  const isImg = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico'].includes(extLow);
  const ssPool = (isImg && typeof _dsmGetSlideshowPool === 'function') ? _dsmGetSlideshowPool() : [];
  const showCloudSlideshowBtn = isImg && (_dsmImgSlideshowRunning || ssPool.length >= 2);
  const ssCount = ssPool.length;
  const ssBytes = ssPool.reduce((s, f) => s + (f.size || 0), 0);
  const ssSizeTxt = (ssBytes > 0 && typeof formatBytes === 'function') ? ` · ${formatBytes(ssBytes)}` : '';
  const backBtnHtml = isFs
    ? `<button type="button" onclick="dsmTogglePreviewFullscreen(true)" class="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-white border border-slate-500/70 text-xs font-semibold transition flex items-center gap-1.5">
         <i class="fa-solid fa-arrow-left"></i><span>Zurück</span>
       </button>`
    : '';
  const cloudFolderBtnHtml = (showCloudSlideshowBtn && ssCount >= 2)
    ? `<button type="button" onclick="dsmPreloadCloudSlideshowFolder()" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition flex items-center gap-1.5 shadow-sm">
         <i class="fa-solid fa-cloud-arrow-down"></i><span>Ganzen Ordner laden (${ssCount} Bilder${ssSizeTxt}) &amp; Diashow</span>
       </button>`
    : '';
  const cloudSlideshowBtnHtml = showCloudSlideshowBtn
    ? `<button type="button" onclick="dsmEnableCloudSlideshow('${escP}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition flex items-center gap-1.5 shadow-sm">
         <i class="fa-solid fa-play"></i><span>Diashow (Bild für Bild)</span>
       </button>`
    : '';
  stage.innerHTML = `
    <div class="w-full p-5 flex flex-col items-center justify-center text-center space-y-3">
      <div class="w-12 h-12 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 text-xl">
        <i class="fa-solid fa-cloud"></i>
      </div>
      <div class="space-y-1 max-w-xs">
        <div class="text-xs font-bold" style="color:inherit;">Nur in der Cloud abgelegt</div>
        <div class="text-[11px] opacity-75">Kein automatischer Download von iCloud, OneDrive oder Google Drive.</div>
      </div>
      <div class="flex flex-wrap items-center justify-center gap-2 pt-1 max-w-md">
        ${backBtnHtml}
        <button type="button" onclick="openFolder('${escP}')" class="px-3 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-200 border border-slate-600/60 text-xs font-semibold transition flex items-center gap-1.5">
          <i class="fa-regular fa-folder-open text-amber-400"></i><span>${folderBtnLabel}</span>
        </button>
        <button type="button" onclick="loadPreviewPaneForPath('${escP}', null, { allowCloud: true })" class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition flex items-center gap-1.5 shadow-sm">
          <i class="fa-solid fa-cloud-arrow-down"></i><span>Nur diese Datei laden</span>
        </button>
        ${cloudSlideshowBtnHtml}
        ${cloudFolderBtnHtml}
      </div>
    </div>`;
}

async function loadPreviewPaneForPath(path, fileHint = null, opts = null) {
  const allowCloud = Boolean(opts && opts.allowCloud);
  const stage = document.getElementById('preview-pane-stage');
  const badgeEl = document.getElementById('preview-pane-badge');
  const nameEl = document.getElementById('preview-pane-name');
  const typeSizeEl = document.getElementById('preview-pane-typesize');
  const dateEl = document.getElementById('preview-pane-date');
  const catEl = document.getElementById('preview-pane-cat');
  const targetEl = document.getElementById('preview-pane-target');
  const folderEl = document.getElementById('preview-pane-folder');
  const appBtn = document.getElementById('btn-preview-open-app');
  const expBtn = document.getElementById('btn-preview-open-exp');

  if (!stage) return;
  if (appBtn) appBtn.disabled = !path;
  if (expBtn) expBtn.disabled = !path;
  if (typeof _dsmUpdateRemotePreviewOpenBtn === 'function') _dsmUpdateRemotePreviewOpenBtn(path);
  if (typeof dsmUpdatePreviewNavHeader === 'function') dsmUpdatePreviewNavHeader();

  const fileObj = fileHint || state.currentFiles.find(f => f.path === path);
  const isDirNow = Boolean(fileObj && (fileObj.is_dir || fileObj._isVirtualFolder));
  const extLow = isDirNow ? '' : ((fileObj && fileObj.ext) || (path.split('.').pop() || '')).toLowerCase().replace(/^\./, '');
  const isEpubNow = !isDirNow && extLow === 'epub';
  if (typeof dsmUpdatePreviewFooterIcloud === 'function') dsmUpdatePreviewFooterIcloud(path, isEpubNow);
  const isImgNow = !isDirNow && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico'].includes(extLow);
  const isAudNow = !isDirNow && ['mp3', 'wav', 'flac', 'm4a', 'm4b', 'aac', 'ogg', 'wma', 'opus'].includes(extLow);
  const isVidNow = !isDirNow && ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'm4v', 'flv', 'mpg', 'mpeg', 'vob', 'ts', 'm2ts', '3gp'].includes(extLow);
  const paneElAudio = document.getElementById('preview-pane');
  if (paneElAudio) {
    paneElAudio.classList.toggle('is-audio-preview', isAudNow);
    paneElAudio.classList.toggle('is-image-preview', isImgNow);
  }
  if (!isAudNow) {
    const plBox = document.getElementById('dsm-mp-playlist');
    if (plBox) plBox.classList.add('hidden');
  }

  const bmFooterBtn = document.getElementById('btn-preview-bookmarks');
  if (bmFooterBtn) {
    bmFooterBtn.classList.toggle('hidden', !isAudNow);
  }
  if (!isAudNow && typeof dsmCloseBookmarksMenu === 'function') dsmCloseBookmarksMenu();
  _dsmScheduleFitPreviewPaneHeight();

  const coverSearchBtn = document.getElementById('btn-preview-cover-search');
  if (coverSearchBtn) {
    coverSearchBtn.classList.toggle('hidden', !(isAudNow || isDirNow));
    const lblEl = document.getElementById('btn-preview-cover-search-label');
    if (lblEl) lblEl.textContent = isAudNow ? 'Song-Cover' : 'Album-Cover';
    coverSearchBtn.title = isAudNow
      ? 'Cover nur für diesen Song (oder ganzen Ordner) suchen & zuweisen'
      : 'Album-Cover für diesen Ordner suchen & zuweisen';
  }

  if (!isImgNow && typeof dsmStopImageSlideshow === 'function') dsmStopImageSlideshow();
  if (!isImgNow && !isDirNow && typeof dsmStopPhotoCast === 'function') dsmStopPhotoCast(true);
  if (!isAudNow && typeof dsmMusicStop === 'function') dsmMusicStop();
  if (typeof dsmStopVideoPreview === 'function') dsmStopVideoPreview();

  const pane = document.getElementById('preview-pane');
  if (pane && !isImgNow) pane.classList.remove('dsm-img-fs');
  stage.classList.remove('is-empty-stage');

  if (fileObj) {
    if (nameEl) nameEl.textContent = fileObj.name || '';
    if (typeSizeEl) typeSizeEl.textContent = `${fileObj.ext || 'DATEI'} · ${fileObj.size_formatted || '—'}`;
    if (dateEl) dateEl.textContent = fileObj.modified_formatted || '—';
    if (catEl) catEl.textContent = fileObj.category_label || '—';
    if (targetEl) targetEl.textContent = fileObj.target_sub || '—';
    if (folderEl) folderEl.textContent = toGermanDisplayPath(fileObj.folder || '');
  }

  const reqSeq = ++_previewLoadSeq;

  // Cloud-Platzhalter (iCloud / OneDrive Online / Google Drive): NIEMALS automatisch herunterladen!
  if (!allowCloud && !isDirNow && fileObj && fileObj.is_cloud_placeholder) {
    _dsmRenderCloudOnlyPreviewStage(stage, path, fileObj, badgeEl);
    return;
  }

  // Direktes Audio-Rendering ohne Verzögerung (sofortiges Abspielen!)
  if (isAudNow) {
    _dsmPreviewKind = 'audio';
    const rotBtn = document.getElementById('btn-preview-rotate');
    if (rotBtn) rotBtn.classList.add('hidden');
    if (badgeEl) { badgeEl.textContent = `Audio (${extLow.toUpperCase()})`; badgeEl.classList.remove('hidden'); }
    if (pane) pane.classList.add('has-media-preview');
    stage.classList.add('has-media');
    dsmRenderAudioPreview(stage, path, fileObj, reqSeq, allowCloud);
    return;
  }

  // Direktes Video-Rendering
  if (isVidNow) {
    _dsmPreviewKind = 'video';
    const rotBtn = document.getElementById('btn-preview-rotate');
    if (rotBtn) rotBtn.classList.add('hidden');
    if (badgeEl) { badgeEl.textContent = `Video (${extLow.toUpperCase()})`; badgeEl.classList.remove('hidden'); }
    if (pane) pane.classList.add('has-media-preview');
    stage.classList.add('has-media');
    dsmRenderVideoPreview(stage, path, fileObj, allowCloud, badgeEl);
    return;
  }

  // Seidenweicher Bildwechsel ohne Zuckeln (altes Foto bleibt ruhig stehen bis das neue decodiert ist!)
  if (isImgNow) {
    _dsmPreviewKind = 'image';
    const rotBtn = document.getElementById('btn-preview-rotate');
    if (rotBtn) rotBtn.classList.remove('hidden');
    if (pane) pane.classList.add('has-media-preview');
    stage.classList.add('has-media');
    dsmRenderImagePreview(stage, path, fileObj, reqSeq, badgeEl, allowCloud);
    return;
  }

  if (pane) pane.classList.remove('has-media-preview');
  stage.classList.remove('has-media');
  stage.innerHTML = `<div class="text-xs text-slate-400 py-5 w-full text-center"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Lade Vorschau...</div>`;

  try {
    const infoUrl = '/api/preview-info?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');
    const res = await fetch(infoUrl);
    const info = await res.json();
    if (reqSeq !== _previewLoadSeq) return;
    if (!info || !info.success) {
      stage.classList.remove('has-media');
      stage.textContent = info?.error || 'Vorschau nicht verfügbar.';
      return;
    }
    if (badgeEl) {
      badgeEl.textContent = info.badge || '';
      badgeEl.classList.toggle('hidden', !info.badge);
    }
    if (nameEl) nameEl.textContent = info.name || '';
    if (typeSizeEl) typeSizeEl.textContent = `${info.ext} · ${info.size_formatted}`;
    if (dateEl) dateEl.textContent = info.modified_formatted;
    if (catEl) catEl.textContent = info.category_label;
    if (targetEl) targetEl.textContent = (fileObj?.target_sub) || info.target_sub || '—';
    if (folderEl) folderEl.textContent = toGermanDisplayPath(info.folder || '');

    if (info.kind === 'cloud_placeholder' && !allowCloud) {
      _dsmPreviewKind = 'cloud_placeholder';
      const rotBtn = document.getElementById('btn-preview-rotate');
      if (rotBtn) rotBtn.classList.add('hidden');
      _dsmRenderCloudOnlyPreviewStage(stage, path, fileObj || info, badgeEl);
      return;
    }

    _dsmPreviewKind = info.kind || '';
    const rotBtn = document.getElementById('btn-preview-rotate');
    if (rotBtn) {
      rotBtn.classList.toggle('hidden', info.kind !== 'pdf' && info.kind !== 'image');
    }

    if (info.kind === 'image') {
      if (pane) pane.classList.add('has-media-preview');
      stage.classList.add('has-media');
      dsmRenderImagePreview(stage, path, fileObj || info, reqSeq, badgeEl, allowCloud);
    } else if (info.kind === 'audio') {
      if (pane) pane.classList.add('has-media-preview');
      stage.classList.add('has-media');
      dsmRenderAudioPreview(stage, path, fileObj || info, reqSeq, allowCloud);
    } else if (info.kind === 'video') {
      if (pane) pane.classList.add('has-media-preview');
      stage.classList.add('has-media');
      dsmRenderVideoPreview(stage, path, fileObj || info, allowCloud, badgeEl);
    } else if (info.kind === 'pdf') {
      const pdfUrl = '/api/preview?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');
      if (pane) pane.classList.add('has-media-preview');
      stage.classList.add('has-media');
      if (window.pdfjsLib) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = '/static/vendor/pdfjs/pdf.worker.min.js';
        if (_dsmPdfState.path !== path) {
          _dsmPdfState = { path, doc: null, pageNum: 1, rotation: 0 };
        }
        stage.innerHTML = `<div class="preview-media-frame w-full h-full flex items-center justify-center p-2 overflow-hidden"><canvas id="preview-pdf-canvas" class="max-w-full max-h-full object-contain block mx-auto"></canvas></div>`;
        try {
          const pdfDoc = (_dsmPdfState.doc && _dsmPdfState.path === path)
            ? _dsmPdfState.doc
            : await pdfjsLib.getDocument(pdfUrl).promise;
          if (reqSeq !== _previewLoadSeq) return;
          _dsmPdfState.doc = pdfDoc;
          _dsmPdfState.path = path;
          if (allowCloud && fileObj) fileObj.is_cloud_placeholder = false;
          await _dsmRenderPdfCurrentPage(stage, badgeEl);
          if (isRemoteClient()) _dsmPrefetchShareFile(path);
        } catch (_pdfErr) {
          if (reqSeq !== _previewLoadSeq) return;
          stage.innerHTML = `<div class="preview-media-frame w-full h-full overflow-hidden"><iframe src="${pdfUrl}#toolbar=0&navpanes=0&scrollbar=0&view=Fit" class="w-full h-full border-0"></iframe></div>`;
        }
      } else {
        stage.innerHTML = `<div class="preview-media-frame w-full h-full overflow-hidden"><iframe src="${pdfUrl}#toolbar=0&navpanes=0&scrollbar=0&view=Fit" class="w-full h-full border-0"></iframe></div>`;
      }
    } else if (info.kind === 'excel') {
      if (pane) pane.classList.add('has-media-preview');
      stage.classList.add('has-media');
      await dsmRenderExcelPreview(stage, path, fileObj || info, reqSeq, badgeEl, allowCloud);
    } else if (info.kind === 'word') {
      if (pane) pane.classList.add('has-media-preview');
      stage.classList.add('has-media');
      await dsmRenderWordPreview(stage, path, fileObj || info, reqSeq, badgeEl, allowCloud);
    } else if (info.kind === 'epub') {
      if (pane) pane.classList.add('has-media-preview');
      stage.classList.add('has-media');
      dsmRenderEpubPreview(stage, path, info, allowCloud);
    } else if (info.kind === 'folder') {
      if (pane) pane.classList.remove('has-media-preview');
      stage.classList.remove('has-media');
      dsmRenderFolderPreview(stage, path, info);
    } else if (info.kind === 'text') {
      if (pane) pane.classList.remove('has-media-preview');
      stage.classList.remove('has-media');
      stage.innerHTML = `<pre class="w-full overflow-auto text-left text-[11px] font-mono whitespace-pre-wrap break-words p-2" style="max-height: 280px;">${escapeHtml(info.text || '')}</pre>`;
    } else {
      if (pane) pane.classList.remove('has-media-preview');
      stage.classList.remove('has-media');
      stage.innerHTML = `<div class="p-4 text-xs text-slate-400 whitespace-pre-line">${escapeHtml(info.text || 'Keine direkte Vorschau.')}</div>`;
    }
    if (pane && pane.classList.contains('dsm-fullscreen') && typeof _dsmSyncFullscreenExitFab === 'function') {
      _dsmSyncFullscreenExitFab(pane, true);
    }
  } catch (err) {
    stage.classList.remove('has-media');
    stage.textContent = `Vorschau-Fehler: ${err.message}`;
  }
}

function dsmHandleEpubCoverError(img) {
  if (!img || !img.parentNode) return;
  const title = img.getAttribute('data-title') || 'E-Book';
  const fb = document.createElement('div');
  fb.className = 'dsm-epub-cover-fallback';
  fb.innerHTML = `<i class="fa-solid fa-book-open"></i><span>${escapeHtml(title)}</span>`;
  img.replaceWith(fb);
}

function dsmRenderEpubPreview(stage, path, info, allowCloud = false) {
  if (!stage) return;
  const ep = (info && info.epub) ? info.epub : {};
  const remote = isRemoteClient();
  const escPath = escapeJs(path);
  const title = ep.title || (info?.name || 'E-Book').replace(/\.epub$/i, '');
  const author = ep.author || '';
  const seriesText = ep.series ? (ep.series_index ? `${ep.series} · Band ${ep.series_index}` : ep.series) : '';
  const coverUrl = '/api/epub-cover?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');

  if (remote) _dsmPrefetchShareFile(path);

  const fallbackCoverHtml = `<div class="dsm-epub-cover-fallback"><i class="fa-solid fa-book-open"></i><span>${escapeHtml(title.slice(0, 42))}</span></div>`;
  const coverHtml = ep.has_cover
    ? `<img class="dsm-epub-cover" src="${coverUrl}" alt="${escapeHtml(title)}" data-title="${escapeHtml(title.slice(0, 42))}" onerror="dsmHandleEpubCoverError(this)">`
    : fallbackCoverHtml;

  const chips = [];
  if (ep.publisher) chips.push(`<span class="dsm-epub-chip"><i class="fa-solid fa-building-columns"></i>${escapeHtml(ep.publisher)}</span>`);
  if (ep.published) chips.push(`<span class="dsm-epub-chip"><i class="fa-regular fa-calendar"></i>${escapeHtml(ep.published)}</span>`);
  if (ep.language) chips.push(`<span class="dsm-epub-chip"><i class="fa-solid fa-language"></i>${escapeHtml(ep.language)}</span>`);
  if (ep.chapter_count > 0) chips.push(`<span class="dsm-epub-chip"><i class="fa-solid fa-list-ol"></i>${ep.chapter_count} Kapitel</span>`);
  if (info?.size_formatted) chips.push(`<span class="dsm-epub-chip"><i class="fa-regular fa-hard-drive"></i>${escapeHtml(info.size_formatted)}</span>`);

  const openOnclick = remote ? `openEpubOnRemoteDevice('${escPath}')` : `openFile('${escPath}')`;
  const openLabel = remote ? 'In Bücher / App öffnen' : 'In Standard-App öffnen';
  const icloudInfo = (info && info.icloud_ebooks) ? info.icloud_ebooks : {};
  const inIcloud = Boolean(icloudInfo.in_icloud_ebooks);
  const icloudFolderName = icloudInfo.folder_name || _dsmIcloudTargetName || 'Ebooks';
  _dsmIcloudTargetName = icloudFolderName;
  _dsmIcloudStatusFetched = true;
  const icloudTitle = inIcloud
    ? `Liegt bereits in iCloud Drive\\${icloudFolderName}`
    : `Buch mit 1 Klick nach iCloud Drive\\${icloudFolderName} kopieren`;

  const descHtml = ep.description
    ? `<div class="dsm-epub-section">
        <div class="dsm-epub-section-title"><span><i class="fa-solid fa-align-left"></i>Klappentext</span></div>
        <div class="dsm-epub-desc">${escapeHtml(ep.description).replace(/\n+/g, '<br>')}</div>
      </div>`
    : '';

  const excerptParas = ep.excerpt
    ? ep.excerpt.split(/\n{2,}/).filter(Boolean).map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')
    : '';
  const excerptHtml = excerptParas
    ? `<div class="dsm-epub-section dsm-epub-excerpt-card">
        <div class="dsm-epub-section-title">
          <span><i class="fa-solid fa-book-open-reader"></i>Leseprobe</span>
          ${ep.excerpt_chapter_title ? `<span class="dsm-epub-chapter-tag">${escapeHtml(ep.excerpt_chapter_title)}</span>` : ''}
        </div>
        <div class="dsm-epub-paper">${excerptParas}</div>
      </div>`
    : '';

  const chaptersList = Array.isArray(ep.chapters) ? ep.chapters : [];
  const tocHtml = chaptersList.length > 0
    ? `<details class="dsm-epub-toc">
        <summary><i class="fa-solid fa-list-ul"></i><span>Inhaltsverzeichnis (${chaptersList.length} Kapitel)</span></summary>
        <ol class="dsm-epub-toc-list">
          ${chaptersList.map(ch => `<li>${escapeHtml(ch)}</li>`).join('')}
        </ol>
      </details>`
    : '';

  stage.innerHTML = `
    <div id="dsm-epub-viewer" data-path="${escapeHtml(path)}" class="dsm-epub-viewer">
      <div class="dsm-epub-hero">
        <div class="dsm-epub-cover-wrap" onclick="dsmTogglePreviewFullscreen()" title="Vollbild umschalten">
          ${coverHtml}
        </div>
        <div class="dsm-epub-meta">
          <div class="dsm-epub-title">${escapeHtml(title)}</div>
          ${author ? `<div class="dsm-epub-author"><i class="fa-solid fa-feather-pointed"></i><span>${escapeHtml(author)}</span></div>` : ''}
          ${seriesText ? `<div class="dsm-epub-series"><i class="fa-solid fa-layer-group"></i><span>${escapeHtml(seriesText)}</span></div>` : ''}
          ${chips.length ? `<div class="dsm-epub-chips">${chips.join('')}</div>` : ''}
          <div class="dsm-epub-actions">
            <button type="button" class="dsm-epub-open-btn" onclick="${openOnclick}">
              <i class="fa-solid fa-book-open"></i><span>${openLabel}</span>
            </button>
            <div class="dsm-epub-icloud-split${inIcloud ? ' is-synced' : ''}">
              <button type="button" id="dsm-epub-icloud-btn" class="dsm-epub-icloud-btn${inIcloud ? ' is-synced' : ''}" data-path="${escapeHtml(path)}" onclick="dsmSendEpubToIcloud('${escPath}', this)" title="${escapeHtml(icloudTitle)}">
                <i class="fa-solid ${inIcloud ? 'fa-circle-check' : 'fa-cloud-arrow-up'}"></i><span class="dsm-epub-icloud-lbl">In iCloud: ${escapeHtml(icloudFolderName)}</span>
              </button>
              <button type="button" id="dsm-epub-icloud-pick-btn" class="dsm-epub-icloud-pick-btn" onclick="dsmOpenIcloudFolderModal()" title="Zielordner in iCloud Drive wechseln (z. B. Ebooks, Eist, …)" aria-label="iCloud-Zielordner wählen">
                <i class="fa-solid fa-chevron-down"></i>
              </button>
            </div>
          </div>
        </div>
      </div>
      ${descHtml}
      ${excerptHtml}
      ${tocHtml}
    </div>`;
  dsmSyncIcloudTargetUi(icloudFolderName);
}

let _dsmIcloudTargetName = 'Ebooks';
let _dsmIcloudStatusFetched = false;
let _dsmFooterIcloudSeq = 0;

function dsmSyncIcloudTargetUi(folderName, inIcloud = null) {
  if (folderName) _dsmIcloudTargetName = folderName;
  const name = _dsmIcloudTargetName || 'Ebooks';
  const labelText = `In iCloud: ${name}`;
  document.querySelectorAll('.dsm-icloud-target-lbl').forEach(el => {
    el.textContent = labelText;
  });
  const tbBtn = document.getElementById('btn-send-epubs-icloud');
  if (tbBtn) {
    tbBtn.title = `Ausgewählte Dateien oder Ordner mit 1 Klick nach iCloud Drive\\${name} kopieren`;
  }
  const prevBtn = document.getElementById('dsm-epub-icloud-btn');
  if (prevBtn) {
    const split = prevBtn.closest('.dsm-epub-icloud-split');
    const lbl = prevBtn.querySelector('.dsm-epub-icloud-lbl');
    if (lbl) lbl.textContent = labelText;
    if (inIcloud !== null) {
      prevBtn.disabled = false;
      prevBtn.classList.toggle('is-synced', Boolean(inIcloud));
      if (split) split.classList.toggle('is-synced', Boolean(inIcloud));
      prevBtn.title = inIcloud
        ? `Liegt bereit in iCloud Drive\\${name}`
        : `Mit 1 Klick nach iCloud Drive\\${name} kopieren`;
      prevBtn.innerHTML = `<i class="fa-solid ${inIcloud ? 'fa-circle-check' : 'fa-cloud-arrow-up'}"></i><span class="dsm-epub-icloud-lbl">${escapeHtml(labelText)}</span>`;
    }
  }
  const footerSplit = document.getElementById('dsm-preview-icloud-split');
  const footerBtn = document.getElementById('btn-preview-send-icloud');
  if (footerBtn && footerSplit) {
    if (inIcloud !== null) {
      footerBtn.disabled = false;
      footerSplit.classList.toggle('is-synced', Boolean(inIcloud));
      footerBtn.title = inIcloud
        ? `Liegt bereit in iCloud Drive\\${name}`
        : `Mit 1 Klick nach iCloud Drive\\${name} kopieren`;
      footerBtn.innerHTML = `<i class="fa-solid ${inIcloud ? 'fa-circle-check' : 'fa-cloud-arrow-up'}"></i><span class="dsm-epub-icloud-lbl dsm-icloud-target-lbl">${escapeHtml(labelText)}</span>`;
    } else {
      footerBtn.title = footerSplit.classList.contains('is-synced')
        ? `Liegt bereit in iCloud Drive\\${name}`
        : `Mit 1 Klick nach iCloud Drive\\${name} kopieren`;
    }
  }
}

async function dsmUpdatePreviewFooterIcloud(path, hideForEpub = false) {
  const split = document.getElementById('dsm-preview-icloud-split');
  const btn = document.getElementById('btn-preview-send-icloud');
  if (!split || !btn) return;
  const seq = ++_dsmFooterIcloudSeq;
  if (!path || hideForEpub) {
    split.classList.add('hidden');
    split.classList.remove('is-synced');
    return;
  }
  split.classList.remove('hidden');
  split.classList.remove('is-synced');
  btn.disabled = false;
  const name = _dsmIcloudTargetName || 'Ebooks';
  btn.innerHTML = `<i class="fa-solid fa-cloud-arrow-up"></i><span class="dsm-epub-icloud-lbl dsm-icloud-target-lbl">In iCloud: ${escapeHtml(name)}</span>`;
  btn.title = `Mit 1 Klick nach iCloud Drive\\${name} kopieren`;
  try {
    const resp = await fetch('/api/icloud-ebooks/status?path=' + encodeURIComponent(path));
    const data = await resp.json().catch(() => ({}));
    if (seq !== _dsmFooterIcloudSeq) return;
    if (data && data.success) {
      _dsmIcloudStatusFetched = true;
      dsmSyncIcloudTargetUi(data.folder_name || name, Boolean(data.in_icloud_ebooks));
    }
  } catch (_) {}
}

function _dsmFormatIcloudCopyToast(res, fallbackName = '') {
  const targetName = res.folder_name || _dsmIcloudTargetName || 'Ebooks';
  const cCount = Number(res.copied_count || 0);
  const aCount = Number(res.already_count || 0);
  const fFolders = Number(res.copied_folders_count || 0);
  const fFiles = Number(res.copied_files_count || 0);
  if (cCount > 0) {
    if (fFolders > 0 && cCount === fFolders) {
      const ordLbl = fFolders === 1 ? '1 Ordner' : `${fFolders} Ordner`;
      const det = fFiles > 0 ? ` (${fFiles} ${fFiles === 1 ? 'Datei' : 'Dateien'})` : '';
      return { msg: `☁️ ${ordLbl}${det} nach iCloud Drive\\${targetName} kopiert.`, type: 'success' };
    }
    if (cCount === 1 && fallbackName) {
      return { msg: `☁️ „${fallbackName}“ nach iCloud Drive\\${targetName} kopiert.`, type: 'success' };
    }
    const extra = aCount > 0 ? ` (${aCount} bereits dort)` : '';
    const unit = cCount === 1 ? 'Eintrag' : 'Einträge';
    return { msg: `☁️ ${cCount} ${unit} nach iCloud Drive\\${targetName} kopiert${extra}.`, type: 'success' };
  }
  if (aCount === 1 && fallbackName) {
    return { msg: `✅ „${fallbackName}“ liegt bereits in iCloud Drive\\${targetName}.`, type: 'info' };
  }
  return { msg: `✅ Alle ${aCount} Einträge liegen bereits in iCloud Drive\\${targetName}.`, type: 'info' };
}

async function dsmSendActivePreviewToIcloud(btnEl) {
  const path = state.activePreviewPath;
  if (!path) return;
  const split = document.getElementById('dsm-preview-icloud-split');
  const targetBtn = btnEl || document.getElementById('btn-preview-send-icloud');
  const wasSynced = Boolean(split && split.classList.contains('is-synced'));
  if (targetBtn) {
    targetBtn.disabled = true;
    targetBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span class="dsm-epub-icloud-lbl dsm-icloud-target-lbl">Sende…</span>';
  }
  const itemName = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Datei';
  try {
    const resp = await fetch('/api/icloud-ebooks/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok || !res.success) {
      throw new Error(res.error || 'Senden nach iCloud Drive fehlgeschlagen');
    }
    dsmSyncIcloudTargetUi(res.folder_name || _dsmIcloudTargetName, true);
    const t = _dsmFormatIcloudCopyToast(res, itemName);
    showToast(t.msg, t.type);
  } catch (err) {
    dsmSyncIcloudTargetUi(_dsmIcloudTargetName, wasSynced);
    showToast(`⚠️ ${err?.message || 'Senden nach iCloud Drive fehlgeschlagen'}`, 'error');
  }
}

function _dsmCollectSelectedPathsForIcloud() {
  const allSelected = Array.from(state.selectedFilePaths).filter(p => typeof p === 'string' && p.trim());
  if (!allSelected.length) return [];
  const result = [];
  const covered = new Set();
  const displayRows = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : [];
  for (const row of displayRows) {
    if (!row || !row._isVirtualFolder || !row.path) continue;
    const scoped = (typeof _dsmGetFilesInScope === 'function') ? _dsmGetFilesInScope(row.path, true) : [];
    if (scoped.length > 0 && scoped.every(f => f && state.selectedFilePaths.has(f.path))) {
      result.push(row.path);
      scoped.forEach(f => covered.add(f.path));
    }
  }
  for (const p of allSelected) {
    if (!covered.has(p)) result.push(p);
  }
  return result;
}

async function dsmEnsureIcloudTargetLoaded() {
  if (_dsmIcloudStatusFetched) return;
  _dsmIcloudStatusFetched = true;
  try {
    const r = await fetch('/api/icloud-ebooks/status');
    const d = await r.json().catch(() => ({}));
    if (d && d.folder_name) dsmSyncIcloudTargetUi(d.folder_name);
  } catch (_) {}
}

function _dsmSetEpubIcloudBtnSynced(btnEl, folderName = '') {
  if (folderName) _dsmIcloudTargetName = folderName;
  const target = btnEl || document.getElementById('dsm-epub-icloud-btn');
  if (!target) return;
  const name = _dsmIcloudTargetName || 'Ebooks';
  const split = target.closest('.dsm-epub-icloud-split');
  target.disabled = false;
  target.classList.add('is-synced');
  if (split) split.classList.add('is-synced');
  target.title = `Liegt bereit in iCloud Drive\\${name}`;
  target.innerHTML = `<i class="fa-solid fa-circle-check"></i><span class="dsm-epub-icloud-lbl">In iCloud: ${escapeHtml(name)}</span>`;
}

async function dsmSendEpubToIcloud(path, btnEl) {
  if (!path) return;
  const targetBtn = btnEl || document.getElementById('dsm-epub-icloud-btn');
  const wasSynced = Boolean(targetBtn && targetBtn.classList.contains('is-synced'));
  if (targetBtn) {
    targetBtn.disabled = true;
    targetBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span class="dsm-epub-icloud-lbl">Sende…</span>';
  }
  const fn = path.split(/[\\/]/).pop() || 'Buch.epub';
  try {
    const resp = await fetch('/api/icloud-ebooks/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok || !res.success) {
      throw new Error(res.error || 'Senden nach iCloud Drive fehlgeschlagen');
    }
    const targetName = res.folder_name || _dsmIcloudTargetName || 'Ebooks';
    dsmSyncIcloudTargetUi(targetName, true);
    _dsmSetEpubIcloudBtnSynced(targetBtn, targetName);
    if (res.copied_count > 0) {
      showToast(`☁️ „${fn}“ nach iCloud Drive\\${targetName} kopiert.`, 'success');
    } else {
      showToast(`✅ „${fn}“ liegt bereits in iCloud Drive\\${targetName}.`, 'info');
    }
  } catch (err) {
    if (targetBtn) {
      targetBtn.disabled = false;
      if (wasSynced) {
        _dsmSetEpubIcloudBtnSynced(targetBtn);
      } else {
        const split = targetBtn.closest('.dsm-epub-icloud-split');
        targetBtn.classList.remove('is-synced');
        if (split) split.classList.remove('is-synced');
        targetBtn.innerHTML = `<i class="fa-solid fa-cloud-arrow-up"></i><span class="dsm-epub-icloud-lbl">In iCloud: ${escapeHtml(_dsmIcloudTargetName || 'Ebooks')}</span>`;
      }
    }
    showToast(`⚠️ ${err?.message || 'Senden nach iCloud Drive fehlgeschlagen'}`, 'error');
  }
}

async function dsmSendSelectedEpubsToIcloud(btnEl) {
  const targetPaths = _dsmCollectSelectedPathsForIcloud();
  if (!targetPaths.length) {
    showToast('Bitte zuerst mindestens eine Datei oder einen Ordner anhaken.', 'info');
    return;
  }
  const targetBtn = btnEl || document.getElementById('btn-send-epubs-icloud');
  const iconEl = targetBtn ? targetBtn.querySelector('i') : null;
  if (targetBtn) targetBtn.disabled = true;
  if (iconEl) iconEl.className = 'fa-solid fa-spinner fa-spin shrink-0';
  try {
    const resp = await fetch('/api/icloud-ebooks/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: targetPaths }),
    });
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok || !res.success) {
      throw new Error(res.error || 'Senden nach iCloud Drive fehlgeschlagen');
    }
    const targetName = res.folder_name || _dsmIcloudTargetName || 'Ebooks';
    const activeNorm = String(state.activePreviewPath || '').replace(/[\\/]+$/, '').toLowerCase();
    const activeSent = Boolean(
      activeNorm && targetPaths.some(p => {
        const pn = String(p).replace(/[\\/]+$/, '').toLowerCase();
        return pn === activeNorm || activeNorm.startsWith(pn + '\\');
      })
    );
    dsmSyncIcloudTargetUi(targetName, activeSent ? true : null);
    const singleName = targetPaths.length === 1 ? (targetPaths[0].replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '') : '';
    const t = _dsmFormatIcloudCopyToast(res, singleName);
    showToast(t.msg, t.type);
  } catch (err) {
    showToast(`⚠️ ${err?.message || 'Senden nach iCloud Drive fehlgeschlagen'}`, 'error');
  } finally {
    if (targetBtn) targetBtn.disabled = false;
    if (iconEl) iconEl.className = 'fa-solid fa-cloud-arrow-up text-sky-400 shrink-0';
  }
}

async function dsmOpenIcloudFolderModal() {
  const modal = document.getElementById('modal-icloud-ebooks-folder');
  const listEl = document.getElementById('dsm-icloud-folder-list');
  const rootEl = document.getElementById('dsm-icloud-modal-root');
  const inputEl = document.getElementById('dsm-icloud-new-folder-input');
  if (!modal || !listEl) return;
  if (inputEl) inputEl.value = '';
  modal.classList.remove('hidden');
  listEl.innerHTML = '<div class="py-6 text-center text-xs text-slate-400"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Lade iCloud-Drive-Ordner…</div>';
  try {
    const resp = await fetch('/api/icloud-ebooks/folders');
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.success) {
      throw new Error(data.error || 'Ordner konnten nicht geladen werden');
    }
    if (rootEl) rootEl.textContent = data.icloud_root || 'iCloud Drive';
    if (!data.icloud_exists) {
      listEl.innerHTML = `<div class="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-300">iCloud Drive wurde auf diesem PC nicht gefunden (${escapeHtml(data.icloud_root || '')}).</div>`;
      return;
    }
    const userFolders = Array.isArray(data.user_folders) ? data.user_folders : [];
    const appFolders = Array.isArray(data.app_folders) ? data.app_folders : [];
    const renderRow = (f) => {
      const escP = escapeJs(f.path || '');
      const escN = escapeJs(f.name || '');
      const activeCls = f.is_active ? ' is-active' : '';
      const badgeHtml = f.is_active
        ? '<span class="dsm-icloud-active-badge"><i class="fa-solid fa-check"></i><span>Aktiv</span></span>'
        : (!f.exists ? '<span class="dsm-icloud-new-badge">wird erstellt</span>' : '');
      return `<button type="button" class="dsm-icloud-folder-row${activeCls}" data-folder-name="${escapeHtml(f.name || '')}" onclick="dsmSelectIcloudFolder('${escP}', '${escN}')">
        <span class="dsm-icloud-folder-row-left">
          <i class="fa-solid ${f.is_active ? 'fa-folder-open' : 'fa-folder'}"></i>
          <span class="truncate">${escapeHtml(f.label || f.name || '')}</span>
        </span>
        ${badgeHtml}
      </button>`;
    };
    let html = `<div class="dsm-icloud-folder-group-title">Eigene iCloud-Ordner (${userFolders.length})</div>`;
    html += `<div class="dsm-icloud-folder-grid">${userFolders.map(renderRow).join('')}</div>`;
    if (appFolders.length > 0) {
      html += `<details class="dsm-icloud-app-details">
        <summary><i class="fa-solid fa-mobile-screen-button"></i><span>App-Ordner (${appFolders.length})</span></summary>
        <div class="dsm-icloud-folder-grid mt-2">${appFolders.map(renderRow).join('')}</div>
      </details>`;
    }
    listEl.innerHTML = html;
  } catch (err) {
    listEl.innerHTML = `<div class="p-4 rounded-xl border border-rose-500/40 bg-rose-500/10 text-xs text-rose-300">${escapeHtml(err?.message || 'Fehler beim Laden der Ordner')}</div>`;
  }
}

function dsmCloseIcloudFolderModal() {
  const modal = document.getElementById('modal-icloud-ebooks-folder');
  if (modal) modal.classList.add('hidden');
}

async function dsmSelectIcloudFolder(folderPath, folderName = '') {
  try {
    const resp = await fetch('/api/icloud-ebooks/target', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder_path: folderPath || '',
        folder_name: folderName || '',
        check_path: state.activePreviewPath || '',
      }),
    });
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok || !res.success) {
      throw new Error(res.error || 'Zielordner konnte nicht gespeichert werden');
    }
    const inTarget = res.check_status ? Boolean(res.check_status.in_icloud_ebooks) : null;
    dsmSyncIcloudTargetUi(res.folder_name, inTarget);
    dsmCloseIcloudFolderModal();
    showToast(`📁 iCloud-Zielordner: „${res.folder_name}“ gespeichert.`, 'success');
  } catch (err) {
    showToast(`⚠️ ${err?.message || 'Fehler beim Speichern des Zielordners'}`, 'error');
  }
}

async function dsmCreateAndSelectIcloudFolder() {
  const inputEl = document.getElementById('dsm-icloud-new-folder-input');
  const btnEl = document.getElementById('dsm-icloud-create-folder-btn');
  const createName = (inputEl ? inputEl.value : '').trim();
  if (!createName) {
    showToast('Bitte zuerst einen Ordnernamen eingeben.', 'info');
    if (inputEl) inputEl.focus();
    return;
  }
  if (btnEl) btnEl.disabled = true;
  try {
    const resp = await fetch('/api/icloud-ebooks/target', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        create_name: createName,
        check_path: state.activePreviewPath || '',
      }),
    });
    const res = await resp.json().catch(() => ({}));
    if (!resp.ok || !res.success) {
      throw new Error(res.error || 'Ordner konnte nicht erstellt werden');
    }
    const inTarget = res.check_status ? Boolean(res.check_status.in_icloud_ebooks) : null;
    dsmSyncIcloudTargetUi(res.folder_name, inTarget);
    dsmCloseIcloudFolderModal();
    showToast(`📁 Ordner „${res.folder_name}“ erstellt & als Ziel gewählt.`, 'success');
  } catch (err) {
    showToast(`⚠️ ${err?.message || 'Ordner konnte nicht erstellt werden'}`, 'error');
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

function previewPaneOpenApp() {
  if (!state.activePreviewPath) return;
  if (isRemoteClient()) {
    openFileOnRemoteDevice(state.activePreviewPath, true);
    return;
  }
  openFile(state.activePreviewPath);
}

function previewPaneOpenExplorer() {
  if (!state.activePreviewPath) return;
  if (isRemoteClient()) {
    downloadFileOnDevice(state.activePreviewPath);
    return;
  }
  openFolder(state.activePreviewPath);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ==========================================
// DATEIEN KOPIEREN / VERSCHIEBEN + EINGEBAUTER PC-ORDNER-BROWSER
// ==========================================
const DSM_RECENT_COPY_TARGETS_KEY = 'dsm_recent_copy_targets_v1';

function _tfReadRecentTargets() {
  try {
    const arr = JSON.parse(localStorage.getItem(DSM_RECENT_COPY_TARGETS_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter(x => typeof x === 'string' && x.trim()) : [];
  } catch (_) {
    return [];
  }
}

function _tfRememberRecentTarget(dirPath) {
  const clean = String(dirPath || '').trim().replace(/[\\/]+$/, (m, off, s) => (off <= 2 ? m : ''));
  if (!clean) return;
  const cur = _tfReadRecentTargets().filter(p => p.toLowerCase() !== clean.toLowerCase());
  cur.unshift(clean);
  try {
    localStorage.setItem(DSM_RECENT_COPY_TARGETS_KEY, JSON.stringify(cur.slice(0, 4)));
  } catch (_) {}
}

function _dsmIsUnfilteredView() {
  const qVal = (document.getElementById('search-input')?.value || '').trim();
  if (qVal) return false;
  const cats = state.activeCategories;
  if (cats && cats.size > 0 && !cats.has('all')) return false;
  const minSize = (document.getElementById('filter-min-size')?.value || '').trim();
  const maxSize = (document.getElementById('filter-max-size')?.value || '').trim();
  const dateFrom = (document.getElementById('filter-date-from')?.value || '').trim();
  const dateTo = (document.getElementById('filter-date-to')?.value || '').trim();
  if (minSize || maxSize || dateFrom || dateTo) return false;
  return true;
}

function _dsmCollectSelectedPathsForTransfer() {
  const allSelected = Array.from(state.selectedFilePaths || []).filter(p => typeof p === 'string' && p.trim());
  if (!allSelected.length) return [];
  const result = [];
  const covered = new Set();
  const canCollapseVirt = _dsmIsUnfilteredView();
  if (canCollapseVirt) {
    const displayRows = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : [];
    for (const row of displayRows) {
      if (!row || !row._isVirtualFolder || !row.path) continue;
      const scoped = (typeof _dsmGetFilesInScope === 'function') ? _dsmGetFilesInScope(row.path, true) : [];
      if (scoped.length > 0 && scoped.every(f => f && state.selectedFilePaths.has(f.path))) {
        result.push(row.path);
        scoped.forEach(f => covered.add(f.path));
      }
    }
  }
  const dirPrefixes = result.map(p => String(p).replace(/[\\/]+$/, '').toLowerCase() + '\\');
  for (const p of allSelected) {
    if (covered.has(p)) continue;
    const pLow = String(p).replace(/[\\/]+$/, '').toLowerCase();
    if (dirPrefixes.some(pref => pLow.startsWith(pref))) continue;
    result.push(p);
  }
  return result;
}

function _tfAnalyzeSelection(targetPaths) {
  const fileMap = new Map();
  (state.currentFiles || []).forEach(f => { if (f && f.path) fileMap.set(f.path, f); });
  (state.allRawFiles || []).forEach(f => { if (f && f.path && !fileMap.has(f.path)) fileMap.set(f.path, f); });
  if (typeof dsmGetDisplayRows === 'function') {
    (dsmGetDisplayRows() || []).forEach(r => {
      if (r && r.path && r._isVirtualFolder && !fileMap.has(r.path)) {
        fileMap.set(r.path, { path: r.path, name: r.name, is_dir: true, size: r.size || 0 });
      }
    });
  }
  if (state.targetModalExtraMeta instanceof Map) {
    state.targetModalExtraMeta.forEach((v, k) => {
      if (k && !fileMap.has(k)) fileMap.set(k, v);
    });
  }

  let totalBytes = 0;
  let dirCount = 0;
  let fileCount = 0;
  const parentDirs = new Set();
  const names = [];
  const entries = [];

  (targetPaths || []).forEach(p => {
    const f = fileMap.get(p);
    let isDir = Boolean(f && (f.is_dir || f._isVirtualFolder));
    let sz = Number(f && f.size ? f.size : 0) || 0;
    if (!f && p) {
      const pLow = String(p).replace(/[\\/]+$/, '').toLowerCase() + '\\';
      const children = (state.allRawFiles || []).filter(x => x && x.path && String(x.path).toLowerCase().startsWith(pLow));
      if (children.length > 0) {
        isDir = true;
        sz = children.reduce((acc, c) => acc + (Number(c.size) || 0), 0);
      }
    }
    if (isDir) dirCount++; else fileCount++;
    totalBytes += sz;
    const baseName = (f && f.name) ? f.name : (String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p);
    names.push(baseName);
    entries.push({ path: p, name: baseName, isDir, size: sz });
    const norm = String(p).replace(/[\\/]+$/, '');
    const sepIdx = Math.max(norm.lastIndexOf('\\'), norm.lastIndexOf('/'));
    if (sepIdx > 0) {
      let par = norm.slice(0, sepIdx);
      if (/^[A-Za-z]:$/.test(par)) par += '\\';
      parentDirs.add(par);
    }
  });

  const singleSourceDir = parentDirs.size === 1 ? Array.from(parentDirs)[0] : '';
  const singleSourceName = singleSourceDir
    ? (singleSourceDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '')
    : '';
  const canKeepSrcSub = Boolean(singleSourceName && !/^[A-Za-z]:$/.test(singleSourceName) && dirCount === 0 && fileCount >= 1);

  return {
    totalCount: (targetPaths || []).length,
    fileCount,
    dirCount,
    totalBytes,
    parentDirs: Array.from(parentDirs),
    singleSourceDir,
    singleSourceName,
    canKeepSrcSub,
    names,
    entries,
  };
}

function _tfResolveFinalTargetDir() {
  const rawBase = (document.getElementById('target-folder-modal-path')?.value || '').trim();
  if (!rawBase) return '';
  const keepChk = document.getElementById('target-folder-keep-src-sub');
  const meta = state.targetModalMeta;
  let dest = rawBase;
  if (keepChk && keepChk.checked && meta && meta.canKeepSrcSub && meta.singleSourceName) {
    const trimmed = rawBase.replace(/[\\/]+$/, '');
    const baseLeaf = trimmed.split(/[\\/]/).pop() || '';
    if (baseLeaf.toLowerCase() !== meta.singleSourceName.toLowerCase()) {
      dest = (trimmed.endsWith(':') ? `${trimmed}\\` : `${trimmed}\\`) + meta.singleSourceName;
    }
  }
  return dest;
}

function tfUpdateLivePreview() {
  const headlineEl = document.getElementById('tf-preview-headline');
  const destEl = document.getElementById('tf-preview-dest');
  const confirmBtn = document.getElementById('btn-tf-confirm');
  const mode = state.targetModalMode || 'copy';
  const meta = state.targetModalMeta || { totalCount: 0, totalBytes: 0, fileCount: 0, dirCount: 0 };
  const rawBase = (document.getElementById('target-folder-modal-path')?.value || '').trim();
  const finalDest = _tfResolveFinalTargetDir();
  const useSevenSub = Boolean(document.getElementById('target-folder-use-sub')?.checked);

  const whatStr = meta.totalCount === 0
    ? '0 Einträge'
    : (meta.dirCount > 0 && meta.fileCount === 0
      ? `${meta.dirCount} Ordner`
      : (meta.dirCount > 0
        ? `${meta.fileCount} ${meta.fileCount === 1 ? 'Datei' : 'Dateien'} & ${meta.dirCount} Ordner`
        : `${meta.totalCount} ${meta.totalCount === 1 ? 'Datei' : 'Dateien'}`));
  const sizeStr = meta.totalBytes > 0 ? ` (${_fmtTransferBytes(meta.totalBytes)})` : '';

  if (mode === 'assign') {
    if (headlineEl) headlineEl.textContent = `Zielordner in Tabelle merken (${whatStr})`;
    if (destEl) destEl.textContent = rawBase ? `→ ${rawBase}` : 'Unten eine 7-Ordner-Kategorie oder einen Pfad wählen.';
    if (confirmBtn) confirmBtn.disabled = !rawBase || meta.totalCount === 0;
    return;
  }

  const verb = mode === 'move' ? 'Verschiebe' : 'Kopiere';
  if (headlineEl) headlineEl.textContent = `${verb} ${whatStr}${sizeStr}`;

  if (meta.totalCount === 0) {
    if (destEl) destEl.textContent = 'Bitte oben über „+ Ordner…“ oder „+ Dateien…“ zuerst eine Quelle auswählen.';
    if (confirmBtn) confirmBtn.disabled = true;
  } else if (!finalDest) {
    if (destEl) destEl.textContent = 'Bitte oben ein Schnellziel oder einen Zielordner antippen.';
    if (confirmBtn) confirmBtn.disabled = true;
  } else {
    let suffix = useSevenSub ? '\\<7-Ordner-Kategorie>' : '';
    const normFinal = finalDest.replace(/[\\/]+$/, '').toLowerCase();
    const normSrc = (meta.singleSourceDir || '').replace(/[\\/]+$/, '').toLowerCase();
    const sameNote = (normSrc && normFinal === normSrc) ? '  (Hinweis: gleicher Ordner wie Quelle)' : '';
    if (destEl) destEl.textContent = `→ ${finalDest}${suffix}${sameNote}`;
    if (confirmBtn) confirmBtn.disabled = false;
  }

  // Aktiven Schnellziel-Chip markieren
  const normBase = rawBase.replace(/[\\/]+$/, '').toLowerCase();
  document.querySelectorAll('#tf-quick-targets .dsm-tf-quick-pill').forEach(btn => {
    const bp = String(btn.dataset.tfPath || '').replace(/[\\/]+$/, '').toLowerCase();
    btn.classList.toggle('is-active', Boolean(normBase && bp && normBase === bp));
  });
}

function tfRenderQuickTargets(quickList) {
  const wrap = document.getElementById('tf-quick-targets');
  if (!wrap) return;
  const items = [];
  const seen = new Set();
  const addItem = (name, path, icon, isRecent = false) => {
    if (!path) return;
    const key = String(path).replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ name, path, icon, isRecent });
  };

  // 1. Laufwerke (C:, D:, G:, ...) ganz zuoberst!
  (quickList || []).forEach(q => {
    if (q && q.path && q.group === 'drive') {
      addItem(q.name, q.path, q.icon || 'hard-drive');
    }
  });

  // 2. USB-Stick
  if (state.usbStickDir) {
    addItem(`USB_Stick (${state.usbStickDir.slice(0, 2)})`, state.usbStickDir, 'usb');
  }
  (quickList || []).forEach(q => {
    if (q && q.path && q.group === 'usb') {
      addItem(q.name, q.path, q.icon || 'usb');
    }
  });

  // 3. Zuletzt genutzte Ziele
  _tfReadRecentTargets().forEach(p => {
    const leaf = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
    addItem(`Zuletzt: ${leaf}`, p, 'clock-rotate-left', true);
  });

  // 4. Cloud-Ordner, Favoriten & Standard-Ordner
  (quickList || []).forEach(q => {
    if (!q || !q.path || q.group === 'drive' || q.group === 'usb') return;
    if (q.group === 'cloud' || q.group === 'fav' || /onedrive|desktop|dokument|download|bilder|music|musik/i.test(q.name || '')) {
      addItem(q.name, q.path, q.icon || 'folder');
    }
  });

  const faFor = (ic) => {
    if (ic === 'clock-rotate-left') return 'fa-solid fa-clock-rotate-left text-blue-400';
    if (ic === 'star') return 'fa-solid fa-star text-amber-400';
    if (ic === 'usb') return 'fa-brands fa-usb text-emerald-400';
    if (ic === 'cloud') return 'fa-solid fa-cloud text-sky-400';
    if (ic === 'hard-drive') return 'fa-solid fa-hard-drive text-blue-400';
    return 'fa-solid fa-folder text-amber-400';
  };

  wrap.innerHTML = items.slice(0, 14).map(it => `
    <button type="button" data-tf-path="${escapeHtml(it.path)}" onclick="tfPickQuickTarget('${escapeJs(it.path)}')" class="dsm-tf-quick-pill" title="${escapeHtml(it.path)}">
      <i class="${faFor(it.icon)} text-[11px] shrink-0"></i>
      <span class="truncate max-w-[165px]">${escapeHtml(it.name)}</span>
    </button>
  `).join('');
  tfUpdateLivePreview();
}

function tfPickQuickTarget(dirPath) {
  const pathInput = document.getElementById('target-folder-modal-path');
  if (pathInput) pathInput.value = dirPath;
  tfUpdateLivePreview();
  const browser = document.getElementById('tf-folder-browser');
  if (browser && !browser.classList.contains('hidden')) {
    tfLoadSubdirs(dirPath);
  }
}

function tfToggleFolderBrowser(forceOpen = null) {
  const browser = document.getElementById('tf-folder-browser');
  if (!browser) return;
  const open = forceOpen === null ? browser.classList.contains('hidden') : Boolean(forceOpen);
  browser.classList.toggle('hidden', !open);
  if (open) {
    const curVal = (document.getElementById('target-folder-modal-path')?.value || '').trim();
    tfLoadSubdirs(curVal || '');
  }
}

async function tfLoadSubdirs(dirPath = '') {
  const listEl = document.getElementById('tf-fb-list');
  const crumbsEl = document.getElementById('tf-fb-crumbs');
  const upBtn = document.getElementById('btn-tf-fb-up');
  const newBtn = document.getElementById('btn-tf-new-folder');
  if (listEl) {
    listEl.innerHTML = '<div class="px-3 py-4 text-center text-xs text-slate-400"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Lade PC-Ordner…</div>';
  }
  try {
    const res = await fetch('/api/list-subdirs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dirPath })
    });
    const d = await res.json();
    if (Array.isArray(d.quick_targets) && d.quick_targets.length > 0) {
      state.tfQuickTargets = d.quick_targets;
      tfRenderQuickTargets(d.quick_targets);
    }
    if (!d.success) {
      if (dirPath) {
        // Ungültiger Pfad -> sauber auf Startansicht fallen
        return tfLoadSubdirs('');
      }
      if (listEl) listEl.innerHTML = `<div class="px-3 py-3 text-xs text-rose-400">${escapeHtml(d.error || 'Ordner konnte nicht geladen werden.')}</div>`;
      return;
    }

    state.tfBrowserCurrent = d.current || '';
    state.tfBrowserParent = d.parent || '';
    if (upBtn) upBtn.disabled = Boolean(d.is_root);
    if (newBtn) newBtn.classList.toggle('hidden', Boolean(d.is_root));
    if (d.is_root) tfToggleNewFolderRow(false);

    if (crumbsEl) {
      if (d.is_root) {
        crumbsEl.innerHTML = '<span class="text-[11px] font-semibold text-slate-400 px-1">Laufwerke &amp; Schnellziele</span>';
      } else {
        const crumbs = d.breadcrumbs || [];
        crumbsEl.innerHTML = crumbs.map((c, idx) => `
          ${idx > 0 ? '<span class="text-slate-500 text-[10px]">›</span>' : ''}
          <button type="button" onclick="tfSelectAndBrowse('${escapeJs(c.path)}')" class="dsm-tf-fb-crumb ${idx === crumbs.length - 1 ? 'is-last' : ''}" title="${escapeHtml(c.path)}">${escapeHtml(c.name)}</button>
        `).join('');
        crumbsEl.scrollLeft = crumbsEl.scrollWidth;
      }
    }

    if (!listEl) return;
    if (d.is_root) {
      const q = d.quick_targets || [];
      if (q.length === 0) {
        listEl.innerHTML = '<div class="px-3 py-3 text-xs text-slate-400">Keine Laufwerke gefunden.</div>';
        return;
      }
      listEl.innerHTML = q.map(it => {
        const ic = it.icon === 'hard-drive' ? 'fa-solid fa-hard-drive text-blue-400'
          : (it.icon === 'star' ? 'fa-solid fa-star text-amber-400'
            : (it.icon === 'cloud' ? 'fa-solid fa-cloud text-sky-400' : 'fa-solid fa-folder text-amber-400'));
        return `
          <button type="button" onclick="tfSelectAndBrowse('${escapeJs(it.path)}')" class="dsm-tf-fb-row">
            <i class="${ic} shrink-0"></i>
            <span class="flex-1 min-w-0 truncate">${escapeHtml(it.name)}</span>
            <span class="text-[10px] font-mono text-slate-400 hidden sm:inline truncate max-w-[180px]">${escapeHtml(it.path)}</span>
            <i class="fa-solid fa-chevron-right text-[10px] text-slate-500 shrink-0"></i>
          </button>
        `;
      }).join('');
      return;
    }

    const dirs = d.dirs || [];
    if (dirs.length === 0) {
      listEl.innerHTML = '<div class="px-3 py-3 text-xs text-slate-400">Keine weiteren Unterordner — dieser Ordner ist bereits als Ziel ausgewählt.</div>';
      return;
    }
    listEl.innerHTML = dirs.map(dir => `
      <button type="button" onclick="tfSelectAndBrowse('${escapeJs(dir.path)}')" class="dsm-tf-fb-row">
        <i class="fa-solid fa-folder text-amber-400 shrink-0"></i>
        <span class="flex-1 min-w-0 truncate">${escapeHtml(dir.name)}</span>
        <i class="fa-solid fa-chevron-right text-[10px] text-slate-500 shrink-0"></i>
      </button>
    `).join('');
  } catch (err) {
    if (listEl) listEl.innerHTML = `<div class="px-3 py-3 text-xs text-rose-400">Fehler beim Laden: ${escapeHtml(err.message)}</div>`;
  }
}

function tfSelectAndBrowse(dirPath) {
  const pathInput = document.getElementById('target-folder-modal-path');
  if (pathInput) pathInput.value = dirPath;
  tfUpdateLivePreview();
  tfLoadSubdirs(dirPath);
}

function tfFolderUp() {
  if (!state.tfBrowserCurrent) return;
  const par = state.tfBrowserParent || '';
  if (par) {
    tfSelectAndBrowse(par);
  } else {
    tfLoadSubdirs('');
  }
}

function tfToggleNewFolderRow(forceState = null) {
  const row = document.getElementById('tf-new-folder-row');
  const inp = document.getElementById('tf-new-folder-input');
  if (!row) return;
  const show = forceState === null ? row.classList.contains('hidden') : Boolean(forceState);
  row.classList.toggle('hidden', !show);
  if (show && inp) {
    inp.value = '';
    setTimeout(() => inp.focus(), 40);
  }
}

async function tfCreateNewSubdir() {
  const parent = state.tfBrowserCurrent || (document.getElementById('target-folder-modal-path')?.value || '').trim();
  const inp = document.getElementById('tf-new-folder-input');
  const name = (inp?.value || '').trim();
  if (!parent) {
    showToast('Bitte zuerst einen übergeordneten Ordner öffnen.', 'warning');
    return;
  }
  if (!name) {
    showToast('Bitte einen Ordnernamen eingeben.', 'warning');
    return;
  }
  try {
    const res = await fetch('/api/create-subdir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent, name })
    });
    const d = await res.json();
    if (!d.success || !d.path) {
      showToast(d.error || 'Ordner konnte nicht erstellt werden.', 'error');
      return;
    }
    tfToggleNewFolderRow(false);
    const keepChk = document.getElementById('target-folder-keep-src-sub');
    if (keepChk) keepChk.checked = false; // Nutzer hat gerade explizit eigenen Zielordner angelegt
    tfSelectAndBrowse(d.path);
    showToast(`📁 Neuer Ordner erstellt: ${d.name}`, 'success');
  } catch (err) {
    showToast(`Fehler beim Erstellen: ${err.message}`, 'error');
  }
}

function tfToggleSevenSection(forceOpen = null) {
  const body = document.getElementById('tf-seven-body');
  const chev = document.getElementById('tf-seven-chevron');
  if (!body) return;
  const open = forceOpen === null ? body.classList.contains('hidden') : Boolean(forceOpen);
  body.classList.toggle('hidden', !open);
  if (chev) {
    chev.classList.toggle('fa-chevron-right', !open);
    chev.classList.toggle('fa-chevron-down', open);
  }
}

function _tfRenderWhatSummary() {
  const targetPaths = state.targetModalPaths || [];
  const meta = _tfAnalyzeSelection(targetPaths);
  state.targetModalMeta = meta;

  const whatCountEl = document.getElementById('tf-what-count');
  const whatSizeEl = document.getElementById('tf-what-size');
  const whatSourceEl = document.getElementById('tf-what-source');
  const whatNamesEl = document.getElementById('tf-what-names');
  const chipsEl = document.getElementById('tf-what-chips');
  const curDirBtn = document.getElementById('btn-tf-pick-cur-dir');
  const addFolderBtn = document.getElementById('btn-tf-add-folder');
  const addFilesBtn = document.getElementById('btn-tf-add-files');

  if (addFolderBtn) addFolderBtn.classList.toggle('hidden', isRemoteClient());
  if (addFilesBtn) addFilesBtn.classList.toggle('hidden', isRemoteClient());

  const activeCurDir = (_dsmNav && _dsmNav.curDir && !/^[A-Za-z]:\\?$/.test(_dsmNav.curDir.trim())) ? _dsmNav.curDir.trim() : '';
  const curAlreadySelected = Boolean(
    activeCurDir && targetPaths.some(p => String(p).replace(/[\\/]+$/, '').toLowerCase() === activeCurDir.replace(/[\\/]+$/, '').toLowerCase())
  );
  if (curDirBtn) {
    curDirBtn.classList.toggle('hidden', !activeCurDir || curAlreadySelected);
    if (activeCurDir) {
      const leaf = activeCurDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || activeCurDir;
      curDirBtn.title = `Ganzen geöffneten Ordner „${leaf}“ als Quelle wählen`;
    }
  }

  if (whatCountEl) {
    const lbl = meta.totalCount === 0
      ? 'Keine Dateien oder Ordner ausgewählt'
      : (meta.dirCount > 0 && meta.fileCount === 0
        ? `${meta.dirCount} Ordner ausgewählt`
        : (meta.dirCount > 0
          ? `${meta.fileCount} ${meta.fileCount === 1 ? 'Datei' : 'Dateien'} & ${meta.dirCount} Ordner`
          : `${meta.totalCount} ${meta.totalCount === 1 ? 'Datei' : 'Dateien'} ausgewählt`));
    whatCountEl.textContent = lbl;
  }
  if (whatSizeEl) {
    whatSizeEl.textContent = meta.totalBytes > 0 ? _fmtTransferBytes(meta.totalBytes) : '';
  }
  if (whatSourceEl) {
    whatSourceEl.textContent = meta.singleSourceDir
      ? `Von: ${meta.singleSourceDir}`
      : (meta.parentDirs.length > 1 ? `Aus ${meta.parentDirs.length} verschiedenen Ordnern` : 'Quelle: Bitte Ordner oder Dateien auswählen');
  }
  if (chipsEl) {
    const entries = meta.entries || [];
    if (entries.length > 0 && entries.length <= 12) {
      const maxShown = 6;
      const shown = entries.slice(0, maxShown);
      const rest = entries.length - shown.length;
      chipsEl.innerHTML = shown.map((en, idx) => `
        <span class="dsm-tf-src-chip ${en.isDir ? 'is-dir' : ''}" title="${escapeHtml(en.path)}">
          <i class="${en.isDir ? 'fa-solid fa-folder text-amber-400' : 'fa-regular fa-file text-slate-400'} text-[10px] shrink-0"></i>
          <span class="dsm-tf-src-chip-lbl">${escapeHtml(en.name)}</span>
          <button type="button" onclick="tfRemoveSourcePath(${idx})" class="dsm-tf-src-chip-del" title="Aus Auswahl entfernen">
            <i class="fa-solid fa-xmark text-[9px]"></i>
          </button>
        </span>
      `).join('') + (rest > 0 ? `<span class="text-[10.5px] text-slate-400 font-semibold px-1">+${rest} weitere</span>` : '');
      chipsEl.classList.remove('hidden');
      if (whatNamesEl) { whatNamesEl.textContent = ''; whatNamesEl.classList.add('hidden'); }
    } else {
      chipsEl.innerHTML = '';
      chipsEl.classList.add('hidden');
      if (whatNamesEl) {
        const previewNames = meta.names.slice(0, 2).join(', ');
        const more = meta.names.length > 2 ? `  +${meta.names.length - 2} weitere` : '';
        whatNamesEl.textContent = previewNames + more;
        whatNamesEl.classList.toggle('hidden', !previewNames);
      }
    }
  }

  // Smarte Unterordner-Checkbox ("Ordner <Quellordner> im Ziel anlegen")
  const keepWrap = document.getElementById('tf-keep-src-folder-wrap');
  const keepChk = document.getElementById('target-folder-keep-src-sub');
  const keepLbl = document.getElementById('tf-keep-src-folder-label');
  if (keepWrap && keepChk && keepLbl) {
    keepWrap.classList.toggle('hidden', !meta.canKeepSrcSub);
    keepLbl.textContent = `Ordner „${meta.singleSourceName}“ als Unterordner im Ziel anlegen`;
    keepChk.checked = Boolean(meta.canKeepSrcSub && meta.fileCount >= 2);
  }

  tfUpdateLivePreview();
}

function tfRemoveSourcePath(index) {
  if (!Array.isArray(state.targetModalPaths)) return;
  if (index < 0 || index >= state.targetModalPaths.length) return;
  state.targetModalPaths.splice(index, 1);
  _tfRenderWhatSummary();
}

function tfSelectCurrentDirAsSource() {
  const cur = (_dsmNav && _dsmNav.curDir) ? _dsmNav.curDir.trim() : '';
  if (!cur) return;
  if (!(state.targetModalExtraMeta instanceof Map)) state.targetModalExtraMeta = new Map();
  const leaf = cur.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cur;
  state.targetModalExtraMeta.set(cur, { path: cur, name: leaf, is_dir: true, size: 0 });
  state.targetModalPaths = [cur];
  _tfRenderWhatSummary();
}

async function tfAddSourceFolderDialog() {
  const initialDir = (_dsmNav && _dsmNav.curDir) ? _dsmNav.curDir : '';
  try {
    const res = await fetch('/api/browse-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initial_dir: initialDir })
    });
    const d = await res.json();
    if (!d.success || !d.path) return;
    const p = d.path;
    if (!(state.targetModalExtraMeta instanceof Map)) state.targetModalExtraMeta = new Map();
    state.targetModalExtraMeta.set(p, { path: p, name: d.name || p.split(/[\\/]/).pop() || p, is_dir: true, size: 0 });
    const normNew = p.replace(/[\\/]+$/, '').toLowerCase();
    const curList = Array.isArray(state.targetModalPaths) ? state.targetModalPaths : [];
    if (!curList.some(x => String(x).replace(/[\\/]+$/, '').toLowerCase() === normNew)) {
      curList.push(p);
      state.targetModalPaths = curList;
    }
    _tfRenderWhatSummary();
  } catch (err) {
    showToast(`Ordnerauswahl fehlgeschlagen: ${err.message}`, 'error');
  }
}

async function tfAddSourceFilesDialog() {
  const initialDir = (_dsmNav && _dsmNav.curDir) ? _dsmNav.curDir : '';
  try {
    const res = await fetch('/api/browse-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initial_dir: initialDir })
    });
    const d = await res.json();
    if (!d.success || !Array.isArray(d.items) || !d.items.length) return;
    if (!(state.targetModalExtraMeta instanceof Map)) state.targetModalExtraMeta = new Map();
    const curList = Array.isArray(state.targetModalPaths) ? state.targetModalPaths : [];
    const existing = new Set(curList.map(x => String(x).replace(/[\\/]+$/, '').toLowerCase()));
    d.items.forEach(it => {
      if (!it || !it.path) return;
      state.targetModalExtraMeta.set(it.path, { path: it.path, name: it.name || it.path.split(/[\\/]/).pop(), is_dir: false, size: Number(it.size) || 0 });
      const key = String(it.path).replace(/[\\/]+$/, '').toLowerCase();
      if (!existing.has(key)) {
        existing.add(key);
        curList.push(it.path);
      }
    });
    state.targetModalPaths = curList;
    _tfRenderWhatSummary();
  } catch (err) {
    showToast(`Dateiauswahl fehlgeschlagen: ${err.message}`, 'error');
  }
}

function openTargetFolderModal(explicitPaths = null) {
  let targetPaths = [];
  if (Array.isArray(explicitPaths) && explicitPaths.length > 0) {
    targetPaths = [...explicitPaths];
  } else if (state.selectedFilePaths.size > 0) {
    targetPaths = _dsmCollectSelectedPathsForTransfer();
  } else if (state.currentFiles && state.currentFiles.length > 0) {
    targetPaths = state.currentFiles.map(f => f.path);
  }

  if (targetPaths.length === 0 && isRemoteClient()) {
    showToast('Bitte zuerst Dateien oder Ordner markieren.', 'warning');
    return;
  }

  if (!(state.targetModalExtraMeta instanceof Map)) state.targetModalExtraMeta = new Map();
  state.targetModalPaths = targetPaths;

  const subEl = document.getElementById('target-folder-modal-subtitle');
  if (subEl) {
    subEl.textContent = (Array.isArray(explicitPaths) && explicitPaths.length > 0) || state.selectedFilePaths.size > 0
      ? 'Ausgewählte Dateien & Ordner direkt auf dem PC kopieren oder verschieben.'
      : 'Dateien oder Ordner auswählen und direkt auf dem PC kopieren oder verschieben.';
  }

  _tfRenderWhatSummary();

  // USB_Stick Quick-Button aktualisieren
  const usbBtn = document.getElementById('btn-tf-usb-quick');
  const usbLbl = document.getElementById('lbl-tf-usb-quick');
  if (usbBtn) {
    usbBtn.classList.toggle('hidden', !state.usbStickDir);
    if (usbLbl && state.usbStickDir) {
      const drv = state.usbStickDir.slice(0, 2);
      usbLbl.textContent = `USB_Stick (${drv})`;
    }
  }

  // Standardpfad vorbelegen (zuletzt genutzt oder USB_Stick)
  const pathInput = document.getElementById('target-folder-modal-path');
  if (pathInput && !pathInput.value.trim()) {
    const recent = _tfReadRecentTargets();
    pathInput.value = recent[0] || state.usbStickDir || '';
  }

  // 7-Ordner Schnellziele rendern
  const presetsEl = document.getElementById('target-folder-presets');
  if (presetsEl) {
    const opts = state.sevenFolderOptions && state.sevenFolderOptions.length > 0
      ? state.sevenFolderOptions
      : [
          ['01_Eingang_Inbox', 'Unbekannt -> Inbox'],
          ['07_Bilder', 'Bilder & Fotos'],
          ['08_Programme_Installer', 'Programme & Installer'],
          ['09_Videos_Medien', 'Videos & Medien'],
          ['10_Ordner_Projekte', 'Ordner & Projekte']
        ];
    presetsEl.innerHTML = opts.map(([sub, lbl]) => `
      <button
        type="button"
        onclick="pickSevenPresetInModal('${escapeJs(sub)}', '${escapeJs(lbl)}')"
        class="tf-preset-btn px-2.5 py-1.5 rounded-lg border border-slate-700/80 bg-slate-950/60 hover:border-blue-500 text-left transition flex flex-col"
      >
        <span class="font-semibold text-[11px] truncate">${escapeHtml(lbl)}</span>
        <span class="text-[10px] opacity-70 font-mono truncate">${escapeHtml(sub)}</span>
      </button>
    `).join('');
  }

  let savedMode = state.targetModalMode;
  if (!savedMode) {
    try { savedMode = localStorage.getItem('dsm_target_modal_mode') || 'copy'; } catch (_) { savedMode = 'copy'; }
  }
  if (isRemoteClient() && savedMode === 'assign') {
    savedMode = 'copy';
  }
  setTargetFolderModalMode(savedMode);
  document.getElementById('modal-target-folder')?.classList.remove('hidden');

  // Eingebauten Ordner-Browser auf iPhone/iPad (oder wenn noch kein Pfad gesetzt) sofort öffnen + Schnellziele laden!
  const shouldOpenBrowser = Boolean(isRemoteClient() || !((pathInput?.value || '').trim()));
  tfToggleFolderBrowser(shouldOpenBrowser);
  if (!shouldOpenBrowser) {
    // Schnellziele im Hintergrund nachladen
    fetch('/api/list-subdirs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '' })
    }).then(r => r.json()).then(d => {
      if (Array.isArray(d.quick_targets)) {
        state.tfQuickTargets = d.quick_targets;
        tfRenderQuickTargets(d.quick_targets);
      }
    }).catch(() => {});
  }
  tfUpdateLivePreview();
}

function closeTargetFolderModal() {
  document.getElementById('modal-target-folder')?.classList.add('hidden');
}

function setTargetFolderModalMode(mode) {
  state.targetModalMode = mode;
  try { localStorage.setItem('dsm_target_modal_mode', mode); } catch (_) {}
  document.querySelectorAll('#modal-target-folder .tf-mode-btn').forEach(btn => {
    const active = btn.dataset.tfMode === mode;
    btn.classList.toggle('active', active);
    btn.classList.toggle('border-blue-500', active);
    btn.classList.toggle('bg-blue-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('border-slate-700', !active);
    btn.classList.toggle('bg-slate-950/50', !active);
    btn.classList.toggle('text-slate-300', !active);
  });

  const destSection = document.getElementById('target-folder-dest-section');
  const confirmBtn = document.getElementById('btn-tf-confirm');
  if (destSection) destSection.classList.toggle('opacity-50', mode === 'assign');
  tfToggleSevenSection(mode === 'assign');
  if (confirmBtn) {
    const span = confirmBtn.querySelector('span');
    if (span) {
      if (mode === 'move') span.textContent = 'Jetzt verschieben';
      else if (mode === 'assign') span.textContent = 'In Tabelle übernehmen';
      else span.textContent = 'Jetzt kopieren';
    }
  }
  tfUpdateLivePreview();
}

async function browseTargetFolderInModal() {
  if (isRemoteClient()) {
    tfToggleFolderBrowser(true);
    return;
  }
  const pathInput = document.getElementById('target-folder-modal-path');
  const initialDir = (pathInput?.value || '').trim() || state.usbStickDir || '';
  try {
    const res = await fetch('/api/browse-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initial_dir: initialDir })
    });
    const d = await res.json();
    if (d.success && d.path && pathInput) {
      pathInput.value = d.path;
      tfUpdateLivePreview();
    }
  } catch (err) {
    showToast(`Ordnerauswahl fehlgeschlagen: ${err.message}`, 'error');
  }
}

async function pickUsbStickInTargetModal() {
  await refreshUsbStickShortcut();
  const pathInput = document.getElementById('target-folder-modal-path');
  if (state.usbStickDir && pathInput) {
    pathInput.value = state.usbStickDir;
    tfUpdateLivePreview();
    showToast(`Zielordner gesetzt: ${state.usbStickDir}`, 'info');
  } else {
    showToast('Kein USB-Stick mit Ordner USB_Stick erkannt.', 'warning');
  }
}

function pickSevenPresetInModal(sub, lbl) {
  const pathSet = new Set(state.targetModalPaths || []);
  const applySub = (arr) => {
    (arr || []).forEach(f => {
      if (pathSet.has(f.path)) {
        f.target_sub = sub;
        if (lbl) f.category_label = lbl;
      }
    });
  };
  applySub(state.currentFiles);
  applySub(state.allRawFiles);

  if (state.targetModalMode === 'assign') {
    renderResults();
    if (state.previewVisible && state.activePreviewPath && pathSet.has(state.activePreviewPath)) {
      const f = state.currentFiles.find(x => x.path === state.activePreviewPath);
      if (f) document.getElementById('preview-pane-target').textContent = f.target_sub;
    }
    closeTargetFolderModal();
    showToast(`✅ Zielordner auf „${sub}“ gesetzt (${pathSet.size} Dateien).`, 'success');
  } else {
    const baseInput = document.getElementById('target-folder-modal-path');
    const subCheck = document.getElementById('target-folder-use-sub');
    if (subCheck) subCheck.checked = true;
    const baseVal = (baseInput?.value || '').trim();
    if (!baseVal && state.usbStickDir && baseInput) {
      baseInput.value = state.usbStickDir;
    }
    tfUpdateLivePreview();
    showToast(`Kategorie-Unterordner „${sub}“ ausgewählt – jetzt Zielordner prüfen & bestätigen.`, 'info');
  }
}

async function confirmTargetFolderModal() {
  const paths = state.targetModalPaths || [];
  if (paths.length === 0) return;

  const rawTargetDir = (document.getElementById('target-folder-modal-path')?.value || '').trim();
  const targetDir = _tfResolveFinalTargetDir();
  const mode = state.targetModalMode || 'copy';
  const useSub = Boolean(document.getElementById('target-folder-use-sub')?.checked);

  if (mode === 'assign') {
    if (!rawTargetDir) {
      showToast('Bitte zuerst einen Zielordner angeben oder eine 7-Ordner-Kategorie wählen.', 'warning');
      return;
    }
    const pathSet = new Set(paths);
    [state.currentFiles, state.allRawFiles].forEach(list => {
      (list || []).forEach(f => {
        if (pathSet.has(f.path)) f.target_sub = rawTargetDir;
      });
    });
    renderResults();
    closeTargetFolderModal();
    showToast(`✅ Zielordner „${rawTargetDir}“ für ${paths.length} Datei(en) vorgemerkt.`, 'success');
    return;
  }

  if (!targetDir) {
    showToast('Bitte einen Zielordner wählen oder oben ein Schnellziel antippen.', 'warning');
    return;
  }

  if (mode === 'move') {
    const meta = state.targetModalMeta || _tfAnalyzeSelection(paths);
    const whatLbl = meta.dirCount > 0 && meta.fileCount === 0
      ? `${meta.dirCount} Ordner`
      : (meta.dirCount > 0
        ? `${meta.fileCount} ${meta.fileCount === 1 ? 'Datei' : 'Dateien'} & ${meta.dirCount} Ordner`
        : `${paths.length} Datei${paths.length > 1 ? 'en' : ''}`);
    const ok = await showConfirmDialog({
      title: `${whatLbl} verschieben`,
      message: `Sollen ${whatLbl} wirklich nach „${targetDir}“ verschoben werden?`,
      detail: 'Die Originale werden am Quellort entfernt und im gewählten Zielordner abgelegt (Rückgängig direkt nach dem Vorgang möglich).',
      confirmText: 'Jetzt verschieben',
      cancelText: 'Abbrechen',
      type: 'warning'
    });
    if (!ok) return;
  }

  const items = paths.map(p => {
    const f = state.currentFiles.find(x => x.path === p);
    return { path: p, target_sub: f?.target_sub || '' };
  });

  try {
    const res = await fetch('/api/transfer/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items,
        target_dir: targetDir,
        mode,
        use_category_subfolder: useSub
      })
    });
    const d = await res.json();
    if (!d.success || !d.job_id) {
      showToast(d.error || 'Kopieren/Verschieben konnte nicht gestartet werden.', 'error');
      return;
    }
    _tfRememberRecentTarget(rawTargetDir);
    closeTargetFolderModal();
    openTransferProgressModal(d.job_id, mode, targetDir, items.length);
  } catch (err) {
    showToast(`Fehler beim Starten: ${err.message}`, 'error');
  }
}

// ============================================================================
// LIVE TRANSFER-FORTSCHRITT, ABBRECHEN & ZURÜCK (RÜCKGÄNGIG)
// ============================================================================
let _activeTransferJobId = null;
let _activeTransferTargetDir = '';
let _activeTransferMode = 'copy';
let _transferPollTimer = null;
let _transferNeedsRefresh = false;

function _fmtTransferBytes(b) {
  const n = Math.max(0, Number(b) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
}

function _fmtTransferDuration(sec) {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return 'Berechne…';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} Sek.`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m} Min. ${r} Sek.`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return `${h} Std. ${rm} Min.`;
}

function openTransferProgressModal(jobId, mode, targetDir, totalItems) {
  _activeTransferJobId = jobId;
  _activeTransferTargetDir = targetDir || '';
  _activeTransferMode = mode === 'move' ? 'move' : 'copy';
  _transferNeedsRefresh = false;

  const modal = document.getElementById('modal-transfer-progress');
  if (!modal) return;
  modal.classList.remove('hidden');

  document.body.style.cursor = 'progress';
  document.getElementById('tp-title').textContent = _activeTransferMode === 'move'
    ? 'Dateien & Ordner werden verschoben…'
    : 'Dateien & Ordner werden kopiert…';
  document.getElementById('tp-target').textContent = `Ziel: ${_activeTransferTargetDir}`;
  document.getElementById('tp-current-file').textContent = 'Starte Übertragung…';
  document.getElementById('tp-count').textContent = `0 / ${totalItems || 0}`;
  document.getElementById('tp-percent-text').textContent = '0 %';
  document.getElementById('tp-bar-total').style.width = '0%';
  document.getElementById('tp-bar-file').style.width = '0%';
  document.getElementById('tp-file-bytes').textContent = '0 B / 0 B';
  document.getElementById('tp-bytes').textContent = '0 B / 0 B';
  document.getElementById('tp-speed').textContent = '— MB/s';
  document.getElementById('tp-eta').textContent = 'Berechne…';
  document.getElementById('tp-elapsed').textContent = 'Laufzeit: 0 Sek.';

  const icon = document.getElementById('tp-icon');
  const iconWrap = document.getElementById('tp-icon-wrap');
  icon.className = 'fa-solid fa-spinner fa-spin text-lg';
  iconWrap.className = 'w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/40 flex items-center justify-center shrink-0 text-blue-400';

  document.getElementById('tp-summary').classList.add('hidden');
  document.getElementById('tp-btn-x').classList.add('hidden');
  document.getElementById('tp-btn-cancel').classList.remove('hidden');
  document.getElementById('tp-btn-cancel').disabled = false;
  document.getElementById('tp-btn-cancel-undo').classList.remove('hidden');
  document.getElementById('tp-btn-cancel-undo').disabled = false;
  document.getElementById('tp-btn-undo').classList.add('hidden');
  document.getElementById('tp-btn-open-dir').classList.add('hidden');
  document.getElementById('tp-btn-close').classList.add('hidden');

  if (_transferPollTimer) clearInterval(_transferPollTimer);
  _pollTransferStatus();
  _transferPollTimer = setInterval(_pollTransferStatus, 250);
}

async function _pollTransferStatus() {
  if (!_activeTransferJobId) return;
  try {
    const res = await fetch(`/api/transfer/status/${encodeURIComponent(_activeTransferJobId)}`);
    const d = await res.json();
    if (!d.success) return;

    _activeTransferTargetDir = d.target_dir || _activeTransferTargetDir;
    const isRunning = d.status === 'running' || d.status === 'rolling_back';
    const verb = d.mode === 'move' ? 'verschoben' : 'kopiert';

    document.getElementById('tp-target').textContent = `Ziel: ${_activeTransferTargetDir}`;
    document.getElementById('tp-current-file').textContent = d.current_file
      ? `${d.status === 'rolling_back' ? 'Hole zurück: ' : ''}${d.current_file}`
      : (isRunning ? 'Arbeite…' : 'Abgeschlossen');
    document.getElementById('tp-count').textContent = `${d.current_index} / ${d.total_items}`;
    document.getElementById('tp-percent-text').textContent = `${String(d.percent).replace('.', ',')} %`;
    document.getElementById('tp-bar-total').style.width = `${d.percent}%`;
    document.getElementById('tp-bar-file').style.width = `${d.file_percent}%`;
    document.getElementById('tp-file-bytes').textContent = `${_fmtTransferBytes(d.file_copied_bytes)} / ${_fmtTransferBytes(d.file_total_bytes)}`;
    document.getElementById('tp-bytes').textContent = `${_fmtTransferBytes(d.copied_bytes)} / ${_fmtTransferBytes(d.total_bytes)}`;
    document.getElementById('tp-speed').textContent = d.speed_mb_s > 0 ? `${String(d.speed_mb_s).replace('.', ',')} MB/s` : '— MB/s';
    document.getElementById('tp-eta').textContent = isRunning ? _fmtTransferDuration(d.eta_seconds) : 'Fertig';
    document.getElementById('tp-elapsed').textContent = `Laufzeit: ${_fmtTransferDuration(d.elapsed_seconds)}`;

    const icon = document.getElementById('tp-icon');
    const iconWrap = document.getElementById('tp-icon-wrap');

    if (d.status === 'rolling_back') {
      document.getElementById('tp-title').textContent = '↩ Rückgängig machen – hole Dateien zurück…';
      icon.className = 'fa-solid fa-spinner fa-spin text-lg';
      iconWrap.className = 'w-10 h-10 rounded-xl bg-sky-600/20 border border-sky-500/40 flex items-center justify-center shrink-0 text-sky-400';
      document.getElementById('tp-btn-cancel').classList.add('hidden');
      document.getElementById('tp-btn-cancel-undo').classList.add('hidden');
      document.getElementById('tp-btn-undo').classList.add('hidden');
      document.getElementById('tp-btn-open-dir').classList.add('hidden');
      document.getElementById('tp-btn-close').classList.add('hidden');
      document.getElementById('tp-btn-x').classList.add('hidden');
      return;
    }

    if (!isRunning) {
      if (_transferPollTimer) {
        clearInterval(_transferPollTimer);
        _transferPollTimer = null;
      }
      document.body.style.cursor = '';

      document.getElementById('tp-btn-cancel').classList.add('hidden');
      document.getElementById('tp-btn-cancel-undo').classList.add('hidden');
      document.getElementById('tp-btn-close').classList.remove('hidden');
      document.getElementById('tp-btn-x').classList.remove('hidden');

      const summary = document.getElementById('tp-summary');
      summary.classList.remove('hidden');

      if (d.status === 'done') {
        document.getElementById('tp-title').textContent = `✅ Fertig! ${d.processed_count} Datei(en) ${verb}`;
        icon.className = 'fa-solid fa-circle-check text-lg';
        iconWrap.className = 'w-10 h-10 rounded-xl bg-emerald-600/20 border border-emerald-500/40 flex items-center justify-center shrink-0 text-emerald-400';
        summary.className = 'rounded-xl border border-emerald-500/40 bg-emerald-950/40 text-emerald-200 px-3.5 py-3 text-xs leading-relaxed';
        const errHint = d.error_count > 0 ? `<br><span class="text-rose-300">⚠️ ${d.error_count} Fehler aufgetreten (${escapeHtml(d.errors[0]?.error || '')}).</span>` : '';
        summary.innerHTML = `<strong>${d.processed_count} von ${d.total_items} Datei(en)</strong> (${_fmtTransferBytes(d.total_bytes)}) wurden in <strong>${_fmtTransferDuration(d.elapsed_seconds)}</strong> erfolgreich nach <code class="font-mono">${escapeHtml(d.target_dir)}</code> ${verb}.${errHint}`;
        document.getElementById('tp-btn-open-dir').classList.remove('hidden');
        if (d.can_undo) document.getElementById('tp-btn-undo').classList.remove('hidden');
        showToast(`✅ Fertig: ${d.processed_count} Datei(en) nach „${d.target_dir}“ ${verb}!`, 'success');
        if (d.mode === 'move' && d.processed_count > 0) _transferNeedsRefresh = true;
      } else if (d.status === 'cancelled') {
        document.getElementById('tp-title').textContent = '⏹ Übertragung abgebrochen';
        icon.className = 'fa-solid fa-ban text-lg';
        iconWrap.className = 'w-10 h-10 rounded-xl bg-amber-600/20 border border-amber-500/40 flex items-center justify-center shrink-0 text-amber-400';
        summary.className = 'rounded-xl border border-amber-500/40 bg-amber-950/35 text-amber-200 px-3.5 py-3 text-xs leading-relaxed';
        summary.innerHTML = `Abgebrochen nach <strong>${d.processed_count} von ${d.total_items} Datei(en)</strong>. Eine angefangene Datei wurde sauber entfernt.`
          + (d.can_undo ? '<br>Mit <strong>„Zurück (Rückgängig)“</strong> kannst du die bereits übertragenen Dateien wieder zurückholen.' : '');
        if (d.processed_count > 0) document.getElementById('tp-btn-open-dir').classList.remove('hidden');
        if (d.can_undo) document.getElementById('tp-btn-undo').classList.remove('hidden');
        if (d.mode === 'move' && d.processed_count > 0) _transferNeedsRefresh = true;
      } else if (d.status === 'rolled_back') {
        document.getElementById('tp-title').textContent = '↩ Rückgängig abgeschlossen';
        icon.className = 'fa-solid fa-rotate-left text-lg';
        iconWrap.className = 'w-10 h-10 rounded-xl bg-sky-600/20 border border-sky-500/40 flex items-center justify-center shrink-0 text-sky-400';
        summary.className = 'rounded-xl border border-sky-500/40 bg-sky-950/40 text-sky-200 px-3.5 py-3 text-xs leading-relaxed';
        const uErr = (d.undo_errors && d.undo_errors.length > 0) ? `<br><span class="text-rose-300">⚠️ ${d.undo_errors.length} Hinweis(e): ${escapeHtml(d.undo_errors[0].error || '')}</span>` : '';
        summary.innerHTML = `<strong>${d.undo_done} von ${d.undo_total} Datei(en)</strong> wurden erfolgreich wieder an den ursprünglichen Ort zurückgeholt / entfernt.${uErr}`;
        document.getElementById('tp-btn-undo').classList.add('hidden');
        document.getElementById('tp-btn-open-dir').classList.add('hidden');
        showToast(`↩ ${d.undo_done} Datei(en) rückgängig gemacht.`, 'info');
        _transferNeedsRefresh = true;
      } else {
        document.getElementById('tp-title').textContent = '⚠️ Übertragung mit Fehlern beendet';
        icon.className = 'fa-solid fa-triangle-exclamation text-lg';
        iconWrap.className = 'w-10 h-10 rounded-xl bg-rose-600/20 border border-rose-500/40 flex items-center justify-center shrink-0 text-rose-400';
        summary.className = 'rounded-xl border border-rose-500/40 bg-rose-950/40 text-rose-200 px-3.5 py-3 text-xs leading-relaxed';
        summary.innerHTML = escapeHtml((d.errors && d.errors[0]?.error) || 'Unbekannter Fehler beim Kopieren/Verschieben.');
      }

      if (_transferNeedsRefresh) {
        _transferNeedsRefresh = false;
        try {
          let refreshDir = (_dsmNav && _dsmNav.curDir) ? _dsmNav.curDir : '';
          if (refreshDir && Array.isArray(state.targetModalPaths)) {
            const curLow = refreshDir.replace(/[\\/]+$/, '').toLowerCase();
            if (state.targetModalPaths.some(p => String(p).replace(/[\\/]+$/, '').toLowerCase() === curLow)) {
              const sepIdx = Math.max(refreshDir.lastIndexOf('\\'), refreshDir.lastIndexOf('/'));
              if (sepIdx > 2) refreshDir = refreshDir.slice(0, sepIdx);
            }
          }
          if (refreshDir) executeSearch({ customPath: refreshDir, keepHistory: true, quietToast: true });
          else executeSearch({ quietToast: true });
        } catch (_) {}
      }
    }
  } catch (_) {}
}

async function cancelActiveTransfer(autoUndo = false) {
  if (!_activeTransferJobId) return;
  const btnC = document.getElementById('tp-btn-cancel');
  const btnU = document.getElementById('tp-btn-cancel-undo');
  if (btnC) btnC.disabled = true;
  if (btnU) btnU.disabled = true;
  document.getElementById('tp-title').textContent = autoUndo
    ? 'Breche ab & hole Dateien zurück…'
    : 'Breche Übertragung ab…';
  try {
    await fetch(`/api/transfer/cancel/${encodeURIComponent(_activeTransferJobId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto_undo: !!autoUndo })
    });
  } catch (err) {
    showToast(`Abbruch-Fehler: ${err.message}`, 'error');
  }
}

async function undoActiveTransfer() {
  if (!_activeTransferJobId) return;
  const btn = document.getElementById('tp-btn-undo');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/api/transfer/undo/${encodeURIComponent(_activeTransferJobId)}`, { method: 'POST' });
    const d = await res.json();
    if (!d.success) {
      showToast(d.error || 'Rückgängig fehlgeschlagen', 'error');
      if (btn) btn.disabled = false;
      return;
    }
    document.body.style.cursor = 'progress';
    document.getElementById('tp-summary').classList.add('hidden');
    if (_transferPollTimer) clearInterval(_transferPollTimer);
    _pollTransferStatus();
    _transferPollTimer = setInterval(_pollTransferStatus, 250);
  } catch (err) {
    showToast(`Rückgängig-Fehler: ${err.message}`, 'error');
    if (btn) btn.disabled = false;
  }
}

async function openTransferTargetDir() {
  if (!_activeTransferTargetDir) return;
  if (isRemoteClient()) {
    const dest = _activeTransferTargetDir;
    closeTransferProgressModal();
    if (typeof openFolder === 'function') openFolder(dest);
    return;
  }
  try {
    await fetch('/api/open-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: _activeTransferTargetDir })
    });
  } catch (_) {}
}

function closeTransferProgressModal() {
  if (_transferPollTimer) {
    clearInterval(_transferPollTimer);
    _transferPollTimer = null;
  }
  document.body.style.cursor = '';
  const modal = document.getElementById('modal-transfer-progress');
  if (modal) modal.classList.add('hidden');
  _activeTransferJobId = null;
}

// ============================================================================
// DEUTSCHES RECHTSKLICK-KONTEXTMENÜ FÜR ALLE EINGABEFELDER (Einfügen/Kopieren)
// ============================================================================
(function initInputContextMenu() {
  let menuEl = null;
  let activeInput = null;
  let selStart = 0;
  let selEnd = 0;
  let pageSelectedText = '';

  function ensureMenu() {
    if (menuEl) return menuEl;
    menuEl = document.createElement('div');
    menuEl.id = 'dsm-input-context-menu';
    menuEl.className = 'dsm-ctx-menu hidden';
    document.body.appendChild(menuEl);
    return menuEl;
  }

  function hideMenu() {
    if (menuEl) menuEl.classList.add('hidden');
  }

  async function readClipboardReliable() {
    try {
      const res = await fetch('/api/clipboard/read');
      const d = await res.json();
      if (d && d.success && typeof d.text === 'string') return d.text;
    } catch (_) {}
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        return await navigator.clipboard.readText();
      }
    } catch (_) {}
    return '';
  }

  async function writeClipboardReliable(txt) {
    try {
      await fetch('/api/clipboard/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: txt || '' })
      });
      return;
    } catch (_) {}
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(txt || '');
      }
    } catch (_) {}
  }

  function isEditableInput(el) {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA' && !el.disabled && !el.readOnly) return true;
    if (el.tagName === 'INPUT' && !el.disabled && !el.readOnly) {
      const t = (el.type || 'text').toLowerCase();
      return ['text', 'search', 'number', 'url', 'email', 'password'].includes(t);
    }
    return false;
  }

  function insertIntoInput(el, text) {
    if (!el) return;
    const val = el.value || '';
    const s = Math.max(0, Math.min(selStart, val.length));
    const e = Math.max(s, Math.min(selEnd, val.length));
    el.value = val.slice(0, s) + text + val.slice(e);
    el.focus();
    try {
      const pos = s + text.length;
      el.setSelectionRange(pos, pos);
    } catch (_) {}
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  document.addEventListener('contextmenu', (ev) => {
    const target = ev.target;
    const editable = isEditableInput(target);
    const pageSel = (!editable && window.getSelection) ? window.getSelection().toString() : '';

    if (!editable && !pageSel.trim()) {
      hideMenu();
      return;
    }

    ev.preventDefault();
    ev.stopPropagation();

    const menu = ensureMenu();
    if (editable) {
      activeInput = target;
      pageSelectedText = '';
      try {
        selStart = typeof target.selectionStart === 'number' ? target.selectionStart : (target.value || '').length;
        selEnd = typeof target.selectionEnd === 'number' ? target.selectionEnd : selStart;
      } catch (_) {
        selStart = (target.value || '').length;
        selEnd = selStart;
      }
      const hasVal = (target.value || '').length > 0;
      const hasSel = selEnd > selStart;
      menu.innerHTML = `
        <button type="button" data-ctx="paste"><span>📋 Einfügen</span><kbd>Strg+V</kbd></button>
        <button type="button" data-ctx="copy" ${hasVal ? '' : 'disabled'}><span>📄 ${hasSel ? 'Kopieren' : 'Feld kopieren'}</span><kbd>Strg+C</kbd></button>
        <button type="button" data-ctx="cut" ${hasSel ? '' : 'disabled'}><span>✂️ Ausschneiden</span><kbd>Strg+X</kbd></button>
        <div class="dsm-ctx-sep"></div>
        <button type="button" data-ctx="selectall" ${hasVal ? '' : 'disabled'}><span>☑️ Alles markieren</span><kbd>Strg+A</kbd></button>
        <button type="button" data-ctx="clear" ${hasVal ? '' : 'disabled'}><span>🗑️ Feld leeren</span><kbd></kbd></button>
      `;
    } else {
      activeInput = null;
      pageSelectedText = pageSel;
      menu.innerHTML = `
        <button type="button" data-ctx="copy-page"><span>📄 Markierten Text kopieren</span><kbd>Strg+C</kbd></button>
      `;
    }

    menu.classList.remove('hidden');
    const mw = menu.offsetWidth || 210;
    const mh = menu.offsetHeight || 160;
    const left = Math.min(ev.clientX, window.innerWidth - mw - 8);
    const top = Math.min(ev.clientY, window.innerHeight - mh - 8);
    menu.style.left = `${Math.max(6, left)}px`;
    menu.style.top = `${Math.max(6, top)}px`;
  });

  document.addEventListener('click', async (ev) => {
    if (!menuEl || menuEl.classList.contains('hidden')) return;
    const btn = ev.target.closest('#dsm-input-context-menu button[data-ctx]');
    if (!btn) {
      hideMenu();
      return;
    }
    const act = btn.dataset.ctx;
    hideMenu();

    if (act === 'copy-page') {
      await writeClipboardReliable(pageSelectedText);
      showToast('Text in Zwischenablage kopiert', 'info');
      return;
    }

    if (!activeInput) return;
    const el = activeInput;
    const val = el.value || '';

    if (act === 'paste') {
      const clip = await readClipboardReliable();
      if (clip) {
        insertIntoInput(el, clip);
      } else {
        showToast('Zwischenablage ist leer', 'info');
      }
    } else if (act === 'copy') {
      const txt = selEnd > selStart ? val.slice(selStart, selEnd) : val;
      await writeClipboardReliable(txt);
      showToast('In Zwischenablage kopiert', 'info');
    } else if (act === 'cut') {
      if (selEnd > selStart) {
        await writeClipboardReliable(val.slice(selStart, selEnd));
        insertIntoInput(el, '');
      }
    } else if (act === 'selectall') {
      el.focus();
      try { el.select(); } catch (_) {}
    } else if (act === 'clear') {
      el.value = '';
      el.focus();
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });

  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') hideMenu(); });
  window.addEventListener('blur', hideMenu);
  window.addEventListener('scroll', hideMenu, true);
})();

// ============================================================================
// KOMPAKTER ZEIT- & GRÖSSENFILTER (Standardmäßig komplett eingeklappt für mehr Platz)
// ============================================================================
function toggleSizeDateFilterCard(forceOpen) {
  const body = document.getElementById('size-date-filter-body');
  const chev = document.getElementById('size-date-card-chevron');
  if (!body) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : body.classList.contains('hidden');
  body.classList.toggle('hidden', !open);
  if (chev) chev.style.transform = open ? 'rotate(180deg)' : '';
}

function toggleResultsToolbarCard(forceOpen) {
  const toolbar = document.getElementById('results-toolbar');
  const body = document.getElementById('results-bulk-actions');
  const btn = document.getElementById('btn-toggle-results-toolbar');
  const chev = document.getElementById('results-toolbar-chevron');
  if (!toolbar || !body) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : body.classList.contains('hidden');
  body.classList.toggle('hidden', !open);
  toolbar.classList.toggle('is-collapsed', !open);
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (chev) chev.style.transform = open ? 'rotate(180deg)' : '';
  try {
    localStorage.setItem('dsm_results_toolbar_collapsed', open ? '0' : '1');
  } catch (e) {}
  if (typeof updateStickyHeaderPositions === 'function') updateStickyHeaderPositions();
}

(function initResultsToolbarCollapseState() {
  const apply = () => {
    try {
      if (localStorage.getItem('dsm_results_toolbar_collapsed') === '1') {
        toggleResultsToolbarCard(false);
      }
    } catch (e) {}
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply);
  } else {
    apply();
  }
})();

function toggleQuickFiltersPanel(forceOpen) {
  const panel = document.getElementById('fluent-quick-filters');
  const chev = document.getElementById('quick-filters-chevron');
  const btn = document.getElementById('btn-toggle-quick-filters');
  if (!panel) return;
  const open = typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('hidden');
  if (open) toggleSizeDateFilterCard(true);
  panel.classList.toggle('hidden', !open);
  if (btn) btn.classList.toggle('active', open);
  if (chev) chev.style.transform = open ? 'rotate(180deg)' : '';
}

function updateQuickFiltersActiveBadge() {
  const badge = document.getElementById('quick-filters-active-badge');
  const cardBadge = document.getElementById('size-date-active-badge');
  const clearBtn = document.getElementById('btn-clear-size-filter');
  const dFrom = (document.getElementById('filter-date-from')?.value || '').trim();
  const dTo = (document.getElementById('filter-date-to')?.value || '').trim();
  const minSz = (document.getElementById('filter-min-size')?.value || '').trim();
  const hasDate = !!(dFrom || dTo);
  const hasAny = !!(hasDate || minSz);
  if (badge) badge.classList.toggle('hidden', !hasDate);
  if (cardBadge) {
    cardBadge.classList.toggle('hidden', !hasAny);
    if (hasAny) {
      const parts = [];
      if (minSz) parts.push(`> ${minSz}`);
      if (hasDate) parts.push('Datum');
      cardBadge.textContent = parts.join(' · ');
    }
  }
  if (clearBtn) clearBtn.classList.toggle('hidden', !hasAny);
}

(function initQuickFiltersCollapse() {
  // Standardmäßig immer eingeklappt beim Start — spart wertvollen Platz auf iPhone, iPad & PC!
  ['filter-date-from', 'filter-date-to', 'filter-min-size'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', updateQuickFiltersActiveBadge);
      el.addEventListener('change', updateQuickFiltersActiveBadge);
    }
  });
  updateQuickFiltersActiveBadge();
})();


// ============================================================================
// V1.8.0 MODUL: EXPLORER-ORDNER-NAVIGATION, ALBUM-/FOTO-BANNER,
// MUSIK-PLAYER (AUTO-WEITER, SHUFFLE, REPEAT, COVER, VOLLBILD) &
// FOTO-ZOOM / 5-SEK.-DIASHOW / VOLLBILD (ÜBERNOMMEN AUS WEB-VERSION)
// ============================================================================

const _dsmNav = {
  rootDir: '',
  curDir: '',
  allLevels: false,
  history: [],
  histIdx: -1
};

const _dsmMusic = {
  currentPath: '',
  currentTitle: '',
  currentAlbum: '',
  currentCoverUrl: '',
  playlist: [],
  covers: [],
  coverIdx: 0,
  coverAutoRotate: true,
  coverRotateSec: 7,
  coverTimer: 0,
  shuffle: false,
  repeat: 'off', // 'off' | 'all' | 'one'
  autoNext: true,
  keepAwake: (() => { try { const v = localStorage.getItem('dsm_music_wakelock'); return v === null ? true : v === '1'; } catch (_) { return true; } })(),
  wakeLockSentinel: null,
  volume: 1,
  autoPlayPending: false,
  currentAllowCloud: false,
  airplayAvailable: false,
  airplayActive: false,
  dlnaDevice: null,
  dlnaState: 'STOPPED',
  dlnaPos: 0,
  dlnaDur: 0,
  dlnaVol: null,
  dlnaPollTimer: 0,
  dlnaSawPlaying: false,
  dlnaVolTimer: 0,
  dlnaDevices: [],
  bound: false
};

let _dsmImgZoomCtrl = null;
let _dsmImgSlideshowRunning = false;
let _dsmImgSlideshowTimer = 0;
let _dsmImgSlideshowIntervalMs = 5000;
let _dsmSlideshowAllowCloud = false;
let _dsmSlideshowOpenedPane = false;
let _dsmImgHudTimer = 0;
let _dsmCoverBust = 0;
let _dsmPendingNavPreserve = null;

function _dsmCoverUrl(endpoint, path) {
  const cleanEp = String(endpoint || '').replace(/^\/+/, '');
  return `/${cleanEp}?path=${encodeURIComponent(path || '')}${_dsmCoverBust ? '&_cb=' + _dsmCoverBust : ''}`;
}

function dsmRefreshCurrentDir() {
  const curDir = _dsmNormPath(_dsmNav.curDir);
  _dsmCoverBust = Date.now();
  if (!state.currentFiles || state.currentFiles.length === 0) {
    executeSearch();
    return;
  }
  executeSearch({
    silentRefresh: true,
    preserveDir: curDir,
    preserveAllLevels: Boolean(_dsmNav.allLevels)
  });
}

let _dsmInlineBlurTimer = 0;

function dsmHandleBreadcrumbBgClick(ev) {
  // Klick auf freien Bereich neben den Breadcrumbs -> direkt wie im Windows Explorer Pfad editieren
  if (ev && ev.target && ev.target.closest('button')) return;
  dsmToggleInlinePathEdit(true);
}

function dsmToggleInlinePathEdit(forceOpen) {
  clearTimeout(_dsmInlineBlurTimer);
  const bc = document.getElementById('dsm-breadcrumbs');
  const inp = document.getElementById('dsm-inline-path-input');
  const applyBtn = document.getElementById('btn-nav-apply-path');
  if (!bc || !inp) return;
  const opening = forceOpen === true ? true : inp.classList.contains('hidden');
  if (opening) {
    const navDir = _dsmNormPath(_dsmNav.curDir);
    const rawTarget = document.getElementById('target-directory')?.value.trim() || '';
    inp.value = navDir || (!_isScopePlaceholderPath(rawTarget) ? _normalizeUserFsPath(rawTarget) : '');
    bc.classList.add('hidden');
    inp.classList.remove('hidden');
    if (applyBtn) applyBtn.classList.remove('hidden');
    inp.focus();
    inp.select();
  } else {
    dsmCloseInlinePathEdit();
  }
}

function dsmScheduleCloseInlinePathEdit() {
  clearTimeout(_dsmInlineBlurTimer);
  _dsmInlineBlurTimer = setTimeout(() => {
    const inp = document.getElementById('dsm-inline-path-input');
    if (inp && document.activeElement !== inp) {
      dsmCloseInlinePathEdit();
    }
  }, 180);
}

function dsmCloseInlinePathEdit() {
  clearTimeout(_dsmInlineBlurTimer);
  const bc = document.getElementById('dsm-breadcrumbs');
  const inp = document.getElementById('dsm-inline-path-input');
  const applyBtn = document.getElementById('btn-nav-apply-path');
  if (bc) bc.classList.remove('hidden');
  if (inp) inp.classList.add('hidden');
  if (applyBtn) applyBtn.classList.add('hidden');
}

function dsmCommitInlinePathEdit() {
  clearTimeout(_dsmInlineBlurTimer);
  const inp = document.getElementById('dsm-inline-path-input');
  const raw = (inp?.value || '').trim();
  dsmCloseInlinePathEdit();
  if (!raw) return;
  const clean = _normalizeUserFsPath(raw);
  if (!clean) return;
  setLocation(clean, false);
}

function dsmHandleInlinePathKey(ev) {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    dsmCloseInlinePathEdit();
    return;
  }
  if (ev.key === 'Enter') {
    ev.preventDefault();
    dsmCommitInlinePathEdit();
  }
}

function _dsmNormPath(p) {
  if (!p) return '';
  let s = String(p).replace(/\//g, '\\').trim();
  while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1);
  return s;
}

function _dsmDirOf(file) {
  if (!file) return '';
  if (file.folder) return _dsmNormPath(file.folder);
  const p = _dsmNormPath(file.path || '');
  const idx = p.lastIndexOf('\\');
  return idx > 2 ? p.slice(0, idx) : (idx === 2 ? p.slice(0, 3) : '');
}

function _dsmIsAudioFile(f) {
  if (!f || f._isVirtualFolder || f.is_dir) return false;
  const e = (f.ext || '').replace(/^\./, '').toLowerCase();
  return f.category === 'audio' || ['mp3', 'wav', 'flac', 'm4a', 'm4b', 'aac', 'ogg', 'wma', 'opus'].includes(e);
}

function _dsmIsEpubFile(f) {
  if (!f || f._isVirtualFolder || f.is_dir) return false;
  const e = (f.ext || '').replace(/^\./, '').toLowerCase();
  return e === 'epub' || /\.epub$/i.test(f.name || f.path || '');
}

function _dsmIsImageFile(f) {
  if (!f || f._isVirtualFolder || f.is_dir) return false;
  const e = (f.ext || '').replace(/^\./, '').toLowerCase();
  return f.category === 'image' || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'heic', 'heif', 'tif', 'tiff', 'jfif'].includes(e);
}

function _dsmIsVideoFile(f) {
  if (!f || f._isVirtualFolder || f.is_dir) return false;
  const e = (f.ext || '').replace(/^\./, '').toLowerCase();
  return f.category === 'video' || ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'm4v', 'flv', 'mpg', 'mpeg', 'vob', 'ts', 'm2ts', '3gp'].includes(e);
}

function _dsmCommonParentDir(files) {
  if (!files || !files.length) return '';
  const dirs = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (!f || f._isVirtualFolder) continue;
    const d = _dsmDirOf(f);
    if (d) dirs.push(d);
    if (dirs.length >= 600) break;
  }
  if (!dirs.length) return '';
  let commonParts = dirs[0].split('\\').filter(Boolean);
  for (let i = 1; i < dirs.length && commonParts.length > 0; i++) {
    const parts = dirs[i].split('\\').filter(Boolean);
    let k = 0;
    const lim = Math.min(commonParts.length, parts.length);
    while (k < lim && commonParts[k].toLowerCase() === parts[k].toLowerCase()) k++;
    commonParts = commonParts.slice(0, k);
  }
  if (!commonParts.length) return '';
  if (commonParts.length === 1 && commonParts[0].endsWith(':')) return commonParts[0] + '\\';
  return commonParts.join('\\');
}

function dsmInitFolderNavFromResults() {
  const files = state.currentFiles || [];
  const root = _dsmCommonParentDir(files);
  _dsmNav.rootDir = root;

  if (_dsmPendingNavPreserve && _dsmPendingNavPreserve.dir) {
    let target = _dsmNormPath(_dsmPendingNavPreserve.dir);
    const rootLow = _dsmNormPath(root).toLowerCase();
    // Solange Zielordner noch Treffer enthält (oder falls leer geworden, nächster übergeordneter Ordner mit Treffern)
    while (target && _dsmGetFilesInScope(target, true).length === 0) {
      if (rootLow && target.toLowerCase() === rootLow) break;
      const idx = target.lastIndexOf('\\');
      const up = idx > 2 ? target.slice(0, idx) : (idx === 2 ? target.slice(0, 3) : '');
      if (!up || up.toLowerCase() === target.toLowerCase()) { target = root; break; }
      target = up;
    }
    if (!target || _dsmGetFilesInScope(target, true).length === 0) target = root;
    const keepAllLevels = Boolean(_dsmPendingNavPreserve.allLevels);
    _dsmNav.curDir = target;
    _dsmNav.allLevels = keepAllLevels;
    if (_dsmPendingNavPreserve.keepHistory && Array.isArray(_dsmNav.history) && _dsmNav.history.length > 0) {
      return;
    }
    if (root && target.toLowerCase() !== rootLow) {
      _dsmNav.history = [{ dir: root, allLevels: false }, { dir: target, allLevels: keepAllLevels }];
      _dsmNav.histIdx = 1;
    } else {
      _dsmNav.history = [{ dir: target, allLevels: keepAllLevels }];
      _dsmNav.histIdx = 0;
    }
    return;
  }

  _dsmNav.curDir = root;
  // 1) Ordner-Filter-Ergebnisse (z. B. Ordner + Audio -> nur Ordner, die Audio enthalten): IMMER direkt flach auflisten!
  // 2) Mehrere Laufwerke ohne gemeinsamen Ordner (Ganzer PC): direkt alle Treffer flach auflisten!
  const hasTypeFolders = files.some(f => f && f.is_type_folder);
  const hasRealFiles = files.some(f => f && !f.is_dir && !f._isVirtualFolder);
  const flatStart = hasTypeFolders || (!root && hasRealFiles);
  _dsmNav.allLevels = flatStart;
  _dsmNav.history = [{ dir: root, allLevels: flatStart }];
  _dsmNav.histIdx = 0;
  if (typeof syncActiveLocationUI === 'function') {
    syncActiveLocationUI(root || undefined);
  }
}

// Öffnet einen Treffer-Ordner aus „Ordner + <Dateityp>“ direkt in der Suchmaschine und zeigt sofort die enthaltenen Dateien!
function dsmOpenTypeFolderInApp(folderPath) {
  if (!folderPath) return;
  if (state.selectedCategories instanceof Set && state.selectedCategories.has('folder') && state.selectedCategories.size > 1) {
    state.selectedCategories.delete('folder');
    const rest = Array.from(state.selectedCategories);
    state.currentCategory = rest.length ? rest.join(',') : 'all';
    _syncCategoryPillsUI();
  }
  setLocation(folderPath, false);
}

function _dsmPushNav(dir, allLevels) {
  const norm = _dsmNormPath(dir);
  const cur = _dsmNav.history[_dsmNav.histIdx];
  if (cur && cur.dir.toLowerCase() === norm.toLowerCase() && cur.allLevels === allLevels) return;
  _dsmNav.history = _dsmNav.history.slice(0, _dsmNav.histIdx + 1);
  _dsmNav.history.push({ dir: norm, allLevels: Boolean(allLevels) });
  _dsmNav.histIdx = _dsmNav.history.length - 1;
  _dsmNav.curDir = norm;
  _dsmNav.allLevels = Boolean(allLevels);
}

function _dsmSyncActiveDirToScope(dirPath) {
  const norm = _dsmNormPath(dirPath);
  const dirInput = document.getElementById('target-directory');
  if (norm) {
    setSearchScope('folder', true);
    if (dirInput) dirInput.value = norm;
  }
  syncActiveLocationUI(norm || undefined);
}

function dsmNavigateToDir(dirPath) {
  const norm = _dsmNormPath(dirPath);
  const rootNorm = _dsmNormPath(_dsmNav.rootDir);
  const rootLow = rootNorm.toLowerCase();
  const normLow = norm.toLowerCase();
  const hasLoaded = Boolean(state.currentFiles && state.currentFiles.length > 0);
  const rootPrefix = rootLow ? (rootLow.endsWith('\\') ? rootLow : (rootLow + '\\')) : '';
  const insideLoadedRoot = hasLoaded && (
    !norm ||
    !rootLow ||
    normLow === rootLow ||
    normLow.startsWith(rootPrefix)
  );

  const hasCachedInTarget = norm ? (_dsmGetFilesInScope(norm, true).length > 0) : hasLoaded;

  // Liegt der gewünschte Ordner OBERHALB des geladenen Ordners, war der vorherige Scan abgeschnitten
  // oder hat der Ordner im Cache 0 Dateien -> sofort live vom Server laden!
  if (norm && (!insideLoadedRoot || state.lastSearchTruncated || !hasCachedInTarget)) {
    setLocation(norm, false, { scrollToResults: true });
    return;
  }

  _dsmPushNav(norm, false);
  _dsmSyncActiveDirToScope(norm);
  const scrollBox = document.getElementById('results-table-scroll');
  if (scrollBox) scrollBox.scrollTop = 0;
  renderResults();
  requestAnimationFrame(() => dsmFocusResultsIntoView({ resetTableScroll: true, smooth: false }));

  // Auch innerhalb geladener Ordner sofort leise im Hintergrund live aktualisieren (kein manuelles „Aktualisieren“ nötig!)
  if (norm && !_isScopePlaceholderPath(norm)) {
    executeSearch({
      silentRefresh: true,
      quietToast: true,
      preserveDir: norm,
      preserveAllLevels: false,
      keepHistory: true,
    });
  }
}

function dsmToggleAllLevels() {
  _dsmPushNav(_dsmNav.curDir, !_dsmNav.allLevels);
  const scrollBox = document.getElementById('results-table-scroll');
  if (scrollBox) scrollBox.scrollTop = 0;
  renderResults();
  requestAnimationFrame(() => dsmFocusResultsIntoView({ resetTableScroll: true, smooth: false }));
}

function dsmNavHistory(delta) {
  const nextIdx = _dsmNav.histIdx + delta;
  if (nextIdx < 0 || nextIdx >= _dsmNav.history.length) return;
  _dsmNav.histIdx = nextIdx;
  const entry = _dsmNav.history[nextIdx];
  _dsmNav.curDir = entry.dir;
  _dsmNav.allLevels = entry.allLevels;
  _dsmSyncActiveDirToScope(entry.dir);
  const scrollBox = document.getElementById('results-table-scroll');
  if (scrollBox) scrollBox.scrollTop = 0;
  renderResults();
  requestAnimationFrame(() => dsmFocusResultsIntoView({ resetTableScroll: true, smooth: false }));
  if (entry.dir && !_isScopePlaceholderPath(entry.dir)) {
    executeSearch({
      silentRefresh: true,
      quietToast: true,
      preserveDir: entry.dir,
      preserveAllLevels: Boolean(entry.allLevels),
      keepHistory: true,
    });
  }
}

function dsmNavUp() {
  const rawTarget = document.getElementById('target-directory')?.value.trim() || '';
  const cur = _dsmNormPath(_dsmNav.curDir) || (!_isScopePlaceholderPath(rawTarget) ? _normalizeUserFsPath(rawTarget) : '');
  if (!cur || /^[A-Za-z]:\\?$/.test(cur)) return;
  const idx = cur.lastIndexOf('\\');
  const parent = idx > 2 ? cur.slice(0, idx) : (idx === 2 ? cur.slice(0, 3) : '');
  if (!parent || parent.toLowerCase() === cur.toLowerCase()) return;
  dsmNavigateToDir(parent);
}

function _dsmGetFilesInScope(dirPath, includeSubs) {
  const all = state.currentFiles || [];
  const norm = _dsmNormPath(dirPath);
  if (!norm) return all;
  const normLow = norm.toLowerCase();
  const prefix = normLow.endsWith('\\') ? normLow : (normLow + '\\');
  return all.filter(f => {
    const fd = _dsmDirOf(f).toLowerCase();
    if (includeSubs) return fd === normLow || fd.startsWith(prefix);
    return fd === normLow;
  });
}

function dsmGetDisplayRows() {
  const all = state.currentFiles || [];
  if (!all.length) return [];
  const cur = _dsmNormPath(_dsmNav.curDir);
  const curLow = cur.toLowerCase();
  const curPrefix = cur ? (curLow.endsWith('\\') ? curLow : (curLow + '\\')) : '';

  if (_dsmNav.allLevels) {
    return _dsmGetFilesInScope(cur, true);
  }

  const directFiles = [];
  const childMap = new Map();

  for (let i = 0; i < all.length; i++) {
    const f = all[i];
    const fd = _dsmDirOf(f);
    const fdLow = fd.toLowerCase();

    if (!cur) {
      // Mehrere Laufwerke (z. B. C:\ und D:\): oberste Ebene = Laufwerke
      const drive = fd.slice(0, 3);
      const drvKey = drive.toLowerCase();
      if (!childMap.has(drvKey)) {
        childMap.set(drvKey, {
          _isVirtualFolder: true,
          path: drive,
          name: drive,
          folder: 'Dieser PC',
          _count: 0,
          size: 0,
          _hasDirectAudio: false,
          _hasSubAudio: false,
          _hasDirectImage: false,
          _hasSubImage: false,
          _hasDirectVideo: false,
          _hasSubVideo: false,
          _allCloudPh: true,
          _maxMtime: 0,
          _modStr: ''
        });
      }
      const g = childMap.get(drvKey);
      g._count += 1;
      g.size += (f.size || 0);
      if (!f.is_cloud_placeholder) g._allCloudPh = false;
      if (_dsmIsAudioFile(f) || (f.is_type_folder && f.has_audio)) g._hasSubAudio = true;
      if (_dsmIsImageFile(f) || (f.is_type_folder && f.has_image)) g._hasSubImage = true;
      if (_dsmIsVideoFile(f) || (f.is_type_folder && f.has_video)) g._hasSubVideo = true;
      if ((f.modified_ts || 0) > g._maxMtime) { g._maxMtime = f.modified_ts || 0; g._modStr = f.modified_formatted || ''; }
      continue;
    }

    if (fdLow === curLow) {
      directFiles.push(f);
    } else if (fdLow.startsWith(curPrefix)) {
      const rest = fd.slice(curPrefix.length);
      const slashIdx = rest.indexOf('\\');
      const seg = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
      if (!seg) { directFiles.push(f); continue; }
      const childPath = (cur.endsWith('\\') ? cur : (cur + '\\')) + seg;
      const key = childPath.toLowerCase();
      if (!childMap.has(key)) {
        childMap.set(key, {
          _isVirtualFolder: true,
          path: childPath,
          name: seg,
          folder: cur,
          _count: 0,
          size: 0,
          _hasDirectAudio: false,
          _hasSubAudio: false,
          _hasDirectImage: false,
          _hasSubImage: false,
          _hasDirectVideo: false,
          _hasSubVideo: false,
          _allCloudPh: true,
          _maxMtime: 0,
          _modStr: ''
        });
      }
      const g = childMap.get(key);
      g._count += 1;
      g.size += (f.size || 0);
      if (!f.is_cloud_placeholder) g._allCloudPh = false;
      if (_dsmIsAudioFile(f) || (f.is_type_folder && f.has_audio)) {
        if (!f.is_dir && slashIdx < 0) g._hasDirectAudio = true;
        else g._hasSubAudio = true;
      }
      if (_dsmIsImageFile(f) || (f.is_type_folder && f.has_image)) {
        if (!f.is_dir && slashIdx < 0) g._hasDirectImage = true;
        else g._hasSubImage = true;
      }
      if (_dsmIsVideoFile(f) || (f.is_type_folder && f.has_video)) {
        if (!f.is_dir && slashIdx < 0) g._hasDirectVideo = true;
        else g._hasSubVideo = true;
      }
      if ((f.modified_ts || 0) > g._maxMtime) { g._maxMtime = f.modified_ts || 0; g._modStr = f.modified_formatted || ''; }
    }
  }

  // Bei Mehrfachauswahl (z. B. Ordner + Audio + Bilder + Video) echte is_dir-Treffer nicht doppelt anzeigen,
  // wenn derselbe Ordner bereits als gruppierter Unterordner in childMap vorhanden ist!
  const dedupedDirect = directFiles.filter(f => {
    if (f && f.is_dir && f.path) {
      const k = _dsmNormPath(f.path).toLowerCase();
      if (childMap.has(k)) {
        const g = childMap.get(k);
        if ((f.modified_ts || 0) > g._maxMtime) { g._maxMtime = f.modified_ts || 0; g._modStr = f.modified_formatted || ''; }
        return false;
      }
    }
    return true;
  });

  // Begleitdateien (.jpg, .nfo, .m3u, .sfv, .cue, .log) in reinen Musik-Alben ausblenden (im "Alle"-Modus)
  let filteredDirect = dedupedDirect;
  if (state.currentCategory === 'all' && dedupedDirect.length > 0 && childMap.size === 0) {
    const audioCnt = dedupedDirect.filter(_dsmIsAudioFile).length;
    if (audioCnt > 0) {
      const sidecarExts = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'nfo', 'm3u', 'm3u8', 'sfv', 'cue', 'log', 'ini', 'txt', 'md5']);
      const kept = dedupedDirect.filter(f => !sidecarExts.has((f.ext || '').replace(/^\./, '').toLowerCase()));
      if (kept.length === audioCnt) filteredDirect = kept;
    }
  }

  const folders = Array.from(childMap.values()).map(g => {
    g.size_formatted = typeof formatBytes === 'function' ? formatBytes(g.size) : `${g.size} B`;
    g.modified_formatted = g._modStr || '—';
    // Immer zuerst echtes Ordner-JPG versuchen (z. B. Rammstein.jpg / Prince Box-Set mit eigenem JPG!),
    // erst wenn im Ordner KEIN eigenes Cover liegt -> Astronauten-GIF für reine Musik-Sammelordner (z. B. 1_Music)!
    // Bei reinen Cloud-Platzhalter-Ordnern (iCloud Online / Google Drive) kein automatischer Download!
    if (g._hasDirectAudio || g._hasSubAudio) {
      if (!g._allCloudPh) g._tryCover = true;
      if (!g._hasDirectAudio && g._hasSubAudio) {
        g._fallbackGif = '/static/music-folder.gif';
      }
    } else if ((g._hasDirectImage || g._hasSubImage || g._hasDirectVideo || g._hasSubVideo) && !g._allCloudPh) {
      g._tryCover = true;
    }
    return g;
  });

  const dir = state.sortAsc ? 1 : -1;
  folders.sort((a, b) => {
    if (state.sortCol === 'size') return (a.size - b.size) * dir;
    if (state.sortCol === 'modified') return (a._maxMtime - b._maxMtime) * dir;
    return a.name.localeCompare(b.name, 'de', { sensitivity: 'base', numeric: true }) * dir;
  });

  return [...folders, ...filteredDirect];
}

function dsmIsFolderFullySelected(dirPath) {
  const files = _dsmGetFilesInScope(dirPath, true);
  return files.length > 0 && files.every(f => state.selectedFilePaths.has(f.path));
}

function dsmToggleSelectFolderFiles(dirPath, checked, checkboxEl = null) {
  const anchorRow = checkboxEl ? checkboxEl.closest('tr') : null;
  const prevTop = anchorRow ? anchorRow.getBoundingClientRect().top : null;
  const files = _dsmGetFilesInScope(dirPath, true);
  files.forEach(f => {
    if (checked) state.selectedFilePaths.add(f.path);
    else state.selectedFilePaths.delete(f.path);
  });
  updateSelectedCounter();
  if (state.viewMode === 'table') {
    if (anchorRow) {
      anchorRow.classList.toggle('selected', !!checked);
    } else {
      const dirLow = String(dirPath || '').toLowerCase();
      document.querySelectorAll('#results-tbody tr[data-dir-path]').forEach(tr => {
        if ((tr.dataset.dirPath || '').toLowerCase() === dirLow) {
          tr.classList.toggle('selected', !!checked);
          const cb = tr.querySelector('input[type="checkbox"]');
          if (cb) cb.checked = !!checked;
        }
      });
    }
    _dsmSyncSelectAllCheckbox();
    _dsmSyncTopFavBtnState();
    if (typeof dsmRenderMediaBanner === 'function') dsmRenderMediaBanner();
    _dsmKeepRowAnchored(anchorRow, prevTop);
  } else {
    renderResults();
  }
}

function dsmRenderExplorerNavBar() {
  const bar = document.getElementById('explorer-nav-bar');
  const bcEl = document.getElementById('dsm-breadcrumbs');
  const subRow = document.getElementById('explorer-subfolders-row');
  const btnBack = document.getElementById('btn-nav-back');
  const btnFwd = document.getElementById('btn-nav-fwd');
  const btnUp = document.getElementById('btn-nav-up');
  const btnBackMob = document.getElementById('btn-nav-back-mobile');
  const btnFwdMob = document.getElementById('btn-nav-fwd-mobile');
  const btnUpMob = document.getElementById('btn-nav-up-mobile');
  const btnAllLevels = document.getElementById('btn-nav-all-levels');
  const btnAllLevelsCnt = document.getElementById('btn-nav-all-levels-cnt');
  if (!bar || !bcEl) return;

  // Explorer-Pfadleiste bleibt IMMER sichtbar (1:1 gekoppelt mit Suchbereich & Favoriten!)
  bar.classList.remove('hidden');

  const hasFiles = Boolean(state.currentFiles && state.currentFiles.length > 0);
  const rawTarget = document.getElementById('target-directory')?.value.trim() || '';
  const fallbackDir = (!_isScopePlaceholderPath(rawTarget) ? _normalizeUserFsPath(rawTarget) : '');
  const curNorm = hasFiles ? _dsmNormPath(_dsmNav.curDir) : (_dsmNormPath(_dsmNav.curDir) || fallbackDir);
  const rootNorm = _dsmNormPath(_dsmNav.rootDir);

  const disBack = !hasFiles || _dsmNav.histIdx <= 0;
  const disFwd = !hasFiles || _dsmNav.histIdx >= _dsmNav.history.length - 1;
  // Nach oben ist immer aktiv, sobald wir tiefer als ein Laufwerks-Root (z. B. D:\) sind!
  const disUp = !curNorm || /^[A-Za-z]:\\?$/.test(curNorm);
  if (btnBack) btnBack.disabled = disBack;
  if (btnFwd) btnFwd.disabled = disFwd;
  if (btnUp) btnUp.disabled = disUp;
  if (btnBackMob) btnBackMob.disabled = disBack;
  if (btnFwdMob) btnFwdMob.disabled = disFwd;
  if (btnUpMob) btnUpMob.disabled = disUp;

  // Explorer-Breadcrumbs rendern (JEDER Eltern-Ordner im Pfad ist direkt anklickbar!)
  const crumbs = [];
  if (!curNorm) {
    let scopeText = 'Dieser PC (Alle Laufwerke)';
    let scopeIcon = 'fa-solid fa-desktop text-blue-400';
    if (state.searchScope === 'onedrive') {
      scopeText = 'OneDrive (Privat & Geschäft)';
      scopeIcon = 'fa-solid fa-cloud text-sky-400';
    } else if (state.searchScope === 'network') {
      scopeText = 'Netzwerk (Freigaben)';
      scopeIcon = 'fa-solid fa-network-wired text-emerald-400';
    }
    crumbs.push(`<button type="button" class="dsm-crumb-btn is-current" onclick="dsmToggleInlinePathEdit(true)" title="Klicken zum direkten Eintippen eines Ordnerpfads"><i class="${scopeIcon}"></i> ${escapeHtml(scopeText)}</button>`);
  } else {
    const segs = curNorm.split('\\').filter(Boolean);
    crumbs.push(`<button type="button" class="dsm-crumb-btn" onclick="setSearchScope('pc')" title="Zurück zu Ganzer PC"><i class="fa-solid fa-desktop text-blue-400"></i> Dieser PC</button>`);
    let acc = '';
    segs.forEach((seg, idx) => {
      acc = idx === 0 && seg.endsWith(':') ? (seg + '\\') : (acc ? (acc.endsWith('\\') ? acc + seg : acc + '\\' + seg) : seg);
      const isLast = idx === segs.length - 1;
      const disp = typeof toGermanDisplayPath === 'function' ? toGermanDisplayPath(seg) : seg;
      crumbs.push(`<span class="dsm-crumb-sep">›</span>`);
      crumbs.push(`<button type="button" class="dsm-crumb-btn ${isLast ? 'is-current' : ''}" onclick="dsmNavigateToDir('${escapeJs(acc)}')" title="Ordner öffnen: ${escapeHtml(acc)}">${escapeHtml(disp)}</button>`);
    });
  }
  bcEl.innerHTML = crumbs.join('');
  requestAnimationFrame(() => { bcEl.scrollLeft = bcEl.scrollWidth; });

  // Unterordner-Chips & „Alle Ebenen“-Button in der Aktionszeile (nur wenn Dateien geladen sind)
  if (!hasFiles) {
    if (btnAllLevels) {
      btnAllLevels.classList.add('hidden');
      btnAllLevels.classList.remove('active', 'dsm-hide-cnt');
    }
    if (btnAllLevelsCnt) btnAllLevelsCnt.textContent = '';
    if (subRow) {
      subRow.classList.add('hidden');
      subRow.innerHTML = '';
    }
    return;
  }
  if (subRow) {
    const parentForChips = (() => {
      // Wenn im aktuellen Ordner noch Unterordner liegen -> diese zeigen; sonst Geschwister-Ordner des Elternordners zeigen!
      const childCheck = new Set();
      const curLow = curNorm.toLowerCase();
      const curPfx = curNorm ? (curLow.endsWith('\\') ? curLow : curLow + '\\') : '';
      (state.currentFiles || []).forEach(f => {
        const fd = _dsmDirOf(f).toLowerCase();
        if (curPfx && fd.startsWith(curPfx)) {
          const rest = _dsmDirOf(f).slice(curPfx.length);
          const s = rest.split('\\')[0];
          if (s) childCheck.add(s);
        }
      });
      if (childCheck.size > 0 || !curNorm || (rootNorm && curLow === rootNorm.toLowerCase())) {
        return curNorm;
      }
      const idx = curNorm.lastIndexOf('\\');
      return idx > 2 ? curNorm.slice(0, idx) : rootNorm;
    })();

    const chipMap = new Map();
    const pLow = _dsmNormPath(parentForChips).toLowerCase();
    const pPfx = parentForChips ? (pLow.endsWith('\\') ? pLow : pLow + '\\') : '';
    (state.currentFiles || []).forEach(f => {
      const fd = _dsmDirOf(f);
      const fdLow = fd.toLowerCase();
      if (!parentForChips) {
        const drv = fd.slice(0, 3);
        const k = drv.toLowerCase();
        chipMap.set(k, { path: drv, name: drv, cnt: (chipMap.get(k)?.cnt || 0) + 1 });
      } else if (fdLow.startsWith(pPfx)) {
        const rest = fd.slice(pPfx.length);
        const seg = rest.split('\\')[0];
        if (!seg) return;
        const cp = (parentForChips.endsWith('\\') ? parentForChips : parentForChips + '\\') + seg;
        const k = cp.toLowerCase();
        chipMap.set(k, { path: cp, name: seg, cnt: (chipMap.get(k)?.cnt || 0) + 1 });
      }
    });

    const chips = Array.from(chipMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base', numeric: true }));
    const showAllLevels = chips.length > 0 || _dsmNav.allLevels;
    if (btnAllLevels) {
      if (showAllLevels) {
        const totalInScope = _dsmGetFilesInScope(curNorm, true).length;
        btnAllLevels.classList.remove('hidden');
        btnAllLevels.classList.toggle('active', Boolean(_dsmNav.allLevels));
        if (btnAllLevelsCnt) btnAllLevelsCnt.textContent = String(totalInScope);
        _dsmFitExplorerActionsRow();
        requestAnimationFrame(() => _dsmFitExplorerActionsRow());
      } else {
        btnAllLevels.classList.add('hidden');
        btnAllLevels.classList.remove('active', 'dsm-hide-cnt');
        if (btnAllLevelsCnt) btnAllLevelsCnt.textContent = '';
      }
    }

    // Oben in der Schnellauswahl-Leiste NUR angepinnte Favoriten-Alben/-Ordner anzeigen (festes 4er-Raster pro Zeile!)
    const favChips = chips.filter(c => _dsmIsQuickFolderFav(c.path));
    _dsmSyncTopFavBtnState();
    if (favChips.length > 0) {
      const expanded = Boolean(_dsmNav.chipsExpanded);
      const htmlChips = favChips.map(c => {
        const active = !_dsmNav.allLevels && c.path.toLowerCase() === curNorm.toLowerCase();
        return `<span class="dsm-subchip dsm-subchip-folder dsm-subchip-fav ${active ? 'active' : ''}" title="${escapeHtml(c.name)} (${c.cnt} Einträge)"><button type="button" class="dsm-subchip-main" onclick="dsmNavigateToDir('${escapeJs(c.path)}')"><i class="fa-solid fa-star text-amber-400 text-[10.5px] shrink-0"></i><span class="truncate">${escapeHtml(c.name)}</span></button><button type="button" class="dsm-subchip-unpin" onclick="event.stopPropagation(); dsmToggleQuickFolderFavorite('${escapeJs(c.path)}', '${escapeJs(c.name)}')" title="Aus Schnellauswahl entfernen" aria-label="Aus Schnellauswahl entfernen">×</button></span>`;
      }).join('');
      const moreBtnHtml = expanded
        ? `<button type="button" id="dsm-subchips-more-btn" class="dsm-subchip dsm-subchip-more is-expanded" onclick="dsmToggleSubchipsExpanded()" title="Auf 2 Zeilen einklappen"><span>Weniger anzeigen ▴</span></button>`
        : `<button type="button" id="dsm-subchips-more-btn" class="dsm-subchip dsm-subchip-more hidden" onclick="dsmToggleSubchipsExpanded()" title="Alle weiteren Favoriten anzeigen"></button>`;
      subRow.innerHTML = htmlChips + moreBtnHtml;
      subRow.classList.remove('hidden');
      if (!expanded) {
        _dsmFitSubchipsTwoRows();
        requestAnimationFrame(() => _dsmFitSubchipsTwoRows());
      } else {
        _dsmPlaceExpandedLessBtn();
        requestAnimationFrame(() => _dsmPlaceExpandedLessBtn());
      }
    } else {
      subRow.classList.add('hidden');
      subRow.innerHTML = '';
    }
  }
}

function _dsmFitExplorerActionsRow() {
  const grp = document.getElementById('dsm-explorer-actions-group');
  const allBtn = document.getElementById('btn-nav-all-levels');
  if (!grp || !allBtn || allBtn.classList.contains('hidden')) return;
  allBtn.classList.remove('dsm-hide-cnt');
  // Auf schmalen Bildschirmen Zahl ausblenden, falls sie die Zeile sprengen oder umbrechen würde (nie Klammern!)
  if (window.innerWidth <= 768) {
    const visibleBtns = Array.from(grp.querySelectorAll('button:not(.hidden)')).filter(b => b.offsetParent !== null);
    if (!visibleBtns.length) return;
    const overflowX = grp.scrollWidth > grp.clientWidth + 1;
    const wrapped = visibleBtns.some(b => Math.abs(b.offsetTop - visibleBtns[0].offsetTop) > 4);
    if (overflowX || wrapped) {
      allBtn.classList.add('dsm-hide-cnt');
    }
  }
}

let _dsmActiveRowSheetActions = [];

function dsmOpenRowActionSheet(rowKey) {
  const modal = document.getElementById('modal-row-actions');
  const thumbEl = document.getElementById('row-action-thumb');
  const titleEl = document.getElementById('row-action-title');
  const subEl = document.getElementById('row-action-sub');
  const bodyEl = document.getElementById('row-action-buttons');
  if (!modal || !bodyEl || !(window._dsmRowActionData instanceof Map)) return;
  const entry = window._dsmRowActionData.get(String(rowKey));
  if (!entry || !entry.file) return;

  const file = entry.file;
  const remote = isRemoteClient();
  const actions = [];

  if (entry.kind === 'vfolder') {
    const hasAudio = Boolean(entry.hasAudio);
    const hasVideo = Boolean(entry.hasVideo);
    const hasImage = Boolean(entry.hasImage);
    const hasPlayable = Boolean(entry.hasPlayableMedia || hasAudio || hasVideo || hasImage);
    const liveOffSaved = Boolean(remote && hasAudio && typeof _dsmIsAlbumSavedOffline === 'function' && _dsmIsAlbumSavedOffline(file.path));
    if (thumbEl) thumbEl.innerHTML = entry.thumbHtml || '<i class="fa-solid fa-folder text-amber-400 text-xl"></i>';
    if (titleEl) titleEl.textContent = file.name || 'Ordner';
    const subParts = [];
    if (file._count) subParts.push(`${file._count} ${file._count === 1 ? 'Datei' : 'Dateien'}`);
    if (file.size_formatted) subParts.push(file.size_formatted);
    if (subEl) subEl.textContent = subParts.join(' · ');

    if (hasPlayable) {
      actions.push({
        label: 'Abspielen',
        icon: 'fa-solid fa-play',
        variant: 'is-primary',
        iconBg: 'rgba(255,255,255,0.2)',
        iconColor: '#ffffff',
        run: () => dsmPlayFolder(file.path)
      });
    }
    actions.push({
      label: 'Ordner öffnen',
      icon: 'fa-solid fa-arrow-right-to-bracket',
      variant: hasPlayable ? '' : 'is-primary',
      iconBg: hasPlayable ? 'rgba(59,130,246,0.16)' : 'rgba(255,255,255,0.2)',
      iconColor: hasPlayable ? '#3b82f6' : '#ffffff',
      run: () => dsmNavigateToDir(file.path)
    });
    if (remote && hasAudio) {
      actions.push({
        label: liveOffSaved ? 'Offline bereit — Player öffnen' : 'Offline speichern',
        icon: liveOffSaved ? 'fa-solid fa-circle-check' : 'fa-solid fa-cloud-arrow-down',
        variant: 'is-emerald',
        iconBg: 'rgba(16,185,129,0.2)',
        iconColor: '#10b981',
        run: () => dsmHandleBannerOfflineBtn(file.path, file.name || '')
      });
    }
    actions.push({
      label: 'Kopieren / Verschieben…',
      icon: 'fa-regular fa-copy',
      variant: '',
      iconBg: 'rgba(56,189,248,0.16)',
      iconColor: '#38bdf8',
      run: () => {
        if (_dsmIsUnfilteredView()) {
          openTargetFolderModal([file.path]);
          return;
        }
        const scopePaths = (typeof _dsmGetFilesInScope === 'function')
          ? _dsmGetFilesInScope(file.path, true).map(f => f.path)
          : [];
        openTargetFolderModal(scopePaths.length ? scopePaths : [file.path]);
      }
    });
    const isQuickFavRow = _dsmIsQuickFolderFav(file.path);
    actions.push({
      label: isQuickFavRow ? 'Aus Schnellauswahl entfernen' : 'Als Favorit in Schnellauswahl',
      icon: isQuickFavRow ? 'fa-solid fa-star' : 'fa-regular fa-star',
      variant: '',
      iconBg: 'rgba(245,158,11,0.16)',
      iconColor: '#f59e0b',
      run: () => dsmToggleQuickFolderFavorite(file.path, file.name || '')
    });
    if (hasAudio && typeof dsmOpenCoverSearchModal === 'function') {
      actions.push({
        label: 'Album-Cover ändern',
        icon: 'fa-regular fa-image',
        variant: '',
        iconBg: 'rgba(168,85,247,0.16)',
        iconColor: '#a855f7',
        run: () => dsmOpenCoverSearchModal(file.path, true, file.name || '')
      });
    }
    if (!remote) {
      actions.push({
        label: 'Im Windows Explorer öffnen',
        icon: 'fa-regular fa-folder-open',
        variant: '',
        iconBg: 'rgba(245,158,11,0.16)',
        iconColor: '#f59e0b',
        run: () => openFolder(file.path)
      });
    }
  } else {
    const isDir = Boolean(file.is_dir);
    const isAudio = !isDir && _dsmIsAudioFile(file);
    if (thumbEl) {
      if (isAudio) {
        thumbEl.innerHTML = `<img class="dsm-folder-thumb" src="${_dsmCoverUrl('api/audio-cover', file.path)}" alt="" onerror="this.outerHTML='<i class=\\'fa-solid fa-music text-blue-400 text-lg\\'></i>'">`;
      } else if (!isDir && (file.category === 'image' || ['JPG', 'JPEG', 'PNG', 'WEBP', 'GIF'].includes((file.ext || '').toUpperCase()))) {
        thumbEl.innerHTML = `<img class="dsm-folder-thumb" src="/api/thumb?path=${encodeURIComponent(file.path)}" alt="" onerror="this.outerHTML='<i class=\\'fa-regular fa-image text-purple-400 text-lg\\'></i>'">`;
      } else {
        thumbEl.innerHTML = entry.fileIcon || '<i class="fa-regular fa-file text-slate-400 text-lg"></i>';
      }
    }
    if (titleEl) titleEl.textContent = file.name || 'Datei';
    const subParts = [];
    if (isDir) subParts.push('Ordner');
    else if (file.ext) subParts.push(String(file.ext).toUpperCase());
    if (file.size_formatted) subParts.push(file.size_formatted);
    if (subEl) subEl.textContent = subParts.join(' · ');

    if (isDir) {
      actions.push({
        label: 'Ordner öffnen',
        icon: 'fa-solid fa-arrow-right-to-bracket',
        variant: 'is-primary',
        iconBg: 'rgba(255,255,255,0.2)',
        iconColor: '#ffffff',
        run: () => dsmOpenTypeFolderInApp(file.path)
      });
      if (!remote && file.has_audio) {
        actions.push({
          label: 'Ordner abspielen',
          icon: 'fa-solid fa-play',
          variant: '',
          iconBg: 'rgba(16,185,129,0.16)',
          iconColor: '#10b981',
          run: () => dsmPlayFolderOrOpen(file.path)
        });
      }
    } else {
      if (isAudio) {
        actions.push({
          label: 'Abspielen',
          icon: 'fa-solid fa-play',
          variant: 'is-primary',
          iconBg: 'rgba(255,255,255,0.2)',
          iconColor: '#ffffff',
          run: () => dsmPlaySingleAudioFile(file.path)
        });
        if (typeof dsmOpenCoverSearchModal === 'function') {
          actions.push({
            label: 'Song-Cover ändern',
            icon: 'fa-regular fa-image',
            variant: '',
            iconBg: 'rgba(99,102,241,0.16)',
            iconColor: '#6366f1',
            run: () => dsmOpenCoverSearchModal(file.path, false, file.name || '')
          });
        }
      } else {
        actions.push({
          label: 'Vorschau öffnen',
          icon: 'fa-regular fa-eye',
          variant: 'is-primary',
          iconBg: 'rgba(255,255,255,0.2)',
          iconColor: '#ffffff',
          run: () => {
            state.activePreviewPath = file.path;
            togglePreviewPane(true);
            loadPreviewPaneForPath(file.path);
          }
        });
      }
      actions.push({
        label: remote ? 'Auf Gerät öffnen' : `In ${getAppLabelForExt(file.ext)} öffnen`,
        icon: 'fa-solid fa-up-right-from-square',
        variant: '',
        iconBg: 'rgba(59,130,246,0.16)',
        iconColor: '#3b82f6',
        run: () => openFile(file.path)
      });
      if (remote) {
        actions.push({
          label: 'Herunterladen',
          icon: 'fa-solid fa-download',
          variant: 'is-emerald',
          iconBg: 'rgba(16,185,129,0.2)',
          iconColor: '#10b981',
          run: () => downloadFileOnDevice(file.path)
        });
      }
    }

    actions.push({
      label: 'Kopieren / Verschieben…',
      icon: 'fa-regular fa-copy',
      variant: '',
      iconBg: 'rgba(56,189,248,0.16)',
      iconColor: '#38bdf8',
      run: () => openTargetFolderModal([file.path])
    });
    actions.push({
      label: 'Umbenennen',
      icon: 'fa-solid fa-pen',
      variant: '',
      iconBg: 'rgba(6,182,212,0.16)',
      iconColor: '#06b6d4',
      run: () => openSingleRename(file.path, file.name)
    });
    if (!remote) {
      actions.push({
        label: 'Im Windows Explorer zeigen',
        icon: 'fa-regular fa-folder-open',
        variant: '',
        iconBg: 'rgba(245,158,11,0.16)',
        iconColor: '#f59e0b',
        run: () => openFolder(file.path)
      });
      actions.push({
        label: 'Teilen / E-Mail',
        icon: 'fa-solid fa-paper-plane',
        variant: '',
        iconBg: 'rgba(139,92,246,0.16)',
        iconColor: '#8b5cf6',
        run: () => openShareModal(file.path, file.name)
      });
    }
    actions.push({
      label: 'Löschen',
      icon: 'fa-solid fa-trash-can',
      variant: 'is-danger',
      iconBg: 'rgba(239,68,68,0.16)',
      iconColor: '#ef4444',
      run: () => deleteSingleFile(file.path)
    });
  }

  _dsmActiveRowSheetActions = actions;
  bodyEl.innerHTML = actions.map((act, idx) => `
    <button type="button" class="dsm-row-sheet-btn ${act.variant || ''}" onclick="dsmExecRowAction(${idx})">
      <span class="dsm-rs-ico" style="background:${act.iconBg}; color:${act.iconColor};"><i class="${act.icon}"></i></span>
      <span class="dsm-rs-lbl">${escapeHtml(act.label)}</span>
      <i class="fa-solid fa-chevron-right dsm-rs-chev"></i>
    </button>
  `).join('');

  modal.classList.remove('hidden');
}

function dsmCloseRowActionSheet() {
  const modal = document.getElementById('modal-row-actions');
  if (modal) modal.classList.add('hidden');
  _dsmActiveRowSheetActions = [];
}

function dsmExecRowAction(idx) {
  const act = _dsmActiveRowSheetActions[idx];
  dsmCloseRowActionSheet();
  if (act && typeof act.run === 'function') {
    act.run();
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const m = document.getElementById('modal-row-actions');
    if (m && !m.classList.contains('hidden')) dsmCloseRowActionSheet();
  }
});

function dsmToggleSubchipsExpanded() {
  _dsmNav.chipsExpanded = !_dsmNav.chipsExpanded;
  dsmRenderExplorerNavBar();
  // Auf Desktop (sticky Nav-Leiste) sicherstellen, dass der Tabellenkopf nicht unter die aufgeklappte Leiste rutscht
  requestAnimationFrame(() => {
    const navEl = document.getElementById('dsm-results-sticky-nav');
    const tblEl = document.getElementById('view-table-wrapper');
    if (navEl && tblEl && !tblEl.classList.contains('hidden')) {
      const navPos = getComputedStyle(navEl).position;
      if (navPos === 'sticky' || navPos === '-webkit-sticky') {
        const navBottom = navEl.getBoundingClientRect().bottom;
        const tblTop = tblEl.getBoundingClientRect().top;
        if (tblTop < navBottom + 4) {
          const dy = (navBottom + 6) - tblTop;
          window.scrollTo({ top: Math.max(0, window.scrollY - dy), behavior: 'instant' });
        }
      }
    }
  });
}

function _dsmGetSubchipGridCols() {
  return window.innerWidth <= 520 ? 2 : 4;
}

function _dsmFitSubchipsTwoRows(hoistedActive = false) {
  const subRow = document.getElementById('explorer-subfolders-row');
  if (!subRow || subRow.classList.contains('hidden') || _dsmNav.chipsExpanded) return;
  const folderBtns = Array.from(subRow.querySelectorAll('.dsm-subchip-folder'));
  const moreBtn = document.getElementById('dsm-subchips-more-btn');
  if (!folderBtns.length || !moreBtn) return;

  const cols = _dsmGetSubchipGridCols();
  const maxVisible = cols * 2; // Immer volle 4er-Zeilen (2 Zeilen = 8 Favoriten; schmales iPhone Hochkant = 2x2 = 4)

  // Aktiven Favorit in die sichtbaren 2 Zeilen nach vorne holen, falls er dahinter liegt
  if (!hoistedActive && folderBtns.length > maxVisible) {
    const activeIdx = folderBtns.findIndex(b => b.classList.contains('active'));
    if (activeIdx >= maxVisible && subRow.firstChild) {
      subRow.insertBefore(folderBtns[activeIdx], subRow.firstChild);
      _dsmFitSubchipsTwoRows(true);
      return;
    }
  }

  let hiddenCount = 0;
  folderBtns.forEach((btn, idx) => {
    btn.style.maxWidth = '';
    if (idx < maxVisible) {
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
      hiddenCount++;
    }
  });

  if (hiddenCount > 0) {
    moreBtn.innerHTML = `<span>+${hiddenCount} weitere Favoriten ▾</span>`;
    moreBtn.classList.remove('hidden');
    subRow.appendChild(moreBtn);
  } else {
    moreBtn.classList.add('hidden');
  }
}

function _dsmPlaceExpandedLessBtn() {
  const subRow = document.getElementById('explorer-subfolders-row');
  if (!subRow || subRow.classList.contains('hidden') || !_dsmNav.chipsExpanded) return;
  const moreBtn = document.getElementById('dsm-subchips-more-btn');
  const folderBtns = Array.from(subRow.querySelectorAll('.dsm-subchip-folder'));
  if (!moreBtn || !folderBtns.length) return;

  const cols = _dsmGetSubchipGridCols();
  const maxVisible = cols * 2;
  folderBtns.forEach(b => {
    b.style.maxWidth = '';
    b.classList.remove('hidden');
  });

  // Wenn gar nicht mehr als 2 Zeilen existieren, keinen Weniger-Button einblenden
  if (folderBtns.length <= maxVisible) {
    moreBtn.classList.add('hidden');
    return;
  }
  moreBtn.classList.remove('hidden');
  subRow.appendChild(moreBtn);
}

let _dsmSubchipsResizeTimer = null;
window.addEventListener('resize', () => {
  if (_dsmSubchipsResizeTimer) clearTimeout(_dsmSubchipsResizeTimer);
  _dsmSubchipsResizeTimer = setTimeout(() => {
    if (typeof _dsmFitSubchipsTwoRows === 'function') _dsmFitSubchipsTwoRows();
    if (typeof _dsmPlaceExpandedLessBtn === 'function') _dsmPlaceExpandedLessBtn();
    if (typeof _dsmFitExplorerActionsRow === 'function') _dsmFitExplorerActionsRow();
  }, 80);
});

function dsmOpenCurrentDirInExplorer() {
  const rawTarget = document.getElementById('target-directory')?.value.trim() || '';
  const dir = _dsmNormPath(_dsmNav.curDir) || (!_isScopePlaceholderPath(rawTarget) ? _normalizeUserFsPath(rawTarget) : '');
  if (!dir) { showToast('Bitte zuerst einen konkreten Ordner wählen.', 'info'); return; }
  openFolder(dir);
}

function dsmCopyCurrentDirPath() {
  const rawTarget = document.getElementById('target-directory')?.value.trim() || '';
  const dir = _dsmNormPath(_dsmNav.curDir) || (!_isScopePlaceholderPath(rawTarget) ? _normalizeUserFsPath(rawTarget) : '');
  if (!dir) { showToast('Kein konkreter Ordnerpfad aktiv.', 'info'); return; }
  const disp = typeof toGermanDisplayPath === 'function' ? toGermanDisplayPath(dir) : dir;
  const fallbackCopy = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = dir;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) {
        showToast(`📋 Pfad in Zwischenablage kopiert: ${disp}`, 'success');
        return;
      }
    } catch (_) {}
    showToast(`Ordnerpfad: ${disp}`, 'info');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(dir)
      .then(() => showToast(`📋 Pfad in Zwischenablage kopiert: ${disp}`, 'success'))
      .catch(fallbackCopy);
  } else {
    fallbackCopy();
  }
}

// ============================================================================
// ALBUM-BANNER (▶ Abspielen / Auswahl) & FOTO-DIASHOW-BANNER (▶ Diashow)
// ============================================================================
function _dsmIsDiscSubfolderName(leaf, parentName = '') {
  const s = String(leaf || '').trim();
  if (!s) return false;
  // Reine Disc-/CD-Unterordner: "CD 1", "CD1", "CD 01", "CD-2", "Disc 1", "Disk 2", "CD 1 - Bonus"
  if (/^(?:cd|disc|disk)[\s._-]*0*\d{1,2}(?:$|[\s._\-–—(])/i.test(s)) return true;
  // Gleichnamiger CD-Unterordner im Album-Ordner: "...\Albumname\Albumname CD 1"
  const pNorm = String(parentName || '').trim().toLowerCase();
  const mEnd = s.match(/^(.+?)[\s._\-–—(\[]+(?:cd|disc|disk)[\s._-]*0*\d{1,2}[\)\]]?$/i);
  if (mEnd && pNorm && pNorm.length >= 3) {
    const stem = mEnd[1].trim().toLowerCase();
    if (stem === pNorm || pNorm.includes(stem) || stem.includes(pNorm)) return true;
  }
  return false;
}

function _dsmAlbumRootDirOf(fileOrDir) {
  const raw = (typeof fileOrDir === 'string') ? fileOrDir : _dsmDirOf(fileOrDir);
  const dir = String(raw || '').replace(/[\\/]+$/, '');
  if (!dir) return '';
  const m = dir.match(/^(.*)[\\/]([^\\/]+)$/);
  if (!m) return dir;
  const parent = m[1];
  const leaf = m[2].trim();
  if (!parent || /^[A-Za-z]:$/.test(parent)) return dir;
  const parentLeaf = parent.split(/[\\/]/).filter(Boolean).pop() || '';
  if (_dsmIsDiscSubfolderName(leaf, parentLeaf)) {
    return parent;
  }
  return dir;
}

function _dsmSortMediaTracks(list) {
  return [...(list || [])].sort((a, b) => {
    const da = _dsmDirOf(a).toLowerCase();
    const db = _dsmDirOf(b).toLowerCase();
    if (da !== db) return da.localeCompare(db, 'de', { sensitivity: 'base', numeric: true });
    return (a.name || '').localeCompare(b.name || '', 'de', { sensitivity: 'base', numeric: true });
  });
}

function _dsmGetScopeAudioFiles(dirPath) {
  const dir = dirPath !== undefined ? dirPath : _dsmNav.curDir;
  return _dsmSortMediaTracks(_dsmGetFilesInScope(dir, true).filter(_dsmIsAudioFile));
}

function _dsmGetScopeImageFiles(dirPath) {
  const dir = dirPath !== undefined ? dirPath : _dsmNav.curDir;
  return _dsmSortMediaTracks(_dsmGetFilesInScope(dir, true).filter(_dsmIsImageFile));
}

function _dsmGetScopeVideoFiles(dirPath) {
  const dir = dirPath !== undefined ? dirPath : _dsmNav.curDir;
  return _dsmSortMediaTracks(_dsmGetFilesInScope(dir, true).filter(_dsmIsVideoFile));
}

const _DSM_CAT_META = {
  all:        { label: 'Alle',       icon: 'fa-solid fa-layer-group',     bg: 'linear-gradient(135deg, #4f46e5, #2563eb)' },
  folder:     { label: 'Ordner',     icon: 'fa-solid fa-folder-open',     bg: 'linear-gradient(135deg, #f59e0b, #d97706)' },
  pdf:        { label: 'PDF',        icon: 'fa-solid fa-file-pdf',        bg: 'linear-gradient(135deg, #ef4444, #dc2626)' },
  word:       { label: 'Word',       icon: 'fa-solid fa-file-word',       bg: 'linear-gradient(135deg, #3b82f6, #1d4ed8)' },
  excel:      { label: 'Excel',      icon: 'fa-solid fa-file-excel',      bg: 'linear-gradient(135deg, #10b981, #047857)' },
  powerpoint: { label: 'PowerPoint', icon: 'fa-solid fa-file-powerpoint', bg: 'linear-gradient(135deg, #f97316, #c2410c)' },
  access:     { label: 'Access',     icon: 'fa-solid fa-database',        bg: 'linear-gradient(135deg, #f43f5e, #be123c)' },
  office:     { label: 'Office',     icon: 'fa-solid fa-briefcase',       bg: 'linear-gradient(135deg, #f59e0b, #b45309)' },
  image:      { label: 'Bilder',     icon: 'fa-solid fa-file-image',      bg: 'linear-gradient(135deg, #a855f7, #7e22ce)' },
  video:      { label: 'Video',      icon: 'fa-solid fa-film',            bg: 'linear-gradient(135deg, #ec4899, #be185d)' },
  audio:      { label: 'Audio',      icon: 'fa-solid fa-music',           bg: 'linear-gradient(135deg, #14b8a6, #0f766e)' },
  email:      { label: 'E-Mail',     icon: 'fa-solid fa-envelope',        bg: 'linear-gradient(135deg, #0ea5e9, #0369a1)' },
  archive:    { label: 'Archive',    icon: 'fa-solid fa-file-zipper',     bg: 'linear-gradient(135deg, #eab308, #a16207)' },
  setup:      { label: 'Program',    icon: 'fa-solid fa-box',             bg: 'linear-gradient(135deg, #10b981, #065f46)' },
  code:       { label: 'Text',       icon: 'fa-solid fa-file-code',       bg: 'linear-gradient(135deg, #06b6d4, #0e7490)' },
  other:      { label: 'Sonstige',   icon: 'fa-solid fa-file',            bg: 'linear-gradient(135deg, #64748b, #475569)' },
};

function _dsmBuildFilterEmblemHtml(primaryCat, clickAttr = '') {
  const meta = _DSM_CAT_META[primaryCat] || _DSM_CAT_META.all;
  const cursorCls = clickAttr ? ' cursor-pointer' : '';
  return `<div ${clickAttr} class="dsm-banner-emblem${cursorCls}" style="background:${meta.bg};"><i class="${meta.icon}"></i></div>`;
}

function _dsmFormatSelectedCounts(catCounts, folderCount, selectedCats) {
  const order = ['folder', 'pdf', 'word', 'excel', 'powerpoint', 'access', 'office', 'image', 'video', 'audio', 'email', 'archive', 'setup', 'code', 'other'];
  const parts = [];
  if (folderCount > 0) parts.push(`${folderCount} Ordner`);
  const useFilter = selectedCats && !selectedCats.has('all');
  const officeSub = new Set(['pdf', 'word', 'excel', 'powerpoint', 'access']);
  order.forEach(k => {
    if (k === 'folder') return;
    const n = Number(catCounts[k] || 0);
    if (n <= 0) return;
    if (useFilter && !selectedCats.has(k) && !(selectedCats.has('office') && officeSub.has(k))) return;
    const lbl = (_DSM_CAT_META[k] && _DSM_CAT_META[k].label) || k.toUpperCase();
    parts.push(`${n} ${lbl}`);
  });
  // Falls nach Filterung leer, alle gefundenen Typen (Top 5) zeigen
  if (parts.length === 0) {
    Object.entries(catCounts)
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .forEach(([k, n]) => {
        const lbl = (_DSM_CAT_META[k] && _DSM_CAT_META[k].label) || k.toUpperCase();
        parts.push(`${n} ${lbl}`);
      });
  }
  return parts.join(' · ');
}

function _dsmCleanAlbumTitle(name) {
  const s = String(name || '');
  return s.replace(/\s*[\(\[]\d{1,2}\.\d{1,2}\.\d{2,4}[\)\]]\s*$/g, '').trim() || s;
}

function dsmRenderMediaBanner(displayList) {
  const banner = document.getElementById('results-media-banner');
  if (!banner) return;
  const rows = Array.isArray(displayList)
    ? displayList
    : (typeof dsmGetDisplayRows === 'function' ? dsmGetDisplayRows() : (state.currentFiles || []));
  if (!rows.length) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }

  const selCats = state.selectedCategories instanceof Set ? state.selectedCategories : new Set(['all']);
  const selFileCats = Array.from(selCats).filter(c => c !== 'all' && c !== 'folder');
  const primaryFilterCat = selFileCats.length === 1 ? selFileCats[0] : (selCats.has('folder') && selFileCats.length === 0 ? 'folder' : (selFileCats.length > 1 ? selFileCats[0] : 'all'));
  const curDirNorm = _dsmNormPath(_dsmNav.curDir);
  const curName = curDirNorm.split('\\').filter(Boolean).pop() || 'Ergebnisse';

  // 0) Kombinationsmodus (z. B. Ordner + Bilder + Audio -> "65 Ordner · 125 Bilder · 986 Audio · 16.0 GB")
  const typeFolders = rows.filter(r => r && r.is_type_folder);
  if (typeFolders.length > 0 && typeFolders.length === rows.length) {
    const totalBytes = typeFolders.reduce((s, f) => s + Number(f.size || 0), 0);
    const catTotals = {};
    typeFolders.forEach(f => {
      if (f.match_counts && typeof f.match_counts === 'object') {
        Object.entries(f.match_counts).forEach(([k, n]) => {
          catTotals[k] = (catTotals[k] || 0) + Number(n || 0);
        });
      }
    });
    const breakdown = _dsmFormatSelectedCounts(catTotals, typeFolders.length, selCats);
    const onlyAudioType = selFileCats.length === 1 && selFileCats[0] === 'audio';
    const hasLocalFolder = typeFolders.some(f => !f.is_cloud_placeholder);
    let thumbHtml = _dsmBuildFilterEmblemHtml(selFileCats.length === 1 ? selFileCats[0] : 'folder');
    if (onlyAudioType) {
      thumbHtml = (curDirNorm && hasLocalFolder)
        ? `<img class="dsm-banner-img" src="${_dsmCoverUrl('api/folder-cover', curDirNorm)}" alt="Audio" onerror="this.onerror=null; this.src='/static/music-folder.gif'; this.classList.add('is-gif');">`
        : `<img class="dsm-banner-img is-gif" src="/static/music-folder.gif" alt="Audio">`;
    }
    banner.classList.remove('hidden');
    banner.innerHTML = `
      <div class="dsm-banner-head">
        ${thumbHtml}
        <div class="flex-1 min-w-0">
          <div class="dsm-banner-title">${escapeHtml(curName)}</div>
          <div class="dsm-banner-sub">${escapeHtml(breakdown)} · ${formatBytes(totalBytes)}</div>
        </div>
      </div>`;
    return;
  }

  const allScopeEntries = _dsmGetFilesInScope(_dsmNav.curDir, true);
  const allScopeFiles = allScopeEntries.filter(f => f && !f.is_dir);
  const scopeFoldersCount = rows.filter(r => r && (r._isVirtualFolder || r.is_dir)).length;
  const scopeAudio = _dsmGetScopeAudioFiles(_dsmNav.curDir);
  const scopeImages = _dsmGetScopeImageFiles(_dsmNav.curDir);

  // Exakte Zählung nach Dateityp im aktuellen Bereich
  const catCounts = {};
  allScopeFiles.forEach(f => {
    const c = (f.category || 'other').toLowerCase();
    catCounts[c] = (catCounts[c] || 0) + 1;
  });

  // 1) Musik-Album ODER Musik-Sammelordner (Audio explizit gewählt ODER Audio dominiert >= 50%)
  const audioSelectedOnly = selCats.has('audio') && selFileCats.length === 1;
  const audioDominates = scopeAudio.length > 0 && (
    audioSelectedOnly ||
    scopeAudio.length === allScopeFiles.length ||
    (scopeAudio.length >= 2 && scopeAudio.length >= allScopeFiles.length * 0.5)
  );
  if (audioDominates) {
    const uniqueDirs = new Set(scopeAudio.map(f => _dsmAlbumRootDirOf(f).toLowerCase()));
    const albumCount = uniqueDirs.size;
    const curDirLow = curDirNorm.toLowerCase();
    const subfolderRows = rows.filter(r => r && r._isVirtualFolder);
    const hasNonDiscSubfolders = subfolderRows.some(r => !_dsmIsDiscSubfolderName(r.name || '', curName));
    const isParentMusicDir = (albumCount > 1) || hasNonDiscSubfolders || (Boolean(curDirLow) && !uniqueDirs.has(curDirLow));
    const isCollection = albumCount > 1;
    const selAudio = scopeAudio.filter(f => state.selectedFilePaths.has(f.path));
    const useSel = selAudio.length > 0 && selAudio.length < scopeAudio.length;
    const selAlbumCount = useSel ? new Set(selAudio.map(f => _dsmAlbumRootDirOf(f).toLowerCase())).size : albumCount;

    const targetTracks = useSel ? selAudio : scopeAudio;
    const totalBytes = targetTracks.reduce((s, f) => s + (f.size || 0), 0);
    // Immer zuerst die Ordner-JPG (/api/folder-cover) laden; nur falls keine JPG im Ordner liegt, greift der Fallback auf Track 1!
    const bannerDir = _dsmNav.curDir || _dsmDirOf(scopeAudio[0]);
    const coverSrc = _dsmCoverUrl('api/folder-cover', bannerDir);
    const fallbackBannerGif = isParentMusicDir ? '/static/music-folder.gif' : '/static/default-cover.gif';

    let subText = '';
    let primaryBtnLabel = 'Abspielen';

    if (useSel) {
      if (isCollection) {
        const albumWord = selAlbumCount === 1 ? 'Album' : 'Alben';
        subText = `${selAlbumCount} von ${albumCount} Alben gewählt · ${selAudio.length} Audio · ${formatBytes(totalBytes)}`;
        primaryBtnLabel = `${selAlbumCount} ${albumWord} abspielen`;
      } else {
        subText = `${selAudio.length} von ${scopeAudio.length} Audio gewählt · ${formatBytes(totalBytes)}`;
        primaryBtnLabel = `Auswahl abspielen (${selAudio.length})`;
      }
    } else {
      if (isCollection) {
        subText = `${albumCount} Alben · ${scopeAudio.length} Audio · ${formatBytes(totalBytes)}`;
        primaryBtnLabel = `${albumCount} Alben abspielen`;
      } else {
        subText = `${scopeAudio.length} Audio · ${formatBytes(totalBytes)}`;
        primaryBtnLabel = 'Abspielen';
      }
    }

    const albumCoverBtnHtml = (!isParentMusicDir && bannerDir)
      ? `<button type="button" onclick="dsmOpenCoverSearchModal('${escapeJs(bannerDir)}', true, '${escapeJs(curName)}')" class="dsm-dup-pill px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-200 border border-slate-600/70 text-xs font-semibold transition flex items-center gap-1.5 shrink-0" title="Album-Cover, eingebettete Cover, Ordnername &amp; ID3-Tags bearbeiten">
          <i class="fa-regular fa-image text-blue-500"></i><span>Album &amp; Cover</span>
        </button>`
      : '';

    const appleExportBtnHtml = (!isRemoteClient() && targetTracks.length > 0)
      ? `<button type="button" onclick="dsmOpenAppleMusicExportFromBanner()" class="dsm-dup-pill px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-200 border border-slate-600/70 text-xs font-semibold transition flex items-center gap-1.5 shrink-0" title="${useSel ? `Ausgewählte ${targetTracks.length} Titel` : 'Ganzes Album / Ordner'} mit Formatprüfung an iTunes / Apple Music senden">
          <i class="fa-brands fa-apple text-blue-500 text-sm"></i><span>An iTunes${useSel ? ` (${targetTracks.length})` : ''}</span>
        </button>`
      : '';

    const offlineSaveDir = (!isParentMusicDir && bannerDir) ? bannerDir : '';
    const offlineAlbumSaved = Boolean(isRemoteClient() && offlineSaveDir && typeof _dsmIsAlbumSavedOffline === 'function' && _dsmIsAlbumSavedOffline(offlineSaveDir));
    let offlineBannerBtnHtml = '';
    if (isRemoteClient() && targetTracks.length > 0) {
      if (isParentMusicDir && selAudio.length > 0) {
        const albWord = selAlbumCount === 1 ? 'Album' : 'Alben';
        offlineBannerBtnHtml = `<button id="dsm-banner-offline-btn" type="button" onclick="dsmSaveSelectedAlbumsOffline()" class="dsm-dup-pill px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500 text-xs font-bold shadow-sm transition flex items-center justify-center gap-1.5 shrink-0" title="Alle ${selAlbumCount} angehakten ${albWord} nacheinander offline auf diesem Gerät speichern">
          <i class="fa-solid fa-cloud-arrow-down shrink-0"></i><span>${selAlbumCount} ${albWord} offline</span>
        </button>`;
      } else if (!isParentMusicDir && offlineSaveDir) {
        offlineBannerBtnHtml = `<button id="dsm-banner-offline-btn" type="button" onclick="dsmHandleBannerOfflineBtn('${escapeJs(offlineSaveDir)}', '${escapeJs(_dsmCleanAlbumTitle(curName))}')" class="dsm-dup-pill px-3 py-2 rounded-xl ${offlineAlbumSaved ? 'dsm-offline-saved-btn' : 'bg-slate-800/80 hover:bg-slate-700 text-slate-200 border border-slate-600/70'} text-xs font-semibold transition flex items-center gap-1.5 shrink-0" title="${offlineAlbumSaved ? 'Dieses Album ist offline auf diesem Gerät gespeichert (tippen zum Verwalten)' : 'Ganzes Album für die Autofahrt offline auf diesem Gerät speichern'}">
          <i class="fa-solid ${offlineAlbumSaved ? 'fa-circle-check' : 'fa-cloud-arrow-down'} ${offlineAlbumSaved ? '' : 'text-blue-400'}"></i><span>${offlineAlbumSaved ? 'Offline bereit' : 'Offline speichern'}</span>
        </button>`;
      }
    }

    banner.classList.remove('hidden');
    banner.innerHTML = `
      <div class="dsm-banner-head">
        <img id="dsm-album-banner-img" class="dsm-banner-img" src="${coverSrc}" alt="Musik" onclick="dsmStartAlbumPlayback('auto')" onerror="this.onerror=null; this.src='${fallbackBannerGif}'; this.classList.add('is-gif');">
        <div class="flex-1 min-w-0">
          <div class="dsm-banner-title">${escapeHtml(_dsmCleanAlbumTitle(curName))}</div>
          <div class="dsm-banner-sub">${escapeHtml(subText)}</div>
        </div>
      </div>
      <div class="dsm-banner-actions-wrap flex items-center gap-2 min-w-0 max-w-full flex-wrap">
        <button type="button" onclick="dsmStartAlbumPlayback('auto')" class="shrink-0 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white border border-blue-500 text-xs font-bold shadow-sm transition flex items-center gap-1.5">
          <i class="fa-solid fa-play shrink-0"></i><span>${escapeHtml(primaryBtnLabel)}</span>
        </button>
        ${offlineBannerBtnHtml}
        ${appleExportBtnHtml}
        ${albumCoverBtnHtml}
      </div>`;
    return;
  }

  // 2) Foto-Ordner / Foto-Sammlung — exakt gleich aufgebaut wie Musik (Ordner-Auswahl -> „X Ordner abspielen“ / „Abspielen“)
  const imagesExplicit = selCats.has('image');
  const imagesDominate = scopeImages.length >= 1 && (
    imagesExplicit ||
    (allScopeFiles.length > 0 && scopeImages.length >= allScopeFiles.length * 0.5)
  );
  if (imagesDominate) {
    const uniqueDirs = new Set(scopeImages.map(f => _dsmDirOf(f).toLowerCase()));
    const folderCount = uniqueDirs.size;
    const isCollection = folderCount > 1;
    const selImgs = scopeImages.filter(f => state.selectedFilePaths.has(f.path));
    const useSel = selImgs.length > 0 && selImgs.length < scopeImages.length;
    const selFolderCount = useSel ? new Set(selImgs.map(f => _dsmDirOf(f).toLowerCase())).size : folderCount;
    const target = useSel ? selImgs : scopeImages;
    const totalBytes = target.reduce((s, f) => s + (f.size || 0), 0);
    const cloudImgs = target.filter(f => f && f.is_cloud_placeholder);
    const localCount = target.length - cloudImgs.length;
    const cloudBytes = cloudImgs.reduce((s, f) => s + (f.size || 0), 0);

    let subText = '';
    let primaryBtnLabel = 'Abspielen';
    if (useSel) {
      if (isCollection) {
        subText = `${selFolderCount} von ${folderCount} Ordnern gewählt · ${selImgs.length} Bilder · ${formatBytes(totalBytes)}`;
        primaryBtnLabel = `${selFolderCount} Ordner abspielen`;
      } else {
        subText = `${selImgs.length} von ${scopeImages.length} Bildern gewählt · ${formatBytes(totalBytes)}`;
        primaryBtnLabel = `Auswahl abspielen ${selImgs.length}`;
      }
    } else if (isCollection) {
      subText = `${folderCount} Ordner · ${scopeImages.length} Bilder · ${formatBytes(totalBytes)}`;
      primaryBtnLabel = `${folderCount} Ordner abspielen`;
    } else {
      subText = `${scopeImages.length} ${scopeImages.length === 1 ? 'Bild' : 'Bilder'} · ${formatBytes(totalBytes)}`;
      primaryBtnLabel = 'Abspielen';
    }
    const cloudNote = cloudImgs.length > 0 ? ` · ☁️ ${cloudImgs.length} nur in Cloud` : '';
    const loadBtnHtml = cloudImgs.length > 0
      ? `<button type="button" id="dsm-banner-load-cloud-btn" onclick="dsmLoadCloudFolderInBanner()" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-md transition flex items-center gap-1.5 shrink-0">
           <i class="fa-solid fa-cloud-arrow-down"></i><span>Ordner laden ${cloudImgs.length} · ${formatBytes(cloudBytes)}</span>
         </button>`
      : '';
    const playBtnHtml = (cloudImgs.length === 0 || localCount >= 1)
      ? `<button type="button" onclick="dsmStartPhotoSlideshowFromList()" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white border border-blue-500 text-xs font-bold shadow-sm transition flex items-center gap-1.5 shrink-0">
           <i class="fa-solid fa-play shrink-0"></i><span>${escapeHtml(primaryBtnLabel)}</span>
         </button>`
      : '';
    const emblemClick = (cloudImgs.length > 0 && localCount < 1)
      ? 'onclick="dsmLoadCloudFolderInBanner()"'
      : 'onclick="dsmStartPhotoSlideshowFromList()"';
    const bannerDir = _dsmDirOf(target[0]) || _dsmNav.curDir;
    const hasLocalForThumb = target.some(f => f && !f.is_cloud_placeholder);
    const thumbHtml = (bannerDir && hasLocalForThumb)
      ? `<img class="dsm-banner-img" src="${_dsmCoverUrl('api/folder-cover', bannerDir)}" alt="Bilder" ${emblemClick} onerror="dsmReplaceBannerImgWithEmblem(this, 'image')">`
      : _dsmBuildFilterEmblemHtml('image', emblemClick);
    banner.classList.remove('hidden');
    banner.innerHTML = `
      <div class="dsm-banner-head">
        ${thumbHtml}
        <div class="flex-1 min-w-0">
          <div class="dsm-banner-title">${escapeHtml(curName)}</div>
          <div id="dsm-banner-cloud-sub" class="dsm-banner-sub">${escapeHtml(subText)}${cloudNote}</div>
        </div>
      </div>
      <div id="dsm-banner-actions" class="dsm-banner-actions-wrap flex items-center gap-2 min-w-0 max-w-full flex-wrap">
        ${loadBtnHtml}
        ${playBtnHtml}
      </div>`;
    return;
  }

  // 3) Allgemeines Übersichts-Banner (inkl. Video-Ordner-Auswahl identisch zu Audio & Bilder!)
  const totalBytes = allScopeFiles.reduce((s, f) => s + Number(f.size || 0), 0);
  const scopeVideos = _dsmGetScopeVideoFiles(_dsmNav.curDir).filter(f => !f.is_cloud_placeholder);
  let subTextGen = _dsmFormatSelectedCounts(catCounts, scopeFoldersCount > 0 && (selCats.has('folder') || allScopeFiles.length === 0) ? scopeFoldersCount : 0, selCats);
  let videoPlayBtnHtml = '';
  if (scopeVideos.length > 0 && (primaryFilterCat === 'video' || scopeVideos.length >= allScopeFiles.length * 0.5)) {
    const vidDirs = new Set(scopeVideos.map(f => _dsmDirOf(f).toLowerCase()));
    const vidFolderCnt = vidDirs.size;
    const selVids = scopeVideos.filter(f => state.selectedFilePaths.has(f.path));
    const useSelV = selVids.length > 0 && selVids.length < scopeVideos.length;
    const selVidFolderCnt = useSelV ? new Set(selVids.map(f => _dsmDirOf(f).toLowerCase())).size : vidFolderCnt;
    const vidTarget = useSelV ? selVids : scopeVideos;
    const vidBytes = vidTarget.reduce((s, f) => s + Number(f.size || 0), 0);
    let vidLbl = 'Abspielen';
    if (useSelV) {
      if (vidFolderCnt > 1) {
        subTextGen = `${selVidFolderCnt} von ${vidFolderCnt} Ordnern gewählt · ${selVids.length} Videos · ${formatBytes(vidBytes)}`;
        vidLbl = `${selVidFolderCnt} Ordner abspielen`;
      } else {
        subTextGen = `${selVids.length} von ${scopeVideos.length} Videos gewählt · ${formatBytes(vidBytes)}`;
        vidLbl = `Auswahl abspielen ${selVids.length}`;
      }
    } else if (vidFolderCnt > 1) {
      subTextGen = `${vidFolderCnt} Ordner · ${scopeVideos.length} Videos · ${formatBytes(vidBytes)}`;
      vidLbl = `${vidFolderCnt} Ordner abspielen`;
    } else {
      subTextGen = `${scopeVideos.length} ${scopeVideos.length === 1 ? 'Video' : 'Videos'} · ${formatBytes(vidBytes)}`;
      vidLbl = 'Abspielen';
    }
    videoPlayBtnHtml = `
      <div class="dsm-banner-actions-wrap flex items-center gap-2 shrink-0 flex-wrap">
        <button type="button" onclick="dsmStartVideoPlaylistPlayback()" class="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white border border-blue-500 text-xs font-bold shadow-sm transition flex items-center gap-1.5 shrink-0" title="Videos nacheinander abspielen (Gerät, AirPlay oder TV)">
          <i class="fa-solid fa-play shrink-0"></i><span>${escapeHtml(vidLbl)}</span>
        </button>
      </div>`;
  }
  banner.classList.remove('hidden');
  banner.innerHTML = `
    <div class="dsm-banner-head">
      ${_dsmBuildFilterEmblemHtml(primaryFilterCat)}
      <div class="flex-1 min-w-0">
        <div class="dsm-banner-title">${escapeHtml(curName)}</div>
        <div class="dsm-banner-sub">${escapeHtml(subTextGen || `${rows.length} Einträge`)}${(!videoPlayBtnHtml && totalBytes > 0) ? ` · ${formatBytes(totalBytes)}` : ''}</div>
      </div>
    </div>
    ${videoPlayBtnHtml}`;
}

function dsmReplaceBannerImgWithEmblem(imgEl, cat = 'image') {
  if (!imgEl || !imgEl.parentNode) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = _dsmBuildFilterEmblemHtml(cat, 'onclick="dsmStartPhotoSlideshowFromList()"');
  if (wrap.firstElementChild) imgEl.replaceWith(wrap.firstElementChild);
}

function dsmStartAlbumPlayback(mode = 'auto') {
  const allScopeAudio = _dsmGetScopeAudioFiles(_dsmNav.curDir).filter(t => !t.is_cloud_placeholder);
  if (!allScopeAudio.length) {
    showToast('☁️ Die gefundenen Titel liegen nur online in der Cloud — kein automatischer Download.', 'info');
    return;
  }
  const selAudio = allScopeAudio.filter(f => state.selectedFilePaths.has(f.path));
  let pool = allScopeAudio;
  if (mode !== 'all' && selAudio.length > 0 && selAudio.length < allScopeAudio.length) {
    pool = selAudio;
  }
  _dsmMusic.playlist = pool;
  _dsmMusic.autoPlayPending = true;
  if (!state.previewVisible) togglePreviewPane(true, true);
  selectPreviewRow(pool[0]);
}

async function dsmPlayFolder(folderPath, startTrackPath = '') {
  const selCats = state.selectedCategories instanceof Set ? state.selectedCategories : new Set(['all']);
  const selFileCats = Array.from(selCats).filter(c => c !== 'all' && c !== 'folder');
  const onlyImageFilter = selFileCats.length === 1 && selFileCats[0] === 'image';
  const onlyVideoFilter = selFileCats.length === 1 && selFileCats[0] === 'video';

  if (onlyImageFilter) {
    return dsmStartPhotoFolderPlayback(folderPath);
  }
  if (onlyVideoFilter) {
    return dsmStartVideoPlaylistPlayback(folderPath);
  }

  let tracks = _dsmGetScopeAudioFiles(folderPath);
  if (!tracks.length) {
    const scopeImgs = _dsmGetScopeImageFiles(folderPath);
    const scopeVids = _dsmGetScopeVideoFiles(folderPath);
    if (scopeVids.length > 0 && scopeVids.length >= scopeImgs.length) {
      return dsmStartVideoPlaylistPlayback(folderPath);
    }
    if (scopeImgs.length > 0) {
      return dsmStartPhotoFolderPlayback(folderPath);
    }
    try {
      const r = await fetch('/api/folder-audio?path=' + encodeURIComponent(folderPath));
      if (r && r.ok) {
        const d = await r.json();
        if (d && Array.isArray(d.tracks) && d.tracks.length > 0) {
          tracks = _dsmSortMediaTracks(d.tracks);
        }
      }
    } catch (_) {}
  }
  if (!tracks.length) {
    showToast('Keine abspielbaren Medien in diesem Ordner gefunden.', 'info');
    return false;
  }
  // Cloud-Schutz: Wenn alle Titel nur online in iCloud/OneDrive/Google Drive liegen, KEINEN Massen-Download auslösen!
  const localTracks = tracks.filter(t => !t.is_cloud_placeholder);
  if (localTracks.length === 0) {
    showToast('☁️ Dieser Ordner liegt nur online in der Cloud — kein automatischer Download. Doppelklick öffnet die Inhaltsliste.', 'info');
    return true;
  }
  const playPool = localTracks;
  _dsmMusic.playlist = playPool;
  _dsmMusic.autoPlayPending = true;
  if (!state.previewVisible) togglePreviewPane(true, true);
  const startItem = startTrackPath
    ? (playPool.find(t => t.path.toLowerCase() === startTrackPath.toLowerCase()) || playPool[0])
    : playPool[0];
  selectPreviewRow(startItem);
  return true;
}

function dsmStartPhotoFolderPlayback(folderPath) {
  const imgs = _dsmGetScopeImageFiles(folderPath);
  if (!imgs.length) {
    showToast('Keine Bilder in diesem Ordner gefunden.', 'info');
    return false;
  }
  const localImgs = imgs.filter(f => !f.is_cloud_placeholder);
  if (!localImgs.length) {
    showToast('☁️ Die Bilder in diesem Ordner liegen nur online in der Cloud — erst über „Ordner laden“ lokal abrufen.', 'info');
    return true;
  }
  _dsmPhotoCast.playlist = localImgs;
  _dsmSlideshowOpenedPane = !state.previewVisible;
  _dsmSlideshowAllowCloud = false;
  // Bewusst pausiert öffnen, damit zuerst in Ruhe entschieden werden kann:
  // nur in der App ansehen/starten ODER zuerst TV (QLED / Apple TV) wählen!
  clearTimeout(_dsmImgSlideshowTimer);
  _dsmImgSlideshowTimer = 0;
  _dsmImgSlideshowRunning = false;
  if (!state.previewVisible) togglePreviewPane(true, true);
  selectPreviewRow(localImgs[0]);
  return true;
}

async function dsmPlayFolderOrOpen(folderPath, isVirt = false) {
  const ok = await dsmPlayFolder(folderPath);
  if (!ok) {
    if (isVirt || isRemoteClient()) dsmNavigateToDir(folderPath);
    else openFolder(folderPath);
  }
}

function dsmPlaySingleAudioFile(filePath) {
  const f = (state.currentFiles || []).find(x => x.path === filePath) || { path: filePath, name: filePath.split('\\').pop() || filePath, ext: (filePath.split('.').pop() || 'MP3').toUpperCase(), category: 'audio' };
  if (f.is_cloud_placeholder) {
    if (!state.previewVisible) togglePreviewPane(true, true);
    selectPreviewRow(f);
    return;
  }
  const scopeTracks = _dsmGetScopeAudioFiles(_dsmDirOf(f)).filter(t => !t.is_cloud_placeholder);
  if (scopeTracks.length > 0) _dsmMusic.playlist = scopeTracks;
  _dsmMusic.autoPlayPending = true;
  if (!state.previewVisible) togglePreviewPane(true, true);
  selectPreviewRow(f);
}

function dsmRenderFolderPreview(stage, folderPath, info) {
  const items = Array.isArray(info.folder_items) ? info.folder_items : [];
  const audioCount = Number(info.audio_count || 0);
  const hasAudio = audioCount > 0 || Boolean(info.has_sub_audio);
  const escDir = escapeJs(folderPath);
  const coverSrc = `/api/folder-cover?path=${encodeURIComponent(folderPath)}`;
  const folderFallbackHtml = (!audioCount && info.has_sub_audio)
    ? `<img class=\\'dsm-folder-thumb is-gif\\' src=\\'/static/music-folder.gif\\' alt=\\'\\'>`
    : `<i class=\\'fa-solid fa-folder text-amber-400 text-2xl\\'></i>`;

  const playHeaderBtn = hasAudio
    ? `<button type="button" onclick="dsmPlayFolder('${escDir}')" class="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-sm transition flex items-center gap-1.5 shrink-0"><i class="fa-solid fa-play"></i><span>${audioCount > 0 ? `Abspielen (${audioCount})` : 'Abspielen'}</span></button>`
    : '';

  const listHtml = items.length > 0
    ? items.map(it => {
        const escItem = escapeJs(it.path);
        const iconCls = it.is_dir
          ? 'fa-solid fa-folder text-amber-400'
          : (it.category === 'audio' ? 'fa-solid fa-music text-teal-400' : (it.category === 'image' ? 'fa-solid fa-image text-purple-400' : (it.category === 'video' ? 'fa-solid fa-film text-pink-400' : 'fa-regular fa-file text-slate-400')));
        const clickFn = (it.category === 'audio' && !it.is_cloud_placeholder)
          ? `dsmPlayFolder('${escDir}', '${escItem}')`
          : (it.is_dir ? `loadPreviewPaneForPath('${escItem}')` : `loadPreviewPaneForPath('${escItem}', { path: '${escItem}', name: '${escapeJs(it.name)}', folder: '${escDir}', ext: '${escapeJs(it.ext)}', category: '${escapeJs(it.category)}', size_formatted: '${escapeJs(it.size_formatted)}', is_cloud_placeholder: ${Boolean(it.is_cloud_placeholder)} })`);
        const cloudDot = it.is_cloud_placeholder ? `<i class="fa-solid fa-cloud text-sky-400 text-[10px] shrink-0" title="Nur in Cloud"></i>` : '';
        return `<button type="button" class="dsm-folder-preview-item" onclick="${clickFn}" title="${escapeHtml(it.name)}">
          <i class="${iconCls} text-[11px] shrink-0"></i>
          <span class="truncate flex-1">${escapeHtml(it.name)}</span>
          ${cloudDot}
          <span class="text-[10px] opacity-60 font-mono shrink-0">${escapeHtml(it.size_formatted || '')}</span>
        </button>`;
      }).join('')
    : '<div class="text-xs text-slate-400 p-2">Leerer Ordner.</div>';

  stage.innerHTML = `
    <div class="dsm-folder-preview-wrap">
      <div class="dsm-folder-preview-hdr">
        <img class="dsm-folder-thumb" src="${coverSrc}" alt="" onerror="this.outerHTML='${folderFallbackHtml}'">
        <div class="flex-1 min-w-0">
          <div class="text-xs font-bold truncate" style="color:inherit;">${escapeHtml(info.name || '')}</div>
          <div class="text-[11px] opacity-70">${Number(info.total_entries || items.length)} Einträge${audioCount > 0 ? ` · ${audioCount} Musiktitel` : ''}</div>
        </div>
        ${playHeaderBtn}
      </div>
      <div class="dsm-folder-preview-list">${listHtml}</div>
    </div>`;
}

function _dsmGetActiveMusicPlaylist(curPath) {
  if (_dsmMusic.playlist && _dsmMusic.playlist.length > 0) {
    if (!curPath || _dsmMusic.playlist.some(f => f.path === curPath)) {
      return _dsmMusic.playlist;
    }
  }
  const visible = dsmGetDisplayRows().filter(_dsmIsAudioFile);
  if (visible.length > 0) return visible;
  return _dsmGetScopeAudioFiles(_dsmNav.curDir);
}

function _dsmGetSlideshowPool() {
  if (_dsmPhotoCast && Array.isArray(_dsmPhotoCast.playlist) && _dsmPhotoCast.playlist.length > 0) {
    if (!state.activePreviewPath || _dsmPhotoCast.playlist.some(f => f.path === state.activePreviewPath)) {
      return _dsmPhotoCast.playlist;
    }
  }
  const allImgs = _dsmGetScopeImageFiles(_dsmNav.curDir);
  const selImgs = allImgs.filter(f => state.selectedFilePaths.has(f.path));
  return (selImgs.length > 0 && selImgs.length < allImgs.length) ? selImgs : allImgs;
}

let _dsmBannerCloudLoading = false;

async function dsmLoadCloudFolderInBanner() {
  if (_dsmBannerCloudLoading) return;
  const pool = _dsmGetSlideshowPool();
  const cloudImgs = pool.filter(f => f && f.is_cloud_placeholder);
  if (!cloudImgs.length) {
    renderResults();
    return;
  }
  const cloudBytes = cloudImgs.reduce((s, f) => s + (f.size || 0), 0);
  const sizeStr = (typeof formatBytes === 'function') ? formatBytes(cloudBytes) : '';
  if (cloudImgs.length > 60 || cloudBytes > 150 * 1024 * 1024) {
    const ok = window.confirm(`Wirklich ${cloudImgs.length} Bilder (${sizeStr}) aus der Cloud laden?`);
    if (!ok) return;
  }
  _dsmBannerCloudLoading = true;
  _dsmCloudFolderLoadAbort = false;
  const actionsEl = document.getElementById('dsm-banner-actions');
  const subEl = document.getElementById('dsm-banner-cloud-sub');

  const updateBannerProgress = (done, total) => {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    if (subEl) subEl.textContent = `⏳ Lade aus Cloud: ${done} / ${total} Bilder (${pct}%)${sizeStr ? ' · ' + sizeStr : ''}`;
    if (actionsEl) {
      actionsEl.innerHTML = `
        <div class="flex items-center gap-2">
          <div class="w-24 h-2 rounded-full bg-slate-800 overflow-hidden border border-slate-700">
            <div class="h-full bg-blue-500 transition-all duration-150" style="width:${pct}%"></div>
          </div>
          <button type="button" onclick="dsmCancelCloudFolderLoad()" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 text-xs font-semibold transition flex items-center gap-1">
            <i class="fa-solid fa-xmark"></i><span>Abbrechen</span>
          </button>
        </div>`;
    }
  };

  let done = 0;
  let nextIdx = 0;
  updateBannerProgress(0, cloudImgs.length);

  const worker = async () => {
    while (nextIdx < cloudImgs.length && !_dsmCloudFolderLoadAbort) {
      const idx = nextIdx++;
      const f = cloudImgs[idx];
      if (!f || !f.path) { done++; continue; }
      try {
        const res = await fetch('/api/preview?path=' + encodeURIComponent(f.path) + '&allow_cloud=1');
        if (res.ok) {
          await res.blob();
          f.is_cloud_placeholder = false;
        }
      } catch (_) {}
      done++;
      if (!_dsmCloudFolderLoadAbort) updateBannerProgress(done, cloudImgs.length);
    }
  };

  const workers = Array.from({ length: Math.min(3, cloudImgs.length) }, () => worker());
  await Promise.all(workers);
  _dsmBannerCloudLoading = false;

  if (_dsmCloudFolderLoadAbort) {
    showToast(`Cloud-Laden abgebrochen (${done} von ${cloudImgs.length} geladen).`, 'info');
  } else {
    showToast(`✅ Alle ${cloudImgs.length} Bilder geladen — Diashow ist bereit!`, 'success');
  }
  renderResults();
}

function dsmStartPhotoSlideshowFromList() {
  const allImgs = _dsmGetScopeImageFiles(_dsmNav.curDir);
  const selImgs = allImgs.filter(f => state.selectedFilePaths.has(f.path));
  const pool = (selImgs.length > 0 && selImgs.length < allImgs.length) ? selImgs : allImgs;
  if (!pool.length) return;
  const remainingCloud = pool.filter(f => f && f.is_cloud_placeholder);
  if (remainingCloud.length > 0 && remainingCloud.length === pool.length) {
    dsmLoadCloudFolderInBanner();
    return;
  }
  const localImgs = pool.filter(f => !f.is_cloud_placeholder);
  _dsmPhotoCast.playlist = localImgs;
  _dsmSlideshowOpenedPane = !state.previewVisible;
  _dsmSlideshowAllowCloud = false;
  // Bewusst pausiert öffnen, damit zuerst in Ruhe TV (QLED / Apple TV) oder App-Start gewählt werden kann!
  clearTimeout(_dsmImgSlideshowTimer);
  _dsmImgSlideshowTimer = 0;
  _dsmImgSlideshowRunning = false;
  if (!state.previewVisible) togglePreviewPane(true, true);
  selectPreviewRow(localImgs[0]);
}

// ============================================================================
// VORSCHAU-NAVIGATION (◀ / ▶) & VOLLBILD
// ============================================================================
function _dsmPreviewableFiles() {
  if (_dsmPreviewKind === 'image') {
    const ssPool = _dsmGetSlideshowPool();
    if (ssPool.length > 0) return ssPool;
  }
  if (dsmIsAudioActive() && _dsmMusic.playlist && _dsmMusic.playlist.length > 0 &&
      _dsmMusic.playlist.some(f => f.path === state.activePreviewPath)) {
    return _dsmMusic.playlist;
  }
  if (_dsmPreviewKind === 'video' && _dsmVidTv && Array.isArray(_dsmVidTv.playlist) && _dsmVidTv.playlist.length > 0 &&
      _dsmVidTv.playlist.some(f => f.path === state.activePreviewPath)) {
    return _dsmVidTv.playlist;
  }
  const visible = dsmGetDisplayRows().filter(f => f && !f._isVirtualFolder && !f.is_dir);
  if (visible.length > 0) return visible;
  return _dsmGetFilesInScope(_dsmNav.curDir, true).filter(f => f && !f._isVirtualFolder && !f.is_dir);
}

function dsmUpdatePreviewNavHeader() {
  const prevBtn = document.getElementById('btn-preview-prev');
  const nextBtn = document.getElementById('btn-preview-next');
  const posEl = document.getElementById('preview-pane-pos');
  const list = _dsmPreviewableFiles();
  const idx = list.findIndex(f => f.path === state.activePreviewPath);
  if (posEl) {
    posEl.textContent = (idx >= 0) ? `Datei ${idx + 1}/${list.length}` : '—';
    posEl.title = (idx >= 0) ? `Datei ${idx + 1} von ${list.length} im aktuellen Ordner` : '';
  }
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx < 0 || idx >= list.length - 1;
}

function dsmStepPreview(delta) {
  const list = _dsmPreviewableFiles();
  if (!list.length) return;
  const idx = list.findIndex(f => f.path === state.activePreviewPath);
  const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
  if (nextIdx === idx) return;
  if (_dsmIsAudioFile(list[nextIdx])) {
    const a = document.getElementById('dsm-global-audio');
    if (a && !a.paused && !a.ended) _dsmMusic.autoPlayPending = true;
  }
  selectPreviewRow(list[nextIdx]);
}

let _dsmPreviewKind = '';
let _dsmPdfState = { path: '', doc: null, pageNum: 1, rotation: 0 };
let _dsmPdfZoomCtrl = null;
let _dsmFsHudTimer = 0;

function _dsmPokeFsHud(delayMs = 2000) {
  const wrap = document.getElementById('dsm-fs-exit-fab-wrap');
  const pager = document.getElementById('dsm-pdf-pager');
  const pane = document.getElementById('preview-pane');
  const isFs = Boolean(pane && pane.classList.contains('dsm-fullscreen'));
  clearTimeout(_dsmFsHudTimer);
  if (wrap) wrap.classList.remove('dsm-fs-hud-faded');
  if (pager) pager.classList.remove('dsm-fs-hud-faded');
  if (isFs && _dsmPreviewKind !== 'cloud_placeholder') {
    _dsmFsHudTimer = setTimeout(() => {
      const pNow = document.getElementById('preview-pane');
      if (pNow && pNow.classList.contains('dsm-fullscreen')) {
        const wNow = document.getElementById('dsm-fs-exit-fab-wrap');
        const pgNow = document.getElementById('dsm-pdf-pager');
        if (wNow) wNow.classList.add('dsm-fs-hud-faded');
        if (pgNow) pgNow.classList.add('dsm-fs-hud-faded');
      }
    }, delayMs);
  }
}

function _dsmBindPdfZoomPan(stage, canvas) {
  if (_dsmPdfZoomCtrl && typeof _dsmPdfZoomCtrl.destroy === 'function') {
    _dsmPdfZoomCtrl.destroy();
    _dsmPdfZoomCtrl = null;
  }
  const frame = canvas.closest('.preview-media-frame') || stage;
  frame.style.touchAction = 'none';
  frame.style.overflow = 'hidden';
  frame.style.position = 'relative';
  canvas.style.transformOrigin = 'center center';
  canvas.style.willChange = 'transform';

  let scale = 1, tx = 0, ty = 0;
  let mode = ''; // 'pan' | 'pinch'
  let startX = 0, startY = 0, baseTx = 0, baseTy = 0;
  let pinchStartDist = 1, pinchStartScale = 1, pinchMidX = 0, pinchMidY = 0;
  let movedDist = 0, lastTapTs = 0;
  let badgeTimer = 0;

  let zBadge = document.getElementById('dsm-pdf-zoom-badge');
  if (!zBadge) {
    zBadge = document.createElement('div');
    zBadge.id = 'dsm-pdf-zoom-badge';
    zBadge.className = 'dsm-pdf-zoom-badge is-hidden';
    zBadge.onclick = (e) => { e.stopPropagation(); resetZoom(); };
    stage.appendChild(zBadge);
  }

  const showZoomBadge = () => {
    if (!zBadge) return;
    if (scale <= 1.02) {
      zBadge.classList.add('is-hidden');
      return;
    }
    zBadge.textContent = `${Math.round(scale * 100)}% · ↺`;
    zBadge.classList.remove('is-hidden');
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
      if (zBadge) zBadge.classList.add('is-hidden');
    }, 1600);
  };

  const clampPan = () => {
    if (scale <= 1.01) {
      tx = 0;
      ty = 0;
      return;
    }
    const baseW = parseFloat(canvas.style.width) || canvas.clientWidth || 300;
    const baseH = parseFloat(canvas.style.height) || canvas.clientHeight || 300;
    const fw = frame.clientWidth || 300;
    const fh = frame.clientHeight || 300;
    const maxX = Math.max(0, (baseW * scale - fw) / 2 + 40);
    const maxY = Math.max(0, (baseH * scale - fh) / 2 + 40);
    tx = Math.max(-maxX, Math.min(maxX, tx));
    ty = Math.max(-maxY, Math.min(maxY, ty));
  };

  const apply = (smooth = false) => {
    clampPan();
    canvas.style.transition = smooth ? 'transform 0.16s ease-out' : 'none';
    canvas.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
    canvas.dataset.zoomScale = String(Math.round(scale * 100));
    canvas.style.cursor = scale > 1.02 ? 'grab' : 'default';
    showZoomBadge();
  };

  const resetZoom = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    apply(true);
  };

  const zoomAt = (nextScale, clientX, clientY, smooth = false) => {
    const clamped = Math.max(1, Math.min(6, nextScale));
    const rect = frame.getBoundingClientRect();
    const ox = clientX - (rect.left + rect.width / 2);
    const oy = clientY - (rect.top + rect.height / 2);
    const ratio = clamped / scale;
    tx = ox - (ox - tx) * ratio;
    ty = oy - (oy - ty) * ratio;
    scale = clamped;
    apply(smooth);
  };

  const _touchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);

  const onTouchStart = (e) => {
    if (e.target && e.target.closest && e.target.closest('button, .dsm-pdf-pager, #dsm-fs-exit-fab-wrap')) return;
    movedDist = 0;
    if (e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      mode = 'pinch';
      pinchStartDist = Math.max(10, _touchDist(e.touches[0], e.touches[1]));
      pinchStartScale = scale;
      pinchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      pinchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      baseTx = tx;
      baseTy = ty;
    } else if (e.touches.length === 1) {
      mode = 'pan';
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      baseTx = tx;
      baseTy = ty;
      if (scale > 1.02 && e.cancelable) e.preventDefault();
    }
  };

  const onTouchMove = (e) => {
    if (mode === 'pinch' && e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      const dist = _touchDist(e.touches[0], e.touches[1]);
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const nextScale = Math.max(1, Math.min(6, pinchStartScale * (dist / pinchStartDist)));
      const rect = frame.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const ratio = nextScale / pinchStartScale;
      tx = (midX - cx) - ((pinchMidX - cx) - baseTx) * ratio;
      ty = (midY - cy) - ((pinchMidY - cy) - baseTy) * ratio;
      scale = nextScale;
      movedDist = 99;
      apply(false);
    } else if (mode === 'pan' && e.touches.length === 1) {
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      movedDist = Math.max(movedDist, Math.hypot(dx, dy));
      if (scale > 1.02) {
        if (e.cancelable) e.preventDefault();
        tx = baseTx + dx;
        ty = baseTy + dy;
        apply(false);
      }
    }
  };

  const onTouchEnd = (e) => {
    if (e.touches.length === 1 && mode === 'pinch') {
      // Sanft von 2-Finger-Pinch auf 1-Finger-Pan übergeben
      mode = 'pan';
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      baseTx = tx;
      baseTy = ty;
      return;
    }
    if (e.touches.length === 0) {
      if (mode === 'pan' && movedDist < 10) {
        const now = Date.now();
        const ch = (e.changedTouches && e.changedTouches[0]) || { clientX: startX, clientY: startY };
        if (now - lastTapTs < 290) {
          lastTapTs = 0;
          if (scale > 1.2) resetZoom();
          else zoomAt(2.5, ch.clientX, ch.clientY, true);
        } else {
          lastTapTs = now;
          // Einzeltipp blendet im Vollbild "Drehen" & "Verkleinern" kurz wieder ein!
          const wrap = document.getElementById('dsm-fs-exit-fab-wrap');
          if (wrap && wrap.classList.contains('dsm-fs-hud-faded')) {
            _dsmPokeFsHud(2500);
          } else if (wrap) {
            wrap.classList.add('dsm-fs-hud-faded');
          }
        }
      }
      mode = '';
    }
  };

  // Mausrad-Zoom & Maus-Pan am PC / iPad mit Maus
  let mouseDown = false;
  const onWheel = (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 0.85;
    zoomAt(scale * factor, e.clientX, e.clientY, false);
  };
  const onMouseDown = (e) => {
    if (e.button !== 0 || scale <= 1.02) return;
    mouseDown = true;
    startX = e.clientX;
    startY = e.clientY;
    baseTx = tx;
    baseTy = ty;
    canvas.style.cursor = 'grabbing';
  };
  const onMouseMove = (e) => {
    if (!mouseDown) return;
    tx = baseTx + (e.clientX - startX);
    ty = baseTy + (e.clientY - startY);
    apply(false);
  };
  const onMouseUp = () => {
    mouseDown = false;
    canvas.style.cursor = scale > 1.02 ? 'grab' : 'default';
  };
  const onClickFrame = (e) => {
    if (e.target && e.target.closest && e.target.closest('button, .dsm-pdf-pager, #dsm-fs-exit-fab-wrap')) return;
    const pane = document.getElementById('preview-pane');
    if (pane && pane.classList.contains('dsm-fullscreen')) {
      _dsmPokeFsHud(2500);
    }
  };
  const onDblClick = (e) => {
    if (scale > 1.2) resetZoom();
    else zoomAt(2.4, e.clientX, e.clientY, true);
  };

  frame.addEventListener('touchstart', onTouchStart, { passive: false });
  frame.addEventListener('touchmove', onTouchMove, { passive: false });
  frame.addEventListener('touchend', onTouchEnd, { passive: true });
  frame.addEventListener('wheel', onWheel, { passive: false });
  frame.addEventListener('mousedown', onMouseDown);
  frame.addEventListener('click', onClickFrame);
  frame.addEventListener('dblclick', onDblClick);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);

  apply(false);
  _dsmPdfZoomCtrl = {
    reset: resetZoom,
    zoomAt,
    getState: () => ({ scale, tx, ty }),
    destroy: () => {
      clearTimeout(badgeTimer);
      frame.removeEventListener('touchstart', onTouchStart);
      frame.removeEventListener('touchmove', onTouchMove);
      frame.removeEventListener('touchend', onTouchEnd);
      frame.removeEventListener('wheel', onWheel);
      frame.removeEventListener('mousedown', onMouseDown);
      frame.removeEventListener('click', onClickFrame);
      frame.removeEventListener('dblclick', onDblClick);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    }
  };
  return _dsmPdfZoomCtrl;
}

let _dsmExcelWb = null;

function dsmSelectExcelSheet(idx) {
  if (!_dsmExcelWb) return;
  const names = _dsmExcelWb.SheetNames || [];
  const safeIdx = Math.max(0, Math.min(names.length - 1, Number(idx) || 0));
  const sheetName = names[safeIdx];
  const sheet = _dsmExcelWb.Sheets[sheetName];
  const bodyEl = document.getElementById('dsm-excel-table-wrap');
  if (!bodyEl || !sheet || !window.XLSX) return;

  // Aktiven Tab hervorheben
  document.querySelectorAll('#dsm-excel-tabs .dsm-excel-tab').forEach((b, i) => {
    b.classList.toggle('active', i === safeIdx);
  });

  const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
  if (!rows || rows.length === 0) {
    bodyEl.innerHTML = '<div class="p-4 text-xs text-slate-400">Dieses Tabellenblatt ist leer.</div>';
    return;
  }
  const maxRows = 400;
  const maxCols = Math.min(35, Math.max(1, ...rows.slice(0, maxRows).map(r => (Array.isArray(r) ? r.length : 0))));
  const sliceRows = rows.slice(0, maxRows);
  const colLetters = (n) => {
    let s = '';
    let x = n + 1;
    while (x > 0) { const rem = (x - 1) % 26; s = String.fromCharCode(65 + rem) + s; x = Math.floor((x - 1) / 26); }
    return s;
  };
  let html = '<table class="dsm-excel-table"><thead><tr><th class="dsm-xl-rn">#</th>';
  for (let c = 0; c < maxCols; c++) html += `<th>${colLetters(c)}</th>`;
  html += '</tr></thead><tbody>';
  sliceRows.forEach((r, ri) => {
    html += `<tr><td class="dsm-xl-rn">${ri + 1}</td>`;
    for (let c = 0; c < maxCols; c++) {
      const val = (Array.isArray(r) && r[c] !== undefined && r[c] !== null) ? String(r[c]) : '';
      html += `<td>${escapeHtml(val)}</td>`;
    }
    html += '</tr>';
  });
  html += '</tbody></table>';
  if (rows.length > maxRows) {
    html += `<div class="p-2 text-[11px] text-slate-400 text-center">… ${rows.length - maxRows} weitere Zeilen (zum vollständigen Bearbeiten „Herunterladen“)</div>`;
  }
  bodyEl.innerHTML = html;
}

async function dsmRenderExcelPreview(stage, path, fileObj, reqSeq, badgeEl, allowCloud = false) {
  stage.innerHTML = '<div class="text-xs text-slate-400 py-6 w-full text-center"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Lade Excel-Tabelle…</div>';
  if (!window.XLSX) {
    stage.innerHTML = '<div class="p-4 text-xs text-slate-400">Excel-Vorschau-Bibliothek wird noch geladen — bitte kurz erneut tippen.</div>';
    return;
  }
  try {
    const url = '/api/preview?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (reqSeq !== _previewLoadSeq) return;
    _dsmCacheShareFile(path, buf);
    const wb = window.XLSX.read(new Uint8Array(buf), { type: 'array' });
    _dsmExcelWb = wb;
    if (allowCloud && fileObj) fileObj.is_cloud_placeholder = false;
    const names = wb.SheetNames || [];
    if (badgeEl) {
      badgeEl.textContent = names.length > 1 ? `Excel · ${names.length} Blätter` : 'Excel-Tabelle';
      badgeEl.classList.remove('hidden');
    }
    const tabsHtml = names.length > 1
      ? `<div id="dsm-excel-tabs" class="dsm-excel-tabs">${names.map((n, i) => `<button type="button" class="dsm-excel-tab ${i === 0 ? 'active' : ''}" onclick="dsmSelectExcelSheet(${i})">${escapeHtml(n)}</button>`).join('')}</div>`
      : '';
    stage.innerHTML = `
      <div id="dsm-excel-viewer" data-path="${escapeHtml(path)}" class="dsm-office-viewer" onclick="if(document.getElementById('preview-pane')?.classList.contains('dsm-fullscreen')) _dsmPokeFsHud(2200);">
        ${tabsHtml}
        <div id="dsm-excel-table-wrap" class="dsm-excel-table-wrap"></div>
      </div>`;
    dsmSelectExcelSheet(0);
  } catch (err) {
    if (reqSeq !== _previewLoadSeq) return;
    stage.innerHTML = `<div class="p-4 text-xs text-rose-400">Excel-Vorschau konnte nicht geladen werden (${escapeHtml(err.message)}). Bitte „Herunterladen“ verwenden.</div>`;
  }
}

async function dsmRenderWordPreview(stage, path, fileObj, reqSeq, badgeEl, allowCloud = false) {
  stage.innerHTML = '<div class="text-xs text-slate-400 py-6 w-full text-center"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Lade Word-Dokument…</div>';
  if (!window.mammoth) {
    stage.innerHTML = '<div class="p-4 text-xs text-slate-400">Word-Vorschau-Bibliothek wird noch geladen — bitte kurz erneut tippen.</div>';
    return;
  }
  try {
    const url = '/api/preview?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    if (reqSeq !== _previewLoadSeq) return;
    _dsmCacheShareFile(path, buf);
    const result = await window.mammoth.convertToHtml({ arrayBuffer: buf });
    if (reqSeq !== _previewLoadSeq) return;
    if (allowCloud && fileObj) fileObj.is_cloud_placeholder = false;
    if (badgeEl) {
      badgeEl.textContent = 'Word-Dokument';
      badgeEl.classList.remove('hidden');
    }
    const htmlContent = (result && result.value) ? result.value : '<p class="text-slate-400">Leeres Dokument.</p>';
    stage.innerHTML = `
      <div id="dsm-word-viewer" data-path="${escapeHtml(path)}" class="dsm-office-viewer dsm-word-viewer" onclick="if(document.getElementById('preview-pane')?.classList.contains('dsm-fullscreen')) _dsmPokeFsHud(2200);">
        <div class="dsm-word-paper">${htmlContent}</div>
      </div>`;
  } catch (err) {
    if (reqSeq !== _previewLoadSeq) return;
    stage.innerHTML = `<div class="p-4 text-xs text-rose-400">Word-Vorschau konnte nicht geladen werden (${escapeHtml(err.message)}). Bitte „Herunterladen“ verwenden.</div>`;
  }
}

async function dsmStepPdfPage(delta) {
  if (!_dsmPdfState.doc) return;
  const total = _dsmPdfState.doc.numPages || 1;
  const next = Math.max(1, Math.min(total, (_dsmPdfState.pageNum || 1) + delta));
  if (next === _dsmPdfState.pageNum) return;
  _dsmPdfState.pageNum = next;
  const stage = document.getElementById('preview-pane-stage');
  const badgeEl = document.getElementById('preview-pane-badge');
  await _dsmRenderPdfCurrentPage(stage, badgeEl);
  _dsmPokeFsHud(2200);
}

async function _dsmRenderPdfCurrentPage(stage, badgeEl) {
  if (!_dsmPdfState.doc) return;
  const pdfDoc = _dsmPdfState.doc;
  const pageNum = Math.max(1, Math.min(pdfDoc.numPages || 1, _dsmPdfState.pageNum || 1));
  _dsmPdfState.pageNum = pageNum;
  if (badgeEl) {
    const rotSuffix = _dsmPdfState.rotation ? ` · ${_dsmPdfState.rotation}°` : '';
    badgeEl.textContent = `PDF • Seite ${pageNum}/${pdfDoc.numPages}${rotSuffix}`;
    badgeEl.classList.remove('hidden');
  }
  const page = await pdfDoc.getPage(pageNum);
  const canvas = document.getElementById('preview-pdf-canvas');
  if (!canvas || !stage) return;
  const boxW = Math.max(160, stage.clientWidth - 16);
  const boxH = Math.max(160, stage.clientHeight - (pdfDoc.numPages > 1 ? 52 : 16));
  const totalRot = ((page.rotate || 0) + (_dsmPdfState.rotation || 0)) % 360;
  const vp0 = page.getViewport({ scale: 1, rotation: totalRot });
  const fitScale = Math.min(boxW / vp0.width, boxH / vp0.height);
  // Höhere Render-Schärfe für glasklares 2-Finger-Hineinzoomen auf technischen Zeichnungen (sicher begrenzt für iOS Safari!)
  let renderScale = Math.max(0.2, fitScale * Math.min(3.0, Math.max(2.0, (window.devicePixelRatio || 1) * 1.4)));
  const estPixels = (vp0.width * renderScale) * (vp0.height * renderScale);
  if (estPixels > 8500000) {
    renderScale *= Math.sqrt(8500000 / estPixels);
  }
  const vp = page.getViewport({ scale: renderScale, rotation: totalRot });
  const cssW = Math.max(1, Math.floor(vp0.width * fitScale));
  const cssH = Math.max(1, Math.floor(vp0.height * fitScale));
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.dataset.rotation = String(_dsmPdfState.rotation || 0);
  canvas.dataset.pdfPage = String(pageNum);
  const ctx2d = canvas.getContext('2d');
  await page.render({ canvasContext: ctx2d, viewport: vp }).promise;
  _dsmBindPdfZoomPan(stage, canvas);

  // Bei mehrseitigen PDFs klare eigene Seiten-Steuerung unten einblenden (klar getrennt von "Datei X/Y" oben!)
  let pager = document.getElementById('dsm-pdf-pager');
  if (pdfDoc.numPages > 1) {
    if (!pager) {
      pager = document.createElement('div');
      pager.id = 'dsm-pdf-pager';
      pager.className = 'dsm-pdf-pager';
      stage.appendChild(pager);
    }
    pager.innerHTML = `
      <button type="button" onclick="dsmStepPdfPage(-1)" ${pageNum <= 1 ? 'disabled' : ''} title="Vorherige PDF-Seite"><i class="fa-solid fa-chevron-left"></i></button>
      <span class="tabular-nums">Seite ${pageNum} / ${pdfDoc.numPages}</span>
      <button type="button" onclick="dsmStepPdfPage(1)" ${pageNum >= pdfDoc.numPages ? 'disabled' : ''} title="Nächste PDF-Seite"><i class="fa-solid fa-chevron-right"></i></button>`;
  } else if (pager) {
    pager.remove();
  }
}

async function dsmRotatePreview(delta = 90) {
  const stage = document.getElementById('preview-pane-stage');
  const badgeEl = document.getElementById('preview-pane-badge');
  if (_dsmPreviewKind === 'pdf' && _dsmPdfState.doc && document.getElementById('preview-pdf-canvas')) {
    _dsmPdfState.rotation = ((_dsmPdfState.rotation || 0) + delta + 360) % 360;
    await _dsmRenderPdfCurrentPage(stage, badgeEl);
    _dsmPokeFsHud(2000);
    return;
  }
  if (_dsmPreviewKind === 'image' && _dsmImgZoomCtrl && typeof _dsmImgZoomCtrl.rotateBy === 'function') {
    _dsmImgZoomCtrl.rotateBy(delta);
    _dsmPokeFsHud(2000);
    const im = document.getElementById('dsm-img-target');
    const rot = Number(im && im.dataset && im.dataset.rotation ? im.dataset.rotation : 0) % 360;
    if (typeof _dsmSyncPhotoCastRotation === 'function') _dsmSyncPhotoCastRotation(rot);
  }
}

function dsmFitPreviewToScreen() {
  if (_dsmPreviewKind === 'pdf') {
    if (_dsmPdfZoomCtrl && typeof _dsmPdfZoomCtrl.reset === 'function') {
      _dsmPdfZoomCtrl.reset();
    }
    const st = document.getElementById('preview-pane-stage');
    const bg = document.getElementById('preview-pane-badge');
    if (_dsmPdfState.doc && document.getElementById('preview-pdf-canvas')) {
      _dsmRenderPdfCurrentPage(st, bg);
    }
    _dsmPokeFsHud(2000);
    return;
  }
  if (_dsmPreviewKind === 'image' && _dsmImgZoomCtrl && typeof _dsmImgZoomCtrl.fit === 'function') {
    _dsmImgZoomCtrl.fit();
    _dsmPokeFsHud(2000);
  }
}

function _dsmSyncFullscreenExitFab(pane, isFs) {
  let wrap = document.getElementById('dsm-fs-exit-fab-wrap');
  clearTimeout(_dsmFsHudTimer);
  if (!isFs || !pane) {
    if (wrap) wrap.remove();
    const pg = document.getElementById('dsm-pdf-pager');
    if (pg) pg.classList.remove('dsm-fs-hud-faded');
    return;
  }
  // Bei Bild-/Audio-/Video-Vorschau nur anzeigen, wenn kein eigener Vollbild-Beenden-Button vorhanden ist
  const hasOwnFsBtn = Boolean(
    pane.querySelector('#dsm-img-fs-btn, #dsm-mp-fs-btn, .dsm-float-btns button[onclick*="dsmTogglePreviewFullscreen"]')
  );
  if (hasOwnFsBtn) {
    if (wrap) wrap.remove();
    return;
  }
  if (wrap) wrap.remove();
  wrap = document.createElement('div');
  wrap.id = 'dsm-fs-exit-fab-wrap';
  wrap.className = 'dsm-fs-hud-wrap';
  if (_dsmPreviewKind === 'pdf' || _dsmPreviewKind === 'image') {
    const rotBtn = document.createElement('button');
    rotBtn.id = 'dsm-fs-rotate-fab';
    rotBtn.type = 'button';
    rotBtn.className = 'dsm-fs-hud-btn';
    rotBtn.title = 'Um 90° drehen';
    rotBtn.innerHTML = '<i class="fa-solid fa-rotate-right"></i><span>Drehen</span>';
    rotBtn.onclick = (ev) => { ev.stopPropagation(); dsmRotatePreview(90); };
    wrap.appendChild(rotBtn);

    const fitBtn = document.createElement('button');
    fitBtn.id = 'dsm-fs-fit-fab';
    fitBtn.type = 'button';
    fitBtn.className = 'dsm-fs-hud-btn';
    fitBtn.title = 'An Bildschirm anpassen (Zoom zurücksetzen)';
    fitBtn.innerHTML = '<i class="fa-solid fa-up-right-and-down-left-from-center"></i><span>Anpassen</span>';
    fitBtn.onclick = (ev) => { ev.stopPropagation(); dsmFitPreviewToScreen(); };
    wrap.appendChild(fitBtn);
  }
  const fab = document.createElement('button');
  fab.id = 'dsm-fs-exit-fab';
  fab.type = 'button';
  fab.className = 'dsm-fs-hud-btn';
  fab.title = 'Vollbild verkleinern / Zurück zur App (Esc)';
  fab.innerHTML = '<i class="fa-solid fa-arrow-left"></i><span>Zurück</span>';
  fab.onclick = (ev) => { ev.stopPropagation(); dsmTogglePreviewFullscreen(true); };
  wrap.appendChild(fab);
  pane.appendChild(wrap);
  // Nach 1,8 Sekunden automatisch sanft ausblenden (außer auf dem Cloud-Hinweis-Dialog, dort Zurück IMMER sichtbar!)
  if (_dsmPreviewKind !== 'cloud_placeholder') {
    _dsmPokeFsHud(1800);
  }
}

let _dsmFsSavedScrollY = 0;
function dsmTogglePreviewFullscreen(forceClose = false) {
  const pane = document.getElementById('preview-pane');
  if (!pane) return;
  const wasFs = pane.classList.contains('dsm-fullscreen');
  const next = forceClose ? false : !wasFs;
  if (next && !wasFs) {
    _dsmFsSavedScrollY = window.scrollY || 0;
  }
  pane.classList.toggle('dsm-fullscreen', next);
  document.documentElement.classList.toggle('dsm-preview-fs-active', next);
  const mpCard = document.getElementById('dsm-mp-card');
  if (!next && mpCard) mpCard.classList.remove('show-land-list');
  if (typeof dsmToggleNormalLandList === 'function') dsmToggleNormalLandList(false);
  ['preview-pane-header', 'preview-pane-meta', 'dsm-mp-playlist'].forEach((id) => {
    const node = document.getElementById(id);
    if (!node) return;
    if (next) node.style.setProperty('display', 'none', 'important');
    else node.style.removeProperty('display');
  });
  if (!next) {
    _dsmSlideshowOpenedPane = false;
    pane.classList.remove('dsm-img-fs', 'dsm-ss-hud-hidden');
    if (wasFs && _dsmFsSavedScrollY > 0) {
      const y = _dsmFsSavedScrollY;
      _dsmFsSavedScrollY = 0;
      requestAnimationFrame(() => { try { window.scrollTo(0, y); } catch (_) {} });
    }
    if (pane.classList.contains('is-audio-preview')) {
      requestAnimationFrame(() => dsmScrollActivePlaylistRow(false));
    }
  } else if (_dsmPreviewKind === 'image') {
    pane.classList.add('dsm-img-fs');
  }
  _dsmSyncFullscreenExitFab(pane, next);
  _dsmRefreshOverlayIcons();
  if (next) {
    try { window.scrollTo(0, 0); } catch (_) {}
  }
  if (_dsmImgZoomCtrl && typeof _dsmImgZoomCtrl.fit === 'function') {
    requestAnimationFrame(() => setTimeout(() => _dsmImgZoomCtrl && _dsmImgZoomCtrl.fit(), 60));
  }
  // PDF-Canvas blitzschnell aus dem geladenen pdfDoc auf die neue Vollbild-/Normal-Größe einpassen
  if (_dsmPreviewKind === 'pdf' && _dsmPdfState.doc && document.getElementById('preview-pdf-canvas')) {
    const st = document.getElementById('preview-pane-stage');
    const bg = document.getElementById('preview-pane-badge');
    requestAnimationFrame(() => setTimeout(() => _dsmRenderPdfCurrentPage(st, bg), 50));
  }
  if (typeof _dsmPositionBookmarksPopover === 'function') {
    requestAnimationFrame(() => _dsmPositionBookmarksPopover());
  }
}

function _dsmRefreshOverlayIcons() {
  const pane = document.getElementById('preview-pane');
  const isFs = !!(pane && pane.classList.contains('dsm-fullscreen'));
  const fsSvg = isFs
    ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
    : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
  ['dsm-mp-fs-btn', 'dsm-img-fs-btn'].forEach(id => {
    const b = document.getElementById(id);
    if (b) {
      b.innerHTML = fsSvg;
      b.title = isFs ? 'Vollbild beenden (Esc)' : 'Vollbild';
    }
  });
  const ssBtn = document.getElementById('dsm-img-ss-btn');
  if (ssBtn) {
    ssBtn.classList.toggle('active', _dsmImgSlideshowRunning);
    ssBtn.title = _dsmImgSlideshowRunning ? 'Diashow stoppen' : 'Diashow starten (Vollbild)';
    ssBtn.innerHTML = _dsmImgSlideshowRunning
      ? '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>'
      : '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.86-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14z"/></svg>';
  }
  const ppBtn = document.getElementById('dsm-ss-playpause-btn');
  if (ppBtn) {
    ppBtn.title = _dsmImgSlideshowRunning ? 'Diashow pausieren' : 'Diashow starten';
    ppBtn.innerHTML = `<i class="fa-solid ${_dsmImgSlideshowRunning ? 'fa-pause' : 'fa-play'}"></i><span>${_dsmImgSlideshowRunning ? 'Pause' : 'Start'}</span>`;
  }
  const imgPlayBtn = document.getElementById('dsm-img-play-btn');
  if (imgPlayBtn) {
    imgPlayBtn.title = _dsmImgSlideshowRunning ? 'Diashow pausieren' : 'Diashow abspielen';
    imgPlayBtn.innerHTML = _dsmImgSlideshowRunning
      ? '<i class="fa-solid fa-pause text-base"></i>'
      : '<i class="fa-solid fa-play text-base pl-0.5"></i>';
  }
  const imgAutoBtn = document.getElementById('dsm-img-autonext-btn');
  if (imgAutoBtn) {
    imgAutoBtn.classList.toggle('on', _dsmImgSlideshowRunning);
    imgAutoBtn.classList.toggle('off', !_dsmImgSlideshowRunning);
    imgAutoBtn.textContent = '⏭ Auto-Weiter';
  }
}

// ============================================================================
// MODERNER MUSIK-PLAYER (AUTO-WEITER, SHUFFLE, REPEAT, COVER, GIF, VOLLBILD)
// ============================================================================
function _dsmAudioEl() {
  const el = document.getElementById('dsm-global-audio');
  if (el && !_dsmMusic.bound) {
    _dsmMusic.bound = true;
    el.setAttribute('x-webkit-airplay', 'allow');
    el.volume = _dsmMusic.volume;
    el.addEventListener('timeupdate', () => {
      _dsmSyncMusicUi();
      if (typeof _dsmSaveAudioProgress === 'function') _dsmSaveAudioProgress(false, false, false);
    });
    el.addEventListener('loadedmetadata', () => {
      _dsmSyncMusicUi();
      if (typeof _dsmApplyPendingResume === 'function') _dsmApplyPendingResume();
      if (typeof _dsmSyncBookmarksButtonUi === 'function') _dsmSyncBookmarksButtonUi();
    });
    el.addEventListener('seeked', () => {
      _dsmMusic.seekHoldUntil = 0;
      if (typeof _dsmIpo !== 'undefined') _dsmIpo.seekHoldUntil = 0;
      _dsmSyncMusicUi();
      if (typeof _dsmSaveAudioProgress === 'function') _dsmSaveAudioProgress(true, false, false);
      if (typeof _dsmIpo !== 'undefined' && _dsmIpo.open && typeof _dsmIpoSyncProgress === 'function') {
        _dsmIpoSyncProgress();
      }
    });
    el.addEventListener('play', () => { _dsmSyncMusicUi(); _dsmSyncCoverTimer(); _dsmSyncWakeLock(); });
    el.addEventListener('pause', () => {
      _dsmSyncMusicUi();
      _dsmSyncCoverTimer();
      _dsmSyncWakeLock();
      if (typeof _dsmSaveAudioProgress === 'function') _dsmSaveAudioProgress(true, false, false);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') _dsmSyncWakeLock();
      else if (typeof _dsmSaveAudioProgress === 'function') _dsmSaveAudioProgress(true, false, true);
    });
    window.addEventListener('pagehide', () => {
      if (typeof _dsmSaveAudioProgress === 'function') _dsmSaveAudioProgress(true, false, true);
    });
    el.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => {
      _dsmMusic.airplayAvailable = !!(e && e.availability === 'available');
      _dsmSyncAirplayUi();
    });
    el.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
      const wasActive = !!_dsmMusic.airplayActive;
      const isNowActive = !!el.webkitCurrentPlaybackTargetIsWireless;
      _dsmMusic.airplayActive = isNowActive;
      _dsmSyncAirplayUi();
      if (isNowActive && !wasActive) {
        _dsmSwitchToAirplayTvStreamIfNeeded();
      }
    });
    el.addEventListener('ended', () => {
      if (typeof _dsmSaveAudioProgress === 'function') _dsmSaveAudioProgress(true, true, false);
      if (_dsmMusic.repeat === 'one') {
        el.currentTime = 0;
        el.play().catch(() => {});
        return;
      }
      if (_dsmMusic.autoNext || _dsmMusic.repeat === 'all') {
        dsmMusicStep(1, false);
      } else {
        _dsmSyncMusicUi();
      }
    });
  }
  return el;
}

function _dsmSyncAirplayUi() {
  const offEl = document.getElementById('dsm-offline-audio');
  const offBtn = document.getElementById('dsm-ipo-airplay');
  if (offBtn) {
    const offAct = Boolean(offEl && offEl.webkitCurrentPlaybackTargetIsWireless);
    offBtn.classList.toggle('airplay-active', offAct);
    offBtn.title = offAct ? 'AirPlay aktiv – Gerät wechseln' : 'Über AirPlay wiedergeben';
  }
}

function _dsmAirplayTvUrl(path, allowCloud = false) {
  const baseName = (path || '').split('\\').pop() || 'track';
  const stem = baseName.replace(/\.[^.]+$/, '') || 'track';
  const rot = _dsmMusic.coverAutoRotate ? '1' : '0';
  const sec = Math.max(3, Math.min(120, Math.round(Number(_dsmMusic.coverRotateSec) || 7)));
  return '/api/airplay-tv/' + encodeURIComponent(stem + '.mp4') + '?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '') + '&rotate=' + rot + '&sec=' + sec;
}

function _dsmPrewarmAirplayTv(path, allowCloud = false) {
  if (!path) return;
  const rot = _dsmMusic.coverAutoRotate ? '1' : '0';
  const sec = Math.max(3, Math.min(120, Math.round(Number(_dsmMusic.coverRotateSec) || 7)));
  fetch('/api/airplay-tv-prepare?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '') + '&rotate=' + rot + '&sec=' + sec).catch(() => {});
}

function _dsmPrewarmNextAirplayTv() {
  if (!_dsmMusic.currentPath) return;
  const list = _dsmGetActiveMusicPlaylist(_dsmMusic.currentPath);
  if (!list || list.length < 2) return;
  const idx = list.findIndex(f => f.path === _dsmMusic.currentPath);
  if (idx < 0) return;
  const nextItem = list[(idx + 1) % list.length];
  if (nextItem && nextItem.path && nextItem.path !== _dsmMusic.currentPath) {
    _dsmPrewarmAirplayTv(nextItem.path, false);
  }
}

function _dsmSwitchToAirplayTvStreamIfNeeded() {
  const el = _dsmAudioEl();
  const path = _dsmMusic.currentPath;
  if (!el || !path) return;
  const curSrc = el.currentSrc || el.src || '';
  // Offline-Blob-Wiedergabe niemals durch Online-TV-Stream überschreiben!
  if (curSrc.startsWith('blob:') || (_dsmIpo && _dsmIpo.open && _dsmIpo.audioUrl)) return;
  if (curSrc.includes('/api/airplay-tv/')) {
    _dsmPrewarmNextAirplayTv();
    return;
  }
  const resumeTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
  const wasPlaying = !el.paused;
  const tvUrl = _dsmAirplayTvUrl(path, !!_dsmMusic.currentAllowCloud);
  showToast('📺 TV-Cover für AirPlay wird geladen…', 'info');
  el.src = tvUrl;
  el.load();
  const onReady = () => {
    el.removeEventListener('loadedmetadata', onReady);
    try {
      if (resumeTime > 1 && Number.isFinite(el.duration) && resumeTime < el.duration - 2) {
        el.currentTime = resumeTime;
      }
    } catch (_) {}
    if (wasPlaying) el.play().catch(() => {});
  };
  el.addEventListener('loadedmetadata', onReady);
  if (wasPlaying) el.play().catch(() => {});
  _dsmPrewarmNextAirplayTv();
}

function _dsmUpdateMediaSession(title, album, coverUrl) {
  if (title) {
    try { document.title = String(title).trim(); } catch (_) {}
  }
  if (!('mediaSession' in navigator)) return;
  try {
    const artwork = coverUrl
      ? [{ src: new URL(coverUrl, window.location.href).href, sizes: '512x512', type: 'image/jpeg' }]
      : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: title || 'Musik',
      artist: album || 'Datei-Suchmaschine Pro',
      album: album || '',
      artwork
    });
    if (!_dsmMusic.mediaSessionBound) {
      _dsmMusic.mediaSessionBound = true;
      const safeHandle = (action, fn) => {
        try { navigator.mediaSession.setActionHandler(action, fn); } catch (_) {}
      };
      const _activeMediaEl = () => {
        const off = document.getElementById('dsm-offline-audio');
        const on = _dsmAudioEl();
        if (typeof _dsmIpo !== 'undefined' && _dsmIpo.open && off) return off;
        if (off && !off.paused && !off.ended) return off;
        if (on && !on.paused && !on.ended) return on;
        if (typeof _dsmIpo !== 'undefined' && _dsmIpo.album && off && off.src && (!on || !on.src)) return off;
        return on || off;
      };
      safeHandle('play', () => { const a = _activeMediaEl(); if (a) a.play().catch(() => {}); });
      safeHandle('pause', () => { const a = _activeMediaEl(); if (a) a.pause(); });
      safeHandle('previoustrack', () => (typeof _dsmIpo !== 'undefined' && _dsmIpo.open ? dsmInPageOfflineStep(-1, true) : dsmMusicStep(-1, true)));
      safeHandle('nexttrack', () => (typeof _dsmIpo !== 'undefined' && _dsmIpo.open ? dsmInPageOfflineStep(1, true) : dsmMusicStep(1, true)));
      safeHandle('seekbackward', () => (typeof _dsmIpo !== 'undefined' && _dsmIpo.open ? dsmInPageOfflineSkip(-10) : dsmMusicSkip(-10)));
      safeHandle('seekforward', () => (typeof _dsmIpo !== 'undefined' && _dsmIpo.open ? dsmInPageOfflineSkip(10) : dsmMusicSkip(10)));
    }
  } catch (_) {}
}

function dsmIsAudioActive() {
  return !!document.getElementById('dsm-mp-card');
}

function _dsmStopCoverTimer() {
  if (_dsmMusic.coverTimer) {
    clearInterval(_dsmMusic.coverTimer);
    _dsmMusic.coverTimer = 0;
  }
}

function _dsmSyncCoverTimer() {
  _dsmStopCoverTimer();
  if (!_dsmMusic.coverAutoRotate || !_dsmMusic.covers || _dsmMusic.covers.length < 2) return;
  const el = document.getElementById('dsm-global-audio');
  if (!el || el.paused || el.ended) return;
  if (!document.getElementById('dsm-mp-card')) return;
  const intervalMs = Math.max(3, Math.min(120, Math.round(Number(_dsmMusic.coverRotateSec) || 7))) * 1000;
  _dsmMusic.coverTimer = setInterval(() => {
    const a = document.getElementById('dsm-global-audio');
    if (!a || a.paused || a.ended || !document.getElementById('dsm-mp-card')) {
      _dsmStopCoverTimer();
      return;
    }
    dsmMusicStepCover(1, false);
  }, intervalMs);
}

function _dsmShowCoverAtIndex(idx) {
  const list = _dsmMusic.covers || [];
  if (!list.length) return;
  const safeIdx = ((idx % list.length) + list.length) % list.length;
  _dsmMusic.coverIdx = safeIdx;
  const item = list[safeIdx];
  const imgEl = document.getElementById('dsm-mp-cover-img');
  const badgeEl = document.getElementById('dsm-mp-cover-pos');
  if (badgeEl) {
    badgeEl.textContent = `${safeIdx + 1} / ${list.length}`;
    badgeEl.title = item.label || '';
  }
  if (!imgEl) return;
  // Vorladen + weiches Überblenden ohne Größen-Zuckeln
  const pre = new Image();
  pre.src = item.url;
  const applySwap = () => {
    const liveImg = document.getElementById('dsm-mp-cover-img');
    if (!liveImg || _dsmMusic.coverIdx !== safeIdx) return;
    liveImg.style.opacity = '0.25';
    setTimeout(() => {
      const cur = document.getElementById('dsm-mp-cover-img');
      if (!cur || _dsmMusic.coverIdx !== safeIdx) return;
      cur.src = item.url;
      cur.title = item.label || 'Cover';
      cur.style.opacity = '1';
    }, 110);
  };
  if (typeof pre.decode === 'function') {
    pre.decode().then(applySwap).catch(applySwap);
  } else {
    pre.onload = applySwap;
    pre.onerror = applySwap;
  }
}

function dsmMusicStepCover(delta, resetTimer = true) {
  const list = _dsmMusic.covers || [];
  if (list.length < 2) return;
  _dsmShowCoverAtIndex(_dsmMusic.coverIdx + delta);
  if (resetTimer) _dsmSyncCoverTimer();
}

function dsmMusicToggleCoverRotate() {
  _dsmMusic.coverAutoRotate = !_dsmMusic.coverAutoRotate;
  const b = document.getElementById('dsm-mp-cover-rot');
  if (b) {
    b.classList.toggle('on', _dsmMusic.coverAutoRotate);
    b.classList.toggle('off', !_dsmMusic.coverAutoRotate);
    b.textContent = '🖼 Cover';
  }
  _dsmSyncCoverTimer();
  // Laufenden Song auf Desktop/TV NICHT unterbrechen oder neu starten –
  // neuer Cover-Wechsel-Status greift lokal sofort und am TV automatisch ab dem nächsten Titel.
}

async function _dsmSyncWakeLock() {
  if (!('wakeLock' in navigator) || typeof navigator.wakeLock.request !== 'function') return;
  const el = document.getElementById('dsm-global-audio');
  const playing = Boolean(el && !el.paused && !el.ended && _dsmMusic.currentPath);
  const shouldHold = Boolean(_dsmMusic.keepAwake && playing && document.visibilityState === 'visible');
  if (shouldHold) {
    if (_dsmMusic.wakeLockSentinel && !_dsmMusic.wakeLockSentinel.released) return;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      _dsmMusic.wakeLockSentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (_dsmMusic.wakeLockSentinel === sentinel) _dsmMusic.wakeLockSentinel = null;
      });
    } catch (_) {}
  } else if (_dsmMusic.wakeLockSentinel) {
    try { await _dsmMusic.wakeLockSentinel.release(); } catch (_) {}
    _dsmMusic.wakeLockSentinel = null;
  }
}

function dsmMusicToggleKeepAwake() {
  if (!('wakeLock' in navigator) || typeof navigator.wakeLock.request !== 'function') return;
  _dsmMusic.keepAwake = !_dsmMusic.keepAwake;
  try { localStorage.setItem('dsm_music_wakelock', _dsmMusic.keepAwake ? '1' : '0'); } catch (_) {}
  const b = document.getElementById('dsm-mp-wakelock');
  if (b) {
    b.classList.toggle('on', _dsmMusic.keepAwake);
    b.textContent = `☀️ Wach: ${_dsmMusic.keepAwake ? 'An' : 'Aus'}`;
  }
  _dsmSyncWakeLock();
}

const _DSM_CLIENT_ID = (() => {
  try {
    let cid = sessionStorage.getItem('dsm_tv_client_id');
    if (!cid) {
      cid = 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem('dsm_tv_client_id', cid);
    }
    return cid;
  } catch (_) {
    return 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }
})();

function _dsmGetClientName() {
  try {
    if (typeof isRemoteClient === 'function' && !isRemoteClient()) return 'PC';
    const ua = navigator.userAgent || '';
    if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/iPhone|iPod/i.test(ua)) return 'iPhone';
    if (/Android/i.test(ua)) return 'Android';
  } catch (_) {}
  return 'Browser';
}

function _dsmReleaseAudioTvOnTakeover(masterName = '') {
  if (!_dsmIsDlnaActive()) return;
  _dsmStopDlnaPoll();
  _dsmMusic.dlnaDevice = null;
  _dsmMusic.dlnaState = 'STOPPED';
  _dsmMusic.dlnaSawPlaying = false;
  _dsmMusic.dlnaPlayPending = false;
  _dsmSyncDlnaUi();
  _dsmSyncMusicUi();
  const who = (masterName || '').trim() || 'einem anderen Gerät';
  showToast(`📺 Wiedergabe wurde von ${who} übernommen`, 'info');
}

function _dsmAudioDlnaControl(payload) {
  if (!_dsmIsDlnaActive()) return;
  return fetch('/api/dlna/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, client_id: _DSM_CLIENT_ID }),
  })
    .then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (r && r.status === 409) {
        if (d && d.takeover) _dsmReleaseAudioTvOnTakeover(d.master_client_name);
        return;
      }
      if (d && d.mode === 'restart_at') {
        _dsmMusic.seekHoldUntil = Date.now() + 4000;
      }
    })
    .catch(() => {});
}

function _dsmIsDlnaActive() {
  return Boolean(_dsmMusic.dlnaDevice && _dsmMusic.dlnaDevice.id);
}

function _dsmStopDlnaPoll() {
  if (_dsmMusic.dlnaPollTimer) {
    clearInterval(_dsmMusic.dlnaPollTimer);
    _dsmMusic.dlnaPollTimer = 0;
  }
}

function _dsmStartDlnaPoll() {
  _dsmStopDlnaPoll();
  if (!_dsmIsDlnaActive()) return;
  _dsmMusic.dlnaPollTimer = setInterval(async () => {
    if (!_dsmIsDlnaActive()) { _dsmStopDlnaPoll(); return; }
    if (_dsmMusic.dlnaPlayPending) return;
    try {
      const r = await fetch(
        '/api/dlna/status?device_id=' + encodeURIComponent(_dsmMusic.dlnaDevice.id)
        + '&client_id=' + encodeURIComponent(_DSM_CLIENT_ID)
      );
      if (!r || !r.ok) return;
      const d = await r.json();
      if (!d || !d.ok || !_dsmIsDlnaActive()) return;
      if (d.takeover) {
        _dsmReleaseAudioTvOnTakeover(d.master_client_name);
        return;
      }
      const prevState = _dsmMusic.dlnaState;
      _dsmMusic.dlnaState = d.state || 'STOPPED';
      _dsmMusic.dlnaPos = Number(d.position || 0);
      if (Number(d.duration || 0) > 0) _dsmMusic.dlnaDur = Number(d.duration);
      if (typeof d.volume === 'number') _dsmMusic.dlnaVol = d.volume;
      if (_dsmMusic.dlnaState === 'PLAYING') {
        _dsmMusic.dlnaSawPlaying = true;
        if (typeof _dsmSaveAudioProgress === 'function') _dsmSaveAudioProgress(false, false, false);
      }
      _dsmSyncMusicUi();
      // Titelende auf dem TV erkannt -> automatisch zum nächsten Lied (Auto-Weiter / Repeat)!
      if (_dsmMusic.dlnaSawPlaying && (_dsmMusic.dlnaState === 'STOPPED' || _dsmMusic.dlnaState === 'NO_MEDIA_PRESENT') && prevState !== 'STOPPED') {
        _dsmMusic.dlnaSawPlaying = false;
        if (_dsmMusic.repeat === 'one' && _dsmMusic.currentPath) {
          _dsmDlnaPlayPath(_dsmMusic.currentPath, !!_dsmMusic.currentAllowCloud, 0);
        } else if (_dsmMusic.autoNext || _dsmMusic.repeat === 'all') {
          dsmMusicStep(1, false);
        }
      }
    } catch (_) {}
  }, 1500);
}

async function _dsmDlnaPlayPath(path, allowCloud = false, seekSec = 0) {
  if (!_dsmIsDlnaActive() || !path) return false;
  const el = document.getElementById('dsm-global-audio');
  if (el) { try { el.pause(); } catch (_) {} }
  _dsmMusic.dlnaSawPlaying = false;
  _dsmMusic.dlnaState = 'TRANSITIONING';
  _dsmMusic.dlnaPos = seekSec || 0;
  const playSeq = (_dsmMusic.dlnaPlaySeq = (_dsmMusic.dlnaPlaySeq || 0) + 1);
  _dsmMusic.dlnaPlayPending = true;
  _dsmSyncMusicUi();
  _dsmSyncDlnaUi();
  try {
    const r = await fetch('/api/dlna/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id: _dsmMusic.dlnaDevice.id,
        path,
        allow_cloud: !!allowCloud,
        seek_sec: seekSec || 0,
        rotate_covers: Boolean(_dsmMusic.coverAutoRotate),
        cover_rotate_sec: Math.max(3, Math.min(120, Math.round(Number(_dsmMusic.coverRotateSec) || 7))),
        play_seq: playSeq,
        client_id: _DSM_CLIENT_ID,
        client_name: _dsmGetClientName(),
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (d && d.superseded) {
      if (d.master_client_id && d.master_client_id !== _DSM_CLIENT_ID) {
        _dsmReleaseAudioTvOnTakeover(d.master_client_name);
      }
      return false;
    }
    if (playSeq !== _dsmMusic.dlnaPlaySeq) {
      return false;
    }
    if (r.status === 401 && d && d.pairing_required && _dsmMusic.dlnaDevice) {
      const pid = _dsmMusic.dlnaDevice.id;
      const pname = _dsmMusic.dlnaDevice.name || 'Apple TV';
      dsmOpenAtvPairModal(pid, pname, () => _dsmDlnaPlayPath(path, allowCloud, seekSec));
      return false;
    }
    if (!r.ok || !d.ok) {
      showToast('📺 TV-Wiedergabe fehlgeschlagen: ' + (d.error || 'Gerät nicht erreichbar'), 'error');
      return false;
    }
    _dsmMusic.dlnaState = 'PLAYING';
    _dsmMusic.dlnaSawPlaying = true;
    _dsmMusic.dlnaPlayPending = false;
    _dsmStartDlnaPoll();
    if (_dsmMusic.dlnaDevice && _dsmMusic.dlnaDevice.protocol !== 'cast') {
      _dsmPrewarmNextAirplayTv();
    }
    _dsmSyncMusicUi();
    _dsmSyncDlnaUi();
    return true;
  } catch (e) {
    showToast('📺 TV-Verbindungsfehler', 'error');
    return false;
  } finally {
    if (playSeq === _dsmMusic.dlnaPlaySeq) _dsmMusic.dlnaPlayPending = false;
  }
}

function _dsmSyncDlnaUi() {
  const btn = document.getElementById('dsm-mp-dlna-btn');
  if (!btn) return;
  const active = _dsmIsDlnaActive();
  const isSpeaker = active && _dsmMusic.dlnaDevice && _dsmMusic.dlnaDevice.kind === 'speaker';
  btn.classList.toggle('airplay-active', active);
  const iconEl = btn.querySelector('i');
  if (iconEl) iconEl.className = `fa-solid ${isSpeaker ? 'fa-volume-high' : 'fa-tv'} text-[11px]`;
  const labelSpan = btn.querySelector('.dsm-dlna-label');
  if (labelSpan) labelSpan.textContent = active ? (_dsmMusic.dlnaDevice.name || 'TV') : 'TV';
  btn.title = active
    ? `Wiedergabe läuft auf ${_dsmMusic.dlnaDevice.name} – klicken zum Wechseln/Beenden`
    : 'Direkt an Samsung QLED (TV mit 1080p-Cover) oder Q-Series Soundbar (Google Cast) senden';
}

function _dsmLocalDeviceLabel() {
  const n = (typeof _dsmGetClientName === 'function') ? String(_dsmGetClientName() || '') : '';
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
  if (/iPhone/i.test(n) || /iPhone/i.test(ua)) return { txt: 'dieses iPhone', icon: 'fa-mobile-screen' };
  if (/iPad/i.test(n) || /iPad/i.test(ua) || (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return { txt: 'dieses iPad', icon: 'fa-tablet-screen-button' };
  }
  if (/Android/i.test(ua)) return { txt: 'dieses Handy', icon: 'fa-mobile-screen' };
  if (/PC|Windows|Desktop/i.test(n)) return { txt: 'diesen PC', icon: 'fa-desktop' };
  return { txt: 'dieses Gerät', icon: 'fa-mobile-screen' };
}

function _dsmRenderDlnaList(loading = false) {
  const listEl = document.getElementById('dsm-dlna-list');
  if (!listEl) return;
  const devs = Array.isArray(_dsmMusic.dlnaDevices) ? _dsmMusic.dlnaDevices : [];
  let html = '';
  if (_dsmIsDlnaActive()) {
    const dev = _dsmLocalDeviceLabel();
    html += `<button type="button" class="dsm-dlna-item is-stop" onclick="dsmDisconnectDlna()"><i class="fa-solid ${dev.icon}"></i><span>↩ Zurück auf ${dev.txt}</span></button>`;
  }
  if (!devs.length) {
    html += loading
      ? '<div class="dsm-dlna-empty"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Suche Geräte…</div>'
      : '<div class="dsm-dlna-empty">Kein TV / keine Soundbar gefunden.<br>Gerät eingeschaltet &amp; im selben WLAN?</div>';
  } else {
    html += devs.map(dev => {
      const isCur = _dsmIsDlnaActive() && _dsmMusic.dlnaDevice.id === dev.id;
      const isSpk = dev.kind === 'speaker';
      const isAtv = dev.protocol === 'airplay';
      const iconHtml = isSpk
        ? '<i class="fa-solid fa-volume-high"></i>'
        : (isAtv ? '<i class="fa-brands fa-apple"></i>' : '<i class="fa-solid fa-tv"></i>');
      const protoTag = isSpk ? 'Soundbar' : (isAtv ? 'Apple TV' : 'TV');
      const rightBadge = isCur
        ? '<i class="fa-solid fa-check text-blue-500"></i>'
        : (dev.needs_pairing ? '<span class="dsm-dlna-pin-badge">PIN koppeln</span>' : '');
      return `<button type="button" class="dsm-dlna-item ${isCur ? 'is-active' : ''}" onclick="dsmSelectDlnaDevice('${escapeJs(dev.id)}')">
        ${iconHtml}
        <div class="dsm-dlna-item-txt">
          <div class="dsm-dlna-item-name">${escapeHtml(dev.name)}</div>
          <div class="dsm-dlna-item-sub">${escapeHtml(dev.ip || '')}${dev.model ? ' · ' + escapeHtml(dev.model) : ''} · ${protoTag}</div>
        </div>
        ${rightBadge}
      </button>`;
    }).join('');
  }
  listEl.innerHTML = html;
}

async function dsmToggleDlnaMenu(ev) {
  if (ev) ev.stopPropagation();
  const existing = document.getElementById('dsm-dlna-popover');
  if (existing) { existing.remove(); return; }

  const btn = document.getElementById('dsm-mp-dlna-btn');
  if (!btn) return;
  const pop = document.createElement('div');
  pop.id = 'dsm-dlna-popover';
  pop.className = 'dsm-dlna-popover';
  pop.onclick = (e) => e.stopPropagation();
  pop.innerHTML = `<div class="dsm-dlna-hdr"><span aria-hidden="true"></span><span class="dsm-dlna-hdr-title">📺 TV &amp; Soundbar</span><button type="button" onclick="dsmRefreshDlnaDevices(true)" title="Neu suchen"><i class="fa-solid fa-arrows-rotate"></i></button></div><div id="dsm-dlna-list" class="dsm-dlna-list"></div>`;
  document.body.appendChild(pop);

  const hasCache = Array.isArray(_dsmMusic.dlnaDevices) && _dsmMusic.dlnaDevices.length > 0;
  _dsmRenderDlnaList(!hasCache);

  const rect = btn.getBoundingClientRect();
  const popW = Math.min(312, window.innerWidth - 20);
  const left = window.innerWidth <= 640
    ? Math.round((window.innerWidth - popW) / 2)
    : Math.max(10, Math.min(window.innerWidth - popW - 10, rect.left + rect.width / 2 - popW / 2));
  pop.style.left = left + 'px';
  pop.style.width = popW + 'px';
  if (rect.top > 240) {
    pop.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
  } else {
    pop.style.top = (rect.bottom + 8) + 'px';
  }

  const closeHandler = () => {
    const p = document.getElementById('dsm-dlna-popover');
    if (p) p.remove();
    document.removeEventListener('click', closeHandler);
  };
  setTimeout(() => document.addEventListener('click', closeHandler), 20);

  dsmRefreshDlnaDevices(false);
}

async function dsmRefreshDlnaDevices(force = true) {
  if (force) _dsmRenderDlnaList(true);
  try {
    const r = await fetch('/api/dlna/devices' + (force ? '?refresh=1' : ''));
    const d = await r.json();
    const list = (d && Array.isArray(d.devices)) ? d.devices : [];
    if (_dsmIsDlnaActive() && !list.some(x => x && x.id === _dsmMusic.dlnaDevice.id)) {
      list.unshift(_dsmMusic.dlnaDevice);
    }
    _dsmMusic.dlnaDevices = list;
  } catch (_) {
    if (force) _dsmMusic.dlnaDevices = _dsmIsDlnaActive() ? [_dsmMusic.dlnaDevice] : [];
  }
  _dsmRenderDlnaList(false);
}

async function dsmSelectDlnaDevice(devId) {
  const dev = (_dsmMusic.dlnaDevices || []).find(x => x.id === devId);
  const pop = document.getElementById('dsm-dlna-popover');
  if (pop) pop.remove();
  if (!dev) return;
  if (dev.needs_pairing) {
    dsmOpenAtvPairModal(dev.id, dev.name, () => {
      dev.needs_pairing = false;
      dev.paired = true;
      dsmSelectDlnaDevice(dev.id);
    });
    return;
  }
  const prevDev = _dsmMusic.dlnaDevice;
  const el = document.getElementById('dsm-global-audio');
  const resumeSec = _dsmIsDlnaActive() ? (_dsmMusic.dlnaPos || 0) : ((el && Number.isFinite(el.currentTime)) ? el.currentTime : 0);
  if (prevDev && prevDev.id && prevDev.id !== dev.id) {
    fetch('/api/dlna/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: prevDev.id, action: 'stop', client_id: _DSM_CLIENT_ID }),
    }).catch(() => {});
  }
  _dsmMusic.dlnaDevice = dev;
  _dsmSyncDlnaUi();
  showToast(
    dev.kind === 'speaker'
      ? `🔊 Sende Musik an ${dev.name}…`
      : `📺 Sende mit 1080p-Cover an ${dev.name}…`,
    'info'
  );
  if (_dsmMusic.currentPath) {
    await _dsmDlnaPlayPath(_dsmMusic.currentPath, !!_dsmMusic.currentAllowCloud, resumeSec);
  }
}

async function dsmDisconnectDlna(silent = false) {
  const pop = document.getElementById('dsm-dlna-popover');
  if (pop) pop.remove();
  const prevDev = _dsmMusic.dlnaDevice;
  const resumePos = Number(_dsmMusic.dlnaPos || 0);
  const wasPlaying = _dsmMusic.dlnaState === 'PLAYING';
  const curPath = _dsmMusic.currentPath || '';
  const allowCloud = Boolean(_dsmMusic.currentAllowCloud);
  _dsmStopDlnaPoll();
  clearTimeout(_dsmMusic._dlnaSkipTimer);
  _dsmMusic._dlnaSkipTimer = 0;
  _dsmMusic.dlnaDevice = null;
  _dsmMusic.dlnaState = 'STOPPED';
  _dsmMusic.dlnaSawPlaying = false;
  _dsmSyncDlnaUi();
  _dsmSyncMusicUi();
  if (prevDev && prevDev.id) {
    fetch('/api/dlna/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: prevDev.id, action: 'stop', client_id: _DSM_CLIENT_ID }),
    }).catch(() => {});
  }
  const audioEl = _dsmAudioEl();
  if (!silent && curPath && audioEl) {
    const rawName = curPath.split(/[\\/]/).pop() || 'track.mp3';
    const localUrl = '/api/media/' + encodeURIComponent(rawName) + '?path=' + encodeURIComponent(curPath) + (allowCloud ? '&allow_cloud=1' : '');
    const applyResume = () => {
      if (resumePos > 1 && Number.isFinite(audioEl.duration) && resumePos < audioEl.duration - 1) {
        try { audioEl.currentTime = resumePos; } catch (_) {}
      }
      if (wasPlaying) audioEl.play().catch(() => {});
      _dsmSyncMusicUi();
    };
    const sameSrc = audioEl.getAttribute('src') === localUrl;
    if (!sameSrc) {
      audioEl.addEventListener('loadedmetadata', applyResume, { once: true });
      audioEl.src = localUrl;
      audioEl.load();
    } else if (audioEl.readyState >= 1) {
      applyResume();
    } else {
      audioEl.addEventListener('loadedmetadata', applyResume, { once: true });
    }
    const devLbl = _dsmLocalDeviceLabel();
    const posTxt = resumePos > 1 ? ` ab ${_dsmFmtSec(resumePos)}` : '';
    showToast(`📱 Weiter auf ${devLbl.txt}${posTxt}`, 'info');
  } else if (!silent && prevDev && prevDev.id) {
    showToast(`Wiedergabe auf ${prevDev.name} beendet`, 'info');
  }
}

function dsmMusicStop() {
  _dsmStopCoverTimer();
  if (_dsmIsDlnaActive()) {
    dsmDisconnectDlna(true);
  }
  const el = document.getElementById('dsm-global-audio');
  if (el) {
    try { el.pause(); } catch (_) {}
  }
  _dsmMusic.currentPath = '';
  _dsmMusic.currentTitle = '';
  _dsmMusic.currentAlbum = '';
  _dsmMusic.currentCoverUrl = '';
  _dsmMusic.covers = [];
  _dsmMusic.coverIdx = 0;
  _dsmSyncWakeLock();
  _dsmSyncMiniPlayer();
}

function _dsmSyncMiniPlayer() {
  const bar = document.getElementById('dsm-mini-player');
  if (!bar) return;
  const el = document.getElementById('dsm-global-audio');
  const hasTrack = Boolean(_dsmMusic.currentPath && el && (el.src || el.currentSrc));
  const hasPhotoCast = Boolean(
    typeof _dsmPhotoCast !== 'undefined' &&
    (_dsmPhotoCast.airplayActive || _dsmPhotoCast.dlnaDevice) &&
    (_dsmPhotoCast.airplayPath || _dsmPhotoCast.dlnaPath || _dsmPhotoCast.curPath)
  );
  const mode = (!state.previewVisible && hasTrack) ? 'audio' : ((!state.previewVisible && hasPhotoCast) ? 'photo' : '');
  const showMini = Boolean(mode);
  bar.dataset.mode = mode;
  bar.classList.toggle('hidden', !showMini);
  document.body.classList.toggle('has-mini-player', showMini);
  if (!showMini) return;

  const titleEl = document.getElementById('dsm-mini-title');
  const subEl = document.getElementById('dsm-mini-sub');
  const covEl = document.getElementById('dsm-mini-cover');
  const playBtn = document.getElementById('dsm-mini-play');
  const fillEl = document.getElementById('dsm-mini-prog-fill');
  const apBtn = document.getElementById('dsm-mini-airplay');
  bar.querySelectorAll('.dsm-mini-audio-only').forEach(b => b.classList.toggle('hidden', mode !== 'audio'));

  if (mode === 'photo') {
    const pPath = _dsmPhotoCast.airplayPath || _dsmPhotoCast.dlnaPath || _dsmPhotoCast.curPath || '';
    const pName = (String(pPath).split(/[\\/]/).pop() || 'Foto').replace(/\.[^.]+$/, '');
    if (titleEl) titleEl.textContent = pName;
    if (subEl) {
      subEl.textContent = _dsmPhotoCast.dlnaDevice
        ? `📺 ${_dsmPhotoCast.dlnaDevice.name} · aktiv`
        : '🟢 AirPlay aktiv · bleibt verbunden';
    }
    if (covEl && pPath) {
      const wantSrc = '/api/preview?path=' + encodeURIComponent(pPath) + (_dsmPhotoCast.curAllowCloud ? '&allow_cloud=1' : '');
      if (covEl.dataset.srcPath !== wantSrc) {
        covEl.dataset.srcPath = wantSrc;
        covEl.src = wantSrc;
      }
    }
    if (apBtn) apBtn.classList.toggle('hidden', !_dsmPhotoCast.airplayActive);
    if (fillEl) fillEl.style.width = '100%';
    return;
  }

  if (apBtn) apBtn.classList.add('hidden');
  if (titleEl) titleEl.textContent = _dsmMusic.currentTitle || _dsmMusic.currentPath.split('\\').pop() || 'Musik';
  if (subEl) {
    subEl.textContent = _dsmIsDlnaActive()
      ? `${_dsmMusic.dlnaDevice.kind === 'speaker' ? '🔊' : '📺'} ${_dsmMusic.dlnaDevice.name}${_dsmMusic.currentAlbum ? ' · ' + _dsmMusic.currentAlbum : ''}`
      : (_dsmMusic.currentAlbum || '');
  }
  if (covEl) {
    const wantSrc = _dsmMusic.currentCoverUrl || _dsmCoverUrl('api/audio-cover', _dsmMusic.currentPath);
    if (covEl.dataset.srcPath !== wantSrc) {
      covEl.dataset.srcPath = wantSrc;
      covEl.src = wantSrc;
    }
  }
  const playing = _dsmIsDlnaActive()
    ? (_dsmMusic.dlnaState === 'PLAYING' || _dsmMusic.dlnaState === 'TRANSITIONING')
    : (!el.paused && !el.ended);
  if (playBtn) {
    playBtn.innerHTML = playing
      ? '<i class="fa-solid fa-pause"></i>'
      : '<i class="fa-solid fa-play" style="margin-left:2px;"></i>';
  }
  if (fillEl) {
    const dur = _dsmIsDlnaActive()
      ? (_dsmMusic.dlnaDur || (Number.isFinite(el.duration) ? el.duration : 0))
      : (Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0);
    const cur = _dsmIsDlnaActive()
      ? _dsmMusic.dlnaPos
      : (Number.isFinite(el.currentTime) ? el.currentTime : 0);
    const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
    fillEl.style.width = pct.toFixed(1) + '%';
  }
}

function dsmMiniPlayerReopen() {
  const bar = document.getElementById('dsm-mini-player');
  if (bar && bar.dataset.mode === 'photo') {
    dsmReopenPhotoCast();
    return;
  }
  dsmReopenPlayingAudio();
}

function dsmMiniPlayerStop() {
  const bar = document.getElementById('dsm-mini-player');
  if (bar && bar.dataset.mode === 'photo') {
    dsmStopPhotoCast(false);
    return;
  }
  dsmMusicStop();
}

function dsmReopenPhotoCast() {
  if (typeof _dsmPhotoCast === 'undefined') return;
  const path = _dsmPhotoCast.airplayPath || _dsmPhotoCast.dlnaPath || _dsmPhotoCast.curPath;
  if (!path) return;
  const fileObj = (state.currentFiles || []).find(f => f.path === path)
    || { path, name: path.split(/[\\/]/).pop() || path, ext: (path.split('.').pop() || 'JPG').toUpperCase(), category: 'image' };
  state.activePreviewPath = path;
  if (!state.previewVisible) {
    state.previewVisible = true;
    const pane = document.getElementById('preview-pane');
    const splitter = document.getElementById('preview-splitter');
    const btn = document.getElementById('btn-toggle-preview');
    if (pane) pane.classList.remove('hidden');
    if (splitter) splitter.classList.remove('hidden');
    if (btn) btn.classList.add('active');
    _initPreviewSplitter();
    _applySavedPreviewPaneWidth();
    _dsmSyncMiniPlayer();
  }
  loadPreviewPaneForPath(path, fileObj, _dsmPhotoCast.curAllowCloud ? { allowCloud: true } : null);
}

function dsmReopenPlayingAudio() {
  const path = _dsmMusic.currentPath;
  if (!path) return;
  const fileObj = (_dsmMusic.playlist || []).find(f => f.path === path)
    || (state.currentFiles || []).find(f => f.path === path)
    || { path, name: path.split('\\').pop() || path, ext: (path.split('.').pop() || 'MP3').toUpperCase(), category: 'audio' };
  state.activePreviewPath = path;
  if (!state.previewVisible) {
    state.previewVisible = true;
    const pane = document.getElementById('preview-pane');
    const splitter = document.getElementById('preview-splitter');
    const btn = document.getElementById('btn-toggle-preview');
    if (pane) pane.classList.remove('hidden');
    if (splitter) splitter.classList.remove('hidden');
    if (btn) btn.classList.add('active');
    _initPreviewSplitter();
    _applySavedPreviewPaneWidth();
    _dsmSyncMiniPlayer();
  }
  loadPreviewPaneForPath(path, fileObj, _dsmMusic.currentAllowCloud ? { allowCloud: true } : null);
}

function _dsmCleanTrackTitle(rawName) {
  const base = String(rawName || '').replace(/\.[^.]+$/, '').trim();
  const stripped = base.replace(/^\d{1,3}(?:\.\s*|\s+[-–]\s+|\s*[-–_]\s*(?=[A-Za-z0-9ÄÖÜäöüß]))/, '').trim();
  return stripped || base;
}

function _dsmPlayBackgroundAudioItem(fileObj) {
  const el = _dsmAudioEl();
  if (!el || !fileObj || !fileObj.path) return;
  const path = fileObj.path;
  const rawName = fileObj.name || path.split('\\').pop() || 'track.mp3';
  const cleanTitle = _dsmCleanTrackTitle(rawName);
  const rawFolderName = _dsmDirOf(fileObj).split('\\').filter(Boolean).pop() || '';
  const folderName = typeof _dsmCleanAlbumTitle === 'function' ? _dsmCleanAlbumTitle(rawFolderName) : rawFolderName;
  const useAirplayTv = !!(el.webkitCurrentPlaybackTargetIsWireless) || !!_dsmMusic.airplayActive;
  const streamUrl = useAirplayTv
    ? _dsmAirplayTvUrl(path, false)
    : ('/api/media/' + encodeURIComponent(rawName) + '?path=' + encodeURIComponent(path));
  _dsmMusic.currentPath = path;
  _dsmMusic.currentTitle = cleanTitle;
  _dsmMusic.currentAlbum = folderName;
  _dsmMusic.currentCoverUrl = _dsmCoverUrl('api/audio-cover', path);
  _dsmMusic.currentAllowCloud = false;
  state.activePreviewPath = path;
  if (_dsmIsDlnaActive()) {
    _dsmDlnaPlayPath(path, false, 0);
  } else {
    el.src = streamUrl;
    el.load();
    el.play().catch(() => {});
    if (useAirplayTv) _dsmPrewarmNextAirplayTv();
  }
  _dsmUpdateMediaSession(cleanTitle, folderName, _dsmMusic.currentCoverUrl);
  // Kachel-/Tabellen-Markierung synchronisieren
  const displayList = (typeof dsmGetDisplayRows === 'function') ? dsmGetDisplayRows() : state.currentFiles;
  const rows = document.querySelectorAll('#results-tbody tr.result-row');
  const tiles = document.querySelectorAll('#view-grid-wrapper .dsm-cover-tile');
  displayList.forEach((f, idx) => {
    if (rows[idx]) rows[idx].classList.toggle('active-preview-row', f.path === path);
    if (tiles[idx]) tiles[idx].classList.toggle('is-active', f.path === path);
  });
  _dsmSyncMiniPlayer();
}

function _dsmFmtSec(s) {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

function _dsmSyncMusicUi() {
  const el = document.getElementById('dsm-global-audio');
  if (!el) return;
  _dsmSyncMiniPlayer();
  if (!document.getElementById('dsm-mp-card')) return;
  const dlnaOn = _dsmIsDlnaActive();
  const playing = dlnaOn
    ? (_dsmMusic.dlnaState === 'PLAYING' || _dsmMusic.dlnaState === 'TRANSITIONING')
    : (!el.paused && !el.ended);
  const playBtn = document.getElementById('dsm-mp-play');
  if (playBtn) {
    playBtn.innerHTML = playing
      ? '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>'
      : '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.86-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14z"/></svg>';
  }
  const songPill = document.getElementById('dsm-mp-title');
  if (songPill) {
    const baseSong = songPill.dataset.cleanSong || songPill.textContent.replace(/^♪\s*/, '');
    const nextTxt = playing ? ('♪ ' + baseSong) : baseSong;
    if (songPill.textContent !== nextTxt) songPill.textContent = nextTxt;
    songPill.classList.toggle('is-playing-song', !!playing);
  }
  const dur = dlnaOn
    ? (_dsmMusic.dlnaDur || (Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0))
    : (Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0);
  const cur = dlnaOn
    ? _dsmMusic.dlnaPos
    : (Number.isFinite(el.currentTime) ? el.currentTime : 0);
  const seek = document.getElementById('dsm-mp-seek');
  const isSeekingNow = Boolean(_dsmMusic.seeking) || (Number(_dsmMusic.seekHoldUntil || 0) > Date.now());
  if (seek && dur > 0 && !isSeekingNow) seek.value = Math.round((cur / dur) * 1000);
  const cEl = document.getElementById('dsm-mp-cur');
  const dEl = document.getElementById('dsm-mp-dur');
  if (cEl && !isSeekingNow) cEl.textContent = _dsmFmtSec(cur);
  if (dEl) dEl.textContent = dur > 0 ? _dsmFmtSec(dur) : '--:--';
  const volEl = document.getElementById('dsm-mp-vol');
  if (volEl && dlnaOn && typeof _dsmMusic.dlnaVol === 'number' && document.activeElement !== volEl) {
    volEl.value = String(_dsmMusic.dlnaVol);
  }

  // Ersatz-GIF animiert bei Play, Standbild-Canvas bei Pause!
  const gifImg = document.getElementById('dsm-mp-gif-img');
  const gifCvs = document.getElementById('dsm-mp-gif-still');
  if (gifImg && gifCvs) {
    if (playing) {
      gifImg.style.display = 'block';
      gifCvs.style.display = 'none';
    } else if (gifImg.complete && gifImg.naturalWidth > 0) {
      try {
        gifCvs.width = gifImg.naturalWidth;
        gifCvs.height = gifImg.naturalHeight;
        gifCvs.getContext('2d').drawImage(gifImg, 0, 0);
        gifImg.style.display = 'none';
        gifCvs.style.display = 'block';
      } catch (_) {}
    }
  }
}

function dsmRenderAudioPreview(stage, path, fileObj, reqSeq, allowCloud = false) {
  const audioEl = _dsmAudioEl();
  const rawName = (fileObj && fileObj.name) || path.split('\\').pop() || 'track.mp3';
  const useAirplayTv = !!(audioEl && audioEl.webkitCurrentPlaybackTargetIsWireless) || !!_dsmMusic.airplayActive;
  const streamUrl = useAirplayTv
    ? _dsmAirplayTvUrl(path, allowCloud)
    : ('/api/media/' + encodeURIComponent(rawName) + '?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : ''));
  const autoPlay = _dsmMusic.autoPlayPending;
  _dsmMusic.autoPlayPending = false;
  if (audioEl) {
    if (_dsmMusic.currentPath !== path) {
      _dsmMusic.currentPath = path;
      if (_dsmMusic.currentPath && _dsmMusic.currentPath !== path && typeof _dsmSaveAudioProgress === 'function') {
        _dsmSaveAudioProgress(true, false, false);
      }
      _dsmMusic.currentAllowCloud = !!allowCloud;
      _dsmMusic._pendingResumeSec = 0;
      _dsmMusic._pendingResumeDevice = '';
      _dsmMusic._resumeAppliedPath = '';
      if (_dsmIsDlnaActive()) {
        try { audioEl.pause(); } catch (_) {}
        _dsmDlnaPlayPath(path, !!allowCloud, 0);
      } else {
        try { document.getElementById('dsm-offline-audio')?.pause(); } catch (_) {}
        audioEl.src = streamUrl;
        audioEl.load();
        if (autoPlay) audioEl.play().catch(() => {});
        if (useAirplayTv) _dsmPrewarmNextAirplayTv();
      }
    } else if (autoPlay) {
      if (_dsmIsDlnaActive()) {
        _dsmDlnaPlayPath(path, !!allowCloud, 0);
      } else if (audioEl.paused) {
        try { document.getElementById('dsm-offline-audio')?.pause(); } catch (_) {}
        audioEl.play().catch(() => {});
      }
    }
  }

  const audioList = _dsmGetActiveMusicPlaylist(path);
  const trackIdx = audioList.findIndex(f => f.path === path);
  const trackCounterText = (trackIdx >= 0 && audioList.length > 0)
    ? `Titel ${trackIdx + 1} / ${audioList.length}`
    : (audioList.length > 0 ? `Titel 1 / ${audioList.length}` : 'Titel 1 / 1');
  const cleanTitle = _dsmCleanTrackTitle(rawName);
  const rawFolderName = _dsmDirOf(fileObj || { path }).split('\\').filter(Boolean).pop() || '';
  const folderName = typeof _dsmCleanAlbumTitle === 'function' ? _dsmCleanAlbumTitle(rawFolderName) : rawFolderName;
  const bandAlbum = folderName
    ? (typeof _dsmIpoSplitBandAndAlbum === 'function' ? _dsmIpoSplitBandAndAlbum(folderName) : { band: folderName, album: '' })
    : { band: '', album: '' };
  const formattedSong = (typeof _dsmFormatTwoLineOfflineTitle === 'function')
    ? _dsmFormatTwoLineOfflineTitle(cleanTitle, folderName || '')
    : cleanTitle;
  const isPlayingNow = _dsmIsDlnaActive()
    ? (_dsmMusic.dlnaState === 'PLAYING' || _dsmMusic.dlnaState === 'TRANSITIONING')
    : Boolean(autoPlay || (audioEl && !audioEl.paused && !audioEl.ended));
  const bandTxt = bandAlbum.band || '';
  const bandLenCls = bandTxt.length > 42 ? ' is-xlong' : (bandTxt.length > 24 ? ' is-long' : '');
  const pillDisplayTxt = isPlayingNow ? ('♪ ' + formattedSong) : formattedSong;
  const songLenCls = pillDisplayTxt.length > 44 ? ' is-xlong' : (pillDisplayTxt.length > 28 ? ' is-long' : '');
  _dsmMusic.currentTitle = cleanTitle;
  _dsmMusic.currentAlbum = folderName;
  _dsmMusic.currentCoverUrl = _dsmCoverUrl('api/audio-cover', path);
  const volPct = Math.round((audioEl ? audioEl.volume : _dsmMusic.volume) * 100);
  const dlnaBtnHtml = `<button id="dsm-mp-dlna-btn" type="button" class="dsm-mp-mini dsm-mp-airplay ${_dsmIsDlnaActive() ? 'airplay-active' : ''}" onclick="dsmToggleDlnaMenu(event)" title="${_dsmIsDlnaActive() ? 'Wiedergabe läuft auf ' + escapeHtml(_dsmMusic.dlnaDevice.name) : 'Direkt an TV (QLED, Apple TV) oder Soundbar senden'}">
         <i class="fa-solid ${(_dsmIsDlnaActive() && _dsmMusic.dlnaDevice.kind === 'speaker') ? 'fa-volume-high' : 'fa-tv'} text-[11px]"></i>
         <span class="dsm-dlna-label">${_dsmIsDlnaActive() ? escapeHtml(_dsmMusic.dlnaDevice.name) : 'TV'}</span>
       </button>`;
  _dsmUpdateMediaSession(cleanTitle, folderName, '');

  stage.innerHTML = `
    <div id="dsm-mp-card" class="dsm-mp-card">
      <button id="dsm-mp-theme-btn" type="button" class="dsm-player-theme-circle" onclick="toggleTheme()" title="Hell / Dunkel" aria-label="Hell / Dunkel"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/></svg></button>
      <div class="dsm-float-btns">
        <button id="dsm-mp-fs-btn" type="button" class="dsm-circle-btn" onclick="dsmTogglePreviewFullscreen()" title="Vollbild"></button>
      </div>
      <div id="dsm-mp-cover-slot" class="dsm-mp-cover-wrap" ondblclick="dsmTogglePreviewFullscreen()">
        <div style="width:100%; height:100%; border-radius:14px; background:rgba(148,163,184,0.12);"></div>
      </div>
      <div class="dsm-mp-right">
        <div class="dsm-mp-land-bar">
          <button type="button" class="dsm-ipo-btn dsm-ipo-btn-primary" onclick="togglePreviewPane(false)" title="Zurück zur Übersicht">← Zurück</button>
          <span id="dsm-mp-land-counter" class="dsm-ipo-counter">${trackCounterText}</span>
          <div class="dsm-mp-land-right-btns flex items-center">
            ${audioList.length > 0 ? `<button type="button" id="dsm-mp-land-list-btn" class="dsm-ipo-btn dsm-ipo-btn-primary" onclick="dsmToggleOnlineLandList()">Liste</button>` : ''}
            <button type="button" class="dsm-ipo-btn dsm-ipo-btn-icon" onclick="toggleTheme()" title="Hell / Dunkel" aria-label="Hell / Dunkel"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/></svg></button>
            <button type="button" id="dsm-mp-land-exit-fs" class="dsm-ipo-btn dsm-ipo-btn-primary dsm-ipo-btn-icon" onclick="dsmTogglePreviewFullscreen(true)" title="Verkleinern (Vollbild beenden)" aria-label="Verkleinern"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg></button>
          </div>
        </div>
        <div class="dsm-mp-meta">
          ${bandTxt ? `<div id="dsm-mp-band" class="dsm-mp-band${bandLenCls}">${escapeHtml(bandTxt)}</div>` : ''}
          ${bandAlbum.album ? `<div id="dsm-mp-album" class="dsm-mp-album">${escapeHtml(bandAlbum.album)}</div>` : ''}
          <div id="dsm-mp-title" class="dsm-mp-song-pill${songLenCls}${isPlayingNow ? ' is-playing-song' : ''}" data-clean-song="${escapeHtml(formattedSong)}">${escapeHtml(pillDisplayTxt)}</div>
          ${audioList.length > 1 ? `<span id="dsm-mp-fs-counter" class="dsm-mp-fs-counter">${trackCounterText}</span>` : ''}
        </div>
        <div class="dsm-mp-progress">
          <input id="dsm-mp-seek" class="dsm-mp-seek" type="range" min="0" max="1000" value="0"
            onpointerdown="dsmMusicSeekStart(event, this)" ontouchstart="dsmMusicSeekStart(event, this)" onmousedown="dsmMusicSeekStart(event, this)"
            oninput="dsmMusicSeekPreview(this.value)"
            onchange="dsmMusicSeekCommit(this.value)">
          <div class="dsm-mp-times">
            <span id="dsm-mp-cur">0:00</span>
            <span id="dsm-mp-dur">--:--</span>
          </div>
        </div>
        <div class="dsm-mp-controls">
          <button id="dsm-mp-shuffle" type="button" class="dsm-mp-btn ${_dsmMusic.shuffle ? 'on' : ''}" onclick="dsmMusicToggleShuffle()" title="Zufallswiedergabe"><i class="fa-solid fa-shuffle text-xs"></i></button>
          <button type="button" class="dsm-mp-btn dsm-mp-btn-sec" onclick="dsmMusicSkip(-10)" title="10 Sek. zurück">↺10</button>
          <button type="button" class="dsm-mp-btn" onclick="dsmMusicStep(-1, true)" title="Vorheriger Titel / Neustart"><i class="fa-solid fa-backward-step text-sm"></i></button>
          <button id="dsm-mp-play" type="button" class="dsm-mp-play" onclick="dsmMusicTogglePlay()" title="Abspielen / Pause (Leertaste)"></button>
          <button type="button" class="dsm-mp-btn" onclick="dsmMusicStep(1, true)" title="Nächster Titel"><i class="fa-solid fa-forward-step text-sm"></i></button>
          <button type="button" class="dsm-mp-btn dsm-mp-btn-sec" onclick="dsmMusicSkip(10)" title="10 Sek. vor">10↻</button>
          <button id="dsm-mp-repeat" type="button" class="dsm-mp-btn ${_dsmMusic.repeat !== 'off' ? 'on' : ''}" onclick="dsmMusicCycleRepeat()" title="Wiederholen">${_dsmMusic.repeat === 'one' ? '<span class="text-xs font-extrabold">1</span>' : '<i class="fa-solid fa-repeat text-xs"></i>'}</button>
        </div>
        <div class="dsm-mp-extras">
          <div class="dsm-mp-extras-group dsm-mp-extras-outputs">
            ${dlnaBtnHtml}
          </div>
          <div class="dsm-mp-extras-group dsm-mp-extras-modes">
            <button id="dsm-mp-bookmarks-btn" type="button" class="dsm-mp-mini dsm-mp-bm-btn hidden" onclick="dsmToggleBookmarksMenu(event, this)" title="Kapitel &amp; Lesezeichen (PC, iPhone &amp; iPad synchron)"><i class="fa-solid fa-bookmark text-[10px]"></i><span id="dsm-mp-bm-label">Marken</span></button>
            <button id="dsm-mp-cover-rot" type="button" class="dsm-mp-mini dsm-mp-state-toggle hidden ${_dsmMusic.coverAutoRotate ? 'on' : 'off'}" onclick="dsmMusicToggleCoverRotate()" title="Automatisches Wechseln zwischen Front-, Back- &amp; Booklet-Covern (alle ${Math.max(3, Math.min(120, Math.round(Number(_dsmMusic.coverRotateSec) || 7)))} Sek.)">🖼 Cover</button>
            <button id="dsm-mp-autonext" type="button" class="dsm-mp-mini dsm-mp-state-toggle ${_dsmMusic.autoNext ? 'on' : 'off'}" onclick="dsmMusicToggleAutoNext()" title="Automatisch zum nächsten Titel wechseln">⏭ Auto-Weiter</button>
          </div>
          ${(/iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) ? '' : `<div class="inline-flex items-center gap-1.5 ml-1">
            <i class="fa-solid fa-volume-high text-[11px] opacity-75"></i>
            <input id="dsm-mp-vol" type="range" min="0" max="100" value="${(_dsmIsDlnaActive() && typeof _dsmMusic.dlnaVol === 'number') ? _dsmMusic.dlnaVol : volPct}" style="width:66px; accent-color:#2563eb;" oninput="dsmMusicSetVol(this.value)" title="Lautstärke">
          </div>`}
        </div>
      </div>
      <div id="dsm-mp-land-tracklist" class="dsm-mp-land-tracklist"></div>
    </div>`;

  _dsmRefreshOverlayIcons();
  _dsmSyncMusicUi();
  _dsmRenderAudioPlaylist(audioList, path);
  _dsmSyncAirplayUi();
  _dsmSyncDlnaUi();
  _dsmSyncWakeLock();
  _dsmStopCoverTimer();
  _dsmMusic.covers = [];
  _dsmMusic.coverIdx = 0;
  if (typeof _dsmLoadAudioProgress === 'function') _dsmLoadAudioProgress(path, reqSeq);

  // Alle verfügbaren Cover prüfen (eingebettet + Ordner-JPGs + Front/Back/Booklet/Sleeves) -> automatischer Wechsel bei >= 2 Covern!
  const covBust = _dsmCoverBust || Date.now();
  fetch('/api/audio-covers?path=' + encodeURIComponent(path) + '&_t=' + covBust)
    .then(r => (r && r.ok ? r.json() : { covers: [] }))
    .then(d => {
      if (reqSeq !== _previewLoadSeq) return;
      const slot = document.getElementById('dsm-mp-cover-slot');
      if (!slot) return;
      const rawCovers = (d && Array.isArray(d.covers)) ? d.covers : [];
      const covers = rawCovers.map(c => {
        if (!c || !c.url || String(c.url).startsWith('data:')) return c;
        const sep = c.url.includes('?') ? '&' : '?';
        return { ...c, url: `${c.url}${sep}_cb=${covBust}` };
      });
      _dsmMusic.covers = covers;
      _dsmMusic.coverIdx = 0;
      const rotBtn = document.getElementById('dsm-mp-cover-rot');
      if (covers.length > 0) {
        const navPill = covers.length >= 2
          ? `<div class="dsm-cover-pager" onclick="event.stopPropagation()">
               <button type="button" onclick="dsmMusicStepCover(-1, true)" title="Vorheriges Cover">‹</button>
               <span id="dsm-mp-cover-pos" title="${escapeHtml(covers[0].label || '')}">1 / ${covers.length}</span>
               <button type="button" onclick="dsmMusicStepCover(1, true)" title="Nächstes Cover">›</button>
             </div>`
          : '';
        slot.innerHTML = `<img id="dsm-mp-cover-img" class="dsm-mp-cover-img" src="${covers[0].url}" alt="Cover" title="${escapeHtml(covers[0].label || 'Cover')}">${navPill}`;
        _dsmMusic.currentCoverUrl = covers[0].url;
        _dsmUpdateMediaSession(cleanTitle, folderName, covers[0].url);
        _dsmSyncMiniPlayer();
        if (rotBtn) rotBtn.classList.toggle('hidden', covers.length < 2);
        if (covers.length >= 2) _dsmSyncCoverTimer();
      } else {
        if (rotBtn) rotBtn.classList.add('hidden');
        slot.innerHTML = `<div class="dsm-mp-cover-gif"><img id="dsm-mp-gif-img" src="/static/default-cover.gif" alt="Musik" onload="_dsmSyncMusicUi()"><canvas id="dsm-mp-gif-still" style="display:none;"></canvas></div>`;
        _dsmSyncMusicUi();
      }
    })
    .catch(() => {});
}

function dsmMusicTogglePlay() {
  if (_dsmIsDlnaActive()) {
    const isPlaying = (_dsmMusic.dlnaState === 'PLAYING' || _dsmMusic.dlnaState === 'TRANSITIONING');
    const act = isPlaying ? 'pause' : 'play';
    _dsmMusic.dlnaState = isPlaying ? 'PAUSED_PLAYBACK' : 'PLAYING';
    _dsmSyncMusicUi();
    _dsmAudioDlnaControl({ device_id: _dsmMusic.dlnaDevice.id, action: act });
    return;
  }
  const el = _dsmAudioEl();
  if (!el) return;
  if (el.paused) el.play().catch(() => {});
  else el.pause();
}

function _dsmRenderAudioPlaylist(audioList, activePath) {
  const wrap = document.getElementById('dsm-mp-playlist');
  const titleEl = document.getElementById('dsm-mp-playlist-title');
  const scrollEl = document.getElementById('dsm-mp-playlist-scroll');
  if (!wrap || !scrollEl) return;
  const list = Array.isArray(audioList) ? audioList : [];
  if (!list.length) {
    wrap.classList.add('hidden');
    return;
  }
  _dsmMusic._renderedPlaylist = list;
  const activeIdx = list.findIndex(f => f && f.path === activePath);
  if (titleEl) {
    titleEl.textContent = activeIdx >= 0
      ? `Songliste (${activeIdx + 1} / ${list.length})`
      : `Songliste (${list.length} Titel)`;
  }
  wrap.classList.remove('hidden');

  // Nur neu aufbauen, wenn sich die Liste geändert hat -> flüssig auch bei 998 Songs!
  const sig = list.length + ':' + (list[0]?.path || '') + ':' + (list[list.length - 1]?.path || '');
  if (scrollEl.dataset.listSig !== sig) {
    scrollEl.dataset.listSig = sig;
    const htmlParts = [];
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const rawN = (f && f.name) || (f && f.path ? f.path.split('\\').pop() : ('Titel ' + (i + 1)));
      const cleanT = _dsmCleanTrackTitle(rawN);
      const isCur = i === activeIdx;
      htmlParts.push(
        `<div class="dsm-mp-pl-row${isCur ? ' is-playing' : ''}" data-pl-idx="${i}" onclick="dsmMusicPlayFromPlaylist(${i})">` +
          `<span class="dsm-mp-pl-num">${isCur ? '♪' : (i + 1)}</span>` +
          `<span class="dsm-mp-pl-name">${escapeHtml(cleanT)}</span>` +
        `</div>`
      );
    }
    scrollEl.innerHTML = htmlParts.join('');
  } else {
    const rows = scrollEl.children;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const isCur = i === activeIdx;
      row.classList.toggle('is-playing', isCur);
      const numEl = row.firstElementChild;
      if (numEl) numEl.textContent = isCur ? '♪' : String(i + 1);
    }
  }
  // Auch Vollbild-Querformat-Songliste (1:1 identisch zum Offline-Player) befüllen!
  const landBox = document.getElementById('dsm-mp-land-tracklist');
  if (landBox) {
    const ba = typeof _dsmIpoSplitBandAndAlbum === 'function'
      ? _dsmIpoSplitBandAndAlbum(_dsmMusic.currentAlbum || '')
      : { band: _dsmMusic.currentAlbum || 'Titelliste', album: '' };
    const hdrHtml = `
      <div class="dsm-ipo-list-hdr">
        <div class="min-w-0">
          <div class="dsm-ipo-list-band">${escapeHtml(ba.band || 'Titelliste')}</div>
          ${ba.album ? `<div class="dsm-ipo-list-alb">${escapeHtml(ba.album)}</div>` : ''}
        </div>
        <button type="button" class="dsm-ipo-list-close" onclick="dsmToggleOnlineLandList(false)" aria-label="Liste schließen">✕</button>
      </div>
    `;
    const landRows = list.map((f, i) => {
      const rawN = (f && f.name) || (f && f.path ? f.path.split('\\').pop() : ('Titel ' + (i + 1)));
      const cleanT = _dsmCleanTrackTitle(rawN);
      const isCur = i === activeIdx;
      const sz = (f && typeof f.size === 'number' && f.size > 0) ? formatBytes(f.size) : '';
      return `<div class="dsm-ipo-row${isCur ? ' is-cur' : ''}" onclick="dsmMusicPlayFromPlaylist(${i})">` +
        `<span class="dsm-ipo-rn">${isCur ? '♪' : (i + 1)}</span>` +
        `<span class="dsm-ipo-rname">${escapeHtml(cleanT)}</span>` +
        (sz ? `<span class="dsm-ipo-rsz">${sz}</span>` : '') +
      `</div>`;
    }).join('');
    landBox.innerHTML = hdrHtml + `<div class="dsm-ipo-list-scroll">${landRows}</div>`;
  }
  requestAnimationFrame(() => {
    dsmScrollActivePlaylistRow(false);
    setTimeout(() => dsmScrollActivePlaylistRow(false), 90);
  });
}

function dsmToggleOnlineLandList(forceState = null) {
  const card = document.getElementById('dsm-mp-card');
  if (!card) return;
  const next = typeof forceState === 'boolean' ? forceState : !card.classList.contains('show-land-list');
  card.classList.toggle('show-land-list', next);
  const btn = document.getElementById('dsm-mp-land-list-btn');
  if (btn) btn.textContent = next ? '✕ Liste' : 'Liste';
  if (next) {
    requestAnimationFrame(() => {
      const scrollEl = document.querySelector('#dsm-mp-land-tracklist .dsm-ipo-list-scroll');
      const activeRow = scrollEl && scrollEl.querySelector('.dsm-ipo-row.is-cur');
      if (scrollEl && activeRow) _dsmScrollRowToTopSlot(scrollEl, activeRow, false);
    });
  }
}

function dsmToggleNormalLandList(forceState = null) {
  const pane = document.getElementById('preview-pane');
  if (!pane) return;
  const next = typeof forceState === 'boolean' ? forceState : !pane.classList.contains('show-normal-land-list');
  pane.classList.toggle('show-normal-land-list', next);
  const btn = document.getElementById('btn-preview-land-list');
  if (btn) {
    btn.textContent = next ? '✕ Liste' : 'Liste';
    btn.classList.toggle('is-open', next);
  }
  if (next) {
    requestAnimationFrame(() => dsmScrollActivePlaylistRow(false));
  }
}

function _dsmScrollRowToTopSlot(scrollEl, activeRow, smooth = true) {
  if (!scrollEl || !activeRow) return;
  // Natürliche Flow-Position messen (unabhängig von position:sticky -> funktioniert auch nach Scrollen!)
  const prevPos = activeRow.style.position;
  activeRow.style.position = 'static';
  const naturalTop = activeRow.offsetTop;
  activeRow.style.position = prevPos;
  const targetTop = Math.max(0, Math.round(naturalTop - 4));
  try {
    scrollEl.scrollTo({ top: targetTop, behavior: smooth ? 'smooth' : 'auto' });
  } catch (_) {
    scrollEl.scrollTop = targetTop;
  }
}

function dsmScrollActivePlaylistRow(smooth = true) {
  const scrollEl = document.getElementById('dsm-mp-playlist-scroll');
  if (!scrollEl) return;
  const activeRow = scrollEl.querySelector('.dsm-mp-pl-row.is-playing');
  if (!activeRow) return;
  _dsmScrollRowToTopSlot(scrollEl, activeRow, smooth);
}

function dsmMusicPlayFromPlaylist(idx) {
  const list = (_dsmMusic._renderedPlaylist && _dsmMusic._renderedPlaylist.length)
    ? _dsmMusic._renderedPlaylist
    : _dsmGetActiveMusicPlaylist(_dsmMusic.currentPath);
  if (!list || idx < 0 || idx >= list.length) return;
  const card = document.getElementById('dsm-mp-card');
  if (card) card.classList.remove('show-land-list');
  _dsmMusic.autoPlayPending = true;
  selectPreviewRow(list[idx]);
}

function dsmMusicStep(delta, manual) {
  const list = _dsmGetActiveMusicPlaylist(_dsmMusic.currentPath);
  if (!list.length) return;
  const el = _dsmAudioEl();
  if (manual && delta < 0 && el && el.currentTime > 3) {
    el.currentTime = 0;
    _dsmSyncMusicUi();
    return;
  }
  const idx = list.findIndex(f => f.path === _dsmMusic.currentPath);
  let nextIdx = 0;
  if (_dsmMusic.shuffle && list.length > 1) {
    do { nextIdx = Math.floor(Math.random() * list.length); } while (nextIdx === idx);
  } else {
    nextIdx = idx + delta;
    if (nextIdx >= list.length) {
      if (_dsmMusic.repeat === 'all' || manual) nextIdx = 0;
      else return;
    } else if (nextIdx < 0) {
      nextIdx = list.length - 1;
    }
  }
  _dsmMusic.autoPlayPending = true;
  if (state.previewVisible) {
    selectPreviewRow(list[nextIdx]);
  } else {
    _dsmPlayBackgroundAudioItem(list[nextIdx]);
  }
}

function dsmMusicToggleShuffle() {
  _dsmMusic.shuffle = !_dsmMusic.shuffle;
  const b = document.getElementById('dsm-mp-shuffle');
  if (b) b.classList.toggle('on', _dsmMusic.shuffle);
}

function dsmMusicCycleRepeat() {
  const modes = ['off', 'all', 'one'];
  _dsmMusic.repeat = modes[(modes.indexOf(_dsmMusic.repeat) + 1) % modes.length];
  const b = document.getElementById('dsm-mp-repeat');
  if (b) {
    b.classList.toggle('on', _dsmMusic.repeat !== 'off');
    b.innerHTML = _dsmMusic.repeat === 'one' ? '<span class="text-xs font-extrabold">1</span>' : '<i class="fa-solid fa-repeat text-xs"></i>';
  }
}

function dsmMusicToggleAutoNext() {
  _dsmMusic.autoNext = !_dsmMusic.autoNext;
  const b = document.getElementById('dsm-mp-autonext');
  if (b) {
    b.classList.toggle('on', _dsmMusic.autoNext);
    b.classList.toggle('off', !_dsmMusic.autoNext);
    b.textContent = '⏭ Auto-Weiter';
  }
}

// ============================================================================
// HÖRBUCH-FORTSCHRITT, KAPITEL & LESEZEICHEN (PC, IPHONE, IPAD & TV SYNCHRON)
// ============================================================================
function _dsmGetCurrentAudioPosDur() {
  if (_dsmIsDlnaActive()) {
    return {
      pos: Number(_dsmMusic.dlnaPos || 0),
      dur: Number(_dsmMusic.dlnaDur || 0),
    };
  }
  const el = _dsmAudioEl();
  return {
    pos: (el && Number.isFinite(el.currentTime)) ? el.currentTime : 0,
    dur: (el && Number.isFinite(el.duration) && el.duration > 0) ? el.duration : 0,
  };
}

function _dsmIsAudiobookOrMarked(path, dur = 0, pData = null) {
  const p = String(path || '');
  if (!p) return false;
  if (/\.m4b$/i.test(p)) return true;
  if (/h[öo]rbuch|hoerb[üu]cher|audiobook|podcast/i.test(p)) return true;
  if (Number(dur || 0) >= 900) return true;
  const d = pData || _dsmMusic.progressData;
  if (d && d.path === p) {
    if ((Array.isArray(d.bookmarks) && d.bookmarks.length > 0)) return true;
    if ((Array.isArray(d.chapters) && d.chapters.length > 0)) return true;
    if (Number(d.position || 0) >= 10) return true;
  }
  return false;
}

function _dsmSyncBookmarksButtonUi() {
  const path = _dsmMusic.currentPath || '';
  const { dur } = _dsmGetCurrentAudioPosDur();
  const d = (_dsmMusic.progressData && _dsmMusic.progressData.path === path) ? _dsmMusic.progressData : null;
  const bmCnt = (d && Array.isArray(d.bookmarks)) ? d.bookmarks.length : 0;
  const chCnt = (d && Array.isArray(d.chapters)) ? d.chapters.length : 0;
  const chSrc = (d && d.chapterSource) ? d.chapterSource : '';
  const badgeMarks = (chSrc === 'auto') ? bmCnt : (bmCnt + chCnt);
  const showInPlayer = _dsmIsAudiobookOrMarked(path, dur || (d ? d.duration : 0), d);

  const btn = document.getElementById('dsm-mp-bookmarks-btn');
  const lbl = document.getElementById('dsm-mp-bm-label');
  if (btn) {
    btn.classList.toggle('hidden', !showInPlayer);
    btn.classList.toggle('has-marks', badgeMarks > 0 || Boolean(d && d.position >= 10));
  }
  if (lbl) {
    lbl.textContent = badgeMarks > 0 ? `Marken (${badgeMarks})` : 'Marken';
  }
  const fLbl = document.getElementById('btn-preview-bookmarks-label');
  if (fLbl) {
    fLbl.textContent = badgeMarks > 0 ? `Marken (${badgeMarks})` : 'Marken';
  }
}

function _dsmApplyPendingResume() {
  const sec = Number(_dsmMusic._pendingResumeSec || 0);
  const path = _dsmMusic.currentPath || '';
  if (!path || sec < 10 || _dsmMusic._resumeAppliedPath === path) return;
  const el = _dsmAudioEl();
  if (_dsmIsDlnaActive()) {
    _dsmMusic._resumeAppliedPath = path;
    _dsmMusic._pendingResumeSec = 0;
    _dsmMusic.dlnaPos = sec;
    _dsmAudioDlnaControl({ device_id: _dsmMusic.dlnaDevice.id, action: 'seek', seconds: sec });
    _dsmSyncMusicUi();
    const devTxt = _dsmMusic._pendingResumeDevice ? ` (${_dsmMusic._pendingResumeDevice})` : '';
    showToast(`🔖 Weiter ab ${_dsmFmtSec(sec)}${devTxt}`, 'info');
    return;
  }
  if (!el || el.readyState < 1) return;
  const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
  if (dur > 0 && sec >= dur - 15) {
    _dsmMusic._pendingResumeSec = 0;
    _dsmMusic._resumeAppliedPath = path;
    return;
  }
  _dsmMusic._resumeAppliedPath = path;
  _dsmMusic._pendingResumeSec = 0;
  try { el.currentTime = sec; } catch (_) {}
  _dsmSyncMusicUi();
  const devTxt = _dsmMusic._pendingResumeDevice ? ` (${_dsmMusic._pendingResumeDevice})` : '';
  showToast(`🔖 Weiter ab ${_dsmFmtSec(sec)}${devTxt}`, 'info');
}

function _dsmLoadAudioProgress(path, reqSeq) {
  if (!path) return;
  _dsmMusic.progressData = { path, position: 0, duration: 0, device: '', bookmarks: [], chapters: [], chapterSource: '', hasSrt: false, srtName: '' };
  _dsmMusic.srtQuery = '';
  _dsmMusic.srtHits = null;
  _dsmMusic.srtTotal = 0;
  _dsmMusic.srtLoading = false;
  _dsmSyncBookmarksButtonUi();
  fetch('/api/audio-progress?path=' + encodeURIComponent(path))
    .then(r => (r && r.ok ? r.json() : null))
    .then(d => {
      if (!d || !d.ok) return;
      if (typeof reqSeq === 'number' && reqSeq !== _previewLoadSeq) return;
      if (_dsmMusic.currentPath !== path) return;
      _dsmMusic.progressData = {
        path,
        position: Number(d.position || 0),
        duration: Number(d.duration || 0),
        device: String(d.device || ''),
        bookmarks: Array.isArray(d.bookmarks) ? d.bookmarks : [],
        chapters: Array.isArray(d.chapters) ? d.chapters : [],
        chapterSource: String(d.chapter_source || ''),
        hasSrt: Boolean(d.has_srt),
        srtName: String(d.srt_name || ''),
      };
      _dsmSyncBookmarksButtonUi();
      const savedPos = Number(d.position || 0);
      const savedDur = Number(d.duration || 0);
      if (savedPos >= 10 && (!savedDur || savedPos < savedDur - 15) && _dsmMusic._resumeAppliedPath !== path) {
        _dsmMusic._pendingResumeSec = savedPos;
        _dsmMusic._pendingResumeDevice = String(d.device || '');
        _dsmApplyPendingResume();
      }
      if (document.getElementById('dsm-bm-popover')) {
        _dsmRenderBookmarksPopoverBody();
      }
    })
    .catch(() => {});
}

function _dsmSaveAudioProgress(force = false, reset = false, useBeacon = false) {
  const path = _dsmMusic.currentPath || '';
  if (!path) return;
  const { pos, dur } = _dsmGetCurrentAudioPosDur();
  const effDur = dur || (_dsmMusic.progressData && _dsmMusic.progressData.path === path ? Number(_dsmMusic.progressData.duration || 0) : 0);
  if (!reset && !_dsmIsAudiobookOrMarked(path, effDur, _dsmMusic.progressData)) return;
  if (!reset && pos < 5 && !force) return;
  const now = Date.now();
  if (!force && !reset && (now - Number(_dsmMusic._lastProgressSaveTs || 0)) < 5000) return;
  _dsmMusic._lastProgressSaveTs = now;

  const payload = JSON.stringify({
    path,
    position: reset ? 0 : pos,
    duration: effDur,
    device: typeof _dsmGetClientName === 'function' ? _dsmGetClientName() : 'PC',
    reset: Boolean(reset),
  });
  if (_dsmMusic.progressData && _dsmMusic.progressData.path === path) {
    _dsmMusic.progressData.position = reset ? 0 : pos;
    if (effDur > 0) _dsmMusic.progressData.duration = effDur;
    _dsmMusic.progressData.device = typeof _dsmGetClientName === 'function' ? _dsmGetClientName() : 'PC';
  }
  if (useBeacon && navigator.sendBeacon) {
    try {
      navigator.sendBeacon('/api/audio-progress', new Blob([payload], { type: 'application/json' }));
      return;
    } catch (_) {}
  }
  fetch('/api/audio-progress', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  }).catch(() => {});
}

let _dsmBmResizeObs = null;
let _dsmBmCloseHandler = null;
let _dsmBmScrollEl = null;
let _dsmBmRepositionRaf = 0;

function _dsmScheduleBookmarksReposition() {
  if (_dsmBmRepositionRaf) cancelAnimationFrame(_dsmBmRepositionRaf);
  _dsmBmRepositionRaf = requestAnimationFrame(() => {
    _dsmBmRepositionRaf = 0;
    _dsmPositionBookmarksPopover();
  });
}

function dsmCloseBookmarksMenu() {
  const pop = document.getElementById('dsm-bm-popover');
  if (pop) pop.remove();
  if (_dsmBmRepositionRaf) { cancelAnimationFrame(_dsmBmRepositionRaf); _dsmBmRepositionRaf = 0; }
  if (_dsmBmResizeObs) { try { _dsmBmResizeObs.disconnect(); } catch (_) {} _dsmBmResizeObs = null; }
  window.removeEventListener('resize', _dsmScheduleBookmarksReposition);
  if (window.visualViewport) window.visualViewport.removeEventListener('resize', _dsmScheduleBookmarksReposition);
  if (_dsmBmScrollEl) {
    _dsmBmScrollEl.removeEventListener('scroll', _dsmScheduleBookmarksReposition);
    _dsmBmScrollEl = null;
  }
  if (_dsmBmCloseHandler) {
    document.removeEventListener('click', _dsmBmCloseHandler);
    _dsmBmCloseHandler = null;
  }
}

function _dsmHighlightSrtText(text, query) {
  const safe = escapeHtml(text || '');
  const terms = String(query || '').trim().split(/\s+/).filter(t => t.length >= 2);
  if (!terms.length) return safe;
  const escTerms = terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  try {
    const re = new RegExp('(' + escTerms.join('|') + ')', 'gi');
    return safe.replace(re, '<mark class="dsm-bm-hl">$1</mark>');
  } catch (_) {
    return safe;
  }
}

function _dsmRenderBookmarksListOnly() {
  const listEl = document.getElementById('dsm-bm-list-content');
  if (!listEl) return;
  const path = _dsmMusic.currentPath || '';
  const { pos } = _dsmGetCurrentAudioPosDur();
  const d = (_dsmMusic.progressData && _dsmMusic.progressData.path === path)
    ? _dsmMusic.progressData
    : { position: 0, device: '', bookmarks: [], chapters: [], chapterSource: '', hasSrt: false };
  const bms = Array.isArray(d.bookmarks) ? d.bookmarks : [];
  const chs = Array.isArray(d.chapters) ? d.chapters : [];
  const curPosFmt = _dsmFmtSec(pos);
  const q = String(_dsmMusic.srtQuery || '').trim();

  const clearBtn = document.getElementById('dsm-bm-srt-clear');
  if (clearBtn) clearBtn.classList.toggle('hidden', q.length === 0);

  if (d.hasSrt && q.length >= 2) {
    if (_dsmMusic.srtLoading) {
      listEl.innerHTML = '<div class="dsm-bm-empty"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Suche im Hörbuch-Text…</div>';
      return;
    }
    const hits = Array.isArray(_dsmMusic.srtHits) ? _dsmMusic.srtHits : [];
    const total = Number(_dsmMusic.srtTotal || hits.length);
    const hdrLabel = total > hits.length
      ? `Texttreffer (${hits.length} von ${total})`
      : `Texttreffer (${total})`;
    let html = `<div class="dsm-bm-section-row">
      <div class="dsm-bm-section-lbl">${hdrLabel}</div>
      <button type="button" class="dsm-bm-back-btn" onclick="dsmClearAudioSrtSearch()">Zurück</button>
    </div>`;
    if (hits.length === 0) {
      html += `<div class="dsm-bm-empty">Keine Textstelle für „${escapeHtml(q)}“ gefunden.</div>`;
    } else {
      html += hits.map(hit => {
        const t = Number(hit.time || 0);
        return `<button type="button" class="dsm-bm-item" onclick="dsmJumpToBookmark(${t})">
          <span class="dsm-bm-time-pill">${_dsmFmtSec(t)}</span>
          <span class="dsm-bm-srt-snippet">${_dsmHighlightSrtText(hit.text || '', q)}</span>
        </button>`;
      }).join('');
    }
    listEl.innerHTML = html;
    return;
  }

  let listHtml = '';
  if (bms.length > 0) {
    listHtml += `<div class="dsm-bm-section-lbl">Eigene Marken (${bms.length})</div>`;
    listHtml += bms.map(bm => {
      const t = Number(bm.time || 0);
      const escId = escapeJs(bm.id || '');
      return `<div class="dsm-bm-item" onclick="dsmJumpToBookmark(${t})">
        <span class="dsm-bm-time-pill">${_dsmFmtSec(t)}</span>
        <span class="dsm-bm-item-label">${escapeHtml(bm.label || ('Marke ' + _dsmFmtSec(t)))}</span>
        ${bm.device ? `<span class="dsm-bm-dev">${escapeHtml(bm.device)}</span>` : ''}
        <button type="button" class="dsm-bm-del" onclick="event.stopPropagation(); dsmDeleteBookmark('${escId}')" title="Marke löschen"><i class="fa-solid fa-xmark"></i></button>
      </div>`;
    }).join('');
  }
  if (chs.length > 0) {
    const chLbl = (d.chapterSource === 'auto')
      ? `Abschnitte · 30 Min. (${chs.length})`
      : `Kapitel (${chs.length})`;
    listHtml += `<div class="dsm-bm-section-lbl">${chLbl}</div>`;
    listHtml += chs.map((ch, idx) => {
      const st = Number(ch.start || 0);
      const nextSt = (idx + 1 < chs.length) ? Number(chs[idx + 1].start || 0) : Infinity;
      const isAct = pos >= st && pos < nextSt;
      return `<button type="button" class="dsm-bm-item${isAct ? ' is-active' : ''}" onclick="dsmJumpToBookmark(${st})">
        <span class="dsm-bm-time-pill">${_dsmFmtSec(st)}</span>
        <span class="dsm-bm-item-label">${escapeHtml(ch.title || ('Kapitel ' + (idx + 1)))}</span>
      </button>`;
    }).join('');
  }
  if (!bms.length && !chs.length) {
    listHtml = '<div class="dsm-bm-empty">Noch keine Marken gesetzt – tippe oben auf <strong>+ ' + curPosFmt + '</strong>, um die aktuelle Stelle auf allen Geräten zu merken.</div>';
  }
  listEl.innerHTML = listHtml;
}

function dsmClearAudioSrtSearch() {
  _dsmMusic.srtQuery = '';
  _dsmMusic.srtHits = null;
  _dsmMusic.srtTotal = 0;
  _dsmMusic.srtLoading = false;
  if (_dsmMusic._srtSearchTimer) { clearTimeout(_dsmMusic._srtSearchTimer); _dsmMusic._srtSearchTimer = null; }
  const inp = document.getElementById('dsm-bm-srt-input');
  if (inp) { inp.value = ''; inp.focus(); }
  _dsmRenderBookmarksListOnly();
}

function dsmSearchAudioSrt(val) {
  const q = String(val || '');
  _dsmMusic.srtQuery = q;
  if (_dsmMusic._srtSearchTimer) { clearTimeout(_dsmMusic._srtSearchTimer); _dsmMusic._srtSearchTimer = null; }
  const trimmed = q.trim();
  if (trimmed.length < 2) {
    _dsmMusic.srtHits = null;
    _dsmMusic.srtTotal = 0;
    _dsmMusic.srtLoading = false;
    _dsmRenderBookmarksListOnly();
    return;
  }
  const path = _dsmMusic.currentPath || '';
  if (!path) return;
  _dsmMusic.srtLoading = true;
  _dsmRenderBookmarksListOnly();
  const seq = (_dsmMusic._srtSearchSeq = (_dsmMusic._srtSearchSeq || 0) + 1);
  _dsmMusic._srtSearchTimer = setTimeout(() => {
    fetch('/api/audio-srt-search?path=' + encodeURIComponent(path) + '&q=' + encodeURIComponent(trimmed) + '&limit=40')
      .then(r => (r && r.ok ? r.json() : null))
      .then(d => {
        if (seq !== _dsmMusic._srtSearchSeq || _dsmMusic.currentPath !== path) return;
        _dsmMusic.srtLoading = false;
        _dsmMusic.srtHits = (d && Array.isArray(d.hits)) ? d.hits : [];
        _dsmMusic.srtTotal = (d && typeof d.total === 'number') ? d.total : _dsmMusic.srtHits.length;
        _dsmRenderBookmarksListOnly();
      })
      .catch(() => {
        if (seq !== _dsmMusic._srtSearchSeq) return;
        _dsmMusic.srtLoading = false;
        _dsmMusic.srtHits = [];
        _dsmMusic.srtTotal = 0;
        _dsmRenderBookmarksListOnly();
      });
  }, 220);
}

function _dsmRenderBookmarksPopoverBody() {
  const body = document.getElementById('dsm-bm-popover-body');
  if (!body) return;
  const path = _dsmMusic.currentPath || '';
  const { pos } = _dsmGetCurrentAudioPosDur();
  const d = (_dsmMusic.progressData && _dsmMusic.progressData.path === path)
    ? _dsmMusic.progressData
    : { position: 0, device: '', bookmarks: [], chapters: [], chapterSource: '', hasSrt: false };
  const curPosFmt = _dsmFmtSec(pos);
  const savedPos = Number(d.position || 0);
  const resumeTxt = savedPos >= 10
    ? `Gemerkt: <strong>${_dsmFmtSec(savedPos)}</strong>${d.device ? ` · ${escapeHtml(d.device)}` : ''}`
    : 'Fortschritt wird automatisch gespeichert';
  const qVal = escapeHtml(_dsmMusic.srtQuery || '');

  const srtRowHtml = d.hasSrt ? `
    <div class="dsm-bm-srt-row">
      <div class="dsm-bm-srt-wrap">
        <i class="fa-solid fa-magnifying-glass dsm-bm-srt-ico"></i>
        <input id="dsm-bm-srt-input" type="text" class="dsm-bm-srt-input" value="${qVal}" placeholder="Im Hörbuch-Text suchen (SRT)…" oninput="dsmSearchAudioSrt(this.value)" onkeydown="event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); dsmClearAudioSrtSearch(); }">
        <button id="dsm-bm-srt-clear" type="button" class="dsm-bm-srt-clear${qVal ? '' : ' hidden'}" onclick="dsmClearAudioSrtSearch()" title="Suche leeren"><i class="fa-solid fa-xmark"></i></button>
      </div>
    </div>` : '';

  body.innerHTML = `
    <div class="dsm-bm-resume-bar">
      <span class="truncate">${resumeTxt}</span>
      <button type="button" class="dsm-bm-reset-btn" onclick="dsmResetAudioProgress()" title="Fortschritt auf 0:00 zurücksetzen">↺ Von vorn</button>
    </div>
    <div class="dsm-bm-add-row">
      <input id="dsm-bm-note-input" type="text" class="dsm-bm-input" placeholder="Notiz optional (z. B. Kapitel 5)" onkeydown="event.stopPropagation(); if (event.key === 'Enter') { event.preventDefault(); dsmAddCurrentBookmark(); }">
      <button type="button" class="dsm-bm-add-btn" onclick="dsmAddCurrentBookmark()" title="Marke an aktueller Stelle setzen">+ ${curPosFmt}</button>
    </div>
    ${srtRowHtml}
    <div id="dsm-bm-list-content" class="dsm-bm-list"></div>
  `;
  _dsmRenderBookmarksListOnly();
}

function _dsmPositionBookmarksPopover() {
  const pop = document.getElementById('dsm-bm-popover');
  if (!pop) return;
  const stageEl = document.getElementById('preview-pane-stage');
  const pane = document.getElementById('preview-pane');
  const isFs = Boolean(pane && pane.classList.contains('dsm-fullscreen'));
  const rightCol = document.querySelector('#dsm-mp-card .dsm-mp-right');
  const coverEl = document.getElementById('dsm-mp-cover-img') || document.getElementById('dsm-mp-cover-slot');
  const extrasEl = document.querySelector('#dsm-mp-card .dsm-mp-extras');
  const fsBtn = document.getElementById('dsm-mp-fs-btn');

  if (stageEl) {
    if (pop.parentElement !== stageEl) stageEl.appendChild(pop);
    pop.classList.add('in-stage');
    const sr = stageEl.getBoundingClientRect();
    const cssZoom = (stageEl.offsetWidth > 0 && sr.width > 0) ? (sr.width / stageEl.offsetWidth) : 1;
    const stageW = Math.max(200, stageEl.clientWidth || Math.round(sr.width / cssZoom));
    const stageH = Math.max(180, stageEl.clientHeight || Math.round(sr.height / cssZoom));
    const isLand = stageW > stageH;
    const toLocal = (r) => ({
      left: (r.left - sr.left) / cssZoom,
      top: (r.top - sr.top) / cssZoom,
      right: (r.right - sr.left) / cssZoom,
      bottom: (r.bottom - sr.top) / cssZoom,
      width: r.width / cssZoom,
      height: r.height / cssZoom,
    });
    const cr = (coverEl && coverEl.offsetWidth > 0 && coverEl.offsetHeight > 0) ? toLocal(coverEl.getBoundingClientRect()) : null;
    const er = (extrasEl && extrasEl.offsetHeight > 0) ? toLocal(extrasEl.getBoundingClientRect()) : null;
    const fr = (fsBtn && fsBtn.offsetWidth > 0 && fsBtn.offsetHeight > 0) ? toLocal(fsBtn.getBoundingClientRect()) : null;

    let popW = Math.min(350, stageW - 16);
    let popH = Math.min(420, stageH - 16);
    let left = Math.round((stageW - popW) / 2);
    let top = 8;

    if (isFs && isLand && rightCol) {
      const rr = toLocal(rightCol.getBoundingClientRect());
      const minLeft = cr ? Math.ceil(cr.right + 12) : Math.ceil(rr.left + 8);
      const availW = Math.max(220, stageW - minLeft - 8);
      popW = Math.max(220, Math.min(380, Math.floor(rr.width) - 8, availW));
      left = Math.max(minLeft, Math.min(stageW - popW - 8, Math.round(rr.left + (rr.width - popW) / 2)));
      top = (cr && cr.height > 80) ? Math.max(6, Math.floor(cr.top)) : 8;
      const bottom = (cr && cr.height > 80) ? Math.min(stageH - 6, Math.ceil(cr.bottom)) : (stageH - 8);
      popH = Math.max(180, Math.min(stageH - top - 6, bottom - top));
    } else {
      const coverTop = (cr && cr.height > 40) ? Math.max(8, Math.floor(cr.top) - 2) : 8;
      const bottomAnchor = (er && er.height > 0)
        ? Math.min(stageH - 8, Math.floor(er.top) - 10)
        : (stageH - 8);
      if ((bottomAnchor - coverTop) >= 200) {
        top = coverTop;
        popH = Math.min(stageH - top - 8, bottomAnchor - top);
      } else {
        top = 8;
        popH = Math.max(150, stageH - 16);
      }

      if (stageW >= 440) {
        let maxDeskW = Math.min(410, Math.floor(stageW) - 24);
        if (fr && top < fr.bottom + 4 && fr.left > stageW / 2) {
          const symMax = Math.floor((fr.left - 8 - stageW / 2) * 2);
          if (symMax >= 260) maxDeskW = Math.min(maxDeskW, symMax);
        }
        popW = maxDeskW;
        if (cr && cr.width > 0) {
          const coverNeed = Math.min(Math.floor(stageW) - 16, Math.ceil(cr.width) + 16);
          if (!fr || top >= fr.bottom + 4 || (stageW / 2 + coverNeed / 2) <= fr.left - 6) {
            popW = Math.max(popW, coverNeed);
          }
        }
      } else {
        popW = Math.min(stageW - 16, Math.max(260, cr ? Math.ceil(cr.width) + 16 : 350));
      }

      popW = Math.max(220, Math.min(Math.floor(stageW) - 16, popW));
      left = Math.max(8, Math.min(stageW - popW - 8, Math.round((stageW - popW) / 2)));
    }

    pop.style.width = Math.round(popW) + 'px';
    pop.style.height = Math.round(popH) + 'px';
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    return;
  }

  // Fallback ohne #preview-pane-stage
  pop.classList.remove('in-stage');
  const popW = Math.min(350, window.innerWidth - 20);
  const popH = Math.min(420, window.innerHeight - 24);
  pop.style.width = popW + 'px';
  pop.style.height = popH + 'px';
  pop.style.left = Math.round((window.innerWidth - popW) / 2) + 'px';
  pop.style.top = Math.max(12, Math.round((window.innerHeight - popH) / 2)) + 'px';
}

function dsmToggleBookmarksMenu(ev, anchorBtn = null) {
  if (ev) ev.stopPropagation();
  const dlnaPop = document.getElementById('dsm-dlna-popover');
  if (dlnaPop) dlnaPop.remove();
  const existing = document.getElementById('dsm-bm-popover');
  if (existing) { dsmCloseBookmarksMenu(); return; }
  if (!_dsmMusic.currentPath) return;

  const pop = document.createElement('div');
  pop.id = 'dsm-bm-popover';
  pop.className = 'dsm-bm-popover';
  pop.onclick = (e) => e.stopPropagation();
  pop.innerHTML = `
    <div class="dsm-bm-hdr">
      <span><i class="fa-solid fa-bookmark text-blue-500 mr-1.5"></i>Kapitel &amp; Marken</span>
      <button type="button" class="dsm-bm-close" onclick="dsmCloseBookmarksMenu()" title="Schließen"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div id="dsm-bm-popover-body"></div>
  `;
  const stageEl = document.getElementById('preview-pane-stage');
  if (stageEl) {
    pop.classList.add('in-stage');
    stageEl.appendChild(pop);
  } else {
    document.body.appendChild(pop);
  }
  _dsmRenderBookmarksPopoverBody();
  _dsmPositionBookmarksPopover();

  if (typeof ResizeObserver !== 'undefined') {
    _dsmBmResizeObs = new ResizeObserver(_dsmScheduleBookmarksReposition);
    if (stageEl) _dsmBmResizeObs.observe(stageEl);
    const mpCard = document.getElementById('dsm-mp-card');
    if (mpCard) _dsmBmResizeObs.observe(mpCard);
  }
  window.addEventListener('resize', _dsmScheduleBookmarksReposition);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', _dsmScheduleBookmarksReposition);
  _dsmBmScrollEl = document.getElementById('dsm-mp-card');
  if (_dsmBmScrollEl) _dsmBmScrollEl.addEventListener('scroll', _dsmScheduleBookmarksReposition, { passive: true });

  _dsmBmCloseHandler = (e) => {
    const p = document.getElementById('dsm-bm-popover');
    if (!p) { dsmCloseBookmarksMenu(); return; }
    if (e && p.contains(e.target)) return;
    dsmCloseBookmarksMenu();
  };
  setTimeout(() => {
    if (_dsmBmCloseHandler) document.addEventListener('click', _dsmBmCloseHandler);
  }, 20);
}

async function dsmAddCurrentBookmark() {
  const path = _dsmMusic.currentPath || '';
  if (!path) return;
  const { pos } = _dsmGetCurrentAudioPosDur();
  const inp = document.getElementById('dsm-bm-note-input');
  const label = inp ? inp.value.trim() : '';
  try {
    const r = await fetch('/api/audio-bookmarks/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        time: pos,
        label,
        device: typeof _dsmGetClientName === 'function' ? _dsmGetClientName() : 'PC',
      }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      showToast('Marke konnte nicht gespeichert werden.', 'error');
      return;
    }
    if (!_dsmMusic.progressData || _dsmMusic.progressData.path !== path) {
      _dsmMusic.progressData = { path, position: pos, duration: 0, device: '', bookmarks: [], chapters: [] };
    }
    _dsmMusic.progressData.bookmarks = Array.isArray(d.bookmarks) ? d.bookmarks : [];
    _dsmSaveAudioProgress(true, false, false);
    _dsmSyncBookmarksButtonUi();
    _dsmRenderBookmarksPopoverBody();
    showToast(`🔖 Marke bei ${_dsmFmtSec(pos)} gespeichert`, 'success');
  } catch (_) {
    showToast('Verbindungsfehler beim Speichern der Marke.', 'error');
  }
}

function dsmJumpToBookmark(sec) {
  const target = Math.max(0, Number(sec || 0));
  if (_dsmIsDlnaActive()) {
    _dsmMusic.dlnaPos = target;
    _dsmAudioDlnaControl({ device_id: _dsmMusic.dlnaDevice.id, action: 'seek', seconds: target });
    _dsmSyncMusicUi();
  } else {
    const el = _dsmAudioEl();
    if (el) {
      try { el.currentTime = target; } catch (_) {}
      if (el.paused) el.play().catch(() => {});
      _dsmSyncMusicUi();
    }
  }
  _dsmSaveAudioProgress(true, false, false);
  dsmCloseBookmarksMenu();
}

async function dsmDeleteBookmark(bmId) {
  const path = _dsmMusic.currentPath || '';
  if (!path || !bmId) return;
  try {
    const r = await fetch('/api/audio-bookmarks/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, id: bmId }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) return;
    if (_dsmMusic.progressData && _dsmMusic.progressData.path === path) {
      _dsmMusic.progressData.bookmarks = Array.isArray(d.bookmarks) ? d.bookmarks : [];
    }
    _dsmSyncBookmarksButtonUi();
    _dsmRenderBookmarksPopoverBody();
  } catch (_) {}
}

function dsmResetAudioProgress() {
  if (_dsmIsDlnaActive()) {
    _dsmMusic.dlnaPos = 0;
    _dsmAudioDlnaControl({ device_id: _dsmMusic.dlnaDevice.id, action: 'seek', seconds: 0 });
  } else {
    const el = _dsmAudioEl();
    if (el) {
      try { el.currentTime = 0; } catch (_) {}
    }
  }
  _dsmSaveAudioProgress(true, true, false);
  _dsmSyncMusicUi();
  _dsmSyncBookmarksButtonUi();
  dsmCloseBookmarksMenu();
  showToast('↺ Fortschritt auf 0:00 zurückgesetzt', 'info');
}

function dsmMusicSkip(sec) {
  if (_dsmIsDlnaActive()) {
    const dur = _dsmMusic.dlnaDur || 0;
    const nextSec = Math.max(0, dur > 0 ? Math.min(dur, _dsmMusic.dlnaPos + sec) : (_dsmMusic.dlnaPos + sec));
    _dsmMusic.dlnaPos = nextSec;
    _dsmMusic.seekHoldUntil = Date.now() + 2500;
    _dsmSyncMusicUi();
    const devId = _dsmMusic.dlnaDevice.id;
    clearTimeout(_dsmMusic._dlnaSkipTimer);
    _dsmMusic._dlnaSkipTimer = setTimeout(() => {
      _dsmMusic._dlnaSkipTimer = 0;
      if (_dsmIsDlnaActive() && _dsmMusic.dlnaDevice.id === devId) {
        _dsmAudioDlnaControl({ device_id: devId, action: 'seek', seconds: _dsmMusic.dlnaPos });
      }
    }, 450);
    return;
  }
  const el = _dsmAudioEl();
  if (!el || !Number.isFinite(el.duration)) return;
  el.currentTime = Math.max(0, Math.min(el.duration, el.currentTime + sec));
  _dsmSyncMusicUi();
}

function _dsmCalcRangeTapValue(ev, inputEl) {
  if (!ev || !inputEl) return null;
  const rect = inputEl.getBoundingClientRect();
  if (!rect || rect.width <= 0) return null;
  const pt = (ev.changedTouches && ev.changedTouches[0])
    || (ev.touches && ev.touches[0])
    || ev;
  if (typeof pt.clientX !== 'number') return null;
  const ratio = Math.max(0, Math.min(1, (pt.clientX - rect.left) / rect.width));
  return Math.round(ratio * 1000);
}

function _dsmBindGlobalSeekRelease(stateObj, inputEl, commitFn) {
  if (stateObj._seekCleanup) {
    try { stateObj._seekCleanup(); } catch (_) {}
    stateObj._seekCleanup = null;
  }
  const onRelease = (upEv) => {
    if (stateObj._seekCleanup) {
      const fn = stateObj._seekCleanup;
      stateObj._seekCleanup = null;
      fn();
    }
    if (!stateObj.seeking) return;
    let finalVal = inputEl ? Number(inputEl.value) : NaN;
    if (!stateObj._seekMoved && inputEl && upEv) {
      const tapVal = _dsmCalcRangeTapValue(upEv, inputEl);
      if (tapVal !== null) {
        finalVal = tapVal;
        inputEl.value = String(tapVal);
      }
    }
    if (Number.isFinite(finalVal)) commitFn(finalVal);
    else stateObj.seeking = false;
  };
  const evs = ['pointerup', 'touchend', 'mouseup', 'pointercancel', 'touchcancel'];
  evs.forEach((n) => window.addEventListener(n, onRelease, { passive: true, capture: true }));
  stateObj._seekCleanup = () => {
    evs.forEach((n) => window.removeEventListener(n, onRelease, { capture: true }));
  };
}

function dsmMusicSeekStart(ev, inputEl) {
  _dsmMusic.seeking = true;
  _dsmMusic._seekMoved = false;
  clearTimeout(_dsmMusic._seekSafetyTimer);
  _dsmMusic._seekSafetyTimer = setTimeout(() => { _dsmMusic.seeking = false; }, 4500);
  const elIn = inputEl || document.getElementById('dsm-mp-seek');
  _dsmBindGlobalSeekRelease(_dsmMusic, elIn, dsmMusicSeekCommit);
}

function dsmMusicSeekPreview(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return;
  _dsmMusic._seekMoved = true;
  const el = _dsmAudioEl();
  const dlnaOn = _dsmIsDlnaActive();
  const dur = dlnaOn
    ? (_dsmMusic.dlnaDur || (el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0))
    : (el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0);
  if (dur <= 0) return;
  const targetSec = Math.max(0, Math.min(dur, (num / 1000) * dur));
  const cEl = document.getElementById('dsm-mp-cur');
  if (cEl) cEl.textContent = _dsmFmtSec(targetSec);
}

function dsmMusicSeekCommit(val) {
  clearTimeout(_dsmMusic._seekSafetyTimer);
  if (_dsmMusic._seekCleanup) {
    try { _dsmMusic._seekCleanup(); } catch (_) {}
    _dsmMusic._seekCleanup = null;
  }
  _dsmMusic.seeking = false;
  const num = Number(val);
  if (!Number.isFinite(num)) return;
  const now = Date.now();
  if (_dsmMusic._lastCommitVal === num && (now - (_dsmMusic._lastCommitTs || 0)) < 220) {
    return;
  }
  _dsmMusic._lastCommitVal = num;
  _dsmMusic._lastCommitTs = now;
  dsmMusicSeek(num);
}

function dsmMusicSeek(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return;
  if (_dsmIsDlnaActive()) {
    const dur = _dsmMusic.dlnaDur || 0;
    if (dur <= 0) return;
    const nextSec = Math.max(0, Math.min(dur, (num / 1000) * dur));
    _dsmMusic.dlnaPos = nextSec;
    _dsmMusic.seekHoldUntil = Date.now() + 2500;
    const seek = document.getElementById('dsm-mp-seek');
    if (seek) seek.value = String(Math.round((nextSec / dur) * 1000));
    const cEl = document.getElementById('dsm-mp-cur');
    if (cEl) cEl.textContent = _dsmFmtSec(nextSec);
    _dsmAudioDlnaControl({ device_id: _dsmMusic.dlnaDevice.id, action: 'seek', seconds: nextSec });
    return;
  }
  const el = _dsmAudioEl();
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
  const wasPlaying = !el.paused && !el.ended;
  const targetSec = Math.max(0, Math.min(el.duration - 0.25, (num / 1000) * el.duration));
  _dsmMusic.seekHoldUntil = Date.now() + 900;
  const seek = document.getElementById('dsm-mp-seek');
  if (seek) seek.value = String(Math.round((targetSec / el.duration) * 1000));
  const cEl = document.getElementById('dsm-mp-cur');
  if (cEl) cEl.textContent = _dsmFmtSec(targetSec);
  // Immer direkt el.currentTime setzen (NIEMALS fastSeek -> bricht auf iOS AirPlay nach dem 1. Spulen ab!)
  try {
    el.currentTime = targetSec;
  } catch (_) {}
  if (wasPlaying && el.paused) {
    el.play().catch(() => {});
  }
}

function dsmMusicSetVol(val) {
  const vPct = Math.max(0, Math.min(100, Math.round(Number(val))));
  if (_dsmIsDlnaActive()) {
    _dsmMusic.dlnaVol = vPct;
    clearTimeout(_dsmMusic.dlnaVolTimer);
    _dsmMusic.dlnaVolTimer = setTimeout(() => {
      if (!_dsmIsDlnaActive()) return;
      _dsmAudioDlnaControl({ device_id: _dsmMusic.dlnaDevice.id, action: 'volume', volume: vPct });
    }, 120);
    return;
  }
  const v = vPct / 100;
  _dsmMusic.volume = v;
  const el = _dsmAudioEl();
  if (el) el.volume = v;
}

// ============================================================================
// COVER-SUCHE & ZUWEISUNG (RECHTSKLICK AUF KACHEL / BIS 3 COVER IM ORDNER)
// ============================================================================
const _dsmCoverSearch = {
  targetPath: '',
  isDir: false,
  isVideo: false,
  targetName: '',
  songPath: '',
  songName: '',
  folderPath: '',
  folderName: '',
  folderArtist: '',
  activeArtist: '',
  artistOnly: '',
  dirtyRemoved: false,
  existingManualCount: 0,
  maxManual: 3,
  hasEmbedded: false,
  selectedUrls: [],
  results: [],
};

function _dsmLooksLikeVideoMedia(rawName, fullPath = '') {
  const n = String(rawName || '');
  const p = String(fullPath || '');
  // Audiodateien (.mp3, .m4a, .flac usw.) NIEMALS als Video einstufen (auch nicht in \Videos\-Ordnern oder mit 1080p/H264 im Dateinamen!)
  if (/\.(?:mp3|m4a|m4b|flac|wav|ogg|opus|aac|wma|aiff|alac)$/i.test(n) || /\.(?:mp3|m4a|m4b|flac|wav|ogg|opus|aac|wma|aiff|alac)$/i.test(p)) {
    return false;
  }
  if (/\.(?:mkv|mp4|m4v|mov|avi|wmv|webm|ts|m2ts|flv|mpg|mpeg)$/i.test(n)) return true;
  if (/(?:^|[._\s\-])(?:s\d{1,2}e\d{1,2}|s\d{1,2}(?=$|[._\s\-])|staffel\s*\d+|720p|1080p|2160p|bluray|bdrip|webrip|german\.dl|dubbed|x264|h264|x265|hevc)/i.test(n)) return true;
  if (/\\(?:serien|series|filme|movies|video|videos|plex)\\/i.test(p)) return true;
  return false;
}

function _dsmExtractSongArtist(rawName) {
  let s = String(rawName || '').replace(/\.[^.]+$/, '').trim();
  if (!s) return '';
  s = s.replace(/^\d{1,3}\s*[.)]\s+/, '');
  s = s.replace(/^\d{1,3}\s*[-–_]\s+(?=.+?\s+[-–]\s+)/, '');
  s = s.replace(/^(?:0\d|\d{2,3})\s+(?=[A-Za-zÄÖÜäöüß].+?\s+[-–]\s+)/, '');
  const m = s.match(/^(.+?)\s+[-–]\s+(.+)$/);
  if (!m) return '';
  let artist = m[1]
    .replace(/\s*\b(?:feat|ft|featuring)\.?\s+.*$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!artist || artist.length < 2 || /^\d+$/.test(artist)) return '';
  if (/^(?:cd|disc|disk|track|titel|side|seite|part|vol)\s*\d*$/i.test(artist)) return '';
  if (/^(?:v\.?a\.?|various\s*artists?|unknown|misc|sampler|charts?)$/i.test(artist)) return '';
  return artist;
}

function _dsmIsGenericCoverFolderName(folderName) {
  const fn = String(folderName || '').trim();
  if (!fn || /^[A-Za-z]:\\?$/.test(fn)) return true;
  return /^(?:users|onedrive|onedrive\s+privat|icloud\s*drive|0?\d+[_\-\s]*music|music|musik|downloads|desktop|dokumente|documents)$/i.test(fn);
}

function _dsmExtractFolderArtist(fullPath, isDir = false) {
  const norm = String(fullPath || '').replace(/\//g, '\\').replace(/\\+$/, '');
  const parts = norm.split('\\').filter(Boolean);
  if (parts.length < (isDir ? 1 : 2)) return '';
  let folderName = isDir ? parts[parts.length - 1] : parts[parts.length - 2];
  // Bei CD-/Disc-Unterordnern (z. B. Prince - 2026 - Timeless\CD 1) eine Ebene höher schauen
  if (!isDir && /^(?:cd|disc|disk|part|vol|seite|side)\s*\d*\b/i.test(folderName) && parts.length >= 3) {
    folderName = parts[parts.length - 3];
  }
  const cleanFolder = folderName.trim();
  if (!cleanFolder) return '';
  // Sammel-/Chart-/System-Ordner ausschließen
  if (/^(?:v\.?a\.?|various|0?\d+[_\-\s]*music|music|musik|onedrive|downloads|desktop|users|billboard|us\s+billboard|dance\s+hits|top\s+\d+|\d+\s+greatest|club\s+sounds|charts|sampler|hits|best\s+of)\b/i.test(cleanFolder)) {
    return '';
  }
  const m = cleanFolder.match(/^(.+?)\s+[-–]\s+/);
  if (!m) return '';
  const artist = m[1].replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!artist || artist.length < 2 || /^\d+$/.test(artist)) return '';
  if (/^(?:v\.?a\.?|various\s*artists?|unknown|misc|sampler|charts?)$/i.test(artist)) return '';
  return artist;
}

function _dsmBuildSmartCoverQuery(rawName, isDir = false, fullPath = '') {
  let s = String(rawName || '');
  if (!isDir) s = s.replace(/\.[^.]+$/, '');
  if (_dsmLooksLikeVideoMedia(rawName, fullPath)) {
    // Serien-/Film-Release-Tags abschneiden: "Hijack.S02E01.GERMAN.DL.1080P.WEB.H264-WAYNE" -> "Hijack"
    s = s.replace(/[._\s\-]+(?:s\d{1,2}e\d{1,2}|s\d{1,2}\b|staffel\s*\d+|season\s*\d+|german|dl\b|dubbed|720p|1080p|2160p|4k|uhd|bluray|bdrip|webrip|web[\-.]?dl|web\b|hdtv|x264|h264|x265|hevc).*$/i, '');
    s = s.replace(/\[[^\]]*\]/g, ' ').replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ');
    s = s.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s || String(rawName || '').replace(/\.[^.]+$/, '');
  }
  s = s.replace(/^\d{1,3}(?:\.\s*|\s+[-–]\s+|\s*[-–_]\s*(?=[A-Za-z0-9ÄÖÜäöüß]))/, '');
  if (!isDir) s = s.replace(/[-–_]\d{1,2}$/, '');
  s = s.replace(/[_]+/g, ' ');
  s = s.replace(/^\s*(?:v\.?a\.?|various\s+artists)\b[\s\-–:]*/i, '');
  s = s.replace(/\bweek\s+of\s+\d{1,2}[\-./\s]\d{1,2}[\-./\s]\d{2,4}\b/gi, ' ');
  s = s.replace(/\b\d{1,2}[\-./]\d{1,2}[\-./](?:19|20)\d{2}\b/g, ' ');
  s = s.replace(/\([^)]*(?:official|video|lyric|audio|hq|bq|hd|128kbit|320kbit|aac|mp3|remaster|live|radio|edit|remix|mix|version|dirty|clean|\d{1,2}\.\d{1,2}\.\d{4})[^)]*\)/gi, ' ');
  s = s.replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ');
  s = s.replace(/\[[^\]]*\]/g, ' ');
  s = s.replace(/\s*\b(?:feat|ft|featuring)\.?\s+[^-–]+(?=\s*[-–])/gi, ' ');
  s = s.replace(/\b(?:feat|ft|featuring|vs)\.?(?=\s|$)/gi, ' ');
  s = s.replace(/\b(?:and|x)\b/gi, ' ');
  s = s.replace(/[-–.,;:|/\\]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  const base = s || String(rawName || '').replace(/\.[^.]+$/, '');
  if (!isDir && fullPath) {
    const songArtist = _dsmExtractSongArtist(rawName);
    if (!songArtist) {
      const artist = _dsmExtractFolderArtist(fullPath, false);
      if (artist && !base.toLowerCase().includes(artist.toLowerCase())) {
        return `${artist} ${base}`.trim();
      }
    }
  }
  return base;
}

function dsmCloseTileContextMenu() {
  const m = document.getElementById('dsm-tile-ctx-menu');
  if (m) m.remove();
}

function dsmShowTileContextMenu(ev, file, isFolder, isAudio) {
  dsmCloseTileContextMenu();
  const menu = document.createElement('div');
  menu.id = 'dsm-tile-ctx-menu';
  menu.className = 'dsm-tile-ctx-menu';
  menu.onclick = (e) => e.stopPropagation();

  const escP = escapeJs(file.path);
  const escName = escapeJs(file.name || '');
  const playHtml = isFolder
    ? `<button type="button" class="dsm-ctx-item" onclick="dsmCloseTileContextMenu(); dsmPlayFolderOrOpen('${escP}', ${Boolean(file._isVirtualFolder)})"><i class="fa-solid fa-play text-blue-500"></i><span>Ordner abspielen</span></button>`
    : (isAudio
      ? `<button type="button" class="dsm-ctx-item" onclick="dsmCloseTileContextMenu(); dsmPlaySingleAudioFile('${escP}')"><i class="fa-solid fa-play text-blue-500"></i><span>Titel abspielen</span></button>`
      : '');
  const expHtml = !isRemoteClient()
    ? `<button type="button" class="dsm-ctx-item" onclick="dsmCloseTileContextMenu(); openFolder('${escP}')"><i class="fa-regular fa-folder-open text-amber-500"></i><span>Im Explorer anzeigen</span></button>`
    : '';
  const isVideoTile = !isFolder && !isAudio && _dsmLooksLikeVideoMedia(file.name || '', file.path || '');
  const appleCtxHtml = (!isRemoteClient() && (isAudio || (isFolder && !_dsmLooksLikeVideoMedia(file.name || '', file.path || ''))))
    ? `<button type="button" class="dsm-ctx-item" onclick="dsmCloseTileContextMenu(); dsmOpenAppleMusicExportModal({ ${isFolder ? `folder: '${escP}'` : `paths: ['${escP}']`}, label: '${escName}' })"><i class="fa-brands fa-apple text-blue-500"></i><span>An iTunes / Apple Music senden…</span></button>`
    : '';
  const offlineCtxHtml = (isRemoteClient() && isFolder && !_dsmLooksLikeVideoMedia(file.name || '', file.path || ''))
    ? `<button type="button" class="dsm-ctx-item" onclick="dsmCloseTileContextMenu(); dsmSaveAlbumOffline('${escP}', '${escName}')"><i class="fa-solid fa-cloud-arrow-down text-blue-500"></i><span>Offline speichern (Album)</span></button>`
    : '';

  menu.innerHTML = `
    <button type="button" class="dsm-ctx-item is-primary" onclick="dsmCloseTileContextMenu(); dsmOpenCoverSearchModal('${escP}', ${isFolder ? 'true' : 'false'}, '${escName}')">
      <i class="fa-regular fa-image text-blue-500"></i>
      <span>Cover suchen &amp; zuweisen<br>(bis 3 Stk.)</span>
    </button>
    <button type="button" class="dsm-ctx-item" onclick="dsmCloseTileContextMenu(); dsmPickLocalCoverDirect('${escP}', ${isFolder ? 'true' : 'false'}, '${escName}')">
      <i class="fa-solid fa-file-image text-emerald-500"></i>
      <span>Lokales Bild zuweisen…</span>
    </button>
    ${offlineCtxHtml}
    ${appleCtxHtml}
    ${playHtml}
    ${expHtml}
  `;
  document.body.appendChild(menu);

  const mw = 260;
  const mh = menu.offsetHeight || 145;
  const left = Math.max(8, Math.min(window.innerWidth - mw - 8, ev.clientX));
  const top = Math.max(8, Math.min(window.innerHeight - mh - 8, ev.clientY));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  menu.style.width = mw + 'px';

  const onDocClick = () => {
    dsmCloseTileContextMenu();
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('contextmenu', onDocClick);
  };
  setTimeout(() => {
    document.addEventListener('click', onDocClick);
    document.addEventListener('contextmenu', onDocClick);
  }, 20);
}

function dsmOpenCoverSearchForActive() {
  const path = state.activePreviewPath || (_dsmMusic && _dsmMusic.currentPath) || '';
  if (!path) return;
  const f = (state.currentFiles || []).find(x => x.path === path);
  const isDir = Boolean(f && (f.is_dir || f._isVirtualFolder));
  const name = (f && f.name) || path.split('\\').pop() || path;
  dsmOpenCoverSearchModal(path, isDir, name);
}

function _dsmResolveCoverPair(path, isDir, rawName) {
  const norm = String(path || '').replace(/\//g, '\\').replace(/\\+$/, '');
  const baseName = rawName || norm.split('\\').pop() || norm;
  const _dirOfPath = (p) => {
    const np = String(p || '').replace(/\//g, '\\').replace(/\\+$/, '');
    const i = np.lastIndexOf('\\');
    return i > 2 ? np.slice(0, i).toLowerCase() : '';
  };
  let isVideo = _dsmLooksLikeVideoMedia(baseName, norm);
  if (isDir && isVideo) {
    const dirLowCheck = norm.toLowerCase();
    const inDir = (state.currentFiles || []).filter(x => x && !x.is_dir && _dirOfPath(x.path) === dirLowCheck);
    const hasAudio = inDir.some(x => _dsmIsAudioFile(x));
    const hasVid = inDir.some(x => /\.(?:mkv|mp4|m4v|mov|avi|wmv|webm|ts|m2ts|flv|mpg|mpeg)$/i.test(x.name || ''));
    if (hasAudio && !hasVid) isVideo = false;
  }
  if (isVideo) {
    return {
      isVideo: true,
      songPath: isDir ? '' : norm,
      songName: isDir ? '' : baseName,
      folderPath: isDir ? norm : '',
      folderName: isDir ? baseName : '',
    };
  }
  if (!isDir) {
    const lastSep = norm.lastIndexOf('\\');
    const parentDir = lastSep > 2 ? norm.slice(0, lastSep) : '';
    const parentName = parentDir ? (parentDir.split('\\').pop() || '') : '';
    const validFolder = Boolean(parentDir && !_dsmIsGenericCoverFolderName(parentName));
    return {
      isVideo: false,
      songPath: norm,
      songName: baseName,
      folderPath: validFolder ? parentDir : '',
      folderName: validFolder ? parentName : '',
    };
  }
  // Ordner geöffnet: prüfen, ob gerade ein Song aus diesem Ordner aktiv ist (oder genau 1 Audio-Titel darin liegt)
  const dirLow = norm.toLowerCase();
  let songPath = '';
  let songName = '';
  const candidates = [state.activePreviewPath, _dsmMusic && _dsmMusic.currentPath].filter(Boolean);
  for (const cand of candidates) {
    const fObj = (state.currentFiles || []).find(x => x.path === cand);
    const isAud = fObj ? (!fObj.is_dir && _dsmIsAudioFile(fObj)) : /\.(?:mp3|m4a|m4b|flac|wav|aac|ogg|wma|opus)$/i.test(cand);
    if (isAud && _dirOfPath(cand) === dirLow) {
      songPath = cand;
      songName = (fObj && fObj.name) || cand.split('\\').pop() || cand;
      break;
    }
  }
  if (!songPath) {
    const dirAudios = (state.currentFiles || []).filter(x => !x.is_dir && _dsmIsAudioFile(x) && _dirOfPath(x.path) === dirLow);
    if (dirAudios.length === 1) {
      songPath = dirAudios[0].path;
      songName = dirAudios[0].name || songPath.split('\\').pop() || songPath;
    }
  }
  return {
    isVideo: false,
    songPath,
    songName,
    folderPath: norm,
    folderName: baseName,
  };
}

function _dsmExtractSongTitle(rawName, folderArtist = '') {
  let s = String(rawName || '').replace(/\.[^.]+$/, '').trim();
  if (!s) return '';
  s = s.replace(/^\d{1,3}\s*[.)]\s+/, '');
  s = s.replace(/^\d{1,3}\s*[-–_]\s+(?=.+?\s+[-–]\s+)/, '');
  s = s.replace(/^(?:0\d|\d{2,3})\s+(?=[A-Za-zÄÖÜäöüß].+?\s+[-–]\s+)/, '');
  const m = s.match(/^(.+?)\s+[-–]\s+(.+)$/);
  let title = m ? m[2] : s.replace(/^\d{1,3}\s*[-–_.]\s*/, '');
  if (!m) {
    // Kompakte Bindestrich-Namen wie "01-acdc-realize" -> doppelten Ordner-Künstler vorn entfernen
    const faComp = String(folderArtist || '').toLowerCase().replace(/[^a-z0-9äöüß]+/g, '');
    const mDash = title.match(/^([A-Za-z0-9ÄÖÜäöüß]+)[-–_](.+)$/);
    if (mDash) {
      const pComp = mDash[1].toLowerCase().replace(/[^a-z0-9äöüß]+/g, '');
      if (faComp && faComp.length >= 3 && (pComp === faComp || faComp.startsWith(pComp) && pComp.length >= 3)) {
        title = mDash[2];
      } else if (!faComp && pComp.length >= 3 && mDash[2].trim().length >= 3) {
        title = mDash[2];
      }
    }
  }
  title = title.replace(/[_]+/g, ' ');
  title = title.replace(/\([^)]*(?:official|video|lyric|audio|hq|bq|hd|128kbit|320kbit|aac|mp3|remaster|live|radio|edit|remix|mix|version|dirty|clean|\d{1,2}\.\d{1,2}\.\d{4})[^)]*\)/gi, ' ');
  title = title.replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ');
  title = title.replace(/\[[^\]]*\]/g, ' ');
  title = title.replace(/\s+/g, ' ').trim();
  return title;
}

function _dsmExtractFolderAlbum(fullPath, isDir = false) {
  const norm = String(fullPath || '').replace(/\//g, '\\').replace(/\\+$/, '');
  const parts = norm.split('\\').filter(Boolean);
  if (parts.length < (isDir ? 1 : 2)) return { artist: '', album: '', full: '' };
  let folderName = isDir ? parts[parts.length - 1] : parts[parts.length - 2];
  if (!isDir && /^(?:cd|disc|disk|part|vol|seite|side)\s*\d*\b/i.test(folderName) && parts.length >= 3) {
    folderName = parts[parts.length - 3];
  }
  const cleanFolder = folderName.trim();
  if (!cleanFolder || _dsmIsGenericCoverFolderName(cleanFolder)) return { artist: '', album: '', full: '' };
  const artist = _dsmExtractFolderArtist(fullPath, isDir);
  let album = cleanFolder;
  if (artist) {
    const m = cleanFolder.match(/^.+?\s+[-–]\s+(.+)$/);
    if (m) album = m[1].trim();
  }
  album = album.replace(/[_]+/g, ' ').replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  const full = artist && album ? `${artist} · ${album}` : (album || cleanFolder);
  return { artist, album, full };
}

function _dsmRenderCoverQuickChips(tagMeta = null) {
  const chipsBar = document.getElementById('cover-search-quick-chips');
  if (!chipsBar) return;
  if (_dsmCoverSearch.isVideo) {
    chipsBar.innerHTML = '';
    chipsBar.classList.add('hidden');
    return;
  }

  const isDir = Boolean(_dsmCoverSearch.isDir);
  const path = _dsmCoverSearch.targetPath;
  const targetName = _dsmCoverSearch.targetName;
  const folderInfo = _dsmExtractFolderAlbum(path, isDir);
  const songArtist = !isDir ? _dsmExtractSongArtist(targetName) : '';
  const songTitle = !isDir ? _dsmExtractSongTitle(targetName, folderInfo.artist) : '';

  const chips = [];
  const seen = new Set();
  const addChip = (icon, label, artistVal, titleVal) => {
    const a = String(artistVal || '').trim();
    const t = String(titleVal || '').trim();
    if (!a && !t) return;
    const key = `${a.toLowerCase()}|${t.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    chips.push({ icon, label, artistVal: a, titleVal: t });
  };

  if (isDir) {
    if (folderInfo.artist) addChip('fa-solid fa-user', `Nur ${folderInfo.artist}`, folderInfo.artist, '');
    if (folderInfo.artist && folderInfo.album) addChip('fa-solid fa-compact-disc', `Album: ${folderInfo.artist} · ${folderInfo.album}`, folderInfo.artist, folderInfo.album);
    else if (folderInfo.album) addChip('fa-solid fa-compact-disc', `Album: ${folderInfo.album}`, '', folderInfo.album);
  } else {
    if (songArtist) addChip('fa-solid fa-user', `Nur ${songArtist}`, songArtist, '');
    if (songArtist && songTitle) addChip('fa-solid fa-music', `${songArtist} · ${songTitle}`, songArtist, songTitle);
    if (songTitle) addChip('fa-solid fa-tag', `Nur Titel: ${songTitle}`, '', songTitle);
    if (folderInfo.artist && folderInfo.artist.toLowerCase() !== songArtist.toLowerCase()) {
      addChip('fa-solid fa-user', `Ordner: ${folderInfo.artist}`, folderInfo.artist, '');
    }
    if (folderInfo.album) {
      addChip('fa-solid fa-compact-disc', `Album: ${folderInfo.full}`, folderInfo.artist, folderInfo.album);
    }
    if (tagMeta && typeof tagMeta === 'object') {
      const ta = String(tagMeta.artist || '').trim();
      const tt = String(tagMeta.title || '').trim();
      const talb = String(tagMeta.album || '').trim();
      if (tt) {
        addChip('fa-solid fa-music', `Tag: ${ta || songArtist || folderInfo.artist ? `${ta || songArtist || folderInfo.artist} · ` : ''}${tt}`, ta || songArtist || folderInfo.artist, tt);
      }
      if (talb) {
        addChip('fa-solid fa-compact-disc', `Tag-Album: ${talb}`, ta || songArtist, talb);
      }
      if (ta && ta.toLowerCase() !== songArtist.toLowerCase()) {
        addChip('fa-solid fa-user', `Tag: ${ta}`, ta, '');
      }
    }
  }

  if (!chips.length) {
    chipsBar.innerHTML = '';
    chipsBar.classList.add('hidden');
    return;
  }

  chipsBar.innerHTML = `<span class="text-slate-400 mr-1">Schnellsuche:</span>` + chips.map(ch => {
    const escA = escapeJs(ch.artistVal);
    const escT = escapeJs(ch.titleVal);
    return `<button type="button" class="dsm-subchip max-w-[260px]" onclick="dsmQuickCoverQuery('${escA}', '${escT}')"><i class="${ch.icon} text-blue-500 text-[10px]"></i><span class="truncate">${escapeHtml(ch.label)}</span></button>`;
  }).join('');
  chipsBar.classList.remove('hidden');
}

function _dsmApplyCoverSearchTarget() {
  const modal = document.getElementById('modal-cover-search');
  const lbl = document.getElementById('cover-search-target-label');
  const artistInp = document.getElementById('cover-search-artist');
  const inp = document.getElementById('cover-search-input');
  const embWrap = document.getElementById('cover-embed-opt-wrap');
  const scopeBar = document.getElementById('cover-search-scope-bar');
  const btnSong = document.getElementById('btn-cover-scope-song');
  const btnFolder = document.getElementById('btn-cover-scope-folder');
  const scopeHint = document.getElementById('cover-search-scope-hint');
  if (!modal) return;

  const isDir = Boolean(_dsmCoverSearch.isDir);
  const path = _dsmCoverSearch.targetPath;
  const targetName = _dsmCoverSearch.targetName;
  const isVideo = Boolean(_dsmCoverSearch.isVideo);

  _dsmCoverSearch.selectedUrls = [];
  _dsmCoverSearch.results = [];
  _dsmCoverSearch.dirtyRemoved = false;
  _dsmCoverSearch.existingManualCount = 0;
  _dsmCoverSearch.maxManual = 3;
  _dsmCoverSearch.hasEmbedded = false;
  _dsmCoverSearch._tagUpgraded = false;

  const embChk = document.getElementById('cover-embed-primary');
  if (embChk) embChk.checked = false;

  const folderInfo = _dsmExtractFolderAlbum(path, isDir);
  const activeArtist = isVideo
    ? ''
    : (isDir
      ? folderInfo.artist
      : (_dsmExtractSongArtist(targetName) || folderInfo.artist));
  const titleOrAlbum = isVideo
    ? _dsmBuildSmartCoverQuery(targetName, isDir, path)
    : (isDir
      ? (folderInfo.album || _dsmBuildSmartCoverQuery(targetName, true, path))
      : (_dsmExtractSongTitle(targetName, folderInfo.artist) || _dsmBuildSmartCoverQuery(targetName, false, path)));

  _dsmCoverSearch.folderArtist = activeArtist;
  _dsmCoverSearch.activeArtist = activeArtist;

  if (lbl) {
    const prefix = isVideo ? 'Video: ' : (isDir ? 'Ordner / Album: ' : 'Song: ');
    lbl.textContent = prefix + targetName;
  }
  if (artistInp) {
    artistInp.value = activeArtist;
    artistInp.closest('.dsm-cov-field-wrap')?.classList.toggle('hidden', isVideo);
  }
  if (inp) inp.value = titleOrAlbum;
  if (embWrap) {
    embWrap.classList.toggle('hidden', isVideo);
    const embLbl = document.getElementById('cover-embed-opt-label');
    if (embLbl) {
      embLbl.textContent = isDir
        ? 'Cover #1 in alle Songs dieses Albums einbetten'
        : 'Cover #1 zusätzlich in Song-Datei einbetten (überschreibt eingebettetes Cover)';
    }
  }
  const tabsBar = document.getElementById('cover-modal-tabs');
  if (tabsBar) tabsBar.classList.toggle('hidden', !(isDir && !isVideo));
  if (isDir && !isVideo) {
    _dsmAlbumEditState.path = path;
  }
  dsmSwitchCoverModalTab('covers');

  if (scopeBar) {
    const canSwitch = Boolean(!isVideo && _dsmCoverSearch.songPath && _dsmCoverSearch.folderPath);
    scopeBar.classList.toggle('hidden', !canSwitch);
    if (canSwitch) {
      if (btnSong) {
        btnSong.classList.toggle('is-active', !isDir);
        btnSong.title = `Cover nur für den Song „${_dsmCoverSearch.songName}“ zuweisen`;
      }
      if (btnFolder) {
        btnFolder.classList.toggle('is-active', isDir);
        btnFolder.title = `Cover für den gesamten Ordner „${_dsmCoverSearch.folderName}“ zuweisen`;
      }
      if (scopeHint) {
        scopeHint.textContent = isDir
          ? `Album-Cover für „${_dsmCoverSearch.folderName}“ (läuft im Player immer zusätzlich im Wechsel mit)`
          : 'Eigenes Song-Cover (Album-Cover läuft im Player zusätzlich im Wechsel mit)';
      }
    }
  }

  _dsmRenderCoverQuickChips(null);
  _dsmSyncCoverSearchSelectionUi();
  dsmLoadCurrentCoversStrip();
  dsmRunCoverSearch();
}

function dsmSwitchCoverSearchScope(toDir) {
  const wantDir = Boolean(toDir);
  if (wantDir && !_dsmCoverSearch.folderPath) return;
  if (!wantDir && !_dsmCoverSearch.songPath) return;
  if (_dsmCoverSearch.isDir === wantDir) return;
  _dsmCoverSearch.isDir = wantDir;
  _dsmCoverSearch.targetPath = wantDir ? _dsmCoverSearch.folderPath : _dsmCoverSearch.songPath;
  _dsmCoverSearch.targetName = wantDir ? _dsmCoverSearch.folderName : _dsmCoverSearch.songName;
  _dsmApplyCoverSearchTarget();
}

function dsmOpenCoverSearchModal(path, isDir = false, rawName = '') {
  const pair = _dsmResolveCoverPair(path, Boolean(isDir), rawName);
  _dsmCoverSearch.targetPath = path;
  _dsmCoverSearch.isDir = Boolean(isDir);
  _dsmCoverSearch.targetName = rawName || path.split('\\').pop() || path;
  _dsmCoverSearch.isVideo = pair.isVideo;
  _dsmCoverSearch.songPath = pair.songPath;
  _dsmCoverSearch.songName = pair.songName;
  _dsmCoverSearch.folderPath = pair.folderPath;
  _dsmCoverSearch.folderName = pair.folderName;
  _dsmCoverSearch.artistOnly = '';

  const modal = document.getElementById('modal-cover-search');
  if (!modal) return;
  modal.classList.remove('hidden');
  _dsmApplyCoverSearchTarget();
}

async function dsmLoadCurrentCoversStrip() {
  const strip = document.getElementById('cover-current-strip');
  const path = _dsmCoverSearch.targetPath;
  const isDir = Boolean(_dsmCoverSearch.isDir);
  if (!strip || !path) return;
  try {
    const bust = Date.now();
    const r = await fetch('/api/audio-covers?path=' + encodeURIComponent(path) + '&_t=' + bust);
    const d = await r.json();
    if (d && d.tags && !_dsmCoverSearch.isDir && !_dsmCoverSearch.isVideo && _dsmCoverSearch.targetPath === path) {
      _dsmRenderCoverQuickChips(d.tags);
      if (!_dsmCoverSearch._tagUpgraded) {
        const ta = String(d.tags.artist || '').trim();
        const tt = String(d.tags.title || '').trim();
        const artistInp = document.getElementById('cover-search-artist');
        const titleInp = document.getElementById('cover-search-input');
        const curA = artistInp ? artistInp.value.trim() : '';
        const curT = titleInp ? titleInp.value.trim() : '';
        const curAComp = curA.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '');
        const taComp = ta.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '');
        const betterArtist = Boolean(ta && (curA === '' || (taComp === curAComp && ta !== curA)));
        const betterTitle = Boolean(tt && (curT === '' || (/[a-z0-9]-[a-z0-9]/i.test(curT) && !/[a-z0-9]-[a-z0-9]/i.test(tt))));
        if (betterArtist || betterTitle) {
          _dsmCoverSearch._tagUpgraded = true;
          if (betterArtist && artistInp) artistInp.value = ta;
          if (betterTitle && titleInp) titleInp.value = tt;
          dsmRunCoverSearch();
        }
      }
    }
    const list = (d && Array.isArray(d.covers)) ? d.covers : [];
    const maxManual = Math.max(1, Number((d && d.max_manual) || 3));
    const manualCnt = Number.isFinite(Number(d && d.manual_count))
      ? Number(d.manual_count)
      : list.filter(c => !c.is_embedded && (isDir || c.scope !== 'folder')).length;
    _dsmCoverSearch.existingManualCount = Math.max(0, manualCnt);
    _dsmCoverSearch.maxManual = maxManual;
    _dsmCoverSearch.hasEmbedded = list.some(c => Boolean(c.is_embedded) && (isDir || c.scope !== 'folder'));
    _dsmSyncCoverSearchSelectionUi();

    if (!list.length) {
      strip.innerHTML = '';
      strip.classList.add('hidden');
      return;
    }

    if (!isDir) {
      const ownCovers = list.filter(c => c.scope !== 'folder');
      const folderCovers = list.filter(c => c.scope === 'folder');
      if (!ownCovers.length && folderCovers.length > 0) {
        const inheritedHtml = folderCovers.slice(0, 4).map((cov) => {
          const sep = cov.url.includes('?') ? '&' : '?';
          const imgUrl = String(cov.url || '').startsWith('data:') ? cov.url : `${cov.url}${sep}_t=${bust}`;
          const badgeLabel = cov.label || 'Album-Cover';
          return `<div class="dsm-cur-cov-card is-inherited" title="Aktuell vom Album übernommen: ${escapeHtml(cov.file_path || badgeLabel)}">
            <div class="dsm-cur-cov-thumb">
              <img src="${escapeHtml(imgUrl)}" alt="">
              <span class="dsm-cur-cov-badge-folder">Album</span>
            </div>
            <div class="dsm-cur-cov-lbl">${escapeHtml(badgeLabel)}</div>
          </div>`;
        }).join('');
        strip.innerHTML = `
          <div class="flex items-center justify-between gap-2 mb-2">
            <span class="text-[11px] font-bold text-slate-300 dsm-cur-cov-hdr">Noch kein eigenes Song-Cover – nutzt aktuell das Album-Cover</span>
            <span class="text-[10.5px] text-slate-400">0 / ${maxManual} manuell – wähle unten bis zu ${maxManual} eigene Song-Cover</span>
          </div>
          <div class="flex flex-wrap items-start gap-2.5">${inheritedHtml}</div>
        `;
        strip.classList.remove('hidden');
        return;
      }
      const displayList = ownCovers.length ? ownCovers : list;
      const cardsHtml = displayList.map((cov, idx) => {
        const sep = cov.url.includes('?') ? '&' : '?';
        const imgUrl = String(cov.url || '').startsWith('data:') ? cov.url : `${cov.url}${sep}_t=${bust}`;
        const escFp = escapeJs(cov.file_path || '');
        const isEmb = Boolean(cov.is_embedded);
        const badgeLabel = isEmb ? 'Eingebettet' : (cov.label || `Cover ${idx + 1}`);
        const tip = isEmb
          ? 'Eingebettetes Cover aus Audiodatei entfernen'
          : `Song-Cover-Datei entfernen (Papierkorb): ${cov.file_path || cov.label}`;
        return `<div class="dsm-cur-cov-card" title="${escapeHtml(cov.file_path || badgeLabel)}">
          <div class="dsm-cur-cov-thumb">
            <img src="${escapeHtml(imgUrl)}" alt="">
            <span class="dsm-cur-cov-idx">${idx + 1}</span>
            <button type="button" class="dsm-cur-cov-del" onclick="dsmRemoveAssignedCover('${escFp}', ${isEmb ? 'true' : 'false'})" title="${escapeHtml(tip)}">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
          <div class="dsm-cur-cov-lbl">${escapeHtml(badgeLabel)}</div>
        </div>`;
      }).join('');
      const extraAlbHtml = folderCovers.slice(0, 4).map((cov) => {
        const sep = cov.url.includes('?') ? '&' : '?';
        const imgUrl = String(cov.url || '').startsWith('data:') ? cov.url : `${cov.url}${sep}_t=${bust}`;
        const badgeLabel = cov.label || 'Album-Cover';
        return `<div class="dsm-cur-cov-card is-inherited" title="Läuft im Player zusätzlich im Wechsel mit: ${escapeHtml(cov.file_path || badgeLabel)}">
          <div class="dsm-cur-cov-thumb">
            <img src="${escapeHtml(imgUrl)}" alt="">
            <span class="dsm-cur-cov-badge-folder">Album</span>
          </div>
          <div class="dsm-cur-cov-lbl">${escapeHtml(badgeLabel)}</div>
        </div>`;
      }).join('');
      const songStripHint = folderCovers.length > 0
        ? '× entfernt Song-Cover · Album-Cover laufen im Player im Wechsel mit'
        : '× entfernt einzelnes Song-Cover (Album-Cover bleibt unberührt)';
      strip.innerHTML = `
        <div class="flex items-center justify-between gap-2 mb-2">
          <span class="text-[11px] font-bold text-slate-300 dsm-cur-cov-hdr">Aktuelle Song-Cover (${displayList.length} · ${manualCnt} / ${maxManual} manuell)</span>
          <span class="text-[10.5px] text-slate-400">${songStripHint}</span>
        </div>
        <div class="flex flex-wrap items-start gap-2.5">${cardsHtml}${extraAlbHtml}</div>
      `;
      strip.classList.remove('hidden');
      return;
    }

    const cardsHtml = list.map((cov, idx) => {
      const sep = cov.url.includes('?') ? '&' : '?';
      const imgUrl = String(cov.url || '').startsWith('data:') ? cov.url : `${cov.url}${sep}_t=${bust}`;
      const escFp = escapeJs(cov.file_path || '');
      const isEmb = Boolean(cov.is_embedded);
      const isRo = Boolean(cov.read_only);
      const badgeLabel = cov.label || (isEmb ? 'Eingebettet (Album)' : `Cover ${idx + 1}`);
      const tip = isRo
        ? 'Eingebettetes Cover aus allen Songs dieses Albums entfernen'
        : (isEmb
          ? 'Eingebettetes Cover aus Audiodatei entfernen'
          : `Album-Cover-Datei entfernen (Papierkorb): ${cov.file_path || cov.label}`);
      const delBtnHtml = isRo
        ? `<span class="dsm-cur-cov-badge-folder">Eingebettet</span><button type="button" class="dsm-cur-cov-del" onclick="dsmRemoveAssignedCover('', true)" title="${escapeHtml(tip)}"><i class="fa-solid fa-xmark"></i></button>`
        : `<button type="button" class="dsm-cur-cov-del" onclick="dsmRemoveAssignedCover('${escFp}', ${isEmb ? 'true' : 'false'})" title="${escapeHtml(tip)}"><i class="fa-solid fa-xmark"></i></button>`;
      const embedBtnHtml = (!isEmb && isDir && cov.file_path)
        ? `<button type="button" class="dsm-cur-cov-embed-btn" onclick="event.stopPropagation(); dsmEmbedSingleFolderCover('${escFp}')" title="Dieses Cover in alle Songs dieses Albums einbetten"><i class="fa-solid fa-file-import"></i> Einbetten</button>`
        : '';
      return `<div class="dsm-cur-cov-card${isRo ? ' is-inherited' : ''}" title="${escapeHtml(cov.file_path || badgeLabel)}">
        <div class="dsm-cur-cov-thumb">
          <img src="${escapeHtml(imgUrl)}" alt="">
          <span class="dsm-cur-cov-idx">${idx + 1}</span>
          ${delBtnHtml}
        </div>
        <div class="dsm-cur-cov-lbl">${escapeHtml(badgeLabel)}</div>
        ${embedBtnHtml}
      </div>`;
    }).join('');
    strip.innerHTML = `
      <div class="flex items-center justify-between gap-2 mb-2">
        <span class="text-[11px] font-bold text-slate-300 dsm-cur-cov-hdr">Aktuelle Album-Cover (${list.length} · ${manualCnt} / ${maxManual} manuell)</span>
        <span class="text-[10.5px] text-slate-400">× entfernt einzelnes manuelles Cover (Dateien landen sicher im Papierkorb)</span>
      </div>
      <div class="flex flex-wrap items-start gap-2.5">${cardsHtml}</div>
    `;
    strip.classList.remove('hidden');
  } catch (_) {
    strip.innerHTML = '';
    strip.classList.add('hidden');
  }
}

async function dsmRemoveAssignedCover(filePath, isEmbedded) {
  const path = _dsmCoverSearch.targetPath;
  const isDir = _dsmCoverSearch.isDir;
  if (!path) return;
  if (isDir && isEmbedded && !confirm('Eingebettetes Cover aus allen MP3/M4A-Dateien dieses Albums entfernen?')) {
    return;
  }
  const audioState = _dsmPauseAudioBeforeEmbed(path, isDir, Boolean(isEmbedded));
  try {
    const r = await fetch('/api/cover-remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_path: path,
        file_path: filePath || '',
        is_embedded: Boolean(isEmbedded),
      }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      showToast('Cover entfernen fehlgeschlagen: ' + ((d && d.error) || 'Unbekannter Fehler'), 'error');
      return;
    }
    showToast(isEmbedded ? 'Eingebettetes Cover entfernt.' : 'Cover in den Papierkorb verschoben.', 'success');
    _dsmCoverSearch.dirtyRemoved = true;
    _dsmSyncCoverSearchSelectionUi();
    await dsmLoadCurrentCoversStrip();
    _dsmRefreshCoverAfterAssign(path, isDir, { count: 0, embedded: false }, audioState, true);
  } catch (_) {
    showToast('Fehler beim Entfernen des Covers', 'error');
  }
}

function dsmQuickCoverQuery(artistVal = '', titleVal = '') {
  const artistInp = document.getElementById('cover-search-artist');
  const inp = document.getElementById('cover-search-input');
  if (artistInp) artistInp.value = String(artistVal || '').trim();
  if (inp) inp.value = String(titleVal || '').trim();
  dsmRunCoverSearch();
}

function dsmCloseCoverSearchModal() {
  const modal = document.getElementById('modal-cover-search');
  if (modal) modal.classList.add('hidden');
}

// ============================================================================
// V1.9.76: ALBUM / TITEL AN ITUNES / APPLE MUSIC SENDEN (NUR DESKTOP)
// ============================================================================
const _dsmAppleExport = {
  folder: '',
  paths: [],
  label: '',
  inspectData: null,
  busy: false,
};

function dsmOpenAppleMusicExportFromBanner() {
  if (isRemoteClient()) return;
  const curDir = (_dsmNav && _dsmNav.curDir) ? _dsmNav.curDir : '';
  const allScope = curDir ? _dsmGetFilesInScope(curDir, true) : (state.currentFiles || []);
  const scopeAudio = allScope.filter(f => f && !f.is_dir && !f._isVirtualFolder && _dsmIsAudioFile(f));
  const selAudio = scopeAudio.filter(f => state.selectedFilePaths && state.selectedFilePaths.has(f.path));
  const useSel = selAudio.length > 0 && selAudio.length < scopeAudio.length;
  const dirLabel = curDir ? (curDir.split('\\').pop() || curDir) : 'Aktuelle Audio-Auswahl';
  if (useSel) {
    dsmOpenAppleMusicExportModal({
      paths: selAudio.map(f => f.path),
      label: `${dirLabel} (${selAudio.length} ausgewählte Titel)`,
    });
  } else if (curDir) {
    dsmOpenAppleMusicExportModal({
      folder: curDir,
      label: dirLabel,
    });
  } else {
    dsmOpenAppleMusicExportModal({
      paths: scopeAudio.map(f => f.path),
      label: `${scopeAudio.length} Audio-Titel`,
    });
  }
}

function dsmOpenAppleMusicExportModal(opts = {}) {
  if (isRemoteClient()) {
    showToast('Apple Music / iTunes Import ist nur in der Desktop-App verfügbar.', 'info');
    return;
  }
  _dsmAppleExport.folder = opts.folder || '';
  _dsmAppleExport.paths = Array.isArray(opts.paths) ? opts.paths : [];
  _dsmAppleExport.label = opts.label || (_dsmAppleExport.folder ? _dsmAppleExport.folder.split('\\').pop() : 'Auswahl');
  _dsmAppleExport.inspectData = null;
  _dsmAppleExport.busy = false;

  const modal = document.getElementById('modal-apple-music-export');
  const srcLbl = document.getElementById('apple-export-source-label');
  const resBox = document.getElementById('apple-export-result-box');
  if (!modal) return;
  if (srcLbl) srcLbl.textContent = _dsmAppleExport.folder || _dsmAppleExport.label || '—';
  if (resBox) {
    resBox.classList.add('hidden');
    resBox.innerHTML = '';
  }
  modal.classList.remove('hidden');
  dsmRefreshAppleMusicInspect();
}

function dsmCloseAppleMusicExportModal() {
  if (_dsmAppleExport.busy) return;
  const modal = document.getElementById('modal-apple-music-export');
  if (modal) modal.classList.add('hidden');
}

function dsmUpdateAppleExportButtonState() {
  const btn = document.getElementById('btn-apple-export-run');
  const convChk = document.getElementById('apple-export-convert-chk');
  const d = _dsmAppleExport.inspectData;
  if (!btn) return;
  if (!d || !d.found || _dsmAppleExport.busy) {
    btn.disabled = true;
    return;
  }
  const willConvert = Boolean(convChk && convChk.checked && d.has_ffmpeg);
  const count = (d.native_count || 0) + (willConvert ? (d.convert_count || 0) : 0);
  btn.disabled = count <= 0;
  btn.innerHTML = `<i class="fa-solid fa-paper-plane"></i><span>${count > 0 ? `${count} Titel kopieren` : 'Keine kompatiblen Titel'}</span>`;
}

async function dsmRefreshAppleMusicInspect() {
  const dirEl = document.getElementById('apple-export-target-dir');
  const box = document.getElementById('apple-export-inspect-box');
  const convWrap = document.getElementById('apple-export-convert-wrap');
  const convChk = document.getElementById('apple-export-convert-chk');
  const titleEl = document.getElementById('apple-export-modal-title');
  const openLbl = document.getElementById('apple-export-open-app-lbl');
  const launchBtn = document.getElementById('btn-apple-launch-only');
  const runBtn = document.getElementById('btn-apple-export-run');

  if (runBtn) runBtn.disabled = true;
  if (box) box.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1.5 text-blue-500"></i>Prüfe Audiodateien &amp; Apple-Kompatibilität…';

  try {
    const r = await fetch('/api/apple-music/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        folder: _dsmAppleExport.folder,
        paths: _dsmAppleExport.paths,
      }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      if (box) box.innerHTML = `<span class="text-rose-500 font-semibold">${escapeHtml((d && d.error) || 'Prüfung fehlgeschlagen.')}</span>`;
      return;
    }
    _dsmAppleExport.inspectData = d;
    const appName = d.app_name || 'iTunes / Apple Music';
    if (titleEl) titleEl.textContent = `An ${appName} senden`;
    if (openLbl) openLbl.textContent = `${appName} nach dem Kopieren direkt öffnen (startet automatischen Import)`;
    if (launchBtn) launchBtn.innerHTML = `<i class="fa-brands fa-apple"></i><span>${escapeHtml(appName)} öffnen</span>`;

    if (dirEl) {
      if (d.found && d.target_dir) {
        dirEl.textContent = d.target_dir;
        dirEl.classList.remove('text-rose-400');
      } else {
        dirEl.innerHTML = '<span class="text-rose-500 font-semibold">Kein „Automatisch zu iTunes / Apple Music hinzufügen“-Ordner gefunden – bitte oben über „Ordner ändern…“ auswählen.</span>';
      }
    }

    const fmts = d.format_counts || {};
    const chipsHtml = Object.keys(fmts).sort().map(ext => {
      const entry = fmts[ext];
      if (entry.status === 'native') {
        return `<span class="dsm-apple-fmt-chip is-native"><i class="fa-solid fa-check"></i>${entry.count}× ${escapeHtml(ext)} (direkt abspielbar)</span>`;
      }
      if (entry.status === 'convert') {
        const dstTag = ext === 'FLAC' ? 'M4A / ALAC' : 'M4A / AAC';
        return `<span class="dsm-apple-fmt-chip is-convert"><i class="fa-solid fa-arrows-rotate"></i>${entry.count}× ${escapeHtml(ext)} → ${dstTag}</span>`;
      }
      return `<span class="dsm-apple-fmt-chip is-unsupported"><i class="fa-solid fa-xmark"></i>${entry.count}× ${escapeHtml(ext)} (nicht abspielbar)</span>`;
    }).join('');

    const notes = [];
    if ((d.native_count || 0) > 0 && (d.convert_count || 0) === 0 && (d.unsupported_count || 0) === 0) {
      notes.push(`<div class="text-emerald-600 dark:text-emerald-400 font-semibold mt-2"><i class="fa-solid fa-circle-check mr-1"></i>Alle ${d.native_count} Titel (${formatBytes(d.total_bytes || 0)}) sind direkt iPhone- &amp; ${escapeHtml(appName)}-kompatibel!</div>`);
    } else {
      if ((d.native_count || 0) > 0) {
        notes.push(`<div class="mt-2"><i class="fa-solid fa-check text-emerald-500 mr-1"></i><strong>${d.native_count} Titel</strong> sind direkt abspielbar (1:1 Kopie).</div>`);
      }
      if ((d.convert_count || 0) > 0) {
        notes.push(`<div class="mt-1"><i class="fa-solid fa-triangle-exclamation text-amber-500 mr-1"></i><strong>${d.convert_count} Titel</strong> sind in ${escapeHtml(appName)} nicht direkt abspielbar${d.has_ffmpeg ? ' und können automatisch nach M4A konvertiert werden.' : ' (FFmpeg nicht gefunden – werden übersprungen).'}</div>`);
      }
      if ((d.unsupported_count || 0) > 0) {
        notes.push(`<div class="mt-1 text-rose-500"><i class="fa-solid fa-circle-xmark mr-1"></i><strong>${d.unsupported_count} Titel</strong> haben ein nicht unterstütztes Format und werden übersprungen.</div>`);
      }
    }
    if ((d.cloud_skipped_count || 0) > 0) {
      notes.push(`<div class="mt-1 text-sky-500"><i class="fa-solid fa-cloud mr-1"></i>${d.cloud_skipped_count} Titel sind nur in der Cloud (werden nicht automatisch geladen).</div>`);
    }
    if ((d.ignored_non_audio || 0) > 0) {
      notes.push(`<div class="mt-1 text-[11px] text-slate-400">${d.ignored_non_audio} Nicht-Audiodateien (Cover-JPGs, Texte usw.) werden automatisch ignoriert.</div>`);
    }
    if (!chipsHtml) {
      notes.push('<div class="text-rose-500 font-semibold">Keine lokalen Audiodateien in diesem Ordner gefunden.</div>');
    }

    if (box) {
      box.innerHTML = `<div class="flex flex-wrap gap-1.5">${chipsHtml}</div>${notes.join('')}`;
    }
    if (convWrap) {
      const showConv = (d.convert_count || 0) > 0;
      convWrap.classList.toggle('hidden', !showConv);
      if (convChk) {
        convChk.disabled = !d.has_ffmpeg;
        convChk.checked = Boolean(d.has_ffmpeg && showConv);
      }
    }

    // Album-Gruppierung & Cover-Vorschau befüllen
    const albumCard = document.getElementById('apple-export-album-card');
    const albumBadge = document.getElementById('apple-export-album-badge');
    const singleBox = document.getElementById('apple-export-single-album-box');
    const multiNote = document.getElementById('apple-export-multi-album-note');
    const covImg = document.getElementById('apple-export-cover-preview');
    const albInp = document.getElementById('apple-export-album-input');
    const artInp = document.getElementById('apple-export-artist-input');
    const compChk = document.getElementById('apple-export-comp-chk');
    const totalExportable = (d.native_count || 0) + (d.convert_count || 0);

    if (albumCard) {
      albumCard.classList.toggle('hidden', totalExportable <= 0);
      if (totalExportable > 0) {
        const sa = d.single_album || null;
        if (sa) {
          if (albumBadge) albumBadge.textContent = sa.is_compilation ? 'Sampler / Compilation' : '1 Album';
          if (singleBox) singleBox.classList.remove('hidden');
          if (multiNote) multiNote.classList.add('hidden');
          if (albInp) albInp.value = sa.album_title || '';
          if (artInp) artInp.value = sa.album_artist || '';
          if (compChk) compChk.checked = Boolean(sa.is_compilation);
          if (covImg) {
            covImg.src = sa.cover_dir
              ? `/api/folder-cover?path=${encodeURIComponent(sa.cover_dir)}&_t=${Date.now()}`
              : '/static/default-cover.gif';
            covImg.onerror = () => { covImg.onerror = null; covImg.src = '/static/default-cover.gif'; };
          }
        } else {
          const ac = Number(d.album_count || 0);
          if (albumBadge) albumBadge.textContent = `${ac} Alben`;
          if (singleBox) singleBox.classList.add('hidden');
          if (multiNote) {
            multiNote.textContent = `Es wurden ${ac} Album-Ordner erkannt – jeder Ordner wird automatisch mit eigenem Albumnamen, Album-Künstler/Compilation und Ordner-Cover zusammengefasst.`;
            multiNote.classList.remove('hidden');
          }
        }
      }
    }
    dsmUpdateAppleExportButtonState();
  } catch (e) {
    if (box) box.innerHTML = `<span class="text-rose-500">Fehler bei der Formatprüfung: ${escapeHtml(e.message || e)}</span>`;
  }
}

async function dsmPickAppleMusicTargetFolder() {
  try {
    const r = await fetch('/api/apple-music/set-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ browse: true }),
    });
    const d = await r.json();
    if (d && d.cancelled) return;
    if (!r.ok || !d.ok) {
      showToast((d && d.error) || 'Ordner konnte nicht gesetzt werden.', 'error');
      return;
    }
    showToast('Import-Ordner gespeichert.', 'success');
    dsmRefreshAppleMusicInspect();
  } catch (e) {
    showToast('Ordnerauswahl fehlgeschlagen: ' + (e.message || e), 'error');
  }
}

async function dsmRunAppleMusicExport() {
  if (_dsmAppleExport.busy) return;
  const d0 = _dsmAppleExport.inspectData;
  if (!d0 || !d0.found) return;
  const convChk = document.getElementById('apple-export-convert-chk');
  const openChk = document.getElementById('apple-export-open-app-chk');
  const unifyChk = document.getElementById('apple-export-unify-chk');
  const coverModeSel = document.getElementById('apple-export-cover-mode');
  const albInp = document.getElementById('apple-export-album-input');
  const artInp = document.getElementById('apple-export-artist-input');
  const compChk = document.getElementById('apple-export-comp-chk');
  const btn = document.getElementById('btn-apple-export-run');
  const resBox = document.getElementById('apple-export-result-box');

  _dsmAppleExport.busy = true;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Kopiere &amp; tagge…</span>';
  }
  if (resBox) {
    resBox.classList.remove('hidden');
    resBox.className = 'rounded-xl border border-blue-500/40 bg-blue-500/10 text-blue-600 dark:text-blue-300 p-3 text-xs';
    resBox.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Dateien werden sicher kopiert, Album-Tags &amp; Cover eingebettet…';
  }

  try {
    const payload = {
      folder: _dsmAppleExport.folder,
      paths: _dsmAppleExport.paths,
      target_dir: d0.target_dir,
      convert_incompatible: Boolean(convChk && convChk.checked),
      open_app: Boolean(openChk && openChk.checked),
      unify_album: Boolean(!unifyChk || unifyChk.checked),
      cover_mode: (coverModeSel && coverModeSel.value) ? coverModeSel.value : 'album',
    };
    if (d0.single_album) {
      if (albInp && albInp.value.trim()) payload.override_album = albInp.value.trim();
      if (artInp && artInp.value.trim()) payload.override_album_artist = artInp.value.trim();
      if (compChk) payload.override_compilation = Boolean(compChk.checked);
    }
    const r = await fetch('/api/apple-music/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      const msg = (d && d.error) || 'Übertragung fehlgeschlagen.';
      if (resBox) {
        resBox.className = 'rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 p-3 text-xs';
        resBox.innerHTML = `<i class="fa-solid fa-circle-xmark mr-1.5"></i>${escapeHtml(msg)}`;
      }
      showToast(msg, 'error');
      return;
    }
    const parts = [];
    if (d.copied > 0) parts.push(`${d.copied} kopiert`);
    if (d.converted > 0) parts.push(`${d.converted} nach M4A konvertiert`);
    if (d.tagged > 0) parts.push(`${d.tagged} als Album getaggt`);
    if (d.covers_embedded > 0) parts.push(`${d.covers_embedded} Cover eingebettet`);
    if (d.skipped_unsupported > 0) parts.push(`${d.skipped_unsupported} nicht abspielbar übersprungen`);
    if (d.skipped_cloud > 0) parts.push(`${d.skipped_cloud} Cloud-Dateien übersprungen`);
    const appNote = d.launched_app
      ? `${d.app_name || 'iTunes'} wurde gestartet – der Import läuft automatisch.`
      : `Öffne jetzt ${d.app_name || 'iTunes'}, damit die Titel automatisch importiert und fürs iPhone bereitgestellt werden.`;

    if (resBox) {
      resBox.className = 'rounded-xl border border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 p-3 text-xs space-y-1';
      resBox.innerHTML = `
        <div class="font-bold"><i class="fa-solid fa-circle-check mr-1.5"></i>Erfolgreich übertragen: ${escapeHtml(parts.join(' · '))}</div>
        <div>${escapeHtml(appNote)}</div>
      `;
    }
    showToast(`✓ ${parts.join(' · ')} → ${d.app_name || 'iTunes'}`, 'success');
  } catch (e) {
    if (resBox) {
      resBox.className = 'rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 p-3 text-xs';
      resBox.innerHTML = `<i class="fa-solid fa-circle-xmark mr-1.5"></i>Fehler: ${escapeHtml(e.message || e)}`;
    }
  } finally {
    _dsmAppleExport.busy = false;
    dsmUpdateAppleExportButtonState();
  }
}

async function dsmLaunchAppleMusicApp() {
  try {
    const r = await fetch('/api/apple-music/launch', { method: 'POST' });
    const d = await r.json();
    if (r.ok && d.ok) {
      showToast(`${d.app || 'iTunes'} wird gestartet…`, 'success');
    } else {
      showToast((d && d.app) || 'Konnte iTunes / Apple Music nicht starten.', 'info');
    }
  } catch (_) {}
}

// ============================================================================
// V2.0.7: OFFLINE-MUSIK-MODUS FÜR IPHONE / IPAD (INDEXEDDB + PWA, MAX 20 ALBEN)
// ============================================================================
const _dsmOffline = {
  dbName: 'dsm_offline_music_v1',
  dbVer: 1,
  maxAlbums: 20,
  db: null,
  savedIds: new Set(),
  limitGb: (() => {
    try {
      const v = Number(localStorage.getItem('dsm_offline_limit_gb'));
      return [1, 2, 3, 5].includes(v) ? v : 2;
    } catch (_) { return 2; }
  })(),
  dlAbort: null,
  dlActive: false,
  coverUrls: new Map(),
};

function _dsmOfflineAlbumId(folderPath) {
  return String(folderPath || '').trim().replace(/[\\/]+$/, '').toLowerCase();
}

function _dsmIsAlbumSavedOffline(folderPath) {
  return _dsmOffline.savedIds.has(_dsmOfflineAlbumId(folderPath));
}

function _dsmOfflineAudioMime(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  const map = {
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    wav: 'audio/wav',
    flac: 'audio/flac',
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    wma: 'audio/x-ms-wma',
  };
  return map[ext] || 'audio/mpeg';
}

function _dsmOfflineOpenDb() {
  if (_dsmOffline.db) return Promise.resolve(_dsmOffline.db);
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB wird von diesem Browser nicht unterstützt.'));
      return;
    }
    const req = indexedDB.open(_dsmOffline.dbName, _dsmOffline.dbVer);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('albums')) db.createObjectStore('albums', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('tracks')) {
        const ts = db.createObjectStore('tracks', { keyPath: 'key' });
        ts.createIndex('albumId', 'albumId', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      _dsmOffline.db = req.result;
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

async function _dsmOfflineGetAllAlbums() {
  const db = await _dsmOfflineOpenDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('albums', 'readonly');
    const req = tx.objectStore('albums').getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function _dsmOfflinePut(store, value) {
  const db = await _dsmOfflineOpenDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function _dsmOfflineDeleteAlbumDb(albumId) {
  const db = await _dsmOfflineOpenDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['albums', 'tracks'], 'readwrite');
    tx.objectStore('albums').delete(albumId);
    const ts = tx.objectStore('tracks');
    const idx = ts.index('albumId');
    const curReq = idx.openKeyCursor(IDBKeyRange.only(albumId));
    curReq.onsuccess = () => {
      const cur = curReq.result;
      if (cur) { ts.delete(cur.primaryKey); cur.continue(); }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dsmRefreshRemoteOfflineBadge() {
  if (!isRemoteClient()) return;
  try {
    const albums = await _dsmOfflineGetAllAlbums();
    _dsmOffline.savedIds = new Set(albums.map(a => a.id));
    const lbl = document.getElementById('remote-offline-label');
    if (lbl) lbl.textContent = 'Offline Musik';
    const bBtn = document.getElementById('dsm-banner-offline-btn');
    if (bBtn && _dsmNav && _dsmNav.curDir) {
      const saved = _dsmIsAlbumSavedOffline(_dsmNav.curDir);
      bBtn.classList.toggle('dsm-offline-saved-btn', saved);
      bBtn.innerHTML = `<i class="fa-solid ${saved ? 'fa-circle-check' : 'fa-cloud-arrow-down'} ${saved ? '' : 'text-blue-400'}"></i><span>${saved ? 'Offline bereit' : 'Offline speichern'}</span>`;
    }
  } catch (_) {}
}

function dsmHandleBannerOfflineBtn(folderPath, albumTitle) {
  if (_dsmIsAlbumSavedOffline(folderPath)) {
    dsmOpenOfflineMusicModal();
  } else {
    dsmSaveAlbumOffline(folderPath, albumTitle);
  }
}

async function dsmSetOfflineLimitGb(val) {
  const num = Number(val);
  if (![1, 2, 3, 5].includes(num)) return;
  _dsmOffline.limitGb = num;
  try { localStorage.setItem('dsm_offline_limit_gb', String(num)); } catch (_) {}
  try { await _dsmOfflinePut('meta', { key: 'limitGb', value: num }); } catch (_) {}
  dsmRenderOfflineModal();
}

async function dsmOpenOfflineMusicModal() {
  const modal = document.getElementById('modal-offline-music');
  if (!modal) return;
  modal.classList.remove('hidden');
  const warn = document.getElementById('offline-https-warning');
  if (warn) warn.classList.toggle('hidden', Boolean(window.isSecureContext));
  await dsmRenderOfflineModal();
}

function dsmCloseOfflineMusicModal() {
  const modal = document.getElementById('modal-offline-music');
  if (modal) modal.classList.add('hidden');
}

async function dsmRenderOfflineModal() {
  const listEl = document.getElementById('offline-albums-list');
  const albLbl = document.getElementById('offline-quota-albums');
  const byteLbl = document.getElementById('offline-quota-bytes');
  const fillEl = document.getElementById('offline-quota-fill');
  const selEl = document.getElementById('offline-limit-select');
  if (!listEl) return;

  _dsmOffline.coverUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
  _dsmOffline.coverUrls.clear();

  try {
    const db = await _dsmOfflineOpenDb();
    const savedLim = await new Promise(resolve => {
      try {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').get('limitGb');
        req.onsuccess = () => resolve(req.result ? req.result.value : null);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
    if ([1, 2, 3, 5].includes(Number(savedLim))) _dsmOffline.limitGb = Number(savedLim);
    if (selEl) selEl.value = String(_dsmOffline.limitGb);

    const albums = await _dsmOfflineGetAllAlbums();
    _dsmOffline.savedIds = new Set(albums.map(a => a.id));
    const totalBytes = albums.reduce((s, a) => s + Number(a.totalBytes || 0), 0);
    const maxBytes = _dsmOffline.limitGb * 1024 * 1024 * 1024;
    if (albLbl) albLbl.textContent = `${albums.length} / ${_dsmOffline.maxAlbums} Alben`;
    if (byteLbl) byteLbl.textContent = `${formatBytes(totalBytes)} von ${_dsmOffline.limitGb} GB belegt`;
    if (fillEl) {
      const pct = Math.min(100, (totalBytes / maxBytes) * 100);
      fillEl.style.width = pct.toFixed(1) + '%';
      fillEl.classList.toggle('bg-amber-500', pct >= 75 && pct < 95);
      fillEl.classList.toggle('bg-rose-500', pct >= 95 || albums.length >= _dsmOffline.maxAlbums);
      fillEl.classList.toggle('bg-blue-600', pct < 75 && albums.length < _dsmOffline.maxAlbums);
    }

    if (!albums.length) {
      listEl.innerHTML = `<div class="text-center py-6 px-3 rounded-xl border border-dashed border-slate-700 text-xs text-slate-400">
        Noch keine Alben offline gespeichert.<br>Öffne ein Musik-Album und tippe auf <strong>„Offline speichern“</strong>.
      </div>`;
      return;
    }

    albums.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    listEl.innerHTML = albums.map(alb => {
      let cov = '/static/default-cover.gif';
      if (alb.coverBlob && alb.coverBlob.size > 0) {
        cov = URL.createObjectURL(alb.coverBlob);
        _dsmOffline.coverUrls.set(alb.id, cov);
      }
      const escId = escapeJs(alb.id);
      const escTitle = escapeJs(alb.title || 'Album');
      return `<div class="dsm-offline-album-row flex items-center gap-3 p-2.5 rounded-xl border border-slate-700 bg-slate-950/40">
        <img src="${cov}" alt="" class="w-12 h-12 rounded-lg object-contain bg-slate-900 border border-slate-700 shrink-0 cursor-pointer" onclick="dsmOpenInPageOfflinePlayer('${escId}')" onerror="this.onerror=null;this.src='/static/default-cover.gif'">
        <div class="flex-1 min-w-0 cursor-pointer" onclick="dsmOpenInPageOfflinePlayer('${escId}')">
          <div class="dsm-off-title text-xs font-bold text-slate-100 truncate">${escapeHtml(alb.title || 'Album')}</div>
          <div class="dsm-off-sub text-[11px] text-slate-400">${alb.trackCount || 0} Titel · ${formatBytes(alb.totalBytes || 0)}</div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button type="button" onclick="dsmOpenInPageOfflinePlayer('${escId}')" class="h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold inline-flex items-center gap-1" title="Sofort offline abspielen (ohne WLAN/Netzwerk)">
            <i class="fa-solid fa-play text-[10px]"></i><span>Play</span>
          </button>
          <button type="button" onclick="dsmDeleteOfflineAlbum('${escId}', '${escTitle}')" class="h-8 w-8 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/25 text-rose-400 inline-flex items-center justify-center" title="Vom Offline-Speicher entfernen">
            <i class="fa-solid fa-trash text-[11px]"></i>
          </button>
        </div>
      </div>`;
    }).join('');
  } catch (e) {
    listEl.innerHTML = `<div class="text-xs text-rose-400 p-3">Offline-Speicher konnte nicht gelesen werden: ${escapeHtml(e.message || e)}</div>`;
  }
}

async function dsmDeleteOfflineAlbum(albumId, title) {
  if (!confirm(`„${title}“ wirklich vom Offline-Speicher entfernen?`)) return;
  await _dsmOfflineDeleteAlbumDb(albumId);
  showToast(`„${title}“ vom Offline-Speicher entfernt.`, 'info');
  await dsmRefreshRemoteOfflineBadge();
  await dsmRenderOfflineModal();
}

function dsmCancelOfflineDownload() {
  if (_dsmOffline.dlAbort) {
    try { _dsmOffline.dlAbort.abort(); } catch (_) {}
  }
}

async function dsmSaveAlbumOffline(folderPath, rawAlbumTitle = '') {
  if (!folderPath) return;
  if (_dsmOffline.dlActive) {
    showToast('Es läuft bereits ein Offline-Download.', 'info');
    dsmOpenOfflineMusicModal();
    return;
  }

  const albumId = _dsmOfflineAlbumId(folderPath);
  const albumTitle = (typeof _dsmCleanAlbumTitle === 'function' ? _dsmCleanAlbumTitle(rawAlbumTitle || folderPath.split(/[\\/]/).pop() || 'Album') : (rawAlbumTitle || 'Album'));

  // 1) Titel-Liste lokal ermitteln (oder via API nachladen), Cloud-Platzhalter strikt überspringen
  let tracks = _dsmGetScopeAudioFiles(folderPath);
  if (!tracks.length) {
    try {
      const r = await fetch('/api/folder-audio?path=' + encodeURIComponent(folderPath));
      if (r && r.ok) {
        const d = await r.json();
        if (d && Array.isArray(d.tracks)) tracks = _dsmSortMediaTracks(d.tracks);
      }
    } catch (_) {}
  }
  const localTracks = tracks.filter(t => t && !t.is_cloud_placeholder);
  if (!localTracks.length) {
    showToast('Keine lokal verfügbaren Audiodateien in diesem Album gefunden.', 'info');
    return;
  }

  const albumBytes = localTracks.reduce((s, t) => s + Number(t.size || 0), 0);
  const hasLossless = localTracks.some(t => /\.(flac|wav)$/i.test(t.name || ''));

  let existingAlbums = [];
  try { existingAlbums = await _dsmOfflineGetAllAlbums(); } catch (e) {
    showToast('Offline-Speicher nicht verfügbar (auf iOS bitte über HTTPS öffnen).', 'error');
    return;
  }
  const others = existingAlbums.filter(a => a.id !== albumId);
  const usedBytes = others.reduce((s, a) => s + Number(a.totalBytes || 0), 0);
  const maxBytes = _dsmOffline.limitGb * 1024 * 1024 * 1024;

  if (others.length >= _dsmOffline.maxAlbums) {
    showToast(`Limit erreicht: Maximal ${_dsmOffline.maxAlbums} Alben offline – bitte zuerst eines entfernen.`, 'error');
    dsmOpenOfflineMusicModal();
    return;
  }
  if (usedBytes + albumBytes > maxBytes) {
    showToast(`Nicht genug Offline-Platz (${formatBytes(albumBytes)} nötig, Limit ${_dsmOffline.limitGb} GB). Limit erhöhen oder Album entfernen.`, 'error');
    dsmOpenOfflineMusicModal();
    return;
  }
  if (hasLossless && albumBytes > 350 * 1024 * 1024) {
    if (!confirm(`Dieses Album enthält verlustfreie FLAC/WAV-Dateien (${formatBytes(albumBytes)}). Trotzdem offline aufs Gerät speichern?`)) {
      return;
    }
  }

  // Persistenter Speicher auf iOS/Android anfragen
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  } catch (_) {}

  await dsmOpenOfflineMusicModal();
  const dlCard = document.getElementById('offline-dl-card');
  const dlTitle = document.getElementById('offline-dl-title');
  const dlSub = document.getElementById('offline-dl-sub');
  const dlFill = document.getElementById('offline-dl-fill');

  _dsmOffline.dlActive = true;
  _dsmOffline.dlAbort = new AbortController();
  const sig = _dsmOffline.dlAbort.signal;

  if (dlCard) dlCard.classList.remove('hidden');
  if (dlTitle) dlTitle.textContent = `Speichere „${albumTitle}“…`;
  if (dlSub) dlSub.textContent = `0 / ${localTracks.length} Titel · 0 MB / ${formatBytes(albumBytes)}`;
  if (dlFill) dlFill.style.width = '2%';

  let savedBytes = 0;
  try {
    await _dsmOfflineDeleteAlbumDb(albumId);
    // Cover laden (optional — bei 2-CD-Alben notfalls auch aus CD 1 nachladen)
    let coverBlob = null;
    const coverCandidates = [folderPath];
    const firstTrackDir = localTracks[0] ? _dsmDirOf(localTracks[0]) : '';
    if (firstTrackDir && firstTrackDir.toLowerCase() !== folderPath.toLowerCase()) {
      coverCandidates.push(firstTrackDir);
    }
    for (const covDir of coverCandidates) {
      try {
        const cr = await fetch('/api/folder-cover?path=' + encodeURIComponent(covDir), { signal: sig });
        if (cr && cr.ok && cr.status === 200) {
          const cb = await cr.blob();
          if (cb && cb.size > 512) { coverBlob = cb; break; }
        }
      } catch (_) {}
    }

    for (let i = 0; i < localTracks.length; i++) {
      if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
      const tr = localTracks[i];
      const rawName = tr.name || tr.path.split(/[\\/]/).pop() || `track_${i + 1}.mp3`;
      const mime = _dsmOfflineAudioMime(rawName);
      if (dlSub) {
        dlSub.textContent = `Lied ${i + 1} / ${localTracks.length} · ${formatBytes(savedBytes)} / ${formatBytes(albumBytes)}`;
      }
      const trUrl = '/api/media/' + encodeURIComponent(rawName) + '?path=' + encodeURIComponent(tr.path);
      const res = await fetch(trUrl, { signal: sig });
      if (!res || !res.ok) throw new Error(`Titel fehlgeschlagen: ${rawName}`);
      const rawBlob = await res.blob();
      const typedBlob = rawBlob.type ? rawBlob : new Blob([rawBlob], { type: mime });
      savedBytes += typedBlob.size;

      await _dsmOfflinePut('tracks', {
        key: `${albumId}::${String(i).padStart(4, '0')}`,
        albumId,
        order: i,
        name: rawName,
        title: typeof _dsmCleanTrackTitle === 'function' ? _dsmCleanTrackTitle(rawName) : rawName.replace(/\.[^.]+$/, ''),
        ext: (rawName.split('.').pop() || 'mp3').toLowerCase(),
        size: typedBlob.size,
        mime,
        blob: typedBlob,
      });

      if (dlFill) {
        const pct = Math.min(100, Math.round(((i + 1) / localTracks.length) * 100));
        dlFill.style.width = pct + '%';
      }
    }

    await _dsmOfflinePut('albums', {
      id: albumId,
      folderPath,
      title: albumTitle,
      trackCount: localTracks.length,
      totalBytes: savedBytes,
      coverBlob,
      savedAt: Date.now(),
    });

    showToast(`✓ „${albumTitle}“ (${localTracks.length} Titel · ${formatBytes(savedBytes)}) offline gespeichert!`, 'success');
  } catch (err) {
    // Halb heruntergeladenes Album sauber aufräumen
    try { await _dsmOfflineDeleteAlbumDb(albumId); } catch (_) {}
    if (err && err.name === 'AbortError') {
      showToast('Offline-Download abgebrochen.', 'info');
    } else {
      showToast('Offline-Download fehlgeschlagen: ' + ((err && err.message) || err), 'error');
    }
  } finally {
    _dsmOffline.dlActive = false;
    _dsmOffline.dlAbort = null;
    if (dlCard) dlCard.classList.add('hidden');
    await dsmRefreshRemoteOfflineBadge();
    await dsmRenderOfflineModal();
    if (typeof renderResults === 'function') renderResults();
  }
}

async function dsmSaveSelectedAlbumsOffline() {
  if (_dsmOffline.dlActive) {
    showToast('Es läuft bereits ein Offline-Download.', 'info');
    dsmOpenOfflineMusicModal();
    return;
  }
  const curDir = (_dsmNav && _dsmNav.curDir) ? _dsmNav.curDir : '';
  const scopeAudio = curDir ? _dsmGetScopeAudioFiles(curDir) : (state.currentFiles || []).filter(f => f && !f.is_dir && !f._isVirtualFolder && _dsmIsAudioFile(f));
  const selAudio = scopeAudio.filter(f => state.selectedFilePaths && state.selectedFilePaths.has(f.path) && !f.is_cloud_placeholder);
  if (!selAudio.length) {
    showToast('Bitte zuerst ein oder mehrere Alben links anhaken.', 'info');
    return;
  }

  // Ausgewählte Titel sauber nach Album-Ordner gruppieren (2-CD / Disc-Unterordner als 1 Album zusammenfassen!)
  const groupMap = new Map();
  selAudio.forEach(tr => {
    const dir = _dsmAlbumRootDirOf(tr);
    if (!dir) return;
    const id = _dsmOfflineAlbumId(dir);
    if (!groupMap.has(id)) {
      const rawDirName = dir.split(/[\\/]/).filter(Boolean).pop() || 'Album';
      const title = typeof _dsmCleanAlbumTitle === 'function' ? _dsmCleanAlbumTitle(rawDirName) : rawDirName;
      groupMap.set(id, { id, folderPath: dir, title, tracks: [] });
    }
    groupMap.get(id).tracks.push(tr);
  });

  const groups = Array.from(groupMap.values()).map(g => ({
    ...g,
    tracks: typeof _dsmSortMediaTracks === 'function' ? _dsmSortMediaTracks(g.tracks) : g.tracks,
  }));
  if (!groups.length) return;
  if (groups.length === 1) {
    await dsmSaveAlbumOffline(groups[0].folderPath, groups[0].title);
    return;
  }

  let existingAlbums = [];
  try { existingAlbums = await _dsmOfflineGetAllAlbums(); } catch (_) {
    showToast('Offline-Speicher nicht verfügbar (auf iOS bitte über HTTPS öffnen).', 'error');
    return;
  }
  const batchIds = new Set(groups.map(g => g.id));
  const keptExisting = existingAlbums.filter(a => !batchIds.has(a.id));
  const totalAlbumCount = keptExisting.length + groups.length;
  if (totalAlbumCount > _dsmOffline.maxAlbums) {
    showToast(`Limit überschritten: ${keptExisting.length} bereits gespeichert + ${groups.length} gewählt > max. ${_dsmOffline.maxAlbums} Alben.`, 'error');
    dsmOpenOfflineMusicModal();
    return;
  }

  const batchBytes = groups.reduce((s, g) => s + g.tracks.reduce((ts, t) => ts + Number(t.size || 0), 0), 0);
  const keptBytes = keptExisting.reduce((s, a) => s + Number(a.totalBytes || 0), 0);
  const maxBytes = _dsmOffline.limitGb * 1024 * 1024 * 1024;
  if (keptBytes + batchBytes > maxBytes) {
    showToast(`Nicht genug Offline-Platz (${formatBytes(batchBytes)} nötig, Limit ${_dsmOffline.limitGb} GB). Limit erhöhen oder weniger Alben wählen.`, 'error');
    dsmOpenOfflineMusicModal();
    return;
  }

  const hasLossless = groups.some(g => g.tracks.some(t => /\.(flac|wav)$/i.test(t.name || '')));
  if (hasLossless && batchBytes > 500 * 1024 * 1024) {
    if (!confirm(`Die ${groups.length} gewählten Alben enthalten FLAC/WAV (${formatBytes(batchBytes)}). Trotzdem offline speichern?`)) {
      return;
    }
  }

  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }
  } catch (_) {}

  await dsmOpenOfflineMusicModal();
  const dlCard = document.getElementById('offline-dl-card');
  const dlTitle = document.getElementById('offline-dl-title');
  const dlSub = document.getElementById('offline-dl-sub');
  const dlFill = document.getElementById('offline-dl-fill');

  _dsmOffline.dlActive = true;
  _dsmOffline.dlAbort = new AbortController();
  const sig = _dsmOffline.dlAbort.signal;

  const totalTracksAll = groups.reduce((s, g) => s + g.tracks.length, 0);
  let doneTracksAll = 0;
  let savedBytesAll = 0;
  let completedAlbums = 0;
  let activeAlbumId = '';

  if (dlCard) dlCard.classList.remove('hidden');

  try {
    for (let gi = 0; gi < groups.length; gi++) {
      if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
      const grp = groups[gi];
      activeAlbumId = grp.id;
      if (dlTitle) dlTitle.textContent = `Album ${gi + 1} / ${groups.length}: ${grp.title}`;

      await _dsmOfflineDeleteAlbumDb(grp.id);
      let coverBlob = null;
      const covCandidates = [grp.folderPath];
      const firstGrpDir = grp.tracks[0] ? _dsmDirOf(grp.tracks[0]) : '';
      if (firstGrpDir && firstGrpDir.toLowerCase() !== grp.folderPath.toLowerCase()) {
        covCandidates.push(firstGrpDir);
      }
      for (const covDir of covCandidates) {
        try {
          const cr = await fetch('/api/folder-cover?path=' + encodeURIComponent(covDir), { signal: sig });
          if (cr && cr.ok && cr.status === 200) {
            const cb = await cr.blob();
            if (cb && cb.size > 512) { coverBlob = cb; break; }
          }
        } catch (_) {}
      }

      let grpSavedBytes = 0;
      for (let ti = 0; ti < grp.tracks.length; ti++) {
        if (sig.aborted) throw new DOMException('Aborted', 'AbortError');
        const tr = grp.tracks[ti];
        const rawName = tr.name || tr.path.split(/[\\/]/).pop() || `track_${ti + 1}.mp3`;
        const mime = _dsmOfflineAudioMime(rawName);
        if (dlSub) {
          dlSub.textContent = `Lied ${ti + 1}/${grp.tracks.length} (Gesamt ${doneTracksAll + 1}/${totalTracksAll}) · ${formatBytes(savedBytesAll)} / ${formatBytes(batchBytes)}`;
        }
        const trUrl = '/api/media/' + encodeURIComponent(rawName) + '?path=' + encodeURIComponent(tr.path);
        const res = await fetch(trUrl, { signal: sig });
        if (!res || !res.ok) throw new Error(`Titel fehlgeschlagen: ${rawName}`);
        const rawBlob = await res.blob();
        const typedBlob = rawBlob.type ? rawBlob : new Blob([rawBlob], { type: mime });
        grpSavedBytes += typedBlob.size;
        savedBytesAll += typedBlob.size;

        await _dsmOfflinePut('tracks', {
          key: `${grp.id}::${String(ti).padStart(4, '0')}`,
          albumId: grp.id,
          order: ti,
          name: rawName,
          title: typeof _dsmCleanTrackTitle === 'function' ? _dsmCleanTrackTitle(rawName) : rawName.replace(/\.[^.]+$/, ''),
          ext: (rawName.split('.').pop() || 'mp3').toLowerCase(),
          size: typedBlob.size,
          mime,
          blob: typedBlob,
        });
        doneTracksAll++;
        if (dlFill) {
          const pct = Math.min(100, Math.round((doneTracksAll / Math.max(1, totalTracksAll)) * 100));
          dlFill.style.width = pct + '%';
        }
      }

      await _dsmOfflinePut('albums', {
        id: grp.id,
        folderPath: grp.folderPath,
        title: grp.title,
        trackCount: grp.tracks.length,
        totalBytes: grpSavedBytes,
        coverBlob,
        savedAt: Date.now(),
      });
      completedAlbums++;
      activeAlbumId = '';
      await dsmRenderOfflineModal();
    }

    showToast(`✓ ${completedAlbums} Alben (${doneTracksAll} Titel · ${formatBytes(savedBytesAll)}) offline gespeichert!`, 'success');
  } catch (err) {
    if (activeAlbumId) {
      try { await _dsmOfflineDeleteAlbumDb(activeAlbumId); } catch (_) {}
    }
    if (err && err.name === 'AbortError') {
      showToast(completedAlbums > 0 ? `Abgebrochen (${completedAlbums} fertige Alben bleiben gespeichert).` : 'Offline-Download abgebrochen.', 'info');
    } else {
      showToast('Offline-Download fehlgeschlagen: ' + ((err && err.message) || err), 'error');
    }
  } finally {
    _dsmOffline.dlActive = false;
    _dsmOffline.dlAbort = null;
    if (dlCard) dlCard.classList.add('hidden');
    await dsmRefreshRemoteOfflineBadge();
    await dsmRenderOfflineModal();
    if (typeof renderResults === 'function') renderResults();
  }
}

// ============================================================================
// V1.9.83: IN-PAGE OFFLINE-PLAYER (FUNKTIONIERT OHNE NETZWERK AUCH AUF HTTP & 5G!)
// ============================================================================
const _dsmIpo = {
  open: false,
  album: null,
  tracks: [],
  idx: -1,
  shuffle: false,
  repeat: 'off',
  autoNext: true,
  audioUrl: '',
  coverUrl: '',
  bound: false,
};

function _dsmSyncAppNotchClass() {
  const isLand = window.innerWidth > window.innerHeight;
  let right = false;
  if (isLand) {
    const ang = (screen.orientation && typeof screen.orientation.angle === 'number')
      ? screen.orientation.angle
      : (typeof window.orientation === 'number' ? window.orientation : 90);
    right = (ang === -90 || ang === 270);
  }
  document.documentElement.classList.toggle('dsm-notch-right', isLand && right);
}
window.addEventListener('orientationchange', () => {
  if (_dsmIpo.open && window.innerWidth > window.innerHeight) {
    const ov = document.getElementById('dsm-inpage-offline');
    if (ov) ov.classList.remove('show-land-list');
    dsmToggleInPageOfflineFullscreen(false);
  }
  const mpCard = document.getElementById('dsm-mp-card');
  if (mpCard) mpCard.classList.remove('show-land-list');
  setTimeout(() => {
    _dsmSyncAppNotchClass();
    if (_dsmIpo.open) {
      try { window.scrollTo(0, 0); } catch (_) {}
      if (window.innerWidth <= window.innerHeight && typeof _dsmIpoScrollActiveRow === 'function') {
        _dsmIpoScrollActiveRow(false);
      }
    }
    const p = document.getElementById('preview-pane');
    if (p && !p.classList.contains('hidden')) {
      if (p.classList.contains('dsm-fullscreen')) {
        try { window.scrollTo(0, 0); } catch (_) {}
      } else if (p.classList.contains('is-audio-preview')) {
        dsmScrollActivePlaylistRow(false);
      }
    }
  }, 120);
});
window.addEventListener('resize', _dsmSyncAppNotchClass);
_dsmSyncAppNotchClass();

async function _dsmOfflineGetAlbumTracksDb(albumId) {
  const db = await _dsmOfflineOpenDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('tracks', 'readonly');
    const req = tx.objectStore('tracks').index('albumId').getAll(IDBKeyRange.only(albumId));
    req.onsuccess = () => {
      const list = req.result || [];
      list.sort((a, b) => (a.order || 0) - (b.order || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

const _DSM_IPO_RESUME_KEY = 'dsm_offline_resume_v1';
let _dsmIpoLastResumeSave = 0;

function _dsmIpoLoadResumeMap() {
  try {
    const raw = localStorage.getItem(_DSM_IPO_RESUME_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return (obj && typeof obj === 'object') ? obj : {};
  } catch (_) { return {}; }
}

function _dsmIpoSaveResume(albumId, idx, sec, force = false) {
  if (!albumId || idx < 0) return;
  const now = Date.now();
  if (!force && (now - _dsmIpoLastResumeSave) < 2500) return;
  _dsmIpoLastResumeSave = now;
  try {
    const map = _dsmIpoLoadResumeMap();
    map[albumId] = {
      idx: Number(idx) || 0,
      time: Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0,
      ts: now,
    };
    localStorage.setItem(_DSM_IPO_RESUME_KEY, JSON.stringify(map));
  } catch (_) {}
}

function _dsmIpoClearResume(albumId) {
  if (!albumId) return;
  try {
    const map = _dsmIpoLoadResumeMap();
    if (albumId in map) {
      delete map[albumId];
      localStorage.setItem(_DSM_IPO_RESUME_KEY, JSON.stringify(map));
    }
  } catch (_) {}
}

function _dsmOfflineAudioEl() {
  return document.getElementById('dsm-offline-audio') || _dsmAudioEl();
}

function _dsmIpoBindAudio() {
  const el = _dsmOfflineAudioEl();
  if (!el || _dsmIpo.bound) return el;
  _dsmIpo.bound = true;
  el.setAttribute('x-webkit-airplay', 'allow');
  el.addEventListener('timeupdate', () => {
    if (_dsmIpo.open) _dsmIpoSyncProgress();
    if (_dsmIpo.album && _dsmIpo.idx >= 0 && !el.paused && _dsmIpo.tracks.length) {
      _dsmIpoSaveResume(_dsmIpo.album.id, _dsmIpo.idx, el.currentTime, false);
    }
  });
  el.addEventListener('loadedmetadata', () => { if (_dsmIpo.open) _dsmIpoSyncProgress(); });
  el.addEventListener('play', () => {
    try { document.getElementById('dsm-global-audio')?.pause(); } catch (_) {}
    if (_dsmIpo.open) { _dsmIpoSyncPlayBtn(); _dsmIpoSyncNowPlayingBanner(); }
  });
  el.addEventListener('pause', () => {
    if (_dsmIpo.open) { _dsmIpoSyncPlayBtn(); _dsmIpoSyncNowPlayingBanner(); }
    if (_dsmIpo.album && _dsmIpo.idx >= 0) {
      _dsmIpoSaveResume(_dsmIpo.album.id, _dsmIpo.idx, el.currentTime, true);
    }
  });
  el.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
    _dsmSyncAirplayUi();
  });
  el.addEventListener('ended', () => {
    if (!_dsmIpo.album || !_dsmIpo.tracks.length) return;
    if (_dsmIpo.repeat === 'one') {
      el.currentTime = 0;
      el.play().catch(() => {});
      return;
    }
    if (_dsmIpo.autoNext || _dsmIpo.repeat === 'all') {
      dsmInPageOfflineStep(1, false);
    } else if (_dsmIpo.open) {
      _dsmIpoSyncPlayBtn();
    }
  });
  return el;
}

const _DSM_IPO_DEFAULT_COVER = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 240'%3E%3Crect width='240' height='240' fill='%231e293b'/%3E%3Cpath d='M100 158a18 18 0 1 1-12-17V82l64-12v62a18 18 0 1 1-12-17V85l-40 8v65z' fill='%233b82f6'/%3E%3C/svg%3E";
const _dsmIpoCoverCache = new Map();

function _dsmIpoGetCoverSrc(alb) {
  if (!alb) return Promise.resolve(_DSM_IPO_DEFAULT_COVER);
  if (_dsmIpoCoverCache.has(alb.id)) return Promise.resolve(_dsmIpoCoverCache.get(alb.id));
  if (!(alb.coverBlob instanceof Blob) || alb.coverBlob.size === 0) return Promise.resolve(_DSM_IPO_DEFAULT_COVER);
  return new Promise((resolve) => {
    try {
      const fr = new FileReader();
      fr.onload = () => {
        const res = (typeof fr.result === 'string' && fr.result.startsWith('data:')) ? fr.result : _DSM_IPO_DEFAULT_COVER;
        _dsmIpoCoverCache.set(alb.id, res);
        resolve(res);
      };
      fr.onerror = () => resolve(_DSM_IPO_DEFAULT_COVER);
      fr.readAsDataURL(alb.coverBlob);
    } catch (_) { resolve(_DSM_IPO_DEFAULT_COVER); }
  });
}

function _dsmIpoIsViewingPlaying() {
  const el = _dsmOfflineAudioEl();
  return Boolean(
    _dsmIpo.viewAlbum &&
    _dsmIpo.album &&
    _dsmIpo.viewAlbum.id === _dsmIpo.album.id &&
    _dsmIpo.tracks.length > 0 &&
    _dsmIpo.idx >= 0 &&
    el && el.src
  );
}

function _dsmIpoSplitBandAndAlbum(rawAlbum) {
  const s = String(rawAlbum || '').trim();
  const m = s.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) return { band: m[1].trim(), album: m[2].trim() };
  return { band: s || 'Album', album: '' };
}

function _dsmIpoRenderHeader(albumTitle, rawSongTitle, isActiveSong) {
  const ba = _dsmIpoSplitBandAndAlbum(albumTitle);
  const bEl = document.getElementById('dsm-ipo-band');
  const aEl = document.getElementById('dsm-ipo-album');
  const tEl = document.getElementById('dsm-ipo-title');
  if (bEl) {
    const bTxt = ba.band || '';
    bEl.textContent = bTxt;
    bEl.classList.toggle('is-long', bTxt.length > 24 && bTxt.length <= 42);
    bEl.classList.toggle('is-xlong', bTxt.length > 42);
  }
  if (aEl) {
    aEl.textContent = ba.album;
    aEl.style.display = ba.album ? '' : 'none';
  }
  if (tEl) {
    const cleanSong = _dsmFormatTwoLineOfflineTitle(rawSongTitle || 'Titel', albumTitle || '');
    const fullSong = isActiveSong ? ('♪ ' + cleanSong) : cleanSong;
    tEl.textContent = fullSong;
    tEl.classList.toggle('is-playing-song', !!isActiveSong);
    tEl.classList.toggle('is-long', fullSong.length > 28 && fullSong.length <= 44);
    tEl.classList.toggle('is-xlong', fullSong.length > 44);
  }
}

function _dsmIpoSyncNowPlayingBanner() {
  const pill = document.getElementById('dsm-ipo-now-playing-pill');
  const tEl = document.getElementById('dsm-ipo-title');
  const el = _dsmOfflineAudioEl();
  const viewingPlaying = _dsmIpoIsViewingPlaying();
  const isActuallyPlaying = Boolean(viewingPlaying && el && !el.paused && !el.ended);
  if (tEl && _dsmIpo.viewAlbum) {
    if (viewingPlaying && _dsmIpo.tracks[_dsmIpo.idx]) {
      const curTr = _dsmIpo.tracks[_dsmIpo.idx];
      const cleanSong = _dsmFormatTwoLineOfflineTitle(curTr.title || curTr.name || 'Titel', (_dsmIpo.album && _dsmIpo.album.title) || '');
      tEl.textContent = isActuallyPlaying ? ('♪ ' + cleanSong) : cleanSong;
    }
    tEl.classList.toggle('is-playing-song', isActuallyPlaying);
  }
  if (!pill) return;
  if (_dsmIpo.album && _dsmIpo.tracks.length > 0 && _dsmIpo.idx >= 0 && el && el.src && !el.paused && !el.ended && !viewingPlaying) {
    const curTr = _dsmIpo.tracks[_dsmIpo.idx];
    const song = _dsmFormatTwoLineOfflineTitle((curTr && (curTr.title || curTr.name)) || 'Titel', _dsmIpo.album.title || '').replace(/\n/g, ' – ');
    const ba = _dsmIpoSplitBandAndAlbum(_dsmIpo.album.title || '');
    pill.textContent = `♪ Im Hintergrund: ${ba.band} – ${song}`;
    pill.style.display = 'inline-flex';
  } else {
    pill.textContent = '';
    pill.style.display = 'none';
  }
}

function dsmIpoReturnToPlayingAlbum() {
  if (_dsmIpo.album) dsmOpenInPageOfflinePlayer(_dsmIpo.album.id, false);
}

async function dsmOpenInPageOfflinePlayer(albumId = '', forceStart = false) {
  try {
    const albums = await _dsmOfflineGetAllAlbums();
    if (!albums.length) {
      showToast('Noch keine Offline-Alben gespeichert.', 'info');
      return;
    }
    albums.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    _dsmIpo.albums = albums;
    const alb = albumId ? (albums.find(a => a.id === albumId) || albums[0]) : albums[0];
    const _curEl = _dsmOfflineAudioEl();

    // 1) Selbes Album bereits aktiv -> einfach Player wieder öffnen OHNE Unterbrechung
    if (!forceStart && _dsmIpo.album && _dsmIpo.album.id === alb.id && _dsmIpo.tracks.length > 0 && _dsmIpo.idx >= 0 && _curEl && _curEl.src) {
      _dsmIpo.viewAlbum = _dsmIpo.album;
      _dsmIpo.viewTracks = _dsmIpo.tracks;
      _dsmIpo._savedScrollY = window.scrollY || 0;
      _dsmIpo.open = true;
      dsmCloseOfflineMusicModal();
      document.body.classList.add('dsm-ipo-open');
      try { window.scrollTo(0, 0); } catch (_) {}
      const ov = document.getElementById('dsm-inpage-offline');
      if (ov) ov.classList.remove('hidden', 'show-land-list');
      const covImg = document.getElementById('dsm-ipo-cover-img');
      if (covImg) _dsmIpoGetCoverSrc(alb).then((src) => { covImg.src = src; });
      const tr = _dsmIpo.tracks[_dsmIpo.idx];
      const c1 = document.getElementById('dsm-ipo-counter');
      const c2 = document.getElementById('dsm-ipo-land-counter');
      const c3 = document.getElementById('dsm-ipo-fs-counter');
      const cnt = `Titel ${_dsmIpo.idx + 1} / ${_dsmIpo.tracks.length}`;
      _dsmIpoRenderHeader(alb.title || '', (tr && (tr.title || tr.name)) || 'Titel', !_curEl.paused && !_curEl.ended);
      if (c1) c1.textContent = cnt;
      if (c2) c2.textContent = cnt;
      if (c3) c3.textContent = cnt;
      _dsmSyncAppNotchClass();
      _dsmIpoRenderTrackList();
      _dsmIpoSyncNowPlayingBanner();
      _dsmIpoSyncPlayBtn();
      _dsmIpoSyncProgress();
      return;
    }

    const tracks = await _dsmOfflineGetAlbumTracksDb(alb.id);
    if (!tracks.length) {
      showToast('In diesem Offline-Album sind keine Titel gespeichert.', 'error');
      return;
    }
    _dsmIpo.viewAlbum = alb;
    _dsmIpo.viewTracks = tracks;
    _dsmIpo.open = true;

    const covImg = document.getElementById('dsm-ipo-cover-img');
    const covSrc = await _dsmIpoGetCoverSrc(alb);
    if (covImg) {
      covImg.onerror = () => { covImg.onerror = null; covImg.src = _DSM_IPO_DEFAULT_COVER; };
      covImg.src = covSrc;
    }

    let targetIdx = 0;
    let targetSec = 0;
    if (!forceStart) {
      const saved = _dsmIpoLoadResumeMap()[alb.id];
      if (saved && Number.isInteger(saved.idx) && saved.idx >= 0 && saved.idx < tracks.length) {
        targetIdx = saved.idx;
        targetSec = Number(saved.time) || 0;
      }
    }

    _dsmIpo._savedScrollY = window.scrollY || 0;
    dsmCloseOfflineMusicModal();
    document.body.classList.add('dsm-ipo-open');
    try { window.scrollTo(0, 0); } catch (_) {}
    const ov = document.getElementById('dsm-inpage-offline');
    if (ov) ov.classList.remove('hidden', 'show-land-list');
    _dsmSyncAppNotchClass();

    // 2) Wenn bereits ein anderes Album läuft und nicht forceStart: laufenden Song NICHT abbrechen!
    const somethingPlaying = Boolean(_dsmIpo.album && _dsmIpo.tracks.length > 0 && _curEl && _curEl.src && !_curEl.paused && !_curEl.ended);
    if (!forceStart && somethingPlaying) {
      const previewTr = tracks[targetIdx] || tracks[0];
      const c1 = document.getElementById('dsm-ipo-counter');
      const c2 = document.getElementById('dsm-ipo-land-counter');
      const c3 = document.getElementById('dsm-ipo-fs-counter');
      const cnt = `Titel ${targetIdx + 1} / ${tracks.length}`;
      _dsmIpoRenderHeader(alb.title || '', (previewTr && (previewTr.title || previewTr.name)) || 'Titel', false);
      if (c1) c1.textContent = cnt;
      if (c2) c2.textContent = cnt;
      if (c3) c3.textContent = cnt;
      const curEl = document.getElementById('dsm-ipo-cur');
      const durEl = document.getElementById('dsm-ipo-dur');
      const seekEl = document.getElementById('dsm-ipo-seek');
      if (curEl) curEl.textContent = _dsmFmtSec(targetSec);
      if (durEl) durEl.textContent = '--:--';
      if (seekEl) seekEl.value = '0';
      _dsmIpoRenderTrackList();
      _dsmIpoSyncNowPlayingBanner();
      _dsmIpoSyncPlayBtn();
      return;
    }

    // 3) Kein anderes Album läuft oder expliziter Start -> Album direkt aktivieren
    if (_dsmIpo.album && _dsmIpo.idx >= 0 && _dsmIpo.album.id !== alb.id && _curEl) {
      _dsmIpoSaveResume(_dsmIpo.album.id, _dsmIpo.idx, _curEl.currentTime, true);
    }
    _dsmIpo.album = alb;
    _dsmIpo.tracks = tracks;
    _dsmIpo.coverUrl = covSrc;
    _dsmMusic.currentPath = '';
    _dsmMusic.playlist = [];
    _dsmSyncMiniPlayer();
    _dsmIpoRenderTrackList();
    _dsmIpoPlayIndex(targetIdx, true, targetSec);
  } catch (e) {
    showToast('Offline-Album konnte nicht gestartet werden: ' + ((e && e.message) || e), 'error');
  }
}

async function _dsmIpoStartViewingAlbum(explicitIdx = null) {
  if (!_dsmIpo.viewAlbum || !_dsmIpo.viewTracks || !_dsmIpo.viewTracks.length) return;
  const _curEl = _dsmOfflineAudioEl();
  if (_dsmIpo.album && _dsmIpo.idx >= 0 && _dsmIpo.album.id !== _dsmIpo.viewAlbum.id && _curEl) {
    _dsmIpoSaveResume(_dsmIpo.album.id, _dsmIpo.idx, _curEl.currentTime, true);
  }
  _dsmIpo.album = _dsmIpo.viewAlbum;
  _dsmIpo.tracks = _dsmIpo.viewTracks;
  _dsmIpo.coverUrl = await _dsmIpoGetCoverSrc(_dsmIpo.album);
  _dsmMusic.currentPath = '';
  _dsmMusic.playlist = [];
  _dsmSyncMiniPlayer();
  let idx = 0;
  let sec = 0;
  if (typeof explicitIdx === 'number' && explicitIdx >= 0 && explicitIdx < _dsmIpo.tracks.length) {
    idx = explicitIdx;
    sec = 0;
  } else {
    const saved = _dsmIpoLoadResumeMap()[_dsmIpo.album.id];
    if (saved && Number.isInteger(saved.idx) && saved.idx >= 0 && saved.idx < _dsmIpo.tracks.length) {
      idx = saved.idx;
      sec = Number(saved.time) || 0;
    }
  }
  _dsmIpoRenderTrackList();
  _dsmIpoPlayIndex(idx, true, sec);
}

function _dsmFormatTwoLineOfflineTitle(raw, alb) {
  const s = String(raw || 'Titel').trim();
  const albLow = String(alb || '').trim().toLowerCase();
  const parts = s.split(/\s+[-–—]\s+/).map(p => p.trim()).filter(Boolean);
  if (parts.length >= 3 && /^\d{1,3}$/.test(parts[0])) {
    const artist = parts[1];
    const song = parts.slice(2).join(' - ');
    if (albLow && albLow.startsWith(artist.toLowerCase())) return song;
    return artist + '\n' + song;
  }
  if (parts.length >= 2 && !/^\d{1,3}$/.test(parts[0])) {
    const artist = parts[0];
    const song = parts.slice(1).join(' - ');
    if (albLow && albLow.startsWith(artist.toLowerCase())) return song;
    return artist + '\n' + song;
  }
  return s;
}

function dsmCloseInPageOfflinePlayer() {
  const _curEl = _dsmOfflineAudioEl();
  if (_dsmIpo.album && _dsmIpo.idx >= 0 && _curEl) {
    _dsmIpoSaveResume(_dsmIpo.album.id, _dsmIpo.idx, _curEl.currentTime, true);
  }
  _dsmIpo.open = false;
  document.body.classList.remove('dsm-ipo-open');
  const ov = document.getElementById('dsm-inpage-offline');
  if (ov) {
    ov.classList.add('hidden');
    ov.classList.remove('show-land-list', 'is-fs');
  }
  dsmToggleInPageOfflineFullscreen(false);
  if (_dsmIpo._savedScrollY > 0) {
    const y = _dsmIpo._savedScrollY;
    _dsmIpo._savedScrollY = 0;
    requestAnimationFrame(() => { try { window.scrollTo(0, y); } catch (_) {} });
  }
  dsmOpenOfflineMusicModal();
}

function dsmToggleInPageOfflineFullscreen(forceState = null) {
  const ov = document.getElementById('dsm-inpage-offline');
  if (!ov) return;
  const next = typeof forceState === 'boolean' ? forceState : !ov.classList.contains('is-fs');
  ov.classList.toggle('is-fs', next);
  const btn = document.getElementById('dsm-ipo-fs-btn');
  if (btn) {
    btn.classList.toggle('active', next);
    btn.title = next ? 'Vollbild verkleinern' : 'Vollbild';
    btn.setAttribute('aria-label', next ? 'Vollbild verkleinern' : 'Vollbild');
    btn.innerHTML = next
      ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
      : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
  }
}

function dsmToggleInPageOfflineList() {
  const ov = document.getElementById('dsm-inpage-offline');
  if (!ov) return;
  ov.classList.toggle('show-land-list');
  const isOpen = ov.classList.contains('show-land-list');
  const txt = isOpen ? '✕ Liste' : 'Liste';
  const b1 = document.getElementById('dsm-ipo-list-btn');
  const b2 = document.getElementById('dsm-ipo-land-list-btn');
  if (b1) b1.textContent = txt;
  if (b2) b2.textContent = txt;
  if (isOpen) {
    requestAnimationFrame(() => _dsmIpoScrollActiveRow(false));
  }
}

function _dsmIpoScrollActiveRow(smooth = true) {
  const scrollEl = document.querySelector('#dsm-ipo-tracklist .dsm-ipo-list-scroll');
  if (!scrollEl) return;
  const activeRow = scrollEl.querySelector('.dsm-ipo-row.is-cur');
  if (!activeRow) return;
  _dsmScrollRowToTopSlot(scrollEl, activeRow, smooth);
}

function _dsmIpoRenderTrackList() {
  const box = document.getElementById('dsm-ipo-tracklist');
  if (!box) return;
  const listTracks = (_dsmIpo.viewTracks && _dsmIpo.viewTracks.length) ? _dsmIpo.viewTracks : _dsmIpo.tracks;
  const activeAlb = _dsmIpo.viewAlbum || _dsmIpo.album;
  const ba = _dsmIpoSplitBandAndAlbum((activeAlb && activeAlb.title) || '');
  const isPlayingThis = _dsmIpoIsViewingPlaying();
  const hdrHtml = `
    <div class="dsm-ipo-list-hdr">
      <div class="min-w-0">
        <div class="dsm-ipo-list-band">${escapeHtml(ba.band)}</div>
        ${ba.album ? `<div class="dsm-ipo-list-alb">${escapeHtml(ba.album)}</div>` : ''}
      </div>
      <button type="button" class="dsm-ipo-list-close" onclick="dsmToggleInPageOfflineList()" aria-label="Liste schließen">✕</button>
    </div>
  `;
  const rowsHtml = listTracks.map((tr, i) => `
    <div class="dsm-ipo-row ${isPlayingThis && i === _dsmIpo.idx ? 'is-cur' : ''}" onclick="${isPlayingThis ? `_dsmIpoPlayIndex(${i}, true, 0)` : `_dsmIpoStartViewingAlbum(${i})`}">
      <span class="dsm-ipo-rn">${isPlayingThis && i === _dsmIpo.idx ? '♪' : (i + 1)}</span>
      <span class="dsm-ipo-rname">${escapeHtml(tr.title || tr.name || ('Titel ' + (i + 1)))}</span>
      <span class="dsm-ipo-rsz">${formatBytes(tr.size || 0)}</span>
    </div>
  `).join('');
  box.innerHTML = hdrHtml + `<div class="dsm-ipo-list-scroll">${rowsHtml}</div>`;
  requestAnimationFrame(() => {
    _dsmIpoScrollActiveRow(false);
    setTimeout(() => _dsmIpoScrollActiveRow(false), 90);
  });
}

function _dsmIpoPlayIndex(idx, autoPlay = true, seekSec = 0) {
  if (!_dsmIpo.tracks.length || idx < 0 || idx >= _dsmIpo.tracks.length) return;
  const el = _dsmIpoBindAudio();
  if (!el) return;
  _dsmIpo.idx = idx;
  const tr = _dsmIpo.tracks[idx];
  const prevUrl = _dsmIpo.audioUrl;
  const mime = tr.mime || _dsmOfflineAudioMime(tr.name || '');
  const blob = tr.blob instanceof Blob ? (tr.blob.type ? tr.blob : new Blob([tr.blob], { type: mime })) : null;
  if (!blob) return;
  _dsmIpo.audioUrl = URL.createObjectURL(blob);
  el.src = _dsmIpo.audioUrl;
  el.load();
  if (seekSec > 1) {
    const applySeek = () => {
      try {
        if (Number.isFinite(el.duration) && el.duration > 3) {
          el.currentTime = Math.min(seekSec, Math.max(0, el.duration - 2));
        }
      } catch (_) {}
      if (_dsmIpo.open) _dsmIpoSyncProgress();
    };
    if (el.readyState >= 1) applySeek();
    else el.addEventListener('loadedmetadata', applySeek, { once: true });
  }
  if (prevUrl) setTimeout(() => { try { URL.revokeObjectURL(prevUrl); } catch (_) {} }, 1500);
  if (autoPlay) el.play().catch(() => {});
  if (_dsmIpo.album) _dsmIpoSaveResume(_dsmIpo.album.id, idx, seekSec > 1 ? seekSec : 0, true);

  const albTitle = (_dsmIpo.album && _dsmIpo.album.title) || '';
  if (_dsmIpoIsViewingPlaying()) {
    const c1 = document.getElementById('dsm-ipo-counter');
    const c2 = document.getElementById('dsm-ipo-land-counter');
    const c3 = document.getElementById('dsm-ipo-fs-counter');
    const cnt = `Titel ${idx + 1} / ${_dsmIpo.tracks.length}`;
    _dsmIpoRenderHeader(albTitle, tr.title || tr.name || 'Titel', autoPlay || (!el.paused && !el.ended));
    if (c1) c1.textContent = cnt;
    if (c2) c2.textContent = cnt;
    if (c3) c3.textContent = cnt;

    const ov = document.getElementById('dsm-inpage-offline');
    if (ov) ov.classList.remove('show-land-list');
    const b1 = document.getElementById('dsm-ipo-list-btn');
    const b2 = document.getElementById('dsm-ipo-land-list-btn');
    if (b1) b1.textContent = 'Liste';
    if (b2) b2.textContent = 'Liste';

    document.querySelectorAll('#dsm-ipo-tracklist .dsm-ipo-row').forEach((r, i) => {
      const isCur = i === idx;
      r.classList.toggle('is-cur', isCur);
      const rn = r.querySelector('.dsm-ipo-rn');
      if (rn) rn.textContent = isCur ? '♪' : String(i + 1);
    });
    requestAnimationFrame(() => {
      _dsmIpoScrollActiveRow(false);
      setTimeout(() => _dsmIpoScrollActiveRow(false), 90);
    });
  }
  _dsmIpoSyncNowPlayingBanner();
  _dsmUpdateMediaSession(tr.title || tr.name || 'Titel', (_dsmIpo.album && _dsmIpo.album.title) || 'Musik Offline', _dsmIpo.coverUrl || '');
  _dsmIpoSyncPlayBtn();
  _dsmIpoSyncProgress();
}

function _dsmIpoSyncPlayBtn() {
  const el = _dsmOfflineAudioEl();
  const btn = document.getElementById('dsm-ipo-play');
  if (!el || !btn) return;
  const playing = _dsmIpoIsViewingPlaying() && !el.paused && !el.ended;
  btn.innerHTML = playing
    ? '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>'
    : '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" style="margin-left:2px"><path d="M8 5v14l11-7z"/></svg>';
}

function _dsmIpoSyncProgress() {
  if (!_dsmIpoIsViewingPlaying()) return;
  const el = _dsmOfflineAudioEl();
  if (!el) return;
  const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
  const cur = Number.isFinite(el.currentTime) ? el.currentTime : 0;
  const curEl = document.getElementById('dsm-ipo-cur');
  const durEl = document.getElementById('dsm-ipo-dur');
  const seekEl = document.getElementById('dsm-ipo-seek');
  const busy = Boolean(_dsmIpo.seeking) || (Number(_dsmIpo.seekHoldUntil || 0) > Date.now());
  if (durEl) durEl.textContent = dur > 0 ? _dsmFmtSec(dur) : '--:--';
  if (!busy) {
    if (curEl) curEl.textContent = _dsmFmtSec(cur);
    if (seekEl && dur > 0) seekEl.value = String(Math.round((cur / dur) * 1000));
  }
}

function dsmInPageOfflineTogglePlay() {
  if (!_dsmIpoIsViewingPlaying()) { _dsmIpoStartViewingAlbum(null); return; }
  const el = _dsmOfflineAudioEl();
  if (!el) return;
  if (el.paused) el.play().catch(() => {});
  else el.pause();
}

function dsmInPageOfflineStep(delta, manual) {
  if (manual && !_dsmIpoIsViewingPlaying()) { _dsmIpoStartViewingAlbum(0); return; }
  if (!_dsmIpo.tracks.length) return;
  const el = _dsmOfflineAudioEl();
  if (manual && delta < 0 && el && el.currentTime > 3) {
    el.currentTime = 0;
    _dsmIpoSyncProgress();
    return;
  }
  let nextIdx = _dsmIpo.idx + delta;
  if (_dsmIpo.shuffle && _dsmIpo.tracks.length > 1) {
    do { nextIdx = Math.floor(Math.random() * _dsmIpo.tracks.length); } while (nextIdx === _dsmIpo.idx);
  } else if (nextIdx >= _dsmIpo.tracks.length) {
    if (_dsmIpo.repeat === 'all') {
      nextIdx = 0;
    } else if ((_dsmIpo.autoNext || manual) && Array.isArray(_dsmIpo.albums) && _dsmIpo.albums.length > 1 && _dsmIpo.album) {
      // Albumübergreifend zum nächsten gespeicherten Offline-Album weiter!
      _dsmIpoClearResume(_dsmIpo.album.id);
      const curPos = _dsmIpo.albums.findIndex((a) => a.id === _dsmIpo.album.id);
      const nextAlb = _dsmIpo.albums[(curPos + 1) % _dsmIpo.albums.length];
      if (nextAlb && nextAlb.id !== _dsmIpo.album.id) {
        dsmOpenInPageOfflinePlayer(nextAlb.id, true);
        return;
      }
      nextIdx = 0;
    } else if (manual) {
      nextIdx = 0;
    } else {
      if (_dsmIpo.album) _dsmIpoClearResume(_dsmIpo.album.id);
      return;
    }
  } else if (nextIdx < 0) {
    nextIdx = _dsmIpo.tracks.length - 1;
  }
  _dsmIpoPlayIndex(nextIdx, true, 0);
}

function dsmIpoSeekStart(ev, inputEl) {
  _dsmIpo.seeking = true;
  _dsmIpo._seekMoved = false;
  clearTimeout(_dsmIpo._seekSafetyTimer);
  _dsmIpo._seekSafetyTimer = setTimeout(() => { _dsmIpo.seeking = false; }, 4500);
  const elIn = inputEl || document.getElementById('dsm-ipo-seek');
  _dsmBindGlobalSeekRelease(_dsmIpo, elIn, dsmIpoSeekCommit);
}

function dsmIpoSeekPreview(v) {
  if (!_dsmIpoIsViewingPlaying()) return;
  const num = Number(v);
  if (!Number.isFinite(num)) return;
  _dsmIpo._seekMoved = true;
  const el = _dsmOfflineAudioEl();
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
  const sec = Math.max(0, Math.min(el.duration, (num / 1000) * el.duration));
  const curEl = document.getElementById('dsm-ipo-cur');
  if (curEl) curEl.textContent = _dsmFmtSec(sec);
}

function dsmIpoSeekCommit(v) {
  clearTimeout(_dsmIpo._seekSafetyTimer);
  if (_dsmIpo._seekCleanup) {
    try { _dsmIpo._seekCleanup(); } catch (_) {}
    _dsmIpo._seekCleanup = null;
  }
  _dsmIpo.seeking = false;
  const num = Number(v);
  if (!Number.isFinite(num)) return;
  const now = Date.now();
  if (_dsmIpo._lastCommitVal === num && (now - (_dsmIpo._lastCommitTs || 0)) < 220) {
    return;
  }
  _dsmIpo._lastCommitVal = num;
  _dsmIpo._lastCommitTs = now;
  dsmInPageOfflineSeek(num);
}

function dsmInPageOfflineSeek(v) {
  if (!_dsmIpoIsViewingPlaying()) return;
  const el = _dsmOfflineAudioEl();
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
  const num = Number(v);
  if (!Number.isFinite(num)) return;
  const wasPlaying = !el.paused && !el.ended;
  const targetSec = Math.max(0, Math.min(el.duration - 0.25, (num / 1000) * el.duration));
  _dsmIpo.seekHoldUntil = Date.now() + 900;
  const seekEl = document.getElementById('dsm-ipo-seek');
  if (seekEl) seekEl.value = String(Math.round((targetSec / el.duration) * 1000));
  const curEl = document.getElementById('dsm-ipo-cur');
  if (curEl) curEl.textContent = _dsmFmtSec(targetSec);
  try { el.currentTime = targetSec; } catch (_) {}
  if (wasPlaying && el.paused) el.play().catch(() => {});
}

function dsmInPageOfflineSkip(sec) {
  const el = _dsmOfflineAudioEl();
  if (!el || !Number.isFinite(el.duration)) return;
  el.currentTime = Math.max(0, Math.min(el.duration, el.currentTime + sec));
  _dsmIpoSyncProgress();
}

function dsmInPageOfflineToggleShuffle() {
  _dsmIpo.shuffle = !_dsmIpo.shuffle;
  const b = document.getElementById('dsm-ipo-shuffle');
  if (b) b.classList.toggle('is-on', _dsmIpo.shuffle);
}

function dsmInPageOfflineCycleRepeat() {
  const m = ['off', 'all', 'one'];
  _dsmIpo.repeat = m[(m.indexOf(_dsmIpo.repeat) + 1) % m.length];
  const b = document.getElementById('dsm-ipo-repeat');
  if (b) {
    b.classList.toggle('is-on', _dsmIpo.repeat !== 'off');
    b.innerHTML = _dsmIpo.repeat === 'one'
      ? '<span style="font-size:12px;font-weight:800">1</span>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';
  }
}

function dsmInPageOfflineToggleAutoNext() {
  _dsmIpo.autoNext = !_dsmIpo.autoNext;
  const b = document.getElementById('dsm-ipo-autonext');
  if (b) {
    b.classList.toggle('is-on', _dsmIpo.autoNext);
    b.classList.toggle('is-off', !_dsmIpo.autoNext);
    b.textContent = '⏭ Auto-Weiter';
  }
}

function dsmInPageOfflineShowAirplay() {
  const el = _dsmOfflineAudioEl();
  if (!el) return;
  el.setAttribute('x-webkit-airplay', 'allow');
  if (typeof el.webkitShowPlaybackTargetPicker === 'function') {
    try {
      el.webkitShowPlaybackTargetPicker();
    } catch (_) {
      showToast('AirPlay konnte nicht geöffnet werden – bitte über das iOS-Kontrollzentrum wählen.', 'info');
    }
  } else {
    showToast('AirPlay wird auf iPhone, iPad & Safari unterstützt.', 'info');
  }
}

function _dsmMaxSelectableCovers() {
  const maxM = Math.max(1, Number(_dsmCoverSearch.maxManual || 3));
  const usedM = Math.max(0, Number(_dsmCoverSearch.existingManualCount || 0));
  const embChk = document.getElementById('cover-embed-primary');
  const embedOn = !_dsmCoverSearch.isDir && !_dsmCoverSearch.isVideo && Boolean(embChk && embChk.checked);
  if (embedOn) {
    // Cover #1 ersetzt/schreibt das eingebettete Cover; weitere werden als manuelle Zusatz-Cover gespeichert.
    return Math.min(maxM, Math.max(1, maxM - usedM + 1));
  }
  return Math.max(0, maxM - usedM);
}

function _dsmSyncCoverSearchSelectionUi() {
  const maxM = Math.max(1, Number(_dsmCoverSearch.maxManual || 3));
  const usedM = Math.max(0, Number(_dsmCoverSearch.existingManualCount || 0));
  const maxSel = _dsmMaxSelectableCovers();
  if (_dsmCoverSearch.selectedUrls.length > maxSel) {
    _dsmCoverSearch.selectedUrls.splice(maxSel);
  }
  const n = _dsmCoverSearch.selectedUrls.length;
  const cnt = document.getElementById('cover-selected-counter');
  const btn = document.getElementById('btn-apply-covers');
  if (cnt) {
    if (maxSel === 0) {
      cnt.textContent = `${usedM} / ${maxM} manuell belegt (oben per × entfernen)`;
    } else if (usedM > 0) {
      cnt.textContent = `${n} / ${maxSel} frei (${usedM}/${maxM} manuell)`;
    } else {
      cnt.textContent = `${n} / ${maxSel} gewählt`;
    }
  }
  if (btn) {
    if (n > 0) {
      btn.disabled = false;
      btn.innerHTML = `<i class="fa-solid fa-check"></i><span>Übernehmen (${n})</span>`;
    } else if (_dsmCoverSearch.dirtyRemoved) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Fertig</span>';
    } else {
      btn.disabled = true;
      btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Übernehmen</span>';
    }
  }
  document.querySelectorAll('#cover-search-results .dsm-cov-pick').forEach(card => {
    const u = card.dataset.url || '';
    const idx = _dsmCoverSearch.selectedUrls.indexOf(u);
    card.classList.toggle('is-picked', idx >= 0);
    const badge = card.querySelector('.dsm-cov-pick-num');
    if (badge) {
      badge.textContent = idx >= 0 ? String(idx + 1) : '';
      badge.classList.toggle('hidden', idx < 0);
    }
  });
}

function dsmToggleCoverCandidate(url) {
  const arr = _dsmCoverSearch.selectedUrls;
  const idx = arr.indexOf(url);
  if (idx >= 0) {
    arr.splice(idx, 1);
  } else {
    const maxSel = _dsmMaxSelectableCovers();
    if (maxSel <= 0) {
      showToast('Bereits 3 manuelle Cover vorhanden – oben erst eines per × entfernen.', 'info');
      return;
    }
    if (arr.length >= maxSel) {
      showToast(`Noch maximal ${maxSel} manuelle Cover wählbar (erst eines abwählen).`, 'info');
      return;
    }
    arr.push(url);
  }
  _dsmSyncCoverSearchSelectionUi();
}

async function dsmRunCoverSearch() {
  const artistInp = document.getElementById('cover-search-artist');
  const inp = document.getElementById('cover-search-input');
  const box = document.getElementById('cover-search-results');
  if (!inp || !box) return;
  box.classList.toggle('is-video-posters', Boolean(_dsmCoverSearch.isVideo));
  const artistVal = (_dsmCoverSearch.isVideo || !artistInp) ? '' : artistInp.value.trim();
  const titleVal = inp.value.trim();
  const q = [artistVal, titleVal].filter(Boolean).join(' ').trim();
  if (!q) {
    box.innerHTML = '<div class="text-center text-xs text-slate-400 py-10">Bitte Künstler oder Album/Titel eingeben.</div>';
    return;
  }
  box.innerHTML = '<div class="text-center text-xs text-slate-400 py-10"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Suche hochauflösende Cover…</div>';
  try {
    const r = await fetch(
      '/api/cover-search?q=' + encodeURIComponent(q)
      + (_dsmCoverSearch.isDir ? '&is_dir=1' : '')
      + (_dsmCoverSearch.isVideo ? '&media=video' : '')
      + (artistVal ? '&artist=' + encodeURIComponent(artistVal) : '')
      + (titleVal ? '&title=' + encodeURIComponent(titleVal) : '')
    );
    const d = await r.json();
    const list = (d && Array.isArray(d.results)) ? d.results : [];
    const artistNotFound = Boolean(d && d.artist_not_found);
    _dsmCoverSearch.results = list;

    const noticeHtml = (artistNotFound && artistVal)
      ? `<div class="dsm-cov-notice"><strong>Kein direkter Treffer für Künstler „${escapeHtml(artistVal)}“</strong> bei iTunes/Deezer – wähle oben einen <strong>Album-/Titel-Chip</strong>, leere das Künstlerfeld oder nutze <strong>Google</strong> (Bild kopieren → Strg+V).</div>`
      : '';

    if (!list.length) {
      box.innerHTML = `${noticeHtml}<div class="text-center py-6 px-4 flex flex-col items-center gap-3">
        <div class="text-xs text-slate-400">${artistNotFound ? 'Keine unpassenden Zufallstreffer angezeigt.' : 'Keine Online-Treffer gefunden – wähle oben einen Schnellsuche-Chip oder weise ein Bild direkt zu.'}</div>
        <div class="flex flex-wrap items-center justify-center gap-2">
          <button type="button" onclick="dsmOpenGoogleCoverSearch()" class="dsm-btn-local-cover h-9 px-4 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-2">
            <i class="fa-brands fa-google text-blue-500"></i>
            <span>In Google Bilder suchen (Strg+V)</span>
          </button>
          <button type="button" onclick="dsmPickLocalCoverFile()" class="dsm-btn-local-cover h-9 px-4 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-2">
            <i class="fa-regular fa-folder-open text-amber-500"></i>
            <span>Bilddatei wählen…</span>
          </button>
        </div>
      </div>`;
      return;
    }
    box.innerHTML = `${noticeHtml}<div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">${list.map(item => {
      const escU = escapeJs(item.url);
      const sub = [item.artist, item.album].filter(Boolean).join(' · ');
      return `<button type="button" class="dsm-cov-pick" data-url="${escapeHtml(item.url)}" onclick="dsmToggleCoverCandidate('${escU}')">
        <div class="dsm-cov-pick-art">
          <img src="${escapeHtml(item.thumb || item.url)}" alt="" loading="lazy">
          <span class="dsm-cov-pick-num hidden"></span>
        </div>
        <div class="dsm-cov-pick-meta">
          <div class="dsm-cov-pick-title">${escapeHtml(item.title || item.artist || 'Cover')}</div>
          <div class="dsm-cov-pick-sub">${escapeHtml(sub)}</div>
        </div>
      </button>`;
    }).join('')}</div>`;
    _dsmSyncCoverSearchSelectionUi();
  } catch (_) {
    box.innerHTML = `<div class="text-center py-8 px-4 flex flex-col items-center gap-3">
      <div class="text-xs text-rose-400">Fehler bei der Online-Cover-Suche (Internetverbindung prüfen).</div>
      <button type="button" onclick="dsmPickLocalCoverFile()" class="dsm-btn-local-cover h-9 px-4 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-2">
        <i class="fa-regular fa-folder-open text-amber-500"></i>
        <span>Bilddatei aus Titel-Ordner wählen…</span>
      </button>
    </div>`;
  }
}

function _dsmPauseAudioBeforeEmbed(path, isDir, embedPrimary) {
  const el = document.getElementById('dsm-global-audio');
  const wasPlayingSame = Boolean(!isDir && embedPrimary && _dsmMusic.currentPath === path && el && !el.paused);
  const resumeAt = (wasPlayingSame && Number.isFinite(el.currentTime)) ? el.currentTime : 0;
  if (wasPlayingSame) {
    try { el.pause(); el.removeAttribute('src'); el.load(); } catch (_) {}
  }
  return { el, wasPlayingSame, resumeAt };
}

function _dsmRefreshCoverAfterAssign(path, isDir, d, audioState, silentToast = false) {
  if (!silentToast) {
    let msg = '';
    const savedCount = Array.isArray(d && d.saved_files) ? d.saved_files.length : 0;
    if (d && d.song_only) {
      if (d.embedded && savedCount === 0) {
        msg = '✅ Song-Cover direkt in die Audiodatei eingebettet!';
      } else if (d.embedded) {
        msg = `✅ Song-Cover #1 eingebettet & ${savedCount} weitere Song-Cover gespeichert!`;
      } else {
        msg = `✅ ${d.count} Song-Cover gespeichert!`;
      }
    } else if (d && d.embedded) {
      msg = `✅ ${d.count} Cover im Ordner gespeichert & Cover #1 in Datei eingebettet!`;
    } else {
      msg = `✅ ${d.count} Album-Cover im Ordner gespeichert!`;
    }
    showToast(msg, 'success');
  }

  const bust = Date.now();
  _dsmCoverBust = bust;
  const ep = isDir ? 'api/folder-cover' : 'api/audio-cover';
  const freshUrl = `/${ep}?path=${encodeURIComponent(path)}&_t=${bust}`;
  document.querySelectorAll('#view-grid-wrapper .dsm-cover-tile').forEach(tile => {
    if (tile.dataset.path === path) {
      const art = tile.querySelector('.dsm-tile-art');
      const existingImg = tile.querySelector('img.dsm-tile-img');
      if (existingImg) {
        existingImg.src = freshUrl;
      } else if (art) {
        const iconStage = art.querySelector('.dsm-tile-icon-stage');
        if (iconStage) iconStage.outerHTML = `<img class="dsm-tile-img" src="${freshUrl}" alt="">`;
      }
    }
  });
  if (isDir) {
    const encFolder = encodeURIComponent(path);
    const exactFolderMatch = (src) => {
      const s = String(src || '');
      const needle = `/api/folder-cover?path=${encFolder}`;
      const pos = s.indexOf(needle);
      if (pos < 0) return false;
      const nextCh = s.charAt(pos + needle.length);
      return nextCh === '' || nextCh === '&';
    };
    document.querySelectorAll('img.dsm-folder-thumb, img.dsm-track-thumb').forEach(img => {
      if (img.closest('.dsm-audio-thumb-slot')) return;
      if (exactFolderMatch(img.getAttribute('src') || img.src)) img.src = freshUrl;
    });
    const normFolder = String(path || '').replace(/[\\/]+$/, '').toLowerCase();
    document.querySelectorAll('.dsm-audio-thumb-slot').forEach(slot => {
      const sp = String(slot.dataset.audioThumbPath || '');
      const spLow = sp.toLowerCase();
      if (!sp || !(spLow.startsWith(normFolder + '\\') || spLow.startsWith(normFolder + '/'))) return;
      const songFreshUrl = `/api/audio-cover?path=${encodeURIComponent(sp)}&_t=${bust}`;
      const img = slot.querySelector('img.dsm-track-thumb');
      if (img) {
        img.src = songFreshUrl;
      } else {
        slot.innerHTML = `<img class="dsm-track-thumb" src="${songFreshUrl}" alt="" loading="lazy" onerror="this.outerHTML='<i class=\\'fa-solid fa-file-audio text-teal-400 text-base\\'></i>'">`;
      }
    });
    const bannerImg = document.getElementById('dsm-album-banner-img');
    if (bannerImg) {
      bannerImg.classList.remove('is-gif');
      bannerImg.src = freshUrl;
    }
  } else {
    document.querySelectorAll('.dsm-audio-thumb-slot').forEach(slot => {
      if (slot.dataset.audioThumbPath === path) {
        const img = slot.querySelector('img.dsm-track-thumb');
        if (img) {
          img.src = freshUrl;
        } else {
          slot.innerHTML = `<img class="dsm-track-thumb" src="${freshUrl}" alt="" loading="lazy" onerror="this.outerHTML='<i class=\\'fa-solid fa-file-audio text-teal-400 text-base\\'></i>'">`;
        }
      }
    });
  }
  if (state.previewVisible && state.activePreviewPath === path) {
    if (audioState && audioState.wasPlayingSame) _dsmMusic.autoPlayPending = true;
    _dsmMusic.currentPath = '';
    loadPreviewPaneForPath(path);
    if (audioState && audioState.wasPlayingSame && audioState.resumeAt > 1 && audioState.el) {
      const el = audioState.el;
      const resumeAt = audioState.resumeAt;
      const restorePos = () => {
        el.removeEventListener('loadedmetadata', restorePos);
        try { el.currentTime = resumeAt; } catch (_) {}
      };
      el.addEventListener('loadedmetadata', restorePos);
    }
  }
}

async function dsmPickLocalCoverDirect(path, isDir = false, rawName = '') {
  _dsmCoverSearch.targetPath = path;
  _dsmCoverSearch.isDir = Boolean(isDir);
  _dsmCoverSearch.targetName = rawName || path.split('\\').pop() || path;
  await dsmPickLocalCoverFile();
}

async function dsmPickLocalCoverFile() {
  const path = _dsmCoverSearch.targetPath;
  const isDir = _dsmCoverSearch.isDir;
  if (!path) return;

  // Remote-Browser (iPhone/iPad): Datei-Upload über Browser-Picker
  if (isRemoteClient()) {
    const up = document.getElementById('cover-local-upload-input');
    if (up) {
      up.value = '';
      up.click();
    }
    return;
  }

  const embChk = document.getElementById('cover-embed-primary');
  const embedPrimary = !isDir && (embChk ? Boolean(embChk.checked) : false);
  const pickBtn = document.getElementById('btn-pick-local-cover');
  const origHtml = pickBtn ? pickBtn.innerHTML : '';
  if (pickBtn) {
    pickBtn.disabled = true;
    pickBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Öffne Ordner…</span>';
  }

  const audioState = _dsmPauseAudioBeforeEmbed(path, isDir, embedPrimary);
  try {
    const r = await fetch('/api/cover-pick-local', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, embed_primary: embedPrimary, song_only: !isDir }),
    });
    const d = await r.json();
    if (d && d.cancelled) {
      if (audioState.wasPlayingSame) {
        _dsmMusic.autoPlayPending = true;
        _dsmMusic.currentPath = '';
        loadPreviewPaneForPath(path);
      }
      return;
    }
    if (!r.ok || !d.ok) {
      showToast('Lokales Cover zuweisen fehlgeschlagen: ' + ((d && d.error) || 'Unbekannter Fehler'), 'error');
      return;
    }
    dsmCloseCoverSearchModal();
    _dsmRefreshCoverAfterAssign(path, isDir, d, audioState);
  } catch (_) {
    showToast('Fehler beim Auswählen der lokalen Bilddatei', 'error');
  } finally {
    if (pickBtn) {
      pickBtn.disabled = false;
      pickBtn.innerHTML = origHtml;
    }
  }
}

async function dsmHandleRemoteLocalCoverUpload(inputEl) {
  const files = inputEl && inputEl.files ? Array.from(inputEl.files).slice(0, 3) : [];
  if (!files.length || !_dsmCoverSearch.targetPath) return;
  await _dsmUploadCoverBlobs(files);
}

async function _dsmUploadCoverBlobs(files) {
  if (!files.length || !_dsmCoverSearch.targetPath) return;
  const path = _dsmCoverSearch.targetPath;
  const isDir = _dsmCoverSearch.isDir;
  const embChk = document.getElementById('cover-embed-primary');
  const embedPrimary = !isDir && (embChk ? Boolean(embChk.checked) : false);
  const audioState = _dsmPauseAudioBeforeEmbed(path, isDir, embedPrimary);

  const fd = new FormData();
  fd.append('path', path);
  fd.append('embed_primary', embedPrimary ? '1' : '0');
  fd.append('song_only', isDir ? '0' : '1');
  files.slice(0, 3).forEach((f, i) => fd.append('files', f, f.name || `cover_${i + 1}.png`));

  try {
    const r = await fetch('/api/cover-assign-upload', { method: 'POST', body: fd });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      showToast('Cover speichern fehlgeschlagen: ' + ((d && d.error) || 'Unbekannter Fehler'), 'error');
      return;
    }
    dsmCloseCoverSearchModal();
    _dsmRefreshCoverAfterAssign(path, isDir, d, audioState);
  } catch (_) {
    showToast('Fehler beim Übernehmen der Cover-Datei', 'error');
  }
}

function dsmOpenGoogleCoverSearch() {
  const artistInp = document.getElementById('cover-search-artist');
  const inp = document.getElementById('cover-search-input');
  const a = (artistInp && !artistInp.closest('.hidden') && artistInp.value.trim()) || '';
  const t = (inp && inp.value.trim()) || '';
  const q = [a, t].filter(Boolean).join(' ') || _dsmCoverSearch.targetName || '';
  if (!q) return;
  const url = 'https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(q + ' cover');
  window.open(url, '_blank', 'noopener');
  showToast('Tipp: Bild in Google rechtsklicken → „Bild kopieren“ → hier Strg+V drücken!', 'info');
}

document.addEventListener('paste', (ev) => {
  const modal = document.getElementById('modal-cover-search');
  if (!modal || modal.classList.contains('hidden') || !_dsmCoverSearch.targetPath) return;
  const items = (ev.clipboardData && ev.clipboardData.items) ? Array.from(ev.clipboardData.items) : [];
  const imgFiles = [];
  for (const it of items) {
    if (it.kind === 'file' && (it.type || '').startsWith('image/')) {
      const f = it.getAsFile();
      if (f) imgFiles.push(f);
    }
  }
  if (imgFiles.length > 0) {
    ev.preventDefault();
    _dsmUploadCoverBlobs(imgFiles);
  }
});

async function dsmApplySelectedCovers() {
  if (!_dsmCoverSearch.targetPath) return;
  if (!_dsmCoverSearch.selectedUrls.length) {
    if (_dsmCoverSearch.dirtyRemoved) dsmCloseCoverSearchModal();
    return;
  }
  const btn = document.getElementById('btn-apply-covers');
  const embChk = document.getElementById('cover-embed-primary');
  const embedPrimary = !_dsmCoverSearch.isDir && Boolean(embChk && embChk.checked);
  const path = _dsmCoverSearch.targetPath;
  const isDir = _dsmCoverSearch.isDir;
  const audioState = _dsmPauseAudioBeforeEmbed(path, isDir, embedPrimary);

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Speichere…</span>';
  }
  try {
    const r = await fetch('/api/cover-assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        urls: _dsmCoverSearch.selectedUrls,
        embed_primary: embedPrimary,
        song_only: !isDir,
      }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      showToast('Cover speichern fehlgeschlagen: ' + (d.error || 'Unbekannter Fehler'), 'error');
      _dsmSyncCoverSearchSelectionUi();
      return;
    }
    dsmCloseCoverSearchModal();
    _dsmRefreshCoverAfterAssign(path, isDir, d, audioState);
  } catch (_) {
    showToast('Fehler beim Speichern der Cover', 'error');
    _dsmSyncCoverSearchSelectionUi();
  }
}

// ============================================================================
// FOTO-VIEWER (ZOOM, DRAG, 5-SEK.-DIASHOW OHNE ZUCKELN, RANDLOSES VOLLBILD)
// ============================================================================
function _dsmPokeSlideshowHud(forceShow = false) {
  const pane = document.getElementById('preview-pane');
  if (!pane) return;
  pane.classList.remove('dsm-ss-hud-hidden');
  clearTimeout(_dsmImgHudTimer);
  if (_dsmImgSlideshowRunning && !forceShow) {
    _dsmImgHudTimer = setTimeout(() => {
      if (_dsmImgSlideshowRunning) pane.classList.add('dsm-ss-hud-hidden');
    }, 3500);
  }
}

function _dsmToggleSlideshowHudOnTap() {
  const pane = document.getElementById('preview-pane');
  if (!pane || !pane.classList.contains('dsm-fullscreen')) return;
  if (!_dsmImgSlideshowRunning) {
    pane.classList.remove('dsm-ss-hud-hidden');
    return;
  }
  if (pane.classList.contains('dsm-ss-hud-hidden')) {
    _dsmPokeSlideshowHud(false);
  } else {
    clearTimeout(_dsmImgHudTimer);
    pane.classList.add('dsm-ss-hud-hidden');
  }
}

const _DSM_DEFAULT_DOC_TITLE = (typeof document !== 'undefined' && document.title) ? document.title : 'Datei-Suchmaschine Pro';

function _dsmSetMediaPageTitle(title, artist = '', thumbUrl = '') {
  const clean = String(title || '').trim();
  if (clean) {
    try { document.title = clean; } catch (_) {}
  }
  const apEl = document.getElementById('dsm-photo-airplay-video');
  if (apEl) apEl.title = clean;
  if ('mediaSession' in navigator) {
    try {
      const artwork = thumbUrl
        ? [{ src: new URL(thumbUrl, window.location.href).href, sizes: '512x512', type: 'image/jpeg' }]
        : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: clean || 'Foto',
        artist: String(artist || '').trim(),
        album: '',
        artwork,
      });
    } catch (_) {}
  }
}

function _dsmRestorePageTitle() {
  try { document.title = _DSM_DEFAULT_DOC_TITLE; } catch (_) {}
}

function _dsmFmtImgSec(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

function _dsmActiveAirplayDurSec() {
  return Math.max(3, Math.min(30, Math.round((_dsmImgSlideshowIntervalMs || 5000) / 1000)));
}

const _dsmImgProg = {
  rafId: 0,
  startMs: 0,
  durMs: 5000,
  lastApTime: 0,
  lastApAt: 0,
};

function _dsmStopImgProgressBar(resetToZero = true) {
  if (_dsmImgProg.rafId) {
    cancelAnimationFrame(_dsmImgProg.rafId);
    _dsmImgProg.rafId = 0;
  }
  const durSec = _dsmActiveAirplayDurSec();
  const fill = document.getElementById('dsm-img-prog-fill');
  const curEl = document.getElementById('dsm-img-cur');
  const durEl = document.getElementById('dsm-img-dur');
  if (durEl) durEl.textContent = _dsmFmtImgSec(durSec);
  if (resetToZero) {
    if (fill) fill.style.transform = 'scaleX(0)';
    if (curEl) curEl.textContent = '0:00';
  }
}

function _dsmStartImgProgressBar(durMs) {
  const apElInit = document.getElementById('dsm-photo-airplay-video');
  const initApTime = (_dsmPhotoCast.airplayActive && _dsmPhotoCast.airplayMode === 'single' && apElInit && isFinite(apElInit.currentTime))
    ? Number(apElInit.currentTime || 0) : 0;
  _dsmStopImgProgressBar(initApTime < 0.05);
  _dsmImgProg.durMs = Math.max(1000, Number(durMs || _dsmImgSlideshowIntervalMs || 5000));
  _dsmImgProg.startMs = performance.now();
  _dsmImgProg.lastApTime = initApTime;
  _dsmImgProg.lastApAt = performance.now();

  const tick = (now) => {
    if (!_dsmImgSlideshowRunning) {
      _dsmStopImgProgressBar(true);
      return;
    }
    const fill = document.getElementById('dsm-img-prog-fill');
    const curEl = document.getElementById('dsm-img-cur');
    const durEl = document.getElementById('dsm-img-dur');
    if (!fill) {
      _dsmImgProg.rafId = 0;
      return;
    }
    const targetDurSec = _dsmImgProg.durMs / 1000;
    let elapsedSec = 0;
    let totalSec = targetDurSec;

    const apEl = document.getElementById('dsm-photo-airplay-video');
    const usingAirplaySingle = Boolean(
      _dsmPhotoCast.airplayActive &&
      _dsmPhotoCast.airplayMode === 'single' &&
      apEl &&
      isFinite(apEl.duration) &&
      apEl.duration > 0.5
    );
    if (usingAirplaySingle) {
      totalSec = apEl.duration;
      const rawT = Number(apEl.currentTime || 0);
      if (Math.abs(rawT - _dsmImgProg.lastApTime) > 0.015 || rawT < _dsmImgProg.lastApTime) {
        _dsmImgProg.lastApTime = rawT;
        _dsmImgProg.lastApAt = now;
      }
      if (!apEl.paused && apEl.readyState >= 2) {
        const smoothDelta = Math.min(0.6, Math.max(0, (now - _dsmImgProg.lastApAt) / 1000));
        elapsedSec = Math.min(totalSec, _dsmImgProg.lastApTime + smoothDelta);
      } else {
        elapsedSec = Math.min(totalSec, rawT);
      }
    } else {
      elapsedSec = Math.min(totalSec, Math.max(0, (now - _dsmImgProg.startMs) / 1000));
    }

    const pct = totalSec > 0 ? Math.max(0, Math.min(1, elapsedSec / totalSec)) : 0;
    fill.style.transform = `scaleX(${pct.toFixed(4)})`;
    if (curEl) curEl.textContent = _dsmFmtImgSec(Math.min(Math.floor(elapsedSec + 0.05), Math.round(totalSec)));
    if (durEl) durEl.textContent = _dsmFmtImgSec(Math.round(totalSec));

    _dsmImgProg.rafId = requestAnimationFrame(tick);
  };
  _dsmImgProg.rafId = requestAnimationFrame(tick);
}

function dsmCycleSlideshowSpeed() {
  const speeds = [3000, 5000, 10000, 15000];
  const idx = speeds.indexOf(_dsmImgSlideshowIntervalMs);
  _dsmImgSlideshowIntervalMs = speeds[(idx + 1) % speeds.length];
  const sec = Math.round(_dsmImgSlideshowIntervalMs / 1000);
  const lbl = `${sec}s`;
  const spBtn = document.getElementById('dsm-ss-speed-btn');
  if (spBtn) spBtn.textContent = lbl;
  const dockSpBtn = document.getElementById('dsm-img-speed-btn');
  if (dockSpBtn) dockSpBtn.textContent = lbl;
  const durEl = document.getElementById('dsm-img-dur');
  if (durEl) durEl.textContent = _dsmFmtImgSec(sec);

  // AirPlay entprellt (350ms) auf neue Balken-Dauer (3s / 5s / 10s / 15s) umschalten, damit schnelles Durchtippen keine unnötigen Encode-Jobs startet
  clearTimeout(_dsmImgProg.speedSyncTimer);
  _dsmImgProg.speedSyncTimer = setTimeout(() => {
    const curSec = _dsmActiveAirplayDurSec();
    if (_dsmPhotoCast.airplayActive && _dsmPhotoCast.airplayMode === 'single' && _dsmPhotoCast.curPath) {
      _dsmLoadSingleAirplayPhoto(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, _dsmPhotoCast.airplayRot, false);
    } else if (_dsmPhotoCast.curPath && _dsmPhotoSupportsAirplay()) {
      _dsmPrewarmAirplayPhoto(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, 0, curSec);
      _dsmPrewarmNextAirplayPhoto(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud);
    }
  }, 350);

  if (_dsmImgSlideshowRunning) {
    _dsmScheduleSlideshowNext();
    _dsmPokeSlideshowHud(false);
  } else {
    _dsmStopImgProgressBar(true);
  }
}

function _dsmAdvanceSlideshowStep() {
  clearTimeout(_dsmImgSlideshowTimer);
  _dsmImgSlideshowTimer = 0;
  if (!_dsmImgSlideshowRunning) return;
  const imgs = _dsmGetSlideshowPool();
  if (imgs.length < 2) { dsmStopImageSlideshow(); return; }
  const idx = imgs.findIndex(f => f.path === state.activePreviewPath);
  selectPreviewRow(imgs[(idx + 1) % imgs.length]);
}

function _dsmScheduleSlideshowNext() {
  clearTimeout(_dsmImgSlideshowTimer);
  _dsmImgSlideshowTimer = 0;
  if (!_dsmImgSlideshowRunning) {
    _dsmStopImgProgressBar(true);
    return;
  }
  const durMs = _dsmImgSlideshowIntervalMs;
  _dsmStartImgProgressBar(durMs);
  // Bei aktivem Einzelbild-AirPlay löst das Video-`ended`-Event am EXAKTEN Balken-Ende (3/5/10/15s) den Wechsel aus,
  // damit die TV-Anzeige niemals vorzeitig abgeschnitten wird! Der Timer dient nur als Ausfallsicherung.
  const isAirplaySingle = Boolean(_dsmPhotoCast.airplayActive && _dsmPhotoCast.airplayMode === 'single');
  const waitMs = isAirplaySingle ? (durMs + 6000) : durMs;
  _dsmImgSlideshowTimer = setTimeout(_dsmAdvanceSlideshowStep, waitMs);
}

function dsmStopImageSlideshow(resetBar = false) {
  _dsmImgSlideshowRunning = false;
  _dsmSlideshowAllowCloud = false;
  _dsmCloudFolderLoadAbort = true;
  clearTimeout(_dsmImgSlideshowTimer);
  _dsmImgSlideshowTimer = 0;
  clearTimeout(_dsmImgHudTimer);
  const apEl = document.getElementById('dsm-photo-airplay-video');
  // Wie bei Video & Audio: bei Pause exakt das aktuelle Frame einfrieren (apEl.pause()),
  // damit das Foto dauerhaft am TV sichtbar bleibt und AirPlay NICHT durch `ended` getrennt wird!
  if (_dsmPhotoCast.airplayActive && apEl) {
    _dsmPhotoCast.userPaused = true;
    try {
      if (_dsmPhotoCast.airplayMode === 'single' && (apEl.ended || (isFinite(apEl.duration) && apEl.duration > 0.5 && apEl.currentTime >= apEl.duration - 0.25))) {
        apEl.currentTime = Math.min(0.4, (apEl.duration || 3) * 0.25);
      }
      apEl.pause();
    } catch (_) {}
  }
  _dsmStopImgProgressBar(Boolean(resetBar || !_dsmPhotoCast.airplayActive));
  const pane = document.getElementById('preview-pane');
  if (pane) pane.classList.remove('dsm-slideshow-active', 'dsm-ss-hud-hidden');
  _dsmRefreshOverlayIcons();
  _dsmVidTvSyncUi();
}

function dsmToggleImageSlideshow(stayInPlayer = false, fromTvRemote = false) {
  if (_dsmImgSlideshowRunning) {
    dsmStopImageSlideshow(false);
    return;
  }
  const imgs = _dsmGetSlideshowPool();
  if (imgs.length < 2) {
    showToast('Mindestens 2 Bilder im aktuellen Ordner für Diashow nötig.', 'info');
    return;
  }
  _dsmImgSlideshowRunning = true;
  _dsmPhotoCast.userPaused = false;
  // Falls Apple TV zuvor per Apple-TV-Fernbedienung pausiert war -> direkt wieder auf Play stellen (Balken verschwindet am TV!)
  if (!fromTvRemote && _dsmPhotoCast.dlnaDevice && _dsmPhotoCast.dlnaDevice.protocol === 'airplay' && _dsmPhotoCast.tvRemotePaused) {
    _dsmPhotoCast.tvRemotePaused = false;
    _dsmPhotoCast.tvGraceUntil = Date.now() + 2000;
    fetch('/api/dlna/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: _dsmPhotoCast.dlnaDevice.id, action: 'play', client_id: _DSM_CLIENT_ID }),
    }).catch(() => {});
    _dsmSyncPhotoCastUi();
  }
  const pane = document.getElementById('preview-pane');
  if (pane) {
    pane.classList.add('dsm-slideshow-active');
    if (!stayInPlayer) {
      pane.classList.add('dsm-fullscreen', 'dsm-img-fs');
      if (typeof _dsmSyncFullscreenExitFab === 'function') _dsmSyncFullscreenExitFab(pane, true);
    }
  }
  // Falls AirPlay bereits verbunden ist (auch nach Pause!): sofort direkt weiterabspielen ohne AirPlay zu verlieren!
  if (_dsmPhotoCast.lastSentCrop) {
    _dsmPhotoCast.lastSentCrop = '';
    if (_dsmImgZoomCtrl && typeof _dsmImgZoomCtrl.fit === 'function') _dsmImgZoomCtrl.fit(true);
  }
  const apEl = document.getElementById('dsm-photo-airplay-video');
  if (_dsmPhotoCast.airplayActive && apEl) {
    if (_dsmPhotoCast.airplayMode === 'slideshow' && apEl.src) {
      apEl.play().catch(() => {});
    } else if (_dsmPhotoCast.airplayMode === 'single' && _dsmPhotoCast.curPath) {
      const wantDur = _dsmActiveAirplayDurSec();
      const sameClip = Boolean(_dsmPhotoCast.airplayPath === _dsmPhotoCast.curPath && _dsmPhotoCast.airplayDur === wantDur && !_dsmPhotoCast.airplayCrop && apEl.src);
      if (!sameClip) {
        _dsmLoadSingleAirplayPhoto(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, _dsmPhotoCast.airplayRot, false, '');
      } else {
        apEl.loop = false;
        try {
          if (apEl.ended || (isFinite(apEl.duration) && apEl.duration > 0.5 && apEl.currentTime >= apEl.duration - 0.25)) {
            apEl.currentTime = 0;
          }
        } catch (_) {}
        apEl.play().catch(() => {});
      }
    }
  }
  _dsmRefreshOverlayIcons();
  if (!stayInPlayer) _dsmPokeSlideshowHud();
  if (_dsmImgZoomCtrl) requestAnimationFrame(() => setTimeout(() => _dsmImgZoomCtrl && _dsmImgZoomCtrl.fit(), 40));
  _dsmScheduleSlideshowNext();
}

async function dsmRenderImagePreview(stage, path, fileObj, reqSeq, badgeEl, allowCloud = false) {
  const imgUrl = '/api/preview?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');
  // Neues Bild vordecodieren, während das alte Foto ruhig stehen bleibt (kein Zuckeln!)
  const metaSize = await new Promise(resolve => {
    const pre = new Image();
    pre.onload = () => {
      const dims = { w: pre.naturalWidth || 0, h: pre.naturalHeight || 0 };
      if (typeof pre.decode === 'function') pre.decode().then(() => resolve(dims), () => resolve(dims));
      else resolve(dims);
    };
    pre.onerror = () => resolve({ w: 0, h: 0 });
    pre.src = imgUrl;
  });
  if (reqSeq !== _previewLoadSeq) return;
  if (metaSize.w === 0) {
    // Prüfen, ob die Datei doch nur in der Cloud liegt (HTTP 423) -> saubere Cloud-Ansicht statt schwarzem Bild!
    try {
      const probe = await fetch(imgUrl, { method: 'GET' });
      if (reqSeq !== _previewLoadSeq) return;
      if (probe.status === 423) {
        if (fileObj) fileObj.is_cloud_placeholder = true;
        _dsmRenderCloudOnlyPreviewStage(stage, path, fileObj, badgeEl);
        return;
      }
    } catch (_) {}
    if (reqSeq !== _previewLoadSeq) return;
    stage.innerHTML = `<div class="p-5 text-center space-y-2 text-xs text-slate-300"><div>⚠️ Bildvorschau konnte nicht geladen werden.</div><button type="button" onclick="loadPreviewPaneForPath('${escapeJs(path)}', null, { allowCloud: true })" class="px-3 py-1.5 rounded-lg bg-blue-600 text-white font-semibold">Erneut laden</button></div>`;
    return;
  }
  if (allowCloud && fileObj) fileObj.is_cloud_placeholder = false;
  if (badgeEl && metaSize.w > 0) {
    badgeEl.textContent = `${metaSize.w} × ${metaSize.h} px`;
    badgeEl.classList.remove('hidden');
  }
  const pane = document.getElementById('preview-pane');
  if (pane && pane.classList.contains('dsm-fullscreen')) pane.classList.add('dsm-img-fs');

  if (_dsmImgZoomCtrl && typeof _dsmImgZoomCtrl.destroy === 'function') {
    _dsmImgZoomCtrl.destroy();
    _dsmImgZoomCtrl = null;
  }

  const ssPool = (typeof _dsmGetSlideshowPool === 'function') ? _dsmGetSlideshowPool() : [];
  const ssIdx = ssPool.findIndex(f => f.path === path);
  const fotoBadge = (ssIdx >= 0 && ssPool.length > 1) ? `<span class="dsm-mp-track-badge">Bild ${ssIdx + 1} / ${ssPool.length}</span>` : '';
  const rawImgName = ((fileObj && fileObj.name) || path.split(/[\\/]/).pop() || '').replace(/\.[^.]+$/, '');
  const folderName = _dsmDirOf(fileObj || { path }).split('\\').filter(Boolean).pop() || '';
  const secVal = _dsmActiveAirplayDurSec();
  const secTxt = `${secVal}s`;
  const durTxt = _dsmFmtImgSec(secVal);
  _dsmSetMediaPageTitle(rawImgName, folderName, imgUrl);
  const dlnaActive = Boolean(_dsmPhotoCast.dlnaDevice);
  const dlnaBtnHtml = `<button id="dsm-img-dlna-btn" type="button" class="dsm-mp-mini dsm-mp-airplay ${dlnaActive ? 'airplay-active' : ''}" onclick="dsmOpenPhotoTvMenu(event)" title="${dlnaActive ? 'Läuft auf ' + escapeHtml(_dsmPhotoCast.dlnaDevice.name) : 'Foto direkt auf TV (QLED oder Apple TV) anzeigen'}">
       <i class="fa-solid fa-tv text-[11px]"></i>
       <span class="dsm-dlna-label">${dlnaActive ? escapeHtml(_dsmPhotoCast.dlnaDevice.name) : 'TV'}</span>
     </button>`;

  stage.innerHTML = `
    <div id="dsm-img-card" class="dsm-img-card">
      <div class="dsm-float-btns" onclick="event.stopPropagation()">
        <button id="dsm-img-fs-btn" type="button" class="dsm-circle-btn" onclick="dsmTogglePreviewFullscreen()" title="Vollbild"></button>
      </div>
      <div id="dsm-img-stage" class="dsm-img-stage">
        <button type="button" class="dsm-side-arrow left" onclick="event.stopPropagation(); dsmStepPreview(-1);" title="Vorheriges Bild"><i class="fa-solid fa-chevron-left"></i></button>
        <button type="button" class="dsm-side-arrow right" onclick="event.stopPropagation(); dsmStepPreview(1);" title="Nächstes Bild"><i class="fa-solid fa-chevron-right"></i></button>
        <img id="dsm-img-target" class="dsm-img-target" style="opacity:0;" src="${imgUrl}" alt="${escapeHtml((fileObj && fileObj.name) || '')}">
        <div id="dsm-zoom-pill" class="dsm-zoom-pill" onclick="event.stopPropagation()">
          <button type="button" onclick="_dsmImgZoomCtrl && _dsmImgZoomCtrl.zoomBy(-0.25)">−</button>
          <span id="dsm-zoom-pct" class="px-1 tabular-nums">100%</span>
          <button type="button" onclick="_dsmImgZoomCtrl && _dsmImgZoomCtrl.zoomBy(0.25)">+</button>
          <button type="button" onclick="_dsmImgZoomCtrl && _dsmImgZoomCtrl.fit()" title="An Fenster anpassen">⤢</button>
          <button type="button" onclick="_dsmImgZoomCtrl && _dsmImgZoomCtrl.oneToOne()" title="Originalgröße 1:1">1:1</button>
        </div>
      </div>
      <div id="dsm-img-dock" class="dsm-img-dock" onclick="event.stopPropagation()">
        <div class="dsm-mp-meta">
          <div class="dsm-mp-title dsm-img-fs-title">${escapeHtml(rawImgName)}</div>
          <div class="dsm-mp-sub">
            ${fotoBadge}
            ${folderName ? `<span>📁 ${escapeHtml(folderName)}</span>` : ''}
          </div>
        </div>
        <div class="dsm-img-progress">
          <div class="dsm-img-prog-track"><div id="dsm-img-prog-fill" class="dsm-img-prog-fill"></div></div>
          <div class="dsm-mp-times">
            <span id="dsm-img-cur">0:00</span>
            <span id="dsm-img-dur">${durTxt}</span>
          </div>
        </div>
        <div class="dsm-mp-controls">
          <button type="button" class="dsm-mp-btn" onclick="dsmRotatePreview(90)" title="Um 90° drehen"><i class="fa-solid fa-rotate-right text-xs"></i></button>
          <button type="button" class="dsm-mp-btn" onclick="dsmStepPreview(-1)" title="Vorheriges Bild"><i class="fa-solid fa-backward-step text-sm"></i></button>
          <button id="dsm-img-play-btn" type="button" class="dsm-mp-play" onclick="dsmToggleImageSlideshow(true)" title="${_dsmImgSlideshowRunning ? 'Diashow pausieren' : 'Diashow abspielen'}"></button>
          <button type="button" class="dsm-mp-btn" onclick="dsmStepPreview(1)" title="Nächstes Bild"><i class="fa-solid fa-forward-step text-sm"></i></button>
          <button id="dsm-img-speed-btn" type="button" class="dsm-mp-btn dsm-mp-btn-sec" onclick="dsmCycleSlideshowSpeed()" title="Tempo wechseln (3s / 5s / 10s / 15s)">${secTxt}</button>
        </div>
        <div class="dsm-mp-extras">
          <div class="dsm-mp-extras-row">
            <button id="dsm-img-autonext-btn" type="button" class="dsm-mp-mini dsm-mp-state-toggle ${_dsmImgSlideshowRunning ? 'on' : 'off'}" onclick="dsmToggleImageSlideshow(true)">⏭ Auto-Weiter</button>
            ${dlnaBtnHtml}
          </div>
        </div>
        <div id="dsm-img-tv-banner" class="dsm-img-tv-banner hidden" onclick="event.stopPropagation()"></div>
      </div>
    </div>`;

  _dsmRefreshOverlayIcons();
  if (typeof dsmUpdatePreviewNavHeader === 'function') dsmUpdatePreviewNavHeader();
  if (pane && typeof _dsmSyncFullscreenExitFab === 'function') {
    _dsmSyncFullscreenExitFab(pane, pane.classList.contains('dsm-fullscreen'));
  }
  const stEl = document.getElementById('dsm-img-stage');
  const imEl = document.getElementById('dsm-img-target');
  const pctEl = document.getElementById('dsm-zoom-pct');
  const pillEl = document.getElementById('dsm-zoom-pill');
  if (stEl && imEl) _dsmImgZoomCtrl = _dsmBindImageZoom(stEl, imEl, pctEl, pillEl);
  if (typeof _dsmOnPhotoPreviewChanged === 'function') _dsmOnPhotoPreviewChanged(path, allowCloud);
  if (_dsmImgSlideshowRunning) _dsmScheduleSlideshowNext();
}

// ============================================================================
// FOTO TV-CAST (DLNA UHD-JPEG) & AIRPLAY (APPLE TV STAND- & DIASHOW-STREAM)
// ============================================================================
const _dsmPhotoCast = {
  playlist: [],          // Aktive Foto-Playlist aus Ordner-/Mehrfachauswahl (identisch zu _dsmMusic.playlist)
  dlnaDevice: null,      // { id, name, protocol }
  dlnaPath: '',
  dlnaRot: 0,
  dlnaBusy: false,
  dlnaPending: null,
  tvPollTimer: 0,
  tvLastState: '',
  tvSawPlaying: false,
  tvRemotePaused: false,
  tvGraceUntil: 0,
  airplayActive: false,
  airplayMode: 'single', // 'single' | 'slideshow'
  airplayPath: '',
  airplayRot: 0,
  airplayDur: 5,
  airplayCrop: '',
  lastSentCrop: '',
  zoomSyncTimer: 0,
  airplayCount: 0,
  airplayUrl: '',
  userPaused: false,
  wasWireless: false,
  reloadingUntil: 0,
  disconnectTimer: 0,
  curPath: '',
  curAllowCloud: false,
  bound: false,
};

function _dsmPhotoAirplayEl() {
  const el = document.getElementById('dsm-photo-airplay-video');
  if (el && !_dsmPhotoCast.bound) {
    _dsmPhotoCast.bound = true;
    el.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
      const wireless = Boolean(el.webkitCurrentPlaybackTargetIsWireless);
      clearTimeout(_dsmPhotoCast.disconnectTimer);
      _dsmPhotoCast.disconnectTimer = 0;
      if (wireless) {
        _dsmPhotoCast.airplayActive = true;
        _dsmPhotoCast.wasWireless = true;
        _dsmSyncPhotoCastUi();
      } else if (_dsmPhotoCast.airplayActive && _dsmPhotoCast.wasWireless && !_dsmPhotoCast.userPaused && Date.now() >= _dsmPhotoCast.reloadingUntil) {
        // Kurze Gnadenfrist (1,5s), damit ein Fotowechsel oder Pause niemals fälschlich AirPlay trennt!
        _dsmPhotoCast.disconnectTimer = setTimeout(() => {
          if (!el.webkitCurrentPlaybackTargetIsWireless && !_dsmPhotoCast.userPaused && Date.now() >= _dsmPhotoCast.reloadingUntil && !el.paused) {
            _dsmPhotoCast.airplayActive = false;
            _dsmPhotoCast.wasWireless = false;
            _dsmSyncPhotoCastUi();
          }
        }, 1500);
      }
    });
    // Im Standbild-/Pause-Modus auf dem TV nach dem ersten gerenderten Frame sauber einfrieren (kein `ended` -> kein AirPlay-Abbruch!)
    el.addEventListener('timeupdate', () => {
      if (
        !_dsmImgSlideshowRunning &&
        _dsmPhotoCast.airplayActive &&
        _dsmPhotoCast.airplayMode === 'single' &&
        el.webkitCurrentPlaybackTargetIsWireless &&
        !el.paused &&
        el.currentTime >= 0.45
      ) {
        _dsmPhotoCast.userPaused = true;
        try { el.pause(); } catch (_) {}
      }
    });
    el.addEventListener('ended', () => {
      if (!_dsmPhotoCast.airplayActive || _dsmPhotoCast.airplayMode !== 'single') return;
      if (_dsmImgSlideshowRunning) {
        _dsmAdvanceSlideshowStep();
      } else if (el.webkitCurrentPlaybackTargetIsWireless) {
        // Sicherheitsnetz am TV: Bild eingefroren halten statt Clip zu beenden
        _dsmPhotoCast.userPaused = true;
        try { el.currentTime = 0.25; el.pause(); } catch (_) {}
      } else {
        // Solange der Nutzer noch im AirPlay-Auswahldialog ein Ziel wählt, Stream aktiv halten
        try { el.currentTime = 0; el.play().catch(() => {}); } catch (_) {}
      }
    });
  }
  return el;
}

function _dsmPhotoSupportsAirplay() {
  const el = _dsmPhotoAirplayEl();
  return Boolean(el && typeof el.webkitShowPlaybackTargetPicker === 'function');
}

function _dsmAirplayPhotoUrl(path, allowCloud = false, rot = 0, durSec = null, crop = '') {
  const bn = (String(path || '').split(/[\\/]/).pop() || 'photo').replace(/\.[^.]+$/, '');
  const safeFn = encodeURIComponent(bn + '.mp4');
  const d = Math.max(3, Math.min(60, Number(durSec || _dsmActiveAirplayDurSec())));
  const c = crop ? `&crop=${encodeURIComponent(crop)}` : '';
  return `/api/airplay-photo/${safeFn}?path=${encodeURIComponent(path)}${allowCloud ? '&allow_cloud=1' : ''}&rot=${Number(rot || 0) % 360}&dur=${d}${c}`;
}

function _dsmPrewarmAirplayPhoto(path, allowCloud = false, rot = 0, durSec = null) {
  if (!path) return;
  const d = Math.max(3, Math.min(60, Number(durSec || _dsmActiveAirplayDurSec())));
  fetch(`/api/airplay-photo-prepare?path=${encodeURIComponent(path)}${allowCloud ? '&allow_cloud=1' : ''}&rot=${Number(rot || 0) % 360}&dur=${d}`).catch(() => {});
}

function _dsmPrewarmNextAirplayPhoto(curPath, allowCloud = false) {
  const imgs = (typeof _dsmGetSlideshowPool === 'function') ? _dsmGetSlideshowPool() : [];
  if (imgs.length < 2) return;
  const idx = imgs.findIndex(f => f.path === curPath);
  if (idx < 0) return;
  const next = imgs[(idx + 1) % imgs.length];
  if (next && next.path && next.path !== curPath) {
    _dsmPrewarmAirplayPhoto(next.path, allowCloud, 0, _dsmActiveAirplayDurSec());
  }
}

function _dsmSyncPhotoCastUi() {
  const active = Boolean(_dsmPhotoCast.dlnaDevice || _dsmPhotoCast.airplayActive);
  const apActive = Boolean(_dsmPhotoCast.airplayActive);
  const dlnaActive = Boolean(_dsmPhotoCast.dlnaDevice);
  const apBtn = document.getElementById('dsm-img-airplay-btn');
  const dlnaBtn = document.getElementById('dsm-img-dlna-btn');
  const ssApBtn = document.getElementById('dsm-ss-airplay-btn');
  const ssTvBtn = document.getElementById('dsm-ss-tv-btn');
  if (apBtn) apBtn.classList.toggle('airplay-active', apActive);
  if (dlnaBtn) {
    dlnaBtn.classList.toggle('airplay-active', dlnaActive);
    const lbl = dlnaBtn.querySelector('.dsm-dlna-label');
    if (lbl) lbl.textContent = dlnaActive ? _dsmPhotoCast.dlnaDevice.name : 'TV';
  }
  if (ssApBtn) ssApBtn.classList.toggle('is-tv-active', apActive);
  if (ssTvBtn) ssTvBtn.classList.toggle('is-tv-active', dlnaActive);
  if (typeof _dsmSyncMiniPlayer === 'function') _dsmSyncMiniPlayer();

  const banner = document.getElementById('dsm-img-tv-banner');
  if (!banner) return;
  if (!active) {
    banner.classList.add('hidden');
    banner.innerHTML = '';
    return;
  }
  if (_dsmPhotoCast.dlnaDevice) {
    const zTag = _dsmPhotoCast.lastSentCrop ? ' · Zoom' : '';
    const pTag = _dsmPhotoCast.tvRemotePaused ? ' · ⏸️ Pausiert' : '';
    banner.innerHTML = `
      <span class="dsm-ptv-dot"></span>
      <span class="truncate max-w-[180px] sm:max-w-[260px]">📺 ${escapeHtml(_dsmPhotoCast.dlnaDevice.name + zTag + pTag)}</span>
      <button type="button" class="dsm-ptv-stop" onclick="dsmStopPhotoCast(false)" title="TV-Übertragung beenden">Beenden</button>`;
  } else {
    const lbl = _dsmPhotoCast.airplayMode === 'slideshow'
      ? `AirPlay Diashow (${_dsmPhotoCast.airplayCount})`
      : (_dsmPhotoCast.lastSentCrop ? 'AirPlay · Zoom' : 'AirPlay aktiv');
    banner.innerHTML = `
      <span class="dsm-ptv-dot"></span>
      <span class="truncate max-w-[180px] sm:max-w-[240px]">${escapeHtml(lbl)}</span>
      <button type="button" class="dsm-ptv-pick" onclick="dsmPhotoOpenAirplayPicker()" title="AirPlay-Ziel wählen">Ziel</button>
      <button type="button" class="dsm-ptv-stop" onclick="dsmStopPhotoCast(false)" title="AirPlay beenden">Beenden</button>`;
  }
  banner.classList.remove('hidden');
}

function _dsmOnPhotoPreviewChanged(path, allowCloud = false) {
  clearTimeout(_dsmPhotoCast.zoomSyncTimer);
  _dsmPhotoCast.zoomSyncTimer = 0;
  _dsmPhotoCast.lastSentCrop = '';
  _dsmPhotoCast.curPath = path || '';
  _dsmPhotoCast.curAllowCloud = Boolean(allowCloud);
  _dsmSyncPhotoCastUi();
  if (!path) return;
  if (_dsmPhotoCast.dlnaDevice && path !== _dsmPhotoCast.dlnaPath) {
    _dsmPushPhotoToDlna(path, allowCloud, 0, true, '');
  }
  if (_dsmPhotoCast.airplayActive && path !== _dsmPhotoCast.airplayPath) {
    _dsmLoadSingleAirplayPhoto(path, allowCloud, 0, false, '');
  }
}

function _dsmSyncPhotoCastRotation(rotDeg) {
  const rot = Number(rotDeg || 0) % 360;
  _dsmPhotoCast.lastSentCrop = '';
  if (!_dsmPhotoCast.curPath) return;
  if (_dsmPhotoCast.dlnaDevice) {
    _dsmPushPhotoToDlna(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, rot, true, '');
  }
  if (_dsmPhotoCast.airplayActive && _dsmPhotoCast.airplayMode === 'single') {
    _dsmLoadSingleAirplayPhoto(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, rot, false, '');
  }
}

function _dsmSchedulePhotoCastZoomSync(spec, immediate = false) {
  if (!spec || !_dsmPhotoCast.curPath) return;
  const tvActive = Boolean(_dsmPhotoCast.dlnaDevice || (_dsmPhotoCast.airplayActive && _dsmPhotoCast.airplayMode === 'single'));
  if (!tvActive) return;

  const cropStr = spec.zoomed ? (spec.crop || '') : '';
  // Beim Hineinzoomen während laufender Diashow automatisch pausieren, damit man in Ruhe das Detail ansehen kann!
  if (spec.zoomed && _dsmImgSlideshowRunning) {
    dsmStopImageSlideshow(false);
  }
  clearTimeout(_dsmPhotoCast.zoomSyncTimer);
  const runSync = () => {
    _dsmPhotoCast.zoomSyncTimer = 0;
    if (!_dsmPhotoCast.curPath) return;
    if (cropStr === _dsmPhotoCast.lastSentCrop) return;
    _dsmPhotoCast.lastSentCrop = cropStr;
    const im = document.getElementById('dsm-img-target');
    const rot = Number(im && im.dataset && im.dataset.rotation ? im.dataset.rotation : 0) % 360;
    if (_dsmPhotoCast.dlnaDevice) {
      _dsmPushPhotoToDlna(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, rot, true, cropStr);
    } else if (_dsmPhotoCast.airplayActive && _dsmPhotoCast.airplayMode === 'single') {
      _dsmLoadSingleAirplayPhoto(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, rot, false, cropStr);
    }
  };
  if (immediate) {
    runSync();
  } else {
    _dsmPhotoCast.zoomSyncTimer = setTimeout(runSync, 100);
  }
}

function _dsmStopPhotoTvPoll() {
  if (_dsmPhotoCast.tvPollTimer) {
    clearInterval(_dsmPhotoCast.tvPollTimer);
    _dsmPhotoCast.tvPollTimer = 0;
  }
}

function _dsmStartPhotoTvPoll() {
  _dsmStopPhotoTvPoll();
  if (!_dsmPhotoCast.dlnaDevice || _dsmPhotoCast.dlnaDevice.protocol !== 'airplay') return;
  _dsmPhotoCast.tvPollTimer = setInterval(async () => {
    const dev = _dsmPhotoCast.dlnaDevice;
    if (!dev || dev.protocol !== 'airplay') { _dsmStopPhotoTvPoll(); return; }
    try {
      const r = await fetch('/api/dlna/status?device_id=' + encodeURIComponent(dev.id) + '&client_id=' + encodeURIComponent(_DSM_CLIENT_ID));
      if (!r || !r.ok) return;
      const d = await r.json();
      if (!d || !d.ok || !_dsmPhotoCast.dlnaDevice || _dsmPhotoCast.dlnaDevice.id !== dev.id) return;
      if (d.takeover) {
        _dsmStopPhotoTvPoll();
        _dsmPhotoCast.dlnaDevice = null;
        _dsmPhotoCast.dlnaPath = '';
        _dsmPhotoCast.dlnaPending = null;
        _dsmSyncPhotoCastUi();
        showToast(`📺 TV-Wiedergabe wurde von ${d.master_client_name || 'einem anderen Gerät'} übernommen`, 'info');
        return;
      }
      const st = d.state || 'STOPPED';
      if (st === 'PLAYING') _dsmPhotoCast.tvSawPlaying = true;
      if (st === 'TRANSITIONING') {
        // Kurzes Zwischen-Laden (z. B. beim Play-Start oder Bildwechsel) ignorieren,
        // damit tvRemotePaused niemals verschluckt wird!
        return;
      }
      if (Date.now() < _dsmPhotoCast.tvGraceUntil) {
        _dsmPhotoCast.tvLastState = st;
        return;
      }
      // Pause auf der Apple-TV-Fernbedienung gedrückt -> App-Diashow ebenfalls pausieren!
      if (st === 'PAUSED_PLAYBACK' && !_dsmPhotoCast.tvRemotePaused) {
        _dsmPhotoCast.tvRemotePaused = true;
        if (_dsmImgSlideshowRunning) dsmStopImageSlideshow(false);
        _dsmSyncPhotoCastUi();
        showToast(`⏸️ Auf ${dev.name} pausiert`, 'info');
      } else if (st === 'PLAYING' && _dsmPhotoCast.tvRemotePaused) {
        // Play auf der Apple-TV-Fernbedienung gedrückt -> App-Diashow ebenfalls fortsetzen!
        _dsmPhotoCast.tvRemotePaused = false;
        _dsmSyncPhotoCastUi();
        const imgs = (typeof _dsmGetSlideshowPool === 'function') ? _dsmGetSlideshowPool() : [];
        if (!_dsmImgSlideshowRunning && imgs.length >= 2) {
          dsmToggleImageSlideshow(true, true);
        }
        showToast(`▶️ Auf ${dev.name} fortgesetzt`, 'info');
      } else if (st === 'STOPPED' && _dsmPhotoCast.tvSawPlaying) {
        // Auf Apple TV mit Menü/Zurück beendet -> App sauber trennen
        _dsmStopPhotoTvPoll();
        if (_dsmImgSlideshowRunning) dsmStopImageSlideshow(false);
        _dsmPhotoCast.dlnaDevice = null;
        _dsmPhotoCast.dlnaPath = '';
        _dsmPhotoCast.tvRemotePaused = false;
        _dsmSyncPhotoCastUi();
        showToast(`📺 Wiedergabe auf ${dev.name} beendet`, 'info');
        return;
      }
      _dsmPhotoCast.tvLastState = st;
    } catch (_) {}
  }, 1000);
}

async function _dsmPushPhotoToDlna(path, allowCloud = false, rot = 0, skipStop = true, crop = '') {
  if (!_dsmPhotoCast.dlnaDevice || !path) return false;
  // Latest-Wins-Coalescing: läuft bereits ein Zoom-/Bild-Transfer, nur den allerneuesten Ausschnitt merken
  // statt veraltete Zwischenstufen hintereinander aufzustauen!
  if (_dsmPhotoCast.dlnaBusy && skipStop) {
    _dsmPhotoCast.dlnaPending = { path, allowCloud: Boolean(allowCloud), rot: Number(rot || 0) % 360, skipStop: true, crop: crop || '' };
    return true;
  }
  _dsmPhotoCast.dlnaBusy = true;
  const dev = _dsmPhotoCast.dlnaDevice;
  _dsmPhotoCast.dlnaPath = path;
  _dsmPhotoCast.dlnaRot = Number(rot || 0) % 360;
  _dsmPhotoCast.tvRemotePaused = false;
  _dsmPhotoCast.tvGraceUntil = Date.now() + 2600;
  // Nächstes Bild für sofortiges RAM-Vorladen am PC ermitteln (Null-Ladekreis & Null-Schwarzbild auf Apple TV & QLED!)
  let nextPath = '';
  let nextAllowCloud = Boolean(allowCloud);
  if (!crop) {
    const imgs = (typeof _dsmGetSlideshowPool === 'function') ? _dsmGetSlideshowPool() : [];
    const idx = imgs.findIndex(f => f && f.path === path);
    if (idx >= 0 && imgs.length > 1) {
      const nxt = imgs[(idx + 1) % imgs.length];
      if (nxt && nxt.path && nxt.path !== path && (!nxt.is_cloud_placeholder || allowCloud)) {
        nextPath = nxt.path;
        nextAllowCloud = Boolean(allowCloud);
      }
    }
  }
  let okRes = false;
  try {
    const r = await fetch('/api/dlna/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id: dev.id,
        path,
        allow_cloud: Boolean(allowCloud),
        rotate_deg: _dsmPhotoCast.dlnaRot,
        crop: crop || '',
        skip_stop: Boolean(skipStop),
        next_path: nextPath,
        next_allow_cloud: nextAllowCloud,
        client_id: _DSM_CLIENT_ID,
        client_name: _dsmGetClientName(),
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && d && d.pairing_required) {
      _dsmStopPhotoTvPoll();
      _dsmPhotoCast.dlnaDevice = null;
      _dsmPhotoCast.dlnaPath = '';
      _dsmPhotoCast.dlnaPending = null;
      _dsmSyncPhotoCastUi();
      dsmOpenAtvPairModal(dev.id, dev.name, () => dsmStartPhotoOnDlna(dev.id, dev.name, false, dev.protocol || 'airplay'));
      return false;
    }
    if (!r.ok || !d.ok) {
      if (!skipStop) showToast('📺 Foto auf TV fehlgeschlagen: ' + (d.error || 'Unbekannter Fehler'), 'error');
      return false;
    }
    _dsmPhotoCast.tvLastState = 'PLAYING';
    _dsmPhotoCast.tvSawPlaying = true;
    _dsmSyncPhotoCastUi();
    okRes = true;
    return true;
  } catch (_) {
    if (!skipStop) showToast('📺 TV-Verbindungsfehler', 'error');
    return false;
  } finally {
    _dsmPhotoCast.dlnaBusy = false;
    const pend = _dsmPhotoCast.dlnaPending;
    _dsmPhotoCast.dlnaPending = null;
    if (pend && _dsmPhotoCast.dlnaDevice) {
      _dsmPushPhotoToDlna(pend.path, pend.allowCloud, pend.rot, pend.skipStop, pend.crop);
    }
  }
}

async function dsmStartPhotoOnDlna(deviceId, deviceName, needsPairing = false, protocol = 'dlna') {
  const m = document.getElementById('dsm-photo-tv-menu');
  if (m) m.remove();
  if (!_dsmPhotoCast.curPath) return;
  if (needsPairing) {
    dsmOpenAtvPairModal(deviceId, deviceName, () => dsmStartPhotoOnDlna(deviceId, deviceName, false, protocol));
    return;
  }
  // Falls AirPlay vorher aktiv war, sauber beenden
  if (_dsmPhotoCast.airplayActive) dsmStopPhotoAirplay(true);
  const im = document.getElementById('dsm-img-target');
  const rot = Number(im && im.dataset && im.dataset.rotation ? im.dataset.rotation : 0) % 360;
  _dsmPhotoCast.dlnaDevice = { id: deviceId, name: deviceName, protocol: protocol || 'dlna' };
  _dsmPhotoCast.tvLastState = '';
  _dsmPhotoCast.tvSawPlaying = false;
  _dsmPhotoCast.tvRemotePaused = false;
  showToast(`📺 Zeige Foto auf ${deviceName}…`, 'info');
  const ok = await _dsmPushPhotoToDlna(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, rot, false);
  if (ok) {
    _dsmStartPhotoTvPoll();
    showToast(`📺 Foto läuft live auf ${deviceName} (Blättern, Zoom & Ordnerwechsel bleiben verbunden)`, 'success');
  } else {
    _dsmStopPhotoTvPoll();
    _dsmPhotoCast.dlnaDevice = null;
    _dsmPhotoCast.dlnaPath = '';
    _dsmSyncPhotoCastUi();
  }
}

function _dsmLoadSingleAirplayPhoto(path, allowCloud = false, rot = 0, openPickerNow = false, crop = '') {
  const el = _dsmPhotoAirplayEl();
  if (!el || !path) return;
  // Gezoomte Detail-Ausschnitte immer als schnellen 3s-Clip encodieren (~0,4s!) — wird am TV direkt eingefroren
  const durSec = crop ? 3 : _dsmActiveAirplayDurSec();
  const url = _dsmAirplayPhotoUrl(path, allowCloud, rot, durSec, crop);
  const baseTitle = (String(path).split(/[\\/]/).pop() || 'Foto').replace(/\.[^.]+$/, '');
  const photoTitle = crop ? `${baseTitle} (Zoom)` : baseTitle;
  const folderName = _dsmDirOf({ path }).split('\\').filter(Boolean).pop() || '';
  const thumbUrl = '/api/preview?path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');
  _dsmSetMediaPageTitle(photoTitle, folderName, thumbUrl);
  _dsmPhotoCast.airplayActive = true;
  _dsmPhotoCast.airplayMode = 'single';
  _dsmPhotoCast.airplayPath = path;
  _dsmPhotoCast.airplayRot = Number(rot || 0) % 360;
  _dsmPhotoCast.airplayDur = durSec;
  _dsmPhotoCast.airplayCrop = crop || '';
  _dsmPhotoCast.airplayUrl = url;
  _dsmPhotoCast.reloadingUntil = Date.now() + 4500;
  _dsmPhotoCast.userPaused = false;
  // Im Diashow-Betrieb loop=false, damit `ended` exakt am Ende des 3/5/10/15s-Balkens weiterschaltet!
  // Im Standbild-/Pause-/Zoom-Modus friert `timeupdate` das Bild nach dem Rendern am TV ein (kein AirPlay-Abbruch!).
  el.loop = false;
  el.muted = false;
  el.src = url;
  el.load();
  el.play().catch(() => {});
  _dsmSyncPhotoCastUi();
  if (!crop) _dsmPrewarmNextAirplayPhoto(path, allowCloud);
  if (openPickerNow && typeof el.webkitShowPlaybackTargetPicker === 'function') {
    try { el.webkitShowPlaybackTargetPicker(); } catch (_) {}
  }
}

function dsmPhotoOpenAirplayPicker() {
  const el = _dsmPhotoAirplayEl();
  if (!el) return;
  if (typeof el.webkitShowPlaybackTargetPicker === 'function') {
    try {
      el.play().catch(() => {});
      el.webkitShowPlaybackTargetPicker();
    } catch (_) {
      showToast('AirPlay konnte nicht geöffnet werden – bitte über das iOS-Kontrollzentrum wählen.', 'info');
    }
  } else {
    showToast('AirPlay-Auswahl ist nur in Apple Safari (iPhone, iPad, Mac) verfügbar.', 'info');
  }
}

async function dsmStartPhotoAirplay(mode = 'single') {
  const m = document.getElementById('dsm-photo-tv-menu');
  if (m) m.remove();
  if (!_dsmPhotoCast.curPath) return;

  if (window.location.protocol === 'https:' && isRemoteClient()) {
    const httpHost = window.location.hostname || 'PC-IP';
    showToast(`Hinweis: Apple TV akzeptiert lokale AirPlay-Streams nur über HTTP (http://${httpHost}:5005) — für HTTPS bitte DLNA-TV wählen.`, 'info');
  }

  // Falls DLNA aktiv war, erst trennen
  if (_dsmPhotoCast.dlnaDevice) await dsmStopPhotoDlna(true);

  if (mode === 'single') {
    const im = document.getElementById('dsm-img-target');
    const rot = Number(im && im.dataset && im.dataset.rotation ? im.dataset.rotation : 0) % 360;
    _dsmLoadSingleAirplayPhoto(_dsmPhotoCast.curPath, _dsmPhotoCast.curAllowCloud, rot, true);
    return;
  }

  // Ordner-Diashow als flüssigen Full-HD AirPlay-Stream bauen
  let pool = (typeof _dsmGetSlideshowPool === 'function') ? _dsmGetSlideshowPool() : [];
  if (pool.length < 2 && Array.isArray(state.currentFiles)) {
    pool = state.currentFiles.filter(f => typeof _dsmIsImageFile === 'function' && _dsmIsImageFile(f));
  }
  if (pool.length < 2) {
    showToast('Für eine AirPlay-Diashow werden mindestens 2 Bilder im Ordner benötigt.', 'info');
    return;
  }
  const curIdx = Math.max(0, pool.findIndex(f => f.path === _dsmPhotoCast.curPath));
  const ordered = [...pool.slice(curIdx), ...pool.slice(0, curIdx)].slice(0, 60).map(f => f.path);
  const secPerPhoto = Math.max(2, Math.min(30, Math.round((_dsmImgSlideshowIntervalMs || 5000) / 1000)));
  showToast(`🎞️ Bereite AirPlay-Diashow vor (${ordered.length} Bilder · ${secPerPhoto}s)…`, 'info');
  try {
    const r = await fetch('/api/airplay-slideshow-build', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paths: ordered,
        sec_per_photo: secPerPhoto,
        allow_cloud: Boolean(_dsmPhotoCast.curAllowCloud || _dsmSlideshowAllowCloud),
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok || !d.stream_url) {
      showToast('AirPlay-Diashow fehlgeschlagen: ' + (d.error || 'Unbekannter Fehler'), 'error');
      return;
    }
    const el = _dsmPhotoAirplayEl();
    if (!el) return;
    _dsmPhotoCast.airplayActive = true;
    _dsmPhotoCast.airplayMode = 'slideshow';
    _dsmPhotoCast.airplayCount = d.count || ordered.length;
    _dsmPhotoCast.airplayUrl = d.stream_url;
    const ssFolder = _dsmDirOf({ path: ordered[0] }).split('\\').filter(Boolean).pop() || 'Diashow';
    _dsmSetMediaPageTitle(ssFolder, `${_dsmPhotoCast.airplayCount} Bilder`, '');
    el.loop = true;
    el.muted = false;
    el.src = d.stream_url;
    el.load();
    el.play().catch(() => {});
    _dsmSyncPhotoCastUi();
    showToast(`📺 AirPlay-Diashow bereit (${_dsmPhotoCast.airplayCount} Bilder) — Ziel auswählen!`, 'success');
    if (typeof el.webkitShowPlaybackTargetPicker === 'function') {
      try { el.webkitShowPlaybackTargetPicker(); } catch (_) {}
    }
  } catch (_) {
    showToast('AirPlay-Diashow konnte nicht erstellt werden.', 'error');
  }
}

function dsmStopPhotoAirplay(silent = false) {
  clearTimeout(_dsmPhotoCast.disconnectTimer);
  _dsmPhotoCast.disconnectTimer = 0;
  clearTimeout(_dsmPhotoCast.zoomSyncTimer);
  _dsmPhotoCast.zoomSyncTimer = 0;
  const el = document.getElementById('dsm-photo-airplay-video');
  if (el) {
    try { el.pause(); el.removeAttribute('src'); el.load(); } catch (_) {}
  }
  _dsmPhotoCast.airplayActive = false;
  _dsmPhotoCast.wasWireless = false;
  _dsmPhotoCast.userPaused = false;
  _dsmPhotoCast.reloadingUntil = 0;
  _dsmPhotoCast.airplayPath = '';
  _dsmPhotoCast.airplayCrop = '';
  _dsmPhotoCast.lastSentCrop = '';
  _dsmPhotoCast.airplayUrl = '';
  _dsmPhotoCast.airplayCount = 0;
  _dsmSyncPhotoCastUi();
  if (!silent) showToast('Foto-AirPlay beendet', 'info');
}

async function dsmStopPhotoDlna(silent = false) {
  _dsmStopPhotoTvPoll();
  const dev = _dsmPhotoCast.dlnaDevice;
  _dsmPhotoCast.dlnaDevice = null;
  _dsmPhotoCast.dlnaPath = '';
  _dsmPhotoCast.dlnaPending = null;
  _dsmPhotoCast.tvLastState = '';
  _dsmPhotoCast.tvSawPlaying = false;
  _dsmPhotoCast.tvRemotePaused = false;
  _dsmSyncPhotoCastUi();
  if (dev) {
    try {
      await fetch('/api/dlna/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: dev.id, action: 'stop', client_id: _DSM_CLIENT_ID }),
      });
    } catch (_) {}
  }
  if (!silent) showToast('TV-Übertragung beendet', 'info');
}

async function dsmStopPhotoCast(silent = false) {
  const m = document.getElementById('dsm-photo-tv-menu');
  if (m) m.remove();
  const hadAny = Boolean(_dsmPhotoCast.dlnaDevice || _dsmPhotoCast.airplayActive);
  if (_dsmPhotoCast.airplayActive) dsmStopPhotoAirplay(true);
  if (_dsmPhotoCast.dlnaDevice) await dsmStopPhotoDlna(true);
  if (!silent && hadAny) showToast('TV- / AirPlay-Übertragung beendet', 'info');
}

function dsmOpenHttpForPhotoAirplay() {
  const host = window.location.hostname || 'localhost';
  window.location.href = `http://${host}:5005/`;
}

// ============================================================================
// V2.0.12: EINMALIGE 4-STELLIGE APPLE-TV-KOPPLUNG (FÜR BILDER, VIDEOS & MUSIK)
// ============================================================================
const _dsmAtvPair = { deviceId: '', deviceName: '', onSuccess: null, busy: false };

async function dsmOpenAtvPairModal(deviceId, deviceName, onSuccess = null) {
  const modal = document.getElementById('modal-atv-pair');
  if (!modal) return;
  _dsmAtvPair.deviceId = deviceId;
  _dsmAtvPair.deviceName = deviceName || 'Apple TV';
  _dsmAtvPair.onSuccess = typeof onSuccess === 'function' ? onSuccess : null;
  _dsmAtvPair.busy = false;

  const titleEl = document.getElementById('atv-pair-title');
  const statusEl = document.getElementById('atv-pair-status');
  const errEl = document.getElementById('atv-pair-error');
  const inp = document.getElementById('atv-pair-pin-input');
  const subBtn = document.getElementById('btn-atv-pair-submit');
  if (titleEl) titleEl.textContent = `${_dsmAtvPair.deviceName} koppeln`;
  if (statusEl) statusEl.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1 text-blue-400"></i>Starte Kopplung mit <strong>${escapeHtml(_dsmAtvPair.deviceName)}</strong>…`;
  if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
  if (inp) { inp.value = ''; inp.disabled = true; }
  if (subBtn) { subBtn.disabled = true; subBtn.textContent = 'Verbinden'; }
  modal.classList.remove('hidden');

  try {
    const r = await fetch('/api/airplay/pair/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: deviceId }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      if (statusEl) statusEl.textContent = 'Kopplung konnte nicht gestartet werden.';
      if (errEl) { errEl.textContent = d.error || 'Apple TV nicht erreichbar (eingeschaltet & im selben WLAN?)'; errEl.classList.remove('hidden'); }
      return;
    }
    if (statusEl) {
      statusEl.innerHTML = `Auf <strong>${escapeHtml(_dsmAtvPair.deviceName)}</strong> erscheint jetzt ein <strong>4-stelliger Code</strong>. Einmalig hier eingeben:`;
    }
    if (inp) { inp.disabled = false; inp.focus(); }
    if (subBtn) subBtn.disabled = false;
  } catch (_) {
    if (errEl) { errEl.textContent = 'Verbindungsfehler zum PC.'; errEl.classList.remove('hidden'); }
  }
}

function dsmCloseAtvPairModal(cancelRemote = true) {
  const modal = document.getElementById('modal-atv-pair');
  if (modal) modal.classList.add('hidden');
  const devId = _dsmAtvPair.deviceId;
  _dsmAtvPair.deviceId = '';
  _dsmAtvPair.onSuccess = null;
  _dsmAtvPair.busy = false;
  if (cancelRemote && devId) {
    fetch('/api/airplay/pair/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: devId }),
    }).catch(() => {});
  }
}

async function dsmSubmitAtvPairPin() {
  if (_dsmAtvPair.busy || !_dsmAtvPair.deviceId) return;
  const inp = document.getElementById('atv-pair-pin-input');
  const errEl = document.getElementById('atv-pair-error');
  const subBtn = document.getElementById('btn-atv-pair-submit');
  const pin = ((inp && inp.value) || '').replace(/\D+/g, '');
  if (pin.length < 4) {
    if (errEl) { errEl.textContent = 'Bitte den 4-stelligen Code vom Fernseher eingeben.'; errEl.classList.remove('hidden'); }
    if (inp) inp.focus();
    return;
  }
  _dsmAtvPair.busy = true;
  if (errEl) errEl.classList.add('hidden');
  if (subBtn) { subBtn.disabled = true; subBtn.textContent = 'Prüfe…'; }
  try {
    const r = await fetch('/api/airplay/pair/finish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: _dsmAtvPair.deviceId, pin }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      _dsmAtvPair.busy = false;
      if (subBtn) { subBtn.disabled = false; subBtn.textContent = 'Verbinden'; }
      if (errEl) { errEl.textContent = d.error || 'Code nicht akzeptiert – bitte erneut auf Apple TV tippen.'; errEl.classList.remove('hidden'); }
      return;
    }
    const cb = _dsmAtvPair.onSuccess;
    const name = _dsmAtvPair.deviceName;
    dsmCloseAtvPairModal(false);
    showToast(`✅ ${name} dauerhaft gekoppelt!`, 'success');
    if (typeof cb === 'function') cb();
  } catch (_) {
    _dsmAtvPair.busy = false;
    if (subBtn) { subBtn.disabled = false; subBtn.textContent = 'Verbinden'; }
    if (errEl) { errEl.textContent = 'Verbindungsfehler zum PC.'; errEl.classList.remove('hidden'); }
  }
}

function dsmRetryAtvPair() {
  if (!_dsmAtvPair.deviceId) return;
  dsmOpenAtvPairModal(_dsmAtvPair.deviceId, _dsmAtvPair.deviceName, _dsmAtvPair.onSuccess);
}

async function dsmOpenPhotoTvMenu(ev) {
  if (ev) ev.stopPropagation();
  const existing = document.getElementById('dsm-photo-tv-menu');
  if (existing) { existing.remove(); return; }
  const btn = (ev && ev.currentTarget) || document.getElementById('dsm-img-dlna-btn') || document.getElementById('dsm-ss-tv-btn');
  if (!btn) return;

  const menu = document.createElement('div');
  menu.id = 'dsm-photo-tv-menu';
  menu.className = 'dsm-dlna-popover';
  menu.onclick = (e) => e.stopPropagation();
  menu.innerHTML = `
    <div class="dsm-dlna-hdr">
      <span aria-hidden="true"></span>
      <span class="dsm-dlna-hdr-title">📺 Foto auf TV anzeigen</span>
      <button type="button" onclick="dsmRefreshPhotoTvList(true)" title="TVs &amp; Apple TV neu suchen"><i class="fa-solid fa-arrows-rotate"></i></button>
    </div>
    <div class="dsm-dlna-list">
      <div id="dsm-photo-dlna-list"><div class="dsm-dlna-empty"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Suche TVs &amp; Apple TV…</div></div>
      ${(_dsmPhotoCast.dlnaDevice || _dsmPhotoCast.airplayActive)
        ? `<button type="button" class="dsm-dlna-item is-stop" onclick="dsmStopPhotoCast(false)"><i class="fa-solid fa-plug-circle-xmark"></i><span>TV-Übertragung beenden</span></button>`
        : ''}
    </div>`;
  document.body.appendChild(menu);

  const rect = btn.getBoundingClientRect();
  const popW = Math.min(312, window.innerWidth - 20);
  menu.style.position = 'fixed';
  menu.style.zIndex = '9995';
  menu.style.width = popW + 'px';
  menu.style.left = (window.innerWidth <= 640
    ? Math.round((window.innerWidth - popW) / 2)
    : Math.max(10, Math.min(window.innerWidth - popW - 10, rect.left + rect.width / 2 - popW / 2))) + 'px';
  if (rect.top > 260) {
    menu.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
  } else {
    menu.style.top = (rect.bottom + 8) + 'px';
  }

  const closeMenu = () => {
    const m = document.getElementById('dsm-photo-tv-menu');
    if (m) m.remove();
    document.removeEventListener('click', closeMenu);
  };
  setTimeout(() => document.addEventListener('click', closeMenu), 20);

  await dsmRefreshPhotoTvList(false);
}

async function dsmRefreshPhotoTvList(force = true) {
  const listEl = document.getElementById('dsm-photo-dlna-list');
  if (listEl && force) {
    listEl.innerHTML = '<div class="dsm-dlna-empty"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Suche TVs &amp; Apple TV…</div>';
  }
  let tvs = [];
  try {
    let r = await fetch('/api/dlna/devices' + (force ? '?refresh=1' : ''));
    let d = await r.json();
    tvs = ((d && d.devices) || []).filter(dev => dev.protocol !== 'cast' && dev.kind !== 'speaker');
    if (!tvs.length && !force) {
      r = await fetch('/api/dlna/devices?refresh=1');
      d = await r.json();
      tvs = ((d && d.devices) || []).filter(dev => dev.protocol !== 'cast' && dev.kind !== 'speaker');
    }
  } catch (_) {
    tvs = [];
  }
  if (!listEl) return;
  if (!tvs.length) {
    listEl.innerHTML = '<div class="dsm-dlna-empty">Kein TV / Apple TV gefunden.<br>Gerät eingeschaltet &amp; im selben WLAN?</div>';
    return;
  }
  listEl.innerHTML = tvs.map(dev => {
    const isCur = Boolean(_dsmPhotoCast.dlnaDevice && _dsmPhotoCast.dlnaDevice.id === dev.id);
    const isAtv = dev.protocol === 'airplay';
    const iconHtml = isAtv ? '<i class="fa-brands fa-apple"></i>' : '<i class="fa-solid fa-tv"></i>';
    const subTag = isAtv ? 'Apple TV' : 'TV Direkt';
    const rightBadge = isCur
      ? '<i class="fa-solid fa-check text-blue-500"></i>'
      : (dev.needs_pairing ? '<span class="dsm-dlna-pin-badge">PIN koppeln</span>' : '');
    return `<button type="button" class="dsm-dlna-item ${isCur ? 'is-active' : ''}" onclick="dsmStartPhotoOnDlna('${escapeJs(dev.id)}', '${escapeJs(dev.name)}', ${dev.needs_pairing ? 'true' : 'false'}, '${escapeJs(dev.protocol || 'dlna')}')">
      ${iconHtml}
      <div class="dsm-dlna-item-txt">
        <div class="dsm-dlna-item-name">${escapeHtml(dev.name)}</div>
        <div class="dsm-dlna-item-sub">${escapeHtml(dev.ip || '')}${dev.model ? ' · ' + escapeHtml(dev.model) : ''} · ${subTag}</div>
      </div>
      ${rightBadge}
    </button>`;
  }).join('');
}

function _dsmBindImageZoom(stage, img, pctEl, pillEl) {
  let scale = 1, posX = 0, posY = 0, rotation = 0, dragging = false, sx = 0, sy = 0, pillTimer = 0;
  const showPill = () => {
    if (!pillEl) return;
    pillEl.classList.remove('pill-hidden');
    clearTimeout(pillTimer);
    pillTimer = setTimeout(() => pillEl.classList.add('pill-hidden'), 2000);
  };
  const _effDims = () => {
    const iw = img.naturalWidth || 800, ih = img.naturalHeight || 600;
    const swapped = (rotation % 180) !== 0;
    return { iw, ih, effW: swapped ? ih : iw, effH: swapped ? iw : ih };
  };
  const apply = (smooth) => {
    const sw = Math.max(80, stage.clientWidth), sh = Math.max(80, stage.clientHeight);
    const { iw, ih, effW, effH } = _effDims();
    if (effW * scale <= sw) posX = (sw - effW * scale) / 2;
    if (effH * scale <= sh) posY = (sh - effH * scale) / 2;
    img.style.transition = smooth ? 'transform 0.16s ease-out' : 'none';
    if (rotation === 0) {
      img.style.transform = `translate3d(${posX}px, ${posY}px, 0) scale(${scale})`;
    } else {
      const cx = posX + (effW * scale) / 2;
      const cy = posY + (effH * scale) / 2;
      img.style.transform = `translate3d(${cx}px, ${cy}px, 0) rotate(${rotation}deg) scale(${scale}) translate3d(${-iw / 2}px, ${-ih / 2}px, 0)`;
    }
    img.dataset.rotation = String(rotation);
    img.style.opacity = '1';
    if (pctEl) pctEl.textContent = `${Math.round(scale * 100)}%`;
    showPill();
  };
  const getCropSpec = () => {
    const sw = Math.max(80, stage.clientWidth), sh = Math.max(80, stage.clientHeight);
    const { effW, effH } = _effDims();
    const imgW = Math.max(1, effW * scale);
    const imgH = Math.max(1, effH * scale);
    const x0 = Math.max(0, Math.min(1, (0 - posX) / imgW));
    const y0 = Math.max(0, Math.min(1, (0 - posY) / imgH));
    const x1 = Math.max(0, Math.min(1, (sw - posX) / imgW));
    const y1 = Math.max(0, Math.min(1, (sh - posY) / imgH));
    const cw = x1 - x0;
    const ch = y1 - y0;
    const zoomed = (cw < 0.985 || ch < 0.985) && cw >= 0.04 && ch >= 0.04;
    return {
      zoomed,
      crop: zoomed ? `${x0.toFixed(3)},${y0.toFixed(3)},${x1.toFixed(3)},${y1.toFixed(3)}` : ''
    };
  };
  const notifyTvZoom = (immediate = false) => {
    if (typeof _dsmSchedulePhotoCastZoomSync === 'function') {
      _dsmSchedulePhotoCastZoomSync(getCropSpec(), immediate);
    }
  };
  const fit = (silentTv = false) => {
    const pane = document.getElementById('preview-pane');
    const isFs = !!(pane && pane.classList.contains('dsm-fullscreen'));
    const pad = isFs ? 4 : 20;
    const sw = Math.max(80, stage.clientWidth - pad), sh = Math.max(80, stage.clientHeight - pad);
    const { effW, effH } = _effDims();
    scale = Math.min(sw / effW, sh / effH, isFs ? 4.0 : 1.5);
    posX = (stage.clientWidth - effW * scale) / 2;
    posY = (stage.clientHeight - effH * scale) / 2;
    apply(false);
    if (!silentTv) notifyTvZoom(true);
  };
  const rotateBy = (delta = 90) => {
    rotation = (rotation + delta + 360) % 360;
    fit(true);
  };
  const zoomBy = (delta) => {
    const sw = stage.clientWidth, sh = stage.clientHeight;
    const next = Math.max(0.1, Math.min(8, scale * (1 + delta)));
    const cx = sw / 2, cy = sh / 2;
    posX = cx - ((cx - posX) / scale) * next;
    posY = cy - ((cy - posY) / scale) * next;
    scale = next;
    apply(true);
    notifyTvZoom(false);
  };
  const oneToOne = () => {
    const { effW, effH } = _effDims();
    scale = 1;
    posX = (stage.clientWidth - effW) / 2;
    posY = (stage.clientHeight - effH) / 2;
    apply(true);
    notifyTvZoom(true);
  };
  const onWheel = (e) => {
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.15 : 0.87;
    const next = Math.max(0.1, Math.min(8, scale * factor));
    posX = mx - ((mx - posX) / scale) * next;
    posY = my - ((my - posY) / scale) * next;
    scale = next;
    apply(false);
    notifyTvZoom(false);
  };
  const onDown = (e) => {
    if (e.button !== 0) return;
    dragging = true;
    sx = e.clientX - posX;
    sy = e.clientY - posY;
    stage.style.cursor = 'grabbing';
  };
  const onMove = (e) => {
    if (!dragging) return;
    posX = e.clientX - sx;
    posY = e.clientY - sy;
    apply(false);
  };
  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    stage.style.cursor = 'grab';
    notifyTvZoom(true);
  };
  // 2-Finger-Pinch-Zoom + 1-Finger-Verschieben für Bilder auf iPhone / iPad!
  stage.style.touchAction = 'none';
  let tMode = '', tWasPinch = false, tStartDist = 1, tStartScale = 1, tMidX = 0, tMidY = 0, tBaseX = 0, tBaseY = 0, tLastTap = 0, tMoved = 0;
  const _tDist = (a, b) => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
  const onTouchStart = (e) => {
    if (e.target && e.target.closest && e.target.closest('button, .dsm-float-btns, .dsm-zoom-pill, .dsm-ss-bar, .dsm-side-arrow')) return;
    tMoved = 0;
    if (e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      tMode = 'pinch';
      tWasPinch = true;
      tStartDist = Math.max(10, _tDist(e.touches[0], e.touches[1]));
      tStartScale = scale;
      const rect = stage.getBoundingClientRect();
      tMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      tMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      tBaseX = posX;
      tBaseY = posY;
    } else if (e.touches.length === 1) {
      if (e.cancelable) e.preventDefault();
      tMode = 'pan';
      tWasPinch = false;
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      tBaseX = posX;
      tBaseY = posY;
    }
  };
  const onTouchMove = (e) => {
    if (tMode === 'pinch' && e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      const dist = _tDist(e.touches[0], e.touches[1]);
      const rect = stage.getBoundingClientRect();
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      const next = Math.max(0.15, Math.min(8, tStartScale * (dist / tStartDist)));
      const ratio = next / tStartScale;
      posX = midX - (tMidX - tBaseX) * ratio;
      posY = midY - (tMidY - tBaseY) * ratio;
      scale = next;
      tMoved = 99;
      apply(false);
    } else if (tMode === 'pan' && e.touches.length === 1) {
      if (e.cancelable) e.preventDefault();
      const dx = e.touches[0].clientX - sx;
      const dy = e.touches[0].clientY - sy;
      tMoved = Math.max(tMoved, Math.hypot(dx, dy));
      posX = tBaseX + dx;
      posY = tBaseY + dy;
      apply(false);
    }
  };
  const onTouchEnd = (e) => {
    if (e.touches.length === 1 && tMode === 'pinch') {
      tMode = 'pan';
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      tBaseX = posX;
      tBaseY = posY;
      return;
    }
    if (e.touches.length === 0) {
      if (tWasPinch) {
        notifyTvZoom(true);
      } else if (tMode === 'pan' && tMoved < 10) {
        const now = Date.now();
        if (now - tLastTap < 290) {
          tLastTap = 0;
          fit();
        } else {
          tLastTap = now;
          if (typeof _dsmToggleSlideshowHudOnTap === 'function') _dsmToggleSlideshowHudOnTap();
        }
      } else if (tMode === 'pan' && e.changedTouches && e.changedTouches[0]) {
        const dx = e.changedTouches[0].clientX - sx;
        const dy = e.changedTouches[0].clientY - sy;
        const sw = Math.max(80, stage.clientWidth);
        const { effW } = _effDims();
        if (effW * scale <= sw + 8 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (typeof dsmStepPreview === 'function') dsmStepPreview(dx < 0 ? 1 : -1);
          if (typeof _dsmPokeSlideshowHud === 'function') _dsmPokeSlideshowHud(false);
        } else {
          notifyTvZoom(true);
        }
      }
      tMode = '';
      tWasPinch = false;
    }
  };

  const onDbl = () => fit();
  stage.addEventListener('touchstart', onTouchStart, { passive: false });
  stage.addEventListener('touchmove', onTouchMove, { passive: false });
  stage.addEventListener('touchend', onTouchEnd, { passive: true });
  stage.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  stage.addEventListener('dblclick', onDbl);
  const ro = new ResizeObserver(() => fit(true));
  ro.observe(stage);
  if (img.complete && img.naturalWidth > 0) fit(true);
  else img.onload = () => fit(true);
  return {
    fit, zoomBy, oneToOne, rotateBy, getCropSpec,
    destroy: () => {
      clearTimeout(pillTimer);
      ro.disconnect();
      stage.removeEventListener('touchstart', onTouchStart);
      stage.removeEventListener('touchmove', onTouchMove);
      stage.removeEventListener('touchend', onTouchEnd);
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      stage.removeEventListener('dblclick', onDbl);
    }
  };
}

// ============================================================================
// VIDEO-PLAYER (STREAMING + LIVE-TRANSCODING FÜR AVI/WMV/FLV/MPG + VOLLBILD)
// ============================================================================
function dsmStopVideoPreview() {
  const vid = document.getElementById('dsm-preview-video');
  if (vid) {
    try {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
    } catch (_) {}
  }
  if (_dsmLiveVideoState && (_dsmLiveVideoState.hlsActive || _dsmLiveVideoState.streamActive)) {
    _dsmLiveVideoState.hlsActive = false;
    _dsmLiveVideoState.streamActive = false;
    fetch('/api/video-stop', { method: 'POST' }).catch(() => {});
  }
}

let _dsmLiveVideoState = { path: '', allowCloud: false, duration: 0, startOffset: 0, useHls: false, hlsActive: false, streamActive: false };
const _dsmVidTv = {
  playlist: [],
  device: null,
  path: '',
  state: 'STOPPED',
  sawPlaying: false,
  autoNext: true,
  autoPlayLocal: false,
  pos: 0,
  dur: 0,
  vol: 25,
  pollTimer: null,
};

function _dsmGetActiveVideoPlaylist(currentPath = '') {
  if (_dsmVidTv && Array.isArray(_dsmVidTv.playlist) && _dsmVidTv.playlist.length > 0) {
    if (!currentPath || _dsmVidTv.playlist.some(f => f.path === currentPath)) {
      return _dsmVidTv.playlist;
    }
  }
  const allVids = (typeof _dsmGetScopeVideoFiles === 'function' ? _dsmGetScopeVideoFiles(_dsmNav.curDir) : [])
    .filter(f => f && !f.is_cloud_placeholder);
  if (!allVids.length) return [];
  const ticked = allVids.filter(f => state.selectedFilePaths && state.selectedFilePaths.has(f.path));
  if (ticked.length > 0 && (!currentPath || ticked.some(f => f.path === currentPath))) {
    return ticked;
  }
  return allVids;
}

function dsmStartVideoPlaylistPlayback(folderPath = '') {
  let list = [];
  if (folderPath) {
    list = _dsmGetScopeVideoFiles(folderPath).filter(f => f && !f.is_cloud_placeholder);
  } else {
    _dsmVidTv.playlist = [];
    list = _dsmGetActiveVideoPlaylist('');
  }
  if (!list.length) {
    showToast('Keine lokal abspielbaren Videos in diesem Ordner gefunden.', 'info');
    return false;
  }
  _dsmVidTv.playlist = list;
  const first = list[0];
  _dsmVidTv.autoNext = true;
  if (_dsmVidTv.device) {
    // TV ist bereits verbunden -> direkt nächste Playlist-Folge auf TV starten!
    if (!state.previewVisible) togglePreviewPane(true, true);
    selectPreviewRow(first);
    setTimeout(() => {
      if (_dsmVidTv.device) dsmStartVideoOnTv(_dsmVidTv.device.id, _dsmVidTv.device.name, first.path);
    }, 250);
  } else {
    _dsmVidTv.autoPlayLocal = true;
    if (!state.previewVisible) togglePreviewPane(true, true);
    selectPreviewRow(first);
  }
  return true;
}

function dsmToggleVideoAutoNext() {
  _dsmVidTv.autoNext = !_dsmVidTv.autoNext;
  _dsmVidTvSyncUi();
}

function dsmVidStep(delta, onTv = false) {
  const curPath = (onTv ? _dsmVidTv.path : '') || _dsmLiveVideoState.path || state.activePreviewPath || '';
  const list = _dsmGetActiveVideoPlaylist(curPath);
  if (!list.length) return false;
  const idx = list.findIndex(f => f.path === curPath);
  const nextIdx = (idx >= 0 ? idx : 0) + delta;
  if (nextIdx < 0 || nextIdx >= list.length) {
    if (onTv && delta > 0) {
      showToast('✅ Alle Videos im Ordner wurden auf dem TV abgespielt!', 'success');
      _dsmVidTvStopPoll();
      _dsmVidTv.state = 'STOPPED';
      _dsmVidTvSyncUi();
    }
    return false;
  }
  const nextFile = list[nextIdx];
  if (onTv && _dsmVidTv.device) {
    const devId = _dsmVidTv.device.id;
    const devName = _dsmVidTv.device.name;
    _dsmVidTv.path = nextFile.path;
    selectPreviewRow(nextFile);
    dsmStartVideoOnTv(devId, devName, nextFile.path);
  } else {
    _dsmVidTv.autoPlayLocal = true;
    selectPreviewRow(nextFile);
  }
  return true;
}

function _dsmVidTvStopPoll() {
  if (_dsmVidTv.pollTimer) {
    clearInterval(_dsmVidTv.pollTimer);
    _dsmVidTv.pollTimer = null;
  }
}

function _dsmVidTvSyncUi() {
  const activeHere = Boolean(_dsmVidTv.device && _dsmVidTv.path && _dsmVidTv.path === _dsmLiveVideoState.path);
  const btn = document.getElementById('dsm-vid-tv-btn');
  const overlay = document.getElementById('dsm-vid-tv-overlay');
  const playOverlay = document.getElementById('dsm-video-play-overlay');
  const list = _dsmGetActiveVideoPlaylist(_dsmLiveVideoState.path);
  const curIdx = list.findIndex(f => f.path === _dsmLiveVideoState.path);

  const barAutoBtn = document.getElementById('dsm-vid-bar-autonext');
  if (barAutoBtn) {
    barAutoBtn.classList.toggle('is-auto-on', Boolean(_dsmVidTv.autoNext));
    barAutoBtn.textContent = '⏭ Auto-Weiter';
  }
  const tvAutoBtn = document.getElementById('dsm-vid-tv-autonext');
  if (tvAutoBtn) {
    tvAutoBtn.classList.toggle('is-auto-on', Boolean(_dsmVidTv.autoNext));
    tvAutoBtn.textContent = '⏭ Auto-Weiter';
  }

  if (btn) {
    btn.classList.toggle('is-connected', activeHere);
    btn.innerHTML = activeHere
      ? `<i class="fa-solid fa-tv"></i><span class="truncate max-w-[120px]">${escapeHtml(_dsmVidTv.device.name)}</span>`
      : `<i class="fa-solid fa-tv"></i><span>TV</span>`;
  }
  if (overlay) {
    overlay.classList.toggle('hidden', !activeHere);
    if (activeHere) {
      if (playOverlay) playOverlay.classList.add('hidden');
      const devLbl = document.getElementById('dsm-vid-tv-dev-name');
      const idxLbl = document.getElementById('dsm-vid-tv-idx-lbl');
      const playIco = document.getElementById('dsm-vid-tv-play-icon');
      const tCur = document.getElementById('dsm-vid-tv-cur');
      const tDur = document.getElementById('dsm-vid-tv-dur');
      const rng = document.getElementById('dsm-vid-tv-seek');
      if (devLbl) devLbl.textContent = _dsmVidTv.device.name;
      if (idxLbl) {
        idxLbl.textContent = (list.length > 1 && curIdx >= 0) ? `Folge ${curIdx + 1} / ${list.length}` : '';
        idxLbl.classList.toggle('hidden', !(list.length > 1 && curIdx >= 0));
      }
      const isPaused = _dsmVidTv.state === 'PAUSED_PLAYBACK' || _dsmVidTv.state === 'STOPPED';
      if (playIco) playIco.className = isPaused ? 'fa-solid fa-play pl-0.5' : 'fa-solid fa-pause';
      const dur = _dsmVidTv.dur || _dsmLiveVideoState.duration || 0;
      if (tCur) tCur.textContent = _dsmFmtSec(_dsmVidTv.pos);
      if (tDur) tDur.textContent = dur > 0 ? _dsmFmtSec(dur) : '--:--';
      if (rng && dur > 0 && document.activeElement !== rng) {
        rng.max = Math.floor(dur);
        rng.value = Math.min(Math.floor(dur), Math.floor(_dsmVidTv.pos));
      }
    }
  }
}

function _dsmVidTvStartPoll() {
  _dsmVidTvStopPoll();
  if (!_dsmVidTv.device) return;
  _dsmVidTv.pollTimer = setInterval(async () => {
    if (!_dsmVidTv.device) { _dsmVidTvStopPoll(); return; }
    try {
      const r = await fetch('/api/dlna/status?device_id=' + encodeURIComponent(_dsmVidTv.device.id) + '&client_id=' + encodeURIComponent(_DSM_CLIENT_ID));
      const d = await r.json();
      if (!d || !d.ok) return;
      if (d.takeover) {
        _dsmVidTvStopPoll();
        _dsmVidTv.device = null;
        _dsmVidTv.state = 'STOPPED';
        _dsmVidTv.sawPlaying = false;
        _dsmVidTvSyncUi();
        showToast(`📺 TV-Wiedergabe wurde von ${d.master_client_name || 'einem anderen Gerät'} übernommen`, 'info');
        return;
      }
      const st = d.state || 'PLAYING';
      _dsmVidTv.state = st;
      if (st === 'PLAYING') _dsmVidTv.sawPlaying = true;
      if (Number.isFinite(d.position)) _dsmVidTv.pos = d.position;
      if (Number.isFinite(d.duration) && d.duration > 0) _dsmVidTv.dur = d.duration;
      _dsmVidTvSyncUi();

      // Folge auf TV beendet -> automatisch nächste Folge im Ordner (oder Auswahl) starten!
      const nearEnd = (_dsmVidTv.dur > 10 && _dsmVidTv.pos >= _dsmVidTv.dur - 5);
      if (st === 'STOPPED' && (_dsmVidTv.sawPlaying || nearEnd)) {
        _dsmVidTv.sawPlaying = false;
        if (_dsmVidTv.autoNext) {
          dsmVidStep(1, true);
        }
      }
    } catch (_) {}
  }, 1500);
}

async function dsmToggleVideoTvMenu(ev) {
  if (ev) ev.stopPropagation();
  const existing = document.getElementById('dsm-vid-tv-menu');
  if (existing) { existing.remove(); return; }

  const btn = document.getElementById('dsm-vid-tv-btn');
  if (!btn) return;
  const menu = document.createElement('div');
  menu.id = 'dsm-vid-tv-menu';
  menu.className = 'dsm-dlna-popover';
  menu.onclick = (e) => e.stopPropagation();
  menu.innerHTML = `<div class="dsm-dlna-hdr"><span aria-hidden="true"></span><span class="dsm-dlna-hdr-title">📺 Video auf TV abspielen</span><button type="button" onclick="dsmRefreshVideoTvList(true)" title="Neu suchen"><i class="fa-solid fa-arrows-rotate"></i></button></div>
    <div id="dsm-vid-tv-list" class="dsm-dlna-list"><div class="dsm-dlna-empty"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Suche TVs &amp; Apple TV…</div></div>`;
  document.body.appendChild(menu);

  const rect = btn.getBoundingClientRect();
  const popW = Math.min(312, window.innerWidth - 20);
  menu.style.position = 'fixed';
  menu.style.zIndex = '9990';
  menu.style.width = popW + 'px';
  menu.style.left = (window.innerWidth <= 640
    ? Math.round((window.innerWidth - popW) / 2)
    : Math.max(10, Math.min(window.innerWidth - popW - 10, rect.right - popW))) + 'px';
  if (rect.top > 220) {
    menu.style.bottom = (window.innerHeight - rect.top + 8) + 'px';
  } else {
    menu.style.top = (rect.bottom + 8) + 'px';
  }

  const closeMenu = () => {
    const m = document.getElementById('dsm-vid-tv-menu');
    if (m) m.remove();
    document.removeEventListener('click', closeMenu);
  };
  setTimeout(() => document.addEventListener('click', closeMenu), 20);

  await dsmRefreshVideoTvList(false);
}

async function dsmRefreshVideoTvList(force = true) {
  const listEl = document.getElementById('dsm-vid-tv-list');
  if (listEl && force) {
    listEl.innerHTML = '<div class="dsm-dlna-empty"><i class="fa-solid fa-spinner fa-spin mr-1"></i>Suche TVs &amp; Apple TV…</div>';
  }
  let tvs = [];
  try {
    let r = await fetch('/api/dlna/devices' + (force ? '?refresh=1' : ''));
    let d = await r.json();
    tvs = ((d && d.devices) || []).filter(dev => dev.protocol !== 'cast' && dev.kind !== 'speaker');
    if (!tvs.length && !force) {
      r = await fetch('/api/dlna/devices?refresh=1');
      d = await r.json();
      tvs = ((d && d.devices) || []).filter(dev => dev.protocol !== 'cast' && dev.kind !== 'speaker');
    }
  } catch (_) {
    tvs = [];
  }
  if (!listEl) return;
  let html = '';
  if (!tvs.length) {
    html = '<div class="dsm-dlna-empty">Kein TV / Apple TV gefunden.<br>Gerät eingeschaltet &amp; im selben WLAN?</div>';
  } else {
    html = tvs.map(dev => {
      const isCur = _dsmVidTv.device && _dsmVidTv.device.id === dev.id && _dsmVidTv.path === _dsmLiveVideoState.path;
      const isAtv = dev.protocol === 'airplay';
      const iconHtml = isAtv ? '<i class="fa-brands fa-apple"></i>' : '<i class="fa-solid fa-tv"></i>';
      const subTag = isAtv ? 'Apple TV' : 'TV Direkt';
      const rightBadge = isCur
        ? '<i class="fa-solid fa-check text-blue-500"></i>'
        : (dev.needs_pairing ? '<span class="dsm-dlna-pin-badge">PIN koppeln</span>' : '');
      return `<button type="button" class="dsm-dlna-item ${isCur ? 'is-active' : ''}" onclick="dsmStartVideoOnTv('${escapeJs(dev.id)}', '${escapeJs(dev.name)}', '', ${dev.needs_pairing ? 'true' : 'false'})">
        ${iconHtml}
        <div class="dsm-dlna-item-txt">
          <div class="dsm-dlna-item-name">${escapeHtml(dev.name)}</div>
          <div class="dsm-dlna-item-sub">${escapeHtml(dev.ip || '')}${dev.model ? ' · ' + escapeHtml(dev.model) : ''} · ${subTag}</div>
        </div>
        ${rightBadge}
      </button>`;
    }).join('');
  }
  if (_dsmVidTv.device) {
    html += `<button type="button" class="dsm-dlna-item is-stop" onclick="dsmStopVideoOnTv()"><i class="fa-solid fa-plug-circle-xmark"></i><span>TV-Wiedergabe beenden</span></button>`;
  }
  listEl.innerHTML = html;
}

async function dsmStartVideoOnTv(deviceId, deviceName, overridePath = '', needsPairing = false) {
  const m = document.getElementById('dsm-vid-tv-menu');
  if (m) m.remove();
  const path = overridePath || _dsmLiveVideoState.path;
  if (!path) return;
  if (needsPairing) {
    dsmOpenAtvPairModal(deviceId, deviceName, () => dsmStartVideoOnTv(deviceId, deviceName, overridePath, false));
    return;
  }
  const vid = document.getElementById('dsm-preview-video');
  const curPos = overridePath ? 0 : ((_dsmLiveVideoState.startOffset || 0) + (vid && Number.isFinite(vid.currentTime) ? vid.currentTime : 0));
  if (vid) { try { vid.pause(); } catch (_) {} }

  _dsmVidTv.sawPlaying = false;
  showToast(`📺 Starte Video auf ${deviceName}…`, 'info');
  try {
    const r = await fetch('/api/dlna/play', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id: deviceId,
        path,
        allow_cloud: !!_dsmLiveVideoState.allowCloud,
        seek_sec: curPos > 2 ? curPos : 0,
        client_id: _DSM_CLIENT_ID,
        client_name: _dsmGetClientName(),
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && d && d.pairing_required) {
      dsmOpenAtvPairModal(deviceId, deviceName, () => dsmStartVideoOnTv(deviceId, deviceName, overridePath, false));
      return;
    }
    if (!r.ok || !d.ok) {
      showToast('📺 Video-Wiedergabe auf TV fehlgeschlagen: ' + (d.error || 'Unbekannter Fehler'), 'error');
      return;
    }
    _dsmVidTv.device = { id: deviceId, name: deviceName };
    _dsmVidTv.path = path;
    _dsmVidTv.state = 'PLAYING';
    _dsmVidTv.sawPlaying = false;
    _dsmVidTv.pos = curPos > 2 ? curPos : 0;
    _dsmVidTv.dur = overridePath ? 0 : (_dsmLiveVideoState.duration || 0);
    _dsmVidTvSyncUi();
    _dsmVidTvStartPoll();
    showToast(`📺 Video läuft auf ${deviceName}!`, 'success');
  } catch (_) {
    showToast('📺 TV-Verbindungsfehler', 'error');
  }
}

async function dsmVidTvControl(action, value = null) {
  if (!_dsmVidTv.device) return;
  let act = action;
  if (act === 'toggle') {
    act = (_dsmVidTv.state === 'PAUSED_PLAYBACK' || _dsmVidTv.state === 'STOPPED') ? 'play' : 'pause';
  }
  let val = value;
  if (act === 'delta') {
    act = 'seek';
    val = Math.max(0, (_dsmVidTv.pos || 0) + Number(value || 0));
  }
  try {
    const r = await fetch('/api/dlna/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: _dsmVidTv.device.id, action: act, value: val, seconds: val, volume: val, client_id: _DSM_CLIENT_ID }),
    });
    if (r && r.status === 409) {
      const d = await r.json().catch(() => ({}));
      if (d && d.takeover) {
        _dsmVidTvStopPoll();
        _dsmVidTv.device = null;
        _dsmVidTv.state = 'STOPPED';
        _dsmVidTv.sawPlaying = false;
        _dsmVidTvSyncUi();
        showToast(`📺 TV-Wiedergabe wurde von ${d.master_client_name || 'einem anderen Gerät'} übernommen`, 'info');
        return;
      }
    }
    if (act === 'pause') _dsmVidTv.state = 'PAUSED_PLAYBACK';
    else if (act === 'play') _dsmVidTv.state = 'PLAYING';
    else if (act === 'seek' && Number.isFinite(Number(val))) _dsmVidTv.pos = Number(val);
    _dsmVidTvSyncUi();
  } catch (_) {}
}

async function dsmStopVideoOnTv() {
  const m = document.getElementById('dsm-vid-tv-menu');
  if (m) m.remove();
  if (_dsmVidTv.device) {
    try {
      await fetch('/api/dlna/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: _dsmVidTv.device.id, action: 'stop', client_id: _DSM_CLIENT_ID }),
      });
    } catch (_) {}
  }
  _dsmVidTvStopPoll();
  _dsmVidTv.device = null;
  _dsmVidTv.path = '';
  _dsmVidTv.state = 'STOPPED';
  _dsmVidTvSyncUi();
  showToast('TV-Wiedergabe beendet', 'info');
}

function _dsmFmtSec(s) {
  const sec = Math.max(0, Math.floor(Number(s) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const r = sec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

let _dsmHlsStartSeq = 0;

function _dsmBrowserSupportsNativeHls() {
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIos) return true;
  try {
    const v = document.createElement('video');
    const can = v.canPlayType('application/vnd.apple.mpegurl');
    return Boolean(can && !/Chrome|Chromium|Edg/i.test(navigator.userAgent || ''));
  } catch (_) {
    return false;
  }
}

async function dsmSeekLiveVideo(targetSec) {
  const vid = document.getElementById('dsm-preview-video');
  if (!vid || !_dsmLiveVideoState.path) return;
  const dur = _dsmLiveVideoState.duration || 0;
  const clamped = dur > 0 ? Math.max(0, Math.min(dur - 2, Number(targetSec) || 0)) : Math.max(0, Number(targetSec) || 0);
  _dsmLiveVideoState.startOffset = clamped;
  const overlay = document.getElementById('dsm-video-play-overlay');
  const statusEl = document.getElementById('dsm-video-status');
  const fbEl = document.getElementById('dsm-video-fallback');
  if (overlay) overlay.classList.add('hidden');
  if (fbEl) fbEl.classList.add('hidden');
  if (statusEl) statusEl.classList.remove('hidden');

  // Auf iPhone / iPad / Safari: natives Live-HLS (.m3u8 + .ts) statt chunked MP4 -> spielt MKV/AVI/WMV flüssig inkl. AirPlay!
  if (_dsmLiveVideoState.useHls) {
    const mySeq = ++_dsmHlsStartSeq;
    // iOS-Geste sofort am <video>-Element entsperren, damit vid.play() nach dem 0.5s-HLS-Start sofort losläuft
    try { vid.play().catch(() => {}); } catch (_) {}
    try {
      const r = await fetch('/api/video-hls/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: _dsmLiveVideoState.path,
          start: clamped,
          allow_cloud: Boolean(_dsmLiveVideoState.allowCloud),
        }),
      });
      if (mySeq !== _dsmHlsStartSeq) return;
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok || !d.hls_url) {
        if (statusEl) statusEl.classList.add('hidden');
        if (fbEl) fbEl.classList.remove('hidden');
        showToast('Video-Stream fehlgeschlagen: ' + (d.error || 'Unbekannter Fehler'), 'error');
        return;
      }
      _dsmLiveVideoState.hlsActive = true;
      vid.autoplay = true;
      vid.src = d.hls_url;
      vid.load();
      vid.play().catch(() => {});
    } catch (_) {
      if (mySeq !== _dsmHlsStartSeq) return;
      if (statusEl) statusEl.classList.add('hidden');
      if (fbEl) fbEl.classList.remove('hidden');
    }
    return;
  }

  const qs = 'path=' + encodeURIComponent(_dsmLiveVideoState.path) + (_dsmLiveVideoState.allowCloud ? '&allow_cloud=1' : '') + (clamped > 0 ? '&start=' + clamped.toFixed(1) : '');
  const streamUrl = '/api/video-stream?' + qs;
  _dsmLiveVideoState.streamActive = true;
  vid.autoplay = true;
  vid.src = streamUrl;
  vid.load();
  vid.play().catch(() => {});
}

function dsmJumpLiveVideoDelta(deltaSec) {
  const vid = document.getElementById('dsm-preview-video');
  const cur = (_dsmLiveVideoState.startOffset || 0) + (vid ? (Number(vid.currentTime) || 0) : 0);
  dsmSeekLiveVideo(cur + deltaSec);
}

function dsmStartTranscodedVideoStream() {
  dsmSeekLiveVideo(_dsmLiveVideoState.startOffset || 0);
}

async function dsmRenderVideoPreview(stage, path, fileObj, allowCloud = false, badgeEl = null) {
  dsmStopVideoPreview();
  const extLow = ((fileObj && fileObj.ext) || (path.split('.').pop() || '')).toLowerCase().replace(/^\./, '');
  const isIosDevice = /iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const alwaysTranscode = ['avi', 'wmv', 'flv', 'mpg', 'mpeg', 'vob', 'ts', 'm2ts', '3gp'].includes(extLow);
  const shouldProbe = alwaysTranscode || ['mkv', 'mov', 'mp4', 'm4v'].includes(extLow);
  const qs = 'path=' + encodeURIComponent(path) + (allowCloud ? '&allow_cloud=1' : '');
  const rawName = ((fileObj && fileObj.name) || path.split(/[\\/]/).pop() || `video.${extLow || 'mp4'}`).replace(/[#?]/g, '_');
  const directUrl = '/api/media/' + encodeURIComponent(rawName) + '?' + qs;
  const streamUrl = '/api/video-stream?' + qs;
  const escP = escapeJs(path);
  const displayName = (fileObj && fileObj.name) || path.split('\\').pop() || '';
  const cleanVidTitle = displayName.replace(/\.[^.]+$/, '');
  const vidFolder = _dsmDirOf(fileObj || { path }).split('\\').filter(Boolean).pop() || '';
  if (typeof _dsmSetMediaPageTitle === 'function') _dsmSetMediaPageTitle(cleanVidTitle, vidFolder, '');
  const mySeq = _previewLoadSeq;

  let probe = { needs_transcode: alwaysTranscode, duration: 0, acodec: '', vcodec: '', video_copy_ok: false, reason: '' };
  if (shouldProbe) {
    try {
      const pr = await fetch('/api/video-probe?' + qs);
      if (mySeq !== _previewLoadSeq) return;
      if (pr && pr.status === 423) {
        if (fileObj) fileObj.is_cloud_placeholder = true;
        _dsmRenderCloudOnlyPreviewStage(stage, path, fileObj, badgeEl);
        return;
      }
      if (pr && pr.ok) {
        const d = await pr.json();
        if (d && d.success) probe = d;
      }
    } catch (_) {}
  }

  // Auf iPhone/iPad/Safari: native MP4/M4V/MOV direkt über Range-Route; MKV/AVI/WMV/WEBM/TS IMMER über natives Live-HLS!
  const useHlsBrowser = _dsmBrowserSupportsNativeHls();
  const iosNativeContainer = isIosDevice && ['mp4', 'm4v', 'mov'].includes(extLow);
  const safariNonNativeContainer = useHlsBrowser && !['mp4', 'm4v', 'mov'].includes(extLow);
  const needsTranscode = iosNativeContainer ? false : Boolean(probe.needs_transcode || safariNonNativeContainer);
  const useHls = Boolean(needsTranscode && useHlsBrowser);
  const totalDur = Number(probe.duration || 0);
  _dsmLiveVideoState = { path, allowCloud: Boolean(allowCloud), duration: totalDur, startOffset: 0, useHls, hlsActive: false, streamActive: false };

  const modeHint = probe.reason && probe.reason.startsWith('audio:')
    ? `Klicke auf Play (${extLow.toUpperCase()} · Ton ${probe.acodec.toUpperCase()} → AAC)`
    : (useHls ? `Klicke auf Play (${extLow.toUpperCase()} → Apple Live-Stream)` : `Klicke auf Play, um das ${extLow.toUpperCase()}-Video abzuspielen`);

  const vidPlaylist = _dsmGetActiveVideoPlaylist(path);
  const autoBarBtnHtml = vidPlaylist.length > 1
    ? `<button id="dsm-vid-bar-autonext" type="button" onclick="dsmToggleVideoAutoNext()" class="px-2 py-0.5 rounded-lg font-semibold text-[11px] shrink-0 transition ${_dsmVidTv.autoNext ? 'is-auto-on' : ''}" title="Nächstes Video im Ordner automatisch abspielen">⏭ Auto-Weiter</button>`
    : '';

  // Natives <video controls> auf iOS/Safari hat AirPlay bereits eingebaut -> kein doppelter AirPlay-Button darunter!
  const tvBtnHtml = `<button id="dsm-vid-tv-btn" type="button" onclick="dsmToggleVideoTvMenu(event)" class="dsm-vid-tv-btn px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold text-[11px] flex items-center gap-1.5 shrink-0 shadow-sm transition" title="Video direkt auf Samsung Neo QLED / DLNA-TV abspielen"><i class="fa-solid fa-tv"></i><span>TV</span></button>`;

  const seekBarHtml = (needsTranscode && totalDur > 5) ? `
      <div id="dsm-live-seek-bar" class="w-full flex items-center gap-2 px-2 py-1 rounded-lg bg-slate-900/90 border border-slate-800 text-[11px] text-slate-300 shrink-0">
        <button type="button" onclick="dsmJumpLiveVideoDelta(-30)" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold transition" title="30 Sekunden zurück">−30s</button>
        <button type="button" onclick="dsmJumpLiveVideoDelta(30)" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold transition" title="30 Sekunden vor">+30s</button>
        <span id="dsm-live-time-cur" class="font-mono text-[10px] text-slate-400 shrink-0">0:00</span>
        <input id="dsm-live-seek-range" type="range" min="0" max="${Math.floor(totalDur)}" value="0" onchange="dsmSeekLiveVideo(this.value)" class="flex-1 accent-blue-500 cursor-pointer" title="Zu beliebiger Stelle im Video springen">
        <span class="font-mono text-[10px] text-slate-400 shrink-0">${_dsmFmtSec(totalDur)}</span>
        ${autoBarBtnHtml}
        ${tvBtnHtml}
      </div>` : ((tvBtnHtml || autoBarBtnHtml) ? `
      <div id="dsm-live-seek-bar" class="w-full flex items-center justify-end gap-2 px-2 py-1 rounded-lg bg-slate-900/90 border border-slate-800 text-[11px] text-slate-300 shrink-0">
        <span class="text-[11px] text-slate-400 mr-auto truncate">${escapeHtml(displayName)}</span>
        ${autoBarBtnHtml}
        ${tvBtnHtml}
      </div>` : '');

  // Videos NIEMALS automatisch beim Klick auf den Dateinamen starten — Abspielen erfolgt erst per Play in der Vorschau!
  stage.innerHTML = `
    <div class="w-full h-full flex flex-col items-center justify-center p-2 bg-slate-950 rounded-xl relative gap-2">
      <div class="dsm-float-btns">
        <button id="dsm-mp-fs-btn" type="button" class="dsm-circle-btn" onclick="dsmTogglePreviewFullscreen()" title="Vollbild"></button>
      </div>
      <div id="dsm-video-status" class="hidden absolute top-3 left-3 z-20 px-2.5 py-1 rounded-full bg-slate-900/85 border border-slate-700 text-sky-300 text-[11px] font-semibold flex items-center gap-1.5 pointer-events-none">
        <i class="fa-solid fa-spinner fa-spin text-[10px]"></i>
        <span>${extLow.toUpperCase()} Live-Stream wird gestartet…</span>
      </div>
      <div class="w-full flex-1 min-h-0 relative flex items-center justify-center">
        <video id="dsm-preview-video" controls x-webkit-airplay="allow" playsinline webkit-playsinline preload="metadata" ${needsTranscode ? `data-stream-url="${streamUrl}"` : `src="${directUrl}"`} class="w-full h-full max-h-full object-contain rounded-lg bg-black shadow-lg"></video>
        ${needsTranscode ? `
        <div id="dsm-video-play-overlay" onclick="dsmStartTranscodedVideoStream()" class="absolute inset-0 rounded-lg bg-slate-950/85 hover:bg-slate-900/80 transition cursor-pointer flex flex-col items-center justify-center p-4 text-center space-y-3 z-10">
          <button type="button" class="w-16 h-16 rounded-full bg-blue-600 hover:bg-blue-500 text-white shadow-xl flex items-center justify-center text-2xl transition transform hover:scale-105" title="Video jetzt in der Vorschau abspielen">
            <i class="fa-solid fa-play pl-1"></i>
          </button>
          <div class="space-y-0.5 max-w-xs">
            <div class="text-xs font-bold text-slate-100 truncate">${escapeHtml(displayName)}</div>
            <div class="text-[11px] text-slate-400">${escapeHtml(modeHint)}</div>
          </div>
        </div>` : ''}
        <div id="dsm-vid-tv-overlay" class="hidden absolute inset-0 rounded-lg bg-slate-950/92 backdrop-blur-sm z-20 flex flex-col items-center justify-center p-5 text-center gap-3.5">
          <div class="w-14 h-14 rounded-2xl bg-blue-600/20 border border-blue-500/40 text-blue-400 flex items-center justify-center text-2xl">
            <i class="fa-solid fa-tv"></i>
          </div>
          <div class="space-y-0.5 max-w-sm">
            <div class="text-xs font-semibold text-blue-400 uppercase tracking-wide flex items-center justify-center gap-2">
              <span>Läuft auf <span id="dsm-vid-tv-dev-name">TV</span></span>
              <span id="dsm-vid-tv-idx-lbl" class="hidden px-2 py-0.5 rounded-full bg-blue-500/25 text-blue-200 text-[10px] normal-case"></span>
            </div>
            <div class="text-sm font-bold text-white truncate">${escapeHtml(displayName)}</div>
          </div>
          <div class="w-full max-w-md flex items-center gap-2 text-[11px] text-slate-300">
            <span id="dsm-vid-tv-cur" class="font-mono text-slate-400 w-12 text-right">0:00</span>
            <input id="dsm-vid-tv-seek" type="range" min="0" max="${Math.max(1, Math.floor(totalDur))}" value="0" onchange="dsmVidTvControl('seek', this.value)" class="flex-1 accent-blue-500 cursor-pointer">
            <span id="dsm-vid-tv-dur" class="font-mono text-slate-400 w-12 text-left">${totalDur > 0 ? _dsmFmtSec(totalDur) : '--:--'}</span>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" onclick="dsmVidStep(-1, true)" class="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs flex items-center justify-center" title="Vorheriges Video"><i class="fa-solid fa-backward-step"></i></button>
            <button type="button" onclick="dsmVidTvControl('delta', -30)" class="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold">−30s</button>
            <button type="button" onclick="dsmVidTvControl('toggle')" class="w-12 h-12 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-lg shadow-lg flex items-center justify-center"><i id="dsm-vid-tv-play-icon" class="fa-solid fa-pause"></i></button>
            <button type="button" onclick="dsmVidTvControl('delta', 30)" class="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold">+30s</button>
            <button type="button" onclick="dsmVidStep(1, true)" class="w-9 h-9 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs flex items-center justify-center" title="Nächstes Video"><i class="fa-solid fa-forward-step"></i></button>
          </div>
          <div class="flex flex-wrap items-center justify-center gap-2.5 mt-1">
            <div class="flex items-center gap-1.5 text-slate-300 text-xs">
              <i class="fa-solid fa-volume-high text-slate-400"></i>
              <input type="range" min="0" max="100" value="${_dsmVidTv.vol}" onchange="dsmVidTvControl('volume', this.value); _dsmVidTv.vol=Number(this.value)" class="w-20 accent-blue-500 cursor-pointer" title="TV-Lautstärke">
            </div>
            <button id="dsm-vid-tv-autonext" type="button" onclick="dsmToggleVideoAutoNext()" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold transition ${_dsmVidTv.autoNext ? 'is-auto-on' : ''}">⏭ Auto-Weiter</button>
            <button type="button" onclick="dsmStopVideoOnTv()" class="px-3 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 text-rose-300 text-xs font-semibold flex items-center gap-1.5">
              <i class="fa-solid fa-stop"></i><span>Auf TV stoppen</span>
            </button>
          </div>
        </div>
      </div>
      ${seekBarHtml}
      <div id="dsm-video-fallback" class="hidden absolute inset-0 bg-slate-950/90 rounded-xl flex flex-col items-center justify-center p-4 text-center space-y-2.5 z-20">
        <i class="fa-solid fa-film text-slate-400 text-2xl"></i>
        <div class="text-xs font-semibold text-slate-200">Dieses Video-Format (${escapeHtml(extLow.toUpperCase())}) konnte in der Vorschau nicht dekodiert werden.</div>
        <button type="button" onclick="openFile('${escP}')" class="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition flex items-center gap-1.5">
          <i class="fa-solid fa-arrow-up-right-from-square"></i><span>${isRemoteClient() ? 'Auf Gerät öffnen / Laden' : 'In Standard-App öffnen'}</span>
        </button>
      </div>
    </div>`;

  const vid = document.getElementById('dsm-preview-video');
  const statusEl = document.getElementById('dsm-video-status');
  const fbEl = document.getElementById('dsm-video-fallback');
  if (vid) {
    let triedTranscode = needsTranscode || iosNativeContainer;
    const hideStatus = () => { if (statusEl) statusEl.classList.add('hidden'); };
    vid.addEventListener('canplay', () => {
      hideStatus();
      if (allowCloud && fileObj) fileObj.is_cloud_placeholder = false;
    });
    vid.addEventListener('playing', hideStatus);
    vid.addEventListener('ended', () => {
      if (_dsmVidTv.autoNext && !(_dsmVidTv.device && _dsmVidTv.path === path)) {
        dsmVidStep(1, false);
      }
    });
    if (_dsmVidTv.autoPlayLocal) {
      _dsmVidTv.autoPlayLocal = false;
      if (needsTranscode) {
        setTimeout(() => dsmStartTranscodedVideoStream(), 60);
      } else {
        vid.autoplay = true;
        vid.play().catch(() => {});
      }
    }
    if (needsTranscode && totalDur > 5) {
      vid.addEventListener('timeupdate', () => {
        const curAbs = (_dsmLiveVideoState.startOffset || 0) + (Number(vid.currentTime) || 0);
        const lbl = document.getElementById('dsm-live-time-cur');
        const rng = document.getElementById('dsm-live-seek-range');
        if (lbl) lbl.textContent = _dsmFmtSec(curAbs);
        if (rng && document.activeElement !== rng) rng.value = Math.min(Math.floor(totalDur), Math.floor(curAbs));
      });
    }
    vid.addEventListener('error', async () => {
      if (!vid.getAttribute('src')) return;
      try {
        const chk = await fetch(directUrl, { method: 'GET', headers: { Range: 'bytes=0-1' } });
        if (mySeq !== _previewLoadSeq) return;
        if (chk.status === 423) {
          if (fileObj) fileObj.is_cloud_placeholder = true;
          _dsmRenderCloudOnlyPreviewStage(stage, path, fileObj, badgeEl);
          return;
        }
      } catch (_) {}
      if (!triedTranscode) {
        triedTranscode = true;
        if (useHlsBrowser) {
          _dsmLiveVideoState.useHls = true;
          dsmSeekLiveVideo(_dsmLiveVideoState.startOffset || 0);
          return;
        }
        if (statusEl) statusEl.classList.remove('hidden');
        _dsmLiveVideoState.streamActive = true;
        vid.autoplay = true;
        vid.src = streamUrl;
        vid.load();
        return;
      }
      hideStatus();
      if (fbEl) fbEl.classList.remove('hidden');
    });
  }
  _dsmRefreshOverlayIcons();
  _dsmVidTvSyncUi();
}

// ============================================================================
// ANSICHT, ECHTER 100%-ZOOM-RESET & PERSÖNLICHE STANDARDANSICHT SPEICHERN/LADEN
// ============================================================================
let _dsmCurrentZoom = 1.0;

function _updateZoomLabels(factor) {
  const pct = Math.round((Number(factor) || 1.0) * 100);
  _dsmCurrentZoom = Math.round((Number(factor) || 1.0) * 100) / 100;
  const hdr = document.getElementById('header-zoom-label');
  const pop = document.getElementById('popover-zoom-pct');
  if (hdr) hdr.textContent = `Ansicht · ${pct}%`;
  if (pop) pop.textContent = `${pct}%`;
}

async function _syncZoomLabelFromBackend() {
  try {
    const r = await fetch('/api/zoom');
    if (r && r.ok) {
      const d = await r.json();
      if (d && d.factor) _updateZoomLabels(d.factor);
    }
  } catch (_) {}
}

function toggleViewPresetPopover(ev) {
  if (ev) ev.stopPropagation();
  const pop = document.getElementById('view-preset-popover');
  if (!pop) return;
  const opening = pop.classList.contains('hidden');
  pop.classList.toggle('hidden', !opening);
  if (opening) {
    _syncZoomLabelFromBackend();
    renderViewPresetSlots();
  }
}

document.addEventListener('click', (ev) => {
  const wrap = document.getElementById('view-preset-wrap');
  const pop = document.getElementById('view-preset-popover');
  if (pop && !pop.classList.contains('hidden') && wrap && !wrap.contains(ev.target)) {
    pop.classList.add('hidden');
  }
});

document.addEventListener('keydown', (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key === '0') {
    setAppZoom(1.0, true);
  }
});

async function setAppZoom(factor, silent = false) {
  const clamped = Math.max(0.5, Math.min(2.0, Math.round((Number(factor) || 1.0) * 100) / 100));
  _updateZoomLabels(clamped);
  try {
    const r = await fetch('/api/zoom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ factor: clamped })
    });
    const d = r && r.ok ? await r.json() : null;
    if (d && d.native_applied) {
      document.documentElement.style.zoom = '';
      _updateZoomLabels(d.factor);
    } else {
      document.documentElement.style.zoom = clamped === 1.0 ? '' : `${Math.round(clamped * 100)}%`;
    }
  } catch (_) {
    document.documentElement.style.zoom = clamped === 1.0 ? '' : `${Math.round(clamped * 100)}%`;
  }
  requestAnimationFrame(() => {
    if (state.viewMode === 'table' && state.currentFiles && state.currentFiles.length > 0) renderTableHeader();
    if (typeof _dsmPositionBookmarksPopover === 'function') _dsmPositionBookmarksPopover();
  });
  if (!silent) showToast(`🔍 Zoom auf ${Math.round(clamped * 100)}% gesetzt`, 'info');
}

function stepAppZoom(delta) {
  setAppZoom((_dsmCurrentZoom || 1.0) + delta);
}

function _getViewPresetsMap() {
  if (!state.viewPresets || typeof state.viewPresets !== 'object') {
    state.viewPresets = {};
  }
  try {
    const raw = localStorage.getItem('dsm_view_presets_v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        ['1', '2', '3'].forEach(k => {
          if (!state.viewPresets[k] && parsed[k]) state.viewPresets[k] = parsed[k];
        });
      }
    }
  } catch (_) {}
  if (!state.viewPresets['1'] && state.defaultView) {
    state.viewPresets['1'] = state.defaultView;
  }
  return state.viewPresets;
}

function _describeViewPreset(p) {
  if (!p || typeof p !== 'object') return 'Noch leer';
  const parts = [];
  parts.push(`${Math.round((Number(p.zoom) || 1.0) * 100)}%`);
  if (p.previewVisible) {
    parts.push(p.previewWidth ? `Vorschau ${Math.round(p.previewWidth)}px` : 'Mit Vorschau');
  } else {
    parts.push('Ohne Vorschau');
  }
  if (p.viewMode === 'grid') parts.push('Kacheln');
  if (p.minSize) parts.push(`> ${p.minSize}`);
  return parts.join(' · ');
}

function renderViewPresetSlots() {
  const box = document.getElementById('view-presets-slots-list');
  if (!box) return;
  const map = _getViewPresetsMap();
  box.innerHTML = ['1', '2', '3'].map(slot => {
    const p = map[slot];
    const hasData = Boolean(p && typeof p === 'object');
    const summary = _describeViewPreset(p);
    const isActive = state.activeViewSlot === slot;
    return `
      <div class="view-slot-row flex items-center gap-1.5" data-view-slot="${slot}">
        <button type="button" onclick="applyViewPresetSlot('${slot}')" ${hasData ? '' : 'disabled'}
          class="view-slot-load-btn flex-1 min-w-0 py-1.5 px-2.5 rounded-lg border text-left transition flex items-center justify-between gap-2 ${hasData ? (isActive ? 'bg-blue-600/25 border-blue-500 text-blue-200 font-bold' : 'bg-blue-600/15 hover:bg-blue-600/25 border-blue-500/35 text-blue-300 font-semibold cursor-pointer') : 'bg-slate-800/40 border-slate-800 text-slate-500 cursor-not-allowed'}"
          title="${hasData ? `Ansicht_${slot} laden (${summary})` : `Ansicht_${slot} ist noch leer — rechts auf Speichern klicken`}">
          <span class="truncate flex items-center gap-1.5">
            <i class="fa-solid fa-play text-[9px] ${hasData ? 'text-blue-400' : 'opacity-40'}"></i>
            <span>Ansicht_${slot}</span>
          </span>
          <span class="text-[10px] opacity-80 truncate font-normal">${escapeHtml(summary)}</span>
        </button>
        <button type="button" onclick="saveViewPresetSlot('${slot}')"
          class="view-slot-save-btn shrink-0 px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 font-semibold transition flex items-center gap-1"
          title="Aktuelle Ansicht (Zoom, Vorschau, Breite, Spalten, Filter) dauerhaft als Ansicht_${slot} speichern">
          <i class="fa-solid fa-floppy-disk text-[11px] text-amber-400"></i>
        </button>
      </div>`;
  }).join('');
}

async function saveViewPresetSlot(slot = '1') {
  const sKey = String(slot || '1');
  // Echten aktuellen WebView2-Zoom frisch abfragen (erfasst auch Strg+Mausrad!)
  await _syncZoomLabelFromBackend();
  const { allOrder, widths, hidden } = _getColumnLayout();
  const pane = document.getElementById('preview-pane');
  const savedPaneW = Number(localStorage.getItem(PREVIEW_WIDTH_STORAGE_KEY)) || 460;
  const livePaneW = (pane && !pane.classList.contains('hidden')) ? Math.round(pane.getBoundingClientRect().width) : 0;
  const previewW = livePaneW > 200 ? livePaneW : savedPaneW;

  const preset = {
    zoom: _dsmCurrentZoom || 1.0,
    theme: document.documentElement.classList.contains('light') ? 'light' : 'dark',
    viewMode: state.viewMode || 'table',
    previewVisible: Boolean(state.previewVisible),
    previewWidth: previewW,
    columnOrder: [...allOrder],
    columnWidths: { ...widths },
    hiddenCols: Array.from(hidden || []),
    minSize: (document.getElementById('filter-min-size')?.value || '').trim(),
  };

  const map = _getViewPresetsMap();
  map[sKey] = preset;
  state.viewPresets = map;
  state.activeViewSlot = sKey;
  if (sKey === '1') state.defaultView = preset;
  try { localStorage.setItem('dsm_view_presets_v1', JSON.stringify(map)); } catch (_) {}
  try {
    const r = await fetch('/api/view-presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: sKey, preset })
    });
    if (r && r.ok) {
      const d = await r.json();
      if (d && d.view_presets) state.viewPresets = d.view_presets;
    }
  } catch (_) {}
  renderViewPresetSlots();
  showToast(`💾 Ansicht_${sKey} dauerhaft gespeichert (${_describeViewPreset(preset)})`, 'success');
}

async function applyViewPresetSlot(slot = '1') {
  const sKey = String(slot || '1');
  const map = _getViewPresetsMap();
  const preset = map[sKey];
  const pop = document.getElementById('view-preset-popover');
  if (pop) pop.classList.add('hidden');
  if (!preset) {
    showToast(`Ansicht_${sKey} ist noch leer — klicke rechts auf 💾 zum Speichern.`, 'info');
    return;
  }

  state.activeViewSlot = sKey;
  await setAppZoom(preset.zoom || 1.0, true);
  if (preset.theme && typeof applyTheme === 'function') applyTheme(preset.theme);

  if (Array.isArray(preset.columnOrder) && preset.columnOrder.length === DEFAULT_COLUMN_ORDER.length) {
    state.columnOrder = [...preset.columnOrder];
  }
  if (preset.columnWidths && typeof preset.columnWidths === 'object') {
    state.columnWidths = Object.assign({}, DEFAULT_COLUMN_WIDTHS, preset.columnWidths);
  }
  if (Array.isArray(preset.hiddenCols)) {
    state.hiddenCols = new Set(preset.hiddenCols);
  }
  _saveColumnLayout();

  // Exakte gespeicherte Vorschau-Breite im richtigen Storage-Key (PREVIEW_WIDTH_STORAGE_KEY!) sichern & direkt setzen!
  const pane = document.getElementById('preview-pane');
  if (preset.previewWidth && Number(preset.previewWidth) >= 320) {
    const pw = Math.round(Number(preset.previewWidth));
    try { localStorage.setItem(PREVIEW_WIDTH_STORAGE_KEY, String(pw)); } catch (_) {}
    if (pane) pane.style.width = `${pw}px`;
  }
  if (typeof togglePreviewPane === 'function') {
    togglePreviewPane(Boolean(preset.previewVisible));
  }
  if (pane && preset.previewVisible && preset.previewWidth && Number(preset.previewWidth) >= 320) {
    pane.style.width = `${Math.round(Number(preset.previewWidth))}px`;
  }

  if (preset.viewMode && typeof setViewMode === 'function') {
    setViewMode(preset.viewMode);
  }
  const minInp = document.getElementById('filter-min-size');
  const prevMin = minInp ? minInp.value.trim() : '';
  if (minInp && preset.minSize !== undefined) {
    minInp.value = preset.minSize;
    state.activeSizePreset = (preset.minSize || '').trim().toUpperCase();
    _updateQuickFilterPillsUI();
  }

  if (state.currentFiles && state.currentFiles.length > 0) {
    renderResults();
    requestAnimationFrame(() => {
      if (state.viewMode === 'table') renderTableHeader();
    });
    if (prevMin !== String(preset.minSize || '').trim()) {
      executeSearch();
    }
  }
  renderViewPresetSlots();
  showToast(`↺ Ansicht_${sKey} geladen (${_describeViewPreset(preset)})`, 'success');
}

function saveDefaultViewPreset() { return saveViewPresetSlot('1'); }
function applyDefaultViewPreset() { return applyViewPresetSlot('1'); }

async function resetToFactoryView() {
  const pop = document.getElementById('view-preset-popover');
  if (pop) pop.classList.add('hidden');
  state.activeViewSlot = '';
  await setAppZoom(1.0, true);
  if (typeof applyTheme === 'function') applyTheme('light');
  resetColumnLayout();
  try { localStorage.removeItem(PREVIEW_WIDTH_STORAGE_KEY); } catch (_) {}
  _applySavedPreviewPaneWidth();
  _dsmScheduleFitPreviewPaneHeight();
  if (typeof setViewMode === 'function') setViewMode('table');
  renderViewPresetSlots();
  showToast('↺ Standardansicht wiederhergestellt (100% Zoom).', 'success');
}


// ============================================================================
// LOKAL AKTUALISIEREN & ALLES ZURÜCKSETZEN (APP-NEUSTART + CACHE-RESET)
// ============================================================================
async function restartAndResetLocalApp() {
  if (typeof closeSettingsModal === 'function') closeSettingsModal();
  showToast('🔄 App wird komplett neu gestartet & zurückgesetzt…', 'info');

  // 1) Alle lokalen UI-Caches (Spalten, Vorschaubreite, Ziel-Modus) zurücksetzen (Cloud-Pfade & Theme bleiben erhalten!)
  try {
    localStorage.removeItem('ds_column_layout_v1');
    localStorage.removeItem('ds_column_layout_v2');
    localStorage.removeItem('dsm_preview_pane_width');
    localStorage.removeItem('dsm_target_modal_mode');
  } catch (_) {}

  // 2) Laufende Wiedergabe / Diashow sauber stoppen
  try { if (typeof dsmStopImageSlideshow === 'function') dsmStopImageSlideshow(); } catch (_) {}
  try { if (typeof dsmMusicStop === 'function') dsmMusicStop(); } catch (_) {}

  // 3) Lokale App / Server sauber neu starten (im Desktop-Modus inkl. automatischem Wiederöffnen des App-Fensters!)
  let serverRestarted = false;
  let restartMode = 'desktop';
  try {
    const resp = await fetch('/api/restart-local', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    if (resp && resp.ok) {
      serverRestarted = true;
      try {
        const j = await resp.json();
        if (j && j.mode) restartMode = j.mode;
      } catch (_) {}
    }
  } catch (_) {}

  // 4) Falls die Seite in einem normalen Browser-Tab läuft (headless Server), auf den Neustart warten & frisch laden
  const targetUrl = `${location.origin}/?v=${Date.now()}`;
  if (!serverRestarted) {
    location.replace(targetUrl);
    return;
  }
  if (restartMode === 'desktop') {
    // Im WebView2-Desktop-Modus schließt sich dieses Fenster gleich automatisch und öffnet sich frisch neu.
    // Falls die App im Browser-Tab läuft (Fallback), greift nach 2.2s trotzdem das Reload-Polling.
    setTimeout(async function pollDesktopFallback() {
      try {
        const r = await fetch(`/api/system-info?_=${Date.now()}`, { cache: 'no-store' });
        if (r && r.ok) {
          location.replace(targetUrl);
          return;
        }
      } catch (_) {}
      setTimeout(pollDesktopFallback, 500);
    }, 2200);
    return;
  }
  const deadline = Date.now() + 12000;
  setTimeout(async function pollReady() {
    try {
      const r = await fetch(`/api/system-info?_=${Date.now()}`, { cache: 'no-store' });
      if (r && r.ok) {
        location.replace(targetUrl);
        return;
      }
    } catch (_) {}
    if (Date.now() < deadline) {
      setTimeout(pollReady, 400);
    } else {
      location.replace(targetUrl);
    }
  }, 1100);
}

// ============================================================================
// ALBUM & TAGS IM COVER-MODAL (ORDNERNAME, ID3-TAGS, COVER IN ALLE SONGS EINBETTEN)
// ============================================================================
let _dsmAlbumEditState = { path: '', folderName: '' };

function dsmSetAlbumEditStatus(msg, tone = 'muted') {
  const el = document.getElementById('album-edit-status');
  if (!el) return;
  el.textContent = msg || '';
  el.className = 'text-[11px] truncate ' + (
    tone === 'ok' ? 'text-emerald-400 font-semibold' :
    tone === 'err' ? 'text-red-400 font-semibold' :
    tone === 'busy' ? 'text-blue-400 font-semibold' : 'text-slate-400'
  );
}

function dsmSwitchCoverModalTab(tab) {
  const isAlbum = tab === 'album';
  const paneCov = document.getElementById('cover-tab-pane-covers');
  const paneAlb = document.getElementById('cover-tab-pane-album');
  const btnCov = document.getElementById('btn-cov-tab-covers');
  const btnAlb = document.getElementById('btn-cov-tab-album');
  if (paneCov) paneCov.classList.toggle('hidden', isAlbum);
  if (paneAlb) paneAlb.classList.toggle('hidden', !isAlbum);
  if (btnCov) btnCov.classList.toggle('is-active', !isAlbum);
  if (btnAlb) btnAlb.classList.toggle('is-active', isAlbum);
  if (isAlbum && _dsmCoverSearch.targetPath && _dsmCoverSearch.isDir) {
    dsmLoadAlbumEditInfo(_dsmCoverSearch.targetPath);
  }
}

async function dsmLoadAlbumEditInfo(dirPath) {
  const folderInp = document.getElementById('album-edit-folder');
  const albumInp = document.getElementById('album-edit-album');
  const artistInp = document.getElementById('album-edit-artist');
  const yearInp = document.getElementById('album-edit-year');
  const audioBadge = document.getElementById('album-edit-audio-badge');
  dsmSetAlbumEditStatus('Lade Album-Infos…', 'busy');
  try {
    const r = await fetch(`/api/album-info?path=${encodeURIComponent(dirPath)}&_=${Date.now()}`, { cache: 'no-store' });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      dsmSetAlbumEditStatus(d.error || 'Album-Infos konnten nicht geladen werden', 'err');
      return;
    }
    _dsmAlbumEditState.path = d.path;
    _dsmAlbumEditState.folderName = d.folder_name || '';
    if (folderInp) folderInp.value = d.folder_name || '';
    if (albumInp) albumInp.value = (d.tags && d.tags.album) || '';
    if (artistInp) artistInp.value = (d.tags && d.tags.artist) || '';
    if (yearInp) yearInp.value = (d.tags && d.tags.year) || '';
    if (audioBadge) {
      audioBadge.textContent = d.cloud_audio_count > 0
        ? `${d.local_audio_count} lokal · ${d.cloud_audio_count} Cloud`
        : `${d.local_audio_count} Audio-Dateien`;
    }
    dsmSetAlbumEditStatus('Bereit', 'muted');
  } catch (err) {
    dsmSetAlbumEditStatus(`Fehler: ${err.message || err}`, 'err');
  }
}

function dsmAlbumCopyFolderToTitle() {
  const folderInp = document.getElementById('album-edit-folder');
  const albumInp = document.getElementById('album-edit-album');
  if (folderInp && albumInp) albumInp.value = folderInp.value.trim();
}

async function dsmSaveAlbumEdit() {
  const path = _dsmAlbumEditState.path || _dsmCoverSearch.targetPath;
  if (!path) return;
  const doRename = Boolean(document.getElementById('album-edit-do-rename')?.checked);
  const doTags = Boolean(document.getElementById('album-edit-do-tags')?.checked);
  const newFolder = document.getElementById('album-edit-folder')?.value.trim() || '';
  const album = document.getElementById('album-edit-album')?.value ?? '';
  const artist = document.getElementById('album-edit-artist')?.value ?? '';
  const year = document.getElementById('album-edit-year')?.value.trim() || '';

  if (!doRename && !doTags) {
    dsmSetAlbumEditStatus('Bitte mindestens eine Option aktivieren.', 'err');
    return;
  }
  const btn = document.getElementById('btn-album-save-meta');
  if (btn) btn.disabled = true;
  dsmSetAlbumEditStatus('Speichere Änderungen…', 'busy');

  try {
    const r = await fetch('/api/album-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        rename_folder: doRename,
        update_tags: doTags,
        new_folder_name: newFolder,
        album,
        artist,
        year,
      }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      dsmSetAlbumEditStatus(d.error || 'Speichern fehlgeschlagen', 'err');
      showToast(d.error || 'Album konnte nicht gespeichert werden', 'error');
      return;
    }
    const parts = [];
    if (d.renamed) parts.push(`Ordner → „${d.new_folder_name}“`);
    if (doTags) parts.push(`${d.tags_updated}/${d.total_local} Tags aktualisiert`);
    const summary = parts.join(' · ') || 'Keine Änderung nötig';
    dsmSetAlbumEditStatus(summary, 'ok');
    showToast(`✅ ${summary}`, 'success');

    const newPath = d.new_path || path;
    _dsmAlbumEditState.path = newPath;
    _dsmCoverSearch.targetPath = newPath;
    _dsmCoverSearch.folderPath = newPath;
    _dsmCoverSearch.targetName = d.new_folder_name || _dsmCoverSearch.targetName;
    _dsmCoverSearch.folderName = d.new_folder_name || _dsmCoverSearch.folderName;
    const lbl = document.getElementById('cover-search-target-label');
    if (lbl) lbl.textContent = 'Ordner / Album: ' + _dsmCoverSearch.targetName;

    if (d.renamed && typeof _dsmNav !== 'undefined') {
      _dsmNav.curDir = newPath;
      const ti = document.getElementById('target-directory');
      if (ti) ti.value = newPath;
    }
    if (typeof dsmNavigateToDir === 'function') {
      await dsmNavigateToDir(newPath);
    }
    await dsmLoadAlbumEditInfo(newPath);
  } catch (err) {
    dsmSetAlbumEditStatus(`Fehler: ${err.message || err}`, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function dsmEmbedSingleFolderCover(coverFilePath) {
  const path = _dsmCoverSearch.targetPath;
  if (!path || !coverFilePath) return;
  try {
    const r = await fetch('/api/album-covers-embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, cover_file: coverFilePath, save_folder_cover: false }),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      showToast(d.error || 'Einbetten fehlgeschlagen', 'error');
      return;
    }
    showToast(`✅ Cover in ${d.embedded}/${d.total} Songs eingebettet`, 'success');
    await dsmLoadCurrentCoversStrip();
  } catch (_) {
    showToast('Fehler beim Einbetten des Covers', 'error');
  }
}
