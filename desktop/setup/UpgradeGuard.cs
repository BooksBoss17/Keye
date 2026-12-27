// Embedded in Setup only. A trusted build-time digest pins the incoming manifest.
// The detached updater has its own, independent full snapshot for older installers.
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Web.Script.Serialization;

internal sealed class UpgradeGuard {
    internal const int Busy=21, Denied=22, Damaged=23, Space=24, Recovery=25, Other=26;
    const string ListFile=@"setup\installed.sha256";
    const string Alias="ClasspageStudio.exe";
    static readonly StringComparer Names=StringComparer.OrdinalIgnoreCase;
    readonly string root,source,directory,pending,build;
    readonly Dictionary<string,string> target=new Dictionary<string,string>(Names);
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    readonly string report;
    string current="";

    public sealed class Item {
        public string Name {get;set;}
        public string Before {get;set;}
    }
    public sealed class Journal {
        public string Build {get;set;}
        public string Token {get;set;}
        public List<Item> Items {get;set;}
    }

    internal UpgradeGuard(string location,string payload,string digest,string receipt) {
        root=Path.GetFullPath(location).TrimEnd('\\');
        source=payload;
        build=digest;
        report=receipt;
        if(!Path.IsPathRooted(location)||root.Length<4||!ValidHash(build))throw new InvalidDataException();
        for(var d=new DirectoryInfo(root);d!=null;d=d.Parent) NoLink(d.FullName);
        directory=Path.Combine(root,".keye-upgrade");
        pending=Path.Combine(directory,"pending.json");
        NoLink(directory);NoLink(pending);
        string manifest=Safe(source,ListFile);
        Require(manifest,build);
        foreach(string line in File.ReadAllLines(manifest)) {
            if(line.Length<=66||line.Substring(64,2)!="  ")throw new InvalidDataException();
            string name=line.Substring(66),hash=line.Substring(0,64).ToLowerInvariant();
            if(!ValidHash(hash)||Names.Equals(name,Alias)||Names.Equals(name,ListFile))throw new InvalidDataException();
            Safe(source,name);
            target.Add(name,hash);
        }
        if(!target.ContainsKey("Keye.exe")||!target.ContainsKey(@"setup\KeyeUpdate.exe"))
            throw new InvalidDataException();
        target.Add(ListFile,build);
        target.Add(Alias,target["Keye.exe"]);
    }

