const STORAGE_KEY = "weather-state-v1";
const MAX_CITIES = 8;
const STALE_MS = 45 * 60 * 1000;
const BACKGROUND_REFRESH_MS = 30 * 60 * 1000;
const OPEN_REFRESH_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8_000;

const WEATHER_LABELS = {
  0: "맑음", 1: "대체로 맑음", 2: "구름 조금", 3: "흐림",
  45: "안개", 48: "서리 안개",
  51: "약한 이슬비", 53: "이슬비", 55: "강한 이슬비",
  56: "어는 이슬비", 57: "강한 어는 이슬비",
  61: "약한 비", 63: "비", 65: "강한 비",
  66: "어는 비", 67: "강한 어는 비",
  71: "약한 눈", 73: "눈", 75: "폭설", 77: "싸락눈",
  80: "약한 소나기", 81: "소나기", 82: "강한 소나기",
  85: "눈 소나기", 86: "강한 눈 소나기",
  95: "뇌우", 96: "우박을 동반한 뇌우", 99: "강한 우박 뇌우",
};

const KOREAN_CITY_ALIASES = {
  서울: "Seoul", 부산: "Busan", 인천: "Incheon", 대구: "Daegu", 대전: "Daejeon",
  광주: "Gwangju", 울산: "Ulsan", 세종: "Sejong", 수원: "Suwon", 성남: "Seongnam",
  고양: "Goyang", 용인: "Yongin", 창원: "Changwon", 청주: "Cheongju", 전주: "Jeonju",
  제주: "Jeju", 춘천: "Chuncheon", 강릉: "Gangneung", 포항: "Pohang", 여수: "Yeosu",
};

const COMPLEX_QUESTION_WORDS = [
  "추천", "입을", "옷", "코디", "일정", "비교", "여행", "외출", "나갈", "계획",
  "챙겨", "우산", "준비", "어디가", "어느 곳", "제일", "가장", "좋을까",
];

const DIRECT_WEATHER_PATTERN =
  "^(?=.{1,60}$)(?!.*(?:추천|입을|옷|코디|일정|비교|여행|외출|나갈|계획|챙겨|우산|준비|어디가|제일|가장|좋을까)).*(?:날씨|기온|온도)(?:가|은|는|이)?(?:\\s*(?:어때|어떠니|알려줘|확인해줘|몇\\s*도야|어떻게\\s*돼))?[?？!~. ]*$";

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rounded(value) {
  const number = finiteNumber(value);
  return number === null ? null : Math.round(number);
}

function timeoutSignal(ms = REQUEST_TIMEOUT_MS) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

function weatherKind(code) {
  if (code === 0 || code === 1) return "clear";
  if (code === 2) return "cloudy";
  if (code === 3 || code === 45 || code === 48) return "overcast";
  if (code >= 95) return "storm";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
  return "overcast";
}

function weatherLabel(code) {
  return WEATHER_LABELS[code] || "알 수 없음";
}

function temperatureFlag(apparentTemperature) {
  const value = finiteNumber(apparentTemperature);
  if (value !== null && value >= 30) return "hot";
  if (value !== null && value <= 5) return "cold";
  return "normal";
}

function dayOffsetInText(text) {
  if (text.includes("모레")) return 2;
  if (text.includes("내일")) return 1;
  return 0;
}

function geocodeQuery(query) {
  const clean = String(query || "").trim();
  const base = clean.replace(/(특별시|광역시|특별자치시|특별자치도|시)$/u, "");
  return KOREAN_CITY_ALIASES[base] || KOREAN_CITY_ALIASES[clean] || clean;
}

function isDirectWeatherQuestion(text) {
  const query = String(text || "").trim();
  if (!query || query.length > 60 || !/(날씨|기온|온도)/u.test(query)) return false;
  return !COMPLEX_QUESTION_WORDS.some((word) => query.includes(word));
}

function safeCity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const latitude = finiteNumber(raw.latitude);
  const longitude = finiteNumber(raw.longitude);
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 100) : "";
  if (!name || latitude === null || longitude === null) return null;
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 180) : `${latitude},${longitude}`,
    name,
    admin1: typeof raw.admin1 === "string" ? raw.admin1.trim().slice(0, 100) : "",
    country: typeof raw.country === "string" ? raw.country.trim().slice(0, 100) : "",
    latitude,
    longitude,
    timezone: typeof raw.timezone === "string" && raw.timezone ? raw.timezone.slice(0, 100) : "auto",
  };
}

