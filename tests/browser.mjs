// npm run test:browser uses the built index.html. TEST_URL can point to a
// published Pages project (including its subpath). CHROME_PATH overrides Chrome.
import { unzipSync, strFromU8 } from "fflate";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { createStudioServer } from "../server.mjs";
import { frameMetrics, posterFormats } from "../src/tennis-framing.js";
import { verifyPair } from "../src/tennis-delivery.js";

let server, browser, entry, testDatabase;
const localChrome = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(path => existsSync(path));
const isLoopback = url => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
const configured = process.env.TEST_URL ? new URL(process.env.TEST_URL) : null;

const pagesOrigin = "https://cuic19053-hue.github.io";
const recordsOrigin = "https://yl-tennis-records.cuic19053.workers.dev";
const workspacePath = "/api/workspaces/tennis-studio/";
const workspaceOrigin = url => url.origin === pagesOrigin ? recordsOrigin : url.origin;

before(async () => {
  if (configured) {
    entry = new URL(configured);
  } else {
    testDatabase = await mkdtemp(join(tmpdir(), "mt02-browser-"));
    process.env.WORKSPACE_DATA_DIR = testDatabase;
    server = createStudioServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    entry = new URL(`http://127.0.0.1:${server.address().port}/`);
  }
  if (!entry.pathname.endsWith("/index.html")) {
    if (!entry.pathname.endsWith("/")) entry.pathname += "/";
    entry.pathname += "index.html";
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || localChrome,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader",
      "--host-resolver-rules=MAP studio.localhost 127.0.0.1"],
  });
  console.log("Standalone studio", entry.href);
});

after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (testDatabase) await rm(testDatabase, {recursive:true, force:true});
});

async function openStudio(t, url = entry, {mobile = false, configure, offlineWorkspace = Boolean(configured)} = {}) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 375, height: 812 } : { width: 1280, height: 900 },
    isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
  });
  const errors = [];
  await context.route("**/*", async route => {
    const req = route.request(), target = new URL(req.url());
    if (["http:", "https:"].includes(target.protocol)) {
      const native = isLoopback(url) && target.pathname === "/api/tennis-review" && req.method() === "POST";
      const workspace = target.pathname.startsWith(workspacePath);
      if (workspace && target.origin === workspaceOrigin(url) && ["GET", "POST", "OPTIONS"].includes(req.method())) {
        if (offlineWorkspace) {
          return route.fulfill({status:503, headers:{"Access-Control-Allow-Origin":url.origin}, json:{error:"验收期间工作区离线"}});
        }
        return route.continue();
      }
      if (workspace || target.origin !== url.origin || (!["GET", "HEAD"].includes(req.method()) && !native)) {
        errors.push("Unexpected request: " + req.method() + " " + target.origin + target.pathname);
        return route.abort();
      }
    }
    return route.continue();
  });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, [], "Unexpected network requests or uncaught script errors");
  });
  if (configure) await configure(context);
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(configured && !offlineWorkspace ? 60_000 : 20_000);
  const response = await page.goto(url.href);
  assert.ok(response?.ok(), `Studio returned HTTP ${response?.status()} at ${url.href}`);
  assert.equal(new URL(page.url()).pathname, url.pathname);
  await page.locator("#export-poster:enabled").waitFor({state:"attached"});
  return page;
}

async function download(page, id, extension) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(id).click()]);
  assert.ok(file.suggestedFilename().endsWith(extension), file.suggestedFilename());
  const stream = await file.createReadStream();
  assert.ok(stream, await file.failure());
  return buffer(stream);
}

async function review(page) {
  await page.locator("#review-tab").click();
  const record = JSON.parse(await download(page, "#export-review", "-review.json"));
  assert.equal(record.schema, "mt02-tennis-review/v1");
  return record;
}

async function poster(page, width = 1500, height = 1000) {
  await page.locator("#edit-tab").click();
  const bytes = await download(page, "#export-poster", "-poster.png");
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(bytes.readUInt32BE(16), width);
  assert.equal(bytes.readUInt32BE(20), height);
  return bytes;
}

function pending(record) {
  assert.equal(record.review.decision, "pending");
  assert.equal(record.review.confirmed, false);
  assert.equal(record.review.decidedAt, null);
}

// Deterministic UI-only fixtures. The separate MediaPipe tests run the bundled model.
async function simulatedPose(page, people = [{joints:[{name:"nose",x:.5,y:.4,confidence:.96}]}]) {
  await page.route("**/api/tennis-review", route => route.fulfill({json:{people}}),{times:1});
  await page.click("#analyze");
  await page.waitForFunction(()=>document.querySelector("#analysis-state").textContent==="已分析");
}
async function confirmReview(page) {
  await page.check("#check-action");
  await page.check("#check-rights");
  assert.equal(await page.isDisabled("#pass"),false,await page.innerText("#blockers"));
  await page.click("#pass");
  assert.equal(await page.innerText("#verdict-badge"),"人工已确认");
}
async function drawBounds(page, a, b, button="#start-box") {
  await page.click(button);
  const photo=page.locator("#proof-photo"), {width,height}=await photo.boundingBox();
  for (const [x,y] of [a,b]) await photo.click({position:{x:x*width,y:y*height}});
}

test("independent root, licensed serve and forehand references, poster and review downloads", async t => {
  const page = await openStudio(t);
  for (const [candidate, artist, work, version] of [
    ["serve", "IvanAndreevich", "Ernests Gulbis Serve 01", "3.0"],
    ["groundstroke", "johnwnguyen", "Andy Murray 2010 Forehand (3)", "2.0"],
  ]) {
    await page.locator("#edit-tab").click();
    await page.selectOption("#candidate", candidate);
    await page.waitForFunction(artist => document.querySelector("#asset-credit").innerText.includes(artist), artist);
    const licenseUrl = `https://creativecommons.org/licenses/by/${version}/`;
    const source = "https://commons.wikimedia.org/wiki/File:" + work.replaceAll(" ", "_") + ".jpg";
    assert.deepEqual(await page.locator("#asset-credit a").evaluateAll(nodes => nodes.map(n => n.href)), [licenseUrl, source]);
    await poster(page);
    const record = await review(page);
    assert.equal(record.image.origin, "licensed-reference");
    assert.deepEqual(record.image.credit, { artist, work, source, licenseUrl, license: "CC BY " + version });
    assert.equal(record.poster.scenario, candidate);
    pending(record);
  }
});

test("mobile authorized upload, credit in PNG and JSON, human marker and decision resets", async t => {
  const page = await openStudio(t, entry, {mobile:true});
  // Re-upload only the bundled CC BY reference. Never read a personal photo.
  const reference = await page.locator("#source-image").evaluate(async img => {
    const blob = await (await fetch(img.currentSrc || img.src)).blob();
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(blob);
    });
  });
  const file = { name: "licensed-serve.jpg", mimeType: "image/jpeg", buffer: Buffer.from(reference, "base64") };
  const credit = "IvanAndreevich · Ernests Gulbis Serve 01 · CC BY 3.0";
  await page.locator("#photo-upload").setInputFiles(file);
  await page.locator("#upload-credit").waitFor();
  assert.equal(await page.textContent("#print-credit"),"摄影署名待补");
  await page.tap("#edit-credit");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"upload-credit");
  assert.equal(await page.locator("#upload-credit").inputValue(), "");
  const before = await poster(page);
  await page.locator("#review-tab").tap();
  assert.ok(await page.isDisabled("#pass"));
  assert.match(await page.innerText("#blockers"),/缺少摄影/);
  pending(await review(page));
  await page.locator("#upload-credit").fill(credit);
  pending(await review(page));
  const after = await poster(page);

  // Decode the actual downloaded PNGs. A credit edit changes the footer pixels
  // while keeping the athlete and title visually unchanged.
  const changes = await page.evaluate(async encoded => {
    const pixels = await Promise.all(encoded.map(async data => {
      const bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      image.close();
      return ctx.getImageData(0, 0, 1500, 1000).data;
    }));
    let body = 0, footer = 0;
    for (let i = 0; i < pixels[0].length; i += 4) {
      if (pixels[0][i] === pixels[1][i] && pixels[0][i+1] === pixels[1][i+1] && pixels[0][i+2] === pixels[1][i+2]) continue;
      if (i < 1500 * 932 * 4) body++; else footer++;
    }
    return { body, footer };
  }, [before, after].map(bytes => bytes.toString("base64")));
  // Allow sparse antialiasing/decoder differences across separate canvas draws.
  assert.ok(changes.body < 1500 * 932 * 0.0002, "Credit edit unexpectedly changed the poster body");
  assert.ok(changes.footer > 100, "Typed credit must be drawn on the downloaded PNG");

  await page.locator("#review-tab").tap();
  await page.locator('[data-kind="racket"]').tap();
  await drawBounds(page,[.32,.63],[.41,.79]);
  await page.locator("#marker-note").fill("核对球拍边缘");
  await page.fill("#usage-scope","仅本机演示");
  await simulatedPose(page);
  await page.locator("#review-comment").fill("已复核本张照片");
  await confirmReview(page);
  const passed = await review(page);
  assert.equal(passed.image.name, file.name);
  assert.equal(passed.image.origin, "user-upload");
  assert.equal(passed.image.credit.statement, credit);
  assert.equal(passed.review.confirmed, true);
  assert.equal(passed.review.decision, "pass");
  assert.ok(Number.isFinite(Date.parse(passed.review.decidedAt)));
  assert.equal(passed.review.comment, "已复核本张照片");
  assert.equal(passed.review.markers.length, 1);
  const [mark] = passed.review.markers;
  assert.equal(mark.kind, "racket");
  assert.equal(mark.note, "核对球拍边缘");
  assert.ok(Math.abs(mark.x - 0.365) < 0.02 && Math.abs(mark.y - 0.71) < 0.02);
  assert.equal(passed.crop.regions[0].origin,"reviewer");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && innerWidth === 375));

  await page.locator("#marker-note").fill("重新核对拍框");
  pending(await review(page));
  await confirmReview(page);
  await page.locator("#edit-tab").tap();
  await page.locator("#event-title").fill("更改后的赛事标题");
  pending(await review(page));
  await confirmReview(page);
  await page.fill("#upload-credit","摄影署名已更改");
  assert.equal(await page.textContent("#verdict-badge"),"待人工审片");
  await page.locator("#photo-upload").setInputFiles({ ...file, name: "second-licensed-serve.jpg" });
  await page.waitForFunction(() => document.querySelector("#photo-label").textContent.includes("second-licensed-serve.jpg"));
  assert.equal(await page.locator("#upload-credit").inputValue(), "");
  const fresh = await review(page);
  pending(fresh);
  assert.deepEqual(fresh.review.markers, []);
  assert.equal(await page.textContent("#print-credit"),"摄影署名待补");
  await page.selectOption("#candidate","serve");
  await page.locator("#asset-credit a").first().waitFor();
  assert.ok(await page.isHidden("#edit-credit"));
  assert.equal(await page.textContent("#print-credit"),"");
});

