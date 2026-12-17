import test from "node:test";
import assert from "node:assert/strict";
import { compareCandidates as compare, trainingGroup } from "../src/tennis-selection.js";

test("single and joint picks share the actual window, inputs and denominator",()=>{
  const inputs=trainingGroup(), before=structuredClone(inputs);
  const {single,dual,total,evaluated,requested,rows}=compare(inputs);
  assert.deepEqual([single.key,single.rework,dual.key,dual.rework,total,evaluated,requested],["A",1,"B",0,4,3,2]);
  const [a,b,c,d]=rows;
  assert.equal(d.rework,null);
  assert.match(c.views.landscape.reasons[0],/左斜边越界 25 px/);
  assert.match(a.views.portrait.reasons[0],/拍框.*63 px/);
  assert.equal(dual.margin,Math.min(b.views.landscape.margin,b.views.portrait.margin));
  assert.equal(compare(inputs,{first:"portrait"}).single.key,"B");
  assert.deepEqual(inputs,before);
});

test("two failures in one edition count once and a missing joint pick is not zero rework",()=>{
  const inputs=trainingGroup();
  const result=compare(inputs,{strip:"top"});
  assert.equal(result.rows[0].views.portrait.reasons.length,2);
  assert.equal(result.rows[0].rework,1);
  assert.equal(result.dual,null);
  assert.equal(result.withoutExtraTitle.key,"B");
  const right=compare(inputs,{strip:"right"});
  assert.match(right.rows[0].views.landscape.reasons[0],/试排标题/);
  assert.equal(right.single.key,"B");
  const counter=compare(trainingGroup(true));
  assert.equal(counter.dual,null);
  assert.deepEqual([counter.split.landscape.key,counter.split.portrait.key],["A","C"]);
});

test("missing evidence, cut source, rejected edition, invalid copy and weak joints cannot win",()=>{
  const b=trainingGroup()[1];
  for (const credit of [false,0,"","  ","\u200b",null,"签".repeat(73)]) {
    assert.equal(compare([{...b,credit}]).dual,null);
  }
  assert.equal(compare([{...b,title:"赛".repeat(33)}]).dual,null);
  assert.equal(compare([{...b,limitation:"已缺脚"}]).dual,null);
  const rejected=structuredClone(b);
  rejected.frames.portrait.decision="reject";
  assert.equal(compare([rejected]).dual,null);
  const point={...b,guides:b.guides.slice(0,1),marks:[{kind:"racket",id:1,x:.6,y:.5}]};
  assert.equal(compare([point]).evaluated,0);
  const low={joints:[{name:"nose",x:.5,y:.5,confidence:.49}]};
  const strong={joints:[{name:"nose",x:.5,y:.5,confidence:.5}]};
  const marked={...b,guides:b.guides.slice(1),analysis:{status:"done",people:[low,strong]}};
  assert.equal(compare([marked]).evaluated,0);
  assert.equal(compare([{...marked,subject:0}]).evaluated,0);
  assert.equal(compare([{...marked,subject:1}]).dual.key,"B");
  strong.joints[0].x=.99;
  assert.equal(compare([{...marked,subject:1}]).dual,null);
  assert.equal(compare([{key:"broken",error:"读取失败"}]).dual,null);
});

test("held-out 1460 by 940 asymmetric crops, portrait first, no benefit on this group",()=>{
  const make=(key,body,racket)=>({key,name:key,width:1460,height:940,title:'',credit:'图形试验',scope:'本机模拟',marks:[],analysis:{status:'idle'},guides:[body,racket].map(([left,top,right,bottom],i)=>({bounds:{left,top,right,bottom},kind:i?'racket':'limb',name:i?'拍框':'人物'})),frames:{landscape:{zoom:1,x:.73,y:.5},portrait:{zoom:1.28,x:.45,y:.6}}});
  const pool=[make("E",[.38,.28,.57,.67],[.61,.37,.71,.49]),make("F",[.52,.32,.63,.77],[.71,.27,.84,.43]),make("G",[.28,.25,.4,.6],[.17,.44,.27,.62])];
  const {single,dual,evaluated,rows}=compare(pool,{first:"portrait"});
  assert.deepEqual([evaluated,single.key,dual.key,single.rework,dual.rework],[3,"E","E",0,0]);
  assert.deepEqual(rows.map(r=>r.rework),[0,2,2]);
});
