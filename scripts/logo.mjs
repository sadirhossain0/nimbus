// Every picture of the logo, light and dark, from one drawing:  node scripts/logo.mjs   (needs Playwright's Chromium)
// Where a system can't tell light from dark, the logo everybody knows is used: public/icon-512.png and the .ico and .png files that aren't made here.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const svg = (inside, size = 512) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"${size ? ` width="${size}" height="${size}"` : ""}>${inside}</svg>`;
const gradient = (id, [a, b]) => `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
/** Smaller, as Android cuts off up to a third. */
const inner = (g) => `<g transform="translate(256 256) scale(.667) translate(-256 -256)">${g}</g>`;
/** Windows' own kind of file, with a picture for each size. */
function ico(all) {
  const head = Buffer.alloc(6 + 16 * all.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(all.length, 4);
  let at = head.length;
  all.forEach(([size, png], i) => {
    const o = 6 + 16 * i;
    head[o] = head[o + 1] = size % 256;
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(png.length, o + 8);
    head.writeUInt32LE(at, o + 12);
    at += png.length;
  });
  return Buffer.concat([head, ...all.map((a) => a[1])]);
}
const colour = (hex) => `srgb:${[1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(5)).join(",")},1.00000`;

/** On a Mac before macOS 26 every icon has this much room around it. */
const roomy = (g) => `<g transform="translate(256 256) scale(.805) translate(-256 -256)">${g}</g>`;

/** `d`: { ground: { light, dark }, mark: { light, dark }, mono }: two colours each, drawings on 512 by 512, and one in one colour. `root`: the project. */
export async function make(d, root, name) {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const png = async (inside, size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>*{margin:0}svg{display:block}</style>${svg(inside, size)}`);
    return page.screenshot({ omitBackground: true });
  };
  const put = (path, what) => {
    const to = fileURLToPath(new URL(path, root));
    mkdirSync(to.replace(/[^/]*$/, ""), { recursive: true });
    writeFileSync(to, what);
  };
  const looks = ["light", "dark"], same = d.mark.light === d.mark.dark;
  const whole = (l) => `<defs>${gradient("ground", d.ground[l])}</defs><rect width="512" height="512" rx="112" fill="url(#ground)"/><rect x="2" y="2" width="508" height="508" rx="110" fill="none" stroke="${l === "light" ? "#0b1a3a" : "#ffffff"}" stroke-opacity=".12" stroke-width="4"/>${d.mark[l]}`;

  // The tab of a browser, and the web app where Android colours it.
  put("public/icon.svg", svg(`<style>.dark{display:none}@media(prefers-color-scheme:dark){.dark{display:inline}.light{display:none}}</style>${looks.map((l) => `<g class="${l}">${whole(l).replaceAll('id="', `id="${l}-`).replaceAll("url(#", `url(#${l}-`)}</g>`).join("")}`, 0) + "\n");
  put("public/icon-mono-512.png", await png(inner(d.mono), 512));
  for (const l of looks) {
    put(`public/icon-${l}.svg`, svg(whole(l), 0) + "\n");
    put(`public/icon-${l}.png`, await png(whole(l), 512));
    put(`native/mac/logo/logo-${l}.png`, await png(roomy(whole(l)), 1024));
    const sizes = [];
    for (const s of [256, 64, 48, 40, 32, 24, 20, 16]) sizes.push([s, await png(whole(l), s)]);
    put(`native/windows/${name}-${l}.ico`, ico(sizes));
    const night = l === "dark" ? "-night" : "";
    put(`android/res/drawable${night}/ic_launcher_bg.xml`, `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <gradient android:angle="315" android:startColor="${d.ground[l][0].toUpperCase()}" android:endColor="${d.ground[l][1].toUpperCase()}" />
</shape>
`);
    for (const [k, n] of [["mdpi", 108], ["hdpi", 162], ["xhdpi", 216], ["xxhdpi", 324], ["xxxhdpi", 432]]) {
      if (l === "light" || !same) put(`android/res/mipmap${night}-${k}/ic_launcher_fg.png`, await png(inner(d.mark[l]), n));
      if (l === "light") put(`android/res/mipmap-${k}/ic_launcher_mono.png`, await png(inner(d.mono), n));
    }
    // From macOS 26 on the system draws the ground, the glass and the coloured ones itself.
    if (l === "light" || !same) put(`native/mac/AppIcon.icon/Assets/${l}.png`, await png(d.mark[l], 1024));
  }
  put("android/res/mipmap-anydpi-v26/ic_launcher.xml", `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_bg" />
    <foreground android:drawable="@mipmap/ic_launcher_fg" />
    <monochrome android:drawable="@mipmap/ic_launcher_mono" />
</adaptive-icon>
`);
  const ground = (l) => ({ "linear-gradient": d.ground[l].map(colour) });
  put("native/mac/AppIcon.icon/icon.json", JSON.stringify({
    "fill-specializations": [{ value: ground("light") }, { appearance: "dark", value: ground("dark") }],
    groups: [{
      layers: [{ glass: false, name: "mark", ...(same ? { "image-name": "light.png" } : { "image-name-specializations": [{ value: "light.png" }, { appearance: "dark", value: "dark.png" }] }) }],
      shadow: { kind: "neutral", opacity: 0.4 }, translucency: { enabled: false, value: 0.5 },
    }],
    "supported-platforms": { squares: "shared" },
  }, null, 2) + "\n");
  await browser.close();
}

// ---- Nimbus: a cloud lying in the air -----------------------------------------------------------
const cloud = (up, fill) => `<path d="M168 352h188a68 68 0 0 0 8-135.5A92 92 0 0 0 186 196a78 78 0 0 0-18 156z" fill="${fill}" transform="translate(0 ${-up}) matrix(.71012 .41 -.71012 .41 256 250) translate(-257 -262)"/>`;
const between = (a, b, t) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("")}`;
const block = (low, high) => Array.from({ length: 35 }, (_, n) => cloud(2 * n, between(low, high, n / 34))).join("");
const under = (fill, much) => `<ellipse cx="256" cy="380" rx="150" ry="34" fill="${fill}" opacity="${much}"/>`;
export const nimbus = {
  ground: { light: ["#ffffff", "#dfe9ff"], dark: ["#1b2233", "#06080d"] },
  mark: {
    light: `<defs>${gradient("top", ["#7fb2ff", "#3f74f0"])}</defs>${under("#2f5fe0", 0.2)}${block("#173a9c", "#2450c4")}${cloud(70, "url(#top)")}`,
    dark: `${under("#2e6cf4", 0.28)}${block("#163da8", "#2e6cf4")}${cloud(70, "#ffffff")}`,
  },
  mono: `<g opacity=".5">${block("#ffffff", "#ffffff")}</g>${cloud(70, "#ffffff")}`,
};
if (process.argv[1] === fileURLToPath(import.meta.url)) await make(nimbus, new URL("../", import.meta.url), "nimbus");
