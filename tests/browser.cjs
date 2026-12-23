/* Run against an isolated Studio instance and two test deck IDs. */
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process"),
  { pathToFileURL } = require("node:url");
const { chromium } = require(
  process.env.STUDIO_PLAYWRIGHT || "playwright-core",
);
const [home, idsFile, output] = process.argv.slice(2);
if (!output) throw Error("Usage: node browser.cjs HOME IDS_JSON OUTPUT");
fs.mkdirSync(output, { recursive: true });
const ids = JSON.parse(fs.readFileSync(idsFile)),
  login = JSON.parse(fs.readFileSync(path.join(home, "session.json"))).url;
const server = new URL(login);
const origin = server.origin,
  token = new URLSearchParams(server.hash.slice(1)).get("access");
const headers = {
  Authorization: "Bearer " + token,
  "Content-Type": "application/json",
};
const state = async (id) =>
  (await fetch(origin + "/api/state/" + id, { headers })).json();
const mcp = (name, args) => {
  const req = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    },
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "studio_" + name, arguments: args },
    },
  ];
  const response = spawnSync(
    "python",
    [
      "-X",
      "utf8",
      path.resolve(__dirname, "../studio.py"),
      "--home",
      home,
      "mcp",
    ],
    {
      encoding: "utf8",
      input: req.map((r) => JSON.stringify(r)).join("\n") + "\n",
      maxBuffer: 60e6,
    },
  );
  if (response.status !== 0) throw Error(response.stderr);
  const res = JSON.parse(response.stdout.trim().split("\n").at(-1)).result;
  if (res.isError) throw Error(res.content[0].text);
  return res.content[0].type === "text"
    ? JSON.parse(res.content[0].text)
    : res.content[0];
};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(fn) {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await sleep(100);
  }
  throw Error("等待状态超时");
}
(async () => {
  const b = await chromium.launch({
    channel: process.env.STUDIO_BROWSER || "msedge",
    headless: true,
  });
  const errors = [],
    done = [];
  try {
    const ctx = await b.newContext({
      viewport: { width: 1450, height: 900 },
      acceptDownloads: true,
    });
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(e.message));
    const goto = async (id) => {
      await p.goto(origin + "/?deck=" + id + "#access=" + token);
      await p.locator("#canvas .layer").first().waitFor();
    };
    await goto(ids.demo);
    await p.screenshot({ path: path.join(output, "desktop.png") });
    const chosen = p.locator("#canvas [data-object=title]");
    const box = await chosen.boundingBox();
    await p.mouse.move(box.x + 30, box.y + 25);
    await p.mouse.down();
    await p.mouse.move(box.x + 55, box.y + 40, { steps: 4 });
    await p.mouse.up();
    await until(
      async () =>
        (await state(ids.demo)).deck.slides.p1.elements.title.x !== 53,
    );
    done.push("human pointer drag");
    const beforeInsert = (await state(ids.demo)).deck.slides.p1.order.length;
    await p.locator("#textTool").click();
    await p.locator("#textMenu:popover-open .insert-choice").filter({hasText:"文本框"}).click();
    await until(
      async () => (await state(ids.demo)).deck.slides.p1.order.length === beforeInsert + 1,
    );
    await p.waitForFunction(
      () => document.querySelector("#designBody h3")?.textContent === "文本框",
    );
    await p.click("#editContent");
    await p.locator("#objectText").fill("协同编辑演示");
    await p.locator("#objectText").press("Tab");
    await until(async () =>
      Object.values((await state(ids.demo)).deck.slides.p1.elements).some(
        (o) => o.text === "协同编辑演示",
      ),
    );
    await p.locator("#undo").click();
    await until(
      async () =>
        !Object.values((await state(ids.demo)).deck.slides.p1.elements).some(
          (o) => o.text === "协同编辑演示",
        ),
    );
    await p.locator("#redo").click();
    await until(async () =>
      Object.values((await state(ids.demo)).deck.slides.p1.elements).some(
        (o) => o.text === "协同编辑演示",
      ),
    );
    done.push("text edit, undo and redo");
    await p.locator("[data-inspector=layers]").click();
    await p
      .locator("#panelbody")
      .getByRole("button", { name: "标题", exact: true })
      .click();
    await p.click("#editContent");
    const localText = p.locator("#objectText");
    await localText.fill("老师未提交的标题");
    const base = (await state(ids.demo)).revision;
    mcp("edit", {
      id: ids.demo,
      command: {
        op: "edit",
        base,
        actor: "another agent",
        request: crypto.randomUUID(),
        edits: [
          {
            path: ["slides", "p1", "elements", "title", "text"],
            value: "另一位操作者的标题",
          },
        ],
      },
    });
    await p.waitForTimeout(1100);
    assert.equal(await localText.inputValue(), "老师未提交的标题");
    await localText.press("Tab");
    await p.getByRole("heading", { name: "编辑冲突" }).waitFor();
    await p.getByRole("button", { name: "保留当前内容" }).click();
    assert.equal(
      (await state(ids.demo)).deck.slides.p1.elements.title.text,
      "另一位操作者的标题",
    );
    done.push(
      "same-field conflict preserves focused human input until decision",
    );
    await goto(ids.physics);
    await p.getByRole("button", { name: /^第 11 页 / }).click();
    const arrowId = "s11-23",
      tableId = "s11-9";
    await p.locator("[data-inspector=layers]").click();
    const layers = p.locator("#panelbody");
    const target = layers.getByRole("button", {
      name: "Group 45",
      exact: true,
    });
    await target.click();
    await p.locator("#chatTab").click();
    await p
      .locator("#message")
      .fill(
        "红箭头向右移动 6 个单位。第一次点击显示红箭头，第二次显示右侧公式表。",
      );
    await p.getByRole("button", { name: "发送", exact:true }).click();
    const comments = mcp("feedback", { id: ids.physics }).feedback;
    const f = comments.at(-1);
    assert.deepEqual(f.context.selection, [arrowId]);
    assert.equal(f.context.slide, "p11");
    const data = mcp("inspect", { id: ids.physics, slide: "p11" });
    const old = data.slide.elements[arrowId].x;
    const table = data.slide.elements[tableId];
    const cells = data.slide.order.filter((id) => {
      const o = data.slide.elements[id];
      return (
        o.type === "formula" &&
        o.x + o.w / 2 >= table.x &&
        o.x + o.w / 2 <= table.x + table.w &&
        o.y + o.h / 2 >= table.y &&
        o.y + o.h / 2 <= table.y + table.h
      );
    });
    assert.ok(cells.length >= 4);
    const targetList = [arrowId, tableId, ...cells];
    const steps = [
      ...targetList.map((target) => ({
        target,
        effect: "appear",
        trigger: cells.includes(target) ? "with" : "click",
        duration: 0,
        delay: 0,
      })),
      ...data.slide.steps.filter((s) => !targetList.includes(s.target)),
    ];
    const cmd = {
      op: "edit",
      base: data.revision,
      request: crypto.randomUUID(),
      actor: "Codex MCP 验收",
      feedbackId: f.id,
      reply: "已移动红箭头并设置两次点击。",
      edits: [
        { path: ["slides", "p11", "elements", arrowId, "x"], value: old + 6 },
        { path: ["slides", "p11", "steps"], value: steps },
      ],
    };
    assert.equal(
      mcp("edit", { id: ids.physics, command: cmd }).revision,
      data.revision + 1,
    );
    await p.getByText(cmd.reply, { exact: true }).waitFor({ timeout: 10000 });
    assert.equal(
      (await state(ids.physics)).deck.slides.p11.elements[arrowId].x,
      old + 6,
    );
    await p.screenshot({ path: path.join(output, "collaboration.png") });
    done.push(
      "human selection → feedback → MCP agent atomic edit → live reply",
    );
    await p.locator("#present").click();
    const face = (k) => p.locator('#stage [data-object="' + k + '"] .visual');
    await until(
      async () =>
        !(await face(arrowId).isVisible()) &&
        !(await face(tableId).isVisible()),
    );
    await p.keyboard.press("ArrowRight");
    await until(() => face(arrowId).isVisible());
    assert.equal(await face(tableId).isVisible(), false);
    await p.keyboard.press("ArrowRight");
    await until(() => face(tableId).isVisible());
    for (const id of cells) assert.ok(await face(id).isVisible());
    await p.getByRole("button", { name: "展开放映控制" }).click();
    assert(await p.getByRole("button", { name: "保存截图" }).isVisible());
    assert.equal(await p.getByRole("button", { name: "反馈此刻" }).count(), 0);
    assert.equal(await p.getByRole("button", { name: "切换屏幕" }).count(), 0);
    await p.getByRole("button", { name: "退出", exact: true }).click();
    done.push("timing, click order and updated presentation controls");
    await p.locator("#export").click();
    const dl = p.waitForEvent("download");
    await p.getByRole("radio", { name: "同名 HTML" }).check();
    await p.getByRole("button", { name: "确认导出" }).click();
    const file = await dl;
    assert.equal(file.suggestedFilename(), "2.5 自由落体运动.html");
    const exported = path.resolve(output, file.suggestedFilename());
    await file.saveAs(exported);
    const reopened = mcp("import", { path: exported }).id;
    assert.deepEqual(
      (await state(reopened)).deck,
      (await state(ids.physics)).deck,
    );
    const oc = await b.newContext({ offline: true });
    const viewer = await oc.newPage();
    const remoteRequests = [];
    viewer.on("request", (r) => {
      if (/^https?:/i.test(r.url())) remoteRequests.push(r.url());
    });
    await viewer.goto(pathToFileURL(exported).href);
    await viewer.waitForSelector("#stage .layer");
    await viewer.keyboard.press("ArrowRight");
    await until(async () =>
      (await viewer.locator("#controls span").textContent()).includes("2 / 18"),
    );
    await viewer.keyboard.press("ArrowRight");
    await viewer.keyboard.press("ArrowRight");
    const video = viewer.locator("#stage video");
    await video.waitFor();
    const duration = await video.evaluate(
      (v) =>
        new Promise((ok, bad) => {
          v.onloadedmetadata = () => ok(v.duration);
          v.onerror = () => bad(Error("offline video"));
          v.load();
        }),
    );
    assert.ok(duration > 0);
    done.push("offline embedded video metadata");
    assert.deepEqual(remoteRequests, []);
    await oc.close();
    done.push("named standalone HTML, offline playback, reimport");
    await p.setViewportSize({ width: 412, height: 850 });
    await p.waitForTimeout(300);
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    await p.screenshot({ path: path.join(output, "mobile.png") });
    done.push("narrow viewport");
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(output, "browser-pass.json"),
      JSON.stringify({ done, errors, source: ids.physics, reopened }, null, 2),
    );
    console.log(done);
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
