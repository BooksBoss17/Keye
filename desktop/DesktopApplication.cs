using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

// The application owns the tray, update scheduler and shutdown transaction.
// Each visible workspace keeps its own backend and browser profile so that
// API workers, import jobs and localhost cookies cannot cross windows.
internal sealed class DesktopApplication : ApplicationContext
{
    readonly string home;
    readonly string preference;
    readonly string scratch = Path.Combine(Path.GetTempPath(), "Classpage-" + Guid.NewGuid().ToString("N"));
    readonly Control dispatcher = new Control();
    readonly List<StudioWindow> windows = new List<StudioWindow>();
    readonly List<Task> retiring = new List<Task>();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly Icon icon;
    readonly NotifyIcon tray;
    readonly LaunchChannel channel;
    readonly Updates updates;
    Task<CoreWebView2Environment> environment;
    StudioWindow caller;
    string closeMode;
    bool closing, stopping, disposed;

    internal DesktopApplication(string home, string[] files)
    {
        this.home = home;
        preference = Path.Combine(home, "window-close.txt");
        closeMode = ReadMode();
        Directory.CreateDirectory(scratch);
        dispatcher.CreateControl();
        icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray = new NotifyIcon {Icon = icon, Text = "可页", ContextMenuStrip = menu};
        updates = new Updates(() => caller, BroadcastUpdate, () => RequestClose(null, true, true));
        var open = menu.Items.Add("打开主页", null, delegate { OpenHome(newWindow: true); });
        open.Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add("检查更新", null, delegate {
            if (closing || stopping) return;
            if (!updates.Installed()) {
                Program.Alert("请使用安装版可页检查更新。");
                return;
            }
            OpenHome();
            updates.Handle("check");
        });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("关闭", null, delegate { RequestClose(null, true, false); });
        tray.MouseDoubleClick += (s,e) => { if (e.Button == MouseButtons.Left) OpenHome(); };
        channel = new LaunchChannel(dispatcher, Receive);
        tray.Visible = true;
        dispatcher.BeginInvoke(new Action(delegate {
            OpenWindow(files);
#if !KEYE_PREVIEW
            updates.Start();
#endif
        }));
    }

    static bool ValidMode(string value)
    {
        return value == "tray" || value == "exit" || value == "ask";
    }

    string ReadMode()
    {
        try {
            if (File.Exists(preference) && new FileInfo(preference).Length <= 32) {
                var value = File.ReadAllText(preference).Trim();
                if (ValidMode(value)) return value;
            }
        } catch (IOException) {} catch (UnauthorizedAccessException) {}
        return "ask";
    }

    void SaveMode(string value)
    {
        if (!ValidMode(value)) return;
        try {
            UpdateProtocol.Store(preference, Encoding.UTF8.GetBytes(value));
            closeMode = value;
        } catch (Exception ex) {
            Program.Alert("未能保存关闭方式，仍沿用原设置。" + Environment.NewLine + ex.Message);
        }
        foreach (var w in windows.ToArray()) w.SendHomePreference(closeMode);
    }

    internal void DesktopReady()
    {
#if !KEYE_PREVIEW
        if (!stopping && !closing) updates.DesktopReady();
#endif
    }

    internal void OnHomeCommand(StudioWindow from, string command)
    {
        if (stopping || !windows.Contains(from)) return;
        if (command == "ready") {
            from.SendHomePreference(closeMode);
#if !KEYE_PREVIEW
            if (updates.Installed()) from.SendToHome(updates.Snapshot());
#endif
            return;
        }
        if (closing) return;
        if (command.StartsWith("close:",StringComparison.Ordinal)) {
            SaveMode(command.Substring(6));
            return;
        }
#if !KEYE_PREVIEW
        if (updates.Installed()) {
            caller = from;
            updates.Handle(command);
        }
#endif
    }

    void BroadcastUpdate(string data)
    {
        if (stopping || disposed) return;
        string text = updates.TrayText;
        tray.Text = text.Length > 63 ? text.Substring(0, 63) : text;
        foreach (var w in windows.ToArray()) w.SendToHome(data);
    }

    async Task<int> Receive(string[] args)
    {
        if (stopping || updates.Installing) return 1;
        if (LaunchChannel.IsGuide(args)) {
            if (args[0] == "--guide") {
                ConnectionGuide.Launch(args[1]);
                return 0;
            }
            return await ConnectionGuide.OpenInApplication(args[1],args[0]=="--guide-wait" ? "wait" : "prepare") ? 0 : 2;
        }
        if (closing) return 1;
        OpenWindow(args);
        return 0;
    }

    void OpenHome(bool newWindow = false)
    {
        if (closing || stopping) return;
        var found = newWindow ? null : windows.LastOrDefault(w => w.IsHome && !w.Presenting);
        if (found != null) found.BringForward();
        else OpenWindow(new string[0]);
    }

    // Resolve on the UI thread before creating a backend or refreshing a working file.
    internal bool FocusExisting(StudioWindow source, string key, string path = null)
    {
        foreach (var w in windows)
            if (w.FocusPresentation(key, path)) return true;
        foreach (var w in windows)
            if (w != source && w.FocusEditor(key, path)) return true;
        return false;
    }

