"""Small DrawingML chart fixtures. Regenerate with Python; no Office, workbook or network needed."""
from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile, ZIP_DEFLATED

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deck import validate
from store import Store
import studio

P="http://schemas.openxmlformats.org/presentationml/2006/main"
A="http://schemas.openxmlformats.org/drawingml/2006/main"
C="http://schemas.openxmlformats.org/drawingml/2006/chart"
R="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS=f'xmlns:p="{P}" xmlns:r="{R}" xmlns:a="{A}" xmlns:c="{C}"'
KIND=("barChart","barChart","lineChart","pieChart","areaChart","doughnutChart","scatterChart","bar3DChart")


def relationships(entries):
    ns="http://schemas.openxmlformats.org/package/2006/relationships"
    return f'<Relationships xmlns="{ns}">'+''.join(f'<Relationship Id="r{i}" Type="{R}/{k}" Target="{v}"/>'
        for i,(k,v) in enumerate(entries,1))+'</Relationships>'


def points(data):
    return ''.join(f'<c:pt idx="{i}"><c:v>{v}</c:v></c:pt>' for i,v in enumerate(data) if v is not None)


def series(j,title,data,scatter):
    categories=["甲","乙","丙","丁"] if not scatter else ["-1","2","4","6"]
    cat="xVal" if scatter else "cat"
    val="yVal" if scatter else "val"
    return f"""<c:ser><c:idx val="{j}"/><c:order val="{j}"/><c:tx><c:v>{title}</c:v></c:tx>
    <c:{cat}><c:strLit><c:ptCount val="4"/>{points(categories)}</c:strLit></c:{cat}>
    <c:{val}><c:numRef><c:f>data!$B$2:$B$5</c:f><c:numCache><c:ptCount val="4"/>
    {points(data)}</c:numCache></c:numRef></c:{val}></c:ser>"""


def write_fixture(path):
    with ZipFile(path,"w",ZIP_DEFLATED)as z:
        z.writestr("_rels/.rels",relationships([("officeDocument","ppt/presentation.xml")]))
        z.writestr("ppt/_rels/presentation.xml.rels",relationships(
            [("slide",f"slides/slide{i+1}.xml") for i in range(len(KIND))]))
        ids=''.join(f'<p:sldId id="{256+i}" r:id="r{i+1}"/>' for i in range(len(KIND)))
        z.writestr("ppt/presentation.xml",f'<p:presentation {NS}><p:sldIdLst>{ids}</p:sldIdLst>'
            '<p:sldSz cx="12192000" cy="6858000"/></p:presentation>')
        for n,kind in enumerate(KIND,1):
            z.writestr(f"ppt/slides/_rels/slide{n}.xml.rels",relationships([("chart",f"../charts/chart{n}.xml")]))
            z.writestr(f"ppt/slides/slide{n}.xml",f"""<p:sld {NS}><p:cSld><p:spTree>
                <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Chart"/><p:nvPr/></p:nvGraphicFramePr>
                <p:xfrm><a:off x="1270000" y="635000"/><a:ext cx="9652000" cy="5588000"/></p:xfrm>
                <a:graphic><a:graphicData uri="{C}"><c:chart r:id="r1"/></a:graphicData></a:graphic></p:graphicFrame>
                </p:spTree></p:cSld></p:sld>""")
            pie=kind in ("pieChart","doughnutChart")
            scatter=kind=="scatterChart"
            data=series(0,"第一组",[12,18,26,9]if pie else [12,-8,20,0],scatter)
            if not pie:data+=series(1,"第二组",[10,20,None,17],scatter)
            option='<c:barDir val="bar"/><c:grouping val="stacked"/>' if n==2 else ""
            z.writestr(f"ppt/charts/chart{n}.xml",f"""<c:chartSpace {NS}><c:chart>
               <c:title><c:tx><c:rich><a:p><a:r><a:t>图表 {n} · {kind}</a:t></a:r></a:p></c:rich></c:tx></c:title>
               <c:plotArea><c:{kind}>{option}{data}<c:dLbls><c:showVal val="1"/></c:dLbls></c:{kind}></c:plotArea>
               <c:legend/></c:chart><c:externalData r:id="d1"/></c:chartSpace>""")
            z.writestr(f"ppt/charts/_rels/chart{n}.xml.rels",
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                f'<Relationship Id="d1" Type="{R}/package" Target="file:///unavailable/example.xlsx" TargetMode="External"/>'
                '</Relationships>')


def generate(folder):
    path=folder/"charts.pptx"
    write_fixture(path)
    store=Store(folder/"store.sqlite")
    key=studio.import_path(store,path)
    doc=store.state(key)["deck"]
    validate(doc)
    out=folder/"charts.htmlppt"
    out.write_text(studio.offline(store,key),encoding="utf8")
    return doc,out


class ChartTests(unittest.TestCase):
    def test_types_and_live_data_preserved_on_reopen(self):
        with tempfile.TemporaryDirectory()as tmp:
            doc,f=generate(Path(tmp))
            deck=Store(Path(tmp)/"again.sqlite")
            copy=studio.import_path(deck,f)
            self.assertEqual(doc,deck.state(copy)["deck"])
            self.assertNotIn("unavailable/example.xlsx",f.read_text("utf8"))
            values=[]
            for n,page in enumerate(doc["slides"].values(),1):
                obj=page["elements"][f"s{n}-2"]
                self.assertEqual(obj["type"],"chart")
                fmt=obj["pptChart"];values.append(fmt["kind"])
                self.assertEqual(fmt["title"],f"图表 {n} · {KIND[n-1]}")
                self.assertEqual(fmt["stacked"],n==2)
                if n==1:self.assertEqual(obj["text"],"甲\t12\t10\n乙\t-8\t20\n丙\t20\t\n丁\t0\t17")
            self.assertEqual(values,["column","bar","line","pie","area","doughnut","scatter","column"])
            self.assertTrue(any("三维图表"in x for x in doc["importReport"]))

    def test_bad_chart_points_are_not_invented(self):
        from ppt_native_chart import _points
        from xml.etree import ElementTree as ET
        for v in ('NaN','-inf','not-a-number','1e600'):
            with self.assertRaises(ValueError):
                _points(ET.fromstring(f'<values><pt idx="0"><v>{v}</v></pt></values>'),True)
        with self.assertRaises(ValueError):_points(ET.fromstring('<values><pt idx="99999999"/></values>'))
