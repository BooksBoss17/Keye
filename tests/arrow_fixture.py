from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import blank, element, slide
from portable import offline
from store import Store

out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True,exist_ok=True)
store = Store(out/'source-library/studio.sqlite')
deck = blank("放映方向键验收")
controls = """<button id="focus">实验</button><input id="range" type="range" value="50">
<button id="custom" onkeydown="if(event.key==='ArrowDown'){event.preventDefault();this.textContent='已处理'}">自定义键</button>"""
for i in (1,2,3):
    page = slide(f"第 {i} 页")
    page.update(transition="none",transitionDuration=0)
    for index in (1,2):
        name=f"s{index}"
        page["order"].append(name)
        page["elements"][name]=element(text=f"第 {index} 步",x=450,y=175+75*index)
        page["steps"].append(dict(target=name,effect="appear",trigger="click",duration=0,delay=0))
    if i==2:
        page["order"].append("demo")
        page["elements"]["demo"]=element("component",name="课堂实验",html=controls,x=0,y=0,w=420,h=180)
    if i==3:
        page["webPage"]=store.asset("application/octet-stream",controls.encode())
    deck["slides"][f"p{i}"]=page
deck["order"]=["p1","p2","p3"]
html=offline(store,store.create(deck))
for suffix in ("html","htmlppt"):
    (out/f"arrows.{suffix}").write_bytes(html.encode())
