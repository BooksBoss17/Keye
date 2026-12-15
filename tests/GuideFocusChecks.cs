using System;
using System.Reflection;
using System.Collections.Generic;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
// Compile with the Windows .NET Framework csc. Pass the built Keye.exe as argument 1.
// Keep its app/ui/agent-guide.json next to the test executable. No real client required.
public class GuideFocusChecks{
 static BindingFlags flags=BindingFlags.Instance|BindingFlags.NonPublic;
 static object item(Form f,string name){return f.GetType().GetField(name,flags).GetValue(f);}
 static void set(Form f,string name,object value){f.GetType().GetField(name,flags).SetValue(f,value);}
 static void check(bool ok,string label){if(!ok)throw new Exception(label);}
 [STAThread] public static void Main(string[] args){
  Application.EnableVisualStyles();
  var t=Assembly.LoadFrom(args[0]).GetType("ConnectionGuide");
  var turn=t.GetMethod("MoveStep",flags);
  var trust=t.GetMethod("TrustRow",BindingFlags.Static|BindingFlags.NonPublic);
  string msg="首次连接此 MCP 服务需要您的信任确认。";
  Func<string[],bool> match=ls=>(bool)trust.Invoke(null,new object[]{new List<string>(ls),"classpage"});
  check(match(new[]{"classpage",msg})&&match(new[]{"classpage","工具","启用",msg}),"Trust evidence");
  check(!match(new[]{"classpage","another",msg})&&!match(new[]{"classpage","other"})&&!match(new[]{"not-classpage",msg}),"Other service");
  var binding=BindingFlags.NonPublic|BindingFlags.Static;
  var resolve=t.GetMethod("ResolveMarker",binding);
  var outline=t.GetNestedType("Outline",BindingFlags.NonPublic);
  var mask=outline.GetMethod("Mask",binding);
  var win=new Rectangle(-1800,100,1500,820);
  var field=new Rectangle(-1530,250,850,480);
  var back=new Rectangle(-1520,160,134,30);
  var save=new Rectangle(-820,160,90,30);
  var last=new Rectangle(-1475,602,13,19);
  var card=new Rectangle(-645,530,290,300);
  var rows=new Dictionary<string,List<Rectangle>>();
  var braces=new List<Rectangle>();
  var fields=new List<Rectangle>();
  var trustBoxes=new List<Rectangle>();
  var marker=new object[]{"自定义连接器","classpage",rows,braces,fields,trustBoxes,false,false,false,null,null,null,null,null};
  Func<Rectangle> now=()=> (Rectangle)resolve.Invoke(null,marker);
  rows["返回 MCP 列表"]=new List<Rectangle>{back};
  rows["保存"]=new List<Rectangle>{save};
  check(now().IsEmpty,"disabled Save is not the target");
  fields.Add(field);
  check(now().Contains(field),"editor area");
  braces.Add(new Rectangle(-1350,423,14,19));braces.Add(last);
  check(now().Contains(last) && marker[13].ToString().Contains("Enter"),"final brace");
  using(var r=(Region)mask.Invoke(null,new object[]{win,last,card})){
    check(!r.IsVisible(last.Left-win.Left+2,last.Top-win.Top+2),"focused control not dimmed");
    check(!r.IsVisible(card.Left-win.Left+3,card.Top-win.Top+3),"guide not dimmed");
    check(r.IsVisible(26,26),"other area dimmed");
  }
  marker[6]=true;check(now().Contains(save),"enabled Save highlighted");
  marker[6]=false;marker[8]=true;check(now().Contains(back),"saved to list");
  rows.Clear();marker[0]="Connectors";
  rows["New session"]=new List<Rectangle>{back};
  rows["Side panel"]=new List<Rectangle>{save};
  check(now().IsEmpty && marker[13].ToString().Contains("新会话"),"blank Code session");
  rows.Remove("New session");check(now().Contains(save),"existing side panel");
  rows["Reload"]=new List<Rectangle>{last};check(now().Contains(last),"reload");
  rows["Reload servers"]=new List<Rectangle>{back};check(now().Contains(back),"reload servers");
  rows.Clear();rows["MCP servers"]=new List<Rectangle>{field};rows["classpage"]=new List<Rectangle>{back};
  rows["Connected"]=new List<Rectangle>{last};rows["Done"]=new List<Rectangle>{save};
  check(now().Contains(save),"done");
  rows.Clear();marker[0]="信任";rows["添加 MCP"]=new List<Rectangle>{save};
  rows["MCP 服务管理"]=new List<Rectangle>{field};rows["classpage"]=new List<Rectangle>{back};
  trustBoxes.Add(save);check(now().Contains(save) && (bool)marker[12],"trust target");
  trustBoxes.Clear();
  rows["classpage"]=new List<Rectangle>{new Rectangle(643,437,94,24)};
  rows["14/14 个工具已启用"]=new List<Rectangle>{new Rectangle(643,469,161,20)};
  foreach(string target in new[]{"自定义连接器","信任"}){
    marker[0]=target;
    check(now().IsEmpty && (bool)marker[10] && !(bool)marker[12],"enabled service must not be spotlighted");
  }
  marker[7]=true;marker[8]=false;
  check(now().Contains(save),"cached tools still require refresh");
  marker[7]=false;
  rows["classpage"].Add(last);
  check(now().IsEmpty && !(bool)marker[10],"ambiguous name cannot confirm service");
  rows["classpage"].RemoveAt(1);
  rows.Remove("classpage");
  check(now().Contains(save)&&!(bool)marker[10],"missing service directs to add");
  rows.Clear();
  rows["自定义连接器"]=new List<Rectangle>{field};
  marker[0]="自定义连接器";
  check(now().Contains(field),"connector control");
  rows.Clear();marker[0]="Codex MCP";
  var normalize=t.GetMethod("CodexLabel",binding);
  Func<string,string> label=n=>(string)normalize.Invoke(null,new object[]{n});
  foreach(string n in new[]{"MCP 4","MCP","MCP12","MCP (2)","MCP（8）"})check(label(n)=="MCP","MCP count");
  check(label("MCP Hub")!="MCP" && label("MCP 应用")!="MCP","only a tab");
  rows["插件"]=new List<Rectangle>{field};
  check(now().IsEmpty,"ignore the plugins shortcut on the main page");
  rows[label("设置 Ctrl+,")]=new List<Rectangle>{back};
  check(now().Contains(back) && marker[13].ToString().Contains("设置"),"open settings");
  rows.Remove("设置");rows["返回应用"]=new List<Rectangle>{back};rows["连接"]=new List<Rectangle>{save};
  check(now().Contains(field) && marker[13].ToString().Contains("插件"),"prefer plugins in settings");
  rows.Remove("插件");check(now().Contains(save),"connections fallback");
  rows[label("MCP 4")]=new List<Rectangle>{last};
  check(now().Contains(last) && marker[13].ToString().Contains("MCP"),"MCP tab above the list");
  rows["MCP"].Add(back);check(now().IsEmpty,"ambiguous tabs fail closed");
  rows["MCP"].RemoveAt(1);
  rows["搜索 MCP 服务器"]=new List<Rectangle>{field};
  check(now().IsEmpty,"unmask search and switches");
  rows.Remove("搜索 MCP 服务器");rows["classpage"]=new List<Rectangle>{back};
  check(now().IsEmpty && marker[13].ToString()=="","do not point to the server name");
  rows.Clear();rows["MCP servers"]=new List<Rectangle>{back};
  check(now().Contains(back),"legacy settings item");
  rows.Clear();rows["Back to app"]=new List<Rectangle>{back};
  rows["Plugins"]=new List<Rectangle>{save};check(now().Contains(save),"English settings");
  Console.WriteLine("CODEX ROUTE OK");
  Console.WriteLine("MARKERS OK");
  foreach(var host in new[]{"workbuddy","claude","codex","dsh"})foreach(var mode in new[]{"prepare","wait","manual"}){
   using(var f=(Form)Activator.CreateInstance(t,flags,null,new object[]{host,mode},null)){
    var b=(Button)item(f,"next");
    turn.Invoke(f,new object[]{0});
    check(!b.Enabled,host+" absent");
    if(host=="codex")check(((Label)item(f,"body")).Text.Contains("登记可页 MCP"),"register before navigation");
    set(f,"service","classpage");
    turn.Invoke(f,new object[]{0});
    var open=(Button)item(f,"register");
    var heading=(Label)item(f,"heading");
    var note=(Label)item(f,"instruction");
    var body=(Label)item(f,"body");
    bool wb=host=="workbuddy";
    if(wb){
     var start=t.GetMethod("BeginConnectors",flags);
     var update=t.GetMethod("UpdateWorkBuddy",flags);
     Action<bool,bool,bool,bool> show=(listed,editor,pending,refresh)=>
         update.Invoke(f,new object[]{listed,editor,pending,refresh,""});
     show(true,false,false,false);
     check((int)item(f,"index")==0 && !b.Enabled && open.Text=="打开连接器" &&
       open.BackColor!=Color.White && f.ActiveControl==open,"first action belongs to the guide");
     check(note.Text.Contains("打开连接器") && !note.Text.Contains("复制提示词"),"first instruction");
     start.Invoke(f,null);
     check(b.Enabled && (int)item(f,"index")==0,"manual fallback after opening");
     if(mode!="manual"){
       show(true,false,false,true);
       check(!b.Enabled && heading.Text.Contains("刷新"),"do not trust cached row");
       show(false,true,false,true);
       check(!b.Enabled && body.Text.Contains("Enter"),"refresh path");
     }
     show(true,false,true,false);
     check(!b.Enabled && heading.Text.Contains("信任") && !note.Text.Contains("复制提示词"),"wait for trust");
     show(true,false,false,false);
     check((int)item(f,"index")==1 && b.Enabled && b.BackColor!=Color.White &&
       f.ActiveControl==b,"ready: emphasize final guide action");
     if(mode=="prepare"){
       check(heading.Text.Contains("复制提示词") && note.Text.Contains("右下角") &&
         body.Text.Contains("无需点击") && body.Text.Contains("classpage") &&
         note.Text.Contains("WorkBuddy") && note.Text.Contains("发送一次") &&
         ((Label)item(f,"status")).Text.Contains("核对聊天编号"),"final destination");
     }
     show(true,false,false,false);
     check(f.ActiveControl==b && (int)item(f,"index")==1,"stable ready state");
     show(true,false,true,false);
     check(!b.Enabled && (int)item(f,"index")==0,"revoked trust");
     show(true,false,false,false);
    }else{
     check(b.Enabled,host+" registered");
     turn.Invoke(f,new object[]{1});
    }
    check(b.Text==(mode=="prepare"?"复制提示词":mode=="wait"?"继续配对":"关闭引导"),"mode");
    for(int step=1;step>=0;--step){
     if(step==0){
       typeof(Button).GetMethod("OnClick",flags).Invoke(item(f,"previous"),new object[]{EventArgs.Empty});
       check(wb ? !b.Enabled && f.ActiveControl==open : b.Enabled,"return to first action");
     }
     if(host=="claude"){
      var copy=heading.Text+body.Text+note.Text;
      check(!copy.Contains("This computer")&&!copy.Contains("问候")&&!copy.Contains("无需再发"),"no conflicting Claude instructions");
      if(mode=="manual" && step==0)
       check(body.Text.Contains("输入框")&&body.Text.Contains("粘贴")&&body.Text.Contains("发送一次"),"paste and send");
      if(mode=="wait")
       check(note.Text.Contains(b.Text)&&!copy.Contains("粘贴"),"resume existing Claude request");
     }
     if(host=="codex"){
      if(step==0){
       var text=body.Text;
       check(text.Contains("左下角头像") && text.Contains("「设置」") && text.Contains("Ctrl+,") &&
         text.Contains("「插件」") && text.Contains("「连接」") && text.Contains("顶部的「MCP」") &&
         text.Contains("classpage") && text.Contains("蓝色") && note.Text.Contains("下一步"),"Codex route");
      }else{
       check(body.Text.Contains("返回应用") && body.Text.Contains("studio_session_pair"),"return to chat");
       if(mode=="wait")check(note.Text.Contains("继续配对") && !note.Text.Contains("粘贴"),"no repeated send");
       if(mode=="prepare")check(note.Text.Contains("复制提示词") && note.Text.Contains("发送一次"),"copy destination");
      }
      if(args.Length==2){
       // Paint the client area without triggering Shown and launching a real host check.
       var panel=f.Controls[0];
       panel.Font=f.Font;panel.BackColor=f.BackColor;panel.ForeColor=f.ForeColor;
       panel.Parent=null;
       panel.Size=f.ClientSize;
       panel.CreateControl();
       panel.PerformLayout();
       using(var bmp=new Bitmap(panel.Width,panel.Height)){
        panel.DrawToBitmap(bmp,new Rectangle(0,0,bmp.Width,bmp.Height));
        bmp.Save(Path.Combine(args[1],"codex-"+mode+"-"+step+".png"),System.Drawing.Imaging.ImageFormat.Png);
       }
       f.Controls.Add(panel);
      }
     }
     foreach(string n in new[]{"instruction","heading","body","status","position"}){
      var c=(Label)item(f,n);
      var h=TextRenderer.MeasureText(c.Text,c.Font,new Size(c.Width-4,2048),TextFormatFlags.WordBreak).Height;
      if(c.Text.Length>0 && h>c.Height)Console.WriteLine("CLIP "+host+" "+mode+" "+step+" "+n+" "+h+" "+c.Height);
      check(!c.Text.Contains("继续连接可页")&&!c.Text.Contains("{service}"),host+" instruction");
     }
    }
    check(!(bool)item(f,"confirmed"),"implicit confirm");
    Console.WriteLine("PASS "+host+" "+mode);
    ((IDisposable)item(f,"outline")).Dispose();
    ((IDisposable)item(f,"timer")).Dispose();
   }
  }
 }
}