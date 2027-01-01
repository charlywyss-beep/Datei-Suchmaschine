import os
import sys
import time
import threading
import mimetypes
import urllib.parse
from flask import Flask, Response, render_template, request, jsonify, send_file, send_from_directory, abort, make_response

# Wenn von PyInstaller kompiliert: Vorlagen und Static aus dem Bundle laden
if getattr(sys, 'frozen', False):
    base_dir = getattr(sys, '_MEIPASS', os.path.dirname(sys.executable))
    template_folder = os.path.join(base_dir, 'templates')
    static_folder = os.path.join(base_dir, 'static')
    app = Flask(__name__, template_folder=template_folder, static_folder=static_folder)
else:
    app = Flask(__name__)

import file_service
# Max upload/request size
app.config['MAX_CONTENT_LENGTH'] = 64 * 1024 * 1024
app.config['TEMPLATES_AUTO_RELOAD'] = True
app.config['SEND_FILE_MAX_AGE_DEFAULT'] = 0

@app.after_request
def add_header(response):
    # WICHTIG für iOS Safari & QuickLook: Binary-/Datei-Routen dürfen KEIN "no-store" / "Pragma: no-cache"
    # erhalten, da iOS WebKit sonst PDF-/Office-Vorschauen & Downloads mit leerem weißem Bildschirm abbricht!
    req_path = request.path or ""
    is_file_route = req_path.startswith((
        "/api/download",
        "/api/file/",
        "/api/office/",
        "/api/view-file",
        "/api/preview",
        "/api/file-preview",
        "/api/epub-cover",
        "/api/media/",
        "/api/airplay-tv/",
        "/api/dlna-photo/",
        "/api/airplay-photo/",
        "/api/airplay-slideshow/",
        "/api/video-stream",
        "/api/video-hls/",
        "/api/ios-cert",
    ))
    if is_file_route:
        if "Cache-Control" not in response.headers:
            response.headers["Cache-Control"] = "private, max-age=30"
        response.headers.pop("Pragma", None)
        response.headers.pop("Expires", None)
        return response
    if req_path == "/sw.js":
        response.headers["Cache-Control"] = "no-cache"
        response.headers["Service-Worker-Allowed"] = "/"
        response.headers.pop("Pragma", None)
        response.headers.pop("Expires", None)
        return response
    if req_path in ("/offline", "/offline-manifest.json"):
        response.headers["Cache-Control"] = "no-cache"
        response.headers.pop("Pragma", None)
        response.headers.pop("Expires", None)
        return response
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response


def _get_asset_version():
    static_root = app.static_folder or os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
    mtimes = []
    for rel in ("css/style.css", "js/app.js"):
        p = os.path.join(static_root, rel)
        if os.path.exists(p):
            try:
                mtimes.append(int(os.path.getmtime(p)))
            except Exception:
                pass
    return f"{file_service.APP_VERSION}_{max(mtimes) if mtimes else 0}"


def _is_remote_request() -> bool:
    """True, wenn die Anfrage nicht lokal vom PC (127.0.0.1 / ::1), sondern z. B. vom iPhone/iPad im WLAN kommt."""
    addr = (request.remote_addr or "").strip()
    return addr not in ("127.0.0.1", "::1", "::ffff:127.0.0.1", "")


_HTTPS_SERVER_STATE = {
    "enabled": False,
    "port": 5443,
    "ca_cer": "",
    "error": "",
}
_HTTPS_SERVER_OBJ = None


def _get_cert_storage_dir() -> str:
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    d = os.path.join(base, "Datei-Suchmaschine", "certs")
    os.makedirs(d, exist_ok=True)
    return d


def _find_openssl_exe() -> str:
    import shutil
    found = shutil.which("openssl")
    if found and os.path.exists(found):
        return found
    for cand in (
        r"C:\Program Files\Git\usr\bin\openssl.exe",
        r"C:\Program Files (x86)\Git\usr\bin\openssl.exe",
        r"C:\Program Files\OpenSSL-Win64\bin\openssl.exe",
    ):
        if os.path.exists(cand):
            return cand
    return ""


def _get_local_ipv4_list() -> list:
    import socket
    ips = {"127.0.0.1"}
    try:
        prim = file_service.get_local_ip()
        if prim and prim.count(".") == 3:
            ips.add(prim)
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("169.254."):
                ips.add(ip)
    except Exception:
        pass
    return sorted(ips)


def _run_openssl(openssl_exe: str, args: list, cwd: str):
    import subprocess
    kwargs = {
        "cwd": cwd,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "check": True,
    }
    if os.name == "nt":
        kwargs["creationflags"] = 0x08000000  # CREATE_NO_WINDOW
    subprocess.run([openssl_exe] + args, **kwargs)


def _ensure_local_https_certs():
    """Erstellt bei Bedarf eine lokale Root-CA + Apple-iOS-konformes SAN-Serverzertifikat (<=800 Tage, SHA-256).
    Bleibt dauerhaft in %LOCALAPPDATA%\\Datei-Suchmaschine\\certs erhalten, sodass das iPhone das CA-Zertifikat
    nur ein einziges Mal vertrauen muss."""
    openssl_exe = _find_openssl_exe()
    if not openssl_exe:
        return None, None, None, "openssl nicht gefunden"

    cert_dir = _get_cert_storage_dir()
    ca_key = os.path.join(cert_dir, "ca.key")
    ca_crt = os.path.join(cert_dir, "ca.crt")
    ca_cer = os.path.join(cert_dir, "ca.cer")
    srv_key = os.path.join(cert_dir, "server.key")
    srv_csr = os.path.join(cert_dir, "server.csr")
    srv_crt = os.path.join(cert_dir, "server.crt")
    ips_file = os.path.join(cert_dir, "cert_ips.txt")

    local_ips = _get_local_ipv4_list()
    primary_ip = file_service.get_local_ip() or "127.0.0.1"
    ips_sig = ",".join(local_ips)

    try:
        # 1) Root-CA nur einmalig erstellen (10 Jahre gültig, CA:TRUE, keyCertSign)
        if not (os.path.exists(ca_key) and os.path.exists(ca_crt)):
            ca_cnf = os.path.join(cert_dir, "ca_ext.cnf")
            with open(ca_cnf, "w", encoding="utf-8") as f:
                f.write(
                    "[req]\n"
                    "distinguished_name = dn\n"
                    "x509_extensions = v3_ca\n"
                    "prompt = no\n"
                    "[dn]\n"
                    "CN = Datei-Suchmaschine Pro Lokal CA\n"
                    "O = Datei-Suchmaschine Pro\n"
                    "[v3_ca]\n"
                    "subjectKeyIdentifier = hash\n"
                    "authorityKeyIdentifier = keyid:always,issuer\n"
                    "basicConstraints = critical, CA:TRUE\n"
                    "keyUsage = critical, digitalSignature, keyCertSign, cRLSign\n"
                )
            _run_openssl(openssl_exe, [
                "req", "-x509", "-new", "-nodes",
                "-newkey", "rsa:2048",
                "-keyout", ca_key,
                "-out", ca_crt,
                "-days", "3650",
                "-sha256",
                "-config", ca_cnf,
            ], cwd=cert_dir)

        if not os.path.exists(ca_cer):
            _run_openssl(openssl_exe, ["x509", "-in", ca_crt, "-outform", "der", "-out", ca_cer], cwd=cert_dir)

        # 2) Server-Zertifikat erstellen oder erneuern, falls sich die LAN-IP geändert hat (max 800 Tage wegen Apple iOS 825-Tage-Limit!)
        old_sig = ""
        if os.path.exists(ips_file):
            try:
                with open(ips_file, "r", encoding="utf-8") as f:
                    old_sig = f.read().strip()
            except Exception:
                old_sig = ""
        need_leaf = not (os.path.exists(srv_key) and os.path.exists(srv_crt)) or (old_sig != ips_sig)
        if need_leaf:
            import socket as _sock
            hostname = (_sock.gethostname() or "localhost").strip()
            san_lines = ["DNS.1 = localhost"]
            if hostname and hostname.lower() != "localhost":
                san_lines.append(f"DNS.2 = {hostname}")
                if "." not in hostname:
                    san_lines.append(f"DNS.3 = {hostname}.local")
            for idx, ip in enumerate(local_ips, start=1):
                san_lines.append(f"IP.{idx} = {ip}")

            srv_cnf = os.path.join(cert_dir, "srv_ext.cnf")
            with open(srv_cnf, "w", encoding="utf-8") as f:
                f.write(
                    "[req]\n"
                    "distinguished_name = dn\n"
                    "prompt = no\n"
                    "[dn]\n"
                    f"CN = {primary_ip}\n"
                    "O = Datei-Suchmaschine Pro\n"
                    "[v3_srv]\n"
                    "subjectKeyIdentifier = hash\n"
                    "authorityKeyIdentifier = keyid,issuer\n"
                    "basicConstraints = CA:FALSE\n"
                    "keyUsage = critical, digitalSignature, keyEncipherment\n"
                    "extendedKeyUsage = serverAuth\n"
                    "subjectAltName = @alt_names\n"
                    "[alt_names]\n"
                    + "\n".join(san_lines) + "\n"
                )
            _run_openssl(openssl_exe, [
                "req", "-new", "-nodes",
                "-newkey", "rsa:2048",
                "-keyout", srv_key,
                "-out", srv_csr,
                "-config", srv_cnf,
            ], cwd=cert_dir)
            _run_openssl(openssl_exe, [
                "x509", "-req",
                "-in", srv_csr,
                "-CA", ca_crt,
                "-CAkey", ca_key,
                "-CAcreateserial",
                "-out", srv_crt,
                "-days", "800",
                "-sha256",
                "-extfile", srv_cnf,
                "-extensions", "v3_srv",
            ], cwd=cert_dir)
            with open(ips_file, "w", encoding="utf-8") as f:
                f.write(ips_sig)

        return srv_crt, srv_key, ca_cer, ""
    except Exception as exc:
        return None, None, None, str(exc)


def _start_https_server_thread(https_port: int = 5443) -> bool:
    """Startet parallel zum HTTP-Server einen lokalen HTTPS-Server für iOS-Web-Share (In Excel/Word öffnen wie in Mail)."""
    global _HTTPS_SERVER_OBJ
    if os.environ.get("DSM_DISABLE_HTTPS") == "1":
        return False
    srv_crt, srv_key, ca_cer, err = _ensure_local_https_certs()
    if err or not srv_crt or not srv_key:
        _HTTPS_SERVER_STATE.update({"enabled": False, "error": err or "Zertifikat fehlt"})
        return False
    try:
        import ssl
        from werkzeug.serving import make_server
        ssl_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ssl_ctx.load_cert_chain(certfile=srv_crt, keyfile=srv_key)
        srv = make_server("0.0.0.0", int(https_port), app, threaded=True, ssl_context=ssl_ctx)
        _HTTPS_SERVER_OBJ = srv
        _HTTPS_SERVER_STATE.update({
            "enabled": True,
            "port": int(https_port),
            "ca_cer": ca_cer or "",
            "error": "",
        })
        t = threading.Thread(target=srv.serve_forever, daemon=True, name="dsm-https-server")
        t.start()
        return True
    except Exception as exc:
        _HTTPS_SERVER_STATE.update({"enabled": False, "error": str(exc)})
        return False


@app.route("/api/ios-cert", methods=["GET"])
def ios_ca_cert_route():
    """Liefert das lokale Root-CA-Zertifikat im DER-Format (.cer) für iPhone/iPad Konfigurationsprofil."""
    ca_cer = _HTTPS_SERVER_STATE.get("ca_cer") or ""
    if not ca_cer or not os.path.exists(ca_cer):
        _, _, ca_cer, _ = _ensure_local_https_certs()
    if not ca_cer or not os.path.exists(ca_cer):
        return abort(404, "CA certificate not available")
    resp = send_file(
        ca_cer,
        mimetype="application/x-x509-ca-cert",
        as_attachment=False,
        download_name="Datei-Suchmaschine-Pro-CA.cer",
    )
    resp.headers["Cache-Control"] = "private, max-age=60"
    return resp


@app.route("/api/mobile-setup", methods=["GET"])
def mobile_https_setup_route():
    """Einmalige Einrichtung der sicheren lokalen HTTPS-Verbindung für iPhone & iPad."""
    local_ip = file_service.get_local_ip() or "127.0.0.1"
    https_port = int(_HTTPS_SERVER_STATE.get("port") or 5443)
    https_url = f"https://{local_ip}:{https_port}/"
    html_page = f"""<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sichere Verbindung (HTTPS) für iPhone &amp; iPad</title>
<style>
  body{{margin:0;min-height:100vh;background:#f8fafc;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;box-sizing:border-box}}
  .wrap{{max-width:440px;margin:0 auto;display:flex;flex-direction:column;gap:14px}}
  .card{{background:#ffffff;border:1px solid #cbd5e1;border-radius:16px;padding:18px 20px;box-shadow:0 6px 20px rgba(15,23,42,.06)}}
  h1{{font-size:18px;margin:0 0 8px;color:#0f172a;line-height:1.25}}
  p{{font-size:13.5px;line-height:1.5;margin:0 0 10px;color:#334155}}
  .benefits{{background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:10px 12px;margin:0 0 14px;font-size:12.5px;line-height:1.45;color:#0f172a}}
  .benefits ul{{margin:4px 0 0;padding-left:18px}}
  .benefits li{{margin:3px 0}}
  .step{{display:flex;gap:10px;align-items:flex-start;margin:10px 0;font-size:13.5px;line-height:1.45;color:#0f172a}}
  .num{{width:24px;height:24px;border-radius:999px;background:#2563eb;color:#fff;font-weight:700;font-size:12.5px;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:1px}}
  .btn{{display:block;width:100%;box-sizing:border-box;text-align:center;padding:13px 16px;border-radius:10px;text-decoration:none;font-weight:700;font-size:15px}}
  .btn-blue{{background:#2563eb;color:#ffffff}}
  .btn-green{{background:#059669;color:#ffffff}}
  .btn-gray{{background:#ffffff;color:#334155;border:1px solid #cbd5e1;font-size:13.5px;padding:10px 14px}}
  .url{{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:#f1f5f9;border:1px solid #e2e8f0;padding:8px 10px;border-radius:8px;word-break:break-all;margin:8px 0 12px;color:#1d4ed8}}
</style></head><body>
<div class="wrap">
  <div class="card">
    <h1>Sichere Verbindung (HTTPS) für iPhone &amp; iPad</h1>
    <p>Verbindet dein iPhone oder iPad dauerhaft verschlüsselt mit deinem PC im Heimnetz — einmalig in ca. 20 Sekunden eingerichtet:</p>
    <div class="benefits">
      <strong style="color:#0369a1">Wofür ist das sinnvoll?</strong>
      <ul>
        <li><strong>Keine Warnmeldung:</strong> Kein „Verbindung ist nicht privat“ mehr in Safari.</li>
        <li><strong>Offline-Musik-Player:</strong> Gespeicherte Alben starten auch komplett ohne WLAN (z. B. im Auto).</li>
        <li><strong>Dateien in Apps öffnen:</strong> Dokumente (PDF, Word, Excel) direkt über das iOS-Teilen-Menü an andere Apps übergeben.</li>
      </ul>
    </div>
    <div class="step"><div class="num">1</div><div>Zertifikat laden (in <strong>Safari</strong> tippen → <em>Zulassen</em>):</div></div>
    <a class="btn btn-blue" href="/api/ios-cert">1. Zertifikat herunterladen</a>
    <div class="step" style="margin-top:14px"><div class="num">2</div><div>Auf dem iPhone/iPad öffnen: <strong>Einstellungen → Profil geladen → Installieren</strong>.</div></div>
    <div class="step"><div class="num">3</div><div>Dann: <strong>Einstellungen → Allgemein → Info → Zertifikatsvertrauenseinstellungen</strong> → Schalter bei <strong>„Datei-Suchmaschine Pro Lokal CA“</strong> auf <strong>EIN</strong>.</div></div>
  </div>
  <div class="card">
    <div class="step" style="margin-top:0"><div class="num" style="background:#059669">4</div><div>Danach die sichere Adresse öffnen (kannst du direkt als Lesezeichen oder auf dem Home-Bildschirm speichern):</div></div>
    <div class="url">{https_url}</div>
    <a class="btn btn-green" href="{https_url}">2. Sichere Verbindung (HTTPS) öffnen</a>
  </div>
  <a class="btn btn-gray" href="/">← Zurück zur App</a>
</div></body></html>"""
    resp = app.response_class(html_page, status=200, mimetype="text/html; charset=utf-8")
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.route("/apple-touch-icon.png")
@app.route("/apple-touch-icon-precomposed.png")
def apple_touch_icon_route():
    static_root = app.static_folder or os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
    icon_name = "apple-touch-icon.png" if os.path.exists(os.path.join(static_root, "apple-touch-icon.png")) else "app_icon.png"
    return send_from_directory(static_root, icon_name, mimetype="image/png")


@app.route("/sw.js")
def offline_service_worker_route():
    static_root = app.static_folder or os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
    resp = send_from_directory(static_root, "sw.js", mimetype="application/javascript")
    resp.headers["Service-Worker-Allowed"] = "/"
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.route("/offline-manifest.json")
def offline_manifest_route():
    manifest = {
        "name": "Musik Offline — Datei-Suchmaschine Pro",
        "short_name": "Musik Offline",
        "description": "Gespeicherte Musik-Alben ohne WLAN und ohne PC abspielen",
        "start_url": "/offline",
        "scope": "/",
        "display": "standalone",
        "background_color": "#f8fafc",
        "theme_color": "#2563eb",
        "icons": [
            {"src": "/static/apple-touch-icon.png", "sizes": "180x180", "type": "image/png"},
            {"src": "/static/app_icon.png", "sizes": "256x256", "type": "image/png"},
        ],
    }
    resp = jsonify(manifest)
    resp.headers["Content-Type"] = "application/manifest+json; charset=utf-8"
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.route("/offline")
def offline_player_route():
    resp = make_response(
        render_template(
            "offline.html",
            version=file_service.APP_VERSION,
            asset_v=_get_asset_version(),
        )
    )
    resp.headers["Cache-Control"] = "no-cache, must-revalidate"
    return resp


@app.route("/")
def index():
    try:
        active_theme = file_service.get_shared_theme() or "light"
    except Exception:
        active_theme = "light"
    return render_template(
        "index.html",
        version=file_service.APP_VERSION,
        asset_v=_get_asset_version(),
        theme=active_theme,
    )

@app.route("/api/ping", methods=["GET"])
def api_ping():
    """Ultraschneller Verbindungs-Check (< 1 ms, ohne Festplatten-Scan) für iPhone/iPad."""
    return jsonify({"ok": True, "app_version": file_service.APP_VERSION})


@app.route("/api/system-info", methods=["GET"])
def system_info():
    locations = file_service.get_system_locations()
    od_info = file_service.detect_onedrive_paths()
    local_ip = file_service.get_local_ip()
    git_info = file_service.get_git_info()
    is_remote = _is_remote_request()
    saved_paths = [] if is_remote else file_service.get_saved_paths()
    all_drives = file_service.get_all_local_drives()
    network_paths = file_service.get_network_paths()
    search_history = [] if is_remote else file_service.get_search_history()
    saved_searches = [] if is_remote else file_service.get_saved_searches()
    
    cfg_now = file_service.load_config() or {}
    view_presets = cfg_now.get("view_presets") if isinstance(cfg_now.get("view_presets"), dict) else {}
    if not view_presets and isinstance(cfg_now.get("default_view"), dict):
        view_presets = {"1": cfg_now["default_view"]}

    https_enabled = bool(_HTTPS_SERVER_STATE.get("enabled"))
    https_port = int(_HTTPS_SERVER_STATE.get("port") or 5443)
    return jsonify({
        "app_version": file_service.APP_VERSION,
        "local_ip": local_ip,
        "network_url": f"http://{local_ip}:5005",
        "https_enabled": https_enabled,
        "https_port": https_port,
        "https_url": f"https://{local_ip}:{https_port}" if https_enabled else "",
        "mobile_setup_url": f"http://{local_ip}:5005/api/mobile-setup" if https_enabled else "",
        "onedrive_info": od_info,
        "git_info": git_info,
        "saved_paths": saved_paths,
        "all_drives": all_drives,
        "network_paths": network_paths,
        "locations": locations,
        "search_history": search_history,
        "saved_searches": saved_searches,
        "email_client": file_service.get_email_client(),
        "cover_rotate_sec": file_service.get_cover_rotate_sec(),
        "usb_stick_dir": file_service.find_usb_stick_data_dir(),
        "usb_drives": file_service.list_usb_drives(),
        "seven_folder_options": file_service.get_seven_folder_options(),
        "default_view": cfg_now.get("default_view"),
        "view_presets": view_presets,
        "background_tray_enabled": bool(_DESKTOP_TRAY_STATE.get("enabled")),
        "desktop_window_visible": bool(_DESKTOP_TRAY_STATE.get("window_visible")),
    })

@app.route("/api/network-paths", methods=["GET"])
def get_network_paths_route():
    return jsonify({"network_paths": file_service.get_network_paths()})

@app.route("/api/add-network-path", methods=["POST"])
def add_network_path_route():
    data = request.get_json() or {}
    path = data.get("path", "")
    name = data.get("name", "")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    res = file_service.add_network_path(path, name)
    return jsonify(res)

@app.route("/api/delete-network-path", methods=["POST"])
def delete_network_path_route():
    data = request.get_json() or {}
    path_id = data.get("id") or data.get("path")
    if not path_id:
        return jsonify({"error": "ID fehlt"}), 400
    res = file_service.remove_network_path(path_id)
    return jsonify(res)

@app.route("/api/saved-paths", methods=["GET"])
def get_saved_paths_route():
    return jsonify({"saved_paths": file_service.get_saved_paths()})

@app.route("/api/save-path", methods=["POST"])
def save_path_route():
    data = request.get_json() or {}
    name = data.get("name", "")
    path = data.get("path", "")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    res = file_service.add_saved_path(name, path)
    return jsonify(res)

@app.route("/api/delete-saved-path", methods=["POST"])
def delete_saved_path_route():
    data = request.get_json() or {}
    path_id = data.get("id") or data.get("path")
    if not path_id:
        return jsonify({"error": "ID fehlt"}), 400
    res = file_service.remove_saved_path(path_id)
    return jsonify(res)

@app.route("/api/search-history", methods=["GET"])
def get_search_history_route():
    return jsonify({
        "search_history": file_service.get_search_history(),
        "saved_searches": file_service.get_saved_searches()
    })

@app.route("/api/delete-search-history", methods=["POST"])
def delete_search_history_route():
    data = request.get_json() or {}
    item_id = data.get("id")
    clear_all = bool(data.get("clear_all", False))
    res = file_service.remove_search_history(item_id=item_id, clear_all=clear_all)
    return jsonify(res)

@app.route("/api/save-search", methods=["POST"])
def save_search_route():
    data = request.get_json() or {}
    query = data.get("query", "")
    category = data.get("category", "all")
    name = data.get("name", "")
    directory = data.get("directory", "")
    scope = data.get("scope", "")
    res = file_service.add_saved_search(query=query, category=category, name=name, directory=directory, scope=scope)
    return jsonify(res)

@app.route("/api/delete-saved-search", methods=["POST"])
def delete_saved_search_route():
    data = request.get_json() or {}
    search_id = data.get("id") or data.get("query")
    if not search_id:
        return jsonify({"error": "ID fehlt"}), 400
    res = file_service.remove_saved_search(search_id)
    return jsonify(res)

@app.route("/api/save-onedrive-paths", methods=["POST"])
def save_onedrive_paths():
    data = request.get_json() or {}
    cfg = file_service.load_config()
    if "personal" in data:
        cfg["onedrive_personal"] = data["personal"]
    if "business" in data:
        cfg["onedrive_business"] = data["business"]
    if "icloud" in data:
        cfg["icloud_drive"] = data["icloud"]
    if "gdrive" in data or "google_drive" in data:
        cfg["google_drive"] = data.get("gdrive") or data.get("google_drive")
    file_service.save_config(cfg)
    return jsonify({"success": True, "onedrive_info": file_service.detect_onedrive_paths()})

@app.route("/api/save-gdrive-path", methods=["POST"])
def save_gdrive_path_route():
    data = request.get_json() or {}
    path = (data.get("path") or "").strip()
    cfg = file_service.load_config()
    cfg["google_drive"] = path
    file_service.save_config(cfg)
    return jsonify({"success": True, "onedrive_info": file_service.detect_onedrive_paths()})

@app.route("/api/git-info", methods=["GET"])
def git_info_route():
    return jsonify(file_service.get_git_info())

def _find_newer_local_exe(current_exe: str) -> str:
    """Sucht optional nach einer neueren lokal gebauten Datei-Suchmaschine-Pro.exe (z. B. im Projektordner)."""
    try:
        cur_abs = os.path.abspath(current_exe)
        cur_mtime = os.path.getmtime(cur_abs)
        exe_name = os.path.basename(cur_abs)
        candidates = [
            os.path.join(os.path.expanduser("~"), ".gemini", "antigravity", "scratch", "Datei-Suchmaschine", exe_name),
        ]
        try:
            repo_dir = file_service._get_git_repo_dir()
            if repo_dir:
                candidates.append(os.path.join(repo_dir, exe_name))
        except Exception:
            pass
        for cand in candidates:
            if not cand or not os.path.isfile(cand):
                continue
            cand_abs = os.path.abspath(cand)
            if os.path.normcase(cand_abs) == os.path.normcase(cur_abs):
                continue
            if os.path.getmtime(cand_abs) <= cur_mtime + 1.0:
                continue
            if os.path.getsize(cand_abs) < 5 * 1024 * 1024:
                continue
            with open(cand_abs, "rb") as fh:
                if fh.read(2) != b"MZ":
                    continue
            return cand_abs
    except Exception:
        pass
    return ""


def _ps_quote(value: str) -> str:
    return "'" + str(value or "").replace("'", "''") + "'"


def _build_clean_subprocess_env() -> dict:
    """Entfernt PyInstaller-Umgebungsvariablen (_PYI_*, _MEIPASS*), damit eine neu gestartete .exe sauber entpackt."""
    clean_env = {}
    for k, v in os.environ.items():
        ku = k.upper()
        if ku.startswith("_PYI_") or ku.startswith("_MEIPASS") or ku in ("PYTHONHOME", "PYTHONPATH", "TCL_LIBRARY", "TK_LIBRARY"):
            continue
        clean_env[k] = v
    meipass = getattr(sys, "_MEIPASS", "")
    if meipass:
        mp_norm = os.path.normcase(os.path.abspath(meipass))
        for pk in list(clean_env.keys()):
            if pk.upper() == "PATH":
                parts = []
                for p in clean_env[pk].split(os.pathsep):
                    if not p:
                        continue
                    try:
                        if os.path.normcase(os.path.abspath(p)) == mp_norm:
                            continue
                    except Exception:
                        pass
                    parts.append(p)
                clean_env[pk] = os.pathsep.join(parts)
    return clean_env


def _spawn_clean_restart(delay_sec: float = 0.35, keep_headless=None, sync_newer_local_exe: bool = False):
    """Beendet den aktuellen Prozess sauber und startet die App (inkl. Desktop-Fenster) automatisch neu."""
    import subprocess
    import tempfile

    if keep_headless is None:
        keep_headless = ("--no-browser" in sys.argv)
    is_frozen = bool(getattr(sys, "frozen", False))
    cur_pid = os.getpid()
    parent_pid = os.getppid() if is_frozen else 0
    clean_env = _build_clean_subprocess_env()

    def _do_restart():
        import time
        time.sleep(delay_sec)
        try:
            if os.name == "nt":
                # WICHTIG: CREATE_NO_WINDOW (0x08000000) NICHT mit DETACHED_PROCESS kombinieren,
                # und stdin/stdout/stderr explizit auf DEVNULL setzen (sonst können Subprozesse in GUI-EXEs blockieren!).
                flags = 0x08000000 | 0x00000200  # CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
                ps_fd, ps_path = tempfile.mkstemp(prefix="suchmaschine_restart_", suffix=".ps1")
                os.close(ps_fd)
                if is_frozen:
                    target_exe = os.path.abspath(sys.executable)
                    cwd = os.path.dirname(target_exe)
                    exe_proc_name = os.path.splitext(os.path.basename(target_exe))[0]
                    src_exe = _find_newer_local_exe(target_exe) if sync_newer_local_exe else ""
                    launch_cmd = (
                        f"Start-Process -FilePath $target -ArgumentList '--no-browser' -WorkingDirectory $cwd -WindowStyle Hidden"
                        if keep_headless
                        else f"Start-Process -FilePath $target -WorkingDirectory $cwd"
                    )
                    ps_lines = [
                        "$ErrorActionPreference = 'SilentlyContinue'",
                        "Get-ChildItem Env: | Where-Object { $_.Name -like '_PYI_*' -or $_.Name -like '_MEIPASS*' } | ForEach-Object { Remove-Item \"Env:$($_.Name)\" -ErrorAction SilentlyContinue }",
                        f"$childPid = {int(cur_pid)}",
                        f"$parentPid = {int(parent_pid)}",
                        f"$exeName = {_ps_quote(exe_proc_name)}",
                        f"$target = {_ps_quote(target_exe)}",
                        f"$src = {_ps_quote(src_exe)}",
                        f"$cwd = {_ps_quote(cwd)}",
                        "for ($i = 0; $i -lt 40; $i++) {",
                        "  Start-Sleep -Milliseconds 200",
                        "  if (-not (Get-Process -Id $childPid -ErrorAction SilentlyContinue)) { break }",
                        "}",
                        "if ($parentPid -gt 0) {",
                        "  for ($i = 0; $i -lt 30; $i++) {",
                        "    $p = Get-Process -Id $parentPid -ErrorAction SilentlyContinue",
                        "    if (-not $p -or $p.ProcessName -ne $exeName) { break }",
                        "    Start-Sleep -Milliseconds 200",
                        "  }",
                        "}",
                        "if ($src -and (Test-Path -LiteralPath $src)) {",
                        "  for ($i = 0; $i -lt 10; $i++) {",
                        "    try { Copy-Item -LiteralPath $src -Destination $target -Force -ErrorAction Stop; break }",
                        "    catch { Start-Sleep -Milliseconds 250 }",
                        "  }",
                        "}",
                        launch_cmd,
                        "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
                    ]
                else:
                    script = os.path.abspath(__file__)
                    cwd = os.path.dirname(script)
                    py_exe = os.path.abspath(sys.executable)
                    arg_list = (
                        f"@({_ps_quote(script)}, '--no-browser')"
                        if keep_headless
                        else f"@({_ps_quote(script)})"
                    )
                    win_style = " -WindowStyle Hidden" if keep_headless else ""
                    ps_lines = [
                        "$ErrorActionPreference = 'SilentlyContinue'",
                        "Get-ChildItem Env: | Where-Object { $_.Name -like '_PYI_*' -or $_.Name -like '_MEIPASS*' } | ForEach-Object { Remove-Item \"Env:$($_.Name)\" -ErrorAction SilentlyContinue }",
                        f"$childPid = {int(cur_pid)}",
                        f"$pyExe = {_ps_quote(py_exe)}",
                        f"$cwd = {_ps_quote(cwd)}",
                        f"$argsList = {arg_list}",
                        "for ($i = 0; $i -lt 40; $i++) {",
                        "  Start-Sleep -Milliseconds 200",
                        "  if (-not (Get-Process -Id $childPid -ErrorAction SilentlyContinue)) { break }",
                        "}",
                        f"Start-Process -FilePath $pyExe -ArgumentList $argsList -WorkingDirectory $cwd{win_style}",
                        "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
                    ]
                # UTF-8 mit BOM (utf-8-sig), damit Windows PowerShell 5.1 auch Umlaute in Pfaden sauber liest
                with open(ps_path, "w", encoding="utf-8-sig", newline="\n") as pf:
                    pf.write("\r\n".join(ps_lines) + "\r\n")
                subprocess.Popen(
                    [
                        "powershell.exe",
                        "-NoProfile",
                        "-NonInteractive",
                        "-WindowStyle", "Hidden",
                        "-ExecutionPolicy", "Bypass",
                        "-File", ps_path,
                    ],
                    cwd=tempfile.gettempdir(),
                    env=clean_env,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=flags,
                    close_fds=True,
                )
            else:
                if is_frozen:
                    cmd = [sys.executable] + (["--no-browser"] if keep_headless else [])
                    cwd = os.path.dirname(sys.executable)
                else:
                    script = os.path.abspath(__file__)
                    cmd = [sys.executable, script] + (["--no-browser"] if keep_headless else [])
                    cwd = os.path.dirname(script)
                subprocess.Popen(cmd, cwd=cwd, env=clean_env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
        except Exception:
            pass
        _cleanup_tray_icon()
        os._exit(0)

    threading.Thread(target=_do_restart, daemon=True).start()


def _schedule_server_restart():
    _spawn_clean_restart(delay_sec=1.0, keep_headless=None, sync_newer_local_exe=False)


def _schedule_clean_exit(delay_sec=0.8):
    import threading
    def _exit_soon():
        import time
        time.sleep(delay_sec)
        _cleanup_tray_icon()
        os._exit(0)
    threading.Thread(target=_exit_soon, daemon=True).start()


@app.route("/api/git-update", methods=["POST"])
def git_update_route():
    res = file_service.git_pull_update()
    if res.get("success"):
        if res.get("already_up_to_date"):
            pass
        elif res.get("self_updating"):
            _schedule_clean_exit(0.8)
        else:
            _schedule_server_restart()
    return jsonify(res)


@app.route("/api/git-push", methods=["POST"])
def git_push_route():
    res = file_service.git_push_upload()
    return jsonify(res)


@app.route("/api/git-rollback", methods=["POST"])
def git_rollback_route():
    data = request.get_json() or {}
    commit_hash = (data.get("commit_hash") or "").strip()
    res = file_service.git_rollback_version(commit_hash)
    if res.get("success"):
        _schedule_server_restart()
    return jsonify(res)

@app.route("/api/git-set-remote", methods=["POST"])
def git_set_remote_route():
    data = request.get_json() or {}
    remote_url = data.get("remote_url", "")
    if not remote_url:
        return jsonify({"error": "Remote URL fehlt"}), 400
    res = file_service.git_set_remote(remote_url)
    return jsonify(res)

@app.route("/api/usb-drives", methods=["GET"])
def usb_drives_route():
    return jsonify({
        "drives": file_service.list_usb_drives(),
        "usb_stick_dir": file_service.find_usb_stick_data_dir(),
    })

@app.route("/api/usb-install", methods=["POST"])
def usb_install_route():
    data = request.get_json() or {}
    target_root = data.get("target_root", "")
    return jsonify(file_service.deploy_exe_to_usb(target_root))

@app.route("/api/upload-file", methods=["POST"])
def upload_file_route():
    if 'file' not in request.files:
        return jsonify({"error": "Keine Datei im Request"}), 400
    uploaded_file = request.files['file']
    if uploaded_file.filename == '':
        return jsonify({"error": "Keine Datei ausgewählt"}), 400
    target_dir = request.form.get("target_dir")
    res = file_service.save_uploaded_file(uploaded_file, target_dir)
    return jsonify(res)

_search_cancel_lock = threading.Lock()
_active_search_stop_event = None


@app.route("/api/search/cancel", methods=["POST"])
def cancel_search():
    global _active_search_stop_event
    with _search_cancel_lock:
        if _active_search_stop_event is not None:
            _active_search_stop_event.set()
    return jsonify({"cancelled": True})


@app.route("/api/search", methods=["POST"])
def search():
    global _active_search_stop_event
    my_stop_event = threading.Event()
    with _search_cancel_lock:
        if _active_search_stop_event is not None:
            _active_search_stop_event.set()
        _active_search_stop_event = my_stop_event

    data = request.get_json() or {}
    directory = data.get("directory", "THIS_PC")
    query = data.get("query", "")
    category = data.get("category", "all")
    custom_exts = data.get("extensions", "")
    only_onedrive = data.get("only_onedrive", False)
    
    # Parse sizes (bytes, human text e.g. '500 KB' / '1 MB', or legacy MB numbers)
    min_bytes = file_service.parse_size_to_bytes(data.get("min_size_bytes"), default_unit="bytes")
    if min_bytes is None and data.get("min_size_text") not in (None, ""):
        min_bytes = file_service.parse_size_to_bytes(data.get("min_size_text"), default_unit="kb")
    if min_bytes is None and data.get("min_size_mb") not in (None, ""):
        min_bytes = file_service.parse_size_to_bytes(data.get("min_size_mb"), default_unit="mb")

    max_bytes = file_service.parse_size_to_bytes(data.get("max_size_bytes"), default_unit="bytes")
    if max_bytes is None and data.get("max_size_text") not in (None, ""):
        max_bytes = file_service.parse_size_to_bytes(data.get("max_size_text"), default_unit="mb")
    if max_bytes is None and data.get("max_size_mb") not in (None, ""):
        max_bytes = file_service.parse_size_to_bytes(data.get("max_size_mb"), default_unit="mb")

    # Date filter (ISO oder TT.MM.JJJJ)
    mod_after_ts = file_service.parse_filter_datetime(data.get("modified_after"), end_of_day=False)
    mod_before_ts = file_service.parse_filter_datetime(data.get("modified_before"), end_of_day=True)

    max_results = int(data.get("max_results", 3000))

    import time
    start_t = time.time()
    results = file_service.fast_search(
        root_dir=directory,
        query=query,
        category=category,
        custom_extensions=custom_exts,
        min_size_bytes=min_bytes,
        max_size_bytes=max_bytes,
        modified_after_ts=mod_after_ts,
        modified_before_ts=mod_before_ts,
        only_onedrive=only_onedrive,
        max_results=max_results,
        stop_event=my_stop_event,
    )
    if my_stop_event.is_set():
        return jsonify({"cancelled": True, "count": 0, "results": []})
    elapsed = round(time.time() - start_t, 3)

    total_bytes = sum(f["size"] for f in results)
    is_remote = _is_remote_request()
    if not is_remote and query and query.strip():
        search_scope = (data.get("scope") or ("onedrive" if only_onedrive else "")).strip().lower()
        search_history = file_service.add_search_history(
            query.strip(),
            category,
            directory=str(directory or ""),
            scope=search_scope,
        )
    else:
        search_history = [] if is_remote else file_service.get_search_history()

    return jsonify({
        "count": len(results),
        "max_results": max_results,
        "truncated": bool(len(results) >= max_results),
        "total_bytes": total_bytes,
        "total_size_formatted": file_service.format_size(total_bytes),
        "elapsed_seconds": elapsed,
        "results": results,
        "search_history": search_history,
        "saved_searches": [] if is_remote else file_service.get_saved_searches()
    })

@app.route("/api/find-duplicates", methods=["POST"])
def find_duplicates_route():
    data = request.get_json() or {}
    files = data.get("files")
    directory = data.get("directory")
    mode = (data.get("mode") or "hash").strip().lower()
    if mode not in ("hash", "same_name"):
        mode = "hash"

    if files and isinstance(files, list) and len(files) > 0:
        target = files
    elif directory and os.path.exists(directory):
        target = directory
    else:
        return jsonify({"error": "Keine Dateien oder ungültiger Pfad angegeben"}), 400

    report = file_service.find_duplicates(target, mode=mode)
    return jsonify(report)

@app.route("/api/delete-files", methods=["POST"])
def delete_files_route():
    data = request.get_json() or {}
    paths = data.get("paths", [])
    if not paths:
        return jsonify({"error": "Keine Pfade angegeben"}), 400
    res = file_service.delete_to_trash(paths)
    return jsonify(res)

@app.route("/api/rename-file", methods=["POST"])
def rename_file_route():
    data = request.get_json() or {}
    old_path = data.get("path")
    new_name = data.get("new_name")
    if not old_path or not new_name:
        return jsonify({"error": "Pfad oder neuer Name fehlt"}), 400
    res = file_service.rename_single_file(old_path, new_name)
    return jsonify(res)

@app.route("/api/batch-rename-preview", methods=["POST"])
def batch_rename_preview_route():
    data = request.get_json() or {}
    files = data.get("files", [])
    rule_type = data.get("rule_type", "replace")
    params = data.get("params", {})
    if not files:
        return jsonify({"error": "Keine Dateien ausgewählt"}), 400
    preview = file_service.batch_rename_preview(files, rule_type, params)
    return jsonify({"preview": preview})

@app.route("/api/batch-rename-execute", methods=["POST"])
def batch_rename_execute_route():
    data = request.get_json() or {}
    preview_items = data.get("preview", [])
    if not preview_items:
        return jsonify({"error": "Keine Vorschau übermittelt"}), 400
    res = file_service.execute_batch_rename(preview_items)
    return jsonify(res)

@app.route("/api/open-file", methods=["POST"])
def open_file_route():
    data = request.get_json() or {}
    path = data.get("path")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    # Auf Remote-Geräten (iPhone / iPad / WLAN-Browser) NICHT auf dem Windows-PC öffnen!
    if _is_remote_request() and not data.get("force_pc"):
        if not os.path.exists(path):
            return jsonify({"success": False, "error": "Datei nicht gefunden"}), 404
        enc = urllib.parse.quote(path, safe="")
        return jsonify({
            "success": True,
            "remote_open": True,
            "view_url": f"/api/view-file?path={enc}",
            "download_url": f"/api/download?path={enc}",
            "message": "Datei wird direkt auf diesem Gerät geöffnet…",
        })
    res = file_service.open_file_in_system(path)
    return jsonify(res)

@app.route("/api/open-folder", methods=["POST"])
def open_folder_route():
    data = request.get_json() or {}
    path = data.get("path")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    if _is_remote_request() and not data.get("force_pc"):
        folder = path if os.path.isdir(path) else os.path.dirname(path)
        return jsonify({
            "success": True,
            "remote_folder": True,
            "folder": folder,
            "message": "Ordner wird direkt auf diesem Gerät geöffnet…",
        })
    res = file_service.open_folder_and_select(path)
    return jsonify(res)

@app.route("/api/open-with", methods=["POST"])
def open_with_route():
    data = request.get_json() or {}
    path = data.get("path")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    res = file_service.open_with_dialog(path)
    return jsonify(res)

@app.route("/api/edit-file", methods=["POST"])
def edit_file_route():
    data = request.get_json() or {}
    path = data.get("path")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    res = file_service.edit_file_in_system(path)
    return jsonify(res)

@app.route("/api/save-file", methods=["POST"])
def save_file_route():
    data = request.get_json() or {}
    path = data.get("path")
    content = data.get("content", "")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    res = file_service.save_text_file(path, content)
    return jsonify(res)

@app.route("/api/open-windows-settings", methods=["POST"])
def open_windows_settings_route():
    res = file_service.open_default_apps_settings()
    return jsonify(res)

@app.route("/api/print-file", methods=["POST"])
def print_file_route():
    data = request.get_json() or {}
    path = data.get("path")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    res = file_service.print_file_in_windows(path)
    return jsonify(res)

@app.route("/api/copy-teams", methods=["POST"])
def copy_teams_route():
    data = request.get_json() or {}
    path = data.get("path")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
    res = file_service.copy_file_for_teams(path)
    return jsonify(res)

@app.route("/api/set-email-client", methods=["POST"])
def set_email_client_route():
    data = request.get_json() or {}
    client = data.get("client", "thunderbird")
    res = file_service.set_email_client(client)
    return jsonify(res)

@app.route("/api/set-cover-rotate-sec", methods=["POST"])
def set_cover_rotate_sec_route():
    data = request.get_json() or {}
    sec = data.get("seconds", data.get("cover_rotate_sec", 7))
    res = file_service.set_cover_rotate_sec(sec)
    return jsonify(res)

@app.route("/api/send-email", methods=["POST"])
def send_email_route():
    try:
        data = request.get_json() or {}
        path = data.get("path")
        recipient = data.get("recipient", "")
        client = data.get("client")
        if not path:
            return jsonify({"success": False, "error": "Pfad fehlt"}), 400
        res = file_service.send_file_via_email(path, recipient, client=client)
        return jsonify(res)
    except Exception as e:
        return jsonify({"success": False, "error": f"Interner Fehler beim E-Mail-Versand: {str(e)}"}), 500

_OFFICE_TOKEN_MAP = {}
_OFFICE_PATH_TO_TOKEN = {}
_OFFICE_TOKEN_LOCK = threading.Lock()
_OFFICE_MIMES = {
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
    ".xls": "application/vnd.ms-excel",
    ".ods": "application/vnd.oasis.opendocument.spreadsheet",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".rtf": "application/rtf",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".ppt": "application/vnd.ms-powerpoint",
}


def _register_office_token(path: str) -> str:
    """Registriert einen sauberen, kurzen Token für Microsoft Office URI-Schemes (ms-excel:/ms-word:) ohne Query-Parameter."""
    import secrets
    norm = os.path.normpath(path)
    with _OFFICE_TOKEN_LOCK:
        existing = _OFFICE_PATH_TO_TOKEN.get(norm)
        if existing and _OFFICE_TOKEN_MAP.get(existing) == norm:
            return existing
        token = secrets.token_hex(8)
        _OFFICE_TOKEN_MAP[token] = norm
        _OFFICE_PATH_TO_TOKEN[norm] = token
        while len(_OFFICE_TOKEN_MAP) > 300:
            old_tok = next(iter(_OFFICE_TOKEN_MAP))
            old_p = _OFFICE_TOKEN_MAP.pop(old_tok, None)
            if old_p and _OFFICE_PATH_TO_TOKEN.get(old_p) == old_tok:
                _OFFICE_PATH_TO_TOKEN.pop(old_p, None)
        return token


def _build_office_rel_url(path: str) -> str:
    if not path or not os.path.exists(path) or os.path.isdir(path):
        return ""
    ext = os.path.splitext(path)[1].lower()
    if ext not in _OFFICE_MIMES:
        return ""
    tok = _register_office_token(path)
    fn_enc = urllib.parse.quote(os.path.basename(path), safe=".-_()")
    return f"/api/office/{tok}/{fn_enc}"


@app.route("/api/office-link", methods=["POST"])
def api_office_link():
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    rel = _build_office_rel_url(path)
    if not rel:
        return jsonify({"success": False, "error": "Keine unterstützte Office-Datei"}), 400
    ext = os.path.splitext(path)[1].lower()
    scheme = (
        "ms-excel" if ext in (".xlsx", ".xlsm", ".xls", ".ods")
        else ("ms-word" if ext in (".docx", ".doc", ".rtf") else "ms-powerpoint")
    )
    local_ip = file_service.get_local_ip() or "127.0.0.1"
    https_enabled = bool(_HTTPS_SERVER_STATE.get("enabled"))
    https_port = int(_HTTPS_SERVER_STATE.get("port") or 5443)
    base_url = f"https://{local_ip}:{https_port}" if https_enabled else request.host_url.rstrip("/")
    full_url = base_url + rel
    return jsonify({
        "success": True,
        "scheme": scheme,
        "office_url": rel,
        "full_url": full_url,
        "uri": f"{scheme}:ofv|u|{full_url}",
    })


_OFFICE_REQ_LOG = []


def _log_office_req(status_code: int, note: str = ""):
    from datetime import datetime
    entry = {
        "ts": datetime.now().strftime("%H:%M:%S"),
        "method": request.method,
        "path": request.path,
        "status": int(status_code),
        "ua": (request.headers.get("User-Agent") or "")[:90],
        "depth": request.headers.get("Depth") or "",
        "note": note,
    }
    with _OFFICE_TOKEN_LOCK:
        _OFFICE_REQ_LOG.append(entry)
        if len(_OFFICE_REQ_LOG) > 40:
            del _OFFICE_REQ_LOG[:-40]


@app.route("/api/office-log", methods=["GET"])
def api_office_log():
    with _OFFICE_TOKEN_LOCK:
        return jsonify({"entries": list(_OFFICE_REQ_LOG)})


def _office_etag_and_date(path: str):
    from email.utils import formatdate
    try:
        st = os.stat(path)
        fsize = int(st.st_size)
        mtime = float(st.st_mtime)
    except Exception:
        fsize = 0
        mtime = 0.0
    etag = f'"{fsize:x}-{int(mtime):x}"'
    last_mod = formatdate(mtime or None, usegmt=True)
    return fsize, etag, last_mod


def _apply_webdav_headers(resp, is_collection: bool = False):
    resp.headers["DAV"] = "1, 2"
    resp.headers["MS-Author-Via"] = "DAV"
    resp.headers["Allow"] = "OPTIONS, GET, HEAD, PROPFIND"
    resp.headers["Public"] = "OPTIONS, GET, HEAD, PROPFIND"
    resp.headers["Accept-Ranges"] = "bytes"
    resp.headers["Cache-Control"] = "private, max-age=60"
    if not is_collection:
        resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


def _build_propfind_xml(href: str, display_name: str, is_collection: bool, fsize: int = 0, mime: str = "", etag: str = "", last_mod: str = "") -> str:
    from html import escape as _he
    if is_collection:
        return (
            f"<D:response>"
            f"<D:href>{_he(href)}</D:href>"
            f"<D:propstat><D:prop>"
            f"<D:displayname>{_he(display_name)}</D:displayname>"
            f"<D:resourcetype><D:collection/></D:resourcetype>"
            f"<D:getlastmodified>{_he(last_mod)}</D:getlastmodified>"
            f"</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>"
            f"</D:response>"
        )
    return (
        f"<D:response>"
        f"<D:href>{_he(href)}</D:href>"
        f"<D:propstat><D:prop>"
        f"<D:displayname>{_he(display_name)}</D:displayname>"
        f"<D:resourcetype/>"
        f"<D:getcontentlength>{int(fsize)}</D:getcontentlength>"
        f"<D:getcontenttype>{_he(mime)}</D:getcontenttype>"
        f"<D:getetag>{_he(etag)}</D:getetag>"
        f"<D:getlastmodified>{_he(last_mod)}</D:getlastmodified>"
        f"</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>"
        f"</D:response>"
    )


@app.route("/api/office/", methods=["OPTIONS", "PROPFIND", "HEAD", "GET"])
@app.route("/api/office", methods=["OPTIONS", "PROPFIND", "HEAD", "GET"])
def api_office_root():
    from email.utils import formatdate
    now_http = formatdate(None, usegmt=True)
    if request.method == "OPTIONS":
        resp = app.response_class("", status=200)
        resp.headers["Content-Length"] = "0"
        _apply_webdav_headers(resp, is_collection=True)
        _log_office_req(200, "root-options")
        return resp
    if request.method == "PROPFIND":
        body = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<D:multistatus xmlns:D="DAV:">'
            + _build_propfind_xml("/api/office/", "office", is_collection=True, last_mod=now_http)
            + "</D:multistatus>"
        )
        resp = app.response_class(body, status=207, mimetype="application/xml; charset=utf-8")
        _apply_webdav_headers(resp, is_collection=True)
        _log_office_req(207, "root-propfind")
        return resp
    resp = app.response_class("", status=200)
    _apply_webdav_headers(resp, is_collection=True)
    _log_office_req(200, "root-other")
    return resp


@app.route("/api/office/<token>/", methods=["OPTIONS", "PROPFIND", "HEAD", "GET"])
@app.route("/api/office/<token>", methods=["OPTIONS", "PROPFIND", "HEAD", "GET"])
def api_office_token_dir(token):
    """Elternordner-Antwort für Microsoft Excel/Word WebDAV-Handshake (OPTIONS / PROPFIND auf /api/office/<token>/)."""
    with _OFFICE_TOKEN_LOCK:
        path = _OFFICE_TOKEN_MAP.get(token)
    if not path or not os.path.exists(path) or os.path.isdir(path):
        _log_office_req(404, "dir-missing")
        return abort(404, "File not found")
    fsize, etag, last_mod = _office_etag_and_date(path)
    if request.method == "OPTIONS":
        resp = app.response_class("", status=200)
        resp.headers["Content-Length"] = "0"
        _apply_webdav_headers(resp, is_collection=True)
        _log_office_req(200, "dir-options")
        return resp
    if request.method == "PROPFIND":
        depth = (request.headers.get("Depth") or "0").strip()
        items = [_build_propfind_xml(f"/api/office/{token}/", token, is_collection=True, last_mod=last_mod)]
        if depth != "0":
            ext = os.path.splitext(path)[1].lower()
            mime = _OFFICE_MIMES.get(ext, "application/octet-stream")
            fname = os.path.basename(path)
            fn_enc = urllib.parse.quote(fname, safe=".-_()")
            items.append(_build_propfind_xml(f"/api/office/{token}/{fn_enc}", fname, False, fsize, mime, etag, last_mod))
        body = '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">' + "".join(items) + "</D:multistatus>"
        resp = app.response_class(body, status=207, mimetype="application/xml; charset=utf-8")
        _apply_webdav_headers(resp, is_collection=True)
        _log_office_req(207, f"dir-propfind-d{depth}")
        return resp
    resp = app.response_class("", status=200)
    _apply_webdav_headers(resp, is_collection=True)
    _log_office_req(200, "dir-head-get")
    return resp


@app.route("/api/office/<token>/<path:req_filename>", methods=["GET", "HEAD", "OPTIONS", "PROPFIND"])
def api_office_file(token, req_filename):
    """Liefert Excel/Word/PowerPoint ohne Query-Parameter mit vollem WebDAV-Handshake (OPTIONS/PROPFIND/HEAD/GET) für Microsoft Excel/Word auf iOS."""
    with _OFFICE_TOKEN_LOCK:
        path = _OFFICE_TOKEN_MAP.get(token)
    if not path or not os.path.exists(path) or os.path.isdir(path):
        _log_office_req(404, "file-missing")
        return abort(404, "File not found")
    ext = os.path.splitext(path)[1].lower()
    mime = _OFFICE_MIMES.get(ext, "application/octet-stream")
    filename = os.path.basename(path)
    fsize, etag, last_mod = _office_etag_and_date(path)

    if request.method == "OPTIONS":
        resp = app.response_class("", status=200)
        resp.headers["Content-Length"] = "0"
        _apply_webdav_headers(resp, is_collection=False)
        _log_office_req(200, "file-options")
        return resp

    if request.method == "PROPFIND":
        body = (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<D:multistatus xmlns:D="DAV:">'
            + _build_propfind_xml(request.path, filename, False, fsize, mime, etag, last_mod)
            + "</D:multistatus>"
        )
        resp = app.response_class(body, status=207, mimetype="application/xml; charset=utf-8")
        _apply_webdav_headers(resp, is_collection=False)
        _log_office_req(207, "file-propfind")
        return resp

    if request.method == "HEAD":
        resp = app.response_class("", status=200, mimetype=mime)
        resp.headers["Content-Length"] = str(fsize)
        resp.headers["ETag"] = etag
        resp.headers["Last-Modified"] = last_mod
        resp.headers["Content-Disposition"] = f'inline; filename="{filename.encode("ascii", "ignore").decode("ascii") or "document" + ext}"'
        _apply_webdav_headers(resp, is_collection=False)
        _log_office_req(200, f"file-head-{fsize}")
        return resp

    resp = send_file(path, mimetype=mime, as_attachment=False, download_name=filename, conditional=True)
    resp.headers["ETag"] = etag
    resp.headers["Last-Modified"] = last_mod
    _apply_webdav_headers(resp, is_collection=False)
    _log_office_req(resp.status_code, f"file-get-{fsize}")
    return resp


@app.route("/api/download", methods=["GET"])
def download_file_route():
    path = request.args.get("path")
    if not path or not os.path.exists(path):
        return abort(404, "File not found")
    filename = os.path.basename(path)
    ext = os.path.splitext(path)[1].lower()
    # Echte Office-MIME-Types senden, damit iOS Safari & Chrome unter „Öffnen in…“ sofort Excel/Word/PowerPoint anbieten!
    # Für PDF bleibt application/octet-stream + attachment, damit Safari nicht die App verlässt.
    exact_dl_mimes = {
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
        ".xls": "application/vnd.ms-excel",
        ".ods": "application/vnd.oasis.opendocument.spreadsheet",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".doc": "application/msword",
        ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".ppt": "application/vnd.ms-powerpoint",
        ".rtf": "application/rtf",
        ".epub": "application/epub+zip",
    }
    resp = send_file(
        path,
        mimetype=exact_dl_mimes.get(ext, "application/octet-stream"),
        as_attachment=True,
        download_name=filename,
    )
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Cache-Control"] = "private, max-age=0"
    return resp


@app.route("/api/view-file", methods=["GET"])
def view_file_route():
    """Sendet eine Datei inline für direkte Anzeige auf iPhone/iPad/Browser (PDF, Bilder, Office-QuickLook, Audio, Video, Text)."""
    path = request.args.get("path")
    if not path or not os.path.exists(path) or os.path.isdir(path):
        return abort(404, "File not found")
    ext = os.path.splitext(path)[1].lower()
    filename = os.path.basename(path)
    inline_mimes = {
        ".pdf": "application/pdf",
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".jfif": "image/jpeg", ".png": "image/png",
        ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml",
        ".bmp": "image/bmp", ".heic": "image/heic", ".ico": "image/x-icon",
        ".txt": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8",
        ".md": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8",
        ".json": "application/json; charset=utf-8", ".xml": "application/xml; charset=utf-8",
        ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
        ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
        ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
        ".aac": "audio/aac", ".ogg": "audio/ogg", ".flac": "audio/flac",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".doc": "application/msword",
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xls": "application/vnd.ms-excel",
        ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
        ".ods": "application/vnd.oasis.opendocument.spreadsheet",
        ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".ppt": "application/vnd.ms-powerpoint",
        ".rtf": "application/rtf",
        ".epub": "application/epub+zip",
    }
    mime = inline_mimes.get(ext)
    if mime:
        resp = send_file(path, mimetype=mime, as_attachment=False, download_name=filename, conditional=True)
        resp.headers["Cache-Control"] = "private, max-age=30"
        return resp
    guessed, _ = mimetypes.guess_type(path)
    resp = send_file(path, mimetype=guessed or "application/octet-stream", as_attachment=True, download_name=filename)
    resp.headers["Cache-Control"] = "private, max-age=0"
    return resp


@app.route("/api/file/<path:req_filename>", methods=["GET"])
def quicklook_file_route(req_filename):
    """Sendet eine Datei unter ihrem echten Dateinamen inline für iOS SFSafariViewController QuickLook + Teilen-Menü.
    Für Binärdateien ohne QuickLook-Unterstützung wird im Standalone-Modus eine klare HTML-Übergabeseite statt
    eines leeren weißen Bildschirms geliefert."""
    from html import escape as _html_escape
    from urllib.parse import quote as _url_quote

    path = request.args.get("path")
    standalone = request.args.get("standalone") in ("1", "true", "yes")
    if not path or not os.path.exists(path) or os.path.isdir(path):
        return abort(404, "File not found")
    ext = os.path.splitext(path)[1].lower()
    filename = os.path.basename(path)
    quicklook_mimes = {
        ".pdf": "application/pdf",
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".jfif": "image/jpeg", ".png": "image/png",
        ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml",
        ".bmp": "image/bmp", ".heic": "image/heic", ".ico": "image/x-icon",
        ".txt": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8",
        ".md": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8",
        ".json": "application/json; charset=utf-8", ".xml": "application/xml; charset=utf-8",
        ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
        ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
        ".aac": "audio/aac", ".ogg": "audio/ogg", ".flac": "audio/flac",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".doc": "application/msword",
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xls": "application/vnd.ms-excel",
        ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
        ".ods": "application/vnd.oasis.opendocument.spreadsheet",
        ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".ppt": "application/vnd.ms-powerpoint",
        ".rtf": "application/rtf",
        ".epub": "application/epub+zip",
    }
    mime = quicklook_mimes.get(ext)
    if mime:
        resp = send_file(path, mimetype=mime, as_attachment=False, download_name=filename, conditional=True)
        resp.headers["Cache-Control"] = "private, max-age=30"
        return resp
    if standalone:
        dl_url = "/api/download?path=" + _url_quote(path, safe="")
        try:
            size_bytes = os.path.getsize(path)
            size_str = f"{size_bytes / (1024 * 1024):.1f} MB" if size_bytes >= 1024 * 1024 else f"{max(1, size_bytes // 1024)} KB"
        except Exception:
            size_str = ""
        safe_name = _html_escape(filename)
        safe_ext = _html_escape((ext or "").lstrip(".").upper() or "DATEI")
        html_page = f"""<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{safe_name}</title>
<style>
  body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:24px;box-sizing:border-box}}
  .card{{max-width:400px;width:100%;background:#ffffff;border:1px solid #cbd5e1;border-radius:16px;padding:24px;text-align:center;box-shadow:0 8px 24px rgba(15,23,42,.08)}}
  .badge{{display:inline-block;padding:6px 12px;border-radius:999px;background:#eff6ff;color:#2563eb;font-weight:700;font-size:12px;margin-bottom:12px}}
  h1{{font-size:17px;margin:0 0 6px;word-break:break-word}}
  .meta{{font-size:13px;color:#64748b;margin-bottom:18px}}
  .btn{{display:block;width:100%;box-sizing:border-box;padding:13px 16px;border-radius:10px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600;font-size:15px}}
  .hint{{margin-top:14px;font-size:12.5px;line-height:1.5;color:#475569;background:#f1f5f9;border-radius:10px;padding:12px;text-align:left}}
</style></head><body>
<div class="card">
  <div class="badge">{safe_ext}</div>
  <h1>{safe_name}</h1>
  <div class="meta">{size_str}</div>
  <a class="btn" href="{dl_url}">Datei herunterladen</a>
  <div class="hint"><strong>Hinweis für iPhone Home-Bildschirm:</strong><br>Tippe unten rechts auf das <strong>Kompass-Symbol (Safari)</strong> und dann auf <em>Datei herunterladen</em>, damit iOS die Datei direkt in <em>Dateien</em> speichert. Oben links über <strong>✕</strong> kommst du zurück zur App.</div>
</div></body></html>"""
        resp = app.response_class(html_page, status=200, mimetype="text/html; charset=utf-8")
        resp.headers["Cache-Control"] = "no-store"
        return resp
    resp = send_file(path, mimetype="application/octet-stream", as_attachment=True, download_name=filename)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Cache-Control"] = "private, max-age=0"
    return resp

@app.route("/api/file-preview", methods=["GET"])
@app.route("/api/preview", methods=["GET"])
@app.route("/api/media/<path:filename>", methods=["GET", "HEAD"])
def file_preview(filename=None):
    path = request.args.get("path")
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    if not path or not os.path.exists(path):
        return abort(404, "File not found")
    # Cloud-Platzhalter (iCloud, OneDrive Online-Only, Google Drive) NIEMALS automatisch herunterladen!
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return ("Cloud-Datei (kein automatischer Download)", 423)
    
    # Check mime type
    mime_type, _ = mimetypes.guess_type(path)
    ext = os.path.splitext(path)[1].lower()

    # Image preview
    if ext in {".jpg", ".jpeg", ".jfif", ".png", ".gif", ".webp", ".avif", ".svg", ".bmp", ".ico"}:
        fb_mime = "image/avif" if ext == ".avif" else "image/jpeg"
        return send_file(path, mimetype=mime_type or fb_mime, conditional=True, max_age=3600)

    # Text / Code preview
    if ext in {".txt", ".log", ".py", ".js", ".json", ".html", ".css", ".md", ".csv", ".xml", ".yaml", ".yml", ".bat", ".ps1"}:
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                content = f.read(50000) # max 50KB for preview
            return jsonify({"type": "text", "content": content})
        except Exception as e:
            return jsonify({"type": "error", "error": str(e)})

    # PDF preview info
    if ext == ".pdf":
        return send_file(path, mimetype="application/pdf", conditional=True, max_age=3600)

    # Office-Dokumente (Excel & Word) für direkte In-App-Vorschau via SheetJS / Mammoth ausliefern
    office_mimes = {
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
        ".xls": "application/vnd.ms-excel",
        ".ods": "application/vnd.oasis.opendocument.spreadsheet",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }
    if ext in office_mimes:
        return send_file(path, mimetype=office_mimes[ext], conditional=True, max_age=3600)

    # Audio & Video streaming with HTTP Range support (max_age=3600 -> kein no-cache für iOS AVPlayer!)
    audio_mimes = {
        ".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac",
        ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg",
        ".wma": "audio/x-ms-wma", ".opus": "audio/opus",
    }
    if ext in audio_mimes:
        try:
            ss_val = float(request.args.get("ss") or 0)
        except Exception:
            ss_val = 0.0
        if ss_val > 0.5:
            return _stream_mp4_from_offset(path, ss_val, audio_mimes[ext])
        resp = send_file(path, mimetype=audio_mimes[ext], conditional=True, max_age=3600)
        resp.headers["transferMode.dlna.org"] = "Streaming"
        resp.headers["contentFeatures.dlna.org"] = _DLNA_SEEK_FEATURES
        return resp

    video_mimes = {
        ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
        ".webm": "video/webm", ".mkv": "video/x-matroska",
        ".avi": "video/x-msvideo", ".wmv": "video/x-ms-wmv",
        ".flv": "video/x-flv", ".mpg": "video/mpeg", ".mpeg": "video/mpeg",
        ".vob": "video/mpeg", ".ts": "video/mp2t", ".m2ts": "video/mp2t", ".3gp": "video/3gpp",
    }
    if ext in video_mimes:
        try:
            ss_val = float(request.args.get("ss") or 0)
        except Exception:
            ss_val = 0.0
        if ss_val > 0.5:
            return _stream_mp4_from_offset(path, ss_val, video_mimes[ext])
        resp = send_file(path, mimetype=video_mimes[ext], conditional=True, max_age=3600)
        resp.headers["transferMode.dlna.org"] = "Streaming"
        resp.headers["contentFeatures.dlna.org"] = _DLNA_SEEK_FEATURES
        return resp

    # Binary/Other: return file stats
    stat = os.stat(path)
    return jsonify({
        "type": "binary",
        "name": os.path.basename(path),
        "size": file_service.format_size(stat.st_size),
        "mimetype": mime_type or "application/octet-stream"
    })


_FFMPEG_CACHE = {"checked": False, "exe": "", "vcodec": "", "acodec": ""}
_VIDEO_STREAM_LOCK = threading.Lock()
_ACTIVE_VIDEO_PROCS = []
_AIRPLAY_TV_LOCK_GUARD = threading.Lock()
_AIRPLAY_TV_KEY_LOCKS = {}


def _find_ffmpeg_and_encoder():
    """Findet lokal vorhandenes ffmpeg.exe (PATH, Migros Photo Service, Plex, Standard-Ordner) und wählt schnellen H.264-Encoder."""
    if _FFMPEG_CACHE["checked"]:
        return _FFMPEG_CACHE["exe"], _FFMPEG_CACHE["vcodec"]
    import shutil
    import subprocess

    candidates = []
    which_ff = shutil.which("ffmpeg")
    if which_ff:
        candidates.append(which_ff)
    candidates.extend([
        r"C:\Program Files\Migros\Migros Photo Service\ffmpeg.exe",
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files (x86)\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\Plex\Plex Media Server\Plex Transcoder.exe",
    ])
    local_app = os.environ.get("LOCALAPPDATA", "")
    if local_app:
        candidates.append(os.path.join(local_app, "Microsoft", "WinGet", "Links", "ffmpeg.exe"))

    found_exe = ""
    found_vcodec = ""
    found_acodec = "aac"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    for cand in candidates:
        if not cand or not os.path.isfile(cand):
            continue
        try:
            res = subprocess.run(
                [cand, "-hide_banner", "-encoders"],
                capture_output=True,
                text=True,
                timeout=4,
                creationflags=flags,
            )
            out = (res.stdout or "") + "\n" + (res.stderr or "")
            for enc in ("libx264", "h264_mf", "libopenh264"):
                if f" {enc} " in out or f" {enc}\n" in out:
                    found_exe = cand
                    found_vcodec = enc
                    break
            if found_exe:
                found_acodec = "aac_mf" if (" aac_mf " in out or " aac_mf\n" in out) else "aac"
                break
        except Exception:
            continue

    _FFMPEG_CACHE["checked"] = True
    _FFMPEG_CACHE["exe"] = found_exe
    _FFMPEG_CACHE["vcodec"] = found_vcodec
    _FFMPEG_CACHE["acodec"] = found_acodec
    return found_exe, found_vcodec


def _kill_active_video_procs():
    with _VIDEO_STREAM_LOCK:
        procs = list(_ACTIVE_VIDEO_PROCS)
        _ACTIVE_VIDEO_PROCS.clear()
    for pr in procs:
        try:
            if pr.poll() is None:
                pr.kill()
        except Exception:
            pass


_VIDEO_PROBE_CACHE = {}


def _probe_video_streams(path: str):
    """Liest blitzschnell Video-/Audio-Codec & Dauer per ffmpeg -i (ohne Cloud-Download!)."""
    import re
    import subprocess

    try:
        st = os.stat(path, follow_symlinks=False)
        cache_key = (os.path.normcase(os.path.abspath(path)), st.st_size, int(st.st_mtime))
    except Exception:
        cache_key = None

    if cache_key and cache_key in _VIDEO_PROBE_CACHE:
        return dict(_VIDEO_PROBE_CACHE[cache_key])

    ff_exe, vcodec_enc = _find_ffmpeg_and_encoder()
    ext = os.path.splitext(path)[1].lower()
    always_transcode_exts = {".avi", ".wmv", ".flv", ".mpg", ".mpeg", ".vob", ".ts", ".m2ts", ".3gp"}
    info = {
        "has_ffmpeg": bool(ff_exe and vcodec_enc),
        "vcodec": "",
        "acodec": "",
        "audio_map": "0:a:0?",
        "duration": 0.0,
        "needs_transcode": ext in always_transcode_exts,
        "video_copy_ok": False,
        "reason": "container" if ext in always_transcode_exts else "",
    }
    if not ff_exe:
        return info

    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        res = subprocess.run(
            [ff_exe, "-hide_banner", "-i", path],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=12,
            creationflags=flags,
        )
        txt = (res.stderr or "") + "\n" + (res.stdout or "")
        m_dur = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", txt)
        if m_dur:
            info["duration"] = int(m_dur.group(1)) * 3600 + int(m_dur.group(2)) * 60 + float(m_dur.group(3))

        m_v = re.search(r"Stream\s+#\d+:\d+[^:]*:\s*Video:\s*([a-zA-Z0-9_]+)(.*)", txt)
        v_line = ""
        if m_v:
            info["vcodec"] = m_v.group(1).lower()
            v_line = (m_v.group(2) or "").lower()

        audio_streams = []
        for m_a in re.finditer(r"Stream\s+#(\d+:\d+)(?:\(([^)]+)\))?[^:]*:\s*Audio:\s*([a-zA-Z0-9_]+)", txt):
            audio_streams.append((m_a.group(1), (m_a.group(2) or "").lower(), m_a.group(3).lower()))
        if audio_streams:
            # Deutsch bevorzugen (z. B. GERMAN.DL MKVs), sonst erste Tonspur
            chosen = next((s for s in audio_streams if s[1] in ("ger", "deu", "de")), audio_streams[0])
            info["audio_map"] = chosen[0]
            info["acodec"] = chosen[2]

        vc = info["vcodec"]
        ac = info["acodec"]
        is_10bit = ("10le" in v_line or "10be" in v_line or "high 10" in v_line)
        native_v = {"h264", "vp8", "vp9", "av1"}
        native_a = {"", "aac", "mp3", "opus", "vorbis", "flac"}
        info["video_copy_ok"] = (vc == "h264" and not is_10bit)
        if ext in always_transcode_exts:
            info["needs_transcode"] = True
            info["reason"] = "container"
        elif vc and (vc not in native_v or is_10bit):
            info["needs_transcode"] = True
            info["reason"] = f"video:{vc}{'-10bit' if is_10bit else ''}"
        elif ac and ac not in native_a:
            # Z. B. Dolby Digital AC3 / E-AC3 / DTS in MKV -> Chromium spielt sonst ohne Ton!
            info["needs_transcode"] = True
            info["reason"] = f"audio:{ac}"
        else:
            info["needs_transcode"] = False
    except Exception:
        pass

    if cache_key:
        if len(_VIDEO_PROBE_CACHE) > 256:
            _VIDEO_PROBE_CACHE.clear()
        _VIDEO_PROBE_CACHE[cache_key] = dict(info)
    return info


@app.route("/api/video-probe", methods=["GET"])
def api_video_probe():
    path = (request.args.get("path") or "").strip()
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    if not path or not os.path.isfile(path):
        return jsonify({"success": False}), 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return jsonify({"success": False, "is_cloud_placeholder": True}), 423
    info = _probe_video_streams(path)
    info["success"] = True
    return jsonify(info)


@app.route("/api/video-stream", methods=["GET"])
def api_video_stream():
    """Live-Streaming/Remux für AVI/WMV/FLV/MPG sowie MKV mit AC3/E-AC3/DTS-Ton (H.264 per -c:v copy + AAC-Ton!)."""
    import subprocess
    from flask import Response, stream_with_context

    path = (request.args.get("path") or "").strip()
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    try:
        start_sec = max(0.0, float(request.args.get("start") or 0.0))
    except Exception:
        start_sec = 0.0

    if not path or not os.path.isfile(path):
        return abort(404, "Video not found")
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return ("Cloud-Datei (kein automatischer Download)", 423)

    ff_exe, vcodec = _find_ffmpeg_and_encoder()
    if not ff_exe or not vcodec:
        return ("FFmpeg für Live-Transcoding nicht gefunden", 501)

    probe = _probe_video_streams(path)
    _kill_active_video_procs()

    cmd = [ff_exe, "-hide_banner", "-loglevel", "error", "-fflags", "+genpts"]
    if start_sec > 0.0:
        cmd += ["-ss", f"{start_sec:.2f}"]
    cmd += ["-i", path, "-map", "0:v:0", "-map", probe.get("audio_map") or "0:a:0?"]

    if probe.get("video_copy_ok"):
        # Video ist bereits 8-Bit H.264 (z. B. MKV mit E-AC3/AC3/DTS) -> blitzschnelles Remux ohne CPU-Last, nur Ton -> AAC!
        cmd += ["-c:v", "copy"]
    else:
        cmd += ["-vf", "scale='min(1280,iw)':-2"]
        if vcodec == "libx264":
            cmd += ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "24"]
        elif vcodec == "h264_mf":
            cmd += ["-c:v", "h264_mf", "-b:v", "2200k"]
        else:
            cmd += ["-c:v", vcodec, "-b:v", "2200k"]
        cmd += ["-pix_fmt", "yuv420p"]

    cmd += [
        "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000",
        "-af", "aresample=async=1",
        "-max_muxing_queue_size", "2048",
        "-avoid_negative_ts", "make_zero",
        "-movflags", "frag_keyframe+empty_moov+default_base_moof",
        "-f", "mp4",
        "pipe:1",
    ]

    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=65536,
        creationflags=flags,
    )
    with _VIDEO_STREAM_LOCK:
        _ACTIVE_VIDEO_PROCS.append(proc)

    def _generate():
        try:
            while True:
                chunk = proc.stdout.read(65536)
                if not chunk:
                    break
                yield chunk
        finally:
            try:
                if proc.stdout:
                    proc.stdout.close()
            except Exception:
                pass
            try:
                if proc.poll() is None:
                    proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass
            with _VIDEO_STREAM_LOCK:
                if proc in _ACTIVE_VIDEO_PROCS:
                    _ACTIVE_VIDEO_PROCS.remove(proc)

    return Response(
        stream_with_context(_generate()),
        mimetype="video/mp4",
        headers={"Cache-Control": "no-store"},
    )


# ============================================================================
# NATIVES LIVE-HLS (.m3u8 + .ts) FÜR MKV / AVI / WMV AUF IPHONE, IPAD & SAFARI
# (iOS AVPlayer unterstützt kein .mkv und kein chunked MP4, aber natives HLS inkl. AirPlay!)
# ============================================================================
_HLS_LOCK = threading.Lock()
_HLS_SESSIONS = {}  # sid -> {"dir": ..., "proc": ..., "ts": ...}


def _cleanup_hls_sessions(keep_sid=None):
    import shutil
    with _HLS_LOCK:
        to_remove = [sid for sid in list(_HLS_SESSIONS.keys()) if sid != keep_sid]
        removed = [_HLS_SESSIONS.pop(sid) for sid in to_remove]
    for info in removed:
        proc = info.get("proc")
        if proc is not None:
            try:
                if proc.poll() is None:
                    proc.kill()
                proc.wait(timeout=2)
            except Exception:
                pass
        sdir = info.get("dir")
        if sdir and os.path.isdir(sdir):
            try:
                shutil.rmtree(sdir, ignore_errors=True)
            except Exception:
                pass


@app.route("/api/video-stop", methods=["POST"])
def api_video_stop():
    _kill_active_video_procs()
    _cleanup_hls_sessions(keep_sid=None)
    return jsonify({"ok": True})


def _start_video_hls_internal(path: str, allow_cloud: bool = False, start_sec: float = 0.0):
    """Startet einen schnellen Live-HLS-Remux/Stream (.m3u8 + 2s-.ts) für MKV/AVI/WMV auf iPhone/iPad/Apple TV."""
    import secrets
    import subprocess
    import tempfile

    if not path or not os.path.isfile(path):
        return None, 404, "Video nicht gefunden"
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return None, 423, "Cloud-Datei (kein automatischer Download)"

    ff_exe, vcodec = _find_ffmpeg_and_encoder()
    if not ff_exe or not vcodec:
        return None, 501, "FFmpeg nicht verfügbar"

    probe = _probe_video_streams(path)
    _kill_active_video_procs()
    _cleanup_hls_sessions(keep_sid=None)

    sid = secrets.token_hex(8)
    hls_root = os.path.join(tempfile.gettempdir(), "dsm_video_hls")
    os.makedirs(hls_root, exist_ok=True)
    sdir = os.path.join(hls_root, f"s_{sid}")
    os.makedirs(sdir, exist_ok=True)
    m3u8_path = os.path.join(sdir, "index.m3u8")
    seg_pattern = os.path.join(sdir, "seg_%05d.ts")

    cmd = [ff_exe, "-hide_banner", "-loglevel", "error", "-fflags", "+genpts"]
    if start_sec > 0.0:
        cmd += ["-ss", f"{start_sec:.2f}"]
    cmd += ["-i", path, "-map", "0:v:0", "-map", probe.get("audio_map") or "0:a:0?"]

    if probe.get("video_copy_ok"):
        cmd += ["-c:v", "copy", "-bsf:v", "h264_mp4toannexb"]
    else:
        cmd += ["-vf", "scale='min(1280,iw)':-2"]
        if vcodec == "libx264":
            cmd += ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-g", "48"]
        elif vcodec == "h264_mf":
            cmd += ["-c:v", "h264_mf", "-b:v", "2600k", "-g", "48"]
        else:
            cmd += ["-c:v", vcodec, "-b:v", "2600k", "-g", "48"]
        cmd += ["-pix_fmt", "yuv420p"]

    cmd += [
        "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-ar", "48000",
        "-af", "aresample=async=1",
        "-max_muxing_queue_size", "2048",
        "-f", "hls",
        "-hls_time", "2",
        "-hls_list_size", "0",
        "-hls_playlist_type", "event",
        "-hls_flags", "independent_segments",
        "-hls_segment_filename", seg_pattern,
        m3u8_path,
    ]

    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=flags,
    )
    with _HLS_LOCK:
        _HLS_SESSIONS[sid] = {"dir": sdir, "proc": proc, "ts": time.time()}

    ready = False
    deadline = time.time() + 10.0
    while time.time() < deadline:
        if os.path.isfile(m3u8_path):
            try:
                with open(m3u8_path, "r", encoding="utf-8", errors="ignore") as f:
                    txt = f.read()
                if ".ts" in txt:
                    ready = True
                    break
            except Exception:
                pass
        if proc.poll() is not None:
            break
        time.sleep(0.1)

    if not ready:
        err_msg = ""
        try:
            if proc.poll() is not None and proc.stderr:
                err_msg = proc.stderr.read().decode("utf-8", "replace").strip()[:240]
        except Exception:
            pass
        _cleanup_hls_sessions(keep_sid=None)
        return None, 500, err_msg or "HLS-Stream konnte nicht gestartet werden"

    return {
        "sid": sid,
        "hls_url": f"/api/video-hls/{sid}/index.m3u8",
        "duration": probe.get("duration") or 0.0,
    }, 200, ""


@app.route("/api/video-hls/start", methods=["POST"])
def api_video_hls_start():
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    allow_cloud = bool(data.get("allow_cloud"))
    try:
        start_sec = max(0.0, float(data.get("start") or 0.0))
    except Exception:
        start_sec = 0.0
    res, status, err = _start_video_hls_internal(path, allow_cloud=allow_cloud, start_sec=start_sec)
    if status != 200 or not res:
        payload = {"ok": False, "error": err}
        if status == 423:
            payload["is_cloud_placeholder"] = True
        return jsonify(payload), status
    return jsonify({"ok": True, **res})


@app.route("/api/video-hls/<sid>/<filename>", methods=["GET"])
def api_video_hls_file(sid, filename):
    import re
    if not re.fullmatch(r"[0-9a-fA-F]{8,32}", sid or ""):
        return abort(404)
    if not re.fullmatch(r"(index\.m3u8|seg_\d{5}\.ts)", filename or ""):
        return abort(404)
    with _HLS_LOCK:
        sess = _HLS_SESSIONS.get(sid)
    if not sess:
        return abort(404)
    fp = os.path.join(sess["dir"], filename)
    if not os.path.isfile(fp):
        return abort(404)
    if filename.endswith(".m3u8"):
        resp = send_file(fp, mimetype="application/vnd.apple.mpegurl", conditional=False, max_age=0)
        resp.headers["Cache-Control"] = "no-cache"
        return resp
    return send_file(fp, mimetype="video/mp2t", conditional=True, max_age=300)


def _extract_embedded_cover_bytes(audio_path: str):
    """Liest eingebettetes Cover aus MP3 (ID3v2 APIC/PIC) oder FLAC (METADATA_BLOCK_PICTURE)."""
    ext = os.path.splitext(audio_path)[1].lower()
    try:
        with open(audio_path, "rb") as f:
            head = f.read(524288)
    except Exception:
        return None, None

    if ext == ".mp3" and len(head) > 10 and head[:3] == b"ID3":
        ver = head[3]
        flags = head[5]
        tag_size = ((head[6] & 0x7F) << 21) | ((head[7] & 0x7F) << 14) | ((head[8] & 0x7F) << 7) | (head[9] & 0x7F)
        need = min(tag_size + 10, 4 * 1024 * 1024)
        if need > len(head):
            try:
                with open(audio_path, "rb") as f:
                    head = f.read(need)
            except Exception:
                pass
        pos = 10
        if (flags & 0x40) and pos + 4 <= len(head):
            ext_sz = int.from_bytes(head[pos:pos + 4], "big")
            pos += ext_sz if ver == 4 else (ext_sz + 4)
        end = min(len(head), 10 + tag_size)
        while pos + 10 <= end:
            if ver == 2:
                fid = head[pos:pos + 3].decode("latin1", errors="ignore")
                fsz = int.from_bytes(head[pos + 3:pos + 6], "big")
                hdr = 6
            else:
                fid = head[pos:pos + 4].decode("latin1", errors="ignore")
                if ver == 4:
                    fsz = ((head[pos + 4] & 0x7F) << 21) | ((head[pos + 5] & 0x7F) << 14) | ((head[pos + 6] & 0x7F) << 7) | (head[pos + 7] & 0x7F)
                else:
                    fsz = int.from_bytes(head[pos + 4:pos + 8], "big")
                hdr = 10
            if not fid.strip("\x00") or fsz <= 0:
                break
            fstart = pos + hdr
            fend = min(end, fstart + fsz)
            if fid in ("APIC", "PIC") and fend > fstart + 6:
                raw = head[fstart:fend]
                enc = raw[0]
                p = 1
                if fid == "PIC":
                    fmt = raw[1:4].decode("latin1", errors="ignore").lower()
                    mime = "image/png" if "png" in fmt else "image/jpeg"
                    p = 4
                else:
                    z = raw.find(b"\x00", p)
                    if z < 0:
                        break
                    mime = raw[p:z].decode("latin1", errors="ignore").strip() or "image/jpeg"
                    if "/" not in mime:
                        mime = "image/png" if "png" in mime.lower() else "image/jpeg"
                    p = z + 1
                p += 1  # picture type byte
                if enc in (1, 2):
                    while p + 1 < len(raw):
                        if raw[p] == 0 and raw[p + 1] == 0:
                            p += 2
                            break
                        p += 2
                else:
                    z2 = raw.find(b"\x00", p)
                    if z2 >= 0:
                        p = z2 + 1
                img_data = raw[p:]
                if len(img_data) > 64:
                    return img_data, mime
            pos = fend

    elif ext == ".flac" and len(head) > 8 and head[:4] == b"fLaC":
        pos = 4
        while pos + 4 <= len(head):
            bh = head[pos]
            is_last = bool(bh & 0x80)
            btype = bh & 0x7F
            blen = int.from_bytes(head[pos + 1:pos + 4], "big")
            pos += 4
            if btype == 6:
                if pos + blen > len(head):
                    try:
                        with open(audio_path, "rb") as f:
                            f.seek(pos)
                            block = f.read(min(blen, 8 * 1024 * 1024))
                    except Exception:
                        break
                else:
                    block = head[pos:pos + blen]
                if len(block) > 32:
                    p = 4  # picture type
                    mlen = int.from_bytes(block[p:p + 4], "big"); p += 4
                    mime = block[p:p + mlen].decode("latin1", errors="ignore") or "image/jpeg"; p += mlen
                    dlen = int.from_bytes(block[p:p + 4], "big"); p += 4 + dlen
                    p += 16  # width, height, depth, colors
                    ilen = int.from_bytes(block[p:p + 4], "big"); p += 4
                    img_data = block[p:p + ilen]
                    if len(img_data) > 64:
                        return img_data, mime
            pos += blen
            if is_last:
                break

    elif ext in (".m4a", ".mp4", ".m4b", ".aac"):
        # MP4/M4A ISO-BMFF Box-Walker: springt per seek() direkt zu moov -> udta -> meta -> ilst -> covr -> data
        # (funktioniert unabhängig davon, ob moov am Anfang oder nach mdat am Dateiende liegt!)
        try:
            def _find_mp4_boxes(fh, start_off, end_off):
                pos = start_off
                while pos + 8 <= end_off:
                    fh.seek(pos)
                    hdr = fh.read(8)
                    if len(hdr) < 8:
                        break
                    size = int.from_bytes(hdr[:4], "big")
                    btype = hdr[4:8]
                    hdr_len = 8
                    if size == 1:
                        ext_sz = fh.read(8)
                        if len(ext_sz) < 8:
                            break
                        size = int.from_bytes(ext_sz, "big")
                        hdr_len = 16
                    elif size == 0:
                        size = end_off - pos
                    if size < hdr_len or pos + size > end_off + 16:
                        break
                    yield btype, pos + hdr_len, min(end_off, pos + size)
                    pos += size

            with open(audio_path, "rb") as fh:
                fh.seek(0, 2)
                fsize = fh.tell()
                for t1, s1, e1 in _find_mp4_boxes(fh, 0, fsize):
                    if t1 != b"moov":
                        continue
                    for t2, s2, e2 in _find_mp4_boxes(fh, s1, e1):
                        if t2 != b"udta":
                            continue
                        for t3, s3, e3 in _find_mp4_boxes(fh, s2, e2):
                            if t3 != b"meta":
                                continue
                            # 'meta' ist eine FullBox (4 Bytes Version/Flags nach dem 8-Byte-Header)
                            for t4, s4, e4 in _find_mp4_boxes(fh, s3 + 4, e3):
                                if t4 != b"ilst":
                                    continue
                                for t5, s5, e5 in _find_mp4_boxes(fh, s4, e4):
                                    if t5 != b"covr":
                                        continue
                                    for t6, s6, e6 in _find_mp4_boxes(fh, s5, e5):
                                        if t6 != b"data" or (e6 - s6) <= 8:
                                            continue
                                        fh.seek(s6)
                                        raw = fh.read(min(e6 - s6, 12 * 1024 * 1024))
                                        if len(raw) <= 72:
                                            continue
                                        dtype = int.from_bytes(raw[:4], "big")
                                        img_data = raw[8:]
                                        if dtype == 14 or img_data[:4] == b"\x89PNG":
                                            mime = "image/png"
                                        elif img_data[:4] == b"RIFF" and img_data[8:12] == b"WEBP":
                                            mime = "image/webp"
                                        elif dtype == 27 or img_data[:2] == b"BM":
                                            mime = "image/bmp"
                                        else:
                                            mime = "image/jpeg"
                                        return img_data, mime
        except Exception:
            pass
    return None, None


def _extract_audio_basic_tags(audio_path: str) -> dict:
    """Liest schnell Basis-Tags (artist, album, title) aus lokalen .mp3/.m4a/.mp4/.m4b-Dateien ohne externe Libs."""
    tags = {"artist": "", "album": "", "title": ""}
    if not audio_path or not os.path.isfile(audio_path):
        return tags
    try:
        if file_service.is_cloud_placeholder_or_stream(audio_path):
            return tags
    except Exception:
        pass

    ext = os.path.splitext(audio_path)[1].lower()
    if ext == ".mp3":
        try:
            with open(audio_path, "rb") as f:
                hdr = f.read(10)
                if len(hdr) < 10 or hdr[:3] != b"ID3":
                    return tags
                ver = hdr[3]
                if ver not in (3, 4):
                    return tags
                tag_size = ((hdr[6] & 0x7F) << 21) | ((hdr[7] & 0x7F) << 14) | ((hdr[8] & 0x7F) << 7) | (hdr[9] & 0x7F)
                raw = f.read(min(tag_size, 262144))
            pos = 0
            frame_map = {b"TPE1": "artist", b"TALB": "album", b"TIT2": "title"}
            while pos + 10 <= len(raw):
                fid = raw[pos:pos + 4]
                if fid == b"\x00\x00\x00\x00":
                    break
                if ver == 4:
                    fsize = ((raw[pos + 4] & 0x7F) << 21) | ((raw[pos + 5] & 0x7F) << 14) | ((raw[pos + 6] & 0x7F) << 7) | (raw[pos + 7] & 0x7F)
                else:
                    fsize = int.from_bytes(raw[pos + 4:pos + 8], "big")
                if fsize <= 0 or pos + 10 + fsize > len(raw):
                    break
                if fid in frame_map and not tags[frame_map[fid]]:
                    payload = raw[pos + 10:pos + 10 + fsize]
                    if len(payload) > 1:
                        enc = payload[0]
                        body = payload[1:]
                        txt = ""
                        try:
                            if enc == 0:
                                txt = body.decode("latin-1", "replace")
                            elif enc == 1:
                                txt = body.decode("utf-16", "replace")
                            elif enc == 2:
                                txt = body.decode("utf-16-be", "replace")
                            else:
                                txt = body.decode("utf-8", "replace")
                        except Exception:
                            txt = ""
                        txt = txt.replace("\x00", "").strip()
                        if txt:
                            tags[frame_map[fid]] = txt
                pos += 10 + fsize
                if all(tags.values()):
                    break
        except Exception:
            pass
        return tags

    if ext in {".m4a", ".mp4", ".m4b", ".aac"}:
        try:
            fsize = os.path.getsize(audio_path)

            def _iter_boxes(fh, start, end):
                pos = start
                while pos + 8 <= end:
                    fh.seek(pos)
                    hdr = fh.read(8)
                    if len(hdr) < 8:
                        break
                    sz = int.from_bytes(hdr[:4], "big")
                    btype = hdr[4:8]
                    hdr_len = 8
                    if sz == 1:
                        ext_b = fh.read(8)
                        if len(ext_b) < 8:
                            break
                        sz = int.from_bytes(ext_b, "big")
                        hdr_len = 16
                    elif sz == 0:
                        sz = end - pos
                    if sz < hdr_len or pos + sz > end:
                        break
                    yield btype, pos + hdr_len, pos + sz
                    pos += sz

            atom_map = {b"\xa9ART": "artist", b"\xa9alb": "album", b"\xa9nam": "title"}
            with open(audio_path, "rb") as fh:
                for b1, s1, e1 in _iter_boxes(fh, 0, fsize):
                    if b1 != b"moov":
                        continue
                    for b2, s2, e2 in _iter_boxes(fh, s1, e1):
                        if b2 != b"udta":
                            continue
                        for b3, s3, e3 in _iter_boxes(fh, s2, e2):
                            if b3 != b"meta":
                                continue
                            for b4, s4, e4 in _iter_boxes(fh, s3 + 4, e3):
                                if b4 != b"ilst":
                                    continue
                                for b5, s5, e5 in _iter_boxes(fh, s4, e4):
                                    key = atom_map.get(b5)
                                    if not key or tags[key]:
                                        continue
                                    for b6, s6, e6 in _iter_boxes(fh, s5, e5):
                                        if b6 == b"data" and e6 - s6 > 8:
                                            fh.seek(s6 + 8)
                                            raw = fh.read(min(e6 - (s6 + 8), 512))
                                            txt = raw.decode("utf-8", "replace").replace("\x00", "").strip()
                                            if txt:
                                                tags[key] = txt
                                                break
        except Exception:
            pass
    return tags


def _norm_cover_key(s: str) -> str:
    import re
    return re.sub(r"[\s_\-]+", " ", (s or "").strip().lower()).strip()


def _sort_cover_images(imgs: list, folder_name: str = "", track_stem: str = "") -> list:
    """Sortiert Cover-Bilder intelligent: exakter/präfix Trackname, Ordnername, Front/Cover zuerst, Back/Inlay/Disc danach."""
    import re
    fn_low = (folder_name or "").strip().lower()
    fn_norm = _norm_cover_key(folder_name)
    ts_low = (track_stem or "").strip().lower()
    ts_norm = _norm_cover_key(track_stem)
    front_keys = ("front", "cover", "folder", "album", "artwork")
    back_keys = ("back", "rear", "inlay", "tray", "disc", "cd", "matrix", "inside", "booklet", "obi")

    def _score(p: str):
        bn = os.path.splitext(os.path.basename(p))[0].strip().lower()
        bn_norm = _norm_cover_key(bn)
        is_sidecar_extra = bool(re.search(r"\s*-\s*cover\s+\d+$", bn))
        if ts_low and (bn == ts_low or (ts_norm and bn_norm == ts_norm)):
            rank = 0
        elif ts_norm and len(ts_norm) >= 6 and (bn_norm.startswith(ts_norm) or ts_norm.startswith(bn_norm)):
            rank = 1
        elif fn_low and (bn == fn_low or (fn_norm and bn_norm == fn_norm)):
            rank = 2
        elif not is_sidecar_extra and any(k in bn for k in front_keys) and not any(k in bn for k in back_keys):
            rank = 3
        elif fn_norm and (fn_norm in bn_norm or bn_norm in fn_norm) and not any(k in bn for k in back_keys):
            rank = 4
        elif not is_sidecar_extra and not any(k in bn for k in back_keys):
            rank = 5
        else:
            rank = 6
        return (rank, bn)

    return sorted(imgs, key=_score)


def _extract_leading_track_num(stem: str) -> str:
    import re
    m = re.match(r"^\s*(\d{1,3})(?=\s*[-–_.\s])", stem or "")
    return m.group(1).lstrip("0") or "0" if m else ""


_AUDIO_COVER_EXTS = {".mp3", ".m4a", ".m4b", ".flac", ".wav", ".aac", ".ogg", ".wma", ".opus"}


def _extract_filename_artist(stem: str) -> str:
    """Extrahiert den normalisierten Künstler aus 'Artist - Title' (inkl. optionaler Tracknummer davor)."""
    import re
    s = (stem or "").strip()
    if not s:
        return ""
    # Führende Tracknummern entfernen, ohne den Trennstrich zwischen Künstler und Titel zu verlieren
    s = re.sub(r"^\d{1,3}\s*[.)]\s+", "", s)
    s = re.sub(r"^\d{1,3}\s*[-–_]\s+(?=.+?\s+[-–]\s+)", "", s)
    s = re.sub(r"^\d{1,3}\s+(?=[A-Za-zÄÖÜäöüß].+?\s+[-–]\s+)", "", s)
    m = re.match(r"^(.+?)\s+[-–]\s+(.+)$", s)
    if not m:
        return ""
    artist = re.sub(r"\s*\b(?:feat|ft|featuring)\.?\s+.*$", "", m.group(1), flags=re.IGNORECASE)
    artist = re.sub(r"[_]+", " ", artist)
    artist = re.sub(r"\s+", " ", artist).strip()
    if not artist or len(artist) < 2 or artist.isdigit():
        return ""
    if re.match(r"^(?:cd|disc|disk|track|titel|side|seite|part|vol)\s*\d*$", artist, flags=re.IGNORECASE):
        return ""
    if re.match(r"^(?:v\.?a\.?|various\s*artists?|unknown|misc|sampler|charts?)$", artist, flags=re.IGNORECASE):
        return ""
    return _norm_cover_key(artist)


def _is_sampler_or_generic_folder(folder_name: str) -> bool:
    import re
    fn = (folder_name or "").strip().lower()
    if not fn:
        return False
    if re.match(
        r"^(?:v\.?a\.?|various|0?\d+[_\-\s]*music|music|musik|onedrive|downloads|desktop|users|billboard|us\s+billboard|dance\s+hits|top\s+\d+|\d+\s+greatest|club\s+sounds|bravo\s+hits|charts|sampler|hits|best\s+of|greatest\s+hits|mix|playlist|party|oldies|80s|90s|2000s|italo\s+disco)\b",
        fn,
    ):
        return True
    for kw in ("various", "sampler", "greatest hits", "billboard", "club sounds", "bravo hits", "top 100", "top 40"):
        if kw in fn:
            return True
    return False


def _is_exact_track_cover_image(img_path: str, track_stem: str) -> bool:
    import re
    ts_norm = _norm_cover_key(track_stem)
    if not ts_norm:
        return False
    img_stem = os.path.splitext(os.path.basename(img_path))[0]
    bn_norm = _norm_cover_key(img_stem)
    if bn_norm == ts_norm:
        return True
    if re.fullmatch(re.escape(ts_norm) + r" cover \d+", bn_norm):
        return True
    if len(ts_norm) >= 5 and (bn_norm.startswith(ts_norm + " ") or (len(bn_norm) >= 6 and ts_norm.startswith(bn_norm))):
        return True
    return False


def _is_official_album_cover_image(img_path: str, folder_name: str) -> bool:
    """Prüft streng, ob eine Bilddatei ein echtes Album-/Ordner-Cover ist (keine zufälligen Fotos/Screenshots!)."""
    import re
    img_stem = os.path.splitext(os.path.basename(img_path))[0]
    bn_norm = _norm_cover_key(img_stem)
    if not bn_norm:
        return False
    fn_norm = _norm_cover_key(folder_name)
    if fn_norm and (
        bn_norm == fn_norm
        or bn_norm.startswith(fn_norm + " ")
        or (len(bn_norm) >= 6 and fn_norm.startswith(bn_norm))
    ):
        return True
    fa = _extract_filename_artist(folder_name)
    if fa and len(fa) >= 3 and (bn_norm == fa or bool(re.fullmatch(re.escape(fa) + r" cover \d+", bn_norm))):
        return True
    if re.fullmatch(
        r"(?:folder|cover|front|album|albumart(?:small|large)?|artwork|back|rear|inlay|booklet|disc|cd)(?:\s*(?:front|back|art|cover|\d+))?",
        bn_norm,
    ):
        return True
    return False


def _get_shared_embedded_album_cover(folder_path: str):
    """Findet ein gemeinsames eingebettetes Album-Cover (Nr. 1) im Ordner (mind. 2 Songs mit gleichem Cover oder 1-Track-Album)."""
    import hashlib
    if not folder_path or not os.path.isdir(folder_path):
        return None, None, ""
    folder_name = os.path.basename(folder_path.rstrip("\\/"))
    audio_files = []
    try:
        for e in os.scandir(folder_path):
            if e.is_file() and os.path.splitext(e.name)[1].lower() in {".mp3", ".flac", ".m4a", ".m4b"}:
                audio_files.append(e.path)
        audio_files.sort(key=lambda p: os.path.basename(p).lower())
    except Exception:
        return None, None, ""
    if not audio_files:
        return None, None, ""

    emb_counts = {}
    emb_payloads = {}
    checked = 0
    for af in audio_files:
        if checked >= 12:
            break
        if file_service.is_cloud_placeholder_or_stream(af):
            continue
        checked += 1
        try:
            img_data, mime = _extract_embedded_cover_bytes(af)
        except Exception:
            img_data, mime = None, None
        if img_data:
            h = hashlib.md5(img_data).hexdigest()
            emb_counts[h] = emb_counts.get(h, 0) + 1
            if h not in emb_payloads:
                emb_payloads[h] = (img_data, mime, af)
    if not emb_counts:
        return None, None, ""

    best_h = max(emb_counts.keys(), key=lambda k: emb_counts[k])
    best_cnt = emb_counts[best_h]
    if best_cnt >= 2:
        return emb_payloads[best_h]
    if len(audio_files) == 1 and not _is_sampler_or_generic_folder(folder_name):
        stem = os.path.splitext(os.path.basename(audio_files[0]))[0]
        sa = _extract_filename_artist(stem)
        fa = _extract_filename_artist(folder_name)
        if not sa or not fa or sa == fa or (sa in fa) or (fa in sa):
            return emb_payloads[best_h]
    return None, None, ""


def _list_album_only_dir_cover_images(folder_path: str) -> list:
    """Listet nur echte offizielle Ordner-/Album-Cover (schließt Song-Sidecars & zufällige Ordner-Bilder strikt aus)."""
    import re
    if not folder_path or not os.path.isdir(folder_path):
        return []
    folder_name = os.path.basename(folder_path.rstrip("\\/"))
    fn_norm = _norm_cover_key(folder_name)
    audio_files = []
    audio_track_norms = []
    try:
        for e in os.scandir(folder_path):
            if e.is_file() and os.path.splitext(e.name)[1].lower() in _AUDIO_COVER_EXTS:
                audio_files.append(e.path)
                st_norm = _norm_cover_key(os.path.splitext(e.name)[0])
                if st_norm:
                    audio_track_norms.append(st_norm)
    except Exception:
        pass

    all_imgs = _list_dir_cover_images(folder_path)
    album_imgs = []
    for img_p in all_imgs:
        if not _is_official_album_cover_image(img_p, folder_name):
            continue
        img_stem = os.path.splitext(os.path.basename(img_p))[0]
        bn_norm = _norm_cover_key(img_stem)
        is_exact_folder = bool(
            fn_norm and (
                bn_norm == fn_norm
                or bn_norm.startswith(fn_norm + " ")
                or (len(bn_norm) >= 6 and fn_norm.startswith(bn_norm))
            )
        )
        if is_exact_folder:
            album_imgs.append(img_p)
            continue
        is_track_sidecar = any(
            bn_norm == on
            or (len(on) >= 5 and bn_norm.startswith(on + " "))
            or bool(re.fullmatch(re.escape(on) + r" cover \d+", bn_norm))
            for on in audio_track_norms
        )
        if not is_track_sidecar:
            album_imgs.append(img_p)
    return _sort_cover_images(album_imgs, folder_name=folder_name)


def _should_isolate_song_covers(track_dir: str, track_path: str, song_has_own_cover: bool, has_song_sidecar: bool = False) -> bool:
    """Prüft, ob ein Song mit eigenem Cover isoliert bleiben muss (kein Zumischen von Ordner-/Album-Covern)."""
    if not song_has_own_cover:
        return False
    if has_song_sidecar:
        return True
    folder_name = os.path.basename(track_dir.rstrip("\\/"))
    eff_folder_name = folder_name
    if _is_disc_subfolder_name(folder_name):
        parent_dir = os.path.dirname(track_dir)
        if parent_dir:
            eff_folder_name = os.path.basename(parent_dir.rstrip("\\/")) or folder_name
    if _is_sampler_or_generic_folder(eff_folder_name):
        return True
    stem = os.path.splitext(os.path.basename(track_path))[0]
    song_artist = _extract_filename_artist(stem)
    folder_artist = _extract_filename_artist(eff_folder_name)
    if song_artist and folder_artist and song_artist != folder_artist and (song_artist not in folder_artist) and (folder_artist not in song_artist):
        return True
    distinct_artists = set()
    if song_artist:
        distinct_artists.add(song_artist)
    try:
        checked = 0
        for e in os.scandir(track_dir):
            if not e.is_file():
                continue
            if os.path.splitext(e.name)[1].lower() not in _AUDIO_COVER_EXTS:
                continue
            checked += 1
            a = _extract_filename_artist(os.path.splitext(e.name)[0])
            if a:
                distinct_artists.add(a)
                if len(distinct_artists) >= 2:
                    return True
            if checked >= 40:
                break
    except Exception:
        pass
    return False


def _filter_dir_cover_images_for_track(imgs: list, track_dir: str, track_path: str) -> list:
    """Filtert in Sampler-/Hits-Ordnern fremde Song-/Künstler-JPGs heraus, behält aber Track-eigene & Album-Cover."""
    import re
    if not imgs:
        return []
    track_dir_name = os.path.basename(track_dir.rstrip("\\/"))
    stem = os.path.splitext(os.path.basename(track_path))[0]
    ts_norm = _norm_cover_key(stem)
    fn_norm = _norm_cover_key(track_dir_name)
    cur_tnum = _extract_leading_track_num(stem)

    audio_exts = _AUDIO_COVER_EXTS
    other_track_norms = []
    other_artists = set()
    cur_artist = _norm_cover_key(stem.split(" - ", 1)[0]) if " - " in stem else ""
    try:
        cur_abs = os.path.normcase(os.path.abspath(track_path))
        for entry in os.scandir(track_dir):
            if not entry.is_file():
                continue
            if os.path.splitext(entry.name)[1].lower() not in audio_exts:
                continue
            if os.path.normcase(os.path.abspath(entry.path)) == cur_abs:
                continue
            ostem = os.path.splitext(entry.name)[0]
            on = _norm_cover_key(ostem)
            if len(on) >= 5:
                other_track_norms.append(on)
            if " - " in ostem:
                oa = _norm_cover_key(ostem.split(" - ", 1)[0])
                if len(oa) >= 4 and oa != cur_artist:
                    other_artists.add(oa)
    except Exception:
        pass

    filtered = []
    for img_p in _sort_cover_images(imgs, folder_name=track_dir_name, track_stem=stem):
        img_stem = os.path.splitext(os.path.basename(img_p))[0]
        bn_norm = _norm_cover_key(img_stem)
        img_artist = _norm_cover_key(img_stem.split(" - ", 1)[0]) if " - " in img_stem else ""
        img_tnum = _extract_leading_track_num(img_stem)

        # 1) Exaktes oder Sidecar-Cover genau DIESES Tracks -> immer behalten!
        is_this_track = _is_exact_track_cover_image(img_p, stem)
        if is_this_track:
            filtered.append(img_p)
            continue

        # 2) Gehört das Bild eindeutig zu einem ANDEREN Track im selben Ordner? -> strikt ausschließen!
        belongs_to_other_track = any(
            bn_norm == on
            or bn_norm.startswith(on + " ")
            or (len(bn_norm) >= 8 and on.startswith(bn_norm))
            for on in other_track_norms
        )
        # Zusätzlicher Schutz: fremde Track-Nummer (z. B. 107-leony... bei 212-lizot...) oder fremdes "... - Cover 2/3"
        is_other_sidecar = bool(re.search(r"\s*-\s*cover\s+\d+$", img_stem.strip().lower())) and (not fn_norm or not bn_norm.startswith(fn_norm))
        is_other_track_num = bool(img_tnum and cur_tnum and img_tnum != cur_tnum)
        if belongs_to_other_track or is_other_sidecar or is_other_track_num:
            continue

        # 3) Nur offizielle Ordner-/Album-Cover behalten (KEINE zufälligen Bilder/Fotos im Ordner!)
        if _is_official_album_cover_image(img_p, track_dir_name):
            filtered.append(img_p)
    return filtered


def _list_dir_cover_images(folder_path: str) -> list:
    if not folder_path or not os.path.isdir(folder_path):
        return []
    img_exts = {".jpg", ".jpeg", ".jfif", ".png", ".webp", ".avif", ".bmp"}
    imgs = []
    try:
        for entry in os.scandir(folder_path):
            if entry.is_file():
                ext = os.path.splitext(entry.name)[1].lower()
                if ext in img_exts:
                    imgs.append(entry.path)
    except Exception:
        return []
    return _sort_cover_images(imgs, folder_name=os.path.basename(folder_path.rstrip("\\/")))


def _find_folder_image_file(folder_path: str, track_stem: str = "", track_path: str = ""):
    """Findet das beste Cover-Bild (Trackname, Ordnername, Front/Cover/Folder oder erstes Album-Bild) im Ordner."""
    imgs = _list_dir_cover_images(folder_path)
    if not imgs:
        return None
    if track_path:
        ordered = _filter_dir_cover_images_for_track(imgs, folder_path, track_path)
    else:
        ordered = _sort_cover_images(imgs, folder_name=os.path.basename(folder_path.rstrip("\\/")), track_stem=track_stem)
    return ordered[0] if ordered else None


def _is_disc_subfolder_name(folder_name: str) -> bool:
    import re
    return bool(re.match(r"^(cd|disc|disk|part|vol|seite|side)\s*\d*\b", (folder_name or "").strip().lower()))


@app.route("/api/audio-cover", methods=["GET"])
def api_audio_cover():
    from flask import Response
    path = request.args.get("path") or ""
    only_embedded = request.args.get("embedded") in ("1", "true", "yes")
    if not path or not os.path.isfile(path):
        return ("", 204)
    # 1) Eingebettetes Cover genau DIESES Songs (Cloud-Platzhalter NIEMALS öffnen!)
    if not file_service.is_cloud_placeholder_or_stream(path):
        img_data, mime = _extract_embedded_cover_bytes(path)
        if img_data:
            return Response(img_data, mimetype=mime or "image/jpeg", headers={"Cache-Control": "no-cache"})
    if only_embedded:
        return ("", 204)

    stem = os.path.splitext(os.path.basename(path))[0]
    track_dir = os.path.dirname(path)
    # 2) Exaktes manuelles Song-Cover (<SongStem>.jpg / - Cover 2.jpg)
    dir_imgs = _list_dir_cover_images(track_dir)
    for img_p in _sort_cover_images(dir_imgs, folder_name=os.path.basename(track_dir.rstrip("\\/")), track_stem=stem):
        if _is_exact_track_cover_image(img_p, stem) and not file_service.is_cloud_placeholder_or_stream(img_p):
            mt, _ = mimetypes.guess_type(img_p)
            return send_file(img_p, mimetype=mt or "image/jpeg", conditional=True, max_age=0)

    # 3) Fallback: offizielles Album-Cover (Nr. 1 = gemeinsames eingebettetes Album-Cover, sonst offizielle Album-Datei)
    alb_emb_data, alb_emb_mime, _ = _get_shared_embedded_album_cover(track_dir)
    if alb_emb_data:
        return Response(alb_emb_data, mimetype=alb_emb_mime or "image/jpeg", headers={"Cache-Control": "no-cache"})

    alb_imgs = _list_album_only_dir_cover_images(track_dir)
    if not alb_imgs and _is_disc_subfolder_name(os.path.basename(track_dir)):
        parent_dir = os.path.dirname(track_dir)
        p_emb_data, p_emb_mime, _ = _get_shared_embedded_album_cover(parent_dir)
        if p_emb_data:
            return Response(p_emb_data, mimetype=p_emb_mime or "image/jpeg", headers={"Cache-Control": "no-cache"})
        alb_imgs = _list_album_only_dir_cover_images(parent_dir)

    for img_file in alb_imgs:
        if not file_service.is_cloud_placeholder_or_stream(img_file):
            mt, _ = mimetypes.guess_type(img_file)
            return send_file(img_file, mimetype=mt or "image/jpeg", conditional=True, max_age=0)
    return ("", 204)


@app.route("/api/epub-cover", methods=["GET"])
def api_epub_cover():
    from flask import Response
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    if not path or not os.path.isfile(path) or not path.lower().endswith(".epub"):
        return ("", 204)
    img_data, mime = file_service.extract_epub_cover_bytes(path, allow_cloud=allow_cloud)
    if img_data:
        return Response(img_data, mimetype=mime or "image/jpeg", headers={"Cache-Control": "private, max-age=300"})
    return ("", 204)


@app.route("/api/icloud-ebooks/status", methods=["GET"])
def api_icloud_ebooks_status():
    path = (request.args.get("path") or "").strip()
    if path:
        return jsonify({"success": True, **file_service.is_epub_in_icloud_ebooks(path)})
    return jsonify({"success": True, **file_service.get_icloud_ebooks_dir()})


@app.route("/api/icloud-ebooks/send", methods=["POST"])
def api_icloud_ebooks_send():
    data = request.get_json(silent=True) or {}
    paths = data.get("paths")
    if not paths and data.get("path"):
        paths = [data["path"]]
    res = file_service.send_epubs_to_icloud_ebooks(paths or [])
    return jsonify(res), (200 if res.get("success") else 400)


@app.route("/api/icloud-ebooks/folders", methods=["GET"])
def api_icloud_ebooks_folders():
    return jsonify(file_service.list_icloud_drive_folders())


@app.route("/api/icloud-ebooks/target", methods=["POST"])
def api_icloud_ebooks_target():
    data = request.get_json(silent=True) or {}
    res = file_service.set_icloud_ebooks_dir(
        folder_path=data.get("folder_path", ""),
        folder_name=data.get("folder_name", ""),
        create_name=data.get("create_name", ""),
    )
    if res.get("success") and data.get("check_path"):
        res["check_status"] = file_service.is_epub_in_icloud_ebooks(data["check_path"])
    return jsonify(res), (200 if res.get("success") else 400)


import re

_AUDIO_CHAPTERS_CACHE = {}
_AUDIO_SRT_CACHE = {}
_AUDIO_EXTS_FOR_SRT = {".mp3", ".m4a", ".m4b", ".aac", ".flac", ".ogg", ".opus", ".wav", ".wma"}


def _norm_audio_stem(filename: str) -> str:
    stem = os.path.splitext(filename or "")[0]
    stem = re.sub(r"\.(?:deutsch|german|de|en|english|asr)$", "", stem, flags=re.IGNORECASE)
    stem = re.sub(r"\s*\([^)]*\)\s*", " ", stem)
    stem = re.sub(r"\s*\[[^\]]*\]\s*", " ", stem)
    stem = re.sub(r"[^a-z0-9äöüß]+", " ", stem.lower()).strip()
    return stem


def _find_companion_srt(audio_path: str) -> str:
    """Sucht passende Begleit-.srt/.vtt-Datei im selben Ordner (ignoriert Cloud-Platzhalter)."""
    if not audio_path:
        return ""
    folder = os.path.dirname(audio_path)
    if not folder or not os.path.isdir(folder):
        return ""
    try:
        entries = os.listdir(folder)
    except Exception:
        return ""

    srt_files = []
    audio_count = 0
    for fn in entries:
        low = fn.lower()
        ext = os.path.splitext(low)[1]
        full = os.path.join(folder, fn)
        if ext in _AUDIO_EXTS_FOR_SRT:
            audio_count += 1
        elif ext in {".srt", ".vtt"} and os.path.isfile(full):
            if not file_service.is_cloud_placeholder_or_stream(full):
                srt_files.append((fn, full))

    if not srt_files:
        return ""

    base_norm = _norm_audio_stem(os.path.basename(audio_path))
    scored = []
    for fn, full in srt_files:
        cand_norm = _norm_audio_stem(fn)
        score = 0
        if cand_norm and base_norm:
            if cand_norm == base_norm:
                score += 100
            elif cand_norm in base_norm or base_norm in cand_norm:
                score += 75
            else:
                b_words = set(base_norm.split())
                c_words = set(cand_norm.split())
                overlap = len(b_words & c_words)
                if overlap >= 2:
                    score += 30 + overlap * 5
        if score == 0 and audio_count <= 1:
            score = 20
        if score > 0:
            low = fn.lower()
            if ".deutsch." in low or ".de." in low or "(deutsch)" in low:
                score += 10
            if "asr" not in low:
                score += 5
            if low.endswith(".srt"):
                score += 2
            scored.append((score, fn.lower(), full))

    if not scored:
        return ""
    scored.sort(key=lambda x: (-x[0], x[1]))
    return scored[0][2]


def _parse_srt_timestamp(ts: str) -> float:
    m = re.match(r"^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?\s*$", ts or "")
    if not m:
        return -1.0
    h = int(m.group(1) or 0)
    mi = int(m.group(2) or 0)
    s = int(m.group(3) or 0)
    ms_raw = m.group(4) or "0"
    ms = int(ms_raw.ljust(3, "0")[:3])
    return h * 3600.0 + mi * 60.0 + s + ms / 1000.0


def _parse_srt_blocks(srt_path: str) -> list:
    """Parst .srt/.vtt in Liste aus (start_sec, end_sec, clean_text), gecacht nach (Pfad, mtime)."""
    import html as _html

    if not srt_path or not os.path.isfile(srt_path):
        return []
    try:
        mtime = int(os.path.getmtime(srt_path))
    except Exception:
        mtime = 0
    key = (os.path.normcase(os.path.abspath(srt_path)), mtime)
    if key in _AUDIO_SRT_CACHE:
        return _AUDIO_SRT_CACHE[key]

    try:
        with open(srt_path, "r", encoding="utf-8-sig", errors="replace") as f:
            raw = f.read()
    except Exception:
        return []

    blocks = []
    for chunk in re.split(r"\r?\n\s*\r?\n", raw):
        lines = [ln.strip() for ln in chunk.splitlines() if ln.strip()]
        if not lines:
            continue
        ts_idx = -1
        for i, ln in enumerate(lines[:3]):
            if "-->" in ln:
                ts_idx = i
                break
        if ts_idx < 0 or ts_idx + 1 >= len(lines):
            continue
        parts = lines[ts_idx].split("-->")
        if len(parts) < 2:
            continue
        st = _parse_srt_timestamp(parts[0].strip().split(" ")[0])
        en = _parse_srt_timestamp(parts[1].strip().split(" ")[0])
        if st < 0:
            continue
        if en < st:
            en = st
        text = " ".join(lines[ts_idx + 1:])
        text = _html.unescape(text)
        text = re.sub(r"<[^>]+>", "", text)
        text = re.sub(r"^\s*>>+\s*", "", text)
        text = re.sub(r"\s+", " ", text).strip()
        if text:
            blocks.append((round(st, 2), round(en, 2), text))

    if len(_AUDIO_SRT_CACHE) >= 20:
        _AUDIO_SRT_CACHE.clear()
    _AUDIO_SRT_CACHE[key] = blocks
    return blocks


def _probe_audio_chapters_and_duration(path: str) -> tuple:
    """Liest eingebettete Kapitel & Dauer via ffprobe, ffmpeg -i (stderr) oder mutagen."""
    import json
    import shutil
    import subprocess

    chapters = []
    duration_sec = 0.0
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    ff_exe = ""
    ffprobe_exe = ""
    try:
        ff_exe, _ = _find_ffmpeg_and_encoder()
        if ff_exe:
            cand = os.path.join(os.path.dirname(ff_exe), "ffprobe.exe" if os.name == "nt" else "ffprobe")
            if os.path.isfile(cand):
                ffprobe_exe = cand
    except Exception:
        pass
    if not ffprobe_exe:
        ffprobe_exe = shutil.which("ffprobe") or ""

    # 1) ffprobe (falls installiert)
    if ffprobe_exe:
        try:
            res = subprocess.run(
                [ffprobe_exe, "-v", "quiet", "-print_format", "json", "-show_chapters", "-show_format", path],
                capture_output=True,
                timeout=4,
                creationflags=flags,
            )
            if res.returncode == 0 and res.stdout:
                data = json.loads(res.stdout.decode("utf-8", "replace"))
                fmt = data.get("format") or {}
                try:
                    duration_sec = max(0.0, float(fmt.get("duration") or 0.0))
                except Exception:
                    pass
                for idx, ch in enumerate(data.get("chapters") or [], start=1):
                    try:
                        st = max(0.0, float(ch.get("start_time") or 0.0))
                        en = max(st, float(ch.get("end_time") or st))
                        tags = ch.get("tags") or {}
                        title = str(tags.get("title") or tags.get("TITLE") or f"Kapitel {idx}").strip()
                        chapters.append({"title": title, "start": round(st, 2), "end": round(en, 2)})
                    except Exception:
                        pass
        except Exception:
            pass

    # 2) ffmpeg -i (stderr) – funktioniert auf jedem PC mit ffmpeg.exe auch ohne ffprobe/mutagen!
    if (not chapters or duration_sec <= 0) and ff_exe and os.path.isfile(ff_exe):
        try:
            res = subprocess.run(
                [ff_exe, "-hide_banner", "-i", path],
                capture_output=True,
                timeout=4,
                creationflags=flags,
            )
            stderr_txt = (res.stderr or b"").decode("utf-8", "replace")
            if duration_sec <= 0:
                dm = re.search(r"Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)", stderr_txt)
                if dm:
                    duration_sec = int(dm.group(1)) * 3600.0 + int(dm.group(2)) * 60.0 + float(dm.group(3))
            if not chapters:
                cur_ch = None
                for raw_ln in stderr_txt.splitlines():
                    cm = re.match(r"^\s*Chapter\s+#\d+:\d+:\s*start\s+([0-9.]+),\s*end\s+([0-9.]+)", raw_ln)
                    if cm:
                        if cur_ch is not None:
                            chapters.append(cur_ch)
                        st = max(0.0, float(cm.group(1)))
                        en = max(st, float(cm.group(2)))
                        cur_ch = {"title": f"Kapitel {len(chapters) + 1}", "start": round(st, 2), "end": round(en, 2)}
                    elif cur_ch is not None:
                        tm = re.match(r"^\s*title\s*:\s*(.+)$", raw_ln, re.IGNORECASE)
                        if tm:
                            t = tm.group(1).strip()
                            if t:
                                cur_ch["title"] = t
                        elif re.match(r"^\s*Stream\s+#", raw_ln):
                            chapters.append(cur_ch)
                            cur_ch = None
                if cur_ch is not None:
                    chapters.append(cur_ch)
        except Exception:
            pass

    # 3) mutagen MP4-Kapitel Fallback (.m4b / .m4a)
    if not chapters and os.path.splitext(path)[1].lower() in {".m4b", ".m4a", ".mp4"}:
        try:
            from mutagen.mp4 import MP4
            mf = MP4(path)
            if duration_sec <= 0 and getattr(mf, "info", None):
                duration_sec = max(0.0, float(getattr(mf.info, "length", 0.0) or 0.0))
            ch_list = getattr(mf, "chapters", None) or []
            for idx, ch in enumerate(ch_list, start=1):
                st = max(0.0, float(getattr(ch, "start", 0.0) or 0.0))
                title = str(getattr(ch, "title", "") or f"Kapitel {idx}").strip()
                chapters.append({"title": title, "start": round(st, 2), "end": round(st, 2)})
        except Exception:
            pass

    return chapters, round(duration_sec, 2)


def _parse_txt_or_cue_chapters(audio_path: str) -> tuple:
    """Liest YouTube-Zeitstempel aus Begleit-.txt (Beschreibung/Kapitel) oder .cue-Dateien im Ordner."""
    folder = os.path.dirname(audio_path)
    if not folder or not os.path.isdir(folder):
        return [], ""
    try:
        entries = sorted(os.listdir(folder))
    except Exception:
        return [], ""

    base_norm = _norm_audio_stem(os.path.basename(audio_path))
    txt_cands = []
    cue_cands = []
    for fn in entries:
        low = fn.lower()
        full = os.path.join(folder, fn)
        if not os.path.isfile(full) or file_service.is_cloud_placeholder_or_stream(full):
            continue
        if low.endswith(".txt"):
            cn = _norm_audio_stem(fn)
            if any(k in low for k in ("beschreibung", "chapter", "kapitel", "inhalt", "tracklist")) or (cn and base_norm and (cn in base_norm or base_norm in cn)):
                txt_cands.append(full)
        elif low.endswith(".cue"):
            cue_cands.append(full)

    # 1) .txt mit YouTube-Zeitstempeln (z. B. "00:00:00 Prolog" oder "Kapitel 2 - 00:35:10")
    ts_lead = re.compile(r"^\s*[\[\(]?(\d{1,2}:\d{2}(?::\d{2})?)[\]\)]?\s*[-–—:|•]?\s*(.+?)\s*$")
    ts_trail = re.compile(r"^\s*(.+?)\s*[-–—:|]\s*[\[\(]?(\d{1,2}:\d{2}(?::\d{2})?)[\]\)]?\s*$")
    for fp in txt_cands:
        try:
            if os.path.getsize(fp) > 512 * 1024:
                continue
            with open(fp, "r", encoding="utf-8-sig", errors="replace") as f:
                lines = f.readlines()
        except Exception:
            continue
        found = []
        seen_t = set()
        for ln in lines:
            s = ln.strip()
            if not s or len(s) > 180:
                continue
            m = ts_lead.match(s)
            ts_str, title = ("", "")
            if m:
                ts_str, title = m.group(1), m.group(2).strip(" -–—:|•")
            else:
                m2 = ts_trail.match(s)
                if m2:
                    title, ts_str = m2.group(1).strip(" -–—:|•"), m2.group(2)
            if not ts_str or not title:
                continue
            sec = _parse_srt_timestamp(ts_str)
            if sec < 0:
                continue
            sec_i = int(round(sec))
            if sec_i in seen_t:
                continue
            seen_t.add(sec_i)
            found.append({"title": title[:100], "start": round(sec, 2), "end": round(sec, 2)})
        if len(found) >= 2:
            found.sort(key=lambda c: c["start"])
            return found, "txt"

    # 2) .cue-Sheet
    for fp in cue_cands:
        try:
            with open(fp, "r", encoding="utf-8-sig", errors="replace") as f:
                lines = f.readlines()
        except Exception:
            continue
        found = []
        cur_title = ""
        in_track = False
        for ln in lines:
            s = ln.strip()
            if s.upper().startswith("TRACK "):
                in_track = True
                cur_title = ""
            elif in_track and s.upper().startswith("TITLE "):
                cur_title = s[6:].strip().strip('"').strip("'")
            elif in_track and s.upper().startswith("INDEX 01 "):
                m = re.match(r"INDEX\s+01\s+(\d+):(\d{2}):(\d{2})", s, re.IGNORECASE)
                if m:
                    sec = int(m.group(1)) * 60.0 + int(m.group(2)) + int(m.group(3)) / 75.0
                    found.append({"title": cur_title or f"Kapitel {len(found) + 1}", "start": round(sec, 2), "end": round(sec, 2)})
        if len(found) >= 2:
            found.sort(key=lambda c: c["start"])
            return found, "cue"

    return [], ""


_SRT_CHAPTER_RE = re.compile(
    r"\b(prolog|epilog|vorwort|nachwort|einleitung|"
    r"(?:kapitel|chapter|teil|abschnitt|buch)\s+"
    r"(?:\d{1,3}|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|"
    r"dreizehn|vierzehn|fünfzehn|sechzehn|siebzehn|achtzehn|neunzehn|zwanzig|[ivxlcdm]{1,5}))\b",
    re.IGNORECASE,
)


def _extract_srt_chapter_cues(blocks: list) -> list:
    """Erkennt gesprochene Kapitel-Ansagen (Prolog, Kapitel 1, Epilog ...) in SRT-Blöcken."""
    cues = []
    last_st = -999.0
    for st, en, text in blocks:
        m = _SRT_CHAPTER_RE.search(text)
        if not m:
            continue
        if st - last_st < 30.0:
            continue
        # Kurze/klare Ansagen bevorzugen (keine Mitten-im-Satz-Nennung bei langen Sätzen außer Prolog/Epilog)
        cue_word = m.group(1).strip()
        if len(text) > 75 and cue_word.lower() not in {"prolog", "epilog"}:
            continue
        title = cue_word[:1].upper() + cue_word[1:]
        cues.append({"title": title, "start": round(st, 2), "end": round(en, 2)})
        last_st = st
    return cues


def _extract_audio_chapters(path: str, duration_hint: float = 0.0) -> dict:
    """4-Stufen-Kapitelerkennung: 1) Eingebettet (ffprobe/ffmpeg/mutagen), 2) .txt/.cue, 3) .srt-Ansagen, 4) 30-Min.-Abschnitte."""
    empty = {"chapters": [], "chapter_source": "", "duration_sec": 0.0, "has_srt": False, "srt_name": ""}
    if not path or not os.path.isfile(path):
        return empty
    if file_service.is_cloud_placeholder_or_stream(path):
        return empty

    folder = os.path.dirname(path)
    try:
        mtime = int(os.path.getmtime(path))
    except Exception:
        mtime = 0
    try:
        fmtime = int(os.path.getmtime(folder)) if folder else 0
    except Exception:
        fmtime = 0

    dur_hint_i = int(round(max(0.0, float(duration_hint or 0.0))))
    cache_key = (os.path.normcase(os.path.abspath(path)), mtime, fmtime, dur_hint_i // 60)
    if cache_key in _AUDIO_CHAPTERS_CACHE:
        cached = _AUDIO_CHAPTERS_CACHE[cache_key]
        return {**cached, "chapters": list(cached["chapters"])}

    srt_path = _find_companion_srt(path)
    srt_name = os.path.basename(srt_path) if srt_path else ""

    # Stufe 1: Eingebettete Kapitel & Dauer
    chapters, probed_dur = _probe_audio_chapters_and_duration(path)
    eff_dur = max(probed_dur, float(duration_hint or 0.0))
    source = "embedded" if chapters else ""

    # Stufe 2: Zeitstempel in Begleit-.txt / .cue
    if not chapters:
        txt_chs, txt_src = _parse_txt_or_cue_chapters(path)
        if txt_chs:
            chapters = txt_chs
            source = txt_src

    # Stufe 3: Gesprochene Kapitel aus Begleit-.srt
    srt_cues = []
    if not chapters and srt_path:
        blocks = _parse_srt_blocks(srt_path)
        if eff_dur <= 0 and blocks:
            eff_dur = float(blocks[-1][1] or 0.0)
        srt_cues = _extract_srt_chapter_cues(blocks)
        if len(srt_cues) >= 2:
            chapters = srt_cues
            source = "srt"

    # Stufe 4: Automatische 30-Min.-Abschnitte für lange Hörbücher ohne eigene Kapitel
    if not chapters:
        is_ab_path = bool(re.search(r"h[öo]rbuch|hoerb[üu]cher|audiobook|podcast|\.m4b$", path, re.IGNORECASE))
        min_auto_dur = 1800.0 if is_ab_path else 2700.0
        if eff_dur >= min_auto_dur:
            step = 3600 if eff_dur > 54000 else 1800
            auto_chs = []
            t = 0
            idx = 1
            while t <= eff_dur - 300:
                auto_chs.append({"title": f"Abschnitt {idx}", "start": float(t), "end": float(min(eff_dur, t + step))})
                t += step
                idx += 1
            # Vereinzelte SRT-Treffer (z. B. Epilog bei 6:31:29) sauber dazumischen
            for cue in srt_cues:
                if not any(abs(c["start"] - cue["start"]) < 20.0 for c in auto_chs):
                    auto_chs.append(cue)
            auto_chs.sort(key=lambda c: float(c.get("start") or 0.0))
            chapters = auto_chs
            source = "auto"
        elif srt_cues:
            chapters = srt_cues
            source = "srt"

    chapters.sort(key=lambda c: float(c.get("start") or 0.0))
    result = {
        "chapters": chapters,
        "chapter_source": source,
        "duration_sec": round(eff_dur, 2),
        "has_srt": bool(srt_path),
        "srt_name": srt_name,
    }
    if len(_AUDIO_CHAPTERS_CACHE) > 250:
        _AUDIO_CHAPTERS_CACHE.clear()
    _AUDIO_CHAPTERS_CACHE[cache_key] = result
    return {**result, "chapters": list(chapters)}


@app.route("/api/audio-progress", methods=["GET", "POST"])
def api_audio_progress():
    import json
    if request.method == "GET":
        path = (request.args.get("path") or "").strip()
        if not path:
            return jsonify({"ok": False, "error": "Pfad fehlt"}), 400
        try:
            dur_hint = float(request.args.get("duration") or 0.0)
        except Exception:
            dur_hint = 0.0
        prog = file_service.get_audio_progress(path)
        ch_info = _extract_audio_chapters(path, duration_hint=max(dur_hint, float(prog.get("duration") or 0.0)))
        eff_dur = float(prog.get("duration") or 0.0) or float(ch_info.get("duration_sec") or 0.0)
        return jsonify({
            "ok": True,
            **prog,
            "duration": eff_dur,
            "chapters": ch_info.get("chapters") or [],
            "chapter_source": ch_info.get("chapter_source") or "",
            "has_srt": bool(ch_info.get("has_srt")),
            "srt_name": ch_info.get("srt_name") or "",
        })

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        try:
            raw = request.get_data(as_text=True) or ""
            data = json.loads(raw) if raw.strip() else {}
        except Exception:
            data = {}
    path = (data.get("path") or "").strip()
    if not path:
        return jsonify({"ok": False, "error": "Pfad fehlt"}), 400
    position = float(data.get("position") or 0.0)
    duration = float(data.get("duration") or 0.0)
    device = (data.get("device") or "").strip() or _dlna_guess_client_name(request)
    reset = bool(data.get("reset"))
    saved = file_service.save_audio_progress(path, position=position, duration=duration, device=device, reset=reset)
    return jsonify({"ok": True, **saved})


@app.route("/api/audio-srt-search", methods=["GET"])
def api_audio_srt_search():
    path = (request.args.get("path") or "").strip()
    q = (request.args.get("q") or "").strip()
    try:
        limit = max(1, min(100, int(request.args.get("limit") or 40)))
    except Exception:
        limit = 40
    if not path:
        return jsonify({"ok": False, "error": "Pfad fehlt"}), 400
    srt_path = _find_companion_srt(path)
    if not srt_path:
        return jsonify({"ok": True, "has_srt": False, "srt_name": "", "total": 0, "hits": []})
    if len(q) < 2:
        return jsonify({"ok": True, "has_srt": True, "srt_name": os.path.basename(srt_path), "total": 0, "hits": []})

    blocks = _parse_srt_blocks(srt_path)
    terms = [t for t in re.split(r"\s+", q.lower()) if t]
    hits = []
    total = 0
    last_hit_st = -999.0
    n = len(blocks)
    for i in range(n):
        st, _en, txt = blocks[i]
        window_txt = txt
        if i + 1 < n and (blocks[i + 1][0] - st) <= 6.0:
            next_txt = blocks[i + 1][2]
            if next_txt.lower() not in txt.lower():
                window_txt = (txt + " " + next_txt).strip()
        low = window_txt.lower()
        if all(t in low for t in terms):
            if st - last_hit_st < 6.0:
                continue
            last_hit_st = st
            total += 1
            if len(hits) < limit:
                snippet = window_txt
                if len(snippet) > 96:
                    pos0 = low.find(terms[0])
                    start_i = max(0, pos0 - 24)
                    snippet = ("…" if start_i > 0 else "") + snippet[start_i:start_i + 92].strip() + ("…" if start_i + 92 < len(window_txt) else "")
                hits.append({"time": round(st, 1), "text": snippet})

    return jsonify({
        "ok": True,
        "has_srt": True,
        "srt_name": os.path.basename(srt_path),
        "total": total,
        "hits": hits,
    })


@app.route("/api/audio-bookmarks/add", methods=["POST"])
def api_audio_bookmarks_add():
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    if not path:
        return jsonify({"ok": False, "error": "Pfad fehlt"}), 400
    time_sec = float(data.get("time") or 0.0)
    label = (data.get("label") or "").strip()
    device = (data.get("device") or "").strip() or _dlna_guess_client_name(request)
    res = file_service.add_audio_bookmark(path, time_sec=time_sec, label=label, device=device)
    return jsonify({"ok": True, **res})


@app.route("/api/audio-bookmarks/delete", methods=["POST"])
def api_audio_bookmarks_delete():
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    bm_id = (data.get("id") or "").strip()
    if not path or not bm_id:
        return jsonify({"ok": False, "error": "Pfad oder ID fehlt"}), 400
    res = file_service.delete_audio_bookmark(path, bm_id=bm_id)
    return jsonify({"ok": True, **res})


@app.route("/api/audio-covers", methods=["GET"])
def api_audio_covers():
    """Liefert alle eindeutigen Cover-Bilder eines Songs/Albums (eingebettet + Ordner + Front/Back/Booklet/Sleeves)."""
    import hashlib
    import urllib.parse

    path = (request.args.get("path") or "").strip()
    if not path or not os.path.exists(path):
        return jsonify({"covers": []})

    covers = []
    seen_hashes = set()
    seen_paths = set()

    def _hash_bytes(data: bytes) -> str:
        return hashlib.md5(data).hexdigest()

    def _hash_file(fp: str) -> str:
        try:
            h = hashlib.md5()
            with open(fp, "rb") as fh:
                while True:
                    chunk = fh.read(65536)
                    if not chunk:
                        break
                    h.update(chunk)
            return h.hexdigest()
        except Exception:
            return fp.lower()

    def _add_file_cover(fp: str, scope: str = "folder", read_only: bool = False):
        if len(covers) >= 20:
            return
        if file_service.is_cloud_placeholder_or_stream(fp):
            return
        np = os.path.normcase(os.path.abspath(fp))
        if np in seen_paths:
            return
        seen_paths.add(np)
        fh = _hash_file(fp)
        if fh in seen_hashes:
            return
        seen_hashes.add(fh)
        label = os.path.splitext(os.path.basename(fp))[0]
        covers.append({
            "url": "/api/preview?path=" + urllib.parse.quote(fp),
            "label": label,
            "file_path": fp,
            "is_embedded": False,
            "scope": scope,
            "read_only": read_only,
        })

    if os.path.isdir(path):
        # Nr. 1: gemeinsames eingebettetes Album-Cover (falls vorhanden)
        alb_emb_data, _, alb_sample_audio = _get_shared_embedded_album_cover(path)
        if alb_emb_data and alb_sample_audio:
            seen_hashes.add(_hash_bytes(alb_emb_data))
            covers.append({
                "url": "/api/audio-cover?path=" + urllib.parse.quote(alb_sample_audio) + "&embedded=1",
                "label": "Eingebettet (Album)",
                "file_path": "",
                "is_embedded": True,
                "scope": "folder",
                "read_only": True,
            })
        # Zusätzlich: offizielle manuelle Album-Cover (bis zu 3 Stk., keine zufälligen Bilder)
        for img_p in _list_album_only_dir_cover_images(path):
            _add_file_cover(img_p, scope="folder", read_only=False)
        manual_cnt = sum(1 for c in covers if not c.get("is_embedded"))
        return jsonify({"covers": covers, "isolated": False, "manual_count": manual_cnt, "max_manual": 3})

    # 1) Eingebettetes Cover & Basis-Tags aus MP3/FLAC/M4A (nur bei lokal vorhandenen Dateien — kein Cloud-Download!)
    audio_tags = {"artist": "", "album": "", "title": ""}
    song_has_embedded = False
    if not file_service.is_cloud_placeholder_or_stream(path):
        try:
            audio_tags = _extract_audio_basic_tags(path)
        except Exception:
            pass
        try:
            emb_data, _ = _extract_embedded_cover_bytes(path)
            if emb_data:
                song_has_embedded = True
                seen_hashes.add(_hash_bytes(emb_data))
                covers.append({
                    "url": "/api/audio-cover?path=" + urllib.parse.quote(path) + "&embedded=1",
                    "label": "Eingebettet",
                    "file_path": "",
                    "is_embedded": True,
                    "scope": "song",
                    "read_only": False,
                })
        except Exception:
            pass

    track_dir = os.path.dirname(path)
    track_dir_name = os.path.basename(track_dir.rstrip("\\/"))
    stem = os.path.splitext(os.path.basename(path))[0]

    # 2) Exakte manuelle Song-Sidecars (<SongStem>.jpg / - Cover 2/3.jpg)
    filtered_dir_imgs = _filter_dir_cover_images_for_track(_list_dir_cover_images(track_dir), track_dir, path)
    song_sidecar_imgs = []
    for img_p in filtered_dir_imgs:
        if _is_exact_track_cover_image(img_p, stem):
            song_sidecar_imgs.append(img_p)

    has_song_sidecar = False
    for img_p in song_sidecar_imgs:
        prev_len = len(covers)
        _add_file_cover(img_p, scope="song", read_only=False)
        if len(covers) > prev_len:
            has_song_sidecar = True

    song_manual_cnt = sum(1 for c in covers if c.get("scope") == "song" and not c.get("is_embedded"))

    # 3) Album-Cover IMMER zusätzlich im Wechsel anhängen (NUR offizielle Album-Cover, NIEMALS zufällige Bilder, ohne Duplikate!)
    alb_emb_data, _, alb_sample_audio = _get_shared_embedded_album_cover(track_dir)
    if alb_emb_data and alb_sample_audio:
        eh = _hash_bytes(alb_emb_data)
        if eh not in seen_hashes:
            seen_hashes.add(eh)
            covers.append({
                "url": "/api/audio-cover?path=" + urllib.parse.quote(alb_sample_audio) + "&embedded=1",
                "label": "Eingebettet (Album)",
                "file_path": "",
                "is_embedded": True,
                "scope": "folder",
                "read_only": True,
            })

    for img_p in _list_album_only_dir_cover_images(track_dir):
        _add_file_cover(img_p, scope="folder", read_only=False)

    # 4) Falls CD-/Disc-Unterordner (z. B. Prince\cd 1 - One Nite Alone): offizielle Bilder des Eltern-Albumordners!
    parent_dir = os.path.dirname(track_dir)
    is_disc_sub = _is_disc_subfolder_name(track_dir_name) and bool(parent_dir) and os.path.isdir(parent_dir)
    if is_disc_sub:
        for img_p in _list_album_only_dir_cover_images(parent_dir):
            _add_file_cover(img_p, scope="folder", read_only=False)

    # 5) Typische Cover-/Booklet-Unterordner (sleeves, scans, artwork, covers, booklet, inlay)
    art_sub_names = {"sleeves", "scans", "artwork", "covers", "cover", "booklet", "inlay", "art"}
    search_bases = [track_dir] + ([parent_dir] if is_disc_sub else [])
    for base_d in search_bases:
        if len(covers) >= 20:
            break
        try:
            for entry in sorted(os.scandir(base_d), key=lambda e: e.name.lower()):
                if entry.is_dir() and entry.name.lower() in art_sub_names:
                    for img_p in _list_dir_cover_images(entry.path):
                        _add_file_cover(img_p, scope="folder", read_only=False)
                        if len(covers) >= 20:
                            break
        except Exception:
            pass

    return jsonify({"covers": covers, "isolated": False, "manual_count": song_manual_cnt, "max_manual": 3, "tags": audio_tags})


def _clean_tv_album_title(name: str) -> str:
    import re
    s = (name or "").strip()
    s = re.sub(r"\s*\(\d{1,2}\.\d{1,2}\.\d{4}\)\s*$", "", s).strip()
    return s


def _clean_tv_track_title(name: str) -> str:
    import re
    base = os.path.splitext(os.path.basename(name or ""))[0].strip()
    stripped = re.sub(r"^\d{1,3}(?:\.\s*|\s+[-–]\s+|\s*[-–_]\s*(?=[A-Za-z0-9ÄÖÜäöüß]))", "", base).strip()
    return stripped or base


def _load_tv_cover_pil_images(audio_path: str, max_covers: int = 6):
    """Lädt alle eindeutigen Cover eines Songs (eingebettet + Ordner + Booklet, bis max_covers) als PIL-Images + Cache-Signatur."""
    from io import BytesIO
    from PIL import Image
    import hashlib

    imgs = []
    sigs = []
    seen_hashes = set()

    # 1) Eingebettetes Cover aus der Audiodatei
    if not file_service.is_cloud_placeholder_or_stream(audio_path):
        try:
            emb_data, _ = _extract_embedded_cover_bytes(audio_path)
            if emb_data:
                h = hashlib.md5(emb_data).hexdigest()
                seen_hashes.add(h)
                imgs.append(Image.open(BytesIO(emb_data)).convert("RGB"))
                sigs.append("emb_" + h[:10])
        except Exception:
            pass

    def _try_add_file(fp: str):
        if len(imgs) >= max_covers:
            return
        if not fp or file_service.is_cloud_placeholder_or_stream(fp):
            return
        try:
            with open(fp, "rb") as fh:
                raw = fh.read()
            if not raw:
                return
            h = hashlib.md5(raw).hexdigest()
            if h in seen_hashes:
                return
            seen_hashes.add(h)
            imgs.append(Image.open(BytesIO(raw)).convert("RGB"))
            sigs.append("f_" + h[:10])
        except Exception:
            pass

    track_dir = os.path.dirname(audio_path)
    track_dir_name = os.path.basename(track_dir.rstrip("\\/"))
    stem = os.path.splitext(os.path.basename(audio_path))[0]
    filtered_dir_imgs = _filter_dir_cover_images_for_track(_list_dir_cover_images(track_dir), track_dir, audio_path)
    song_sidecar_imgs = []
    folder_level_imgs = []
    for img_p in filtered_dir_imgs:
        if _is_exact_track_cover_image(img_p, stem):
            song_sidecar_imgs.append(img_p)
        else:
            folder_level_imgs.append(img_p)

    has_song_sidecar = False
    for img_p in song_sidecar_imgs:
        prev_len = len(imgs)
        _try_add_file(img_p)
        if len(imgs) > prev_len:
            has_song_sidecar = True

    if len(imgs) < max_covers:
        alb_emb_data, _, _ = _get_shared_embedded_album_cover(track_dir)
        if alb_emb_data:
            try:
                h = hashlib.md5(alb_emb_data).hexdigest()
                if h not in seen_hashes:
                    seen_hashes.add(h)
                    imgs.append(Image.open(BytesIO(alb_emb_data)).convert("RGB"))
                    sigs.append("aemb_" + h[:10])
            except Exception:
                pass

    for img_p in _list_album_only_dir_cover_images(track_dir):
        _try_add_file(img_p)

    parent_dir = os.path.dirname(track_dir)
    is_disc_sub = _is_disc_subfolder_name(track_dir_name) and bool(parent_dir) and os.path.isdir(parent_dir)
    if is_disc_sub and len(imgs) < max_covers:
        for img_p in _list_album_only_dir_cover_images(parent_dir):
            _try_add_file(img_p)

    art_sub_names = {"sleeves", "scans", "artwork", "covers", "cover", "booklet", "inlay", "art"}
    for base_d in ([track_dir] + ([parent_dir] if is_disc_sub else [])):
        if len(imgs) >= max_covers:
            break
        try:
            for entry in sorted(os.scandir(base_d), key=lambda e: e.name.lower()):
                if entry.is_dir() and entry.name.lower() in art_sub_names:
                    for img_p in _list_dir_cover_images(entry.path):
                        _try_add_file(img_p)
                        if len(imgs) >= max_covers:
                            break
        except Exception:
            pass

    return imgs, ("_".join(sigs) if sigs else "nocover")


def _load_tv_cover_pil_image(audio_path: str):
    """Lädt das primäre Cover (eingebettet oder Ordner-Bild) als PIL-Image + Cache-Signatur."""
    imgs, sig = _load_tv_cover_pil_images(audio_path, max_covers=1)
    return (imgs[0] if imgs else None), sig


def _render_airplay_tv_poster(audio_path: str, out_img: str, cover_img=None):
    """Erzeugt eine gestochen scharfe 1920x1080 Full-HD-TV-Ansicht (seidiger Ambient-Hintergrund + großes Cover + Titel/Album)."""
    from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageOps

    W, H = 1920, 1080
    if cover_img is not None:
        # 2-stufiges Ambient-Smoothing (wie Apple Music / tvOS): entfernt Kanten/Blockmuster komplett
        small = ImageOps.fit(cover_img, (160, 90), method=Image.Resampling.LANCZOS)
        small = small.filter(ImageFilter.GaussianBlur(radius=18))
        bg = small.resize((W, H), resample=Image.Resampling.BICUBIC)
        bg = bg.filter(ImageFilter.GaussianBlur(radius=24))
        # Sanft abdunkeln + warme Tiefe erhalten
        overlay = Image.new("RGB", (W, H), (8, 12, 24))
        bg = Image.blend(bg, overlay, 0.68)
    else:
        # Seidiger tiefblauer Verlauf
        grad_small = Image.new("RGB", (64, 36))
        gpx = grad_small.load()
        for gy in range(36):
            for gx in range(64):
                tx = gx / 63.0
                ty = gy / 35.0
                r = int(10 + 14 * (1.0 - tx) * (1.0 - ty * 0.5))
                g = int(16 + 24 * (1.0 - tx * 0.7) * (1.0 - ty * 0.4))
                b = int(32 + 48 * (1.0 - tx * 0.5) * (1.0 - ty * 0.3))
                gpx[gx, gy] = (r, g, b)
        bg = grad_small.resize((W, H), resample=Image.Resampling.BICUBIC)

    # Weiche Vignette (dunklere Ränder -> mehr Tiefe, weniger Banding auf QLED/OLED)
    vig_small = Image.new("L", (160, 90), 0)
    vpx = vig_small.load()
    for vy in range(90):
        dy = (vy - 45.0) / 45.0
        for vx in range(160):
            dx = (vx - 62.0) / 98.0  # leicht nach links zum Cover verschoben
            dist = min(1.0, (dx * dx + dy * dy) ** 0.5)
            vpx[vx, vy] = int(max(0, min(145, (dist ** 1.6) * 145)))
    vig_alpha = vig_small.resize((W, H), resample=Image.Resampling.BICUBIC)
    vig_layer = Image.new("RGBA", (W, H), (4, 7, 15, 255))
    vig_layer.putalpha(vig_alpha)

    canvas = Image.alpha_composite(bg.convert("RGBA"), vig_layer)

    # Feines, unsichtbares Dithering gegen 8-Bit-H.264-Banding in dunklen Verläufen
    try:
        noise = Image.effect_noise((W, H), 3.2).convert("L")
        noise_rgba = Image.merge("RGBA", (noise, noise, noise, Image.new("L", (W, H), 6)))
        canvas = Image.alpha_composite(canvas, noise_rgba)
    except Exception:
        pass

    # Linke Seite: Album-Cover VOLLSTÄNDIG (nie beschnitten!) im Spaltenfeld 740 x 900, Seitenverhältnis bleibt erhalten
    cov_size = 740          # Spaltenbreite (Text rechts startet danach)
    col_max_h = 900         # max. Höhe (Hochformat-Cover füllen die Bildhöhe)
    cov_x_col = 140
    radius = 36

    if cover_img is not None:
        sc = min(cov_size / float(cover_img.width), col_max_h / float(cover_img.height))
        cw = max(1, int(round(cover_img.width * sc)))
        ch = max(1, int(round(cover_img.height * sc)))
    else:
        cw = ch = cov_size
    cov_x = cov_x_col + (cov_size - cw) // 2
    cov_y = (H - ch) // 2

    shadow_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow_layer)
    sdraw.rounded_rectangle(
        [cov_x, cov_y + 22, cov_x + cw, cov_y + ch + 22],
        radius=radius,
        fill=(0, 0, 0, 165),
    )
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=34))
    canvas = Image.alpha_composite(canvas, shadow_layer)

    mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, cw, ch], radius=radius, fill=255)

    if cover_img is not None:
        cov_fit = cover_img.resize((cw, ch), resample=Image.Resampling.LANCZOS).convert("RGBA")
        cov_fit.putalpha(mask)
        canvas.paste(cov_fit, (cov_x, cov_y), cov_fit)
    else:
        ph = Image.new("RGBA", (cov_size, cov_size), (30, 41, 59, 255))
        pdraw = ImageDraw.Draw(ph)
        pdraw.rounded_rectangle([3, 3, cov_size - 4, cov_size - 4], radius=radius, outline=(71, 85, 105, 255), width=4)
        pdraw.ellipse([252, 444, 352, 524], fill=(96, 165, 250, 255))
        pdraw.ellipse([418, 406, 518, 486], fill=(96, 165, 250, 255))
        pdraw.rectangle([334, 224, 355, 482], fill=(96, 165, 250, 255))
        pdraw.rectangle([500, 190, 521, 444], fill=(96, 165, 250, 255))
        pdraw.polygon([(334, 224), (521, 186), (521, 224), (334, 262)], fill=(96, 165, 250, 255))
        ph.putalpha(mask)
        canvas.paste(ph, (cov_x, cov_y), ph)

    # Rechte Seite: gestochen scharfer Titel & Album vertikal zentriert
    draw = ImageDraw.Draw(canvas)

    def _load_font(paths, size):
        for fp in paths:
            if os.path.isfile(fp):
                try:
                    return ImageFont.truetype(fp, size)
                except Exception:
                    pass
        return ImageFont.load_default()

    font_title = _load_font([r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\arialbd.ttf"], 66)
    font_album = _load_font([r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\arial.ttf"], 40)

    raw_title = _clean_tv_track_title(audio_path)
    raw_album = os.path.basename(os.path.dirname(audio_path).rstrip("\\/"))
    album_text = _clean_tv_album_title(raw_album)

    def _wrap_text(text, font, max_w, max_lines):
        words = (text or "").split()
        if not words:
            return []
        lines = []
        cur = words[0]
        for w in words[1:]:
            test = cur + " " + w
            bbox = draw.textbbox((0, 0), test, font=font)
            if (bbox[2] - bbox[0]) <= max_w:
                cur = test
            else:
                lines.append(cur)
                cur = w
                if len(lines) >= max_lines - 1:
                    break
        lines.append(cur)
        if len(lines) > max_lines:
            lines = lines[:max_lines]
        last = lines[-1]
        while len(last) > 3:
            bbox = draw.textbbox((0, 0), last, font=font)
            if (bbox[2] - bbox[0]) <= max_w:
                break
            last = last[:-2].rstrip() + "…"
        lines[-1] = last
        return lines

    text_x = cov_x_col + cov_size + 84
    text_max_w = W - text_x - 96
    title_lines = _wrap_text(raw_title, font_title, text_max_w, 3)
    album_lines = _wrap_text(album_text, font_album, text_max_w, 2) if album_text else []

    title_lh = 84
    album_lh = 56
    block_h = len(title_lines) * title_lh + (28 + len(album_lines) * album_lh if album_lines else 0)
    cur_y = max(130, (H - block_h) // 2)

    for line in title_lines:
        draw.text((text_x, cur_y + 3), line, font=font_title, fill=(0, 0, 0, 150))
        draw.text((text_x, cur_y), line, font=font_title, fill=(255, 255, 255, 255))
        cur_y += title_lh

    if album_lines:
        cur_y += 28
        for line in album_lines:
            draw.text((text_x, cur_y + 2), line, font=font_album, fill=(0, 0, 0, 130))
            draw.text((text_x, cur_y), line, font=font_album, fill=(203, 213, 225, 245))
            cur_y += album_lh

    # Verlustfreies BMP als Eingang für FFmpeg -> keinerlei JPEG-Blockartefakte!
    canvas.convert("RGB").save(out_img, format="BMP")


def _build_airplay_tv_mp4(audio_path: str, allow_cloud: bool = False, rotate_covers: bool = True, cover_sec: int = None):
    """Erstellt (oder liefert gecacht) ein universelles 1920x1080 Full-HD H.264+AAC MP4 mit seidigem Cover-Hintergrund (inkl. einstellbarem Cover-Wechsel) für Samsung Neo QLED & Apple TV."""
    import hashlib
    import re
    import subprocess
    import tempfile

    if not audio_path or not os.path.isfile(audio_path):
        return None, 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(audio_path):
        return None, 423

    ff_exe, vcodec = _find_ffmpeg_and_encoder()
    if not ff_exe or not vcodec:
        return None, 501
    acodec = _FFMPEG_CACHE.get("acodec") or "aac"

    try:
        slide_sec = int(round(float(cover_sec))) if cover_sec is not None else file_service.get_cover_rotate_sec()
    except Exception:
        slide_sec = file_service.get_cover_rotate_sec()
    slide_sec = max(3, min(120, slide_sec))

    cover_imgs, cover_sig = _load_tv_cover_pil_images(audio_path, max_covers=(6 if rotate_covers else 1))
    use_multi = bool(rotate_covers and len(cover_imgs) >= 2)
    st = os.stat(audio_path)
    key_raw = f"v7|{os.path.abspath(audio_path)}|{st.st_mtime_ns}|{st.st_size}|rot={1 if use_multi else 0}|sec={slide_sec if use_multi else 0}|{cover_sig}"
    key = hashlib.sha256(key_raw.encode("utf-8", "replace")).hexdigest()[:16]

    cache_dir = os.path.join(tempfile.gettempdir(), "dsm_airplay_tv")
    os.makedirs(cache_dir, exist_ok=True)
    final_mp4 = os.path.join(cache_dir, f"tv_{key}.mp4")

    if os.path.isfile(final_mp4) and os.path.getsize(final_mp4) > 1024:
        return final_mp4, 200

    with _AIRPLAY_TV_LOCK_GUARD:
        lock = _AIRPLAY_TV_KEY_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _AIRPLAY_TV_KEY_LOCKS[key] = lock

    with lock:
        if os.path.isfile(final_mp4) and os.path.getsize(final_mp4) > 1024:
            return final_mp4, 200

        cleanup_files = []
        tmp_mp4 = os.path.join(cache_dir, f"tv_{key}_{os.getpid()}.tmp.mp4")
        cleanup_files.append(tmp_mp4)
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            # Exakte Audiodauer auslesen, damit das Video exakt mit dem Lied endet
            dur_sec = 0.0
            dur_args = []
            try:
                pr = subprocess.run(
                    [ff_exe, "-hide_banner", "-i", audio_path],
                    capture_output=True,
                    timeout=6,
                    creationflags=flags,
                )
                m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", pr.stderr.decode("utf-8", "replace"))
                if m:
                    dur_sec = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
                    if dur_sec > 0.5:
                        dur_args = ["-t", f"{dur_sec:.2f}"]
            except Exception:
                pass

            # Für lange Hörbücher (> 20 Min.) nur 1 Poster mit niedriger Framerate -> schnell & seekbar!
            is_long_audio = bool(dur_sec > 1200.0)
            if is_long_audio:
                use_multi = False

            if use_multi:
                slide_bmps = []
                for idx_c, cimg in enumerate(cover_imgs):
                    sbmp = os.path.join(cache_dir, f"poster_{key}_{os.getpid()}_{idx_c}.bmp")
                    _render_airplay_tv_poster(audio_path, sbmp, cover_img=cimg)
                    slide_bmps.append(sbmp)
                    cleanup_files.append(sbmp)
                concat_txt = os.path.join(cache_dir, f"slides_{key}_{os.getpid()}.txt")
                cleanup_files.append(concat_txt)
                total_need = max(60.0, (dur_sec if dur_sec > 1.0 else 600.0) + slide_sec * 2)
                n_steps = max(len(slide_bmps), int(total_need // slide_sec) + 2)
                lines = ["ffconcat version 1.0"]
                for step_i in range(n_steps):
                    bp = slide_bmps[step_i % len(slide_bmps)].replace("\\", "/").replace("'", "'\\''")
                    lines.append(f"file '{bp}'")
                    lines.append(f"duration {slide_sec}")
                bp_last = slide_bmps[n_steps % len(slide_bmps)].replace("\\", "/").replace("'", "'\\''")
                lines.append(f"file '{bp_last}'")
                with open(concat_txt, "w", encoding="utf-8") as cf:
                    cf.write("\n".join(lines) + "\n")
                video_input_args = ["-f", "concat", "-safe", "0", "-i", concat_txt]
            else:
                poster_bmp = os.path.join(cache_dir, f"poster_{key}_{os.getpid()}.bmp")
                cleanup_files.append(poster_bmp)
                _render_airplay_tv_poster(audio_path, poster_bmp, cover_img=(cover_imgs[0] if cover_imgs else None))
                fr_in = "0.5" if is_long_audio else "1"
                video_input_args = ["-loop", "1", "-framerate", fr_in, *dur_args, "-i", poster_bmp]

            ext = os.path.splitext(audio_path)[1].lower()
            audio_args = ["-c:a", "copy"] if ext in {".m4a", ".aac"} else ["-c:a", acodec, "-b:a", "192k"]
            v_fps = "0.5" if is_long_audio else "1"
            v_gop = "1" if is_long_audio else "2"

            if vcodec == "libx264":
                video_args = ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-crf", "17", "-g", v_gop, "-pix_fmt", "yuv420p", "-r", v_fps]
            elif vcodec == "h264_mf":
                video_args = ["-c:v", "h264_mf", "-rate_control", "quality", "-quality", "96", "-scenario", "archive", "-g", v_gop, "-pix_fmt", "yuv420p", "-r", v_fps]
            else:
                video_args = ["-c:v", vcodec, "-b:v", "2500k", "-g", v_gop, "-pix_fmt", "yuv420p", "-r", v_fps]

            cmd = [
                ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                *video_input_args,
                "-i", audio_path,
                "-map", "0:v:0", "-map", "1:a:0",
                *video_args,
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                *audio_args,
                "-shortest",
                "-movflags", "+faststart",
                tmp_mp4,
            ]
            run_timeout = max(45, int(dur_sec / 60) + 60)
            res = subprocess.run(cmd, capture_output=True, timeout=run_timeout, creationflags=flags)
            if res.returncode != 0 or not os.path.isfile(tmp_mp4) or os.path.getsize(tmp_mp4) < 1024:
                return None, 500

            os.replace(tmp_mp4, final_mp4)

            # Cache auf maximal 15 Tracks begrenzen
            try:
                cached_mp4s = [
                    os.path.join(cache_dir, fn)
                    for fn in os.listdir(cache_dir)
                    if fn.startswith("tv_") and fn.endswith(".mp4") and ".tmp." not in fn
                ]
                if len(cached_mp4s) > 15:
                    cached_mp4s.sort(key=lambda p: os.path.getmtime(p))
                    for old_p in cached_mp4s[:-15]:
                        try:
                            os.remove(old_p)
                        except Exception:
                            pass
            except Exception:
                pass

            return final_mp4, 200
        except Exception:
            return None, 500
        finally:
            for cleanup_p in cleanup_files:
                try:
                    if os.path.isfile(cleanup_p):
                        os.remove(cleanup_p)
                except Exception:
                    pass


_DLNA_SEEK_FEATURES = "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000"
_DLNA_SEEK_OFFSET = {}
_DLNA_FULL_DUR = {}
_DLNA_LAST_STREAM = {}


def _build_dlna_didl(title: str, upnp_class: str, mime: str, proto_extra: str, stream_url: str, size_bytes: int = 0, dur_sec: float = 0.0) -> str:
    from xml.sax.saxutils import escape as xml_escape
    attrs = [f'protocolInfo="http-get:*:{mime}:{proto_extra}"']
    if size_bytes and int(size_bytes) > 0:
        attrs.append(f'size="{int(size_bytes)}"')
    if dur_sec and float(dur_sec) > 0.5:
        attrs.append(f'duration="{_dlna_sec_to_hms(float(dur_sec))}.000"')
    return (
        '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" '
        'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
        '<item id="0" parentID="-1" restricted="1">'
        f"<dc:title>{xml_escape(title)}</dc:title>"
        f"<upnp:class>{upnp_class}</upnp:class>"
        f'<res {" ".join(attrs)}>{xml_escape(stream_url)}</res>'
        "</item>"
        "</DIDL-Lite>"
    )


def _build_seek_mp4(src_path: str, ss_sec: float) -> str:
    """Erstellt per Stream-Copy (-c copy +faststart) eine reguläre suchbare MP4-Datei ab ss_sec für Samsung QLED DLNA."""
    import hashlib
    import subprocess
    import tempfile

    ff_exe, _ = _find_ffmpeg_and_encoder()
    if not ff_exe or not os.path.isfile(src_path):
        return ""
    ss_int = max(0, int(round(float(ss_sec))))
    try:
        st = os.stat(src_path)
        sig = f"s1|{os.path.abspath(src_path)}|{st.st_mtime_ns}|{st.st_size}|{ss_int}"
    except Exception:
        sig = f"s1|{os.path.abspath(src_path)}|{ss_int}"
    key = hashlib.sha256(sig.encode("utf-8", "replace")).hexdigest()[:12]
    cache_dir = os.path.join(tempfile.gettempdir(), "dsm_airplay_tv")
    os.makedirs(cache_dir, exist_ok=True)
    out_mp4 = os.path.join(cache_dir, f"seek_{key}_{ss_int}.mp4")
    if os.path.isfile(out_mp4) and os.path.getsize(out_mp4) > 1024:
        return out_mp4
    tmp_mp4 = os.path.join(cache_dir, f"seek_{key}_{ss_int}_{os.getpid()}.tmp.mp4")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    cmd = [
        ff_exe, "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{ss_int:.2f}",
        "-i", src_path,
        "-map", "0", "-c", "copy",
        "-movflags", "+faststart",
        tmp_mp4,
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=20, creationflags=flags)
        if res.returncode != 0 or not os.path.isfile(tmp_mp4) or os.path.getsize(tmp_mp4) < 1024:
            return ""
        os.replace(tmp_mp4, out_mp4)
        # Maximal 4 Seek-Kopien im Temp-Cache behalten
        try:
            seeks = [
                os.path.join(cache_dir, fn)
                for fn in os.listdir(cache_dir)
                if fn.startswith("seek_") and fn.endswith(".mp4") and ".tmp." not in fn
            ]
            if len(seeks) > 4:
                seeks.sort(key=lambda p: os.path.getmtime(p))
                for old_p in seeks[:-4]:
                    try:
                        os.remove(old_p)
                    except Exception:
                        pass
        except Exception:
            pass
        return out_mp4
    except Exception:
        return ""
    finally:
        try:
            if os.path.isfile(tmp_mp4):
                os.remove(tmp_mp4)
        except Exception:
            pass


def _stream_mp4_from_offset(src_path: str, ss_sec: float, mime: str = "video/mp4"):
    """Liefert eine fertige faststart-MP4 ab ss_sec per send_file (mit Content-Length, Accept-Ranges & DLNA-Headern)."""
    seek_mp4 = _build_seek_mp4(src_path, ss_sec)
    target = seek_mp4 if seek_mp4 else src_path
    resp = send_file(target, mimetype=mime, conditional=True, max_age=3600)
    resp.headers["transferMode.dlna.org"] = "Streaming"
    resp.headers["contentFeatures.dlna.org"] = _DLNA_SEEK_FEATURES
    return resp


@app.route("/api/airplay-tv/<path:filename>", methods=["GET", "HEAD"])
def api_airplay_tv(filename=None):
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    rotate = request.args.get("rotate", "1") not in ("0", "false", "no")
    sec_raw = (request.args.get("sec") or "").strip()
    cover_sec = int(sec_raw) if sec_raw.isdigit() else None
    try:
        ss_val = float(request.args.get("ss") or 0)
    except Exception:
        ss_val = 0.0
    mp4_path, status = _build_airplay_tv_mp4(path, allow_cloud=allow_cloud, rotate_covers=rotate, cover_sec=cover_sec)
    if status == 200 and mp4_path:
        if ss_val > 0.5 and request.method != "HEAD":
            return _stream_mp4_from_offset(mp4_path, ss_val, "video/mp4")
        resp = send_file(mp4_path, mimetype="video/mp4", conditional=True, max_age=3600)
        resp.headers["transferMode.dlna.org"] = "Streaming"
        resp.headers["contentFeatures.dlna.org"] = _DLNA_SEEK_FEATURES
        return resp
    if status == 423:
        return ("Cloud-Datei (kein automatischer Download)", 423)
    if status == 404:
        return abort(404, "File not found")
    # Fallback: reine Audiodatei liefern, falls FFmpeg nicht verfügbar ist
    return file_preview(filename=filename)


@app.route("/api/airplay-tv-prepare", methods=["GET"])
def api_airplay_tv_prepare():
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    rotate = request.args.get("rotate", "1") not in ("0", "false", "no")
    sec_raw = (request.args.get("sec") or "").strip()
    cover_sec = int(sec_raw) if sec_raw.isdigit() else None
    if not path or not os.path.isfile(path):
        return jsonify({"ok": False}), 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return jsonify({"ok": False, "cloud": True}), 423
    threading.Thread(
        target=_build_airplay_tv_mp4,
        args=(path, allow_cloud, rotate, cover_sec),
        daemon=True,
    ).start()
    return jsonify({"ok": True})


# ============================================================================
# FOTO TV-CAST (DLNA UHD-JPEG) & AIRPLAY (EINZELBILD-MP4 + ORDNER-DIASHOW-MP4)
# ============================================================================
_PHOTO_TV_LOCK_GUARD = threading.Lock()
_PHOTO_TV_KEY_LOCKS = {}
_PHOTO_TV_EXTS = {
    ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif",
    ".tif", ".tiff", ".jfif", ".heic", ".heif", ".avif",
}


def _ensure_silent_wav(cache_dir: str, duration_sec: int = 2) -> str:
    """Erzeugt eine winzige stumme Stereo-WAV-Datei (44.1 kHz) ohne lavfi-Abhängigkeit für Apple-TV-AirPlay-MP4."""
    import wave
    os.makedirs(cache_dir, exist_ok=True)
    wav_path = os.path.join(cache_dir, f"silent_{duration_sec}s.wav")
    if os.path.isfile(wav_path) and os.path.getsize(wav_path) > 100:
        return wav_path
    sr = 44100
    n_frames = sr * max(1, int(duration_sec))
    tmp_wav = wav_path + f".{os.getpid()}.tmp"
    with wave.open(tmp_wav, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(b"\x00\x00\x00\x00" * n_frames)
    os.replace(tmp_wav, wav_path)
    return wav_path


def _parse_photo_crop(crop_str):
    """Parst optionalen normalisierten Zoom-Ausschnitt 'x0,y0,x1,y1' (0..1) für TV-Zoom-Sync."""
    if not crop_str:
        return None, ""
    try:
        parts = [float(p.strip()) for p in str(crop_str).split(",")]
        if len(parts) != 4:
            return None, ""
        x0, y0, x1, y1 = [max(0.0, min(1.0, v)) for v in parts]
        if x1 - x0 < 0.04 or y1 - y0 < 0.04:
            return None, ""
        if x0 <= 0.005 and y0 <= 0.005 and x1 >= 0.995 and y1 >= 0.995:
            return None, ""
        norm = f"{x0:.3f},{y0:.3f},{x1:.3f},{y1:.3f}"
        return (x0, y0, x1, y1), norm
    except Exception:
        return None, ""


_PHOTO_PIL_CACHE = {}  # (abs_path, mtime_ns, size, rot) -> RGB PIL.Image (max 3 Einträge für Blitz-Zoom!)
_PHOTO_PIL_CACHE_ORDER = []
_PHOTO_PIL_CACHE_LOCK = threading.Lock()


def _get_cached_oriented_pil(img_path: str, rotate_deg: int = 0):
    """Lädt & orientiert ein Foto einmalig im RAM (LRU=3), damit Live-Zoom & Pan ohne erneutes JPEG/HEIC-Decodieren blitzschnell laufen."""
    from PIL import Image, ImageOps
    try:
        import pillow_heif
        pillow_heif.register_heif_opener()
    except Exception:
        pass

    st = os.stat(img_path)
    rot = int(rotate_deg or 0) % 360
    ckey = (os.path.abspath(img_path), st.st_mtime_ns, st.st_size, rot)
    with _PHOTO_PIL_CACHE_LOCK:
        cached = _PHOTO_PIL_CACHE.get(ckey)
        if cached is not None:
            return cached

    with Image.open(img_path) as raw:
        im = ImageOps.exif_transpose(raw)
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            bg = Image.new("RGB", im.size, (0, 0, 0))
            im_rgba = im.convert("RGBA")
            bg.paste(im_rgba, mask=im_rgba.split()[-1])
            im = bg
        elif im.mode != "RGB":
            im = im.convert("RGB")
        else:
            im = im.copy()

    if rot == 90:
        im = im.transpose(Image.Transpose.ROTATE_270)
    elif rot == 180:
        im = im.transpose(Image.Transpose.ROTATE_180)
    elif rot == 270:
        im = im.transpose(Image.Transpose.ROTATE_90)

    # Auf max. 3840px begrenzen, damit RAM klein bleibt & Zoom-Crops trotzdem UHD-scharf sind
    if im.width > 3840 or im.height > 3840:
        im.thumbnail((3840, 3840), Image.Resampling.BICUBIC)

    with _PHOTO_PIL_CACHE_LOCK:
        _PHOTO_PIL_CACHE[ckey] = im
        if ckey in _PHOTO_PIL_CACHE_ORDER:
            _PHOTO_PIL_CACHE_ORDER.remove(ckey)
        _PHOTO_PIL_CACHE_ORDER.append(ckey)
        while len(_PHOTO_PIL_CACHE_ORDER) > 3:
            old_k = _PHOTO_PIL_CACHE_ORDER.pop(0)
            _PHOTO_PIL_CACHE.pop(old_k, None)
    return im


def _render_tv_photo_pil(img_path: str, max_w: int = 3840, max_h: int = 2160, canvas_16x9: bool = False, rotate_deg: int = 0, crop=None):
    """Öffnet ein Foto EXIF-korrekt (RAM-gecacht), dreht optional, wendet optionalen Zoom-Ausschnitt an und passt es für DLNA-TV (4K) oder AirPlay-MP4 (1920x1080) an."""
    from PIL import Image, ImageOps

    im = _get_cached_oriented_pil(img_path, rotate_deg=rotate_deg)
    crop_box, _ = _parse_photo_crop(crop) if isinstance(crop, str) else ((crop if crop else None), "")
    resample = Image.Resampling.BICUBIC if crop_box else Image.Resampling.LANCZOS
    if crop_box:
        x0, y0, x1, y1 = crop_box
        w, h = im.width, im.height
        bx0 = max(0, min(w - 2, int(round(x0 * w))))
        by0 = max(0, min(h - 2, int(round(y0 * h))))
        bx1 = max(bx0 + 2, min(w, int(round(x1 * w))))
        by1 = max(by0 + 2, min(h, int(round(y1 * h))))
        im = im.crop((bx0, by0, bx1, by1))
    else:
        im = im.copy()

    if canvas_16x9:
        tw, th = int(max_w), int(max_h)
        if crop_box:
            im = ImageOps.contain(im, (tw, th), resample)
        else:
            im.thumbnail((tw, th), resample)
        canvas = Image.new("RGB", (tw, th), (0, 0, 0))
        x = (tw - im.width) // 2
        y = (th - im.height) // 2
        canvas.paste(im, (x, y))
        return canvas

    if crop_box and im.width < 1920 and im.height < 1080:
        im = ImageOps.contain(im, (1920, 1080), resample)
    elif im.width > max_w or im.height > max_h:
        im.thumbnail((max_w, max_h), resample)
    return im


def _build_dlna_photo_jpg(img_path: str, allow_cloud: bool = False, rotate_deg: int = 0, crop: str = ""):
    """Erzeugt (oder liefert gecacht) ein EXIF-korrigiertes, TV-kompatibles UHD-JPEG für Samsung QLED & DLNA-TVs (inkl. Live-Zoom-Ausschnitt)."""
    import hashlib
    import tempfile

    if not img_path or not os.path.isfile(img_path):
        return None, 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(img_path):
        return None, 423

    st = os.stat(img_path)
    rot = int(rotate_deg or 0) % 360
    crop_box, crop_norm = _parse_photo_crop(crop)
    key_raw = f"dlna_photo_v2|{os.path.abspath(img_path)}|{st.st_mtime_ns}|{st.st_size}|rot={rot}|crop={crop_norm}"
    key = hashlib.sha256(key_raw.encode("utf-8", "replace")).hexdigest()[:16]
    cache_dir = os.path.join(tempfile.gettempdir(), "dsm_dlna_photo")
    os.makedirs(cache_dir, exist_ok=True)
    out_jpg = os.path.join(cache_dir, f"ph_{key}.jpg")
    if os.path.isfile(out_jpg) and os.path.getsize(out_jpg) > 512:
        return out_jpg, 200

    with _PHOTO_TV_LOCK_GUARD:
        lock = _PHOTO_TV_KEY_LOCKS.get("jpg_" + key)
        if lock is None:
            lock = threading.Lock()
            _PHOTO_TV_KEY_LOCKS["jpg_" + key] = lock

    with lock:
        if os.path.isfile(out_jpg) and os.path.getsize(out_jpg) > 512:
            return out_jpg, 200
        tmp_jpg = os.path.join(cache_dir, f"ph_{key}_{os.getpid()}.tmp.jpg")
        try:
            im = _render_tv_photo_pil(img_path, max_w=3840, max_h=2160, canvas_16x9=False, rotate_deg=rot, crop=crop_box)
            im.save(tmp_jpg, format="JPEG", quality=92, subsampling=0)
            os.replace(tmp_jpg, out_jpg)
            try:
                cached = [
                    os.path.join(cache_dir, fn)
                    for fn in os.listdir(cache_dir)
                    if fn.startswith("ph_") and fn.endswith(".jpg") and ".tmp." not in fn
                ]
                if len(cached) > 30:
                    cached.sort(key=lambda p: os.path.getmtime(p))
                    for old_p in cached[:-30]:
                        try:
                            os.remove(old_p)
                        except Exception:
                            pass
            except Exception:
                pass
            return out_jpg, 200
        except Exception:
            try:
                if os.path.isfile(tmp_jpg):
                    os.remove(tmp_jpg)
            except Exception:
                pass
            return None, 500


def _build_airplay_photo_mp4(img_path: str, allow_cloud: bool = False, rotate_deg: int = 0, duration_sec: int = 15, crop: str = ""):
    """Erzeugt (oder liefert gecacht) ein flüssiges Full-HD H.264+AAC Standbild-MP4 (exakte Dauer 3/5/10/15s, 10fps, Bildname als Titel, optional Live-Zoom-Ausschnitt)."""
    import hashlib
    import subprocess
    import tempfile

    if not img_path or not os.path.isfile(img_path):
        return None, 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(img_path):
        return None, 423

    ff_exe, vcodec = _find_ffmpeg_and_encoder()
    if not ff_exe or not vcodec:
        return None, 501
    acodec = _FFMPEG_CACHE.get("acodec") or "aac"

    st = os.stat(img_path)
    rot = int(rotate_deg or 0) % 360
    dur = max(3, min(600, int(duration_sec or 15)))
    crop_box, crop_norm = _parse_photo_crop(crop)
    photo_title = os.path.splitext(os.path.basename(img_path))[0] or "Foto"
    if crop_box:
        photo_title = f"{photo_title} (Zoom)"
    folder_title = os.path.basename(os.path.dirname(img_path)) or ""
    key_raw = f"ap_photo_v7|{os.path.abspath(img_path)}|{st.st_mtime_ns}|{st.st_size}|rot={rot}|dur={dur}|crop={crop_norm}"
    key = hashlib.sha256(key_raw.encode("utf-8", "replace")).hexdigest()[:16]
    cache_dir = os.path.join(tempfile.gettempdir(), "dsm_airplay_photo")
    os.makedirs(cache_dir, exist_ok=True)
    final_mp4 = os.path.join(cache_dir, f"ap_{key}.mp4")
    if os.path.isfile(final_mp4) and os.path.getsize(final_mp4) > 1024:
        return final_mp4, 200

    with _PHOTO_TV_LOCK_GUARD:
        lock = _PHOTO_TV_KEY_LOCKS.get("mp4_" + key)
        if lock is None:
            lock = threading.Lock()
            _PHOTO_TV_KEY_LOCKS["mp4_" + key] = lock

    with lock:
        if os.path.isfile(final_mp4) and os.path.getsize(final_mp4) > 1024:
            return final_mp4, 200
        poster_bmp = os.path.join(cache_dir, f"ap_{key}_{os.getpid()}.bmp")
        seg_mp4 = os.path.join(cache_dir, f"ap_{key}_{os.getpid()}.seg.mp4")
        tmp_mp4 = os.path.join(cache_dir, f"ap_{key}_{os.getpid()}.tmp.mp4")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            canvas = _render_tv_photo_pil(img_path, max_w=1920, max_h=1080, canvas_16x9=True, rotate_deg=rot, crop=crop_box)
            canvas.save(poster_bmp, format="BMP")
            silent_wav = _ensure_silent_wav(cache_dir, duration_sec=2)

            if crop_box and dur >= 20:
                # BLITZ-ZOOM für Apple TV: 5s @ 5fps (~360ms Encode, 1 Keyframe ~500 KB) x4 = 20s (~2 MB statt 22 MB):
                # startet sofort im PLAYING-Modus (kein 2fps-Zögern!), gestochen scharf in Full HD!
                seg_dur = 5
                loops = max(1, (dur + seg_dur - 1) // seg_dur)
                if vcodec == "libx264":
                    video_args = ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-crf", "19", "-g", "25", "-pix_fmt", "yuv420p", "-r", "5"]
                elif vcodec == "h264_mf":
                    video_args = ["-c:v", "h264_mf", "-rate_control", "quality", "-quality", "78", "-g", "25", "-pix_fmt", "yuv420p", "-r", "5"]
                else:
                    video_args = ["-c:v", vcodec, "-b:v", "1800k", "-g", "25", "-pix_fmt", "yuv420p", "-r", "5"]

                cmd_zoom = [
                    ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                    "-loop", "1", "-framerate", "5", "-t", str(seg_dur), "-i", poster_bmp,
                    "-an",
                    *video_args,
                    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-metadata", f"title={photo_title}",
                    "-metadata", f"artist={folder_title}",
                    "-movflags", "+faststart",
                    seg_mp4 if loops > 1 else tmp_mp4,
                ]
                res = subprocess.run(cmd_zoom, capture_output=True, timeout=30, creationflags=flags)
                if res.returncode != 0:
                    return None, 500
                if loops > 1:
                    cmd_zloop = [
                        ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                        "-stream_loop", str(loops - 1), "-i", seg_mp4,
                        "-c", "copy",
                        "-metadata", f"title={photo_title}",
                        "-metadata", f"artist={folder_title}",
                        "-movflags", "+faststart",
                        tmp_mp4,
                    ]
                    res2 = subprocess.run(cmd_zloop, capture_output=True, timeout=30, creationflags=flags)
                    if res2.returncode != 0:
                        return None, 500
            elif dur >= 60:
                # Kompakter Apple-TV-Standbild-Stream (180s = 3 Min., 15s @ 4fps x12 -> nur ~5-6 MB auch bei Detailfotos
                # statt 22 MB!): startet sofort im PLAYING-Modus (0 Stalls, kein Ladekreis bei RAM-Vorladung!).
                seg_dur = 15
                loops = max(1, (dur + seg_dur - 1) // seg_dur)
                if vcodec == "libx264":
                    video_args = ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-crf", "18", "-g", "60", "-pix_fmt", "yuv420p", "-r", "4"]
                elif vcodec == "h264_mf":
                    video_args = ["-c:v", "h264_mf", "-rate_control", "quality", "-quality", "82", "-g", "60", "-pix_fmt", "yuv420p", "-r", "4"]
                else:
                    video_args = ["-c:v", vcodec, "-b:v", "2000k", "-g", "60", "-pix_fmt", "yuv420p", "-r", "4"]

                cmd_seg = [
                    ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                    "-loop", "1", "-framerate", "4", "-t", str(seg_dur), "-i", poster_bmp,
                    "-an",
                    *video_args,
                    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-metadata", f"title={photo_title}",
                    "-metadata", f"artist={folder_title}",
                    "-movflags", "+faststart",
                    seg_mp4 if loops > 1 else tmp_mp4,
                ]
                res = subprocess.run(cmd_seg, capture_output=True, timeout=30, creationflags=flags)
                if res.returncode != 0:
                    return None, 500
                if loops > 1:
                    cmd_loop = [
                        ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                        "-stream_loop", str(loops - 1), "-i", seg_mp4,
                        "-c", "copy",
                        "-metadata", f"title={photo_title}",
                        "-metadata", f"artist={folder_title}",
                        "-movflags", "+faststart",
                        tmp_mp4,
                    ]
                    res2 = subprocess.run(cmd_loop, capture_output=True, timeout=30, creationflags=flags)
                    if res2.returncode != 0:
                        return None, 500
            else:
                # 10 fps liefert exakte Laufzeit (00:00:03.00 / 05.00 / 10.00 / 15.00) und ruhigen Fortschrittsbalken
                if vcodec == "libx264":
                    video_args = ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-crf", "16", "-g", "10", "-pix_fmt", "yuv420p", "-r", "10"]
                elif vcodec == "h264_mf":
                    video_args = ["-c:v", "h264_mf", "-rate_control", "quality", "-quality", "92", "-g", "10", "-pix_fmt", "yuv420p", "-r", "10"]
                else:
                    video_args = ["-c:v", vcodec, "-b:v", "3000k", "-g", "10", "-pix_fmt", "yuv420p", "-r", "10"]

                cmd = [
                    ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                    "-loop", "1", "-framerate", "10", "-t", str(dur), "-i", poster_bmp,
                    "-stream_loop", "-1", "-t", str(dur), "-i", silent_wav,
                    "-map", "0:v:0", "-map", "1:a:0",
                    *video_args,
                    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                    "-c:a", acodec, "-b:a", "64k",
                    "-metadata", f"title={photo_title}",
                    "-metadata", f"artist={folder_title}",
                    "-shortest",
                    "-movflags", "+faststart",
                    tmp_mp4,
                ]
                res = subprocess.run(cmd, capture_output=True, timeout=30, creationflags=flags)
                if res.returncode != 0:
                    return None, 500
            if not os.path.isfile(tmp_mp4) or os.path.getsize(tmp_mp4) < 1024:
                return None, 500
            os.replace(tmp_mp4, final_mp4)
            try:
                cached = [
                    os.path.join(cache_dir, fn)
                    for fn in os.listdir(cache_dir)
                    if fn.startswith("ap_") and fn.endswith(".mp4") and ".tmp." not in fn and ".seg." not in fn
                ]
                if len(cached) > 25:
                    cached.sort(key=lambda p: os.path.getmtime(p))
                    for old_p in cached[:-25]:
                        try:
                            os.remove(old_p)
                        except Exception:
                            pass
            except Exception:
                pass
            return final_mp4, 200
        except Exception:
            return None, 500
        finally:
            for cp in (poster_bmp, seg_mp4, tmp_mp4):
                try:
                    if os.path.isfile(cp):
                        os.remove(cp)
                except Exception:
                    pass


def _build_airplay_slideshow_mp4(img_paths: list, sec_per_photo: int = 5, allow_cloud: bool = False):
    """Erzeugt eine flüssige Full-HD H.264+AAC Foto-Diashow-MP4 für unterbrechungsfreies AirPlay auf Apple TV & Samsung QLED."""
    import hashlib
    import subprocess
    import tempfile

    ff_exe, vcodec = _find_ffmpeg_and_encoder()
    if not ff_exe or not vcodec:
        return None, None, 0, 501
    acodec = _FFMPEG_CACHE.get("acodec") or "aac"

    sec = max(2, min(30, int(sec_per_photo or 5)))
    valid_paths = []
    skipped_cloud = 0
    for p in (img_paths or [])[:60]:
        if not p or not os.path.isfile(p):
            continue
        ext = os.path.splitext(p)[1].lower()
        if ext not in _PHOTO_TV_EXTS:
            continue
        if not allow_cloud and file_service.is_cloud_placeholder_or_stream(p):
            skipped_cloud += 1
            continue
        valid_paths.append(p)

    if not valid_paths:
        return None, None, skipped_cloud, (423 if skipped_cloud > 0 else 404)

    sig_parts = [f"ss_v2|sec={sec}"]
    for p in valid_paths:
        st = os.stat(p)
        sig_parts.append(f"{os.path.abspath(p)}|{st.st_mtime_ns}|{st.st_size}")
    key = hashlib.sha256("\n".join(sig_parts).encode("utf-8", "replace")).hexdigest()[:16]

    cache_dir = os.path.join(tempfile.gettempdir(), "dsm_airplay_slideshow")
    os.makedirs(cache_dir, exist_ok=True)
    final_mp4 = os.path.join(cache_dir, f"ss_{key}.mp4")
    if os.path.isfile(final_mp4) and os.path.getsize(final_mp4) > 1024:
        return final_mp4, key, len(valid_paths), 200

    with _PHOTO_TV_LOCK_GUARD:
        lock = _PHOTO_TV_KEY_LOCKS.get("ss_" + key)
        if lock is None:
            lock = threading.Lock()
            _PHOTO_TV_KEY_LOCKS["ss_" + key] = lock

    with lock:
        if os.path.isfile(final_mp4) and os.path.getsize(final_mp4) > 1024:
            return final_mp4, key, len(valid_paths), 200

        cleanup_files = []
        tmp_mp4 = os.path.join(cache_dir, f"ss_{key}_{os.getpid()}.tmp.mp4")
        concat_txt = os.path.join(cache_dir, f"ss_{key}_{os.getpid()}.txt")
        cleanup_files.extend([tmp_mp4, concat_txt])
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            slide_bmps = []
            for idx_i, p in enumerate(valid_paths):
                try:
                    canvas = _render_tv_photo_pil(p, max_w=1920, max_h=1080, canvas_16x9=True, rotate_deg=0)
                    sbmp = os.path.join(cache_dir, f"slide_{key}_{os.getpid()}_{idx_i:03d}.bmp")
                    canvas.save(sbmp, format="BMP")
                    slide_bmps.append(sbmp)
                    cleanup_files.append(sbmp)
                except Exception:
                    continue
            if not slide_bmps:
                return None, None, 0, 500

            lines = ["ffconcat version 1.0"]
            for bp in slide_bmps:
                esc_bp = bp.replace("\\", "/").replace("'", "'\\''")
                lines.append(f"file '{esc_bp}'")
                lines.append(f"duration {sec}")
            # FFmpeg concat demuxer benötigt das letzte Bild nochmals am Ende, damit dessen Dauer greift
            last_bp = slide_bmps[-1].replace("\\", "/").replace("'", "'\\''")
            lines.append(f"file '{last_bp}'")
            with open(concat_txt, "w", encoding="utf-8") as cf:
                cf.write("\n".join(lines) + "\n")

            total_sec = len(slide_bmps) * sec
            silent_wav = _ensure_silent_wav(cache_dir, duration_sec=2)
            slide_title = os.path.basename(os.path.dirname(valid_paths[0])) or "Diashow"

            if vcodec == "libx264":
                video_args = ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-crf", "17", "-g", "10", "-pix_fmt", "yuv420p", "-r", "10"]
            elif vcodec == "h264_mf":
                video_args = ["-c:v", "h264_mf", "-rate_control", "quality", "-quality", "92", "-g", "10", "-pix_fmt", "yuv420p", "-r", "10"]
            else:
                video_args = ["-c:v", vcodec, "-b:v", "3000k", "-g", "10", "-pix_fmt", "yuv420p", "-r", "10"]

            cmd = [
                ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                "-f", "concat", "-safe", "0", "-i", concat_txt,
                "-stream_loop", "-1", "-t", str(total_sec), "-i", silent_wav,
                "-map", "0:v:0", "-map", "1:a:0",
                *video_args,
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                "-c:a", acodec, "-b:a", "64k",
                "-metadata", f"title={slide_title}",
                "-t", str(total_sec),
                "-movflags", "+faststart",
                tmp_mp4,
            ]
            res = subprocess.run(cmd, capture_output=True, timeout=120, creationflags=flags)
            if res.returncode != 0 or not os.path.isfile(tmp_mp4) or os.path.getsize(tmp_mp4) < 1024:
                return None, None, 0, 500
            os.replace(tmp_mp4, final_mp4)

            try:
                cached = [
                    os.path.join(cache_dir, fn)
                    for fn in os.listdir(cache_dir)
                    if fn.startswith("ss_") and fn.endswith(".mp4") and ".tmp." not in fn
                ]
                if len(cached) > 5:
                    cached.sort(key=lambda p: os.path.getmtime(p))
                    for old_p in cached[:-5]:
                        try:
                            os.remove(old_p)
                        except Exception:
                            pass
            except Exception:
                pass
            return final_mp4, key, len(slide_bmps), 200
        except Exception:
            return None, None, 0, 500
        finally:
            for cp in cleanup_files:
                try:
                    if os.path.isfile(cp):
                        os.remove(cp)
                except Exception:
                    pass


_PHOTO_LIVE_LOCK = threading.Lock()
_PHOTO_LIVE_BY_DEV = {}  # device_id -> _PhotoLiveStream
_PHOTO_LIVE_BY_SID = {}  # sid -> _PhotoLiveStream
_PHOTO_LIVE_WATCHER_STARTED = False


class _PhotoLiveStream:
    """Kontinuierlicher Full-HD Live-HLS-Fotokanal (0,3s-Segmente) für Apple TV & Samsung QLED:
    Bildwechsel, Zoom, Drehen & Ordnerwechsel tauschen nur das RAM-Frame -> NULL Ladekreis, NULL Schwarzbild!"""

    def __init__(self, device_id: str, protocol: str):
        from uuid import uuid4
        self.sid = uuid4().hex[:10]
        self.device_id = str(device_id)
        self.protocol = str(protocol)
        self.dir_path = ""
        self.m3u8_path = ""
        self.proc = None
        self._frame_bytes = b""
        self._frame_lock = threading.Lock()
        self._wake_ev = threading.Event()
        self._stop_ev = threading.Event()
        self._feeder_thread = None
        self.started_at = time.time()
        self.last_fetch_ts = 0.0
        self.last_update_ts = self.started_at
        self.fetch_count = 0

    def is_alive(self) -> bool:
        return (
            not self._stop_ev.is_set()
            and self.proc is not None
            and self.proc.poll() is None
        )

    def is_actively_consumed(self, max_idle: float = 12.0) -> bool:
        if not self.is_alive():
            return False
        now = time.time()
        if self.last_fetch_ts > 0.0:
            return (now - self.last_fetch_ts) <= max_idle
        return (now - self.started_at) <= 8.0

    def set_frame(self, rgb_bytes: bytes) -> bool:
        if not self.is_alive() or not rgb_bytes:
            return False
        with self._frame_lock:
            self._frame_bytes = rgb_bytes
            self.last_update_ts = time.time()
        self._wake_ev.set()
        return True

    def _feed_loop(self):
        proc = self.proc
        if proc is None or proc.stdin is None:
            return
        try:
            # 12 Startframes (= 4x 0,3s Segmente) sofort vorfüllen -> blitzschneller TV-Start!
            with self._frame_lock:
                frame = self._frame_bytes
            for _ in range(12):
                if self._stop_ev.is_set():
                    return
                proc.stdin.write(frame)
            proc.stdin.flush()

            next_t = time.monotonic()
            while not self._stop_ev.is_set():
                next_t += 0.1
                with self._frame_lock:
                    frame = self._frame_bytes
                proc.stdin.write(frame)
                proc.stdin.flush()
                dt = next_t - time.monotonic()
                if dt > 0:
                    if self._wake_ev.wait(dt):
                        self._wake_ev.clear()
                        # Bei Bildwechsel/Zoom sofort nächstes Frame einleiten, ohne schneller als Echtzeit wegzulaufen
                        now_m = time.monotonic()
                        if next_t > now_m:
                            next_t = max(now_m, next_t - 0.08)
        except Exception:
            pass
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass

    def start(self, initial_rgb_bytes: bytes) -> bool:
        import shutil
        import subprocess
        import tempfile

        ff_exe, vcodec = _find_ffmpeg_and_encoder()
        if not ff_exe or not vcodec or not initial_rgb_bytes:
            return False

        root_dir = os.path.join(tempfile.gettempdir(), "dsm_photo_live")
        os.makedirs(root_dir, exist_ok=True)
        # Verwaiste Alt-Ordner (> 30 Min.) aufräumen
        try:
            now = time.time()
            active_dirs = set()
            with _PHOTO_LIVE_LOCK:
                for ch in _PHOTO_LIVE_BY_SID.values():
                    if ch.dir_path:
                        active_dirs.add(os.path.abspath(ch.dir_path))
            for fn in os.listdir(root_dir):
                fp = os.path.join(root_dir, fn)
                if os.path.isdir(fp) and os.path.abspath(fp) not in active_dirs:
                    if (now - os.path.getmtime(fp)) > 1800:
                        shutil.rmtree(fp, ignore_errors=True)
        except Exception:
            pass

        self.dir_path = os.path.join(root_dir, f"ch_{self.sid}")
        os.makedirs(self.dir_path, exist_ok=True)
        self.m3u8_path = os.path.join(self.dir_path, "index.m3u8")
        seg_pat = os.path.join(self.dir_path, "seg_%05d.ts")

        with self._frame_lock:
            self._frame_bytes = initial_rgb_bytes

        if vcodec == "h264_mf":
            enc_args = ["-c:v", "h264_mf", "-scenario", "live_streaming", "-rate_control", "quality", "-quality", "84", "-bf", "0"]
        elif vcodec == "libx264":
            enc_args = ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-crf", "18", "-bf", "0"]
        elif vcodec == "h264_nvenc":
            enc_args = ["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ull", "-cq", "20", "-bf", "0"]
        else:
            enc_args = ["-c:v", vcodec, "-bf", "0", "-b:v", "6M"]

        cmd = [
            ff_exe, "-y", "-hide_banner", "-loglevel", "error",
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x1080", "-r", "10", "-i", "pipe:0",
            "-an", *enc_args,
            "-g", "3", "-pix_fmt", "yuv420p",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-f", "hls", "-hls_time", "0.3", "-hls_list_size", "4", "-hls_delete_threshold", "20",
            "-hls_flags", "delete_segments+append_list+omit_endlist+independent_segments+temp_file",
            "-hls_segment_filename", seg_pat, self.m3u8_path,
        ]
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            self.proc = subprocess.Popen(
                cmd,
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=flags,
            )
        except Exception:
            self.stop()
            return False

        self.started_at = time.time()
        self.last_update_ts = self.started_at
        self._feeder_thread = threading.Thread(target=self._feed_loop, daemon=True)
        self._feeder_thread.start()

        deadline = time.time() + 5.0
        while time.time() < deadline:
            if not self.is_alive():
                self.stop()
                return False
            if os.path.isfile(self.m3u8_path):
                try:
                    with open(self.m3u8_path, "r", encoding="utf-8", errors="ignore") as mf:
                        if mf.read().count(".ts") >= 3:
                            return True
                except Exception:
                    pass
            time.sleep(0.04)

        self.stop()
        return False

    def stop(self):
        import shutil
        self._stop_ev.set()
        self._wake_ev.set()
        proc = self.proc
        self.proc = None
        if proc is not None:
            try:
                if proc.stdin:
                    proc.stdin.close()
            except Exception:
                pass
            try:
                proc.terminate()
                proc.wait(timeout=1.5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if self.dir_path and os.path.isdir(self.dir_path):
            shutil.rmtree(self.dir_path, ignore_errors=True)


def _ensure_photo_live_watcher():
    global _PHOTO_LIVE_WATCHER_STARTED
    with _PHOTO_LIVE_LOCK:
        if _PHOTO_LIVE_WATCHER_STARTED:
            return
        _PHOTO_LIVE_WATCHER_STARTED = True

    def _watch():
        while True:
            time.sleep(5.0)
            to_stop = []
            now = time.time()
            with _PHOTO_LIVE_LOCK:
                items = list(_PHOTO_LIVE_BY_DEV.items())
            for dev_id, ch in items:
                if not ch.is_alive():
                    to_stop.append(dev_id)
                    continue
                idle = now - (ch.last_fetch_ts or ch.started_at)
                if ch.protocol == "airplay":
                    with _ATV_LOCK:
                        sess = _ATV_SESSIONS.get(dev_id)
                    if sess is None or not sess._is_alive() or not sess.is_photo or not getattr(sess, "is_live_photo", False):
                        if (now - ch.started_at) > 6.0:
                            to_stop.append(dev_id)
                            continue
                    else:
                        is_paused = bool(
                            sess.state == "PAUSED_PLAYBACK"
                            or (sess.ev_channel and str(getattr(sess.ev_channel, "last_state", "") or "").lower() == "paused")
                        )
                        if idle > (600.0 if is_paused else 45.0):
                            to_stop.append(dev_id)
                else:
                    if idle > 45.0:
                        to_stop.append(dev_id)
            for dev_id in to_stop:
                _stop_photo_live_channel(dev_id)

    threading.Thread(target=_watch, daemon=True).start()


def _get_photo_live_channel(device_id: str):
    with _PHOTO_LIVE_LOCK:
        return _PHOTO_LIVE_BY_DEV.get(str(device_id or ""))


def _stop_photo_live_channel(device_id: str):
    ch = None
    with _PHOTO_LIVE_LOCK:
        ch = _PHOTO_LIVE_BY_DEV.pop(str(device_id or ""), None)
        if ch is not None:
            _PHOTO_LIVE_BY_SID.pop(ch.sid, None)
    if ch is not None:
        ch.stop()


def _stop_all_photo_live_channels():
    with _PHOTO_LIVE_LOCK:
        chs = list(_PHOTO_LIVE_BY_DEV.values())
        _PHOTO_LIVE_BY_DEV.clear()
        _PHOTO_LIVE_BY_SID.clear()
    for ch in chs:
        try:
            ch.stop()
        except Exception:
            pass


def _start_photo_live_channel(device_id: str, protocol: str, initial_rgb: bytes):
    _ensure_photo_live_watcher()
    _stop_photo_live_channel(device_id)
    ch = _PhotoLiveStream(device_id, protocol)
    if not ch.start(initial_rgb):
        return None
    with _PHOTO_LIVE_LOCK:
        _PHOTO_LIVE_BY_DEV[str(device_id)] = ch
        _PHOTO_LIVE_BY_SID[ch.sid] = ch
    return ch


def _render_tv_photo_rgb_bytes(img_path: str, allow_cloud: bool = False, rotate_deg: int = 0, crop: str = ""):
    if not img_path or not os.path.isfile(img_path):
        return None, 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(img_path):
        return None, 423
    try:
        canvas = _render_tv_photo_pil(img_path, max_w=1920, max_h=1080, canvas_16x9=True, rotate_deg=rotate_deg, crop=crop)
        return canvas.tobytes(), 200
    except Exception:
        return None, 500


def _prewarm_next_photo_pil(data: dict, cur_path: str, allow_cloud: bool, crop_param: str):
    """Lädt das nächste Foto geräuschlos in den RAM-PIL-Cache (OneDrive & Laufwerk D: -> sofortiger 25ms-Wechsel)."""
    _, cn_active = _parse_photo_crop(crop_param)
    next_path = (data.get("next_path") or "").strip()
    next_allow_cloud = bool(data.get("next_allow_cloud", allow_cloud))
    if cn_active or not next_path or next_path == cur_path or not os.path.isfile(next_path):
        return

    def _bg():
        try:
            if not next_allow_cloud and file_service.is_cloud_placeholder_or_stream(next_path):
                return
            _get_cached_oriented_pil(next_path, rotate_deg=0)
        except Exception:
            pass

    threading.Thread(target=_bg, daemon=True).start()


@app.route("/api/photo-live/<sid>/<path:filename>", methods=["GET", "HEAD"])
def api_photo_live_file(sid: str, filename: str):
    from flask import Response
    with _PHOTO_LIVE_LOCK:
        ch = _PHOTO_LIVE_BY_SID.get(str(sid or ""))
    if ch is None or not ch.dir_path:
        return abort(404)
    fn = os.path.basename(filename or "")
    if fn != filename or not (fn.endswith(".m3u8") or fn.endswith(".ts")):
        return abort(404)
    ch.last_fetch_ts = time.time()
    ch.fetch_count += 1
    fp = os.path.join(ch.dir_path, fn)
    raw = None
    for _ in range(3):
        if os.path.isfile(fp):
            try:
                with open(fp, "rb") as f:
                    raw = f.read()
                if raw:
                    break
            except Exception:
                pass
        time.sleep(0.015)
    if not raw:
        return abort(404)
    if fn.endswith(".m3u8"):
        raw = raw.replace(b"#EXT-X-TARGETDURATION:0", b"#EXT-X-TARGETDURATION:1")
        mime = "application/vnd.apple.mpegurl"
    else:
        mime = "video/mp2t"
    return Response(
        raw,
        status=200,
        mimetype=mime,
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "transferMode.dlna.org": "Streaming",
            "contentFeatures.dlna.org": "DLNA.ORG_OP=00;DLNA.ORG_CI=1",
        },
    )


@app.route("/api/dlna-photo/<path:filename>", methods=["GET"])
def api_dlna_photo(filename=None):
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    rot = int(request.args.get("rot") or 0)
    crop = request.args.get("crop") or ""
    jpg_path, status = _build_dlna_photo_jpg(path, allow_cloud=allow_cloud, rotate_deg=rot, crop=crop)
    if status == 200 and jpg_path:
        return send_file(jpg_path, mimetype="image/jpeg", conditional=True, max_age=3600)
    if status == 423:
        return ("Cloud-Datei (kein automatischer Download)", 423)
    if status == 404:
        return abort(404, "File not found")
    return file_preview(filename=filename)


@app.route("/api/airplay-photo/<path:filename>", methods=["GET"])
def api_airplay_photo(filename=None):
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    rot = int(request.args.get("rot") or 0)
    dur = max(3, min(600, int(request.args.get("dur") or 15)))
    crop = request.args.get("crop") or ""
    mp4_path, status = _build_airplay_photo_mp4(path, allow_cloud=allow_cloud, rotate_deg=rot, duration_sec=dur, crop=crop)
    if status == 200 and mp4_path:
        return send_file(mp4_path, mimetype="video/mp4", conditional=True, max_age=3600)
    if status == 423:
        return ("Cloud-Datei (kein automatischer Download)", 423)
    if status == 404:
        return abort(404, "File not found")
    return abort(status, "AirPlay photo stream unavailable")


@app.route("/api/airplay-photo-prepare", methods=["GET"])
def api_airplay_photo_prepare():
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    rot = int(request.args.get("rot") or 0)
    dur = max(3, min(600, int(request.args.get("dur") or 15)))
    if not path or not os.path.isfile(path):
        return jsonify({"ok": False}), 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return jsonify({"ok": False, "cloud": True}), 423
    threading.Thread(
        target=_build_airplay_photo_mp4,
        args=(path, allow_cloud, rot, dur),
        daemon=True,
    ).start()
    return jsonify({"ok": True})


@app.route("/api/airplay-slideshow-build", methods=["POST"])
def api_airplay_slideshow_build():
    data = request.get_json(silent=True) or {}
    paths = data.get("paths") or []
    sec = max(2, min(30, int(data.get("sec_per_photo") or 5)))
    allow_cloud = bool(data.get("allow_cloud"))
    mp4_path, key, count, status = _build_airplay_slideshow_mp4(paths, sec_per_photo=sec, allow_cloud=allow_cloud)
    if status == 423:
        return jsonify({"ok": False, "error": "Nur Cloud-Platzhalter im Ordner (bitte zuerst Bilder lokal laden)."}), 423
    if status != 200 or not mp4_path or not key:
        return jsonify({"ok": False, "error": "AirPlay-Diashow konnte nicht erzeugt werden."}), status
    return jsonify({
        "ok": True,
        "id": key,
        "count": count,
        "sec_per_photo": sec,
        "duration_sec": count * sec,
        "stream_url": f"/api/airplay-slideshow/{key}.mp4",
    })


@app.route("/api/airplay-slideshow/<slide_id>.mp4", methods=["GET"])
def api_airplay_slideshow(slide_id):
    import re
    import tempfile
    if not re.fullmatch(r"[0-9a-fA-F]{8,32}", slide_id or ""):
        return abort(404)
    cache_dir = os.path.join(tempfile.gettempdir(), "dsm_airplay_slideshow")
    mp4_path = os.path.join(cache_dir, f"ss_{slide_id}.mp4")
    if not os.path.isfile(mp4_path):
        return abort(404)
    return send_file(mp4_path, mimetype="video/mp4", conditional=True, max_age=3600)


# ============================================================================
# DLNA / UPnP TV-CAST (PC -> Samsung Neo QLED & DLNA MediaRenderer im LAN)
# ============================================================================
_DLNA_CACHE = {"ts": 0.0, "devices": {}}
_DLNA_LOCK = threading.Lock()


def _dlna_hms_to_sec(hms: str) -> int:
    try:
        parts = (hms or "").strip().split(":")
        if len(parts) == 3:
            return int(float(parts[0])) * 3600 + int(float(parts[1])) * 60 + int(float(parts[2]))
    except Exception:
        pass
    return 0


def _dlna_sec_to_hms(sec: float) -> str:
    s = max(0, int(sec or 0))
    h = s // 3600
    m = (s % 3600) // 60
    r = s % 60
    return f"{h:02d}:{m:02d}:{r:02d}"


def _dlna_discover_devices(force_refresh: bool = False):
    """Findet DLNA/UPnP MediaRenderer (z. B. Samsung QLED) über SSDP auf der LAN-Schnittstelle."""
    import hashlib
    import re
    import socket
    import time
    import urllib.parse
    import urllib.request
    import xml.etree.ElementTree as ET

    now = time.time()
    with _DLNA_LOCK:
        if not force_refresh and _DLNA_CACHE["devices"] and (now - _DLNA_CACHE["ts"]) < 25.0:
            return list(_DLNA_CACHE["devices"].values())

    local_ip = file_service.get_local_ip() if hasattr(file_service, "get_local_ip") else ""
    if not local_ip:
        try:
            s0 = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s0.connect(("8.8.8.8", 80))
            local_ip = s0.getsockname()[0]
            s0.close()
        except Exception:
            local_ip = ""

    locs = {}
    for st in ("urn:schemas-upnp-org:device:MediaRenderer:1", "urn:schemas-upnp-org:service:AVTransport:1"):
        msg = (
            "M-SEARCH * HTTP/1.1\r\n"
            "HOST: 239.255.255.250:1900\r\n"
            'MAN: "ssdp:discover"\r\n'
            "MX: 2\r\n"
            f"ST: {st}\r\n"
            "\r\n"
        ).encode("utf-8")
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        sock.settimeout(2.2)
        try:
            if local_ip and local_ip != "127.0.0.1":
                sock.bind((local_ip, 0))
                sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local_ip))
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
            sock.sendto(msg, ("239.255.255.250", 1900))
            time.sleep(0.18)
            sock.sendto(msg, ("239.255.255.250", 1900))
            while True:
                data, addr = sock.recvfrom(65535)
                txt = data.decode("utf-8", "replace")
                m = re.search(r"(?i)^LOCATION:\s*(\S+)", txt, re.M)
                if m:
                    locs.setdefault(m.group(1).strip(), addr[0])
        except socket.timeout:
            pass
        except Exception:
            pass
        finally:
            try:
                sock.close()
            except Exception:
                pass

    # Bekannte DLNA-Geräte aus Cache & config.json mitprüfen (schützt gegen verlorene SSDP-Multicast-Pakete!)
    with _DLNA_LOCK:
        for cached_d in _DLNA_CACHE["devices"].values():
            c_loc = str(cached_d.get("location") or "").strip()
            c_ip = str(cached_d.get("ip") or "").strip()
            if c_loc:
                locs.setdefault(c_loc, c_ip)
    try:
        cfg_dlna = file_service.load_config() or {}
        for item in (cfg_dlna.get("known_dlna_locations") or []):
            if isinstance(item, dict) and item.get("location"):
                locs.setdefault(str(item["location"]).strip(), str(item.get("ip") or "").strip())
            elif isinstance(item, str) and item.startswith("http"):
                locs.setdefault(item.strip(), urllib.parse.urlparse(item).hostname or "")
    except Exception:
        pass

    devices = {}
    ns = {"u": "urn:schemas-upnp-org:device-1-0"}
    for loc, ip in sorted(locs.items()):
        try:
            req = urllib.request.Request(loc, headers={"User-Agent": "Datei-Suchmaschine-Pro/1.9"})
            xml_raw = urllib.request.urlopen(req, timeout=2.0).read()
            root = ET.fromstring(xml_raw)
            parsed = urllib.parse.urlparse(loc)
            base_url = f"{parsed.scheme}://{parsed.netloc}"
            av_ctrl = ""
            av_type = ""
            rc_ctrl = ""
            rc_type = ""
            for sv in root.findall(".//u:service", namespaces=ns):
                st_val = (sv.findtext("u:serviceType", default="", namespaces=ns) or "").strip()
                cu_val = (sv.findtext("u:controlURL", default="", namespaces=ns) or "").strip()
                if not cu_val:
                    continue
                full_cu = urllib.parse.urljoin(base_url + "/", cu_val)
                if "AVTransport" in st_val and not av_ctrl:
                    av_ctrl = full_cu
                    av_type = st_val
                elif "RenderingControl" in st_val and not rc_ctrl:
                    rc_ctrl = full_cu
                    rc_type = st_val
            if not av_ctrl:
                continue
            name = (root.findtext(".//u:friendlyName", default="", namespaces=ns) or ip).strip()
            model = (root.findtext(".//u:modelName", default="", namespaces=ns) or "").strip()
            mfr = (root.findtext(".//u:manufacturer", default="", namespaces=ns) or "").strip()
            dev_id = hashlib.md5(loc.encode("utf-8")).hexdigest()[:10]
            devices[dev_id] = {
                "id": dev_id,
                "name": name,
                "model": model,
                "manufacturer": mfr,
                "ip": ip,
                "location": loc,
                "av_control": av_ctrl,
                "av_type": av_type,
                "rc_control": rc_ctrl,
                "rc_type": rc_type,
            }
        except Exception:
            continue

    if devices:
        try:
            cfg_save = file_service.load_config() or {}
            known = []
            seen_locs = set()
            for dv in devices.values():
                lc = str(dv.get("location") or "").strip()
                if lc and lc not in seen_locs:
                    seen_locs.add(lc)
                    known.append({"location": lc, "ip": str(dv.get("ip") or "")})
            for prev in (cfg_save.get("known_dlna_locations") or []):
                lc = str(prev.get("location") if isinstance(prev, dict) else prev).strip()
                if lc and lc not in seen_locs and len(known) < 8:
                    seen_locs.add(lc)
                    known.append(prev if isinstance(prev, dict) else {"location": lc, "ip": ""})
            if known != (cfg_save.get("known_dlna_locations") or []):
                cfg_save["known_dlna_locations"] = known[:8]
                file_service.save_config(cfg_save)
        except Exception:
            pass

    with _DLNA_LOCK:
        _DLNA_CACHE["ts"] = time.time()
        _DLNA_CACHE["devices"] = devices
        return list(devices.values())


# ============================================================================
# GOOGLE CAST V2 (PC -> Samsung Q-Series Soundbar / Chromecast Audio im LAN)
# ============================================================================
_CAST_CACHE = {"ts": 0.0, "devices": {}}
_CAST_SESSIONS = {}
_CAST_LOCK = threading.Lock()


def _cast_encode_varint(val: int) -> bytes:
    out = bytearray()
    while True:
        b = val & 0x7F
        val >>= 7
        if val:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _cast_encode_msg(source_id: str, dest_id: str, namespace: str, payload_obj: dict) -> bytes:
    import json
    import struct

    def _sfield(fno: int, txt: str) -> bytes:
        raw = txt.encode("utf-8")
        return _cast_encode_varint((fno << 3) | 2) + _cast_encode_varint(len(raw)) + raw

    def _ifield(fno: int, val: int) -> bytes:
        return _cast_encode_varint((fno << 3) | 0) + _cast_encode_varint(val)

    payload_str = json.dumps(payload_obj, separators=(",", ":"))
    msg = (
        _ifield(1, 0)
        + _sfield(2, source_id)
        + _sfield(3, dest_id)
        + _sfield(4, namespace)
        + _ifield(5, 0)
        + _sfield(6, payload_str)
    )
    return struct.pack(">I", len(msg)) + msg


def _cast_decode_msg(buf: bytes) -> dict:
    pos = 0
    n = len(buf)
    res = {}
    while pos < n:
        tag = 0
        shift = 0
        while pos < n:
            b = buf[pos]
            pos += 1
            tag |= (b & 0x7F) << shift
            if not (b & 0x80):
                break
            shift += 7
        fno = tag >> 3
        wire = tag & 7
        if wire == 0:
            val = 0
            shift = 0
            while pos < n:
                b = buf[pos]
                pos += 1
                val |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
            res[fno] = val
        elif wire == 2:
            ln = 0
            shift = 0
            while pos < n:
                b = buf[pos]
                pos += 1
                ln |= (b & 0x7F) << shift
                if not (b & 0x80):
                    break
                shift += 7
            res[fno] = buf[pos:pos + ln]
            pos += ln
        else:
            break
    return {
        "source_id": res.get(2, b"").decode("utf-8", "replace") if isinstance(res.get(2), bytes) else "",
        "dest_id": res.get(3, b"").decode("utf-8", "replace") if isinstance(res.get(3), bytes) else "",
        "namespace": res.get(4, b"").decode("utf-8", "replace") if isinstance(res.get(4), bytes) else "",
        "payload": res.get(6, b"").decode("utf-8", "replace") if isinstance(res.get(6), bytes) else "",
    }


def _cast_discover_devices(force_refresh: bool = False):
    """Findet Google Cast / Chromecast-Geräte (z. B. Samsung Q-Series Soundbar) per mDNS (_googlecast._tcp.local)."""
    import hashlib
    import socket
    import struct
    import time

    now = time.time()
    with _CAST_LOCK:
        if not force_refresh and _CAST_CACHE["devices"] and (now - _CAST_CACHE["ts"]) < 25.0:
            return list(_CAST_CACHE["devices"].values())

    local_ip = file_service.get_local_ip() if hasattr(file_service, "get_local_ip") else ""

    def _read_dns_name(pkt: bytes, off: int):
        labels = []
        jumped = False
        orig_next = off
        seen_offs = set()
        while off < len(pkt):
            if off in seen_offs:
                break
            seen_offs.add(off)
            ln = pkt[off]
            if ln == 0:
                off += 1
                if not jumped:
                    orig_next = off
                break
            if (ln & 0xC0) == 0xC0:
                if off + 1 >= len(pkt):
                    break
                ptr = ((ln & 0x3F) << 8) | pkt[off + 1]
                if not jumped:
                    orig_next = off + 2
                jumped = True
                off = ptr
            else:
                off += 1
                labels.append(pkt[off:off + ln].decode("utf-8", "replace"))
                off += ln
        return ".".join(labels), orig_next

    qname = b"".join(bytes([len(p)]) + p.encode("utf-8") for p in "_googlecast._tcp.local".split(".")) + b"\x00"
    query = struct.pack(">HHHHHH", 0, 0, 1, 0, 0, 0) + qname + struct.pack(">HH", 12, 1)

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.settimeout(1.8)
    found_by_ip = {}
    try:
        if local_ip and local_ip != "127.0.0.1":
            sock.bind((local_ip, 0))
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(local_ip))
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.sendto(query, ("224.0.0.251", 5353))
        t_end = time.time() + 1.8
        while time.time() < t_end:
            try:
                pkt, addr = sock.recvfrom(65535)
            except socket.timeout:
                break
            if len(pkt) < 12:
                continue
            qdcount, ancount, nscount, arcount = struct.unpack(">HHHH", pkt[4:12])
            off = 12
            for _ in range(qdcount):
                _, off = _read_dns_name(pkt, off)
                off += 4
            txt_map = {}
            srv_port = 8009
            is_gcast = False
            ip_val = addr[0]
            for _ in range(ancount + nscount + arcount):
                if off >= len(pkt):
                    break
                rname, off = _read_dns_name(pkt, off)
                if off + 10 > len(pkt):
                    break
                rtype, _rclass, _ttl, rdlen = struct.unpack(">HHIH", pkt[off:off + 10])
                off += 10
                rdata = pkt[off:off + rdlen]
                off += rdlen
                if "_googlecast._tcp" in rname.lower():
                    is_gcast = True
                if rtype == 16 and rdlen > 0:  # TXT
                    p = 0
                    while p < len(rdata):
                        tlen = rdata[p]
                        p += 1
                        entry = rdata[p:p + tlen].decode("utf-8", "replace")
                        p += tlen
                        if "=" in entry:
                            k, v = entry.split("=", 1)
                            txt_map[k] = v
                elif rtype == 33 and rdlen >= 6:  # SRV
                    _prio, _wt, port = struct.unpack(">HHH", rdata[:6])
                    if port:
                        srv_port = port
                elif rtype == 1 and rdlen == 4:  # A
                    ip_val = socket.inet_ntoa(rdata)
            if is_gcast and (txt_map.get("fn") or txt_map.get("md")):
                rec = found_by_ip.setdefault(ip_val, {"ip": ip_val, "port": srv_port, "txt": {}})
                rec["port"] = srv_port or rec["port"]
                rec["txt"].update(txt_map)
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except Exception:
            pass

    devices = {}
    for ip_val, rec in sorted(found_by_ip.items()):
        txt = rec["txt"]
        port = rec["port"] or 8009
        name = (txt.get("fn") or txt.get("md") or ip_val).strip()
        model = (txt.get("md") or "").strip()
        ca = int(txt.get("ca") or 0) if str(txt.get("ca") or "").isdigit() else 0
        is_speaker = (ca & 1) == 0 or ("soundbar" in name.lower())
        dev_id = "cast_" + hashlib.md5(f"{ip_val}:{port}".encode("utf-8")).hexdigest()[:10]
        devices[dev_id] = {
            "id": dev_id,
            "protocol": "cast",
            "kind": "speaker" if is_speaker else "tv",
            "name": name,
            "model": model,
            "ip": ip_val,
            "port": port,
            "has_volume": True,
        }

    with _CAST_LOCK:
        _CAST_CACHE["ts"] = time.time()
        _CAST_CACHE["devices"] = devices
        return list(devices.values())


class _CastSession:
    """Persistente CastV2 TLS-Sitzung (inkl. Heartbeat-PONG) für direkte Soundbar-/Chromecast-Wiedergabe."""

    def __init__(self, ip: str, port: int = 8009):
        self.ip = ip
        self.port = port
        self.sock = None
        self.lock = threading.Lock()
        self.req_id = 1
        self.running = False
        self.transport_id = ""
        self.session_id = ""
        self.media_session_id = None
        self.player_state = "IDLE"
        self.idle_reason = ""
        self.current_time = 0.0
        self.duration = 0.0
        self.volume = None
        self.last_status_ts = 0.0
        self.connected_transports = set()
        self._event = threading.Event()

    def ensure_connected(self):
        with self.lock:
            if self.sock and self.running:
                return True
        self.close()
        import socket
        import ssl

        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        raw = socket.create_connection((self.ip, self.port), timeout=4.0)
        sock = ctx.wrap_socket(raw)
        sock.settimeout(12.0)
        with self.lock:
            self.sock = sock
            self.running = True
            self.connected_transports = set()
        self._send("receiver-0", "urn:x-cast:com.google.cast.tp.connection", {"type": "CONNECT"})
        threading.Thread(target=self._reader_loop, daemon=True).start()
        self._send("receiver-0", "urn:x-cast:com.google.cast.receiver", {"type": "GET_STATUS", "requestId": self._next_req()})
        return True

    def _next_req(self) -> int:
        with self.lock:
            self.req_id += 1
            return self.req_id

    def _send(self, dest_id: str, namespace: str, payload: dict):
        raw = _cast_encode_msg("sender-0", dest_id, namespace, payload)
        with self.lock:
            if not self.sock:
                raise RuntimeError("Cast socket not connected")
            self.sock.sendall(raw)

    def _recv_exact(self, sock, n: int) -> bytes:
        buf = bytearray()
        while len(buf) < n:
            chunk = sock.recv(n - len(buf))
            if not chunk:
                raise EOFError("Cast socket closed")
            buf.extend(chunk)
        return bytes(buf)

    def _reader_loop(self):
        import json
        import socket
        import struct
        import time

        while True:
            with self.lock:
                sock = self.sock
                active = self.running
            if not active or not sock:
                break
            try:
                hdr = self._recv_exact(sock, 4)
                ln = struct.unpack(">I", hdr)[0]
                if ln <= 0 or ln > 2 * 1024 * 1024:
                    break
                body = self._recv_exact(sock, ln)
                msg = _cast_decode_msg(body)
                ns = msg.get("namespace") or ""
                if ns == "urn:x-cast:com.google.cast.tp.heartbeat":
                    try:
                        p = json.loads(msg.get("payload") or "{}")
                        if p.get("type") == "PING":
                            self._send("receiver-0", ns, {"type": "PONG"})
                    except Exception:
                        pass
                elif ns == "urn:x-cast:com.google.cast.receiver":
                    try:
                        p = json.loads(msg.get("payload") or "{}")
                        if p.get("type") == "RECEIVER_STATUS":
                            st = p.get("status") or {}
                            vol = st.get("volume") or {}
                            if isinstance(vol.get("level"), (int, float)):
                                self.volume = max(0, min(100, int(round(vol["level"] * 100))))
                            apps = st.get("applications") or []
                            found_app = None
                            for a in apps:
                                if a.get("appId") == "CC1AD845":
                                    found_app = a
                                    break
                            if found_app:
                                self.transport_id = found_app.get("transportId") or ""
                                self.session_id = found_app.get("sessionId") or ""
                            else:
                                self.transport_id = ""
                                self.session_id = ""
                                self.media_session_id = None
                            self._event.set()
                    except Exception:
                        pass
                elif ns == "urn:x-cast:com.google.cast.media":
                    try:
                        p = json.loads(msg.get("payload") or "{}")
                        if p.get("type") == "MEDIA_STATUS":
                            statuses = p.get("status") or []
                            if statuses:
                                ms = statuses[0]
                                self.media_session_id = ms.get("mediaSessionId", self.media_session_id)
                                self.player_state = ms.get("playerState") or self.player_state
                                self.idle_reason = ms.get("idleReason") or ""
                                if isinstance(ms.get("currentTime"), (int, float)):
                                    self.current_time = float(ms["currentTime"])
                                    self.last_status_ts = time.time()
                                media = ms.get("media") or {}
                                if isinstance(media.get("duration"), (int, float)) and media["duration"] > 0:
                                    self.duration = float(media["duration"])
                            self._event.set()
                    except Exception:
                        pass
            except socket.timeout:
                try:
                    self._send("receiver-0", "urn:x-cast:com.google.cast.tp.heartbeat", {"type": "PING"})
                except Exception:
                    break
            except Exception:
                break
        self.close()

    def _ensure_media_app(self) -> str:
        import time

        self.ensure_connected()
        if not self.transport_id:
            self._event.clear()
            self._send("receiver-0", "urn:x-cast:com.google.cast.receiver", {"type": "GET_STATUS", "requestId": self._next_req()})
            self._event.wait(1.0)
        if not self.transport_id:
            self._event.clear()
            self._send("receiver-0", "urn:x-cast:com.google.cast.receiver", {"type": "LAUNCH", "appId": "CC1AD845", "requestId": self._next_req()})
            deadline = time.time() + 7.0
            while not self.transport_id and time.time() < deadline:
                self._event.clear()
                self._event.wait(0.5)
        if not self.transport_id:
            raise RuntimeError("Default Media Receiver konnte auf der Soundbar nicht gestartet werden")
        if self.transport_id not in self.connected_transports:
            self._send(self.transport_id, "urn:x-cast:com.google.cast.tp.connection", {"type": "CONNECT"})
            self.connected_transports.add(self.transport_id)
        return self.transport_id

    def load_audio(self, stream_url: str, mime: str, title: str, album: str, cover_url: str = "", seek_sec: float = 0.0):
        import time

        tid = self._ensure_media_app()
        meta = {"metadataType": 3, "title": title, "albumName": album}
        if cover_url:
            meta["images"] = [{"url": cover_url}]
        self.player_state = "BUFFERING"
        self.idle_reason = ""
        self.current_time = float(seek_sec or 0.0)
        self.duration = 0.0
        self.last_status_ts = time.time()
        self._event.clear()
        self._send(tid, "urn:x-cast:com.google.cast.media", {
            "type": "LOAD",
            "requestId": self._next_req(),
            "autoplay": True,
            "currentTime": float(seek_sec or 0.0),
            "media": {
                "contentId": stream_url,
                "streamType": "BUFFERED",
                "contentType": mime or "audio/mpeg",
                "metadata": meta,
            },
        })
        self._event.wait(2.5)

    def control(self, action: str, seconds: float = 0.0, volume: int = 0):
        self.ensure_connected()
        if action == "volume":
            lvl = max(0.0, min(1.0, float(volume) / 100.0))
            self._send("receiver-0", "urn:x-cast:com.google.cast.receiver", {
                "type": "SET_VOLUME",
                "volume": {"level": lvl},
                "requestId": self._next_req(),
            })
            self.volume = int(round(lvl * 100))
            return True
        if action == "stop":
            if self.session_id:
                try:
                    self._send("receiver-0", "urn:x-cast:com.google.cast.receiver", {
                        "type": "STOP",
                        "sessionId": self.session_id,
                        "requestId": self._next_req(),
                    })
                except Exception:
                    pass
            self.player_state = "IDLE"
            self.transport_id = ""
            self.session_id = ""
            self.media_session_id = None
            return True
        if not self.transport_id or self.media_session_id is None:
            return False
        if action == "pause":
            self._send(self.transport_id, "urn:x-cast:com.google.cast.media", {
                "type": "PAUSE",
                "mediaSessionId": self.media_session_id,
                "requestId": self._next_req(),
            })
            self.player_state = "PAUSED"
            return True
        if action == "play":
            self._send(self.transport_id, "urn:x-cast:com.google.cast.media", {
                "type": "PLAY",
                "mediaSessionId": self.media_session_id,
                "requestId": self._next_req(),
            })
            self.player_state = "PLAYING"
            return True
        if action == "seek":
            self._send(self.transport_id, "urn:x-cast:com.google.cast.media", {
                "type": "SEEK",
                "mediaSessionId": self.media_session_id,
                "currentTime": max(0.0, float(seconds or 0.0)),
                "requestId": self._next_req(),
            })
            self.current_time = max(0.0, float(seconds or 0.0))
            return True
        return False

    def get_status(self) -> dict:
        import time

        self.ensure_connected()
        if self.transport_id:
            try:
                self._send(self.transport_id, "urn:x-cast:com.google.cast.media", {
                    "type": "GET_STATUS",
                    "requestId": self._next_req(),
                })
            except Exception:
                pass
        pos = self.current_time
        if self.player_state == "PLAYING" and self.last_status_ts > 0:
            pos = self.current_time + max(0.0, time.time() - self.last_status_ts)
            if self.duration > 0:
                pos = min(pos, self.duration)
        # Einheitliche Zustandsnamen wie DLNA
        if self.player_state == "PLAYING":
            st = "PLAYING"
        elif self.player_state == "PAUSED":
            st = "PAUSED_PLAYBACK"
        elif self.player_state == "BUFFERING":
            st = "TRANSITIONING"
        else:
            st = "STOPPED"
        return {
            "ok": True,
            "state": st,
            "position": int(round(pos)),
            "duration": int(round(self.duration)),
            "volume": self.volume,
            "idle_reason": self.idle_reason,
        }

    def close(self):
        with self.lock:
            self.running = False
            sock = self.sock
            self.sock = None
        if sock:
            try:
                sock.close()
            except Exception:
                pass


def _cast_get_session(dev: dict) -> _CastSession:
    dev_id = dev["id"]
    with _CAST_LOCK:
        sess = _CAST_SESSIONS.get(dev_id)
        if sess is None:
            sess = _CastSession(dev["ip"], dev.get("port") or 8009)
            _CAST_SESSIONS[dev_id] = sess
        return sess


# ============================================================================
# V2.0.12: APPLE TV DIREKT-CASTING VOM PC (PYATV AIRPLAY 2 OVER LOCAL HTTP)
# Funktioniert auch wenn iPhone/iPad per HTTPS (:5443) verbunden ist!
# ============================================================================
_ATV_LOCK = threading.Lock()
_ATV_CACHE = {"ts": 0.0, "devices": {}}
_ATV_SESSIONS = {}
_ATV_PAIRING = {}
_ATV_LOOP = None
_ATV_THREAD = None


def _atv_ensure_loop():
    global _ATV_LOOP, _ATV_THREAD
    with _ATV_LOCK:
        if _ATV_LOOP is not None and _ATV_LOOP.is_running():
            return _ATV_LOOP
        ready = threading.Event()

        def _runner():
            global _ATV_LOOP
            import asyncio
            loop = asyncio.SelectorEventLoop() if hasattr(asyncio, "SelectorEventLoop") else asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            _ATV_LOOP = loop
            ready.set()
            loop.run_forever()

        _ATV_THREAD = threading.Thread(target=_runner, daemon=True, name="dsm-atv-loop")
        _ATV_THREAD.start()
        ready.wait(timeout=3.0)
        return _ATV_LOOP


def _atv_run(coro, timeout: float = 18.0):
    import asyncio
    loop = _atv_ensure_loop()
    fut = asyncio.run_coroutine_threadsafe(coro, loop)
    return fut.result(timeout=timeout)


def _atv_load_creds_map() -> dict:
    try:
        cfg = file_service.load_config() or {}
        m = cfg.get("airplay_credentials")
        return dict(m) if isinstance(m, dict) else {}
    except Exception:
        return {}


def _atv_save_cred(identifier: str, ip: str, credentials: str):
    try:
        cfg = file_service.load_config() or {}
        m = cfg.get("airplay_credentials")
        if not isinstance(m, dict):
            m = {}
        if identifier:
            m[str(identifier)] = str(credentials)
        if ip:
            m[str(ip)] = str(credentials)
        cfg["airplay_credentials"] = m
        file_service.save_config(cfg)
    except Exception as e:
        logger.warning(f"AirPlay-Credentials speichern fehlgeschlagen: {e}")


def _atv_get_saved_cred(dev: dict) -> str:
    m = _atv_load_creds_map()
    ident = str(dev.get("identifier") or "")
    ip = str(dev.get("ip") or "")
    return str(m.get(ident) or m.get(ip) or "").strip()


def _atv_discover_devices(force_refresh: bool = False):
    import hashlib
    import time

    with _ATV_LOCK:
        if not force_refresh and (time.time() - _ATV_CACHE["ts"]) < 15.0 and _ATV_CACHE["devices"]:
            creds_map = _atv_load_creds_map()
            out = []
            for d in _ATV_CACHE["devices"].values():
                has_cred = bool(creds_map.get(d["identifier"]) or creds_map.get(d["ip"]))
                d["paired"] = has_cred
                d["needs_pairing"] = bool(d.get("pairing_mandatory") and not has_cred)
                out.append(d)
            return out

    try:
        import pyatv
        from pyatv.const import PairingRequirement, Protocol
    except Exception as e:
        logger.debug(f"pyatv nicht verfügbar: {e}")
        return []

    async def _scan():
        import asyncio
        return await pyatv.scan(asyncio.get_running_loop(), timeout=3.8, protocol=Protocol.AirPlay)

    try:
        found = _atv_run(_scan(), timeout=7.5) or []
    except Exception as e:
        logger.debug(f"pyatv scan fehlgeschlagen: {e}")
        found = []

    creds_map = _atv_load_creds_map()
    discovered = {}
    for cfg in found:
        try:
            svc = cfg.get_service(Protocol.AirPlay)
            if not svc:
                continue
            ip = str(cfg.address)
            ident = str(cfg.identifier or ip)
            dev_id = "atv_" + hashlib.md5(ident.encode("utf-8", "replace")).hexdigest()[:10]
            model_str = ""
            try:
                di = cfg.device_info
                m_raw = str(getattr(di, "model_str", "") or getattr(di, "raw_model", "") or "")
                os_ver = str(getattr(di, "version", "") or "")
                os_name = str(getattr(di, "operating_system", "") or "")
                if "tvos" in os_name.lower() or "appletv" in m_raw.lower() or "apple tv" in m_raw.lower():
                    model_str = m_raw if "apple" in m_raw.lower() else f"Apple TV ({m_raw})" if m_raw else "Apple TV"
                    if os_ver:
                        model_str = f"{model_str} · tvOS {os_ver}"
                else:
                    model_str = m_raw or "AirPlay TV"
            except Exception:
                model_str = "Apple TV"
            mandatory = bool(svc.pairing == PairingRequirement.Mandatory)
            has_cred = bool(creds_map.get(ident) or creds_map.get(ip))
            name_low = f"{cfg.name or ''} {model_str}".lower()
            is_speaker = any(k in name_low for k in ("soundbar", "homepod", "speaker", "sonos", "bose", "hw-q", "hw-s"))
            try:
                from pyatv.protocols.airplay.utils import AirPlayFlags, parse_features
                feats = parse_features(str((svc.properties or {}).get("features", "0x0")))
                has_video = bool(AirPlayFlags.SupportsAirPlayVideoV1 in feats or AirPlayFlags.SupportsAirPlayVideoV2 in feats)
                if not has_video:
                    is_speaker = True
            except Exception:
                pass
            discovered[dev_id] = {
                "id": dev_id,
                "protocol": "airplay",
                "kind": "speaker" if is_speaker else "tv",
                "name": str(cfg.name or "Apple TV"),
                "model": model_str,
                "ip": ip,
                "port": int(svc.port or 7000),
                "identifier": ident,
                "pairing_mandatory": mandatory,
                "paired": has_cred,
                "needs_pairing": bool(mandatory and not has_cred),
                "atv_config": cfg,
            }
        except Exception:
            continue

    # Falls mDNS ein bekanntes Apple TV kurzzeitig verpasst hat: TCP-Port prüfen und im Cache behalten!
    with _ATV_LOCK:
        prev_atv_map = dict(_ATV_CACHE["devices"])
    for p_id, p_dev in prev_atv_map.items():
        if p_id in discovered:
            continue
        p_ip = str(p_dev.get("ip") or "").strip()
        p_port = int(p_dev.get("port") or 7000)
        if not p_ip:
            continue
        try:
            import socket as _sock
            with _sock.create_connection((p_ip, p_port), timeout=1.0):
                has_cred = bool(creds_map.get(p_dev.get("identifier")) or creds_map.get(p_ip))
                p_dev["paired"] = has_cred
                p_dev["needs_pairing"] = bool(p_dev.get("pairing_mandatory") and not has_cred)
                discovered[p_id] = p_dev
        except Exception:
            pass

    with _ATV_LOCK:
        _ATV_CACHE["ts"] = time.time()
        _ATV_CACHE["devices"] = discovered
        return list(discovered.values())


def _make_atv_event_channel_cls():
    """Erzeugt die AirPlay-2-EventChannel-Klasse (empfängt readyToPlay, playbackState & playbackInfo)."""
    import asyncio
    import plistlib
    from pyatv.protocols.airplay.channels import BaseEventChannel
    from pyatv.support.http import HttpResponse

    class _AtvEventChannel(BaseEventChannel):
        def __init__(self, output_key, input_key):
            super().__init__(output_key, input_key)
            self._pending = {}
            self._responses = {}
            self.ready_event = asyncio.Event()
            self.item_ended = False
            self.last_state = None

        async def wait_response(self, msg_id: int, timeout: float = 3.0):
            ev = asyncio.Event()
            self._pending[str(msg_id)] = ev
            try:
                await asyncio.wait_for(ev.wait(), timeout=timeout)
                return self._responses.pop(str(msg_id), None)
            except asyncio.TimeoutError:
                self._pending.pop(str(msg_id), None)
                return None

        def handle_received(self) -> None:
            while self.buffer:
                try:
                    request, _, self.buffer = self.parse_request(self.buffer)
                    if request is None:
                        break
                    if request.body:
                        try:
                            outer = plistlib.loads(request.body)
                        except Exception:
                            outer = None
                        if isinstance(outer, dict) and isinstance(outer.get("params"), dict) and "data" in outer["params"]:
                            try:
                                inner = plistlib.loads(outer["params"]["data"])
                            except Exception:
                                inner = None
                            if isinstance(inner, dict):
                                if inner.get("kind") == "response" and "messageID" in inner:
                                    mid = str(inner["messageID"])
                                    ev = self._pending.pop(mid, None)
                                    if ev is not None:
                                        self._responses[mid] = inner
                                        ev.set()
                                elif inner.get("name") == "readyToPlay":
                                    self.ready_event.set()
                                elif inner.get("name") == "itemPlayedToEnd":
                                    self.item_ended = True
                                elif inner.get("type") == "playbackState":
                                    params = inner.get("params")
                                    st_name = (params.get("playbackState") if isinstance(params, dict) else None) or inner.get("name")
                                    if st_name:
                                        self.last_state = str(st_name)
                                    if inner.get("name") == "stopped" and inner.get("reason") == "ended":
                                        self.item_ended = True

                    headers = {"Content-Length": "0", "Audio-Latency": "0"}
                    if "Server" in request.headers:
                        headers["Server"] = request.headers["Server"]
                    if "CSeq" in request.headers:
                        headers["CSeq"] = request.headers["CSeq"]
                    self.send(
                        self.format_response(
                            HttpResponse(request.protocol, request.version, 200, "OK", headers, b"")
                        )
                    )
                except Exception:
                    break

    return _AtvEventChannel


class _AtvSession:
    """Persistente AirPlay-2-Steuerverbindung vom PC direkt zum Apple TV (Bilder, Videos & Audio)."""

    def __init__(self, dev: dict):
        self.dev = dev
        self.conn = None
        self.rtsp = None
        self.verifier = None
        self.timing_transport = None
        self.ev_transport = None
        self.ev_channel = None
        self.feedback_task = None
        self.session_id = ""
        self.stream_id = None
        self.cseq = 10
        self.msg_id = 1
        self.current_item_uuid = ""
        self.prequeued_uuid = ""
        self.prequeued_url = ""
        self.use_cmd_protocol = True
        self.state = "STOPPED"
        self.position = 0.0
        self.duration = 0.0
        self.is_photo = False
        self.is_live_photo = False
        self.photo_started_at = 0.0
        self.photo_dur_sec = 180.0
        self.lock = None

    def _get_lock(self):
        import asyncio
        if self.lock is None:
            self.lock = asyncio.Lock()
        return self.lock

    async def _close_locked(self):
        if self.feedback_task:
            try:
                self.feedback_task.cancel()
            except Exception:
                pass
            self.feedback_task = None
        if self.ev_transport:
            try:
                self.ev_transport.close()
            except Exception:
                pass
            self.ev_transport = None
        self.ev_channel = None
        if self.timing_transport:
            try:
                self.timing_transport.close()
            except Exception:
                pass
            self.timing_transport = None
        if self.conn:
            try:
                self.conn.close()
            except Exception:
                pass
            self.conn = None
        self.rtsp = None
        self.verifier = None
        self.stream_id = None
        self.current_item_uuid = ""
        self.prequeued_uuid = ""
        self.prequeued_url = ""
        self.state = "STOPPED"
        self.position = 0.0
        self.duration = 0.0
        self.is_photo = False
        self.is_live_photo = False

    def _is_alive(self) -> bool:
        if self.conn is None or self.rtsp is None:
            return False
        tr = getattr(self.conn, "transport", None)
        if tr is None or tr.is_closing():
            return False
        if self.use_cmd_protocol:
            if self.ev_transport is None or self.ev_transport.is_closing() or self.stream_id is None:
                return False
        return True

    async def _feedback_loop(self):
        import asyncio
        while True:
            await asyncio.sleep(2.0)
            if self.conn is None:
                break
            lock = self._get_lock()
            if lock.locked():
                continue
            async with lock:
                if self.rtsp is None or self.conn is None:
                    break
                tr = getattr(self.conn, "transport", None)
                if tr is None or tr.is_closing():
                    break
                try:
                    await self.rtsp.feedback()
                except Exception:
                    pass
                # Bei lang laufendem Standbild (MP4-Fallback) vor Ablauf unauffällig auf 0:00 zurückspulen.
                # Beim kontinuierlichen Live-HLS-Fotokanal (is_live_photo=True) läuft der Stream endlos ohne Seek!
                if (
                    self.is_photo
                    and not self.is_live_photo
                    and self.use_cmd_protocol
                    and self.current_item_uuid
                    and self.photo_started_at > 0
                    and (time.time() - self.photo_started_at) >= max(14.0, self.photo_dur_sec - min(25.0, self.photo_dur_sec * 0.25))
                    and (self.ev_channel is None or str(self.ev_channel.last_state or "").lower() != "paused")
                ):
                    try:
                        await self._send_cmd_locked({
                            "type": "seek",
                            "time": {"flags": 1, "value": 0, "timescale": 1000, "epoch": 0},
                            "item": {"uuid": self.current_item_uuid},
                        })
                        self.photo_started_at = time.time()
                    except Exception:
                        pass

    async def _ensure_connected_locked(self):
        import asyncio
        from uuid import uuid4
        from pyatv.auth.hap_channel import setup_channel
        from pyatv.auth.hap_pairing import TRANSIENT_CREDENTIALS, parse_credentials
        from pyatv.protocols.airplay.auth import hap as _ap_hap
        from pyatv.protocols.airplay.auth import verify_connection
        from pyatv.protocols.raop.protocols import TimingServer
        from pyatv.support.http import decode_bplist_from_body, http_connect
        from pyatv.support.rtsp import RtspSession

        if self._is_alive():
            return

        await self._close_locked()
        creds_str = _atv_get_saved_cred(self.dev)
        if self.dev.get("pairing_mandatory") and not creds_str:
            raise PermissionError("PAIRING_REQUIRED")

        try:
            _ap_hap._AIRPLAY_HEADERS["X-Apple-Client-Name"] = "Datei-Suchmaschine Pro"
        except Exception:
            pass

        creds_obj = parse_credentials(creds_str) if creds_str else TRANSIENT_CREDENTIALS
        self.conn = await http_connect(self.dev["ip"], int(self.dev.get("port") or 7000))
        try:
            self.verifier = await verify_connection(creds_obj, self.conn)
        except Exception as e:
            await self._close_locked()
            emsg = str(e).lower()
            if "401" in emsg or "403" in emsg or "470" in emsg or "auth" in emsg or "cred" in emsg:
                raise PermissionError("PAIRING_REQUIRED") from e
            raise

        self.rtsp = RtspSession(self.conn)
        loop = asyncio.get_running_loop()
        local_addr = (self.conn.local_ip, 0)
        transport, tserver = await loop.create_datagram_endpoint(TimingServer, local_addr=local_addr)
        self.timing_transport = transport

        self.session_id = str(uuid4()).upper()
        self.cseq = 10
        self.msg_id = 1
        self.current_item_uuid = ""
        self.prequeued_uuid = ""
        self.prequeued_url = ""

        setup_resp = await self.rtsp.setup(
            body={
                "deviceID": "AA:BB:CC:DD:EE:FF",
                "sessionUUID": self.session_id,
                "sessionCorrelationUUID": str(uuid4()).upper(),
                "timingPort": tserver.port,
                "timingProtocol": "NTP",
                "isMultiSelectAirPlay": True,
                "groupContainsGroupLeader": False,
                "macAddress": "AA:BB:CC:DD:EE:FF",
                "model": "iPhone14,3",
                "name": "Datei-Suchmaschine Pro",
                "osBuildVersion": "20F66",
                "osName": "iPhone OS",
                "osVersion": "16.5",
                "senderSupportsRelay": False,
                "sourceVersion": "870.14.1",
                "statsCollectionEnabled": False,
            }
        )
        s_body = decode_bplist_from_body(setup_resp) if setup_resp and setup_resp.body else {}
        event_port = int(s_body.get("eventPort") or 0) if isinstance(s_body, dict) else 0

        if event_port > 0:
            ev_cls = _make_atv_event_channel_cls()
            retries = 5
            ev_tr = None
            ev_ch = None
            while ev_tr is None:
                try:
                    ev_tr, ev_ch = await setup_channel(
                        ev_cls,
                        self.verifier,
                        self.conn.remote_ip,
                        event_port,
                        "Events-Salt",
                        "Events-Read-Encryption-Key",
                        "Events-Write-Encryption-Key",
                    )
                except (ConnectionRefusedError, OSError):
                    retries -= 1
                    if retries <= 0:
                        raise
                    await asyncio.sleep(0.6)
            self.ev_transport = ev_tr
            self.ev_channel = ev_ch

        self.feedback_task = asyncio.create_task(self._feedback_loop())
        try:
            await self.rtsp.info()
        except Exception:
            pass
        try:
            await self.rtsp.record()
        except Exception:
            pass

        # Modernes AirPlay-2-Steuerprotokoll (tvOS 17/18/26/27: Remote-Control-Stream type=130, controlType=1)
        self.use_cmd_protocol = False
        self.stream_id = None
        try:
            us_resp = await self.rtsp.setup(
                body={
                    "streams": [
                        {
                            "clientUUID": str(uuid4()).upper(),
                            "clientTypeUUID": "A6B27562-B43A-4F2D-B75F-82391E250194",
                            "channelID": "AA:BB:CC:DD:EE:FF-RCS-1",
                            "controlType": 1,
                            "type": 130,
                        }
                    ]
                }
            )
            us_body = decode_bplist_from_body(us_resp) if us_resp and us_resp.body else {}
            streams = us_body.get("streams") if isinstance(us_body, dict) else None
            if streams and isinstance(streams, list) and "streamID" in streams[0]:
                self.stream_id = streams[0]["streamID"]
                self.use_cmd_protocol = True
        except Exception as e:
            logger.debug(f"Apple TV RCS-Stream Fallback auf Legacy /play: {e}")
            self.use_cmd_protocol = False

    async def _send_cmd_locked(self, data: dict):
        import plistlib
        if not self.conn or self.stream_id is None:
            raise RuntimeError("Apple TV Steuerkanal nicht verbunden")
        self.cseq += 1
        headers = {
            "User-Agent": "AirPlay/870.14.1",
            "Content-Type": "application/x-apple-binary-plist",
            "X-Apple-ProtocolVersion": "1",
            "X-Apple-Session-ID": self.session_id,
            "X-Apple-StreamID": str(self.stream_id),
            "CSeq": str(self.cseq),
        }
        outer = {
            "params": {
                "data": plistlib.dumps(data, fmt=plistlib.FMT_BINARY, sort_keys=False)
            }
        }
        resp = await self.conn.post(
            "/command",
            headers=headers,
            body=plistlib.dumps(outer, fmt=plistlib.FMT_BINARY),
            allow_error=True,
        )
        if resp.code in (401, 403, 470):
            raise PermissionError("PAIRING_REQUIRED")
        if resp.code >= 400:
            raise RuntimeError(f"Apple TV Antwort HTTP {resp.code}")
        return resp

    @staticmethod
    def _cmtime_to_sec(val) -> float:
        if isinstance(val, dict):
            try:
                ts = float(val.get("timescale") or 1)
                if ts <= 0:
                    return 0.0
                return max(0.0, float(val.get("value") or 0) / ts)
            except Exception:
                return 0.0
        try:
            return max(0.0, float(val or 0))
        except Exception:
            return 0.0

    async def _poll_playback_info_locked(self):
        import asyncio
        if not self._is_alive():
            return {}
        if self.use_cmd_protocol and self.ev_channel is not None:
            mid = self.msg_id
            self.msg_id += 1
            waiter = asyncio.create_task(self.ev_channel.wait_response(mid, timeout=2.5))
            await self._send_cmd_locked({"type": "playbackInfo", "kind": "request", "messageID": mid})
            resp = await waiter
            info = resp.get("info") if isinstance(resp, dict) else None
            if isinstance(info, dict):
                dur = self._cmtime_to_sec(info.get("duration"))
                pos = self._cmtime_to_sec(info.get("position"))
                st = str(info.get("playbackState") or "").lower()
                if dur > 0:
                    self.duration = dur
                self.position = pos
                if st == "playing":
                    self.state = "PLAYING"
                elif st == "paused":
                    self.state = "PAUSED_PLAYBACK"
                elif st == "loading":
                    self.state = "TRANSITIONING"
                elif st == "stopped" or self.ev_channel.item_ended or not st:
                    self.state = "STOPPED"
                return info
            if self.ev_channel.item_ended or self.ev_channel.last_state == "stopped":
                self.state = "STOPPED"
            return {}

        # Legacy Fallback
        from pyatv.support.http import decode_bplist_from_body
        resp = await self.rtsp.connection.get("/playback-info", allow_error=True)
        if resp and resp.code < 400 and resp.body:
            parsed = decode_bplist_from_body(resp)
            if isinstance(parsed, dict):
                dur = float(parsed.get("duration") or 0.0)
                pos = float(parsed.get("position") or 0.0)
                rate = float(parsed.get("rate") or 0.0)
                self.duration = dur
                self.position = pos
                if dur > 0:
                    self.state = "PLAYING" if rate > 0.05 else "PAUSED_PLAYBACK"
                elif not self.is_photo:
                    self.state = "STOPPED"
                return parsed
        return {}

    async def _send_play_url_once_locked(self, url: str, seek_sec: float = 0.0, freeze_still: bool = False, photo_dur_sec: float = 180.0, is_live_photo: bool = False):
        import asyncio
        import plistlib
        from uuid import uuid4

        await self._ensure_connected_locked()

        if self.use_cmd_protocol:
            prev_uuid = self.current_item_uuid

            # SCHNELLWECHSEL OHNE LADEKREIS: Falls dieses Foto bereits im Hintergrund ins Apple-TV-RAM
            # vorgepuffert wurde (prequeued_url == url), reicht removePlayQueueItem(prev_uuid) ->
            # sofortiger 10ms-Schnitt ohne loading-Zustand und ohne Ladekreis am Fernseher!
            if prev_uuid and self.prequeued_uuid and self.prequeued_url == url:
                next_uuid = self.prequeued_uuid
                self.prequeued_uuid = ""
                self.prequeued_url = ""
                if self.ev_channel is not None:
                    self.ev_channel.ready_event.clear()
                    self.ev_channel.item_ended = False

                await self._send_cmd_locked({
                    "type": "removePlayQueueItem",
                    "item": {"uuid": prev_uuid},
                })
                self.current_item_uuid = next_uuid
                await self._send_cmd_locked({
                    "type": "setProperty",
                    "value": True,
                    "property": "isInterestedInDateRange",
                    "item": {"uuid": next_uuid},
                })
                await self._send_cmd_locked({
                    "type": "setProperty",
                    "value": 1 if freeze_still else 0,
                    "property": "actionAtItemEnd",
                })
                cur_ev_st = str(getattr(self.ev_channel, "last_state", "") or "").lower() if self.ev_channel else ""
                if cur_ev_st != "playing":
                    await self._send_cmd_locked({"type": "setRate", "rate": 1.0})

                self.is_photo = bool(freeze_still)
                self.is_live_photo = bool(is_live_photo)
                self.state = "PLAYING"
                self.position = float(seek_sec or 0.0)
                if freeze_still:
                    self.photo_started_at = time.time()
                    self.photo_dur_sec = float(photo_dur_sec or 180.0)
                return

            # Altes vorgepuffertes Bild (z. B. bei Zurück-Sprung, Zoom oder Wechsel zu Video) erst aus Queue entfernen
            if self.prequeued_uuid:
                old_pre = self.prequeued_uuid
                self.prequeued_uuid = ""
                self.prequeued_url = ""
                try:
                    await self._send_cmd_locked({
                        "type": "removePlayQueueItem",
                        "item": {"uuid": old_pre},
                    })
                except Exception:
                    pass

            new_uuid = str(uuid4()).upper()
            if self.ev_channel is not None:
                self.ev_channel.ready_event.clear()
                self.ev_channel.item_ended = False
                self.ev_channel.last_state = "loading"

            insert_cmd = {
                "type": "insertPlayQueueItem",
                "item": {
                    "uuid": new_uuid,
                    "mediaType": "file",
                    "Content-Location": url,
                },
            }
            if prev_uuid:
                insert_cmd["afterItem"] = {"uuid": prev_uuid}
            await self._send_cmd_locked(insert_cmd)
            if prev_uuid:
                try:
                    await self._send_cmd_locked({
                        "type": "removePlayQueueItem",
                        "item": {"uuid": prev_uuid},
                    })
                except Exception:
                    pass
            self.current_item_uuid = new_uuid

            await self._send_cmd_locked({
                "type": "setProperty",
                "value": True,
                "property": "isInterestedInDateRange",
                "item": {"uuid": new_uuid},
            })
            await self._send_cmd_locked({
                "type": "setProperty",
                "value": 1 if freeze_still else 0,
                "property": "actionAtItemEnd",
            })
            await self._send_cmd_locked({"type": "setRate", "rate": 1.0})

            self.is_photo = bool(freeze_still)
            self.is_live_photo = bool(is_live_photo)
            self.state = "PLAYING"
            self.position = float(seek_sec or 0.0)

            if self.ev_channel is not None:
                try:
                    await asyncio.wait_for(self.ev_channel.ready_event.wait(), timeout=5.0)
                except asyncio.TimeoutError:
                    pass

            if freeze_still:
                # Wichtig für tvOS: NICHT setRate(0.0) senden!
                # Im laufenden Zustand (rate=1.0) blendet Apple TV den Fortschrittsbalken komplett aus
                # (erscheint nur, wenn man bewusst die Apple-TV-Fernbedienung drückt!).
                self.photo_started_at = time.time()
                self.photo_dur_sec = float(photo_dur_sec or 180.0)
                self.state = "PLAYING"
            elif seek_sec > 0.5:
                try:
                    await self._send_cmd_locked({
                        "type": "seek",
                        "time": {
                            "flags": 1,
                            "value": int(round(float(seek_sec) * 1000)),
                            "timescale": 1000,
                            "epoch": 0,
                        },
                        "item": {"uuid": new_uuid},
                    })
                except Exception:
                    pass
            return

        # Legacy AirPlay Fallback (ältere Empfänger ohne RCS type=130)
        from pyatv.protocols.raop.protocols.airplayv2 import HEADERS as AP2_HEADERS
        hdrs = dict(AP2_HEADERS)
        hdrs["X-Apple-Session-ID"] = self.session_id or str(uuid4()).lower()
        body = {
            "Content-Location": url,
            "Start-Position-Seconds": float(max(0.0, seek_sec)),
            "uuid": str(uuid4()),
            "streamType": 1,
            "mediaType": "file",
            "volume": 1.0,
            "rate": 1.0,
        }
        resp = await self.rtsp.connection.post(
            "/play",
            headers=hdrs,
            body=plistlib.dumps(body, fmt=plistlib.FMT_BINARY),
            allow_error=True,
        )
        if resp.code in (401, 403, 470):
            raise PermissionError("PAIRING_REQUIRED")
        if resp.code >= 400:
            raise RuntimeError(f"Apple TV Antwort HTTP {resp.code}")
        await self.rtsp.exchange("PUT", uri="/setProperty?isInterestedInDateRange", body={"value": True}, allow_error=True)
        await self.rtsp.exchange("PUT", uri="/setProperty?actionAtItemEnd", body={"value": 1 if freeze_still else 0}, allow_error=True)
        await self.rtsp.exchange("POST", uri="/rate?value=1.000000", allow_error=True)
        self.is_photo = bool(freeze_still)
        self.state = "PLAYING"
        self.position = float(seek_sec or 0.0)
        if freeze_still:
            await asyncio.sleep(0.8)
            await self.rtsp.exchange("POST", uri="/rate?value=0.000000", allow_error=True)

    async def prequeue_next(self, url: str, expected_cur_uuid: str = ""):
        """Puffert das nächste Foto lautlos im Apple-TV-RAM hinter dem aktuellen Bild vor (Null-Ladekreis-Wechsel!)."""
        from uuid import uuid4
        async with self._get_lock():
            if not self._is_alive() or not self.use_cmd_protocol or not self.is_photo or not self.current_item_uuid:
                return False
            if expected_cur_uuid and self.current_item_uuid != expected_cur_uuid:
                return False
            if self.prequeued_url == url and self.prequeued_uuid:
                return True
            if self.prequeued_uuid:
                old_pre = self.prequeued_uuid
                self.prequeued_uuid = ""
                self.prequeued_url = ""
                try:
                    await self._send_cmd_locked({
                        "type": "removePlayQueueItem",
                        "item": {"uuid": old_pre},
                    })
                except Exception:
                    pass
            new_pre_uuid = str(uuid4()).upper()
            try:
                await self._send_cmd_locked({
                    "type": "insertPlayQueueItem",
                    "afterItem": {"uuid": self.current_item_uuid},
                    "item": {
                        "uuid": new_pre_uuid,
                        "mediaType": "file",
                        "Content-Location": url,
                    },
                })
                self.prequeued_uuid = new_pre_uuid
                self.prequeued_url = url
                return True
            except Exception:
                return False

    async def play_url(self, url: str, seek_sec: float = 0.0, freeze_still: bool = False, photo_dur_sec: float = 180.0, is_live_photo: bool = False):
        async with self._get_lock():
            try:
                await self._send_play_url_once_locked(url, seek_sec=seek_sec, freeze_still=freeze_still, photo_dur_sec=photo_dur_sec, is_live_photo=is_live_photo)
            except PermissionError:
                await self._close_locked()
                raise
            except Exception:
                await self._close_locked()
                await self._send_play_url_once_locked(url, seek_sec=seek_sec, freeze_still=freeze_still, photo_dur_sec=photo_dur_sec, is_live_photo=is_live_photo)

    async def control(self, action: str, seconds: float = 0.0):
        async with self._get_lock():
            if action == "stop":
                _stop_photo_live_channel(self.dev.get("id") or "")
                if self._is_alive():
                    try:
                        if self.use_cmd_protocol:
                            if self.prequeued_uuid:
                                await self._send_cmd_locked({
                                    "type": "removePlayQueueItem",
                                    "item": {"uuid": self.prequeued_uuid},
                                })
                                self.prequeued_uuid = ""
                                self.prequeued_url = ""
                            if self.current_item_uuid:
                                await self._send_cmd_locked({
                                    "type": "removePlayQueueItem",
                                    "item": {"uuid": self.current_item_uuid},
                                })
                            await self._send_cmd_locked({"type": "setRate", "rate": 0.0})
                        elif self.rtsp:
                            await self.rtsp.exchange("POST", uri="/stop", allow_error=True)
                    except Exception:
                        pass
                await self._close_locked()
                return True
            if not self._is_alive():
                return False
            if self.use_cmd_protocol:
                if action == "pause":
                    await self._send_cmd_locked({"type": "setRate", "rate": 0.0})
                    self.state = "PAUSED_PLAYBACK"
                    return True
                if action == "play":
                    await self._send_cmd_locked({"type": "setRate", "rate": 1.0})
                    self.state = "PLAYING"
                    return True
                if action == "seek":
                    sec = max(0.0, float(seconds or 0.0))
                    payload = {
                        "type": "seek",
                        "time": {
                            "flags": 1,
                            "value": int(round(sec * 1000)),
                            "timescale": 1000,
                            "epoch": 0,
                        },
                    }
                    if self.current_item_uuid:
                        payload["item"] = {"uuid": self.current_item_uuid}
                    await self._send_cmd_locked(payload)
                    self.position = sec
                    return True
                return False

            # Legacy Fallback
            if action == "pause":
                resp = await self.rtsp.exchange("POST", uri="/rate?value=0.000000", allow_error=True)
                if resp and resp.code < 400:
                    self.state = "PAUSED_PLAYBACK"
                    return True
                return False
            if action == "play":
                resp = await self.rtsp.exchange("POST", uri="/rate?value=1.000000", allow_error=True)
                if resp and resp.code < 400:
                    self.state = "PLAYING"
                    return True
                return False
            if action == "seek":
                sec = max(0.0, float(seconds or 0.0))
                resp = await self.rtsp.exchange("POST", uri=f"/scrub?position={sec:.2f}", allow_error=True)
                if resp and resp.code < 400:
                    self.position = sec
                    return True
                return False
            return False

    async def get_status(self):
        async with self._get_lock():
            if not self._is_alive():
                return {"ok": True, "state": "STOPPED", "position": 0, "duration": 0, "volume": None}
            if self.is_photo:
                # Direkte Echtzeit-Abfrage über playbackInfo (10ms im LAN) + EventChannel-Fallback:
                # liefert immer den exakten Apple-TV-Zustand (playing / paused / stopped), auch nach
                # mehrfachem Pause -> Play auf der Apple-TV-Fernbedienung und nach beliebig vielen Fotowechseln!
                info = {}
                try:
                    info = await self._poll_playback_info_locked()
                except Exception:
                    info = {}
                if not info:
                    st_raw = str(getattr(self.ev_channel, "last_state", "") or "").lower() if self.ev_channel else ""
                    if st_raw == "paused":
                        self.state = "PAUSED_PLAYBACK"
                    elif st_raw == "playing":
                        self.state = "PLAYING"
                    elif st_raw == "loading":
                        self.state = "TRANSITIONING"
                    elif st_raw == "stopped" or (self.ev_channel and self.ev_channel.item_ended):
                        self.state = "STOPPED"
                if self.state == "STOPPED" and self.is_live_photo:
                    _stop_photo_live_channel(self.dev.get("id") or "")
                return {
                    "ok": True,
                    "state": self.state,
                    "position": int(round(self.position)),
                    "duration": int(round(self.duration)),
                    "volume": None,
                }
            try:
                await self._poll_playback_info_locked()
            except Exception:
                await self._close_locked()
                return {"ok": True, "state": "STOPPED", "position": 0, "duration": 0, "volume": None}
            return {
                "ok": True,
                "state": self.state,
                "position": int(round(self.position)),
                "duration": int(round(self.duration)),
                "volume": None,
            }


def _atv_get_session(dev: dict) -> _AtvSession:
    dev_id = dev["id"]
    with _ATV_LOCK:
        sess = _ATV_SESSIONS.get(dev_id)
        if sess is None:
            sess = _AtvSession(dev)
            _ATV_SESSIONS[dev_id] = sess
        else:
            sess.dev = dev
        return sess


@app.route("/api/airplay/pair/start", methods=["POST"])
def api_airplay_pair_start():
    data = request.get_json(silent=True) or {}
    dev_id = (data.get("device_id") or "").strip()
    dev = _dlna_get_device(dev_id)
    if not dev or dev.get("protocol") != "airplay":
        return jsonify({"ok": False, "error": "Apple TV nicht gefunden (eingeschaltet & im selben WLAN?)"}), 404
    try:
        import pyatv
        from pyatv.const import Protocol
    except Exception as e:
        return jsonify({"ok": False, "error": f"AirPlay-Modul nicht verfügbar: {e}"}), 501

    async def _begin():
        import asyncio
        try:
            from pyatv.protocols.airplay.auth import hap as _ap_hap
            _ap_hap._AIRPLAY_HEADERS["X-Apple-Client-Name"] = "Datei-Suchmaschine Pro"
        except Exception:
            pass
        old = _ATV_PAIRING.pop(dev_id, None)
        if old:
            try:
                await old["pairing"].close()
            except Exception:
                pass
        p = await pyatv.pair(
            dev["atv_config"],
            Protocol.AirPlay,
            asyncio.get_running_loop(),
            name="Datei-Suchmaschine Pro",
        )
        await p.begin()
        _ATV_PAIRING[dev_id] = {"pairing": p, "dev": dev}
        return bool(p.device_provides_pin)

    try:
        provides_pin = _atv_run(_begin(), timeout=15.0)
        return jsonify({"ok": True, "device_id": dev_id, "device_name": dev["name"], "device_provides_pin": provides_pin})
    except Exception as e:
        logger.warning(f"Apple TV pair/start Fehler: {e}")
        return jsonify({"ok": False, "error": f"Kopplung konnte nicht gestartet werden: {e}"}), 502


@app.route("/api/airplay/pair/finish", methods=["POST"])
def api_airplay_pair_finish():
    data = request.get_json(silent=True) or {}
    dev_id = (data.get("device_id") or "").strip()
    pin = "".join(ch for ch in str(data.get("pin") or "") if ch.isdigit())
    if len(pin) < 4:
        return jsonify({"ok": False, "error": "Bitte den 4-stelligen Code vom TV eingeben."}), 400

    async def _finish():
        entry = _ATV_PAIRING.pop(dev_id, None)
        if not entry:
            raise RuntimeError("Kopplung abgelaufen – tippe auf ‚Neuer Code‘.")
        p = entry["pairing"]
        dev = entry["dev"]
        try:
            p.pin(pin)
            await p.finish()
            if not p.has_paired or not p.service or not p.service.credentials:
                raise RuntimeError("Code wurde vom Apple TV nicht akzeptiert – tippe auf ‚Neuer Code‘.")
            creds = str(p.service.credentials)
            _atv_save_cred(dev.get("identifier") or "", dev.get("ip") or "", creds)
            dev["paired"] = True
            dev["needs_pairing"] = False
            return True
        finally:
            try:
                await p.close()
            except Exception:
                pass

    try:
        _atv_run(_finish(), timeout=15.0)
        return jsonify({"ok": True, "paired": True})
    except Exception as e:
        logger.warning(f"Apple TV pair/finish Fehler: {e}")
        msg = str(e) or "Kopplung fehlgeschlagen"
        if "connection" in msg.lower() or "timeout" in msg.lower() or "eof" in msg.lower():
            msg = "Code abgelaufen – bitte ‚Neuer Code‘ tippen und direkt eingeben."
        return jsonify({"ok": False, "restart_needed": True, "error": msg}), 400


@app.route("/api/airplay/pair/cancel", methods=["POST"])
def api_airplay_pair_cancel():
    data = request.get_json(silent=True) or {}
    dev_id = (data.get("device_id") or "").strip()

    async def _cancel():
        entry = _ATV_PAIRING.pop(dev_id, None)
        if entry:
            try:
                await entry["pairing"].close()
            except Exception:
                pass

    try:
        _atv_run(_cancel(), timeout=5.0)
    except Exception:
        pass
    return jsonify({"ok": True})


def _dlna_get_device(dev_id: str):
    if (dev_id or "").startswith("atv_"):
        with _ATV_LOCK:
            dev = _ATV_CACHE["devices"].get(dev_id)
        if dev:
            has_cred = bool(_atv_get_saved_cred(dev))
            dev["paired"] = has_cred
            dev["needs_pairing"] = bool(dev.get("pairing_mandatory") and not has_cred)
            return dev
        for d in _atv_discover_devices(force_refresh=True):
            if d["id"] == dev_id:
                return d
        return None
    if (dev_id or "").startswith("cast_"):
        with _CAST_LOCK:
            dev = _CAST_CACHE["devices"].get(dev_id)
        if dev:
            return dev
        for d in _cast_discover_devices(force_refresh=True):
            if d["id"] == dev_id:
                return d
        return None
    with _DLNA_LOCK:
        dev = _DLNA_CACHE["devices"].get(dev_id)
    if dev:
        return dev
    for d in _dlna_discover_devices(force_refresh=True):
        if d["id"] == dev_id:
            return d
    return None


def _dlna_soap_call(control_url: str, service_type: str, action: str, inner_xml: str, timeout: float = 4.0):
    import urllib.request
    import xml.etree.ElementTree as ET

    envelope = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
        's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
        "<s:Body>"
        f'<u:{action} xmlns:u="{service_type}">{inner_xml}</u:{action}>'
        "</s:Body>"
        "</s:Envelope>"
    ).encode("utf-8")
    req = urllib.request.Request(
        control_url,
        data=envelope,
        method="POST",
        headers={
            "Content-Type": 'text/xml; charset="utf-8"',
            "SOAPACTION": f'"{service_type}#{action}"',
            "Connection": "close",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
        try:
            return True, ET.fromstring(raw)
        except Exception:
            return True, raw.decode("utf-8", "replace")
    except Exception as e:
        return False, str(e)


@app.route("/api/dlna/devices", methods=["GET"])
def api_dlna_devices():
    from concurrent.futures import ThreadPoolExecutor

    refresh = request.args.get("refresh") in ("1", "true", "yes")
    with ThreadPoolExecutor(max_workers=3) as pool:
        f_dlna = pool.submit(_dlna_discover_devices, refresh)
        f_cast = pool.submit(_cast_discover_devices, refresh)
        f_atv = pool.submit(_atv_discover_devices, refresh)
        dlna_devs = f_dlna.result() or []
        cast_devs = f_cast.result() or []
        atv_devs = f_atv.result() or []

    out = []
    seen_ips = set()
    for d in dlna_devs:
        if d.get("ip"):
            seen_ips.add(d["ip"])
        out.append({
            "id": d["id"],
            "name": d["name"],
            "model": d["model"],
            "ip": d["ip"],
            "kind": "tv",
            "protocol": "dlna",
            "has_volume": bool(d.get("rc_control")),
        })
    cast_ips = {d["ip"] for d in cast_devs if d.get("ip")}
    for d in atv_devs:
        if d.get("ip") in seen_ips or d.get("ip") in cast_ips:
            continue
        if d.get("ip"):
            seen_ips.add(d["ip"])
        out.append({
            "id": d["id"],
            "name": d["name"],
            "model": d["model"],
            "ip": d["ip"],
            "kind": d.get("kind") or "tv",
            "protocol": "airplay",
            "paired": bool(d.get("paired")),
            "needs_pairing": bool(d.get("needs_pairing")),
            "has_volume": False,
        })
    for d in cast_devs:
        if d.get("ip") in seen_ips:
            continue
        if d.get("ip"):
            seen_ips.add(d["ip"])
        out.append({
            "id": d["id"],
            "name": d["name"],
            "model": d["model"],
            "ip": d["ip"],
            "kind": d.get("kind") or "speaker",
            "protocol": "cast",
            "has_volume": True,
        })
    return jsonify({"ok": True, "devices": out})


_DLNA_TV_MASTER = {}
_DLNA_TV_GEN_COUNTER = 0
_DLNA_PLAY_SEQ_LOCK = threading.Lock()


def _dlna_guess_client_name(req=None) -> str:
    try:
        ua = str((req.headers.get("User-Agent") if req is not None else "") or "")
        ua_low = ua.lower()
        if "iphone" in ua_low or "ipod" in ua_low:
            return "iPhone"
        if "ipad" in ua_low:
            return "iPad"
        if "android" in ua_low:
            return "Android"
        if req is not None and not _is_remote_request():
            return "PC"
    except Exception:
        pass
    return "einem anderen Gerät"


def _dlna_claim_master(dev_id: str, client_id: str = "", client_name: str = "") -> int:
    """Registriert den neuesten Start-Auftrag pro TV (serverseitiger Zähler, geräteübergreifend eindeutig)."""
    global _DLNA_TV_GEN_COUNTER
    with _DLNA_PLAY_SEQ_LOCK:
        _DLNA_TV_GEN_COUNTER += 1
        gen = _DLNA_TV_GEN_COUNTER
        _DLNA_TV_MASTER[dev_id] = {
            "client_id": (client_id or "").strip(),
            "client_name": (client_name or "").strip() or "einem anderen Gerät",
            "gen": gen,
            "ts": time.time(),
        }
        return gen


def _dlna_play_superseded(dev_id: str, play_gen: int) -> bool:
    """True, wenn inzwischen ein neuerer Titel (egal von welchem Gerät) für diesen TV angefordert wurde."""
    if not play_gen:
        return False
    with _DLNA_PLAY_SEQ_LOCK:
        cur = _DLNA_TV_MASTER.get(dev_id) or {}
        return int(cur.get("gen", 0)) > int(play_gen)


def _dlna_get_master(dev_id: str) -> dict:
    with _DLNA_PLAY_SEQ_LOCK:
        cur = _DLNA_TV_MASTER.get(dev_id)
        return dict(cur) if cur else {}


def _dlna_clear_master(dev_id: str, client_id: str = ""):
    with _DLNA_PLAY_SEQ_LOCK:
        cur = _DLNA_TV_MASTER.get(dev_id)
        if not cur:
            return
        cid = (client_id or "").strip()
        if not cid or not cur.get("client_id") or cur.get("client_id") == cid:
            _DLNA_TV_MASTER.pop(dev_id, None)


def _dlna_is_foreign_client(dev_id: str, client_id: str):
    """Gibt (True, master_dict) zurück, wenn ein anderes Gerät inzwischen Master dieses TVs ist."""
    cid = (client_id or "").strip()
    if not cid:
        return False, {}
    m = _dlna_get_master(dev_id)
    if m.get("client_id") and m["client_id"] != cid:
        return True, m
    return False, m


def _quiet_old_tv_playback(dev: dict):
    """Pausiert/stoppt den bisherigen Titel SOFORT, während der neue Titel noch aufbereitet wird (kein Weiterlaufen des alten Songs)."""
    try:
        proto = dev.get("protocol")
        if proto == "airplay":
            sess = _atv_get_session(dev)
            if sess._is_alive() and not getattr(sess, "is_photo", False):
                _atv_run(sess.control("pause"), timeout=2.5)
        elif proto == "cast":
            sess = _cast_get_session(dev)
            sess.control("pause")
        else:
            _dlna_soap_call(dev["av_control"], dev["av_type"], "Stop", "<InstanceID>0</InstanceID>", timeout=2.0)
    except Exception:
        pass


@app.route("/api/dlna/play", methods=["POST"])
def api_dlna_play():
    import time
    import urllib.parse
    from xml.sax.saxutils import escape as xml_escape

    data = request.get_json(silent=True) or {}
    dev_id = (data.get("device_id") or "").strip()
    path = (data.get("path") or "").strip()
    allow_cloud = bool(data.get("allow_cloud"))
    seek_sec = float(data.get("seek_sec") or 0)

    dev = _dlna_get_device(dev_id)
    if not dev:
        return jsonify({"ok": False, "error": "Gerät nicht gefunden (eingeschaltet & im selben WLAN?)"}), 404
    if not path or not os.path.isfile(path):
        return jsonify({"ok": False, "error": "Datei nicht gefunden"}), 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return jsonify({"ok": False, "error": "Cloud-Datei (erst lokal laden)"}), 423

    local_ip = file_service.get_local_ip() if hasattr(file_service, "get_local_ip") else "127.0.0.1"
    clean_title = _clean_tv_track_title(path)
    q_path = urllib.parse.quote(path)
    cloud_q = "&allow_cloud=1" if allow_cloud else ""

    ext = os.path.splitext(path)[1].lower()
    video_mimes = {
        ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
        ".webm": "video/webm", ".mkv": "video/x-matroska",
        ".avi": "video/x-msvideo", ".wmv": "video/x-ms-wmv",
        ".flv": "video/x-flv", ".mpg": "video/mpeg", ".mpeg": "video/mpeg",
        ".vob": "video/mpeg", ".ts": "video/mp2t", ".m2ts": "video/mp2t", ".3gp": "video/3gpp",
    }
    is_video = ext in video_mimes
    is_image = ext in _PHOTO_TV_EXTS
    rotate_deg = int(data.get("rotate_deg") or 0) % 360
    crop_param = str(data.get("crop") or "").strip()
    skip_stop = bool(data.get("skip_stop"))
    client_id = (data.get("client_id") or "").strip()
    client_name = (data.get("client_name") or "").strip() or _dlna_guess_client_name(request)
    play_gen = _dlna_claim_master(dev_id, client_id=client_id, client_name=client_name)

    # Bei Wechsel von Fotos auf Video oder Audio eventuellen Live-Fotokanal sauber beenden
    if not is_image:
        _stop_photo_live_channel(dev_id)
        if not is_video:
            _quiet_old_tv_playback(dev)

    # Apple TV Direkt-AirPlay vom PC (lokales HTTP :5005 -> Apple TV, klappt auch über HTTPS-App!)
    if dev.get("protocol") == "airplay":
        if dev.get("needs_pairing"):
            return jsonify({
                "ok": False,
                "pairing_required": True,
                "device_id": dev["id"],
                "device_name": dev["name"],
                "error": "Apple TV einmalig mit 4-stelligem Code koppeln.",
            }), 401
        sess = _atv_get_session(dev)
        try:
            if is_image:
                ff_exe, vcodec = _find_ffmpeg_and_encoder()
                if not ff_exe or not vcodec:
                    return jsonify({"ok": False, "error": "FFmpeg fehlt auf dem PC (benötigt für Fotos auf Apple TV)"}), 501

                rgb_bytes, st = _render_tv_photo_rgb_bytes(path, allow_cloud=allow_cloud, rotate_deg=rotate_deg, crop=crop_param)
                if st == 423:
                    return jsonify({"ok": False, "error": "Cloud-Datei (erst lokal laden)"}), 423
                if st != 200 or not rgb_bytes:
                    return jsonify({"ok": False, "error": "Foto konnte nicht für Apple TV aufbereitet werden"}), 500

                # KONTINUIERLICHER LIVE-FOTOKANAL: Läuft der Kanal bereits auf diesem Apple TV,
                # tauschen wir nur das RAM-Frame -> NULL Apple-TV-Kommando, NULL Ladekreis, ~0,4s Live-Update!
                live_ch = _get_photo_live_channel(dev_id)
                atv_paused = bool(
                    sess.state == "PAUSED_PLAYBACK"
                    or (sess.ev_channel and str(getattr(sess.ev_channel, "last_state", "") or "").lower() == "paused")
                )
                if (
                    live_ch is not None
                    and live_ch.is_alive()
                    and sess._is_alive()
                    and sess.is_photo
                    and sess.is_live_photo
                    and (live_ch.is_actively_consumed(max_idle=15.0) or atv_paused)
                ):
                    live_ch.set_frame(rgb_bytes)
                    if atv_paused:
                        try:
                            _atv_run(sess.control("play"), timeout=5.0)
                        except Exception:
                            pass
                    _prewarm_next_photo_pil(data, path, allow_cloud, crop_param)
                    return jsonify({"ok": True, "device_name": dev["name"], "mode": "airplay2_live_hls_swap"})

                live_ch = _start_photo_live_channel(dev_id, "airplay", rgb_bytes)
                if live_ch is None:
                    return jsonify({"ok": False, "error": "Live-Fotokanal für Apple TV konnte nicht gestartet werden"}), 500
                stream_url = f"http://{local_ip}:5005/api/photo-live/{live_ch.sid}/index.m3u8"
                try:
                    _atv_run(sess.play_url(stream_url, seek_sec=0.0, freeze_still=True, is_live_photo=True), timeout=25.0)
                except Exception:
                    _stop_photo_live_channel(dev_id)
                    raise
                _prewarm_next_photo_pil(data, path, allow_cloud, crop_param)
                return jsonify({"ok": True, "device_name": dev["name"], "mode": "airplay2_live_hls_start", "stream_url": stream_url})

            elif is_video:
                native_atv = ext in (".mp4", ".m4v", ".mov")
                if native_atv:
                    raw_fn = urllib.parse.quote(os.path.basename(path))
                    stream_url = f"http://{local_ip}:5005/api/media/{raw_fn}?path={q_path}{cloud_q}"
                    _atv_run(sess.play_url(stream_url, seek_sec=seek_sec), timeout=18.0)
                else:
                    hls_res, hls_st, hls_err = _start_video_hls_internal(path, allow_cloud=allow_cloud, start_sec=seek_sec)
                    if hls_st != 200 or not hls_res:
                        return jsonify({"ok": False, "error": hls_err or "Video-Stream fehlgeschlagen"}), hls_st
                    stream_url = f"http://{local_ip}:5005{hls_res['hls_url']}"
                    _atv_run(sess.play_url(stream_url, seek_sec=0.0), timeout=18.0)
                return jsonify({"ok": True, "device_name": dev["name"], "stream_url": stream_url})

            else:
                rotate_covers = bool(data.get("rotate_covers", True))
                raw_sec = data.get("cover_rotate_sec")
                try:
                    cover_sec = max(3, min(120, int(round(float(raw_sec))))) if raw_sec is not None else file_service.get_cover_rotate_sec()
                except Exception:
                    cover_sec = file_service.get_cover_rotate_sec()
                mp4_path, status = _build_airplay_tv_mp4(path, allow_cloud=allow_cloud, rotate_covers=rotate_covers, cover_sec=cover_sec)
                if _dlna_play_superseded(dev_id, play_gen):
                    m = _dlna_get_master(dev_id)
                    return jsonify({"ok": False, "superseded": True, "master_client_id": m.get("client_id", ""), "master_client_name": m.get("client_name", ""), "error": "Durch neueren Titel ersetzt"}), 409
                if status == 423:
                    return jsonify({"ok": False, "error": "Cloud-Datei (erst lokal laden)"}), 423
                if status != 200 or not mp4_path:
                    return jsonify({"ok": False, "error": "TV-Cover-Stream konnte nicht erzeugt werden"}), 500
                safe_fn = urllib.parse.quote(clean_title + ".mp4")
                rot_q = f"&rotate=1&sec={cover_sec}" if rotate_covers else "&rotate=0"
                stream_url = f"http://{local_ip}:5005/api/airplay-tv/{safe_fn}?path={q_path}{cloud_q}{rot_q}"
                _atv_run(sess.play_url(stream_url, seek_sec=seek_sec), timeout=18.0)
                return jsonify({"ok": True, "device_name": dev["name"], "stream_url": stream_url})
        except PermissionError:
            return jsonify({
                "ok": False,
                "pairing_required": True,
                "device_id": dev["id"],
                "device_name": dev["name"],
                "error": "Apple TV benötigt erneute 4-stellige Code-Kopplung.",
            }), 401
        except Exception as e:
            return jsonify({"ok": False, "error": f"Apple TV Wiedergabe fehlgeschlagen: {e}"}), 502

    # Google Cast (z. B. Samsung Q-Series Soundbar): Original-Audio direkt ohne Transcoding!
    if dev.get("protocol") == "cast":
        if is_video or is_image:
            return jsonify({"ok": False, "error": "Dieses Gerät ist ein reiner Audio-Lautsprecher – bitte den TV (z. B. 65\" Neo QLED) wählen."}), 400
        audio_mimes = {
            ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac",
            ".flac": "audio/flac", ".wav": "audio/wav", ".ogg": "audio/ogg",
            ".opus": "audio/opus",
        }
        mime = audio_mimes.get(ext, "audio/mpeg")
        raw_fn = urllib.parse.quote(os.path.basename(path))
        stream_url = f"http://{local_ip}:5005/api/media/{raw_fn}?path={q_path}{cloud_q}"
        cover_url = f"http://{local_ip}:5005/api/audio-cover?path={q_path}"
        album_name = _clean_tv_album_title(os.path.basename(os.path.dirname(path).rstrip("\\/")))
        try:
            sess = _cast_get_session(dev)
            sess.load_audio(stream_url, mime, clean_title, album_name, cover_url=cover_url, seek_sec=seek_sec)
            return jsonify({"ok": True, "device_name": dev["name"], "stream_url": stream_url})
        except Exception as e:
            return jsonify({"ok": False, "error": f"Soundbar-Cast fehlgeschlagen: {e}"}), 502

    upnp_class = "object.item.videoItem"
    proto_extra = _DLNA_SEEK_FEATURES
    stream_size_bytes = 0
    stream_dur_sec = 0.0
    if is_image:
        # KONTINUIERLICHER LIVE-FOTOKANAL für Samsung QLED & moderne Smart-TVs:
        # Bildwechsel, Zoom & Drehen tauschen nur das RAM-Frame -> NULL Schwarzbild-Blitzer!
        # Falls FFmpeg fehlt oder ein älterer DLNA-TV kein HLS annimmt: automatischer Fallback auf UHD-JPEG!
        ff_exe, vcodec = _find_ffmpeg_and_encoder()
        if ff_exe and vcodec:
            rgb_bytes, st_rgb = _render_tv_photo_rgb_bytes(path, allow_cloud=allow_cloud, rotate_deg=rotate_deg, crop=crop_param)
            if st_rgb == 423:
                return jsonify({"ok": False, "error": "Cloud-Datei (erst lokal laden)"}), 423
            if st_rgb == 200 and rgb_bytes:
                live_ch = _get_photo_live_channel(dev_id)
                if live_ch is not None and live_ch.is_actively_consumed(max_idle=12.0):
                    live_ch.set_frame(rgb_bytes)
                    _prewarm_next_photo_pil(data, path, allow_cloud, crop_param)
                    return jsonify({"ok": True, "device_name": dev["name"], "mode": "dlna_live_hls_swap"})
                live_ch = _start_photo_live_channel(dev_id, "dlna", rgb_bytes)
                if live_ch is not None:
                    hls_url = f"http://{local_ip}:5005/api/photo-live/{live_ch.sid}/index.m3u8"
                    hls_didl = (
                        '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" '
                        'xmlns:dc="http://purl.org/dc/elements/1.1/" '
                        'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
                        '<item id="0" parentID="-1" restricted="1">'
                        f"<dc:title>{xml_escape(clean_title)}</dc:title>"
                        "<upnp:class>object.item.videoItem</upnp:class>"
                        f'<res protocolInfo="http-get:*:application/vnd.apple.mpegurl:DLNA.ORG_OP=00;DLNA.ORG_CI=1">{xml_escape(hls_url)}</res>'
                        "</item>"
                        "</DIDL-Lite>"
                    )
                    if not skip_stop:
                        _dlna_soap_call(dev["av_control"], dev["av_type"], "Stop", "<InstanceID>0</InstanceID>", timeout=2.5)
                    ok_h_uri, _ = _dlna_soap_call(
                        dev["av_control"],
                        dev["av_type"],
                        "SetAVTransportURI",
                        f"<InstanceID>0</InstanceID><CurrentURI>{xml_escape(hls_url)}</CurrentURI>"
                        f"<CurrentURIMetaData>{xml_escape(hls_didl)}</CurrentURIMetaData>",
                        timeout=5.0,
                    )
                    ok_h_play = False
                    if ok_h_uri:
                        ok_h_play, _ = _dlna_soap_call(
                            dev["av_control"],
                            dev["av_type"],
                            "Play",
                            "<InstanceID>0</InstanceID><Speed>1</Speed>",
                            timeout=5.0,
                        )
                    if ok_h_uri and ok_h_play:
                        _prewarm_next_photo_pil(data, path, allow_cloud, crop_param)
                        return jsonify({"ok": True, "device_name": dev["name"], "mode": "dlna_live_hls_start", "stream_url": hls_url})
                    _stop_photo_live_channel(dev_id)

        jpg_path, status = _build_dlna_photo_jpg(path, allow_cloud=allow_cloud, rotate_deg=rotate_deg, crop=crop_param)
        if status == 423:
            return jsonify({"ok": False, "error": "Cloud-Datei (erst lokal laden)"}), 423
        if status != 200 or not jpg_path:
            return jsonify({"ok": False, "error": "Foto konnte nicht für den TV aufbereitet werden"}), 500
        safe_fn = urllib.parse.quote(clean_title + ".jpg")
        _, crop_norm = _parse_photo_crop(crop_param)
        crop_q = f"&crop={urllib.parse.quote(crop_norm)}" if crop_norm else ""
        stream_url = f"http://{local_ip}:5005/api/dlna-photo/{safe_fn}?path={q_path}{cloud_q}&rot={rotate_deg}{crop_q}"
        vid_mime = "image/jpeg"
        upnp_class = "object.item.imageItem.photo"
        proto_extra = "DLNA.ORG_PN=JPEG_LRG;DLNA.ORG_OP=01;DLNA.ORG_CI=0"
    elif is_video:
        if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
            return jsonify({"ok": False, "error": "Cloud-Datei (erst lokal laden)"}), 423
        raw_fn = urllib.parse.quote(os.path.basename(path))
        stream_url = f"http://{local_ip}:5005/api/media/{raw_fn}?path={q_path}{cloud_q}"
        vid_mime = video_mimes[ext]
        try:
            stream_size_bytes = os.path.getsize(path)
        except Exception:
            stream_size_bytes = 0
        try:
            _, stream_dur_sec = _probe_audio_chapters_and_duration(path)
        except Exception:
            stream_dur_sec = 0.0
    else:
        rotate_covers = bool(data.get("rotate_covers", True))
        raw_sec = data.get("cover_rotate_sec")
        try:
            cover_sec = max(3, min(120, int(round(float(raw_sec))))) if raw_sec is not None else file_service.get_cover_rotate_sec()
        except Exception:
            cover_sec = file_service.get_cover_rotate_sec()
        mp4_path, status = _build_airplay_tv_mp4(path, allow_cloud=allow_cloud, rotate_covers=rotate_covers, cover_sec=cover_sec)
        if _dlna_play_superseded(dev_id, play_gen):
            m = _dlna_get_master(dev_id)
            return jsonify({"ok": False, "superseded": True, "master_client_id": m.get("client_id", ""), "master_client_name": m.get("client_name", ""), "error": "Durch neueren Titel ersetzt"}), 409
        if status == 423:
            return jsonify({"ok": False, "error": "Cloud-Datei (erst lokal laden)"}), 423
        if status != 200 or not mp4_path:
            return jsonify({"ok": False, "error": "TV-Cover-Stream konnte nicht erzeugt werden"}), 500
        safe_fn = urllib.parse.quote(clean_title + ".mp4")
        rot_q = f"&rotate=1&sec={cover_sec}" if rotate_covers else "&rotate=0"
        stream_url = f"http://{local_ip}:5005/api/airplay-tv/{safe_fn}?path={q_path}{cloud_q}{rot_q}"
        vid_mime = "video/mp4"
        try:
            stream_size_bytes = os.path.getsize(mp4_path)
        except Exception:
            stream_size_bytes = 0
        try:
            _, stream_dur_sec = _probe_audio_chapters_and_duration(path)
        except Exception:
            stream_dur_sec = 0.0

    didl = _build_dlna_didl(
        clean_title, upnp_class, vid_mime, proto_extra, stream_url,
        size_bytes=stream_size_bytes, dur_sec=stream_dur_sec,
    )
    _DLNA_SEEK_OFFSET[dev_id] = 0.0
    if not is_image:
        _DLNA_FULL_DUR[dev_id] = float(stream_dur_sec or 0.0)
        _DLNA_LAST_STREAM[dev_id] = {
            "url": stream_url, "title": clean_title, "mime": vid_mime,
            "upnp_class": upnp_class, "dur": float(stream_dur_sec or 0.0),
            "src_path": path if is_video else mp4_path,
        }
    else:
        _DLNA_FULL_DUR.pop(dev_id, None)
        _DLNA_LAST_STREAM.pop(dev_id, None)

    if not (is_image and skip_stop):
        _dlna_soap_call(dev["av_control"], dev["av_type"], "Stop", "<InstanceID>0</InstanceID>", timeout=2.5)
    ok_uri, res_uri = _dlna_soap_call(
        dev["av_control"],
        dev["av_type"],
        "SetAVTransportURI",
        f"<InstanceID>0</InstanceID><CurrentURI>{xml_escape(stream_url)}</CurrentURI>"
        f"<CurrentURIMetaData>{xml_escape(didl)}</CurrentURIMetaData>",
        timeout=5.0,
    )
    if not ok_uri:
        time.sleep(0.5)
        ok_uri, res_uri = _dlna_soap_call(
            dev["av_control"],
            dev["av_type"],
            "SetAVTransportURI",
            f"<InstanceID>0</InstanceID><CurrentURI>{xml_escape(stream_url)}</CurrentURI>"
            f"<CurrentURIMetaData>{xml_escape(didl)}</CurrentURIMetaData>",
            timeout=5.0,
        )
    if not ok_uri:
        return jsonify({"ok": False, "error": f"SetAVTransportURI fehlgeschlagen: {res_uri}"}), 502

    ok_play, res_play = _dlna_soap_call(
        dev["av_control"],
        dev["av_type"],
        "Play",
        "<InstanceID>0</InstanceID><Speed>1</Speed>",
        timeout=5.0,
    )
    if not ok_play:
        return jsonify({"ok": False, "error": f"Play fehlgeschlagen: {res_play}"}), 502

    if not is_image and seek_sec > 2.0:
        time.sleep(0.45)
        _dlna_soap_call(
            dev["av_control"],
            dev["av_type"],
            "Seek",
            f"<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>{_dlna_sec_to_hms(seek_sec)}</Target>",
            timeout=3.0,
        )

    return jsonify({"ok": True, "device_name": dev["name"], "stream_url": stream_url})


@app.route("/api/dlna/control", methods=["POST"])
def api_dlna_control():
    data = request.get_json(silent=True) or {}
    dev_id = (data.get("device_id") or "").strip()
    action = (data.get("action") or "").strip().lower()
    client_id = (data.get("client_id") or "").strip()
    dev = _dlna_get_device(dev_id)
    if not dev:
        return jsonify({"ok": False, "error": "Gerät nicht gefunden"}), 404

    is_foreign, master = _dlna_is_foreign_client(dev_id, client_id)
    if is_foreign:
        m_name = master.get("client_name") or "einem anderen Gerät"
        return jsonify({
            "ok": False,
            "takeover": True,
            "master_client_id": master.get("client_id", ""),
            "master_client_name": m_name,
            "error": f"Wiedergabe wurde von {m_name} übernommen.",
        }), 409

    if action == "stop":
        _dlna_clear_master(dev_id, client_id)
        _DLNA_SEEK_OFFSET.pop(dev_id, None)
        _DLNA_FULL_DUR.pop(dev_id, None)
        _DLNA_LAST_STREAM.pop(dev_id, None)

    if dev.get("protocol") == "airplay":
        try:
            sess = _atv_get_session(dev)
            sec_val = float(data.get("seconds") if data.get("seconds") is not None else (data.get("value") or 0))
            ok = _atv_run(sess.control(action, seconds=sec_val), timeout=10.0)
            return jsonify({"ok": bool(ok), "error": "" if ok else "Aktion fehlgeschlagen"})
        except Exception as e:
            return jsonify({"ok": False, "error": str(e)}), 502

    if dev.get("protocol") == "cast":
        try:
            sess = _cast_get_session(dev)
            ok = sess.control(action, seconds=float(data.get("seconds") or 0), volume=int(data.get("volume") or 0))
            return jsonify({"ok": bool(ok), "error": "" if ok else "Aktion fehlgeschlagen"})
        except Exception as e:
            return jsonify({"ok": False, "error": str(e)}), 502

    if action == "pause":
        ok, res = _dlna_soap_call(dev["av_control"], dev["av_type"], "Pause", "<InstanceID>0</InstanceID>")
    elif action == "play":
        ok, res = _dlna_soap_call(dev["av_control"], dev["av_type"], "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>")
    elif action == "stop":
        _stop_photo_live_channel(dev_id)
        ok, res = _dlna_soap_call(dev["av_control"], dev["av_type"], "Stop", "<InstanceID>0</InstanceID>")
    elif action == "seek":
        sec = max(0.0, float(data.get("seconds") or 0))
        cur_off = float(_DLNA_SEEK_OFFSET.get(dev_id, 0.0) or 0.0)
        rel_target_hms = _dlna_sec_to_hms(max(0.0, sec - cur_off))
        ok, res = _dlna_soap_call(
            dev["av_control"],
            dev["av_type"],
            "Seek",
            f"<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>{rel_target_hms}</Target>",
        )
        print(f"[DLNA Seek] dev={dev.get('name')} target={sec:.1f}s offset={cur_off:.1f}s ok={ok} res={str(res)[:160]}")

        def _read_rel():
            ok_p, p_xml = _dlna_soap_call(dev["av_control"], dev["av_type"], "GetPositionInfo", "<InstanceID>0</InstanceID>", timeout=1.5)
            if not ok_p or p_xml is None or isinstance(p_xml, str):
                return None
            for el in p_xml.iter():
                if el.tag.endswith("}RelTime") or el.tag == "RelTime":
                    return _dlna_hms_to_sec((el.text or "").strip())
            return None

        seek_applied = False
        if ok:
            deadline = time.time() + 1.2
            while time.time() < deadline:
                time.sleep(0.3)
                rel_now = _read_rel()
                if rel_now is not None and abs((rel_now + cur_off) - sec) <= 6.0:
                    seek_applied = True
                    break

        # Samsung-Spezialaktion X_DLNA_REL_TIME testen, falls REL_TIME ignoriert wurde
        if not seek_applied:
            ok_x, res_x = _dlna_soap_call(
                dev["av_control"],
                dev["av_type"],
                "Seek",
                f"<InstanceID>0</InstanceID><Unit>X_DLNA_REL_TIME</Unit><Target>{rel_target_hms}</Target>",
            )
            if ok_x:
                deadline_x = time.time() + 0.9
                while time.time() < deadline_x:
                    time.sleep(0.3)
                    rel_now = _read_rel()
                    if rel_now is not None and abs((rel_now + cur_off) - sec) <= 6.0:
                        seek_applied = True
                        ok = True
                        break

        if not seek_applied and dev_id in _DLNA_LAST_STREAM:
            from xml.sax.saxutils import escape as _xml_esc
            info = _DLNA_LAST_STREAM[dev_id]
            base_url = re.sub(r"[&?]ss=[^&]*", "", info["url"])
            sep = "&" if "?" in base_url else "?"
            ss_int = int(round(sec))
            ss_url = f"{base_url}{sep}ss={ss_int}"
            ss_size = 0
            if info.get("src_path"):
                built_seek = _build_seek_mp4(info["src_path"], sec)
                if built_seek and os.path.isfile(built_seek):
                    try:
                        ss_size = os.path.getsize(built_seek)
                    except Exception:
                        ss_size = 0
            ss_didl = _build_dlna_didl(
                info["title"], info["upnp_class"], info["mime"],
                _DLNA_SEEK_FEATURES, ss_url, size_bytes=ss_size, dur_sec=max(0.0, float(info.get("dur", 0.0)) - sec),
            )
            ok_u, res_u = _dlna_soap_call(
                dev["av_control"], dev["av_type"], "SetAVTransportURI",
                f"<InstanceID>0</InstanceID><CurrentURI>{_xml_esc(ss_url)}</CurrentURI>"
                f"<CurrentURIMetaData>{_xml_esc(ss_didl)}</CurrentURIMetaData>",
                timeout=4.0,
            )
            if ok_u:
                ok_pl, _ = _dlna_soap_call(dev["av_control"], dev["av_type"], "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>", timeout=4.0)
                if ok_pl:
                    _DLNA_SEEK_OFFSET[dev_id] = sec
                    return jsonify({"ok": True, "mode": "restart_at", "error": ""})
            return jsonify({"ok": False, "error": f"Seek-Fallback fehlgeschlagen: {res_u}"})

        return jsonify({"ok": bool(ok), "mode": "seek" if seek_applied else "unverified", "error": "" if ok else str(res)})
    elif action == "volume":
        if not dev.get("rc_control"):
            return jsonify({"ok": False, "error": "Lautstärke nicht unterstützt"}), 400
        vol = max(0, min(100, int(data.get("volume") or 0)))
        ok, res = _dlna_soap_call(
            dev["rc_control"],
            dev["rc_type"],
            "SetVolume",
            f"<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>{vol}</DesiredVolume>",
        )
    else:
        return jsonify({"ok": False, "error": "Unbekannte Aktion"}), 400

    return jsonify({"ok": bool(ok), "error": "" if ok else str(res)})


@app.route("/api/dlna/status", methods=["GET"])
def api_dlna_status():
    dev_id = (request.args.get("device_id") or "").strip()
    client_id = (request.args.get("client_id") or "").strip()
    dev = _dlna_get_device(dev_id)
    if not dev:
        return jsonify({"ok": False, "error": "Gerät nicht gefunden"}), 404

    is_foreign, master = _dlna_is_foreign_client(dev_id, client_id)
    if is_foreign:
        m_name = master.get("client_name") or "einem anderen Gerät"
        return jsonify({
            "ok": True,
            "takeover": True,
            "master_client_id": master.get("client_id", ""),
            "master_client_name": m_name,
            "state": "STOPPED",
            "position": 0,
            "duration": 0,
        })

    master_meta = {
        "takeover": False,
        "master_client_id": master.get("client_id", ""),
        "master_client_name": master.get("client_name", ""),
    }

    if dev.get("protocol") == "airplay":
        try:
            sess = _atv_get_session(dev)
            st = _atv_run(sess.get_status(), timeout=6.0)
            if isinstance(st, dict):
                st.update(master_meta)
            return jsonify(st)
        except Exception as e:
            return jsonify({"ok": False, "error": str(e)}), 502

    if dev.get("protocol") == "cast":
        try:
            sess = _cast_get_session(dev)
            st = sess.get_status()
            if isinstance(st, dict):
                st.update(master_meta)
            return jsonify(st)
        except Exception as e:
            return jsonify({"ok": False, "error": str(e)}), 502

    def _find_tag_text(root, tag_name):
        if root is None or isinstance(root, str):
            return ""
        for el in root.iter():
            if el.tag.endswith("}" + tag_name) or el.tag == tag_name:
                return (el.text or "").strip()
        return ""

    ok_t, t_xml = _dlna_soap_call(dev["av_control"], dev["av_type"], "GetTransportInfo", "<InstanceID>0</InstanceID>", timeout=2.5)
    ok_p, p_xml = _dlna_soap_call(dev["av_control"], dev["av_type"], "GetPositionInfo", "<InstanceID>0</InstanceID>", timeout=2.5)
    state_txt = _find_tag_text(t_xml, "CurrentTransportState") if ok_t else "UNKNOWN"
    raw_rel_sec = _dlna_hms_to_sec(_find_tag_text(p_xml, "RelTime")) if ok_p else 0
    raw_dur_sec = _dlna_hms_to_sec(_find_tag_text(p_xml, "TrackDuration")) if ok_p else 0
    offset_sec = float(_DLNA_SEEK_OFFSET.get(dev_id, 0.0) or 0.0)
    rel_sec = int(round(raw_rel_sec + offset_sec))
    full_dur = float(_DLNA_FULL_DUR.get(dev_id, 0.0) or 0.0)
    dur_sec = int(round(full_dur)) if full_dur > 0.5 else raw_dur_sec
    vol_val = None
    if dev.get("rc_control"):
        ok_v, v_xml = _dlna_soap_call(
            dev["rc_control"],
            dev["rc_type"],
            "GetVolume",
            "<InstanceID>0</InstanceID><Channel>Master</Channel>",
            timeout=2.0,
        )
        if ok_v:
            vt = _find_tag_text(v_xml, "CurrentVolume")
            if vt.isdigit():
                vol_val = int(vt)

    return jsonify({
        "ok": bool(ok_t or ok_p),
        "state": state_txt,
        "position": rel_sec,
        "duration": dur_sec,
        "volume": vol_val,
        **master_meta,
    })


# ============================================================================
# COVER-SUCHE & ZUWEISUNG (iTunes DE/US + Deezer Cover-API + lokale Dateiauswahl + Einbetten)
# ============================================================================
def _clean_cover_query_text(raw: str) -> str:
    import re
    s = (raw or "").strip()
    s = re.sub(r"[_]+", " ", s)
    s = re.sub(r"^\s*(?:v\.?a\.?|various\s+artists)\b[\s\-–:]*", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\bweek\s+of\s+\d{1,2}[\-./\s]\d{1,2}[\-./\s]\d{2,4}\b", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"\b\d{1,2}[\-./]\d{1,2}[\-./](?:19|20)\d{2}\b", " ", s)
    s = re.sub(r"\b(?:feat|ft|featuring|vs)\.?(?=\s|$)", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"[.,;:|/\\]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


@app.route("/api/cover-search", methods=["GET"])
def api_cover_search():
    import json
    import re
    import urllib.parse
    import urllib.request

    raw_q = (request.args.get("q") or "").strip()
    artist_raw = (request.args.get("artist") or "").strip()
    title_raw = (request.args.get("title") or request.args.get("album") or "").strip()
    is_dir = (request.args.get("is_dir") or "").lower() in ("1", "true", "yes")
    media_mode = (request.args.get("media") or "music").strip().lower()
    artist_clean = _clean_cover_query_text(artist_raw)
    title_clean = _clean_cover_query_text(title_raw)
    if artist_clean and title_clean:
        a_comp = re.sub(r"[^a-z0-9äöüß]+", "", artist_clean.lower())
        if len(a_comp) >= 3:
            m_pref = re.match(r"^\s*([A-Za-z0-9ÄÖÜäöüß./& ]+?)\s*[-_:]\s*(.+)$", title_raw.strip())
            if m_pref:
                p_comp = re.sub(r"[^a-z0-9äöüß]+", "", m_pref.group(1).lower())
                if p_comp == a_comp:
                    title_clean = _clean_cover_query_text(m_pref.group(2)) or title_clean
            else:
                m_sp = re.match(r"^\s*([A-Za-z0-9ÄÖÜäöüß]+)\s+(.+)$", title_clean)
                if m_sp and re.sub(r"[^a-z0-9äöüß]+", "", m_sp.group(1).lower()) == a_comp:
                    title_clean = m_sp.group(2).strip()
    artist_filter = artist_clean.lower()
    if artist_clean or title_clean:
        q = f"{artist_clean} {title_clean}".strip()
    else:
        q = _clean_cover_query_text(raw_q) or raw_q
    if not q:
        return jsonify({"ok": True, "results": [], "artist_not_found": False})

    if media_mode == "video":
        vid_results = []
        seen_v = set()

        def _add_vid(url_hi: str, thumb: str, title: str, sub: str):
            if not url_hi or url_hi in seen_v:
                return
            seen_v.add(url_hi)
            vid_results.append({
                "url": url_hi,
                "thumb": thumb or url_hi,
                "artist": sub,
                "title": title,
                "album": sub,
            })

        # 1) TVmaze (offizielle Serien-Poster in Original-HD)
        try:
            u_tv = "https://api.tvmaze.com/search/shows?q=" + urllib.parse.quote(q)
            req = urllib.request.Request(u_tv, headers={"User-Agent": "Datei-Suchmaschine-Pro/1.9"})
            with urllib.request.urlopen(req, timeout=7) as resp:
                tv_data = json.loads(resp.read().decode("utf-8", "replace"))
            for item in (tv_data or [])[:8]:
                sh = item.get("show") or {}
                im = sh.get("image") or {}
                orig = (im.get("original") or "").strip()
                med = (im.get("medium") or orig).strip()
                if orig:
                    yr = (sh.get("premiered") or "")[:4]
                    sub = f"Serie{(' · ' + yr) if yr else ''}"
                    _add_vid(orig, med, (sh.get("name") or q).strip(), sub)
        except Exception:
            pass

        # 2) Apple iTunes TV-Serien & Filme (DE + US)
        for m_type, ent, label_prefix in (("tvShow", "tvSeason", "TV-Serie"), ("movie", "movie", "Film")):
            for ctry in ("DE", "US"):
                if len(vid_results) >= 14:
                    break
                try:
                    u_it = (
                        "https://itunes.apple.com/search?term="
                        + urllib.parse.quote(q)
                        + f"&country={ctry}&media={m_type}&entity={ent}&limit=6"
                    )
                    req = urllib.request.Request(u_it, headers={"User-Agent": "Datei-Suchmaschine-Pro/1.9"})
                    with urllib.request.urlopen(req, timeout=6) as resp:
                        d_it = json.loads(resp.read().decode("utf-8", "replace"))
                    for it in d_it.get("results") or []:
                        art100 = (it.get("artworkUrl100") or "").strip()
                        if not art100:
                            continue
                        art600 = art100.replace("100x100bb", "600x600bb")
                        title = (it.get("trackName") or it.get("collectionName") or "").strip()
                        yr = (it.get("releaseDate") or "")[:4]
                        _add_vid(art600, art100.replace("100x100bb", "300x300bb"), title, f"{label_prefix}{(' · ' + yr) if yr else ''}")
                except Exception:
                    pass

        return jsonify({"ok": True, "query": q, "results": vid_results[:16]})

    filler_words = {
        "the", "of", "and", "der", "die", "das", "und", "von", "mit", "für", "for", "with", "from",
        "best", "ultimate", "collection", "greatest", "hits", "very", "edition", "deluxe", "remaster",
        "remastered", "version", "mix", "remix", "radio", "edit", "original", "vol", "volume",
        "part", "disc", "cd", "va", "various", "artists", "all", "new", "super", "mega", "week", "us",
        "digital", "theme", "intro", "outro", "cover", "synth", "bonus", "track", "single",
        "official", "audio", "video", "instrumental", "extended", "club", "dance", "music",
        "song", "album", "128kbit", "320kbit", "aac", "mp3", "flac",
    }
    all_tokens = [w.lower() for w in re.findall(r"[A-Za-z0-9ÄÖÜäöüß]+", q) if len(w) >= 2]
    core_tokens = [w for w in all_tokens if w not in filler_words and not re.fullmatch(r"(?:19|20)\d{2}", w)]
    if not core_tokens:
        core_tokens = all_tokens[:]
    title_all_tokens = [w.lower() for w in re.findall(r"[A-Za-z0-9ÄÖÜäöüß]+", title_clean) if len(w) >= 2]
    title_core_tokens = [w for w in title_all_tokens if w not in filler_words and not re.fullmatch(r"(?:19|20)\d{2}", w)]
    if not title_core_tokens:
        title_core_tokens = title_all_tokens[:]
    year_tokens = [w for w in all_tokens if re.fullmatch(r"(?:19|20)\d{2}", w)]

    results = []
    seen_urls = set()
    seen_meta = set()

    def _add_result(url_hi: str, thumb: str, artist: str, title: str, album: str, custom_art: bool = True):
        if not url_hi or url_hi in seen_urls:
            return
        meta_key = (artist.lower(), title.lower(), album.lower())
        if artist and title and meta_key in seen_meta:
            return
        seen_urls.add(url_hi)
        if artist and title:
            seen_meta.add(meta_key)
        results.append({
            "url": url_hi,
            "thumb": thumb or url_hi,
            "artist": artist,
            "title": title,
            "album": album,
            "_custom_art": 1 if custom_art else 0,
        })

    def _query_itunes(term: str, entity: str, limit: int, country: str = "DE", attribute: str = ""):
        url = (
            "https://itunes.apple.com/search?term="
            + urllib.parse.quote(term)
            + f"&country={country}&entity={entity}&limit={limit}"
            + (f"&attribute={urllib.parse.quote(attribute)}" if attribute else "")
        )
        req = urllib.request.Request(url, headers={"User-Agent": "Datei-Suchmaschine-Pro/1.9"})
        with urllib.request.urlopen(req, timeout=7) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        for item in data.get("results") or []:
            art100 = (item.get("artworkUrl100") or "").strip()
            if not art100:
                continue
            art600 = art100.replace("100x100bb", "600x600bb")
            _add_result(
                art600,
                art100.replace("100x100bb", "300x300bb"),
                (item.get("artistName") or "").strip(),
                (item.get("trackName") or item.get("collectionName") or "").strip(),
                (item.get("collectionName") or "").strip(),
            )

    def _query_deezer(term: str, limit: int = 8, mode: str = "track"):
        ep = "search/playlist" if mode == "playlist" else ("search/album" if mode == "album" else "search")
        url = f"https://api.deezer.com/{ep}?q=" + urllib.parse.quote(term) + f"&limit={limit}"
        req = urllib.request.Request(url, headers={"User-Agent": "Datei-Suchmaschine-Pro/1.9"})
        with urllib.request.urlopen(req, timeout=7) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        for item in data.get("data") or []:
            if mode == "playlist":
                cov_xl = (item.get("picture_xl") or item.get("picture_big") or "").strip()
                cov_med = (item.get("picture_medium") or item.get("picture_big") or cov_xl).strip()
                if not cov_xl:
                    continue
                is_custom = "/images/playlist/" in cov_xl
                usr = (item.get("user") or {}).get("name") or "Playlist"
                title = (item.get("title") or "").strip()
                _add_result(cov_xl, cov_med, usr, title, title, custom_art=is_custom)
                continue
            if mode == "album":
                alb = item
                art = item.get("artist") or {}
                title = (item.get("title") or "").strip()
            else:
                alb = item.get("album") or {}
                art = item.get("artist") or {}
                title = (item.get("title") or alb.get("title") or "").strip()
            cov_xl = (alb.get("cover_xl") or alb.get("cover_big") or "").strip()
            cov_med = (alb.get("cover_medium") or alb.get("cover_big") or cov_xl).strip()
            if not cov_xl:
                continue
            _add_result(
                cov_xl,
                cov_med,
                (art.get("name") or "").strip(),
                title,
                (alb.get("title") or "").strip(),
            )

    def _artist_matches(item_artist: str, want: str) -> int:
        ia = (item_artist or "").strip().lower()
        if not want or not ia:
            return 0
        if ia == want:
            return 3
        ia_comp = re.sub(r"[^a-z0-9äöüß]+", "", ia)
        want_comp = re.sub(r"[^a-z0-9äöüß]+", "", want)
        if want_comp and len(want_comp) >= 3 and ia_comp == want_comp:
            return 3
        # z. B. "Prince & The Revolution", "Prince and The New Power Generation"
        if re.match(r"^" + re.escape(want) + r"(?:\s*(?:&|and|feat\.?|ft\.?|,|\+)|$)", ia):
            return 2
        want_words = [w for w in re.findall(r"[A-Za-z0-9ÄÖÜäöüß]+", want) if len(w) >= 2]
        if len(want_words) >= 2:
            if all(re.search(r"\b" + re.escape(w) + r"\b", ia) for w in want_words):
                return 2
            return 0
        if len(want) >= 4 and re.search(r"\b" + re.escape(want) + r"\b", ia):
            return 1
        return 0

    def _query_musicbrainz_caa(artist_str: str, title_str: str):
        import concurrent.futures
        mb_ua = "Datei-Suchmaschine-Pro/2.0 (https://github.com/charlywyss-beep/Datei-Suchmaschine)"
        a_s = (artist_str or "").strip().replace('"', "")
        t_s = (title_str or "").strip().replace('"', "")
        if not a_s and not t_s:
            return
        a_terms = []
        if a_s:
            a_terms.append(f'"{a_s}"')
            parts_a = a_s.split()
            if len(parts_a) == 2 and all(len(x) <= 3 for x in parts_a):
                a_terms.append(f'"{parts_a[0]}/{parts_a[1]}"')
            if "/" in a_s:
                a_terms.append(f'"{a_s.replace("/", " ")}"')
        a_expr = " OR ".join(dict.fromkeys(a_terms))
        if a_expr and t_s:
            mb_q = f'artist:({a_expr}) AND release:"{t_s}"'
        elif t_s:
            mb_q = f'release:"{t_s}"'
        else:
            mb_q = f'artist:({a_expr})'
        mb_url = "https://musicbrainz.org/ws/2/release/?query=" + urllib.parse.quote(mb_q) + "&fmt=json&limit=8"
        mb_data = None
        for attempt in range(2):
            try:
                req = urllib.request.Request(mb_url, headers={"User-Agent": mb_ua})
                with urllib.request.urlopen(req, timeout=6) as resp:
                    mb_data = json.loads(resp.read().decode("utf-8", "replace"))
                break
            except Exception as e:
                if attempt == 0 and "503" in str(e):
                    time.sleep(0.65)
                    continue
                return
        rels = (mb_data or {}).get("releases") or []
        if not rels:
            return
        cands = []
        for rel in rels:
            mbid = (rel.get("id") or "").strip()
            if not mbid:
                continue
            r_title = (rel.get("title") or "").strip()
            ac = rel.get("artist-credit") or []
            r_artist = ""
            if ac and isinstance(ac[0], dict):
                r_artist = (ac[0].get("name") or (ac[0].get("artist") or {}).get("name") or "").strip()
            if artist_filter and _artist_matches(r_artist, artist_filter) == 0:
                continue
            if title_core_tokens and not any(tok in r_title.lower() for tok in title_core_tokens):
                continue
            has_art = bool((rel.get("cover-art-archive") or {}).get("artwork"))
            cands.append((0 if has_art else 1, mbid, r_artist, r_title))
        cands.sort(key=lambda x: x[0])
        picked = cands[:4]
        if not picked:
            return

        def _fetch_caa(item):
            _, mbid, r_artist, r_title = item
            try:
                req = urllib.request.Request(f"https://coverartarchive.org/release/{mbid}", headers={"User-Agent": mb_ua})
                with urllib.request.urlopen(req, timeout=6) as resp:
                    caa = json.loads(resp.read().decode("utf-8", "replace"))
                out_imgs = []
                for im in (caa.get("images") or []):
                    if not isinstance(im, dict):
                        continue
                    types = [str(t).lower() for t in (im.get("types") or [])]
                    is_front = bool(im.get("front")) or ("front" in types)
                    if not is_front and len(out_imgs) >= 2:
                        continue
                    thumbs = im.get("thumbnails") or {}
                    hi = (thumbs.get("1200") or im.get("image") or thumbs.get("500") or "").strip()
                    th = (thumbs.get("500") or thumbs.get("250") or hi).strip()
                    if hi:
                        lbl_tag = "Single / Cover Art Archive" if is_front else "Cover Art Archive"
                        out_imgs.append((hi, th, r_artist or artist_clean, r_title or title_clean, f"{r_title or title_clean} ({lbl_tag})"))
                    if len(out_imgs) >= 3:
                        break
                return out_imgs
            except Exception:
                return []

        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
            for batch in ex.map(_fetch_caa, picked):
                for hi, th, ra, rt, ralb in batch:
                    _add_result(hi, th, ra, rt, ralb, custom_art=True)

    def _filter_relevant(items: list):
        if not items:
            return [], False
        if not core_tokens:
            return items, False
        scored = []
        title_phrase = title_clean.lower().strip()
        for idx_orig, it in enumerate(items):
            hay = f"{it.get('artist', '')} {it.get('title', '')} {it.get('album', '')}".lower()
            ta_hay = f"{it.get('title', '')} {it.get('album', '')}".lower()
            core_hits = sum(1 for tok in core_tokens if tok in hay)
            title_hits = sum(1 for tok in title_core_tokens if tok in ta_hay)
            phrase_hit = 1 if (len(title_phrase) >= 4 and title_phrase in ta_hay) else 0
            a_match = _artist_matches(it.get("artist") or "", artist_filter) if artist_filter else (1 if core_tokens[0] in (it.get("artist") or "").lower() else 0)
            if core_hits == 0 and a_match == 0 and phrase_hit == 0:
                continue
            all_hits = sum(1 for tok in all_tokens if tok in hay)
            year_hit = sum(1 for y in year_tokens if y in hay)
            lead_hit = 1 if core_tokens[0] in hay else 0
            custom_art = it.get("_custom_art", 1)
            scored.append(((-a_match, -phrase_hit, -title_hits, -core_hits, -custom_art, -lead_hit, -year_hit, -all_hits, idx_orig), it))
        scored.sort(key=lambda x: x[0])

        if artist_filter:
            if title_core_tokens:
                # Wenn Künstler UND Titel angegeben sind: NUR Treffer zeigen, die auch zum Titel/Album passen (nie fremde Songs wie "Ride On" bei "Realize"!)
                artist_and_title = [it for sc, it in scored if (-sc[0]) >= 1 and ((-sc[1]) >= 1 or (-sc[2]) >= 1)]
                if artist_and_title:
                    return artist_and_title, False
                if len(title_phrase) >= 4:
                    exact_title = [it for sc, it in scored if (-sc[1]) >= 1]
                    if exact_title:
                        return exact_title[:8], True
                return [], True
            exact_artist = [it for sc, it in scored if (-sc[0]) >= 2]
            if exact_artist:
                return exact_artist, False
            any_artist = [it for sc, it in scored if (-sc[0]) >= 1]
            if any_artist:
                return any_artist, False
            return [], True

        if len(core_tokens) >= 2 and scored and (-scored[0][0][3]) >= 2:
            strong = [it for sc, it in scored if (-sc[3]) >= 2]
            if len(strong) >= 2:
                return strong, False
        return [it for _, it in scored], False

    last_err = None
    primary_entity = "album" if (is_dir or (artist_clean and not title_clean)) else "song"
    secondary_entity = "song" if primary_entity == "album" else "album"
    dz_mode = "album" if primary_entity == "album" else "track"
    clean_core_q = " ".join(core_tokens[:4]) if core_tokens else q

    # 1) Apple iTunes DE (bei reinem Künstler-Filter direkt attribute=artistTerm nutzen!)
    try:
        if artist_clean and not title_clean:
            _query_itunes(artist_clean, "album", 10, "DE", attribute="artistTerm")
            _query_itunes(artist_clean, "song", 6, "DE", attribute="artistTerm")
        else:
            _query_itunes(q, primary_entity, 10, "DE")
            rel_now, _ = _filter_relevant(results)
            if len(rel_now) < 6:
                _query_itunes(q, secondary_entity, 6, "DE")
    except Exception as e:
        last_err = e

    # 2) Deezer 1000x1000 HD (mit strukturierter artist/track/album-Syntax wenn Künstler angegeben!)
    try:
        if artist_clean and title_clean:
            dz_field = "album" if is_dir else "track"
            _query_deezer(f'artist:"{artist_clean}" {dz_field}:"{title_clean}"', 8, mode=dz_mode)
        elif artist_clean:
            _query_deezer(f'artist:"{artist_clean}"', 8, mode="album")
            _query_deezer(f'artist:"{artist_clean}"', 6, mode="track")
        _query_deezer(q, 8, mode=dz_mode)
        if is_dir:
            _query_deezer(clean_core_q, 8, mode="playlist")
    except Exception as e:
        last_err = last_err or e

    # 2b) MusicBrainz + Cover Art Archive (1200x1200 HD Single-/Promo-/Maxi-Cover, die es bei iTunes/Deezer oft nicht gibt!)
    try:
        _query_musicbrainz_caa(artist_clean, title_clean)
    except Exception as e:
        last_err = last_err or e

    # 3) Apple iTunes US Fallback
    rel_now, _ = _filter_relevant(results)
    if len(rel_now) < 6:
        try:
            if artist_clean and not title_clean:
                _query_itunes(artist_clean, "album", 8, "US", attribute="artistTerm")
            else:
                _query_itunes(q, primary_entity, 8, "US")
        except Exception as e:
            last_err = last_err or e

    # 4) Smarter Kurz-Fallback mit den Kernwörtern (nur wenn kein strikter Künstler-Filter fehlgeschlagen ist)
    relevant, artist_not_found = _filter_relevant(results)
    if len(relevant) < 2 and len(core_tokens) >= 2 and not artist_filter:
        fallback_terms = []
        if len(core_tokens) >= 3:
            fallback_terms.append(" ".join(core_tokens[:3]))
        if year_tokens:
            fallback_terms.append(f"{' '.join(core_tokens[:2])} {year_tokens[0]}")
        fallback_terms.append(" ".join(core_tokens[:2]))
        if len(core_tokens) >= 3:
            fallback_terms.append(f"{core_tokens[0]} {' '.join(core_tokens[-2:])}")
        for ft in fallback_terms:
            if not ft or ft.lower() == q.lower():
                continue
            try:
                _query_itunes(ft, primary_entity, 8, "DE")
                _query_deezer(ft, 6, mode=dz_mode)
                if is_dir:
                    _query_deezer(ft, 6, mode="playlist")
            except Exception as e:
                last_err = last_err or e
            relevant, artist_not_found = _filter_relevant(results)
            if len(relevant) >= 4:
                break

    if not relevant and not artist_not_found and last_err is not None:
        return jsonify({"ok": False, "error": f"Cover-Suche fehlgeschlagen: {last_err}", "results": [], "artist_not_found": False}), 502

    out = [{k: v for k, v in it.items() if not k.startswith("_")} for it in relevant[:16]]
    return jsonify({"ok": True, "query": q, "results": out, "artist_not_found": artist_not_found})


def _embed_cover_into_audio_file(audio_path: str, cover_jpg: str) -> bool:
    """Bettet ein JPEG-Cover verlustfrei (-c:a copy) via FFmpeg in .mp3/.m4a/.mp4/.m4b ein."""
    import subprocess

    ext = os.path.splitext(audio_path)[1].lower()
    if ext not in {".mp3", ".m4a", ".mp4", ".m4b"}:
        return False
    ff_exe, _ = _find_ffmpeg_and_encoder()
    if not ff_exe:
        return False

    orig_size = os.path.getsize(audio_path)
    tmp_out = f"{audio_path}.dsm_cov_tmp_{os.getpid()}{ext}"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    cmd = [
        ff_exe, "-y", "-hide_banner", "-loglevel", "error",
        "-i", audio_path,
        "-i", cover_jpg,
        "-map", "0:a:0", "-map", "1:v:0",
        "-c:a", "copy", "-c:v", "copy",
        "-map_metadata", "0",
        "-disposition:v:0", "attached_pic",
    ]
    if ext == ".mp3":
        cmd += ["-id3v2_version", "3"]
    cmd.append(tmp_out)
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=20, creationflags=flags)
        if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) >= int(orig_size * 0.8):
            os.replace(tmp_out, audio_path)
            return True
    except Exception:
        pass
    finally:
        try:
            if os.path.isfile(tmp_out):
                os.remove(tmp_out)
        except Exception:
            pass
    return False


def _load_cover_pil_image(kind: str, payload):
    """Lädt eine Cover-Quelle ('url', 'file' oder 'bytes') als RGB-PIL-Image (inkl. AVIF/WebP/JFIF)."""
    import urllib.request
    from io import BytesIO
    from PIL import Image
    try:
        import PIL.AvifImagePlugin  # noqa: F401
    except Exception:
        pass

    if kind == "url":
        req = urllib.request.Request(payload, headers={"User-Agent": "Datei-Suchmaschine-Pro/2.0 (https://github.com/charlywyss-beep/Datei-Suchmaschine)"})
        raw = urllib.request.urlopen(req, timeout=10).read()
        return Image.open(BytesIO(raw)).convert("RGB")
    if kind == "file":
        with Image.open(payload) as raw_im:
            return raw_im.convert("RGB")
    if kind == "bytes":
        return Image.open(BytesIO(payload)).convert("RGB")
    raise ValueError(f"Unbekannte Cover-Quelle: {kind}")


def _save_cover_images_for_target(path: str, sources: list, embed_primary: bool = True, song_only: bool = False) -> dict:
    """Speichert 1-3 neue Cover-Bilder für Ordner oder einzelnen Song (bei Song-Modus ohne unnötige Ordner-JPGs)."""
    import hashlib
    import re
    import tempfile
    from io import BytesIO
    from PIL import Image

    is_dir = os.path.isdir(path)
    target_dir = path if is_dir else os.path.dirname(path)
    base_name = os.path.basename(path.rstrip("\\/")) if is_dir else os.path.splitext(os.path.basename(path))[0].strip()
    safe_base = re.sub(r'[<>:"/\\|?*]+', "_", base_name).strip(" .") or "Cover"

    def _next_free_cover_path(start_at: int = 1) -> str:
        if start_at <= 1:
            first = os.path.join(target_dir, f"{safe_base}.jpg")
            if not os.path.exists(first):
                return first
            start_at = 2
        for n in range(max(2, start_at), 50):
            cand = os.path.join(target_dir, f"{safe_base} - Cover {n}.jpg")
            if not os.path.exists(cand):
                return cand
        return os.path.join(target_dir, f"{safe_base} - Cover {int(time.time())}.jpg")

    if not is_dir and song_only:
        ext = os.path.splitext(path)[1].lower()
        can_embed = bool(
            embed_primary
            and ext in {".mp3", ".m4a", ".mp4", ".m4b"}
            and not file_service.is_cloud_placeholder_or_stream(path)
        )
        saved_files = []
        embedded = False
        for idx, src in enumerate(sources[:3], start=1):
            try:
                kind, payload = src
                if kind not in ("url", "file", "bytes"):
                    continue
                im = _load_cover_pil_image(kind, payload)
                if idx == 1 and can_embed:
                    tmp_jpg = os.path.join(target_dir, f".dsm_cov_embed_{os.getpid()}_{int(time.time() * 1000)}.jpg")
                    try:
                        im.save(tmp_jpg, format="JPEG", quality=93)
                    except Exception:
                        fd, tmp_jpg = tempfile.mkstemp(prefix="dsm_cov_", suffix=".jpg")
                        os.close(fd)
                        im.save(tmp_jpg, format="JPEG", quality=93)
                    try:
                        embedded = _embed_cover_into_audio_file(path, tmp_jpg)
                        if not embedded:
                            out_path = _next_free_cover_path(start_at=1)
                            im.save(out_path, format="JPEG", quality=93)
                            saved_files.append(out_path)
                    finally:
                        try:
                            if os.path.isfile(tmp_jpg):
                                os.remove(tmp_jpg)
                        except Exception:
                            pass
                else:
                    out_path = _next_free_cover_path(start_at=(2 if idx >= 2 and embedded else 1))
                    im.save(out_path, format="JPEG", quality=93)
                    saved_files.append(out_path)
            except Exception as e:
                if idx == 1:
                    return {"ok": False, "error": f"Cover konnte nicht verarbeitet werden: {e}"}

        applied_count = (1 if embedded else 0) + len(saved_files)
        if applied_count == 0:
            return {"ok": False, "error": "Keine gültige Bilddatei ausgewählt"}
        return {
            "ok": True,
            "count": applied_count,
            "saved_files": saved_files,
            "embedded": embedded,
            "song_only": True,
        }

    def _existing_dir_hashes() -> set:
        hs = set()
        for img_p in _list_dir_cover_images(target_dir):
            try:
                if file_service.is_cloud_placeholder_or_stream(img_p):
                    continue
                with open(img_p, "rb") as fh:
                    hs.add(hashlib.md5(fh.read()).hexdigest())
            except Exception:
                pass
        return hs

    # Wenn in der Audiodatei bereits ein eingebettetes Cover steckt und wir gleich ein neues Cover #1 einbetten,
    # sichern wir das bisherige eingebettete Cover zuerst im Ordner, damit es NICHT verloren geht!
    old_emb_data = None
    if not is_dir and embed_primary and not file_service.is_cloud_placeholder_or_stream(path):
        try:
            old_emb_data, _ = _extract_embedded_cover_bytes(path)
        except Exception:
            old_emb_data = None

    existing_hashes = _existing_dir_hashes()
    saved_files = []
    embedded = False
    embedded_count = 0
    for idx, src in enumerate(sources[:3], start=1):
        try:
            kind, payload = src
            if kind == "url":
                im = _load_cover_pil_image(kind, payload)
                out_path = _next_free_cover_path()
                im.save(out_path, format="JPEG", quality=93)
            elif kind == "file":
                # Falls der Benutzer eine bereits im Ziel-Ordner liegende Bilddatei gewählt hat, nicht doppelt anlegen
                same_dir = os.path.normcase(os.path.dirname(os.path.abspath(payload))) == os.path.normcase(os.path.abspath(target_dir))
                if same_dir and os.path.splitext(payload)[1].lower() in {".jpg", ".jpeg"} and os.path.splitext(os.path.basename(payload))[0].lower().startswith(safe_base.lower()):
                    out_path = payload
                else:
                    out_path = _next_free_cover_path()
                    im = _load_cover_pil_image(kind, payload)
                    im.save(out_path, format="JPEG", quality=93)
            elif kind == "bytes":
                im = _load_cover_pil_image(kind, payload)
                out_path = _next_free_cover_path()
                im.save(out_path, format="JPEG", quality=93)
            else:
                continue

            saved_files.append(out_path)
            try:
                with open(out_path, "rb") as fh:
                    existing_hashes.add(hashlib.md5(fh.read()).hexdigest())
            except Exception:
                pass

            if idx == 1 and not is_dir and embed_primary and not file_service.is_cloud_placeholder_or_stream(path):
                # Bisheriges eingebettetes Cover vor dem Überschreiben als Datei bewahren (falls noch nicht vorhanden)
                if old_emb_data:
                    old_h = hashlib.md5(old_emb_data).hexdigest()
                    if old_h not in existing_hashes:
                        try:
                            backup_path = _next_free_cover_path()
                            Image.open(BytesIO(old_emb_data)).convert("RGB").save(backup_path, format="JPEG", quality=93)
                            existing_hashes.add(old_h)
                        except Exception:
                            pass
                embedded = _embed_cover_into_audio_file(path, out_path)
                embedded_count = 1 if embedded else 0
            elif idx == 1 and is_dir and embed_primary:
                album_targets = [
                    p for p in _list_album_audio_files(target_dir)
                    if os.path.splitext(p)[1].lower() in _ALBUM_EDIT_COVER_EXTS
                    and not file_service.is_cloud_placeholder_or_stream(p)
                ]
                for ap in album_targets:
                    if _embed_cover_into_audio_file(ap, out_path):
                        embedded_count += 1
                embedded = embedded_count > 0
        except Exception as e:
            if idx == 1:
                return {"ok": False, "error": f"Cover konnte nicht verarbeitet werden: {e}"}

    if not saved_files:
        return {"ok": False, "error": "Keine gültige Bilddatei ausgewählt"}
    return {
        "ok": True,
        "count": len(saved_files),
        "saved_files": saved_files,
        "embedded": embedded,
        "embedded_count": embedded_count,
        "song_only": False,
    }


@app.route("/api/cover-assign", methods=["POST"])
def api_cover_assign():
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    urls = [str(u).strip() for u in (data.get("urls") or []) if str(u).strip().startswith(("http://", "https://"))][:3]
    embed_primary = bool(data.get("embed_primary", True))

    if not path or not os.path.exists(path):
        return jsonify({"ok": False, "error": "Zielpfad nicht gefunden"}), 404
    if not urls:
        return jsonify({"ok": False, "error": "Mindestens ein Cover auswählen"}), 400

    song_only = bool(data.get("song_only", not os.path.isdir(path)))
    res = _save_cover_images_for_target(path, [("url", u) for u in urls], embed_primary=embed_primary, song_only=song_only)
    return jsonify(res), (200 if res.get("ok") else 502)


@app.route("/api/cover-pick-local", methods=["POST"])
def api_cover_pick_local():
    """Öffnet den nativen Windows-Dateidialog direkt im Ordner des Titels und weist bis zu 3 lokale Bilder zu."""
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    embed_primary = bool(data.get("embed_primary", True))

    if not path or not os.path.exists(path):
        return jsonify({"ok": False, "error": "Zielpfad nicht gefunden"}), 404

    song_only = bool(data.get("song_only", not os.path.isdir(path)))
    target_dir = path if os.path.isdir(path) else os.path.dirname(path)
    picked = []
    webview_opened = False
    try:
        import webview
        wins = getattr(webview, "windows", None) or []
        if wins:
            dlg_type = getattr(getattr(webview, "FileDialog", None), "OPEN", getattr(webview, "OPEN_DIALOG", 10))
            kwargs = {
                "allow_multiple": True,
                "file_types": (
                    "Bilddateien (*.jpg;*.jpeg;*.png;*.webp;*.bmp;*.avif;*.jfif)",
                    "Alle Dateien (*.*)",
                ),
            }
            if target_dir and os.path.isdir(target_dir):
                kwargs["directory"] = target_dir
            res = wins[0].create_file_dialog(dlg_type, **kwargs)
            webview_opened = True
            if res:
                for p in res:
                    sp = os.path.normpath(str(p))
                    if os.path.isfile(sp):
                        picked.append(sp)
                    if len(picked) >= 3:
                        break
    except Exception:
        picked = []

    if not picked and not webview_opened:
        picked = file_service.browse_image_files_dialog(target_dir, max_files=3)

    if not picked:
        return jsonify({"ok": True, "cancelled": True, "count": 0})

    res = _save_cover_images_for_target(path, [("file", p) for p in picked[:3]], embed_primary=embed_primary, song_only=song_only)
    res["cancelled"] = False
    return jsonify(res), (200 if res.get("ok") else 400)


def _strip_embedded_cover_from_audio_file(audio_path: str) -> bool:
    """Entfernt ein eingebettetes Cover verlustfrei (-c:a copy) via FFmpeg aus .mp3/.m4a/.mp4/.m4b."""
    import subprocess

    ext = os.path.splitext(audio_path)[1].lower()
    if ext not in {".mp3", ".m4a", ".mp4", ".m4b"}:
        return False
    ff_exe, _ = _find_ffmpeg_and_encoder()
    if not ff_exe:
        return False

    tmp_out = f"{audio_path}.dsm_nocov_tmp_{os.getpid()}{ext}"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    cmd = [
        ff_exe, "-y", "-hide_banner", "-loglevel", "error",
        "-i", audio_path,
        "-map", "0:a:0",
        "-c:a", "copy",
        "-map_metadata", "0",
        tmp_out,
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=20, creationflags=flags)
        if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) >= 4096:
            os.replace(tmp_out, audio_path)
            return True
    except Exception:
        pass
    finally:
        try:
            if os.path.isfile(tmp_out):
                os.remove(tmp_out)
        except Exception:
            pass
    return False


@app.route("/api/cover-remove", methods=["POST"])
def api_cover_remove():
    """Entfernt ein zugewiesenes Cover (Bilddatei sicher in den Papierkorb oder eingebettetes Cover aus Datei)."""
    data = request.get_json(silent=True) or {}
    target_path = (data.get("target_path") or "").strip()
    file_path = (data.get("file_path") or "").strip()
    is_embedded = bool(data.get("is_embedded", False))

    if is_embedded:
        if target_path and os.path.isdir(target_path):
            candidates = [
                p for p in _list_album_audio_files(target_path)
                if os.path.splitext(p)[1].lower() in _ALBUM_EDIT_COVER_EXTS
                and not file_service.is_cloud_placeholder_or_stream(p)
            ]
            stripped = 0
            for p in candidates:
                if _strip_embedded_cover_from_audio_file(p):
                    stripped += 1
            if not candidates:
                return jsonify({"ok": False, "error": "Keine lokalen MP3/M4A-Dateien im Ordner gefunden"}), 400
            return jsonify({"ok": True, "removed": "embedded_album", "stripped": stripped, "total": len(candidates)})
        if not target_path or not os.path.isfile(target_path):
            return jsonify({"ok": False, "error": "Audiodatei nicht gefunden"}), 404
        if file_service.is_cloud_placeholder_or_stream(target_path):
            return jsonify({"ok": False, "error": "Datei liegt nur in der Cloud"}), 400
        ok = _strip_embedded_cover_from_audio_file(target_path)
        if not ok:
            return jsonify({"ok": False, "error": "Eingebettetes Cover konnte nicht entfernt werden (evtl. Datei gesperrt)"}), 500
        return jsonify({"ok": True, "removed": "embedded"})

    if not file_path or not os.path.isfile(file_path):
        return jsonify({"ok": False, "error": "Cover-Datei nicht gefunden"}), 404
    ext = os.path.splitext(file_path)[1].lower()
    if ext not in {".jpg", ".jpeg", ".jfif", ".png", ".webp", ".avif", ".bmp"}:
        return jsonify({"ok": False, "error": "Nur Bilddateien können hier entfernt werden"}), 400

    res = file_service.delete_to_trash([file_path])
    if res.get("success"):
        return jsonify({"ok": True, "removed": file_path})
    err = (res.get("errors") or [{}])[0].get("error", "Löschen fehlgeschlagen")
    return jsonify({"ok": False, "error": err}), 500


@app.route("/api/cover-assign-upload", methods=["POST"])
def api_cover_assign_upload():
    """Upload-Fallback für iPhone/iPad (Remote-Browser), um 1-3 lokale Fotos als Cover zuzuweisen."""
    path = (request.form.get("path") or "").strip()
    embed_primary = (request.form.get("embed_primary") or "1").lower() in ("1", "true", "yes")
    if not path or not os.path.exists(path):
        return jsonify({"ok": False, "error": "Zielpfad nicht gefunden"}), 404

    song_only = (request.form.get("song_only") or ("0" if os.path.isdir(path) else "1")).lower() in ("1", "true", "yes")
    files = request.files.getlist("files")[:3]
    sources = []
    for f in files:
        raw = f.read()
        if raw:
            sources.append(("bytes", raw))
    if not sources:
        return jsonify({"ok": False, "error": "Keine Bilddatei empfangen"}), 400

    res = _save_cover_images_for_target(path, sources, embed_primary=embed_primary, song_only=song_only)
    return jsonify(res), (200 if res.get("ok") else 400)


# ============================================================================
# ALBUM BEARBEITEN (ORDNERNAME, ID3-TAGS, EINGEBETTETE COVER LÖSCHEN & EINBETTEN)
# ============================================================================
_ALBUM_EDIT_AUDIO_EXTS = {".mp3", ".m4a", ".mp4", ".m4b", ".flac", ".ogg", ".opus", ".wav", ".wma", ".aac"}
_ALBUM_EDIT_COVER_EXTS = {".mp3", ".m4a", ".mp4", ".m4b"}
_WIN_ILLEGAL_NAME_RE = re.compile(r'[<>:"/\\|?*]')


def _list_album_audio_files(dir_path: str) -> list[str]:
    if not dir_path or not os.path.isdir(dir_path):
        return []
    out = []
    try:
        for ent in os.scandir(dir_path):
            if not ent.is_file():
                continue
            ext = os.path.splitext(ent.name)[1].lower()
            if ext in _ALBUM_EDIT_AUDIO_EXTS and not ent.name.startswith("._"):
                out.append(ent.path)
    except Exception:
        pass
    out.sort(key=lambda p: os.path.basename(p).lower())
    return out


def _update_audio_file_tags(audio_path: str, album=None, artist=None, year=None) -> bool:
    """Aktualisiert Album/Interpret/Jahr verlustfrei (-c copy, behält Cover!) via FFmpeg."""
    import subprocess

    ext = os.path.splitext(audio_path)[1].lower()
    if ext not in _ALBUM_EDIT_AUDIO_EXTS:
        return False
    ff_exe, _ = _find_ffmpeg_and_encoder()
    if not ff_exe:
        return False

    orig_size = os.path.getsize(audio_path)
    tmp_out = f"{audio_path}.dsm_tag_tmp_{os.getpid()}{ext}"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    cmd = [
        ff_exe, "-y", "-hide_banner", "-loglevel", "error",
        "-i", audio_path,
        "-map", "0",
        "-c", "copy",
        "-map_metadata", "0",
    ]
    if album is not None:
        cmd += ["-metadata", f"album={album}"]
    if artist is not None and str(artist).strip():
        cmd += ["-metadata", f"artist={artist}", "-metadata", f"album_artist={artist}"]
    if year is not None and str(year).strip():
        cmd += ["-metadata", f"date={year}"]
    if ext == ".mp3":
        cmd += ["-id3v2_version", "3"]
    cmd.append(tmp_out)
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=25, creationflags=flags)
        if res.returncode == 0 and os.path.isfile(tmp_out) and os.path.getsize(tmp_out) >= max(4096, int(orig_size * 0.7)):
            os.replace(tmp_out, audio_path)
            return True
    except Exception:
        pass
    finally:
        try:
            if os.path.isfile(tmp_out):
                os.remove(tmp_out)
        except Exception:
            pass
    return False


@app.route("/api/album-info", methods=["GET"])
def api_album_info():
    path = (request.args.get("path") or "").strip()
    if not path or not os.path.isdir(path):
        return jsonify({"ok": False, "error": "Ordner nicht gefunden"}), 404
    norm_p = os.path.normpath(os.path.abspath(path))
    if re.match(r"^[A-Za-z]:\\?$", norm_p):
        return jsonify({"ok": False, "error": "Laufwerks-Root kann nicht als Album bearbeitet werden"}), 400

    audio_files = _list_album_audio_files(norm_p)
    local_audio = [p for p in audio_files if not file_service.is_cloud_placeholder_or_stream(p)]
    cloud_count = len(audio_files) - len(local_audio)

    embedded_count = 0
    sample_emb_path = ""
    tags = {"album": "", "artist": "", "year": ""}
    for p in local_audio:
        try:
            if not tags["album"] and not tags["artist"]:
                t = _extract_audio_basic_tags(p)
                if t.get("album"):
                    tags["album"] = t["album"]
                if t.get("artist"):
                    tags["artist"] = t["artist"]
        except Exception:
            pass
        try:
            emb_data, _ = _extract_embedded_cover_bytes(p)
            if emb_data:
                embedded_count += 1
                if not sample_emb_path:
                    sample_emb_path = p
        except Exception:
            pass

    folder_name = os.path.basename(norm_p.rstrip("\\/"))
    if not tags["year"]:
        ym = re.search(r"\b(19\d{2}|20\d{2})\b", folder_name)
        if ym:
            tags["year"] = ym.group(1)

    folder_covers = []
    for img_p in _list_dir_cover_images(norm_p):
        try:
            if file_service.is_cloud_placeholder_or_stream(img_p):
                continue
        except Exception:
            pass
        folder_covers.append({
            "path": img_p,
            "name": os.path.basename(img_p),
            "url": "/api/preview?path=" + urllib.parse.quote(img_p),
        })

    return jsonify({
        "ok": True,
        "path": norm_p,
        "folder_name": folder_name,
        "audio_count": len(audio_files),
        "local_audio_count": len(local_audio),
        "cloud_audio_count": cloud_count,
        "embedded_cover_count": embedded_count,
        "sample_embedded_url": (
            "/api/audio-cover?path=" + urllib.parse.quote(sample_emb_path) + "&embedded=1&t=" + str(int(time.time()))
            if sample_emb_path else ""
        ),
        "tags": tags,
        "folder_covers": folder_covers,
    })


@app.route("/api/album-update", methods=["POST"])
def api_album_update():
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    if not path or not os.path.isdir(path):
        return jsonify({"ok": False, "error": "Ordner nicht gefunden"}), 404
    norm_p = os.path.normpath(os.path.abspath(path))
    if re.match(r"^[A-Za-z]:\\?$", norm_p):
        return jsonify({"ok": False, "error": "Laufwerks-Root kann nicht bearbeitet werden"}), 400

    rename_folder = bool(data.get("rename_folder", False))
    update_tags = bool(data.get("update_tags", False))
    new_folder_name = (data.get("new_folder_name") or "").strip()
    album = data.get("album")
    artist = data.get("artist")
    year = data.get("year")

    if rename_folder:
        if not new_folder_name:
            return jsonify({"ok": False, "error": "Bitte einen gültigen Ordnernamen eingeben"}), 400
        if _WIN_ILLEGAL_NAME_RE.search(new_folder_name):
            return jsonify({"ok": False, "error": 'Ordnername darf keines dieser Zeichen enthalten: < > : " / \\ | ? *'}), 400
        if new_folder_name in (".", "..") or new_folder_name.endswith((".", " ")):
            return jsonify({"ok": False, "error": "Ordnername darf nicht mit Punkt oder Leerzeichen enden"}), 400

    tags_updated = 0
    tags_failed = 0
    local_audio = [p for p in _list_album_audio_files(norm_p) if not file_service.is_cloud_placeholder_or_stream(p)]
    if update_tags and local_audio:
        alb_val = str(album).strip() if album is not None else None
        art_val = str(artist).strip() if artist is not None else None
        yr_val = str(year).strip() if year is not None else None
        for p in local_audio:
            if _update_audio_file_tags(p, album=alb_val, artist=art_val, year=yr_val):
                tags_updated += 1
            else:
                tags_failed += 1

    old_path = norm_p
    new_path = norm_p
    renamed = False
    cur_name = os.path.basename(norm_p.rstrip("\\/"))
    if rename_folder and new_folder_name and new_folder_name != cur_name:
        parent_dir = os.path.dirname(norm_p.rstrip("\\/"))
        target_path = os.path.join(parent_dir, new_folder_name)
        try:
            if new_folder_name.lower() == cur_name.lower():
                tmp_path = os.path.join(parent_dir, f".__dsm_rn_{os.getpid()}_{cur_name}")
                os.rename(norm_p, tmp_path)
                os.rename(tmp_path, target_path)
            else:
                if os.path.exists(target_path):
                    return jsonify({"ok": False, "error": f"Ein Ordner „{new_folder_name}“ existiert bereits"}), 409
                os.rename(norm_p, target_path)
            new_path = target_path
            renamed = True
            # Gespeicherte Favoriten-Pfade in config.json aktualisieren
            try:
                cfg = file_service.load_config() or {}
                saved_paths = cfg.get("saved_paths") or []
                old_low = os.path.normcase(old_path)
                changed = False
                for sp in saved_paths:
                    sp_p = os.path.normpath(sp.get("path") or "")
                    if not sp_p:
                        continue
                    sp_low = os.path.normcase(sp_p)
                    if sp_low == old_low:
                        sp["path"] = new_path
                        if sp.get("name") == cur_name:
                            sp["name"] = new_folder_name
                        changed = True
                    elif sp_low.startswith(old_low + os.sep):
                        sp["path"] = new_path + sp_p[len(old_path):]
                        changed = True
                if changed:
                    cfg["saved_paths"] = saved_paths
                    file_service.save_config(cfg)
            except Exception:
                pass
        except Exception as e:
            return jsonify({"ok": False, "error": f"Ordner konnte nicht umbenannt werden: {e}"}), 500

    return jsonify({
        "ok": True,
        "old_path": old_path,
        "new_path": new_path,
        "new_folder_name": os.path.basename(new_path.rstrip("\\/")),
        "renamed": renamed,
        "tags_updated": tags_updated,
        "tags_failed": tags_failed,
        "total_local": len(local_audio),
    })


@app.route("/api/album-covers-strip", methods=["POST"])
def api_album_covers_strip():
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    if not path or not os.path.isdir(path):
        return jsonify({"ok": False, "error": "Ordner nicht gefunden"}), 404
    norm_p = os.path.normpath(os.path.abspath(path))
    candidates = [
        p for p in _list_album_audio_files(norm_p)
        if os.path.splitext(p)[1].lower() in _ALBUM_EDIT_COVER_EXTS
        and not file_service.is_cloud_placeholder_or_stream(p)
    ]
    stripped = 0
    failed = 0
    for p in candidates:
        if _strip_embedded_cover_from_audio_file(p):
            stripped += 1
        else:
            failed += 1
    return jsonify({"ok": True, "stripped": stripped, "failed": failed, "total": len(candidates)})


@app.route("/api/album-covers-embed", methods=["POST"])
def api_album_covers_embed():
    from io import BytesIO
    from PIL import Image

    if request.content_type and "multipart/form-data" in request.content_type:
        path = (request.form.get("path") or "").strip()
        save_folder_cover = (request.form.get("save_folder_cover") or "1").lower() in ("1", "true", "yes")
        up = request.files.get("file")
        raw_bytes = up.read() if up else b""
        cover_file = ""
    else:
        data = request.get_json(silent=True) or {}
        path = (data.get("path") or "").strip()
        save_folder_cover = bool(data.get("save_folder_cover", True))
        cover_file = (data.get("cover_file") or "").strip()
        raw_bytes = b""

    if not path or not os.path.isdir(path):
        return jsonify({"ok": False, "error": "Ordner nicht gefunden"}), 404
    norm_p = os.path.normpath(os.path.abspath(path))

    candidates = [
        p for p in _list_album_audio_files(norm_p)
        if os.path.splitext(p)[1].lower() in _ALBUM_EDIT_COVER_EXTS
        and not file_service.is_cloud_placeholder_or_stream(p)
    ]
    if not candidates:
        return jsonify({"ok": False, "error": "Keine lokalen MP3/M4A-Dateien im Ordner gefunden"}), 400

    try:
        if raw_bytes:
            im = Image.open(BytesIO(raw_bytes)).convert("RGB")
        elif cover_file and os.path.isfile(cover_file):
            im = Image.open(cover_file).convert("RGB")
        else:
            return jsonify({"ok": False, "error": "Bitte zuerst ein Cover-Bild auswählen oder hochladen"}), 400
        if max(im.size) > 1400:
            im.thumbnail((1400, 1400), Image.LANCZOS)
    except Exception as e:
        return jsonify({"ok": False, "error": f"Bild konnte nicht verarbeitet werden: {e}"}), 400

    tmp_jpg = os.path.join(norm_p, f".__dsm_cov_embed_{os.getpid()}.jpg")
    saved_cover_path = ""
    embedded = 0
    failed = 0
    try:
        im.save(tmp_jpg, format="JPEG", quality=93)
        for p in candidates:
            if _embed_cover_into_audio_file(p, tmp_jpg):
                embedded += 1
            else:
                failed += 1
        if save_folder_cover:
            target_cov = os.path.join(norm_p, "cover.jpg")
            shutil.copy2(tmp_jpg, target_cov)
            saved_cover_path = target_cov
    except Exception as e:
        return jsonify({"ok": False, "error": f"Einbetten fehlgeschlagen: {e}"}), 500
    finally:
        try:
            if os.path.isfile(tmp_jpg):
                os.remove(tmp_jpg)
        except Exception:
            pass

    return jsonify({
        "ok": True,
        "embedded": embedded,
        "failed": failed,
        "total": len(candidates),
        "saved_cover_path": saved_cover_path,
    })


# ============================================================================
# APPLE MUSIC / ITUNES AUTO-IMPORT (NUR DESKTOP — MIT FORMATPRÜFUNG & M4A-KONVERTIERUNG)
# ============================================================================
_APPLE_NATIVE_AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".wav", ".aif", ".aiff", ".m4b", ".alac"}
_APPLE_CONVERT_AUDIO_EXTS = {".flac", ".ogg", ".opus", ".wma"}
_APPLE_UNSUPPORTED_AUDIO_EXTS = {".ape", ".wv", ".mpc", ".dts", ".ac3", ".mid", ".midi", ".ra", ".rm"}


def _get_windows_music_roots() -> list[str]:
    roots = []
    home_music = os.path.join(os.path.expanduser("~"), "Music")
    if home_music and os.path.isdir(home_music):
        roots.append(home_music)
    if os.name == "nt":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders") as k:
                val, _ = winreg.QueryValueEx(k, "My Music")
                if val and os.path.isdir(val):
                    if not any(os.path.normcase(val) == os.path.normcase(r) for r in roots):
                        roots.append(val)
        except Exception:
            pass
    return roots


def _detect_apple_music_auto_add() -> dict:
    """Erkennt automatisch den Ordner 'Automatisch zu iTunes hinzufügen' / 'Automatisch zu Apple Music hinzufügen'."""
    cfg = file_service.load_config() or {}
    custom_dir = (cfg.get("apple_music_auto_add_dir") or "").strip()

    candidates = []
    seen = set()

    def _add_candidate(path: str, app_name: str, lib_hint: str = "", is_custom: bool = False):
        if not path or not os.path.isdir(path):
            return
        norm = os.path.normcase(os.path.abspath(path))
        if norm in seen:
            return
        seen.add(norm)
        mtime = 0.0
        for probe in (lib_hint, path):
            try:
                if probe and os.path.exists(probe):
                    mtime = max(mtime, float(os.path.getmtime(probe)))
            except Exception:
                pass
        candidates.append({
            "path": os.path.abspath(path),
            "app_name": app_name,
            "is_custom": is_custom,
            "mtime": mtime,
        })

    if custom_dir and os.path.isdir(custom_dir):
        low = custom_dir.lower()
        lbl = "Apple Music" if "apple music" in low else ("iTunes" if "itunes" in low else "Apple Music / iTunes")
        _add_candidate(custom_dir, lbl, is_custom=True)

    for root in _get_windows_music_roots():
        am_base = os.path.join(root, "Apple Music")
        am_media = os.path.join(am_base, "Apple Music Media")
        am_lib = os.path.join(am_base, "Apple Music Library.musiclibrary")
        for sub in (
            "Automatisch zu Apple Music hinzufügen",
            "Automatically Add to Apple Music",
            "Automatisch zu Musik hinzufügen",
            "Automatically Add to Music",
        ):
            _add_candidate(os.path.join(am_media, sub), "Apple Music", am_lib)

        it_base = os.path.join(root, "iTunes")
        it_media = os.path.join(it_base, "iTunes Media")
        it_lib = os.path.join(it_base, "iTunes Library.itl")
        for sub in (
            "Automatisch zu iTunes hinzufügen",
            "Automatically Add to iTunes",
        ):
            _add_candidate(os.path.join(it_media, sub), "iTunes", it_lib)

    chosen = None
    if candidates:
        custom_list = [c for c in candidates if c["is_custom"]]
        if custom_list:
            chosen = custom_list[0]
        else:
            candidates.sort(key=lambda c: c["mtime"], reverse=True)
            chosen = candidates[0]

    ffmpeg_exe = _find_ffmpeg_and_encoder()[0]
    return {
        "found": bool(chosen),
        "target_dir": chosen["path"] if chosen else "",
        "app_name": chosen["app_name"] if chosen else "Apple Music / iTunes",
        "is_custom": bool(chosen and chosen["is_custom"]),
        "has_ffmpeg": bool(ffmpeg_exe),
        "candidates": [{"path": c["path"], "app_name": c["app_name"]} for c in candidates],
    }


def _collect_apple_export_audio_files(folder: str = "", paths: list | None = None) -> dict:
    """Sammelt alle Audiodateien und klassifiziert sie strikt nach Apple-/iPhone-Abspielbarkeit."""
    raw_files = []
    seen = set()

    def _add_file(fp: str):
        if not fp or not os.path.isfile(fp):
            return
        norm = os.path.normcase(os.path.abspath(fp))
        if norm in seen:
            return
        seen.add(norm)
        raw_files.append(os.path.abspath(fp))

    if paths:
        for p in paths:
            p = (p or "").strip()
            if not p:
                continue
            if os.path.isfile(p):
                _add_file(p)
            elif os.path.isdir(p):
                for r_dir, _dirs, files in os.walk(p):
                    for fn in sorted(files, key=lambda x: x.lower()):
                        _add_file(os.path.join(r_dir, fn))
    elif folder and os.path.isdir(folder):
        for r_dir, _dirs, files in os.walk(folder):
            for fn in sorted(files, key=lambda x: x.lower()):
                _add_file(os.path.join(r_dir, fn))

    native_files = []
    convert_files = []
    unsupported_files = []
    cloud_skipped = []
    ignored_non_audio = 0
    format_counts = {}
    total_bytes = 0

    for fp in raw_files:
        ext = os.path.splitext(fp)[1].lower()
        is_native = ext in _APPLE_NATIVE_AUDIO_EXTS
        is_convert = ext in _APPLE_CONVERT_AUDIO_EXTS
        is_unsup = ext in _APPLE_UNSUPPORTED_AUDIO_EXTS
        if not (is_native or is_convert or is_unsup):
            ignored_non_audio += 1
            continue

        if file_service.is_cloud_placeholder_or_stream(fp):
            cloud_skipped.append(fp)
            continue

        try:
            sz = int(os.path.getsize(fp))
        except Exception:
            sz = 0

        ext_key = ext.lstrip(".").upper()
        if is_native:
            native_files.append(fp)
            total_bytes += sz
            format_counts[ext_key] = format_counts.get(ext_key, {"count": 0, "status": "native"})
            format_counts[ext_key]["count"] += 1
        elif is_convert:
            convert_files.append(fp)
            total_bytes += sz
            format_counts[ext_key] = format_counts.get(ext_key, {"count": 0, "status": "convert"})
            format_counts[ext_key]["count"] += 1
        else:
            unsupported_files.append(fp)
            format_counts[ext_key] = format_counts.get(ext_key, {"count": 0, "status": "unsupported"})
            format_counts[ext_key]["count"] += 1

    return {
        "native_files": native_files,
        "convert_files": convert_files,
        "unsupported_files": unsupported_files,
        "cloud_skipped": cloud_skipped,
        "ignored_non_audio": ignored_non_audio,
        "format_counts": format_counts,
        "total_bytes": total_bytes,
    }


def _clean_apple_album_folder_name(raw_name: str) -> str:
    import re
    s = (raw_name or "").strip()
    s = re.sub(r"\[(?:320\s*kbps|256\s*kbps|192\s*kbps|128\s*kbps|flac|mp3|m4a|aac|web|cd|rip|lossless|alac|24bit|16bit)[^\]]*\]", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"\((?:320\s*kbps|256\s*kbps|flac|mp3|m4a|web|cd\s*rip|lossless)[^)]*\)", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"^(?:VA|V\.A\.|Various\s+Artists)\s*[-–_:]\s*", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s{2,}", " ", s).strip(" -–_")
    return s or (raw_name or "Unbekanntes Album").strip()


def _infer_apple_album_meta(album_dir: str, track_paths: list[str]) -> dict:
    """Ermittelt sauberen Albumnamen, Album-Künstler, Compilation-Flag und Disc-Nr. für iTunes/iPhone."""
    import re
    norm_dir = os.path.abspath(album_dir or "")
    base_name = os.path.basename(norm_dir.rstrip("\\/"))
    disc_num = ""
    effective_dir = norm_dir
    m_cd = re.match(r"^(?:cd|disc|disk)\s*0?(\d+)\b", base_name, flags=re.IGNORECASE)
    if m_cd:
        disc_num = m_cd.group(1)
        parent = os.path.dirname(norm_dir.rstrip("\\/"))
        if parent and os.path.basename(parent):
            effective_dir = parent
            base_name = os.path.basename(parent)

    raw_base = base_name or "Musik-Album"
    clean_full = _clean_apple_album_folder_name(raw_base)
    low_raw = raw_base.lower()

    sampler_re = re.compile(
        r"\b(?:va|v\.a\.|various\s+artists|club\s+sounds|bravo\s+hits|top\s+\d+|billboard|"
        r"sampler|compilation|future\s+trance|dream\s+dance|kuschelrock|the\s+dome|"
        r"now\s+that'?s\s+what\s+i\s+call|greatest\s+.*anthems|dance\s+collection|"
        r"party\s+hits|charts?\s+\d{2,4}|best\s+of\s+\d{4})\b",
        flags=re.IGNORECASE,
    )
    folder_looks_sampler = bool(sampler_re.search(raw_base))

    # Interpreten aus Dateinamen wie "01. Alle Farben - I Need To Know.mp3" extrahieren
    track_artists = []
    for tp in track_paths[:40]:
        stem = os.path.splitext(os.path.basename(tp))[0]
        stem = re.sub(r"^\s*(?:cd\d+[-.\s_]*)?(?:\d{1,3})\s*[-._)]\s*", "", stem, flags=re.IGNORECASE).strip()
        parts = re.split(r"\s+[-–]\s+", stem, maxsplit=1)
        if len(parts) == 2:
            art = parts[0].strip()
            # Primärkünstler normalisieren (ohne feat./ft.)
            art_core = re.split(r"\b(?:feat\.?|ft\.?|featuring|vs\.?|x|&|,)\b", art, maxsplit=1, flags=re.IGNORECASE)[0].strip()
            if len(art_core) >= 2:
                track_artists.append((art_core.lower(), art_core))

    artist_counts = {}
    artist_display = {}
    for k, disp in track_artists:
        artist_counts[k] = artist_counts.get(k, 0) + 1
        artist_display.setdefault(k, disp)

    unique_artist_cnt = len(artist_counts)
    top_artist_key = max(artist_counts, key=artist_counts.get) if artist_counts else ""
    top_artist_share = (artist_counts.get(top_artist_key, 0) / max(1, len(track_artists))) if track_artists else 0.0

    # Ordnermuster "Künstler - Album" prüfen (nur wenn kein Sampler)
    folder_artist = ""
    folder_album_part = clean_full
    if not folder_looks_sampler and " - " in clean_full:
        p1, p2 = clean_full.split(" - ", 1)
        p1, p2 = p1.strip(), p2.strip()
        if len(p1) >= 2 and len(p2) >= 2 and not re.match(r"^\d{4}$", p1):
            folder_artist = p1
            folder_album_part = p2

    is_compilation = False
    if folder_looks_sampler:
        is_compilation = True
    elif unique_artist_cnt >= 3 and top_artist_share < 0.65:
        is_compilation = True
    elif unique_artist_cnt >= 2 and not folder_artist and top_artist_share < 0.6:
        is_compilation = True

    if is_compilation:
        album_title = clean_full
        album_artist = "Various Artists"
    elif folder_artist:
        album_title = folder_album_part
        album_artist = folder_artist
    elif top_artist_key and top_artist_share >= 0.65:
        album_title = clean_full
        album_artist = artist_display[top_artist_key]
    else:
        album_title = clean_full
        album_artist = "Various Artists" if len(track_paths) > 1 else ""
        if len(track_paths) > 1:
            is_compilation = True

    return {
        "album_title": album_title,
        "album_artist": album_artist,
        "is_compilation": is_compilation,
        "disc_num": disc_num,
        "cover_dir": effective_dir,
    }


def _find_apple_album_cover_source(album_dir: str, track_paths: list[str]):
    """Findet das echte Album-Cover (Ordner-JPG bevorzugen, sonst Mehrheits-Cover der Titel). Gibt ('file', path) oder ('bytes', data) zurück."""
    import hashlib
    import re
    search_dirs = [album_dir]
    parent = os.path.dirname(os.path.abspath(album_dir).rstrip("\\/"))
    if re.match(r"^(?:cd|disc|disk)\s*\d+\b", os.path.basename(album_dir.rstrip("\\/")), flags=re.IGNORECASE) and parent:
        search_dirs.append(parent)

    track_norms = []
    for tp in track_paths[:60]:
        st_norm = _norm_cover_key(os.path.splitext(os.path.basename(tp))[0])
        if len(st_norm) >= 5:
            track_norms.append(st_norm)

    for sdir in search_dirs:
        if not sdir or not os.path.isdir(sdir):
            continue
        folder_name = os.path.basename(sdir.rstrip("\\/"))
        fn_norm = _norm_cover_key(folder_name)
        all_imgs = _list_dir_cover_images(sdir)
        album_imgs = []
        for img_p in all_imgs:
            if file_service.is_cloud_placeholder_or_stream(img_p):
                continue
            img_stem = os.path.splitext(os.path.basename(img_p))[0]
            bn_norm = _norm_cover_key(img_stem)
            is_exact_folder = bool(fn_norm and (bn_norm == fn_norm or bn_norm.startswith(fn_norm + " ") or (len(bn_norm) >= 6 and fn_norm.startswith(bn_norm))))
            if is_exact_folder:
                album_imgs.append(img_p)
                continue
            is_track_sidecar = any(bn_norm == on or bn_norm.startswith(on + " ") for on in track_norms)
            has_track_num = bool(track_paths and _extract_leading_track_num(img_stem))
            is_extra_track_cov = bool(re.search(r"\s*-\s*cover\s+\d+$", img_stem.strip().lower()))
            if not is_track_sidecar and not has_track_num and not is_extra_track_cov:
                album_imgs.append(img_p)
        if album_imgs:
            chosen = _sort_cover_images(album_imgs, folder_name=folder_name)[0]
            if chosen and os.path.isfile(chosen):
                return ("file", chosen)

    # Fallback: Mehrheits-Cover aus eingebetteten Covern der Tracks
    emb_counts = {}
    emb_payloads = {}
    for tp in track_paths[:8]:
        try:
            if file_service.is_cloud_placeholder_or_stream(tp):
                continue
            data, _mime = _extract_embedded_cover_bytes(tp)
            if data and len(data) > 512:
                h = hashlib.sha1(data[:8192] + str(len(data)).encode()).hexdigest()
                emb_counts[h] = emb_counts.get(h, 0) + 1
                emb_payloads.setdefault(h, data)
        except Exception:
            pass
    if emb_counts:
        best_h = max(emb_counts, key=emb_counts.get)
        return ("bytes", emb_payloads[best_h])
    return (None, None)


def _materialize_apple_cover_jpg(album_dir: str, track_paths: list[str], stage_dir: str) -> str:
    """Erstellt ein sauberes Baseline-JPEG (max. 1200px) für FFmpeg/iTunes/iPhone im Staging-Ordner."""
    import hashlib
    import io
    kind, val = _find_apple_album_cover_source(album_dir, track_paths)
    if not kind or not val:
        return ""
    key = hashlib.md5(album_dir.lower().encode("utf-8", errors="ignore")).hexdigest()[:10]
    out_jpg = os.path.join(stage_dir, f"_cov_{key}.jpg")
    if os.path.isfile(out_jpg):
        return out_jpg
    try:
        from PIL import Image
        img = Image.open(val) if kind == "file" else Image.open(io.BytesIO(val))
        if img.mode not in ("RGB",):
            img = img.convert("RGB")
        if max(img.size) > 1200:
            img.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
        img.save(out_jpg, format="JPEG", quality=92, optimize=True)
        if os.path.isfile(out_jpg) and os.path.getsize(out_jpg) > 512:
            return out_jpg
    except Exception:
        if kind == "file" and os.path.splitext(val)[1].lower() in (".jpg", ".jpeg"):
            return val
    return ""


def _build_apple_metadata_args(album_meta: dict | None) -> list[str]:
    if not album_meta:
        return []
    args = []
    if album_meta.get("album_title"):
        args += ["-metadata", f"album={album_meta['album_title']}"]
    if album_meta.get("album_artist"):
        args += ["-metadata", f"album_artist={album_meta['album_artist']}"]
    if album_meta.get("is_compilation") is not None:
        args += ["-metadata", f"compilation={'1' if album_meta['is_compilation'] else '0'}"]
    if album_meta.get("disc_num"):
        args += ["-metadata", f"disc={album_meta['disc_num']}"]
    return args


def _prepare_native_audio_for_apple(
    src_path: str,
    dst_path: str,
    ffmpeg_exe: str,
    album_meta: dict | None = None,
    cover_jpg: str = "",
    cover_mode: str = "album",
) -> tuple[bool, bool, bool]:
    """Kopiert eine Apple-kompatible Audiodatei und schreibt optional Album-Tags + Cover verlustfrei (-c:a copy).
    Rückgabe: (ok, tagged, cover_embedded)."""
    import shutil
    import subprocess

    ext = os.path.splitext(src_path)[1].lower()
    taggable = ext in {".mp3", ".m4a", ".mp4", ".m4b"}
    meta_args = _build_apple_metadata_args(album_meta) if taggable else []

    use_cover = ""
    if taggable and cover_jpg and os.path.isfile(cover_jpg):
        if cover_mode == "album":
            use_cover = cover_jpg
        elif cover_mode == "missing_only":
            try:
                existing_cov, _ = _extract_embedded_cover_bytes(src_path)
                if not existing_cov:
                    use_cover = cover_jpg
            except Exception:
                use_cover = cover_jpg

    if not ffmpeg_exe or (not meta_args and not use_cover):
        shutil.copy2(src_path, dst_path)
        return True, False, False

    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    attempts = []
    if use_cover:
        cmd = [
            ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error",
            "-i", src_path, "-i", use_cover,
            "-map", "0:a:0", "-map", "1:v:0",
            "-c:a", "copy", "-c:v", "copy",
            "-disposition:v:0", "attached_pic",
            "-map_metadata", "0",
        ]
        if ext == ".mp3":
            cmd += ["-id3v2_version", "3", "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)"]
        else:
            cmd += ["-movflags", "+faststart"]
        cmd += meta_args + [dst_path]
        attempts.append((cmd, True))
    else:
        for keep_pic in (True, False):
            cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error", "-i", src_path, "-map", "0:a:0"]
            if keep_pic:
                cmd += ["-map", "0:v?", "-c:v", "copy", "-disposition:v", "attached_pic"]
            else:
                cmd += ["-vn"]
            cmd += ["-c:a", "copy", "-map_metadata", "0"]
            if ext == ".mp3":
                cmd += ["-id3v2_version", "3"]
            else:
                cmd += ["-movflags", "+faststart"]
            cmd += meta_args + [dst_path]
            attempts.append((cmd, False))

    for cmd, cov_applied in attempts:
        try:
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=45, creationflags=creationflags)
            if proc.returncode == 0 and os.path.isfile(dst_path) and os.path.getsize(dst_path) > 1024:
                return True, bool(meta_args), cov_applied
        except Exception:
            pass

    # Sicherer Fallback: 1:1 Kopie damit kein Song verloren geht
    shutil.copy2(src_path, dst_path)
    return True, False, False


def _convert_audio_for_apple_m4a(
    src_path: str,
    dst_m4a_path: str,
    ffmpeg_exe: str,
    album_meta: dict | None = None,
    cover_jpg: str = "",
    cover_mode: str = "album",
) -> tuple[bool, str]:
    """Konvertiert FLAC (verlustfrei -> ALAC .m4a) oder OGG/OPUS/WMA (-> AAC 256k .m4a) inkl. Album-Tags & Cover."""
    import subprocess
    ext = os.path.splitext(src_path)[1].lower()
    is_lossless = ext == ".flac"
    codec_attempts = (
        [["-c:a", "alac"]]
        if is_lossless
        else [["-c:a", "aac_mf", "-b:a", "256k"], ["-c:a", "aac", "-b:a", "256k"]]
    )
    meta_args = _build_apple_metadata_args(album_meta)
    use_cover = ""
    if cover_jpg and os.path.isfile(cover_jpg):
        if cover_mode == "album":
            use_cover = cover_jpg
        elif cover_mode == "missing_only":
            try:
                existing_cov, _ = _extract_embedded_cover_bytes(src_path)
                if not existing_cov:
                    use_cover = cover_jpg
            except Exception:
                use_cover = cover_jpg

    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    last_err = ""
    for audio_args in codec_attempts:
        cover_modes = (["ext", "none"] if use_cover else ["orig", "none"])
        for cm in cover_modes:
            cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error", "-i", src_path]
            if cm == "ext":
                cmd += ["-i", use_cover, "-map", "0:a:0", "-map", "1:v:0", "-c:v", "copy", "-disposition:v:0", "attached_pic"]
            elif cm == "orig":
                cmd += ["-map", "0:a:0", "-map", "0:v?", "-c:v", "copy", "-disposition:v", "attached_pic"]
            else:
                cmd += ["-map", "0:a:0", "-vn"]
            cmd += audio_args + ["-map_metadata", "0"] + meta_args + ["-movflags", "+faststart", dst_m4a_path]
            try:
                proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180, creationflags=creationflags)
                if proc.returncode == 0 and os.path.isfile(dst_m4a_path) and os.path.getsize(dst_m4a_path) > 1024:
                    return True, ""
                last_err = (proc.stderr or b"").decode("utf-8", errors="ignore").strip()[-220:]
            except Exception as ex:
                last_err = str(ex)
    return False, last_err or "FFmpeg-Konvertierung fehlgeschlagen"


def _launch_apple_music_or_itunes(prefer_app: str = "") -> tuple[bool, str]:
    """Startet iTunes oder Apple Music für Windows."""
    if os.name != "nt":
        return False, "Nur unter Windows unterstützt"
    local_app = os.environ.get("LOCALAPPDATA", "")
    winapps = os.path.join(local_app, "Microsoft", "WindowsApps") if local_app else ""
    prefer_am = "apple music" in (prefer_app or "").lower()

    am_candidates = [
        os.path.join(winapps, "AppleMusic.exe") if winapps else "",
    ]
    it_candidates = [
        os.path.join(winapps, "iTunes.exe") if winapps else "",
        r"C:\Program Files\iTunes\iTunes.exe",
        r"C:\Program Files (x86)\iTunes\iTunes.exe",
    ]
    order = (am_candidates + it_candidates) if prefer_am else (it_candidates + am_candidates)
    for exe in order:
        if exe and os.path.isfile(exe):
            try:
                os.startfile(exe)
                return True, os.path.basename(exe)
            except Exception:
                pass
    return False, "Apple Music / iTunes konnte nicht automatisch gestartet werden"


@app.route("/api/apple-music/status", methods=["GET"])
def api_apple_music_status():
    if _is_remote_request():
        return jsonify({"ok": False, "error": "Nur in der Desktop-Version verfügbar."}), 403
    info = _detect_apple_music_auto_add()
    return jsonify({"ok": True, **info})


@app.route("/api/apple-music/set-folder", methods=["POST"])
def api_apple_music_set_folder():
    if _is_remote_request():
        return jsonify({"ok": False, "error": "Nur in der Desktop-Version verfügbar."}), 403
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    if data.get("browse"):
        cur = _detect_apple_music_auto_add().get("target_dir") or os.path.join(os.path.expanduser("~"), "Music")
        init_dir = os.path.dirname(cur) if os.path.isdir(cur) else os.path.join(os.path.expanduser("~"), "Music")
        path = file_service.browse_folder_dialog(init_dir) or ""
        if not path:
            return jsonify({"ok": False, "cancelled": True})
    if not path or not os.path.isdir(path):
        return jsonify({"ok": False, "error": "Ungültiger Ordnerpfad."}), 400
    cfg = file_service.load_config() or {}
    cfg["apple_music_auto_add_dir"] = os.path.abspath(path)
    file_service.save_config(cfg)
    info = _detect_apple_music_auto_add()
    return jsonify({"ok": True, **info})


@app.route("/api/apple-music/inspect", methods=["POST"])
def api_apple_music_inspect():
    if _is_remote_request():
        return jsonify({"ok": False, "error": "Nur in der Desktop-Version verfügbar."}), 403
    data = request.get_json(silent=True) or {}
    folder = (data.get("folder") or "").strip()
    paths = data.get("paths") or []
    info = _detect_apple_music_auto_add()
    scan = _collect_apple_export_audio_files(folder=folder, paths=paths if isinstance(paths, list) else [])

    # Nach Album-Ordner gruppieren für Vorschau (Albumname, Album-Künstler, Compilation, Cover)
    all_valid = scan["native_files"] + scan["convert_files"]
    by_album_dir = {}
    for fp in all_valid:
        d = os.path.dirname(fp)
        by_album_dir.setdefault(d, []).append(fp)

    album_groups = {}
    for d, flist in by_album_dir.items():
        meta = _infer_apple_album_meta(d, flist)
        key = os.path.normcase(meta["cover_dir"])
        if key not in album_groups:
            album_groups[key] = {"meta": meta, "tracks": list(flist), "dir": d}
        else:
            album_groups[key]["tracks"].extend(flist)

    single_album = None
    if len(album_groups) == 1:
        grp = next(iter(album_groups.values()))
        meta = grp["meta"]
        cov_kind, _cov_val = _find_apple_album_cover_source(grp["dir"], grp["tracks"])
        single_album = {
            "album_title": meta["album_title"],
            "album_artist": meta["album_artist"],
            "is_compilation": meta["is_compilation"],
            "cover_dir": meta["cover_dir"],
            "has_cover": bool(cov_kind),
            "cover_source": "folder" if cov_kind == "file" else ("embedded" if cov_kind == "bytes" else "none"),
        }

    return jsonify({
        "ok": True,
        **info,
        "native_count": len(scan["native_files"]),
        "convert_count": len(scan["convert_files"]),
        "unsupported_count": len(scan["unsupported_files"]),
        "cloud_skipped_count": len(scan["cloud_skipped"]),
        "ignored_non_audio": scan["ignored_non_audio"],
        "total_bytes": scan["total_bytes"],
        "format_counts": scan["format_counts"],
        "album_count": len(album_groups),
        "single_album": single_album,
        "unsupported_samples": [os.path.basename(p) for p in scan["unsupported_files"][:6]],
        "convert_samples": [os.path.basename(p) for p in scan["convert_files"][:6]],
    })


@app.route("/api/apple-music/export", methods=["POST"])
def api_apple_music_export():
    if _is_remote_request():
        return jsonify({"ok": False, "error": "Nur in der Desktop-Version verfügbar."}), 403
    import shutil
    import time as _t
    data = request.get_json(silent=True) or {}
    folder = (data.get("folder") or "").strip()
    paths = data.get("paths") or []
    convert_incompatible = bool(data.get("convert_incompatible", True))
    open_app = bool(data.get("open_app", False))
    unify_album = bool(data.get("unify_album", True))
    cover_mode = (data.get("cover_mode") or "album").strip().lower()
    if cover_mode not in ("album", "missing_only", "keep"):
        cover_mode = "album"
    override_album = (data.get("override_album") or "").strip()
    override_artist = (data.get("override_album_artist") or "").strip()
    override_comp = data.get("override_compilation")

    info = _detect_apple_music_auto_add()
    target_dir = (data.get("target_dir") or info.get("target_dir") or "").strip()
    if not target_dir or not os.path.isdir(target_dir):
        return jsonify({"ok": False, "error": "Kein gültiger „Automatisch zu iTunes / Apple Music hinzufügen“-Ordner gefunden."}), 400

    scan = _collect_apple_export_audio_files(folder=folder, paths=paths if isinstance(paths, list) else [])
    native_files = scan["native_files"]
    convert_files = scan["convert_files"] if convert_incompatible else []
    ffmpeg_exe = _find_ffmpeg_and_encoder()[0]

    if convert_files and not ffmpeg_exe:
        return jsonify({
            "ok": False,
            "error": "FFmpeg wurde nicht gefunden – nicht-kompatible Formate (FLAC/OGG/WMA) können nicht automatisch konvertiert werden.",
        }), 400

    if not native_files and not convert_files:
        return jsonify({
            "ok": False,
            "error": "Keine kompatiblen lokalen Audiodateien zum Übertragen gefunden.",
        }), 400

    # Album-Metadaten & Cover pro Quellordner einmalig vorbereiten
    all_export = native_files + convert_files
    dir_tracks = {}
    for fp in all_export:
        dir_tracks.setdefault(os.path.dirname(fp), []).append(fp)

    # Atomares Staging auf demselben Laufwerk, damit ein laufendes iTunes niemals halb kopierte Dateien liest!
    stage_parent = os.path.dirname(os.path.abspath(target_dir)) or target_dir
    stage_dir = os.path.join(stage_parent, f".dsm_apple_stage_{int(_t.time() * 1000)}")
    os.makedirs(stage_dir, exist_ok=True)

    dir_meta = {}
    dir_cover = {}
    single_group_dirs = set()
    for d, flist in dir_tracks.items():
        m = _infer_apple_album_meta(d, flist)
        single_group_dirs.add(os.path.normcase(m["cover_dir"]))
        dir_meta[d] = m

    is_single_album_export = len(single_group_dirs) == 1
    for d, m in dir_meta.items():
        if is_single_album_export:
            if override_album:
                m["album_title"] = override_album
            if override_artist:
                m["album_artist"] = override_artist
            if override_comp is not None:
                m["is_compilation"] = bool(override_comp)
        if cover_mode != "keep":
            dir_cover[d] = _materialize_apple_cover_jpg(d, dir_tracks[d], stage_dir)
        else:
            dir_cover[d] = ""

    staged_items = []
    copied = 0
    converted = 0
    tagged_count = 0
    covers_embedded = 0
    errors = []
    used_names = set()

    def _unique_name(fname: str) -> str:
        base, ext = os.path.splitext(fname)
        cand = fname
        n = 2
        while cand.lower() in used_names or os.path.exists(os.path.join(target_dir, cand)):
            cand = f"{base} ({n}){ext}"
            n += 1
        used_names.add(cand.lower())
        return cand

    try:
        for src in native_files:
            try:
                src_dir = os.path.dirname(src)
                out_name = _unique_name(os.path.basename(src))
                dst_stage = os.path.join(stage_dir, out_name)
                meta = dir_meta.get(src_dir) if unify_album else None
                cov_jpg = dir_cover.get(src_dir, "") if cover_mode != "keep" else ""
                ok_prep, did_tag, did_cov = _prepare_native_audio_for_apple(
                    src, dst_stage, ffmpeg_exe, album_meta=meta, cover_jpg=cov_jpg, cover_mode=cover_mode
                )
                if ok_prep:
                    staged_items.append((dst_stage, os.path.join(target_dir, out_name)))
                    copied += 1
                    if did_tag:
                        tagged_count += 1
                    if did_cov:
                        covers_embedded += 1
            except Exception as ex:
                errors.append(f"{os.path.basename(src)}: {ex}")

        for src in convert_files:
            try:
                src_dir = os.path.dirname(src)
                stem = os.path.splitext(os.path.basename(src))[0]
                out_name = _unique_name(f"{stem}.m4a")
                dst_stage = os.path.join(stage_dir, out_name)
                meta = dir_meta.get(src_dir) if unify_album else None
                cov_jpg = dir_cover.get(src_dir, "") if cover_mode != "keep" else ""
                ok_conv, err_msg = _convert_audio_for_apple_m4a(
                    src, dst_stage, ffmpeg_exe, album_meta=meta, cover_jpg=cov_jpg, cover_mode=cover_mode
                )
                if ok_conv:
                    staged_items.append((dst_stage, os.path.join(target_dir, out_name)))
                    converted += 1
                    if meta:
                        tagged_count += 1
                    if cov_jpg:
                        covers_embedded += 1
                else:
                    errors.append(f"{os.path.basename(src)}: {err_msg}")
            except Exception as ex:
                errors.append(f"{os.path.basename(src)}: {ex}")

        # Alle fertig geschriebenen Dateien atomar in „Automatisch zu iTunes hinzufügen“ verschieben
        for src_st, dst_final in staged_items:
            try:
                shutil.move(src_st, dst_final)
            except Exception as ex:
                errors.append(f"{os.path.basename(dst_final)}: {ex}")
    finally:
        try:
            shutil.rmtree(stage_dir, ignore_errors=True)
        except Exception:
            pass

    launched_app = False
    launched_name = ""
    if open_app and (copied + converted) > 0:
        launched_app, launched_name = _launch_apple_music_or_itunes(info.get("app_name") or "")

    return jsonify({
        "ok": (copied + converted) > 0,
        "copied": copied,
        "converted": converted,
        "tagged": tagged_count,
        "covers_embedded": covers_embedded,
        "skipped_convert": 0 if convert_incompatible else len(scan["convert_files"]),
        "skipped_unsupported": len(scan["unsupported_files"]),
        "skipped_cloud": len(scan["cloud_skipped"]),
        "errors": errors[:10],
        "target_dir": target_dir,
        "app_name": info.get("app_name") or "Apple Music / iTunes",
        "launched_app": launched_app,
        "launched_name": launched_name,
    })


@app.route("/api/apple-music/launch", methods=["POST"])
def api_apple_music_launch():
    if _is_remote_request():
        return jsonify({"ok": False, "error": "Nur in der Desktop-Version verfügbar."}), 403
    info = _detect_apple_music_auto_add()
    ok, msg = _launch_apple_music_or_itunes(info.get("app_name") or "")
    return jsonify({"ok": ok, "app": msg})


@app.route("/api/folder-cover", methods=["GET"])
def api_folder_cover():
    import hashlib
    import re
    from flask import Response
    folder = request.args.get("path") or ""
    if not folder or not os.path.isdir(folder):
        return ("", 204)

    folder_name = os.path.basename(folder.rstrip("\\/"))
    fn_norm = _norm_cover_key(folder_name)
    audio_exts = _AUDIO_COVER_EXTS
    audio_files = []
    audio_track_norms = []
    try:
        for e in os.scandir(folder):
            if e.is_file() and os.path.splitext(e.name)[1].lower() in audio_exts:
                audio_files.append(e.path)
                st_norm = _norm_cover_key(os.path.splitext(e.name)[0])
                if st_norm:
                    audio_track_norms.append(st_norm)
        audio_files.sort(key=lambda p: os.path.basename(p).lower())
    except Exception:
        pass

    # Bei Musik-/Audio-Ordnern:
    # 1) Gemeinsames eingebettetes Album-Cover hat Vorrang (Nr. 1)
    # 2) Danach nur echte offizielle Album-Cover (KEINE zufälligen Fotos/Screenshots im Ordner!)
    if audio_files:
        alb_emb_data, alb_emb_mime, _ = _get_shared_embedded_album_cover(folder)
        if alb_emb_data:
            return Response(alb_emb_data, mimetype=alb_emb_mime or "image/jpeg", headers={"Cache-Control": "no-cache"})
        album_imgs = _list_album_only_dir_cover_images(folder)
        for img_file in album_imgs:
            if not file_service.is_cloud_placeholder_or_stream(img_file):
                mt, _ = mimetypes.guess_type(img_file)
                return send_file(img_file, mimetype=mt or "image/jpeg", conditional=True, max_age=0)
        return ("", 204)

    # Bei reinen Foto-/Bilder-Ordnern (0 Audiodateien): erstes lokales Bild als Ordner-Vorschau behalten
    all_imgs = _list_dir_cover_images(folder)
    for img_file in all_imgs:
        if not file_service.is_cloud_placeholder_or_stream(img_file):
            mt, _ = mimetypes.guess_type(img_file)
            return send_file(img_file, mimetype=mt or "image/jpeg", conditional=True, max_age=0)
    return ("", 204)


@app.route("/api/folder-audio", methods=["GET"])
def api_folder_audio():
    """Listet alle abspielbaren Musikdateien in einem Ordner (inkl. Unterordner) für sofortiges Abspielen."""
    folder = (request.args.get("path") or "").strip()
    if not folder or not os.path.isdir(folder):
        return jsonify({"success": False, "tracks": []}), 404
    audio_exts = {".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".wma", ".opus"}
    tracks = []
    try:
        for root, dirs, files in os.walk(folder):
            dirs.sort(key=lambda d: d.lower())
            for fn in sorted(files, key=lambda f: f.lower()):
                _, ext = os.path.splitext(fn.lower())
                if ext not in audio_exts:
                    continue
                fp = os.path.join(root, fn)
                try:
                    st = os.stat(fp, follow_symlinks=False)
                    sz = st.st_size
                    mt = st.st_mtime
                    is_cph = file_service.is_cloud_placeholder_or_stream(fp, stat_res=st)
                except Exception:
                    sz = 0
                    mt = 0
                    is_cph = False
                tracks.append({
                    "name": fn,
                    "path": fp,
                    "folder": root,
                    "ext": ext.lstrip(".").upper(),
                    "category": "audio",
                    "size": sz,
                    "size_formatted": file_service.format_size(sz),
                    "modified_ts": mt,
                    "modified_formatted": "",
                    "is_cloud_placeholder": is_cph,
                })
                if len(tracks) >= 1500:
                    break
            if len(tracks) >= 1500:
                break
    except Exception:
        pass
    return jsonify({"success": True, "tracks": tracks})


@app.route("/api/preview-info", methods=["GET"])
def api_preview_info():
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    info = file_service.get_rich_file_preview_info(path, allow_cloud=allow_cloud)
    if isinstance(info, dict) and path:
        off_rel = _build_office_rel_url(path)
        if off_rel:
            info["office_url"] = off_rel
    return jsonify(info)


@app.route("/api/browse-folder", methods=["POST"])
def api_browse_folder():
    data = request.get_json(silent=True) or {}
    initial_dir = (data.get("initial_dir") or "").strip()
    chosen = ""
    try:
        import webview
        wins = getattr(webview, "windows", None) or []
        if wins:
            dlg_type = getattr(getattr(webview, "FileDialog", None), "FOLDER", getattr(webview, "FOLDER_DIALOG", 20))
            init_resolved = file_service.resolve_german_alias_path(initial_dir) if initial_dir else ""
            kwargs = {"directory": init_resolved} if init_resolved and os.path.isdir(init_resolved) else {}
            res = wins[0].create_file_dialog(dlg_type, **kwargs)
            if res and len(res) > 0:
                chosen = os.path.normpath(str(res[0]))
    except Exception:
        chosen = ""

    if not chosen:
        chosen = file_service.browse_folder_dialog(initial_dir)

    name = os.path.basename(chosen.rstrip("\\/")) or chosen if chosen else ""
    return jsonify({"success": bool(chosen), "path": chosen, "is_dir": True, "name": name})


@app.route("/api/browse-files", methods=["POST"])
def api_browse_files():
    """Öffnet den nativen Windows-Dateidialog für beliebige Dateien (Mehrfachauswahl) am Desktop."""
    data = request.get_json(silent=True) or {}
    initial_dir = (data.get("initial_dir") or "").strip()
    picked = []
    webview_opened = False
    try:
        import webview
        wins = getattr(webview, "windows", None) or []
        if wins:
            dlg_type = getattr(getattr(webview, "FileDialog", None), "OPEN", getattr(webview, "OPEN_DIALOG", 10))
            init_resolved = file_service.resolve_german_alias_path(initial_dir) if initial_dir else ""
            kwargs = {"allow_multiple": True, "file_types": ("Alle Dateien (*.*)",)}
            if init_resolved and os.path.isdir(init_resolved):
                kwargs["directory"] = init_resolved
            res = wins[0].create_file_dialog(dlg_type, **kwargs)
            webview_opened = True
            if res:
                for p in res:
                    sp = os.path.normpath(str(p))
                    if os.path.isfile(sp):
                        picked.append(sp)
    except Exception:
        picked = []

    if not picked and not webview_opened:
        picked = file_service.browse_any_files_dialog(initial_dir)

    items = []
    for p in picked:
        try:
            sz = os.path.getsize(p) if os.path.isfile(p) else 0
        except Exception:
            sz = 0
        items.append({
            "path": p,
            "name": os.path.basename(p.rstrip("\\/")) or p,
            "is_dir": False,
            "size": sz,
        })
    return jsonify({"success": bool(items), "items": items})


_SUBDIR_SKIP_NAMES = {
    "$recycle.bin",
    "system volume information",
    "recovery",
    "config.msi",
    "msocache",
    "$windows.~bt",
    "$windows.~ws",
    "perflogs",
    "windowsapps",
    "programdata",
}


def _build_dir_breadcrumbs(abs_path: str) -> list:
    norm = os.path.normpath(abs_path)
    drive, rest = os.path.splitdrive(norm)
    crumbs = []
    if drive:
        root = drive + os.sep
        crumbs.append({"name": drive, "path": root})
        cur = root
        for part in [p for p in rest.strip("\\/").split(os.sep) if p]:
            cur = os.path.join(cur, part)
            crumbs.append({"name": part, "path": cur})
    else:
        crumbs.append({"name": norm, "path": norm})
    return crumbs


def _collect_quick_folder_targets() -> list:
    targets = []
    seen = set()

    def _add(name: str, path: str, icon: str = "folder", group: str = "quick"):
        if not path:
            return
        try:
            abs_p = os.path.normpath(os.path.abspath(path))
        except Exception:
            return
        key = os.path.normcase(abs_p)
        if key in seen or not os.path.isdir(abs_p):
            return
        seen.add(key)
        targets.append({"name": name, "path": abs_p, "icon": icon, "group": group})

    # 1. Lokale Laufwerke (C:, D:, G:, ...) ganz zuoberst!
    all_locs = file_service.get_system_locations() or []
    for drv in sorted(file_service.get_all_local_drives() or [], key=lambda x: str(x).upper()):
        lbl = f"Festplatte ({drv[:2]})" if str(drv).upper().startswith("C:") else f"Laufwerk ({drv[:2]})"
        _add(lbl, drv, "hard-drive", "drive")
    for loc in all_locs:
        if isinstance(loc, dict) and loc.get("exists") and loc.get("icon") == "hard-drive" and loc.get("path"):
            _add(loc.get("name") or loc["path"], loc["path"], "hard-drive", "drive")

    # 2. USB-Sticks direkt danach
    usb_dir = file_service.find_usb_stick_data_dir()
    if usb_dir:
        _add(f"USB_Stick ({usb_dir[:2]})", usb_dir, "usb", "usb")
    for drv in (file_service.list_usb_drives() or []):
        if isinstance(drv, dict) and drv.get("path"):
            _add(drv.get("name") or drv["path"], drv["path"], "usb", "usb")

    # 3. Cloud-Ordner (OneDrive, iCloud, Google Drive)
    for loc in all_locs:
        if isinstance(loc, dict) and loc.get("exists") and loc.get("path") and loc.get("icon") in ("cloud", "google-drive", "arrows-rotate", "building"):
            _add(loc.get("name") or loc["path"], loc["path"], loc.get("icon") or "cloud", "cloud")

    # 4. Gespeicherte Favoriten
    for fav in (file_service.get_saved_paths() or []):
        if isinstance(fav, dict) and fav.get("path"):
            _add(fav.get("name") or os.path.basename(fav["path"]), fav["path"], "star", "fav")

    # 5. Übrige Standard-Ordner (Dokumente, Downloads, Desktop, Bilder)
    for loc in all_locs:
        if isinstance(loc, dict) and loc.get("exists") and loc.get("path") and loc.get("icon") not in ("hard-drive", "cloud", "google-drive", "arrows-rotate", "building"):
            _add(loc.get("name") or loc["path"], loc["path"], loc.get("icon") or "folder", "loc")

    return targets


@app.route("/api/list-subdirs", methods=["POST"])
def api_list_subdirs():
    """Listet Schnellziele oder Unterordner eines PC-Pfads (cloud-sicher, ohne Dateiinhalte zu laden)."""
    data = request.get_json(silent=True) or {}
    raw_path = (data.get("path") or "").strip()
    quick = _collect_quick_folder_targets()

    if not raw_path:
        return jsonify({
            "success": True,
            "is_root": True,
            "current": "",
            "parent": "",
            "breadcrumbs": [],
            "dirs": [],
            "quick_targets": quick,
        })

    resolved = file_service.resolve_german_alias_path(raw_path)
    abs_path = os.path.normpath(os.path.abspath(resolved))
    if not os.path.isdir(abs_path):
        return jsonify({
            "success": False,
            "error": f"Ordner nicht gefunden: {abs_path}",
            "quick_targets": quick,
        }), 400

    dirs = []
    try:
        with os.scandir(abs_path) as it:
            for entry in it:
                try:
                    name = entry.name
                    if not name or name.startswith(".") or name.lower() in _SUBDIR_SKIP_NAMES:
                        continue
                    if not entry.is_dir(follow_symlinks=False):
                        continue
                    dirs.append({
                        "name": name,
                        "path": os.path.normpath(entry.path),
                    })
                except OSError:
                    continue
    except OSError as exc:
        return jsonify({
            "success": False,
            "error": f"Ordner kann nicht gelesen werden: {exc}",
            "quick_targets": quick,
        }), 400

    dirs.sort(key=lambda d: d["name"].lower())
    truncated = len(dirs) > 400
    if truncated:
        dirs = dirs[:400]

    parent = os.path.dirname(abs_path.rstrip("\\/"))
    if os.path.normcase(parent) == os.path.normcase(abs_path):
        parent = ""
    elif parent and len(parent) == 2 and parent[1] == ":":
        parent = parent + os.sep

    return jsonify({
        "success": True,
        "is_root": False,
        "current": abs_path,
        "parent": parent,
        "breadcrumbs": _build_dir_breadcrumbs(abs_path),
        "dirs": dirs,
        "truncated": truncated,
        "quick_targets": quick,
    })


@app.route("/api/create-subdir", methods=["POST"])
def api_create_subdir():
    """Legt einen neuen Unterordner im gewählten Zielverzeichnis an."""
    data = request.get_json(silent=True) or {}
    raw_parent = (data.get("parent") or "").strip()
    raw_name = (data.get("name") or "").strip()
    if not raw_parent:
        return jsonify({"success": False, "error": "Bitte zuerst einen übergeordneten Ordner wählen."}), 400
    if not raw_name:
        return jsonify({"success": False, "error": "Bitte einen Ordnernamen eingeben."}), 400
    if raw_name in (".", "..") or any(ch in raw_name for ch in '<>:"/\\|?*'):
        return jsonify({"success": False, "error": "Ungültige Zeichen im Ordnernamen (keine / \\ : * ? \" < > |)."}), 400

    parent_abs = os.path.normpath(os.path.abspath(file_service.resolve_german_alias_path(raw_parent)))
    if not os.path.isdir(parent_abs):
        return jsonify({"success": False, "error": f"Übergeordneter Ordner existiert nicht: {parent_abs}"}), 400

    clean_name = raw_name.rstrip(" .")
    if not clean_name:
        return jsonify({"success": False, "error": "Ungültiger Ordnername."}), 400

    target_abs = os.path.normpath(os.path.join(parent_abs, clean_name))
    try:
        if os.path.commonpath([parent_abs, target_abs]) != parent_abs:
            return jsonify({"success": False, "error": "Ungültiger Zielpfad."}), 400
    except ValueError:
        return jsonify({"success": False, "error": "Ungültiger Zielpfad."}), 400

    try:
        os.makedirs(target_abs, exist_ok=True)
    except OSError as exc:
        return jsonify({"success": False, "error": f"Ordner konnte nicht erstellt werden: {exc}"}), 400

    return jsonify({
        "success": True,
        "path": target_abs,
        "name": clean_name,
    })


@app.route("/api/copy-or-move-files", methods=["POST"])
def api_copy_or_move_files():
    data = request.get_json(silent=True) or {}
    items = data.get("items") or data.get("paths") or []
    target_dir = (data.get("target_dir") or "").strip()
    mode = data.get("mode", "copy")
    use_category_subfolder = bool(data.get("use_category_subfolder", False))
    res = file_service.copy_or_move_files(
        items=items,
        target_base_dir=target_dir,
        mode=mode,
        use_category_subfolder=use_category_subfolder,
    )
    status_code = 200 if res.get("success") else 400
    return jsonify(res), status_code


@app.route("/api/transfer/start", methods=["POST"])
def api_transfer_start():
    data = request.get_json(silent=True) or {}
    items = data.get("items") or data.get("paths") or []
    target_dir = (data.get("target_dir") or "").strip()
    mode = data.get("mode", "copy")
    use_category_subfolder = bool(data.get("use_category_subfolder", False))
    res = file_service.start_transfer_job(
        items=items,
        target_base_dir=target_dir,
        mode=mode,
        use_category_subfolder=use_category_subfolder,
    )
    return jsonify(res), (200 if res.get("success") else 400)


@app.route("/api/transfer/status/<job_id>", methods=["GET"])
def api_transfer_status(job_id):
    res = file_service.get_transfer_job_status(job_id)
    return jsonify(res), (200 if res.get("success") else 404)


@app.route("/api/transfer/cancel/<job_id>", methods=["POST"])
def api_transfer_cancel(job_id):
    data = request.get_json(silent=True) or {}
    auto_undo = bool(data.get("auto_undo", False))
    res = file_service.cancel_transfer_job(job_id, auto_undo=auto_undo)
    return jsonify(res), (200 if res.get("success") else 404)


@app.route("/api/transfer/undo/<job_id>", methods=["POST"])
def api_transfer_undo(job_id):
    res = file_service.undo_transfer_job(job_id)
    return jsonify(res), (200 if res.get("success") else 400)


def _win_clipboard_read() -> str:
    if os.name != "nt":
        return ""
    import ctypes
    from ctypes import wintypes
    CF_UNICODETEXT = 13
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL
    user32.GetClipboardData.argtypes = [wintypes.UINT]
    user32.GetClipboardData.restype = wintypes.HANDLE
    kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalLock.restype = wintypes.LPVOID
    kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalUnlock.restype = wintypes.BOOL

    if not user32.OpenClipboard(None):
        return ""
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            return ""
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            return ""
        try:
            return ctypes.wstring_at(ptr)
        finally:
            kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()


def _win_clipboard_write(text: str) -> bool:
    if os.name != "nt":
        return False
    import ctypes
    from ctypes import wintypes
    CF_UNICODETEXT = 13
    GMEM_MOVEABLE = 0x0002
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.EmptyClipboard.argtypes = []
    user32.EmptyClipboard.restype = wintypes.BOOL
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL
    user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
    user32.SetClipboardData.restype = wintypes.HANDLE
    kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
    kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalLock.restype = wintypes.LPVOID
    kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalUnlock.restype = wintypes.BOOL

    data = (text or "").encode("utf-16-le") + b"\x00\x00"
    if not user32.OpenClipboard(None):
        return False
    try:
        user32.EmptyClipboard()
        hmem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not hmem:
            return False
        ptr = kernel32.GlobalLock(hmem)
        if not ptr:
            return False
        try:
            ctypes.memmove(ptr, data, len(data))
        finally:
            kernel32.GlobalUnlock(hmem)
        user32.SetClipboardData(CF_UNICODETEXT, hmem)
        return True
    finally:
        user32.CloseClipboard()


@app.route("/api/clipboard/read", methods=["GET"])
def api_clipboard_read():
    try:
        return jsonify({"success": True, "text": _win_clipboard_read()})
    except Exception as exc:
        return jsonify({"success": False, "text": "", "error": str(exc)}), 500


@app.route("/api/clipboard/write", methods=["POST"])
def api_clipboard_write():
    data = request.get_json(silent=True) or {}
    text = str(data.get("text") or "")
    try:
        ok = _win_clipboard_write(text)
        return jsonify({"success": ok})
    except Exception as exc:
        return jsonify({"success": False, "error": str(exc)}), 500


@app.route("/api/handoff-seven-folder", methods=["POST"])
def api_handoff_seven_folder():
    """Übergibt markierte Dateien oder einen Ordner an 7-Ordner-Pro (startet es bei Bedarf automatisch)."""
    data = request.get_json(silent=True) or {}
    paths = data.get("paths") or []
    folder_path = data.get("folder_path")
    target_dir = data.get("target_dir")
    theme = data.get("theme")
    res = file_service.send_to_seven_folder(
        paths=paths if isinstance(paths, list) else [],
        folder_path=folder_path,
        target_dir=target_dir,
        theme=theme if theme in ("light", "dark") else None,
    )
    return jsonify(res), (200 if res.get("success") else 400)


@app.route("/api/bridge/theme", methods=["GET", "POST"])
def api_bridge_theme():
    """Liest oder setzt das gemeinsame Hell/Dunkel-Theme fuer beide Apps."""
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        t = file_service.set_shared_theme(data.get("theme") or "light")
        return jsonify({"success": True, "theme": t})
    return jsonify({"success": True, "theme": file_service.get_shared_theme()})


_BRIDGE_LOCK = threading.Lock()
_ACTIVE_CLIENTS: dict[str, float] = {}
_PENDING_OPEN_QUEUE: list[dict] = []

_DESKTOP_TRAY_LOCK = threading.Lock()
_DESKTOP_TRAY_STATE = {
    "enabled": False,
    "allow_real_close": False,
    "balloon_shown": False,
    "window_visible": False,
    "win": None,
    "form": None,
    "notify_icon": None,
    "tray_icon_obj": None,
    "context_menu": None,
    "handlers": [],
    "port": 5005,
}


def _dispose_tray_on_ui_thread():
    ni = _DESKTOP_TRAY_STATE.get("notify_icon")
    if ni is not None:
        try:
            ni.Visible = False
        except Exception:
            pass
        try:
            ni.Dispose()
        except Exception:
            pass
        _DESKTOP_TRAY_STATE["notify_icon"] = None
    cm = _DESKTOP_TRAY_STATE.get("context_menu")
    if cm is not None:
        try:
            cm.Dispose()
        except Exception:
            pass
        _DESKTOP_TRAY_STATE["context_menu"] = None
    ico = _DESKTOP_TRAY_STATE.get("tray_icon_obj")
    if ico is not None:
        try:
            ico.Dispose()
        except Exception:
            pass
        _DESKTOP_TRAY_STATE["tray_icon_obj"] = None
    _DESKTOP_TRAY_STATE["enabled"] = False


def _cleanup_tray_icon():
    """Entfernt das System-Tray-Icon sauber ohne Geister-Symbol in der Taskleiste."""
    try:
        form = _DESKTOP_TRAY_STATE.get("form")
        if form is not None and not getattr(form, "IsDisposed", True):
            from System import Action
            if getattr(form, "InvokeRequired", False):
                form.Invoke(Action(_dispose_tray_on_ui_thread))
            else:
                _dispose_tray_on_ui_thread()
            return
    except Exception:
        pass
    try:
        _dispose_tray_on_ui_thread()
    except Exception:
        pass


import atexit
atexit.register(_cleanup_tray_icon)
atexit.register(_stop_all_photo_live_channels)


def _restore_desktop_window(open_path: str = "") -> bool:
    """Zeigt das versteckte oder minimierte Desktop-Fenster (WebView2) sofort wieder im Vordergrund an."""
    form = _DESKTOP_TRAY_STATE.get("form")
    if form is None:
        return False
    if open_path:
        with _BRIDGE_LOCK:
            _PENDING_OPEN_QUEUE.append({"open_path": open_path, "focus": True})
    res = {"ok": False}
    try:
        import ctypes
        import System.Windows.Forms as WinForms
        from System import Action

        def _show_ui():
            try:
                if getattr(form, "IsDisposed", False):
                    return
                if not form.Visible:
                    form.Show()
                if form.WindowState == WinForms.FormWindowState.Minimized:
                    form.WindowState = WinForms.FormWindowState.Maximized
                try:
                    form.TopMost = True
                    form.TopMost = False
                except Exception:
                    pass
                form.Activate()
                try:
                    hwnd = int(form.Handle.ToInt64())
                    user32 = ctypes.windll.user32
                    user32.ShowWindow(hwnd, 9 if user32.IsIconic(hwnd) else 5)
                    user32.SetForegroundWindow(hwnd)
                except Exception:
                    pass
                _DESKTOP_TRAY_STATE["window_visible"] = True
                res["ok"] = True
            except Exception:
                pass

        if getattr(form, "InvokeRequired", False):
            form.Invoke(Action(_show_ui))
        else:
            _show_ui()
    except Exception:
        pass
    return res["ok"]


def _hide_desktop_window_to_tray(show_balloon: bool = True) -> bool:
    """Versteckt das Desktop-Fenster in den Infobereich (Tray), während HTTP & HTTPS weiterlaufen."""
    form = _DESKTOP_TRAY_STATE.get("form")
    if form is None:
        return False
    res = {"ok": False}
    try:
        import System.Windows.Forms as WinForms
        from System import Action

        def _hide_ui():
            try:
                if getattr(form, "IsDisposed", False):
                    return
                form.Hide()
                _DESKTOP_TRAY_STATE["window_visible"] = False
                ni = _DESKTOP_TRAY_STATE.get("notify_icon")
                if show_balloon and ni is not None and not _DESKTOP_TRAY_STATE.get("balloon_shown"):
                    _DESKTOP_TRAY_STATE["balloon_shown"] = True
                    try:
                        ip = file_service.get_local_ip() or "localhost"
                        port = int(_DESKTOP_TRAY_STATE.get("port") or 5005)
                        ni.BalloonTipTitle = "Datei-Suchmaschine Pro"
                        ni.BalloonTipText = (
                            f"Läuft im Hintergrund weiter (iPhone & iPad: http://{ip}:{port}). "
                            "Klick auf das Symbol neben der Uhr öffnet das Fenster wieder."
                        )
                        ni.BalloonTipIcon = WinForms.ToolTipIcon.Info
                        ni.ShowBalloonTip(3500)
                    except Exception:
                        pass
                res["ok"] = True
            except Exception:
                pass

        if getattr(form, "InvokeRequired", False):
            form.Invoke(Action(_hide_ui))
        else:
            _hide_ui()
    except Exception:
        pass
    return res["ok"]


def _quit_desktop_app_completely():
    """Beendet Desktop-Fenster, System-Tray und Hintergrund-Server (HTTP/HTTPS) sauber komplett."""
    _DESKTOP_TRAY_STATE["allow_real_close"] = True
    _DESKTOP_TRAY_STATE["window_visible"] = False
    _stop_all_photo_live_channels()
    _cleanup_tray_icon()
    try:
        form = _DESKTOP_TRAY_STATE.get("form")
        if form is not None and not getattr(form, "IsDisposed", True):
            import System.Windows.Forms as WinForms
            from System import Action

            def _close_ui():
                try:
                    form.Close()
                except Exception:
                    pass
                try:
                    WinForms.Application.Exit()
                except Exception:
                    pass

            if getattr(form, "InvokeRequired", False):
                form.BeginInvoke(Action(_close_ui))
            else:
                _close_ui()
    except Exception:
        pass

    def _force_exit_fallback():
        time.sleep(1.2)
        os._exit(0)

    threading.Thread(target=_force_exit_fallback, daemon=True).start()


def _install_windows_tray_and_close_guard(win, port: int = 5005) -> bool:
    """Installiert natives Windows-System-Tray-Icon + Schließen-in-Hintergrund für das WebView2-Fenster."""
    if os.name != "nt":
        return False
    form = getattr(win, "native", None)
    if form is None:
        return False
    ok_box = {"ok": False}
    try:
        import webbrowser
        import System.Windows.Forms as WinForms
        import System.Drawing as Drawing
        from System import Action

        def _setup_ui():
            try:
                if getattr(form, "IsDisposed", False):
                    return
                with _DESKTOP_TRAY_LOCK:
                    if _DESKTOP_TRAY_STATE.get("notify_icon") is not None:
                        ok_box["ok"] = True
                        return
                    _DESKTOP_TRAY_STATE["win"] = win
                    _DESKTOP_TRAY_STATE["form"] = form
                    _DESKTOP_TRAY_STATE["port"] = int(port)
                    _DESKTOP_TRAY_STATE["allow_real_close"] = False
                    _DESKTOP_TRAY_STATE["window_visible"] = bool(form.Visible)

                    icon_path = _resolve_app_icon()
                    tray_ico = None
                    if icon_path and os.path.isfile(icon_path):
                        try:
                            tray_ico = Drawing.Icon(icon_path)
                        except Exception:
                            tray_ico = None
                    if tray_ico is None:
                        tray_ico = Drawing.SystemIcons.Application

                    local_ip = file_service.get_local_ip() or "localhost"
                    tip = f"Datei-Suchmaschine Pro {file_service.APP_VERSION} ({local_ip}:{port})"
                    if len(tip) > 63:
                        tip = f"Datei-Suchmaschine Pro {file_service.APP_VERSION}"[:63]

                    menu = WinForms.ContextMenuStrip()

                    item_open = WinForms.ToolStripMenuItem("Fenster öffnen")
                    try:
                        item_open.Font = Drawing.Font(item_open.Font, Drawing.FontStyle.Bold)
                    except Exception:
                        pass

                    item_browser = WinForms.ToolStripMenuItem(f"Im Browser öffnen (localhost:{port})")
                    item_copy_url = WinForms.ToolStripMenuItem(f"iPhone / iPad URL kopieren ({local_ip}:{port})")
                    item_sep = WinForms.ToolStripSeparator()
                    item_restart = WinForms.ToolStripMenuItem("Neu starten")
                    item_quit = WinForms.ToolStripMenuItem("Komplett beenden (Server stoppen)")

                    def _on_open(_s, _e):
                        _restore_desktop_window()

                    def _on_browser(_s, _e):
                        try:
                            webbrowser.open(f"http://localhost:{port}/")
                        except Exception:
                            pass

                    def _on_copy_url(_s, _e):
                        try:
                            cur_ip = file_service.get_local_ip() or local_ip
                            url_str = f"http://{cur_ip}:{port}"
                            WinForms.Clipboard.SetText(url_str)
                            ni_ref = _DESKTOP_TRAY_STATE.get("notify_icon")
                            if ni_ref is not None:
                                ni_ref.BalloonTipTitle = "Datei-Suchmaschine Pro"
                                ni_ref.BalloonTipText = f"Adresse kopiert: {url_str}"
                                ni_ref.BalloonTipIcon = WinForms.ToolTipIcon.Info
                                ni_ref.ShowBalloonTip(2200)
                        except Exception:
                            pass

                    def _on_restart(_s, _e):
                        _spawn_clean_restart(delay_sec=0.25, keep_headless=False, sync_newer_local_exe=True)

                    def _on_quit(_s, _e):
                        _quit_desktop_app_completely()

                    def _on_tray_mouse_up(_s, args):
                        try:
                            if args.Button == WinForms.MouseButtons.Left:
                                _restore_desktop_window()
                        except Exception:
                            pass

                    def _on_form_closing(_s, args):
                        try:
                            reason = getattr(args, "CloseReason", None)
                            is_sys_shutdown = reason in (
                                WinForms.CloseReason.WindowsShutDown,
                                WinForms.CloseReason.ApplicationExitCall,
                            )
                            if _DESKTOP_TRAY_STATE.get("allow_real_close") or is_sys_shutdown:
                                _DESKTOP_TRAY_STATE["allow_real_close"] = True
                                args.Cancel = False
                                _dispose_tray_on_ui_thread()
                                _DESKTOP_TRAY_STATE["window_visible"] = False
                                return
                            args.Cancel = True
                            _DESKTOP_TRAY_STATE["window_visible"] = False

                            def _deferred_hide():
                                try:
                                    if getattr(form, "IsDisposed", False):
                                        return
                                    form.Hide()
                                    ni_ref = _DESKTOP_TRAY_STATE.get("notify_icon")
                                    if ni_ref is not None and not _DESKTOP_TRAY_STATE.get("balloon_shown"):
                                        _DESKTOP_TRAY_STATE["balloon_shown"] = True
                                        try:
                                            cur_ip = file_service.get_local_ip() or "localhost"
                                            ni_ref.BalloonTipTitle = "Datei-Suchmaschine Pro"
                                            ni_ref.BalloonTipText = (
                                                f"Läuft im Hintergrund weiter (iPhone & iPad: http://{cur_ip}:{port}). "
                                                "Klick auf das Symbol neben der Uhr öffnet das Fenster wieder."
                                            )
                                            ni_ref.BalloonTipIcon = WinForms.ToolTipIcon.Info
                                            ni_ref.ShowBalloonTip(3500)
                                        except Exception:
                                            pass
                                except Exception:
                                    pass

                            form.BeginInvoke(Action(_deferred_hide))
                        except Exception:
                            pass

                    item_open.Click += _on_open
                    item_browser.Click += _on_browser
                    item_copy_url.Click += _on_copy_url
                    item_restart.Click += _on_restart
                    item_quit.Click += _on_quit

                    menu.Items.Add(item_open)
                    menu.Items.Add(item_browser)
                    menu.Items.Add(item_copy_url)
                    menu.Items.Add(item_sep)
                    menu.Items.Add(item_restart)
                    menu.Items.Add(item_quit)

                    ni = WinForms.NotifyIcon()
                    ni.Icon = tray_ico
                    ni.Text = tip
                    ni.ContextMenuStrip = menu
                    ni.MouseUp += _on_tray_mouse_up
                    ni.DoubleClick += _on_open
                    ni.Visible = True

                    fc_handler = WinForms.FormClosingEventHandler(_on_form_closing)
                    form.FormClosing += fc_handler

                    try:
                        from Microsoft.Win32 import SystemEvents
                        def _on_session_ending(_s, _e):
                            _DESKTOP_TRAY_STATE["allow_real_close"] = True
                            _dispose_tray_on_ui_thread()
                        SystemEvents.SessionEnding += _on_session_ending
                    except Exception:
                        _on_session_ending = None

                    _DESKTOP_TRAY_STATE["tray_icon_obj"] = tray_ico
                    _DESKTOP_TRAY_STATE["context_menu"] = menu
                    _DESKTOP_TRAY_STATE["notify_icon"] = ni
                    _DESKTOP_TRAY_STATE["handlers"] = [
                        _on_open, _on_browser, _on_copy_url, _on_restart, _on_quit,
                        _on_tray_mouse_up, _on_form_closing, fc_handler, _on_session_ending,
                    ]
                    _DESKTOP_TRAY_STATE["enabled"] = True
                    ok_box["ok"] = True
            except Exception:
                pass

        if getattr(form, "InvokeRequired", False):
            form.Invoke(Action(_setup_ui))
        else:
            _setup_ui()
    except Exception:
        pass
    return ok_box["ok"]


def _focus_existing_suchmaschine_window() -> bool:
    """Bringt ein bereits offenes Edge-App- oder Browser-Fenster von 'Datei-Suchmaschine Pro' in den Vordergrund."""
    if os.name != "nt":
        return False
    try:
        import ctypes
        user32 = ctypes.windll.user32
        found = []

        @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        def _enum_cb(hwnd, _lp):
            if not user32.IsWindowVisible(hwnd):
                return True
            ln = user32.GetWindowTextLengthW(hwnd)
            if ln <= 0:
                return True
            tbuf = ctypes.create_unicode_buffer(ln + 1)
            user32.GetWindowTextW(hwnd, tbuf, ln + 1)
            title = tbuf.value
            if "datei-suchmaschine" in title.lower():
                cbuf = ctypes.create_unicode_buffer(128)
                user32.GetClassNameW(hwnd, cbuf, 128)
                if cbuf.value not in ("CabinetWClass", "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS"):
                    found.append(hwnd)
                    return False
            return True

        user32.EnumWindows(_enum_cb, 0)
        if found:
            hwnd = found[0]
            user32.ShowWindow(hwnd, 9 if user32.IsIconic(hwnd) else 5)
            user32.SetForegroundWindow(hwnd)
            return True
    except Exception:
        pass
    return False


def _find_msedge_exe() -> str:
    """Sucht Microsoft Edge (msedge.exe) fuer den tabfreien App-Modus."""
    import shutil
    found = shutil.which("msedge") or shutil.which("msedge.exe")
    if found and os.path.isfile(found):
        return found
    candidates = [
        os.path.join(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("PROGRAMFILES", r"C:\Program Files"), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    return ""


def _resolve_app_icon() -> str:
    """Findet das Embedded-/Projekt-Icon (.ico) fuer das Desktop-Fenster."""
    bases = []
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", "")
        if meipass:
            bases.append(meipass)
        bases.append(os.path.dirname(sys.executable))
    bases.append(os.path.dirname(os.path.abspath(__file__)))
    for b in bases:
        for name in ("app_icon.ico", "Suchmaschine.ico"):
            p = os.path.join(b, name)
            if os.path.isfile(p):
                return p
    return ""


def _wait_for_port(port: int, timeout: float = 6.0) -> bool:
    import socket
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(0.2)
        try:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                return True
        except Exception:
            pass
        finally:
            try:
                s.close()
            except Exception:
                pass
        time.sleep(0.1)
    return False


def _launch_desktop_window(url: str, port: int = 5005) -> bool:
    """Oeffnet die Datei-Suchmaschine als echtes Windows-Desktop-Fenster (WebView2, 1 Taskleisten-Icon)
    mit System-Tray-Hintergrundbetrieb beim Schließen des Fensters."""
    if os.name == "nt" and not getattr(sys, "frozen", False):
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("DateiSuchmaschine.Pro.1")
        except Exception:
            pass
    try:
        import tempfile
        import webview

        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
        storage_dir = os.environ.get("DSM_WEBVIEW_STORAGE") or os.path.join(
            os.environ.get("LOCALAPPDATA") or tempfile.gettempdir(),
            "DateiSuchmaschinePro",
            "WebView2",
        )
        os.makedirs(storage_dir, exist_ok=True)
        icon_path = _resolve_app_icon() or None
        win = webview.create_window(
            f"Datei-Suchmaschine Pro  {file_service.APP_VERSION}",
            url,
            width=1380,
            height=880,
            min_size=(1085, 660),
            maximized=True,
            text_select=True,
            zoomable=True,
            background_color="#f8fafc",
        )

        def _on_pywebview_closing():
            if _DESKTOP_TRAY_STATE.get("allow_real_close"):
                return True
            if _DESKTOP_TRAY_STATE.get("enabled"):
                return False
            return True

        try:
            win.events.closing += _on_pywebview_closing
        except Exception:
            pass

        _first_shown = {"done": False}

        def _on_window_ready(w):
            import time as _time
            # Warten bis das native WinForms-Fenster existiert, dann Tray-Icon & Close-to-Tray aktivieren
            for _ in range(100):
                native = getattr(w, "native", None)
                if native is not None and getattr(native, "IsHandleCreated", False):
                    _install_windows_tray_and_close_guard(w, port=port)
                    break
                _time.sleep(0.05)
            try:
                w.maximize()
                _time.sleep(0.15)
                w.maximize()
                _DESKTOP_TRAY_STATE["window_visible"] = True
            except Exception:
                pass

        def _on_first_shown(*_):
            _DESKTOP_TRAY_STATE["window_visible"] = True
            if not _first_shown["done"]:
                _first_shown["done"] = True
                try:
                    win.maximize()
                except Exception:
                    pass

        try:
            win.events.shown += _on_first_shown
        except Exception:
            pass
        webview.start(
            _on_window_ready,
            win,
            gui="edgechromium" if os.name == "nt" else None,
            icon=icon_path,
            private_mode=False,
            storage_path=storage_dir,
        )
        _cleanup_tray_icon()
        return True
    except Exception:
        _cleanup_tray_icon()
        return False


def _open_suchmaschine_app_window(url: str):
    """Fallback-Fensterstart ueber Edge --app oder Standardbrowser, falls WebView2 nicht startet."""
    import subprocess
    import webbrowser
    edge = _find_msedge_exe() if os.name == "nt" else ""
    if edge:
        try:
            flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            subprocess.Popen([edge, f"--app={url}", "--start-maximized"], creationflags=flags)
            return
        except Exception:
            pass
    webbrowser.open(url)


def _activate_running_suchmaschine(port: int, open_path: str = "") -> bool:
    """Prueft ueber Bridge-API und Win32-Fenster, ob bereits ein Fenster offen (oder im Tray) ist und holt es nach vorn."""
    import json
    import urllib.request
    reused = False
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/bridge/open-in-active",
            data=json.dumps({"path": open_path, "focus": True}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=2.5) as resp:
            body = json.loads(resp.read().decode("utf-8") or "{}")
            reused = bool(body.get("reused_existing") or body.get("restored_from_tray"))
    except Exception:
        reused = False
    if reused:
        return True
    focused = _focus_existing_suchmaschine_window()
    return reused or focused


@app.route("/api/bridge/poll", methods=["GET"])
def api_bridge_poll():
    """Herzschlag geöffneter Fenster (Edge-App/Browser) + Auslieferung ausstehender Ordner-Aufträge."""
    client_id = (request.args.get("client_id") or "").strip()[:80]
    now = time.monotonic()
    cmd = None
    with _BRIDGE_LOCK:
        for cid in [k for k, ts in _ACTIVE_CLIENTS.items() if now - ts > 8.0]:
            _ACTIVE_CLIENTS.pop(cid, None)
        if client_id:
            _ACTIVE_CLIENTS[client_id] = now
        if _PENDING_OPEN_QUEUE:
            cmd = _PENDING_OPEN_QUEUE.pop(0)
    return jsonify({
        "ok": True,
        "command": cmd,
    })


@app.route("/api/zoom", methods=["GET", "POST"])
def api_webview_zoom():
    """Liest oder setzt den echten nativen WebView2-Zoom (z. B. 1.0 = 100%)."""
    desired = None
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        try:
            desired = max(0.5, min(2.0, float(data.get("factor", 1.0))))
        except Exception:
            desired = 1.0

    applied = False
    current = desired if desired is not None else 1.0
    try:
        import webview
        wins = getattr(webview, "windows", None) or []
        if wins and getattr(wins[0], "native", None) is not None:
            form = wins[0].native
            wv = getattr(form, "webview", None) or getattr(getattr(form, "browser", None), "webview", None)
            if wv is not None:
                from System import Action
                res_box = {"val": current, "ok": False}

                def _run():
                    try:
                        if desired is not None:
                            wv.ZoomFactor = float(desired)
                        res_box["val"] = float(wv.ZoomFactor)
                        res_box["ok"] = True
                    except Exception:
                        pass

                form.Invoke(Action(_run))
                current = res_box["val"]
                applied = res_box["ok"]
    except Exception:
        pass

    return jsonify({
        "success": True,
        "native_applied": applied,
        "factor": round(float(current), 2),
        "percent": int(round(float(current) * 100)),
    })


@app.route("/api/view-presets", methods=["GET", "POST"])
def api_view_presets():
    """Speichert oder liefert die 3 dauerhaften Ansichts-Profile (Ansicht_1 bis Ansicht_3) in config.json."""
    cfg = file_service.load_config() or {}
    presets = cfg.get("view_presets") if isinstance(cfg.get("view_presets"), dict) else {}
    if not presets and isinstance(cfg.get("default_view"), dict):
        presets = {"1": cfg["default_view"]}

    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        slot = str(data.get("slot") or "1").strip()
        if slot not in ("1", "2", "3"):
            return jsonify({"success": False, "error": "Ungültiger Slot (nur 1–3)"}), 400
        if data.get("clear"):
            presets.pop(slot, None)
        else:
            preset = data.get("preset")
            if not isinstance(preset, dict):
                return jsonify({"success": False, "error": "Ungültige Ansichtsdaten"}), 400
            presets[slot] = preset
        cfg["view_presets"] = presets
        if "1" in presets:
            cfg["default_view"] = presets["1"]
        file_service.save_config(cfg)
        return jsonify({"success": True, "view_presets": presets})

    return jsonify({"success": True, "view_presets": presets})


@app.route("/api/default-view", methods=["GET", "POST"])
def api_default_view():
    """Speichert oder liefert die persönliche Lieblings-Standardansicht dauerhaft in config.json."""
    cfg = file_service.load_config() or {}
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        if data.get("clear"):
            cfg.pop("default_view", None)
            file_service.save_config(cfg)
            return jsonify({"success": True, "default_view": None})
        preset = data.get("default_view")
        if not isinstance(preset, dict):
            return jsonify({"success": False, "error": "Ungültige Ansichtsdaten"}), 400
        cfg["default_view"] = preset
        file_service.save_config(cfg)
        return jsonify({"success": True, "default_view": preset})
    return jsonify({"success": True, "default_view": cfg.get("default_view")})


@app.route("/api/quick-favorites", methods=["GET", "POST"])
def api_quick_favorites():
    """Speichert oder liefert die angepinnten Schnellauswahl-Ordner (Favoriten-Alben) in config.json."""
    cfg = file_service.load_config() or {}
    raw = cfg.get("quick_folder_favorites")
    favs = [str(p).strip() for p in raw if isinstance(p, str) and p.strip()] if isinstance(raw, list) else []
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        if isinstance(data.get("favorites"), list):
            seen = set()
            cleaned = []
            for p in data["favorites"]:
                s = str(p or "").strip().rstrip("\\/")
                if s and s.lower() not in seen:
                    seen.add(s.lower())
                    cleaned.append(s)
            favs = cleaned
            cfg["quick_folder_favorites"] = favs
            file_service.save_config(cfg)
    return jsonify({"success": True, "favorites": favs})


@app.route("/api/restart-local", methods=["POST"])
def api_restart_local():
    """Startet die lokale Datei-Suchmaschine (inkl. Desktop-Fenster bzw. Server) sauber neu und übernimmt ggf. eine neuere lokale EXE."""
    data = request.get_json(silent=True) or {}
    # Nur headless neu starten, wenn der aktuelle Prozess selbst mit --no-browser gestartet wurde
    # (oder headless explizit per API erzwungen wird). Im normalen Desktop-Modus wird das App-Fenster sauber neu geöffnet!
    if "headless" in data and data.get("headless") is not None:
        keep_headless = bool(data.get("headless"))
    else:
        keep_headless = ("--no-browser" in sys.argv)
    _spawn_clean_restart(delay_sec=0.35, keep_headless=keep_headless, sync_newer_local_exe=True)
    return jsonify({
        "success": True,
        "restarting": True,
        "mode": "headless" if keep_headless else "desktop",
        "version": file_service.APP_VERSION,
    })


@app.route("/api/desktop/window-action", methods=["POST"])
def api_desktop_window_action():
    """Lokale Steuerung des Desktop-Fensters & Hintergrund-Trays (nur localhost erlaubt)."""
    if _is_remote_request():
        return abort(403)
    data = request.get_json(silent=True) or {}
    action = (data.get("action") or "status").strip().lower()
    ok = True
    if action == "show":
        ok = _restore_desktop_window(open_path=(data.get("path") or "").strip())
    elif action == "hide":
        ok = _hide_desktop_window_to_tray(show_balloon=bool(data.get("balloon", False)))
    elif action == "quit":
        threading.Thread(target=lambda: (time.sleep(0.15), _quit_desktop_app_completely()), daemon=True).start()
        ok = True
    return jsonify({
        "success": ok,
        "action": action,
        "background_tray_enabled": bool(_DESKTOP_TRAY_STATE.get("enabled")),
        "desktop_window_visible": bool(_DESKTOP_TRAY_STATE.get("window_visible")),
    })


@app.route("/api/bridge/open-in-active", methods=["POST"])
def api_bridge_open_in_active():
    """Übergibt einen Pfad an eine bereits offene (oder im Tray versteckte) Instanz ohne neues Fenster zu öffnen."""
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    restored_desktop = _restore_desktop_window(open_path=path)
    now = time.monotonic()
    with _BRIDGE_LOCK:
        for cid in [k for k, ts in _ACTIVE_CLIENTS.items() if now - ts > 8.0]:
            _ACTIVE_CLIENTS.pop(cid, None)
        active_count = len(_ACTIVE_CLIENTS)
        if active_count > 0 and not restored_desktop:
            _PENDING_OPEN_QUEUE.append({"open_path": path, "focus": True})
    focused = True if restored_desktop else (_focus_existing_suchmaschine_window() if active_count > 0 else False)
    return jsonify({
        "success": True,
        "reused_existing": bool(restored_desktop or active_count > 0),
        "restored_from_tray": bool(restored_desktop),
        "active_clients": active_count,
        "focused": focused,
    })


try:
    file_service.register_suchmaschine_bridge(port=5005)
except Exception:
    pass


if __name__ == "__main__":
    # 1. Behandle 'suchmaschine://' Protokoll-Aufrufe (für Standalone-EXE ohne Python)
    if len(sys.argv) > 1 and sys.argv[1].startswith("suchmaschine://"):
        try:
            import launcher
            launcher.handle_uri(sys.argv[1])
        except Exception:
            pass
        sys.exit(0)

    import socket
    import urllib.parse
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    port = int(os.environ.get("DSM_PORT") or 5005)

    open_path_arg = ""
    if "--open-path" in sys.argv:
        p_idx = sys.argv.index("--open-path")
        if p_idx + 1 < len(sys.argv):
            open_path_arg = sys.argv[p_idx + 1].strip()
    start_url = f"http://localhost:{port}/"
    if open_path_arg:
        start_url = f"http://localhost:{port}/?open_path={urllib.parse.quote(open_path_arg)}"

    # 2. Prüfen, ob bereits eine Instanz auf dem Port läuft (connect_ex erkennt zuverlässig auch 0.0.0.0-Bind unter Windows!)
    server_already_running = False
    try:
        sc = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sc.settimeout(0.4)
        if sc.connect_ex(("127.0.0.1", port)) == 0:
            server_already_running = True
        sc.close()
    except Exception:
        pass
    if not server_already_running:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("0.0.0.0", port))
            s.close()
        except OSError:
            server_already_running = True

    if server_already_running:
        # Server läuft bereits: Bestehende Instanz fokussieren (oder Desktop-Fenster oeffnen, falls Server headless lief)
        if "--no-browser" not in sys.argv:
            try:
                if not _activate_running_suchmaschine(port, open_path=open_path_arg):
                    if not _launch_desktop_window(start_url, port=port):
                        _open_suchmaschine_app_window(start_url)
            except Exception:
                pass
        sys.exit(0)

    local_ip = file_service.get_local_ip()
    https_port = int(os.environ.get("DSM_HTTPS_PORT") or 5443)
    https_ok = _start_https_server_thread(https_port=https_port)
    print(f"Datei-Suchmaschine laeuft auf:")
    print(f"  - Lokal:          http://localhost:{port}")
    print(f"  - iPad / iPhone:  http://{local_ip}:{port}")
    if https_ok:
        print(f"  - iPhone HTTPS:   https://{local_ip}:{https_port} (Direkt in Excel/Word öffnen)")
        print(f"  - iPhone Setup:   http://{local_ip}:{port}/api/mobile-setup")

    if "--no-browser" in sys.argv:
        # Reiner Hintergrundserver-Modus ohne eigenes Fenster
        app.run(host="0.0.0.0", port=port, debug=False)
    else:
        # Standard Desktop-App-Modus: Server im Daemon-Thread + eigenes WebView2-Fenster (genau 1 Taskleisten-Icon)
        server_thread = threading.Thread(
            target=lambda: app.run(host="0.0.0.0", port=port, debug=False, use_reloader=False),
            daemon=True,
        )
        server_thread.start()
        _wait_for_port(port, timeout=6.0)
        if not _launch_desktop_window(start_url, port=port):
            _open_suchmaschine_app_window(start_url)
            server_thread.join()