function normalizeState(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const seen = new Set();
  const cities = [];
  for (const value of Array.isArray(source.cities) ? source.cities : []) {
    const city = safeCity(value);
    if (!city || seen.has(city.id) || cities.length >= MAX_CITIES) continue;
    seen.add(city.id);
    cities.push(city);
  }
  const snapshots = {};
  if (source.snapshots && typeof source.snapshots === "object") {
    for (const city of cities) {
      const snapshot = source.snapshots[city.id];
      if (snapshot && typeof snapshot === "object" && finiteNumber(snapshot.updatedAt) !== null) {
        snapshots[city.id] = snapshot;
      }
    }
  }
  return {
    cities,
    primaryId: cities.some((city) => city.id === source.primaryId)
      ? source.primaryId
      : cities[0]?.id || null,
    snapshots,
  };
}

function publicSnapshot(snapshot, now = Date.now()) {
  if (!snapshot || typeof snapshot !== "object") return null;
  return { ...snapshot, stale: now - snapshot.updatedAt >= STALE_MS };
}

function publicState(state, selectedId = null, now = Date.now(), runtime = {}) {
  return {
    maxCities: MAX_CITIES,
    cities: state.cities.map((city, index) => ({
      ...city,
      order: index,
      primary: city.id === state.primaryId,
      snapshot: publicSnapshot(state.snapshots[city.id], now),
    })),
    primaryId: state.primaryId,
    selectedId: state.cities.some((city) => city.id === selectedId)
      ? selectedId
      : state.primaryId,
    loadingCityIds: [...(runtime.loadingCityIds || [])],
    errorsByCity: Object.fromEntries(runtime.errorsByCity || []),
  };
}

function buildSnapshot(city, payload, now = Date.now()) {
  const current = payload?.current;
  const daily = payload?.daily;
  if (!current || !daily || finiteNumber(current.temperature_2m) === null) {
    throw new Error("날씨 응답에 현재 기온이 없어요.");
  }
  const days = [];
  const times = Array.isArray(daily.time) ? daily.time : [];
  for (let index = 0; index < Math.min(3, times.length); index += 1) {
    const code = Number(daily.weather_code?.[index]);
    days.push({
      date: String(times[index]),
      code,
      label: weatherLabel(code),
      kind: weatherKind(code),
      high: rounded(daily.temperature_2m_max?.[index]),
      low: rounded(daily.temperature_2m_min?.[index]),
      precipitationProbability: rounded(daily.precipitation_probability_max?.[index]),
    });
  }
  const code = Number(current.weather_code);
  const apparent = rounded(current.apparent_temperature);
  return {
    cityId: city.id,
    updatedAt: now,
    observedAt: typeof current.time === "string" ? current.time : null,
    timezone: typeof payload.timezone === "string" ? payload.timezone : city.timezone,
    temperature: rounded(current.temperature_2m),
    apparentTemperature: apparent,
    humidity: rounded(current.relative_humidity_2m),
    windSpeed: rounded(current.wind_speed_10m),
    precipitation: finiteNumber(current.precipitation),
    precipitationProbability: rounded(current.precipitation_probability),
    isDay: current.is_day === 1,
    code,
    label: weatherLabel(code),
    kind: weatherKind(code),
    temperatureFlag: temperatureFlag(apparent),
    days,
  };
}

async function fetchJson(url) {
  const response = await fetch(url, { signal: timeoutSignal() });
  if (!response.ok) throw new Error(`날씨 서비스 응답 오류 (${response.status})`);
  return response.json();
}

async function searchCities(query) {
  const term = geocodeQuery(query);
  if (term.length < 2) return [];
  const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.searchParams.set("name", term);
  url.searchParams.set("count", "8");
  url.searchParams.set("language", "ko");
  url.searchParams.set("format", "json");
  const body = await fetchJson(url);
  const seen = new Set();
  const results = [];
  for (const result of Array.isArray(body?.results) ? body.results : []) {
    const latitude = finiteNumber(result.latitude);
    const longitude = finiteNumber(result.longitude);
    if (latitude === null || longitude === null || typeof result.name !== "string") continue;
    const id = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    results.push({
      id,
      name: result.name,
      admin1: typeof result.admin1 === "string" ? result.admin1 : "",
      country: typeof result.country === "string" ? result.country : "",
      latitude,
      longitude,
      timezone: typeof result.timezone === "string" ? result.timezone : "auto",
    });
  }
  return results;
}

