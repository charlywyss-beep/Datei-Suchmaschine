import os
import sys
import time
import threading
import mimetypes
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


@app.route("/")
def index():
    return render_template("index.html", version=file_service.APP_VERSION, asset_v=_get_asset_version())

@app.route("/api/system-info", methods=["GET"])
def system_info():
    locations = file_service.get_system_locations()
    od_info = file_service.detect_onedrive_paths()
    local_ip = file_service.get_local_ip()
    git_info = file_service.get_git_info()
    saved_paths = file_service.get_saved_paths()
    all_drives = file_service.get_all_local_drives()
    network_paths = file_service.get_network_paths()
    search_history = file_service.get_search_history()
    saved_searches = file_service.get_saved_searches()
    
    return jsonify({
        "app_version": file_service.APP_VERSION,
        "local_ip": local_ip,
        "network_url": f"http://{local_ip}:5005",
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
    if query and query.strip():
        search_scope = (data.get("scope") or ("onedrive" if only_onedrive else "")).strip().lower()
        search_history = file_service.add_search_history(
            query.strip(),
            category,
            directory=str(directory or ""),
            scope=search_scope,
        )
    else:
        search_history = file_service.get_search_history()

    return jsonify({
        "count": len(results),
        "total_bytes": total_bytes,
        "total_size_formatted": file_service.format_size(total_bytes),
        "elapsed_seconds": elapsed,
        "results": results,
        "search_history": search_history,
        "saved_searches": file_service.get_saved_searches()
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
    res = file_service.open_file_in_system(path)
    return jsonify(res)

@app.route("/api/open-folder", methods=["POST"])
def open_folder_route():
    data = request.get_json() or {}
    path = data.get("path")
    if not path:
        return jsonify({"error": "Pfad fehlt"}), 400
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

@app.route("/api/download", methods=["GET"])
def download_file_route():
    path = request.args.get("path")
    if not path or not os.path.exists(path):
        return abort(404, "File not found")
    filename = os.path.basename(path)
    return send_file(path, as_attachment=True, download_name=filename)

@app.route("/api/file-preview", methods=["GET"])
@app.route("/api/preview", methods=["GET"])
def file_preview():
    path = request.args.get("path")
    if not path or not os.path.exists(path):
        return abort(404, "File not found")
    
    # Check mime type
    mime_type, _ = mimetypes.guess_type(path)
    ext = os.path.splitext(path)[1].lower()

    # Image preview
    if ext in {".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp", ".ico"}:
        return send_file(path, mimetype=mime_type or "image/jpeg")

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
        return send_file(path, mimetype="application/pdf", conditional=True)

    # Audio & Video streaming with HTTP Range support
    audio_mimes = {
        ".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac",
        ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg",
        ".wma": "audio/x-ms-wma", ".opus": "audio/opus",
    }
    if ext in audio_mimes:
        return send_file(path, mimetype=audio_mimes[ext], conditional=True)

    video_mimes = {
        ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
        ".webm": "video/webm", ".mkv": "video/x-matroska",
        ".avi": "video/x-msvideo", ".wmv": "video/x-ms-wmv",
    }
    if ext in video_mimes:
        return send_file(path, mimetype=video_mimes[ext], conditional=True)

    # Binary/Other: return file stats
    stat = os.stat(path)
    return jsonify({
        "type": "binary",
        "name": os.path.basename(path),
        "size": file_service.format_size(stat.st_size),
        "mimetype": mime_type or "application/octet-stream"
    })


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
    return None, None


def _sort_cover_images(imgs: list, folder_name: str = "", track_stem: str = "") -> list:
    """Sortiert Cover-Bilder intelligent: Track-/Ordnername & Front/Cover zuerst, Back/Inlay/Disc danach."""
    fn_low = (folder_name or "").strip().lower()
    ts_low = (track_stem or "").strip().lower()
    front_keys = ("front", "cover", "folder", "album", "artwork")
    back_keys = ("back", "rear", "inlay", "tray", "disc", "cd", "matrix", "inside", "booklet", "obi")

    def _score(p: str):
        bn = os.path.splitext(os.path.basename(p))[0].strip().lower()
        if ts_low and bn == ts_low:
            rank = 0
        elif fn_low and bn == fn_low:
            rank = 1
        elif any(k in bn for k in front_keys) and not any(k in bn for k in back_keys):
            rank = 2
        elif fn_low and (fn_low in bn or bn in fn_low) and not any(k in bn for k in back_keys):
            rank = 3
        elif not any(k in bn for k in back_keys):
            rank = 4
        else:
            rank = 5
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
    img_data, mime = _extract_embedded_cover_bytes(path)
    if img_data:
        return Response(img_data, mimetype=mime or "image/jpeg", headers={"Cache-Control": "public, max-age=3600"})
    if only_embedded:
        return ("", 204)
    stem = os.path.splitext(os.path.basename(path))[0]
    track_dir = os.path.dirname(path)
    img_file = _find_folder_image_file(track_dir, track_stem=stem)
    if not img_file and _is_disc_subfolder_name(os.path.basename(track_dir)):
        img_file = _find_folder_image_file(os.path.dirname(track_dir), track_stem=stem)
    if img_file:
        mt, _ = mimetypes.guess_type(img_file)
        return send_file(img_file, mimetype=mt or "image/jpeg", max_age=3600)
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

    # 1) Eingebettetes Cover aus MP3/FLAC (falls vorhanden)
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

    # 2) Bilder direkt im Ordner des Titels
    for img_p in _sort_cover_images(_list_dir_cover_images(track_dir), folder_name=track_dir_name, track_stem=stem):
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


@app.route("/api/folder-cover", methods=["GET"])
def api_folder_cover():
    from flask import Response
    folder = request.args.get("path") or ""
    if not folder or not os.path.isdir(folder):
        return ("", 204)
    img_file = _find_folder_image_file(folder)
    if img_file:
        mt, _ = mimetypes.guess_type(img_file)
        return send_file(img_file, mimetype=mt or "image/jpeg", max_age=3600)
    # Fallback: eingebettetes Cover der ersten MP3/FLAC-Datei direkt im Ordner
    try:
        audio_files = sorted(
            (e.path for e in os.scandir(folder) if e.is_file() and os.path.splitext(e.name)[1].lower() in {".mp3", ".flac"}),
            key=lambda p: os.path.basename(p).lower()
        )
        for af in audio_files[:2]:
            img_data, mime = _extract_embedded_cover_bytes(af)
            if img_data:
                return Response(img_data, mimetype=mime or "image/jpeg", headers={"Cache-Control": "public, max-age=3600"})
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
                    st = os.stat(fp)
                    sz = st.st_size
                    mt = st.st_mtime
                except Exception:
                    sz = 0
                    mt = 0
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
    return jsonify(file_service.get_rich_file_preview_info(path))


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
            min_size=(960, 640),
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
    print(f"Datei-Suchmaschine laeuft auf:")
    print(f"  - Lokal:        http://localhost:{port}")
    print(f"  - iPad / iPhone: http://{local_ip}:{port}")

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
