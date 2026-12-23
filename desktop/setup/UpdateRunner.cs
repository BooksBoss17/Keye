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
        var hashes=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        var file=Safe(root,ListName);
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
        hashes.Add(ListName,UpdateProtocol.HashFile(file));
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
    static string InstallHint(string run){
        try{
            string file=Path.Combine(run,"install.log");
            if(!File.Exists(file))return "";
            foreach(var line in File.ReadLines(file)){
                var m=Regex.Match(line,@"Keye upgrade (?:begin|commit) result=(2[1-7])\s*$");
                if(!m.Success)continue;
                switch(m.Groups[1].Value){
                    case "21": return "有文件正在使用，请先关闭正在使用可页的应用。";
                    case "22": return "Windows 拒绝替换文件，请核对安装目录权限和系统防护记录。";
                    case "23": return "安装文件校验未通过，请重新下载安装包。";
                    case "27": return "新文件仍被占用，请稍后再试。";
                    case "24": return "安装盘空间不足，请清理空间后重试。";
                    case "25": return "请保留更新备份并重新运行同一安装包进行修复。";
                }
            }
        }catch(IOException){}catch(UnauthorizedAccessException){}
        return "";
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
        foreach(var kv in originals){
            var file=Safe(root,kv.Key);
            if(UpdateProtocol.HashFile(file)!=kv.Value)throw new InvalidDataException();
            if(copied.Add(kv.Value)){
                var dest=Safe(backup,kv.Value);
                SaveCopy(file,dest);
                if(UpdateProtocol.HashFile(dest)!=kv.Value)throw new InvalidDataException();
            }
            map.Add(kv.Value+"  "+kv.Key);
        }
        File.WriteAllLines(Path.Combine(backup,"files.sha256"),map);
        try{
            if(install()!=0 || versionAt(root)!=version)throw new InvalidDataException();
            Validate(root,Inventory(root));
            return true;
        }catch(Exception){
            Recover(root,backup,originals);
            return false;
        }
    }
    static bool EditorOpen(){
        Mutex other;
        if(!Mutex.TryOpenExisting("Keye.Desktop.Editor",out other))return false;
        other.Dispose();return true;
    }
    static int Install(string root,string package,string run){
        string args="/VERYSILENT /SP- /SUPPRESSMSGBOXES /NORESTART /NOCLOSEAPPLICATIONS /NORESTARTAPPLICATIONS /DIR=\""+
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
                        return Install(root,package,run);
                    },UpdateProtocol.AppVersion);
                }
                if(!success){
                    using(var entry=Registry.CurrentUser.OpenSubKey(UpdateProtocol.Registration,true)){
                        if(entry!=null)entry.SetValue("DisplayVersion",oldVersion);
                    }
                    Alert("更新未完成，已恢复并核对旧版程序。文稿仍保留在原位置。"+InstallHint(run));
                }else{
                    try{File.Delete(package);}catch(IOException){}catch(UnauthorizedAccessException){}
                    try{
                        var inventory=Safe(backup,"files.sha256");
                        foreach(var line in File.ReadAllLines(inventory)){
                            if(Regex.IsMatch(line,"^[0-9a-f]{64}  "))File.Delete(Safe(backup,line.Substring(0,64)));
                        }
                        File.Delete(inventory);Directory.Delete(backup);
                    }catch(IOException){}catch(UnauthorizedAccessException){}
                }
            }
            if(!EditorOpen()){
                using(Process.Start(new ProcessStartInfo(Path.Combine(root,"Keye.exe")){
                    UseShellExecute=false,WorkingDirectory=root})){}
            }
            return success?0:1;
        }catch(Exception){
            Alert(started?"无法确认升级结果。请保留更新备份，关闭占用程序并重新运行同一安装包。备份位置 "+run:
                "更新未开始。原程序尚未替换，请检查磁盘空间、文件占用及下载完整性。");
            return 1;
        }
    }
}
