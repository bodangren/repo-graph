// Review C Phase 3: how visible is the search highlight at 5k nodes? (screenshot only)
// Usage: bun page-test6.ts <scratch-root> <html-file> <query>
import { launch, killChrome, Page, RECORDER } from "./cdp";

const S = process.argv[2]!;
const file = process.argv[3]!;
const query = process.argv[4]!;
const port = 9300 + Math.floor(Math.random() * 400);
const chrome = await launch(S, port, 1280, 800);
try {
  const page = await Page.open(chrome);
  await page.viewport(1280, 800);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  await page.navigate("file://" + file);
  await page.eval(`(function(){var s=document.getElementById('rg-search');s.focus();s.value=${JSON.stringify(query)};s.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const rings = (await page.eval<any>("window.__summary(0)")).rings.length;
  console.log(`query ${JSON.stringify(query)}: ringed nodes=${rings}; search box text=${JSON.stringify(await page.eval("document.getElementById('rg-search').value"))}; any count or status text in the panels: details=${JSON.stringify(await page.eval("document.getElementById('rg-details').textContent"))}`);
  await page.screenshot(`${S}/out/shot-search-${file.split("/").pop()}-${query}.png`);
} finally {
  killChrome(chrome);
}
process.exit(0);
