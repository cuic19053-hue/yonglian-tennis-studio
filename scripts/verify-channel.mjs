// Local-only acceptance. Run from the project root, one fresh browser and one temporary server.
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
import {spawn} from "node:child_process";
import {readFile,writeFile,mkdir,mkdtemp} from "node:fs/promises";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {once} from "node:events";
import {createHash} from "node:crypto";
import {unzipSync,strFromU8} from "fflate";
import {verifyPair} from "../src/tennis-delivery.js";

const baseline=process.argv.includes("--before"), out="第二轮验收/", scratch=".workspace-data/r2-19/";
await mkdir(out,{recursive:true});
await mkdir(scratch,{recursive:true});
const dir=await mkdtemp(scratch+"run-");
const path=resolve(baseline?scratch+"before.html":"index.html");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const version=hash(await readFile(path));
const child=spawn(process.execPath,["server.mjs"],{env:{...process.env,PORT:"0",WORKSPACE_DATA_DIR:resolve(dir)},windowsHide:true,stdio:["ignore","pipe","inherit"]});
let browser;
const prefix=baseline?"before":"after";
const result={version,errors:[],checks:[]};
try{
 const [ready]=await once(child.stdout,"data");
 const origin=String(ready).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
 console.log(origin,version);
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||"C:/Program Files/Google/Chrome/Application/chrome.exe",args:["--disable-background-networking","--disable-gpu"]});
 const open=async(mobile,offline=false)=>{
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1366,height:820},isMobile:mobile,hasTouch:mobile,reducedMotion:mobile?"reduce":"no-preference"});
  page.on("pageerror",e=>{console.error(e.message);result.errors.push(e.message)});
  await page.addInitScript(()=>Object.defineProperty(window,"localStorage",{get(){throw Error("演练不连接存档")}}));
  await page.route("**/*",route=>{
   const url=route.request().url();
   if(!offline && url===origin+"/api/tennis-review")return route.continue();
   if(url.startsWith("http")&&(offline||!url.startsWith(origin+"/")||url.includes("/api/"))){
     result.errors.push("unexpected request");return route.abort();
   }
   if(baseline && url===origin+"/")return route.fulfill({path,contentType:"text/html;charset=utf-8"});
   return route.continue();
  });
  await page.goto(offline?pathToFileURL(path).href:origin+"/");
  await page.waitForSelector("#export-poster:enabled");return page;
 };
 const shot=async(page,id)=>{await page.waitForTimeout(300);await page.screenshot({path:out+id+".png"})};
 const dl=async(page,id)=>{
  const [d]=await Promise.all([page.waitForEvent("download"),page.click("#"+id)]);
  assert.equal(await d.failure(),null);
  return readFile(await d.path());
 };
 for(const mobile of [false,true]){
  const page=await open(mobile);
  const device=mobile?"phone":"desktop";
  const click=sel=>mobile?page.tap(sel):page.click(sel);
  await shot(page,prefix+"-"+device);
  await click("#open-selection");
  await page.waitForSelector("#selection-export:enabled",{timeout:12000}).catch(async error=>{
   console.log("selection",await page.locator("#selection-dialog").innerText());throw error;
  });
  const selected=JSON.parse(await dl(page,"selection-export"));
  assert.equal(selected.dual?.key,"serve");
  await page.selectOption("#selection-group","demo");
  assert.match(await page.innerText("#selection-next"),/B/);
  await page.selectOption("#selection-strip","top");
  assert.match(await page.innerText("#selection-next"),/取消标题加留/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+j");
  await page.waitForSelector("yl-handoff #list");await page.keyboard.press("Escape");
  if(!mobile)for(const format of ["landscape","portrait"]){
   await click('[data-format="'+format+'"]');await click("#edit-tab");
   const png=await dl(page,"export-poster");
   await click("#review-tab");const data=await dl(page,"export-review"),rec=JSON.parse(data);
   await verifyPair(new Blob([png]),new Blob([data]),new Blob([await readFile("src/assets/tennis-gulbis-serve.jpg")]));
   const stem=out+prefix+"-"+format;
   await writeFile(stem+".png",png);await writeFile(stem+".json",data);
   const {width,height}=rec.poster;
   const offset=(Math.max(width,height)-Math.min(width,height))/2;
   // Independently reproduce a square card using a native image with CSS object-fit.
   const viewer=await browser.newPage({viewport:{width:1080,height:1080}});
   await viewer.setContent('<style>body{margin:0}img{width:1080px;height:1080px;object-fit:cover}</style><img src="data:image/png;base64,'+png.toString("base64")+'">');
   await viewer.locator("img").evaluate(img=>img.decode());
   await viewer.screenshot({path:stem+"-square.png"});
   await viewer.goto(pathToFileURL(resolve(stem+".png")).href);assert.deepEqual(await viewer.locator("img").evaluate(img=>[img.naturalWidth,img.naturalHeight]),[width,height]);
   await viewer.goto(pathToFileURL(resolve(stem+".json")).href);assert.ok((await viewer.innerText("body")).includes(rec.editionId));await viewer.close();
   result.checks.push({format,width,height,offset,frame:rec.poster.framing,source:rec.image.sha256,credit:rec.image.credit,crop:rec.crop,edition:rec.editionId});
   await click("#edit-tab");
  }
  await click('[data-format="landscape"]');await page.evaluate(()=>scrollTo(0,0));
  if(!baseline)await runCases(page,device,click,shot,dl,result,dir);
  await page.close();
 }
 const file=await open(false,true);
 if(!baseline)await offlineCases(file,dl,result);
 await file.close();assert.deepEqual(result.errors,[]);
 await writeFile(out+prefix+"-checks.json",JSON.stringify(result,null,2));
 console.log("completed",prefix,result.checks.length);
} finally {
 try{await browser?.close()}finally{if(child.exitCode===null){const exit=once(child,"exit");child.kill();await exit}}
}

