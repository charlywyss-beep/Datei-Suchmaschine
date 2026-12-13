using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;
using Microsoft.Win32;

namespace DokumentenSucheHelfer
{
    static class Program
    {
        const int PORT = 17654;
        const int REMOTE_PORT = 17655;
        const string HOST_URL = "http://127.0.0.1:17654/";
        const string GITHUB_APP_URL = "https://charlywyss-beep.github.io/Datei-Suchmaschine/";
        const string AUTOSTART_KEY = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string AUTOSTART_NAME = "DokumentenSucheProHelfer";
        const string APP_REG_KEY = @"Software\DokumentenSuchePro";
        const string VERSION = "1.5.0";

        static HttpListener _listener;
        static TcpListener _remoteListener;
        static volatile bool _running = true;
        static volatile bool _remoteRunning = false;
        static string _remotePin = "";
        static NotifyIcon _trayIcon;
        static string _webRoot;
        static readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        static readonly HashSet<string> SKIP_ALWAYS = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "$recycle.bin", "system volume information", "$windows.~bt", "$windows.~ws",
            "node_modules", ".git", ".vs", "__pycache__", ".venv", "venv"
        };

        static readonly HashSet<string> SKIP_DRIVE_ROOT = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "windows", "windows.old", "program files", "program files (x86)", "programdata",
            "recovery", "perflogs", "config.msi", "msocache", "appdata", "intel", "amd",
            "drivers", "boot", "efi", "onedrivetemp", "found.000", "found.001", "found.002",
            "xboxgames", "swsetup", "dell", "hp", "lenovo"
        };

        static readonly HashSet<string> SKIP_UNDER_DRIVE_ROOT = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "appdata", "application data", "inetcache", "temp", "tmp", ".cache", ".npm", ".nuget",
            ".vscode", ".vscode-insiders", ".gemini", ".antigravity", ".ssh", ".swt", "intelgraphicsprofiles"
        };

        static bool IsUserProfileOrDrive(string rootClean, bool isDriveRoot)
        {
            if (isDriveRoot) return true;
            try
            {
                string prof = (Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) ?? "").TrimEnd('\\');
                if (!string.IsNullOrEmpty(prof) && string.Equals(rootClean, prof, StringComparison.OrdinalIgnoreCase)) return true;
                // Also match X:\Users\<name>
                string[] parts = rootClean.Split('\\');
                if (parts.Length == 3 && parts[1].Equals("Users", StringComparison.OrdinalIgnoreCase)) return true;
            }
            catch { }
            return false;
        }

        static bool IsSystemJunction(FileAttributes attr)
        {
            // Echte Windows-Legacy-Junctions (Anwendungsdaten, Eigene Dateien, Lokale Einstellungen, ...) sind Hidden/System + ReparsePoint.
            // OneDrive & iCloudDrive Files-On-Demand Ordner sind normale ReparsePoints OHNE Hidden/System -> unbedingt erlauben!
            if ((attr & FileAttributes.ReparsePoint) == 0) return false;
            return ((attr & FileAttributes.System) != 0 || (attr & FileAttributes.Hidden) != 0);
        }

        static string DetectOneDriveFolder()
        {
            try
            {
                string[] envVars = new[] { "OneDriveConsumer", "OneDrive", "OneDriveCommercial" };
                foreach (string v in envVars)
                {
                    string p = Environment.GetEnvironmentVariable(v);
                    if (!string.IsNullOrWhiteSpace(p) && Directory.Exists(p)) return p.TrimEnd('\\');
                }
                string prof = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string fallback = Path.Combine(prof, "OneDrive");
                if (Directory.Exists(fallback)) return fallback;
            }
            catch { }
            return "";
        }

        static string DetectICloudFolder()
        {
            try
            {
                string prof = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string[] cands = new[]
                {
                    Path.Combine(prof, "iCloudDrive"),
                    Path.Combine(prof, "iCloud Drive")
                };
                foreach (string p in cands)
                {
                    if (Directory.Exists(p)) return p;
                }
            }
            catch { }
            return "";
        }

        static string DetectGoogleDriveFolder()
        {
            try
            {
                string prof = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string[] cands = new[]
                {
                    Path.Combine(prof, "Google Drive"),
                    Path.Combine(prof, "Meine Ablage"),
                    @"G:\Meine Ablage",
                    @"G:\My Drive"
                };
                foreach (string p in cands)
                {
                    if (Directory.Exists(p)) return p;
                }
            }
            catch { }
            return "";
        }

        static string LoadOrCreateRemotePin(bool regenerate)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(APP_REG_KEY))
                {
                    if (key != null)
                    {
                        if (!regenerate)
                        {
                            object existing = key.GetValue("RemotePin");
                            string s = existing != null ? existing.ToString().Trim() : "";
                            if (s.Length == 6)
                            {
                                bool allDigits = true;
                                foreach (char c in s) if (c < '0' || c > '9') allDigits = false;
                                if (allDigits) return s;
                            }
                        }
                        byte[] rnd = new byte[4];
                        using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
                        {
                            rng.GetBytes(rnd);
                        }
                        uint val = BitConverter.ToUInt32(rnd, 0) % 900000u + 100000u;
                        string pin = val.ToString();
                        key.SetValue("RemotePin", pin);
                        return pin;
                    }
                }
            }
            catch { }
            return "482917";
        }

        static List<KeyValuePair<string, string>> GetLocalNetworkIps()
        {
            List<KeyValuePair<string, string>> lanList = new List<KeyValuePair<string, string>>();
            List<KeyValuePair<string, string>> vpnList = new List<KeyValuePair<string, string>>();
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    IPInterfaceProperties props = ni.GetIPProperties();
                    foreach (UnicastIPAddressInformation ua in props.UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        string ip = ua.Address.ToString();
                        if (ip.StartsWith("127.") || ip.StartsWith("169.254.")) continue;
                        string name = ni.Name ?? "Netzwerk";
                        bool isVpn = name.IndexOf("Nord", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                     name.IndexOf("Tailscale", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                     name.IndexOf("WireGuard", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                     name.IndexOf("VPN", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                     ip.StartsWith("100.");
                        if (isVpn) vpnList.Add(new KeyValuePair<string, string>(name, ip));
                        else lanList.Add(new KeyValuePair<string, string>(name, ip));
                    }
                }
            }
            catch { }
            lanList.AddRange(vpnList);
            return lanList;
        }

        static readonly Dictionary<string, string> GERMAN_TO_EN = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { "dokumente", "Documents" },
            { "bilder", "Pictures" },
            { "musik", "Music" },
            { "benutzer", "Users" },
            { "favoriten", "Favorites" },
            { "kontakte", "Contacts" },
            { "gespeicherte spiele", "Saved Games" },
            { "suchvorgänge", "Searches" }
        };

        [STAThread]
        static void Main(string[] args)
        {
            bool isAutostart = false;
            bool noBrowser = false;
            foreach (string a in args)
            {
                if (string.Equals(a, "--autostart", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a, "--silent", StringComparison.OrdinalIgnoreCase))
                    isAutostart = true;
                if (string.Equals(a, "--no-browser", StringComparison.OrdinalIgnoreCase))
                    noBrowser = true;
            }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, @"Local\DokumentenSuchePro_Helfer_v1", out createdNew))
            {
                if (!createdNew)
                {
                    if (!isAutostart && !noBrowser) OpenAppInBrowser();
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                _webRoot = ResolveWebRoot();
                _remotePin = LoadOrCreateRemotePin(false);

                if (!StartHttpServer())
                {
                    MessageBox.Show(
                        "Der lokale Hilfsdienst konnte auf Port " + PORT + " nicht gestartet werden.\nMöglicherweise läuft er bereits oder der Port ist belegt.",
                        "Dokumenten-Suche Pro – Helfer",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning);
                    return;
                }

                StartRemoteProxy();
                SetupTrayIcon();

                if (!isAutostart && !noBrowser)
                {
                    OpenAppInBrowser();
                }

                Application.Run();
                StopHttpServer();
            }
        }

        static string ResolveWebRoot()
        {
            try
            {
                string exeDir = AppDomain.CurrentDomain.BaseDirectory;
                string prof = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string[] candidates = new[]
                {
                    Path.Combine(exeDir, "docs"),
                    Path.GetFullPath(Path.Combine(exeDir, "..", "docs")),
                    Path.Combine(prof, @".gemini\antigravity\scratch\Datei-Suchmaschine\docs"),
                    exeDir,
                    Path.GetFullPath(Path.Combine(exeDir, ".."))
                };
                // Bevorzuge Verzeichnisse, die index.html + vendor (PDF.js / Word / Excel) enthalten
                foreach (string dir in candidates)
                {
                    if (Directory.Exists(dir) &&
                        File.Exists(Path.Combine(dir, "index.html")) &&
                        Directory.Exists(Path.Combine(dir, "vendor")))
                    {
                        return dir;
                    }
                }
                foreach (string dir in candidates)
                {
                    if (Directory.Exists(dir) &&
                        (File.Exists(Path.Combine(dir, "index.html")) || File.Exists(Path.Combine(dir, "PDF-Suche-Web.html"))))
                    {
                        return dir;
                    }
                }
            }
            catch { }
            return null;
        }

        static void OpenAppInBrowser()
        {
            try
            {
                string url = !string.IsNullOrEmpty(_webRoot) ? HOST_URL : GITHUB_APP_URL;
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { }
        }

        static Icon CreateFluentIcon()
        {
            using (Bitmap bmp = new Bitmap(32, 32))
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                using (GraphicsPath path = RoundedRect(new Rectangle(2, 2, 28, 28), 7))
                using (SolidBrush bg = new SolidBrush(Color.FromArgb(37, 99, 235)))
                {
                    g.FillPath(bg, path);
                }
                using (Pen p = new Pen(Color.White, 2.6f))
                {
                    p.StartCap = LineCap.Round;
                    p.EndCap = LineCap.Round;
                    g.DrawEllipse(p, 8, 8, 11, 11);
                    g.DrawLine(p, 17.5f, 17.5f, 23.5f, 23.5f);
                }
                IntPtr hIcon = bmp.GetHicon();
                return Icon.FromHandle(hIcon);
            }
        }

        static GraphicsPath RoundedRect(Rectangle bounds, int radius)
        {
            int d = radius * 2;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        static bool IsAutostartEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(AUTOSTART_KEY, false))
                {
                    if (key == null) return false;
                    object val = key.GetValue(AUTOSTART_NAME);
                    return val != null && !string.IsNullOrEmpty(val.ToString());
                }
            }
            catch { return false; }
        }

        static void SetAutostart(bool enable)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(AUTOSTART_KEY))
                {
                    if (key == null) return;
                    if (enable)
                    {
                        string exe = Process.GetCurrentProcess().MainModule.FileName;
                        key.SetValue(AUTOSTART_NAME, "\"" + exe + "\" --autostart");
                    }
                    else
                    {
                        key.DeleteValue(AUTOSTART_NAME, false);
                    }
                }
            }
            catch { }
        }

        static void SetupTrayIcon()
        {
            ContextMenuStrip menu = new ContextMenuStrip();

            ToolStripMenuItem openItem = new ToolStripMenuItem("Dokumenten-Suche Pro öffnen");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += (s, e) => OpenAppInBrowser();
            menu.Items.Add(openItem);

            ToolStripMenuItem iphoneItem = new ToolStripMenuItem("📱 iPhone-Verbindung (WLAN & PIN)");
            iphoneItem.Click += (s, e) =>
            {
                try
                {
                    string url = (!string.IsNullOrEmpty(_webRoot) ? HOST_URL : GITHUB_APP_URL) + "#iphone";
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
                catch { }
            };
            menu.Items.Add(iphoneItem);

            ToolStripMenuItem autoItem = new ToolStripMenuItem("Mit Windows starten");
            autoItem.CheckOnClick = true;
            autoItem.Checked = IsAutostartEnabled();
            autoItem.Click += (s, e) => SetAutostart(autoItem.Checked);
            menu.Items.Add(autoItem);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem exitItem = new ToolStripMenuItem("Helfer beenden");
            exitItem.Click += (s, e) =>
            {
                if (_trayIcon != null) _trayIcon.Visible = false;
                Application.Exit();
            };
            menu.Items.Add(exitItem);

            _trayIcon = new NotifyIcon
            {
                Icon = CreateFluentIcon(),
                Text = "Dokumenten-Suche Pro – Windows-Helfer (aktiv)",
                ContextMenuStrip = menu,
                Visible = true
            };
            _trayIcon.DoubleClick += (s, e) => OpenAppInBrowser();
        }

        static bool StartHttpServer()
        {
            try
            {
                _listener = new HttpListener();
                _listener.Prefixes.Add(HOST_URL);
                _listener.Start();

                Thread worker = new Thread(ListenLoop) { IsBackground = true };
                worker.Start();
                return true;
            }
            catch
            {
                return false;
            }
        }

        static void StartRemoteProxy()
        {
            try
            {
                _remoteListener = new TcpListener(IPAddress.Any, REMOTE_PORT);
                _remoteListener.Start();
                _remoteRunning = true;
                Thread t = new Thread(RemoteListenLoop) { IsBackground = true };
                t.Start();
            }
            catch
            {
                _remoteRunning = false;
            }
        }

        static void RemoteListenLoop()
        {
            while (_running && _remoteListener != null)
            {
                try
                {
                    TcpClient client = _remoteListener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(_ => HandleRemoteClient(client));
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        static string ExtractCookieValue(string cookieHeader, string name)
        {
            if (string.IsNullOrEmpty(cookieHeader)) return "";
            foreach (string part in cookieHeader.Split(';'))
            {
                int eq = part.IndexOf('=');
                if (eq < 0) continue;
                string k = part.Substring(0, eq).Trim();
                if (string.Equals(k, name, StringComparison.OrdinalIgnoreCase))
                    return part.Substring(eq + 1).Trim();
            }
            return "";
        }

        static void WriteRawHttpResponse(NetworkStream ns, string statusLine, string contentType, byte[] body, string extraHeaders)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("HTTP/1.1 ").Append(statusLine).Append("\r\n");
            sb.Append("Content-Type: ").Append(contentType).Append("\r\n");
            sb.Append("Content-Length: ").Append(body != null ? body.Length : 0).Append("\r\n");
            sb.Append("Cache-Control: no-store\r\n");
            if (!string.IsNullOrEmpty(extraHeaders)) sb.Append(extraHeaders);
            sb.Append("Connection: close\r\n\r\n");
            byte[] head = Encoding.ASCII.GetBytes(sb.ToString());
            ns.Write(head, 0, head.Length);
            if (body != null && body.Length > 0) ns.Write(body, 0, body.Length);
            ns.Flush();
        }

        static byte[] BuildPinLoginHtml(string errorMsg)
        {
            string errBlock = string.IsNullOrEmpty(errorMsg)
                ? ""
                : "<div style=\"background:#fef2f2;border:1px solid #fca5a5;color:#b91c1c;border-radius:8px;padding:9px 12px;font-size:13px;font-weight:600;margin-bottom:12px;\">" + errorMsg + "</div>";
            string html = "<!DOCTYPE html><html lang=\"de\"><head><meta charset=\"UTF-8\">" +
                "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">" +
                "<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">" +
                "<meta name=\"apple-mobile-web-app-title\" content=\"DokuSuche\">" +
                "<link rel=\"apple-touch-icon\" sizes=\"180x180\" href=\"/apple-touch-icon.png\">" +
                "<title>Dokumenten-Suche Pro – iPhone Anmeldung</title>" +
                "<style>body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:20px;background:#f8fafc;font-family:-apple-system,'Segoe UI',system-ui,sans-serif;color:#0f172a;box-sizing:border-box}" +
                ".card{width:100%;max-width:360px;background:#fff;border:1px solid #cbd5e1;border-radius:14px;padding:24px 22px;box-shadow:0 10px 28px rgba(15,23,42,.08)}" +
                ".logo{width:46px;height:46px;border-radius:12px;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;margin:0 auto 12px}" +
                "h1{margin:0 0 6px;font-size:18px;text-align:center}p{margin:0 0 18px;font-size:13px;color:#475569;text-align:center;line-height:1.45}" +
                "input{width:100%;box-sizing:border-box;height:48px;font-size:24px;letter-spacing:6px;text-align:center;font-weight:700;border:1.5px solid #94a3b8;border-radius:10px;outline:none;margin-bottom:14px}" +
                "input:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16)}" +
                "button{width:100%;height:46px;border:none;border-radius:10px;background:#2563eb;color:#fff;font-size:15px;font-weight:700;cursor:pointer}" +
                "button:active{background:#1d4ed8}</style></head><body><div class=\"card\">" +
                "<div class=\"logo\">🔒</div><h1>Dokumenten-Suche Pro</h1>" +
                "<p>Gib die 6-stellige PIN von deinem Windows-PC ein, um OneDrive, iCloud &amp; deine PC-Ordner zu öffnen.</p>" +
                errBlock +
                "<form method=\"POST\" action=\"/helfer-login\">" +
                "<input name=\"pin\" type=\"tel\" inputmode=\"numeric\" pattern=\"[0-9]{6}\" maxlength=\"6\" autocomplete=\"one-time-code\" placeholder=\"••••••\" autofocus required>" +
                "<button type=\"submit\">✓ Entsperren (30 Tage merken)</button></form></div></body></html>";
            return Encoding.UTF8.GetBytes(html);
        }

        static void HandleRemoteClient(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 15000;
                    client.SendTimeout = 60000;
                    NetworkStream ns = client.GetStream();

                    // HTTP-Header bis \r\n\r\n lesen
                    MemoryStream headerBuf = new MemoryStream(4096);
                    byte[] tmp = new byte[4096];
                    int headerEnd = -1;
                    while (headerBuf.Length < 65536)
                    {
                        int n = ns.Read(tmp, 0, tmp.Length);
                        if (n <= 0) break;
                        headerBuf.Write(tmp, 0, n);
                        byte[] arr = headerBuf.GetBuffer();
                        int len = (int)headerBuf.Length;
                        for (int i = Math.Max(0, len - n - 3); i <= len - 4; i++)
                        {
                            if (arr[i] == 13 && arr[i + 1] == 10 && arr[i + 2] == 13 && arr[i + 3] == 10)
                            {
                                headerEnd = i + 4;
                                break;
                            }
                        }
                        if (headerEnd >= 0) break;
                    }
                    if (headerEnd < 0) return;

                    byte[] allRead = headerBuf.ToArray();
                    string headerText = Encoding.ASCII.GetString(allRead, 0, headerEnd);
                    int bodyAlreadyLen = allRead.Length - headerEnd;
                    string[] lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;

                    string[] reqParts = lines[0].Split(' ');
                    if (reqParts.Length < 2) return;
                    string method = reqParts[0].ToUpperInvariant();
                    string rawTarget = reqParts[1];
                    string httpVer = reqParts.Length >= 3 ? reqParts[2] : "HTTP/1.1";

                    string pathOnly = rawTarget;
                    string queryOnly = "";
                    int qIdx = rawTarget.IndexOf('?');
                    if (qIdx >= 0)
                    {
                        pathOnly = rawTarget.Substring(0, qIdx);
                        queryOnly = rawTarget.Substring(qIdx + 1);
                    }

                    string cookieHdr = "";
                    string pinHdr = "";
                    long contentLength = 0;
                    List<string> forwardHeaders = new List<string>();
                    for (int i = 1; i < lines.Length; i++)
                    {
                        string ln = lines[i];
                        if (string.IsNullOrEmpty(ln)) continue;
                        int colon = ln.IndexOf(':');
                        if (colon <= 0) continue;
                        string hk = ln.Substring(0, colon).Trim();
                        string hv = ln.Substring(colon + 1).Trim();
                        if (hk.Equals("Cookie", StringComparison.OrdinalIgnoreCase)) cookieHdr = hv;
                        else if (hk.Equals("X-Helfer-Pin", StringComparison.OrdinalIgnoreCase)) pinHdr = hv;
                        else if (hk.Equals("Content-Length", StringComparison.OrdinalIgnoreCase)) long.TryParse(hv, out contentLength);

                        if (hk.Equals("Host", StringComparison.OrdinalIgnoreCase) ||
                            hk.Equals("Connection", StringComparison.OrdinalIgnoreCase) ||
                            hk.Equals("Proxy-Connection", StringComparison.OrdinalIgnoreCase))
                            continue;
                        forwardHeaders.Add(hk + ": " + hv);
                    }

                    // 1) POST /helfer-login (PIN-Formular)
                    if (method == "POST" && pathOnly.Equals("/helfer-login", StringComparison.OrdinalIgnoreCase))
                    {
                        MemoryStream postBody = new MemoryStream();
                        if (bodyAlreadyLen > 0) postBody.Write(allRead, headerEnd, bodyAlreadyLen);
                        while (postBody.Length < contentLength && postBody.Length < 4096)
                        {
                            int n = ns.Read(tmp, 0, (int)Math.Min(tmp.Length, contentLength - postBody.Length));
                            if (n <= 0) break;
                            postBody.Write(tmp, 0, n);
                        }
                        string formText = Encoding.UTF8.GetString(postBody.ToArray());
                        string submittedPin = (GetQueryParam(formText, "pin") ?? "").Trim();
                        if (string.Equals(submittedPin, _remotePin, StringComparison.Ordinal))
                        {
                            string setCookie = "Set-Cookie: helfer_pin=" + _remotePin + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000\r\nLocation: /\r\n";
                            WriteRawHttpResponse(ns, "302 Found", "text/plain; charset=utf-8", new byte[0], setCookie);
                        }
                        else
                        {
                            WriteRawHttpResponse(ns, "200 OK", "text/html; charset=utf-8", BuildPinLoginHtml("Falsche PIN – bitte erneut versuchen."), "");
                        }
                        return;
                    }

                    // 2) QR-Code / Direktlink mit ?pin=XXXXXX -> Cookie setzen & sauber auf / weiterleiten
                    string queryPin = (GetQueryParam(queryOnly, "pin") ?? "").Trim();
                    if (!string.IsNullOrEmpty(queryPin) && string.Equals(queryPin, _remotePin, StringComparison.Ordinal))
                    {
                        string setCookie = "Set-Cookie: helfer_pin=" + _remotePin + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000\r\nLocation: " + (string.IsNullOrEmpty(pathOnly) ? "/" : pathOnly) + "\r\n";
                        WriteRawHttpResponse(ns, "302 Found", "text/plain; charset=utf-8", new byte[0], setCookie);
                        return;
                    }

                    // 3) Authentifizierung prüfen (PWA-Icons/Manifest bleiben frei für iOS Home-Screen)
                    bool isPublicAsset = pathOnly.Equals("/manifest.json", StringComparison.OrdinalIgnoreCase) ||
                                         pathOnly.Equals("/apple-touch-icon.png", StringComparison.OrdinalIgnoreCase) ||
                                         pathOnly.Equals("/icon-192.png", StringComparison.OrdinalIgnoreCase) ||
                                         pathOnly.Equals("/icon-512.png", StringComparison.OrdinalIgnoreCase) ||
                                         pathOnly.Equals("/favicon.ico", StringComparison.OrdinalIgnoreCase);

                    string cookiePin = ExtractCookieValue(cookieHdr, "helfer_pin");
                    bool authed = isPublicAsset ||
                                  string.Equals(cookiePin, _remotePin, StringComparison.Ordinal) ||
                                  string.Equals(pinHdr, _remotePin, StringComparison.Ordinal);

                    if (!authed)
                    {
                        if (pathOnly.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                        {
                            WriteRawHttpResponse(ns, "401 Unauthorized", "application/json; charset=utf-8",
                                Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"PIN erforderlich\"}"), "");
                        }
                        else
                        {
                            WriteRawHttpResponse(ns, "200 OK", "text/html; charset=utf-8", BuildPinLoginHtml(""), "");
                        }
                        return;
                    }

                    // 4) Authentifizierte Anfrage 1:1 an lokalen HttpListener (127.0.0.1:17654) weiterleiten (inkl. HTTP 206 Range-Streaming!)
                    using (TcpClient upstream = new TcpClient())
                    {
                        upstream.Connect(IPAddress.Loopback, PORT);
                        upstream.ReceiveTimeout = 60000;
                        upstream.SendTimeout = 60000;
                        NetworkStream upNs = upstream.GetStream();

                        StringBuilder upReq = new StringBuilder();
                        upReq.Append(method).Append(' ').Append(rawTarget).Append(' ').Append(httpVer).Append("\r\n");
                        upReq.Append("Host: 127.0.0.1:").Append(PORT).Append("\r\n");
                        upReq.Append("Connection: close\r\n");
                        foreach (string h in forwardHeaders) upReq.Append(h).Append("\r\n");
                        upReq.Append("\r\n");
                        byte[] upHead = Encoding.ASCII.GetBytes(upReq.ToString());
                        upNs.Write(upHead, 0, upHead.Length);

                        long remainingBody = contentLength;
                        if (bodyAlreadyLen > 0)
                        {
                            int toWrite = remainingBody > 0 ? (int)Math.Min(bodyAlreadyLen, remainingBody) : bodyAlreadyLen;
                            upNs.Write(allRead, headerEnd, toWrite);
                            remainingBody -= toWrite;
                        }
                        while (remainingBody > 0)
                        {
                            int n = ns.Read(tmp, 0, (int)Math.Min(tmp.Length, remainingBody));
                            if (n <= 0) break;
                            upNs.Write(tmp, 0, n);
                            remainingBody -= n;
                        }
                        upNs.Flush();

                        // Antwort vom lokalen Server direkt zum iPhone streamen
                        byte[] respBuf = new byte[65536];
                        int r;
                        while ((r = upNs.Read(respBuf, 0, respBuf.Length)) > 0)
                        {
                            ns.Write(respBuf, 0, r);
                        }
                        ns.Flush();
                    }
                }
                catch { }
            }
        }

        static void StopHttpServer()
        {
            _running = false;
            _remoteRunning = false;
            try { if (_remoteListener != null) _remoteListener.Stop(); } catch { }
            try { if (_listener != null) _listener.Stop(); } catch { }
            try { if (_listener != null) _listener.Close(); } catch { }
            try { if (_trayIcon != null) _trayIcon.Dispose(); } catch { }
        }

        static void ListenLoop()
        {
            while (_running && _listener != null && _listener.IsListening)
            {
                try
                {
                    HttpListenerContext ctx = _listener.GetContext();
                    ThreadPool.QueueUserWorkItem(_ => HandleRequest(ctx));
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        static bool IsAllowedOrigin(string origin)
        {
            if (string.IsNullOrEmpty(origin)) return true;
            if (origin == "null") return true;
            if (origin.Equals("https://charlywyss-beep.github.io", StringComparison.OrdinalIgnoreCase)) return true;
            if (origin.Equals("http://127.0.0.1:" + PORT, StringComparison.OrdinalIgnoreCase)) return true;
            if (origin.Equals("http://localhost:" + PORT, StringComparison.OrdinalIgnoreCase)) return true;
            // Eigene LAN-/VPN-Origin über Remote-Port 17655 (z. B. http://192.168.0.27:17655) zulassen
            if (origin.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                origin.EndsWith(":" + REMOTE_PORT, StringComparison.OrdinalIgnoreCase))
            {
                string hostPart = origin.Substring(7, origin.Length - 7 - (":" + REMOTE_PORT).Length);
                if (hostPart == "127.0.0.1" || hostPart == "localhost" ||
                    hostPart.StartsWith("192.168.") || hostPart.StartsWith("10.") ||
                    hostPart.StartsWith("100.") || hostPart.StartsWith("172."))
                    return true;
            }
            return false;
        }

        static void ApplyCors(HttpListenerRequest req, HttpListenerResponse res)
        {
            string origin = req.Headers["Origin"];
            if (!string.IsNullOrEmpty(origin) && IsAllowedOrigin(origin))
            {
                res.Headers["Access-Control-Allow-Origin"] = origin;
                res.Headers["Vary"] = "Origin";
            }
            res.Headers["Access-Control-Allow-Private-Network"] = "true";
            res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
            res.Headers["Access-Control-Allow-Headers"] = "Content-Type";
        }

        static void HandleRequest(HttpListenerContext ctx)
        {
            HttpListenerRequest req = ctx.Request;
            HttpListenerResponse res = ctx.Response;
            try
            {
                string origin = req.Headers["Origin"];
                if (!IsAllowedOrigin(origin))
                {
                    res.StatusCode = 403;
                    res.Close();
                    return;
                }

                ApplyCors(req, res);

                if (req.HttpMethod == "OPTIONS")
                {
                    res.StatusCode = 204;
                    res.Close();
                    return;
                }

                string path = req.Url.AbsolutePath ?? "/";

                if (path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                {
                    res.Headers["Cache-Control"] = "no-store";
                    RouteApi(path.ToLowerInvariant(), req, res);
                    return;
                }

                ServeStaticFile(path, res);
            }
            catch (Exception ex)
            {
                try
                {
                    WriteJson(res, 500, "{\"ok\":false,\"error\":" + JsonEscape(ex.Message) + "}");
                }
                catch { }
            }
            finally
            {
                try { res.OutputStream.Close(); } catch { }
            }
        }

        static void RouteApi(string path, HttpListenerRequest req, HttpListenerResponse res)
        {
            if (path.StartsWith("/api/view/", StringComparison.OrdinalIgnoreCase))
            {
                string rawName = req.Url.AbsolutePath.Substring("/api/view/".Length);
                string dispName = Uri.UnescapeDataString(rawName ?? "").Trim();
                HandleStreamFile(req, res, dispName);
                return;
            }

            switch (path)
            {
                case "/api/ping":
                    HandlePing(res);
                    break;
                case "/api/remote-info":
                    HandleRemoteInfo(req, res);
                    break;
                case "/api/list-dirs":
                    HandleListDirs(req, res);
                    break;
                case "/api/pick-folder":
                    HandlePickFolder(req, res);
                    break;
                case "/api/scan":
                    HandleScan(req, res);
                    break;
                case "/api/file":
                    HandleStreamFile(req, res, null);
                    break;
                case "/api/rename":
                    HandleRename(req, res);
                    break;
                case "/api/delete":
                    HandleDelete(req, res);
                    break;
                case "/api/explorer":
                    HandleExplorer(req, res);
                    break;
                case "/api/open":
                    HandleOpenDefaultApp(req, res);
                    break;
                default:
                    WriteJson(res, 404, "{\"ok\":false,\"error\":\"Unbekannter Endpunkt\"}");
                    break;
            }
        }

        static void HandlePing(HttpListenerResponse res)
        {
            List<string> drives = new List<string>();
            try
            {
                foreach (DriveInfo d in DriveInfo.GetDrives())
                {
                    if (d.IsReady)
                    {
                        drives.Add(d.Name.TrimEnd('\\').ToUpperInvariant());
                    }
                }
            }
            catch { }

            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string downloads = Path.Combine(userProfile, "Downloads");
            string pictures = Environment.GetFolderPath(Environment.SpecialFolder.MyPictures);
            string oneDrive = DetectOneDriveFolder();
            string iCloud = DetectICloudFolder();
            string googleDrive = DetectGoogleDriveFolder();

            StringBuilder sb = new StringBuilder(768);
            sb.Append("{\"ok\":true,\"version\":").Append(JsonEscape(VERSION));
            sb.Append(",\"hasLocalWeb\":").Append(!string.IsNullOrEmpty(_webRoot) ? "true" : "false");
            sb.Append(",\"remoteRunning\":").Append(_remoteRunning ? "true" : "false");
            sb.Append(",\"remotePort\":").Append(REMOTE_PORT);
            sb.Append(",\"drives\":[");
            for (int i = 0; i < drives.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append(JsonEscape(drives[i]));
            }
            sb.Append("],\"specialFolders\":{");
            sb.Append("\"oneDrive\":").Append(JsonEscape(oneDrive));
            sb.Append(",\"iCloudDrive\":").Append(JsonEscape(iCloud));
            sb.Append(",\"googleDrive\":").Append(JsonEscape(googleDrive));
            sb.Append(",\"documents\":").Append(JsonEscape(docs));
            sb.Append(",\"desktop\":").Append(JsonEscape(desktop));
            sb.Append(",\"downloads\":").Append(JsonEscape(Directory.Exists(downloads) ? downloads : ""));
            sb.Append(",\"pictures\":").Append(JsonEscape(pictures));
            sb.Append("}}");

            WriteJson(res, 200, sb.ToString());
        }

        static void HandleRemoteInfo(HttpListenerRequest req, HttpListenerResponse res)
        {
            string regen = GetQueryParam(req.Url.Query, "regen");
            if (regen == "1" || string.Equals(regen, "true", StringComparison.OrdinalIgnoreCase))
            {
                _remotePin = LoadOrCreateRemotePin(true);
            }
            List<KeyValuePair<string, string>> ips = GetLocalNetworkIps();
            StringBuilder sb = new StringBuilder(1024);
            sb.Append("{\"ok\":true,\"running\":").Append(_remoteRunning ? "true" : "false");
            sb.Append(",\"port\":").Append(REMOTE_PORT);
            sb.Append(",\"pin\":").Append(JsonEscape(_remotePin));
            sb.Append(",\"pcName\":").Append(JsonEscape(Environment.MachineName));
            sb.Append(",\"endpoints\":[");
            for (int i = 0; i < ips.Count; i++)
            {
                if (i > 0) sb.Append(',');
                string iface = ips[i].Key;
                string ip = ips[i].Value;
                bool isVpn = iface.IndexOf("Nord", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             iface.IndexOf("Tailscale", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             iface.IndexOf("VPN", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             ip.StartsWith("100.");
                string baseUrl = "http://" + ip + ":" + REMOTE_PORT + "/";
                string quickUrl = baseUrl + "?pin=" + _remotePin;
                sb.Append("{\"name\":").Append(JsonEscape(iface))
                  .Append(",\"ip\":").Append(JsonEscape(ip))
                  .Append(",\"isVpn\":").Append(isVpn ? "true" : "false")
                  .Append(",\"url\":").Append(JsonEscape(baseUrl))
                  .Append(",\"quickUrl\":").Append(JsonEscape(quickUrl))
                  .Append('}');
            }
            sb.Append("]}");
            WriteJson(res, 200, sb.ToString());
        }

        static void HandleListDirs(HttpListenerRequest req, HttpListenerResponse res)
        {
            string rawPath = (GetQueryParam(req.Url.Query, "path") ?? "").Trim();
            StringBuilder sb = new StringBuilder(4096);

            if (string.IsNullOrEmpty(rawPath))
            {
                // Root view: list all ready drives
                sb.Append("{\"ok\":true,\"path\":\"\",\"parent\":\"\",\"isRoot\":true,\"items\":[");
                bool first = true;
                try
                {
                    foreach (DriveInfo d in DriveInfo.GetDrives())
                    {
                        if (!d.IsReady) continue;
                        if (!first) sb.Append(',');
                        first = false;
                        string label = "";
                        try { label = d.VolumeLabel ?? ""; } catch { }
                        string disp = string.IsNullOrEmpty(label)
                            ? d.Name.TrimEnd('\\')
                            : (d.Name.TrimEnd('\\') + " (" + label + ")");
                        sb.Append("{\"name\":").Append(JsonEscape(disp))
                          .Append(",\"path\":").Append(JsonEscape(d.Name))
                          .Append(",\"isDrive\":true}");
                    }
                }
                catch { }
                sb.Append("]}");
                WriteJson(res, 200, sb.ToString());
                return;
            }

            string target = ResolveWindowsPath(rawPath);
            if (target.Length == 2 && target[1] == ':') target += "\\";
            if (!Directory.Exists(target))
            {
                WriteJson(res, 404, "{\"ok\":false,\"error\":\"Ordner nicht gefunden\"}");
                return;
            }

            bool isDrive = (target.Length == 3 && target[1] == ':' && target[2] == '\\');
            string parent = "";
            if (!isDrive)
            {
                try
                {
                    DirectoryInfo pdi = Directory.GetParent(target.TrimEnd('\\'));
                    if (pdi != null) parent = pdi.FullName;
                }
                catch { }
            }

            List<DirectoryInfo> subdirs = new List<DirectoryInfo>();
            try
            {
                DirectoryInfo di = new DirectoryInfo(target);
                foreach (DirectoryInfo sub in di.EnumerateDirectories())
                {
                    try
                    {
                        if (IsSystemJunction(sub.Attributes)) continue;
                        if (sub.Name.StartsWith("$")) continue;
                        if (SKIP_ALWAYS.Contains(sub.Name)) continue;
                        subdirs.Add(sub);
                    }
                    catch { }
                }
            }
            catch { }

            subdirs.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name));

            sb.Append("{\"ok\":true,\"path\":").Append(JsonEscape(target))
              .Append(",\"parent\":").Append(JsonEscape(parent))
              .Append(",\"isRoot\":false,\"items\":[");
            for (int i = 0; i < subdirs.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("{\"name\":").Append(JsonEscape(subdirs[i].Name))
                  .Append(",\"path\":").Append(JsonEscape(subdirs[i].FullName))
                  .Append(",\"isDrive\":false}");
            }
            sb.Append("]}");
            WriteJson(res, 200, sb.ToString());
        }

        static readonly object _pickerLock = new object();
        static volatile IntPtr _activePickerOwner = IntPtr.Zero;

        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        static void ForceForeground(IntPtr hWnd)
        {
            if (hWnd == IntPtr.Zero) return;
            try
            {
                IntPtr fg = GetForegroundWindow();
                uint fgPid;
                uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
                uint curTid = GetCurrentThreadId();
                bool attached = false;
                if (fgTid != 0 && fgTid != curTid)
                {
                    attached = AttachThreadInput(curTid, fgTid, true);
                }
                ShowWindow(hWnd, 9); // SW_RESTORE
                BringWindowToTop(hWnd);
                SetForegroundWindow(hWnd);
                if (attached) AttachThreadInput(curTid, fgTid, false);
            }
            catch { }
        }

        static void LogDiag(string msg)
        {
            try
            {
                string logPath = Path.Combine(Path.GetTempPath(), "suchmaschine_helfer.log");
                File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + msg + Environment.NewLine, Encoding.UTF8);
            }
            catch { }
        }

        static void HandlePickFolder(HttpListenerRequest req, HttpListenerResponse res)
        {
            if (_activePickerOwner != IntPtr.Zero)
            {
                ForceForeground(_activePickerOwner);
                WriteJson(res, 200, "{\"ok\":false,\"busy\":true}");
                return;
            }

            string initial = GetQueryParam(req.Url.Query, "initial") ?? "";
            string title = GetQueryParam(req.Url.Query, "title") ?? "Ordner für Dokumenten-Suche Pro auswählen";
            string selected = null;
            Exception err = null;

            lock (_pickerLock)
            {
                Thread sta = new Thread(() =>
                {
                    try
                    {
                        selected = ShowModernFolderDialog(title, initial);
                    }
                    catch (Exception ex)
                    {
                        err = ex;
                        LogDiag("PickFolder error: " + ex);
                    }
                });
                sta.SetApartmentState(ApartmentState.STA);
                sta.Start();
                sta.Join();
            }

            if (err != null)
            {
                WriteJson(res, 500, "{\"ok\":false,\"error\":" + JsonEscape(err.Message) + "}");
                return;
            }
            if (string.IsNullOrEmpty(selected))
            {
                WriteJson(res, 200, "{\"ok\":false,\"cancelled\":true}");
                return;
            }
            WriteJson(res, 200, "{\"ok\":true,\"path\":" + JsonEscape(selected) + "}");
        }

        static string ShowModernFolderDialog(string title, string initialDir)
        {
            using (Form owner = new Form())
            {
                owner.Text = title;
                owner.TopMost = true;
                owner.ShowInTaskbar = true;
                owner.FormBorderStyle = FormBorderStyle.FixedToolWindow;
                owner.StartPosition = FormStartPosition.CenterScreen;
                owner.Size = new Size(1, 1);
                owner.Opacity = 0.0;
                owner.Show();
                _activePickerOwner = owner.Handle;
                ForceForeground(owner.Handle);
                owner.Activate();

                try
                {
                    return VistaFolderPicker.ShowDialog(owner.Handle, title, initialDir);
                }
                catch (Exception ex)
                {
                    LogDiag("VistaFolderPicker fallback: " + ex.Message);
                    using (FolderBrowserDialog fbd = new FolderBrowserDialog())
                    {
                        fbd.Description = title;
                        fbd.ShowNewFolderButton = false;
                        if (!string.IsNullOrEmpty(initialDir) && Directory.Exists(initialDir))
                            fbd.SelectedPath = initialDir;
                        if (fbd.ShowDialog(owner) == DialogResult.OK)
                            return fbd.SelectedPath;
                        return null;
                    }
                }
                finally
                {
                    _activePickerOwner = IntPtr.Zero;
                }
            }
        }

        static void HandleScan(HttpListenerRequest req, HttpListenerResponse res)
        {
            string rawPath = GetQueryParam(req.Url.Query, "path") ?? "";
            string target = ResolveWindowsPath(rawPath);
            if (string.IsNullOrEmpty(target) || !Directory.Exists(target))
            {
                WriteJson(res, 404, "{\"ok\":false,\"error\":\"Ordner nicht gefunden: " + rawPath.Replace("\"", "'") + "\"}");
                return;
            }

            // Normalize drive root e.g. "D:" -> "D:\"
            if (target.Length == 2 && target[1] == ':') target += "\\";
            bool isDriveRoot = (target.Length == 3 && target[1] == ':' && target[2] == '\\');
            string rootClean = isDriveRoot ? target : target.TrimEnd('\\');
            bool skipNoiseDirs = IsUserProfileOrDrive(rootClean, isDriveRoot);
            string rootName = isDriveRoot ? target.Substring(0, 2).ToUpperInvariant() : Path.GetFileName(rootClean);

            StringBuilder filesJson = new StringBuilder(65536);
            StringBuilder dirsJson = new StringBuilder(16384);
            filesJson.Append('[');
            dirsJson.Append('[');
            bool firstFile = true;
            bool firstDir = true;
            int fileCount = 0;

            Stack<KeyValuePair<string, string>> stack = new Stack<KeyValuePair<string, string>>();
            stack.Push(new KeyValuePair<string, string>(rootClean, ""));

            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

            while (stack.Count > 0)
            {
                KeyValuePair<string, string> cur = stack.Pop();
                string curFull = cur.Key;
                string curRel = cur.Value;

                DirectoryInfo di;
                try { di = new DirectoryInfo(curFull); }
                catch { continue; }

                IEnumerable<FileSystemInfo> entries;
                try { entries = di.EnumerateFileSystemInfos(); }
                catch { continue; }

                foreach (FileSystemInfo fsi in entries)
                {
                    try
                    {
                        string name = fsi.Name;
                        if (string.IsNullOrEmpty(name)) continue;

                        if ((fsi.Attributes & FileAttributes.Directory) != 0)
                        {
                            // Legacy Windows junctions überspringen, aber OneDrive & iCloudDrive Files-On-Demand Ordner erlauben!
                            if (IsSystemJunction(fsi.Attributes)) continue;
                            if (name.StartsWith("$")) continue;
                            if (SKIP_ALWAYS.Contains(name)) continue;
                            if (skipNoiseDirs)
                            {
                                if ((fsi.Attributes & FileAttributes.System) != 0) continue;
                                if ((fsi.Attributes & FileAttributes.Hidden) != 0) continue;
                                if (isDriveRoot && string.IsNullOrEmpty(curRel) && SKIP_DRIVE_ROOT.Contains(name)) continue;
                                if (SKIP_UNDER_DRIVE_ROOT.Contains(name)) continue;
                                if (name.StartsWith(".")) continue;
                            }

                            string subRel = string.IsNullOrEmpty(curRel) ? name : (curRel + "\\" + name);
                            if (subRel.Split('\\').Length > 28) continue;
                            if (!firstDir) dirsJson.Append(',');
                            firstDir = false;
                            dirsJson.Append(JsonEscape(subRel));
                            stack.Push(new KeyValuePair<string, string>(fsi.FullName, subRel));
                        }
                        else
                        {
                            if (name.StartsWith("~$") || name.Equals("desktop.ini", StringComparison.OrdinalIgnoreCase) ||
                                name.Equals("thumbs.db", StringComparison.OrdinalIgnoreCase))
                                continue;

                            FileInfo fi = fsi as FileInfo;
                            long size = fi != null ? fi.Length : 0;
                            long mtime = 0;
                            try
                            {
                                mtime = (long)(fsi.LastWriteTimeUtc - epoch).TotalMilliseconds;
                                if (mtime < 0) mtime = 0;
                            }
                            catch { }

                            if (!firstFile) filesJson.Append(',');
                            firstFile = false;
                            filesJson.Append("{\"name\":").Append(JsonEscape(name))
                                     .Append(",\"dir\":").Append(JsonEscape(curRel))
                                     .Append(",\"fullPath\":").Append(JsonEscape(fsi.FullName))
                                     .Append(",\"size\":").Append(size)
                                     .Append(",\"mtime\":").Append(mtime)
                                     .Append('}');
                            fileCount++;
                        }
                    }
                    catch { }
                }
            }

            filesJson.Append(']');
            dirsJson.Append(']');

            StringBuilder outJson = new StringBuilder(filesJson.Length + dirsJson.Length + 256);
            outJson.Append("{\"ok\":true,\"rootPath\":").Append(JsonEscape(rootClean))
                   .Append(",\"rootName\":").Append(JsonEscape(rootName))
                   .Append(",\"count\":").Append(fileCount)
                   .Append(",\"files\":").Append(filesJson)
                   .Append(",\"dirs\":").Append(dirsJson)
                   .Append('}');

            WriteJson(res, 200, outJson.ToString());
        }

        static void HandleStreamFile(HttpListenerRequest req, HttpListenerResponse res, string displayFileName)
        {
            string rawPath = GetQueryParam(req.Url.Query, "path") ?? "";
            string target = ResolveWindowsPath(rawPath);
            if (string.IsNullOrEmpty(target) || !File.Exists(target))
            {
                res.StatusCode = 404;
                return;
            }

            string mime = GetMimeType(Path.GetExtension(target));
            res.ContentType = mime;
            res.Headers["Accept-Ranges"] = "bytes";

            string fname = !string.IsNullOrEmpty(displayFileName) ? displayFileName : Path.GetFileName(target);
            if (!string.IsNullOrEmpty(fname))
            {
                string asciiSafe = RegexSafeAsciiFilename(fname);
                res.Headers["Content-Disposition"] = "inline; filename=\"" + asciiSafe + "\"; filename*=UTF-8''" + Uri.EscapeDataString(fname);
            }

            using (FileStream fs = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                long total = fs.Length;
                long start = 0;
                long end = total - 1;
                bool isRange = false;

                string rangeHeader = req.Headers["Range"];
                if (!string.IsNullOrEmpty(rangeHeader) && rangeHeader.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase) && total > 0)
                {
                    string[] parts = rangeHeader.Substring(6).Split('-');
                    long parsedStart;
                    if (long.TryParse(parts[0], out parsedStart))
                    {
                        start = Math.Max(0, Math.Min(parsedStart, total - 1));
                        long parsedEnd;
                        if (parts.Length > 1 && long.TryParse(parts[1], out parsedEnd))
                            end = Math.Max(start, Math.Min(parsedEnd, total - 1));
                        isRange = true;
                    }
                }

                long length = total == 0 ? 0 : (end - start + 1);
                if (isRange)
                {
                    res.StatusCode = 206;
                    res.Headers["Content-Range"] = "bytes " + start + "-" + end + "/" + total;
                }
                else
                {
                    res.StatusCode = 200;
                }
                res.ContentLength64 = length;

                if (length > 0)
                {
                    fs.Seek(start, SeekOrigin.Begin);
                    byte[] buffer = new byte[65536];
                    long remaining = length;
                    while (remaining > 0)
                    {
                        int toRead = (int)Math.Min(buffer.Length, remaining);
                        int read = fs.Read(buffer, 0, toRead);
                        if (read <= 0) break;
                        res.OutputStream.Write(buffer, 0, read);
                        remaining -= read;
                    }
                }
            }
        }

        static void HandleRename(HttpListenerRequest req, HttpListenerResponse res)
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            string oldPath = ResolveWindowsPath(GetDictString(body, "path"));
            string newName = (GetDictString(body, "newName") ?? "").Trim();

            if (string.IsNullOrEmpty(oldPath) || string.IsNullOrEmpty(newName))
            {
                WriteJson(res, 400, "{\"ok\":false,\"error\":\"Pfad oder neuer Name fehlt\"}");
                return;
            }
            if (newName.IndexOfAny(new[] { '\\', '/', ':', '*', '?', '"', '<', '>', '|' }) >= 0)
            {
                WriteJson(res, 400, "{\"ok\":false,\"error\":\"Ungültige Zeichen im Dateinamen\"}");
                return;
            }

            string dir = Path.GetDirectoryName(oldPath);
            string newPath = Path.Combine(dir, newName);

            if (string.Equals(oldPath, newPath, StringComparison.OrdinalIgnoreCase))
            {
                if (oldPath != newPath)
                {
                    string tmp = oldPath + ".__tmp_case_" + Guid.NewGuid().ToString("N").Substring(0, 6);
                    if (File.Exists(oldPath)) { File.Move(oldPath, tmp); File.Move(tmp, newPath); }
                    else if (Directory.Exists(oldPath)) { Directory.Move(oldPath, tmp); Directory.Move(tmp, newPath); }
                }
                WriteJson(res, 200, "{\"ok\":true,\"newPath\":" + JsonEscape(newPath) + "}");
                return;
            }

            if (File.Exists(newPath) || Directory.Exists(newPath))
            {
                WriteJson(res, 409, "{\"ok\":false,\"error\":\"Eine Datei mit diesem Namen existiert bereits\"}");
                return;
            }

            if (File.Exists(oldPath))
            {
                File.Move(oldPath, newPath);
            }
            else if (Directory.Exists(oldPath))
            {
                Directory.Move(oldPath, newPath);
            }
            else
            {
                WriteJson(res, 404, "{\"ok\":false,\"error\":\"Datei nicht gefunden\"}");
                return;
            }

            WriteJson(res, 200, "{\"ok\":true,\"newPath\":" + JsonEscape(newPath) + "}");
        }

        static void HandleDelete(HttpListenerRequest req, HttpListenerResponse res)
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            string target = ResolveWindowsPath(GetDictString(body, "path"));
            if (string.IsNullOrEmpty(target))
            {
                WriteJson(res, 400, "{\"ok\":false,\"error\":\"Pfad fehlt\"}");
                return;
            }

            if (File.Exists(target))
            {
                FileSystem.DeleteFile(target, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                WriteJson(res, 200, "{\"ok\":true,\"recycled\":true}");
            }
            else if (Directory.Exists(target))
            {
                FileSystem.DeleteDirectory(target, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                WriteJson(res, 200, "{\"ok\":true,\"recycled\":true}");
            }
            else
            {
                WriteJson(res, 404, "{\"ok\":false,\"error\":\"Datei oder Ordner nicht gefunden\"}");
            }
        }

        static void HandleExplorer(HttpListenerRequest req, HttpListenerResponse res)
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            string rawPath = GetDictString(body, "path");
            string target = ResolveWindowsPath(rawPath);

            if (string.IsNullOrEmpty(target))
            {
                WriteJson(res, 400, "{\"ok\":false,\"error\":\"Pfad fehlt\"}");
                return;
            }

            if (File.Exists(target))
            {
                Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + target + "\"") { UseShellExecute = true });
                WriteJson(res, 200, "{\"ok\":true,\"opened\":" + JsonEscape(target) + "}");
                return;
            }
            if (Directory.Exists(target))
            {
                Process.Start(new ProcessStartInfo("explorer.exe", "\"" + target + "\"") { UseShellExecute = true });
                WriteJson(res, 200, "{\"ok\":true,\"opened\":" + JsonEscape(target) + "}");
                return;
            }

            // Fallback: open nearest existing parent folder
            string parent = target;
            while (!string.IsNullOrEmpty(parent))
            {
                parent = Path.GetDirectoryName(parent);
                if (!string.IsNullOrEmpty(parent) && Directory.Exists(parent))
                {
                    Process.Start(new ProcessStartInfo("explorer.exe", "\"" + parent + "\"") { UseShellExecute = true });
                    WriteJson(res, 200, "{\"ok\":true,\"opened\":" + JsonEscape(parent) + "}");
                    return;
                }
            }

            WriteJson(res, 404, "{\"ok\":false,\"error\":\"Pfad nicht gefunden\"}");
        }

        static readonly HashSet<string> BLOCKED_EXEC_EXT = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".exe", ".bat", ".cmd", ".com", ".msi", ".msp", ".ps1", ".vbs", ".vbe",
            ".js", ".jse", ".wsf", ".wsh", ".scr", ".pif", ".reg", ".hta", ".cpl", ".msc"
        };

        static void HandleOpenDefaultApp(HttpListenerRequest req, HttpListenerResponse res)
        {
            Dictionary<string, object> body = ReadJsonBody(req);
            string rawPath = GetDictString(body, "path");
            string target = ResolveWindowsPath(rawPath);

            if (string.IsNullOrEmpty(target) || !File.Exists(target))
            {
                WriteJson(res, 404, "{\"ok\":false,\"error\":\"Datei nicht gefunden\"}");
                return;
            }

            string ext = Path.GetExtension(target) ?? "";
            if (BLOCKED_EXEC_EXT.Contains(ext))
            {
                // Aus Sicherheitsgründen ausführbare Programme/Skripte nicht direkt starten, sondern im Explorer markieren
                Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + target + "\"") { UseShellExecute = true });
                WriteJson(res, 200, "{\"ok\":true,\"opened\":" + JsonEscape(target) + ",\"fallbackExplorer\":true}");
                return;
            }

            Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
            WriteJson(res, 200, "{\"ok\":true,\"opened\":" + JsonEscape(target) + "}");
        }

        static void ServeStaticFile(string reqPath, HttpListenerResponse res)
        {
            if (string.IsNullOrEmpty(_webRoot))
            {
                res.StatusCode = 302;
                res.RedirectLocation = GITHUB_APP_URL;
                return;
            }

            string rel = Uri.UnescapeDataString((reqPath ?? "/").TrimStart('/')).Replace('/', '\\');
            if (string.IsNullOrEmpty(rel))
            {
                rel = File.Exists(Path.Combine(_webRoot, "index.html")) ? "index.html" : "PDF-Suche-Web.html";
            }

            string full = Path.GetFullPath(Path.Combine(_webRoot, rel));
            string rootFull = Path.GetFullPath(_webRoot);
            if (!full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
            {
                res.StatusCode = 404;
                return;
            }

            byte[] data = File.ReadAllBytes(full);
            res.ContentType = GetMimeType(Path.GetExtension(full));
            res.ContentLength64 = data.Length;
            res.OutputStream.Write(data, 0, data.Length);
        }

        static string ResolveWindowsPath(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "";
            string p = raw.Trim().Trim('"').Replace('/', '\\');
            if (p.Length == 2 && p[1] == ':') p += "\\";
            if (File.Exists(p) || Directory.Exists(p)) return p;

            // Translate German Explorer labels (Dokumente -> Documents, Benutzer -> Users, ...)
            string[] segs = p.Split('\\');
            bool changed = false;
            for (int i = 0; i < segs.Length; i++)
            {
                string mapped;
                if (GERMAN_TO_EN.TryGetValue(segs[i], out mapped))
                {
                    segs[i] = mapped;
                    changed = true;
                }
            }
            if (changed)
            {
                string alt = string.Join("\\", segs);
                if (File.Exists(alt) || Directory.Exists(alt)) return alt;
            }
            return p;
        }

        static Dictionary<string, object> ReadJsonBody(HttpListenerRequest req)
        {
            // JSON ist immer UTF-8 (HttpListenerRequest.ContentEncoding fällt sonst ohne charset auf Windows-1252 zurück und zerstört Umlaute & Emojis!)
            using (StreamReader sr = new StreamReader(req.InputStream, Encoding.UTF8))
            {
                string raw = sr.ReadToEnd();
                if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
                return _json.Deserialize<Dictionary<string, object>>(raw) ?? new Dictionary<string, object>();
            }
        }

        static string GetDictString(Dictionary<string, object> dict, string key)
        {
            object v;
            if (dict != null && dict.TryGetValue(key, out v) && v != null) return v.ToString();
            return "";
        }

        static string GetQueryParam(string query, string key)
        {
            if (string.IsNullOrEmpty(query)) return null;
            string q = query.TrimStart('?');
            foreach (string pair in q.Split('&'))
            {
                int eq = pair.IndexOf('=');
                if (eq < 0) continue;
                string k = Uri.UnescapeDataString(pair.Substring(0, eq).Replace('+', ' '));
                if (string.Equals(k, key, StringComparison.OrdinalIgnoreCase))
                {
                    return Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                }
            }
            return null;
        }

        static void WriteJson(HttpListenerResponse res, int status, string json)
        {
            byte[] buf = Encoding.UTF8.GetBytes(json);
            res.StatusCode = status;
            res.ContentType = "application/json; charset=utf-8";
            res.ContentLength64 = buf.Length;
            res.OutputStream.Write(buf, 0, buf.Length);
        }

        static string JsonEscape(string s)
        {
            if (s == null) return "\"\"";
            StringBuilder sb = new StringBuilder(s.Length + 4);
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }

        static string RegexSafeAsciiFilename(string name)
        {
            StringBuilder sb = new StringBuilder(name.Length);
            foreach (char c in name)
            {
                if (c >= 32 && c < 127 && c != '"' && c != '\\' && c != ';') sb.Append(c);
                else sb.Append('_');
            }
            return sb.Length > 0 ? sb.ToString() : "datei";
        }

        static string GetMimeType(string ext)
        {
            switch ((ext ?? "").ToLowerInvariant())
            {
                case ".html": case ".htm": return "text/html; charset=utf-8";
                case ".js": case ".mjs": return "application/javascript; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".pdf": return "application/pdf";
                case ".png": return "image/png";
                case ".jpg": case ".jpeg": return "image/jpeg";
                case ".gif": return "image/gif";
                case ".webp": return "image/webp";
                case ".svg": return "image/svg+xml";
                case ".bmp": return "image/bmp";
                case ".ico": return "image/x-icon";
                case ".mp4": case ".m4v": return "video/mp4";
                case ".webm": return "video/webm";
                case ".mkv": return "video/x-matroska";
                case ".mov": return "video/quicktime";
                case ".avi": return "video/x-msvideo";
                case ".mp3": return "audio/mpeg";
                case ".wav": return "audio/wav";
                case ".ogg": case ".opus": return "audio/ogg";
                case ".m4a": case ".aac": return "audio/mp4";
                case ".flac": return "audio/flac";
                case ".txt": case ".log": case ".md": case ".csv": case ".ini": return "text/plain; charset=utf-8";
                case ".xml": return "application/xml; charset=utf-8";
                case ".docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
                case ".xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
                case ".pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
                default: return "application/octet-stream";
            }
        }
    }

    // Modern Windows 10/11 IFileOpenDialog Folder Picker (no external NuGet needed)
    static class VistaFolderPicker
    {
        const uint FOS_PICKFOLDERS = 0x00000020;
        const uint FOS_FORCEFILESYSTEM = 0x00000040;
        const uint FOS_PATHMUSTEXIST = 0x00000800;
        const uint SIGDN_FILESYSPATH = 0x80058000;

        public static string ShowDialog(IntPtr hwndOwner, string title, string initialDir)
        {
            IFileOpenDialog dialog = (IFileOpenDialog)new FileOpenDialogRCW();
            try
            {
                uint opts;
                dialog.GetOptions(out opts);
                dialog.SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
                if (!string.IsNullOrEmpty(title)) dialog.SetTitle(title);

                if (!string.IsNullOrEmpty(initialDir) && Directory.Exists(initialDir))
                {
                    IShellItem item;
                    Guid riid = typeof(IShellItem).GUID;
                    if (SHCreateItemFromParsingName(initialDir, IntPtr.Zero, ref riid, out item) == 0 && item != null)
                    {
                        dialog.SetFolder(item);
                        Marshal.ReleaseComObject(item);
                    }
                }

                int hr = dialog.Show(hwndOwner);
                if (hr != 0) return null;

                IShellItem result;
                dialog.GetResult(out result);
                if (result == null) return null;
                try
                {
                    string path;
                    result.GetDisplayName(SIGDN_FILESYSPATH, out path);
                    return path;
                }
                finally
                {
                    Marshal.ReleaseComObject(result);
                }
            }
            finally
            {
                Marshal.ReleaseComObject(dialog);
            }
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
        static extern int SHCreateItemFromParsingName(
            [MarshalAs(UnmanagedType.LPWStr)] string pszPath,
            IntPtr pbc,
            ref Guid riid,
            [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);

        [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
        class FileOpenDialogRCW { }

        [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileOpenDialog
        {
            [PreserveSig] int Show(IntPtr parent);
            void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
            void SetFileTypeIndex(uint iFileType);
            void GetFileTypeIndex(out uint piFileType);
            void Advise(IntPtr pfde, out uint pdwCookie);
            void Unadvise(uint dwCookie);
            void SetOptions(uint fos);
            void GetOptions(out uint pfos);
            void SetDefaultFolder(IShellItem psi);
            void SetFolder(IShellItem psi);
            void GetFolder(out IShellItem ppsi);
            void GetCurrentSelection(out IShellItem ppsi);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
            void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
            void GetResult(out IShellItem ppsi);
            void AddPlace(IShellItem psi, int alignment);
            void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
            void Close(int hr);
            void SetClientGuid(ref Guid guid);
            void ClearClientData();
            void SetFilter(IntPtr pFilter);
            void GetResults(out IntPtr ppenum);
            void GetSelectedItems(out IntPtr ppsai);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
            void GetParent(out IShellItem ppsi);
            void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
            void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
            void Compare(IShellItem psi, uint hint, out int piOrder);
        }
    }
}
