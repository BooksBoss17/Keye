"""Generate a deterministic deck for local-playback.cjs, with optional packaged engine."""
from pathlib import Path
import sys
sys.path.insert(0, str(Path(sys.argv[2]).resolve() if len(sys.argv)>2 else Path(__file__).resolve().parents[1]))
from deck import blank, element, add_element, slide, validate
from portable import offline_pack
from authoring import brief

def fixtures():
    d=blank("局部播放")
    d.update(width=1040,height=620)
    page=d['slides']['p1']
    examples=brief(d)['modeExamples']
    def block(k,x,y,mode,html,**kw):
        add_element(page,element("component",name=k,x=x,y=y,w=460,h=150,playbackMode=mode,
                     html="<style>body{background:#eaf4f5;font:22px system-ui}button,input{font-size:20px}</style>"+html,**kw),k)
    block('css',20,20,'auto',examples['auto']['html'],localPlayback='full')
    block('clock',520,20,'step',"""<output>初始</output><script>
    window.log=[];function paint(){document.querySelector('output').value=(log.at(-1)||'初始')+' '+studioClock.now().toFixed(3);requestAnimationFrame(paint)}
    paint();addEventListener('studio-action',e=>log.push(e.detail))
    </script>""",actions=['一','二'],localPlayback='full')
    block('h',20,205,'hybrid',"""<button data-studio-transport>局部暂停</button><button id='edit'>调查</button><output></output>
    <script>window.log=[];window.framesRun=0;window.aborts=0;let stopped=false;
    const out=document.querySelector("output");out.value=studioInitialState?.s||'初始';
    studioIntroSignal.addEventListener('abort',()=>aborts++);
    studioIntro(t=>{if(!stopped)out.value='开场'+(++framesRun)});
    document.querySelector('button').onclick=()=>stopped=!stopped;
    document.querySelector('#edit').onclick=()=>{out.value='调查结果';studioSaveState({s:out.value})};
    addEventListener('studio-action',e=>{log.push(e.detail);out.value=e.detail});
    </script>""",actions=['预设','再次'],rememberState=True)
    block('i',520,205,'interactive',"""<button>选择</button><output></output><script>
    const out=document.querySelector('output');
    studioIntro(t=>{out.value='示范'+t.toFixed(3)});
    document.querySelector('button').onclick=()=>out.value='已选';
    </script>""",actions=[])
    block('none',20,392,'auto','未接时钟',localPlayback='full')
    add_element(page,element(text="结论",x=520,y=394,w=250,h=70),'note')
    def action(key, name, trigger='click', delay=0):
        return dict(target=key,action=name,effect='component',trigger=trigger,delay=delay,duration=0)
    page['steps']=[action('clock','一'),action('h','预设'),action('h','再次'),
                   dict(target='note',effect='appear',trigger='with',duration=0,delay=0),action('clock','二')]
    page=slide("混合示例")
    d['slides']['p2']=page;d['order'].append('p2')
    block('example',20,20,'hybrid',examples['hybrid']['html'], actions=['推进'])
    page['steps']=[action('example','推进')]
    page=slide("定时翻页")
    d['slides']['p3']=page;d['order'].append('p3')
    page['pptAdvanceMs']=1400
    block('wait',20,20,'auto',examples['auto']['html'],localPlayback='basic')
    page=slide("结束")
    d['slides']['p4']=page;d['order'].append('p4')
    validate(d)
    return offline_pack(dict(deck=d,assets={}))

if __name__=="__main__":
    Path(sys.argv[1]).write_text(fixtures(), encoding='utf-8')
