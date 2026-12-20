// Each process has a private transport table and an isolated test update directory.
// The production executable has no endpoint override or test credential.
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

[assembly: System.Reflection.AssemblyFileVersion("1.0.0.0")]
internal sealed class CdnWorker : IWebRequestCreate, IWebProxy {
    readonly Uri origin;
    readonly string digest;
    public int Invalid;
    public CdnWorker(int port,string sha){
        origin=new Uri("http://127.0.0.1:"+port+"/");
        digest=sha;
    }
    public ICredentials Credentials {get;set;}
    public Uri GetProxy(Uri destination){throw new InvalidOperationException("test network fence");}
    public bool IsBypassed(Uri host){throw new InvalidOperationException("test network fence");}

    public WebRequest Create(Uri uri){
        string endpoint=null;
        if(uri.AbsoluteUri==UpdateProtocol.OfficialFeed)endpoint="feed";
        if(uri.AbsoluteUri==UpdateProtocol.Official+UpdateProtocol.Asset)endpoint="direct";
        if(uri.AbsoluteUri=="https://classpagestudio.cn/download/Keye-Update-Ticket.json")endpoint="ticket";
        if(uri.AbsoluteUri==UpdateProtocol.Feed)endpoint="github-feed";
        if(uri.AbsoluteUri==UpdateProtocol.Accelerator+UpdateProtocol.Feed)endpoint="mirror-feed";
        if(Regex.IsMatch(uri.OriginalString,@"\Ahttps://github\.com/BooksBoss17/Keye/releases/download/v[.0-9]+/Keye-Setup-x64\.exe\z"))endpoint="github";
        if(Regex.IsMatch(uri.OriginalString,@"\Ahttps://gh-proxy\.org/https://github\.com/BooksBoss17/Keye/releases/download/v[.0-9]+/Keye-Setup-x64\.exe\z"))endpoint="mirror";
        if(Regex.IsMatch(uri.OriginalString,@"\Ahttps://cdn\.classpagestudio\.cn/keye-v1/"+digest+
            @"/Keye-Setup-x64\.exe\?k=(4882|2929|1953|976|292|100)&t=[a-f0-9]{48}\z"))endpoint="edge";
        if(endpoint==null){Invalid++;throw new InvalidDataException("unexpected target");}
        var request=(HttpWebRequest)WebRequest.CreateDefault(new Uri(origin,endpoint));
        request.Proxy=null;
        return request;
    }

    static byte[] Sign(RSACryptoServiceProvider key,UpdateProtocol.Release release){
        var json=new JavaScriptSerializer();
        var data=Encoding.UTF8.GetBytes(json.Serialize(release));
        return Encoding.UTF8.GetBytes(json.Serialize(new {payload=Convert.ToBase64String(data),
            signature=Convert.ToBase64String(key.SignData(data,"SHA256"))}));
    }
    static void ValidateUri(UpdateProtocol.Release r){
        foreach(string rate in new[]{"4882","2929","1953","976","292","100"}){
            var text="{ \"ttl\":300, \"offset\":12, \"sha256\":\""+r.sha256+"\", \"t\":\""+
                    new string('d',48)+"\", \"k\":"+rate+" }";
            var url=UpdateCdn.Parse(Encoding.UTF8.GetBytes(text),r,12,1);
            if(url.Scheme!="https" || url.Host!="cdn.classpagestudio.cn" || !url.IsDefaultPort ||
                url.UserInfo!="" || url.AbsolutePath!="/keye-v1/"+r.sha256+"/"+UpdateProtocol.Asset ||
                url.Query!="?k="+rate+"&t="+new string('d',48) || UpdateDownload.Allowed(url))
                throw new Exception("incorrect CDN allowlist");
            bool expired=false;
            try{UpdateCdn.Parse(Encoding.UTF8.GetBytes(text),r,12,300000);}
            catch(UpdateCdn.Unavailable){expired=true;}
            if(!expired)throw new Exception("expired at issue");
        }
        if(UpdateDownload.Allowed(new Uri(UpdateCdn.Endpoint)))throw new Exception("ticket in redirect list");
    }

