/* Launch against a disposable workspace. Exercises real pointer input and page navigation. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(
  process.env.STUDIO_PLAYWRIGHT || "playwright-core",
);
const [home, out] = process.argv.slice(2);
const url = new URL(
  JSON.parse(fs.readFileSync(path.join(home, "session.json"))).url,
);
const headers = {
  Authorization:
    "Bearer " + new URLSearchParams(url.hash.slice(1)).get("access"),
  "Content-Type": "application/json",
};
async function call(route, body) {
  const r = await fetch(url.origin + route, {
    headers,
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.ok(r.ok, await r.clone().text());
  return r.json();
}
(async () => {
  const { id } = await call("/api/create", { title: "交互回归" });
  const page = (await call("/api/state/" + id)).deck.slides.p1;
  const rect = {
    type: "rect",
    name: "源对象",
    text: "",
    x: 100,
    y: 70,
    w: 80,
    h: 50,
    rotation: 0,
    size: 18,
    color: "#123456",
    fill: "#366252",
    align: "left",
    bold: false,
    font: "system-ui",
  };
  await call("/api/edit/" + id, {
    op: "edit",
    request: crypto.randomUUID(),
    base: 0,
    edits: [
      { path: ["slides", "p1", "elements", "a"], value: rect },
      {
        path: ["slides", "p1", "elements", "b"],
        value: { ...rect, name: "目标", x: 400, y: 180 },
      },
      { path: ["slides", "p1", "order"], value: ["a", "b"] },
      { path: ["slides", "p2"], value: page },
      { path: ["order"], value: ["p1", "p2"] },
    ],
  });
  const b = await chromium.launch({ channel: "msedge" });
  try {
    const p = await b.newPage({
      viewport: { width: 1440, height: 920 },
      reducedMotion: "reduce",
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    url.searchParams.set("deck", id);
    await p.goto(url.href);
    await p.locator("#canvas [data-object=a]").waitFor();
    const first = p.getByRole("button", { name: /^第 1 页 / });
    const initialNode = await p
      .locator("#canvas [data-object=a]")
      .elementHandle();
    const initialThumb = await first.elementHandle();
    await first.focus();
    await p.keyboard.press("End");
    assert.equal(
      await p
        .getByRole("button", { name: /^第 2 页 / })
        .getAttribute("aria-current"),
      "page",
    );
    await p.keyboard.press("Home");
    await p.locator("#canvas [data-object=a]").waitFor();
    assert.ok(
      await initialNode.evaluate(
        (n) => n === document.querySelector("#canvas [data-object=a]"),
      ),
    );
    assert.ok(
      await initialThumb.evaluate(
        (n) => n === document.querySelector("#thumbs button"),
      ),
    );
    assert.equal(await p.locator("#compare, #focusCanvas").count(), 0);
    assert.equal(await p.locator(".panel").isVisible(), true);
    await p.keyboard.press("Escape");
    assert.equal(await p.locator(".panel").isVisible(), true);
    assert.equal(await p.locator(".rail").isVisible(), true);
    async function move(dest, snapping, lateAlt = false) {
      await p.waitForFunction(() => {
        const canvas = document.querySelector("#canvas");
        const holder = document.querySelector("#holder");
        const fitted = Math.min(holder.clientWidth / canvas.offsetWidth, holder.clientHeight / canvas.offsetHeight);
        return Math.abs(canvas.getBoundingClientRect().width / canvas.offsetWidth - fitted) < 0.001;
      });
      const node = p.locator("#canvas [data-object=a]"),
        bbox = await node.boundingBox(),
        c = await p.locator("#canvas").boundingBox(),
        sx = c.width / 960;
      const cx = bbox.x + bbox.width / 2,
        cy = bbox.y + bbox.height / 2;
      const tx = c.x + (dest + 40) * sx;
      await p.mouse.move(cx, cy);
      await p.mouse.down();
      if (lateAlt) await p.keyboard.down("Alt");
      await p.mouse.move(tx, cy, { steps: 8 });
      if (snapping) await p.locator(".guide-x").waitFor();
      else await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const shown = await p.locator(".guide-x").isVisible();
      await p.mouse.up();
      if (lateAlt) await p.keyboard.up("Alt");
      return shown;
    }
    assert.equal(await move(402, true, true), true);
    await p.waitForFunction(
      () =>
        parseFloat(
          document.querySelector('#canvas [data-object="a"]').style.left,
        ) === 400,
    );
    await p.locator("#settings").click();
    const snap = p.locator("#prefAutoSnap");
    assert(await snap.isChecked());
    await snap.uncheck();
    await p.waitForFunction(()=>workspaceOptions.autoSnap === false && !document.getElementById("prefAutoSnap").disabled);
    await p.keyboard.press("Escape");
    assert.equal(await move(402, false), false);
    await p.waitForFunction(
      () =>
        parseFloat(
          document.querySelector('#canvas [data-object="a"]').style.left,
        ) === 402,
    );
    assert.equal(
      (await call("/api/state/" + id)).deck.slides.p1.elements.a.x,
      402,
    );
    // Navigation only. shared-draft.cjs covers real pairing and delivery.
    await p.waitForFunction(() => SessionDock.ready);
    await p.evaluate(() => {
      Object.defineProperty(SessionDock, "canChat", { get: () => true });
      renderDock(true);
    });
    await p.click("#chatTab");
    const message = p.locator("#message");
    await message.fill("保留本页草稿");
    await p.locator("[data-inspector=layers]").click();
    await p.locator("#panelbody [data-object-id=a]").click();
    await p.locator("[data-inspector=time]").click();
    assert.equal(await message.inputValue(), "保留本页草稿");
    await p.getByRole("button", { name: /^第 2 页 / }).click();
    assert.equal(await message.inputValue(), "保留本页草稿");
    await first.click();
    assert.equal(await message.inputValue(), "保留本页草稿");
    assert(await p.locator("#designBody input[aria-label=页标题]").isVisible());
    assert(await p.locator("[data-inspector=time].on").isVisible());
    await p.locator("#chatTab").click();
    await p.getByLabel("页标题", { exact: true }).fill("课件库保存测试");
    await p.keyboard.press("Control+s");
    await p.getByText("已保存到幻灯片库", { exact: true }).waitFor();
    assert.equal((await call("/api/state/" + id)).deck.slides.p1.title, "课件库保存测试");
    const before = await p.locator("#holder").boundingBox();
    assert.equal(await p.locator("#dockGrip, #dockToggle").count(),0);
    await p.locator("[data-inspector=layers]").click();
    await p.locator("#chatTab").click();
    assert.deepEqual(await p.locator("#holder").boundingBox(),before);
    assert.equal(await message.inputValue(), "保留本页草稿");
    await p.setViewportSize({ width: 412, height: 850 });
    await p.locator("#inspectorToggle").click();
    await p.locator("[data-inspector=layers]").click();
    assert.ok(await p.locator("#panelbody [data-object-id=a]").isVisible());
    await p.keyboard.press("Escape");
    assert.equal(await p.locator("#inspector").isVisible(), false);
    assert.equal(await p.locator("#compare, #focusCanvas").count(), 0);
    await p.screenshot({ path: path.join(out, "tools-mobile.png") });
    assert.equal(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS keyboard rail, toolbar/Escape, edge snapping, snap preference, committed drop, reduced motion, mobile width",
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
