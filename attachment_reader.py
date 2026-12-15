"""Decode a single uploaded file in a disposable directory. No URLs or Office automation."""
import base64
from contextlib import closing
from html import escape
import io
import json
from pathlib import Path
import posixpath
import re
import struct
import sys
from urllib.parse import unquote
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
MAX_PAGES = 120
MAX_TEXT = 1_500_000
MAX_PIXELS = 36_000_000
MAX_ARCHIVE = 180 * 1024**2
MAX_PICTURES = 120
MAX_RENDERED = 48 * 1024**2


class InputError(ValueError):
    """Only these messages (not library errors, local paths or file contents) reach the editor."""


def require(condition, message="文件结构损坏或格式不支持，请重新导出后再试。"):
    if not condition:
        raise InputError(message)


def clean(text):
    return re.sub(r"[\x00-\x08\x0b-\x1f]", "", text.replace("\r\n", "\n").replace("\r", "\n")).strip()


def picture(raw):
    from PIL import Image, ImageOps
    with Image.open(io.BytesIO(raw), formats=("JPEG","PNG","WEBP","GIF","BMP","TIFF")) as source:
        require(source.width * source.height <= MAX_PIXELS, "单张图片像素过多，请先缩小图片。")
        source.thumbnail((2000, 2000))
        image = ImageOps.exif_transpose(source)
        if image.mode in ("RGBA","LA") or "transparency" in image.info:
            rgba = image.convert("RGBA")
            image = Image.new("RGB", rgba.size, "white")
            image.paste(rgba, mask=rgba.getchannel("A"))
        return image.convert("RGB")