async function fetchWeather(city, now = Date.now()) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(city.latitude));
  url.searchParams.set("longitude", String(city.longitude));
  url.searchParams.set(
    "current",
    "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,is_day,precipitation_probability",
  );
  url.searchParams.set(
    "daily",
    "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
  );
  url.searchParams.set("timezone", city.timezone || "auto");
  url.searchParams.set("forecast_days", "3");
  return buildSnapshot(city, await fetchJson(url), now);
}

function cityDisplayName(city) {
  return [city.name, city.admin1, city.country].filter(Boolean).join(", ");
}

function compactContext(state, now = Date.now()) {
  const cities = state.cities.filter((city) => state.snapshots[city.id]);
  if (cities.length === 0) return "";
  const ordered = [
    ...cities.filter((city) => city.id === state.primaryId),
    ...cities.filter((city) => city.id !== state.primaryId),
  ];
  const entries = ordered.map((city) => {
    const snap = state.snapshots[city.id];
    const today = snap.days?.[0];
    const freshness = now - snap.updatedAt >= STALE_MS ? "오래됨" : "최신";
    const primary = city.id === state.primaryId ? "*" : "";
    const name = [...city.name].slice(0, 6).join("");
    const updated = new Date(snap.updatedAt).toISOString().slice(11, 16);
    return `${primary}${name} ${snap.temperature}°${String(snap.label).slice(0, 4)} ${today?.low ?? "?"}~${today?.high ?? "?"}° ${updated} ${freshness}`;
  });
  const prefix = "날씨(외출·옷·우산·일정·비교에만 활용;무관한 대화에서는 언급 금지):";
  return `${prefix}${entries.join("/")}`.slice(0, 300);
}

function extractRequestedCity(text, cities) {
  const query = String(text || "");
  let best = null;
  for (const city of cities) {
    for (const candidate of [city.name, city.admin1].filter(Boolean)) {
      if (query.toLocaleLowerCase().includes(candidate.toLocaleLowerCase()) &&
          (!best || candidate.length > best.matchLength)) {
        best = { city, matchLength: candidate.length };
      }
    }
  }
  return best?.city || null;
}

