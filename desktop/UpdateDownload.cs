using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Release=UpdateProtocol.Release;

internal sealed class UpdateDownload {
    internal const string Website="可页官网", GitHub="GitHub", Mirror="GH-Proxy", Edge="可页 CDN";
    internal sealed class ReleaseChangedException : Exception {
        internal byte[] Signed;
    }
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
    internal static HttpWebRequest CreateRequest(Uri uri,string agent,int timeout){
        // The .NET Framework compiler can otherwise select TLS 1.0 on Windows.
        if((int)ServicePointManager.SecurityProtocol!=0 && (ServicePointManager.SecurityProtocol & SecurityProtocolType.Tls12)==0)
            ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
        var req=(HttpWebRequest)WebRequest.Create(uri);
        req.UserAgent=agent;
        req.AllowAutoRedirect=false;
        req.Timeout=timeout;req.ReadWriteTimeout=18000;req.KeepAlive=false;
        req.AutomaticDecompression=DecompressionMethods.None;
        req.UseDefaultCredentials=false;
        req.CachePolicy=new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
        return req;
    }
    static void Request(string address,long offset,CancellationToken token,Action<HttpWebResponse> read){
        var uri=new Uri(address);
        for(int i=0;i<6;i++){
            token.ThrowIfCancellationRequested();
            if(!Allowed(uri) || (i>0 && address.StartsWith(UpdateProtocol.Official,StringComparison.Ordinal)))throw new InvalidDataException();
            var req=CreateRequest(uri,"Keye-Windows-Update/1",12000);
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
        token.ThrowIfCancellationRequested();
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
        token.ThrowIfCancellationRequested();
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
    static byte[] Replacement(Release release,CancellationToken token){
        try{
            var data=Manifest(Website,token);
            var current=UpdateProtocol.Verify(data);
            return UpdateProtocol.Number(current.version)>UpdateProtocol.Number(release.version)?data:null;
        }catch(Exception){token.ThrowIfCancellationRequested();return null;}
    }
    internal static void Fetch(Release release,string folder,bool accelerated,CancellationToken token,Action<long,string> report){
        FetchUpdate(release,folder,accelerated,false,token,report);
    }
    internal static void FetchUpdate(Release release,string folder,bool accelerated,bool automatic,
                                     CancellationToken token,Action<long,string> report){
        byte[] replacement=null;
        try{
            FetchFrom(release,folder,accelerated,token,report,Transfer,delegate(Release r,CancellationToken t){
                replacement=Replacement(r,t);
                return replacement!=null;
            },automatic);
        }catch(ReleaseChangedException changed){
            changed.Signed=replacement;
            throw;
        }
    }
    internal static void FetchFrom(Release release,string folder,bool accelerated,CancellationToken token,
            Action<long,string> report,Action<string,Release,FileStream,CancellationToken,Action<long,string>> transfer,
            Func<Release,CancellationToken,bool> rotated,bool? automatic=null){
        string package=PackagePath(folder,release),part=package+".part";
        token.ThrowIfCancellationRequested();
        if(File.Exists(package)){
            try{
                using(var stream=File.OpenRead(package))UpdateProtocol.CheckPackage(stream,release);
                token.ThrowIfCancellationRequested();
                if(automatic.HasValue)UpdateCdn.Completed(folder,release);
                return;
            }catch(InvalidDataException){File.Delete(package);}
        }
        bool invalid=false;
        // The ticket service is an acceleration of the signed package only.
        // Keep manifest selection, the legacy website URL and mirror opt-in independent.
        var routes=new List<string>(Routes(accelerated));
        if(automatic.HasValue)routes.Insert(0,Edge);
        foreach(string route in routes){
            // A previously damaged prefix needs one clean retry on the same source,
            // even on machines that cannot access either fallback.
            for(int attempt=0;attempt<2;attempt++){
                token.ThrowIfCancellationRequested();
                bool resumed=false;
                try{
                    using(var stream=UpdateProtocol.LocalFile(token,
                            ()=>new FileStream(part,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None))){
                        if(stream.Length>release.bytes)stream.SetLength(0);
                        resumed=stream.Length>0;
                        if(stream.Length<release.bytes){
                            if(route==Edge)
                                UpdateCdn.Transfer(folder,release,automatic.Value,stream,token,report);
                            else transfer(route,release,stream,token,report);
                        }
                        token.ThrowIfCancellationRequested();
                        UpdateProtocol.CheckPackage(stream,release);
                    }
                    token.ThrowIfCancellationRequested();
                    UpdateProtocol.LocalFile(token,delegate {File.Move(part,package);return true;});
                    if(automatic.HasValue)UpdateCdn.Completed(folder,release);
                    return;
                }catch(UpdateCdn.Unavailable ex){
                    token.ThrowIfCancellationRequested();
                    if(ex.CheckVersion && rotated(release,token))throw new ReleaseChangedException();
                }catch(InvalidDataException){
                    token.ThrowIfCancellationRequested();
                    invalid=true;
                    if(File.Exists(part))File.Delete(part);
                    // The fixed URL may already point to the next signed release.
                    if(route==Website && rotated(release,token))throw new ReleaseChangedException();
                    if(resumed && attempt==0 && route!=Edge)continue;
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

// This component never accepts a URL from a ticket response. It builds one
// exact HTTPS address from the verified release and a constrained grant.
internal static class UpdateCdn {
    internal const string Endpoint=UpdateProtocol.Official+"Keye-Update-Ticket.json";
    const string Base="https://cdn.classpagestudio.cn/keye-v1/",Agent="Keye-Windows-Update/2";
    const int MaxReply=4096,MaxTickets=3;
    internal sealed class Unavailable : Exception {
        internal readonly bool CheckVersion,Expired;
        internal Unavailable(bool check=false,bool expired=false){CheckVersion=check;Expired=expired;}
    }
    sealed class Retry : Exception {}
    // Only the anonymous, per-release counting keys are kept across restarts.
    // Neither an authorization token nor any request URL is written to disk.
    sealed class Attempt {
        internal string Digest,Client,Transfer,Kind;
        internal long Started;
        internal static string PathFor(string folder){return Path.Combine(folder,"download-attempt.txt");}
        internal static Attempt Read(string folder,Release release){
            var path=PathFor(folder);
            if(!File.Exists(path) || new FileInfo(path).Length>256)return null;
            var fields=File.ReadAllText(path,Encoding.ASCII).Split('\n');
            long ticks,now=DateTime.UtcNow.Ticks;
            if(fields.Length!=5 || fields[0]!=release.sha256 ||
               !Int64.TryParse(fields[1],NumberStyles.None,CultureInfo.InvariantCulture,out ticks) ||
               ticks<=now-TimeSpan.TicksPerDay || ticks>now ||
               !Regex.IsMatch(fields[2],@"\A[a-f0-9]{32}\z") ||
               !(fields[3]=="" && fields[4]=="" ||
                 Regex.IsMatch(fields[3],@"\A[a-f0-9]{32}\z") && (fields[4]=="auto" || fields[4]=="manual")))
                return null;
            return new Attempt{Digest=fields[0],Started=ticks,Client=fields[2],Transfer=fields[3],Kind=fields[4]};
        }
        internal void Store(string folder,CancellationToken token){
            string record=String.Join("\n",Digest,Started.ToString(CultureInfo.InvariantCulture),Client,Transfer,Kind);
            UpdateProtocol.Store(PathFor(folder),Encoding.ASCII.GetBytes(record),token);
        }
        internal static Attempt Start(string folder,Release release,bool automatic,CancellationToken token){
            var attempt=UpdateProtocol.LocalFile(token,()=>Read(folder,release)) ?? new Attempt{Digest=release.sha256,
                Client=Guid.NewGuid().ToString("N"),Started=DateTime.UtcNow.Ticks};
            if(String.IsNullOrEmpty(attempt.Transfer)){
                attempt.Transfer=Guid.NewGuid().ToString("N");
                attempt.Kind=automatic?"auto":"manual";
                attempt.Store(folder,token);
            }
            return attempt;
        }
    }

    internal static void Completed(string folder,Release release){
        try{
            var a=UpdateProtocol.LocalFile(CancellationToken.None,()=>Attempt.Read(folder,release));
            if(a==null || a.Transfer=="")return;
            a.Transfer="";a.Kind="";
            a.Store(folder,CancellationToken.None);
        }catch(IOException){}catch(UnauthorizedAccessException){}
    }
    static readonly Regex Field=new Regex(@"\G[ \r\n\t]*""(sha256|offset|k|t|ttl)""[ \r\n\t]*:[ \r\n\t]*(""[0-9a-f]{1,64}""|0|[1-9][0-9]{0,9})[ \r\n\t]*([,}])",
                                           RegexOptions.CultureInvariant);
    internal static Uri Parse(byte[] raw,Release release,long offset,long elapsedMs){
        if(raw==null || raw.Length<2 || raw.Length>MaxReply || offset<0 || offset>=release.bytes)
            throw new Unavailable();
        // Only ASCII strings and unsigned decimal integers are legal. Reject
        // duplicate keys, coercion, escapes and unknown fields including URLs.
        var text=Encoding.ASCII.GetString(raw).Trim(' ','\t','\r','\n');
        if(text.Length<2 || text[0]!='{')throw new Unavailable();
        var values=new Dictionary<string,string>(StringComparer.Ordinal);
        int pos=1;
        for(int i=0;i<5;i++){
            var m=Field.Match(text,pos);
            if(!m.Success || m.Groups[3].Value!=(i==4?"}":",") || values.ContainsKey(m.Groups[1].Value))
                throw new Unavailable();
            values.Add(m.Groups[1].Value,m.Groups[2].Value);
            pos+=m.Length;
        }
        int ttl;
        if(pos!=text.Length || !Regex.IsMatch(release.sha256??"",@"\A[a-f0-9]{64}\z") ||
           values["sha256"]!="\""+release.sha256+"\"" ||
           values["offset"]!=offset.ToString(CultureInfo.InvariantCulture) ||
           !Regex.IsMatch(values["k"],@"\A(?:4882|2929|1953|976|292|100)\z") ||
           !Regex.IsMatch(values["t"],"\\A\"[a-f0-9]{48}\"\\z") ||
           !Int32.TryParse(values["ttl"],NumberStyles.None,CultureInfo.InvariantCulture,out ttl) ||
           ttl<1 || ttl>1800 || elapsedMs<0)throw new Unavailable();
        if(elapsedMs>=ttl*1000L)throw new Unavailable(expired:true);
        string address=Base+release.sha256+"/"+UpdateProtocol.Asset+"?k="+values["k"]+"&t="+values["t"].Substring(1,48);
        return new Uri(address,UriKind.Absolute);
    }

    static Uri Issue(Attempt a,Release release,long offset,CancellationToken token){
        var body=Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(new {
            version=release.version,sha256=release.sha256,bytes=release.bytes,offset=offset,
            kind=a.Kind,transfer=a.Transfer,client=a.Client}));
        var timer=System.Diagnostics.Stopwatch.StartNew();
        using(var deadline=CancellationTokenSource.CreateLinkedTokenSource(token)){
            deadline.CancelAfter(5000);
            var req=UpdateDownload.CreateRequest(new Uri(Endpoint),Agent,4000);
            req.Method="POST";req.ContentType="application/json; charset=utf-8";
            req.Accept="application/json";req.ContentLength=body.Length;
            req.ReadWriteTimeout=4000;
            using(deadline.Token.Register(req.Abort)){
                try{
                    token.ThrowIfCancellationRequested();
                    using(var output=req.GetRequestStream())output.Write(body,0,body.Length);
                    using(var r=(HttpWebResponse)req.GetResponse()){
                        if(r.StatusCode!=HttpStatusCode.OK || r.ContentLength>MaxReply ||
                           !String.Equals((r.ContentType??"").Split(';')[0].Trim(),"application/json",StringComparison.OrdinalIgnoreCase)
                           || !String.IsNullOrEmpty(r.ContentEncoding))throw new Unavailable();
                        using(var stream=r.GetResponseStream())
                        using(var bytes=new MemoryStream()){
                            byte[] buffer=new byte[1024];int n;
                            while((n=stream.Read(buffer,0,buffer.Length))!=0){
                                if(bytes.Length+n>MaxReply)throw new Unavailable();
                                bytes.Write(buffer,0,n);
                            }
                            if(r.ContentLength>=0 && r.ContentLength!=bytes.Length)throw new Unavailable();
                            deadline.Token.ThrowIfCancellationRequested();
                            return Parse(bytes.ToArray(),release,offset,timer.ElapsedMilliseconds);
                        }
                    }
                }catch(WebException e){
                    int code=Status(e);
                    throw new Unavailable(code==409);
                }
            }
        }
    }
    static int Status(WebException error){
        using(var r=error.Response){
            var http=r as HttpWebResponse;
            return http==null?0:(int)http.StatusCode;
        }
    }
    static void Receive(Uri address,Release release,long offset,FileStream target,
                        CancellationToken token,Action<long,string> report){
        token.ThrowIfCancellationRequested();
        var req=UpdateDownload.CreateRequest(address,Agent,8500);
        // Do not retain the ticket locally. NoCacheNoStore also sends HTTP
        // revalidation headers, which can defeat a preheated edge cache.
        req.CachePolicy=new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.BypassCache);
        if(offset>0)req.AddRange(offset);
        using(token.Register(req.Abort)){
            try{
                using(var r=(HttpWebResponse)req.GetResponse()){
                    int code=(int)r.StatusCode;
                    string range=r.Headers["Content-Range"];
                    if(code!=(offset==0?200:206) || r.ContentLength!=release.bytes-offset ||
                       (offset==0 && !String.IsNullOrEmpty(range)) ||
                       !String.IsNullOrEmpty(r.ContentEncoding))throw new Unavailable();
                    using(var input=r.GetResponseStream()){
                        try{
                            UpdateDownload.Append(input,target,release.bytes,code,range,r.ContentLength,token,
                                                  size=>report(size,UpdateDownload.Edge));
                        }catch(InvalidDataException){throw new Unavailable();}
                         catch(EndOfStreamException){throw new Retry();}
                    }
                }
            }catch(WebException e){
                int code=Status(e);
                if(code==401 || code==403 || code==410 || code==0 && target.Length>offset)throw new Retry();
                throw new Unavailable(code==409 || code==404 || code==412);
            }catch(IOException){
                if(target.Length>offset && target.Length<release.bytes)throw new Retry();
                throw new Unavailable();
            }
        }
    }

    internal static void Transfer(string folder,Release release,bool automatic,FileStream target,
                                  CancellationToken token,Action<long,string> report){
        try{
            token.ThrowIfCancellationRequested();
            var a=Attempt.Start(folder,release,automatic,token);
            for(int i=0;i<MaxTickets;i++){
                token.ThrowIfCancellationRequested();
                long offset=target.Length;
                if(offset==release.bytes)return;
                try{
                    var address=Issue(a,release,offset,token);
                    Receive(address,release,offset,target,token,report);
                    return;
                }catch(Retry){token.ThrowIfCancellationRequested();}
                 catch(Unavailable e){if(!e.Expired)throw;token.ThrowIfCancellationRequested();}
            }
            throw new Unavailable();
        }catch(Unavailable){token.ThrowIfCancellationRequested();throw;}
         catch(Exception ex){
            token.ThrowIfCancellationRequested();
            if(!(ex is IOException || ex is WebException || ex is OperationCanceledException ||
                 ex is UnauthorizedAccessException || ex is InvalidOperationException || ex is UriFormatException))throw;
            // Do not attach exceptions from HTTP to UI/loggable exceptions.
            throw new Unavailable();
        }
    }
}