class Reader:
    def __init__(self, folder):
        self.folder = folder
        self.pages = []
        self.figures = self.size = self.chars = 0

    def page(self, text="", *, kind="text"):
        text = clean(text)
        self.chars += len(text)
        require(self.chars <= MAX_TEXT, "附件文字过多，请拆分文件。")
        require(len(self.pages) < MAX_PAGES, "单个附件最多读取 120 页或段，请拆分文件。")
        self.pages.append(dict(text=text, format=kind, figures=[]))
        return self.pages[-1]

    def visual(self, page, image):
        self.figures += 1
        require(self.figures <= MAX_PICTURES, "附件图片过多，请拆分文件。")
        dest = self.folder / ("figure-%d.jpg" % self.figures)
        image.save(dest, "JPEG", quality=90, subsampling=0)
        self.size += dest.stat().st_size
        require(self.size <= MAX_RENDERED, "附件预览图过大，请拆分文件。")
        page["figures"].append(dest.name)

    def embedded(self, page, raw):
        try:
            image = picture(raw)
        except (OSError, ValueError, SyntaxError):
            page["unreadImage"] = True
            return
        self.visual(page, image)

    def pdf(self, path, requested=None):
        import pypdfium2 as pdfium
        try:
            document = pdfium.PdfDocument(path)
        except pdfium.PdfiumError:
            raise InputError("无法打开 PDF，请确认文件完整且无需密码。") from None
        with document:
            require(0 < len(document) <= MAX_PAGES, "PDF 为空或超过 120 页，请检查或拆分文件。")
            if requested is not None:
                require(0 < len(requested) <= 12)
                for number in requested:
                    require(1 <= number <= len(document))
                    with closing(document[number-1]) as page:
                        width, height = page.get_size()
                        require(min(width,height)>0)
                        bitmap = page.render(scale=min(4, 2000 / max(width,height)))
                        try:
                            name = f"pdf-{number}.jpg"
                            dest = self.folder / name
                            bitmap.to_pil().convert("RGB").save(dest, "JPEG", quality=90, subsampling=0)
                            self.size += dest.stat().st_size
                            require(self.size <= MAX_RENDERED, "PDF 页面图像过大，请拆分后再试。")
                            self.pages.append(dict(page=number, image=name))
                        finally:
                            bitmap.close()
                return self.pages
            # Index the text first. Rasterize scans, illustrations or an explicitly
            # requested page only when the caller has room to send that page.
            for index in range(len(document)):
                with closing(document[index]) as page:
                    with closing(page.get_textpage()) as tp:
                        text = clean(tp.get_text_bounded())
                    item = self.page(text)
                    item["preview"] = not text or any(page.get_objects(filter=[
                        pdfium.raw.FPDF_PAGEOBJ_IMAGE, pdfium.raw.FPDF_PAGEOBJ_PATH,
                        pdfium.raw.FPDF_PAGEOBJ_FORM, pdfium.raw.FPDF_PAGEOBJ_SHADING]))

    def docx(self, path):
        from lxml import etree
        def xml(z, part):
            require(z.getinfo(part).file_size <= 20 * 1024**2, "Word 正文过大，请拆分文件。")
            doc = etree.fromstring(z.read(part), etree.XMLParser(resolve_entities=False, load_dtd=False, no_network=True))
            require(not doc.getroottree().docinfo.doctype)
            return doc
        with ZipFile(path) as archive:
            document = xml(archive, "word/document.xml")
            links = {}
            part = "word/_rels/document.xml.rels"
            if part in archive.namelist():
                for item in xml(archive, part):
                    if item.get("Type","").endswith("/image") and item.get("TargetMode","Internal")=="Internal":
                        name = posixpath.normpath(posixpath.join("word",unquote(item.get("Target","")))).lstrip("/")
                        if name.startswith("word/media/"):
                            links[item.get("Id")] = name
            # Word pagination depends on fonts and printer settings. Keep paragraph order,
            # tabs, table boundaries and page breaks, and identify these as sections.
            body = document.find("{*}body")
            require(body is not None)
            current = self.page(kind="section")
            seen = set()
            walker = etree.iterwalk(body, events=("start","end"))
            for action, element in walker:
                if not isinstance(element.tag,str):
                    continue
                tag = etree.QName(element).localname
                if action == "end":
                    if tag in ("p","tr"):
                        current["text"] += "\n"
                    elif tag == "tc":
                        current["text"] = current["text"].rstrip("\n") + "\t"
                    continue
                if tag in ("del","moveFrom") or (tag=="r" and element.find("./{*}rPr/{*}vanish") is not None):
                    walker.skip_subtree()
                    continue
                if (len(current["text"]) >= 5000 and tag == "p") or (
                        tag=="br" and "page" in element.attrib.values()):
                    if current["text"].strip() or current["figures"]:
                        current = self.page(kind="section")
                    continue
                if tag in ("t","tab","br","cr","oMath"):
                    if tag=="oMath":
                        from equations import input_for_omml
                        from xml.etree import ElementTree
                        walker.skip_subtree()
                        value=input_for_omml(ElementTree.fromstring(etree.tostring(element,with_tail=False)))
                        if not value.strip() or value.startswith("<"):
                            value="[公式无法解析，请核对原稿]"
                        else:
                            value="$"+value+"$"
                    else:
                        value = (element.text or "") if tag=="t" else "\t" if tag=="tab" else "\n"
                    current["text"] += value
                    self.chars += len(value)
                    require(self.chars <= MAX_TEXT,"Word 正文过长，请拆分文件。")
                elif tag in ("blip","imagedata"):
                    ref = next((v for k,v in element.attrib.items() if k.endswith(("}embed","}id"))),None)
                    name = links.get(ref)
                    # Do not expose out-of-frame parts of a cropped Word picture.
                    parent = element.getparent()
                    cropped = parent.find("{*}srcRect") if parent is not None else None
                    if (cropped is not None and any(value!="0" for value in cropped.attrib.values())) or any(
                            "crop" in attr.lower() for attr in element.attrib):
                        current["unreadImage"] = True
                    elif not name or name not in archive.namelist():
                        current["unreadImage"] = True
                    elif name not in seen:
                        seen.add(name)
                        self.embedded(current, archive.read(name))

    def doc(self, path):
        """Word 97–2003 main-story text via the FIB and CLX piece table."""
        import olefile
        with olefile.OleFileIO(str(path)) as file:
            word = file.openstream("WordDocument").read()
            def number(buf, i):
                return struct.unpack_from("<I",buf,i)[0]
            flags = struct.unpack_from("<H",word,10)[0]
            require(word[:2]==b"\xec\xa5" and not flags & 0x8100,
                    "旧版 Word 文件加密或结构不兼容，请另存为 DOCX。")
            table = file.openstream("1Table" if flags & 512 else "0Table").read()
            count = number(word,76)
            require(0 < count <= MAX_TEXT, "Word 正文为空或过长，请另存为 DOCX 或拆分。")
            start, length = struct.unpack_from("<II",word,418)
            clx = table[start:start+length]
            i = 0
            while clx[i] == 1:
                i += 3 + struct.unpack_from("<H",clx,i+1)[0]
            require(clx[i]==2)
            length = number(clx,i+1)
            data = clx[i+5:i+5+length]
            n = (length-4)//12
            require(len(data)==length==4+12*n and 0<n<=100000 and number(data,0)==0)
            text = []
            for j in range(n):
                left, right = number(data,4*j),number(data,4*j+4)
                require(left<=right)
                if left>=count: break
                fc = number(data,4*(n+1)+8*j+2)
                compressed = bool(fc & 0x40000000)
                offset = (fc & 0x3fffffff)//(2 if compressed else 1)
                size = (min(right,count)-left)*(1 if compressed else 2)
                require(offset+size<=len(word))
                text.append(word[offset:offset+size].decode("cp1252" if compressed else "utf-16-le","replace"))
            require(right>=count)
            result = re.sub(r"\x13[^\x14\x15]*[\x14\x15]", "", "".join(text))
            self.sections(result.replace("\x07","\t").replace("\r","\n"))
            self.pages[0]["note"]="旧版 DOC 仅读取正文，配图和复杂公式请使用 DOCX 或 PDF。"

    def sections(self,text):
        text = clean(text)
        for i in range(0,len(text),6000):
            self.page(text[i:i+6000],kind="section")

    def ppt(self, path):
        # Convert with the installed HTMLPPT exporter, in a clean directory. Never import
        # into the user's library or look up videos next to the original.
        from studio import convert_presentation
        from portable import PackageReader
        target = self.folder / "converted.htmlppt"
        convert_presentation(path, target, ppt_engine="native", ppt_mode="serial", local_video=False)
        require(target.stat().st_size <= 96 * 1024**2, "转换后的 HTML 过大，请拆分幻灯片。")
        reader = PackageReader()
        reader.feed(target.read_text(encoding="utf-8-sig"))
        reader.close()
        require(reader.has_package)
        package = json.loads("".join(reader.text))
        deck = package["deck"]
        require(len(deck["order"]) <= MAX_PAGES, "幻灯片超过 120 页，请拆分文件。")
        for number, pid in enumerate(deck["order"], 1):
            source = deck["slides"][pid]
            lines = [f'<section data-slide="{number}">', "<h2>"+escape(source["title"])+"</h2>"]
            refs = []
            for key in source["order"]:
                obj = source["elements"][key]
                if obj.get("text"):
                    lines.append("<p>"+escape(obj["text"])+"</p>")
                if obj.get("type")=="image" and obj.get("asset") and not obj.get("crop"):
                    refs.append(obj["asset"])
                    lines.append('<figure>'+escape(obj.get("name") or "图片")+'</figure>')
            if source.get("notes"):
                lines.append("<aside>"+escape(source["notes"])+"</aside>")
            lines.append("</section>")
            page = self.page("\n".join(lines),kind="html")
            for aid in dict.fromkeys(refs or [source.get("reference")]):
                if not aid: continue
                data = package["assets"].get(aid, "")
                if data.startswith("data:image/") and ";base64," in data:
                    self.embedded(page, base64.b64decode(data.split(",",1)[1], validate=True))
                else:
                    page["unreadImage"] = True
            if refs or any(o["type"] not in ("image","text") for o in source["elements"].values()):
                page["note"]="HTML 中保留文字、标题和备注。图形位置、动画和媒体效果请以原稿为准。"

    def read(self,path):
        ext = path.suffix.lower()
        if ext in (".docx",".pptx"):
            with ZipFile(path) as archive:
                parts = archive.infolist()
                require(len(parts)<=6000 and sum(m.file_size for m in parts)<=MAX_ARCHIVE,
                        "文档解压后过大，请拆分或压缩图片。")
                require(not any(m.flag_bits & 1 for m in parts),"请先解除文档密码保护。")
        if ext==".pdf": self.pdf(path)
        elif ext==".docx": self.docx(path)
        elif ext==".doc": self.doc(path)
        elif ext in (".ppt",".pptx"): self.ppt(path)
        elif ext in (".txt",".md",".csv"):
            data=path.read_bytes()
            try: text=data.decode("utf-8-sig")
            except UnicodeError: text=data.decode("gb18030")
            require("\0" not in text,"请使用 UTF-8 编码的文本文件。")
            self.sections(text)
        else:
            self.visual(self.page(),picture(path.read_bytes()))
        for page in self.pages:
            page["text"]=clean(page["text"])
        if not any(p["text"] or p["figures"] or p.get("preview") for p in self.pages):
            raise InputError("没有读到可用内容，请检查文件或重新导出。")
        return self.pages


if __name__=="__main__":
    sys.path.insert(0,str(HERE))
    source=Path(sys.argv[1])
    try:
        reader=Reader(source.parent)
        result={"pages":reader.pdf(source,[int(n) for n in sys.argv[2:]]) if len(sys.argv)>2 else reader.read(source)}
    except InputError as exc:
        result={"error":str(exc)}
    except (ImportError,ModuleNotFoundError):
        result={"error":"附件读取组件不完整，请检查可页安装。"}
    except Exception:
        result={"error":"请确认文件完整、格式正确且未加密。旧版 Office 文档也可先另存为 DOCX 或 PPTX。"}
    (source.parent/"result.json").write_text(json.dumps(result,ensure_ascii=False),encoding="utf8")
