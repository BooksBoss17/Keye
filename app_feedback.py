"""Submit user-written product reports, separate from presentation messages."""
import http.client
import json
import re

_ROUTE = "/api/v1/feedback"
_HOST = "classpagestudio.cn"
MAX_META = 16384
MAX_FILES = 3
MAX_UPLOAD = 100 * 1024 * 1024
MAX_BODY = MAX_META + MAX_UPLOAD
EXTENSIONS = frozenset("png jpg jpeg gif webp bmp pdf ppt pptx htmlppt html txt log mp4 webm mov".split())
_KEYS = re.compile(r"(?i)(?:\bsk-[a-z0-9_-]{14,}|(?:authorization\s*:\s*bearer|api[_-]?key\s*[:=])\s*\S{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)")

def validate_report(data):
    if not isinstance(data,dict):
        raise ValueError("反馈格式无效")
    data=data.copy()
    files=data.pop("files", [])
    if not isinstance(files,list) or len(files)>MAX_FILES:
        raise ValueError("最多 3 个附件")
    for f in files:
        if not isinstance(f,dict) or set(f)!={"name","size"} or type(f["size"]) is not int or f["size"]<=0:
            raise ValueError("请检查附件大小")
        name=f["name"]
        if (not isinstance(name,str) or not 1<len(name)<=180 or not name.isprintable() or
                any(c in name for c in '/\\:*?<>|"') or '.' not in name or
                name.rsplit('.',1)[1].lower() not in EXTENSIONS or _KEYS.search(name)):
            raise ValueError("附件类型或名称不支持")
    if sum(f["size"] for f in files)>MAX_UPLOAD:
        raise ValueError("附件合计不能超过 100 MB")
    if set(data) != {"id", "description", "kind", "steps", "version"}:
        raise ValueError("反馈格式无效")
    if not all(isinstance(v, str) for v in data.values()):
        raise ValueError("反馈格式无效")
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", data["id"]):
        raise ValueError("反馈标识无效")
    if data["kind"] not in ("bug", "idea", "other") or not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", data["version"]):
        raise ValueError("反馈信息无效")
    clean = data.copy()
    for field, limit in (("description", 2000), ("steps", 1000)):
        value = data[field].replace("\r\n", "\n").replace("\r", "\n").strip()
        if len(value) > limit or re.search(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff\u202a-\u202e\u2066-\u2069]", value):
            raise ValueError("反馈过长或含有不支持的控制字符")
        if _KEYS.search(value):
            raise ValueError("发现疑似密钥，请删除后再提交")
        clean[field] = value
    if not clean["description"] or (clean["kind"] != "bug" and clean["steps"]):
        raise ValueError("请填写问题描述")
    clean["files"]=files
    return clean

def submit(data, stream=None, file_bytes=0):
    clean = validate_report(data)
    raw = json.dumps(clean, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if file_bytes!=sum(f["size"] for f in clean["files"]) or file_bytes and stream is None:
        raise ValueError("附件长度不一致")
    if len(raw) > MAX_META:
        raise ValueError("反馈内容过长")
    conn = http.client.HTTPSConnection(_HOST, timeout=35 if file_bytes else 10)
    failure = {"error": "暂时无法确认送达，请保留原内容重试。"}
    try:
        conn.putrequest("POST", _ROUTE)
        conn.putheader("Content-Type", "application/octet-stream")
        conn.putheader("Content-Length", str(len(raw)+file_bytes))
        conn.putheader("X-Keye-Meta", str(len(raw)))
        conn.putheader("User-Agent", "Keye-Feedback/1")
        conn.endheaders(raw)
        remaining=file_bytes
        while remaining:
            chunk=stream.read(min(128*1024,remaining))
            if not chunk:
                raise OSError("附件传输中断")
            conn.send(chunk)
            remaining-=len(chunk)
        response = conn.getresponse()
        if response.status in (413, 422):
            return 422, {"error": "附件无效，请检查格式和大小。"}
        if response.status == 429:
            return 429, {"error": "提交较频繁，请稍后重试。"}
        if response.status in (400, 409):
            return 400, {"error": "请检查反馈内容。"}
        if response.status not in (200, 201):
            return 503, failure
        answer = json.loads(response.read(1025))
        if isinstance(answer,dict) and answer.get("id")==clean["id"] and re.fullmatch(r"KY-[0-9A-F]{12}", str(answer.get("ticket", ""))):
            return 200, {"ticket": answer["ticket"]}
        return 503, failure
    except (http.client.HTTPException, OSError, ValueError, UnicodeError):
        return 503, failure
    finally:
        conn.close()
