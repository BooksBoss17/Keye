"use strict";
// Each open window selects a room. Its chat credential stays with the paired agent.
const SessionDock = (() => {
  let room, deck = "", marker = "", link = null, history = [], ready = false, retry = null;
  let dialogDeck = "", code = null, busy = false, moved = false;
  const labels = {queued:"等待会话接收", offered:"已交给 MCP，待会话确认", received:"会话已接收", resolved:"已回复", needs_input:"需补充", cancelled:"已取消"};
  const client=crypto.randomUUID().replaceAll("-","");
  function lease(release=false) {
    if(room && deck) return api("/api/session/lease",{deck,room,client,release},{keepalive:release}).catch(()=>{});
  }
  addEventListener("pagehide",()=>lease(true));
  setInterval(()=>lease(),30000);

  function post(action, extra = {}) {
    return api("/api/session/"+action, {deck,room,...extra});
  }
  function update(value, id) {
    if (deck !== id) return;
    const changed = !ready || value.marker !== marker;
    const newlyBound=(!ready || !link?.wakeEnabled || link?.id!==value.link?.id) && value.link?.host==="WorkBuddy" && value.link.wakeEnabled;
    if (link?.state==="bound" && !value.link && !explicitDisconnect) moved=true;
    if(link?.state==="pairing" && !value.link && code?.link===link.id){
      code=null;setupMessage="配对码已失效，请重新生成提示词。";
    }
    if(value.link?.state==="bound"){
      software=Object.keys(agentHosts).find(k=>agentHosts[k].host===value.link.host)||software;
      code=null;setupMessage="";
    }
    if (value.link) moved=false;
    marker = value.marker;
    link = value.link;
    if(newlyBound)window.chrome?.webview?.postMessage("workbuddy-delivery-focus");
    ready = true;
    if (value.messages) history = value.messages;
    if (changed && S && docId===deck) {
      renderDock(true);
      if (dialogDeck===deck && $("dialog").open && $("sessionSheet")) paintDialog();
    }
  }
  async function refresh() {
    const id = deck, since = marker;
    if (!id || !room) return;
    const status = await post("status",{since});
    if (marker === since) update(status,id);
  }
  async function enter(id) {
    if(id===deck && room && ready){await refresh();return;}
    lease(true);
    deck=id;marker="";link=null;history=[];code=null;ready=false;retry=null;moved=false;
    room=null;
    try {
      const key="keye-room/"+id;
      const result=await api("/api/session/room",{deck:id,client,previous:sessionStorage.getItem(key)});
      if(id!==deck)return;
      room=result.room;
      sessionStorage.setItem(key,room);
      await refresh();
    } catch(error){ toast(error.message); }
  }
  function pollQuery() {
    return room ? "?room="+encodeURIComponent(room)+"&since="+encodeURIComponent(marker) : "";
  }
  function describe() {
    if (!ready) return "检查会话连接";
    if (moved) return "绑定已变更";
    if (link?.state==="pairing") return "等待会话配对";
    return link?.state==="bound" ? (link.label || link.host)+" · 已绑定" : "绑定已有会话";
  }
  async function send(context, message, base) {
    if (!ready || !room) throw Error("连接状态尚未确认，请稍后重试");
    if(workerModel && workerDeck===deck)return command("comment",{context,message,useProfile:true},base);
    if (moved) throw Error("此窗口的绑定已变更，请先选择留言接收方式");
    if (link?.state==="pairing") throw Error("配对尚未完成，请先绑定或取消配对");
    if (!link) return command("comment",{context,message,dockRoom:room},base);
    const id=deck;
    const payload={link:link.id,message,base,context};
    if(link.host==="WorkBuddy" && link.wakeEnabled)window.chrome?.webview?.postMessage("workbuddy-delivery-focus");
    const signature=JSON.stringify([id,room,payload]);
    if (retry?.signature!==signature) retry={signature,request:uuid()};
    await post("send",{...payload,request:retry.request});
    if(deck===id) {
      retry=null;
      await refresh().catch(e=>toast(e.message));
    }
    return true;
  }
  const agentHosts = {
    dsh: {name:"DeepSeek Harness", host:"DSH"},
    workbuddy: {name:"WorkBuddy", host:"WorkBuddy"},
    codex: {name:"Codex", host:"Codex"},
    claude: {name:"Claude Code", host:"Claude Code"},
  };
  function pairingText(value, config, target) {
    const {name,host}=agentHosts[target];
    const lines=[
      "只把这份幻灯片绑定到当前 "+name+" 聊天。只使用可页独立 MCP 服务 classpage 的 studio_session_pair，禁止用其他服务的同名工具。找到后立即调用，code="+value.code+"，host="+host+"，label 填当前聊天名，thread 只填已知的真实值。",
      "只在本会话保留 credential，不要输出凭据。成功后"+(target==="dsh"?"用它调用 keye_enable_delivery 启用本会话通知，":"")+"告知结果并结束。后续收到通知或我说「领取可页留言」时，凭原 credential 调用 studio_session_receive（timeout=0），立即 studio_session_ack。按返回的范围和示例把实际 edits 交给 studio_session_reply，一次回写同一文稿。除非用户另有要求，无需另建、导出或查找可页源代码。"
    ];
    if(target==="claude")lines.push("仅限本机 Code。权限请求由我确认。手动重载在 Connectors → Reload → Reload servers。");
    if(target==="codex")lines.push("请在本会话使用工具搜索，查找 mcp__classpage__studio_session_pair。thread 只填当前真实线程 UUID。成功后不要再登记、重载或打开引导。");
    if(guideExe){
      const setup=guideExe.replace(/[^\\/]+$/,"setup\\agents.py");
      lines.push("若找不到 classpage，先刷新工具列表。仍没有时，只运行下列可页自带的登记命令一次，再用客户端支持的方式重载工具并重试。已登记则跳过登记。不要手写配置或另建服务。"+
        JSON.stringify({program:config.mcpServers.classpage.command,args:["-B","-X","utf8",setup,"connect",target]}));
    }else lines.push("缺工具时，通过客户端支持的 MCP 管理入口复用或添加本机服务，保留其他配置，刷新后重试。"+JSON.stringify(config));
    lines.push("不要代点授权、放宽权限、重启软件或绕过 MCP。码失效时请我重新复制。");
    lines.push("若重试仍缺工具，或需要我"+({codex:"在 Codex 重新载入 MCP 或确认工具权限",workbuddy:"在 WorkBuddy 信任该服务",claude:"在 Connectors 重载服务或确认工具权限",dsh:"手动重载 Harness"}[target])+"，请立即打开可页新手引导，说明卡在哪一步，等我说「继续连接可页」后在原聊天重试。成功时不要打开。我要求重新打开引导时也用此入口。");
    if(guideExe)lines.push("引导入口，优先启动 "+JSON.stringify({program:guideExe,args:["--guide",target]})+"，无法启动时再用 "+JSON.stringify({
      method:"POST",url:new URL("/api/onboarding/"+target,location.origin).href,body:{ticket:guideTickets[target]}
    })+"。");
    lines.push("无法打开窗口时，提示我到可页「连接模型 → 新手引导」，或打开 "+new URL("/agent-guide.html#"+target,location.origin).href);
    return lines.join("\n");
  }
  function copyBox(body, text, name) {
    const box=nodes("textarea");box.readOnly=true;box.value=text;box.rows=4;box.setAttribute("aria-label",name);
    const note=nodes("span","","copy-result");note.setAttribute("role","status");
    const copy=button("复制"+name,async()=>{
      try { await navigator.clipboard.writeText(text);note.textContent="已复制"+name; }
      catch { box.focus();box.select();note.textContent=document.execCommand("copy")?"已复制"+name:"已选中文字，可按 Ctrl+C 复制"; }
    },"outline");
    body.append(box,copy,note);
  }
  let candidates=[],explicitDisconnect=false,tab="agent",config=null,software="dsh",setupMessage="",canConfigure=false,guideExe=null,guideTickets={},issuedHost="";
  window.addEventListener("focus",()=>{
    if(!busy && canConfigure && tab==="agent" && dialogDeck===deck && $("dialog")?.open)paintDialog();
  });
  async function dialog(initialTab="agent") {
    const id=deck;
    if (!room || !id) return;
    const [result, setup]=await Promise.all([post("status",{include_recoverable:true}),api("/api/session/config",{details:true})]);
    if(id!==deck)return;
    update(result,id);
    candidates=result.recoverable||[];
    config=setup.config;canConfigure=setup.canConfigure && !!window.chrome?.webview;guideExe=setup.guideExe;guideTickets=setup.guideTickets||{};setupMessage="";
    tab="agent";
    const parent=openDialog("连接模型");
    const tabs=nodes("div","","connection-tabs");
    tabs.setAttribute("role","group");
    tabs.setAttribute("aria-label","连接方式");
    const body=nodes("div");body.id="sessionSheet";
    function select(key) {
      tab=key;
      tabs.style.setProperty("--segment",key==="agent"?0:1);
      for(const el of tabs.children)el.setAttribute("aria-pressed",String(el.dataset.tab===key));
      body.replaceChildren();
      if(key==="agent")paintDialog();
      else configureAgent(body).catch(error=>{if(body.isConnected && tab==="api")body.textContent=error.message;});
    }
    for(const [key,label] of [["agent","连接 Agent 软件"],["api","连接 API"]]){
      const control=button(label,()=>select(key));control.dataset.tab=key;tabs.append(control);
    }
    parent.append(tabs,body);
    dialogDeck=id;select(initialTab==="api"?"api":"agent");
    $("dialog").addEventListener("close",()=>{dialogDeck="";},{once:true});
  }
  function action(name, handler, cls="outline") {
    const control=button(name,async()=>{
      if(busy)return;
      busy=true;control.disabled=true;
      try{await handler();}finally{busy=false;control.disabled=false;}
    },cls);
    return control;
  }
  function paintDialog() {
    const body=$("sessionSheet");
    if (!body || dialogDeck!==deck || tab!=="agent")return;
    body.replaceChildren();
    if(link?.state==="bound") {
      body.append(nodes("h3",link.host+(link.label?" · "+link.label:"")),
        nodes("p","本对话框的留言由该聊天领取。关闭可页后保留此连接。投递方式见下方状态。","minor"));
      if(link.thread)body.append(nodes("p","线程 "+link.thread,"minor"));
      if(workerModel && workerDeck===deck){
        body.append(nodes("p","当前留言由 API 模型 "+workerModel+" 处理。","minor"),
          action("改由此会话处理",async()=>{
            await api("/api/agent",{enabled:false});workerModel="";workerDeck="";renderDock(true);paintDialog();
          }));
      }
      const continuation=nodes("details");continuation.append(nodes("summary","在这条会话中取件"));
      copyBox(continuation,"在本聊天使用原 credential 调用 studio_session_receive，timeout 为 0，处理完成后结束本轮。按留言给出的页面和选区处理，用 studio_session_ack 确认收件，用 studio_session_reply 回写。若本聊天已丢失凭据，请告诉我重新配对。","接续提示词");
      body.append(nodes("p",link.wakeEnabled?(link.host==="WorkBuddy"?"已启用窗口投递。保持该聊天打开，输入框空闲后可页会发送通知。":"新留言会通知这条会话"):"此会话使用手动取件，留言会保存在队列中","minor"));
      body.append(continuation);
      if(link.host==="Codex" && link.thread) {
        body.append(action(link.wakeEnabled?"停用空闲唤醒":"验证并启用 Codex 空闲唤醒",async()=>{
          await post("wake",{link_id:link.id,enabled:!link.wakeEnabled});await refresh();
        }));
        body.append(nodes("p",link.wakeEnabled?"已启用同线程提醒；忙碌时等待，送达以会话确认为准。":"可选。需要同一台机器上的 Codex 共享服务；仅提醒已验证的空闲线程。","minor"));
      }
      if(link.host==="WorkBuddy")body.append(action(link.wakeEnabled?"停用窗口投递":"验证并启用窗口投递",async()=>{
        await post("wake",{link_id:link.id,enabled:!link.wakeEnabled});await refresh();
      }));
      body.append(action("断开绑定",async()=>{
        if(!window.confirm("断开该聊天并取消尚未完成的定向留言？"))return;
        explicitDisconnect=true;
        try { await post("disconnect",{link:link.id});code=null;setupMessage="会话已断开，MCP 登记保留。";await refresh(); }
        finally { explicitDisconnect=false; }
      }));
    } else {
      if(moved){
        body.append(nodes("p","原绑定已在其他窗口变更。可重新配对，或将后续留言发送到此幻灯片的普通待办。","minor"));
        body.append(action("使用普通待办",()=>{moved=false;renderDock(true);paintDialog();}));
      }
      const host=nodes("select");
      host.setAttribute("aria-label","Agent 软件");
      for(const [id,{name}] of Object.entries(agentHosts)){
        const option=nodes("option",name);option.value=id;host.append(option);
      }
      host.value=software;host.onchange=()=>{software=host.value;setupMessage="";paintDialog();};
      body.append(host);
      const claudeHint=canConfigure
        ?"首次使用可登记本机用户级 MCP。已有可页工具时选「仅复制配对提示词」。"
        :"请在 Claude Code 本机会话中配对。首次使用可从「查看本机 MCP 配置」取得服务参数。";
      const hints={
        claude:claudeHint,
        codex:"把提示词发送到目标 Codex 聊天。仅使用可页的 classpage 服务。",
        workbuddy:"把连接指令发到目标聊天。发送留言时可页会短暂切换到已校验的 WorkBuddy 聊天，并在空白输入框中发送提醒。"
      };
      body.append(nodes("p",setupMessage || hints[software] || "把连接指令发给目标聊天。已有可页工具时可直接配对。","minor"));
      if(link && code?.link===link.id && issuedHost===software) {
        body.append(nodes("p","配对码 "+code.code+" · 有效至 "+new Date(code.expires*1000).toLocaleTimeString()));
        copyBox(body,pairingText(code,config,issuedHost),"连接指令");
      }
      const issuePrompt=async configure=>{
        const target=software,id=deck,currentRoom=room;
        if(configure){
          try{await KeyeHosts.request(target);}
          catch(error){setupMessage=error.message;paintDialog();return;}
        }
        if(id!==deck || currentRoom!==room)return;
        code=await post("issue",{target:agentHosts[target].host,notify_host:target==="workbuddy"?"workbuddy":""});
        if(id!==deck || currentRoom!==room)return;
        issuedHost=target;
        let copied=false;
        try{await navigator.clipboard.writeText(pairingText(code,config,target));copied=true;}catch{}
        setupMessage=(copied?"已复制。":"已生成，可手动复制。")+(target==="claude"?"发到本机 Code 会话。若提示配置变更，选择 Connectors → Reload → Reload servers。首次配对时请核对并确认工具权限。":"发到目标聊天，Agent 将直接尝试配对。");
        await refresh();paintDialog();
      };
      const prepareHost=canConfigure;
      const promptLabel=prepareHost?"登记并复制配对提示词":link?"重新生成配对提示词":"复制配对提示词";
      body.append(action(promptLabel,()=>issuePrompt(prepareHost),"primary"));
      if(prepareHost)body.append(action("仅复制配对提示词",()=>issuePrompt(false)));
      if(link)body.append(action("取消配对",async()=>{
        await post("disconnect",{link:link.id});code=null;setupMessage="配对已取消，旧提示词已失效。";await refresh();paintDialog();
      }));
      if(!link && candidates.length) {
        const group=section(body,"接回此幻灯片的既有会话");
        for(const c of candidates)group.append(action("接回 "+(c.label||c.host),async()=>{
          if(!window.confirm("将此绑定和它的留言接到当前对话框？原窗口将停止接收。"))return;
          await post("recover",{link:c.id});candidates=[];await refresh();
        }));
      }
    }
    body.append(action("新手引导",async()=>{
      const host=link?.state==="bound"?Object.keys(agentHosts).find(id=>agentHosts[id].host===link.host)||software:software;
      if(guideExe && window.chrome?.webview){
        window.chrome.webview.postMessage("connection-guide:"+host);
      }
      else window.open("/agent-guide.html#"+host,"_blank","noopener,width=480,height=440");
    }));
    const selected=link?.state==="bound"?Object.keys(agentHosts).find(k=>agentHosts[k].host===link.host):software;
    if(canConfigure && selected){
      const label=nodes("p","正在读取服务登记…","minor");
      body.append(label);
      KeyeHosts.inspect(selected,label,()=>{
        const remove=action("断开 MCP",async()=>{
          explicitDisconnect=true;
          try{
            const result=await KeyeHosts.disconnect(selected);
            if(issuedHost===selected)code=null;
            candidates=(await post("status",{include_recoverable:true})).recoverable||[];
            await refresh();setupMessage=result;paintDialog();toast(result);
          }catch(e){toast(e.message);}
          finally{explicitDisconnect=false;}
        });
        label.after(remove);
      });
    }
    const info=nodes("details");info.append(nodes("summary","查看本机 MCP 配置"));
    if(candidates.length){
      const group=section(body,"其他已连接会话");
      for(const c of candidates){
        const row=nodes("div");row.append(nodes("span",c.host+" · "+(c.label||"未命名会话")));
        row.append(action("断开",async()=>{
          if(!window.confirm("断开该会话并取消它尚未处理的留言？"))return;
          await api("/api/session/disconnect-saved",{deck,link:c.id});
          candidates=(await post("status",{include_recoverable:true})).recoverable||[];paintDialog();
        }));group.append(row);
      }
    }
    info.ontoggle=async()=>{
      if(!info.open || info.children.length>1)return;
      try{
        const result=await api("/api/session/config",{});
        const {command,args}=result.mcpServers.classpage;
        copyBox(info,JSON.stringify(result,null,2),"MCP 配置");
        copyBox(info,"[mcp_servers.classpage]\ncommand = "+JSON.stringify(command)+"\nargs = "+JSON.stringify(args),"Codex TOML 配置");
      }
      catch(e){toast(e.message);}
    };
    body.append(info);
  }
  return {enter,send,refresh,pollQuery,update,describe,dialog,labels,
    get marker(){return marker},get history(){return history},get bound(){return link?.state==="bound"},
    get pending(){return link?.state==="pairing"},get ready(){return ready}};
})();
