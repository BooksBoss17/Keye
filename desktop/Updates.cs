using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Release=UpdateProtocol.Release;

internal sealed class Updates : IDisposable {
    internal sealed class Options {
        public bool disabled {get;set;}
        public bool accelerator {get;set;}
        public string skip {get;set;}
        public long later {get;set;}
        public long last {get;set;}
        public string highest {get;set;}
        internal bool Due(long now){
            return !disabled && (now>=later || later-now>TimeSpan.TicksPerDay) &&
                (now<last || now-last>=TimeSpan.TicksPerDay);
        }
        internal bool Show(string v,bool manual,long now){
            return manual || (!disabled && v!=skip && (now>=later || later-now>TimeSpan.TicksPerDay));
        }
    }
    readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=65536};
    readonly string folder=UpdateProtocol.Folder;
    readonly string root=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    readonly Form owner;
    readonly Action<string> post;
    internal bool Installing {get;private set;}
    Options options;
    string current,stage="idle",notice="",source="";
    int percent;
    Release release;
    byte[] signed;
    CancellationTokenSource download;
    readonly CancellationTokenSource life=new CancellationTokenSource();
    bool busy,manual,disposed;
    long attempted;
    internal Updates(Form window,Action<string> send){
        owner=window;post=send;
        current=UpdateProtocol.AppVersion(root);
        options=Read();
    }
    Options Read(){
        try{
            var p=Path.Combine(folder,"preferences.json");
            if(File.Exists(p) && new FileInfo(p).Length<=4096)
                return json.Deserialize<Options>(File.ReadAllText(p))??new Options();
        }catch(Exception){}
        return new Options();
    }
    void Save(){UpdateProtocol.Store(Path.Combine(folder,"preferences.json"),Encoding.UTF8.GetBytes(json.Serialize(options)));}
    bool Installed(){
        return String.Equals(root,UpdateProtocol.InstallRoot(),StringComparison.OrdinalIgnoreCase)
            && File.Exists(Path.Combine(root,"setup","KeyeUpdate.exe"));
    }
    void Publish(bool show){
        if(disposed || owner.IsDisposed)return;
        post(json.Serialize(new {type="keye-update",current,stage,notice,source,percent,show,
           automatic=!options.disabled,acceleration=options.accelerator,
           version=release==null?"":release.version,notes=release==null?"":release.notes,
           bytes=release==null?0:release.bytes}));
    }
    void State(string value,string text,bool show=false){stage=value;notice=text;Publish(show);}
    internal static bool Newer(string local,string highest,string remote){
        var number=UpdateProtocol.Number(remote);
        if(!String.IsNullOrEmpty(highest) && number<UpdateProtocol.Number(highest))throw new InvalidDataException();
        return number>UpdateProtocol.Number(local);
    }
    void Check(bool force) {
        if(busy){if(force && stage=="checking")manual=true;Publish(force && stage=="downloading");return;}
        options=Read();
        if(!force && (!options.Due(DateTime.UtcNow.Ticks) || DateTime.UtcNow.Ticks-attempted<TimeSpan.TicksPerHour)){Publish(false);return;}
        manual=force;
        RunCheck();
    }
    async void RunCheck(){
        busy=true;
        try{
            using(UpdateProtocol.Lock(folder)){
                options=Read();
                if(!manual && !options.Due(DateTime.UtcNow.Ticks)){Publish(false);return;}
                attempted=DateTime.UtcNow.Ticks;
                release=null;signed=null;source="";
                State("checking","正在检查更新…");
                Release next=null;byte[] data=null;
                var token=life.Token;
                foreach(bool proxy in (options.accelerator?new[]{false,true}:new[]{false})){
                    try{
                        data=await Task.Run(()=>UpdateDownload.Manifest(proxy,token));
                        next=UpdateProtocol.Verify(data);
                        break;
                    }catch(Exception){if(proxy || !options.accelerator || disposed)throw;}
                }
                if(disposed)return;
                bool newer=Newer(current,options.highest,next.version);
                options.last=DateTime.UtcNow.Ticks;
                options.highest=next.version;
                Save();
                if(!newer){State("current","已是最新版本 "+current);return;}
                release=next;signed=data;
                State("available","发现新版本 "+next.version,options.Show(next.version,manual,DateTime.UtcNow.Ticks));
            }
        }catch(InvalidDataException){State("error","无法验证更新信息，已停止。");}
        catch(Exception){State("error","暂时无法检查更新，请稍后再试。");}
        finally{busy=false;}
    }
    async void Download(){
        busy=true;
        percent=0;source="";
        download=CancellationTokenSource.CreateLinkedTokenSource(life.Token);
        try{
            var token=download.Token;
            using(UpdateProtocol.Lock(folder)){
                options=Read();
                if(!Newer(current,options.highest,release.version))throw new InvalidDataException();
                State("downloading","正在下载…",true);
                var timer=Stopwatch.StartNew();
                var progress=new Progress<Tuple<long,bool>>(item=>{
                    if(stage!="downloading")return;
                    percent=(int)(100*item.Item1/release.bytes);
                    source=item.Item2?"GH-Proxy":"GitHub";
                    Publish(false);
                });
                await Task.Run(()=>UpdateDownload.Fetch(release,folder,options.accelerator,token,(n,proxy)=>{
                    if(n==0 || timer.ElapsedMilliseconds>=240){
                        timer.Restart();
                        ((IProgress<Tuple<long,bool>>)progress).Report(Tuple.Create(n,proxy));
                    }
                }));
                token.ThrowIfCancellationRequested();
                percent=100;
                State("ready","签名和安装包已验证。请先保存文稿并关闭其他可页窗口。",true);
            }
        }catch(InvalidDataException){State("failed","安装包校验失败，已阻止安装。请重新下载。");}
        catch(Exception){State("failed",download.IsCancellationRequested?"已暂停，稍后可继续下载。":"下载未完成，请检查网络和磁盘空间后重试。");}
        finally{busy=false;download.Dispose();download=null;}
    }
    internal void Handle(string action){
        if(disposed || Installing)return;
        try{
            if(action=="ready" || action=="auto" || action=="check"){
                if(!Installed())return;
                if(action=="ready" || (action=="auto" && (stage=="ready" || stage=="failed"))){Publish(false);return;}
                Check(action=="check");return;
            }
            if(action=="cancel"){if(download!=null)download.Cancel();return;}
            if(busy){Publish(false);return;}
            if(action=="enable" || action=="disable" || action=="proxy" || action=="direct" ||
                (release!=null && (action=="skip" || action=="later"))){
                using(UpdateProtocol.Lock(folder)){
                    options=Read();
                    if(action=="enable" || action=="disable")options.disabled=action=="disable";
                    if(action=="proxy" || action=="direct")options.accelerator=action=="proxy";
                    if(action=="skip")options.skip=release.version;
                    if(action=="later")options.later=DateTime.UtcNow.AddDays(1).Ticks;
                    Save();
                }
                if(action=="skip" || action=="later"){
                    release=null;signed=null;
                    State("idle",action=="skip"?"已跳过此版本，手动检查可再次查看。":"将在明天再次提醒。");
                }else Publish(false);
                return;
            }
            if(release==null || !Installed())return;
            if(action=="download" && (stage=="available" || stage=="failed"))Download();
            if(action=="install" && stage=="ready"){
                if(MessageBox.Show(owner,"可页将关闭当前窗口，安装 "+release.version+" 并重新打开。请先保存文稿并关闭其他可页窗口。",
                    "安装更新",MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
                Installing=true;
                State("installing","正在等待可页安全退出…");
                owner.Close();
            }
        }catch(Exception){options=Read();State("error","操作未完成，请确认没有其他窗口在更新后重试。");}
    }
    internal void Deferred(){
        Installing=false;
        State("ready","当前窗口还有未完成的操作，完成后请再试。",true);
    }
    internal bool StartInstaller(){
        try{
            using(UpdateProtocol.Lock(folder)){
                if(!Installed() || !Newer(current,Read().highest,release.version))throw new InvalidDataException();
                var dir=Path.Combine(folder,"run-"+Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                var exe=Path.Combine(dir,"KeyeUpdate.exe");
                var original=Path.Combine(root,"setup","KeyeUpdate.exe");
                File.Copy(original,exe);
                var manifest=Path.Combine(dir,"update.json");
                UpdateProtocol.Store(manifest,signed);
                if(UpdateProtocol.HashFile(exe)!=UpdateProtocol.HashFile(original))throw new InvalidDataException();
                using(Process.Start(new ProcessStartInfo(exe,Process.GetCurrentProcess().Id+" "+release.sha256){
                    WorkingDirectory=dir,UseShellExecute=false})){}
            }
            return true;
        }catch(Exception){Deferred();return false;}
    }
    public void Dispose(){
        disposed=true;life.Cancel();life.Dispose();
    }
}
