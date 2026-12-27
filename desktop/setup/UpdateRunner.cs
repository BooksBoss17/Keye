// Built separately from Keye.exe. Only the registered per-user installation
// is eligible. The signed release does not supply a command line or path.
using System;
using System.IO;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using System.Text.RegularExpressions;
using Release=UpdateProtocol.Release;

internal static class UpdateRunner {
    const string ListName=@"setup\installed.sha256";
    static string Safe(string root,string relative){
        if(String.IsNullOrEmpty(relative) || relative.Contains(":") || relative.Contains("/") ||
            Path.IsPathRooted(relative))throw new InvalidDataException();
        var file=root;
        foreach(string part in relative.Split('\\')){
            if(part.Length==0 || part=="." || part==".." || part.TrimEnd(' ','.')!=part)throw new InvalidDataException();
            file=Path.Combine(file,part);
            if((File.Exists(file)||Directory.Exists(file)) && (File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)
                throw new InvalidDataException();
        }
        return file;
    }
    static Dictionary<string,string> Inventory(string root){
        var file=Safe(root,ListName);
        var hashes=ReadInventory(root,file);
        hashes.Add(ListName,UpdateProtocol.HashFile(file));
        return hashes;
    }
    static Dictionary<string,string> ReadInventory(string root,string file){
        var hashes=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(var line in File.ReadAllLines(file)){
            if(line.Length<=66 || line.Substring(64,2)!="  " || !Regex.IsMatch(line.Substring(0,64),"^[0-9A-Fa-f]{64}$"))
                throw new InvalidDataException();
            var name=line.Substring(66);
            Safe(root,name);
            if(name.Contains("\\") && !(name.StartsWith("setup\\") || name.StartsWith("runtime\\") ||
                name.StartsWith("native\\") || name.StartsWith("app\\")))throw new InvalidDataException();
            hashes.Add(name,line.Substring(0,64).ToLowerInvariant());
        }
        if(!hashes.ContainsKey("Keye.exe") || !hashes.ContainsKey(@"setup\KeyeUpdate.exe"))
            throw new InvalidDataException();
        return hashes;
    }
    static void Validate(string root,Dictionary<string,string> hashes){
        foreach(var kv in hashes)
            if(UpdateProtocol.HashFile(Safe(root,kv.Key))!=kv.Value)throw new InvalidDataException();
    }
    static void SaveCopy(string source,string target){
        Directory.CreateDirectory(Path.GetDirectoryName(target));
        File.Copy(source,target,false);
    }
    static void Recover(string root,string backup,Dictionary<string,string> files){
        // The incoming installer may also be undoing an interrupted switch.
        using(var gate=new Mutex(false,"Keye.Desktop.SetupFiles")){
            try {if(!gate.WaitOne(45000))throw new IOException();}
            catch(AbandonedMutexException){}
            try {
                var valid=new HashSet<string>();
                bool incomplete=false;
                foreach(var kv in files) {
                    try{
                        var target=Safe(root,kv.Key);
                        if(File.Exists(target)&&UpdateProtocol.HashFile(target)==kv.Value)continue;
                        var copy=Safe(backup,kv.Value);
                        if(!valid.Contains(kv.Value)){
                            if(UpdateProtocol.HashFile(copy)!=kv.Value)throw new InvalidDataException();
                            valid.Add(kv.Value);
                        }
                        if(!File.Exists(target)){
                            // Never require another rename just to recover a missing entry point.
                            SaveCopy(copy,target);
                        }else{
                            string temp=Path.Combine(root,".keye-"+Guid.NewGuid().ToString("N"));
                            string spare=temp+".previous";
                            SaveCopy(copy,temp);
                            if(UpdateProtocol.HashFile(temp)!=kv.Value)throw new InvalidDataException();
                            File.Replace(temp,target,spare);
                            if(UpdateProtocol.HashFile(target)!=kv.Value)throw new InvalidDataException();
                            File.Delete(spare);
                        }
                    }catch(Exception){incomplete=true;}
                }
                if(incomplete||File.Exists(Safe(root,@".keye-upgrade\pending.json")))
                    throw new IOException("无法核实完整恢复，请保留备份。");
                Validate(root,files);
            } finally {gate.ReleaseMutex();}
        }
    }
    internal static string InstallHint(string run){
        try{
            string file=Path.Combine(run,"install.log");
            if(!File.Exists(file))return "";
            string code=null;
            bool lostName=false;
            foreach(var line in File.ReadLines(file)){
                if(line.Contains("switch-refused-replace Keye.exe IOException 80070499"))lostName=true;
                var m=Regex.Match(line,@"Keye upgrade (?:begin|check|commit|undo) result=(2[1-7])\s*$");
                if(m.Success)code=m.Groups[1].Value;
            }
            if(lostName && code=="22")
                return "Windows 未能把新文件移到 Keye.exe 的位置（1177）。请检查文件占用和防护记录。";
            switch(code){
                    case "21": return "有文件正在使用，请先关闭正在使用可页的应用。";
                    case "22": return "Windows 拒绝替换文件，请核对安装目录权限和系统防护记录。";
                    case "23": return "安装文件校验未通过，请重新下载安装包。";
                    case "27": return "新文件仍被占用，请稍后再试。";
                    case "24": return "安装盘空间不足，请清理空间后重试。";
                    case "25": return "请保留更新备份并重新运行同一安装包进行修复。";
            }
        }catch(IOException){}catch(UnauthorizedAccessException){}
        return "";
    }
    static void Record(string run,string state){
        try{
            File.AppendAllText(Safe(run,"update-result.log"),DateTime.UtcNow.ToString("o")+" "+state+Environment.NewLine);
        }catch(IOException){}catch(UnauthorizedAccessException){}catch(InvalidDataException){}
    }
    internal static string CheckEntry(string root,string expected){
        string program=Safe(root,"Keye.exe");
        if(File.Exists(Safe(root,@".keye-upgrade\pending.json")) ||
           UpdateProtocol.HashFile(program)!=expected)throw new InvalidDataException();
        return program;
    }
    // A rollback only ever restores app-owned files, never presentations
    // or the user's database. Never clean an arbitrary caller-provided tree.
    internal static bool Apply(string root,string backup,string version,Func<int> install,Func<string,string> versionAt){
        var originals=Inventory(root);
        if(Directory.Exists(backup))throw new IOException();
        // Flatten deep native dependency paths. Repeated files share a single
        // snapshot, identified by content rather than an untrusted path.
        Directory.CreateDirectory(backup);
        var copied=new HashSet<string>();
        var map=new List<string>();
        // Write the index before copying, so an interrupted backup is also identifiable.
        foreach(var kv in originals)map.Add(kv.Value+"  "+kv.Key);
        File.WriteAllLines(Path.Combine(backup,"files.sha256"),map);
        foreach(var kv in originals){
            var file=Safe(root,kv.Key);
            if(UpdateProtocol.HashFile(file)!=kv.Value)throw new InvalidDataException();
            if(copied.Add(kv.Value)){
                var dest=Safe(backup,kv.Value);
                SaveCopy(file,dest);
                if(UpdateProtocol.HashFile(dest)!=kv.Value)throw new InvalidDataException();
            }
        }
        try{
            if(install()!=0 || versionAt(root)!=version)throw new InvalidDataException();
            Validate(root,Inventory(root));
            return true;
        }catch(Exception){
            Recover(root,backup,originals);
            return false;
        }
    }
    // A successful editor navigation asks the installed updater to retire completed
    // transactions. This also covers a manual reinstall after a failed update.
    static bool PlainDirectory(string path){
        for(var d=new DirectoryInfo(path);d!=null;d=d.Parent)
            if(!d.Exists || (d.Attributes&FileAttributes.ReparsePoint)!=0)return false;
        return true;
    }
    static Dictionary<string,string> Snapshot(string path){
        var map=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(string line in File.ReadLines(path)){
            if(line.Length<=66 || line.Substring(64,2)!="  " ||
               !Regex.IsMatch(line.Substring(0,64),@"\A[0-9a-f]{64}\z"))throw new InvalidDataException();
            // These paths are keys for comparison only. Never use them as deletion targets.
            string key=line.Substring(66);
            if(key.Contains(":") || key.Contains("/") || Path.IsPathRooted(key) ||
               Array.Exists(key.Split('\\'),p=>p.Length==0 || p=="." || p==".."))
                throw new InvalidDataException();
            map.Add(key,line.Substring(0,64));
        }
        if(!map.ContainsKey("Keye.exe") || !map.ContainsKey(@"setup\KeyeUpdate.exe") ||
           !map.ContainsKey(ListName))throw new InvalidDataException();
        return map;
    }
    static bool SameFiles(Dictionary<string,string> current,Dictionary<string,string> snapshot){
        if(current.Count!=snapshot.Count)return false;
        foreach(var kv in snapshot){
            string hash;
            if(!current.TryGetValue(kv.Key,out hash) || hash!=kv.Value)return false;
        }
        return true;
    }
    static void Retire(string root,string run,string folder,Version current,Dictionary<string,string> installed){
        if(!Regex.IsMatch(Path.GetFileName(run),@"\Arun-[a-f0-9]{32}\z") || !PlainDirectory(run))return;
        var previous=Safe(run,"previous");
        if(!PlainDirectory(previous))return;
        var index=Safe(previous,"files.sha256");
        var feed=Safe(run,"update.json");
        if(!File.Exists(index) || !File.Exists(feed) ||
           new FileInfo(feed).Length>UpdateProtocol.Limit || new FileInfo(index).Length>4194304)return;
        var release=UpdateProtocol.Verify(File.ReadAllBytes(feed));
        var snapshot=Snapshot(index);
        bool upgraded=current>=UpdateProtocol.Number(release.version);
        if(!upgraded && !SameFiles(installed,snapshot))return;
        string oldList=Safe(previous,snapshot[ListName]);
        if(File.Exists(oldList)){
            var original=ReadInventory(root,oldList);
            original.Add(ListName,UpdateProtocol.HashFile(oldList));
            if(!SameFiles(original,snapshot))return;
        }

        // Ignore unknown files. Keep the map until the last known file is gone,
        // so interruption or a sharing violation can be retried next launch.
        var hashes=new HashSet<string>(snapshot.Values,StringComparer.Ordinal);
        var owned=new List<string>();
        foreach(var name in hashes){
            string file=Safe(previous,name);
            if(Directory.Exists(file))return;
            if(!File.Exists(file))continue;
            if(UpdateProtocol.HashFile(file)!=name)return;
            owned.Add(name);
        }
        CheckEntry(root,installed["Keye.exe"]);
        if(upgraded){
            string package=Safe(folder,"Keye-"+release.sha256+".exe");
            if(File.Exists(package) && new FileInfo(package).Length==release.bytes &&
               UpdateProtocol.HashFile(package)==release.sha256)File.Delete(package);
        }
        // Keep the old inventory until all data blobs have been retired.
        foreach(var name in owned)if(name!=snapshot[ListName])File.Delete(Safe(previous,name));
        if(owned.Contains(snapshot[ListName]))File.Delete(oldList);
        File.Delete(index);
        Record(run,"desktop-ready backup-retired");
        if(Directory.GetFileSystemEntries(previous).Length==0)Directory.Delete(previous,false);
    }
    internal static void Finish(string root,string folder,string version){
        if(!PlainDirectory(folder) || !PlainDirectory(root))return;
        Safe(folder,"update.lock");
        using(UpdateProtocol.Lock(folder))
        using(var gate=new Mutex(false,"Keye.Desktop.SetupFiles")){
            try{if(!gate.WaitOne(0))return;}catch(AbandonedMutexException){}
            try{
                if(File.Exists(Safe(root,@".keye-upgrade\pending.json")))return;
                var installed=Inventory(root);
                Validate(root,installed);
                var current=UpdateProtocol.Number(version);
                foreach(string run in Directory.EnumerateDirectories(folder,"run-*")){
                    try{Retire(root,run,folder,current,installed);}
                    catch(IOException){}catch(UnauthorizedAccessException){}catch(InvalidDataException){}
                    catch(ArgumentException){}
                }
            }finally{gate.ReleaseMutex();}
        }
    }
    static int FinishRegistered(){
        try{
            string root=UpdateProtocol.InstallRoot();
            if(String.IsNullOrEmpty(root) || !EditorOpen() ||
               !String.Equals(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'),Path.Combine(root,"setup"),
                   StringComparison.OrdinalIgnoreCase))return 2;
            Finish(root,UpdateProtocol.Folder,UpdateProtocol.AppVersion(root));
            return 0;
        }catch(Exception){return 1;}
    }
    static bool EditorOpen(){
        Mutex other;
        if(!Mutex.TryOpenExisting("Keye.Desktop.Editor",out other))return false;
        other.Dispose();return true;
    }
    static int Install(string root,string package,string run){
        string args="/VERYSILENT /KEYEUPDATE=1 /SP- /SUPPRESSMSGBOXES /NORESTART /NOCLOSEAPPLICATIONS /NORESTARTAPPLICATIONS /DIR=\""+
            root+"\" /LOG=\""+Path.Combine(run,"install.log")+"\"";
        using(var process=Process.Start(new ProcessStartInfo(package,args){UseShellExecute=false,WorkingDirectory=run})){
            process.WaitForExit();
            return process.ExitCode;
        }
    }
    static void Alert(string message){
        MessageBox.Show(message,"可页更新",MessageBoxButtons.OK,MessageBoxIcon.Information);
    }
    [STAThread] static int Main(string[] args){
        if(args.Length==1 && args[0]=="--finish")return FinishRegistered();
        int pid;
        if(args.Length!=2 || !Int32.TryParse(args[0],out pid) || pid<=0)return 2;
        var run=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        var folder=UpdateProtocol.Folder;
        bool started=false;
        try{
            if(!String.Equals(Path.GetDirectoryName(run),folder,StringComparison.OrdinalIgnoreCase) ||
                !Regex.IsMatch(Path.GetFileName(run),@"\Arun-[a-f0-9]{32}\z"))return 2;
            try{
                using(var parent=Process.GetProcessById(pid)){
                    if(!parent.WaitForExit(45000)){Alert("当前可页尚未关闭，更新已暂停。");return 3;}
                }
            }catch(ArgumentException){}
            string root=UpdateProtocol.InstallRoot();
            if(String.IsNullOrEmpty(root) || !File.Exists(Path.Combine(root,"Keye.exe")) ||
                (File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)return 2;
            string oldVersion=UpdateProtocol.AppVersion(root);
            string backup=Path.Combine(run,"previous");
            bool success;
            string verifiedEntry;
            using(UpdateProtocol.Lock(folder))
            using(var applying=new Mutex(false,"Keye.Desktop.Updating")){
                if(EditorOpen()){Alert("还有可页窗口打开。请先关闭，再到「关于可页」重新检查更新。");return 3;}
                var release=UpdateProtocol.Verify(File.ReadAllBytes(Path.Combine(run,"update.json")));
                if(release.sha256!=args[1] || UpdateProtocol.Number(release.version)<=UpdateProtocol.Number(oldVersion))return 2;
                var package=UpdateDownload.PackagePath(folder,release);
                using(var stream=File.Open(package,FileMode.Open,FileAccess.Read,FileShare.Read)){
                    UpdateProtocol.CheckPackage(stream,release);
                    success=Apply(root,backup,release.version,delegate{
                        if(EditorOpen())return 3;
                        started=true;
                        int code=Install(root,package,run);
                        Record(run,"installer-exit "+code);
                        return code;
                    },UpdateProtocol.AppVersion);
                }
                verifiedEntry=Inventory(root)["Keye.exe"];
                CheckEntry(root,verifiedEntry);
                Record(run,success?"install-verified":"rollback-verified");
                if(!success){
                    using(var entry=Registry.CurrentUser.OpenSubKey(UpdateProtocol.Registration,true)){
                        if(entry!=null)entry.SetValue("DisplayVersion",oldVersion);
                    }
                    Alert("更新未完成，已恢复并核对旧版程序。文稿仍保留在原位置。"+InstallHint(run));
                }
                // Keep the snapshot until the editor has loaded. The installed
                // updater can also finish an interrupted cleanup after repair.
            }
            if(!EditorOpen()){
                // A user may leave the recovery dialog open. Recheck the entry
                // after dismissal without ever replaying a rejected replacement.
                string program=CheckEntry(root,verifiedEntry);
                using(var child=Process.Start(new ProcessStartInfo(program){
                    UseShellExecute=false,WorkingDirectory=root})){
                    if(child==null)throw new IOException();
                    Record(run,"restart-requested");
                }
            }
            return success?0:1;
        }catch(Exception error){
            if(started)Record(run,"incomplete "+error.GetType().Name+" "+error.HResult.ToString("X8"));
            Alert(started?"无法确认可页能否正常启动。请保留备份，检查系统防护记录，再用官网完整安装包修复原目录。"+InstallHint(run)+" 备份位置 "+run:
                "更新未开始。原程序尚未替换，请检查磁盘空间、文件占用及下载完整性。");
            return 1;
        }
    }
}
