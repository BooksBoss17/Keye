"""Scoped persistence for DSH's own session stream and validated, uncommitted Keye edits."""
import hashlib
import io
import zipfile
import json
import re
import uuid
from pathlib import Path

from deck import Conflict
from model_profiles import protect
from native_tools import compact


def digest(value):
    return hashlib.sha256(compact(value).encode("utf8")).hexdigest()


class Session:
    def __init__(self,store,key,ctx,identity,draft,has_files):
        self.store,self.deck=store,key
        self.private=bool(has_files or draft.limited)
        self.limited=draft.limited
        # Attachments never enter the durable chat. A draft can be recovered
        # only with a fresh upload of exactly the same authorized assets.
        self.upload=digest([ctx.get("documentAttachments",[]),ctx.get("imageAttachments",[])]) if has_files else None
        self.checkpointed=False
        self.scope=digest([key,identity["id"],identity["revision"],
                           "deck" if draft.deck_scope else draft.current,
                           ctx.get("selection",[]),ctx.get("region"),draft.readonly,self.upload])
        if ctx.get("mark"):
            self.scope=digest([self.scope,ctx["mark"]])
        self.signature=digest(draft.base)
        self.work=store.path.parent/"agent-work"
        self.saved=None
        self.previous=None
        self.data=None
        self.snapshot=None
        self.resumed=False
        self.recovery=None
        self.revision=None
        with store.db()as db:
            db.execute("""CREATE TABLE IF NOT EXISTS native_sessions(
                deck TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE, scope TEXT NOT NULL,
                session TEXT, stream BLOB, recovery BLOB, version TEXT NOT NULL,
                PRIMARY KEY(deck,scope))""")
            row=db.execute("SELECT * FROM native_sessions WHERE deck=? AND scope=?",(key,self.scope)).fetchone()
            if row:
                self.revision=row["version"]
                if not self.private:
                    self.previous=row["session"]
                    self.data=row["stream"]
                if not self.limited:self.recovery=row["recovery"]

    def restore(self,home):
        if not self.previous or not self.data:return None
        folder,identifier=self.previous.split("/")
        sid=str(uuid.UUID(identifier))
        # Keep DSH's encoding of the workspace (including Unicode), never arbitrary paths.
        if not re.fullmatch(r"--[a-zA-Z0-9_.~-]{1,251}--",folder):raise ValueError("会话路径无效")
        target=home/"DSH_HOME/sessions"/folder/sid/"session.v4.jsonl.zstd"
        target.parent.mkdir(parents=True,exist_ok=True)
        with zipfile.ZipFile(io.BytesIO(protect(self.data,decode=True))) as bundle:
            for item in bundle.infolist():
                if item.filename=="session":path=target
                elif re.fullmatch("[a-f0-9]{64}",item.filename):
                    path=home/"DSH_HOME/attachments/v1/objects"/item.filename[:2]/item.filename
                    path.parent.mkdir(parents=True,exist_ok=True)
                else:raise ValueError("会话附件路径无效")
                if item.compress_type!=zipfile.ZIP_STORED:raise ValueError("会话格式无效")
                path.write_bytes(bundle.read(item))
        return sid

    def collect(self,home,sid):
        if self.private:return
        sid=str(uuid.UUID(sid))
        files=list((home/"DSH_HOME/sessions").glob("*/"+sid+"/session.v4.jsonl.zstd"))
        if len(files)!=1 or not 0<files[0].stat().st_size<=32*1024*1024:
            raise ValueError("无法保存内置会话")
        self.saved=files[0].parent.parent.name+"/"+sid
        blob=io.BytesIO()
        with zipfile.ZipFile(blob,"w") as bundle:
            bundle.write(files[0],"session")
            # DSH preview references point to content-addressed normalized images.
            for item in (home/"DSH_HOME/attachments/v1/objects").glob("*/*"):
                if item.is_file() and not item.is_symlink() and re.fullmatch("[a-f0-9]{64}",item.name):
                    bundle.write(item,item.name)
        self.snapshot=protect(blob.getvalue())

    def save_draft(self,turn):
        if self.limited or not turn.draft.edits:return
        payload=compact(dict(signature=self.signature,edits=turn.draft.edits,
            batches=turn.batches,request=turn.original_request,more=turn.more)).encode("utf8")
        if len(payload)>8*1024*1024:return
        with self.store.db() as db:
            db.execute("BEGIN IMMEDIATE")
            self.write(db,recovery=protect(payload))
        self.checkpointed=True

    def resume_draft(self,draft):
        if not self.recovery:raise ValueError("当前范围没有暂存的任务。")
        data=json.loads(protect(self.recovery,decode=True))
        if data["signature"]!=self.signature:raise Conflict("文稿已变化，不能继续旧任务")
        for e in data["edits"]:
            path=e["path"]
            if path[0]=="slides" and len(path)>1 and path[1] in draft.base["slides"]:
                draft.observe(dict(page=path[1]))
        draft.edit(data["edits"])
        return data

    def write(self,db,*,recovery=None):
        if self.limited:return
        if recovery is None and self.private and not self.checkpointed and not self.recovery:return
        old=db.execute("SELECT version FROM native_sessions WHERE deck=? AND scope=?",
                       (self.deck,self.scope)).fetchone()
        if (old[0] if old else None)!=self.revision:
            raise Conflict("该会话已在其他窗口更新。")
        version=uuid.uuid4().hex
        sid,stream=(self.previous,self.data) if recovery is not None else (self.saved,self.snapshot)
        if not stream and not recovery:
            if self.private and old:
                db.execute("DELETE FROM native_sessions WHERE deck=? AND scope=?",(self.deck,self.scope))
            return
        db.execute("""INSERT OR REPLACE INTO native_sessions(deck,scope,session,stream,recovery,version)
                      VALUES(?,?,?,?,?,?)""",(self.deck,self.scope,sid,stream,recovery,version))
        self.revision=version