async function analyze(page, engine) {
  await page.locator("#analyze:enabled").click();
  await page.waitForFunction(() => ["已分析","分析未完成"].includes(document.querySelector("#analysis-state").textContent), null, { timeout: 180_000 });
  assert.equal(await page.locator("#analysis-state").textContent(), "已分析", await page.locator("#evidence-body").innerText());
  const record = await review(page);
  assert.equal(record.pose.status, "done");
  assert.equal(record.pose.engine, engine);
  assert.equal(record.pose.input.type, "image/png");
  pending(record);
  return record.pose.people;
}

function athlete(people) {
  assert.ok(people.some(p => p.joints.some(j => j.name.endsWith("Wrist")) && p.joints.some(j => j.name.endsWith("Ankle"))),
    "Serve photo should yield wrist and ankle landmarks on the same person");
  for (const { joints } of people)
    for (const joint of joints)
      for (const key of ["x", "y", "confidence"]) assert.ok(Number.isFinite(joint[key]) && joint[key] >= 0 && joint[key] <= 1);
}

test("real native Apple Vision response reaches the reviewer", {
  skip: process.platform !== "darwin" || (configured && !isLoopback(configured)) ? "Requires the local macOS endpoint" : false,
}, async t => {
  const page = await openStudio(t);
  const [response, people] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === "/api/tennis-review" && r.request().method() === "POST", {timeout: 75_000}),
    analyze(page, "Mac Vision"),
  ]);
  assert.equal(response.status(), 200);
  assert.match(response.request().headers()["content-type"], /^image\/png/);
  assert.deepEqual((await response.json()).people, people);
  athlete(people);
});

test("static browser model detects the athlete and returns no people for a blank image", async t => {
  const site = new URL(entry);
  // A non-loopback hostname selects the same workflow as static Pages. The
  // browser resolves this development hostname to the ephemeral local server.
  if (isLoopback(site)) site.hostname = "studio.localhost";
  const page = await openStudio(t, site);
  const people = await analyze(page, "MediaPipe Pose Landmarker Lite");
  athlete(people);
  assert.equal(await page.locator("#points .joint").count(), people.flatMap(p => p.joints).length);
  const blank = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    canvas.getContext("2d").fillRect(0, 0, 256, 256);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator("#photo-upload").setInputFiles({ name: "blank.png", mimeType: "image/png", buffer: Buffer.from(blank, "base64") });
  await page.waitForFunction(() => document.querySelector("#photo-label").textContent === "blank.png");
  assert.deepEqual(await analyze(page, "MediaPipe Pose Landmarker Lite"), []);
  assert.ok(await page.isDisabled("#pass"));
  assert.match(await page.innerText("#blockers"), /模型未返回人物/);
});

test("real local inference, manual checks and approval are isolated by format, survive reload and reset on shared edits",async t=>{
  const page=await openStudio(t);
  await page.click("#review-tab");
  assert.ok(await page.isDisabled("#pass"));
  await page.click("#analyze");
  await page.waitForFunction(()=>document.querySelector("#analysis-state").textContent==="已分析",null,{timeout:120000});
  await page.fill("#review-comment","横版逐边核对");
  await confirmReview(page);
  const first=await review(page);
  athlete(first.pose.people);
  assert.equal(first.review.confirmed,true);
  await page.click('[data-format="portrait"]');
  pending(await review(page));
  assert.equal(await page.inputValue("#review-comment"),"");
  await page.fill("#review-comment","竖版核对");
  await confirmReview(page);
  const second=await review(page);
  assert.notEqual(first.editionId,second.editionId);
  const zip=unzipSync(await download(page,"#export-both","-双版审定稿.zip"));
  assert.equal(Object.keys(zip).length,6);
  for (const [label,expected] of [["横版",first],["竖版",second]]) {
    const prefix=label+"-"+expected.editionId+"/";
    const record=JSON.parse(strFromU8(zip[prefix+"审片记录.json"]));
    assert.deepEqual(record,expected);
    assert.equal(createHash("sha256").update(zip[prefix+"人工审定稿.png"]).digest("hex"),expected.pngSha256);
    assert.ok(strFromU8(zip[prefix+"审片交付单.txt"]).includes(expected.editionId));
  }
  await page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  await reloadStudio(page);
  assert.deepEqual(await review(page),second);
  await page.click('[data-format="landscape"]');
  assert.deepEqual(await review(page),first);
  await page.click("#adjust-frame");
  await page.locator("#frame-zoom").evaluate(el=>{el.value=78;el.dispatchEvent(new Event("input"));});
  const cut=await review(page);
  pending(cut);
  assert.ok(await page.isDisabled("#export-both"));
  assert.equal(cut.crop.regions[0].centerInPoster,true);
  assert.equal(cut.crop.regions[0].status,"partial");
  assert.equal(await page.isChecked("#check-action"),false);
  await page.keyboard.press("Alt+j");
  const sheet=page.locator("yl-handoff #list");
  assert.match(await sheet.innerText(),/下边越界.*中心仍在画内/);
  assert.ok((await sheet.innerText()).includes(cut.editionId));
  await page.keyboard.press("Escape");
  await page.click("#protect-frame");
  assert.ok(!(await page.innerText("#blockers")).includes("部分出画"));
  await page.click("#undo-frame");
  assert.match(await page.innerText("#blockers"),/部分出画/);
  await page.click('[data-format="portrait"]');
  assert.deepEqual(await review(page),second);
  await page.fill("#usage-scope","模拟用途变化");
  assert.equal(await page.innerText("#state-portrait"),"待审");
  assert.ok(await page.isDisabled("#pass"));
  await confirmReview(page);
  await page.click("#edit-tab");
  await page.fill("#event-title","改版复核");
  assert.equal(await page.innerText("#state-portrait"),"待审");
  assert.equal(await page.innerText("#state-landscape"),"待审");
});

test("an original missing feet remains blocked in either format after reframe and under a different file name",async t=>{
  const page=await openStudio(t);
  await page.selectOption("#candidate","groundstroke");
  await page.waitForFunction(()=>document.querySelector("#photo-label").textContent.includes("Murray"));
  await page.click("#analyze");
  await page.waitForFunction(()=>document.querySelector("#analysis-state").textContent==="已分析",null,{timeout:120000});
  for (const format of ["landscape","portrait"]) {
    await page.click('[data-format="'+format+'"]');
    await page.click("#protect-frame");
    await page.check("#check-action"); await page.check("#check-rights");
    assert.ok(await page.isDisabled("#pass"));
    assert.equal(await page.isDisabled("#source-incomplete"),true);
    assert.match(await page.innerText("#blockers"),/原片已缺脚部/);
    await page.click("#reject");
    const record=await review(page);
    assert.equal(record.review.decision,"reject");
    assert.match(record.crop.sourceLimitation,/换图/);
  }
  const bytes=await page.locator("#source-image").evaluate(img=>img.src.split(",")[1]);
  await page.setInputFiles("#photo-upload",{name:"改名.jpg",mimeType:"image/jpeg",buffer:Buffer.from(bytes,"base64")});
  await page.waitForSelector("#upload-credit");
  assert.match(await page.innerText("#blockers"),/原片已缺脚部/);
});

test("candidate switch and database reload keep both independent decisions, drafts and photo credits",async t=>{
  const page=await openStudio(t);
  const saved=()=>page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  const choose=async(key,label)=>{
    await page.selectOption("#candidate",key);
    await page.waitForFunction(label=>document.querySelector("#photo-label").textContent.includes(label),label);
    await saved();
  };
  await page.fill("#event-title","发球 · 横竖版");
  await page.click("#analyze");
  await page.waitForFunction(()=>document.querySelector("#analysis-state").textContent==="已分析",null,{timeout:120000});
  await page.fill("#review-comment","发球横版已核对");
  await confirmReview(page);
  const horizontal=await review(page);
  await page.click('[data-format="portrait"]');
  await page.fill("#review-comment","发球竖版已核对");
  await confirmReview(page);
  const vertical=await review(page);
  await choose("groundstroke","Murray");
  await page.click("#review-tab");
  await page.fill("#review-comment","原片缺脚，另选照片");
  await page.click("#reject");
  const forehand=await review(page);
  assert.equal(forehand.review.decision,"reject");
  assert.equal(forehand.image.credit.artist,"johnwnguyen");
  await saved();
  await reloadStudio(page);
  assert.match(await page.locator('#candidate option[value=serve]').innerText(),/横已审.*竖已审/);
  await choose("serve","Gulbis");
  assert.deepEqual(await review(page),vertical);
  await page.click('[data-format="landscape"]');
  assert.deepEqual(await review(page),horizontal);
  await choose("groundstroke","Murray");
  assert.deepEqual(await review(page),forehand);
  const bytes=await page.locator("#source-image").evaluate(img=>img.src.split(",")[1]);
  await page.setInputFiles("#photo-upload",{name:"授权正手样片.jpg",mimeType:"image/jpeg",buffer:Buffer.from(bytes,"base64")});
  await page.waitForSelector("#upload-credit");
  await page.fill("#upload-credit","johnwnguyen · CC BY 2.0");
  await page.fill("#usage-scope","本机演示");
  await page.fill("#review-comment","导入稿留底");
  await saved();
  const imported=await review(page);
  await choose("serve","Gulbis");
  await reloadStudio(page);
  assert.deepEqual(await review(page),horizontal);
  await choose("upload","授权正手样片.jpg");
  assert.deepEqual(await review(page),imported);
  await choose("groundstroke","Murray");
  assert.deepEqual(await review(page),forehand);
});

test("phone touch on a portrait source uses the available width without moving original coordinates",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await page.setViewportSize({width:360,height:800});
  await page.selectOption("#candidate","groundstroke");
  await page.waitForFunction(()=>document.querySelector("#photo-label").textContent.includes("Murray"));
  await page.tap("#review-tab");
  const photo=page.locator("#proof-photo");
  const {width,height}=await photo.boundingBox();
  assert.ok(width>=300 && height<=800*.72+1);
  assert.ok((await page.locator(".region.reference").first().boundingBox()).width>40);
  await page.tap("#start-box");
  for(const [x,y] of [[.28,.69],[.45,.89]]) await photo.tap({position:{x:x*width,y:y*height}});
  const record=await review(page), [marker]=record.review.markers;
  assert.equal(record.review.markers.length,1);
  assert.ok(Math.abs(marker.bounds.left-.28)<.006 && Math.abs(marker.bounds.bottom-.89)<.006);
  assert.match(await page.innerText("#coverage"),/标记中心/);
  await page.setViewportSize({width:844,height:390});
  assert.deepEqual(await review(page),record);
  assert.ok(await page.isDisabled("#pass"));
});

