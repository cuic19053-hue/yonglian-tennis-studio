import test from "node:test";
import assert from "node:assert/strict";
import {collectEvidence,defaults,fingerprint,packReport,readReport,reportChanges,solve,validSettings} from "../src/tennis-channel.js";

const poster={format:"landscape",width:1500,height:1000,framing:{zoom:1,x:1,y:.5},title:"球场"};
const box=(left,top,right,bottom,group="标题")=>({left,top,right,bottom,group});
const sample=()=>({poster,image:{width:2000,height:1333,sha256:"original",credit:{statement:"演练"}},
  pose:{people:null,assessment:{selected:null,lowThreshold:.5}},crop:{regions:[]},review:{markers:[]},
  recordSha256:"record",pngSha256:"raster",editionId:"id",usageScope:"仅模拟"});
const asFile=obj=>new Blob([JSON.stringify(obj)]);

test("channel: mandatory bleed can be impossible, padding conserves every corner",()=>{
  const items=[box(30,50,399,900),box(1290,920,1470,988,"版号")];
  const no=solve(poster,items,{...defaults(),pad:false});
  assert.equal(no.feasible,false);
  assert.equal(no.before.hits,2);
  assert.ok(no.before.rows[0].issue.includes("左"));
  assert.ok(no.before.rows[1].issue.includes("右"));
  assert.deepEqual(no.after,no.before);
  const yes=solve(poster,items,defaults());
  assert.equal(yes.after.mode,"pad");
  assert.equal(yes.after.hits,0);
  assert.equal(yes.after.scale,.72);
  assert.equal(yes.after.y,180);
});

test("channel: nearest feasible cover translation and exact contact",()=>{
  const moved=solve(poster,[box(100,20,500,690)],defaults());
  assert.equal(moved.feasible,true);
  assert.equal(moved.before.hits,1);
  assert.equal(moved.after.mode,"shift");
  assert.equal(moved.after.x,-108);
  assert.equal(moved.after.rows[0].margin,0);
  assert.equal(moved.after.hits,0);
  const untouched=solve(poster,[box(250,0,1250,1000)],defaults());
  assert.equal(untouched.after.mode,"center");
  assert.equal(untouched.after.hits,0);
});

test("channel: bottom UI is not a poster crop; same-size and boundary counterexamples",()=>{
  const items=[box(0,0,120,790),box(900,795,1000,800),box(60,801,772,984,"署名")];
  const normal=solve(poster,items,{...defaults(),target:"original"});
  assert.equal(normal.before.hits,0);
  const overlay=solve(poster,items,{...defaults(),target:"original",bar:20});
  assert.equal(overlay.bounds.length,2);
  assert.equal(overlay.before.hits,1);
  assert.equal(overlay.before.rows[1].issue,"底栏");
  assert.equal(overlay.before.rows[0].margin,0);
  assert.equal(overlay.after.hits,0);
  assert.equal(overlay.after.scale,.8);
});

test("channel: all settings preserve output containment or explicitly report infeasibility",()=>{
  for (const target of ["original","square","story","board","wide"]) for(const bar of [0,7,30]) {
    for(const pad of [true,false]) for(let i=0;i<32;i++) {
      const b=box(i*31,i*12,1499-i*11,999-i*7);
      const {after:p,feasible,W,H,safe}=solve(poster,[b],{target,bar,pad});
      if (!pad&&!feasible) { assert.ok(p.hits>0); continue; }
      assert.equal(p.hits,0);
      assert.ok(p.x+p.scale*b.left>=-1e-5 && p.x+p.scale*b.right<=W+1e-5);
      assert.ok(p.y+p.scale*b.top>=-1e-5 && p.y+p.scale*b.bottom<=safe+1e-5);
      if (p.mode!=="pad") {
        assert.ok(p.x<=1e-5 && p.x+p.scale*poster.width>=W-1e-5);
        assert.ok(p.y<=1e-5 && p.y+p.scale*poster.height>=H-1e-5);
      }
    }
  }
});

test("channel: missing data is never converted into full-body evidence or rescued by padding",()=>{
  const r=sample();
  assert.deepEqual(collectEvidence(r,[]).items,[]);
  r.crop.regions=[{name:"原图缺失",status:"outside",kind:"racket"}];
  r.review.markers=[{id:1,x:.32,y:.5,inPoster:true}];
  r.pose.people=[{joints:[{name:"knee",confidence:.2,x:.33,y:.45},{name:"toe",confidence:.8,x:.34,y:.45}]},{joints:[]}];
  assert.equal(collectEvidence(r,[]).items.length,1);
  r.pose.assessment.selected=0;
  const evidence=collectEvidence(r,[]);
  assert.deepEqual(evidence.items.map(i=>i.group),["单点","关节"]);
  assert.equal(evidence.low,1);
  assert.deepEqual(evidence.omitted,["原图缺失"]);
});

test("channel: conditions round-trip, altered bytes, unknown presets and wrong photos fail closed",async()=>{
  const r=sample(),settings=defaults(),proof=solve(poster,[],settings);
  const report=await packReport(r,settings,collectEvidence(r,[]),proof);
  assert.deepEqual(await readReport(asFile(report),r),{settings,parent:fingerprint(r,0)});
  await assert.rejects(readReport(asFile({...report,settings:{...settings,bar:23}}),r),/改动/);
  await assert.rejects(readReport(asFile(report),{...r,image:{sha256:"other"}}),/原片不匹配/);
  await assert.rejects(readReport(asFile(report),{...r,poster:{format:"portrait"}}),/画幅不匹配/);
  await assert.rejects(readReport(asFile(null),r),/不完整/);
  for(const bad of [{bar:-1},{target:"__proto__"},{bar:31},{pad:1},{bar:1.2},{bar:NaN}]) assert.ok(!validSettings({...settings,...bad}));
});

test("channel: changed print and usage are distinguished even when the number of cuts stays zero",()=>{
  const record=sample(),old=fingerprint(record,0);
  assert.match(reportChanges(old,record,{hits:0}),/同版/);
  const revised={...record,recordSha256:"revised",image:{credit:{statement:"新署名"}},usageScope:"换用途",
    poster:{...poster,title:"改标题",framing:{zoom:1.3,x:0,y:.2}}};
  assert.match(reportChanges(old,revised,{hits:0}),/标题、用途、署名、取景.*0 → 本次 0/);
});
