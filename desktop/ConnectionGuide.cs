using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using KeyeAutomation;
using System.Windows.Forms;
using System.Web.Script.Serialization;

internal sealed class ConnectionGuide : Form
{
    public sealed class Step {
        public string title {get;set;} public string text {get;set;}
        public string target {get;set;} public string prepare {get;set;} public bool register {get;set;}
    }
    public sealed class Host {public string name {get;set;} public Step[] steps {get;set;}}
    readonly Host guide;
    readonly string host, mode;
    bool confirmed, trustPending;
    bool sawTrust, checkedConfig, needsRefresh;
    int trustedSamples;
    string registration="";
    bool WorkBuddyCheck {get{return host=="workbuddy" && mode!="manual";}}
    static string RegistrationKey(){
        try{
            string path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "ClasspageStudio","setup-workbuddy.json");
            using(var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
            using(var reader=new StreamReader(stream)){
                var entry=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
                object value;
                if(entry!=null && entry.TryGetValue("key",out value) && value is string &&
                   System.Text.RegularExpressions.Regex.IsMatch((string)value,"^[0-9a-f]{32}$"))return (string)value;
            }
        }catch(IOException){}catch(UnauthorizedAccessException){}catch(ArgumentException){}catch(InvalidOperationException){}
        return "";
    }
    static bool ToolsLoaded(string key){
        if(String.IsNullOrEmpty(key))return false;
        using(var sha=System.Security.Cryptography.SHA256.Create()){
            string hash=BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.ASCII.GetBytes(key))).Replace("-","").ToLowerInvariant();
            System.Threading.EventWaitHandle evt;
            try{
                if(System.Threading.EventWaitHandle.TryOpenExisting(@"Local\KeyeTools-"+hash,out evt)){
                    using(evt)return evt.WaitOne(0);
                }
            }catch(UnauthorizedAccessException){}catch(System.Threading.WaitHandleCannotBeOpenedException){}
        }
        return false;
    }
    void Loaded(){
        if(IsDisposed || confirmed || registering || !WorkBuddyCheck || service.Length==0)return;
        if(registration.Length>0 && registration!=RegistrationKey()){Close();return;}
        confirmed=true;
        outline.Hide();
        Close();
    }
    DateTime? editorStamp;
    static DateTime? WorkBuddyStamp(){
        try{
            string path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".workbuddy","mcp.json");
            return File.Exists(path)?(DateTime?)File.GetLastWriteTimeUtc(path):null;
        }catch(IOException){return null;}
        catch(UnauthorizedAccessException){return null;}
    }
    readonly Label instruction=new Label();
    readonly Stopwatch elapsed=Stopwatch.StartNew();
    readonly Label position=new Label(), heading=new Label(), body=new Label(), status=new Label();
    readonly Button register=new Button(), previous=new Button(), next=new Button();
    readonly Timer timer=new Timer {Interval=800};
    readonly Outline outline=new Outline();
    int index; bool querying, registering, connectorsOpened, showingManagerHelp;
    string service="";
    static readonly Color accent=Color.FromArgb(36,99,206);
    static readonly string root=AppDomain.CurrentDomain.BaseDirectory;

    internal static bool Supported(string host){return host=="codex" || host=="dsh" || host=="workbuddy" || host=="claude";}
    internal static async void Launch(string host){
        try { await OpenInApplication(host,"manual"); }
        catch(Exception ex) { Program.Alert(ex.Message); }
    }
    internal static void Dismiss(string host){
        System.Threading.EventWaitHandle close;
        if(System.Threading.EventWaitHandle.TryOpenExisting(@"Local\KeyeGuideClose-"+host,out close)){
            using(close)close.Set();
        }
    }
    // A waiting caller resumes only on an explicit confirmation, never on X,
    // cancellation, timeout or a second attempt to open an existing guide.
    internal static bool ShowFor(string host,string mode){
        if(!Supported(host))throw new ArgumentException("未知的 Agent 软件");
        bool first;
        using(var single=new System.Threading.Mutex(true,@"Local\KeyeGuide-"+host,out first))
        using(var close=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\KeyeGuideClose-"+host))
        using(var again=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\KeyeGuideShow-"+host)){
            if(!first){again.Set();return false;}
            using(var form=new ConnectionGuide(host,mode))
            using(var wake=new Timer {Interval=250}){
                wake.Tick+=delegate {
                    if(close.WaitOne(0) || (mode!="manual" && form.elapsed.Elapsed.TotalMinutes>=8)){form.Close();return;}
                    if(again.WaitOne(0)){form.WindowState=FormWindowState.Normal;form.Show();form.Activate();}
                };
                wake.Start();Application.Run(form);return form.confirmed;
            }
        }
    }
    internal static Task<bool> PrepareForPrompt(string host){
        return OpenInApplication(host,"prepare");
    }

    // Keep the guide's existing STA message loop and per-client mutex without
    // launching a second copy of the desktop executable.
    internal static Task<bool> OpenInApplication(string host,string mode){
        var answer=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread=new System.Threading.Thread(new System.Threading.ThreadStart(delegate {
            try { answer.TrySetResult(ShowFor(host,mode)); }
            catch(Exception ex) { answer.TrySetException(ex); }
        }));
        thread.IsBackground=true;
        thread.SetApartmentState(System.Threading.ApartmentState.STA);
        thread.Start();
        return answer.Task;
    }
    ConnectionGuide(string host,string mode){
        this.host=host;this.mode=mode;
        if(WorkBuddyCheck){
            editorStamp=WorkBuddyStamp();
            registration=RegistrationKey();
            needsRefresh=true;
        }
        var all=new JavaScriptSerializer().Deserialize<Dictionary<string,Host>>(
            File.ReadAllText(Path.Combine(root,"app","ui","agent-guide.json"),System.Text.Encoding.UTF8));
        guide=all[host];
        Text="可页连接引导 · "+guide.name;AccessibleName=Text;
        Font=new Font("Microsoft YaHei UI",10);AutoScaleMode=AutoScaleMode.None;
        float scale;using(var graphics=CreateGraphics()){scale=graphics.DpiX/96f;}
        Func<int,int> px=n=>(int)Math.Ceiling(n*scale);
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        ForeColor=Color.FromArgb(23,45,73);
        BackColor=Color.White;TopMost=true;MaximizeBox=false;MinimizeBox=false;
        ClientSize=new Size(px(452),px(382));FormBorderStyle=FormBorderStyle.FixedDialog;StartPosition=FormStartPosition.Manual;
        var grid=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=1,RowCount=7,Padding=new Padding(px(16),px(12),px(16),px(12))};
        foreach(int height in new[]{24,37,0,46,37,28,38})
            grid.RowStyles.Add(height==0?new RowStyle(SizeType.Percent,100):new RowStyle(SizeType.Absolute,px(height)));
        position.ForeColor=accent;heading.Font=new Font(Font.FontFamily,14,FontStyle.Bold);status.ForeColor=accent;
        foreach(var label in new[]{position,heading,body,status}){label.Dock=DockStyle.Fill;label.TextAlign=ContentAlignment.MiddleLeft;}
        grid.Controls.Add(position,0,0);grid.Controls.Add(heading,0,1);grid.Controls.Add(body,0,2);
        register.Text="登记可页 MCP";register.AutoSize=true;register.Anchor=AnchorStyles.Left;
        register.Margin=new Padding(0);
        register.Click+=async delegate{
            if(host=="workbuddy" && service.Length>0){OpenConnectors();return;}
            await Prepare(false);
            if(!IsDisposed && host=="workbuddy" && service.Length>0)OpenConnectors();
        };
        instruction.Dock=DockStyle.Fill;instruction.TextAlign=ContentAlignment.MiddleLeft;
        instruction.ForeColor=accent;
        // Empty WinForms labels can inherit the preceding instruction as their UIA name.
        status.Visible=false;
        status.TextChanged+=delegate { status.Visible=status.Text.Length>0; };
        grid.Controls.Add(instruction,0,3);grid.Controls.Add(register,0,4);grid.Controls.Add(status,0,5);
        var actions=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.RightToLeft,WrapContents=false};
        var close=new Button{Text="退出引导",AutoSize=true};close.Click+=delegate{Close();};CancelButton=close;
        previous.Text="上一步";previous.Click+=delegate{
            if(host=="workbuddy")connectorsOpened=false;
            MoveStep(-1);
        };
        next.Click+=delegate{
            if(WorkBuddyCheck && (trustPending || needsRefresh || registering))return;
            if(index+1<guide.steps.Length){MoveStep(1);return;}
            if(registering || service.Length==0 || (host=="workbuddy" && (trustPending || needsRefresh)))return;
            confirmed=true;Close();
        };
        foreach(var b in new[]{next,previous,close}){b.AutoSize=true;b.MinimumSize=new Size(px(62),px(27));actions.Controls.Add(b);}
        foreach(var button in new[]{next,previous,close,register}){
            button.Margin=new Padding(px(2),0,px(2),0);
            button.AutoSize=false;
            button.Height=px(29);
            button.FlatStyle=FlatStyle.Flat;
            StyleAction(button);
            button.EnabledChanged+=delegate{StyleAction(button);};
        }
        register.Width=px(208);register.Height=px(30);
        previous.Width=px(72);close.Width=px(84);next.Width=px(100);
        grid.Controls.Add(actions,0,6);Controls.Add(grid);
        Shown+=async delegate{
            var area=Screen.FromPoint(Cursor.Position).WorkingArea;
            Location=new Point(Math.Max(area.Left,area.Right-Width-18),Math.Max(area.Top,area.Bottom-Height-18));
            MoveStep(0);timer.Start();
            await Prepare(true);
            if(!IsDisposed && WorkBuddyCheck && service.Length>0){
                if(ToolsLoaded(registration)){Loaded();return;}
                if(mode=="prepare" && !connectorsOpened)OpenConnectors();
            }
        };
        timer.Tick+=async delegate {await Highlight();};
        FormClosed+=delegate{timer.Dispose();outline.Dispose();};
    }
    bool OpeningConnectors {get{return host=="workbuddy" && !connectorsOpened;}}
    void StyleAction(Button button){
        bool primary=button==(OpeningConnectors?register:next);
        button.BackColor=!primary?Color.White:button.Enabled?accent:Color.FromArgb(235,241,251);
        button.ForeColor=primary?Color.White:ForeColor;
        button.FlatAppearance.BorderColor=!primary?Color.FromArgb(186,202,220):
            button.Enabled?accent:Color.FromArgb(206,218,237);
        button.FlatAppearance.MouseOverBackColor=primary?Color.FromArgb(25,79,174):Color.FromArgb(238,245,255);
    }
    void MoveStep(int delta){
        index+=delta;var step=guide.steps[index];
        position.Text=guide.name+"   "+(index+1)+" / "+guide.steps.Length;
        heading.Text=step.title;
        var message=mode=="prepare" && !String.IsNullOrEmpty(step.prepare)?step.prepare:step.text;
        body.Text=message.Replace("{service}",service.Length>0?service:"classpage");
        bool last=index+1==guide.steps.Length;
        instruction.Text=mode=="prepare" ?
            (last?"点「复制提示词」，再到选定的聊天粘贴并发送一次。":"先完成这一步。下一步会提示你复制，当前还没有连接。") :
            mode=="wait"?"当前配对正在等待。确认后会在原任务中重试，无需再发消息。":
            "尚未发送时，在可页复制指令并发送一次。已发过请查看可页的绑定状态。";
        status.Text="";register.Visible=step.register && service.Length==0;
        if(step.register)register.Text="登记可页 MCP";
        previous.Enabled=index>0;next.Text=!last?"下一步":mode=="prepare"?"复制提示词":mode=="wait"?"继续配对":"关闭引导";
        next.Enabled=!registering && service.Length>0;outline.Hide();
        if(host=="codex"){
            if(index==0){
                if(service.Length==0){
                    heading.Text="先登记可页服务";
                    body.Text="点下方「登记可页 MCP」，将可页添加到 Codex。登记完成后，再检查开关。";
                    instruction.Text="登记不会自动连接聊天。";
                }else{
                    instruction.Text="开关关闭时点一下打开。已开启就点本引导的「下一步」。";
                    status.Text="找不到 classpage？清空搜索框，或保存工作后重开 Codex。";
                }
            }else if(mode=="wait"){
                body.Text="点左上角「返回应用」，回到刚才发出连接请求的聊天。如果出现授权提示，请核对是 classpage 的 studio_session_pair 后再允许本次调用。";
                instruction.Text="点「继续配对」，原聊天会重试。无需重复发送。";
            }else{
                instruction.Text=mode=="prepare"?"点「复制提示词」，在目标聊天粘贴并发送一次。":
                    "已发送就回可页核对聊天编号。尚未发送请回可页复制连接提示词。";
            }
        }
        if(host=="claude"){
            if(service.Length==0){
                heading.Text="先登记可页服务";
                body.Text="点击「登记可页 MCP」，将可页工具添加到 Claude Code。";
                instruction.Text=mode=="wait"?"登记后回到原聊天，按提示继续配对。":"登记后回到可页复制连接提示词。";
            }else if(mode=="wait"){
                if(index==0){
                    heading.Text="在原聊天里加载可页工具";
                    body.Text="在 Claude Code 的会话菜单或侧栏打开 Connectors。若显示 Config changed，点 Reload → Reload servers → Done。确认 Classpage 已连接。";
                }
                instruction.Text=index==0?"确认已加载后点「下一步」。":"点「继续配对」后，AI 会在原聊天里重试。";
            }else if(mode=="manual"){
                instruction.Text=index==0?"若已发送，请在原聊天查看 AI 的检查结果。":"配对成功后，回可页核对聊天编号。";
            }else if(index==0)heading.Text="选择要连接的聊天";
        }
        if(host=="workbuddy"){
            showingManagerHelp=false;
            register.Visible=index==0;
            register.Text=service.Length>0?"打开连接器":"登记并打开 WorkBuddy";
            next.Enabled=connectorsOpened && service.Length>0 && !registering && !trustPending && !needsRefresh;
            if(index==0){
                if(service.Length==0)body.Text="请先登记本机可页服务，再按提示打开 WorkBuddy。";
                if(OpeningConnectors){
                    instruction.Text=service.Length>0?"先点本窗口下方的「打开连接器」。":"点击下方按钮，登记后会打开连接器。";
                }else{
                    heading.Text="在 WorkBuddy 核对工具";
                    body.Text="点「自定义连接器」，找到 "+service+"。若出现「信任」，请先核对命令指向可页安装目录。";
                    instruction.Text=WorkBuddyCheck ?
                        (mode=="prepare"?"确认新服务后自动复制。回到目标聊天粘贴并发送一次。":"核对完成后回到原任务继续，无需重新发码。") :
                        "若引导没有自动前进，请在看到工具已启用后点「已确认启用」。";
                    next.Text=WorkBuddyCheck?"正在检测":"已确认启用";
                }
            }else if(mode=="prepare"){
                heading.Text="最后一步，复制提示词";
                instruction.Text="点右下角「复制提示词」，再到要连接的 WorkBuddy 任务中粘贴并发送一次。";
                status.Text="发送后，回到可页核对聊天编号。";
            }
            StyleAction(register);StyleAction(next);
            if(OpeningConnectors && register.Enabled)ActiveControl=register;
            if(index>0 && next.Enabled)ActiveControl=next;
        }
    }
    void BeginConnectors(){
        connectorsOpened=true;
        MoveStep(0);
    }
    void OpenConnectors(){
        BeginConnectors();
        status.Text="未跳转？发现 → 插件 → 我的 → 添加 → 自定义连接器";
        try{Process.Start(new ProcessStartInfo("workbuddy://connectors"){UseShellExecute=true});}
        catch(Exception){status.Text="请打开 WorkBuddy → 发现 → 插件 → 我的 → 添加 → 自定义连接器。";}
    }
    async Task Prepare(bool inspect){
        if(registering)return;
        registering=true;register.Enabled=false;next.Enabled=false;status.Text=inspect?"正在检查 "+guide.name+" 登记…":"正在登记…";int origin=index;
        try{
            var info=new ProcessStartInfo(Path.Combine(root,"runtime","python.exe"),
                "-B -X utf8 \""+Path.Combine(root,"setup","agents.py")+"\" "+(inspect?"status ":"connect ")+host)
                {UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=root,RedirectStandardOutput=true};
            string result="";
            int exit=await Task.Run(()=>{using(var p=Process.Start(info)){result=p.StandardOutput.ReadToEnd().Trim();p.WaitForExit();return p.ExitCode;}});
            if(IsDisposed)return;
            if(!inspect && exit==0){
                // Re-read the actual registration. A successful write does not imply pairing.
                info.Arguments="-B -X utf8 \""+Path.Combine(root,"setup","agents.py")+"\" status "+host;
                exit=await Task.Run(()=>{using(var p=Process.Start(info)){result=p.StandardOutput.ReadToEnd().Trim();p.WaitForExit();return p.ExitCode;}});
                if(IsDisposed)return;
            }
            {
                service=exit==0 && result=="classpage"?result:"";
                MoveStep(0);
                if(service.Length==0 && inspect)status.Text="尚未登记，请先点上方登记按钮。";
                if(service.Length==0 && !inspect && index==origin)status.Text="登记失败。请检查现有同名服务或配置文件，再重试。";
                if(service.Length>0 && host!="workbuddy" && host!="codex")status.Text="已登记 classpage，尚未配对。";
            }
        }catch(Exception){if(!IsDisposed && index==origin)status.Text="未能登记，请在主页设置的「协作与模型」中核对。";}
        finally{
            registering=false;
            if(!IsDisposed){
                register.Enabled=true;
                next.Enabled=!OpeningConnectors && service.Length>0 && !trustPending && !needsRefresh;
                if(OpeningConnectors)ActiveControl=register;
            }
        }
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [StructLayout(LayoutKind.Sequential)]
    struct WindowRect {public int left,top,right,bottom;}
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window,out WindowRect bounds);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
    static Rectangle Target(IntPtr window,string name,string serviceName,out bool manager,out bool listed,out bool editor,out bool pending,out string hint,bool saved,out bool readyRow,bool refreshFirst=false){
        readyRow=false;
        editor=false;pending=false;hint="";
        manager=false;listed=false;
        try{
            var uia=(IUIAutomation)new CUIAutomation8();
            var limits=(IUIAutomation2)uia;limits.ConnectionTimeout=1500;limits.TransactionTimeout=2200;
            var cache=uia.CreateCacheRequest();
            foreach(int prop in new[]{30005,30001,30022,30003,30010})cache.AddProperty(prop);
            var condition=uia.CreateOrCondition(uia.CreatePropertyCondition(30003,50000),uia.CreatePropertyCondition(30003,50020));
            if(name=="Connectors" || name=="Allow once" || name=="MCP" || name=="自定义连接器" || name=="studio_session_pair")
                foreach(int kind in new[]{50005,50007,50011,50019})condition=uia.CreateOrCondition(condition,uia.CreatePropertyCondition(30003,kind));
            if(name=="Codex MCP"){
                foreach(int kind in new[]{50019,50011,50007,50005,50004})
                    condition=uia.CreateOrCondition(condition,uia.CreatePropertyCondition(30003,kind));
            }
            if(name=="自定义连接器" || name=="信任"){
                foreach(int kind in new[]{50004,50030})condition=uia.CreateOrCondition(condition,uia.CreatePropertyCondition(30003,kind));
            }
            var items=uia.ElementFromHandle(window).FindAllBuildCache(TreeScope.TreeScope_Descendants,condition,cache);
            var visible=new Dictionary<string,List<Rectangle>>();
            var wanted=new HashSet<string>{name,serviceName,"添加 MCP","我的 MCP","MCP 服务管理","信任",
                "Connectors","Allow once","Reload","Reload servers","重新加载服务器","连接器","允许一次","studio_session_pair","MCP"};
            wanted.UnionWith(new[]{"MCP Hub","暂无 MCP 服务器","返回 MCP 列表","配置保存成功","保存",
                "MCP servers","Side panel","Reconnect","重新连接","侧边栏"});
            if(name=="Connectors")wanted.UnionWith(new[]{"New session","新会话","New chat","新建会话","Changes","Terminal","Config changed","Done","完成","Connected"});
            if(name=="Codex MCP")wanted.UnionWith(new[]{"MCP 服务器","MCP servers","MCP Servers","设置","Settings",
                "返回应用","Back to app","集成","Integrations","插件","Plugins","连接","Connections",
                "搜索 MCP 服务器","Search MCP servers","服务器","Servers"});
            bool saveEnabled=false;
            var braces=new List<Rectangle>();var editors=new List<Rectangle>();
            var order=new List<string>();
            var trust=new List<Rectangle>();
            for(int i=0;i<items.Length;i++){
                var el=items.GetElement(i);string label=(el.CachedName??"").Trim();
                if(name=="Connectors"){
                    if(label=="Classpage")label="classpage";
                    if(label=="Config changed Reload")label="Reload";
                    if(System.Text.RegularExpressions.Regex.IsMatch(label,@"^Connectors \d+ connected$"))label="Connectors";
                }
                if(label.StartsWith("我的 MCP(") || label.StartsWith("我的 MCP（"))label="我的 MCP";
                if(label=="mcp__classpage__studio_session_pair" || label=="classpage__studio_session_pair")label="studio_session_pair";
                if(el.CachedIsOffscreen!=0)continue;
                if(el.CachedControlType==50004 || el.CachedControlType==50030){
                    var panel=el.CachedBoundingRectangle;
                    editors.Add(Rectangle.FromLTRB(panel.left,panel.top,panel.right,panel.bottom));
                }
                if(label.Length==0)continue;
                if(name=="Codex MCP"){
                    label=CodexLabel(label);
                    if(el.CachedControlType==50020 && label!=serviceName &&
                        label!="集成" && label!="Integrations" && label!="服务器" && label!="Servers")continue;
                }
                var r=el.CachedBoundingRectangle;
                if(r.right<=r.left || r.bottom<=r.top)continue;
                var box=Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom);
                if(label=="}")braces.Add(box);
                if(label=="保存" && el.CachedIsEnabled!=0)saveEnabled=true;
                if(label=="信任" && TrustRow(order,serviceName))trust.Add(box);
                order.Add(label);
                if(!wanted.Contains(label))continue;
                if(!visible.ContainsKey(label))visible[label]=new List<Rectangle>();
                visible[label].Add(box);
            }
            readyRow=EnabledRow(order,serviceName);
            return ResolveMarker(name,serviceName,visible,braces,editors,trust,saveEnabled,refreshFirst,saved,
                out manager,out listed,out editor,out pending,out hint);
        }catch(COMException){return Rectangle.Empty;}
        catch(InvalidCastException){return Rectangle.Empty;}
    }
    internal static Rectangle ResolveMarker(string name,string serviceName,Dictionary<string,List<Rectangle>> visible,
        List<Rectangle> braces,List<Rectangle> editors,List<Rectangle> trust,bool saveEnabled,bool refreshFirst,bool saved,
        out bool manager,out bool listed,out bool editor,out bool pending,out string hint){
        manager=listed=editor=pending=false;
        hint="";
        if(name=="Codex MCP")return CodexTarget(visible,serviceName,out hint);
        if(name=="studio_session_pair" || name=="MCP"){
            List<Rectangle> found;
            return visible.TryGetValue(name,out found) && found.Count==1 ? Rectangle.Inflate(found[0],4,3):Rectangle.Empty;
        }
        if(name=="Connectors" || name=="Allow once"){
            if(name=="Allow once" && !visible.ContainsKey("studio_session_pair"))return Rectangle.Empty;
            bool pairing=visible.ContainsKey("studio_session_pair");
            if(!pairing && name=="Connectors" && !visible.ContainsKey("Connectors") &&
                !visible.ContainsKey("连接器") && !visible.ContainsKey("classpage") && !visible.ContainsKey("Reload") &&
                !visible.ContainsKey("Reload servers") && !visible.ContainsKey("重新加载服务器") &&
                (visible.ContainsKey("New session") || visible.ContainsKey("新会话") || visible.ContainsKey("New chat") ||
                 visible.ContainsKey("新建会话") || (visible.ContainsKey("Changes") && visible.ContainsKey("Terminal")))){
                hint="新会话请先返回发送提示词的聊天。";return Rectangle.Empty;
            }
            bool ownConnector=visible.ContainsKey("classpage") && visible.ContainsKey("MCP servers");
            if(ownConnector && !pairing && (visible.ContainsKey("Reconnect")||visible.ContainsKey("重新连接"))){
                name=visible.ContainsKey("Reconnect")?"Reconnect":"重新连接";
                hint="重新连接 Classpage";
                return visible[name].Count==1?Rectangle.Inflate(visible[name][0],4,3):Rectangle.Empty;
            }
            if(ownConnector && name=="Connectors" && !visible.ContainsKey("Reload servers") &&
                    !visible.ContainsKey("重新加载服务器")){
                if(visible.ContainsKey("Connected") && visible.ContainsKey("Done") && visible["Done"].Count==1){
                    hint="已加载，点 Done 返回聊天";return Rectangle.Inflate(visible["Done"][0],4,3);
                }
                return Rectangle.Empty;
            }
            var actions=pairing ?new[]{"Allow once","允许一次","studio_session_pair"}:
                new[]{"Reload servers","重新加载服务器","Reload","classpage","Connectors","连接器","Side panel","侧边栏"};
            name=actions.FirstOrDefault(visible.ContainsKey);
            if(name==null)return Rectangle.Empty;
            hint=name=="Reload"?"点击 Reload 重新加载":name=="Reload servers"?"点击 Reload servers":
                name=="Side panel"?"打开聊天侧栏":name=="classpage"?"查看 Classpage 状态":"";
        }
        editor=visible.ContainsKey("返回 MCP 列表");
        manager=editor || (visible.ContainsKey("添加 MCP") && (visible.ContainsKey("我的 MCP") || visible.ContainsKey("MCP 服务管理") || visible.ContainsKey("MCP Hub") || visible.ContainsKey("暂无 MCP 服务器")));
        if(editor){
            bool done=visible.ContainsKey("配置保存成功") || (saved && !saveEnabled);
            if(!done && !saveEnabled){
                hint="在末尾加一个空格，保留所有原配置";
                var back=visible["返回 MCP 列表"][0];
                if(visible.ContainsKey("保存")){
                    var save=visible["保存"][0];
                    var ends=braces.Where(b=>b.Top>back.Bottom && b.Left>=back.Left-8 && b.Right<save.Right)
                        .OrderByDescending(b=>b.Top).ToList();
                    if(ends.Count>0){
                        var end=ends[0];
                        return Rectangle.FromLTRB(end.Left-5,end.Top-4,end.Right+Math.Max(34,end.Height*2),end.Bottom+5);
                    }
                    // A code editor may expose only its document, with no individual lines.
                    var panels=editors.Where(b=>b.Top>=back.Bottom && b.Width>back.Width && b.Height>=back.Height*2 &&
                        b.Left<save.Left && b.Right>back.Right).OrderBy(b=>b.Width*b.Height).ToList();
                    if(panels.Count>0)return Rectangle.Inflate(panels[0],3,3);
                }
                return Rectangle.Empty;
            }
            var button=done?"返回 MCP 列表":"保存";
            hint=done?"返回 MCP 列表":"点击保存";
            List<Rectangle> choices;
            return visible.TryGetValue(button,out choices) && choices.Count==1 ?
                Rectangle.Inflate(choices[0],4,3):Rectangle.Empty;
        }
        listed=manager && serviceName.Length>0 && visible.ContainsKey(serviceName);
        if(manager){
            if(!listed){
                // Pick only the top Add button, not the duplicate empty-state button.
                var add=visible["添加 MCP"].OrderBy(r=>r.Top).First();
                return Rectangle.Inflate(add,4,3);
            }
            var labels=visible[serviceName];
            if(labels.Count==0 || labels.Any(r=>!r.IntersectsWith(labels[0]))){
                listed=false;
                return Rectangle.Empty;
            }
            var matches=trust.Where(b=>b.Left>=labels[0].Right && b.Top>=labels[0].Top &&
                b.Top-labels[0].Bottom<=labels[0].Height*4).ToList();
            pending=matches.Count>0;
            if(matches.Count==1){hint="核对可页后，点击信任";return Rectangle.Inflate(matches[0],4,3);}
            // A previous registration can still be listed as 14/14 after disconnect.
            // Never use that cached row as proof that this new command has loaded.
            if(refreshFirst && !pending){
                return Rectangle.Inflate(visible["添加 MCP"].OrderBy(r=>r.Top).First(),4,3);
            }
            // The service name is evidence for the row, never a mouse target.
            return Rectangle.Empty;
        }
        if(!visible.ContainsKey(name) || (name=="信任" && !listed))return Rectangle.Empty;
        var candidates=visible[name].AsEnumerable();
        var boxes=candidates.OrderBy(r=>r.Width*r.Height).ToList();
        if(boxes.Count==0 || boxes.Any(r=>!r.IntersectsWith(boxes[0])))return Rectangle.Empty;
        return Rectangle.Inflate(boxes[0],4,3);
    }
    // Only consider a service label together with a visible MCP navigation control.
    internal static string CodexLabel(string name){
        // Electron can expose the item count or shortcut in the accessible name.
        if(System.Text.RegularExpressions.Regex.IsMatch(name,@"^MCP\s*(?:\d+|\(\d+\)|（\d+）)$"))return "MCP";
        if(System.Text.RegularExpressions.Regex.IsMatch(name,@"^(设置|Settings)\s+Ctrl\s*\+\s*,$",
           System.Text.RegularExpressions.RegexOptions.IgnoreCase))return "设置";
        return name;
    }
    internal static Rectangle CodexTarget(Dictionary<string,List<Rectangle>> visible,string serviceName,out string hint){
        hint="";
        Func<string[],string> find=names=>names.FirstOrDefault(visible.ContainsKey);
        bool settings=find(new[]{"返回应用","Back to app","集成","Integrations"})!=null;
        var mcp=find(new[]{"MCP","MCP 服务器","MCP servers","MCP Servers"});
        // Keep the entire row visible. The name is not a switch, and the
        // neighbouring row's toggle must never become the suggested action.
        if(mcp!=null || settings){
            if((!String.IsNullOrEmpty(serviceName) && visible.ContainsKey(serviceName)) || find(new[]{"搜索 MCP 服务器","Search MCP servers"})!=null ||
               (mcp=="MCP" && find(new[]{"服务器","Servers"})!=null))return Rectangle.Empty;
        }
        string target=null;
        if(mcp!=null && (settings || mcp!="MCP")){
            target=mcp;hint="点「MCP」查看服务器";
        }else if(settings){
            target=find(new[]{"插件","Plugins","连接","Connections"});
            hint=(target=="插件" || target=="Plugins")?"点「插件」":"点「连接」";
        }else{
            target=find(new[]{"设置","Settings"});hint="点「设置」";
        }
        if(target==null || visible[target].Count!=1){hint="";return Rectangle.Empty;}
        return Rectangle.Inflate(visible[target][0],4,3);
    }
    // Electron flattens the rows. Require the exact adjacent confirmation message and
    // row metadata as well as geometry. Never select another server's confirmation.
    internal static bool TrustRow(List<string> order,string serviceName){
        if(serviceName.Length==0 || order.Count==0 || order.Last()!="首次连接此 MCP 服务需要您的信任确认。")return false;
        int i=order.Count-2;
        if(i>=0 && order[i]=="启用")i--;
        if(i>=0 && order[i]=="工具")i--;
        return i>=0 && order[i]==serviceName;
    }
    internal static bool EnabledRow(List<string> order,string serviceName){
        if(String.IsNullOrEmpty(serviceName))return false;
        int i=order.IndexOf(serviceName);
        if(i<0 || order.LastIndexOf(serviceName)!=i || i+1>=order.Count)return false;
        // Match a positive count on this exact row, never a neighbouring server.
        return System.Text.RegularExpressions.Regex.IsMatch(order[i+1],
            @"^\s*[1-9][0-9]*\s*/\s*[1-9][0-9]*\s*个工具已启用\s*$");
    }
    internal static bool ReadyForPair(bool listed,bool pending,bool enabled,bool sawTrust,bool newProcess){
        return listed && !pending && enabled && (sawTrust || newProcess);
    }
    void UpdateWorkBuddy(bool listed,bool editor,bool pending,bool verify,string hint,bool readyRow,bool newProcess){
        if(OpeningConnectors)return;
        if(editor && !editorStamp.HasValue)editorStamp=WorkBuddyStamp();
        if(editorStamp.HasValue){
            var stamp=WorkBuddyStamp();
            if(stamp.HasValue && stamp.Value!=editorStamp.Value)checkedConfig=true;
        }
        if(pending)sawTrust=true;
        trustPending=pending;
        if(WorkBuddyCheck){
            needsRefresh=true;
            // A file timestamp and an old 14/14 row do not establish readiness.
            // Only the host can grant trust. Do not click any of its controls.
            bool ready=ReadyForPair(listed,pending,readyRow,sawTrust,newProcess);
            trustedSamples=ready ? trustedSamples+1 : 0;
            if(ready){
                outline.Hide();
                if(trustedSamples>=2)Loaded();
                else status.Text="正在核对当前服务…";
                return;
            }
        }
        if(listed && !pending && !needsRefresh){
            // The next action is inside the guide. Remove the previous spotlight
            // even if the trust prompt disappeared without changing pages.
            outline.Hide();
            if(index==0)MoveStep(1);
            return;
        }
        if(index!=0)MoveStep(-index);
        showingManagerHelp=true;
        next.Enabled=false;
        if(pending){
            heading.Text="在 WorkBuddy 核对信任请求";
            body.Text="请核对 "+service+" 的命令指向可页安装目录，确认无误后，只在这一行点击「信任」。";
            instruction.Text="等工具显示已启用，再回到这个引导窗口。";
            status.Text="等待你在 WorkBuddy 中确认。";
            return;
        }
        if(editor){
            bool back=hint=="返回 MCP 列表";
            heading.Text=back?"回到列表核对信任":"让 WorkBuddy 重新读取配置";
            body.Text=back?"点击「返回 MCP 列表」，找到 classpage。若出现「信任」，请先核对再确认。":
                "先核对已有 classpage。没有其他待保存修改时，点配置区，按 Ctrl+End 到末尾，按一次空格，再点「保存」。不用添加新服务。";
            instruction.Text=back?"服务就绪后引导会自动关闭。":"如有未保存的内容，先处理自己的修改。";
            status.Text=hint;
            return;
        }
        if(sawTrust && listed){
            heading.Text="正在等 WorkBuddy 启用工具";
            body.Text="请保持列表打开，等 classpage 的工具启用。也可以切回目标任务，等待客户端加载。";
            instruction.Text="若加载失败，先保存工作，再从托盘退出并重新打开 WorkBuddy。";
            status.Text="正在检测本次登记…";
            return;
        }
        heading.Text=listed?"确认本次登记是否生效":"在 WorkBuddy 加载可页";
        body.Text=listed?"这里可能仍显示旧的工具数。先切回目标任务。如果还没加载，点「添加 MCP」刷新已有配置，或保存工作后从托盘退出并重开 WorkBuddy。":
            "还没看到 classpage？点「添加 MCP」检查已有配置。不要重复添加。也可以保存工作后从托盘退出并重开 WorkBuddy。";
        instruction.Text=mode=="prepare"?"工具就绪后自动复制，再到目标任务发送一次。":"若出现「信任」，请核对并确认后回到原聊天。";
        status.Text="需要本人授权时，请只核对 classpage。";
    }
    async Task Highlight(){
        if(WorkBuddyCheck && service.Length>0 && !registering && ToolsLoaded(registration)){Loaded();return;}
        string target=guide.steps[index].target;IntPtr window=GetForegroundWindow();int pid;
        bool newProcess=false;
        GetWindowThreadProcessId(window,out pid);
        // The first manual Claude page explains where to paste. Only highlight
        // connector controls during an explicit retry from the receiving chat.
        if(host=="claude" && index==0 && mode!="wait"){outline.Hide();return;}
        if(OpeningConnectors || String.IsNullOrEmpty(target) || window==IntPtr.Zero || window==Handle || service.Length==0 || registering){outline.Hide();return;}
        try{using(var process=Process.GetProcessById(pid)){
            string wanted=host=="workbuddy"?"WorkBuddy-app":host=="claude"?"claude":host=="codex"?"Codex":"DeepSeek Harness";
            if(!String.Equals(process.ProcessName,wanted,StringComparison.OrdinalIgnoreCase)){outline.Hide();return;}
            if(WorkBuddyCheck && editorStamp.HasValue)try{
                newProcess=process.StartTime.ToUniversalTime()>editorStamp.Value;
            }catch(System.ComponentModel.Win32Exception){}catch(InvalidOperationException){}
        }}catch(ArgumentException){outline.Hide();return;}
        if(querying)return;querying=true;
        try{
            bool manager=false,listed=false,editor=false,pending=false;
            bool verify=WorkBuddyCheck && !sawTrust && !newProcess;
            bool readyRow=false;
            string hint="";
            bool saved=checkedConfig;
            var bounds=await Task.Run(()=>Target(window,target,service,out manager,out listed,out editor,out pending,out hint,saved,out readyRow,verify));
            if(IsDisposed)return;
            if(OpeningConnectors || GetForegroundWindow()!=window || guide.steps[index].target!=target){outline.Hide();return;}
            if(host=="claude" && index==0 && service.Length>0){
                status.Text=hint.Length>0?hint:"请核对原聊天中的可页工具。";
            }
            if(host=="workbuddy" && !registering && service.Length>0){
                if(manager)UpdateWorkBuddy(listed,editor,pending,verify,hint,readyRow,newProcess);
                else if(showingManagerHelp && !trustPending && !needsRefresh)MoveStep(0);
                if(IsDisposed)return;
                if(index>0){outline.Hide();return;}
            }
            if(bounds.IsEmpty){outline.Hide();return;}
            if(Bounds.IntersectsWith(bounds)) {
                var rect=Screen.FromRectangle(bounds).WorkingArea;
                var left=rect.Left+12;
                var top=rect.Top+12;
                foreach(var pt in new[]{new Point(left,rect.Bottom-Height-12),new Point(left,top),new Point(rect.Right-Width-12,top)}) {
                    var candidate=new Rectangle(pt,Size);
                    if(rect.Contains(candidate) && !candidate.IntersectsWith(bounds)){Location=pt;break;}
                }
            }
            WindowRect area;
            if(GetWindowRect(window,out area))outline.FocusOn(Rectangle.FromLTRB(area.left,area.top,area.right,area.bottom),bounds,hint,Bounds);
            else outline.Hide();
        }catch(InvalidOperationException){if(!IsDisposed)outline.Hide();}
        finally{querying=false;}
    }
    // Non-activating, click-through windows over the target client only.
    class GuideLayer:Form {
        public GuideLayer(){
            FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;
            StartPosition=FormStartPosition.Manual;AutoScaleMode=AutoScaleMode.None;
        }
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {get{var c=base.CreateParams;c.ExStyle|=0x08000000|0x20|0x80|0x80000;return c;}}
    }
    sealed class Outline:GuideLayer {
        readonly GuideLayer shade=new GuideLayer(),hint=new GuideLayer();
        readonly Label caption=new Label();
        public Outline(){
            BackColor=Color.Magenta;TransparencyKey=BackColor;
            shade.BackColor=Color.FromArgb(14,28,54);shade.Opacity=.34;
            hint.BackColor=accent;hint.Opacity=.98;
            caption.Dock=DockStyle.Fill;caption.ForeColor=Color.White;
            caption.TextAlign=ContentAlignment.MiddleCenter;
            caption.Font=new Font("Microsoft YaHei UI",10,FontStyle.Bold);
            hint.Controls.Add(caption);
        }
        public new void Hide(){shade.Hide();hint.Hide();base.Hide();}
        protected override void Dispose(bool disposing){
            if(disposing){shade.Dispose();hint.Dispose();caption.Font.Dispose();}
            base.Dispose(disposing);
        }
        internal static Region Mask(Rectangle client,Rectangle focus,Rectangle guide){
            var hole=Rectangle.Inflate(focus,2,2);hole.Offset(-client.X,-client.Y);
            var region=new Region(new Rectangle(Point.Empty,client.Size));region.Exclude(hole);
            var card=guide;card.Offset(-client.X,-client.Y);region.Exclude(card);
            return region;
        }
        Rectangle previousGuide;
        public void FocusOn(Rectangle client,Rectangle focus,string text,Rectangle guide){
            if(client.Width<1 || client.Height<1 || focus.Width<2 || focus.Height<2){Hide();return;}
            var monitor=Screen.FromRectangle(focus).WorkingArea;
            client=Rectangle.Intersect(client,monitor);
            if(client.IsEmpty || !client.IntersectsWith(focus)){Hide();return;}
            if(!shade.Visible || shade.Bounds!=client || Bounds!=focus || previousGuide!=guide){
                previousGuide=guide;
                var region=Mask(client,focus,guide);
                var old=shade.Region;shade.Bounds=client;shade.Region=region;if(old!=null)old.Dispose();
                if(!shade.Visible)shade.Show();
                Bounds=focus;if(!Visible)Show();
            }
            if(String.IsNullOrEmpty(text)){hint.Hide();return;}
            caption.Text=text;
            var size=TextRenderer.MeasureText(text,caption.Font);
            size.Width+=28;size.Height+=18;
            int x=Math.Max(monitor.Left+6,Math.Min(focus.Left,monitor.Right-size.Width-6));
            int y=focus.Top+(focus.Height-size.Height)/2;
            foreach(var point in new[]{new Point(focus.Right+10,y),new Point(x,focus.Bottom+10),
                new Point(x,focus.Top-size.Height-10),new Point(focus.Left-size.Width-10,y)}){
                var box=new Rectangle(point,size);
                if(monitor.Contains(box) && !guide.IntersectsWith(box)){
                    hint.Bounds=box;if(!hint.Visible)hint.Show();return;
                }
            }
            hint.Hide();
        }
        protected override void OnPaint(PaintEventArgs e){base.OnPaint(e);using(var p=new Pen(accent,3))e.Graphics.DrawRectangle(p,2,2,Width-4,Height-4);}
    }
}
