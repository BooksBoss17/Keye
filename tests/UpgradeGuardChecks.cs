using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Linq;
using System.Threading;

// Compiled only by test_updates.py, into a fresh directory of synthetic application files.
internal static class UpgradeGuardChecks {
    static string app,source,inventory,proof;
    static int count;
    static bool scanCommit,scanRestore;
    internal static void Scan(string path) {
        if (path==null) {
            if (!scanCommit) return;
            scanCommit=false; path=FileAt(app,"Keye.exe");
        } else {
            if (!scanRestore || Path.GetFileName(path)!="Keye.exe") return;
            scanRestore=false;
        }
        var reader=File.Open(path, FileMode.Open, FileAccess.Read, FileShare.None);
        new Thread(delegate(){Thread.Sleep(420);reader.Dispose();}).Start();
    }
    static bool failEntrySwitch;
    static readonly string[] names={"Keye.exe",@"setup\KeyeUpdate.exe",@"app\ui\index.html","NOTICE","README.md"};
    static string FileAt(string folder,string file){return Path.Combine(folder,file);}
    static void Put(string folder,string file,string text){
        string dest=FileAt(folder,file);
        Directory.CreateDirectory(Path.GetDirectoryName(dest));
        File.WriteAllText(dest,text);
    }
    static void Check(bool value,string name){
        if(!value)throw new Exception(name);
        Console.WriteLine("PASS "+name);
    }
    static void Fixture(string folder,string version){
        var lines=new List<string>();
        foreach(var name in names){
            Put(folder,name,version+" "+name);
            lines.Add(UpgradeGuard.Hash(FileAt(folder,name))+"  "+name);
        }
        Put(folder,@"setup\installed.sha256",String.Join("\n",lines)+"\n");
    }
    static UpgradeGuard Guard(){return new UpgradeGuard(app,source,inventory,proof);}
    static string Data(string folder){
        var list=new List<string>();
        foreach(var file in Directory.GetFiles(folder,"*",SearchOption.AllDirectories))
            list.Add(file.Substring(folder.Length)+":"+UpgradeGuard.Hash(file));
        return String.Join("|",list.OrderBy(x=>x));
    }
    // The test build substitutes just the OS switch call. All staging, dispatch,
    // error classification, recovery, and verification use the production code.
    internal static void Replace(string next,string dest,string backup){
        count++;
        if(failEntrySwitch && Path.GetFileName(dest)=="Keye.exe"){
            File.Move(dest,backup);
            throw new IOException("synthetic Win32 1177",unchecked((int)0x80070499));
        }
        if(count==2){
            File.Delete(dest);
            throw new UnauthorizedAccessException("synthetic rename refusal");
        }
        File.Replace(next,dest,backup);
    }
    public static int Main(string[] args){
        app=FileAt(args[0],"旧版 目录");source=FileAt(args[0],"source");
        proof=FileAt(args[0],"guard.log");
        Fixture(app,"old");Fixture(source,"new");
        inventory=UpgradeGuard.Hash(FileAt(source,@"setup\installed.sha256"));
        Put(app,@"转换文件\我正在教的课.htmlppt","teacher-owned");
        string original=Data(app);
        string pending=FileAt(app,@".keye-upgrade\pending.json");
        var guard=Guard();
        count=0;
        Check(guard.Run("begin",0)==22&&count==2&&Data(app)==original,"code 5 after one switch and loss of second name restores entire old tree");
        count=100;
        failEntrySwitch=true;
        Check(guard.Run("begin",0)==22 && Data(app)==original && !File.Exists(pending) &&
              File.ReadAllText(proof).Contains("switch-refused-replace Keye.exe IOException 80070499"),
              "1177 after the old name moved restores and verifies the entry");
        failEntrySwitch=false;
        using(var hold=File.Open(FileAt(app,"Keye.exe"),FileMode.Open,FileAccess.Read,FileShare.Read))
            Check(guard.Run("begin",0)==21&&Data(app)==original,"locked before first write");
        using(var scan=File.Open(FileAt(source,"Keye.exe"),FileMode.Open,FileAccess.Read,FileShare.None)){
            var release=new Thread(delegate(){Thread.Sleep(420);scan.Dispose();});
            release.Start();
            Check(guard.Run("begin",0)==0&&guard.Run("undo",0)==0&&Data(app)==original,"bounded transient staging lock, full check and restore");
            release.Join();
        }
        Put(source,"Keye.exe","damaged");
        Check(guard.Run("begin",0)==23&&Data(app)==original,"reject corrupted staged entry point");
        Fixture(source,"new");
        Check(guard.Run("begin",0)==0&&File.Exists(pending),"pending is durable");
        string changed=FileAt(app,"NOTICE");
        string prior=File.ReadAllText(changed);
        Put(app,"NOTICE","concurrent change");
        Check(guard.Run("commit",0)==25 && File.Exists(pending)&&File.ReadAllText(changed)=="concurrent change"&&
            File.ReadAllText(FileAt(app,"Keye.exe"))=="old Keye.exe","preserve external edit, restore other files and report incomplete");
        Put(app,"NOTICE",prior);
        Check(Guard().Run("undo",0)==0&&Data(app)==original,"reopen transaction for idempotent recovery");
        Check(guard.Run("begin",0)==0,"start interrupted run");
        string j=File.ReadAllText(pending);
        File.WriteAllText(pending,j.Replace("Keye.exe","..\\\\unrelated"));
        Check(Guard().Run("undo",0)==25&&File.Exists(pending),"reject invalid journal path");
        File.WriteAllText(pending,j);
        Check(Guard().Run("begin",0)==0&&Guard().Run("undo",0)==0&&Data(app)==original,"automatic recovery then repeat upgrade");
        Check(guard.Run("begin",0)==0,"start rollback with lock");
        using(var hold=File.Open(FileAt(app,"Keye.exe"),FileMode.Open,FileAccess.Read,FileShare.Read))
            Check(guard.Run("undo",0)==25&&File.Exists(pending),"locked rollback keeps backup");
        Check(Guard().Run("undo",0)==0&&Data(app)==original,"unlock and recover");
        File.Delete(FileAt(app,"NOTICE"));
        Check(guard.Run("begin",0)==0&&!File.Exists(changed),"missing file remains assigned to installer");
        Check(guard.Run("commit",0)!=0&&!File.Exists(changed)&&!File.Exists(pending),"incomplete install rejected");
        Check(guard.Run("begin",0)==0,"repair");
        File.Copy(FileAt(source,"NOTICE"),changed);
        scanCommit=true;
        Check(guard.Run("commit",0)==0&&!scanCommit,"final entry verification waits on a transient reader");
        Check(!Directory.Exists(Path.GetDirectoryName(pending)),"verified install clears transaction");
        string exact=Data(app);
        Put(app,"Keye.exe","prior build");
        scanRestore=true;
        Check(Guard().Run("begin",0)==0&&Guard().Run("undo",0)==0&&!scanRestore&&
              File.ReadAllText(FileAt(app,"Keye.exe"))=="prior build"&&!File.Exists(pending),
              "rollback verifies a briefly occupied entry without repeating the switch");
        Check(Guard().Run("begin",0)==0&&Guard().Run("commit",0)==0&&Data(app)==exact,"subsequent upgrade verified");
        foreach(var n in names)Check(UpgradeGuard.Hash(FileAt(app,n))==UpgradeGuard.Hash(FileAt(source,n)),"digest "+n);
        Check(File.ReadAllText(FileAt(app,@"转换文件\我正在教的课.htmlppt"))=="teacher-owned","preserve teacher documents");
        Check(Guard().Run("begin",0)==0&&Guard().Run("commit",0)==0&&!File.Exists(pending),"same-version reinstall");
        return 0;
    }
}