test("overlong copy stays in the draft, blocks sign-off and recovers with balanced, complete printed lines",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await coordinatePhoto(page,200,200);
  const title="永联网球公开赛混双总决赛（演示）".repeat(2)+"附加赛";
  const credit="摄影示例｜"+"仅用于本机测试".repeat(10)+"期满换图";
  const scope="模拟授权".repeat(46)+"到期停止使用";
  for(const [id,value] of [["event-title",title],["upload-credit",credit]]) {
    await page.fill("#"+id,"");await page.keyboard.insertText(value);
    assert.equal(await page.inputValue("#"+id),value);
    assert.equal(await page.getAttribute("#"+id,"aria-invalid"),"true");
  }
  await simulatedPose(page);
  await page.fill("#usage-scope",scope);
  await drawBounds(page,[.2,.31],[.4,.55]);
  await page.check("#check-action");await page.check("#check-rights");
  assert.ok(await page.isDisabled("#pass"));
  const blocked=await review(page);
  assert.equal(blocked.poster.title,title);
  assert.equal(blocked.image.credit.statement,credit);
  assert.equal(blocked.usageScope,scope);
  assert.deepEqual(blocked.poster.typesetting.titleLines,["标题待修改"]);
  assert.deepEqual(blocked.poster.typesetting.creditLines,["摄影署名待修改"]);
  assert.equal(await page.textContent("#print-credit"),"摄影署名待修改");
  assert.match(blocked.review.blockers.join(" "),/标题超出 3 字.*摄影署名与许可超出 7 字/);
  await page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  await reloadStudio(page);
  assert.deepEqual(await review(page),blocked);
  await page.click("#fix-next");
  const fixed="永联网球公开赛双打总决赛", statement=credit.slice(0,68)+"期满换图";
  await page.fill("#event-title",fixed);await page.fill("#upload-credit",statement);
  for (const [format,w,h] of [["landscape",1500,1000],["portrait",1080,1350]]) {
    await page.click('[data-format="'+format+'"]');await page.click("#review-tab");
    await confirmReview(page);
    const ok=await review(page);
    const {titleLines,creditLines}=ok.poster.typesetting;
    assert.equal(await page.textContent("#print-credit"),creditLines.join("\n"));
    assert.equal(await page.textContent("#print-title"),titleLines.join("\n"));
    assert.equal(titleLines.join(""),fixed);
    assert.ok(titleLines.length===2 && titleLines.every(v=>v.length>1));
    assert.ok(titleLines.some(line=>line.includes("公开赛")));
    assert.equal(creditLines.join(""),statement);
    assert.equal(creditLines.length,2);
    const png=await poster(page,w,h);
    assert.equal(createHash("sha256").update(png).digest("hex"),ok.pngSha256);
    const preview=await page.locator("#poster").evaluate(el=>el.toDataURL("image/png").split(",")[1]);
    assert.deepEqual(png,Buffer.from(preview,"base64"));
  }
  await page.fill("#upload-credit",credit);
  for (const format of ["landscape","portrait"]) assert.equal(await page.innerText("#state-"+format),"待审");
  assert.ok(await page.isDisabled("#export-both"));
});

test("an unresponsive local pose request can be cancelled, rejected and retried without accepting late results",async t=>{
  const page=await openWorkspaceStudio(t);
  await page.click("#review-tab");
  await page.locator("#proof-photo").press("Enter");
  await page.fill("#marker-note","请复核上沿");
  await page.fill("#review-comment","识别未完成，保留意见");
  // Simulate a service that ignores abort and returns an empty result after
  // a new decision on the same candidate. Never send the image externally.
  await page.evaluate(()=>{
    const original=window.fetch;
    window.fetch=(url,...args)=>{
      if (url!=="/api/tennis-review") return original(url,...args);
      window.fetch=original;
      return new Promise(resolve=>{
        window.resolveOld=()=>resolve(Response.json({people:[]}));
      });
    };
  });
  await page.click("#analyze");
  await page.waitForFunction(()=>Boolean(window.resolveOld));
  assert.equal(await page.innerText("#analyze"),"取消分析");
  await page.click("#fix-next");
  assert.ok(await page.isDisabled("#pass"));
  assert.match(await page.innerText("#evidence-body"),/已取消/);
  await page.click("#reject");
  const returned=await review(page);
  assert.equal(returned.review.decision,"reject");
  assert.equal(returned.review.comment,"识别未完成，保留意见");
  assert.equal(returned.review.markers[0].note,"请复核上沿");
  assert.equal(returned.pose.people,null);
  await simulatedPose(page);
  await confirmReview(page);
  const latest=await review(page);
  await page.evaluate(()=>window.resolveOld());
  assert.deepEqual(await review(page),latest);
  await reloadStudio(page);
  assert.deepEqual(await review(page),latest);
});

test("an unresponsive pose worker is released after cancellation or switching to a new photo",async t=>{
  const page=await openWorkspaceStudio(t);
  await page.route("**/api/tennis-review",route=>route.fulfill({status:503}));
  await page.route("**/vision-pose/pose-worker.js",route=>route.fulfill({
    contentType:"text/javascript",body:"self.onmessage = () => {};"
  }));
  await page.evaluate(()=>{
    window.workerStats={sent:0,stopped:0};
    window.Worker=class extends Worker {
      postMessage(...args){window.workerStats.sent++;super.postMessage(...args);}
      terminate(){window.workerStats.stopped++;super.terminate();}
    };
  });
  await page.click("#analyze");
  await page.waitForFunction(()=>workerStats.sent===1);
  await page.click("#analyze");
  await page.waitForFunction(()=>workerStats.stopped===1);
  await page.click("#analyze");
  await page.waitForFunction(()=>workerStats.sent===2);
  await page.selectOption("#candidate","groundstroke");
  await page.waitForFunction(()=>workerStats.stopped===2 && document.querySelector("#photo-label").textContent.includes("Murray"));
  assert.equal(await page.innerText("#analysis-state"),"未分析");
  assert.ok(await page.isDisabled("#pass"));
});

test("invalid, empty and multiple simulated pose responses allow retry, focus and manual correction",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await simulatedPose(page,[]);
  assert.match(await page.innerText("#blockers"),/未返回人物/);
  await page.route("**/api/tennis-review",r=>r.fulfill({json:{people:[{joints:[{x:2}]}]}}),{times:1});
  await page.click("#analyze");
  await page.waitForFunction(()=>document.querySelector("#analysis-state").textContent==="分析未完成");
  assert.match(await page.innerText("#evidence-body"),/无效/);
  await page.click("#reject");
  assert.equal((await review(page)).review.decision,"reject");
  const people=[{joints:[{name:"nose",x:.95,y:.3,confidence:.98}]},
    {joints:[{name:"leftWrist",x:.31,y:.53,confidence:.42}]}];
  await simulatedPose(page,people);
  assert.ok(await page.isDisabled("#pass"));
  assert.match(await page.innerText("#blockers"),/主体/);
  await page.selectOption("#subject","0");
  assert.match(await page.innerText("#blockers"),/画外/);
  await page.fill("#review-comment","一般意见不能代替定位复核");
  await page.check("#check-action");await page.check("#check-rights");
  assert.ok(await page.isDisabled("#pass"));
  await page.fill("#pose-correction","模拟鼻部点落在背景，已检查鼻部与拍框");
  await confirmReview(page);
  assert.match((await review(page)).review.correction,/模拟鼻部/);
  await page.selectOption("#subject","1");
  assert.equal(await page.inputValue("#pose-correction"),"");
  assert.ok(await page.isHidden("#correction-field"));
  assert.match(await page.innerText("#warnings"),/低分.*左腕/);
  await confirmReview(page);
  const focused=await review(page);
  assert.equal(focused.pose.assessment.selected,1);
  assert.deepEqual(focused.pose.assessment.persons[0].outside,["nose"]);
  assert.deepEqual(focused.pose.assessment.persons[1].outside,[]);
  assert.deepEqual(focused.pose.people,people);
  await page.keyboard.press("Alt+j");
  const handoff=await page.locator("yl-handoff #list").innerText();
  assert.match(handoff,/主体人物 2 · 关节画外 0\/1，低分 1/);
  await page.keyboard.press("Escape");
  await page.selectOption("#subject","0");
  pending(await review(page));
  await page.check("#source-incomplete");
  assert.match(await page.innerText("#blockers"),/请换图/);
  await page.uncheck("#source-incomplete");
  await page.fill("#review-comment","模拟误检，核对原图后发现人物编号选错");
  await page.selectOption("#subject","1");
  await confirmReview(page);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
});

test("independent synthetic chart catches a clipped manual rectangle despite an inside center, redraw and undo on phone",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await coordinatePhoto(page,200,200);
  await page.click('[data-format="portrait"]');
  await page.click("#review-tab");
  await page.click("#start-box");
  await page.locator("#proof-photo").press("Enter");
  await page.locator("#proof-photo").press("Enter");
  assert.match(await page.innerText("#draw-help"),/范围太小/);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".manual").count(),0);
  await drawBounds(page,[.65,.98],[.4,.68]);
  const original=await review(page);
  assert.equal(original.crop.regions[0].status,"inside");
  await page.click("#adjust-frame"); await page.click("#fill-photo");
  const cut=await review(page);
  assert.equal(cut.review.markers[0].inPoster,true);
  assert.equal(cut.crop.regions[0].status,"partial");
  assert.ok(Math.abs(cut.crop.regions[0].clearancePx+90)<6);
  assert.match(await page.innerText("#coverage"),/1 个标记中心入画/);
  await page.keyboard.press("Alt+j");
  assert.match(await page.locator("yl-handoff #list").innerText(),/中心画外 0\/1，范围出画 1\/1/);
  await page.keyboard.press("Escape");
  assert.deepEqual(cut.crop.regions[0].crossed,["bottom"]);
  await page.click("#protect-frame");
  const corrected=await review(page);
  assert.ok(corrected.crop.regions[0].clearancePx>=15.99);
  assert.deepEqual(corrected.review.markers,original.review.markers);
  await page.click("#undo-frame");
  assert.deepEqual((await review(page)).poster,cut.poster);
  await drawBounds(page,[.35,.65],[.6,.81],"#bound-marker");
  const changed=await review(page);
  assert.equal(changed.review.markers.length,1);
  assert.equal(changed.crop.regions[0].status,"inside");
  await page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  await reloadStudio(page);
  assert.deepEqual(await review(page),changed);
});

test("legacy approval and mismatched saved title fall back to pending without rewriting history",async t=>{
  const page=await openWorkspaceStudio(t);
  await simulatedPose(page);
  await page.fill("#review-comment","保存意见");
  await confirmReview(page);
  await page.evaluate(()=>{
    const versions=JSON.parse(sessionStorage.versions);
    versions.at(-1).state.poster.title="过期标题";
    sessionStorage.versions=JSON.stringify(versions);
  });
  await reloadStudio(page);
  const mismatch=await review(page);pending(mismatch);
  assert.match(mismatch.review.reason,/不符/);
  await page.evaluate(()=>{
    const versions=JSON.parse(sessionStorage.versions);
    delete versions.at(-1).state.review.byFormat;
    sessionStorage.versions=JSON.stringify(versions);
  });
  await reloadStudio(page);
  const legacy=await review(page);pending(legacy);
  assert.equal(legacy.review.comment,"保存意见");
  assert.match(legacy.review.reason,/旧版通过/);
  assert.deepEqual(await page.evaluate(()=>fixture.calls),["load"]);
});

