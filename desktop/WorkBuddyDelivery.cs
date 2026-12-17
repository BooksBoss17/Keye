using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using KeyeAutomation;

// Optional desktop delivery through WorkBuddy's visible, verified conversation.
// Type one text-only batch after verifying foreground, focus, pairing proof and an empty draft.
internal static class WorkBuddyDelivery
{
    static readonly IUIAutomation Uia=(IUIAutomation)new CUIAutomation8();
    const int Edit=50004, Button=50000, Text=50020;
    // One request per process. After this boundary, never assume it is safe to retry.
    static bool inputStarted, prepare;
    static IUIAutomationElement[] Find(IUIAutomationElement root,int type)
    {
        var cache=Uia.CreateCacheRequest();
        cache.AddProperty(30005); // Name
        var items=root.FindAllBuildCache(TreeScope.TreeScope_Descendants,Uia.CreatePropertyCondition(30003,type),cache);
        return Enumerable.Range(0,items.Length).Select(i=>items.GetElement(i)).ToArray();
    }
    static string Hash(string value)
    {
        using(var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-","").ToLowerInvariant();
    }
    static bool HasProof(IUIAutomationElement root, string digest)
    {
        foreach(var text in Find(root,Text)) {
            string value=text.CachedName ?? "";
            if(value.IndexOf("CP-",StringComparison.Ordinal)<0 && value.IndexOf("可页有新留言（",StringComparison.Ordinal)<0 &&
               value.IndexOf("可页已配对",StringComparison.Ordinal)<0) continue;
            var parent = Uia.ControlViewWalker.GetParentElement(text);
            bool inComposer=false;
            for(int depth=0;parent!=null && depth<32 && Uia.CompareElements(parent,root)==0;depth++) {
                if(parent.CurrentControlType==Edit || parent.CurrentControlType==Button) { inComposer=true; break; }
                parent=Uia.ControlViewWalker.GetParentElement(parent);
            }
            if(inComposer) continue;
            foreach(Match proof in Regex.Matches(value,@"(?<![0-9A-Za-z_-])(CP-(?:[0-9A-F]{4}-){2}[0-9A-F]{4})(?![0-9A-Za-z_-])|可页有新留言（([a-f0-9]{32})）|可页已配对\s*#([0-9A-F]{6}-[0-9A-F]{10})(?![0-9A-Za-z_-])")) {
                string token=proof.Groups[1].Success?proof.Groups[1].Value:
                    proof.Groups[2].Success?proof.Groups[2].Value:proof.Groups[3].Value;
                if(digest.Split(',').Contains(Hash(token)))return true;
            }
        }
        return false;
    }
    static string Clean(string value) { return (value ?? "").Replace("\ufeff","").Replace("\u200b","").Trim(); }
    static bool Empty(string value)
    {
        value=Clean(value);
        return value=="" || value=="今天帮你做些什么？@ 添加上下文，/调用技能与指令";
    }
    // Windows x64 INPUT has a 32-byte union aligned to 8 bytes.
    [StructLayout(LayoutKind.Explicit,Size=40)] struct Input {
        [FieldOffset(0)] public uint kind;
        [FieldOffset(10)] public ushort unicode;
        [FieldOffset(12)] public uint flags;
    }
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint process);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window,uint message,IntPtr wParam,IntPtr lParam,uint flags,uint timeout,out IntPtr result);
    [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,Input[] entries,int size);
    static bool EnterText(IntPtr window,IUIAutomationElement composer,string text)
    {
        IntPtr previous=GetForegroundWindow();
        if(previous!=window && !SetForegroundWindow(window)) {
            long token;
            if(KeyeIsForeground() && Int64.TryParse(Environment.GetEnvironmentVariable("KEYE_WINDOW_DELIVERY_TOKEN"),out token)) {
                IntPtr result;SendMessageTimeout(previous,0x8052,window,new IntPtr(token),2,1200,out result);
            }
            composer.SetFocus();
            for(int i=0;i<16 && GetForegroundWindow()!=window;i++)Thread.Sleep(40);
            if(GetForegroundWindow()!=window)return false;
        }
        composer.SetFocus();
        for(int i=0;i<10 && Uia.CompareElements(Uia.GetFocusedElement(),composer)==0;i++)Thread.Sleep(40);
        var inputs=new Input[text.Length*2];
        for(int i=0;i<text.Length;i++) {
            inputs[i*2]=new Input {kind=1,unicode=text[i],flags=4};
            inputs[i*2+1]=new Input {kind=1,unicode=text[i],flags=6};
        }
        var value=composer.GetCurrentPattern(10002) as IUIAutomationValuePattern;
        if(value==null || !Empty(value.CurrentValue) || Uia.CompareElements(Uia.GetFocusedElement(),composer)==0 ||
            GetForegroundWindow()!=window)return false;
        // One batch contains text only; submission is a separately verified, targeted Invoke.
        inputStarted=true;
        return SendInput((uint)inputs.Length,inputs,Marshal.SizeOf(typeof(Input)))==inputs.Length;
    }
    static bool KeyeIsForeground()
    {
        uint pid;GetWindowThreadProcessId(GetForegroundWindow(),out pid);
        if(pid==0)return false;
        using(var app=Process.GetProcessById((int)pid))
            return app.ProcessName=="Keye" || app.ProcessName=="ClasspageStudio";
    }
    static bool OpenNamedChat(IUIAutomationElement root,string title,string proof)
    {
        if(String.IsNullOrWhiteSpace(title) || title.Length>80 || !KeyeIsForeground() ||
            title=="当前聊天" || title=="本次聊天" || title=="当前会话" || title=="WorkBuddy")return false;
        // Do not navigate away from a draft or a running task.
        var buttons=Find(root,Button);
        if(buttons.Any(x=>x.CachedName=="停止" && x.CurrentIsOffscreen==0))return false;
        foreach(var field in Find(root,Edit).Where(x=>x.CurrentIsOffscreen==0)) {
            var value=field.GetCurrentPattern(10002) as IUIAutomationValuePattern;
            if(value==null || !Empty(value.CurrentValue))return false;
        }
        string pattern="^"+Regex.Escape(title)+@"\s+(刚刚|昨天|前天|\d+\s*(分钟|小时|天|周|个月|月|年)前)$";
        var candidates=buttons.Where(x=>x.CurrentIsOffscreen==0 && Regex.IsMatch(x.CachedName??"",pattern)).ToArray();
        if(candidates.Length!=1)return false;
        var open=candidates[0].GetCurrentPattern(10000) as IUIAutomationInvokePattern;
        if(open==null)return false;
        open.Invoke();
        for(int i=0;i<5;i++){
            Thread.Sleep(120);
            if(HasProof(root,proof))return true;
        }
        return false;
    }
    static IUIAutomationElement StopButton(IUIAutomationElement root,string proof)
    {
        if(!HasProof(root,proof))return null;
        var fields=Find(root,Edit).Where(x=>x.CurrentIsOffscreen==0 && x.CurrentIsPassword==0).ToArray();
        if(fields.Length!=1)return null;
        var field=fields[0].GetCurrentPattern(10002) as IUIAutomationValuePattern;
        if(field==null || !Empty(field.CurrentValue))return null;
        var visible=Find(root,Button).Where(x=>x.CurrentIsOffscreen==0).ToArray();
        if(visible.Any(x=>x.CachedName=="发送" || x.CachedName=="Send"))return null;
        var buttons=visible.Where(x=>IsStop(x.CachedName) && x.CurrentIsEnabled!=0).ToArray();
        return buttons.Length==1 ? buttons[0] : null;
    }
    static bool IsStop(string name)
    {
        return name=="停止" || name=="停止生成" || name=="停止任务" || name=="Stop" || name=="Stop generating";
    }
    static string RequestStop(IUIAutomationElement root,string proof)
    {
        var button=StopButton(root,proof);
        if(button==null || !Console.IsInputRedirected)return "mismatch";
        var invoke=button.GetCurrentPattern(10000) as IUIAutomationInvokePattern;
        if(invoke==null)return "unavailable";
        // The owner verifies the same bound transcript and live lease again.
        // Never switch chats, send escape, click coordinates or kill the app.
        Console.WriteLine("confirm");
        Console.Out.Flush();
        if(Console.ReadLine()!="stop")return "mismatch";
        var current=StopButton(root,proof);
        if(current==null || Uia.CompareElements(button,current)==0)return "mismatch";
        invoke.Invoke();
        var timer=Stopwatch.StartNew();
        while(timer.ElapsedMilliseconds<2200) {
            Thread.Sleep(150);
            try {
                if(button.CurrentIsOffscreen==0 && IsStop(button.CurrentName))continue;
            } catch(COMException) { /* Chromium replaced the button. */ }
            break;
        }
        var buttons=Find(root,Button).Where(x=>x.CurrentIsOffscreen==0).ToArray();
        if(!buttons.Any(x=>IsStop(x.CachedName)) &&
           buttons.Count(x=>x.CachedName=="发送" || x.CachedName=="Send")==1 && HasProof(root,proof))
            return "idle";
        return "invoked";
    }
    static string Deliver(string[] args)
    {
        if((args.Length!=3 && args.Length!=4) || !Regex.IsMatch(args[1],"^[0-9a-f]{64}(,[0-9a-f]{64}){0,5}$") ||
           !Regex.IsMatch(args[2],"^[a-zA-Z0-9_-]{1,64}$")) return "unavailable";
        bool foundWindow=false;
        string[] roots={ Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)+@"\Programs" };
        foreach(var proc in Process.GetProcessesByName("WorkBuddy-app")) using(proc) {
            if(proc.MainWindowHandle==IntPtr.Zero) continue;
            string bin=Path.GetFullPath(proc.MainModule.FileName);
            if(!roots.Any(path=>bin.StartsWith(Path.Combine(path,"WorkBuddy")+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)))continue;
            foundWindow=true;
            var root=Uia.ElementFromHandle(proc.MainWindowHandle);
            if(!HasProof(root,args[1]) && !(args[0]=="notify" && args.Length==4 && OpenNamedChat(root,args[3],args[1]))) continue;
            if(args[0]=="stop" && args[1]==Hash(args[2]))return RequestStop(root,args[1]);
            if(args[0]=="verify")return "verified";
            if(args[0]!="notify")return "unavailable";
            var composers=Find(root,Edit).Where(x=>x.CurrentIsEnabled!=0 && x.CurrentIsOffscreen==0 && x.CurrentIsPassword==0).ToArray();
            var send=Find(root,Button).Where(x=>x.CachedName=="发送" && x.CurrentIsOffscreen==0).ToArray();
            if(composers.Length!=1 || send.Length!=1)return "busy";
            var editor=composers[0].GetCurrentPattern(10002) as IUIAutomationValuePattern;
            var invoke=send[0].GetCurrentPattern(10000) as IUIAutomationInvokePattern;
            if(editor==null || invoke==null)return "controls_missing";
            string message="可页有新留言（"+args[2]+"）。请用原凭据调用 studio_session_receive（timeout=0）领取。仅处理 message，先确认再回写。在本聊天展示问题与完整答复，按回复回执 next 等候下一条。超时、取消、打断或错误时停止，不轮询。";
            if(args[1]==Hash(args[2])) {
                // Follow up only if the original notification is visible, the
                // editor is empty, and the client is not already working.
                if(!Empty(editor.CurrentValue) || Find(root,Button).Any(x=>x.CurrentIsOffscreen==0 && IsStop(x.CachedName)))return "busy";
                message="可页有新留言（"+args[2]+"）。这是同一条待领取留言的接收检查。仅当上一条还未领取时，用原凭据调用 studio_session_receive（timeout=0）。只处理返回的同编号 message，先确认再回写，按回执接续。已处理过、取消或超时则停止。";
            }
            bool resume=Clean(editor.CurrentValue)==message;
            if(resume)inputStarted=true;
            if(editor.CurrentIsReadOnly!=0 || (!resume && (!Empty(editor.CurrentValue) || send[0].CurrentIsEnabled!=0)))return "busy";
            var previous=GetForegroundWindow();
            if(previous!=proc.MainWindowHandle) {
                uint foregroundPid;GetWindowThreadProcessId(previous,out foregroundPid);
                using(var other=Process.GetProcessById((int)foregroundPid))
                    if(other.ProcessName!="Keye" && other.ProcessName!="ClasspageStudio")return "busy";
            }
            try {
                if(prepare) {
                    Console.WriteLine("confirm");
                    Console.Out.Flush();
                    if(Console.ReadLine()!="deliver")return "busy";
                    // A tab or draft may have changed while the owner checked the queue.
                    if(previous!=GetForegroundWindow() || !HasProof(root,args[1]) ||
                       (resume ? Clean(editor.CurrentValue)!=message : !Empty(editor.CurrentValue)))return "busy";
                }
                if(!resume && !EnterText(proc.MainWindowHandle,composers[0],message))
                    return !inputStarted && Empty(editor.CurrentValue)?"busy":"uncertain";
                for(int i=0;i<40 && (Clean(editor.CurrentValue)!=message || send[0].CurrentIsEnabled==0);i++)Thread.Sleep(50);
                if(!HasProof(root,args[1]) || send[0].CurrentIsEnabled==0 || Clean(editor.CurrentValue)!=message)return "uncertain";
                invoke.Invoke();
                return "sent";
            } finally {
                if(previous!=proc.MainWindowHandle && GetForegroundWindow()==proc.MainWindowHandle)SetForegroundWindow(previous);
            }
        }
        return args[0]=="notify" ? (foundWindow ? "proof_missing" : "window_missing") : "unavailable";
    }
    [MTAThread] static int Main(string[] args)
    {
        try {
            if(Console.IsInputRedirected) {
                string request=Console.ReadLine();
                // On a busy window, keep only this process and its fixed
                // target. Every pass rediscovers UIA elements; no grant survives.
                while(request=="probe" && args.Length>0 && args[0]=="notify"){
                    prepare=true;
                    string result=Deliver(args);
                    if(result!="busy" || inputStarted) {
                        Console.WriteLine(result);
                        return 0;
                    }
                    Console.WriteLine("busy_wait");
                    Console.Out.Flush();
                    request=Console.ReadLine();
                    if(request!="probe")return 0;
                }
                prepare=request=="prepare" && args.Length>0 && args[0]=="notify";
                if(!prepare && request!="ready")return 1;
            }
            Console.WriteLine(Deliver(args));
        }
        catch(Exception) {
            Console.WriteLine(args.Length>0 && args[0]=="notify" && !inputStarted ? "unavailable" : "uncertain");
        }
        return 0;
    }
}
