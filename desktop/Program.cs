using System;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

[assembly: System.Reflection.AssemblyTitle("可页")]
[assembly: System.Reflection.AssemblyProduct("可页")]
[assembly: System.Reflection.AssemblyCompany("项目作者（GitHub 账号）：BooksBoss17")]
[assembly: System.Reflection.AssemblyFileVersion("1.25.12.0")]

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
        if(args.Length==2 && (args[0]=="--guide" || args[0]=="--guide-wait" || args[0]=="--prepare-guide")){
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try{
                string mode=args[0]=="--guide"?"manual":args[0]=="--guide-wait"?"wait":"prepare";
                Environment.ExitCode=ConnectionGuide.ShowFor(args[1],mode) || mode=="manual"?0:2;
            }catch(Exception ex){Environment.ExitCode=1;Alert(ex.Message);}
            return;
        }
#if KEYE_PREVIEW
        using (var running = new System.Threading.Mutex(false, "Keye.EffortPreview.Editor"))
#else
        using (var running = new System.Threading.Mutex(false, "Keye.Desktop.Editor"))
#endif
        {
            System.Threading.Mutex updating;
            if(System.Threading.Mutex.TryOpenExisting("Keye.Desktop.Updating",out updating)){
                updating.Dispose();
                Alert("可页正在更新，完成后会自动打开。");
                return;
            }
            Run(args);
        }
    }

    private static void Run(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string scratch = Path.Combine(Path.GetTempPath(), "Classpage-" + Guid.NewGuid().ToString("N"));
        using (var backend = new Backend()) {
            try {
                CoreWebView2Environment.GetAvailableBrowserVersionString(null);
#if !KEYE_PREVIEW
                try { RetryPendingAgentSetup(); }
                catch (Exception ex) { System.Diagnostics.Trace.WriteLine(ex.Message); }
#endif
                string[] files = Array.ConvertAll(args, Path.GetFullPath);
                if (files.Length == 1 && !File.Exists(files[0]))
                    throw new FileNotFoundException("找不到选定幻灯片。", files[0]);
                Directory.CreateDirectory(scratch);
                string home = Environment.GetEnvironmentVariable("CLASSPAGE_STUDIO_HOME");
                if (String.IsNullOrEmpty(home)) home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClasspageStudio");
                using (var window = new StudioWindow(backend, false, null)) {
                    window.Shown += async delegate {
                        try {
                            await backend.Start(home, files);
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
