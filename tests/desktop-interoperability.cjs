const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const {pathToFileURL} = require("node:url");
const {chromium} = require(process.env.STUDIO_PLAYWRIGHT || "playwright-core");

async function run() {
  const [port, deck, output, offline] = process.argv.slice(2);
  const endpoint = "http://127.0.0.1:" + port;
  let browser;
  for (let i=0; i<80 && !browser; i++) {
    try {browser=await chromium.connectOverCDP(endpoint,{timeout:1500});}
    catch {await new Promise(resolve=>setTimeout(resolve,200));}
  }
  assert.ok(browser, "Keye WebView2 did not open its test port");
  const context=browser.contexts()[0];
  const page=context.pages()[0] || await context.waitForEvent("page");
  await page.waitForURL(url=>url.hostname==="127.0.0.1" && url.search.includes("desktop"),{timeout:20000});
  const target=new URL(page.url());target.searchParams.set("deck",deck);
  await page.goto(target.href);
  await page.locator("#canvas").waitFor();
  const heading=page.getByLabel("页标题",{exact:true});
  const originalNotes=await page.evaluate(()=>slide().notes);
  const original=await heading.inputValue();
  const edited="桌面迁移互通 · 已保存";
  await heading.fill(edited);await heading.press("Tab");
  await page.waitForFunction(value=>slide().title===value,edited);
  await page.locator("#save").click();
  await page.locator("#undo").click();
  await page.waitForFunction(value=>slide().title===value,original);
  await page.locator("#redo").click();
  await page.waitForFunction(value=>slide().title===value,edited);
  await page.reload();await heading.waitFor();
  assert.equal(await page.evaluate(()=>slide().notes),originalNotes);
  assert.equal(await heading.inputValue(),edited);
  await page.screenshot({path:path.join(output,"desktop-edit.png")});
  const edge=await chromium.launch({channel:"msedge",headless:true});
  try {
    const offlineContext=await edge.newContext({offline:true});
    const screen=await offlineContext.newPage();
    const errors=[];screen.on("pageerror",e=>errors.push(e.message));
    await screen.goto(pathToFileURL(offline).href);
    const status=screen.locator("#controls");
    await screen.waitForFunction(()=>document.body.innerText.includes("1 / 2") || document.querySelector("#controls")?.textContent.includes("1 / 2"));
    await screen.keyboard.press("ArrowRight");
    await screen.waitForFunction(()=>document.querySelector("#controls")?.textContent.includes("2 / 2"));
    await screen.keyboard.press("ArrowLeft");
    await screen.waitForFunction(()=>document.querySelector("#controls")?.textContent.includes("1 / 2"));
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(output,"desktop-ui.json"),JSON.stringify({deck,edited,undo:true,redo:true,reloaded:true,offline_pages:2,offline_forward_back:true,errors},null,2));
  } finally {await edge.close();}
  process.exit(0);
}
run().catch(error=>{console.error(error);process.exit(1);});
