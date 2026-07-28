(() => {
  "use strict";

  const surface = document.body.dataset.surface;
  const trayBridge = {
    postMessage(message) {
      window.parent.postMessage({ source: "dap-tray-panel", type: "message", message }, "*");
    },
    onMessage(handler) {
      const listener = (event) => {
        if (event.source !== window.parent) return;
        const payload = event.data;
        if (payload?.source !== "dap-host" || payload.type !== "message") return;
        handler(payload.message);
      };
      window.addEventListener("message", listener);
      return () => window.removeEventListener("message", listener);
    },
  };
  const bridge = surface === "tray" ? trayBridge : window.dapPalette;
  const app = document.getElementById("app");
  const liveStatus = document.getElementById("live-status");
  let model = {
    cities: [],
    primaryId: null,
    selectedId: null,
    maxCities: 8,
    loadingCityIds: [],
    errorsByCity: {},
  };
  let searchTimer = null;
  let carouselResizeObserver = null;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const send = (message) => bridge?.postMessage?.(message);
  const announce = (text) => {
    if (liveStatus) liveStatus.textContent = text;
  };

  const icon = (kind, isDay, label, decorative = false) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "weather-icon");
    svg.setAttribute("focusable", "false");
    if (decorative) {
      svg.setAttribute("aria-hidden", "true");
    } else {
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", label || "날씨");
    }
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    const symbol = kind === "clear" ? (isDay ? "clear-day" : "clear-night") : kind || "overcast";
    use.setAttribute("href", `../assets/weather-symbols.svg#${symbol}`);
    svg.append(use);
    return svg;
  };

  const relativeTime = (timestamp) => {
    if (!timestamp) return "아직 갱신되지 않음";
    const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
    if (minutes < 1) return "방금 갱신";
    if (minutes < 60) return `${minutes}분 전 갱신`;
    return `${Math.floor(minutes / 60)}시간 전 갱신`;
  };

  const temperatureText = (value) => value === null || value === undefined ? "–" : `${value}°`;
  const weatherCity = (id) => model.cities.find((city) => city.id === id);
  const cityAvailabilityText = (city, compact = false) => {
    const error = model.errorsByCity?.[city.id];
    if (error) return compact ? "업데이트 실패" : `날씨를 불러오지 못했어요 · ${error}`;
    if (model.loadingCityIds?.includes(city.id)) return compact ? "불러오는 중" : "날씨를 불러오는 중…";
    return compact ? "정보 없음" : "저장된 날씨가 없어요.";
  };
  const localTime = (city) => {
    try {
      return new Intl.DateTimeFormat("ko-KR", {
        timeZone: city.timezone === "auto" ? undefined : city.timezone,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date());
    } catch {
      return "";
    }
  };

  function renderTray() {
    const empty = document.getElementById("tray-empty");
    const weather = document.getElementById("tray-weather");
    const primary = weatherCity(model.primaryId) || model.cities[0];
    empty.hidden = Boolean(primary);
    weather.hidden = !primary;
    app.className = "app tray-app";
    if (!primary) return;

    const snapshot = primary.snapshot;
    if (snapshot) {
      app.classList.add(`theme-${snapshot.kind}`);
      if (!snapshot.isDay) app.classList.add("theme-night");
      if (snapshot.temperatureFlag !== "normal") app.classList.add(`flag-${snapshot.temperatureFlag}`);
    }

    const primaryCard = document.getElementById("primary-card");
    primaryCard.replaceChildren();
    const copy = el("div");
    copy.append(
      el("div", "tray-place", `${primary.name}${localTime(primary) ? ` · ${localTime(primary)}` : ""}`),
      el("div", "tray-temp", temperatureText(snapshot?.temperature)),
      el("div", "tray-condition",
        snapshot
          ? `${snapshot.label}${snapshot.temperatureFlag === "hot" ? " · 더움" : snapshot.temperatureFlag === "cold" ? " · 추움" : ""} · 체감 ${temperatureText(snapshot.apparentTemperature)} · ${temperatureText(snapshot.days?.[0]?.low)} / ${temperatureText(snapshot.days?.[0]?.high)}`
          : cityAvailabilityText(primary)),
    );
    primaryCard.append(copy, icon(snapshot?.kind, snapshot?.isDay ?? true, snapshot?.label, true));
    primaryCard.setAttribute("aria-label", `${primary.name} 상세 날씨 보기`);
    primaryCard.onclick = () => send({ type: "selectCity", cityId: primary.id });

    const carousel = document.getElementById("mini-carousel");
    const minis = document.getElementById("mini-cities");
    const previous = document.getElementById("mini-prev");
    const next = document.getElementById("mini-next");
    const secondaryCities = model.cities.filter((item) => item.id !== primary.id);
    minis.replaceChildren();
    minis.scrollLeft = 0;
    carousel.hidden = secondaryCities.length === 0;
    const showCarouselControls = secondaryCities.length > 3;
    carousel.className = `mini-carousel${showCarouselControls ? " has-controls" : ""}`;
    previous.hidden = !showCarouselControls;
    next.hidden = !showCarouselControls;
    previous.disabled = true;
    next.disabled = !showCarouselControls;
    const updateCarouselButtons = () => {
      if (!showCarouselControls) return;
      previous.disabled = minis.scrollLeft <= 1;
      next.disabled = minis.scrollLeft + minis.clientWidth >= minis.scrollWidth - 1;
    };
    const moveCarousel = (direction) => {
      const distance = Math.max(90, minis.clientWidth - 52);
      const reduceMotion = typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      minis.scrollBy({ left: direction * distance, behavior: reduceMotion ? "auto" : "smooth" });
    };
    previous.onclick = () => moveCarousel(-1);
    next.onclick = () => moveCarousel(1);
    minis.onscroll = updateCarouselButtons;
    carouselResizeObserver?.disconnect();
    carouselResizeObserver = typeof ResizeObserver === "function"
      ? new ResizeObserver(updateCarouselButtons)
      : null;
    carouselResizeObserver?.observe(minis);
    for (const city of secondaryCities) {
      const button = el("button", "mini-city");
      button.type = "button";
      const summary = el("span", "mini-summary");
      summary.append(
        icon(city.snapshot?.kind, city.snapshot?.isDay ?? true, city.snapshot?.label, true),
        el("span", "", city.snapshot?.label || cityAvailabilityText(city, true)),
      );
      button.append(
        el("span", "", city.name),
        el("strong", "", temperatureText(city.snapshot?.temperature)),
        summary,
      );
      button.setAttribute(
        "aria-label",
        `${city.name} ${temperatureText(city.snapshot?.temperature)} ${city.snapshot?.label || "정보 없음"} 상세 보기`,
      );
      button.onclick = () => send({ type: "selectCity", cityId: city.id });
      minis.append(button);
    }
    updateCarouselButtons();
    document.getElementById("tray-updated").textContent = snapshot
      ? `${relativeTime(snapshot.updatedAt)}${snapshot.stale ? " · 오래된 정보" : ""}`
      : model.errorsByCity?.[primary.id]
        ? `오프라인 · ${model.errorsByCity[primary.id]}`
        : cityAvailabilityText(primary);
  }

  function card(city, index) {
    const wrapper = el(
      "article",
      `city-card kind-${city.snapshot?.kind || "overcast"} flag-${city.snapshot?.temperatureFlag || "normal"}`,
    );
    wrapper.setAttribute("role", "listitem");
    wrapper.setAttribute("aria-busy", model.loadingCityIds.includes(city.id) ? "true" : "false");
    if (city.id === model.selectedId) wrapper.classList.add("selected");
    if (city.snapshot && !city.snapshot.isDay) wrapper.classList.add("night");

    const button = el("button", "city-card-main");
    button.type = "button";
    button.setAttribute("aria-pressed", city.id === model.selectedId ? "true" : "false");
    button.setAttribute("aria-label", `${city.name} 상세 날씨 선택`);
    const top = el("div", "city-card-top");
    top.append(el("span", "city-card-name", city.name));
    const badges = el("span");
    if (city.primary) badges.append(el("span", "primary-badge", "기본"));
    if (city.id === model.selectedId) badges.append(el("span", "selected-badge", "선택됨"));
    top.append(badges);
    const weather = el("div", "city-card-weather");
    weather.append(
      icon(city.snapshot?.kind, city.snapshot?.isDay ?? true, city.snapshot?.label, true),
      el("div", "city-card-temp", temperatureText(city.snapshot?.temperature)),
    );
    button.append(
      top,
      weather,
      el("div", "city-card-state", city.snapshot?.label || cityAvailabilityText(city, true)),
    );
    button.onclick = () => send({ type: "selectCity", cityId: city.id });
    wrapper.append(button);
    if (model.errorsByCity[city.id]) {
      wrapper.append(el("p", "city-card-error", model.errorsByCity[city.id]));
    }
    return wrapper;
  }

  function metric(label, value) {
    const node = el("div", "metric");
    node.append(el("span", "", label), el("strong", "", value));
    return node;
  }

  function forecastLabel(date, index) {
    if (index === 0) return "오늘";
    if (index === 1) return "내일";
    if (index === 2) return "모레";
    try {
      return new Intl.DateTimeFormat("ko-KR", { weekday: "short" }).format(new Date(`${date}T12:00:00`));
    } catch {
      return date;
    }
  }

  function renderDetail() {
    const target = document.getElementById("detail");
    const city = weatherCity(model.selectedId) || weatherCity(model.primaryId) || model.cities[0];
    target.replaceChildren();
    if (!city) return;
    const snap = city.snapshot;
    if (!snap) {
      const unavailable = el("div", `empty-state${model.errorsByCity?.[city.id] ? " offline-state" : ""}`);
      unavailable.setAttribute("role", model.errorsByCity?.[city.id] ? "alert" : "status");
      unavailable.append(
        el("h2", "", model.errorsByCity?.[city.id]
          ? `${city.name} 날씨를 불러오지 못했어요`
          : `${city.name} ${cityAvailabilityText(city)}`),
      );
      if (model.errorsByCity?.[city.id]) {
        unavailable.append(el("p", "", model.errorsByCity[city.id]));
        const retry = el("button", "button primary", "다시 시도");
        retry.type = "button";
        retry.onclick = () => send({ type: "refresh", cityId: city.id });
        unavailable.append(retry);
      }
      target.append(unavailable);
      return;
    }
    const scene = el(
      "article",
      `weather-scene kind-${snap.kind} flag-${snap.temperatureFlag}${snap.isDay ? "" : " night"}`,
    );
    const top = el("div", "scene-top");
    const place = el("div");
    place.append(
      el("div", "scene-place", city.name),
        el("div", "scene-location", [
          city.admin1,
          city.country,
          localTime(city) ? `현지 ${localTime(city)}` : "",
        ].filter(Boolean).join(" · ")),
    );
    top.append(place);

    const current = el("div", "current-row");
    const copy = el("div", "current-copy");
    const labels = el("div", "current-label", snap.label);
    if (snap.temperatureFlag === "hot") labels.append(" · 더움");
    if (snap.temperatureFlag === "cold") labels.append(" · 추움");
    copy.append(
      labels,
      el(
        "div",
        "current-range",
        `최저 ${temperatureText(snap.days?.[0]?.low)} · 최고 ${temperatureText(snap.days?.[0]?.high)}`,
      ),
      el("div", "current-apparent", `체감 ${temperatureText(snap.apparentTemperature)} · ${relativeTime(snap.updatedAt)}`),
    );
    const currentIcon = icon(snap.kind, snap.isDay, snap.label, true);
    currentIcon.classList.add("current-icon");
    current.append(el("div", "current-temperature", temperatureText(snap.temperature)), copy, currentIcon);

    const metrics = el("div", "metrics");
    metrics.append(
      metric("습도", snap.humidity === null ? "–" : `${snap.humidity}%`),
      metric("바람", snap.windSpeed === null ? "–" : `${snap.windSpeed} km/h`),
      metric("강수확률", snap.precipitationProbability === null ? "–" : `${snap.precipitationProbability}%`),
    );
    const forecast = el("div", "forecast");
    for (const [index, day] of (snap.days || []).entries()) {
      const item = el("div", "forecast-day");
      const dayIcon = icon(day.kind, true, day.label, true);
      dayIcon.classList.add("forecast-icon");
      const precipitation = el(
        "span",
        "forecast-precipitation",
        Number(day.precipitationProbability) > 0 ? `${day.precipitationProbability}%` : "\u00a0",
      );
      if (Number(day.precipitationProbability) <= 0) precipitation.setAttribute("aria-hidden", "true");
      item.append(
        el("span", "forecast-label", forecastLabel(day.date, index)),
        dayIcon,
        el("span", "forecast-condition", day.label),
        precipitation,
        el("strong", "", `${temperatureText(day.low)} / ${temperatureText(day.high)}`),
      );
      forecast.append(item);
    }
    scene.append(top, current, forecast, metrics);

    const actions = el("div", "detail-actions");
    const cityIndex = model.cities.findIndex((item) => item.id === city.id);
    const refresh = el("button", "button detail-refresh", "이 도시 새로고침");
    refresh.type = "button";
    refresh.onclick = () => send({ type: "refresh", cityId: city.id });
    const primary = el("button", "button detail-primary", city.primary ? "기본 도시" : "기본 도시로");
    primary.type = "button";
    primary.disabled = city.primary;
    primary.onclick = () => send({ type: "setPrimary", cityId: city.id });
    const moveUp = el("button", "button detail-reorder", "앞으로 이동");
    moveUp.type = "button";
    moveUp.disabled = cityIndex <= 0;
    moveUp.onclick = () => send({ type: "reorder", cityId: city.id, direction: "up" });
    const moveDown = el("button", "button detail-reorder", "뒤로 이동");
    moveDown.type = "button";
    moveDown.disabled = cityIndex < 0 || cityIndex === model.cities.length - 1;
    moveDown.onclick = () => send({ type: "reorder", cityId: city.id, direction: "down" });
    const remove = el("button", "button detail-remove", "도시 삭제");
    remove.type = "button";
    remove.onclick = () => {
      if (window.confirm(`${city.name}을(를) 관심 도시에서 삭제할까요?`)) {
        send({ type: "removeCity", cityId: city.id });
      }
    };
    actions.append(refresh, primary, moveUp, moveDown, remove);
    scene.append(actions);

    if (snap.stale) scene.append(el("p", "detail-error", "45분 이상 지난 정보예요. 마지막 성공 데이터를 표시하고 있습니다."));
    if (model.errorsByCity[city.id]) scene.append(el("p", "detail-error", model.errorsByCity[city.id]));
    target.append(scene);
  }

  function renderPalette() {
    const empty = document.getElementById("empty");
    const grid = document.getElementById("city-grid");
    const count = document.getElementById("city-count");
    count.textContent = `${model.cities.length} / ${model.maxCities}`;
    empty.hidden = model.cities.length > 0;
    grid.replaceChildren(...model.cities.map(card));
    renderDetail();
  }

  function showSearch(force) {
    const panel = document.getElementById("search-panel");
    const willShow = force === undefined ? panel.hidden : Boolean(force);
    panel.hidden = !willShow;
    document.getElementById("toggle-search")?.setAttribute("aria-expanded", String(willShow));
    if (willShow) {
      const input = document.getElementById("city-query");
      window.setTimeout(() => input.focus(), 0);
    }
  }

  function renderSearchResults(message) {
    const status = document.getElementById("search-status");
    const list = document.getElementById("search-results");
    list.replaceChildren();
    if (!message.results?.length) {
      status.textContent = "검색 결과가 없어요. 도시 이름을 다르게 입력해 보세요.";
      return;
    }
    status.textContent = `${message.results.length}개 도시를 찾았어요.`;
    for (const city of message.results) {
      const item = el("li");
      const button = el("button", "search-result");
      button.type = "button";
      button.append(
        el("strong", "", city.name),
        el("span", "", [city.admin1, city.country].filter(Boolean).join(" · ")),
      );
      button.onclick = () => {
        send({ type: "addCity", city });
        status.textContent = `${city.name}을(를) 추가하는 중…`;
      };
      item.append(button);
      list.append(item);
    }
  }

  function onMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "state") {
      model = message.state || model;
      app.setAttribute("aria-busy", model.loadingCityIds?.length ? "true" : "false");
      if (surface === "tray") renderTray();
      else {
        renderPalette();
        if (message.addMode) showSearch(true);
      }
      if (message.notice) announce(message.notice);
      const cityErrors = Object.values(model.errorsByCity || {});
      if (cityErrors.length) announce(cityErrors.join(" "));
    } else if (surface === "palette" && message.type === "searchLoading") {
      document.getElementById("search-status").textContent = "도시를 찾는 중…";
      document.getElementById("search-results").replaceChildren();
    } else if (surface === "palette" && message.type === "searchResults") {
      renderSearchResults(message);
    } else if (surface === "palette" && message.type === "searchError") {
      document.getElementById("search-status").textContent = message.message;
    } else if (message.type === "error") {
      announce(message.message || "요청을 처리하지 못했어요.");
      if (surface === "palette") document.getElementById("search-status").textContent = message.message;
    }
  }

  if (!bridge) {
    app.setAttribute("aria-busy", "false");
    announce("DAP Weather 브리지를 사용할 수 없습니다.");
    return;
  }

  bridge.onMessage(onMessage);
  if (surface === "tray") {
    document.getElementById("refresh-all").onclick = () => send({ type: "refresh" });
    document.getElementById("open-add").onclick = () => send({ type: "openAddCity" });
    document.getElementById("tray-empty-add").onclick = () => send({ type: "openAddCity" });
    document.getElementById("open-details").onclick = () => send({ type: "openDetails", cityId: model.primaryId });
  } else {
    document.getElementById("close").onclick = () => window.dapPalette.close();
    document.getElementById("refresh-all").onclick = () => send({ type: "refresh" });
    document.getElementById("toggle-search").onclick = () => showSearch();
    document.getElementById("empty-add").onclick = () => showSearch(true);
    const form = document.getElementById("search-form");
    const input = document.getElementById("city-query");
    const runSearch = () => {
      const query = input.value.trim();
      if (query.length < 2) {
        document.getElementById("search-status").textContent = "두 글자 이상 입력해 주세요.";
        return;
      }
      send({ type: "searchCity", query });
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      runSearch();
    };
    input.oninput = () => {
      window.clearTimeout(searchTimer);
      if (input.value.trim().length < 2) return;
      searchTimer = window.setTimeout(runSearch, 450);
    };
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") window.dapPalette.close();
    });
  }
  send({ type: "ready", surface });
})();
