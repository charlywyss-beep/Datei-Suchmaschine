import os
import sys
import time
import threading
import mimetypes
import urllib.parse
from flask import Flask, render_template, request, jsonify, send_file, send_from_directory, abort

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
        "/api/media/",
        "/api/airplay-tv/",
        "/api/video-stream",
        "/api/ios-cert",
    ))
    if is_file_route:
        if "Cache-Control" not in response.headers:
            response.headers["Cache-Control"] = "private, max-age=30"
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
    """Kompakte 1-Mal-Einrichtungsseite für iPhone/iPad HTTPS, damit Dateien mit 1 Tipp wie in Mail direkt in Excel/Word öffnen."""
    local_ip = file_service.get_local_ip() or "127.0.0.1"
    https_port = int(_HTTPS_SERVER_STATE.get("port") or 5443)
    https_url = f"https://{local_ip}:{https_port}/"
    html_page = f"""<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>iPhone / iPad Direkt-Öffnen (Excel &amp; Word)</title>
<style>
  body{{margin:0;min-height:100vh;background:#f8fafc;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:20px;box-sizing:border-box}}
  .wrap{{max-width:440px;margin:0 auto;display:flex;flex-direction:column;gap:14px}}
  .card{{background:#ffffff;border:1px solid #cbd5e1;border-radius:16px;padding:18px 20px;box-shadow:0 6px 20px rgba(15,23,42,.06)}}
  h1{{font-size:18px;margin:0 0 6px;color:#0f172a}}
  p{{font-size:13.5px;line-height:1.5;margin:0 0 12px;color:#334155}}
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
    <h1>Direkt in Excel, Word &amp; PDF öffnen (wie in Mail)</h1>
    <p>Apple erlaubt das direkte <strong>„In Excel öffnen“</strong>-Menü auf iPhone &amp; iPad nur über eine verschlüsselte <strong>HTTPS</strong>-Verbindung. Einmalig in 20 Sekunden aktiviert:</p>
    <div class="step"><div class="num">1</div><div>Zertifikat laden (in <strong>Safari</strong> tippen → <em>Zulassen</em>):</div></div>
    <a class="btn btn-blue" href="/api/ios-cert">1. Zertifikat auf iPhone laden</a>
    <div class="step" style="margin-top:14px"><div class="num">2</div><div>Auf dem iPhone öffnen: <strong>Einstellungen → Profil geladen → Installieren</strong>.</div></div>
    <div class="step"><div class="num">3</div><div>Dann: <strong>Einstellungen → Allgemein → Info → Zertifikatsvertrauenseinstellungen</strong> → Schalter bei <strong>„Datei-Suchmaschine Pro Lokal CA“</strong> auf <strong>EIN</strong>.</div></div>
  </div>
  <div class="card">
    <div class="step" style="margin-top:0"><div class="num" style="background:#059669">4</div><div>Danach die sichere App-Adresse öffnen (und gerne zum Home-Bildschirm hinzufügen):</div></div>
    <div class="url">{https_url}</div>
    <a class="btn btn-green" href="{https_url}">2. Sichere App jetzt öffnen (HTTPS)</a>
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
        "usb_stick_dir": file_service.find_usb_stick_data_dir(),
        "usb_drives": file_service.list_usb_drives(),
        "seven_folder_options": file_service.get_seven_folder_options(),
        "default_view": cfg_now.get("default_view"),
        "view_presets": view_presets,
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
        os._exit(0)

    threading.Thread(target=_do_restart, daemon=True).start()


def _schedule_server_restart():
    _spawn_clean_restart(delay_sec=1.0, keep_headless=None, sync_newer_local_exe=False)


def _schedule_clean_exit(delay_sec=0.8):
    import threading
    def _exit_soon():
        import time
        time.sleep(delay_sec)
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

    if files and isinstance(files, list) and len(files) > 0:
        target = files
    elif directory and os.path.exists(directory):
        target = directory
    else:
        return jsonify({"error": "Keine Dateien oder ungültiger Pfad angegeben"}), 400

    report = file_service.find_duplicates(target)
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
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
        ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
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
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
        ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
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
@app.route("/api/media/<path:filename>", methods=["GET"])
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
    if ext in {".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp", ".ico"}:
        return send_file(path, mimetype=mime_type or "image/jpeg", conditional=True, max_age=3600)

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
        return send_file(path, mimetype=audio_mimes[ext], conditional=True, max_age=3600)

    video_mimes = {
        ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
        ".webm": "video/webm", ".mkv": "video/x-matroska",
        ".avi": "video/x-msvideo", ".wmv": "video/x-ms-wmv",
        ".flv": "video/x-flv", ".mpg": "video/mpeg", ".mpeg": "video/mpeg",
        ".vob": "video/mpeg", ".ts": "video/mp2t", ".m2ts": "video/mp2t", ".3gp": "video/3gpp",
    }
    if ext in video_mimes:
        return send_file(path, mimetype=video_mimes[ext], conditional=True, max_age=3600)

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

        m_v = re.search(r"Stream\s+#\d+:\d+[^:]*:\s*Video:\s*([a-zA-Z0-9_]+)", txt)
        if m_v:
            info["vcodec"] = m_v.group(1).lower()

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
        native_v = {"h264", "vp8", "vp9", "av1"}
        native_a = {"", "aac", "mp3", "opus", "vorbis", "flac"}
        info["video_copy_ok"] = (vc == "h264")
        if ext in always_transcode_exts:
            info["needs_transcode"] = True
            info["reason"] = "container"
        elif vc and vc not in native_v:
            info["needs_transcode"] = True
            info["reason"] = f"video:{vc}"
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

    cmd = [ff_exe, "-hide_banner", "-loglevel", "error"]
    if start_sec > 0.0:
        cmd += ["-ss", f"{start_sec:.2f}"]
    cmd += ["-i", path, "-map", "0:v:0", "-map", probe.get("audio_map") or "0:a:0?"]

    if probe.get("video_copy_ok"):
        # Video ist bereits H.264 (z. B. MKV mit E-AC3/AC3/DTS) -> blitzschnelles Remux ohne CPU-Last, nur Ton -> AAC!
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
        "-c:a", "aac", "-b:a", "192k", "-ac", "2",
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


def _norm_cover_key(s: str) -> str:
    import re
    return re.sub(r"[\s_\-]+", " ", (s or "").strip().lower()).strip()


def _sort_cover_images(imgs: list, folder_name: str = "", track_stem: str = "") -> list:
    """Sortiert Cover-Bilder intelligent: exakter/präfix Trackname, Ordnername, Front/Cover zuerst, Back/Inlay/Disc danach."""
    fn_low = (folder_name or "").strip().lower()
    fn_norm = _norm_cover_key(folder_name)
    ts_low = (track_stem or "").strip().lower()
    ts_norm = _norm_cover_key(track_stem)
    front_keys = ("front", "cover", "folder", "album", "artwork")
    back_keys = ("back", "rear", "inlay", "tray", "disc", "cd", "matrix", "inside", "booklet", "obi")

    def _score(p: str):
        bn = os.path.splitext(os.path.basename(p))[0].strip().lower()
        bn_norm = _norm_cover_key(bn)
        if ts_low and (bn == ts_low or (ts_norm and bn_norm == ts_norm)):
            rank = 0
        elif ts_norm and len(ts_norm) >= 6 and (bn_norm.startswith(ts_norm) or ts_norm.startswith(bn_norm)):
            rank = 1
        elif fn_low and (bn == fn_low or (fn_norm and bn_norm == fn_norm)):
            rank = 2
        elif any(k in bn for k in front_keys) and not any(k in bn for k in back_keys):
            rank = 3
        elif fn_norm and (fn_norm in bn_norm or bn_norm in fn_norm) and not any(k in bn for k in back_keys):
            rank = 4
        elif not any(k in bn for k in back_keys):
            rank = 5
        else:
            rank = 6
        return (rank, bn)

    return sorted(imgs, key=_score)


def _list_dir_cover_images(folder_path: str) -> list:
    if not folder_path or not os.path.isdir(folder_path):
        return []
    img_exts = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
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


def _find_folder_image_file(folder_path: str, track_stem: str = ""):
    """Findet das beste Cover-Bild (Trackname, Ordnername, Front/Cover/Folder oder erstes Bild) im Ordner."""
    imgs = _list_dir_cover_images(folder_path)
    if not imgs:
        return None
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
    # Cloud-Platzhalter NIEMALS öffnen -> verhindert iCloud-/OneDrive-/Google-Drive-Downloads!
    if not file_service.is_cloud_placeholder_or_stream(path):
        img_data, mime = _extract_embedded_cover_bytes(path)
        if img_data:
            return Response(img_data, mimetype=mime or "image/jpeg", headers={"Cache-Control": "no-cache"})
    if only_embedded:
        return ("", 204)
    stem = os.path.splitext(os.path.basename(path))[0]
    track_dir = os.path.dirname(path)
    img_file = _find_folder_image_file(track_dir, track_stem=stem)
    if not img_file and _is_disc_subfolder_name(os.path.basename(track_dir)):
        img_file = _find_folder_image_file(os.path.dirname(track_dir), track_stem=stem)
    if img_file and not file_service.is_cloud_placeholder_or_stream(img_file):
        mt, _ = mimetypes.guess_type(img_file)
        return send_file(img_file, mimetype=mt or "image/jpeg", conditional=True, max_age=0)
    return ("", 204)


@app.route("/api/audio-covers", methods=["GET"])
def api_audio_covers():
    """Liefert alle eindeutigen Cover-Bilder eines Songs/Albums (eingebettet + Ordner + Front/Back/Booklet/Sleeves)."""
    import hashlib
    import urllib.parse

    path = (request.args.get("path") or "").strip()
    if not path or not os.path.isfile(path):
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

    def _add_file_cover(fp: str):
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
        })

    # 1) Eingebettetes Cover aus MP3/FLAC (nur bei lokal vorhandenen Dateien — kein Cloud-Download!)
    if not file_service.is_cloud_placeholder_or_stream(path):
        try:
            emb_data, _ = _extract_embedded_cover_bytes(path)
            if emb_data:
                seen_hashes.add(_hash_bytes(emb_data))
                covers.append({
                    "url": "/api/audio-cover?path=" + urllib.parse.quote(path) + "&embedded=1",
                    "label": "Album-Cover",
                })
        except Exception:
            pass

    track_dir = os.path.dirname(path)
    track_dir_name = os.path.basename(track_dir.rstrip("\\/"))
    stem = os.path.splitext(os.path.basename(path))[0]
    ts_norm = _norm_cover_key(stem)
    fn_norm = _norm_cover_key(track_dir_name)

    # Andere Audio-Dateinamen & Künstler-Präfixe im selben Ordner sammeln, damit in Sampler-/Hits-Ordnern
    # keine fremden Song-JPGs (z. B. anderes Lied oder anderer Interpret) in den Cover-Wechsel gemischt werden!
    audio_exts = {".mp3", ".m4a", ".flac", ".wav", ".aac", ".ogg", ".wma", ".opus"}
    other_track_norms = []
    other_artists = set()
    cur_artist = _norm_cover_key(stem.split(" - ", 1)[0]) if " - " in stem else ""
    try:
        cur_abs = os.path.normcase(os.path.abspath(path))
        for entry in os.scandir(track_dir):
            if not entry.is_file():
                continue
            if os.path.splitext(entry.name)[1].lower() not in audio_exts:
                continue
            if os.path.normcase(os.path.abspath(entry.path)) == cur_abs:
                continue
            ostem = os.path.splitext(entry.name)[0]
            on = _norm_cover_key(ostem)
            if len(on) >= 6:
                other_track_norms.append(on)
            if " - " in ostem:
                oa = _norm_cover_key(ostem.split(" - ", 1)[0])
                if len(oa) >= 4 and oa != cur_artist:
                    other_artists.add(oa)
    except Exception:
        pass

    # 2) Bilder direkt im Ordner des Titels (fremde Song-/Künstler-Cover ausfiltern!)
    for img_p in _sort_cover_images(_list_dir_cover_images(track_dir), folder_name=track_dir_name, track_stem=stem):
        img_stem = os.path.splitext(os.path.basename(img_p))[0]
        bn_norm = _norm_cover_key(img_stem)
        img_artist = _norm_cover_key(img_stem.split(" - ", 1)[0]) if " - " in img_stem else ""
        is_this_track = bool(
            (ts_norm and len(ts_norm) >= 6 and (bn_norm == ts_norm or bn_norm.startswith(ts_norm) or ts_norm.startswith(bn_norm)))
            or (cur_artist and img_artist and img_artist == cur_artist)
        )
        is_exact_folder_art = bool(fn_norm and bn_norm == fn_norm)
        if not is_this_track and not is_exact_folder_art:
            belongs_to_other_track = any(
                bn_norm == on or bn_norm.startswith(on) or (len(bn_norm) >= 8 and on.startswith(bn_norm))
                for on in other_track_norms
            )
            belongs_to_other_artist = bool(img_artist and img_artist in other_artists)
            if belongs_to_other_track or belongs_to_other_artist:
                continue
        _add_file_cover(img_p)

    # 3) Falls CD-/Disc-Unterordner (z. B. Prince\cd 1 - One Nite Alone): auch Bilder des Eltern-Albumordners!
    parent_dir = os.path.dirname(track_dir)
    is_disc_sub = _is_disc_subfolder_name(track_dir_name) and bool(parent_dir) and os.path.isdir(parent_dir)
    if is_disc_sub:
        parent_name = os.path.basename(parent_dir.rstrip("\\/"))
        for img_p in _sort_cover_images(_list_dir_cover_images(parent_dir), folder_name=parent_name):
            _add_file_cover(img_p)

    # 4) Typische Cover-/Booklet-Unterordner (sleeves, scans, artwork, covers, booklet, inlay)
    art_sub_names = {"sleeves", "scans", "artwork", "covers", "cover", "booklet", "inlay", "art"}
    search_bases = [track_dir] + ([parent_dir] if is_disc_sub else [])
    for base_d in search_bases:
        if len(covers) >= 20:
            break
        try:
            for entry in sorted(os.scandir(base_d), key=lambda e: e.name.lower()):
                if entry.is_dir() and entry.name.lower() in art_sub_names:
                    for img_p in _list_dir_cover_images(entry.path):
                        _add_file_cover(img_p)
                        if len(covers) >= 20:
                            break
        except Exception:
            pass

    return jsonify({"covers": covers})


def _clean_tv_album_title(name: str) -> str:
    import re
    s = (name or "").strip()
    s = re.sub(r"\s*\(\d{1,2}\.\d{1,2}\.\d{4}\)\s*$", "", s).strip()
    return s


def _load_tv_cover_pil_image(audio_path: str):
    """Lädt das primäre Cover (eingebettet oder Ordner-Bild) als PIL-Image + Cache-Signatur."""
    from io import BytesIO
    from PIL import Image
    import hashlib

    # 1) Eingebettetes Cover aus der Audiodatei
    try:
        emb_data, _ = _extract_embedded_cover_bytes(audio_path)
        if emb_data:
            sig = "emb_" + hashlib.md5(emb_data).hexdigest()[:12]
            img = Image.open(BytesIO(emb_data)).convert("RGB")
            return img, sig
    except Exception:
        pass

    # 2) Ordner-Cover (auch Elternordner bei CD1/Disc1)
    stem = os.path.splitext(os.path.basename(audio_path))[0]
    track_dir = os.path.dirname(audio_path)
    img_file = _find_folder_image_file(track_dir, track_stem=stem)
    if not img_file and _is_disc_subfolder_name(os.path.basename(track_dir)):
        img_file = _find_folder_image_file(os.path.dirname(track_dir), track_stem=stem)
    if img_file and not file_service.is_cloud_placeholder_or_stream(img_file):
        try:
            st = os.stat(img_file)
            sig = f"file_{st.st_mtime_ns}_{st.st_size}"
            img = Image.open(img_file).convert("RGB")
            return img, sig
        except Exception:
            pass
    return None, "nocover"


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

    # Linke Seite: großes 740x740 Full-HD Album-Cover mit weichem Schatten & abgerundeten Ecken
    cov_size = 740
    cov_x, cov_y = 140, (H - cov_size) // 2
    radius = 36

    shadow_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow_layer)
    sdraw.rounded_rectangle(
        [cov_x, cov_y + 22, cov_x + cov_size, cov_y + cov_size + 22],
        radius=radius,
        fill=(0, 0, 0, 165),
    )
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=34))
    canvas = Image.alpha_composite(canvas, shadow_layer)

    mask = Image.new("L", (cov_size, cov_size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, cov_size, cov_size], radius=radius, fill=255)

    if cover_img is not None:
        cov_fit = ImageOps.fit(cover_img, (cov_size, cov_size), method=Image.Resampling.LANCZOS).convert("RGBA")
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

    raw_title = os.path.splitext(os.path.basename(audio_path))[0]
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

    text_x = cov_x + cov_size + 84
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


def _build_airplay_tv_mp4(audio_path: str, allow_cloud: bool = False):
    """Erstellt (oder liefert gecacht) ein universelles 1920x1080 Full-HD H.264+AAC MP4 mit seidigem Cover-Hintergrund für Apple TV & Samsung QLED."""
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

    cover_img, cover_sig = _load_tv_cover_pil_image(audio_path)
    st = os.stat(audio_path)
    key_raw = f"v3|{os.path.abspath(audio_path)}|{st.st_mtime_ns}|{st.st_size}|{cover_sig}"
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

        poster_bmp = os.path.join(cache_dir, f"poster_{key}_{os.getpid()}.bmp")
        tmp_mp4 = os.path.join(cache_dir, f"tv_{key}_{os.getpid()}.tmp.mp4")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            _render_airplay_tv_poster(audio_path, poster_bmp, cover_img=cover_img)

            # Exakte Audiodauer auslesen, damit das Standbild-Video exakt mit dem Lied endet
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

            ext = os.path.splitext(audio_path)[1].lower()
            audio_args = ["-c:a", "copy"] if ext in {".m4a", ".aac"} else ["-c:a", acodec, "-b:a", "192k"]

            if vcodec == "libx264":
                video_args = ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-crf", "17", "-g", "10", "-pix_fmt", "yuv420p", "-r", "1"]
            elif vcodec == "h264_mf":
                video_args = ["-c:v", "h264_mf", "-rate_control", "quality", "-quality", "96", "-scenario", "archive", "-g", "10", "-pix_fmt", "yuv420p", "-r", "1"]
            else:
                video_args = ["-c:v", vcodec, "-b:v", "2500k", "-g", "10", "-pix_fmt", "yuv420p", "-r", "1"]

            cmd = [
                ff_exe, "-y", "-hide_banner", "-loglevel", "error",
                "-loop", "1", "-framerate", "1", *dur_args, "-i", poster_bmp,
                "-i", audio_path,
                "-map", "0:v:0", "-map", "1:a:0",
                *video_args,
                "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
                *audio_args,
                "-shortest",
                "-movflags", "+faststart",
                tmp_mp4,
            ]
            res = subprocess.run(cmd, capture_output=True, timeout=45, creationflags=flags)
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
            for cleanup_p in (poster_bmp, tmp_mp4):
                try:
                    if os.path.isfile(cleanup_p):
                        os.remove(cleanup_p)
                except Exception:
                    pass


@app.route("/api/airplay-tv/<path:filename>", methods=["GET"])
def api_airplay_tv(filename=None):
    path = request.args.get("path") or ""
    allow_cloud = request.args.get("allow_cloud") in ("1", "true", "yes")
    mp4_path, status = _build_airplay_tv_mp4(path, allow_cloud=allow_cloud)
    if status == 200 and mp4_path:
        return send_file(mp4_path, mimetype="video/mp4", conditional=True, max_age=3600)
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
    if not path or not os.path.isfile(path):
        return jsonify({"ok": False}), 404
    if not allow_cloud and file_service.is_cloud_placeholder_or_stream(path):
        return jsonify({"ok": False, "cloud": True}), 423
    threading.Thread(
        target=_build_airplay_tv_mp4,
        args=(path, allow_cloud),
        daemon=True,
    ).start()
    return jsonify({"ok": True})


@app.route("/api/folder-cover", methods=["GET"])
def api_folder_cover():
    from flask import Response
    folder = request.args.get("path") or ""
    if not folder or not os.path.isdir(folder):
        return ("", 204)
    img_file = _find_folder_image_file(folder)
    if img_file and not file_service.is_cloud_placeholder_or_stream(img_file):
        mt, _ = mimetypes.guess_type(img_file)
        return send_file(img_file, mimetype=mt or "image/jpeg", conditional=True, max_age=0)
    # Fallback: eingebettetes Cover der ersten LOKAL vorhandenen MP3/FLAC-Datei direkt im Ordner (kein Cloud-Download!)
    try:
        audio_files = sorted(
            (e.path for e in os.scandir(folder) if e.is_file() and os.path.splitext(e.name)[1].lower() in {".mp3", ".flac", ".m4a"}),
            key=lambda p: os.path.basename(p).lower()
        )
        for af in audio_files[:3]:
            if file_service.is_cloud_placeholder_or_stream(af):
                continue
            img_data, mime = _extract_embedded_cover_bytes(af)
            if img_data:
                return Response(img_data, mimetype=mime or "image/jpeg", headers={"Cache-Control": "no-cache"})
    except Exception:
        pass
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

    return jsonify({"success": bool(chosen), "path": chosen})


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


def _launch_desktop_window(url: str) -> bool:
    """Oeffnet die Datei-Suchmaschine als echtes Windows-Desktop-Fenster (WebView2, 1 Taskleisten-Icon)."""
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
        storage_dir = os.path.join(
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

        def _maximize_window(w):
            import time as _time
            try:
                w.maximize()
                _time.sleep(0.15)
                w.maximize()
            except Exception:
                pass

        try:
            win.events.shown += (lambda *_: win.maximize())
        except Exception:
            pass
        webview.start(
            _maximize_window,
            win,
            gui="edgechromium" if os.name == "nt" else None,
            icon=icon_path,
            private_mode=False,
            storage_path=storage_dir,
        )
        return True
    except Exception:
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
    """Prueft ueber Bridge-API und Win32-Fenster, ob bereits ein Fenster offen ist und holt es nach vorn."""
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
        with urllib.request.urlopen(req, timeout=1.2) as resp:
            body = json.loads(resp.read().decode("utf-8") or "{}")
            reused = bool(body.get("reused_existing"))
    except Exception:
        reused = False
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


@app.route("/api/bridge/open-in-active", methods=["POST"])
def api_bridge_open_in_active():
    """Übergibt einen Pfad an eine bereits offene Edge-App-/Browser-Instanz ohne neues Fenster zu öffnen."""
    data = request.get_json(silent=True) or {}
    path = (data.get("path") or "").strip()
    now = time.monotonic()
    with _BRIDGE_LOCK:
        for cid in [k for k, ts in _ACTIVE_CLIENTS.items() if now - ts > 8.0]:
            _ACTIVE_CLIENTS.pop(cid, None)
        active_count = len(_ACTIVE_CLIENTS)
        if active_count > 0:
            _PENDING_OPEN_QUEUE.append({"open_path": path, "focus": True})
    focused = _focus_existing_suchmaschine_window() if active_count > 0 else False
    return jsonify({
        "success": True,
        "reused_existing": active_count > 0,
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
    port = 5005

    open_path_arg = ""
    if "--open-path" in sys.argv:
        p_idx = sys.argv.index("--open-path")
        if p_idx + 1 < len(sys.argv):
            open_path_arg = sys.argv[p_idx + 1].strip()
    start_url = f"http://localhost:{port}/"
    if open_path_arg:
        start_url = f"http://localhost:{port}/?open_path={urllib.parse.quote(open_path_arg)}"

    # 2. Prüfen, ob bereits eine Instanz auf Port 5005 läuft
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server_already_running = False
    try:
        s.bind(("127.0.0.1", port))
        s.close()
    except OSError:
        server_already_running = True

    if server_already_running:
        # Server läuft bereits: Bestehende Instanz fokussieren (oder Desktop-Fenster oeffnen, falls Server headless lief)
        if "--no-browser" not in sys.argv:
            try:
                if not _activate_running_suchmaschine(port, open_path=open_path_arg):
                    if not _launch_desktop_window(start_url):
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
        if not _launch_desktop_window(start_url):
            _open_suchmaschine_app_window(start_url)
            server_thread.join()