    static bool ValidHash(string h) {
        if(h==null||h.Length!=64)return false;
        foreach(char c in h)if(!Uri.IsHexDigit(c))return false;
        return true;
    }
    static void NoLink(string path) {
        try {
            if((File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException();
        } catch(FileNotFoundException){}catch(DirectoryNotFoundException){}
    }
    static string Safe(string basePath,string name) {
        if(String.IsNullOrEmpty(name)||Path.IsPathRooted(name)||name.Contains("/")||name.Contains(":"))
            throw new InvalidDataException();
        string p=basePath;
        foreach(string part in name.Split('\\')) {
            if(part.Length==0||part.TrimEnd(' ','.')!=part||part.IndexOfAny(Path.GetInvalidFileNameChars())>=0)
                throw new InvalidDataException();
            p=Path.Combine(p,part);NoLink(p);
        }
        return p;
    }
    internal static string Hash(string path) {
        using(var f=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read))
        using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(f)).Replace("-","").ToLowerInvariant();
    }
    static void Require(string path,string expected) {
        if(!Names.Equals(Hash(path),expected))throw new InvalidDataException();
    }
    void Copy(string from,string to,string expected,bool staging=false) {
        using(var input=staging?ReadStaged(from):File.OpenRead(from))
        using(var output=new FileStream(to,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
            input.CopyTo(output);output.Flush(true);
        }
        Require(to,expected);
    }
    static int Classify(Exception error) {
        if(error is TimeoutException)return 27;
        if(error is InvalidDataException)return Damaged;
        if(error is UnauthorizedAccessException)return Denied;
        if(error is Win32Exception || error is IOException) {
            int n=error is Win32Exception?((Win32Exception)error).NativeErrorCode:error.HResult&65535;
            if(n==32||n==33)return Busy;
            if(n==5||n==1175||n==1176||n==1177)return Denied;
            if(n==39||n==112)return Space;
        }
        return Other;
    }
    void Trace(string phase,Exception error) {
        try {
            File.AppendAllText(report,DateTime.UtcNow.ToString("o")+" "+phase+" "+current+
                (error==null?"":" "+error.GetType().Name+" "+error.HResult.ToString("X8"))+Environment.NewLine);
        } catch(IOException){}catch(UnauthorizedAccessException){}
    }
    string Slot(Journal j) {
        Guid token;
        if(j.Build!=build || !Guid.TryParseExact(j.Token,"N",out token))throw new InvalidDataException();
        return Safe(directory,j.Token);
    }
    Journal Load() {
        NoLink(directory);NoLink(pending);
        var j=json.Deserialize<Journal>(File.ReadAllText(pending));
        Slot(j);
        var seen=new HashSet<string>(Names);
        foreach(var item in j.Items) {
            if(!target.ContainsKey(item.Name)||!seen.Add(item.Name)||
               (item.Before!=null&&!ValidHash(item.Before)))throw new InvalidDataException();
        }
        return j;
    }
    static void DeleteOwned(string file) {
        try {NoLink(file);File.Delete(file);}catch(IOException){}catch(UnauthorizedAccessException){}
    }
    static void Empty(string dir) {
        try {Directory.Delete(dir,false);}catch(IOException){}catch(UnauthorizedAccessException){}
    }
    void Cleanup(Journal j) {
        string slot=Slot(j);
        for(int i=0;i<j.Items.Count;i++)
            foreach(string suffix in new[]{".old",".new",".previous",".restore",".replaced"})
                DeleteOwned(Path.Combine(slot,i+suffix));
        DeleteOwned(Path.Combine(slot,"intent"));
        Empty(slot);Empty(directory);
    }
    void Publish(Journal j) {
        string intent=Path.Combine(Slot(j),"intent");
        byte[] bytes=Encoding.UTF8.GetBytes(json.Serialize(j));
        using(var f=new FileStream(intent,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
            f.Write(bytes,0,bytes.Length);f.Flush(true);
        }
        File.Move(intent,pending);
    }
    // Test delete access without renaming, truncating or marking the old file for deletion.
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string path,uint access,uint share,
        IntPtr security,uint disposition,uint flags,IntPtr template);
    static void CheckUse(string path) {
        using(var handle=CreateFile(path,0x80010000,0x1|0x4,IntPtr.Zero,3,0,IntPtr.Zero)) {
            if(handle.IsInvalid)throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
    string Incoming(string name){return Safe(source,name==Alias?"Keye.exe":name);}
    string phase="prepare";
    int waitBudget=32000;
    // A fresh file may still be open by another reader immediately after
    // extraction. Only wait on sharing/lock conflicts; never relax access,
    // bypass hashing, or replay a file replacement.
    FileStream ReadStaged(string path) {
        int delay=100;
        while(true) {
            try{return File.Open(path,FileMode.Open,FileAccess.Read,FileShare.Read);}
            catch(IOException e){
                if(Classify(e)!=Busy)throw;
                if(waitBudget<=0)throw new TimeoutException("staged file",e);
                if(delay==100)Trace("staging-busy",e);
                int ms=Math.Min(waitBudget,delay);
                Thread.Sleep(ms);
                waitBudget-=ms;
                delay=Math.Min(delay*2,1000);
            }
        }
    }
    void CheckStaged(string path,string expected) {
        using(var input=ReadStaged(path))
        using(var h=SHA256.Create()) {
            string hash=BitConverter.ToString(h.ComputeHash(input)).Replace("-","").ToLowerInvariant();
            if(hash!=expected)throw new InvalidDataException();
        }
    }
    void Prepare(Journal j) {
        string slot=Slot(j);
        Directory.CreateDirectory(slot);
        long bytes=0;
        foreach(var kv in target) {
            current=kv.Key;
            phase="inspect-installed";
            string dest=Safe(root,current);
            if(current==Alias&&!File.Exists(dest))continue;
            if(Directory.Exists(dest))throw new InvalidDataException();
            string original=File.Exists(dest)?Hash(dest):null;
            if(original==kv.Value)continue;
            string incoming=Incoming(current);
            if(original!=null) {
                CheckUse(dest);
                bytes+=new FileInfo(dest).Length;
            }
            phase="verify-staged";
            CheckStaged(incoming,kv.Value);
            bytes+=new FileInfo(incoming).Length;
            j.Items.Add(new Item{Name=current,Before=original});
        }
        var drive=Path.GetPathRoot(root);
        if(drive.Length==3 && new DriveInfo(drive).AvailableFreeSpace<bytes+4*1024*1024)
            throw new Win32Exception(112);
        // Entry point is switched last. New files go through Inno's normal copy
        // and uninstall tracking. Existing files are never handed to delete + move.
        j.Items.Sort((a,b)=>Priority(a.Name).CompareTo(Priority(b.Name)));
        for(int i=0;i<j.Items.Count;i++) {
            var item=j.Items[i];current=item.Name;
            if(item.Before==null)continue;
            phase="backup";
            Copy(Safe(root,current),Path.Combine(slot,i+".old"),item.Before);
            phase="copy-staged";
            Copy(Incoming(current),Path.Combine(slot,i+".new"),target[current],true);
        }
    }
    static int Priority(string name){return name=="Keye.exe"?2:name==ListFile?1:0;}
    void ValidateNew() {
        foreach(var kv in target) {
            current=kv.Key;
            string path=Safe(root,current);
            if(current==Alias&&!File.Exists(path))continue;
            CheckStaged(path,kv.Value);
        }
    }
    // Restore every reachable item even if another one is locked. Never replace
    // an unrelated edit. The immutable .old copies survive an incomplete repair.
    bool Restore(Journal j) {
        string slot=Slot(j);
        bool ok=true;
        for(int i=j.Items.Count-1;i>=0;i--) {
            try {
                var item=j.Items[i];current=item.Name;
                string dest=Safe(root,current);
                if(Directory.Exists(dest))throw new InvalidDataException();
                string found=File.Exists(dest)?Hash(dest):null;
                if(found==item.Before)continue;
                if(found!=null&&found!=target[current])throw new InvalidDataException();
                if(item.Before==null) {
                    File.Delete(dest);
                    if(File.Exists(dest))throw new IOException();
                    continue;
                }
                string old=Safe(slot,i+".old"),temp=Safe(slot,i+".restore");
                Require(old,item.Before);
                DeleteOwned(temp);
                Copy(old,temp,item.Before);
                if(found!=null) {
                    string retired=Safe(slot,i+".replaced");DeleteOwned(retired);
                    File.Replace(temp,dest,retired);
                } else {
                    // The failed switch may already have removed the original name.
                    // CreateNew refuses to overwrite a file that has reappeared.
                    Copy(old,dest,item.Before);
                }
                Require(dest,item.Before);
            }catch(Exception e){Trace("restore-failed",e);ok=false;}
        }
        // The entry point is the first item restored. Check it again after
        // the rest of the journal, before removing the only recovery record.
        if(ok) {
            foreach(var item in j.Items) {
                if(!Names.Equals(item.Name,"Keye.exe") || item.Before==null)continue;
                current=item.Name;
                try { Require(Safe(root,current),item.Before); }
                catch(Exception e){Trace("restore-entry-failed",e);return false;}
            }
            File.Delete(pending);
            current="";Trace("restored",null);
            Cleanup(j);
        }
        return ok;
    }
    bool Undo() {
        try {return !File.Exists(pending)||Restore(Load());}
        catch(Exception e){Trace("retain-backup",e);return false;}
    }
    // Only the Setup process owns the transaction. If it disappears before
    // validation, the watchdog reopens the journal after the writer exits.
    void StartWatch(Journal j,int owner) {
        string eventName="Keye.Upgrade.Ready."+j.Token;
        using(var ready=new EventWaitHandle(false,EventResetMode.ManualReset,eventName)) {
            var start=new ProcessStartInfo(typeof(UpgradeGuard).Assembly.Location,
                "watch \""+root+"\" "+owner+" "+j.Token){UseShellExecute=false,CreateNoWindow=true};
            using(var child=Process.Start(start))
                if(!ready.WaitOne(10000)||child.HasExited)throw new IOException();
        }
    }
    int Watch(int owner,string token) {
        var j=Load();
        if(j.Token!=token)return Other;
        using(var parent=Process.GetProcessById(owner))
        using(var ready=EventWaitHandle.OpenExisting("Keye.Upgrade.Ready."+token)) {
            ready.Set();
            while(!parent.WaitForExit(180))if(!File.Exists(pending))return 0;
        }
        if(!File.Exists(pending))return 0;
        return Exclusive(delegate{
            if(!File.Exists(pending)||Load().Token!=token)return 0;
            Trace("installer-interrupted",null);
            return Undo()?0:Recovery;
        });
    }
    int Begin(int owner) {
        if(!Undo())return Recovery;
        var j=new Journal{Build=build,Token=Guid.NewGuid().ToString("N"),Items=new List<Item>()};
        try {
            Prepare(j);
            if(j.Items.Count==0){Cleanup(j);return 0;}
            phase="save-intent";
            Publish(j);
            phase="watch";
            if(owner!=0)StartWatch(j,owner);
            string slot=Slot(j);
            for(int i=0;i<j.Items.Count;i++) {
                var item=j.Items[i];current=item.Name;
                if(item.Before==null)continue;
                string dest=Safe(root,current),next=Safe(slot,i+".new");
                phase="check-before-replace";
                Require(dest,item.Before);CheckStaged(next,target[current]);
                phase="replace";
                // A separate backup argument matters on Windows (1176/1177).
                File.Replace(next,dest,Safe(slot,i+".previous"));
                phase="verify-target";
                CheckStaged(dest,target[current]);
            }
            current="";Trace("switch-complete",null);
            return 0;
        } catch(Exception e) {
            Trace("switch-refused-"+phase,e);
            if(File.Exists(pending)) {
                if(!Undo())return Recovery;
            }else Cleanup(j);
            return Classify(e);
        }
    }
    int Commit() {
        try {
            ValidateNew();
            current="Keye.exe";
            Require(Safe(root,current),target[current]);
            if(File.Exists(pending)) {
                var j=Load();
                File.Delete(pending);
                Cleanup(j);
            }
            current="";Trace("verified",null);
            return 0;
        }catch(Exception e) {
            Trace("validate-failed",e);
            return Undo()?Classify(e):Recovery;
        }
    }
    int Exclusive(Func<int> action) {
        using(var gate=new Mutex(false,"Keye.Desktop.SetupFiles")) {
            try {if(!gate.WaitOne(45000))return Busy;}catch(AbandonedMutexException){}
            try {return action();}finally{gate.ReleaseMutex();}
        }
    }
    internal int Run(string op,int owner) {
        return Exclusive(delegate{
            if(op=="begin")return Begin(owner);
            if(op=="commit")return Commit();
            if(op=="undo")return Undo()?0:Recovery;
            return Other;
        });
    }
#if !GUARD_TEST
    static int Main(string[] args) {
        try {
            int owner;
            if((args.Length!=3&&args.Length!=4)||!Int32.TryParse(args[2],out owner)||owner<=0)return Other;
            string temp=AppDomain.CurrentDomain.BaseDirectory;
            var guard=new UpgradeGuard(args[1],args[0]=="fresh"?args[1]:Path.Combine(temp,"{app}"),PackageStamp.Inventory,
                Path.Combine(temp,"KeyeGuard.log"));
            if(args[0]=="fresh"||args[0]=="check"){guard.ValidateNew();return 0;}
            if(args.Length==4 && args[0]=="watch")return guard.Watch(owner,args[3]);
            return guard.Run(args[0],owner);
        }catch(Exception error){
            try {
                File.AppendAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"KeyeGuard.log"),
                    "guard-error "+error.GetType().Name+" "+error.HResult.ToString("X8")+Environment.NewLine);
            }catch(Exception){}
            return Classify(error);
        }
    }
#endif
}
