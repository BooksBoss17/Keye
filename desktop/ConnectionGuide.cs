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
        public string target {get;set;} public bool register {get;set;}
    }
    public sealed class Host {public string name {get;set;} public Step[] steps {get;set;}}
    readonly Host guide;
    readonly string host;
    readonly Label position=new Label(), heading=new Label(), body=new Label(), status=new Label();
    readonly Button register=new Button(), previous=new Button(), next=new Button();
    readonly Timer timer=new Timer {Interval=800};
    readonly Outline outline=new Outline();
    int index; bool querying, registering, sawService;
    string service="";
    static readonly Color accent=Color.FromArgb(36,99,206);
    static readonly string root=AppDomain.CurrentDomain.BaseDirectory;

    internal static bool Supported(string host){return host=="codex" || host=="dsh" || host=="workbuddy" || host=="claude";}
    internal static void Launch(string host){
        if(!Supported(host))throw new ArgumentException("未知的 Agent 软件");
        Process.Start(new ProcessStartInfo(Path.Combine(root,"Keye.exe"),"--guide "+host){UseShellExecute=false});
    }
    internal static void Dismiss(string host){
        System.Threading.EventWaitHandle close;
        if(System.Threading.EventWaitHandle.TryOpenExisting(@"Local\KeyeGuideClose-"+host,out close)){
            using(close)close.Set();
        }
    }
    internal static void ShowFor(string host){
        if(!Supported(host))throw new ArgumentException("未知的 Agent 软件");
        bool first;
        using(var single=new System.Threading.Mutex(true,@"Local\KeyeGuide-"+host,out first))
        using(var close=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\KeyeGuideClose-"+host))
        using(var again=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\KeyeGuideShow-"+host)){
            if(!first){again.Set();return;}
            using(var form=new ConnectionGuide(host))
            using(var wake=new Timer {Interval=250}){
                wake.Tick+=delegate {
                    if(close.WaitOne(0)){form.Close();return;}
                    if(again.WaitOne(0)){form.WindowState=FormWindowState.Normal;form.Show();form.Activate();}
                };
                wake.Start();Application.Run(form);
            }
        }
    }
    ConnectionGuide(string host){
        this.host=host;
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
        ClientSize=new Size(px(438),px(324));FormBorderStyle=FormBorderStyle.FixedDialog;StartPosition=FormStartPosition.Manual;
        var grid=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=1,RowCount=6,Padding=new Padding(px(16),px(12),px(16),px(12))};
        foreach(int height in new[]{24,37,0,37,28,38})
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
        grid.Controls.Add(register,0,3);grid.Controls.Add(status,0,4);
        var actions=new FlowLayoutPanel{Dock=DockStyle.Fill,FlowDirection=FlowDirection.RightToLeft,WrapContents=false};
        var close=new Button{Text="退出引导",AutoSize=true};close.Click+=delegate{Close();};CancelButton=close;
        previous.Text="上一步";previous.Click+=delegate{MoveStep(-1);};
        next.Click+=delegate{if(index+1<guide.steps.Length)MoveStep(1);else Close();};
        foreach(var b in new[]{next,previous,close}){b.AutoSize=true;b.MinimumSize=new Size(px(62),px(27));actions.Controls.Add(b);}
        foreach(var button in new[]{next,previous,close,register}){
            button.Margin=new Padding(px(2),0,px(2),0);
            button.AutoSize=false;
            button.Height=px(29);
            bool primary=button==next;
            button.FlatStyle=FlatStyle.Flat;
            button.BackColor=primary?accent:Color.White;
            button.ForeColor=primary?Color.White:ForeColor;
            button.FlatAppearance.BorderColor=primary?accent:Color.FromArgb(186,202,220);
            button.FlatAppearance.MouseOverBackColor=primary?Color.FromArgb(25,79,174):Color.FromArgb(238,245,255);
        }
        register.Width=px(208);register.Height=px(30);
        previous.Width=px(72);close.Width=px(84);next.Width=px(100);
        grid.Controls.Add(actions,0,5);Controls.Add(grid);
        Shown+=async delegate{
            var area=Screen.FromPoint(Cursor.Position).WorkingArea;
            Location=new Point(Math.Max(area.Left,area.Right-Width-18),Math.Max(area.Top,area.Bottom-Height-18));
            MoveStep(0);timer.Start();
            if(host=="workbuddy" || host=="codex")await Prepare(true);
        };
        timer.Tick+=async delegate {await Highlight();};
        FormClosed+=delegate{timer.Dispose();outline.Dispose();};
    }
    void MoveStep(int delta){
        index+=delta;var step=guide.steps[index];
        position.Text=guide.name+"   "+(index+1)+" / "+guide.steps.Length;
        heading.Text=step.title;body.Text=step.text.Replace("{service}",service.Length>0?service:"classpage");
        status.Text="";register.Visible=step.register;
        if(step.register)register.Text="登记可页 MCP";
        previous.Enabled=index>0;next.Text=index+1==guide.steps.Length?"完成":"下一步";outline.Hide();
        if(host=="codex" && index==0){
            register.Visible=service.Length==0;
            if(service.Length>0){
                heading.Text="检查 Codex 的 MCP 服务";
                body.Text="在 Codex「设置」中查看 MCP 服务器，确认 "+service+" 已启用。若已看到配对授权提示，请直接看下一步。";
                status.Text="已登记可页服务 classpage。";
            }
        }
        if(host=="workbuddy"){
            register.Visible=index==0;
            register.Text=service.Length>0?"打开连接器":"登记并打开 WorkBuddy";
            next.Enabled=service.Length>0 && !registering;
            if(index==0){
                next.Text="已看到服务";
                if(service.Length==0)body.Text="请先登记本机可页服务。登记完成后再到 WorkBuddy 的「自定义连接器」中确认。";
                status.Text=service.Length>0?"已登记 "+service:"尚未确认登记";
            }
        }
    }
    void OpenConnectors(){
        try{Process.Start(new ProcessStartInfo("workbuddy://connectors"){UseShellExecute=true});}
        catch(Exception){status.Text="请打开 WorkBuddy → 发现 → 插件 → 我的 → 添加 → 自定义连接器。";}
    }
    async Task Prepare(bool inspect){
        if(registering)return;
        registering=true;register.Enabled=false;status.Text=inspect?"正在检查 "+guide.name+" 登记…":"正在登记…";int origin=index;
        try{
            var info=new ProcessStartInfo(Path.Combine(root,"runtime","python.exe"),
                "-B -X utf8 \""+Path.Combine(root,"setup","agents.py")+"\" "+(inspect?"status ":"connect ")+host)
                {UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=root,RedirectStandardOutput=true};
            string result="";
            int exit=await Task.Run(()=>{using(var p=Process.Start(info)){result=p.StandardOutput.ReadToEnd().Trim();p.WaitForExit();return p.ExitCode;}});
            if(IsDisposed)return;
            if(host=="workbuddy" || host=="codex"){
                service=exit==0 && result=="classpage"?result:"";
                MoveStep(0);
                if(service.Length==0 && !inspect && index==origin)status.Text="登记失败。请检查现有同名服务或配置文件，再重试。";
                return;
            }
            if(!IsDisposed && index==origin)status.Text=exit==0?"已检查登记，请继续在宿主中核对。":"登记未完成，请检查现有 MCP 配置。";
        }catch(Exception){if(!IsDisposed && index==origin)status.Text="未能登记，请在编辑器中查看本机 MCP 配置。";}
        finally{registering=false;if(!IsDisposed){register.Enabled=true;if(host=="workbuddy")next.Enabled=service.Length>0;}}
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
    static Rectangle Target(IntPtr window,string name,string serviceName,out bool manager,out bool listed,out bool editor){
        editor=false;
        manager=false;listed=false;
        try{
            var uia=(IUIAutomation)new CUIAutomation8();
            var limits=(IUIAutomation2)uia;limits.ConnectionTimeout=1500;limits.TransactionTimeout=2200;
            var cache=uia.CreateCacheRequest();
            foreach(int prop in new[]{30005,30001,30022,30003})cache.AddProperty(prop);
            var condition=uia.CreateOrCondition(uia.CreatePropertyCondition(30003,50000),uia.CreatePropertyCondition(30003,50020));
            if(name=="Codex MCP"){
                condition=uia.CreateOrCondition(condition,uia.CreatePropertyCondition(30003,50019));
                condition=uia.CreateOrCondition(condition,uia.CreatePropertyCondition(30003,50011));
                condition=uia.CreateOrCondition(condition,uia.CreatePropertyCondition(30003,50007));
            }
            var items=uia.ElementFromHandle(window).FindAllBuildCache(TreeScope.TreeScope_Descendants,condition,cache);
            var visible=new Dictionary<string,List<Rectangle>>();
            var wanted=new HashSet<string>{name,serviceName,"添加 MCP","我的 MCP","MCP 服务管理","信任",
                "Reload","Reload servers","重新加载服务器","连接器","允许一次","studio_session_pair","MCP"};
            wanted.UnionWith(new[]{"MCP Hub","暂无 MCP 服务器","返回 MCP 列表"});
            if(name=="Codex MCP")wanted.UnionWith(new[]{"MCP 服务器","MCP servers","MCP Servers","设置","Settings"});
            var order=new List<string>();
            var trust=new List<Rectangle>();
            for(int i=0;i<items.Length;i++){
                var el=items.GetElement(i);string label=(el.CachedName??"").Trim();
                if(label.StartsWith("我的 MCP(") || label.StartsWith("我的 MCP（"))label="我的 MCP";
                if(label.EndsWith("__studio_session_pair"))label="studio_session_pair";
                if(el.CachedIsOffscreen!=0 || label.Length==0)continue;
                if(name=="Codex MCP" && el.CachedControlType==50020 && label!=serviceName)continue;
                var r=el.CachedBoundingRectangle;
                if(r.right<=r.left || r.bottom<=r.top)continue;
                var box=Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom);
                if(label=="信任" && TrustRow(order,serviceName))trust.Add(box);
                order.Add(label);
                if(!wanted.Contains(label))continue;
                if(!visible.ContainsKey(label))visible[label]=new List<Rectangle>();
                visible[label].Add(box);
            }
            if(name=="Codex MCP")return CodexTarget(visible,serviceName);
            if(name=="Connectors" || name=="Allow once"){
                var actions=visible.ContainsKey("studio_session_pair")
                    ?new[]{"Allow once","允许一次","studio_session_pair"}
                    :new[]{"Reload servers","重新加载服务器","Reload","Connectors","连接器"};
                name=actions.FirstOrDefault(visible.ContainsKey);
                if(name==null)return Rectangle.Empty;
            }
            editor=visible.ContainsKey("返回 MCP 列表");
            manager=editor || (visible.ContainsKey("添加 MCP") && (visible.ContainsKey("我的 MCP") || visible.ContainsKey("MCP 服务管理") || visible.ContainsKey("MCP Hub") || visible.ContainsKey("暂无 MCP 服务器")));
            if(editor)return Rectangle.Empty;
            listed=manager && serviceName.Length>0 && visible.ContainsKey(serviceName);
            if(manager){
                if(!listed){
                    // Pick only the top Add button, not the duplicate empty-state button.
                    var add=visible["添加 MCP"].OrderBy(r=>r.Top).First();
                    return Rectangle.Inflate(add,4,3);
                }
                name=serviceName;
                var labels=visible[serviceName];
                if(labels.Any(r=>!r.IntersectsWith(labels[0])))return Rectangle.Empty;
                var matches=trust.Where(b=>b.Left>=labels[0].Right && b.Top>=labels[0].Top &&
                    b.Top-labels[0].Bottom<=labels[0].Height*4).ToList();
                if(matches.Count==1)return Rectangle.Inflate(matches[0],4,3);
            }
            if(!visible.ContainsKey(name) || (name=="信任" && !listed))return Rectangle.Empty;
            var candidates=visible[name].AsEnumerable();
            var boxes=candidates.OrderBy(r=>r.Width*r.Height).ToList();
            if(boxes.Count==0 || boxes.Any(r=>!r.IntersectsWith(boxes[0])))return Rectangle.Empty;
            return Rectangle.Inflate(boxes[0],4,3);
        }catch(COMException){return Rectangle.Empty;}
        catch(InvalidCastException){return Rectangle.Empty;}
    }
    // Only consider a service label together with a visible MCP navigation control.
    internal static Rectangle CodexTarget(Dictionary<string,List<Rectangle>> visible,string serviceName){
        var mcp=new[]{"MCP 服务器","MCP servers","MCP Servers","MCP"}.FirstOrDefault(visible.ContainsKey);
        var name=mcp==null?new[]{"设置","Settings"}.FirstOrDefault(visible.ContainsKey):
            (!String.IsNullOrEmpty(serviceName) && visible.ContainsKey(serviceName)?serviceName:mcp);
        if(name==null)return Rectangle.Empty;
        var boxes=visible[name];
        if(boxes.Count!=1)return Rectangle.Empty;
        return Rectangle.Inflate(boxes[0],4,3);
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
    async Task Highlight(){
        string target=guide.steps[index].target;IntPtr window=GetForegroundWindow();int pid;
        GetWindowThreadProcessId(window,out pid);
        if(String.IsNullOrEmpty(target) || window==IntPtr.Zero || window==Handle || (host=="workbuddy" && service.Length==0)){outline.Hide();return;}
        try{using(var process=Process.GetProcessById(pid)){
            string wanted=host=="workbuddy"?"WorkBuddy-app":host=="claude"?"claude":host=="codex"?"Codex":"DeepSeek Harness";
            if(!String.Equals(process.ProcessName,wanted,StringComparison.OrdinalIgnoreCase)){outline.Hide();return;}
        }}catch(ArgumentException){outline.Hide();return;}
        if(querying)return;querying=true;
        try{
            bool manager=false,listed=false,editor=false;
            var bounds=await Task.Run(()=>Target(window,target,service,out manager,out listed,out editor));
            if(IsDisposed)return;
            if(GetForegroundWindow()!=window || guide.steps[index].target!=target){outline.Hide();return;}
            if(!registering && service.Length>0 && manager){
                if(listed && !sawService && index==0)MoveStep(1);
                if(!listed && index==1)MoveStep(-1);
                sawService=listed;
                next.Enabled=listed;
                if(!listed){
                    heading.Text=editor?"重新保存已有配置":"刷新 WorkBuddy 列表";
                    body.Text=editor?"确认配置中已有 "+service+"。按 Ctrl + End，在末尾加一个空格，点「保存」，再点「返回 MCP 列表」。没有这一项时请取消，回到可页重新登记。"
                        :"还没看到 "+service+"？点右上角「添加 MCP」检查已有配置，无需再添加一份。也可以先保存工作，完全退出再重开 WorkBuddy。";
                }
                status.Text=listed?"已找到 "+service+"，请核对服务来源。":"已登记，等待 WorkBuddy 载入服务。";
            }else if(!registering && service.Length>0){
                if(index==0 && heading.Text!=guide.steps[0].title)MoveStep(0);
                next.Enabled=true;
            }
            if(bounds.IsEmpty){outline.Hide();return;}
            outline.Bounds=bounds;if(!outline.Visible)outline.Show();
        }catch(InvalidOperationException){if(!IsDisposed)outline.Hide();}
        finally{querying=false;}
    }
    sealed class Outline:Form {
        public Outline(){FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;BackColor=Color.Magenta;TransparencyKey=BackColor;StartPosition=FormStartPosition.Manual;}
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {get{var c=base.CreateParams;c.ExStyle|=0x08000000|0x20|0x80;return c;}}
        protected override void OnPaint(PaintEventArgs e){base.OnPaint(e);using(var p=new Pen(accent,3))e.Graphics.DrawRectangle(p,2,2,Width-4,Height-4);}
    }
}
