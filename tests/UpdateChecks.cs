using System;
using System.IO;
using System.Threading;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Linq;

internal class UpdateChecks {
    static void Assert(bool pass,string name){
        if(!pass)throw new Exception("failed: "+name);
        Console.WriteLine("PASS "+name);
    }
    static void Reject(Action f,string name){
        try{f();}catch(InvalidDataException){Assert(true,name);return;}
        throw new Exception("unexpected acceptance: "+name);
    }
    static byte[] Signed(RSACryptoServiceProvider key,UpdateProtocol.Release r){
        var json=new JavaScriptSerializer();
        var data=Encoding.UTF8.GetBytes(json.Serialize(r));
        var signature=key.SignData(data,"SHA256");
        return Encoding.UTF8.GetBytes(json.Serialize(new {payload=Convert.ToBase64String(data),signature=Convert.ToBase64String(signature)}));
    }
    static void Fixture(string root,string version){
        Directory.CreateDirectory(Path.Combine(root,"setup"));
        var list=new List<string>();
        foreach(var n in new[]{"Keye.exe",@"setup\KeyeUpdate.exe"}){
            var p=Path.Combine(root,n);
            File.WriteAllText(p,"version-"+version);
            list.Add(UpdateProtocol.HashFile(p)+"  "+n);
        }
        File.WriteAllLines(Path.Combine(root,"setup","installed.sha256"),list);
    }
    static void Routes(string root,RSACryptoServiceProvider rsa,UpdateProtocol.Release r,byte[] valid){
        var token=CancellationToken.None;
        var calls=new List<string>();
        string site=UpdateDownload.Website,git=UpdateDownload.GitHub,mirror=UpdateDownload.Mirror;
        Assert(UpdateDownload.Address(site,null)=="https://classpagestudio.cn/download/Keye-Update.json" &&
            UpdateDownload.Address(site,r)=="https://classpagestudio.cn/download/Keye-Setup-x64.exe","fixed site URLs");
        Assert(UpdateDownload.Allowed(new Uri(UpdateDownload.Address(site,r))) &&
            !UpdateDownload.Allowed(new Uri("https://classpagestudio.cn/current.json")) &&
            !UpdateDownload.Allowed(new Uri("https://classpagestudio.cn/download/Keye-Update.json?u=other")),"site paths only");
        var first=UpdateDownload.Resolve(true,"1.23.0",null,token,(s,t)=>{calls.Add(s);return valid;});
        Assert(calls.SequenceEqual(new[]{site}) && first.Item1.version==r.version,"site only with mirror enabled");
        r.version="1.23.8";var stale=Signed(rsa,r);r.version="1.23.10";
        calls.Clear();
        UpdateDownload.Resolve(false,"1.23.0","1.23.9",token,(s,t)=>{calls.Add(s);return s==site?stale:valid;});
        Assert(calls.SequenceEqual(new[]{site,git}),"stale signed site falls back");
        calls.Clear();
        UpdateDownload.Resolve(true,"1.23.9",null,token,(s,t)=>{
            calls.Add(s);if(s==site)throw new OperationCanceledException();return s==git?new byte[8]:valid;});
        Assert(calls.SequenceEqual(new[]{site,git,mirror}),"deadline, invalid feed, optional mirror");
        calls.Clear();
        Reject(()=>UpdateDownload.Resolve(false,"1.23.9",null,token,(s,t)=>{calls.Add(s);return stale;}),"all stale");
        Assert(calls.SequenceEqual(new[]{site,git}),"mirror opt-out");
        var path=UpdateDownload.PackagePath(root,r);
        File.WriteAllBytes(path+".part",new byte[]{1});
        calls.Clear();
        UpdateDownload.FetchFrom(r,root,true,token,(n,s)=>{},(s,d,f,t,p)=>{
            calls.Add(s);f.SetLength(r.bytes);},(d,t)=>false);
        Assert(calls.SequenceEqual(new[]{site,site}) && UpdateProtocol.HashFile(path)==r.sha256,"repair prefix without GitHub");
        File.Delete(path);calls.Clear();
        UpdateDownload.FetchFrom(r,root,true,token,(n,s)=>{},(s,d,f,t,p)=>{
            calls.Add(s);if(s==git)throw new System.Net.WebException();
            if(s==site)f.WriteByte(1);f.SetLength(r.bytes);},(d,t)=>false);
        Assert(calls.SequenceEqual(new[]{site,git,mirror}) && UpdateProtocol.HashFile(path)==r.sha256,"bad package, offline GitHub, clean mirror");
        File.Delete(path);calls.Clear();
        try{
            UpdateDownload.FetchFrom(r,root,true,token,(n,s)=>{},(s,d,f,t,p)=>{calls.Add(s);f.WriteByte(1);},(d,t)=>true);
            throw new Exception("no refresh on rotation");
        }catch(UpdateDownload.ReleaseChangedException){
            Assert(calls.SequenceEqual(new[]{site}) && !File.Exists(path) && !File.Exists(path+".part"),"refresh on rotation");
        }
        using(var c=new CancellationTokenSource()){
            calls.Clear();
            try{
                UpdateDownload.FetchFrom(r,root,true,c.Token,(n,s)=>{},(s,d,f,t,p)=>{
                    calls.Add(s);c.Cancel();throw new IOException();},(d,t)=>false);
                throw new Exception("no cancellation");
            }catch(OperationCanceledException){Assert(calls.SequenceEqual(new[]{site}),"pause stops fallback");}
        }
    }
    static void CleanupChecks(string work,byte[] valid,UpdateProtocol.Release release,string pkg){
        string app=Path.Combine(work,"installed"),folder=Path.Combine(work,"updates");
        Fixture(app,"old");
        string run=Path.Combine(folder,"run-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(run);
        var receipt=Path.Combine(run,"update.json");
        File.WriteAllBytes(receipt,valid);
        var backup=Path.Combine(run,"previous");
        var index=Path.Combine(backup,"files.sha256");
        var log=Path.Combine(run,"install.log");
        var user=Path.Combine(app,"saved.htmlppt");
        File.WriteAllText(log,"log");File.WriteAllText(user,"user");
        var package=UpdateDownload.PackagePath(folder,release);
        File.Copy(pkg,package);
        bool ok=UpdateRunner.Apply(app,backup,release.version,delegate{
            Fixture(app,"updated");return 0;
        },dir=>release.version);
        Assert(ok && File.Exists(index),"retain recovery until first working launch");
        File.WriteAllText(log,"Keye upgrade begin result=22\nKeye guard detail switch-refused-replace Keye.exe IOException 80070499\n");
        Assert(UpdateRunner.InstallHint(run).Contains("1177"),"exact Windows replacement error");
        File.AppendAllText(log,"Keye upgrade undo result=25\n");
        Assert(UpdateRunner.InstallHint(run).Contains("保留"),"incomplete recovery takes priority");
        File.WriteAllText(log,"Keye upgrade check result=23\n");
        Assert(UpdateRunner.InstallHint(run).Contains("校验"),"check phase diagnostic");
        var orphan=Path.Combine(folder,"run-manual","previous");
        Directory.CreateDirectory(orphan);
        File.Copy(index,Path.Combine(orphan,"files.sha256"));
        var path=Path.Combine(app,"Keye.exe");
        var expectedEntry=UpdateProtocol.HashFile(path);
        Assert(UpdateRunner.CheckEntry(app,expectedEntry)==path,"confirmed launch path");
        File.WriteAllText(path,"broken");
        Reject(()=>UpdateRunner.CheckEntry(app,expectedEntry),"replaced after recovery cannot launch");
        Reject(()=>UpdateRunner.Finish(app,folder,release.version),"incomplete install retains backup");
        Assert(File.Exists(index)&&File.Exists(package),"nothing retired after a bad check");
        Fixture(app,"updated");
        var pending=Path.Combine(app,@".keye-upgrade\pending.json");
        Directory.CreateDirectory(Path.GetDirectoryName(pending));File.WriteAllText(pending,"pending");
        Reject(()=>UpdateRunner.CheckEntry(app,expectedEntry),"pending journal cannot launch");
        UpdateRunner.Finish(app,folder,release.version);
        Assert(File.Exists(index),"unfinished guard transaction retains backup");
        File.Delete(pending);
        using(UpdateProtocol.Lock(folder)){
            bool busy=false;
            try{UpdateRunner.Finish(app,folder,release.version);}catch(IOException){busy=true;}
            Assert(busy && File.Exists(index),"active updater owns all its files");
        }
        File.WriteAllBytes(receipt,new byte[12]);
        UpdateRunner.Finish(app,folder,release.version);
        Assert(File.Exists(index),"unsigned run preserved");
        File.WriteAllBytes(receipt,valid);
        UpdateRunner.Finish(app,folder,"1.23.8");
        Assert(File.Exists(index),"unverified recovery of older version preserved");
        var lines=File.ReadAllLines(index);
        var sentinel=Path.Combine(folder,"sentinel.txt");
        File.WriteAllText(sentinel,"sentinel");
        File.AppendAllText(index,@"..\..\sentinel.txt"+"\n");
        UpdateRunner.Finish(app,folder,release.version);
        Assert(File.Exists(index)&&File.Exists(sentinel),"invalid backup path rejected");
        File.WriteAllLines(index,lines);
        string blob=Path.Combine(backup,lines[0].Substring(0,64));
        string oldData=File.ReadAllText(blob);
        File.WriteAllText(blob,"changed");
        UpdateRunner.Finish(app,folder,release.version);
        Assert(File.Exists(index)&&File.Exists(package)&&File.ReadAllText(blob)=="changed","foreign content preserved");
        File.WriteAllText(blob,oldData);
        using(var blocked=File.Open(blob,FileMode.Open,FileAccess.Read,FileShare.None)){
            UpdateRunner.Finish(app,folder,release.version);
            Assert(File.Exists(index)&&File.Exists(blob),"busy backup retried on later launch");
        }
        UpdateRunner.Finish(app,folder,release.version);
        Assert(!Directory.Exists(backup)&&!File.Exists(package),"successful upgrade frees snapshot and installer");
        Assert(File.ReadAllText(Path.Combine(run,"update-result.log")).Contains("desktop-ready backup-retired"),
               "completion recorded independently of installer log");
        Assert(File.Exists(log)&&File.Exists(receipt)&&File.Exists(sentinel)&&File.Exists(user)&&
               File.Exists(Path.Combine(orphan,"files.sha256")),"logs documents and other folders preserved");
        File.Copy(pkg,package);
        ok=UpdateRunner.Apply(app,backup,release.version,delegate{
            Fixture(app,"partial");return 1;
        },dir=>release.version);
        Assert(!ok&&File.Exists(index),"backup retained through failed update");
        UpdateRunner.Finish(app,folder,"1.23.8");
        Assert(!Directory.Exists(backup)&&File.Exists(package),"restored copy verified, newer download retained");
        UpdateRunner.Apply(app,backup,release.version,delegate{return 1;},dir=>release.version);
        File.Delete(Path.Combine(backup,File.ReadAllLines(index)[0].Substring(0,64)));
        var foreign=Path.Combine(backup,"保留.htmlppt");
        File.WriteAllText(foreign,"user");
        UpdateRunner.Finish(app,folder,"1.23.11");
        Assert(!File.Exists(index)&&File.ReadAllText(foreign)=="user" && !File.Exists(package),
            "later manual install finishes interrupted cleanup without removing unrelated files");
        UpdateRunner.Finish(app,folder,"1.23.11");
        Assert(File.Exists(foreign)&&File.Exists(user),"repeat completion harmless");
    }
    public static int Main(string[] args){
        var root=Path.GetFullPath(args[0]);
        var pkg=Path.Combine(root,"example.bin");File.WriteAllBytes(pkg,new byte[1048576]);
        var r=new UpdateProtocol.Release{version="1.23.10",product="Keye.Windows.x64",sha256=UpdateProtocol.HashFile(pkg),bytes=1048576,notes="更新说明"};
        using(var rsa=new RSACryptoServiceProvider(3072)){
            rsa.PersistKeyInCsp=false;
            var valid=Signed(rsa,r);
            Reject(()=>UpdateProtocol.Verify(valid),"untrusted publisher");
            // Only a temporary copy compiled by test_updates.py has a mutable key.
            UpdateProtocol.Modulus=Convert.ToBase64String(rsa.ExportParameters(false).Modulus);
            Assert(UpdateProtocol.Verify(valid).notes==r.notes,"known signature");
            CleanupChecks(Path.Combine(root,"completed"),valid,r,pkg);
            Routes(root,rsa,r,valid);
            valid[35]=valid[35]==65?(byte)66:(byte)65;
            Reject(()=>UpdateProtocol.Verify(valid),"changed payload");
            r.version="1.2.3/../bad";Reject(()=>UpdateProtocol.Verify(Signed(rsa,r)),"untrusted version syntax");
            r.version="1.23.10";r.bytes=Int64.MaxValue;
            Reject(()=>UpdateProtocol.Verify(Signed(rsa,r)),"oversize package");
            r.bytes=1048576;r.product="other";Reject(()=>UpdateProtocol.Verify(Signed(rsa,r)),"product separation");
            r.product="Keye.Windows.x64";
        }
        Reject(()=>UpdateProtocol.Verify(new byte[32769]),"oversize manifest");
        Assert(Updates.Newer("1.23.9",null,"1.23.10"),"numeric ordering");
        Assert(!Updates.Newer("1.23.0",null,"1.23.0")&&!Updates.Newer("1.23.0",null,"1.22.9"),"no downgrade");
        Reject(()=>Updates.Newer("1.22.0","1.24.0","1.23.0"),"stale signed response");
        foreach(var bad in new[]{"http://github.com/owner","https://github.com.evil.invalid/","https://x@github.com/","https://127.0.0.1/","https://github.com:8443/"}){
            Assert(!UpdateDownload.Allowed(new Uri(bad)),"reject invalid redirect "+bad);
        }
        Assert(UpdateDownload.Allowed(new Uri(r.Url)),"fixed GitHub release path");
        var pref=new Updates.Options{later=101,skip="1.23.1"};
        Assert(!pref.Show("1.23.2",false,100)&&pref.Show("1.23.2",false,101),"later");
        Assert(!pref.Show("1.23.1",false,105)&&pref.Show("1.23.1",true,104),"manual check after skip");
        pref.disabled=true;Assert(!pref.Enabled(true) && !pref.Enabled(false),"disabled automatic check");
        pref.disabled=false;pref.last=DateTime.UtcNow.Ticks;
        Assert(pref.Enabled(true) && !pref.Enabled(false),"startup ignores the previous daily timestamp");
        pref.intervalMinutes=30;pref.disabled=true;
        Assert(!pref.Enabled(true) && pref.Enabled(false),"independent interval check");
        Assert(!Updates.Options.ValidInterval(-1) && !Updates.Options.ValidInterval(1)
               && !Updates.Options.ValidInterval(Int32.MaxValue) && Updates.Options.ValidInterval(1440),"bounded interval");
        Assert(!pref.FetchAutomatically("1.23.2"),"notification only by default");
        pref.autoDownload=true;pref.paused="1.23.2";
        Assert(!pref.FetchAutomatically("1.23.2") && pref.FetchAutomatically("1.23.3"),"pause survives a periodic check");
        Assert(!pref.FetchAutomatically(pref.skip),"skip also suppresses automatic download");
        pref.laterVersion="1.23.3";pref.later=DateTime.UtcNow.AddHours(1).Ticks;
        Assert(!pref.FetchAutomatically("1.23.3") && pref.FetchAutomatically("1.24.0"),"snooze is per version");
        using(var f=File.Open(pkg,FileMode.Open,FileAccess.ReadWrite,FileShare.None)){
            UpdateProtocol.CheckPackage(f,r);
            f.Position=0;f.WriteByte(1);
            Reject(()=>UpdateProtocol.CheckPackage(f,r),"package corruption");
            f.SetLength(0);f.Position=0;f.WriteByte(1);
            var input=new byte[]{2,3};
            Action<long> report=n=>{};
            Reject(()=>UpdateDownload.Append(new MemoryStream(input),f,3,206,"bytes 0-1/3",2,CancellationToken.None,report),"wrong range");
            UpdateDownload.Append(new MemoryStream(input),f,3,206,"bytes 1-2/3",2,CancellationToken.None,report);
            f.Position=0;Assert(f.ReadByte()==1&&f.ReadByte()==2&&f.ReadByte()==3,"resume exact prefix");
            UpdateDownload.Append(new MemoryStream(input),f,2,200,null,2,CancellationToken.None,report);
            f.Position=0;Assert(f.Length==2&&f.ReadByte()==2,"full response restarts partial");
            Reject(()=>UpdateDownload.Append(new MemoryStream(input),f,1,200,null,-1,CancellationToken.None,report),"response too large");
            bool cancelled=false;
            try{UpdateDownload.Append(new MemoryStream(input),f,2,200,null,2,new CancellationToken(true),report);}
            catch(OperationCanceledException){cancelled=true;}
            Assert(cancelled,"cancel download");
        }
        using(UpdateProtocol.Lock(root)){
            bool busy=false;try{using(UpdateProtocol.Lock(root)){} }catch(IOException){busy=true;}
            Assert(busy,"exclude simultaneous installers");
        }
        string app=Path.Combine(root,"测试 目录");
        Fixture(app,"old");string doc=Path.Combine(app,"保留.htmlppt");File.WriteAllText(doc,"user-data");
        foreach(string mode in new[]{"failed","partial","lost-entry","ok"}){
            bool ok=UpdateRunner.Apply(app,Path.Combine(root,"backup-"+mode),"1.23.10",delegate{
                Fixture(app,"new");
                if(mode=="partial")File.WriteAllText(Path.Combine(app,"Keye.exe"),"truncated");
                if(mode=="lost-entry"){File.Delete(Path.Combine(app,"Keye.exe"));return 5;}
                return mode=="failed"?2:0;
            },dir=>"1.23.10");
            Assert(ok==(mode=="ok")&&File.ReadAllText(Path.Combine(app,"Keye.exe"))=="version-"+(ok?"new":"old"),"install "+mode);
            Assert(File.ReadAllText(doc)=="user-data","user file preserved "+mode);
        }
        string deep=@"app\nested\"+new string('x',86)+".txt";
        Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(app,deep)));
        File.WriteAllText(Path.Combine(app,deep),"deep");
        File.AppendAllText(Path.Combine(app,"setup","installed.sha256"),UpdateProtocol.HashFile(Path.Combine(app,deep))+"  "+deep+"\n");
        string flat=Path.Combine(root,new string('b',70));
        Assert(!UpdateRunner.Apply(app,flat,"1.23.11",delegate{
            File.WriteAllText(Path.Combine(app,deep),"changed");return 1;
        },d=>"1.23.11") && File.ReadAllText(Path.Combine(app,deep))=="deep" &&
           Directory.GetDirectories(flat).Length==0,"flat snapshot and restore");
        File.AppendAllText(Path.Combine(app,"setup","installed.sha256"),new string('0',64)+"  ..\\document.txt\n");
        Reject(()=>UpdateRunner.Apply(app,Path.Combine(root,"reject"),"1.23.10",()=>0,d=>"1.23.10"),"no inventory traversal");
        return 0;
    }
}
