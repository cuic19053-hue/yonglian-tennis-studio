import assert from "node:assert/strict";
import test from "node:test";
import { frameMetrics, fitPhoto, photoPlacement, defaultFrame, inPoster, sourceOutline } from "../src/tennis-framing.js";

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
