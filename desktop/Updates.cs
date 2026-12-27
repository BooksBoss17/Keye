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
        public int intervalMinutes {get;set;}
        public bool autoDownload {get;set;}
        public bool accelerator {get;set;}
        public string paused {get;set;}
        public string skip {get;set;}
        public string laterVersion {get;set;}
        public long later {get;set;}
        public long last {get;set;}
        public string highest {get;set;}

        internal static bool ValidInterval(int minutes) {
            return minutes==0 || minutes==15 || minutes==30 || minutes==60 ||
                   minutes==120 || minutes==240 || minutes==480 || minutes==720 || minutes==1440;
        }

        internal bool Enabled(bool startup) {
            return startup ? !disabled : intervalMinutes>0 && ValidInterval(intervalMinutes);
        }

        internal bool Show(string v,bool manual,long now) {
            return manual || (v!=skip && (laterVersion!=null && laterVersion!=v ||
                                           now>=later || later-now>TimeSpan.TicksPerDay));
        }

        internal bool FetchAutomatically(string version) {
            return autoDownload && version!=paused && Show(version,false,DateTime.UtcNow.Ticks);
        }
    }

    readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=65536};
    readonly string folder=UpdateProtocol.Folder;
    readonly string root=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    readonly Func<Form> owner;
    readonly Action install;
    readonly Action<string> post;
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
    internal bool Installing {get;private set;}
    Options options;
    string current,stage="idle",notice="",source="";
    int percent;
    Release release;
    byte[] signed;
    CancellationTokenSource download;
    readonly CancellationTokenSource life=new CancellationTokenSource();
    bool busy,manual,disposed,started,initial,confirming;
    internal Updates(Func<Form> window,Action<string> send,Action requestInstall){
        owner=window;post=send;install=requestInstall;
        current=UpdateProtocol.AppVersion(root);
        options=Read();
        timer.Tick+=Tick;
    }
    Options Read(){
        try{
            var p=Path.Combine(folder,"preferences.json");
            if(File.Exists(p) && new FileInfo(p).Length<=4096){
                var value=json.Deserialize<Options>(File.ReadAllText(p)) ?? new Options();
                if(!Options.ValidInterval(value.intervalMinutes))value.intervalMinutes=0;
                return value;
            }
        }catch(Exception){}
        return new Options();
    }
    void Save(){UpdateProtocol.Store(Path.Combine(folder,"preferences.json"),Encoding.UTF8.GetBytes(json.Serialize(options)));}
    internal bool Installed(){
        return String.Equals(root,UpdateProtocol.InstallRoot(),StringComparison.OrdinalIgnoreCase)
            && File.Exists(Path.Combine(root,"setup","KeyeUpdate.exe"));
    }
    // A process-owned timer also works with no windows. Navigating home or
    // launching another window cannot start a second check or download.
    internal void Start(){
        if(started || disposed || !Installed())return;
        started=true;
        initial=options.Enabled(true);
        timer.Interval=3500;
        if(initial)timer.Start();else Schedule();
    }
    void Schedule(){
        timer.Stop();
        if(!started || disposed)return;
        if(initial && options.Enabled(true)){
            timer.Interval=3500;
        }else{
            initial=false;
            if(!options.Enabled(false))return;
            timer.Interval=checked(options.intervalMinutes*60000);
        }
        timer.Start();
    }
    void Tick(object sender,EventArgs e){
        bool startup=initial;
        initial=false;
        Schedule();
        if(!Installing && !confirming && !disposed && options.Enabled(startup)) Check(false);
    }
    internal string TrayText {
        get {
            if(stage=="downloading")return "可页 · 正在下载 "+release.version+" · "+percent+"%";
            if(stage=="ready")return "可页 · "+release.version+" 已下载，打开主页安装";
            if(stage=="available")return "可页 · 发现新版 "+release.version+"，打开主页更新";
            if(stage=="checking")return "可页 · 正在检查更新";
            if(stage=="installing")return "可页 · 正在准备更新";
            return String.IsNullOrEmpty(notice) ? "可页" : "可页 · "+notice;
        }
    }
    internal string Snapshot(bool explicitCheck=false){
        return json.Serialize(new {type="keye-update",current,stage,notice,source,percent,
            manual=explicitCheck,automatic=!options.disabled,interval=options.intervalMinutes,
            autoDownload=options.autoDownload,acceleration=options.accelerator,
            version=release==null?"":release.version,notes=release==null?"":release.notes,
            bytes=release==null?0:release.bytes});
    }
    void Publish(bool explicitCheck=false){
        if(!disposed)post(Snapshot(explicitCheck));
    }
    void State(string value,string text,bool explicitCheck=false){stage=value;notice=text;Publish(explicitCheck);}
    internal static bool Newer(string local,string highest,string remote){
        var number=UpdateProtocol.Number(remote);
        if(!String.IsNullOrEmpty(highest) && number<UpdateProtocol.Number(highest))throw new InvalidDataException();
        return number>UpdateProtocol.Number(local);
    }

    void Check(bool force) {
        if(busy){
            if(force && stage=="checking")manual=true;
            Publish(force);
            return;
        }
        if(force && initial){initial=false;Schedule();}
        manual=force;
        RunCheck();
    }

    async void RunCheck(byte[] replacement=null,bool allowDownload=true){
        busy=true;
        var previous=stage;
        bool autoStart=false;
        try{
            if(finishing!=null && !finishing.IsCompleted){
                State("checking","正在完成上次更新…",manual);
                await finishing;
                if(disposed)return;
            }
            using(UpdateProtocol.Lock(folder)){
                options=Read();
                State("checking","正在检查更新…",manual);
                var token=life.Token;
                var selected=await Task.Run(()=>replacement==null
                    ? UpdateDownload.Resolve(options.accelerator,current,options.highest,token,UpdateDownload.Manifest)
                    : Tuple.Create(UpdateProtocol.Verify(replacement),replacement));
                var next=selected.Item1;
                var data=selected.Item2;
                if(disposed)return;
                bool newer=Newer(current,options.highest,next.version);
                options.last=DateTime.UtcNow.Ticks;
                options.highest=next.version;
                Save();
                if(!newer || !options.Show(next.version,manual,options.last)){
                    release=null;signed=null;percent=0;source="";
                    if(!newer)State("current","已是最新版本 "+current,manual);
                    else State("idle",next.version==options.skip?"已跳过此版本，手动检查可再次查看。":"已暂缓提醒。");
                    return;
                }
                bool same=release!=null && release.sha256==next.sha256 && release.version==next.version;
                if(!same){percent=0;source="";}
                release=next;signed=data;
                bool cached=false;
                var package=UpdateDownload.PackagePath(folder,release);
                if(File.Exists(package)){
                    // Re-open a verified download after restarting without silently
                    // starting a replacement transfer if the cache is damaged.
                    cached=await Task.Run(delegate {
                        try {
                            using(var input=File.OpenRead(package))UpdateProtocol.CheckPackage(input,next);
                            UpdateCdn.Completed(folder,next);
                            return true;
                        } catch(IOException){return false;}
                          catch(InvalidDataException){return false;}
                          catch(UnauthorizedAccessException){return false;}
                    });
                    if(disposed)return;
                }
                if(cached){
                    percent=100;
                    State("ready","更新已下载并验证，安装时将重启可页。",manual);
                }else{
                    autoStart=allowDownload && options.FetchAutomatically(next.version);
                    State(options.paused==next.version?"paused":"available",
                          options.paused==next.version?"已暂停，可继续下载。":"发现新版本 "+next.version,manual);
                }
            }
        }catch(InvalidDataException){CheckFailed(previous,"无法验证更新信息，已停止。");}
        catch(Exception){CheckFailed(previous,"暂时无法检查更新，请稍后再试。");}
        finally{busy=false;manual=false;FinishIfIdle();}
        // Permit one verified release change per check. Never loop on a moving feed.
        if(autoStart && !disposed && !Installing)Download(true,replacement==null);
    }

    void CheckFailed(string previous,string message){
        // A transient check failure must not invalidate a verified download.
        State(release!=null && (previous=="ready" || previous=="available" || previous=="paused" || previous=="failed")
              ? previous : "error", message, manual);
    }
    async void Download(bool automatic=false,bool allowRefresh=true){
        if(disposed || busy || release==null || !Installed())return;
        busy=true;percent=0;source="";
        download=CancellationTokenSource.CreateLinkedTokenSource(life.Token);
        var currentDownload=download;
        byte[] refresh=null;
        try{
            var token=download.Token;
            if(finishing!=null && !finishing.IsCompleted)await finishing;
            token.ThrowIfCancellationRequested();
            using(UpdateProtocol.Lock(folder)){
                options=Read();
                if(!Newer(current,options.highest,release.version))throw new InvalidDataException();
                if(options.paused==release.version){options.paused=null;Save();}
                State("downloading","正在后台下载更新…");
                var clock=Stopwatch.StartNew();
                var progress=new Progress<Tuple<long,string>>(item=>{
                    if(disposed || download!=currentDownload || stage!="downloading")return;
                    percent=(int)Math.Min(99,100*item.Item1/release.bytes);
                    source=item.Item2;
                    Publish();
                });
                string reportedSource=null;
                await Task.Run(()=>UpdateDownload.FetchUpdate(release,folder,options.accelerator,automatic,token,(n,route)=>{
                    if(route!=reportedSource || n==0 || clock.ElapsedMilliseconds>=240){
                        reportedSource=route;
                        clock.Restart();
                        ((IProgress<Tuple<long,string>>)progress).Report(Tuple.Create(n,route));
                    }
                }));
                token.ThrowIfCancellationRequested();
                percent=100;
                State("ready","签名和安装包已验证，确认安装后将重启可页。");
            }
        }catch(UpdateDownload.ReleaseChangedException changed){
            if(!disposed && !download.IsCancellationRequested)refresh=changed.Signed;
            if(refresh!=null)State("checking","官网已换版，正在重新检查更新…");
            else State("failed","官网版本已变化，请稍后重新检查更新。");
        }catch(InvalidDataException){State("failed","安装包校验失败，已阻止安装。请重新下载。");}
        catch(Exception){
            if(download.IsCancellationRequested){
                if(!disposed){
                    options.paused=release.version;
                    try{Save();}catch(IOException){}catch(UnauthorizedAccessException){}
                    State("paused","已暂停，可继续下载。");
                }
            }else State("failed","下载未完成，请检查网络和磁盘空间后重试。");
        }
        finally{busy=false;download.Dispose();download=null;FinishIfIdle();}
        // A second rotation advances the signed high-water mark but does not
        // immediately start yet another download.
        if(refresh!=null && !disposed){manual=!automatic;RunCheck(refresh,allowRefresh);}
    }

    internal async void Handle(string action){
        if(disposed || Installing || confirming)return;
        try{
            if(action=="ready"){if(Installed())Publish();return;}
            if(action=="check"){
                if(Installed())Check(true);
                return;
            }
            if(action=="cancel"){if(download!=null)download.Cancel();return;}
            if(busy){Publish();return;}
            if(finishing!=null && !finishing.IsCompleted){
                await finishing;
                if(disposed || Installing || confirming || busy){Publish();return;}
            }
            int minutes=0;
            bool interval=action.StartsWith("interval:",StringComparison.Ordinal)
                && int.TryParse(action.Substring(9),out minutes) && Options.ValidInterval(minutes);
            if(interval || action=="enable" || action=="disable" || action=="proxy" || action=="direct" ||
               action=="auto-download" || action=="ask-download" ||
               (release!=null && (action=="skip" || action=="later"))){
                using(UpdateProtocol.Lock(folder)){
                    options=Read();
                    if(interval)options.intervalMinutes=minutes;
                    if(action=="enable" || action=="disable")options.disabled=action=="disable";
                    if(action=="proxy" || action=="direct")options.accelerator=action=="proxy";
                    if(action=="auto-download" || action=="ask-download")options.autoDownload=action=="auto-download";
                    if(action=="skip")options.skip=release.version;
                    if(action=="later"){
                        options.laterVersion=release.version;
                        options.later=DateTime.UtcNow.AddDays(1).Ticks;
                    }
                    Save();
                }
                if(interval || action=="enable" || action=="disable")Schedule();
                if(action=="skip" || action=="later"){
                    release=null;signed=null;percent=0;source="";
                    State("idle",action=="skip"?"已跳过此版本，手动检查可再次查看。":"将在明天再次提醒。");
                }else if(action=="auto-download" && stage=="available" && options.FetchAutomatically(release.version)){
                    Download(true);
                }else Publish();
                return;
            }
            if(release==null || !Installed())return;
            if(action=="download" && (stage=="available" || stage=="failed" || stage=="paused"))Download();
            if(action=="install" && stage=="ready"){
                var window=owner();
                if(window==null || window.IsDisposed)return;
                // The native dialog pumps messages. Keep timers and other
                // windows from changing the release during confirmation.
                confirming=true;
                try {
                    if(MessageBox.Show(window,"安装 "+release.version+" 会关闭所有可页窗口并重启。未保存的文稿会先询问你，是否继续？",
                        "安装更新",MessageBoxButtons.OKCancel,MessageBoxIcon.Information,MessageBoxDefaultButton.Button2)!=DialogResult.OK)return;
                } finally {confirming=false;}
                if(disposed || window.IsDisposed)return;
                Installing=true;
                State("installing","正在等待可页安全退出…");
                install();
            }
        }catch(Exception){options=Read();CheckFailed(stage,"操作未完成，请稍后重试。");}
    }
    internal void Deferred(){
        Installing=false;
        State("ready","还有未完成的操作，完成后请再试。");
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
    // Update checks and the finalizer share update.lock. Whichever owns it
    // first completes before the other starts; never wait on the UI thread.
    bool desktopReady;
    Task finishing;
    internal void DesktopReady(){
        desktopReady=true;
        FinishIfIdle();
    }
    void FinishIfIdle(){
        if(!desktopReady || finishing!=null || busy || disposed || Installing)return;
        finishing=Task.Run(delegate {
            try{
                if(!Installed() || !Directory.Exists(folder) ||
                   (File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0)return;
                foreach(string run in Directory.EnumerateDirectories(folder,"run-*")){
                    if((File.GetAttributes(run)&FileAttributes.ReparsePoint)!=0)continue;
                    string previous=Path.Combine(run,"previous");
                    if(!Directory.Exists(previous) || (File.GetAttributes(previous)&FileAttributes.ReparsePoint)!=0 ||
                       !File.Exists(Path.Combine(previous,"files.sha256")))continue;
                    string exe=Path.Combine(root,"setup","KeyeUpdate.exe");
                    if((File.GetAttributes(exe)&FileAttributes.ReparsePoint)!=0 ||
                       (File.GetAttributes(Path.GetDirectoryName(exe))&FileAttributes.ReparsePoint)!=0)return;
                    string updaterHash=UpdateProtocol.HashFile(exe);
                    bool valid=false;
                    foreach(var line in File.ReadLines(Path.Combine(root,"setup","installed.sha256"))){
                        if(String.Equals(line,updaterHash+@"  setup\KeyeUpdate.exe",StringComparison.OrdinalIgnoreCase)){
                            valid=true;break;
                        }
                    }
                    if(!valid)return;
                    using(var child=Process.Start(new ProcessStartInfo(exe,"--finish"){
                        WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true})){
                        if(child!=null)child.WaitForExit();
                    }
                    break;
                }
            }catch(Exception){ /* Best effort. A later launch retries unfinished cleanup. */ }
        });
    }
    public void Dispose(){
        if(disposed)return;
        disposed=true;timer.Stop();timer.Dispose();life.Cancel();life.Dispose();
    }
}