function readZip(bytes) {
 const parts=unzipSync(bytes);
 const report=JSON.parse(strFromU8(parts["渠道单.json"]));
 return {parts,...report};
}
async function runCases(page,device,click,shot,dl,result,dir) {
 const mobile=device==="phone";
 const open=async()=>{
  await click("#open-channel");await page.waitForSelector("#channel-target:enabled");
  assert.ok(await page.locator("#channel-target").isVisible());
  await page.waitForTimeout(270);
 };
 const esc=()=>page.keyboard.press("Escape");
 const content=id=>page.innerText("#channel-"+id);
 const setBar=n=>page.locator("#channel-bar").fill(String(n));
 const param=key=>page.selectOption("#channel-target",key);
 const load=async(buffer)=>{
  await page.setInputFiles("#channel-file",{name:"单.json",mimeType:"application/json",buffer:Buffer.from(buffer)});
  await page.waitForFunction(()=>!document.querySelector("#channel-export").disabled && !!document.querySelector("#channel-status").textContent);
  return content("status");
 };
 const validate=async(zip,expected)=>{
  const {parts,parent,proof}=zip;
  const png=parts["母版.png"], record=parts["审片记录.json"];
  const original=await readFile("src/assets/tennis-gulbis-serve.jpg");
  await verifyPair(new Blob([png]),new Blob([record]),new Blob([original]));
  assert.equal(hash(png),parent.pngSha256);
  assert.equal(parent.format,expected);
  assert.equal(proof.after.hits,0);
  const stem=out+"after-"+expected;
  assert.equal(hash(png),hash(await readFile(stem+".png")));
  assert.equal(JSON.parse(strFromU8(record)).recordSha256,JSON.parse(await readFile(stem+".json")).recordSha256);
  await writeFile(stem+"-channel.json",parts["渠道单.json"]);
  const data=await readFile(out+"before-"+expected+".json","utf8");
  const baseline=JSON.parse(data), now=JSON.parse(strFromU8(record));
  for(const k of ["image","poster","crop","review","usageScope"])assert.deepEqual(baseline[k],now[k]);
  await writeFile(dir+"/校样对照.html",parts["校样对照.html"]);
  const view=await browser.newPage({viewport:{width:1100,height:920}});
  await view.goto(pathToFileURL(resolve(dir+"/校样对照.html")).href);
  assert.equal(await view.locator("script").count(),0);
  assert.ok((await view.innerText("body")).includes(parent.editionId));
  assert.match(await view.innerText("body"),/IvanAndreevich/);
  assert.deepEqual(await view.locator("img").evaluateAll(images=>images.map(i=>[i.naturalWidth,i.naturalHeight])),[[proof.W,proof.H],[proof.W,proof.H]]);
  await shot(view,"sheet-"+expected);
  await view.goto(pathToFileURL(resolve(stem+"-channel.json")).href);
  assert.ok((await view.innerText("body")).includes(parent.recordSha256));
  await view.close();
  result.checks.push({expected,sameInputs:true,sameParentBytes:true,offlineSheet:true,before:proof.before.rows,after:proof.after.rows});
 };
 await open();
 console.log(device,await content("list"));
 assert.match(await content("issues"),/未分析/);
 assert.match(await content("list"),/署名/);
 assert.match(await content("mode"),/补边/);
 const noOverflow=async()=>assert.ok(await page.evaluate(()=>["#channel-dialog","#channel-body","body"].every(s=>{const e=document.querySelector(s);return e.scrollWidth<=e.clientWidth+1})));
 await noOverflow();await shot(page,"proof-"+device);
 assert.match(await content("priority"),/未分析/);
 await click("#channel-inspect");await shot(page,"loupe-"+device);
 await click("#channel-a");assert.match(await content("caption"),/裁左/);
 await click("#channel-b");assert.match(await content("caption"),/余/);await esc();
 const master=readZip(await dl(page,"channel-export"));
 if(!mobile)await validate(master,"landscape");
 await click("#channel-pad");
 assert.match(await content("result"),/退回/);
 await shot(page,"conflict-"+device);
 if(!mobile){
  // Freeze the actual CSS transitions at reproducible times (no synthesized frames).
  await page.evaluate(()=>{
    document.querySelector("#channel-pad").click();
    const stage=document.querySelector(".ch-compare");
    window.motion=stage.getAnimations({subtree:true});
    for (const a of motion) a.pause();
  });
  for(const ms of [0,80,250]){
   const count=await page.evaluate(ms=>{ for(const a of motion)a.currentTime=ms;return motion.length },ms);
   assert.ok(count>0);
   const delta=await page.locator(".ch-paper").last().evaluate((paper,b)=>{
    const image=paper.querySelector("canvas").getBoundingClientRect(),mark=paper.querySelector(".ch-frame span").getBoundingClientRect();
    return Math.max(Math.abs(mark.left-image.left-image.width*b.left/1500),
     Math.abs(mark.top-image.top-image.height*b.top/1000));
   },master.proof.bounds.find(r=>r.group==="署名"));
   assert.ok(delta<1);
   result.checks.push({ms,glyphAnchorErrorCSSpx:delta});
   await page.locator(".ch-compare").screenshot({path:out+"motion-"+ms+".png"});
  }
  await page.evaluate(()=>{for(const a of motion)a.finish();delete window.motion});
  await click("#channel-pad");
 }
 await param("board");console.log("board",await content("result"));assert.match(await content("result"),/移/);
 await shot(page,"shift-"+device);
 const shifted=readZip(await dl(page,"channel-export"));
 assert.equal(shifted.proof.after.mode,"shift");
 await param("original");assert.match(await content("before"),/0 类/);
 await param("story");await click("#channel-pad");await setBar(20);
 await click('#channel-list [data-group="拍框"]');
 await shot(page,"racket-"+device);
 assert.ok(master.proof.before.rows.find(r=>r.group==="拍框"&&!r.issue));
 const tall=readZip(await dl(page,"channel-export"));
 const {W,before,after,bounds}=tall.proof, racket=bounds.find(b=>b.group==="拍框");
 const center=before.x+(racket.left+racket.right)/2*before.scale;
 const right=before.x+racket.right*before.scale;
 assert.ok(center<W && right>W && after.hits===0);
 if(!mobile)result.checks.push({board:shifted.proof,story:tall.proof,racket:{center,right,W}});
 await page.evaluate(()=>document.querySelector("#channel-dialog").scrollTop=0);
 await page.locator("#channel-bar").focus();await page.keyboard.press("ArrowRight");
 assert.equal(await page.inputValue("#channel-bar"),"21");
 await setBar(0);await setBar(30);await setBar(13);await param("wide");
 const different=readZip(await dl(page,"channel-export"));
 assert.equal(different.settings.bar,13);
 assert.equal(different.proof.safe,1080-Math.round(.13*1080));
 assert.match(await load(Buffer.from("{")),/无法读取/);
 const tamper=JSON.parse(strFromU8(master.parts["渠道单.json"]));tamper.settings.bar=29;
 assert.match(await load(JSON.stringify(tamper)),/被改动/);
 assert.equal(await page.inputValue("#channel-bar"),"13");
 assert.match(await load(master.parts["渠道单.json"]),/已按当前/);
 assert.match(await content("change"),/同版/);
 assert.equal(await page.inputValue("#channel-bar"),"0");
 await esc();await click('[data-format="portrait"]');await open();
 assert.match(await load(master.parts["渠道单.json"]),/画幅不匹配/);
 await click("#channel-reset");await shot(page,"portrait-"+device);
 const arrow=page.locator(".ch-away").first();
 assert.ok(await arrow.evaluate(e=>{
  const r=e.getBoundingClientRect(),p=e.closest(".ch-view").getBoundingClientRect();
  return r.left>=p.left&&r.top>=p.top&&r.bottom<=p.bottom&&r.right<=p.right;
 }));
 const portrait=readZip(await dl(page,"channel-export"));
 if(!mobile)await validate(portrait,"portrait");
 await esc();await click('[data-format="landscape"]');
 if(!mobile){
  await click("#analyze");
  await page.waitForFunction(()=>document.querySelector("#analysis-state").textContent==="已分析",null,{timeout:120000});
  await page.check("#check-action");await page.check("#check-rights");await click("#pass");
  await open();assert.match(await content("priority"),/母版已审定.*待复核/);
  const approved=readZip(await dl(page,"channel-export"));
  const state=JSON.parse(strFromU8(approved.parts["审片记录.json"]));
  assert.ok(state.review.confirmed);assert.match(state.pose.engine,/MediaPipe/);
  assert.ok(approved.evidence.items.some(b=>b.origin==="model"));
  await shot(page,"parent-review");await esc();
  assert.equal(await page.innerText("#verdict-badge"),"人工已确认");
  await click("#edit-tab");
  result.checks.push({demoApproval:true,engine:state.pose.engine,points:approved.evidence.items.filter(b=>b.origin==="model").length});
 }
 await page.fill("#event-title","夏日训练赛 · 发球动线复盘与场边观察图集");
 await open();assert.match(await content("change"),/标题/);
 assert.match(await content("parent"),/待人工审片/);
 assert.match(await load(different.parts["渠道单.json"]),/已按当前/);
 assert.match(await content("change"),/母版已变/);
 assert.equal(await page.inputValue("#channel-bar"),"13");
 await shot(page,"redo-"+device);await noOverflow();
 await esc();await page.selectOption("#candidate","groundstroke");
 await page.waitForFunction(()=>document.querySelector("#photo-label").textContent.includes("Murray")&&!document.querySelector("#open-channel").disabled);
 await open();assert.match(await content("issues"),/换原片/);
 assert.match(await content("priority"),/先换图/);
 assert.ok(await page.locator("#channel-priority").evaluate(e=>e.getBoundingClientRect().bottom<innerHeight));
 assert.match(await load(master.parts["渠道单.json"]),/原片不匹配/);
 await shot(page,"wrong-"+device);
 await click("#channel-reset");await noOverflow();
 if(mobile) {
  await page.setViewportSize({width:320,height:670});await noOverflow();
  await page.setViewportSize({width:390,height:844});
 }
 assert.match(await content("issues"),/换原片/);await esc();
 result.checks.push({device,board:"shift",original:"no new hit",reloaded:true,invalid:"rejected",changed:true,differentPhoto:"blocked",differentFormat:"blocked",missingFeet:true});
}
async function offlineCases(page,dl,result) {
 await page.focus("#open-channel");await page.keyboard.press("Enter");await page.waitForSelector("#channel-target:enabled");
 const proof=readZip(await dl(page,"channel-export"));
 assert.equal(proof.settings.target,"square");assert.ok(proof.parent.source);
 result.checks.push({offline:"file URL export",edition:proof.parent.editionId});
}