    internal static int Main(string[] args){
        try{return Run(args);}
        catch(Exception ex){Console.Error.WriteLine(ex.GetType().Name);return 1;}
    }
    static int Run(string[] args){
        string work=AppDomain.CurrentDomain.BaseDirectory;
        string folder=UpdateProtocol.Folder;
        Directory.CreateDirectory(folder);
        string mode=args[1];
        var r=new UpdateProtocol.Release {product="Keye.Windows.x64",version="1.1.0",bytes=1048576,
                                        sha256=UpdateProtocol.Hash(new MemoryStream(new byte[1048576])),notes="test"};
        var mock=new CdnWorker(Int32.Parse(args[0]),r.sha256);
        WebRequest.DefaultWebProxy=mock;
        if(!WebRequest.RegisterPrefix("https://",mock))throw new Exception("test registration");
        string state="unknown",source="";
        bool cancelled=false;
        using(var key=new RSACryptoServiceProvider(2048,new CspParameters(24){Flags=CspProviderFlags.CreateEphemeralKey})){
            key.PersistKeyInCsp=false;
            UpdateProtocol.Modulus=Convert.ToBase64String(key.ExportParameters(false).Modulus);
            var valid=Sign(key,r);
            File.WriteAllBytes(Path.Combine(work,"same"),valid);
            r.version="1.2.0";
            File.WriteAllBytes(Path.Combine(work,"newer"),Sign(key,r));
            r.version="1.3.0";
            File.WriteAllBytes(Path.Combine(work,"newest"),Sign(key,r));
            r.version="1.0.0";
            File.WriteAllBytes(Path.Combine(work,"older"),Sign(key,r));
            r=UpdateProtocol.Verify(valid);
            ValidateUri(r);
            if(mode=="ui-auto" || mode=="ui-manual" || mode=="ui-moving"){
                Directory.CreateDirectory(Path.Combine(work,"setup"));
                File.WriteAllBytes(Path.Combine(work,"setup","KeyeUpdate.exe"),new byte[0]);
                File.WriteAllText(Path.Combine(folder,"preferences.json"),
                    mode!="ui-manual"?"{\"autoDownload\":true}":"{}");
                using(var ready=new ManualResetEvent(false)){
                    using(var updates=new Updates(()=>null,json=>{
                        var row=new JavaScriptSerializer().DeserializeObject(json) as System.Collections.Generic.Dictionary<string,object>;
                        string stage=(string)row["stage"];
                        if(json.Contains("?k=") || json.Contains("download-attempt") || json.Contains("cdn.classpagestudio.cn"))
                            throw new Exception("secret in snapshot");
                        if(stage=="ready" || stage=="error" || stage=="current" || stage=="failed" ||
                           (mode=="ui-manual" && stage=="available") ||
                           (mode=="ui-moving" && stage=="available" && (string)row["version"]=="1.3.0")){
                            state=stage;source=(string)row["source"];ready.Set();
                        }
                    },()=>{throw new Exception("unexpected install");})){
                        updates.Handle("check");
                        if(!ready.WaitOne(22000))throw new TimeoutException();
                        if(state=="available" && mode=="ui-manual"){
                            Thread.Sleep(50);ready.Reset();updates.Handle("download");
                            if(!ready.WaitOne(22000))throw new TimeoutException();
                        }
                        Thread.Sleep(60);
                    }
                }
            }else{
                string package=UpdateDownload.PackagePath(folder,r);
                using(var c=new CancellationTokenSource()){
                    FileStream blocker=null;
                    Thread release=null;
                    if(mode.StartsWith("busy-")){
                        string locked=mode=="busy-part"?package+".part":Path.Combine(folder,"download-attempt.txt");
                        blocker=new FileStream(locked,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
                        if(mode=="busy-cancel")c.CancelAfter(35);
                        if(mode=="busy-meta" || mode=="busy-part"){
                            release=new Thread(delegate(){Thread.Sleep(85);blocker.Dispose();});
                            release.Start();
                        }
                    }
                    if(mode=="cancel-before")c.Cancel();
                    if(mode=="cancel-ticket" || mode=="cancel-read")c.CancelAfter(1300);
                    try{
                        UpdateDownload.FetchUpdate(r,folder,mode!="no-mirror",mode=="auto",c.Token,(n,s)=>{
                            if(s==UpdateDownload.Edge && n>0 && mode=="pause")c.Cancel();
                            source=s;
                        });
                        state="ready";
                    }catch(OperationCanceledException){state="cancelled";cancelled=true;}
                     catch(UpdateDownload.ReleaseChangedException changed){
                        if(UpdateProtocol.Verify(changed.Signed).version!="1.2.0")throw;
                        state="rotated";
                    }catch(InvalidDataException){state="invalid";}
                     catch(IOException){state="unavailable";}
                     finally{
                        if(release!=null)release.Join();
                        if(blocker!=null)blocker.Dispose();
                     }
                }
                if(!cancelled && state=="ready" && (!File.Exists(package)||UpdateProtocol.HashFile(package)!=r.sha256))
                    throw new Exception("unverified result");
            }
        }
        if(mock.Invalid!=0)throw new Exception("cross-origin request");
        Console.WriteLine(state+"|"+source);
        return 0;
    }
}
