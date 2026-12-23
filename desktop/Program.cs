using System;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

[assembly: System.Reflection.AssemblyTitle("可页")]
[assembly: System.Reflection.AssemblyProduct("可页")]
[assembly: System.Reflection.AssemblyCompany("项目作者（GitHub 账号）：BooksBoss17")]
[assembly: System.Reflection.AssemblyFileVersion("1.26.31.0")]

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
#if KEYE_PREVIEW
        string baseFolder=Environment.GetEnvironmentVariable("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        Environment.SetEnvironmentVariable("CLASSPAGE_STUDIO_HOME",Path.Combine(baseFolder,"KeyeEffortPreview"));
#endif
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {
            bool guide = LaunchChannel.IsGuide(args);
            string[] files = guide ? args : Array.ConvertAll(args, Path.GetFullPath);
            using (var election = new System.Threading.Mutex(false, LaunchChannel.MutexName)) {
                bool first;
                try { first = election.WaitOne(0); }
                catch (System.Threading.AbandonedMutexException) { first = true; }
                if (!first) {
                    int result = LaunchChannel.Forward(files);
                    Environment.ExitCode = result;
                    if (result != 0 && !guide) Alert("可页正在退出。请稍后再打开文件。");
                    return;
                }
                try {
                    if (guide) {
                        // A standalone guide is a synchronous helper, not a tray session.
                        election.ReleaseMutex();
                        first = false;
                        string mode = args[0] == "--guide" ? "manual" : args[0] == "--guide-wait" ? "wait" : "prepare";
                        Environment.ExitCode = ConnectionGuide.ShowFor(args[1], mode) || mode == "manual" ? 0 : 2;
                        return;
                    }
                    Run(files);
                } finally {
                    if (first) election.ReleaseMutex();
                }
            }
        } catch (WebView2RuntimeNotFoundException) {
            Environment.ExitCode = 1;
            Alert("需要 Microsoft Edge WebView2 Runtime。请安装微软的 Evergreen x64 运行时后重新打开。");
        } catch (Exception ex) {
            Environment.ExitCode = 1;
            Alert(ex.Message);
        }
    }

    private static void Run(string[] files)
    {
#if KEYE_PREVIEW
        using (var running = new System.Threading.Mutex(false, "Keye.EffortPreview.Editor"))
#else
        // Retain the installer interlock for the entire tray lifetime.
        using (var running = new System.Threading.Mutex(false, "Keye.Desktop.Editor"))
#endif
        {
            System.Threading.Mutex updating;
            if (System.Threading.Mutex.TryOpenExisting("Keye.Desktop.Updating", out updating)) {
                updating.Dispose();
                Alert("可页正在更新。请等安装结束后再打开。");
                return;
            }
            if (File.Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".keye-upgrade", "pending.json"))) {
                Environment.ExitCode = 1;
                Alert("上次升级未完成。请保留安装目录，重新运行同一版本的可页安装包修复。");
                return;
            }
            CoreWebView2Environment.GetAvailableBrowserVersionString(null);
#if !KEYE_PREVIEW
            try { RetryPendingAgentSetup(); }
            catch (Exception ex) { System.Diagnostics.Trace.WriteLine(ex.Message); }
#endif
            string home = Environment.GetEnvironmentVariable("CLASSPAGE_STUDIO_HOME");
            if (String.IsNullOrEmpty(home))
                home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClasspageStudio");
            using (var app = new DesktopApplication(home, files)) Application.Run(app);
        }
    }

    internal static void Alert(string text)
    {
        MessageBox.Show(text, "可页", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }
}
