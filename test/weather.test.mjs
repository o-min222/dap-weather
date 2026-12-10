import assert from "node:assert/strict";
import test from "node:test";

import { activate, __test } from "../dap_weather/plugin.mjs";

const samplePayload = {
  timezone: "Asia/Seoul",
  current: {
    time: "2026-07-28T13:00",
    temperature_2m: 31.6,
    apparent_temperature: 35.1,
    relative_humidity_2m: 72,
    precipitation: 0,
    precipitation_probability: 20,
    weather_code: 1,
    wind_speed_10m: 9.7,
    is_day: 1,
  },
  daily: {
    time: ["2026-07-28", "2026-07-29", "2026-07-30"],
    weather_code: [1, 63, 75],
    temperature_2m_max: [33.4, 29.2, 2.1],
    temperature_2m_min: [25.1, 23.7, -4.2],
    precipitation_probability_max: [20, 80, 65],
  },
};

const seoul = {
  id: "37.5660,126.9784",
  name: "서울",
  admin1: "서울특별시",
  country: "대한민국",
  latitude: 37.566,
  longitude: 126.9784,
  timezone: "Asia/Seoul",
};

test("WMO 코드를 시각 상태로 정규화한다", () => {
  assert.equal(__test.weatherKind(0), "clear");
  assert.equal(__test.weatherKind(2), "cloudy");
  assert.equal(__test.weatherKind(45), "overcast");
  assert.equal(__test.weatherKind(63), "rain");
  assert.equal(__test.weatherKind(75), "snow");
  assert.equal(__test.weatherKind(96), "storm");
  assert.equal(__test.weatherLabel(63), "비");
});

test("체감온도의 더움/추움 임계값을 적용한다", () => {
  assert.equal(__test.temperatureFlag(30), "hot");
  assert.equal(__test.temperatureFlag(29.9), "normal");
  assert.equal(__test.temperatureFlag(5), "cold");
  assert.equal(__test.temperatureFlag(5.1), "normal");
});

test("Open-Meteo 응답을 현재 날씨와 3일 예보로 변환한다", () => {
  const snapshot = __test.buildSnapshot(seoul, samplePayload, 1_000);
  assert.deepEqual(
    {
      temperature: snapshot.temperature,
      apparentTemperature: snapshot.apparentTemperature,
      kind: snapshot.kind,
      flag: snapshot.temperatureFlag,
      days: snapshot.days.length,
      tomorrow: snapshot.days[1].label,
    },
    { temperature: 32, apparentTemperature: 35, kind: "clear", flag: "hot", days: 3, tomorrow: "비" },
  );
});

test("상태 복원 시 중복, 잘못된 도시와 8개 초과를 제거한다", () => {
  const cities = Array.from({ length: 10 }, (_, index) => ({
    ...seoul,
    id: `city-${index}`,
    name: `도시${index}`,
  }));
  cities.splice(2, 0, { ...cities[0] }, { name: "" });
  const state = __test.normalizeState({ cities, primaryId: "missing", snapshots: {} });
  assert.equal(state.cities.length, 8);
  assert.equal(new Set(state.cities.map((city) => city.id)).size, 8);
  assert.equal(state.primaryId, "city-0");
});

test("45분부터 스냅샷을 stale로 표시한다", () => {
  const snapshot = __test.buildSnapshot(seoul, samplePayload, 1_000);
  const state = { cities: [seoul], primaryId: seoul.id, snapshots: { [seoul.id]: snapshot } };
  assert.equal(__test.publicState(state, null, 1_000 + __test.STALE_MS - 1).cities[0].snapshot.stale, false);
  assert.equal(__test.publicState(state, null, 1_000 + __test.STALE_MS).cities[0].snapshot.stale, true);
});