    void OpenWindow(string[] files)
    {
        if (stopping) return;
        string path = files.Length == 1 ? Path.GetFullPath(files[0]) : null;
        if (path != null && FocusExisting(null, null, path)) return;
        if (path != null && !File.Exists(path)) {
            Program.Alert("找不到选定幻灯片。");
            if (windows.Count == 0) Finish();
            return;
        }
        var backend = new Backend();
        var w = new StudioWindow(backend, false, null, this);
        // Keep additional windows visible as distinct workspaces on the same screen.
        var area = Screen.FromRectangle(w.Bounds).WorkingArea;
        var centered = w.Location;
        int shift = Math.Max(20, w.Width / 36);
        for (int i=1; i<=windows.Count; ++i) {
            if (!windows.Any(other => other.WindowState==FormWindowState.Normal &&
                Math.Abs(other.Left-w.Left)<12 && Math.Abs(other.Top-w.Top)<12)) break;
            int offset = shift*((i+1)/2)*(i%2==0 ? -1 : 1);
            w.Location = new Point(Math.Max(area.Left,Math.Min(area.Right-w.Width,centered.X+offset)),
                Math.Max(area.Top,Math.Min(area.Bottom-w.Height,centered.Y+offset)));
        }
        w.StartupPath = path;
        windows.Add(w);
        w.FormClosed += delegate {
            windows.Remove(w);
            if (caller == w) caller = null;
            retiring.RemoveAll(task => task.IsCompleted);
            retiring.Add(Task.Run(() => backend.Dispose()));
        };
        w.Shown += async delegate {
            try {
                if (environment == null)
                    environment = CoreWebView2Environment.CreateAsync(null, Path.Combine(scratch, "webview"));
                await backend.Start(home, files);
                if (w.IsDisposed) return;
                if (!String.IsNullOrEmpty(backend.Deck) && FocusExisting(w, backend.Deck)) {
                    w.CloseApproved();
                    return;
                }
                w.OpeningKey = backend.Deck;
                await w.LoadPage(await environment, backend.Deck, null);
            } catch (Exception ex) {
                if (w.IsDisposed) return;
                if (environment != null && environment.IsFaulted) environment = null;
                Program.Alert(ex.Message);
                w.CloseApproved();
                if (windows.Count == 0 && !closing) Finish();
            }
        };
        w.Show();
        w.BringForward();
    }

    internal void CloseWindow(StudioWindow window)
    {
        if (!closing && !stopping)
            dispatcher.BeginInvoke(new Action(() => RequestClose(window, false, false)));
    }

    async void RequestClose(StudioWindow window, bool quit, bool installing)
    {
        if (closing || stopping || (window != null && !windows.Contains(window))) return;
        closing = true;
        bool accepted = false;
        string remember = null;
        var frozen = new List<StudioWindow>();
        try {
            if (!quit && windows.Count == 1) {
                string action = closeMode;
                if (action == "ask") {
                    using (var prompt = new ClosePrompt()) {
                        var result = prompt.ShowDialog(window);
                        if (result != DialogResult.Yes && result != DialogResult.No) return;
                        action = result == DialogResult.Yes ? "tray" : "exit";
                        if (prompt.Remember) remember = action;
                    }
                }
                quit = action == "exit";
            }

            var targets = quit ? windows.ToArray() : new[]{window};
            // Do not dispose any workspace until all of them have accepted.
            foreach (var target in targets)
                if (!target.IsDisposed && !await target.EndPresentation()) return;
            foreach (var target in targets) {
                if (target.IsDisposed) continue;
                if (!await target.CanCloseWorkspace(installing)) return;
                if (!target.IsDisposed) {
                    target.Enabled = false;
                    frozen.Add(target);
                }
            }
            if (installing && !updates.StartInstaller()) return;
            if (remember != null) SaveMode(remember);
            accepted = true;
            foreach (var target in targets)
                if (!target.IsDisposed) target.CloseApproved();
            if (quit) Finish();
        } catch (Exception ex) {
            Program.Alert("未能关闭可页，已保留窗口。" + Environment.NewLine + ex.Message);
        } finally {
            foreach (var w in frozen) if (!w.IsDisposed) w.Enabled = true;
            if (!accepted && installing && updates.Installing) updates.Deferred();
            closing = false;
        }
    }

    void Finish()
    {
        if (stopping) return;
        stopping = true;
        tray.Visible = false;
        channel.Dispose();
        updates.Dispose();
        ExitThread();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !disposed) {
            disposed = true;
            stopping = true;
            tray.Visible = false;
            channel.Dispose();
            updates.Dispose();
            tray.Dispose();
            menu.Dispose();
            icon.Dispose();
            dispatcher.Dispose();
            try { Task.WaitAll(retiring.ToArray(), 16000); }
            catch (AggregateException ex) { System.Diagnostics.Trace.WriteLine(ex.Message); }
            // This is a fresh, process-owned WebView directory, not the user's library.
            for (int i=0; Directory.Exists(scratch) && i<15; ++i) {
                try { Directory.Delete(scratch, true); }
                catch (IOException) { System.Threading.Thread.Sleep(120); }
                catch (UnauthorizedAccessException) { System.Threading.Thread.Sleep(120); }
            }
        }
        base.Dispose(disposing);
    }
}
