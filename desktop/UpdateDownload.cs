using System;
using System.Globalization;
using System.IO;
using System.Net;
using System.Threading;
using Release=UpdateProtocol.Release;

internal sealed class UpdateDownload {
    internal const string Website="可页官网", GitHub="GitHub", Mirror="GH-Proxy";
    internal sealed class ReleaseChangedException : Exception {}
    internal static string[] Routes(bool accelerated){
        return accelerated ? new[]{Website,GitHub,Mirror} : new[]{Website,GitHub};
    }
    internal static string Address(string source,Release release){
        if(source==Website)return release==null?UpdateProtocol.OfficialFeed:UpdateProtocol.Official+UpdateProtocol.Asset;
        if(source!=GitHub && source!=Mirror)throw new InvalidDataException();
        return (source==Mirror?UpdateProtocol.Accelerator:"")+(release==null?UpdateProtocol.Feed:release.Url);
    }
    // The optional proxy sees only public release URLs. Never forward cookies,
    // client identifiers, credentials or local paths to a download service.
    internal static bool Allowed(Uri u){
        return u!=null && u.IsAbsoluteUri && u.Scheme=="https" && u.IsDefaultPort && u.UserInfo=="" &&
            (u.AbsoluteUri==UpdateProtocol.OfficialFeed || u.AbsoluteUri==UpdateProtocol.Official+UpdateProtocol.Asset ||
             u.Host=="github.com" || u.Host=="release-assets.githubusercontent.com" ||
             u.Host=="objects.githubusercontent.com" || u.Host=="gh-proxy.org");
    }
    static void Request(string address,long offset,CancellationToken token,Action<HttpWebResponse> read){
        // The .NET Framework compiler can otherwise select TLS 1.0 on Windows.
        if((int)ServicePointManager.SecurityProtocol!=0 && (ServicePointManager.SecurityProtocol & SecurityProtocolType.Tls12)==0)
            ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
        var uri=new Uri(address);
        for(int i=0;i<6;i++){
            token.ThrowIfCancellationRequested();
            if(!Allowed(uri) || (i>0 && address.StartsWith(UpdateProtocol.Official,StringComparison.Ordinal)))throw new InvalidDataException();
            var req=(HttpWebRequest)WebRequest.Create(uri);
            req.UserAgent="Keye-Windows-Update/1";
            req.AllowAutoRedirect=false;
            req.Timeout=12000;req.ReadWriteTimeout=18000;req.KeepAlive=false;
            req.CachePolicy=new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
            if(offset>0)req.AddRange(offset);
            using(token.Register(req.Abort)){
                HttpWebResponse response;
                try{response=(HttpWebResponse)req.GetResponse();}
                catch(WebException ex){
                    var http=ex.Response as HttpWebResponse;
                    bool invalidRange=http!=null && offset>0 && (int)http.StatusCode==416;
                    if(ex.Response!=null)ex.Response.Dispose();
                    token.ThrowIfCancellationRequested();
                    if(invalidRange)throw new InvalidDataException();
                    throw;
                }
                using(response){
                    int code=(int)response.StatusCode;
                    if(code==301||code==302||code==303||code==307||code==308){
                        string redirect=response.Headers["Location"];
                        if(String.IsNullOrWhiteSpace(redirect))throw new InvalidDataException();
                        uri=new Uri(uri,redirect);
                        continue;
                    }
                    read(response);return;
                }
            }
        }
        throw new InvalidDataException();
    }
    internal static byte[] Manifest(string source,CancellationToken token){
        byte[] raw=null;
        using(var limit=CancellationTokenSource.CreateLinkedTokenSource(token)){
            limit.CancelAfter(25000);
            Request(Address(source,null),0,limit.Token,delegate(HttpWebResponse r){
                if(r.StatusCode!=HttpStatusCode.OK || r.ContentLength>UpdateProtocol.Limit)throw new InvalidDataException();
                using(var output=new MemoryStream())
                using(var input=r.GetResponseStream()){
                    var buf=new byte[4096];int n;
                    while((n=input.Read(buf,0,buf.Length))>0){
                        if(output.Length+n>UpdateProtocol.Limit)throw new InvalidDataException();
                        output.Write(buf,0,n);
                    }
                    raw=output.ToArray();
                }
            });
        }
        return raw;
    }
    // A failed signature or a replay must never become the new high-water mark.
    internal static Tuple<Release,byte[]> Resolve(bool accelerated,string local,string highest,
            CancellationToken token,Func<string,CancellationToken,byte[]> read){
        Exception last=null;
        foreach(string route in Routes(accelerated)){
            token.ThrowIfCancellationRequested();
            try{
                var raw=read(route,token);
                var next=UpdateProtocol.Verify(raw);
                if(UpdateProtocol.Number(next.version)<UpdateProtocol.Number(local) ||
                   (!String.IsNullOrEmpty(highest) && UpdateProtocol.Number(next.version)<UpdateProtocol.Number(highest)))
                    throw new InvalidDataException();
                return Tuple.Create(next,raw);
            }catch(Exception ex){
                token.ThrowIfCancellationRequested();
                // The per-source deadline is independent of the user's cancellation.
                if(!(ex is WebException || ex is IOException || ex is OperationCanceledException ||
                     ex is InvalidDataException || ex is UriFormatException))throw;
                if(last==null || ex is InvalidDataException)last=ex;
            }
        }
        throw last;
    }
    internal static void Append(Stream input,FileStream file,long expected,int code,string range,long length,
                                CancellationToken token,Action<long> report){
        long at=file.Length;
        if(code==200)at=0;
        else if(code!=206 || range!=String.Format(CultureInfo.InvariantCulture,"bytes {0}-{1}/{2}",at,expected-1,expected))
            throw new InvalidDataException();
        if(length>=0 && length!=expected-at)throw new InvalidDataException();
        if(at==0)file.SetLength(0);
        file.Position=at;
        byte[] buf=new byte[65536];int n;
        report(at);
        while((n=input.Read(buf,0,buf.Length))>0){
            token.ThrowIfCancellationRequested();
            if(file.Position+n>expected)throw new InvalidDataException();
            file.Write(buf,0,n);
            report(file.Position);
        }
        file.Flush(true);
        if(file.Length!=expected)throw new EndOfStreamException();
    }
    internal static string PackagePath(string folder, Release release){
        return Path.Combine(folder,"Keye-"+release.sha256+".exe");
    }
    static void Transfer(string route,Release release,FileStream stream,CancellationToken token,Action<long,string> report){
        Request(Address(route,release),stream.Length,token,delegate(HttpWebResponse r){
            using(var input=r.GetResponseStream())
                Append(input,stream,release.bytes,(int)r.StatusCode,r.Headers["Content-Range"],
                       r.ContentLength,token,delegate(long size){report(size,route);});
        });
    }
    static bool Rotated(Release release,CancellationToken token){
        try{
            var current=UpdateProtocol.Verify(Manifest(Website,token));
            return UpdateProtocol.Number(current.version)>UpdateProtocol.Number(release.version);
        }catch(Exception){token.ThrowIfCancellationRequested();return false;}
    }
    internal static void Fetch(Release release,string folder,bool accelerated,CancellationToken token,Action<long,string> report){
        FetchFrom(release,folder,accelerated,token,report,Transfer,Rotated);
    }
    internal static void FetchFrom(Release release,string folder,bool accelerated,CancellationToken token,
            Action<long,string> report,Action<string,Release,FileStream,CancellationToken,Action<long,string>> transfer,
            Func<Release,CancellationToken,bool> rotated){
        string package=PackagePath(folder,release),part=package+".part";
        token.ThrowIfCancellationRequested();
        if(File.Exists(package)){
            try{
                using(var stream=File.OpenRead(package))UpdateProtocol.CheckPackage(stream,release);
                return;
            }catch(InvalidDataException){File.Delete(package);}
        }
        bool invalid=false;
        foreach(string route in Routes(accelerated)){
            // A previously damaged prefix needs one clean retry on the same source,
            // even on machines that cannot access either fallback.
            for(int attempt=0;attempt<2;attempt++){
                token.ThrowIfCancellationRequested();
                bool resumed=false;
                try{
                    using(var stream=new FileStream(part,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)){
                        if(stream.Length>release.bytes)stream.SetLength(0);
                        resumed=stream.Length>0;
                        if(stream.Length<release.bytes)transfer(route,release,stream,token,report);
                        token.ThrowIfCancellationRequested();
                        UpdateProtocol.CheckPackage(stream,release);
                    }
                    token.ThrowIfCancellationRequested();
                    File.Move(part,package);return;
                }catch(InvalidDataException){
                    token.ThrowIfCancellationRequested();
                    invalid=true;
                    if(File.Exists(part))File.Delete(part);
                    // The fixed URL may already point to the next signed release.
                    if(route==Website && rotated(release,token))throw new ReleaseChangedException();
                    if(resumed && attempt==0)continue;
                }catch(WebException){token.ThrowIfCancellationRequested();}
                 catch(IOException){token.ThrowIfCancellationRequested();}
                 catch(UriFormatException){token.ThrowIfCancellationRequested();}
                break;
            }
        }
        if(invalid)throw new InvalidDataException();
        throw new IOException("下载未完成。");
    }
}
