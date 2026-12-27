using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class StudioWindow : Form
{
    private readonly Backend backend;
    private readonly DesktopApplication application;
    private readonly string profile;
    private TaskCompletionSource<bool> presentationExit;
    private readonly bool player;
    private readonly StudioWindow editor;
    private readonly WebView2 web;

    // Only the presentation and its WebView opt out of tablet press-and-hold.
    private const int WM_TABLET_QUERYSYSTEMGESTURESTATUS = 0x02CC;
    private const int TABLET_DISABLE_PRESSANDHOLD = 0x00000001;

    private sealed class PresentationView : WebView2
    {
        protected override void WndProc(ref System.Windows.Forms.Message m)
        {
            base.WndProc(ref m);
            if (m.Msg == WM_TABLET_QUERYSYSTEMGESTURESTATUS)
                m.Result = new IntPtr(m.Result.ToInt64() | TABLET_DISABLE_PRESSANDHOLD);
        }
    }

    private readonly Label loading = new Label();
    private CoreWebView2Environment environment;
    private StudioWindow presentation;
    private bool loaded, canClose, presenterReady;
    private TaskCompletionSource<bool> pendingSave;
    private TaskCompletionSource<bool> exitResponding;
    private bool savingScreenshot;
    private bool choosingCopy;
    private bool choosingFolder;
    private bool configuringHost;
    private string presentationKey;
    internal string StartupPath, OpeningKey;
    private string editorKey, editorPath, playPath;
    private ulong openingNavigation;

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int command);

    private void RestoreIfMinimized()
    {
        // SW_RESTORE keeps a previously maximized workspace maximized.
        if (WindowState == FormWindowState.Minimized) ShowWindow(Handle, 9);
    }

    private static string DeckKey(string url)
    {
        return Regex.Match(new Uri(url).Query, @"[?&]deck=([0-9a-f]{32})(?:&|$)").Groups[1].Value;
    }

    private static bool SamePath(string path, string other)
    {
        return !String.IsNullOrEmpty(path) && String.Equals(path, other, StringComparison.OrdinalIgnoreCase);
    }

    internal bool FocusPresentation(string key, string path)
    {
        if (IsDisposed || !Presenting || presentation.Disposing) return false;
        bool sameDeck = !String.IsNullOrEmpty(key) && presentation.presentationKey == key;
        if (!sameDeck && !SamePath(path, presentation.playPath)) return false;
        RestoreIfMinimized();
        presentation.BringForward();
        SetForegroundWindow(presentation.Handle);
        return true;
    }

    internal bool FocusEditor(string key, string path)
    {
        if (IsDisposed || Disposing || canClose) return false;
        if ((!String.IsNullOrEmpty(key) && (key == editorKey || key == OpeningKey)) ||
            SamePath(path, editorPath) || SamePath(path, StartupPath)) {
            BringForward();
            SetForegroundWindow(Handle);
            return true;
        }
        return false;
    }

    private readonly string route;
    [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);

    protected override void WndProc(ref System.Windows.Forms.Message m)
    {
        // The foreground editor transfers focus only for its own delivery helper and a local WorkBuddy window.
        if(m.Msg==0x8052 && backend!=null && !player && m.LParam.ToInt64()==backend.WindowToken && GetForegroundWindow()==Handle) {
            uint pid;GetWindowThreadProcessId(m.WParam,out pid);
            try {
                using(var app=System.Diagnostics.Process.GetProcessById((int)pid)) {
                    string path=app.MainModule.FileName;
                    string[] roots={Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs")};
                    if(app.ProcessName=="WorkBuddy-app" && app.MainWindowHandle==m.WParam &&
                        roots.Any(root=>path.StartsWith(Path.Combine(root,"WorkBuddy")+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))) {
                        var target=m.WParam;
                        // Leave the synchronous cross-process message before changing foreground ownership.
                        BeginInvoke(new Action(()=>{if(GetForegroundWindow()==Handle)SetForegroundWindow(target);}));
                        m.Result=new IntPtr(1);
                    }
                }
            } catch(System.ComponentModel.Win32Exception) {} catch(ArgumentException) {} catch(InvalidOperationException) {}
            return;
        }
        base.WndProc(ref m);
        if (player && m.Msg == WM_TABLET_QUERYSYSTEMGESTURESTATUS)
            m.Result = new IntPtr(m.Result.ToInt64() | TABLET_DISABLE_PRESSANDHOLD);
    }

    internal StudioWindow(Backend backend, bool player, StudioWindow editor, DesktopApplication application)
    {
        this.backend = backend;
        this.player = player;
        web = player ? new PresentationView() : new WebView2();
        this.editor = editor;
        this.application = application;
        profile = editor == null ? "workspace-" + Guid.NewGuid().ToString("N") : editor.profile;
        route = player ? "/show.html" : "/";
        Text = player ? "可页播放器" : "可页";
        MinimumSize = new Size(480, 320);
        BackColor = player ? Color.FromArgb(16,28,48) : Color.FromArgb(255,255,255);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        loading.Text = player ? "正在准备放映…" : "正在打开幻灯片库…";
        loading.Font = new Font("Microsoft YaHei UI", 14);
        loading.ForeColor = player ? Color.WhiteSmoke : Color.FromArgb(23,45,73);
        loading.TextAlign = ContentAlignment.MiddleCenter;
        loading.Dock = web.Dock = DockStyle.Fill;
        Controls.Add(web);
        Controls.Add(loading);
        if (player) {
            KeyPreview = true;
            KeyDown += EscapePlayer;
            web.KeyDown += EscapePlayer;
            EnterFullscreen(Screen.FromControl(editor ?? this));
        }
        else {
            // Seed the normal bounds only once. Windows remembers later manual resizes.
            StartPosition = FormStartPosition.Manual;
            var point = Cursor.Position;
            Bounds = InitialWindowBounds(Screen.FromPoint(point).WorkingArea, MonitorDpi(point));
            // A fixed physical minimum can leave less than 200 CSS pixels at high DPI.
            Load += delegate { FitMinimumWindow(DeviceDpi); };
            DpiChanged += (sender, change) => FitMinimumWindow(change.DeviceDpiNew);
        }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern IntPtr MonitorFromPoint(Point point, uint flags);
    [System.Runtime.InteropServices.DllImport("shcore.dll")]
    private static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);

    private static float MonitorDpi(Point point)
    {
        // Resolve the target monitor's scale before creating the window handle.
        const uint nearest = 2;
        const int effectiveDpi = 0;
        uint x, y;
        return GetDpiForMonitor(MonitorFromPoint(point, nearest), effectiveDpi, out x, out y) == 0
            ? x : 96;
    }

    private static Rectangle InitialWindowBounds(Rectangle area, float dpi)
    {
        // Allow for the design ribbon and a readable conversation alongside the canvas.
        int width = Math.Min(area.Width * 92 / 100, (int)Math.Round(1252 * dpi / 96));
        int height = Math.Min(area.Height * 92 / 100, (int)Math.Round(866 * dpi / 96));
        return new Rectangle(area.Left + (area.Width - width) / 2,
                             area.Top + (area.Height - height) / 2, width, height);
    }

    private void FitMinimumWindow(int dpi)
    {
        Size min = SizeFromClientSize(new Size((360 * dpi + 95) / 96, (270 * dpi + 95) / 96));
        MinimumSize = new Size(Math.Max(480, min.Width), Math.Max(320, min.Height));
    }

    private void EscapePlayer(object sender, KeyEventArgs e)
    {
        if (e.KeyCode != Keys.Escape || e.Modifiers != Keys.None || IsDisposed) return;
        e.SuppressKeyPress = true;
        BeginInvoke(new Action(Close));
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (player && keyData == Keys.Escape) {
            BeginInvoke(new Action(Close));
            return true;
        }
        return base.ProcessCmdKey(ref msg, keyData);
    }

    private void EnterFullscreen(Screen screen)
    {
        WindowState = FormWindowState.Normal;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = screen.Bounds;
    }

    private bool Allowed(string url, bool downloads)
    {
        Uri target;
        if (!Uri.TryCreate(url, UriKind.Absolute, out target) ||
            target.GetLeftPart(UriPartial.Authority) != backend.Origin.GetLeftPart(UriPartial.Authority))
            return false;
        return target.AbsolutePath == route || (downloads && !player &&
            Regex.IsMatch(target.AbsolutePath, "^/api/(export|package)/[a-f0-9]{32}$"));
    }

    internal async Task LoadPage(CoreWebView2Environment env, string deck, string slide)
    {
        environment = env;
        presentationKey = deck;
        // Cookies on loopback are not scoped to a port. Share only with this
        // window's presenter, never with another workspace's local service.
        var options = env.CreateCoreWebView2ControllerOptions();
        options.ProfileName = profile;
        await web.EnsureCoreWebView2Async(env,options);
        if (IsDisposed) return;
        var core = web.CoreWebView2;
        // The player and its sandboxed slide frames share this policy. Keep it
        // out of the editor and the runtime embedded in portable documents.
        if (player) {
            using (var script = new StreamReader(typeof(StudioWindow).Assembly.GetManifestResourceStream("Keye.ShowGuard")))
                await core.AddScriptToExecuteOnDocumentCreatedAsync(script.ReadToEnd());
            if (IsDisposed) return;
        }
        else {
            await core.AddScriptToExecuteOnDocumentCreatedAsync("if(window===window.top)window.keyeWindowRouting=true;");
            if (IsDisposed) return;
        }
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsStatusBarEnabled = false;
        core.ProcessFailed += (s,e) => {
            if (pendingSave != null) pendingSave.TrySetResult(false);
            if (presentationExit != null) presentationExit.TrySetResult(false);
        };
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsZoomControlEnabled = !player;
        core.NewWindowRequested += (s,e) => { e.Handled = true; };
        core.NavigationStarting += (s,e) => {
            if (!Allowed(e.Uri, true)) { e.Cancel = true; return; }
            if (player || !Allowed(e.Uri, false)) return;
            var key = DeckKey(e.Uri);
            if (key.Length > 0 && application.FocusExisting(this, key)) {
                e.Cancel = true;
                if (loaded) core.PostWebMessageAsString("deck-redirected");
                return;
            }
            openingNavigation = e.NavigationId;
            OpeningKey = key;
        };
        core.PermissionRequested += (s,e) => { e.State = CoreWebView2PermissionState.Deny; };
        core.WebMessageReceived += Message;
        core.DownloadStarting += SaveDownload;
        core.IsDefaultDownloadDialogOpenChanged += (s,e) => {
            if (!core.IsDefaultDownloadDialogOpen) return;
            core.CloseDefaultDownloadDialog();
            if (!player && Allowed(core.Source,false))
                core.PostWebMessageAsString("open-file-changes");
        };
#if KEYE_PREVIEW
        core.DocumentTitleChanged += (s,e) => { if (core.DocumentTitle.Length > 0) Text = "【思考强度测试版】" + core.DocumentTitle; };
#else
        core.DocumentTitleChanged += (s,e) => { if (core.DocumentTitle.Length > 0) Text = core.DocumentTitle; };
#endif
        core.NavigationCompleted += (s,e) => {
            if (!player && e.NavigationId == openingNavigation) {
                OpeningKey = null;
                if (e.IsSuccess) {
                    string key = DeckKey(core.Source);
                    if (editorKey != key) editorPath = null;
                    editorKey = key;
                    if (key.Length == 0 && !new Uri(core.Source).Query.Contains("&import=")) StartupPath = null;
                } else StartupPath = null;
            }
            if (!e.IsSuccess) {
                if (e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) {
                    foreach (Control control in loading.Controls) control.Hide();
                    loading.Text = "无法打开幻灯片窗口：" + e.WebErrorStatus;
                }
                return;
            }
            loaded = true;
            if (!player) {
                if (e.NavigationId == openingNavigation && Allowed(core.Source, false))
                    application.DesktopReady();
                bool editing = Regex.IsMatch(new Uri(core.Source).Query, @"[?&]deck=[^&]+");
                core.Settings.IsZoomControlEnabled = !editing;
                core.Settings.IsPinchZoomEnabled = !editing;
                if (editing) web.ZoomFactor = 1.0;
                else application.OnHomeCommand(this, "ready");
            }
            loading.Hide();
            web.Focus();
        };
        var cookies = core.CookieManager;
        var cookie = cookies.CreateCookie("studio", backend.Token, "127.0.0.1", "/");
        cookie.IsHttpOnly = true;
        cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict;
        cookies.AddOrUpdateCookie(cookie);
        var address = new UriBuilder(backend.Origin);
        address.Path = route;
        address.Query = (player ? (editor == null ? "" : "editor&") : "desktop&") +
            (player ? "capture&" : "") +
            "deck=" + Uri.EscapeDataString(deck ?? "") + "&slide=" + Uri.EscapeDataString(slide ?? "");
        if (!player && !String.IsNullOrEmpty(backend.PendingImport))
            address.Query = address.Query.TrimStart('?') + "&import=" + Uri.EscapeDataString(backend.PendingImport);
        core.Navigate(address.Uri.AbsoluteUri);
    }

    private void SaveDownload(object sender, CoreWebView2DownloadStartingEventArgs e)
    {
        if (player || !Allowed(e.DownloadOperation.Uri, true)) { e.Cancel=true; return; }
        var deferral = e.GetDeferral();
        e.Handled = true;
        // WebView2 callbacks must return before a native modal message loop starts.
        BeginInvoke(new Action(delegate {
            try {
                using (var dialog = new SaveFileDialog {
                    FileName = Path.GetFileName(e.ResultFilePath),
                    Title = "导出幻灯片",
                    Filter = e.ResultFilePath.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)
                        ? "幻灯片包 (*.zip)|*.zip"
                        : e.ResultFilePath.EndsWith(".htmlppt", StringComparison.OrdinalIgnoreCase)
                            ? "可页幻灯片 (*.htmlppt)|*.htmlppt" : "离线 HTML (*.html)|*.html",
                    OverwritePrompt = true
                }) {
                    if (dialog.ShowDialog(this) == DialogResult.OK) {
                        e.ResultFilePath = dialog.FileName;
                        var uri = new Uri(e.DownloadOperation.Uri);
                        TrackExport(e.DownloadOperation, uri, dialog.FileName);
                    }
                    else e.Cancel = true;
                }
            } finally { deferral.Complete(); }
        }));
    }

    private void TrackExport(CoreWebView2DownloadOperation download, Uri uri, string file)
    {
        if (uri.Query.TrimStart('?').Split('&').Contains("converted=1")) return;
        string key = uri.Segments.Last();
        bool reveal = uri.Query.TrimStart('?').Split('&').Contains("reveal=1");
        EventHandler<object> finished = null;
        finished = async (s,e) => {
            if (download.State == CoreWebView2DownloadState.InProgress) return;
            if (download.State == CoreWebView2DownloadState.Interrupted && download.CanResume) return;
            download.StateChanged -= finished;
            if (download.State != CoreWebView2DownloadState.Completed) return;
            var json = new JavaScriptSerializer();
            string error = null;
            try {
                await RecordOutput(uri.AbsolutePath.StartsWith("/api/package/",StringComparison.Ordinal)
                    ? "/api/home/saved-output" : "/api/home/saved-file",key,file,reveal);
            } catch (Exception ex) { error = "文件已保存，记录文件位置失败：" + ex.Message; }
            if (!IsDisposed && reveal)
                web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {type="file-located",path=file,error}));
        };
        download.StateChanged += finished;
    }

    private async Task RecordOutput(string route, string key, string file, bool reveal)
    {
        using (var client = new System.Net.WebClient()) {
            client.Encoding = System.Text.Encoding.UTF8;
            client.Proxy = null;
            client.Headers["Authorization"] = "Bearer " + backend.Token;
            client.Headers["Content-Type"] = "application/json";
            await client.UploadStringTaskAsync(new Uri(backend.Origin,route),
                new JavaScriptSerializer().Serialize(new {id=key,path=file,reveal}));
        }
    }
    private async void ChooseConversionFolder(string request)
    {
        var json = new JavaScriptSerializer();
        string error = null;
        bool changed = false;
        try {
            using (var client = new System.Net.WebClient()) {
                client.Proxy = null;
                client.Encoding = System.Text.Encoding.UTF8;
                client.Headers["Authorization"] = "Bearer " + backend.Token;
                var address = new Uri(backend.Origin, "/api/home/conversion-folder");
                var settings = json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(
                    await client.DownloadStringTaskAsync(address));
                if (IsDisposed) return;
                var path = ConversionFolderPicker.Show(Handle, (string)settings["path"]);
                if (path != null) {
                    client.Headers["X-Keye-Save"] = backend.SaveSecret;
                    client.Headers["Content-Type"] = "application/json";
                    await client.UploadStringTaskAsync(address, json.Serialize(new {path}));
                    changed = true;
                }
            }
        } catch (System.Net.WebException) {
            error = "保存位置未更改，请确认所选文件夹可写。";
        } catch (Exception ex) { error = ex.Message; }
        finally {
            choosingFolder = false;
            if (!IsDisposed && !web.IsDisposed)
                web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {type="conversion-folder-picked",request,changed,error}));
        }
    }

    private async void Message(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!Allowed(e.Source,false)) return;
        string msg;
        try { msg = e.TryGetWebMessageAsString(); } catch (ArgumentException) { return; }
        if (!player) {
            // The editor can switch files in place with history.replaceState.
            var lookup = Regex.Match(msg, @"^focus-deck:([0-9a-f]{32}):([0-9a-f]{32}):(check|reserve)$");
            if (lookup.Success) {
                string key = lookup.Groups[2].Value;
                bool focused = application.FocusExisting(this, key);
                if (!focused && lookup.Groups[3].Value == "reserve") OpeningKey = key;
                web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(new {
                    type="deck-focus", id=lookup.Groups[1].Value, focused
                }));
                return;
            }
            var report = Regex.Match(msg, @"^deck-(opened|play|failed):([0-9a-f]{32}):(.*)$");
            if (report.Success) {
                string key = report.Groups[2].Value, path = report.Groups[3].Value;
                if (report.Groups[1].Value == "play") { playPath = path; return; }
                if (OpeningKey == key) OpeningKey = null;
                StartupPath = null;
                if (report.Groups[1].Value == "opened") {
                    editorKey = key;
                    editorPath = path;
                } else if (editorKey == key) editorKey = editorPath = null;
                return;
            }
            if (msg == "import-finished") { StartupPath = null; return; }
            if (msg=="htmlppt-default-status" || msg=="htmlppt-default-settings") {
                if (pendingSave==null && IsHome && e.Source==web.CoreWebView2.Source) {
                    if (msg=="htmlppt-default-settings") OpenDefaultSettings();
                    else {
                        string state=await Task.Run(() => HtmlpptDefaultState());
                        if (!IsDisposed && !Disposing)
                            SendToHome(new JavaScriptSerializer().Serialize(new {type="htmlppt-default",state}));
                    }
                }
                return;
            }
            if(msg.StartsWith("keye-update:",StringComparison.Ordinal)){
                if (msg.Length<=64 && pendingSave==null && IsHome && e.Source==web.CoreWebView2.Source)
                    application.OnHomeCommand(this,msg.Substring("keye-update:".Length));
                return;
            }
            if(msg=="workbuddy-delivery-focus") { backend.AllowWindowDelivery(); return; }
            // WebView2 can lose focus while the user is confirming a guide in another process.
            // Only accept the editor's bounded, one-use pairing prompt. Never read the clipboard.
            if(msg.StartsWith("copy-pairing-host:",StringComparison.Ordinal) && msg.Length<=16384) {
                var pairingCopy=Regex.Match(msg,@"\Acopy-pairing-host:(dsh|workbuddy|codex|claude):([0-9a-f]{32}):([^\x00]+)\z");
                if(!pairingCopy.Success)return;
                var hostKey=pairingCopy.Groups[1].Value;
                var label=hostKey=="dsh"?"DeepSeek Harness":hostKey=="workbuddy"?"WorkBuddy":hostKey=="claude"?"Claude Code":"Codex";
                var text=pairingCopy.Groups[3].Value;
                string problem="未能复制，请手动选择连接指令。";
                if(text.StartsWith("只把这份幻灯片绑定到当前 "+label+" 聊天。",StringComparison.Ordinal)
                        && Regex.IsMatch(text,@"studio_session_pair[^\r\n]*code=CP-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}，host=")) {
                    try {Clipboard.SetText(text,TextDataFormat.UnicodeText);problem=null;}
                    catch(System.Runtime.InteropServices.ExternalException){}
                    catch(System.Threading.ThreadStateException){}
                }
                if(!IsDisposed && !web.IsDisposed)
                    web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(
                        new {type="host-configured",request=pairingCopy.Groups[2].Value,error=problem,result=problem==null?"copied":""}));
                return;
            }
            var guide=Regex.Match(msg,"^connection-guide:(workbuddy|codex|dsh|claude)$");
            if(guide.Success){
                try{ConnectionGuide.Launch(guide.Groups[1].Value);}catch(Exception ex){Program.Alert(ex.Message);}
                return;
            }
            var setup=Regex.Match(msg,@"\A(configure|inspect|disconnect|prepare)-host:(dsh|workbuddy|codex|claude):([0-9a-f]{32})\z");
            if(setup.Success) {
                var host=setup.Groups[2].Value;
                string operation=setup.Groups[1].Value, error=null, result="";
                bool inspect=operation=="inspect";
                string name=host=="codex"?"Codex":host=="dsh"?"DeepSeek Harness":host=="claude"?"Claude Code":"WorkBuddy";
                if(!inspect && configuringHost)error="正在配置另一个软件";
                else if(operation=="prepare"){
                    configuringHost=true;
                    try{
                        result=await ConnectionGuide.PrepareForPrompt(host)?"ready":"cancelled";
                        if(result=="ready" && !IsDisposed){Activate();web.Focus();}
                    }
                    catch(Exception ex){error=ex.Message;}
                    finally{configuringHost=false;}
                }
                else if(operation=="disconnect" && MessageBox.Show(this,
                    "断开 "+name+" 的可页 MCP？\n\n将移除可页登记的服务"+(host=="dsh"?"和通知插件":"")+"，断开本机所有幻灯片与该软件的会话，取消待处理留言。其他 MCP 服务和软件不受影响。",
                    "断开 MCP",MessageBoxButtons.OKCancel,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.OK)
                    error="已取消，连接未变更";
                else {
                    if(!inspect)configuringHost=true;
                    try {
                        var root=AppDomain.CurrentDomain.BaseDirectory;
                        var info=new System.Diagnostics.ProcessStartInfo(Path.Combine(root,"runtime","python.exe"),
                            "-B -X utf8 \""+Path.Combine(root,"setup","agents.py")+"\" "+(operation=="configure"?"connect --ui":operation)+" "+host) {
                            UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=root,
                            RedirectStandardOutput=true,StandardOutputEncoding=System.Text.Encoding.UTF8
                        };
                        using(var task=System.Diagnostics.Process.Start(info)) {
                            await Task.Run(()=>{result=task.StandardOutput.ReadToEnd().Trim();task.WaitForExit();});
                            if(task.ExitCode!=0)error=result.Length>0?result:"操作未完成，请检查客户端的 MCP 配置及权限";
                            else if(operation=="disconnect")ConnectionGuide.Dismiss(host);
                        }
                    } catch(Exception ex) {error=ex.Message;}
                    finally {if(!inspect)configuringHost=false;}
                }
                if(!IsDisposed)web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(
                    new {type="host-configured",request=setup.Groups[3].Value,error,result}));
                return;
            }
            var folder = Regex.Match(msg, "^choose-conversion-folder:([0-9a-f]{32})$");
            if (folder.Success) {
                if (!choosingFolder) {
                    choosingFolder = true;
                    BeginInvoke(new Action(() => ChooseConversionFolder(folder.Groups[1].Value)));
                }
                return;
            }
            var copy = Regex.Match(msg, "^save-as:([0-9a-f]{32}):([0-9]{1,10})$");
            if (copy.Success && !choosingCopy) {
                choosingCopy = true;
                BeginInvoke(new Action(async () => {
                    var source = copy.Groups[1].Value;
                    var json = new JavaScriptSerializer();
                    string id = null, error = null;
                    try {
                        string title = Regex.Replace(Text," · 可页$","");
                        title = String.Concat(title.Take(100).Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c));
                        using (var dialog = new SaveFileDialog {
                            Title="另存为", FileName=title+" - 副本.htmlppt", DefaultExt="htmlppt",
                            Filter="可页幻灯片 (*.htmlppt)|*.htmlppt|HTML 幻灯片 (*.html)|*.html",
                            RestoreDirectory=true, AddExtension=true, OverwritePrompt=true
                        }) {
                            if (dialog.ShowDialog(this) == DialogResult.OK) {
                                using (var client = new System.Net.WebClient()) {
                                    client.Proxy = null;
                                    client.Encoding = System.Text.Encoding.UTF8;
                                    client.Headers["Authorization"] = "Bearer "+backend.Token;
                                    client.Headers["X-Keye-Save"] = backend.SaveSecret;
                                    client.Headers["Content-Type"] = "application/json";
                                    var body = json.Serialize(new {id=source, revision=Int64.Parse(copy.Groups[2].Value),path=dialog.FileName});
                                    string result = await client.UploadStringTaskAsync(new Uri(backend.Origin,"/api/save-as-native"),body);
                                    id = (string)json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(result)["id"];
                                }
                            }
                        }
                    } catch (System.Net.WebException ex) {
                        error = ex.Message;
                        if (ex.Response != null) using (var reader = new StreamReader(ex.Response.GetResponseStream())) {
                            try {
                                var response = json.Deserialize<System.Collections.Generic.Dictionary<string,object>>(reader.ReadToEnd());
                                if (response != null && response.ContainsKey("error")) error = Convert.ToString(response["error"]);
                            } catch (ArgumentException) { /* Keep the HTTP error for a non-JSON response. */ }
                        }
                    } catch (Exception ex) { error = ex.Message; }
                    finally {
                        choosingCopy = false;
                        if (!IsDisposed) web.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {type="save-as-done",source,id,error}));
                    }
                }));
                return;
            }
            Match pathsRequest = Regex.Match(msg, "^file-paths:([a-f0-9]{32})(:open)?$");
            if (pathsRequest.Success) {
                string[] paths = null;
                string error = null;
                try {
                    paths = e.AdditionalObjects.Cast<CoreWebView2File>().Select(f => f.Path).ToArray();
                    if (paths.Length == 0 || paths.Any(p => !Path.IsPathRooted(p) || Directory.Exists(p)))
                        error = "请从本机文件夹选择文件";
                } catch (Exception) {
                    error = "无法读取本机文件路径";
                }
                string[] grants = null;
                if (error == null) {
                    var utf8 = System.Text.Encoding.UTF8;
                    using (var hmac = new System.Security.Cryptography.HMACSHA256(utf8.GetBytes(backend.SaveSecret))) {
                        grants = paths.Select(path => Regex.IsMatch(path, @"\.(html(ppt)?|pptx?)$", RegexOptions.IgnoreCase)
                            ? BitConverter.ToString(hmac.ComputeHash(utf8.GetBytes("open-file\0" + path))).Replace("-", "").ToLowerInvariant()
                            : null).ToArray();
                    }
                }
                string grant = grants != null && grants.Length == 1 ? grants[0] : null;
                web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(new {
                    type="file-paths", id=pathsRequest.Groups[1].Value, paths, error, grant, grants,
                    focused=error == null && pathsRequest.Groups[2].Success && paths.Length == 1 &&
                        (application.FocusExisting(this, null, paths[0]) || SamePath(paths[0],editorPath))
                }));
                return;
            }
            if (msg == "exit-responding") {
                if (exitResponding != null) exitResponding.TrySetResult(true);
                return;
            }
            if (msg == "saved" || msg == "save-failed" || msg == "close-cancelled") {
                if (pendingSave != null) pendingSave.TrySetResult(msg == "saved");
                return;
            }
            Match request = Regex.Match(msg, "^present:([0-9a-f]{32}):([a-zA-Z0-9_-]{1,80})$");
            if (!request.Success) return;
            if (!Presenting && application.FocusExisting(this, request.Groups[1].Value)) {
                web.CoreWebView2.PostWebMessageAsString("presentation-ended");
                return;
            }
            if (presentation != null) {
                presentation.EnterFullscreen(Screen.FromControl(this));
                presentation.Activate();
                return;
            }
            var child = new StudioWindow(backend,true,this,application);
            child.playPath = request.Groups[1].Value == editorKey ? editorPath : playPath;
            playPath = null;
            presentation = child;
            string presenterOwner = e.Source;
            child.FormClosed += delegate {
                presentation = null;
                if (IsDisposed || Disposing || web.IsDisposed) return;
                Activate();
                web.Focus();
                var owner = web.CoreWebView2;
                if (owner != null && Allowed(owner.Source, false) && owner.Source == presenterOwner)
                    owner.PostWebMessageAsString("presentation-ended");
            };
            child.Show(this);
            try { await child.LoadPage(environment,request.Groups[1].Value,request.Groups[2].Value); }
            catch (Exception ex) { if (!child.IsDisposed) { Program.Alert(ex.Message); child.Close(); } }
            return;
        }
        if (msg == "presenter-ready") presenterReady = true;
        else if (msg == "keep-presenting" && presentationExit != null) presentationExit.TrySetResult(false);
        else if (msg == "exit") { canClose = true; BeginInvoke(new Action(Close)); }
        else if (msg.StartsWith("save-screenshot:", StringComparison.Ordinal) && !savingScreenshot) {
            savingScreenshot = true;
            BeginInvoke(new Action(async () => {
                string error = null;
                try { await SaveScreenshot(msg); }
                catch (Exception ex) { error = "截图未保存：" + ex.Message; }
                finally { savingScreenshot = false; }
                if (!IsDisposed) {
                    web.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(new {type="screenshot-done", error}));
                    web.Focus();
                }
            }));
        }
    }

    private async Task SaveScreenshot(string message)
    {
        var parts = message.Split(':');
        int page;
        bool board = parts.Length == 6 && parts[1].StartsWith("board-", StringComparison.Ordinal);
        if (parts.Length != 6 || !Int32.TryParse(board ? parts[1].Substring(6) : parts[1], out page) || page < 1)
            throw new InvalidDataException("无效的放映页码");
        var edges = parts.Skip(2).Select(Int32.Parse).ToArray();
        if (edges.Any(n => n < 0 || n > 1000000) || edges[0] >= edges[2] || edges[1] >= edges[3])
            throw new InvalidDataException("无效的页面区域");
        using (var stream = new MemoryStream()) {
            await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
            stream.Position = 0;
            using (var full = new Bitmap(stream)) {
                int[] bounds = edges.Select((v,i) => (int)Math.Round(v/1000000.0 * (i%2 == 0 ? full.Width : full.Height))).ToArray();
                var rect = Rectangle.FromLTRB(bounds[0],bounds[1],bounds[2],bounds[3]);
                string title = Regex.Replace(Text, " · 可页放映$", "");
                title = String.Concat(title.Take(80).Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c));
                using (var image = full.Clone(rect, PixelFormat.Format32bppArgb))
                using (var dialog = new SaveFileDialog {
                    Title="保存截图", Filter="PNG 图片 (*.png)|*.png", DefaultExt="png", AddExtension=true,
                    RestoreDirectory=true, OverwritePrompt=true, FileName=title + (board ? "-黑板" + page : "-第" + page + "页") + ".png"
                }) {
                    if (dialog.ShowDialog(this) != DialogResult.OK) return;
                    string dest = dialog.FileName;
                    string temp = Path.Combine(Path.GetDirectoryName(dest), ".keye-" + Guid.NewGuid().ToString("N") + ".tmp");
                    try {
                        using (var output = new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
                            image.Save(output,ImageFormat.Png);
                        if (File.Exists(dest)) File.Replace(temp,dest,null);
                        else File.Move(temp,dest);
                    } finally { if (File.Exists(temp)) File.Delete(temp); }
                    try { await RecordOutput("/api/home/saved-output",presentationKey,dest,false); }
                    catch (Exception ex) { Program.Alert("截图已保存，写入本机记录失败：" + ex.Message); }
                }
            }
        }
    }

    internal bool Presenting { get { return presentation != null && !presentation.IsDisposed; } }

    internal bool IsHome {
        get {
            var core = web.IsDisposed ? null : web.CoreWebView2;
            return !player && loaded && core != null && Allowed(core.Source,false)
                   && !Regex.IsMatch(new Uri(core.Source).Query,@"[?&]deck=[^&]+");
        }
    }

    internal void BringForward()
    {
        if (IsDisposed) return;
        RestoreIfMinimized();
        Show();
        Activate();
        if (loaded) web.Focus();
    }

    [System.Runtime.InteropServices.DllImport("shlwapi.dll", ExactSpelling=true,
        CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern int AssocQueryStringW(uint flags, uint query, string extension, string verb,
        System.Text.StringBuilder buffer, ref uint size);

    // Ask the shell for the effective handler, including the user's own choice.
    internal static string HtmlpptDefaultState()
    {
        try {
            var buffer=new System.Text.StringBuilder(4096);
            uint size=(uint)buffer.Capacity;
            const uint executable=2; // ASSOCSTR_EXECUTABLE
            if (AssocQueryStringW(0,executable,".htmlppt","open",buffer,ref size)==0) {
                string file=buffer.ToString();
                if (File.Exists(file))
                    return String.Equals(file,typeof(StudioWindow).Assembly.Location,
                        StringComparison.OrdinalIgnoreCase) ? "current" : "other";
            }
        } catch (Exception) { /* Keep manual selection available on a shell query error. */ }
        return "unknown";
    }

    private const string DefaultApps="ms-settings:defaultapps";

    internal static string HtmlpptSettingsUri()
    {
        try {
            // registeredAppUser must match the per-user RegisteredApplications value name.
            int build;
            if (Int32.TryParse(Convert.ToString(Microsoft.Win32.Registry.GetValue(
                    @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion","CurrentBuildNumber","")),out build)
                    && build>=22000)
                return DefaultApps+"?registeredAppUser="+Uri.EscapeDataString("可页");
        } catch (Exception) { /* Use the general Default Apps page. */ }
        return DefaultApps;
    }

    private void OpenDefaultSettings()
    {
        string target=HtmlpptSettingsUri();
        for (;;) {
            try {
                using (System.Diagnostics.Process.Start(
                    new System.Diagnostics.ProcessStartInfo(target) { UseShellExecute=true })) { }
                return;
            } catch (Exception) {
                if (target==DefaultApps) break;
                target=DefaultApps;
            }
        }
        SendToHome(new JavaScriptSerializer().Serialize(new {type="htmlppt-default",state="failed"}));
    }

    internal void SendHomePreference(string mode)
    {
        SendToHome(new JavaScriptSerializer().Serialize(new {type="keye-desktop", closeMode=mode}));
    }

    internal void SendToHome(string json)
    {
        try {
            if (IsHome) web.CoreWebView2.PostWebMessageAsJson(json);
        } catch (InvalidOperationException) {
            // A closing or navigating window receives the next snapshot at ready.
        }
    }

    internal async Task<bool> EndPresentation()
    {
        if (!Presenting) return true;
        var show = presentation;
        if (show.savingScreenshot) return false;
        show.BringForward();
        if (!show.presenterReady) {
            show.Close();
            return !Presenting;
        }
        var answer = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        show.presentationExit = answer;
        try {
            show.web.CoreWebView2.PostWebMessageAsString("exit-for-shutdown");
            return await answer.Task;
        } finally { show.presentationExit = null; }
    }

    internal async Task<bool> CanCloseWorkspace(bool installing)
    {
        if (choosingFolder || choosingCopy || savingScreenshot || configuringHost || pendingSave != null) return false;
        if (!loaded) return !installing;
        pendingSave=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        exitResponding=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        try {
            if (!IsHome) BringForward();
            web.CoreWebView2.PostWebMessageAsString("flush");
            var task=pendingSave.Task;
            var first=await Task.WhenAny(task,exitResponding.Task,Task.Delay(5000));
            if (first==task || first==exitResponding.Task) return await task;
            if (installing) return false;
            return MessageBox.Show(this,"编辑器未响应。仍要关闭窗口吗？","可页",
                MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
        } catch (InvalidOperationException) { return IsDisposed; }
        finally { pendingSave=null; exitResponding=null; }
    }

    internal void CloseApproved()
    {
        canClose = true;
        Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (e.Cancel || canClose || e.CloseReason == CloseReason.WindowsShutDown ||
            e.CloseReason == CloseReason.ApplicationExitCall) return;
        if (player) {
            if (savingScreenshot) { e.Cancel = true; return; }
            if (presenterReady && !web.IsDisposed) {
                e.Cancel = true;
                web.CoreWebView2.PostWebMessageAsString("request-exit");
            }
            return;
        }
        e.Cancel = true;
        if (Presenting) {
            presentation.BringForward();
            presentation.Close();
        } else application.CloseWindow(this);
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        base.OnFormClosed(e);
        if (presentationExit != null) presentationExit.TrySetResult(true);
        if (pendingSave != null) pendingSave.TrySetResult(false);
    }
}
