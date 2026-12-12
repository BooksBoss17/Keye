using System;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

[assembly: System.Reflection.AssemblyTitle("可页")]
[assembly: System.Reflection.AssemblyProduct("可页")]
[assembly: System.Reflection.AssemblyCompany("项目作者（GitHub 账号）：BooksBoss17")]
[assembly: System.Reflection.AssemblyFileVersion("1.10.0.0")]

internal static class Program
{
    private static void RetryPendingAgentSetup()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string setup = Path.Combine(root, "setup", "agents.py");
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string state = Path.Combine(local, "ClasspageStudio");
        if (!File.Exists(setup) || !Directory.Exists(state) || Directory.GetFiles(state, "verify-*.json").Length == 0) return;
        var command = new System.Diagnostics.ProcessStartInfo {
            FileName = Path.Combine(root, "runtime", "python.exe"),
            Arguments = "-B -X utf8 \"" + setup + "\" refresh codex dsh workbuddy claude",
            UseShellExecute = false,
            CreateNoWindow = true
        };
        using (System.Diagnostics.Process.Start(command)) { }
    }

    [STAThread]
    private static void Main(string[] args)
    {
        if(args.Length==2 && args[0]=="--guide"){
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try{ConnectionGuide.ShowFor(args[1]);}catch(Exception ex){Alert(ex.Message);}
            return;
        }
        using (var running = new System.Threading.Mutex(false, "Keye.Desktop.Editor"))
            Run(args);
    }

    private static void Run(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string scratch = Path.Combine(Path.GetTempPath(), "Classpage-" + Guid.NewGuid().ToString("N"));
        using (var backend = new Backend()) {
            try {
                CoreWebView2Environment.GetAvailableBrowserVersionString(null);
                try { RetryPendingAgentSetup(); }
                catch (Exception ex) { System.Diagnostics.Trace.WriteLine(ex.Message); }
                if (args.Length > 1) throw new ArgumentException("每次可打开一份幻灯片。");
                string file = args.Length > 0 ? Path.GetFullPath(args[0]) : null;
                if (file != null && !File.Exists(file)) throw new FileNotFoundException("找不到选定幻灯片。", file);
                Directory.CreateDirectory(scratch);
                string home = Environment.GetEnvironmentVariable("CLASSPAGE_STUDIO_HOME");
                if (String.IsNullOrEmpty(home)) home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClasspageStudio");
                using (var window = new StudioWindow(backend, false, null)) {
                    window.Shown += async delegate {
                        try {
                            await backend.Start(home, file, window.PrepareConversion(file));
                            if (window.IsDisposed) return;
                            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(scratch,"webview"));
                            if (!window.IsDisposed) await window.LoadPage(env, backend.Deck, null);
                        } catch (Exception ex) {
                            if (!window.IsDisposed) { Alert(ex.Message); window.Close(); }
                        }
                    };
                    Application.Run(window);
                }
            } catch (WebView2RuntimeNotFoundException) {
                Alert("需要 Microsoft Edge WebView2 Runtime。请安装微软的 Evergreen x64 运行时后重新打开。");
            } catch (Exception ex) { Alert(ex.Message); }
        }
        // WebView2 briefly retains profile files after the last window closes.
        for (int i=0; Directory.Exists(scratch) && i<15; i++) {
            try { Directory.Delete(scratch, true); }
            catch (IOException) { System.Threading.Thread.Sleep(120); }
            catch (UnauthorizedAccessException) { System.Threading.Thread.Sleep(120); }
        }
    }

    internal static void Alert(string text)
    {
        MessageBox.Show(text, "可页", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }
}
