/* Verify loopback authorization, range serving and opt-in model loop using a local fixture provider. */
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  http = require("node:http");
const { chromium } = require(
  process.env.STUDIO_PLAYWRIGHT || "playwright-core",
);
const [home, idsPath, out] = process.argv.slice(2),
  ids = JSON.parse(fs.readFileSync(idsPath)),
  session = new URL(JSON.parse(fs.readFileSync(home + "/session.json")).url);
const origin = session.origin,
  headers = {
    Authorization:
      "Bearer " + new URLSearchParams(session.hash.slice(1)).get("access"),
    "Content-Type": "application/json",
  };
const call = async (url, body) => {
  const r = await fetch(origin + url, {
    headers,
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw Error(await r.text());
  return r.json();
};
(async () => {
  const errors = [],
    messages = [];
  assert.equal((await fetch(origin + "/api/library")).status, 401);
  const denied = await fetch(origin + "/api/create", {
    method: "POST",
    headers: { ...headers, Origin: "https://unrelated.invalid" },
    body: '{"title":"forbidden"}',
  });
  assert.equal(denied.status, 400);
  const state = await call("/api/state/" + ids.physics),
    page = state.deck.slides.p4,
    video = Object.values(page.elements).find((o) => o.type === "video");
  const response = await fetch(origin + "/asset/" + video.asset, {
    headers: { ...headers, Range: "bytes=0-31" },
  });
  assert.equal(response.status, 206);
  assert.equal((await response.arrayBuffer()).byteLength, 32);
  const mock = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const ask = JSON.parse(JSON.parse(body).messages[1].content);
    messages.push(ask.instruction);
    const reply = {
      edits: [
        {
          path: ["slides", ask.context.slide, "title"],
          value: "模型协作已核验",
        },
      ],
      reply: "已按要求修改本页标题。",
    };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(reply) } }],
      }),
    );
  });
  await new Promise((ok) => mock.listen(0, "127.0.0.1", ok));
  const b = await chromium.launch({ channel: "msedge" });
  try {
    const p = await b.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    const u = new URL(session);
    u.searchParams.set("deck", ids.demo);
    await p.goto(u.href);
    await p.waitForSelector("#canvas .layer");
    await p.locator("#agentTab").click();
    await p.getByRole("button", { name: "连接模型",exact:true }).click();
    await p.getByRole("button", { name: "连接 API",exact:true }).click();
    const ins = p.locator("#dialogbody input");
    await ins.nth(0).fill("http://127.0.0.1:" + mock.address().port + "/v1");
    await ins.nth(1).fill("local-contract-test");
    await p.getByRole("button", { name: "启用模型" }).click();
    await p
      .locator('#connectAgent[title="API · local-contract-test"]')
      .waitFor();
    await p.locator("#message").fill("把当前页名改为模型协作已核验");
    await p.getByRole("button", { name: "发送", exact:true }).click();
    await p
      .getByText("已按要求修改本页标题。", { exact: true })
      .waitFor({ timeout: 15000 });
    const s = await call("/api/state/" + ids.demo);
    assert.equal(s.deck.slides.p1.title, "模型协作已核验");
    assert.deepEqual(messages, ["把当前页名改为模型协作已核验"]);
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      out + "/model-contract.json",
      JSON.stringify(
        {
          scope: ids.demo,
          messages,
          provider: "loopback fixture",
          mediaRange: 206,
          errors,
        },
        null,
        2,
      ),
    );
    console.log(
      "PASS: scope, GUI configuration, reply, range and access checks",
    );
  } finally {
    await call("/api/agent", { enabled: false });
    await b.close();
    mock.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