test("local verifier accepts an exported pair, rejects mixed dimensions, stale version and edited record, then retries",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await simulatedPose(page);
  await confirmReview(page);
  const signed=await review(page);
  const png=await poster(page);
  assert.equal(createHash("sha256").update(png).digest("hex"),signed.pngSha256);
  const original=Buffer.from(await page.locator("#source-image").evaluate(img=>img.src.split(",")[1]),"base64");
  assert.equal(createHash("sha256").update(original).digest("hex"),signed.image.sha256);
  await page.click("#review-tab");
  await page.fill("#review-comment","只变更审片意见");
  const draft=await review(page);
  pending(draft);
  assert.notEqual(draft.editionId,signed.editionId);
  const other=await poster(page);
  await page.click('[data-format="portrait"]');
  const vertical=await poster(page,1080,1350);
  await page.click(".verify summary");
  const image=buffer=>page.setInputFiles("#verify-png",{name:"海报.png",mimeType:"image/png",buffer});
  const record=obj=>page.setInputFiles("#verify-json",{name:"记录.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(obj))});
  const expected=text=>page.waitForFunction(text=>document.querySelector("#verify-result").textContent.includes(text),text);
  await image(png); await record(signed);
  await expected("人工已确认");
  await expected("版号不一致");
  await image(other); await expected("不匹配");
  await image(vertical); await expected("尺寸与记录不符");
  await image(png); await record({...signed,usageScope:"更改记录"}); await expected("记录发生变化");
  await image(other); await record(draft); await expected("待人工审片");
  await expected("横版编号一致");
  // Equal size and filename are not sufficient. A renamed identical original is fine.
  const wrong=Buffer.from(original);wrong[wrong.length-10]^=1;
  const compare=(name,buffer)=>page.setInputFiles("#verify-original",{name,mimeType:"image/jpeg",buffer});
  const current=await page.innerText("#edition-id");
  await compare("原片.jpg",original);await expected("原片字节一致");
  await compare("原片.jpg",wrong);await expected("所选原片不匹配");
  await compare("转交副本.jpg",original);await expected("原片字节一致");
  await page.click("#clear-original");await expected("未比对原片");
  assert.equal(await page.innerText("#edition-id"),current);
  assert.equal(await page.inputValue("#candidate"),"serve");
  await page.fill("#event-title","核对后再改共用标题");
  await expected("版号不一致");
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.equal(await page.innerText("#state-landscape"),"待审");
});

test("framing keeps preview, exported PNG, original coordinates and review coverage in sync", async t => {
  const page = await openStudio(t);
  assert.equal(await page.locator("#verdict-badge").count(), 1);
  const original = await review(page);
  const photo = page.locator("#proof-photo");
  await photo.click({position:{x:3,y:3}});
  assert.ok(await page.isDisabled("#pass"));
  const before = await review(page);
  pending(before);
  assert.equal(await page.locator("#verdict-badge").innerText(), "待人工审片");
  assert.equal(before.review.markers[0].inPoster, false);
  const {x,y} = before.review.markers[0];
  await page.uncheck("#show-crop");
  assert.ok(await page.locator("#crop-overlay").isHidden());
  await page.check("#show-crop");

  await page.click("#adjust-frame");
  await page.click("#fit-photo");
  assert.match(await page.locator("#coverage").innerText(), /完整入画/);
  assert.equal(await page.locator("#verdict-badge").innerText(), "待人工审片");
  const canvas = page.locator("#poster");
  const preview = await canvas.evaluate(el => el.toDataURL("image/png").split(",")[1]);
  assert.deepEqual(await poster(page), Buffer.from(preview,"base64"));
  const fit = await review(page);
  pending(fit);
  assert.equal(fit.review.markers[0].inPoster, true);
  assert.deepEqual([fit.review.markers[0].x, fit.review.markers[0].y], [x,y]);
  assert.equal(fit.poster.visibleSourcePolygon.length, 4);

  await page.click("#adjust-frame");
  const zoom = page.locator("#frame-zoom");
  await zoom.focus(); await zoom.press("End");
  for (const id of ["frame-x","frame-y"]) {
    const slider = page.locator("#" + id); await slider.focus(); await slider.press("Home");
    await slider.press("ArrowRight");
  }
  const rect = await canvas.boundingBox();
  const startX = rect.x + rect.width * .79, startY = rect.y + rect.height * .4;
  const priorX = await page.locator("#frame-x").inputValue();
  await page.mouse.move(startX,startY); await page.mouse.down();
  await page.mouse.move(startX+48,startY+35,{steps:4}); await page.mouse.up();
  assert.notEqual(await page.locator("#frame-x").inputValue(), priorX);
  const dragged = await review(page);
  assert.equal(dragged.poster.framing.zoom,3);
  assert.notDeepEqual(dragged.poster.visibleSourcePolygon,fit.poster.visibleSourcePolygon);
  await page.click("#adjust-frame"); await page.click("#reset-frame");
  assert.deepEqual((await review(page)).poster.framing, original.poster.framing);

  await page.click("#adjust-frame"); await zoom.focus(); await zoom.press("End");
  await page.selectOption("#candidate","groundstroke");
  await page.waitForFunction(() => document.querySelector("#photo-label").textContent.includes("Murray"));
  const portrait = await review(page);
  assert.equal(portrait.review.markers.length,0);
  assert.ok(portrait.poster.framing.zoom < 1);
  assert.match(await page.locator("#coverage").innerText(), /完整入画/);
});

async function openWorkspaceStudio(t) {
  const dev = createStudioServer({dev:true});
  dev.listen(0, "127.0.0.1");
  await once(dev, "listening");
  t.after(() => new Promise(resolve => dev.close(resolve)));
  return openStudio(t, new URL("http://127.0.0.1:" + dev.address().port + "/"), {
    configure:context => context.route("**/src/workspace-store.js", route => route.fulfill({
      path:fileURLToPath(new URL("./tennis-store-fixture.mjs", import.meta.url)), contentType:"text/javascript",
    })),
  });
}

async function testPhoto(page, name) {
  // Use browser-encoded pixels so the test needs no private photo or remote asset.
  const bytes = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(95, 80);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#126535"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    return Array.from(new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()));
  });
  await page.locator("#photo-upload").setInputFiles({name, mimeType:"image/png", buffer:Buffer.from(bytes)});
  await page.waitForFunction(name => document.querySelector("#photo-label").textContent === name, name);
  return bytes;
}

async function reloadStudio(page) {
  await page.reload();
  await page.locator("#export-poster:enabled").waitFor({state:"attached"});
}

test("MT02 empty preview can retry a saved sample without discarding the draft or writing another revision", async t => {
  const page = await openWorkspaceStudio(t);
  const asset = await page.locator("#source-image").evaluate(img=>img.src);
  const title = "重试保留原稿";
  await page.fill("#event-title",title);
  await page.waitForFunction(title=>fixture.versions.at(-1)?.state.poster.title===title,title);
  const count = await page.evaluate(()=>fixture.versions.length);
  await page.route(asset,route=>route.fulfill({status:503,body:"test failure"}));
  await page.reload();
  const retry = page.locator("#retry-source");
  await retry.waitFor({state:"visible"});
  assert.ok(await page.locator("#source-image").isHidden());
  assert.ok(await page.locator("#empty-thumb").isVisible());
  assert.ok(await page.locator("#export-poster").isDisabled());
  assert.ok(await page.locator("#analyze").isDisabled());
  await retry.press("Enter");
  await page.waitForFunction(()=>fixture.calls.filter(op=>op==="load").length===2);
  await retry.waitFor({state:"visible"});
  assert.equal(await page.locator("#photo-label").textContent(),"原片未载入");
  await page.unroute(asset);
  await retry.click();
  await page.locator("#export-poster:enabled").waitFor();
  assert.ok(await retry.isHidden());
  assert.ok(await page.locator("#source-image").isVisible());
  assert.equal(await page.locator("#event-title").inputValue(),title);
  assert.equal(await page.evaluate(()=>fixture.versions.length),count);
  assert.equal(await page.evaluate(()=>document.activeElement.id),"candidate");
});

test("MT02 resumes the original, composition, pose evidence and human review without a restore write", async t => {
  const page = await openWorkspaceStudio(t);
  assert.match(await page.locator("#storage-info").innerText(), /原照片.*制片进度.*本项目数据库/);
  assert.equal(await page.evaluate(() => fixture.versions.length), 0);
  const bytes = await testPhoto(page, "双打.png");
  await page.fill("#upload-credit", "摄影 陈 · 授权");
  await page.fill("#event-title", "周末双打");
  await page.fill("#event-date", "2026-12-07");
  await page.click('[data-palette="night"]');
  await page.click("#adjust-frame");
  await page.locator("#frame-zoom").press("End");
  await page.locator("#frame-x").press("Home");
  await page.locator("#frame-y").press("End");
  await page.route("**/api/tennis-review", route => route.fulfill({
    json:{people:[{joints:[{name:"nose", x:.5, y:.4, confidence:.96}]}]},
  }));
  await page.click("#analyze");
  await page.waitForFunction(() => document.querySelector("#analysis-state").textContent === "已分析");
  await page.selectOption("#scenario", "groundstroke");
  await page.uncheck("#show-joints");
  await page.uncheck("#show-crop");
  await page.fill("#usage-scope","内部模拟测试");
  await page.click("#adjust-frame"); await page.click("#fit-photo"); await page.click("#review-tab");
  await drawBounds(page,[.15,.1],[.35,.4]); await page.click("#finish-marker");
  await page.click('[data-kind="limb"]');
  await page.locator("#proof-photo").press("Enter");
  await page.fill("#marker-note", "检查手腕");
  await page.fill("#review-comment", "已核对原片和取景");
  await confirmReview(page);
  const prior = await review(page);
  const versions = await page.evaluate(() => fixture.versions);
  assert.match(versions.at(-1).label, /人工已确认.*双打/);
  assert.deepEqual(versions.at(-1).state.photo.file, {id:"1", name:"双打.png", size:bytes.length, type:"image/png"});
  assert.deepEqual(await page.evaluate(() => fixture.files["1"]), bytes);
  assert.equal(prior.image.sha256,createHash("sha256").update(Buffer.from(bytes)).digest("hex"));
  assert.doesNotMatch(JSON.stringify(versions), /data:image|base64|blob:/);
  await reloadStudio(page);
  assert.equal(await page.locator("#review-tab").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#show-joints").isChecked(), false);
  assert.equal(await page.locator("#show-crop").isChecked(), false);
  assert.equal(await page.locator("#marker-note").inputValue(), "检查手腕");
  assert.deepEqual(await review(page), prior);
  assert.deepEqual(await page.locator("#source-image").evaluate(async img =>
    Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer()))), bytes);
  assert.deepEqual(await page.evaluate(() => fixture.calls), ["load","getFile"]);

  const passedVersion = versions.at(-1).revision;
  await page.click("#reject");
  const liveRejected = await review(page);
  await page.click("#history-toggle");
  await page.selectOption("#history-list", String(passedVersion));
  await page.click("#open-revision");
  await page.getByRole("button", {name:"设为当前版本"}).waitFor();
  assert.deepEqual(await review(page), prior);
  assert.equal(await page.evaluate(() => fixture.versions.length), versions.length + 1);
  await page.click('[data-format="portrait"]');
  await page.click('[data-format="landscape"]');
  assert.equal(await page.evaluate(() => fixture.versions.length), versions.length + 1);
  await page.click("#return-live");
  await page.waitForFunction(()=>document.querySelector("#delivery-state").textContent==="退修稿");
  assert.deepEqual(await review(page),liveRejected);
  assert.equal(await page.evaluate(() => fixture.versions.length), versions.length + 1);
  await page.click("#history-toggle");
  await page.selectOption("#history-list",String(passedVersion));
  await page.click("#open-revision");
  await page.getByRole("button", {name:"设为当前版本"}).waitFor();
  await page.click("#save-current");
  await reloadStudio(page);
  assert.deepEqual(await review(page), prior);
  await page.fill("#marker-note", "复核");
  assert.equal((await review(page)).review.decision, "pending");
});

