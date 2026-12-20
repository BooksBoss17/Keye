using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Diagnostics;
using Microsoft.Win32;

// Shared by the editor and the detached installer. No paths, commands, or
// download hosts are taken from a web page or from the release notes.
internal static class UpdateProtocol {
    internal const string Modulus = "xmm6vf25QFGAO4Gh1/oyKMFHwETQL3Ik9QE+WY/dboX1Xb/PS61ZJlk5spMo5ISN1HFneGWNnIPTPadCzxUZTkh8dhuF7umPzLdI6sO+skviNRXeIdyhDgNr9dzZXfmMY4KvtYBV+zy+8ho54eM4Ue90SUCi+uZrFc3b+yA2VfhOYS5+yhS56bcdcLSlPb415drrU1HyTtqGBj0fD64g3driGEHkn8TgH4vYDEzwtlcS/UiOJGIGFNW4GgvBLaA2PgJWDDxaQ2BsxUxaqHjrPZtVtzpi/P7elwEPZUjUmYUHlyjv+7hmKTTffHhkha8N9Qwf+NUcHUSppb0J+2uQgaZfTZgM6mkocMUUui2qufMYPKQi2058mbpIR2sOWkGIksckeXqt89uvpHL4Hv8rBxR01uJj1d8dEBqFd9A17Mrrnhkjmj8EJ+lzR/6MK/hGvCy8hHlFWZdr7I68IpRbKrLC/xamwYKlsD2LBDrh5Mw3TICi6dF5O2sOAUat0b1p";
    internal const string Repo = "https://github.com/BooksBoss17/Keye/releases/";
    internal const string Official = "https://classpagestudio.cn/download/";
    internal const string OfficialFeed = Official+"Keye-Update.json";
    internal const string Feed = Repo+"latest/download/Keye-Update.json";
    internal const string Accelerator = "https://gh-proxy.org/";
    internal const string Asset = "Keye-Setup-x64.exe";
    internal const string Registration = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\ClasspageStudio.Desktop_is1";
    internal const int Limit=32768;

    internal sealed class Release {
        public string product {get;set;}
        public string version {get;set;}
        public long bytes {get;set;}
        public string sha256 {get;set;}
        public string notes {get;set;}
        internal string Url {get{return Repo+"download/v"+version+"/"+Asset;}}
    }
    sealed class Envelope {
        public string payload {get;set;}
        public string signature {get;set;}
    }
    internal static string Folder {
        get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ClasspageStudio","updates");}
    }
    internal static string AppVersion(string root) {
        var info=FileVersionInfo.GetVersionInfo(Path.Combine(root,"Keye.exe"));
        return new Version(info.FileMajorPart,info.FileMinorPart,info.FileBuildPart).ToString();
    }
    internal static string InstallRoot(){
        using(var entry=Registry.CurrentUser.OpenSubKey(Registration)){
            var value=entry==null?null:entry.GetValue("InstallLocation") as string;
            if(String.IsNullOrEmpty(value) || !Path.IsPathRooted(value))return "";
            return Path.GetFullPath(value).TrimEnd('\\');
        }
    }
    internal static Version Number(string value){
        if(!Regex.IsMatch(value??"", @"\A(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\z"))
            throw new InvalidDataException();
        return new Version(value);
    }
    internal static string Hash(Stream stream){
        using(var hash=SHA256.Create())return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
    }
    internal static string HashFile(string file){
        using(var s=File.OpenRead(file))return Hash(s);
    }
    internal static Release Verify(byte[] document){
        if(document==null || document.Length<32 || document.Length>Limit)throw new InvalidDataException();
        var json=new JavaScriptSerializer{MaxJsonLength=Limit,RecursionLimit=5};
        var utf8=new UTF8Encoding(false,true);
        try{
            var e=json.Deserialize<Envelope>(utf8.GetString(document));
            if(e==null || e.payload==null || e.signature==null)throw new InvalidDataException();
            var bytes=Convert.FromBase64String(e.payload);
            using(var rsa=new RSACryptoServiceProvider(new CspParameters(24){Flags=CspProviderFlags.CreateEphemeralKey})){
                rsa.PersistKeyInCsp=false;
                rsa.ImportParameters(new RSAParameters{Modulus=Convert.FromBase64String(Modulus),Exponent=new byte[]{1,0,1}});
                if(!rsa.VerifyData(bytes,"SHA256",Convert.FromBase64String(e.signature)))throw new InvalidDataException();
            }
            var r=json.Deserialize<Release>(utf8.GetString(bytes));
            if(r==null || r.product!="Keye.Windows.x64" || r.bytes<1048576 || r.bytes>536870912 ||
               !Regex.IsMatch(r.sha256??"",@"\A[0-9a-f]{64}\z") || r.notes==null || r.notes.Length>1500)
                throw new InvalidDataException();
            Number(r.version);
            return r;
        }catch(InvalidDataException){throw;}
        catch(Exception ex){throw new InvalidDataException("更新清单签名或内容无效。",ex);}
    }
    internal static void CheckPackage(Stream input,Release release){
        input.Position=0;
        if(input.Length!=release.bytes || Hash(input)!=release.sha256)throw new InvalidDataException();
    }
    // A scanner or a second reader can hold an NTFS handle briefly. Retry
    // only the local operation. Never resend a request or retry a failed check.
    internal static T LocalFile<T>(CancellationToken token,Func<T> operation){
        for(int attempt=0;;attempt++){
            token.ThrowIfCancellationRequested();
            try{return operation();}
            catch(Exception ex){
                if(attempt>=4 || !(ex is IOException || ex is UnauthorizedAccessException))throw;
                int code=ex.HResult & 65535;
                if(code!=5 && code!=32 && code!=33 && code!=1175)throw;
                int ms=20<<attempt;
                if(token.CanBeCanceled)token.WaitHandle.WaitOne(ms);
                else Thread.Sleep(ms);
            }
        }
    }
    internal static void Store(string path,byte[] data,CancellationToken token=default(CancellationToken)){
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        string tmp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try{
            using(var s=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                s.Write(data,0,data.Length);s.Flush(true);
            }
            LocalFile(token,delegate {
                if(File.Exists(path))File.Replace(tmp,path,null);
                else File.Move(tmp,path);
                return true;
            });
        }finally{if(File.Exists(tmp))File.Delete(tmp);}
    }
    internal static FileStream Lock(string folder){
        Directory.CreateDirectory(folder);
        return new FileStream(Path.Combine(folder,"update.lock"),FileMode.OpenOrCreate,FileAccess.Write,FileShare.None);
    }
}
