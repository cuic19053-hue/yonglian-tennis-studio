import assert from "node:assert/strict";
import test from "node:test";
import { frameMetrics, fitPhoto, photoPlacement, defaultFrame } from "../src/tennis-framing.js";
import { guideRegions } from "../src/tennis-regions.js";
import { assess, freshEdition, restoredEdition, binding } from "../src/tennis-review.js";
import { readSession, sessionSchema } from "../src/tennis-session.js";
import { printField, balancedLines } from "../src/tennis-copy.js";

const metrics=frameMetrics({naturalWidth:2000,naturalHeight:1333});
const pose=(...xs)=>({status:"done",engine:"MediaPipe Pose Landmarker Lite",people:xs.map(x=>({
  joints:[{name:"leftWrist",x,y:.38,confidence:.49},{name:"rightAnkle",x:.4,y:.95,confidence:.5}]
}))});
const inputs=()=>({guides:guideRegions("serve"),marks:[],analysis:pose(.28),scenario:"serve",
  subject:null,scope:"审片演示",credit:"署名",limitation:"",placement:photoPlacement(metrics,fitPhoto(metrics)),
  edition:{...freshEdition(),action:true,rights:true}});

test("long, blank and invisible text are explicit and cannot silently lose license terms",()=>{
  const credit="摄".repeat(72), title="球".repeat(32);
  assert.ok(assess({...inputs(),title,credit}).ready);
  for (const value of [{title:title+"决赛"},{credit:credit+"禁止转发"},{credit:"\u200b"},
    {scope:"\ufeff\u200b\u200d"},{title:"\u200b"}]) {
    assert.equal(assess({...inputs(),...value}).ready,false);
  }
  assert.equal(printField("title",title+"决赛").print,"标题待修改");
  assert.equal(printField("credit",credit+"禁止转发").print,"摄影署名待修改");
  assert.match(assess({...inputs(),title:""}).warnings.join(" "),/不印赛事标题/);
});

test("two-line titles keep tennis events, punctuation and graphemes together",()=>{
  const rows=text=>balancedLines(text,10,s=>Array.from(s).length);
  assert.deepEqual(rows(""),[]);
  assert.deepEqual(rows("发球观察手记"),["发球观察手记"]);
  for (const title of ["永联网球公开赛双打总决赛","永联网球公开赛混双（决赛）","季末联赛🎾周末双打总决赛"]) {
    const lines=rows(title);
    assert.equal(lines.length,2);
    assert.ok(lines.every(line=>line.length>1));
    assert.equal(lines.join(""),title);
    assert.doesNotMatch(lines[0],/[（公]$|公开$/);
    assert.doesNotMatch(lines[1],/^[）。，]/);
  }
  assert.ok(rows("全国网球赛👩‍👩‍👧双打赛").some(line=>line.includes("👩‍👩‍👧")));
});

test("a point is not a racket, a known missing limb cannot be fixed by a fit, and analysis is required",()=>{
  assert.ok(assess(inputs()).ready);
  for(const override of [
    {credit:"  "},{scope:"  "},{limitation:"原片脚部缺失"},
    {guides:[],marks:[{kind:"racket",x:.4,y:.7}]},
    {analysis:pose()},{analysis:{status:"done",people:[{joints:[]}]}},
    ...["idle","running","error"].map(status=>({analysis:{status,people:null}})),
  ]) {
    const a=assess({...inputs(),...override});
    assert.ok(!a.ready && a.blockers.length);
  }
  assert.equal(assess({...inputs(),edition:freshEdition()}).checks.length,2);
});

test("multi-person counts, warnings and low score boundary stay attributable to the chosen subject",()=>{
  const data={...inputs(),analysis:pose(.96,.35),placement:photoPlacement(metrics,defaultFrame(metrics,.34))};
  const open=assess(data);
  assert.equal(open.ready,false);
  assert.equal(open.pose.selected,null);
  assert.deepEqual(open.pose.persons[0].outside,["leftWrist"]);
  assert.deepEqual(open.pose.persons[1].outside,[]);
  const focused=assess({...data,subject:1});
  assert.ok(focused.ready);
  assert.equal(focused.pose.score,"visibility");
  assert.deepEqual(focused.pose.persons[1].low,["leftWrist"]);
  assert.ok(focused.pose.persons[1].missing.includes("leftAnkle"));
  const conflict=assess({...data,subject:0});
  assert.equal(conflict.ready,false);
  assert.match(conflict.blockers.join(" "),/人工复核依据/);
  const normalNote={...data.edition,comment:"已看过上一张图片"};
  assert.equal(assess({...data,subject:0,edition:normalNote}).ready,false);
  const corrected={...normalNote,correction:"模拟左腕落点偏离，在拍柄处可见手腕"};
  assert.equal(assess({...data,subject:0,edition:corrected}).ready,true);
  assert.equal(assess({...data,subject:0,edition:corrected,limitation:"原片已缺脚部"}).ready,false);
});

test("old or mismatched decisions never regain approval on reload",()=>{
  const e={...inputs().edition,decision:"pass",decidedAt:new Date().toISOString()};
  const data={format:"portrait",title:"发球",scope:"本机演示",analysis:pose(.4)};
  e.binding=binding(data,e);
  assert.equal(restoredEdition(e,data,true).decision,"pass");
  assert.equal(restoredEdition(e,data,false).decision,"pending");
  for(const change of [{correction:"另一处定位"},{id:"1234567890abcdef"},{decidedAt:null}])
    assert.equal(restoredEdition({...e,...change},data,true).decision,"pending");
  for(const change of [{title:"新标题"},{scope:"其他用途"},{format:"landscape"},{analysis:pose(.36)}]) {
    assert.equal(restoredEdition(e,{...data,...change},true).decision,"pending");
  }
  const draft=restoredEdition(undefined,data,false,{decision:"pass",comment:"旧意见"});
  assert.equal(draft.comment,"旧意见");
  assert.equal(draft.decision,"pending");
  assert.match(draft.reason,/旧版/);
});

test("session rejects inverted, misplaced or duplicate bounds without altering coordinates",()=>{
  const state={schema:sessionSchema,photo:{key:"serve"},credit:"",
    poster:{scenario:"serve",palette:"court",framing:fitPhoto(metrics)},view:{mode:"review",kind:"racket"},
    analysis:{status:"idle",people:null}, review:{decision:"pending",nextId:2,
      marks:[{id:1,kind:"racket",note:"框",x:.35,y:.45,bounds:{left:.3,top:.4,right:.4,bottom:.5}}]}};
  assert.equal(readSession(state),state);
  const [mark]=state.review.marks;
  for(const bounds of [{left:.45},{bottom:2},{right:.45},{top:.5}]) {
    const invalid=structuredClone(state);Object.assign(invalid.review.marks[0].bounds,bounds);
    assert.throws(()=>readSession(invalid));
  }
  state.review.marks.push(mark);
  assert.throws(()=>readSession(state));
});
