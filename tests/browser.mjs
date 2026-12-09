// npm run test:browser uses the built index.html. TEST_URL can point to a
// published Pages project (including its subpath). CHROME_PATH overrides Chrome.
import { unzipSync, strFromU8 } from "fflate";
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { createStudioServer } from "../server.mjs";

let server, browser, entry, testDatabase;
const localChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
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
    executablePath: process.env.CHROME_PATH || (existsSync(localChrome) ? localChrome : undefined),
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
  assert.equal(await page.locator("#upload-credit").inputValue(), "");
  const before = await poster(page);
  await page.locator("#review-tab").tap();
  await page.locator("#pass").tap();
  assert.equal((await review(page)).review.confirmed, true);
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
  const photo = page.locator("#proof-photo"), box = await photo.boundingBox();
  await photo.tap({ position: { x: box.width * 0.42, y: box.height * 0.64 } });
  await page.locator("#marker-note").fill("核对球拍边缘");
  await page.locator("#review-comment").fill("已复核本张照片");
  await page.locator("#pass").tap();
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
  assert.ok(Math.abs(mark.x - 0.42) < 0.02 && Math.abs(mark.y - 0.64) < 0.02);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && innerWidth === 375));

  await page.locator("#marker-note").fill("重新核对拍框");
  pending(await review(page));
  await page.locator("#pass").tap();
  await page.locator("#edit-tab").tap();
  await page.locator("#event-title").fill("更改后的赛事标题");
  pending(await review(page));
  await page.locator("#photo-upload").setInputFiles({ ...file, name: "second-licensed-serve.jpg" });
  await page.waitForFunction(() => document.querySelector("#photo-label").textContent.includes("second-licensed-serve.jpg"));
  assert.equal(await page.locator("#upload-credit").inputValue(), "");
  const fresh = await review(page);
  pending(fresh);
  assert.deepEqual(fresh.review.markers, []);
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
});

test("framing keeps preview, exported PNG, original coordinates and review coverage in sync", async t => {
  const page = await openStudio(t);
  assert.equal(await page.locator("#verdict-badge").count(), 1);
  const original = await review(page);
  const photo = page.locator("#proof-photo");
  await photo.click({position:{x:3,y:3}});
  await page.click("#pass");
  const before = await review(page);
  assert.ok(before.review.confirmed);
  assert.equal(await page.locator("#verdict-badge").innerText(), "人工已确认");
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
      path:new URL("./tennis-store-fixture.mjs", import.meta.url).pathname, contentType:"text/javascript",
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
  await page.click('[data-kind="limb"]');
  await page.locator("#proof-photo").press("Enter");
  await page.fill("#marker-note", "检查手腕");
  await page.fill("#review-comment", "已核对原片和取景");
  await page.click("#pass");
  const prior = await review(page);
  const versions = await page.evaluate(() => fixture.versions);
  assert.match(versions.at(-1).label, /人工已确认.*双打/);
  assert.deepEqual(versions.at(-1).state.photo.file, {id:"1", name:"双打.png", size:bytes.length, type:"image/png"});
  assert.deepEqual(await page.evaluate(() => fixture.files["1"]), bytes);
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
  await page.click("#history-toggle");
  await page.selectOption("#history-list", String(passedVersion));
  await page.click("#open-revision");
  await page.getByRole("button", {name:"设为当前版本"}).waitFor();
  assert.deepEqual(await review(page), prior);
  assert.equal(await page.evaluate(() => fixture.versions.length), versions.length + 1);
  await page.click("#save-current");
  await reloadStudio(page);
  assert.deepEqual(await review(page), prior);
  await page.fill("#marker-note", "复核");
  assert.equal((await review(page)).review.decision, "pending");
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
  await page.click("#review-tab");
  await page.locator("#proof-photo").press("Enter");
  await page.fill("#marker-note", "持拍手");
  await page.fill("#review-comment", "可以发布");
  await page.click("#pass");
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
  await page.click("#pass");
  const record = await review(page);
  assert.equal(record.review.confirmed, true);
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
  await page.click("#pass");
  const horizontal = await review(page);
  assert.equal(horizontal.review.confirmed, true);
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
  await page.click("#pass");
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
  await page.click("#pass");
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
  await page.locator("#pass").click();
  await check("人工审定稿","pass");
  await page.locator("#edit-tab").click();
  await page.locator("#event-title").fill("双打决赛");
  await check("审片稿","pending");
});
