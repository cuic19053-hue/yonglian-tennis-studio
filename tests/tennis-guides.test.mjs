import assert from "node:assert/strict";
import test from "node:test";
import { frameMetrics, inPoster, inspectRegion, photoPlacement, posterFormats, safeInset } from "../src/tennis-framing.js";
import { badgeOffset, edgeAnchor, edgeHints, guideTargets, projected, safeWindow } from "../src/tennis-guides.js";
import { inspectMarks } from "../src/tennis-regions.js";
import { lensWindows } from "../src/tennis-detail.js";

const close = (actual,expected) => assert.ok(Math.abs(actual-expected)<1e-6,actual+" != "+expected);
const idPlacement = layout => ({left:0,top:0,width:layout.width,height:layout.height,layout});

for (const [format,layout] of Object.entries(posterFormats)) {
  test(format+" detail crops match for the full image and raster, even across the boundary",()=>{
    const image={naturalWidth:1295,naturalHeight:1857};
    const p=photoPlacement(frameMetrics(image,format),{x:.23,y:.92,zoom:1.87});
    for (const t of [{x:.17,y:.2},{x:.84,y:.69,bounds:{left:.72,top:.4,right:.96,bottom:.98}}]) {
      const {original,output}=lensWindows(image,t,p,600/390);
      const center=projected(t,p);
      close(original.x+original.width/2,image.naturalWidth*t.x);
      close(original.y+original.height/2,image.naturalHeight*t.y);
      close(output.x+output.width/2,center.x);
      close(output.y+output.height/2,center.y);
      close(output.width/original.width,p.width/image.naturalWidth);
      close(output.height/original.height,p.height/image.naturalHeight);
      close(output.width/output.height,600/390);
    }
  });
  test(format+" safety lines are inset perpendicularly from all four print edges",()=>{
    const inset=safeWindow(layout);
    for (const [i,a] of layout.window.entries()) {
      const j=(i+1)%4, b=layout.window[j], dx=b.x-a.x,dy=b.y-a.y;
      for (const point of [inset[i],inset[j]]) {
        close((dx*(point.y-a.y)-dy*(point.x-a.x))/Math.hypot(dx,dy),safeInset);
      }
    }
  });
  test(format+" guides and direction alerts follow source-relative positions through pan and zoom",()=>{
    const m=frameMetrics({naturalWidth:1234,naturalHeight:965},format);
    const bounds={left:.35,top:.67,right:.54,bottom:.89};
    const mark={id:7,kind:"racket",x:.445,y:.78,bounds};
    const stats=new Set();
    for (const zoom of [m.minZoom,.92,1,1.5,2.25,3]) {
      for (const x of [0,.42,1]) for (const y of [0,.5,.9,1]) {
        const p=photoPlacement(m,{zoom,x,y});
        const {regions}=inspectMarks([],[mark],p);
        const [target]=guideTargets(regions,[mark],p);
        stats.add(target.status);
        close((target.center.x-p.left)/p.width,mark.x);
        close((target.center.y-p.top)/p.height,mark.y);
        assert.equal(target.centerInPoster,inPoster(mark,p));
        close(target.box.bottom,projected({x:0,y:bounds.bottom},p).y);
        const hints=edgeHints([target],layout);
        assert.deepEqual(hints.map(h=>h.edge),inspectRegion(bounds,p).crossed);
        for (const h of hints) {
          const dx=Math.cos(h.angle*Math.PI/180),dy=Math.sin(h.angle*Math.PI/180);
          const point={x:(h.x-p.left)/p.width,y:(h.y-p.top)/p.height};
          assert.ok(inPoster(point,p));
          assert.equal(inPoster({x:point.x+dx/p.width,y:point.y+dy/p.height},p),false);
        }
      }
    }
    assert.deepEqual([...stats].sort(),["inside","outside","partial"]);
  });
}

test("a center on the border stays visible, a cut box still gets a pin, and two marks share one edge",()=>{
  const layout=posterFormats.portrait;
  const p=idPlacement(layout);
  const marks=[
    {id:21,x:.5,y:934/1350,kind:"racket"},
    {id:22,x:.45,y:.65,kind:"racket",bounds:{left:.34,top:.58,right:.56,bottom:.72}},
    {id:23,x:.8,y:.74,kind:"limb"},
  ];
  const targets=guideTargets(inspectMarks([],marks,p).regions,marks,p);
  assert.equal(targets.find(t=>t.markerId===21).status,"inside");
  assert.equal(targets.find(t=>t.markerId===22).centerInPoster,true);
  const hints=edgeHints(targets,layout,"mark-23");
  assert.equal(hints.length,1);
  assert.equal(hints[0].edge,"bottom");
  assert.deepEqual(hints[0].keys,["mark-22","mark-23"]);
  close(hints[0].x,.8*layout.width);
  close(hints[0].y,934);
  close(hints[0].angle,90);
});

test("a partial diagonal warning lands on the actual intersection, not above a very wide box",()=>{
  const layout=posterFormats.landscape;
  const box={left:635,top:500,right:1440,bottom:530};
  const center={x:1037.5,y:515};
  const {x,y,angle}=edgeAnchor(center,"diagonal",layout,box);
  assert.ok(x>=box.left && x<=box.right && y>=box.top && y<=box.bottom);
  close(x,811-321*y/932);
  assert.ok(angle<-90 && angle>-180);
});

test("far outside points are pinned to the two real edges and clear on re-entry",()=>{
  const layout=posterFormats.portrait;
  const marks=[{x:.98,y:.02,id:9,kind:"technique"}];
  const p={...idPlacement(layout),left:400};
  const out=edgeHints(guideTargets([],marks,p),layout);
  assert.deepEqual(out.map(h=>h.edge).sort(),["right","top"]);
  assert.ok(out.every(h=>h.x===1080 && h.y===82));
  assert.deepEqual(badgeOffset(out.find(h=>h.edge==="right"),out,layout),{x:0,y:1});
  assert.deepEqual(badgeOffset(out.find(h=>h.edge==="top"),out,layout),{x:-1,y:0});
  const back={...p,left:0,top:100};
  assert.deepEqual(edgeHints(guideTargets([],marks,back),layout),[]);
});
