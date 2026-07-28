import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.className = "";
    this.hidden = false;
    this.disabled = false;
    this.scrollLeft = 0;
    this.clientWidth = 320;
    this.scrollWidth = 640;
    this.textContent = "";
    this.dataset = {};
    this.classList = {
      add: (...names) => {
        const values = new Set(this.className.split(/\s+/u).filter(Boolean));
        for (const name of names) values.add(name);
        this.className = [...values].join(" ");
      },
    };
  }

  append(...children) {
    for (const child of children) {
      this.children.push(typeof child === "string" ? Object.assign(new FakeElement("#text"), { textContent: child }) : child);
    }
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  scrollBy(options) {
    this.lastScrollBehavior = options?.behavior;
    this.scrollLeft += Number(options?.left || 0);
    this.onscroll?.();
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
}

function allText(node) {
  return [node.textContent, ...node.children.map(allText)].join(" ");
}

async function createTrayHarness(reducedMotion = false) {
  const ids = [
    "app", "tray-empty", "tray-weather", "primary-card", "mini-carousel", "mini-cities",
    "mini-prev", "mini-next", "tray-updated",
    "refresh-all", "open-add", "tray-empty-add", "open-details", "live-status",
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement()]));
  const body = new FakeElement("body");
  body.dataset.surface = "tray";
  const listeners = new Map();
  const parent = { postMessage() {} };
  const window = {
    parent,
    matchMedia() { return { matches: reducedMotion }; },
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener() {},
  };
  const document = {
    body,
    getElementById(id) { return elements[id]; },
    createElement(tag) { return new FakeElement(tag); },
    createElementNS(_namespace, tag) { return new FakeElement(tag); },
  };
  const source = await readFile(new URL("../ui/weather-ui.js", import.meta.url), "utf8");
  vm.runInNewContext(source, { window, document, Intl, Date, Set });
  return {
    elements,
    sendState(state) {
      listeners.get("message")({
        source: parent,
        data: { source: "dap-host", type: "message", message: { type: "state", state } },
      });
    },
  };
}

async function createPaletteHarness() {
  const ids = [
    "app", "live-status", "detail", "empty", "city-grid", "city-count", "search-panel",
    "city-query", "close", "refresh-all", "toggle-search", "empty-add", "search-form",
    "search-status", "search-results",
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, new FakeElement()]));
  const body = new FakeElement("body");
  body.dataset.surface = "palette";
  let messageHandler;
  const window = {
    dapPalette: {
      postMessage() {},
      onMessage(handler) { messageHandler = handler; },
      close() {},
    },
    setTimeout,
    clearTimeout,
    confirm() { return false; },
  };
  const document = {
    body,
    getElementById(id) { return elements[id]; },
    createElement(tag) { return new FakeElement(tag); },
    createElementNS(_namespace, tag) { return new FakeElement(tag); },
    addEventListener() {},
  };
  const source = await readFile(new URL("../ui/weather-ui.js", import.meta.url), "utf8");
  vm.runInNewContext(source, { window, document, Intl, Date, Set });
  return {
    elements,
    sendState(state) {
      messageHandler({ type: "state", state });
    },
  };
}

const failedCityState = {
  maxCities: 8,
  primaryId: "seoul",
  selectedId: "seoul",
  loadingCityIds: [],
  errorsByCity: { seoul: "네트워크 연결을 확인해 주세요." },
  cities: [{
    id: "seoul",
    name: "서울",
    admin1: "서울특별시",
    country: "대한민국",
    timezone: "Asia/Seoul",
    primary: true,
    snapshot: null,
  }],
};

test("snapshot 없는 기본 도시의 tray 카드가 오류와 오프라인 상태를 표시한다", async () => {
  const harness = await createTrayHarness();
  harness.sendState(failedCityState);
  assert.match(allText(harness.elements["primary-card"]), /날씨를 불러오지 못했어요/u);
  assert.match(allText(harness.elements["primary-card"]), /네트워크 연결을 확인해 주세요/u);
  assert.match(harness.elements["tray-updated"].textContent, /오프라인/u);
  assert.doesNotMatch(allText(harness.elements["primary-card"]), /불러오는 중/u);
});

test("관심 도시가 많으면 tray 도시 목록을 좌우 캐러셀로 탐색한다", async () => {
  const harness = await createTrayHarness();
  const cities = ["seoul", "busan", "tokyo", "paris", "london"].map((id, index) => ({
    id,
    name: id,
    timezone: "UTC",
    primary: index === 0,
    snapshot: null,
  }));
  harness.sendState({
    ...failedCityState,
    errorsByCity: {},
    cities,
  });

  assert.equal(harness.elements["mini-carousel"].hidden, false);
  assert.equal(harness.elements["mini-prev"].hidden, false);
  assert.equal(harness.elements["mini-next"].hidden, false);
  assert.equal(harness.elements["mini-prev"].disabled, true);

  harness.elements["mini-next"].onclick();
  assert.ok(harness.elements["mini-cities"].scrollLeft > 0);
  assert.equal(harness.elements["mini-prev"].disabled, false);
  assert.equal(harness.elements["mini-cities"].lastScrollBehavior, "smooth");

  const reducedHarness = await createTrayHarness(true);
  reducedHarness.sendState({
    ...failedCityState,
    errorsByCity: {},
    cities,
  });
  reducedHarness.elements["mini-next"].onclick();
  assert.equal(reducedHarness.elements["mini-cities"].lastScrollBehavior, "auto");
});

test("snapshot 없는 선택 도시의 상세 패널이 오류와 재시도 동작을 표시한다", async () => {
  const harness = await createPaletteHarness();
  harness.sendState(failedCityState);
  const text = allText(harness.elements.detail);
  assert.match(text, /서울 날씨를 불러오지 못했어요/u);
  assert.match(text, /네트워크 연결을 확인해 주세요/u);
  assert.match(text, /다시 시도/u);
  assert.doesNotMatch(text, /불러오는 중/u);
  assert.equal(harness.elements.detail.children[0].attributes.role, "alert");
});

test("hidden surface states stay removed from the tray layout", async () => {
  const css = await readFile(new URL("../ui/weather.css", import.meta.url), "utf8");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/u);
});
