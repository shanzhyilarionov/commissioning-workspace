// Renders docs/manual/index.html to an A4 PDF with Playwright's Chromium.
//
//   npm run manual             build, warn about unwritten chapters
//   npm run manual -- --final  build, fail on unwritten chapters
//
// The version comes from src-tauri/tauri.conf.json so the manual always matches the app.

import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manualDir = path.join(root, "docs", "manual");
const outDir = path.join(manualDir, "dist");
const outFile = path.join(outDir, "commissioning-workspace-user-manual.pdf");
const isFinal = process.argv.includes("--final");

const tauriConfig = JSON.parse(
  await readFile(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"),
);
const version = tauriConfig.version;
const publishedDate = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
}).format(new Date());

// Asks Chromium which fonts actually render each element, and lists any that are not web fonts.
async function findSystemFonts(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
  const found = new Map();

  async function visit(node) {
    if (node.nodeType === 1) {
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId: node.nodeId });
      for (const font of fonts) {
        if (!font.isCustomFont && !found.has(font.familyName)) {
          found.set(font.familyName, `${font.familyName} in <${node.localName}>`);
        }
      }
    }
    for (const child of node.children ?? []) {
      await visit(child);
    }
  }

  await visit(root);
  await cdp.detach();
  return [...found.values()];
}

const browser = await chromium.launch();

try {
  const page = await browser.newPage();
  const failedRequests = [];
  page.on("requestfailed", (request) => failedRequests.push(request.url()));

  await page.goto(pathToFileURL(path.join(manualDir, "index.html")).href, {
    waitUntil: "load",
  });
  await page.emulateMedia({ media: "print" });

  const report = await page.evaluate(
    async ({ version, publishedDate }) => {
      for (const element of document.querySelectorAll('[data-manual="version"]')) {
        element.textContent = version;
      }
      for (const element of document.querySelectorAll('[data-manual="date"]')) {
        element.textContent = publishedDate;
      }

      await document.fonts.ready;

      return {
        brokenImages: [...document.images]
          .filter((image) => !image.complete || image.naturalWidth === 0)
          .map((image) => image.getAttribute("src")),
        // A reference reads "chapter N" and must link to the chapter labelled "Chapter N".
        brokenReferences: [...document.querySelectorAll("a.xref")]
          .filter((link) => {
            const target = document.querySelector(link.getAttribute("href"));
            const label = target?.querySelector(".chapter-head > .small")?.textContent.trim();
            const number = link.textContent.match(/\d+/)?.[0];
            return !target?.classList.contains("chapter") || !number || label !== `Chapter ${number}`;
          })
          .map((link) => `"${link.textContent.trim()}" -> ${link.getAttribute("href")}`),
        missingChapters: [...document.querySelectorAll(".contents-entry")]
          .map((entry) => entry.getAttribute("href"))
          .filter((href) => !document.querySelector(`${href}.chapter`)),
        interLoaded: [...document.fonts].some(
          (face) => face.family.replaceAll('"', "") === "Inter" && face.status === "loaded",
        ),
      };
    },
    { version, publishedDate },
  );

  const errors = [];
  const warnings = [];

  // Text drawn with a system font would make the PDF depend on the computer that builds it.
  const systemFonts = await findSystemFonts(page);
  if (systemFonts.length > 0) {
    errors.push(
      `Text falls back to fonts that are not bundled in docs/manual/fonts/:\n  ${systemFonts.join("\n  ")}`,
    );
  }

  if (failedRequests.length > 0) {
    errors.push(`Files failed to load:\n  ${failedRequests.join("\n  ")}`);
  }
  if (report.brokenImages.length > 0) {
    errors.push(`Images failed to load:\n  ${report.brokenImages.join("\n  ")}`);
  }
  if (!report.interLoaded) {
    errors.push("The Inter font did not load from docs/manual/fonts/.");
  }
  if (report.brokenReferences.length > 0) {
    errors.push(
      `Chapter references point to the wrong chapter or to none:\n  ${report.brokenReferences.join("\n  ")}`,
    );
  }
  if (report.missingChapters.length > 0) {
    (isFinal ? errors : warnings).push(
      `${report.missingChapters.length} chapters in the contents are not written yet:\n  ${report.missingChapters.join("\n  ")}`,
    );
  }

  for (const warning of warnings) {
    console.warn(`Warning: ${warning}`);
  }
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }

  await mkdir(outDir, { recursive: true });
  await page.pdf({
    path: outFile,
    preferCSSPageSize: true,
    printBackground: true,
    tagged: true,
    outline: true,
  });

  console.log(`Wrote ${path.relative(root, outFile)} (version ${version})`);
} finally {
  await browser.close();
}
