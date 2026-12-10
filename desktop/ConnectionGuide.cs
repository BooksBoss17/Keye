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

    internal static bool Supported(string host){return host=="codex" || host=="dsh" || host=="workbuddy";}
    internal static void Launch(string host){
        if(!Supported(host))throw new ArgumentException("未知的 Agent 软件");
        Process.Start(new ProcessStartInfo(Path.Combine(root,"Keye.exe"),"--guide "+host){UseShellExecute=false});
    }
    internal static void ShowFor(string host){
        if(!Supported(host))throw new ArgumentException("未知的 Agent 软件");
        bool first;
        using(var single=new System.Threading.Mutex(true,@"Local\KeyeGuide-"+host,out first))
        using(var again=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.AutoReset,@"Local\KeyeGuideShow-"+host)){
            if(!first){again.Set();return;}
            using(var form=new ConnectionGuide(host))
            using(var wake=new Timer {Interval=250}){
                wake.Tick+=delegate {if(again.WaitOne(0)){form.WindowState=FormWindowState.Normal;form.Show();form.Activate();}};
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
        ClientSize=new Size(px(425),px(298));FormBorderStyle=FormBorderStyle.FixedDialog;StartPosition=FormStartPosition.Manual;
        var grid=new TableLayoutPanel{Dock=DockStyle.Fill,ColumnCount=1,RowCount=6,Padding=new Padding(px(16),px(12),px(16),px(12))};
        foreach(int height in new[]{24,37,0,37,28,38})
            grid.RowStyles.Add(height==0?new RowStyle(SizeType.Percent,100):new RowStyle(SizeType.Absolute,px(height)));
        position.ForeColor=accent;heading.Font=new Font(Font.FontFamily,14,FontStyle.Bold);status.ForeColor=accent;
        foreach(var label in new[]{position,heading,body,status}){label.Dock=DockStyle.Fill;label.TextAlign=ContentAlignment.MiddleLeft;}
        grid.Controls.Add(position,0,0);grid.Controls.Add(heading,0,1);grid.Controls.Add(body,0,2);
        register.Text="登记可页 MCP";register.AutoSize=true;register.Anchor=AnchorStyles.Left;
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
            bool primary=button==next;
            button.FlatStyle=FlatStyle.Flat;
            button.BackColor=primary?accent:Color.White;
            button.ForeColor=primary?Color.White:ForeColor;
            button.FlatAppearance.BorderColor=primary?accent:Color.FromArgb(186,202,220);
            button.FlatAppearance.MouseOverBackColor=primary?Color.FromArgb(25,79,174):Color.FromArgb(238,245,255);
        }
        grid.Controls.Add(actions,0,5);Controls.Add(grid);
        Shown+=async delegate{
            var area=Screen.FromPoint(Cursor.Position).WorkingArea;
            Location=new Point(Math.Max(area.Left,area.Right-Width-18),Math.Max(area.Top,area.Bottom-Height-18));
            MoveStep(0);if(host=="workbuddy"){timer.Start();await Prepare(true);}
        };
        timer.Tick+=async delegate {await Highlight();};
        FormClosed+=delegate{timer.Dispose();outline.Dispose();};
    }
    void MoveStep(int delta){
        index+=delta;var step=guide.steps[index];
        position.Text=guide.name+"   "+(index+1)+" / "+guide.steps.Length;
        heading.Text=step.title;body.Text=step.text.Replace("{service}",service.Length>0?service:"classpage");
        status.Text="";register.Visible=step.register;
        previous.Enabled=index>0;next.Text=index+1==guide.steps.Length?"完成":"下一步";outline.Hide();
        if(host=="workbuddy"){
            register.Visible=index==0;
            register.Text=service.Length>0?"打开连接器":"登记并打开 WorkBuddy";
            next.Enabled=service.Length>0 && !registering;
            if(index==0){
                next.Text="已看到服务，下一步";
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
        registering=true;register.Enabled=false;status.Text=inspect?"正在读取 WorkBuddy 登记…":"正在登记…";int origin=index;
        try{
            var info=new ProcessStartInfo(Path.Combine(root,"runtime","python.exe"),
                "-B -X utf8 \""+Path.Combine(root,"setup","agents.py")+"\" "+(inspect?"status ":"connect ")+host)
                {UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=root,RedirectStandardOutput=true};
            string result="";
            int exit=await Task.Run(()=>{using(var p=Process.Start(info)){result=p.StandardOutput.ReadToEnd().Trim();p.WaitForExit();return p.ExitCode;}});
            if(IsDisposed)return;
            if(host=="workbuddy"){
                service=exit==0 && (result=="classpage" || result=="education-knowledge-base")?result:"";
                MoveStep(0);
                if(service.Length==0 && !inspect)status.Text="登记失败。请检查现有同名服务或配置文件，再重试。";
                return;
            }
            if(!IsDisposed && index==origin)status.Text=exit==0?"已检查登记，请继续在宿主中核对。":"登记未完成，请检查现有 MCP 配置。";
        }catch(Exception){if(!IsDisposed && index==origin)status.Text="未能登记，请在编辑器中查看本机 MCP 配置。";}
        finally{registering=false;if(!IsDisposed){register.Enabled=true;if(host=="workbuddy")next.Enabled=service.Length>0;}}
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
    static Rectangle Target(IntPtr window,string name,string serviceName,out bool manager,out bool listed){
        manager=false;listed=false;
        try{
            var uia=(IUIAutomation)new CUIAutomation8();
            var limits=(IUIAutomation2)uia;limits.ConnectionTimeout=1500;limits.TransactionTimeout=2200;
            var cache=uia.CreateCacheRequest();
            foreach(int prop in new[]{30005,30001,30022})cache.AddProperty(prop); // Name, bounds, offscreen.
            var condition=uia.CreateOrCondition(uia.CreatePropertyCondition(30003,50000),uia.CreatePropertyCondition(30003,50020));
            var items=uia.ElementFromHandle(window).FindAllBuildCache(TreeScope.TreeScope_Descendants,condition,cache);
            var visible=new Dictionary<string,List<Rectangle>>();
            var wanted=new HashSet<string>{name,serviceName,"添加 MCP","我的 MCP","信任"};
            for(int i=0;i<items.Length;i++){
                var el=items.GetElement(i);string label=el.CachedName;
                if(!wanted.Contains(label) || el.CachedIsOffscreen!=0)continue;
                var r=el.CachedBoundingRectangle;
                if(r.right<=r.left || r.bottom<=r.top)continue;
                if(!visible.ContainsKey(label))visible[label]=new List<Rectangle>();
                visible[label].Add(Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom));
            }
            manager=visible.ContainsKey("添加 MCP") && visible.ContainsKey("我的 MCP");
            listed=manager && serviceName.Length>0 && visible.ContainsKey(serviceName);
            if(manager)name=listed?"信任":"添加 MCP";
            if(!visible.ContainsKey(name) || (name=="信任" && !listed))return Rectangle.Empty;
            var candidates=visible[name].AsEnumerable();
            if(name=="信任")candidates=candidates.Where(b=>visible[serviceName].Any(
                r=>b.Top>=r.Top-r.Height && b.Top-r.Bottom<=r.Height*4));
            var boxes=candidates.OrderBy(r=>r.Width*r.Height).ToList();
            if(boxes.Count==0 || boxes.Any(r=>!r.IntersectsWith(boxes[0])))return Rectangle.Empty;
            return Rectangle.Inflate(boxes[0],4,3);
        }catch(COMException){return Rectangle.Empty;}
        catch(InvalidCastException){return Rectangle.Empty;}
    }
    async Task Highlight(){
        string target=guide.steps[index].target;IntPtr window=GetForegroundWindow();int pid;
        GetWindowThreadProcessId(window,out pid);
        if(String.IsNullOrEmpty(target) || window==IntPtr.Zero || window==Handle){outline.Hide();return;}
        try{using(var process=Process.GetProcessById(pid)){
            if(!String.Equals(process.ProcessName,"WorkBuddy-app",StringComparison.OrdinalIgnoreCase)){outline.Hide();return;}
        }}catch(ArgumentException){outline.Hide();return;}
        if(querying)return;querying=true;
        try{
            bool manager=false,listed=false;
            var bounds=await Task.Run(()=>Target(window,target,service,out manager,out listed));
            if(IsDisposed)return;
            if(GetForegroundWindow()!=window || guide.steps[index].target!=target){outline.Hide();return;}
            if(!registering && service.Length>0 && manager){
                if(listed && !sawService && index==0)MoveStep(1);
                if(!listed && index==1)MoveStep(-1);
                sawService=listed;
                next.Enabled=listed;
                status.Text=listed?"WorkBuddy 列表中已找到 "+service:"已写入配置，WorkBuddy 的列表尚未载入。";
            }else if(!registering && service.Length>0)next.Enabled=true;
            if(bounds.IsEmpty){outline.Hide();return;}
            outline.Bounds=bounds;if(!outline.Visible)outline.Show();
        }finally{querying=false;}
    }
    sealed class Outline:Form {
        public Outline(){FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;BackColor=Color.Magenta;TransparencyKey=BackColor;StartPosition=FormStartPosition.Manual;}
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {get{var c=base.CreateParams;c.ExStyle|=0x08000000|0x20|0x80;return c;}}
        protected override void OnPaint(PaintEventArgs e){base.OnPaint(e);using(var p=new Pen(accent,3))e.Graphics.DrawRectangle(p,2,2,Width-4,Height-4);}
    }
}
