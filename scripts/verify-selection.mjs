// Run against this project's isolated loopback server after npm run build.
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { verifyPair } from "../src/tennis-delivery.js";

const out=new URL("../选片验收/",import.meta.url);
const temp=new URL("../.workspace-data/mt02-selection/tmp/",import.meta.url);
const home=new URL("../index.html",import.meta.url);
const url=new URL("http://127.0.0.1:"+Number(process.env.PORT||24188)+"/");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const path=name=>fileURLToPath(new URL(name,out));
const built=hash(await readFile(home));
assert.equal(hash(new Uint8Array(await (await fetch(url,{redirect:"error"})).arrayBuffer())),built);
await mkdir(out,{recursive:true});
await mkdir(temp,{recursive:true});
process.env.TEMP=process.env.TMP=process.env.TMPDIR=fileURLToPath(temp);
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||"C:/Program Files/Google/Chrome/Application/chrome.exe"});
try {
  const context=await browser.newContext({viewport:{width:1440,height:960},serviceWorkers:"block"});
  const errors=[];
  await context.route("**/*",route=>{
    const target=new URL(route.request().url());
    if (["http:","https:"].includes(target.protocol) && target.origin!==url.origin) {
      errors.push("nonlocal request"); return route.abort();
    }
    return route.continue();
  });
  const page=await context.newPage(), proof=await context.newPage();
  page.on("pageerror",e=>errors.push(e.message));
  const shot=name=>page.screenshot({path:path(name+".png")});
  const open=async()=>{
    await page.click("#open-selection");
    await page.waitForSelector("#selection-export:enabled");
  };
  const close=()=>page.keyboard.press("Escape");
  const select=(id,value)=>page.selectOption("#selection-"+id,value);
  async function save(selector,name){
    const [file]=await Promise.all([page.waitForEvent("download"),page.click(selector)]);
    await file.saveAs(path(name));
    await proof.goto(new URL(name,out).href);
    if (name.endsWith(".json")) return JSON.parse(await proof.locator("body").innerText());
    return proof.locator("img").evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight]});
  }
  const report=name=>save("#selection-export",name+"-selection.json");
  const log={built,chrome:browser.version(),groups:[],layout:[],pairs:[]};
  await page.goto(url.href);
  await page.waitForSelector("#open-selection:enabled");
  await shot("entry");
  await open();
  await shot("live");
  const initial=await report("live");
  assert.equal(initial.dual.key,"serve");
  const phase=async(name,group,first,strip,expected)=>{
    await select("group",group);
    await select("first",first);
    await select("strip",strip);
    await shot(name);
    const {single,dual,total,evaluated,next}=await report(name);
    assert.deepEqual([single?.key,dual?.key],expected);
    log.groups.push({name,group,first,strip,total,evaluated,single,dual,next});
  };
  await phase("challenge","demo","landscape","none",["A","B"]);
  await phase("vertical","demo","portrait","none",["B","B"]);
  await phase("right","demo","landscape","right",["B","B"]);
  await phase("top","demo","landscape","top",["B",undefined]);
  await phase("split","counter","landscape","none",["A",undefined]);
  await select("group","demo");
  for (const width of [320,375,390,601,768,961,1024,1440]) {
    await page.setViewportSize({width,height:width>960?960:844});
    const geometry=await page.evaluate(()=>["body","#selection-dialog",".pick-controls",".pick-launch","#candidate"].map(selector=>{
      const el=document.querySelector(selector);
      return {selector,width:el.clientWidth,overflow:el.scrollWidth-el.clientWidth};
    }));
    log.layout.push({width,geometry});
    assert.ok(geometry.every(m=>m.overflow<=1),JSON.stringify({width,geometry}));
    if (width===390||width===320) await shot("mobile-"+width);
  }
  await select("group","live");
  await close();
  await page.locator("#frame-zoom").fill("78");
  await open();
  const cut=await report("cut");
  assert.equal(cut.dual,null);
  assert.ok(cut.rows[0].views.landscape.reasons.some(r=>r.includes("拍框")));
  await shot("cut");
  await close();
  await page.click("#protect-frame");
  await open();
  const fixed=await report("fixed");
  assert.equal(fixed.dual.key,"serve");
  await page.locator('[data-key="serve"]').getByText("复核竖版").click();
  await page.waitForFunction(()=>document.querySelector("#poster").dataset.format==="portrait");
  for (const format of ["portrait","landscape"]) {
    await page.click("#edit-tab");
    await page.click('[data-format="'+format+'"]');
    await shot(format+"-screen");
    const size=await save("#export-poster",format+"-poster.png");
    await page.click("#review-tab");
    const record=await save("#export-review",format+"-review.json");
    assert.equal(record.poster.format,format);
    assert.equal(record.review.confirmed,false);
    assert.deepEqual(size,[record.poster.width,record.poster.height]);
    const blob=async name=>new Blob([await readFile(path(name))]);
    const verified=await verifyPair(await blob(format+"-poster.png"),await blob(format+"-review.json"),
      new Blob([await readFile(new URL("../src/assets/tennis-gulbis-serve.jpg",import.meta.url))]));
    log.pairs.push({size,...verified});
  }
  await page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  await page.reload();
  await open();
  const restored=await report("restored");
  for (const {format,editionId} of log.pairs) assert.equal(restored.rows[0].views[format].frame.id,editionId);
  assert.equal(restored.dual.key,"serve");
  await shot("restored");
  await page.goto(home.href);
  await open();
  assert.match(await page.innerText("#selection-dual"),/发球/);
  assert.deepEqual(errors,[]);
  log.offline=true;
  await writeFile(path("results.json"),JSON.stringify(log,null,2));
  console.log("Verified",built,log.groups.length,"comparisons,",log.layout.length,"widths,",log.pairs);
} finally {
  await browser.close();
}