test("직접 날씨 질문과 DAP가 맡을 복합 질문을 구분한다", () => {
  assert.equal(__test.isDirectWeatherQuestion("오늘 날씨 어때?"), true);
  assert.equal(__test.isDirectWeatherQuestion("부산 내일 날씨 알려줘"), true);
  assert.equal(__test.isDirectWeatherQuestion("서울 기온 몇 도야?"), true);
  assert.equal(__test.isDirectWeatherQuestion("오늘 날씨에 맞는 옷 추천해줘"), false);
  assert.equal(__test.isDirectWeatherQuestion("등록한 도시 중 어디가 제일 따뜻해?"), false);
  assert.equal(__test.isDirectWeatherQuestion("우산 챙겨야 해?"), false);
});

test("날짜와 느슨한 도시 이름을 질문에서 추출한다", () => {
  assert.equal(__test.dayOffsetInText("부산 모레 날씨"), 2);
  assert.equal(__test.dayOffsetInText("부산 내일 날씨"), 1);
  assert.equal(__test.extractLooseCityName("부산 내일 날씨 알려줘?"), "부산");
  assert.equal(__test.geocodeQuery("서울특별시"), "Seoul");
});

test("AI 컨텍스트는 네트워크 없이 관련성 지침과 도시를 300자 이내로 제공한다", () => {
  const cities = Array.from({ length: 8 }, (_, index) => ({
    ...seoul,
    id: `c${index}`,
    name: `도시${index}아주긴이름`,
  }));
  const snapshots = Object.fromEntries(cities.map((city, index) => [
    city.id,
    { ...__test.buildSnapshot(city, samplePayload, Date.now()), temperature: 20 + index },
  ]));
  const context = __test.compactContext({ cities, primaryId: "c0", snapshots });
  assert.ok(context.includes("외출"));
  assert.ok(context.includes("무관한 대화에서는 언급 금지"));
  assert.ok(context.includes("*도시0"));
  assert.ok(context.includes("도시7"));
  assert.match(context, /\d{2}:\d{2} (최신|오래됨)/u);
  assert.ok(context.length <= 300);
});

test("직접 답변에 체감온도, 상태와 강수확률을 포함한다", () => {
  const snapshot = __test.buildSnapshot(seoul, samplePayload);
  assert.match(__test.formatDirectAnswer(seoul, snapshot, 0), /서울 지금 32°C, 체감 35°C, 대체로 맑음, 강수확률 20%/);
  assert.match(__test.formatDirectAnswer(seoul, snapshot, 1), /서울 내일 비, 최고 29°C·최저 24°C, 강수확률 80%/);
});

test("activate는 필요한 DAP 표면과 AI 컨텍스트를 등록하고 정리한다", async () => {
  const registrations = [];
  let trayDisposed = false;
  const registration = () => ({ dispose() {} });
  const ctx = {
    actions: { registerAction(spec) { registrations.push(["action", spec]); return registration(); } },
    commands: { addCommand(spec) { registrations.push(["command", spec]); return registration(); } },
    radialMenu: { addItem(spec) { registrations.push(["radial", spec]); return registration(); } },
    aiContext: { contribute(spec) { registrations.push(["context", spec]); return registration(); } },
    trayPanel: {
      register(spec) {
        registrations.push(["tray", spec]);
        return {
          postMessage() {},
          onMessage() { return () => {}; },
          dispose() { trayDisposed = true; },
        };
      },
    },
    host: {
      storage: {
        async getJson() { return null; },
        async setJson() {},
      },
      windows: {
        openPalette() { throw new Error("not expected"); },
      },
    },
  };
  const cleanup = activate(ctx);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(registrations.some(([type, spec]) => type === "tray" && spec.page === "tray/index.html"));
  assert.ok(registrations.some(([type, spec]) => type === "context" && spec.id === "weather_snapshot"));
  assert.ok(registrations.some(([type, spec]) => type === "radial" && spec.actionId === "openPalette"));
  const command = registrations.find(([type]) => type === "command")[1];
  const matcher = new RegExp(command.matchers[0].pattern, "u");
  assert.equal(matcher.test("부산 내일 날씨 알려줘"), true);
  assert.equal(matcher.test("오늘 날씨에 맞는 옷 추천해줘"), false);
  cleanup();
  assert.equal(trayDisposed, true);
});

