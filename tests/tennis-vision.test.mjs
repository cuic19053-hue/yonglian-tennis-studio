import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import test from "node:test";
import { handleTennisReview } from "../tennis-vision.mjs";

const blank = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAAAAADmVT4XAAAAiklEQVR4nO2SQREAIACDcP07awweQoFxx87FZfI+CawEdEKZJUAJZJYAJZBZApRAZglQApklQAlklgAlkFkClEBmCVACmSVACWSWACWQWQKUQGYJUAKZJUAJZJYAJZBZApRAZglQApklQAlklgAlkFkClEBmCVACmSVACWSWACWQWQKUQGYJ8HuCB8ShAf+yBNvsAAAAAElFTkSuQmCC",
  "base64",
);

test("local MT02 image review", async t => {
  const server = createServer(handleTennisReview);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = origin + "/api/tennis-review";
  const headers = { "Content-Type": "image/png", Origin: origin };
  const post = (body, overrides) => fetch(url, { method: "POST", headers: { ...headers, ...overrides }, body });
  async function expectError(response, status) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(typeof (await response.json()).error, "string");
  }

  await t.test("checks the request before starting recognition", async () => {
    const method = await fetch(url);
    assert.equal(method.headers.get("allow"), "POST");
    await expectError(method, 405);
    await expectError(await post(blank, { Origin: "null" }), 403);
    await expectError(await post(blank, { Origin: origin.replace("http:", "https:") }), 403);
    await expectError(await post(blank, { "Sec-Fetch-Site": "cross-site" }), 403);
    await expectError(await post(blank, { "Content-Encoding": "gzip" }), 415);
    await expectError(await post(blank, { "Content-Type": "application/json" }), 415);

    const req = request(url, { method: "POST", headers: { ...headers, "Content-Length": 8 * 1024 * 1024 + 1 } });
    const response = once(req, "response");
    req.end();
    const [res] = await response;
    assert.equal(res.statusCode, 413);
    res.resume();
  });

  if (process.platform !== "darwin") {
    await expectError(await post(blank), 503);
    return;
  }
  await t.test("bounds simultaneous uploads and validates actual bytes", async () => {
    const admitted = once(server, "request");
    const req = request(url, { method: "POST", headers });
    const response = once(req, "response");
    req.write("invalid");
    await admitted;
    try {
      await expectError(await post(blank), 429);
    } finally {
      req.end();
    }
    const [res] = await response;
    assert.equal(res.statusCode, 415);
    res.resume();
    await expectError(await post(blank.subarray(0, 8)), 422);
    await expectError(await post(Buffer.alloc(0)), 400);
  });

  await t.test("recognizes a tennis player and distinguishes a blank image", async () => {
    const photo = await readFile(new URL("../src/assets/tennis-gulbis-serve.jpg", import.meta.url));
    const detected = await post(photo, { "Content-Type": "image/jpeg" });
    assert.equal(detected.status, 200);
    const { people } = await detected.json();
    assert.ok(people.length);
    const joints = people[0].joints;
    assert.ok(joints.find(j => j.name === "nose").y < joints.find(j => j.name === "leftAnkle").y);
    assert.ok(joints.some(j => j.name === "leftWrist"));
    for (const { x, y, confidence } of joints)
      for (const value of [x, y, confidence]) assert.ok(value >= 0 && value <= 1);
    const empty = await post(blank);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { people: [] });
  });
});