test("switching candidates from history keeps the live decision and labels the archived download",async t=>{
  const page=await openWorkspaceStudio(t);
  await page.fill("#event-title","晚场决赛");
  await simulatedPose(page);
  await confirmReview(page);
  const approved=await review(page);
  const revision=await page.evaluate(()=>fixture.versions.at(-1).revision);
  await page.fill("#review-comment","变更用途，退回核对");
  await page.click("#reject");
  const live=await review(page);
  await page.click("#history-toggle");
  await page.selectOption("#history-list",String(revision));
  await page.click("#open-revision");
  await page.waitForSelector("#return-live");
  assert.deepEqual(await review(page),approved);
  const [archive]=await Promise.all([page.waitForEvent("download"),page.click("#export-package")]);
  const fileName=archive.suggestedFilename();
  const folder="历史版本-"+revision+"-横版-"+approved.editionId+"/";
  const files=unzipSync(await buffer(await archive.createReadStream()));
  assert.match(await page.innerText("#delivery-state"),/历史/);
  await page.selectOption("#candidate","groundstroke");
  await page.waitForFunction(()=>document.querySelector("#photo-label").textContent.includes("Murray"));
  await reloadStudio(page);
  await page.selectOption("#candidate","serve");
  await page.waitForFunction(()=>document.querySelector("#photo-label").textContent.includes("Gulbis"));
  const restored=await review(page);
  assert.equal(restored.review.decision,"reject","A preview must not replace the current rejection");
  assert.deepEqual(restored,live);
  assert.ok(fileName.startsWith("历史版本-"+revision+"-"));
  assert.match(strFromU8(files[folder+"审片交付单.txt"]),/仅供追溯/);
  assert.deepEqual(JSON.parse(strFromU8(files[folder+"审片记录.json"])),approved);
  assert.equal(createHash("sha256").update(files[folder+"人工审定稿.png"]).digest("hex"),approved.pngSha256);
});

test("MT02 keeps usable local work after failed uploads or saves and retries the current edits", async t => {
  const page = await openWorkspaceStudio(t);
  await page.evaluate(() => fixture.failures.add("putFile"));
  await testPhoto(page, "暂存.png");
  await page.getByRole("button", {name:"重试保存"}).waitFor();
  await page.fill("#event-title", "离线修改");
  await page.click("#review-tab");
  await page.fill("#review-comment", "离线意见");
  await page.click("#reject");
  const local = await review(page);
  assert.equal(local.review.decision, "reject");
  assert.equal(local.poster.title, "离线修改");
  assert.equal(await page.evaluate(() => fixture.versions.length), 0);
  await page.evaluate(() => fixture.failures.add("save"));
  await page.click("#save-current");
  await page.waitForFunction(() => document.querySelector("#workspace-note").textContent.includes("手动重试保存"));
  await page.click("#save-current");
  await reloadStudio(page);
  assert.deepEqual(await review(page), local);

  await page.evaluate(() => { sessionStorage.failOnce = JSON.stringify(["getFile"]); });
  await reloadStudio(page);
  assert.match(await page.locator("#workspace-note").innerText(), /工作区未恢复/);
  await page.fill("#event-title", "本页演示");
  assert.equal(await page.evaluate(() => fixture.versions.length), 1);
  await reloadStudio(page);
  assert.deepEqual(await review(page), local);
  await page.evaluate(() => { sessionStorage.failOnce = JSON.stringify(["load"]); });
  await reloadStudio(page);
  assert.match(await page.locator("#workspace-status").innerText(), /存储暂不可用/);
  assert.match(await page.locator("#workspace-note").innerText(), /演示草稿/);
  assert.ok((await poster(page)).length);
  assert.equal(await page.evaluate(() => fixture.versions.length), 1);
});

test("MT02 ignores superseded uploads and revision reads when the operator changes photos", async t => {
  const page = await openWorkspaceStudio(t);
  await page.evaluate(() => fixture.pause("putFile"));
  await testPhoto(page, "慢上传.png");
  await page.fill("#event-title", "旧照片");
  await page.selectOption("#candidate", "groundstroke");
  await page.waitForFunction(() => fixture.versions.at(-1)?.state.photo.key === "groundstroke");
  await page.evaluate(() => fixture.resume("putFile"));
  await page.fill("#event-title", "新照片");
  await reloadStudio(page);
  assert.match(await page.locator("#photo-label").innerText(), /Murray/);
  assert.equal(await page.locator("#event-title").inputValue(), "新照片");
  assert.equal(await page.evaluate(() => fixture.versions.some(row => row.state.photo.key === "upload")), false);
  assert.equal(await page.evaluate(()=>fixture.versions.at(-1).state.others.upload?.poster.title),"旧照片");
  await page.selectOption("#candidate","upload");
  await page.waitForFunction(()=>document.querySelector("#photo-label").textContent==="慢上传.png");
  assert.equal(await page.inputValue("#event-title"),"旧照片");

  await testPhoto(page, "存档.png");
  await page.waitForFunction(() => fixture.versions.at(-1)?.state.photo.key === "upload");
  await page.click("#history-toggle");
  await page.locator("#open-revision:enabled").waitFor();
  await page.evaluate(() => fixture.pause("getFile"));
  await page.click("#open-revision");
  await page.waitForFunction(() => fixture.calls.includes("getFile"));
  await page.selectOption("#candidate", "serve");
  await page.waitForFunction(() => fixture.versions.at(-1)?.state.photo.key === "serve");
  await page.evaluate(() => fixture.resume("getFile"));
  assert.match(await page.locator("#photo-label").innerText(), /Gulbis/);
  assert.ok(await page.locator("#save-current").isHidden());
  await reloadStudio(page);
  assert.match(await page.locator("#photo-label").innerText(), /Gulbis/);
});

test("an unsaved import remains visible beside other candidates and can be retried without losing its review",async t=>{
  const page=await openWorkspaceStudio(t);
  await page.evaluate(()=>fixture.failures.add("putFile"));
  await testPhoto(page,"需要重试.png");
  await page.getByRole("button",{name:"重试保存"}).waitFor();
  await page.fill("#upload-credit","测试图 · 仅供演示");
  await page.click("#review-tab");
  await page.fill("#review-comment","请换一张有拍框的照片");
  await page.click("#reject");
  const draft=await review(page);
  await page.selectOption("#candidate","groundstroke");
  await page.waitForFunction(()=>fixture.versions.at(-1)?.state.photo.key==="groundstroke");
  assert.match(await page.innerText("#candidate-unsaved"),/导入原片尚未保存/);
  await page.selectOption("#candidate","upload");
  await page.waitForFunction(()=>fixture.versions.at(-1)?.state.photo.key==="upload");
  assert.ok(await page.isHidden("#candidate-unsaved"));
  await reloadStudio(page);
  assert.deepEqual(await review(page),draft);
});

test("a delayed original is saved to the live candidate list while a historical photo is open in SQLite",async t=>{
  if (!isLoopback(entry)) return t.skip("Requires a local test workspace");
  const page=await openStudio(t,entry,{offlineWorkspace:false});
  await page.fill("#event-title","第一张样片");
  const saved=()=>page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  await saved();
  await page.click("#history-toggle");
  await page.locator("#open-revision:enabled").waitFor();
  const first=await page.inputValue("#history-list");
  await page.click("#history-toggle");
  const resume=Promise.withResolvers();
  await page.route(entry.origin+workspacePath+"files",async route=>{
    await resume.promise;
    await route.continue();
  },{times:1});
  await testPhoto(page,"慢存档演示.png");
  await page.fill("#event-title","缓慢保存时的编辑");
  await page.fill("#upload-credit","测试图 · 本机演示");
  await page.click("#review-tab");
  await page.fill("#review-comment","换原片，保留意见");
  await page.click("#reject");
  const expected=await review(page);
  await page.selectOption("#candidate","groundstroke");
  await page.waitForSelector("#candidate-unsaved");
  await saved();
  await page.click("#history-toggle");
  await page.waitForSelector("#open-revision:enabled");
  await page.selectOption("#history-list",first);
  await page.click("#open-revision");
  await page.waitForSelector("#return-live");
  const write=page.waitForResponse(r=>r.request().method()==="POST" && r.url().endsWith("/snapshot") &&
    r.request().postDataJSON().label.includes("补存导入候选"));
  resume.resolve();
  assert.ok((await write).ok());
  await saved();
  assert.equal(await page.inputValue("#event-title"),"第一张样片");
  assert.ok(await page.isVisible("#return-live"));
  await reloadStudio(page);
  assert.equal(await page.inputValue("#candidate"),"groundstroke");
  await page.selectOption("#candidate","upload");
  await page.waitForFunction(()=>document.querySelector("#photo-label").textContent==="慢存档演示.png");
  assert.deepEqual(await review(page),expected);
  await saved();
});

