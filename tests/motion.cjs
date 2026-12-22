/* Exercise a disposable Studio instance, its catalog, and a two-slide exported lab. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require(
  process.env.STUDIO_PLAYWRIGHT || "playwright-core",
);
const [home, id, html, out] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const errors = [],
    requests = [];
  try {
    const ctx = await browser.newContext({
      offline: true,
      viewport: { width: 1200, height: 760 },
    });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/^https?:/.test(r.url())) requests.push(r.url());
    });
    await page.goto(pathToFileURL(path.resolve(html)).href);
    const lab = page.frameLocator("#stage iframe");
    // Chromium reports child-frame locator bounds in unscaled CSS pixels.
    // Project a point through the actual slide transform for trusted pointer input.
    async function pointInFrame(selector, fx = 0.5, fy = 0.5) {
      const local = await lab.locator(selector).evaluate(
        (e, { fx, fy }) => {
          const r = e.getBoundingClientRect();
          return [
            (r.left + fx * r.width) / innerWidth,
            (r.top + fy * r.height) / innerHeight,
          ];
        },
        { fx, fy },
      );
      const outer = await page.locator("#stage iframe").boundingBox();
      return [
        outer.x + local[0] * outer.width,
        outer.y + local[1] * outer.height,
      ];
    }
    async function clickInside(selector) {
      await page.mouse.click(...(await pointInFrame(selector)));
    }
    const setAngle = async (value) =>
      lab.locator("#angle").evaluate((e, v) => {
        e.value = v;
        e.dispatchEvent(new Event("input"));
      }, String(value));
    await setAngle(30);
    assert.match(await lab.locator("#readout").innerText(), /19\.5°/);
    await lab.locator("#medium").selectOption("glass-air");
    await setAngle(41.8);
    assert.doesNotMatch(await lab.locator("#readout").innerText(), /全反射/);
    await setAngle(41.9);
    assert.match(await lab.locator("#readout").innerText(), /全反射/);
    await page.getByRole("button", { name: "展开放映控制" }).click();
    assert.match(await page.locator("#controls span").innerText(), /^1 \/ 2/);
    await page.locator(".show-side-right").getByRole("button",{name:"下一步",exact:true}).click();
    await page.waitForTimeout(200);
    const source = await lab.locator("#incoming").getAttribute("d");
    await page.waitForTimeout(180);
    assert.notEqual(await lab.locator("#incoming").getAttribute("d"), source);
    await page.locator(".show-side-right").getByRole("button",{name:"下一步",exact:true}).click();
    await page.waitForTimeout(60);
    const paused = await lab.locator("#incoming").getAttribute("d");
    await page.waitForTimeout(150);
    assert.equal(await lab.locator("#incoming").getAttribute("d"), paused);
    assert.equal(await lab.locator("#angle").inputValue(), "41.9");
    await clickInside("#reset");
    assert.equal(await lab.locator("#angle").inputValue(), "35");
    await page.screenshot({ path: path.join(out, "refraction.png") });
    const componentFrame = await page.locator("#stage iframe").elementHandle();
    const frame = await componentFrame.contentFrame();
    assert.ok(frame, "refraction component frame is attached");
    await Promise.all([
      page.waitForEvent("framedetached", { predicate: detached => detached === frame }),
      page.locator(".show-side-right").getByRole("button",{name:"下一步",exact:true}).click(),
    ]);
    assert.ok(frame.isDetached());
    await lab.locator("#globe").waitFor();
    await clickInside("#spin");
    await page.waitForTimeout(250);
    await clickInside("#spin");
    assert.doesNotMatch(await lab.locator("#longitude").innerText(), /旋转 0°/);
    const globe = lab.locator("#globe"),
      signature = () => globe.evaluate((c) => c.toDataURL());
    const before = await signature();
    await page.mouse.move(...(await pointInFrame("#globe")));
    await page.mouse.down();
    await page.mouse.move(...(await pointInFrame("#globe", 0.8, 0.46)), {
      steps: 8,
    });
    await page.mouse.up();
    assert.notEqual(await signature(), before);
    await clickInside("#light");
    const unlit = await signature();
    await clickInside("#light");
    assert.notEqual(await signature(), unlit);
    await page.screenshot({ path: path.join(out, "earth.png") });
    assert.deepEqual(requests, []);
    await ctx.close();
    const ui = await browser.newPage({
      viewport: { width: 1440, height: 920 },
    });
    ui.on("pageerror", (e) => errors.push(e.message));
    const url = new URL(
      JSON.parse(fs.readFileSync(path.join(home, "session.json"))).url,
    );
    url.searchParams.set("deck", id);
    await ui.goto(url.href);
    await ui.locator("#canvas [data-object=lab] .visual").waitFor();
    const coverage = await ui.evaluate(() => {
      const target = document.createElement("div");
      document.body.append(target);
      const box = { w: 960, h: 540 };
      function validate(frames) {
        if (frames.length < 2) throw Error("Empty frames");
        const a = target.animate(frames, { duration: 2000 });
        a.pause();
        a.currentTime = 1000;
        const n = a.effect.getKeyframes().length;
        a.cancel();
        return n;
      }
      const rows = [];
      for (const [key, s] of Object.entries(StudioCatalog.effects)) {
        if (s.group === "media") {
          rows.push({ key, kind: "media command" });
          continue;
        }
        const frames = StudioMotion.frames({ effect: key }, box);
        rows.push({ key, frames: validate(frames) });
      }
      const paths = StudioMotion.frames({ effect: "path-PathRight" }, box);
      if (parseFloat(paths.at(-1).translate) !== 240)
        throw Error("Wrong path scale");
      for (const key of Object.keys(StudioCatalog.transitions))
        rows.push({ key, frames: validate(StudioMotion.transition(key, box)) });
      target.remove();
      return rows;
    });
    const granular = await ui.evaluate(async () => {
      const source=S.deck.slides.p1.elements.title;
      const make=(text,x)=>({title:"test",background:"#ffffff",order:["label"],elements:{label:{...source,name:"anchor",x,text}},steps:[],transition:"none"});
      const a=make("光路传播",20), b=make("光路演示",160);
      b.transitionDuration=0.65;
      const host=document.createElement("div"), controls=document.createElement("nav");
      document.body.append(host,controls);
      const result=[];
      for(const key of ["page-MorphByObject","page-MorphByWord","page-MorphByChar"]){
        b.transition=key;
        const stop=Classpage.play({width:960,height:540,order:["a","b"],slides:{a,b}},()=>"",host,controls);
        controls.querySelectorAll("button")[1].click();
        const layer=host.querySelector("[data-object=label]");
        const animations=key.endsWith("Object")?layer.getAnimations().length:host.querySelectorAll(".slide-canvas > span").length;
        if(!animations)throw Error("Missing morph "+key);
        result.push([key,animations]);stop();
      }
      const canvas=document.createElement("div");host.append(canvas);
      Classpage.mount(canvas,{width:960,height:540},a,()=>"",true);
      a.steps=[{target:"label",effect:"in-Fade",unit:"char",duration:.15,delay:0,trigger:"with"}];
      const stop=Classpage.animate(canvas,a,0);await new Promise(r=>setTimeout(r,30));
      const chars=canvas.querySelectorAll(".visual span").length;
      if(chars!==4)throw Error("Expected four text units");
      await new Promise(r=>setTimeout(r,250));stop();
      if(canvas.querySelector(".visual").textContent!=="光路传播")throw Error("Text was not restored");
      host.remove();controls.remove();return {morph:result,chars};
    });

    assert.equal(await ui.locator("iframe").count(), 0);
    await ui.locator("#canvas [data-object=title]").click();
    await ui.locator("[data-inspector=time]").click();
    const iconCoverage = await ui.evaluate(() => Object.keys(effects).map(key => {
      const icon = MotionArt.icon(key);
      return icon.getAttribute("data-family") && icon.querySelector("path") ? key : null;
    }));
    assert.ok(iconCoverage.every(Boolean), "every supported step has an icon");
    const initialSteps = await ui.locator("#panelbody .step").count();
    await ui.getByRole("button", { name: "＋ 添加效果" }).click();
    await ui.keyboard.press("Escape");
    assert.equal(await ui.locator("#panelbody .step").count(), initialSteps);
    await ui.getByRole("button", { name: "＋ 添加效果" }).click();
    await ui.locator('.motion-tile[data-effect="in-Fade"]').click();
    const row = ui.locator("#panelbody .step").last();
    await row.locator(".step-pick").filter({ hasText: "淡入" }).waitFor();
    await row.locator(".step-options").click();
    await ui.locator("#dialog").getByRole("button", { name: "更换效果" }).click();
    await ui.locator('.motion-filters [data-group="path"]').click();
    await ui.locator('.motion-tile[data-effect="trace-arc"]').click();
    await ui.getByRole("button", { name: "预览效果" }).click();
    await ui.locator(".effect-preview .layer").waitFor();
    await ui.screenshot({ path: path.join(out, "effect-panel.png") });
    await ui.getByRole("button", { name: "应用", exact: true }).click();
    await row.locator(".step-pick").filter({ hasText: "抛物线" }).waitFor();
    const rows = ui.locator("#panelbody .step");
    await rows.last().dragTo(rows.first());
    await rows.first().locator(".step-pick").filter({ hasText: "抛物线" }).waitFor();
    await ui.locator("#present").click();
    await ui.frameLocator("#stage iframe").locator("#angle").waitFor();
    await ui.getByRole("button", { name: "展开放映控制" }).click();
    await ui.getByRole("button", { name: "退出", exact: true }).click();
    assert.equal(await ui.locator("iframe").count(), 0);
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(out, "motion-pass.json"),
      JSON.stringify(
        {
          coverage,
          granular,
          offlineHttpRequests: requests,
          errors,
          verified: [
            "Snell 30° → 19.5°",
            "critical 41.8/41.9",
            "timeline play/pause and state",
            "iframe disposal",
            "3D rotation and daylight",
            "preview, save, drag order",
            "all catalogued keyframes accepted",
          ],
        },
        null,
        2,
      ),
    );
    console.log(
      "Passed",
      coverage.length,
      "catalog entries, interactive offline and editor flows.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
