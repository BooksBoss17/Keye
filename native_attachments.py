"""Attachment capabilities for a single API task, separated from the editable slide draft."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from deck import check

HERE = Path(__file__).resolve().parent
EXTENSIONS = {".pdf",".docx",".doc",".ppt",".pptx",".jpg",".jpeg",".png",".webp",
              ".gif",".bmp",".tif",".tiff",".txt",".md",".csv"}
IMAGE_TYPES = {"image/png","image/jpeg","image/webp","image/gif"}
MAX_BYTES = 64 * 1024**2
MAX_FILES = 12
TEXT_BUDGET = 36000
IMAGE_BUDGET = 16 * 1024**2


def validate_files(db, files):
    check(isinstance(files,list) and 0<len(files)<=MAX_FILES,"每条消息可添加 1 至 12 个附件。")
    total=0
    for item in files:
        check(isinstance(item,dict) and set(item)=={"name","asset"}, "附件信息无效，请重新添加。")
        name,aid=item["name"],item["asset"]
        check(isinstance(name,str) and 0<len(name)<=240 and not re.search(r'[/\\:\x00-\x1f]',name)
              and Path(name).suffix.lower() in EXTENSIONS, "请添加 PDF、Word、PPT、图片或文本文件。")
        check(isinstance(aid,str) and re.fullmatch("[a-f0-9]{64}",aid),"附件标识无效。")
        row=db.execute("SELECT mime,length(content) FROM assets WHERE id=?",(aid,)).fetchone()
        check(row and row[0] in IMAGE_TYPES|{"application/octet-stream"} and row[1]>0,
              "附件不存在，请重新添加。")
        total+=row[1]
    check(total<=MAX_BYTES,"单条消息的附件合计不能超过 64 MB，请拆分后发送。")


def decode(path, active, deadline, pages=()):
    from native_agent import own_job
    from native_gateway import FLAGS,NativeError
    # Pass only an isolated copy, without the provider environment or database path.
    env={k:v for k,v in os.environ.items() if k.upper() in
         ("SYSTEMROOT","WINDIR","SYSTEMDRIVE","PROGRAMFILES","PROGRAMFILES(X86)","PROCESSOR_ARCHITECTURE")}
    env.update(TEMP=str(path.parent),TMP=str(path.parent),LOCALAPPDATA=str(path.parent),
               USERPROFILE=str(path.parent),PATH=str(Path(os.environ.get('SystemRoot','/'))/'System32'))
    args=[sys.executable,"-I","-B","-X","utf8",HERE/"attachment_reader.py",path,*map(str,pages)]
    with subprocess.Popen(args,cwd=path.parent,env=env,stdin=subprocess.DEVNULL,
                          stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=FLAGS) as child:
        close=lambda:None
        try:
            close=own_job(child)
            while child.poll() is None:
                active()
                if time.monotonic()>deadline:
                    raise NativeError("读取附件超时，请先拆分文件后再试。")
                try: child.wait(.18)
                except subprocess.TimeoutExpired: pass
        finally:
            if child.poll() is None: child.kill()
            close()
            child.wait()
    active()
    result=path.parent/"result.json"
    if child.returncode or not result.is_file() or result.stat().st_size>12*1024**2:
        raise NativeError("无法读取附件，请检查文件或拆分后重试。")
    answer=json.loads(result.read_bytes())
    if "error" in answer: raise NativeError(answer["error"])
    return answer["pages"]


class Attachments:
    def __init__(self,files,active):
        self.files=files
        self.active=active
        self.sent=set()
        self.size=0

    def render(self,folder,numbers):
        if not numbers:return
        rows=decode(folder/"source.pdf",self.active,time.monotonic()+60,numbers)
        check(rows==[dict(page=n,image=f"pdf-{n}.jpg") for n in numbers],"PDF 页码与图像不匹配。")

    def part(self,number,page,offset,limit,images,cap,*,explicit=False,reload=False):
        import model_profiles
        check(type(number)is int and 1<=number<=len(self.files),"请选择本条消息中的附件编号。")
        name,folder,pages=self.files[number-1]
        check(type(page)is int and 1<=page<=len(pages),"页码或分段编号超出范围。")
        data=pages[page-1]
        text=data["text"]
        check(type(offset)is int and 0<=offset<=len(text),"起始位置无效。")
        result=dict(file=number,page=page,format=data["format"],text=text[offset:offset+limit])
        if len(text)>offset+limit:result["nextOffset"]=offset+limit
        if data.get("note"):result["note"]=data["note"]
        if data.get("unreadImage"):result["unreadImage"]=True
        figures=data["figures"]
        if "preview" in data:
            result["pageImageAvailable"]=True
            if explicit or data["preview"]:
                figures=[f"pdf-{page}.jpg"]
        if figures:result["figures"]=len(figures)
        for index,key in enumerate(figures,1):
            path=folder/key
            repeated=path in self.sent
            if repeated and not reload:continue
            if len(images)//2>=cap:
                result["moreImages"]=True
                break
            if "preview" in data and not path.exists():
                self.render(folder,[page])
            if not repeated and self.size+path.stat().st_size>IMAGE_BUDGET:
                result["imageLimit"]="图片预算已满，请用户单独发送所需页面。"
                break
            raw=path.read_bytes()
            self.sent.add(path)
            if not repeated:self.size+=len(raw)
            images.append(dict(type="text",text=f"附件 {number} 第 {page} 页或段，图 {index}"))
            images.append(model_profiles.image_part("image/jpeg",raw))
        return result

    def start(self,*,direct=False):
        from native_gateway import NativeError
        # Direct API requests have no follow-up tools. Reject partial input
        # before any model call instead of silently dropping scans or paragraphs.
        images=[];docs=[]
        cap=12 if direct else 4
        if direct:
            chars=sum(len(p["text"]) for _,_,pages in self.files for p in pages)
            count=sum(len(p["figures"])+int(p.get("preview",False)) for _,_,pages in self.files for p in pages)
            if chars>TEXT_BUDGET or count>cap:
                raise NativeError("直接编辑一次最多读取 3.6 万字和 12 张图。请拆分附件，或切换到 API 内置 Agent 分页读取。")
        for i,(name,folder,pages) in enumerate(self.files,1):
            total=len(pages)
            budget=TEXT_BUDGET if direct else TEXT_BUDGET//len(self.files)
            samples=[]
            for j,data in enumerate(pages,1):
                if not direct and budget<=0:break
                limit=TEXT_BUDGET if direct else min(6000,budget)
                samples.append((j,limit))
                budget-=min(limit,len(data["text"]))+100
            # A single isolated PDF worker renders the initial set per document.
            available=cap-len(images)//2
            requested=[j for j,_ in samples if pages[j-1].get("preview")][:available]
            self.render(folder,[j for j in requested if not (folder/f"pdf-{j}.jpg").is_file()])
            parts=[self.part(i,j,0,limit,images,cap) for j,limit in samples]
            if direct and any(p.get("moreImages") or p.get("imageLimit") or p.get("unreadImage") for p in parts):
                raise NativeError("直接编辑未能完整读取附件图片。请拆分文件或将嵌入图片转成 PNG 后重试。")
            docs.append(dict(file=i,name=name,pages=total,unit="段" if pages[0]["format"]=="section" else "页",
                             sample=parts,remaining=total-len(samples)))
        return docs,images

    def read(self,args,images):
        return self.part(args.get('file'),args.get('page'),args.get('offset',0),12000,images,4,explicit=True,reload=args.get("reload") is True)

    def find(self,args):
        query=args.get("query")
        check(isinstance(query,str) and 0<len(query.strip())<=100,"请提供简短的检索文字。")
        result=[]
        for number,(_,_,pages) in enumerate(self.files,1):
            for j,data in enumerate(pages,1):
                text=data["text"]
                pos=text.casefold().find(query.strip().casefold())
                if pos>=0:
                    result.append(dict(file=number,page=j,offset=max(0,pos-150),excerpt=text[max(0,pos-70):pos+200]))
                    if len(result)>=24:return result
        return result


@contextmanager
def prepare(store,items,active,progress):
    from native_gateway import NativeError
    if items is None:
        yield None
        return
    with store.db() as db:validate_files(db,items)
    with tempfile.TemporaryDirectory(prefix="keye-files-") as folder:
        files=[]
        deadline=time.monotonic()+150
        for index,item in enumerate(items,1):
            active()
            kind=Path(item["name"]).suffix.lower()
            label="转换 PPT 为 HTML" if kind in (".ppt",".pptx") else "正在读取附件"
            progress(f"{label} {index}/{len(items)}",{})
            dest=Path(folder)/str(index)
            dest.mkdir()
            # The file name and any text in the prompt are never used as paths.
            source=dest/("source"+kind)
            with store.db() as db:
                row=db.execute("SELECT content FROM assets WHERE id=?",(item["asset"],)).fetchone()
                if not row or hashlib.sha256(row[0]).hexdigest()!=item["asset"]:
                    raise NativeError("附件已变化，请重新添加。")
                source.write_bytes(row[0])
                del row
            try:
                pages=decode(source,active,deadline)
            except NativeError as exc:
                raise NativeError(f"附件 {index}（{item['name']}）读取失败。{exc}") from None
            if sum(len(f[2]) for f in files)+len(pages)>180:
                raise NativeError("一条消息的附件合计超过 180 页或段，请拆分发送。")
            files.append((item["name"],dest,pages))
        yield Attachments(files,active)