test("MT02 built page saves the original and reopens an earlier review through the database", async t => {
  // A new browser context lets the app create its own anonymous workspace credential.
  const page = await openStudio(t, entry, {offlineWorkspace:false});
  assert.equal(await page.locator("#workspace-status").innerText(), "数据库已连接", "Expected a fresh, empty workspace");
  const root = workspaceOrigin(entry) + workspacePath;
  const writes = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url() === root + "snapshot") writes.push(req.postDataJSON());
  });
  const [upload, bytes] = await Promise.all([
    page.waitForResponse(r => r.url() === root + "files" && r.request().method() === "POST"),
    testPhoto(page, "联调原片.png"),
  ]);
  assert.ok(upload.ok(), `Original upload returned HTTP ${upload.status()}`);
  const {id, size} = await upload.json();
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(size, bytes.length);
  await page.click('button[data-format="portrait"]');
  await page.fill("#event-title", "公开赛");
  await page.fill("#upload-credit","测试图 · 内部测试");
  await page.click("#review-tab");
  await drawBounds(page,[.3,.15],[.5,.49]);
  await page.fill("#usage-scope","内部测试");
  await simulatedPose(page);
  await page.fill("#marker-note", "持拍手");
  await page.fill("#review-comment", "可以发布");
  await confirmReview(page);
  const signed = await review(page);
  assert.equal(signed.poster.format, "portrait");
  await page.waitForFunction(() => document.querySelector("#workspace-status").textContent === "已保存到数据库");
  const writeCount = writes.length;
  assert.ok(writeCount > 0);
  assert.doesNotMatch(JSON.stringify(writes), /base64|data:image|blob:/);
  const [original] = await Promise.all([
    page.waitForResponse(r => r.url() === root + "files/" + id && r.request().method() === "GET"),
    reloadStudio(page),
  ]);
  assert.ok(original.ok(), `Original download returned HTTP ${original.status()}`);
  assert.deepEqual(await original.body(), Buffer.from(bytes));
  assert.deepEqual(await review(page), signed);
  assert.equal(writes.length, writeCount);
  assert.deepEqual(await page.locator("#source-image").evaluate(async img =>
    Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer()))), bytes);
  await page.click("#edit-tab");
  await page.click('button[data-format="landscape"]');
  await page.selectOption("#candidate", "groundstroke");
  await page.waitForFunction(() => document.querySelector("#photo-label").textContent.includes("Murray"));
  await page.waitForFunction(() => document.querySelector("#workspace-status").textContent === "已保存到数据库");
  await page.click("#history-toggle");
  const past = page.locator("#history-list option").filter({hasText:"人工已确认"});
  await past.waitFor({state:"attached"});
  await page.selectOption("#history-list", await past.getAttribute("value"));
  await page.click("#open-revision");
  await page.getByRole("button", {name:"设为当前版本"}).waitFor();
  assert.deepEqual(await review(page), signed);
  await page.click("#save-current");
  await page.waitForFunction(() => document.querySelector("#workspace-status").textContent === "已保存到数据库");
  await reloadStudio(page);
  assert.deepEqual(await review(page), signed);
});

test("MT02 standalone offline file keeps original-photo review and both exports available", async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("../index.html", import.meta.url).href);
  await page.locator("#export-poster:enabled").waitFor();
  assert.match(await page.locator("#workspace-note").innerText(), /离线文件模式/);
  await testPhoto(page, "离线原片.png");
  await page.fill("#event-title", "周末练习");
  await page.click("#review-tab");
  await page.locator("#proof-photo").press("Enter");
  assert.ok(await page.isDisabled("#pass"));
  const record = await review(page);
  pending(record);
  assert.match(record.review.blockers.join(" "), /未分析/);
  assert.equal(record.review.markers.length, 1);
  assert.equal(record.image.name, "离线原片.png");
  assert.equal(record.poster.title, "周末练习");
  assert.ok((await poster(page)).length);
  assert.deepEqual(errors, []);
});

// Each source pixel encodes its column and row. Reading those channels back from
// the exported PNG gives an independent measurement of the crop and both scales.
async function coordinatePhoto(page, width, height) {
  const bytes = await page.evaluate(async ([width, height]) => {
    const c = new OffscreenCanvas(width, height), ctx = c.getContext("2d");
    const pixels = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      pixels.data.set([x,y,253,255], 4 * (y * width + x));
    }
    ctx.putImageData(pixels, 0, 0);
    return Array.from(new Uint8Array(await (await c.convertToBlob()).arrayBuffer()));
  }, [width,height]);
  await page.locator("#photo-upload").setInputFiles({name:"取景坐标图.png", mimeType:"image/png", buffer:Buffer.from(bytes)});
  await page.waitForFunction(() => document.querySelector("#photo-label").textContent === "取景坐标图.png");
}

async function measurePhoto(page, png) {
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
    ctx.drawImage(image,0,0); image.close();
    const {width, height, data} = ctx.getImageData(0,0,ctx.canvas.width,ctx.canvas.height);
    let left = width, right = -1, top = height, bottom = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      if (data[i+2] !== 253 || data[i] > 240 || data[i+1] > 215) continue;
      left = Math.min(left,x); right = Math.max(right,x); top = Math.min(top,y); bottom = Math.max(bottom,y);
    }
    const midX = (left + right) >> 1, midY = (top + bottom) >> 1;
    const channel = (x,y,k) => data[4*(y*width+x)+k];
    return {width:right-left+1, height:bottom-top+1,
      x0:channel(left,midY,0), x1:channel(right,midY,0), y0:channel(midX,top,1), y1:channel(midX,bottom,1)};
  }, png.toString("base64"));
}

for (const mobile of [false, true]) test("MT02 poster formats match exported pixels and original review on " +
  (mobile ? "mobile" : "desktop"), async t => {
  const page = await openStudio(t, entry, {mobile});
  const w = mobile ? 90 : 240, h = mobile ? 210 : 100;
  await coordinatePhoto(page, w, h);
  await page.fill("#event-title", "公开赛双打决赛赛点回放");
  await page.click("#review-tab");
  await page.locator("#proof-photo").click({position:{x:3,y:3}});
  assert.ok(await page.isDisabled("#pass"));
  const horizontal = await review(page);
  pending(horizontal);
  assert.equal(horizontal.review.markers[0].inPoster, true);
  const switchTo = format => page.locator('button[data-format="' + format + '"]').click();
  await switchTo("portrait");
  pending(await review(page));
  await page.click("#adjust-frame");
  await page.click("#fill-photo");
  const canvas = page.locator("#poster"), bounds = await canvas.boundingBox();
  assert.ok(Math.abs(bounds.width / bounds.height - 0.8) < .002);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const png = await poster(page,1080,1350);
  const preview = await canvas.evaluate(el => el.toDataURL("image/png").split(",")[1]);
  assert.deepEqual(png,Buffer.from(preview,"base64"));
  const measured = await measurePhoto(page,png);
  assert.ok(measured.width === 1080 && measured.height > 675, "Portrait photo spans the upper portion of the poster");
  const vertical = await review(page);
  const {visibleSourcePolygon:poly} = vertical.poster;
  assert.deepEqual([vertical.poster.format,vertical.poster.width,vertical.poster.height], ["portrait",1080,1350]);
  assert.deepEqual(vertical.review.markers, horizontal.review.markers.map(mark => ({...mark,inPoster:false})));
  const edge = await page.locator("#crop-edge").evaluate(el =>
    Array.from(el.getAttribute("d").matchAll(/([ML])([^,]+),([^MLZ]+)/g), m => ({x:Number(m[2]),y:Number(m[3])})));
  assert.deepEqual(edge,poly);
  const xs = poly.map(p => p.x * w), ys = poly.map(p => p.y * h);
  for (const [rendered,expected] of [[measured.x0,Math.min(...xs)],[measured.x1+1,Math.max(...xs)],
    [measured.y0,Math.min(...ys)],[measured.y1+1,Math.max(...ys)]]) {
    assert.ok(Math.abs(rendered - expected) < 1.5, "PNG crop must match the mask within source-pixel rounding");
  }
  const scaleX = measured.width / (measured.x1-measured.x0+1), scaleY = measured.height / (measured.y1-measured.y0+1);
  assert.ok(Math.abs(scaleX/scaleY - 1) < .025, "Original x and y scales must match");
  assert.ok(await page.isDisabled("#pass"));
  await switchTo("landscape");
  const restored = await review(page);
  pending(restored);
  assert.deepEqual(restored.poster, horizontal.poster);
  assert.deepEqual(restored.review.markers, horizontal.review.markers);
  await poster(page);
  await switchTo("portrait");
  assert.deepEqual((await review(page)).poster, vertical.poster);
});

test("MT02 poster formats open a legacy v1 snapshot and retain both crops across refresh", async t => {
  const page = await openWorkspaceStudio(t);
  await page.click("#adjust-frame");
  await page.locator("#frame-zoom").press("End");
  await page.click("#review-tab");
  assert.ok(await page.isDisabled("#pass"));
  const legacy = await review(page);
  const revision = await page.evaluate(() => {
    const versions = JSON.parse(sessionStorage.versions);
    const row = versions.at(-1);
    for (const name of ["format","width","height","framings"]) delete row.state.poster[name];
    sessionStorage.versions = JSON.stringify(versions);
    return row.revision;
  });
  await reloadStudio(page);
  assert.deepEqual(await review(page), legacy);
  assert.deepEqual(await page.evaluate(() => fixture.calls), ["load"]);
  await page.click('button[data-format="portrait"]');
  await page.click("#adjust-frame"); await page.click("#fit-photo");
  const portrait = await review(page);
  await reloadStudio(page);
  assert.deepEqual(await review(page),portrait);
  await page.click('button[data-format="landscape"]');
  assert.deepEqual((await review(page)).poster,legacy.poster);
  await page.click('button[data-format="portrait"]');
  await page.click("#history-toggle");
  await page.selectOption("#history-list",String(revision)); await page.click("#open-revision");
  await page.getByRole("button",{name:"设为当前版本"}).waitFor();
  assert.deepEqual(await review(page),legacy);
});

for (const mobile of [false,true]) test("MT02 poster formats fit the whole presentation on " +
  (mobile ? "a phone" : "a 1366x768 projector"), async t => {
  const page = await openStudio(t, entry, {mobile});
  await page.setViewportSize(mobile ? {width:375,height:667} : {width:1366,height:768});
  await testPhoto(page,"决赛.png");
  await page.fill("#upload-credit","摄影 林 · 已获授权");
  await page.fill("#event-title","周末杯双打决赛");
  for (const [format,width,height] of [["landscape",1500,1000],["portrait",1080,1350]]) {
    await page.click('button[data-format="' + format + '"]');
    const exported = await poster(page,width,height);
    const opener = page.getByRole("button",{name:"查看成片"});
    await page.evaluate(() => scrollTo(0,0));
    assert.ok(await opener.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }), "The presentation entry is visible on the first screen");
    await opener.click();
    const dialog = page.getByRole("dialog",{name:"成片预览"});
    await dialog.waitFor();
    assert.equal(await dialog.locator("#large-dimension").textContent(), width + " × " + height + " PX");
    const displayed = await dialog.locator("canvas").evaluate(el => {
      const rect = el.getBoundingClientRect(), area = el.parentElement.getBoundingClientRect();
      return {x:rect.x, y:rect.y, right:rect.right, bottom:rect.bottom, width:rect.width, height:rect.height,
        scale:Math.min(area.width/el.width,area.height/el.height,1), screenWidth:innerWidth, screenHeight:innerHeight,
        png:el.toDataURL("image/png").split(",")[1]};
    });
    assert.deepEqual(Buffer.from(displayed.png,"base64"),exported, "Presentation includes every exported pixel");
    assert.ok(displayed.x >= 0 && displayed.y >= 0 && displayed.right <= displayed.screenWidth + 1 &&
      displayed.bottom <= displayed.screenHeight + 1, "The entire artboard fits in the current viewport");
    assert.ok(Math.abs(displayed.width-width*displayed.scale) < 1 && Math.abs(displayed.height-height*displayed.scale) < 1,
      "The poster fills the available space at its original aspect ratio");
    if (mobile) await dialog.getByRole("button",{name:"关闭"}).tap();
    else await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.equal(await opener.evaluate(el => el === document.activeElement), true);
    assert.equal(await page.locator("#event-title").inputValue(),"周末杯双打决赛");
    assert.equal(await page.locator("#upload-credit").inputValue(),"摄影 林 · 已获授权");
    assert.equal(await page.locator('button[data-format="' + format + '"]').getAttribute("aria-pressed"),"true");
  }
  await page.fill("#event-title","赛后精选");
  assert.equal((await review(page)).poster.title,"赛后精选");
});

