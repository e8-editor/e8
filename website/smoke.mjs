// Checks the website's E8 starts and runs commands, in a headless Chromium,
// before the website workflow deploys it: E8 in a browser once panicked on
// start (std::env::vars_os on WebAssembly) for a week of releases, which
// building it could not show.
//
//   node website/smoke.mjs [URL]    (default http://localhost:8009/)
//
// with the site served as Pages serves it, by
// `crates/e8-web/serve.py 8009 --dir _site --no-isolation`, and Playwright
// installed. Fails if the page or its worker logs an error, if the editor
// does not show welcome.org, or if M-: does not find the commands the page
// should have: Org's export, Babel, the LaTeX backend and the site's ports.

import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:8009/";
const START = 120_000;
const COMMAND = 30_000;

// WebGL 2, which egui draws with, from Chromium's software renderer, as a
// headless browser has no GPU.
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const errors = [];
const note = (where, text) => errors.push(`${where}: ${text}`);
page.on("console", (m) => m.type() === "error" && note("console", m.text()));
page.on("pageerror", (e) => note("page", String(e)));
// The editor runs on a worker, whose panics and traps do not reach the page's events.
page.on("worker", (worker) => {
  worker.on("console", (m) => m.type() === "error" && note("worker console", m.text()));
});

/** What the editor shows, as text, or "" until it has drawn; the page reloads once for its service worker. */
async function screen() {
  try {
    return await page.evaluate(async () => (await import("./pkg/e8_web.js")).screen_text());
  } catch {
    return "";
  }
}

/** Waits for the screen to satisfy `ok`, failing on an error logged meanwhile or after `ms`. */
async function waitFor(what, ok, ms) {
  const until = Date.now() + ms;
  for (;;) {
    if (errors.length) fail(`errors while waiting for ${what}`);
    const text = await screen();
    if (ok(text)) return text;
    if (Date.now() > until) fail(`no ${what} after ${ms / 1000} s`, text);
    await page.waitForTimeout(500);
  }
}

function fail(why, text) {
  console.error(`E8's page failed: ${why}`);
  for (const e of errors) console.error(`  ${e}`);
  if (text !== undefined) console.error(`What the editor showed:\n${text || "(nothing: it never drew)"}`);
  process.exit(1);
}

await page.goto(`${url}?fresh`);
await waitFor("welcome.org", (t) => t.includes("--- welcome.org") && t.includes("E8 in your browser"), START);
console.log("E8 started and shows welcome.org");

// M-: with an expression whose value lists what should be defined.
const wanted = ["org-export-dispatch", "org-babel-execute-src-block", "org-babel-execute:python", "org-latex-export-as-latex", "vertico-mode"];
const expression = `JSON.stringify(${JSON.stringify(wanted)}.map((f) => e8.fboundp(f)))`;
await page.evaluate(async (expression) => {
  const e8 = await import("./pkg/e8_web.js");
  e8.send_key(":", false, true);
  e8.send_text(expression);
  e8.send_key("Enter", false, false);
}, expression);
const answer = JSON.stringify(JSON.stringify(wanted.map(() => true)));
await waitFor(`M-: answering ${answer}`, (t) => t.split("--- echo\n").at(-1).includes(answer), COMMAND);
console.log(`M-: finds ${wanted.join(", ")}`);

if (errors.length) fail("errors logged");
await browser.close();
console.log("E8's page works");