test("등록하지 않은 도시의 직접 질문도 geocode 후 즉시 조회한다", async () => {
  const actions = new Map();
  const registration = () => ({ dispose() {} });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target.includes("geocoding-api")) {
      return {
        ok: true,
        async json() {
          return {
            results: [{
              name: "부산",
              admin1: "부산광역시",
              country: "대한민국",
              latitude: 35.1796,
              longitude: 129.0756,
              timezone: "Asia/Seoul",
            }],
          };
        },
      };
    }
    return { ok: true, async json() { return samplePayload; } };
  };
  const cleanup = activate({
    actions: {
      registerAction(spec) {
        actions.set(spec.id, spec.callback);
        return registration();
      },
    },
    commands: { addCommand() { return registration(); } },
    radialMenu: { addItem() { return registration(); } },
    aiContext: { contribute() { return registration(); } },
    trayPanel: { register() { return { postMessage() {}, onMessage() { return () => {}; }, dispose() {} }; } },
    host: {
      storage: { async getJson() { return null; }, async setJson() {} },
      windows: { openPalette() { throw new Error("not expected"); } },
    },
  });
  try {
    const answer = await actions.get("weather")({ text: "부산 내일 날씨 알려줘" });
    assert.match(answer, /부산 내일 비, 최고 29°C·최저 24°C/u);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});

test("forecast는 네트워크를 기다리지 않고 저장된 도시를 돌려주며 15분 지난 도시에 stale을 붙인다", async () => {
  const now = Date.now();
  const busan = { ...seoul, id: "35.1796,129.0756", name: "부산", admin1: "부산광역시", latitude: 35.1796, longitude: 129.0756 };
  const stored = {
    cities: [seoul, busan],
    primaryId: seoul.id,
    snapshots: {
      [seoul.id]: __test.buildSnapshot(seoul, samplePayload, now),
      [busan.id]: __test.buildSnapshot(busan, samplePayload, now - 16 * 60 * 1000),
    },
  };
  const tools = [];
  const registration = () => ({ dispose() {} });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => new Promise(() => {});
  const cleanup = activate({
    actions: { registerAction() { return registration(); } },
    commands: { addCommand() { return registration(); } },
    radialMenu: { addItem() { return registration(); } },
    aiContext: { contribute() { return registration(); } },
    tools: { register(spec) { tools.push(spec); return registration(); } },
    host: {
      storage: { async getJson() { return stored; }, async setJson() {} },
      windows: { openPalette() { throw new Error("not expected"); } },
    },
  });
  const withinBudget = (promise) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("forecast가 1초 안에 답하지 않았어요")), 1_000).unref()),
  ]);
  try {
    const forecast = tools.find((spec) => spec.id === "forecast");
    const all = await withinBudget(forecast.run({}));
    assert.deepEqual(
      all.cities.map((city) => [city.name, city.primary, city.stale, city.temperature, city.days[1]?.label]),
      [["서울", true, false, 32, "비"], ["부산", false, true, 32, "비"]],
    );
    assert.equal(all.cities[0].updatedAt, new Date(now).toISOString());
    assert.doesNotMatch(JSON.stringify(all), /126\.9784|129\.0756/u, "도시 좌표는 결과에 없다");

    const one = await withinBudget(forecast.run({ city: "부산" }));
    assert.deepEqual(one.cities.map((city) => city.name), ["부산"]);

    const missing = await withinBudget(forecast.run({ city: "도쿄" }));
    assert.deepEqual(missing.cities, []);
    assert.match(missing.error, /등록한 도시/u);
  } finally {
    cleanup();
    globalThis.fetch = originalFetch;
  }
});