test("delivery ZIP includes the same poster, decision, attribution and handover notes through edits", async t => {
  const page = await openStudio(t, entry, {mobile:true});
  await page.locator('[data-format="portrait"]').click();
  await page.locator("#review-tab").click();
  await page.locator("#review-comment").fill("请保留球拍上沿");
  await page.locator("#reject").click();
  async function check(label, decision) {
    const archive = unzipSync(await download(page, "#export-package", "-1080x1350-" + label + ".zip"));
    const png = Buffer.from(archive[label + ".png"]);
    assert.equal(png.readUInt32BE(16),1080);
    assert.equal(png.readUInt32BE(20),1350);
    const record = JSON.parse(strFromU8(archive["审片记录.json"]));
    assert.equal(record.review.decision,decision);
    const sheet = strFromU8(archive["审片交付单.txt"]);
    for (const text of [label, "请保留球拍上沿", record.image.credit.artist, record.image.credit.license]) assert.ok(sheet.includes(text));
  }
  await check("退修稿","reject");
  await simulatedPose(page);
  await confirmReview(page);
  await check("人工审定稿","pass");
  await page.locator("#edit-tab").click();
  await page.locator("#event-title").fill("双打决赛");
  await check("审片稿","pending");
});

// The crop boundary and the mark are read from the running studio. The browser
// is driven through the first edge loss, then center loss, then full recovery.
for (const mobile of [false,true]) test("MT02 linked views track racket edges, center and return on "+
  (mobile ? "touch with reduced motion" : "desktop pointer"),async t=>{
  const page=await openStudio(t,entry,{mobile});
  await page.setViewportSize(mobile ? {width:390,height:844} : {width:1440,height:900});
  if (mobile) await page.emulateMedia({reducedMotion:"reduce"});
  const format=mobile ? "portrait" : "landscape";
  const click=selector=>mobile ? page.tap(selector) : page.click(selector);
  await click('[data-format="'+format+'"]');
  await click("#swap-focus");
  const mark=await page.locator(".region.reference").first().evaluate(el=>{
    const r=el.getBoundingClientRect(), p=document.querySelector("#proof-photo").getBoundingClientRect();
    return {x:r.x+r.width/2-p.x,y:r.y+r.height/2-p.y};
  });
  const full=page.locator("#proof-photo");
  if (mobile) await full.tap({position:mark}); else await full.click({position:mark});
  await click("#finish-marker");
  await click("#edit-tab");
  const image=await page.locator("#source-image").evaluate(el=>({naturalWidth:el.naturalWidth,naturalHeight:el.naturalHeight}));
  const metrics=frameMetrics(image,format);
  const level=Math.round(100*Math.log(1.52*metrics.windowHeight/metrics.height/metrics.minZoom)/Math.log(3/metrics.minZoom));
  await page.locator("#frame-zoom").fill(String(level));
  await click("#protect-frame");
  await page.evaluate(()=>scrollTo(0,0));
  const initial=await page.evaluate(()=>{
    const rect=document.querySelector("#poster").getBoundingClientRect();
    const target=document.querySelector('#projected-boxes [data-key="sample-0"]').getBBox();
    const dot=document.querySelector(".projected-mark").getBoundingClientRect();
    return {x:rect.left,y:rect.top,w:rect.width,h:rect.height,bottom:target.y+target.height,center:dot.y+dot.height/2-rect.top};
  });
  for (const id of ["poster","proof-photo","asset-credit","frame-zoom","verdict-badge","region-summary"]) {
    assert.ok(await page.locator("#"+id).evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.width>0 && r.height>0 && r.top>=0 && r.bottom<=innerHeight+1;
    }),id+" should be fully visible at first glance");
  }
  assert.ok(await page.evaluate(()=>document.querySelector(".compare-head").getBoundingClientRect().bottom<=
    document.querySelector("#proof-photo").getBoundingClientRect().top),"The comparison label must leave all four photo edges clear");
  const {layout}=metrics, scale=initial.h/layout.height;
  const edge=layout.window[2].y*scale;
  const partial=Math.round(edge-(initial.center+initial.bottom*scale)/2);
  const outside=Math.round(edge-initial.center+metrics.windowHeight*scale*.015);
  assert.ok(partial>0 && outside>partial);
  const x=Math.round(initial.x+initial.w*(mobile ? .6 : .78)), y=Math.round(initial.y+initial.h*.21);
  const touch=mobile ? await page.context().newCDPSession(page) : null;
  const finger=(type,dy)=>touch.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchEnd"?[]:[{x,y:y+dy,id:1}]});
  const move=async dy=>{
    if (mobile) await finger("touchMove",dy);
    else await page.mouse.move(x,y+dy,{steps:3});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
  };
  const pin=page.locator('.edge-pin[data-edge="bottom"]');
  assert.equal(await pin.count(),0);
  if (mobile) await finger("touchStart",0);
  else { await page.mouse.move(x,y); await page.mouse.down(); }
  await move(partial);
  const rect=await page.locator("#poster").boundingBox();
  assert.ok(Math.abs(rect.height-initial.h)<.1 && Math.abs(rect.y-initial.y)<.1);
  const dot=await page.locator(".projected-mark").boundingBox();
  assert.ok(dot && Math.abs(dot.y+dot.height/2-(initial.y+initial.center+partial))<1.1);
  assert.equal(await pin.count(),1);
  assert.match(await page.innerText("#region-summary"),/拍框.*下边越界.*中心仍在画内/);
  assert.equal(await page.locator("#points .manual.outside").count(),0);
  if (mobile) assert.equal(await page.evaluate(()=>document.getAnimations().length),0);
  await move(outside);
  assert.equal(await page.locator(".projected-mark").count(),0);
  assert.equal(await page.locator("#points .manual.outside").count(),1);
  assert.equal(await pin.count(),1);
  await move(0);
  if (mobile) await finger("touchEnd",0); else await page.mouse.up();
  assert.equal(await page.locator(".projected-mark").count(),1);
  assert.equal(await page.locator("#points .manual.outside").count(),0);
  assert.equal(await page.locator(".edge-pin").count(),0);
  const shown=await download(page,"#export-poster","-poster.png");
  await click("#toggle-guides");
  assert.ok(await page.isHidden("#poster-layer"));
  const clean=await download(page,"#export-poster","-poster.png");
  assert.equal(clean.equals(shown),true,"Guide visibility cannot alter even one PNG byte");
  await click("#review-tab");
  const json=await download(page,"#export-review","-review.json");
  await verifyPair(new Blob([clean]),new Blob([json]));
  const record=JSON.parse(json);
  pending(record);
  assert.equal(record.pose.status,"idle");
  assert.equal(record.review.markers[0].inPoster,true);
  assert.equal(record.crop.regions[0].status,"inside");
  assert.ok(await page.isDisabled("#pass"));
});

test("MT02 one slider gesture is one revision, undo restores the original framing and keys do not leak across formats",
  {skip:configured ? "Local isolated snapshot counter" : false},async t=>{
  const page=await openStudio(t);
  const writes=[];
  page.on("request",req=>{
    if (req.url().endsWith("/snapshot") && req.method()==="POST") writes.push(req.postDataJSON());
  });
  const zoom=page.locator("#frame-zoom");
  const previous=await zoom.inputValue();
  const before=await zoom.boundingBox();
  const finished=page.waitForResponse(res=>res.url().endsWith("/snapshot")&&res.ok());
  await zoom.evaluate(el=>{
    for(let i=65;i<80;i++) {el.value=i; el.dispatchEvent(new Event("input",{bubbles:true}));}
    el.dispatchEvent(new Event("change",{bubbles:true}));
  });
  await finished;
  assert.equal(writes.length,1);
  assert.match(writes[0].label,/取景已改/);
  assert.deepEqual(await zoom.boundingBox(),before,"Undo visibility must not resize an active slider");
  assert.ok(await page.locator(".edge-pin").count()>0);
  await page.click("#undo-frame");
  assert.equal(await zoom.inputValue(),previous);
  assert.equal(await page.locator(".edge-pin").count(),0);
  const canvas=page.locator("#poster");
  const prior=await canvas.getAttribute("data-edition");
  await canvas.focus(); await canvas.press("+");
  assert.notEqual(await canvas.getAttribute("data-edition"),prior);
  const first=await canvas.getAttribute("data-edition");
  const photo=await page.locator("#photo-label").innerText();
  await page.evaluate(()=>{
    for (let i=0;i<6;i++) {
      document.querySelector('[data-format="portrait"]').click();
      document.querySelector('[data-format="landscape"]').click();
    }
  });
  assert.equal(await canvas.getAttribute("data-edition"),first);
  assert.equal(await page.locator("#photo-label").innerText(),photo);
  assert.equal(await canvas.getAttribute("data-format"),"landscape");
  assert.equal(await page.locator("#poster-guides").getAttribute("viewBox"),"0 0 "+posterFormats.landscape.width+" "+posterFormats.landscape.height);
  await page.waitForFunction(()=>document.querySelector("#workspace-status").textContent==="已保存到数据库");
  await page.reload();await page.waitForSelector("#export-poster:enabled");
  assert.equal(await canvas.getAttribute("data-edition"),first);
});

