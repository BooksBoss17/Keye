using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

// One owner per signed-in desktop. Secondary launches only hand off file paths
// (or a connection guide request). No shell, arbitrary URLs or network clients.
internal sealed class LaunchChannel : IDisposable
{
    const int Limit = 128 * 1024;
    static readonly SecurityIdentifier User = WindowsIdentity.GetCurrent().User;
    static readonly int Session = Process.GetCurrentProcess().SessionId;
#if KEYE_PREVIEW
    const string Product = "Keye.EffortPreview";
#else
    const string Product = "Keye.Desktop";
#endif
    static readonly string Name = Product + ".Launch." + Session + "." + User.Value;
    internal static readonly string MutexName = @"Local\" + Name;
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    readonly Control dispatcher;
    readonly Func<string[],Task<int>> receive;
    readonly PipeSecurity security = new PipeSecurity();
    volatile bool stopping;
    NamedPipeServerStream listening;

    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint pid);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint pid);
    [DllImport("user32.dll")]
    static extern bool AllowSetForegroundWindow(uint pid);

    static bool SameApplication(uint pid)
    {
        using (var peer = Process.GetProcessById((int)pid)) {
            if (peer.SessionId != Session) return false;
            var image = peer.MainModule.FileName;
            var here = Application.ExecutablePath;
            if (String.Equals(image, here, StringComparison.OrdinalIgnoreCase)) return true;
            // An older shortcut can point at the installer's compatibility alias.
            return String.Equals(Path.GetDirectoryName(image), Path.GetDirectoryName(here),
                                 StringComparison.OrdinalIgnoreCase)
                && new[]{"Keye.exe","ClasspageStudio.exe"}.Contains(Path.GetFileName(image),
                                                                  StringComparer.OrdinalIgnoreCase);
        }
    }

    internal static bool IsGuide(string[] argv)
    {
        return argv.Length == 2 && (argv[0] == "--guide" || argv[0] == "--guide-wait" ||
                                    argv[0] == "--prepare-guide") && ConnectionGuide.Supported(argv[1]);
    }

    internal static int Forward(string[] argv)
    {
        var bytes = Utf8.GetBytes(new JavaScriptSerializer().Serialize(argv));
        if (bytes.Length > Limit) throw new IOException("一次打开的文件过多，请分批打开。");
        using (var pipe = new NamedPipeClientStream(".", Name, PipeDirection.InOut,
                    PipeOptions.Asynchronous, TokenImpersonationLevel.Identification)) {
            pipe.Connect(8000);
            uint pid;
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid) || !SameApplication(pid))
                throw new IOException("另一份可页安装正在运行，请先从任务栏退出它。");
            AllowSetForegroundWindow(pid);
            var length = BitConverter.GetBytes(bytes.Length);
            pipe.Write(length, 0, length.Length);
            pipe.Write(bytes, 0, bytes.Length);
            var reply = new byte[1];
            var ack = pipe.ReadAsync(reply, 0, 1);
            if (!ack.Wait(IsGuide(argv) ? 500000 : 12000) || ack.Result != 1)
                throw new IOException("可页未能及时接收请求，请稍后重试。");
            return reply[0];
        }
    }

    internal LaunchChannel(Control dispatcher, Func<string[],Task<int>> receive)
    {
        this.dispatcher = dispatcher;
        this.receive = receive;
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
                                                PipeAccessRights.FullControl, AccessControlType.Deny));
        security.AddAccessRule(new PipeAccessRule(User, PipeAccessRights.FullControl, AccessControlType.Allow));
        listening = CreateServer();
        Listen();
    }

    NamedPipeServerStream CreateServer()
    {
        return new NamedPipeServerStream(Name, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
                         PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, security);
    }

    async void Listen()
    {
        while (!stopping) {
            try {
                if (listening == null) listening = CreateServer();
                var pipe = listening;
                await pipe.WaitForConnectionAsync().ConfigureAwait(false);
                listening = null;
                Handle(pipe);
                continue;
            } catch (Exception ex) {
                if (stopping) return;
                if (listening != null) listening.Dispose();
                listening = null;
                Trace.WriteLine(ex.Message);
            }
            await Task.Delay(200).ConfigureAwait(false);
        }
    }

    static async Task<byte[]> Read(NamedPipeServerStream pipe, int length)
    {
        if (length <= 0 || length > Limit) throw new InvalidDataException();
        var data = new byte[length];
        for (int offset = 0; offset < length;) {
            int count = await pipe.ReadAsync(data, offset, length-offset).ConfigureAwait(false);
            if (count == 0) throw new EndOfStreamException();
            offset += count;
        }
        return data;
    }

    async void Handle(NamedPipeServerStream pipe)
    {
        using (pipe) {
            try {
                string[] argv;
                using (var timer = new System.Threading.Timer(_ => pipe.Dispose(), null, 10000, Timeout.Infinite)) {
                    uint pid;
                    if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out pid) || !SameApplication(pid)) return;
                    var length = await Read(pipe, 4).ConfigureAwait(false);
                    var bytes = await Read(pipe, BitConverter.ToInt32(length, 0)).ConfigureAwait(false);
                    argv = new JavaScriptSerializer {MaxJsonLength=Limit, RecursionLimit=3}
                                .Deserialize<string[]>(Utf8.GetString(bytes));
                    if (argv == null || (!IsGuide(argv) && argv.Any(x =>
                        String.IsNullOrEmpty(x) || !Path.IsPathRooted(x) || x.IndexOf('\0') >= 0))) return;
                }
                if (stopping) return;
                var reply = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
                dispatcher.BeginInvoke(new Action(async delegate {
                    try { reply.TrySetResult(stopping ? 1 : await receive(argv)); }
                    catch (Exception ex) { Trace.WriteLine(ex.Message); reply.TrySetResult(1); }
                }));
                var result = await reply.Task.ConfigureAwait(false);
                await pipe.WriteAsync(new byte[]{(byte)result}, 0, 1).ConfigureAwait(false);
            } catch (Exception ex) {
                // A launch can disappear during hand-off, including a cancelled guide.
                Trace.WriteLine(ex.Message);
            }
        }
    }

    public void Dispose()
    {
        stopping = true;
        var server = listening;
        if (server != null) server.Dispose();
    }
}
