"use strict";
(async () => {
  const host = window.chrome.webview;
  const query = new URLSearchParams(location.search);
  const id = query.get("deck");
  const [state,toolbarRight] = await Promise.all([
    fetch("/api/state/" + encodeURIComponent(id)),
    fetch("/api/workspace-options").then(r => r.json()).then(o => o.toolbarRight === true).catch(() => false)
  ]);
  if (!state.ok) throw Error("幻灯片读取失败 (" + state.status + ")");
  const {deck,revision} = await state.json();
  document.title = deck.title + " · 可页放映";
  let closing = false;
  const dispose = Classpage.play(deck, key => "/asset/" + key,
    document.getElementById("stage"), document.getElementById("controls"), {
      deckId:id, toolbarRight, page: Math.max(0, deck.order.indexOf(query.get("slide"))),
      close: () => { closing = true; host.postMessage("exit"); },
      inkQuestion: query.has("editor") ? "将笔迹更改保存到幻灯片库吗？" : "将笔迹更改保存到当前幻灯片文件吗？",
      saveInk: async (edits,request) => {
        const response = await fetch("/api/presentation-ink/" + id, {method:"POST",
          headers:{"Content-Type":"application/json"},body:JSON.stringify({base:revision,edits,request})});
        if (!response.ok) throw Error((await response.json()).error || "保存失败");
      },
      screenshot: (canvas, page, board) => new Promise((resolve,reject) => {
        if (!query.has("capture")) { reject(Error("请重新打开可页以加载截图功能。")); return; }
        const receive = ({data}) => {
          if (data?.type !== "screenshot-done") return;
          host.removeEventListener("message",receive);
          if (data.error) reject(Error(data.error)); else resolve();
        };
        const box = canvas.getBoundingClientRect();
        const coordinates = [box.left/innerWidth,box.top/innerHeight,box.right/innerWidth,box.bottom/innerHeight]
          .map(v => Math.round(Math.max(0,Math.min(1,v))*1000000));
        host.addEventListener("message",receive);
        host.postMessage(["save-screenshot",board?"board-"+page:page,...coordinates].join(":"));
      }),
    });
  host.addEventListener("message", ({data}) => {
    if (data === "request-exit") dispose.requestExit();
    if (data === "exit-for-shutdown") {
      dispose.requestExit();
      const question = document.querySelector("dialog.ink-exit[open]");
      const stay = () => { if (!closing) host.postMessage("keep-presenting"); };
      if (question) question.addEventListener("close", stay, {once:true});
      else stay();
    }
  });
  host.postMessage("presenter-ready");
  addEventListener("pagehide", dispose, {once:true});
})().catch(error => {
  document.body.textContent = "无法开始放映。" + error.message;
});