function extractLooseCityName(text) {
  return String(text || "")
    .replace(/[?？!~.]/gu, " ")
    .replace(/(오늘|내일|모레|지금|현재|의|은|는|이|가|좀|날씨|기온|온도|어때|어떠니|알려줘|확인해줘|몇\s*도야|어떻게\s*돼)/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
}

function formatDirectAnswer(city, snapshot, dayOffset) {
  const dayLabels = ["오늘", "내일", "모레"];
  if (dayOffset === 0) {
    const apparent = snapshot.apparentTemperature === null ? "" : `, 체감 ${snapshot.apparentTemperature}°C`;
    const rain = snapshot.precipitationProbability === null ? "" : `, 강수확률 ${snapshot.precipitationProbability}%`;
    return `${city.name} 지금 ${snapshot.temperature}°C${apparent}, ${snapshot.label}${rain}예요.`;
  }
  const day = snapshot.days?.[dayOffset];
  if (!day) return `${city.name} ${dayLabels[dayOffset]} 예보를 아직 확인하지 못했어요.`;
  const rain = day.precipitationProbability === null ? "" : `, 강수확률 ${day.precipitationProbability}%`;
  return `${city.name} ${dayLabels[dayOffset]} ${day.label}, 최고 ${day.high}°C·최저 ${day.low}°C${rain}예요.`;
}

// Cards bind to these field names, so the shape stays explicit instead of spreading the stored snapshot
// (which also carries the city's coordinates in cityId).
function forecastCity(city, primary, snapshot, stale) {
  return {
    name: city.name,
    region: city.admin1,
    country: city.country,
    primary,
    updatedAt: snapshot ? new Date(snapshot.updatedAt).toISOString() : null,
    stale,
    temperature: snapshot?.temperature ?? null,
    apparentTemperature: snapshot?.apparentTemperature ?? null,
    label: snapshot?.label ?? null,
    kind: snapshot?.kind ?? null,
    humidity: snapshot?.humidity ?? null,
    windSpeed: snapshot?.windSpeed ?? null,
    precipitationProbability: snapshot?.precipitationProbability ?? null,
    days: (snapshot?.days || []).map((day) => ({
      date: day.date,
      label: day.label,
      kind: day.kind,
      high: day.high,
      low: day.low,
      precipitationProbability: day.precipitationProbability,
    })),
  };
}

export function activate(ctx) {
  let state = normalizeState(null);
  let selectedId = null;
  let palette = null;
  let paletteOff = null;
  let openRefreshTimer = null;
  let disposed = false;
  const refreshing = new Map();
  const loadingCityIds = new Set();
  const errorsByCity = new Map();

  const loadPromise = (async () => {
    const stored = await ctx.host.storage.getJson(STORAGE_KEY);
    state = normalizeState(stored);
    selectedId = state.primaryId;
  })().catch(() => {});

  const persist = async () => {
    await ctx.host.storage.setJson(STORAGE_KEY, state);
  };

  const panelHandles = () => [palette].filter(
    (handle) => handle && (typeof handle.isDestroyed !== "function" || !handle.isDestroyed()),
  );

  const pushState = (extra = {}) => {
    const message = {
      type: "state",
      state: publicState(state, selectedId, Date.now(), { loadingCityIds, errorsByCity }),
      ...extra,
    };
    for (const handle of panelHandles()) handle.postMessage(message);
  };

  const pushTo = (handle, message) => {
    if (handle && (typeof handle.isDestroyed !== "function" || !handle.isDestroyed())) {
      handle.postMessage(message);
    }
  };

  const refreshCity = async (cityId, reason = "manual") => {
    await loadPromise;
    const city = state.cities.find((item) => item.id === cityId);
    if (!city) return { snapshot: null, fresh: false };
    if (refreshing.has(cityId)) return refreshing.get(cityId);
    loadingCityIds.add(cityId);
    errorsByCity.delete(cityId);
    pushState({ reason });
    const task = (async () => {
      let result;
      try {
        const snapshot = await fetchWeather(city);
        state.snapshots[city.id] = snapshot;
        await persist();
        result = { snapshot, fresh: true };
      } catch (error) {
        errorsByCity.set(
          city.id,
          error instanceof Error ? error.message : "날씨를 불러오지 못했어요.",
        );
        result = { snapshot: state.snapshots[city.id] || null, fresh: false };
      } finally {
        refreshing.delete(cityId);
        loadingCityIds.delete(cityId);
        pushState({ refreshedCityId: city.id });
      }
      return result;
    })();
    refreshing.set(cityId, task);
    return task;
  };

  const refreshAll = async (reason = "manual") => {
    await loadPromise;
    await Promise.all(state.cities.map((city) => refreshCity(city.id, reason)));
  };

  const ensureFresh = async (city, maxAge = OPEN_REFRESH_MS) => {
    const cached = state.snapshots[city.id];
    if (cached && Date.now() - cached.updatedAt < maxAge) return { snapshot: cached, fresh: true };
    return refreshCity(city.id, "question");
  };

  const setOpenRefresh = (enabled) => {
    if (openRefreshTimer) clearInterval(openRefreshTimer);
    openRefreshTimer = null;
    if (enabled) {
      openRefreshTimer = setInterval(() => {
        const closed = !palette || palette.isDestroyed() ||
          (typeof palette.isVisible === "function" && !palette.isVisible());
        if (closed) {
          setOpenRefresh(false);
          return;
        }
        void refreshAll("open");
      }, OPEN_REFRESH_MS);
      openRefreshTimer.unref?.();
    }
  };

  const openPalette = async (cityId = null) => {
    await loadPromise;
    selectedId = state.cities.some((city) => city.id === cityId) ? cityId : state.primaryId;
    if (!palette || palette.isDestroyed()) {
      palette = ctx.host.windows.openPalette({
        page: "palette/index.html",
        width: 440,
        height: 620,
        frame: false,
        resizable: true,
        minWidth: 400,
        minHeight: 540,
        alwaysOnTop: true,
        visibleOnAllWorkspaces: true,
        level: "pop-up-menu",
      });
      paletteOff?.();
      paletteOff = palette.onMessage((message) => void onPanelMessage(message, palette));
    }
    palette.show();
    palette.focus?.();
    setOpenRefresh(true);
    pushTo(palette, { type: "state", state: publicState(state, selectedId) });
    void refreshAll("palette-open");
  };

  const addCity = async (rawCity, handle) => {
    const city = safeCity(rawCity);
    if (!city) return pushTo(handle, { type: "error", message: "도시 정보가 올바르지 않아요." });
    if (state.cities.some((item) => item.id === city.id)) {
      selectedId = city.id;
      pushState({ notice: "이미 등록된 도시예요." });
      return;
    }
    if (state.cities.length >= MAX_CITIES) {
      pushTo(handle, { type: "error", message: `도시는 최대 ${MAX_CITIES}개까지 등록할 수 있어요.` });
      return;
    }
    state.cities.push(city);
    state.primaryId ||= city.id;
    selectedId = city.id;
    await persist();
    pushState({ addedCityId: city.id });
    await refreshCity(city.id, "city-added");
  };

  const onPanelMessage = async (message, handle) => {
    if (!message || typeof message !== "object" || disposed) return;
    await loadPromise;
    switch (message.type) {
      case "ready":
        pushTo(handle, { type: "state", state: publicState(state, selectedId) });
        void refreshAll("panel-ready");
        break;
      case "searchCity": {
        const query = typeof message.query === "string" ? message.query.trim().slice(0, 80) : "";
        if (query.length < 2) {
          pushTo(handle, { type: "searchResults", query, results: [] });
          break;
        }
        pushTo(handle, { type: "searchLoading", query });
        try {
          pushTo(handle, { type: "searchResults", query, results: await searchCities(query) });
        } catch (error) {
          pushTo(handle, {
            type: "searchError",
            query,
            message: error instanceof Error ? error.message : "도시를 검색하지 못했어요.",
          });
        }
        break;
      }
      case "addCity":
        await addCity(message.city, handle);
        break;
      case "removeCity": {
        const cityId = typeof message.cityId === "string" ? message.cityId : "";
        if (!state.cities.some((city) => city.id === cityId)) break;
        state.cities = state.cities.filter((city) => city.id !== cityId);
        delete state.snapshots[cityId];
        if (state.primaryId === cityId) state.primaryId = state.cities[0]?.id || null;
        if (selectedId === cityId) selectedId = state.primaryId;
        await persist();
        pushState({ removedCityId: cityId });
        break;
      }
      case "setPrimary": {
        const cityId = typeof message.cityId === "string" ? message.cityId : "";
        if (!state.cities.some((city) => city.id === cityId)) break;
        state.primaryId = cityId;
        selectedId = cityId;
        await persist();
        pushState({ primaryChanged: true });
        break;
      }
      case "reorder": {
        const cityId = typeof message.cityId === "string" ? message.cityId : "";
        const direction = message.direction === "up" ? -1 : message.direction === "down" ? 1 : 0;
        const index = state.cities.findIndex((city) => city.id === cityId);
        const target = index + direction;
        if (!direction || index < 0 || target < 0 || target >= state.cities.length) break;
        [state.cities[index], state.cities[target]] = [state.cities[target], state.cities[index]];
        await persist();
        pushState({ reordered: true });
        break;
      }
      case "selectCity": {
        const cityId = typeof message.cityId === "string" ? message.cityId : "";
        if (state.cities.some((city) => city.id === cityId)) {
          selectedId = cityId;
          pushState();
        }
        break;
      }
      case "refresh":
        if (typeof message.cityId === "string") await refreshCity(message.cityId, "manual");
        else await refreshAll("manual");
        break;
      default:
        break;
    }
  };

  const directWeather = async (payload) => {
    await loadPromise;
    const text = typeof payload?.text === "string" ? payload.text.trim() : "";
    if (!isDirectWeatherQuestion(text)) return undefined;
    let city = extractRequestedCity(text, state.cities);
    if (!city) {
      const looseName = extractLooseCityName(text);
      if (looseName) {
        try {
          city = (await searchCities(looseName))[0] || null;
        } catch {
          city = null;
        }
      }
    }
    city ||= state.cities.find((item) => item.id === state.primaryId) || null;
    if (!city) return "먼저 Weather 패널에서 관심 도시를 등록해 주세요.";
    try {
      const registered = state.cities.some((item) => item.id === city.id);
      const result = registered
        ? await ensureFresh(city)
        : { snapshot: await fetchWeather(city), fresh: true };
      if (!result.snapshot) return `${city.name} 날씨를 불러오지 못했어요. 네트워크를 확인해 주세요.`;
      const answer = formatDirectAnswer(city, result.snapshot, dayOffsetInText(text));
      return result.fresh ? answer : `${answer} 마지막으로 확인한 정보예요.`;
    } catch {
      const cached = state.snapshots[city.id];
      return cached
        ? `${formatDirectAnswer(city, cached, dayOffsetInText(text))} 마지막으로 확인한 정보예요.`
        : `${city.name} 날씨를 불러오지 못했어요. 네트워크를 확인해 주세요.`;
    }
  };

  ctx.actions.registerAction({
    id: "openPalette",
    callback: (payload) => openPalette(typeof payload?.cityId === "string" ? payload.cityId : null),
  });
  ctx.actions.registerAction({ id: "weather", callback: directWeather });
  ctx.commands.addCommand({
    id: "weather",
    title: "날씨 바로 확인",
    matchers: [{ type: "regex", pattern: DIRECT_WEATHER_PATTERN, priority: 40 }],
    backend: { type: "builtin", handler: "dap.weather.weather" },
  });
  ctx.radialMenu.addItem({
    itemId: "weather",
    label: "날씨",
    actionId: "openPalette",
    priority: 45,
    icon: "assets/icon.png",
  });
  ctx.aiContext.contribute({
    id: "weather_snapshot",
    provider: async () => {
      await loadPromise;
      return compactContext(state);
    },
  });

  // A card refresh calls this without a model and the host cuts it at 5 seconds, so it answers from
  // the stored snapshots and refetches an older city in the background instead of waiting on the network.
  ctx.tools?.register({
    id: "forecast",
    description: "등록한 관심 도시들의 지금 날씨와 3일 예보를 돌려준다(기온 °C, 바람 km/h, 강수확률 %). city를 주면 등록한 도시 중 그 이름의 도시만 준다. 저장된 값을 바로 주며, 15분보다 오래된 도시는 stale: true를 붙이고 뒤에서 다시 받는다.",
    input: {
      city: { type: "string", description: "등록한 도시 이름(예: 서울). 비우면 모든 도시" },
    },
    readOnly: true,
    run: async (input) => {
      await loadPromise;
      const query = typeof input?.city === "string" ? input.city.trim() : "";
      const cities = query ? [extractRequestedCity(query, state.cities)].filter(Boolean) : state.cities;
      if (cities.length === 0) {
        return {
          cities: [],
          error: query ? "등록한 도시 중에 그 도시가 없어요." : "먼저 Weather 패널에서 관심 도시를 등록해 주세요.",
        };
      }
      const now = Date.now();
      return {
        cities: cities.map((city) => {
          const snapshot = state.snapshots[city.id];
          const stale = !snapshot || now - snapshot.updatedAt >= OPEN_REFRESH_MS;
          if (stale) void refreshCity(city.id, "tool");
          return forecastCity(city, city.id === state.primaryId, snapshot, stale);
        }),
      };
    },
  });

  const backgroundTimer = setInterval(() => void refreshAll("background"), BACKGROUND_REFRESH_MS);
  backgroundTimer.unref?.();
  void loadPromise.then(() => {
    pushState();
    void refreshAll("activation");
  });

  return () => {
    disposed = true;
    clearInterval(backgroundTimer);
    if (openRefreshTimer) clearInterval(openRefreshTimer);
    paletteOff?.();
    palette?.close();
  };
}

export const __test = {
  MAX_CITIES,
  STALE_MS,
  buildSnapshot,
  compactContext,
  dayOffsetInText,
  extractLooseCityName,
  formatDirectAnswer,
  geocodeQuery,
  isDirectWeatherQuestion,
  normalizeState,
  publicState,
  temperatureFlag,
  weatherKind,
  weatherLabel,
};
