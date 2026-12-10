import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const required = [
  "plugin.yaml",
  "dap_weather/plugin.mjs",
  "palette/index.html",
  "ui/weather.css",
  "ui/weather-ui.js",
  "assets/icon.png",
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
  "version: 1.1.0",
  "entry: dap_weather.plugin:activate",
  "min_app_version: 1.8.0",
  "  - storage.private",
  "  - window.palette",
  "  - weather_snapshot",
  "  - forecast",
]) {
  assert.ok(manifest.includes(line), `plugin.yaml에 '${line}'이 필요합니다.`);
}
assert.doesNotMatch(manifest, /tray_panel/u, "트레이 패널은 DAP 1.8.0에서 없어졌습니다.");

const entry = await readFile(resolve(root, "dap_weather/plugin.mjs"), "utf8");
assert.doesNotMatch(entry, /^\s*import\s+.+from\s+["'][^./]/mu, "plugin.mjs에는 bare import를 사용할 수 없습니다.");
assert.match(entry, /export function activate\(ctx\)/u);
assert.match(entry, /ctx\.tools\?\.register/u);
assert.match(entry, /ctx\.aiContext\.contribute/u);
assert.match(entry, /icon:\s*"assets\/icon\.png"/u, "래디얼 메뉴는 assets/icon.png를 사용해야 합니다.");

const icon = await readFile(resolve(root, "assets/icon.png"));
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
assert.ok(icon.subarray(0, 8).equals(pngSignature), "assets/icon.png는 PNG여야 합니다.");
assert.equal(icon.readUInt32BE(16), 512, "assets/icon.png 너비는 512여야 합니다.");
assert.equal(icon.readUInt32BE(20), 512, "assets/icon.png 높이는 512여야 합니다.");
assert.equal(icon[25], 6, "assets/icon.png는 투명 모서리를 위한 RGBA여야 합니다.");
assert.ok(icon.length <= 512 * 1024, "assets/icon.png는 512 KiB 이하여야 합니다.");

for (const page of ["palette/index.html"]) {
  const html = await readFile(resolve(root, page), "utf8");
  assert.doesNotMatch(html, /https?:\/\//u, `${page}는 외부 리소스를 로드하면 안 됩니다.`);
  assert.match(html, /\.\.\/ui\/weather-ui\.js/u);
  assert.match(html, /\.\.\/assets\/icon\.png/u, `${page}의 빈 상태는 앱 아이콘을 사용해야 합니다.`);
}

await import(resolve(root, "dap_weather/plugin.mjs"));
console.log(`DAP Weather 검증 완료 (${required.length}개 배포 파일)`);
