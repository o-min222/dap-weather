import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const required = [
  "plugin.yaml",
  "dap_weather/plugin.mjs",
  "palette/index.html",
  "tray/index.html",
  "ui/weather.css",
  "ui/weather-ui.js",
  "assets/weather.svg",
  "assets/weather-symbols.svg",
  "README.md",
  "LICENSE",
];

for (const path of required) {
  assert.ok((await stat(resolve(root, path))).isFile(), `${path} 파일이 필요합니다.`);
}

const manifest = await readFile(resolve(root, "plugin.yaml"), "utf8");
for (const line of [
  "id: dap.weather",
  "version: 1.0.0",
  "entry: dap_weather.plugin:activate",
  "min_app_version: 1.3.13",
  "  - storage.private",
  "  - window.palette",
  "  - weather_snapshot",
  "  - tray_panel",
]) {
  assert.ok(manifest.includes(line), `plugin.yaml에 '${line}'이 필요합니다.`);
}

const entry = await readFile(resolve(root, "dap_weather/plugin.mjs"), "utf8");
assert.doesNotMatch(entry, /^\s*import\s+.+from\s+["'][^./]/mu, "plugin.mjs에는 bare import를 사용할 수 없습니다.");
assert.match(entry, /export function activate\(ctx\)/u);
assert.match(entry, /ctx\.trayPanel\?\.register/u);
assert.match(entry, /ctx\.aiContext\.contribute/u);

for (const page of ["palette/index.html", "tray/index.html"]) {
  const html = await readFile(resolve(root, page), "utf8");
  assert.doesNotMatch(html, /https?:\/\//u, `${page}는 외부 리소스를 로드하면 안 됩니다.`);
  assert.match(html, /\.\.\/ui\/weather-ui\.js/u);
}

await import(resolve(root, "dap_weather/plugin.mjs"));
console.log(`DAP Weather 검증 완료 (${required.length}개 배포 파일)`);