test("MT02 a long mobile caption does not expand the preview or hide a failed-analysis retry",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await page.fill("#event-title","本地演示网球决赛".repeat(14));
  for (const [width,height] of [[320,650],[390,844],[844,390],[768,1024]]) {
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(w=>{
      const panel=document.querySelector(".preview-panel"),rect=document.querySelector("#poster").getBoundingClientRect();
      return innerWidth===w && panel.scrollWidth<=panel.clientWidth+1 && rect.right<=w;
    },width));
  }
  await page.setViewportSize({width:390,height:844});
  assert.match(await page.innerText("#print-title"),/标题待修改/);
  await page.fill("#event-title","发球观察手记");
  await simulatedPose(page,[]);
  assert.match(await page.innerText("#critical"),/未检出人物/);
  assert.ok(await page.isDisabled("#pass"));
  await simulatedPose(page);
  assert.ok(await page.isHidden("#critical"));
  assert.equal(await page.locator(".projected-joint").count(),1);
  await page.uncheck("#show-joints");
  assert.equal(await page.locator(".projected-joint").count(),0);
});

test("MT02 portrait proof keeps full printable credit, title and crop warning together on a phone",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await page.setViewportSize({width:390,height:844});
  await testPhoto(page,"现场模拟.png");
  const title="永联双打邀请赛总决赛".repeat(3)+"回看";
  const credit="仅作本机对照".repeat(11)+"模拟禁止发布";
  await page.fill("#event-title",title);
  await page.fill("#upload-credit",credit);
  await page.tap('[data-format="portrait"]');
  await page.tap("#review-tab");
  await drawBounds(page,[.37,.36],[.63,.92]);
  await page.tap("#edit-tab");
  await page.locator("#frame-zoom").fill("96");
  await page.evaluate(()=>scrollTo(0,0));
  assert.match(await page.innerText("#region-summary"),/球拍.*越界/);
  assert.equal((await page.textContent("#print-credit")).replaceAll("\n",""),credit);
  assert.equal((await page.textContent("#print-title")).replaceAll("\n",""),title);
  for(const selector of ["#edit-credit","#print-title","#region-summary","#poster","#proof-photo"]){
    assert.ok(await page.locator(selector).evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.width>0 && r.top>=0 && r.bottom<=innerHeight+1 && r.right<=innerWidth && el.scrollWidth<=el.clientWidth+1;
    }),selector+" should be fully visible without horizontal scrolling");
  }
  const edition=await page.getAttribute("#poster","data-edition");
  await page.tap("#edit-credit");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"upload-credit");
  assert.equal(await page.getAttribute("#poster","data-edition"),edition);
  await page.setViewportSize({width:844,height:390});
  await page.evaluate(()=>scrollTo(0,0));
  assert.ok(await page.locator("#edit-credit").evaluate(el=>{
    const r=el.getBoundingClientRect();
    return r.width>0 && r.top>=0 && r.bottom<=innerHeight+1;
  }));
});

test("MT02 close-up samples the current raster, distinguishes metadata and protects without signing off",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await page.locator("#frame-zoom").fill("78");
  const canvas=page.locator("#poster");
  const edition=await canvas.getAttribute("data-edition");
  await page.tap("#open-detail");
  const dialog=page.getByRole("dialog",{name:"局部对照"});
  await dialog.waitFor();
  assert.match(await page.innerText("#lens-source"),/样片人工参考/);
  assert.match(await page.innerText("#lens-name"),/拍框/);
  assert.match(await page.innerText("#lens-state"),/部分出画.*中心在画内/);
  assert.match(await page.innerText("#lens-format"),/横版.*1500.*1000/);
  const pixels=await page.evaluate(()=>{
    const window=document.querySelector("#lens-output");
    const ctx=window.getContext("2d"), original=document.querySelector("#lens-original").getContext("2d");
    const at=(c,y)=>[...c.getImageData(300,y,1,1).data];
    return {center:at(ctx,195),below:at(ctx,389),photo:at(original,389)};
  });
  assert.equal(pixels.center[3],255);
  assert.equal(pixels.below[3],0,"The artwork ends before the reference crop ends");
  assert.equal(pixels.photo[3],255);
  await page.keyboard.press("ArrowRight");
  assert.doesNotMatch(await page.innerText("#lens-name"),/拍框/);
  await page.keyboard.press("ArrowLeft");
  assert.match(await page.innerText("#lens-name"),/拍框/);
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#open-detail").evaluate(b=>document.activeElement===b));
  assert.equal(await canvas.getAttribute("data-edition"),edition);
  await page.tap("#detail"); await page.tap("#lens-protect");
  await dialog.waitFor({state:"hidden"});
  assert.notEqual(await canvas.getAttribute("data-edition"),edition);
  assert.equal(await page.locator(".edge-pin").count(),0);
  assert.equal(await page.innerText("#analysis-state"),"未分析");
  const result=await review(page);
  pending(result);
  assert.ok(result.crop.regions.every(box=>box.clearancePx>=result.crop.insetPx-1e-6));
  assert.ok(await page.isDisabled("#pass"));
});

test("MT02 selection compares the same group, explains abstention and returns to a real edition without approving it",async t=>{
  const page=await openStudio(t);
  const edition=await page.getAttribute("#poster","data-edition");
  await page.click("#open-selection");
  await page.waitForSelector("#selection-export:enabled");
  const record=async()=>JSON.parse(await download(page,"#selection-export","-selection.json"));
  const live=await record();
  assert.equal(live.schema,"mt02-shortlist/v1");
  assert.equal(live.dual.key,"serve");
  assert.match(live.rights,/授权未知/);
  assert.equal(live.rows[0].views.landscape.frame.id,edition);
  assert.equal(live.rows[0].views.portrait.frame.initial,true);
  assert.match(live.rows[1].common.join(""),/缺脚/);
  await page.selectOption("#selection-group","demo");
  const demo=await record();
  assert.deepEqual([demo.single.key,demo.single.rework,demo.dual.key,demo.dual.rework],["A",1,"B",0]);
  await page.selectOption("#selection-strip","top");
  assert.match(await page.innerText("#selection-next"),/取消标题加留/);
  assert.equal((await record()).dual,null);
  await page.selectOption("#selection-strip","none");
  await page.selectOption("#selection-group","counter");
  assert.match(await page.innerText("#selection-next"),/横版用 A.*竖版用 C/);
  assert.equal(await page.getAttribute("#poster","data-edition"),edition);
  await page.selectOption("#selection-group","live");
  await page.locator('[data-key="serve"]').getByText("复核竖版").click();
  assert.equal(await page.getAttribute("#poster","data-format"),"portrait");
  const current=await review(page);
  pending(current);
  assert.equal(current.crop.regions[0].clearancePx,live.rows[0].views.portrait.targets[0].gaps[current.crop.regions[0].nearest]);
  await page.click('[data-format="landscape"]');
  assert.equal(await page.getAttribute("#poster","data-edition"),edition);
});

test("MT02 phone retains an imported candidate locally, keeps missing evidence out and exports no raw photos",async t=>{
  const page=await openStudio(t,entry,{mobile:true});
  await testPhoto(page,"选片样例.png");
  await page.fill("#upload-credit","本机模拟 · 不发布");
  await simulatedPose(page);
  await drawBounds(page,[.45,.48],[.58,.59]);
  await page.click("#open-selection");
  await page.waitForSelector("#selection-export:enabled");
  await page.selectOption("#selection-group","imports");
  assert.match(await page.innerText("#selection-dual"),/选片样例/);
  await page.getByText("留片再导入",{exact:true}).click();
  await page.keyboard.press("Escape");
  await coordinatePhoto(page,200,210);
  await page.click("#open-selection");
  await page.waitForSelector("#selection-export:enabled");
  const data=JSON.parse(await download(page,"#selection-export","-selection.json"));
  assert.deepEqual([data.group,data.total,data.evaluated],["imports",2,1]);
  assert.equal(data.dual.name,"选片样例.png");
  assert.equal(data.rows[0].rework,null);
  assert.match(data.rows[0].missing.join(""),/拍框/);
  assert.match(data.rows[0].common.join(""),/缺摄影署名/);
  assert.equal(data.rows[1].evidence.origin,"留片快照");
  assert.doesNotMatch(JSON.stringify(data),/data:image|fileRef|binding|blob:/);
  await page.getByText("移除留片",{exact:true}).click();
  assert.match(await page.innerText("#selection-dual"),/无可选片/);
  for (const width of [320,390,768]) {
    await page.setViewportSize({width,height:844});
    assert.ok(await page.locator("#selection-dialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
});

test("MT02 detail view offers a flagged joint with its model score and keeps manual points distinct",async t=>{
  const page=await openStudio(t);
  await simulatedPose(page,[{joints:[{name:"leftWrist",x:.35,y:.54,confidence:.32}]}]);
  await page.click("#open-detail");
  assert.equal(await page.innerText("#lens-name"),"左腕");
  assert.match(await page.innerText("#lens-source"),/模型.*32%.*低分/);
  assert.ok(await page.isHidden("#lens-protect"));
  await page.keyboard.press("Escape");
  await page.click("#proof-photo",{position:{x:80,y:80}});
  await page.click("#detail");
  assert.match(await page.innerText("#lens-source"),/人工单点/);
  await page.keyboard.press("Escape");
  await page.click("#bound-marker");
  await page.click("#open-detail");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#start-box").getAttribute("aria-pressed"),"true");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#start-box").getAttribute("aria-pressed"),"false");
});

test("MT02 channel proofs stay linked to the printed edition without inheriting authority", async t=>{
  const page=await openStudio(t,entry,{mobile:true,offlineWorkspace:true});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.tap("#open-channel");
  await page.waitForSelector("#channel-export:enabled");
  assert.match(await page.innerText("#channel-priority"),/未分析/);
  assert.match(await page.innerText("#channel-list"),/裁左/);
  assert.equal(await page.locator(".ch-paper").first().evaluate(e=>getComputedStyle(e).transitionDuration),"0s");
  await page.tap("#channel-pad");
  assert.match(await page.innerText("#channel-result"),/退回/);
  await page.selectOption("#channel-target","board");
  assert.match(await page.innerText("#channel-result"),/移/);
  await page.tap("#channel-reset");
  await page.tap("#channel-inspect");
  await page.tap("#channel-a");
  assert.match(await page.innerText("#channel-caption"),/署名.*裁左/);
  await page.keyboard.press("Escape");
  const files=unzipSync(await download(page,"#channel-export",".zip"));
  await verifyPair(new Blob([files["母版.png"]]),new Blob([files["审片记录.json"]]));
  const data=JSON.parse(strFromU8(files["渠道单.json"]));
  assert.equal(data.proof.after.hits,0);
  assert.ok(data.proof.before.hits>0);
  assert.ok(strFromU8(files["校样对照.html"]).includes(data.parent.editionId));
  await page.keyboard.press("Escape");
  await page.fill("#event-title","改稿后重核");
  await page.tap("#open-channel");
  await page.waitForSelector("#channel-export:enabled");
  await page.setInputFiles("#channel-file",{name:"渠道单.json",mimeType:"application/json",buffer:Buffer.from(files["渠道单.json"])});
  await page.waitForFunction(()=>document.querySelector("#channel-status").textContent.includes("已按当前"));
  assert.match(await page.innerText("#channel-change"),/母版已变.*标题/);
  assert.match(await page.innerText("#channel-parent"),/待人工审片/);
});
