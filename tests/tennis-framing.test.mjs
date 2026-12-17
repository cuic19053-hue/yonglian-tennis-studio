import assert from "node:assert/strict";
import test from "node:test";
import { frameMetrics, fitPhoto, photoPlacement, defaultFrame, inPoster, sourceOutline,
  inspectRegion, rectangle, protectFrame, corners, zoomPhoto } from "../src/tennis-framing.js";
import { guideRegions, inspectMarks, protectedPoints, regionLabel } from "../src/tennis-regions.js";

test("full frame includes the four original corners of landscape, portrait and panoramic photos", () => {
  for (const format of ["landscape","portrait"]) for (const [naturalWidth,naturalHeight] of [[2000,1333],[2832,4256],[10000,42],[42,10000]]) {
    const metrics = frameMetrics({naturalWidth,naturalHeight}, format);
    const p = photoPlacement(metrics, fitPhoto(metrics));
    for (const x of [0,1]) for (const y of [0,1]) assert(inPoster({x,y},p));
    assert.equal(sourceOutline(p).length,4);
  }
});

test("the slanted edge crops a point that is inside the rectangular bounds", () => {
  const m = frameMetrics({naturalWidth:2000,naturalHeight:1333});
  const p = photoPlacement(m,defaultFrame(m,0.34));
  const point = (x,y) => ({ x:(x-p.left)/p.width, y:(y-p.top)/p.height });
  assert(!inPoster(point(720,30),p));
  assert(inPoster(point(720,800),p));
  assert(!inPoster(point(1200,960),p));
  for (const q of sourceOutline(p)) {
    assert(q.x>=0 && q.x<=1 && q.y>=0 && q.y<=1);
    assert(inPoster(q,p));
  }
});

test("the four manually reviewed racket crops and eight controls agree with the actual photo windows", () => {
  for (const [key,w,h,steps] of [["serve",2000,1333,[78,68]],["groundstroke",2832,4256,[27,36]]]) {
    for (const [i,format] of ["landscape","portrait"].entries()) {
      const m = frameMetrics({naturalWidth:w,naturalHeight:h},format);
      const initial = key==="serve" ? defaultFrame(m,.34) : i ? defaultFrame(m,.5,.56,.81) : fitPhoto(m);
      const guides = guideRegions(key);
      const zoom = m.minZoom*(3/m.minZoom)**(steps[i]/100);
      const cropped = zoomPhoto(m,initial,zoom);
      const check = frame => inspectMarks(guides,[],photoPlacement(m,frame)).regions;
      for (const control of [initial,fitPhoto(m)]) assert.equal(check(control)[0].status,"inside");
      const racket = check(cropped)[0];
      assert.equal(racket.centerInPoster,true);
      assert.equal(racket.status,"partial");
      assert.deepEqual(racket.crossed,["bottom"]);
      const corrected = protectFrame(m,cropped,protectedPoints(guides,[],[]));
      for (const r of check(corrected)) assert.ok(r.clearancePx >= 16-1e-6);
      assert.ok(corrected.zoom > m.minZoom);
    }
  }
});

test("diagonal, reversed clicks, outside and surrounding rectangles use signed distances", () => {
  const m = frameMetrics({naturalWidth:2000,naturalHeight:1333});
  const p = photoPlacement(m,defaultFrame(m,.34));
  const at = (x,y) => ({x:(x-p.left)/p.width,y:(y-p.top)/p.height});
  const r = rectangle(at(900,180),at(749,30));
  const result = inspectRegion(r,p);
  assert.equal(result.centerInPoster,true);
  assert.deepEqual(result.crossed,["diagonal"]);
  assert.equal(result.status,"partial");
  assert.equal(inspectRegion(rectangle(at(660,50),at(690,110)),p).status,"outside");
  assert.equal(inspectRegion(rectangle(at(400,-50),at(1600,1100)),p).status,"partial");
  assert.equal(inspectRegion(rectangle(at(811,0),at(980,140)),p).clearancePx,0);
  const cut=inspectRegion(rectangle(at(1400,880),at(1530,942)),p);
  assert.ok(Math.abs(cut.edgeClearancePx.right+30)<1e-6);
  assert.ok(Math.abs(cut.edgeClearancePx.bottom+10)<1e-6);
  assert.match(regionLabel({...cut,name:"拍框"}),/右边越界 30 px、下边越界 10 px/);
});

test("reframing preserves user bounds across extreme aspects, uses shift before zoom and ignores low scores", () => {
  const bounds = {left:.16,top:.21,right:.6,bottom:.81};
  const points = protectedPoints([], [{bounds}], [{x:.98,y:.95,confidence:.49}]);
  assert.deepEqual(points,corners(bounds));
  for (const format of ["landscape","portrait"]) for (const [naturalWidth,naturalHeight] of [[2000,1333],[350,2750],[9000,33],[33,9000]]) {
    const m = frameMetrics({naturalWidth,naturalHeight},format);
    for (const z of [m.minZoom, .98, 1, 1.5, 3]) {
      const frame = {zoom:z, x:0, y:1};
      const fixed = protectFrame(m,frame,points);
      assert.ok(fixed.zoom<=frame.zoom+1e-8);
      assert.ok(inspectRegion(bounds,photoPlacement(m,fixed)).clearancePx>=16-1e-6);
    }
  }
  const metrics = frameMetrics({naturalWidth:1280,naturalHeight:960},"portrait");
  const start = {zoom:2, x:0,y:0};
  const fixed = protectFrame(metrics,start,[{x:.4,y:.4}]);
  assert.equal(fixed.zoom,start.zoom);
  assert.ok(inPoster({x:.4,y:.4},photoPlacement(metrics,fixed)));
});

test("10,000 synthetic frames agree with polygon separation and keep the requested margin after correction",()=>{
  // Independent of the layout-specific sloping-edge formula. All polygons
  // here are clockwise in screen coordinates, where positive y points down.
  const distances=(shape,window)=>window.map((start,i)=>{
    const end=window[(i+1)%window.length], dx=end.x-start.x, dy=end.y-start.y;
    const norm=Math.hypot(dx,dy);
    return shape.map(q=>((q.y-start.y)*dx-(q.x-start.x)*dy)/norm);
  });
  const separated=edges=>edges.some(row=>row.every(value=>value<=0));
  let seed=191217;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const point=()=>({x:random(),y:random()});
  for (const format of ["landscape","portrait"]) for (let i=0;i<5000;i++) {
    const metrics=frameMetrics({naturalWidth:20+Math.floor(random()*6000),naturalHeight:20+Math.floor(random()*6000)},format);
    const bounds=rectangle(point(),point()), window=metrics.layout.window;
    const points=corners(bounds);
    const project=p=>points.map(({x,y})=>({x:p.left+x*p.width,y:p.top+y*p.height}));
    const frame={...point(),zoom:metrics.minZoom+(3-metrics.minZoom)*random()};
    const p=photoPlacement(metrics,frame), area=project(p);
    const edges=distances(area,window), minimum=Math.min(...edges.flat());
    const outside=separated(edges)||separated(distances(window,area));
    const actual=inspectRegion(bounds,p);
    assert.equal(actual.status,minimum>=-1e-7 ? "inside" : outside ? "outside" : "partial");
    assert.ok(Math.abs(actual.clearancePx-minimum)<1e-6);
    const fixed=protectFrame(metrics,frame,points);
    assert.ok(fixed.zoom<=frame.zoom+1e-6);
    const corrected=project(photoPlacement(metrics,fixed));
    assert.ok(Math.min(...distances(corrected,window).flat())>=16-1e-6);
  }
});
