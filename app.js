/* global L */

const STORAGE_KEY = "tumultuo-state-v1";
const SHARE_PARAM = "share";
const SHARE_VERSION = 1;
const DEFAULT_CENTER = [-14.235, -51.9253];
const NOMINATIM_URL = "https://nominatim.openstreetmap.org";
const PHOTON_URL = "https://photon.komoot.io/api/";
const OSRM_URL = "https://router.project-osrm.org";
const ROUTE_GROUP_MAX_SPREAD = 120;
const ROUTE_GROUP_COLORS = ["#4b8cff", "#ff765f", "#d4f641", "#b77cff", "#39d6c5", "#ffb84d"];
const ROUTE_AREA_SAMPLE_METERS = 1400;
const ROUTE_AREA_MAX_SAMPLES = 10;

let shareUrlActive = false;
const state = loadState();
const layers = {
  origin: null,
  stops: L.layerGroup(),
  areas: L.layerGroup(),
  routeAreas: L.layerGroup(),
  route: null,
  preview: null,
};

let map;
let pickingOrigin = false;
let geocodeQueue = Promise.resolve();
let routeRequestId = 0;
let searchRequestId = 0;
let searchDebounce = null;
let searchAbortController = null;
let searchResults = [];
let activeSearchIndex = -1;
let editingAddressId = null;
let currentRouteSummary = null;
let routeNeighborhoods = [];
const searchCache = new Map();
const neighborhoodGeometryCache = new Map();
const routePointAreaCache = new Map();
const neighborhoodLookupPromises = new Map();

const elements = {
  addressCount: document.querySelector("#addressCount"),
  addressEmptyState: document.querySelector("#addressEmptyState"),
  addressForm: document.querySelector("#addressForm"),
  addressList: document.querySelector("#addressList"),
  addressToolbar: document.querySelector("#addressToolbar"),
  archiveAllAddressesButton: document.querySelector("#archiveAllAddressesButton"),
  addressSubmitLabel: document.querySelector("#addressSubmitLabel"),
  cancelAddressEditButton: document.querySelector("#cancelAddressEditButton"),
  cancelMapPickButton: document.querySelector("#cancelMapPickButton"),
  changeOriginButton: document.querySelector("#changeOriginButton"),
  cityInput: document.querySelector("#cityInput"),
  clearAddressesButton: document.querySelector("#clearAddressesButton"),
  fitMapButton: document.querySelector("#fitMapButton"),
  globalSearch: document.querySelector("#globalSearch"),
  globalSearchInput: document.querySelector("#globalSearchInput"),
  historyCount: document.querySelector("#historyCount"),
  historyList: document.querySelector("#historyList"),
  historySection: document.querySelector("#historySection"),
  locateButton: document.querySelector("#locateButton"),
  mapHint: document.querySelector("#mapHint"),
  neighborhoodOrderList: document.querySelector("#neighborhoodOrderList"),
  neighborhoodOrderOverlay: document.querySelector("#neighborhoodOrderOverlay"),
  neighborhoodOrderSummary: document.querySelector("#neighborhoodOrderSummary"),
  neighborhoodForm: document.querySelector("#neighborhoodForm"),
  neighborhoodInput: document.querySelector("#neighborhoodInput"),
  neighborhoodList: document.querySelector("#neighborhoodList"),
  originLabel: document.querySelector("#originLabel"),
  originModal: document.querySelector("#originModal"),
  originModalClose: document.querySelector("#originModalClose"),
  originSummary: document.querySelector("#originSummary"),
  pickOnMapButton: document.querySelector("#pickOnMapButton"),
  routeCard: document.querySelector("#routeCard"),
  routeCardLabel: document.querySelector("#routeCardLabel"),
  routeDistance: document.querySelector("#routeDistance"),
  routeDuration: document.querySelector("#routeDuration"),
  routeGroupingButton: document.querySelector("#routeGroupingButton"),
  routeGroupingSummary: document.querySelector("#routeGroupingSummary"),
  searchPopover: document.querySelector("#searchPopover"),
  searchResults: document.querySelector("#searchResults"),
  searchSpinner: document.querySelector("#searchSpinner"),
  shareMapButton: document.querySelector("#shareMapButton"),
  toastRegion: document.querySelector("#toastRegion"),
  useLocationButton: document.querySelector("#useLocationButton"),
};

init();

function init() {
  initializeMap();
  bindEvents();
  renderOrigin();
  renderNeighborhoods();
  renderAddresses();
  renderHistory();

  if (state.origin) {
    if (!elements.cityInput.value) elements.cityInput.value = state.origin.city || "";
    setTimeout(fitAll, 250);
  } else if (shareUrlActive) {
    setTimeout(fitAll, 250);
  } else {
    openOriginModal(false);
  }

  refreshRoute();

  if (shareUrlActive) {
    showToast("Rotas e bairros carregados pelo link compartilhado.");
    hydrateSharedNeighborhoods();
  }
}

function defaultState() {
  return { origin: null, neighborhoods: [], addresses: [], history: [], autoGroupRoutes: true };
}

function loadState() {
  let storedState = defaultState();
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
    storedState = {
      origin: parsed?.origin || null,
      neighborhoods: Array.isArray(parsed?.neighborhoods) ? parsed.neighborhoods : [],
      addresses: Array.isArray(parsed?.addresses) ? parsed.addresses : [],
      history: Array.isArray(parsed?.history) ? parsed.history : [],
      autoGroupRoutes: parsed?.autoGroupRoutes !== false,
    };
  } catch {
    storedState = defaultState();
  }

  const sharedState = readSharedState();
  if (!sharedState) return storedState;
  shareUrlActive = true;
  return { ...sharedState, history: storedState.history };
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (shareUrlActive) updateShareUrl();
}

function readSharedState() {
  const encoded = new URLSearchParams(window.location.search).get(SHARE_PARAM);
  if (!encoded || encoded.length > 100000) return null;

  try {
    const payload = decodeSharePayload(encoded);
    if (payload?.v !== SHARE_VERSION) return null;

    const origin = readSharedOrigin(payload.o);
    const neighborhoods = Array.isArray(payload.n)
      ? payload.n.slice(0, 100).map(readSharedNeighborhood).filter(Boolean)
      : [];
    const addresses = Array.isArray(payload.a)
      ? payload.a.slice(0, 100).map(readSharedAddress).filter(Boolean)
      : [];

    if (!origin && !neighborhoods.length && !addresses.length) return null;
    return {
      origin,
      neighborhoods,
      addresses,
      history: [],
      autoGroupRoutes: payload.g !== 0,
    };
  } catch {
    return null;
  }
}

function readSharedOrigin(value) {
  if (!Array.isArray(value) || !validCoordinates(value[0], value[1])) return null;
  return {
    lat: Number(value[0]),
    lon: Number(value[1]),
    label: sharedText(value[2], "Ponto de partida"),
    city: sharedText(value[3]),
    updatedAt: new Date().toISOString(),
  };
}

function readSharedNeighborhood(value) {
  if (!Array.isArray(value)) return null;
  const name = sharedText(value[0]);
  if (!name) return null;
  const center = validCoordinates(value[1], value[2])
    ? [Number(value[1]), Number(value[2])]
    : null;
  return {
    id: cryptoId(),
    name,
    center,
    geojson: null,
    status: center ? "ready" : "pending",
    source: "manual",
    fromShare: true,
  };
}

function readSharedAddress(value) {
  if (!Array.isArray(value) || !validCoordinates(value[4], value[5])) return null;
  const street = sharedText(value[0]);
  if (!street) return null;
  return {
    id: cryptoId(),
    street,
    number: sharedText(value[1], "s/n"),
    neighborhood: sharedText(value[2], "Não informado"),
    city: sharedText(value[3], "Não informada"),
    lat: Number(value[4]),
    lon: Number(value[5]),
    addedAt: validIsoDate(value[6]) ? value[6] : new Date().toISOString(),
    status: "ready",
  };
}

function createSharePayload() {
  return {
    v: SHARE_VERSION,
    o: state.origin
      ? [roundCoordinate(state.origin.lat), roundCoordinate(state.origin.lon), state.origin.label, state.origin.city]
      : null,
    n: state.neighborhoods
      .filter((item) => item.status === "ready")
      .map((item) => [
        item.name,
        Number.isFinite(item.center?.[0]) ? roundCoordinate(item.center[0]) : null,
        Number.isFinite(item.center?.[1]) ? roundCoordinate(item.center[1]) : null,
      ]),
    a: state.addresses
      .filter((item) => item.status === "ready" && validCoordinates(item.lat, item.lon))
      .map((item) => [
        item.street,
        item.number,
        item.neighborhood,
        item.city,
        roundCoordinate(item.lat),
        roundCoordinate(item.lon),
        item.addedAt,
      ]),
    g: state.autoGroupRoutes ? 1 : 0,
  };
}

function updateShareUrl() {
  const url = new URL(window.location.href);
  url.searchParams.set(SHARE_PARAM, encodeSharePayload(createSharePayload()));
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  return url.href;
}

async function shareActiveMap() {
  const hasActiveContent = state.neighborhoods.some((item) => item.status === "ready")
    || state.addresses.some((item) => item.status === "ready");
  if (!hasActiveContent) {
    showToast("Adicione ao menos um bairro ou endereço antes de compartilhar.", "error");
    return;
  }

  shareUrlActive = true;
  const url = updateShareUrl();
  try {
    await navigator.clipboard.writeText(url);
    showToast("Link das rotas e bairros copiado.");
  } catch {
    window.prompt("Copie o link para compartilhar:", url);
  }
}

function encodeSharePayload(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function decodeSharePayload(encoded) {
  const normalized = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function validCoordinates(lat, lon) {
  if (lat === null || lat === undefined || lat === ""
    || lon === null || lon === undefined || lon === "") return false;
  const numericLat = Number(lat);
  const numericLon = Number(lon);
  return Number.isFinite(numericLat) && Number.isFinite(numericLon)
    && numericLat >= -90 && numericLat <= 90
    && numericLon >= -180 && numericLon <= 180;
}

function sharedText(value, fallback = "") {
  const textValue = String(value ?? "").trim().slice(0, 300);
  return textValue || fallback;
}

function validIsoDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function roundCoordinate(value) {
  return Number(Number(value).toFixed(6));
}

function initializeMap() {
  map = L.map("map", {
    center: state.origin ? [state.origin.lat, state.origin.lon] : DEFAULT_CENTER,
    zoom: state.origin ? 13 : 4,
    zoomControl: false,
    preferCanvas: true,
  });

  map.createPane("routeAreasPane");
  map.getPane("routeAreasPane").style.zIndex = "390";
  map.getPane("routeAreasPane").style.pointerEvents = "none";
  map.createPane("areasPane");
  map.getPane("areasPane").style.zIndex = "395";

  L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: "abcd",
    maxZoom: 20,
  }).addTo(map);

  L.control.zoom({ position: "bottomleft" }).addTo(map);
  layers.routeAreas.addTo(map);
  layers.areas.addTo(map);
  layers.stops.addTo(map);
  map.on("click", handleMapClick);

  const mapResizeObserver = new ResizeObserver(() => map.invalidateSize({ pan: false }));
  mapResizeObserver.observe(document.querySelector("#map"));
}

function bindEvents() {
  elements.neighborhoodForm.addEventListener("submit", handleNeighborhoodSubmit);
  elements.addressForm.addEventListener("submit", handleAddressSubmit);
  elements.changeOriginButton.addEventListener("click", () => openOriginModal(true));
  elements.originModalClose.addEventListener("click", closeOriginModal);
  elements.pickOnMapButton.addEventListener("click", beginMapPick);
  elements.cancelMapPickButton.addEventListener("click", cancelMapPick);
  elements.useLocationButton.addEventListener("click", useCurrentLocation);
  elements.locateButton.addEventListener("click", useCurrentLocation);
  elements.fitMapButton.addEventListener("click", fitAll);
  elements.shareMapButton.addEventListener("click", shareActiveMap);
  elements.archiveAllAddressesButton.addEventListener("click", archiveAllAddresses);
  elements.clearAddressesButton.addEventListener("click", clearAllAddresses);
  elements.routeGroupingButton.addEventListener("click", toggleRouteGrouping);
  elements.neighborhoodList.addEventListener("click", handleNeighborhoodListClick);
  elements.addressList.addEventListener("click", handleAddressListClick);
  elements.cancelAddressEditButton.addEventListener("click", cancelAddressEdit);
  elements.historyList.addEventListener("click", handleHistoryListClick);
  elements.globalSearchInput.addEventListener("input", handleGlobalSearchInput);
  elements.globalSearchInput.addEventListener("keydown", handleGlobalSearchKeydown);
  elements.globalSearchInput.addEventListener("focus", handleGlobalSearchFocus);
  elements.searchResults.addEventListener("pointerover", handleSearchResultVisit);
  elements.searchResults.addEventListener("mousedown", handleSearchResultSelect);
  document.addEventListener("pointerdown", handleOutsideSearchClick);
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      elements.globalSearchInput.focus();
      elements.globalSearchInput.select();
      handleGlobalSearchFocus();
      return;
    }
    if (event.key === "Escape") {
      if (!elements.searchPopover.hidden) closeGlobalSearch();
      else if (pickingOrigin) cancelMapPick();
      else if (!elements.originModal.hidden && state.origin) closeOriginModal();
    }
  });
}

function handleGlobalSearchInput() {
  window.clearTimeout(searchDebounce);
  const query = elements.globalSearchInput.value.trim();
  if (query.length < 2) {
    searchResults = [];
    activeSearchIndex = -1;
    if (query) renderSearchMessage("Digite mais um caractere para buscar.");
    else closeGlobalSearch();
    return;
  }

  searchResults = [];
  activeSearchIndex = -1;
  renderSearchResults(true);
  searchDebounce = window.setTimeout(() => runGlobalSearch(query), 420);
}

function handleGlobalSearchFocus() {
  const query = elements.globalSearchInput.value.trim();
  if (query.length >= 2) renderSearchResults(Boolean(searchDebounce));
  else renderSearchMessage("Busque uma rua, endereço completo ou bairro.");
}

function handleGlobalSearchKeydown(event) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    if (!searchResults.length) return;
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const next = activeSearchIndex < 0
      ? direction > 0 ? 0 : searchResults.length - 1
      : (activeSearchIndex + direction + searchResults.length) % searchResults.length;
    setActiveSearchResult(next, true);
    return;
  }

  if (event.key === "Enter") {
    event.preventDefault();
    const index = activeSearchIndex >= 0 ? activeSearchIndex : 0;
    if (searchResults[index]) selectSearchResult(searchResults[index]);
    return;
  }

  if (event.key === "Escape") {
    event.preventDefault();
    closeGlobalSearch();
  }
}

function handleSearchResultVisit(event) {
  const option = event.target.closest("[data-search-index]");
  if (!option) return;
  const index = Number(option.dataset.searchIndex);
  if (index !== activeSearchIndex) setActiveSearchResult(index, true);
}

function handleSearchResultSelect(event) {
  const option = event.target.closest("[data-search-index]");
  if (!option) return;
  event.preventDefault();
  selectSearchResult(searchResults[Number(option.dataset.searchIndex)]);
}

function handleOutsideSearchClick(event) {
  if (!elements.globalSearch.contains(event.target)) closeGlobalSearch();
}

async function runGlobalSearch(query) {
  const requestId = ++searchRequestId;
  searchDebounce = null;
  searchAbortController?.abort();
  searchAbortController = new AbortController();
  elements.searchSpinner.hidden = false;
  const cacheKey = `${normalizeSearch(query)}|${normalizeSearch(state.origin?.city || "")}`;

  try {
    let remoteResults = searchCache.get(cacheKey);
    if (!remoteResults) {
      const parsed = parseSmartAddress(query);
      const queries = buildSearchQueries(query, parsed);
      const responses = await Promise.all(
        queries.map((item) => searchPhoton(item, parsed, searchAbortController.signal).catch(() => [])),
      );
      remoteResults = responses.flat();

      if (!remoteResults.length && requestId === searchRequestId) {
        const fallback = await searchGeocode(queries[0], { addressDetails: true });
        remoteResults = fallback.map((item) => nominatimToSearchResult(item, parsed));
      }
      remoteResults = dedupeSearchResults(remoteResults).slice(0, 9);
      searchCache.set(cacheKey, remoteResults);
    }

    if (requestId !== searchRequestId || query !== elements.globalSearchInput.value.trim()) return;
    const primaryResults = remoteResults.filter((result) => !matchesActiveAddress(result)).slice(0, 8);
    const archivedResults = searchArchivedEntries(query).slice(0, 2);
    searchResults = mergeSearchResults(primaryResults, archivedResults);
    activeSearchIndex = searchResults.length ? 0 : -1;
    renderSearchResults(false);
    if (activeSearchIndex >= 0) previewSearchResult(searchResults[activeSearchIndex]);
  } catch (error) {
    if (error.name === "AbortError" || requestId !== searchRequestId) return;
    searchResults = searchArchivedEntries(query).slice(0, 4);
    activeSearchIndex = searchResults.length ? 0 : -1;
    if (searchResults.length) renderSearchResults(false);
    else renderSearchMessage("A busca online está indisponível. Tente novamente.", true);
  } finally {
    if (requestId === searchRequestId) elements.searchSpinner.hidden = true;
  }
}

function buildSearchQueries(query, parsed) {
  const city = state.origin?.city || elements.cityInput.value.trim();
  const withCity = city && !normalizeSearch(query).includes(normalizeSearch(city))
    ? `${query}, ${city}`
    : query;
  const queries = [];

  if (parsed.street) {
    const focused = [parsed.street, parsed.number, city].filter(Boolean).join(", ");
    queries.push(focused);
  }
  queries.push(withCity);
  return [...new Set(queries)].slice(0, 2);
}

function parseSmartAddress(query) {
  const compact = query.replace(/[;,]+/g, " ").replace(/\s+/g, " ").trim();
  const numberMatches = [...compact.matchAll(/(?:^|\s)(\d+[a-zA-Z]?(?:[-/]\d+)?)(?=\s|$)/g)];
  const numberMatch = numberMatches.at(-1);
  const number = numberMatch?.[1] || "";
  const roadMatch = compact.match(/\b(?:rua|r\.?|avenida|av\.?|travessa|tv\.?|alameda|estrada|rodovia|praça)\b/i);
  let street = "";
  let areaHint = "";

  if (roadMatch) {
    areaHint = compact.slice(0, roadMatch.index).trim();
    street = compact.slice(roadMatch.index).trim();
    if (numberMatch && numberMatch.index > roadMatch.index) {
      street = compact.slice(roadMatch.index, numberMatch.index).trim();
    }
  } else if (numberMatch) {
    street = compact.replace(numberMatch[0], " ").replace(/\s+/g, " ").trim();
  }

  return { original: compact, number, street, areaHint };
}

async function searchPhoton(query, parsed, signal) {
  const params = new URLSearchParams({ q: query, limit: "10" });
  if (state.origin) {
    params.set("lat", String(state.origin.lat));
    params.set("lon", String(state.origin.lon));
  }
  const response = await fetch(`${PHOTON_URL}?${params}`, { signal });
  if (!response.ok) throw new Error("photon-error");
  const data = await response.json();
  return (data.features || []).map((feature) => photonToSearchResult(feature, parsed));
}

function photonToSearchResult(feature, parsed) {
  const properties = feature.properties || {};
  const [lon, lat] = feature.geometry?.coordinates || [];
  const areaTypes = new Set(["district", "locality", "city", "county", "state"]);
  const isArea = areaTypes.has(properties.type)
    || (properties.osm_key === "boundary" && properties.type !== "street");
  const street = properties.street || (!isArea && properties.type === "street" ? properties.name : "");
  const number = properties.housenumber || (street ? parsed.number : "");
  const title = street
    ? `${street}${number ? `, ${number}` : ""}`
    : properties.name || properties.district || properties.city || "Local no mapa";
  const neighborhood = properties.locality || properties.district || "";
  const subtitle = uniqueText([
    neighborhood,
    properties.city,
    properties.state,
  ]).filter((part) => normalizeSearch(part) !== normalizeSearch(title)).join(" · ");
  const extent = properties.extent;
  const bounds = Array.isArray(extent) && extent.length === 4
    ? [[extent[1], extent[0]], [extent[3], extent[2]]]
    : null;

  return {
    id: `photon-${properties.osm_type || "x"}-${properties.osm_id || `${lat}-${lon}`}`,
    type: isArea ? "area" : "address",
    title,
    subtitle,
    lat: Number(lat),
    lon: Number(lon),
    bounds,
    street: street || properties.name || "Endereço",
    number,
    neighborhood,
    city: properties.city || state.origin?.city || "",
    displayName: uniqueText([title, subtitle]).join(", "),
    osmType: properties.osm_type,
    osmId: properties.osm_id,
    source: "photon",
  };
}

function nominatimToSearchResult(item, parsed) {
  const address = item.address || {};
  const kind = `${item.type || ""} ${item.addresstype || ""}`;
  const areaType = !/road|house|building/.test(item.addresstype || "")
    && /suburb|neighbou?rhood|quarter|borough|residential|city_district/.test(kind);
  const street = address.road || (!areaType ? item.name : "");
  const number = address.house_number || (street ? parsed.number : "");
  const title = areaType
    ? item.name || item.display_name.split(",")[0]
    : `${street || item.name}${number ? `, ${number}` : ""}`;
  const neighborhood = address.neighbourhood || address.suburb || address.quarter || "";
  const city = address.city || address.town || address.municipality || address.village || state.origin?.city || "";
  return {
    id: `nominatim-${item.osm_type}-${item.osm_id}`,
    type: areaType ? "area" : "address",
    title,
    subtitle: uniqueText([neighborhood, city, address.state]).join(" · "),
    lat: Number(item.lat),
    lon: Number(item.lon),
    geojson: item.geojson || null,
    street: street || item.name || "Endereço",
    number,
    neighborhood,
    city,
    displayName: item.display_name,
    osmType: item.osm_type?.charAt(0)?.toUpperCase(),
    osmId: item.osm_id,
    source: "nominatim",
  };
}

function searchArchivedEntries(query) {
  const entries = state.history
    .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lon))
    .map((item) => ({
      id: `archived-address-${item.id}`,
      type: "address",
      title: `${item.street}, ${item.number}`,
      subtitle: `${item.neighborhood} · arquivado em ${formatDate(item.archivedAt)}`,
      lat: item.lat,
      lon: item.lon,
      street: item.street,
      number: item.number,
      neighborhood: item.neighborhood,
      city: item.city,
      archived: true,
      supplementary: true,
      existingId: item.id,
    }));

  return entries
    .map((item) => ({ item, score: fuzzySearchScore(query, `${item.title} ${item.subtitle}`) }))
    .filter(({ score }) => score >= 0.46)
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item)
    .slice(0, 4);
}

function matchesActiveAddress(result) {
  if (result.type !== "address") return false;
  const resultStreet = normalizeSearch(result.street || result.title);
  const resultNumber = normalizeSearch(result.number || "");
  const resultCity = normalizeSearch(result.city || "");

  return state.addresses.some((address) => {
    if (address.status !== "ready") return false;
    const sameStreet = Boolean(resultStreet) && normalizeSearch(address.street) === resultStreet;
    const sameNumber = Boolean(resultNumber) && normalizeSearch(address.number) === resultNumber;
    const sameCity = !resultCity || !address.city || normalizeSearch(address.city) === resultCity;
    if (sameStreet && sameNumber && sameCity) return true;
    if (!validCoordinates(result.lat, result.lon)) return false;
    const distance = getDistance(
      { lat: Number(result.lat), lon: Number(result.lon) },
      { lat: address.lat, lon: address.lon },
    );
    return distance <= 25 && sameNumber;
  });
}

function fuzzySearchScore(query, candidate) {
  const queryText = normalizeSearch(query);
  const candidateText = normalizeSearch(candidate);
  if (!queryText || !candidateText) return 0;
  if (candidateText.includes(queryText)) return 1;
  const queryTokens = queryText.split(" ").filter(Boolean);
  const candidateTokens = candidateText.split(" ").filter(Boolean);
  const scores = queryTokens.map((token) => {
    if (candidateTokens.includes(token)) return 1;
    return Math.max(...candidateTokens.map((other) => stringSimilarity(token, other)), 0);
  });
  return scores.reduce((total, score) => total + score, 0) / scores.length;
}

function stringSimilarity(left, right) {
  if (left === right) return 1;
  const longer = left.length >= right.length ? left : right;
  const shorter = left.length >= right.length ? right : left;
  if (!longer.length) return 1;
  return 1 - levenshteinDistance(longer, shorter) / longer.length;
}

function levenshteinDistance(left, right) {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const saved = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      previous = saved;
    }
  }
  return row[right.length];
}

function mergeSearchResults(primaryResults, supplementaryResults) {
  return [
    ...dedupeSearchResults(primaryResults),
    ...dedupeSearchResults(supplementaryResults),
  ].slice(0, 10);
}

function dedupeSearchResults(results) {
  const seen = new Set();
  return results.filter((item) => {
    if (!Number.isFinite(item.lat) || !Number.isFinite(item.lon)) return false;
    const key = `${item.type}|${normalizeSearch(item.title)}|${item.lat.toFixed(3)}|${item.lon.toFixed(3)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function renderSearchResults(loading) {
  elements.searchPopover.hidden = false;
  elements.globalSearchInput.setAttribute("aria-expanded", "true");
  elements.searchResults.innerHTML = "";

  if (!searchResults.length) {
    renderSearchMessage(loading ? "Buscando combinações próximas…" : "Nenhum resultado encontrado.");
    return;
  }

  let supplementaryHeadingRendered = false;
  searchResults.forEach((result, index) => {
    if (result.supplementary && !supplementaryHeadingRendered) {
      const heading = document.createElement("p");
      heading.className = "search-section-label";
      heading.textContent = "No histórico";
      elements.searchResults.appendChild(heading);
      supplementaryHeadingRendered = true;
    }
    const option = document.createElement("button");
    option.type = "button";
    option.className = `search-result${result.supplementary ? " is-supplementary" : ""}`;
    option.id = `search-result-${index}`;
    option.dataset.searchIndex = String(index);
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(index === activeSearchIndex));
    option.innerHTML = `
      <span class="search-result-icon ${result.type}" aria-hidden="true">${result.type === "area" ? "◇" : "⌖"}</span>
      <span class="search-result-copy">
        <strong>${escapeHtml(result.title)}</strong>
        <small>${escapeHtml(result.subtitle || (result.type === "area" ? "Bairro ou região" : "Endereço"))}</small>
      </span>
      <span class="search-result-kind">${result.archived ? "Arquivada" : result.type === "area" ? "Área" : "Parada"}</span>
    `;
    elements.searchResults.appendChild(option);
  });

  if (loading) {
    const loadingRow = document.createElement("p");
    loadingRow.className = "search-loading-row";
    loadingRow.textContent = "Procurando outras combinações…";
    elements.searchResults.appendChild(loadingRow);
  }
  syncActiveSearchResult();
}

function renderSearchMessage(message, isError = false) {
  elements.searchPopover.hidden = false;
  elements.globalSearchInput.setAttribute("aria-expanded", "true");
  elements.searchResults.innerHTML = `<p class="search-message${isError ? " error" : ""}">${escapeHtml(message)}</p>`;
}

function setActiveSearchResult(index, preview) {
  if (!searchResults[index]) return;
  activeSearchIndex = index;
  syncActiveSearchResult();
  const option = elements.searchResults.querySelector(`[data-search-index="${index}"]`);
  option?.scrollIntoView({ block: "nearest" });
  if (preview) previewSearchResult(searchResults[index]);
}

function syncActiveSearchResult() {
  elements.searchResults.querySelectorAll("[data-search-index]").forEach((option, index) => {
    option.setAttribute("aria-selected", String(index === activeSearchIndex));
  });
  if (activeSearchIndex >= 0) {
    elements.globalSearchInput.setAttribute("aria-activedescendant", `search-result-${activeSearchIndex}`);
  } else {
    elements.globalSearchInput.removeAttribute("aria-activedescendant");
  }
}

function previewSearchResult(result) {
  clearMapPreview();
  if (!result || !Number.isFinite(result.lat) || !Number.isFinite(result.lon)) return;

  if (result.type === "area") {
    if (result.geojson) {
      layers.preview = L.geoJSON(result.geojson, { style: previewAreaStyle }).addTo(map);
    } else if (result.bounds) {
      layers.preview = L.rectangle(result.bounds, previewAreaStyle()).addTo(map);
    } else {
      layers.preview = L.circle([result.lat, result.lon], {
        ...previewAreaStyle(),
        radius: 850,
      }).addTo(map);
    }
    const bounds = layers.preview.getBounds?.();
    if (bounds?.isValid()) map.fitBounds(bounds.pad(0.18), { maxZoom: 15, animate: true });
    return;
  }

  const icon = L.divIcon({
    className: "preview-marker",
    html: '<div class="preview-marker-inner"><span>⌖</span></div>',
    iconSize: [38, 46],
    iconAnchor: [19, 40],
    popupAnchor: [0, -38],
  });
  layers.preview = L.marker([result.lat, result.lon], { icon, zIndexOffset: 1500 })
    .bindPopup(`<strong>${escapeHtml(result.title)}</strong><br>${escapeHtml(result.subtitle || "")}`)
    .addTo(map);
  map.flyTo([result.lat, result.lon], Math.max(map.getZoom(), 16), { duration: 0.55 });
  layers.preview.openPopup();
}

function previewAreaStyle() {
  return {
    color: "#4b8cff",
    weight: 3,
    opacity: 0.95,
    fillColor: "#4b8cff",
    fillOpacity: 0.16,
    dashArray: "8 6",
  };
}

function clearMapPreview() {
  if (!layers.preview) return;
  map.removeLayer(layers.preview);
  layers.preview = null;
}

function closeGlobalSearch() {
  searchRequestId += 1;
  window.clearTimeout(searchDebounce);
  searchDebounce = null;
  searchAbortController?.abort();
  elements.searchSpinner.hidden = true;
  elements.searchPopover.hidden = true;
  elements.globalSearchInput.setAttribute("aria-expanded", "false");
  elements.globalSearchInput.removeAttribute("aria-activedescendant");
  clearMapPreview();
}

async function selectSearchResult(result) {
  if (!result) return;
  if (result.archived) {
    closeGlobalSearch();
    previewSearchResult(result);
    showToast("Registro arquivado exibido no mapa.");
    return;
  }
  if (result.existing) {
    closeGlobalSearch();
    previewSearchResult(result);
    showToast(result.type === "area" ? "Esta área já está no mapa." : "Esta parada já está na rota.");
    return;
  }
  if (!state.origin && result.type === "address") {
    openOriginModal(false);
    showToast("Defina primeiro o ponto de partida da rota.", "error");
    return;
  }

  elements.globalSearchInput.value = "";
  closeGlobalSearch();
  if (result.type === "area") await addAreaFromSearch(result);
  else addAddressFromSearch(result);
}

async function addAreaFromSearch(result) {
  if (state.neighborhoods.some((item) => normalizeSearch(item.name) === normalizeSearch(result.title))) {
    showToast("Esta área já está no mapa.");
    return;
  }
  const item = {
    id: cryptoId(),
    name: result.title,
    displayName: result.displayName,
    status: "pending",
    geojson: result.geojson || null,
    center: [result.lat, result.lon],
    source: "manual",
  };
  state.neighborhoods.push(item);
  saveState();
  renderNeighborhoods();

  try {
    const match = await lookupAreaGeometry(result);
    item.geojson = match?.geojson || result.geojson || null;
    item.center = match ? [Number(match.lat), Number(match.lon)] : item.center;
    item.displayName = match?.display_name || item.displayName;
    item.status = "ready";
    showToast(`Área “${item.name}” adicionada.`);
  } catch {
    item.status = "ready";
    showToast("A área foi adicionada com uma demarcação aproximada.");
  }
  saveState();
  renderNeighborhoods();
  fitAll();
}

async function lookupAreaGeometry(result) {
  if (result.osmType && result.osmId) {
    const osmType = String(result.osmType).charAt(0).toUpperCase();
    const matches = await lookupGeocode(`${osmType}${result.osmId}`);
    if (matches[0]) return matches[0];
  }
  const query = [result.title, result.city || state.origin?.city].filter(Boolean).join(", ");
  const matches = await searchGeocode(query, { polygon: true, addressDetails: true });
  return selectNeighborhoodMatch(matches, result.title);
}

function addAddressFromSearch(result) {
  const address = {
    id: cryptoId(),
    street: result.street || result.title,
    number: result.number || "s/n",
    neighborhood: result.neighborhood || "Não informado",
    city: result.city || state.origin?.city || "Não informada",
    displayName: result.displayName,
    addedAt: new Date().toISOString(),
    status: "ready",
    lat: result.lat,
    lon: result.lon,
  };
  state.addresses.push(address);
  saveState();
  renderAddresses();
  refreshRoute();
  showToast("Endereço adicionado à rota.");
}

function uniqueText(values) {
  const seen = new Set();
  return values.filter((value) => {
    const key = normalizeSearch(value || "");
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function openOriginModal(canClose) {
  elements.originModal.hidden = false;
  elements.originModalClose.hidden = !canClose;
}

function closeOriginModal() {
  if (!state.origin) return;
  elements.originModal.hidden = true;
}

function beginMapPick() {
  elements.originModal.hidden = true;
  elements.mapHint.hidden = false;
  map.getContainer().style.cursor = "crosshair";
  pickingOrigin = true;
  showToast("Clique no ponto do mapa onde as entregas começam.");
}

function cancelMapPick() {
  pickingOrigin = false;
  elements.mapHint.hidden = true;
  map.getContainer().style.cursor = "";
  if (!state.origin) openOriginModal(false);
}

async function handleMapClick(event) {
  if (!pickingOrigin) return;
  pickingOrigin = false;
  elements.mapHint.hidden = true;
  map.getContainer().style.cursor = "";
  await setOrigin(event.latlng.lat, event.latlng.lng, "Ponto escolhido no mapa");
}

function useCurrentLocation() {
  if (!navigator.geolocation) {
    showToast("Seu navegador não oferece acesso à localização.", "error");
    return;
  }

  const buttons = [elements.useLocationButton, elements.locateButton];
  buttons.forEach((button) => (button.disabled = true));
  elements.useLocationButton.textContent = "Localizando…";

  navigator.geolocation.getCurrentPosition(
    async (position) => {
      buttons.forEach((button) => (button.disabled = false));
      elements.useLocationButton.innerHTML = '<span aria-hidden="true">⌖</span> Usar minha localização';
      await setOrigin(position.coords.latitude, position.coords.longitude, "Minha localização");
    },
    (error) => {
      buttons.forEach((button) => (button.disabled = false));
      elements.useLocationButton.innerHTML = '<span aria-hidden="true">⌖</span> Usar minha localização';
      const denied = error.code === error.PERMISSION_DENIED;
      showToast(
        denied
          ? "A localização foi bloqueada. Você pode escolher o ponto diretamente no mapa."
          : "Não conseguimos obter sua posição. Tente escolher no mapa.",
        "error",
      );
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
  );
}

async function setOrigin(lat, lon, fallbackLabel) {
  let details = { label: fallbackLabel, city: "" };
  try {
    const result = await reverseGeocode(lat, lon);
    const address = result.address || {};
    const city = address.city || address.town || address.municipality || address.village || "";
    const shortAddress = [
      address.road || address.pedestrian || address.suburb || address.neighbourhood,
      address.house_number,
      city,
    ].filter(Boolean);
    details = { label: shortAddress.join(", ") || result.display_name || fallbackLabel, city };
  } catch {
    showToast("Ponto salvo. O nome do local não pôde ser consultado.");
  }

  state.origin = { lat, lon, label: details.label, city: details.city, updatedAt: new Date().toISOString() };
  saveState();
  renderOrigin();
  renderAddresses();
  elements.originModal.hidden = true;
  if (details.city) elements.cityInput.value = details.city;
  map.flyTo([lat, lon], 14, { duration: 0.8 });
  showToast("Ponto de partida definido.");
  refreshRoute();
}

function renderOrigin() {
  if (layers.origin) {
    map.removeLayer(layers.origin);
    layers.origin = null;
  }

  if (!state.origin) {
    elements.originLabel.textContent = "Ainda não definido";
    elements.originSummary.classList.remove("has-origin");
    return;
  }

  elements.originLabel.textContent = state.origin.label;
  elements.originSummary.classList.add("has-origin");
  const icon = L.divIcon({
    className: "origin-marker",
    html: '<div class="origin-marker-inner"></div>',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
  layers.origin = L.marker([state.origin.lat, state.origin.lon], { icon, zIndexOffset: 1000 })
    .bindPopup(`<strong>Ponto de partida</strong><br>${escapeHtml(state.origin.label)}`)
    .addTo(map);
}

async function handleNeighborhoodSubmit(event) {
  event.preventDefault();
  const names = elements.neighborhoodInput.value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

  if (!names.length) return;
  const uniqueNames = names.filter(
    (name) => !state.neighborhoods.some((item) => normalize(item.name) === normalize(name)),
  );
  if (!uniqueNames.length) {
    showToast("Esses bairros já estão no mapa.", "error");
    return;
  }

  const button = elements.neighborhoodForm.querySelector("button");
  button.disabled = true;
  elements.neighborhoodInput.value = "";

  for (const name of uniqueNames) {
    const item = { id: cryptoId(), name, status: "pending", geojson: null, center: null, source: "manual" };
    state.neighborhoods.push(item);
    renderNeighborhoods();

    try {
      const city = state.origin?.city || elements.cityInput.value.trim();
      const query = [name, city].filter(Boolean).join(", ");
      const results = await searchGeocode(query, { polygon: true, addressDetails: true });
      const match = selectNeighborhoodMatch(results, name);
      if (!match) throw new Error("not-found");
      item.status = "ready";
      item.displayName = match.display_name;
      item.center = [Number(match.lat), Number(match.lon)];
      item.geojson = match.geojson || null;
      saveState();
      renderNeighborhoods();
    } catch {
      item.status = "error";
      saveState();
      renderNeighborhoods();
      showToast(`Não encontramos os limites de “${name}”. Confira o nome e a cidade.`, "error");
    }
  }

  button.disabled = false;
  fitAll();
}

function selectNeighborhoodMatch(results, name) {
  if (!results?.length) return null;
  const target = normalize(name);
  const scored = results.map((item) => {
    const type = `${item.type || ""} ${item.addresstype || ""}`;
    const resultName = normalize(item.name || item.display_name?.split(",")[0] || "");
    let score = 0;
    if (resultName === target) score += 5;
    if (/suburb|neighbou?rhood|quarter|borough|residential/.test(type)) score += 4;
    if (item.geojson?.type === "Polygon" || item.geojson?.type === "MultiPolygon") score += 4;
    return { item, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.item || null;
}

function renderNeighborhoods() {
  layers.areas.clearLayers();
  elements.neighborhoodList.innerHTML = "";
  const stopNeighborhoods = new Map(
    buildNeighborhoodDeliverySequence().map((item) => [item.key, item]),
  );

  state.neighborhoods.forEach((item) => {
    const stopDetails = stopNeighborhoods.get(normalize(item.name));
    const isStopArea = Boolean(stopDetails);
    const areaColor = stopDetails?.color || "#d4f641";
    const chip = document.createElement("div");
    chip.className = `area-chip ${item.status || "ready"}${isStopArea ? " stop-area" : ""}`;
    chip.style.setProperty("--area-color", areaColor);
    const automaticLabel = item.source === "stop" ? " · parada" : "";
    const removeButton = item.source === "stop"
      ? ""
      : `<button type="button" data-remove-neighborhood="${item.id}" aria-label="Remover ${escapeHtml(item.name)}">×</button>`;
    chip.innerHTML = `
      <span>${escapeHtml(item.name)}${automaticLabel}${item.status === "pending" ? " · buscando…" : ""}</span>
      ${removeButton}
    `;
    elements.neighborhoodList.appendChild(chip);

    if (item.status !== "ready" || !item.center) return;
    let layer;
    if (item.geojson && ["Polygon", "MultiPolygon"].includes(item.geojson.type)) {
      layer = L.geoJSON(item.geojson, {
        pane: "areasPane",
        style: {
          color: areaColor,
          weight: isStopArea ? 1.5 : 2,
          opacity: isStopArea ? 0.58 : 0.85,
          fillColor: areaColor,
          fillOpacity: isStopArea ? 0.09 : 0.08,
          dashArray: isStopArea ? "5 9" : "7 7",
        },
      });
    } else {
      layer = L.circle(item.center, {
        pane: "areasPane",
        radius: 900,
        color: areaColor,
        weight: isStopArea ? 1.5 : 2,
        opacity: isStopArea ? 0.58 : 0.8,
        fillColor: areaColor,
        fillOpacity: isStopArea ? 0.09 : 0.07,
        dashArray: isStopArea ? "5 9" : "7 7",
      });
    }

    layer.bindTooltip(`<span style="color: ${areaColor}">${escapeHtml(item.name)}</span>`, {
      permanent: true,
      direction: "center",
      className: "area-label",
    });
    layers.areas.addLayer(layer);
  });
}

function getActiveStopNeighborhoodKeys() {
  return new Set(
    state.addresses
      .filter((address) => address.status === "ready")
      .map((address) => normalize(address.neighborhood))
      .filter(Boolean),
  );
}

function buildNeighborhoodDeliverySequence(routePlan = null) {
  const plan = routePlan || buildRoutePlan(
    state.addresses.filter((address) => address.status === "ready"),
  );
  const sequence = [];
  const byNeighborhood = new Map();

  plan.forEach((group) => {
    group.stops.forEach((stop, groupIndex) => {
      const key = normalize(stop.neighborhood);
      if (!key) return;
      let item = byNeighborhood.get(key);
      if (!item) {
        item = {
          key,
          name: stop.neighborhood,
          color: group.color,
          groupLabel: group.label,
          firstStopLabel: `${group.label}${groupIndex + 1}`,
          count: 0,
        };
        byNeighborhood.set(key, item);
        sequence.push(item);
      }
      item.count += 1;
    });
  });

  return sequence;
}

function renderNeighborhoodOrder(routePlan) {
  const sequence = buildNeighborhoodDeliverySequence(routePlan);
  const deliveryCount = sequence.reduce((total, item) => total + item.count, 0);
  elements.neighborhoodOrderOverlay.hidden = !sequence.length;
  elements.neighborhoodOrderList.innerHTML = "";
  elements.neighborhoodOrderSummary.textContent = `${deliveryCount} ${deliveryCount === 1 ? "entrega" : "entregas"}`;

  sequence.forEach((item, index) => {
    const row = document.createElement("li");
    row.className = "neighborhood-order-item";
    row.style.setProperty("--group-color", item.color);
    row.setAttribute("aria-label", `${index + 1}º: ${item.name}, ${item.count} ${item.count === 1 ? "entrega" : "entregas"}`);
    row.innerHTML = `
      <span class="neighborhood-order-number">${index + 1}</span>
      <span class="neighborhood-order-color" aria-hidden="true"></span>
      <span class="neighborhood-order-name">
        <strong>${escapeHtml(item.name)}</strong>
        <small>Rota ${item.groupLabel} · primeira parada ${item.firstStopLabel}</small>
      </span>
      <span class="neighborhood-order-count"><strong>${item.count}</strong><small>${item.count === 1 ? "entrega" : "entregas"}</small></span>
    `;
    elements.neighborhoodOrderList.appendChild(row);
  });
}

async function syncStopNeighborhoodAreas() {
  const activeStops = new Map();
  state.addresses
    .filter((address) => address.status === "ready")
    .forEach((address) => {
      const key = normalize(address.neighborhood);
      if (key && !activeStops.has(key)) {
        activeStops.set(key, { name: address.neighborhood, city: address.city });
      }
    });

  const previousLength = state.neighborhoods.length;
  state.neighborhoods = state.neighborhoods.filter(
    (item) => item.source !== "stop" || activeStops.has(normalize(item.name)),
  );
  let changed = state.neighborhoods.length !== previousLength;
  const pendingItems = [];

  activeStops.forEach((details, key) => {
    const existing = state.neighborhoods.find((item) => normalize(item.name) === key);
    if (existing) return;
    const item = {
      id: cryptoId(),
      name: details.name,
      city: details.city,
      status: "pending",
      geojson: null,
      center: null,
      source: "stop",
    };
    state.neighborhoods.push(item);
    pendingItems.push(item);
    changed = true;
  });

  state.neighborhoods
    .filter((item) => item.source === "stop" && item.status === "pending")
    .forEach((item) => {
      if (!pendingItems.includes(item)) pendingItems.push(item);
    });

  if (changed) saveState();
  renderNeighborhoods();

  await Promise.all(pendingItems.map(hydrateStopNeighborhoodArea));
}

async function hydrateStopNeighborhoodArea(item) {
  if (neighborhoodLookupPromises.has(item.id)) return neighborhoodLookupPromises.get(item.id);
  const lookup = (async () => {
    try {
      const match = await resolveNeighborhoodGeometry(item.name, item.city);
      if (!state.neighborhoods.some((current) => current.id === item.id)) return;
      if (!match) throw new Error("not-found");
      item.displayName = match.display_name;
      item.center = [Number(match.lat), Number(match.lon)];
      item.geojson = match.geojson || null;
      item.status = "ready";
    } catch {
      if (!state.neighborhoods.some((current) => current.id === item.id)) return;
      const stop = state.addresses.find(
        (address) => address.status === "ready" && normalize(address.neighborhood) === normalize(item.name),
      );
      item.center = stop ? [stop.lat, stop.lon] : null;
      item.status = item.center ? "ready" : "error";
    } finally {
      neighborhoodLookupPromises.delete(item.id);
    }
    saveState();
    renderNeighborhoods();
  })();
  neighborhoodLookupPromises.set(item.id, lookup);
  return lookup;
}

async function resolveNeighborhoodGeometry(name, city) {
  const key = `${normalize(name)}|${normalize(city || state.origin?.city || "")}`;
  if (neighborhoodGeometryCache.has(key)) return neighborhoodGeometryCache.get(key);
  const query = [name, city || state.origin?.city].filter(Boolean).join(", ");
  const promise = searchGeocode(query, { polygon: true, addressDetails: true })
    .then((results) => selectNeighborhoodMatch(results, name));
  neighborhoodGeometryCache.set(key, promise);
  try {
    const match = await promise;
    neighborhoodGeometryCache.set(key, match);
    return match;
  } catch (error) {
    neighborhoodGeometryCache.delete(key);
    throw error;
  }
}

async function hydrateSharedNeighborhoods() {
  const sharedNeighborhoods = state.neighborhoods.filter((item) => item.fromShare);
  for (const item of sharedNeighborhoods) {
    try {
      const city = state.origin?.city || "";
      const query = [item.name, city].filter(Boolean).join(", ");
      const results = await searchGeocode(query, { polygon: true, addressDetails: true });
      const match = selectNeighborhoodMatch(results, item.name);
      if (!match) continue;
      item.center = [Number(match.lat), Number(match.lon)];
      item.geojson = match.geojson || null;
      item.status = "ready";
      renderNeighborhoods();
    } catch {
      // O círculo aproximado continua disponível quando os limites não puderem ser consultados.
    } finally {
      delete item.fromShare;
    }
  }
  fitAll();
}

function handleNeighborhoodListClick(event) {
  const button = event.target.closest("[data-remove-neighborhood]");
  if (!button) return;
  const id = button.dataset.removeNeighborhood;
  state.neighborhoods = state.neighborhoods.filter((item) => item.id !== id);
  saveState();
  renderNeighborhoods();
  void syncStopNeighborhoodAreas();
}

async function handleAddressSubmit(event) {
  event.preventDefault();
  const formData = new FormData(elements.addressForm);
  const values = {
    street: formData.get("street").trim(),
    number: formData.get("number").trim(),
    neighborhood: formData.get("neighborhood").trim(),
    city: formData.get("city").trim(),
  };

  if (!state.origin) {
    openOriginModal(false);
    showToast("Defina primeiro o ponto de partida da rota.", "error");
    return;
  }

  const isEditing = Boolean(editingAddressId);
  let address = isEditing
    ? state.addresses.find((item) => item.id === editingAddressId)
    : null;
  if (isEditing && !address) {
    cancelAddressEdit();
    return;
  }
  if (!address) {
    address = {
      id: cryptoId(),
      addedAt: new Date().toISOString(),
    };
    state.addresses.push(address);
  }
  Object.assign(address, values, {
    updatedAt: isEditing ? new Date().toISOString() : undefined,
    status: "pending",
    lat: null,
    lon: null,
  });

  const submitButton = elements.addressForm.querySelector("button[type='submit']");
  submitButton.disabled = true;
  elements.addressSubmitLabel.textContent = "Localizando endereço…";
  saveState();
  renderAddresses();
  refreshRoute();

  try {
    const result = await geocodeAddressData(address);
    address.lat = Number(result.lat);
    address.lon = Number(result.lon);
    address.status = "ready";
    address.displayName = result.display_name;
    resetAddressForm();
    showToast(isEditing ? "Parada atualizada." : "Endereço adicionado à rota.");
  } catch {
    address.status = "error";
    showToast(
      isEditing
        ? "A parada foi atualizada, mas o novo endereço não foi localizado."
        : "O endereço foi salvo, mas não foi encontrado no mapa. Confira os dados.",
      "error",
    );
  } finally {
    saveState();
    renderAddresses();
    submitButton.disabled = false;
    elements.addressSubmitLabel.textContent = editingAddressId ? "Salvar alterações" : "Adicionar endereço";
    refreshRoute();
  }
}

async function geocodeAddressData(address) {
  const query = [address.street, address.number, address.neighborhood, address.city].join(", ");
  let results = await searchGeocode(query, { addressDetails: true });
  if (!results.length) {
    results = await searchGeocode(
      [address.street, address.neighborhood, address.city].join(", "),
      { addressDetails: true },
    );
  }
  if (results.length) return results[0];

  const parsed = parseSmartAddress(query);
  const photonResults = await searchPhoton(query, parsed);
  const match = photonResults.find((item) => item.type === "address");
  if (!match) throw new Error("not-found");
  return { lat: match.lat, lon: match.lon, display_name: match.displayName };
}

function startAddressEdit(id) {
  const address = state.addresses.find((item) => item.id === id);
  if (!address) return;
  editingAddressId = id;
  elements.addressForm.elements.street.value = address.street;
  elements.addressForm.elements.number.value = address.number;
  elements.addressForm.elements.neighborhood.value = address.neighborhood;
  elements.addressForm.elements.city.value = address.city;
  elements.addressSubmitLabel.textContent = "Salvar alterações";
  elements.cancelAddressEditButton.hidden = false;
  elements.addressForm.classList.add("is-editing");
  elements.addressForm.scrollIntoView({ behavior: "smooth", block: "center" });
  elements.addressForm.elements.street.focus({ preventScroll: true });
}

function cancelAddressEdit() {
  resetAddressForm();
}

function resetAddressForm() {
  editingAddressId = null;
  elements.addressForm.reset();
  elements.cityInput.value = state.origin?.city || "";
  elements.addressSubmitLabel.textContent = "Adicionar endereço";
  elements.cancelAddressEditButton.hidden = true;
  elements.addressForm.classList.remove("is-editing");
}

function renderAddresses() {
  layers.stops.clearLayers();
  elements.addressList.innerHTML = "";
  const hasAddresses = state.addresses.length > 0;
  const readyStops = state.addresses.filter((address) => address.status === "ready");
  const routePlan = buildRoutePlan(readyStops);
  elements.addressToolbar.hidden = !hasAddresses;
  elements.addressEmptyState.hidden = hasAddresses;
  elements.routeGroupingButton.hidden = !hasAddresses;
  elements.addressCount.textContent = `${state.addresses.length} ${state.addresses.length === 1 ? "parada" : "paradas"}`;
  elements.routeGroupingButton.classList.toggle("is-active", state.autoGroupRoutes);
  elements.routeGroupingButton.setAttribute("aria-pressed", String(state.autoGroupRoutes));
  elements.routeGroupingSummary.textContent = getGroupingSummary(routePlan, readyStops.length);
  renderNeighborhoodOrder(routePlan);

  routePlan.forEach((group) => {
    const heading = document.createElement("li");
    heading.className = "route-group-heading";
    heading.style.setProperty("--group-color", group.color);
    heading.innerHTML = `
      <span class="route-group-dot" aria-hidden="true"></span>
      <strong>Rota ${group.label}</strong>
      <span>${escapeHtml(group.direction)} · ${group.stops.length} ${group.stops.length === 1 ? "parada" : "paradas"}</span>
    `;
    elements.addressList.appendChild(heading);

    group.stops.forEach((address, groupIndex) => {
      renderAddressCard(address, {
        label: `${group.label}${groupIndex + 1}`,
        group,
        groupIndex,
      });
    });
  });

  const unresolved = state.addresses.filter((address) => address.status !== "ready");
  if (unresolved.length) {
    const heading = document.createElement("li");
    heading.className = "route-group-heading is-pending";
    heading.innerHTML = '<span class="route-group-dot" aria-hidden="true"></span><strong>Aguardando localização</strong>';
    elements.addressList.appendChild(heading);
    unresolved.forEach((address) => renderAddressCard(address, { label: "…" }));
  }
}

function renderAddressCard(address, routeInfo) {
  const item = document.createElement("li");
  item.className = "address-card";
  item.dataset.addressId = address.id;
  const statusText =
    address.status === "pending"
      ? '<small class="address-status">Localizando no mapa…</small>'
      : address.status === "error"
        ? '<small class="address-status">Não localizado no mapa</small>'
        : "";
  item.innerHTML = `
    <span class="stop-number"${routeInfo.group ? ` style="--group-color: ${routeInfo.group.color}"` : ""}>${routeInfo.label}</span>
    <div class="address-content">
      <strong>${escapeHtml(address.street)}, ${escapeHtml(address.number)}</strong>
      <span>${escapeHtml(address.neighborhood)} · ${escapeHtml(address.city)}</span>
      <small>Adicionado em ${formatDate(address.addedAt)}</small>
      ${statusText}
    </div>
    <div class="address-actions">
      <button type="button" data-edit-address="${address.id}" aria-label="Editar parada" title="Editar">✎</button>
      <button type="button" data-archive-address="${address.id}" aria-label="Arquivar parada" title="Arquivar">▣</button>
      <button class="remove-address" type="button" data-remove-address="${address.id}" aria-label="Remover endereço" title="Remover">×</button>
    </div>
  `;
  elements.addressList.appendChild(item);

  if (address.status !== "ready") return;
  const icon = L.divIcon({
    className: "stop-marker",
    html: `<div class="stop-marker-inner" style="--group-color: ${routeInfo.group.color}"><span>${routeInfo.label}</span></div>`,
    iconSize: [34, 40],
    iconAnchor: [17, 36],
    popupAnchor: [0, -32],
  });
  const marker = L.marker([address.lat, address.lon], { icon })
    .bindPopup(
      `<strong>Rota ${routeInfo.group.label} · parada ${routeInfo.groupIndex + 1}</strong><br>${escapeHtml(address.street)}, ${escapeHtml(address.number)}<br>${escapeHtml(address.neighborhood)}`,
    );
  marker.addressId = address.id;
  layers.stops.addLayer(marker);
}

function toggleRouteGrouping() {
  state.autoGroupRoutes = !state.autoGroupRoutes;
  saveState();
  renderAddresses();
  refreshRoute();
  showToast(state.autoGroupRoutes ? "Agrupamento automático ativado." : "As paradas seguirão a ordem de cadastro.");
}

function getGroupingSummary(routePlan, readyCount) {
  if (!state.autoGroupRoutes) return "Desativado · usando a ordem de cadastro";
  if (readyCount < 2) return "Ativo · novas paradas serão reorganizadas";
  if (routePlan.length === 1) return "1 rota · entregas no mesmo sentido";
  return `${routePlan.length} rotas · cada uma sai do ponto de partida`;
}

function buildRoutePlan(stops) {
  if (!stops.length) return [];
  if (!state.origin) return [createRouteGroup(stops, 0, "Defina o ponto de partida")];
  if (!state.autoGroupRoutes || stops.length === 1) {
    return [createRouteGroup(stops, 0, state.autoGroupRoutes ? getDirectionForStops(stops) : "Ordem de cadastro")];
  }

  const directionalStops = stops
    .map((stop) => ({ stop, bearing: getBearing(state.origin, stop) }))
    .sort((left, right) => left.bearing - right.bearing);
  const gaps = directionalStops.map((item, index) => {
    const next = directionalStops[(index + 1) % directionalStops.length];
    return (next.bearing - item.bearing + 360) % 360;
  });
  const largestGapIndex = gaps.indexOf(Math.max(...gaps));
  const rotated = [
    ...directionalStops.slice(largestGapIndex + 1),
    ...directionalStops.slice(0, largestGapIndex + 1),
  ];

  let previousBearing = null;
  let turn = 0;
  const unwrapped = rotated.map((item) => {
    if (previousBearing !== null && item.bearing < previousBearing) turn += 360;
    previousBearing = item.bearing;
    return { ...item, unwrappedBearing: item.bearing + turn };
  });

  const clusters = [];
  unwrapped.forEach((item) => {
    const current = clusters.at(-1);
    if (!current || item.unwrappedBearing - current[0].unwrappedBearing > ROUTE_GROUP_MAX_SPREAD) {
      clusters.push([item]);
    } else {
      current.push(item);
    }
  });

  return clusters.map((cluster, index) => {
    const orderedStops = orderStopsByProximity(cluster.map((item) => item.stop));
    return createRouteGroup(orderedStops, index, getDirectionForStops(orderedStops));
  });
}

function createRouteGroup(stops, index, direction) {
  return {
    id: `route-${index}`,
    label: String.fromCharCode(65 + index),
    color: ROUTE_GROUP_COLORS[index % ROUTE_GROUP_COLORS.length],
    direction,
    stops,
  };
}

function orderStopsByProximity(stops) {
  const remaining = [...stops];
  const ordered = [];
  let current = state.origin;
  while (remaining.length) {
    let closestIndex = 0;
    let closestDistance = Infinity;
    remaining.forEach((stop, index) => {
      const distance = getDistance(current, stop);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestIndex = index;
      }
    });
    current = remaining.splice(closestIndex, 1)[0];
    ordered.push(current);
  }
  return ordered;
}

function getDirectionForStops(stops) {
  if (!stops.length || !state.origin) return "";
  const bearings = stops.map((stop) => getBearing(state.origin, stop));
  const sin = bearings.reduce((total, angle) => total + Math.sin(angle * Math.PI / 180), 0);
  const cos = bearings.reduce((total, angle) => total + Math.cos(angle * Math.PI / 180), 0);
  const mean = (Math.atan2(sin, cos) * 180 / Math.PI + 360) % 360;
  const directions = ["Norte", "Nordeste", "Leste", "Sudeste", "Sul", "Sudoeste", "Oeste", "Noroeste"];
  return directions[Math.round(mean / 45) % directions.length];
}

function getBearing(from, to) {
  const fromLat = from.lat * Math.PI / 180;
  const toLat = to.lat * Math.PI / 180;
  const deltaLon = (to.lon - from.lon) * Math.PI / 180;
  const y = Math.sin(deltaLon) * Math.cos(toLat);
  const x = Math.cos(fromLat) * Math.sin(toLat)
    - Math.sin(fromLat) * Math.cos(toLat) * Math.cos(deltaLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function getDistance(from, to) {
  const earthRadius = 6371000;
  const deltaLat = (to.lat - from.lat) * Math.PI / 180;
  const deltaLon = (to.lon - from.lon) * Math.PI / 180;
  const fromLat = from.lat * Math.PI / 180;
  const toLat = to.lat * Math.PI / 180;
  const a = Math.sin(deltaLat / 2) ** 2
    + Math.cos(fromLat) * Math.cos(toLat) * Math.sin(deltaLon / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function handleAddressListClick(event) {
  const editButton = event.target.closest("[data-edit-address]");
  if (editButton) {
    event.stopPropagation();
    startAddressEdit(editButton.dataset.editAddress);
    return;
  }

  const archiveButton = event.target.closest("[data-archive-address]");
  if (archiveButton) {
    event.stopPropagation();
    archiveAddress(archiveButton.dataset.archiveAddress);
    return;
  }

  const removeButton = event.target.closest("[data-remove-address]");
  if (removeButton) {
    event.stopPropagation();
    removeAddress(removeButton.dataset.removeAddress);
    return;
  }

  const card = event.target.closest("[data-address-id]");
  if (!card) return;
  const address = state.addresses.find((item) => item.id === card.dataset.addressId);
  if (!address || address.status !== "ready") return;
  map.flyTo([address.lat, address.lon], 16, { duration: 0.7 });
  layers.stops.eachLayer((marker) => {
    if (marker.addressId === address.id) marker.openPopup();
  });
}

function removeAddress(id) {
  if (editingAddressId === id) cancelAddressEdit();
  state.addresses = state.addresses.filter((item) => item.id !== id);
  saveState();
  renderAddresses();
  refreshRoute();
}

function archiveAddress(id) {
  const index = state.addresses.findIndex((item) => item.id === id);
  if (index < 0) return;
  const address = state.addresses[index];
  const archived = createArchivedAddress(address, index, new Date().toISOString());
  state.addresses.splice(index, 1);
  state.history.unshift(archived);
  if (editingAddressId === id) cancelAddressEdit();
  saveState();
  renderAddresses();
  renderHistory();
  refreshRoute();
  showToast("Parada arquivada no histórico.");
}

function createArchivedAddress(address, index, archivedAt) {
  const leg = currentRouteSummary?.legsByAddressId?.[address.id] || null;
  return {
    ...address,
    archivedAt,
    routeSnapshot: {
      stopOrder: leg?.stopOrder || index + 1,
      routeLabel: leg?.routeLabel || null,
      origin: state.origin ? {
        label: state.origin.label,
        lat: state.origin.lat,
        lon: state.origin.lon,
      } : null,
      totalDistance: currentRouteSummary?.distance || null,
      totalDuration: currentRouteSummary?.duration || null,
      legDistance: leg?.distance || null,
      legDuration: leg?.duration || null,
    },
  };
}

function archiveAllAddresses() {
  if (!state.addresses.length) return;
  const total = state.addresses.length;
  const confirmed = window.confirm(`Arquivar todas as ${total} paradas da rota?`);
  if (!confirmed) return;
  const archivedAt = new Date().toISOString();
  const archived = state.addresses.map((address, index) => createArchivedAddress(address, index, archivedAt));
  state.addresses = [];
  state.history.unshift(...archived);
  cancelAddressEdit();
  saveState();
  renderAddresses();
  renderHistory();
  refreshRoute();
  showToast(`${total} ${total === 1 ? "parada arquivada" : "paradas arquivadas"} no histórico.`);
}

function renderHistory() {
  const hasHistory = state.history.length > 0;
  elements.historySection.hidden = !hasHistory;
  elements.historyList.innerHTML = "";
  elements.historyCount.textContent = `${state.history.length} ${state.history.length === 1 ? "registro" : "registros"}`;

  state.history.forEach((address) => {
    const item = document.createElement("li");
    item.className = "history-card";
    item.dataset.historyId = address.id;
    const route = address.routeSnapshot || {};
    const routeDetails = [
      route.stopOrder ? `Era a parada ${route.routeLabel ? `${route.routeLabel}${route.stopOrder}` : route.stopOrder}` : "",
      route.legDistance ? `${formatDistance(route.legDistance)} no trecho` : "",
      route.legDuration ? formatDuration(route.legDuration) : "",
    ].filter(Boolean).join(" · ");
    item.innerHTML = `
      <div class="history-card-heading">
        <span class="history-icon" aria-hidden="true">✓</span>
        <div>
          <strong>${escapeHtml(address.street)}, ${escapeHtml(address.number)}</strong>
          <span>${escapeHtml(address.neighborhood)} · ${escapeHtml(address.city)}</span>
        </div>
      </div>
      <dl class="history-meta">
        <div><dt>Adicionado</dt><dd>${formatDate(address.addedAt)}</dd></div>
        <div><dt>Arquivado</dt><dd>${formatDate(address.archivedAt)}</dd></div>
        ${route.origin?.label ? `<div><dt>Partida</dt><dd>${escapeHtml(route.origin.label)}</dd></div>` : ""}
        ${routeDetails ? `<div><dt>Rota</dt><dd>${escapeHtml(routeDetails)}</dd></div>` : ""}
        ${route.totalDistance ? `<div><dt>Rota total</dt><dd>${formatDistance(route.totalDistance)} · ${formatDuration(route.totalDuration)}</dd></div>` : ""}
      </dl>
      <button class="unarchive-button" type="button" data-unarchive-address="${address.id}">Desarquivar</button>
    `;
    elements.historyList.appendChild(item);
  });
}

function handleHistoryListClick(event) {
  const unarchiveButton = event.target.closest("[data-unarchive-address]");
  if (unarchiveButton) {
    event.stopPropagation();
    unarchiveAddress(unarchiveButton.dataset.unarchiveAddress);
    return;
  }
  const card = event.target.closest("[data-history-id]");
  if (!card) return;
  const address = state.history.find((item) => item.id === card.dataset.historyId);
  if (!address || !Number.isFinite(address.lat) || !Number.isFinite(address.lon)) {
    showToast("Este registro não possui uma posição confirmada no mapa.", "error");
    return;
  }
  previewSearchResult({
    type: "address",
    title: `${address.street}, ${address.number}`,
    subtitle: `${address.neighborhood} · arquivado em ${formatDate(address.archivedAt)}`,
    lat: address.lat,
    lon: address.lon,
  });
}

function unarchiveAddress(id) {
  const index = state.history.findIndex((item) => item.id === id);
  if (index < 0) return;
  const archived = state.history[index];
  const { archivedAt, routeSnapshot, ...address } = archived;
  address.restoredAt = new Date().toISOString();
  state.history.splice(index, 1);
  state.addresses.push(address);
  saveState();
  clearMapPreview();
  renderAddresses();
  renderHistory();
  refreshRoute();
  showToast("Parada devolvida à rota.");
}

function clearAllAddresses() {
  if (!state.addresses.length) return;
  const confirmed = window.confirm("Remover todos os endereços da rota?");
  if (!confirmed) return;
  state.addresses = [];
  cancelAddressEdit();
  saveState();
  renderAddresses();
  refreshRoute();
  showToast("Todos os endereços foram removidos.");
}

async function refreshRoute() {
  const requestId = ++routeRequestId;
  currentRouteSummary = null;
  routeNeighborhoods = [];
  layers.routeAreas.clearLayers();
  void syncStopNeighborhoodAreas();
  if (layers.route) {
    map.removeLayer(layers.route);
    layers.route = null;
  }
  elements.routeCard.hidden = true;

  const stops = state.addresses.filter((address) => address.status === "ready");
  if (!state.origin || !stops.length) return;
  const routePlan = buildRoutePlan(stops);

  try {
    const results = await Promise.all(routePlan.map(async (group) => {
      const coordinates = [state.origin, ...group.stops]
        .map((point) => `${point.lon},${point.lat}`)
        .join(";");
      const response = await fetch(
        `${OSRM_URL}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`,
      );
      if (!response.ok) throw new Error("route-error");
      const data = await response.json();
      const route = data.routes?.[0];
      if (!route) throw new Error("route-missing");
      return { group, route };
    }));
    if (requestId !== routeRequestId) return;

    layers.route = L.layerGroup().addTo(map);
    const routeWeight = results.length > 1 ? 3 : 4;
    results.forEach(({ route }) => {
      L.geoJSON(route.geometry, {
        interactive: false,
        style: {
          color: "#0d100f",
          weight: routeWeight + 3,
          opacity: 0.9,
          lineCap: "round",
          lineJoin: "round",
        },
      }).addTo(layers.route);
    });
    results.forEach(({ group, route }) => {
      L.geoJSON(route.geometry, {
        style: {
          color: group.color,
          weight: routeWeight,
          opacity: 0.96,
          lineCap: "round",
          lineJoin: "round",
        },
      }).bindTooltip(`Rota ${group.label} · ${group.direction}`).addTo(layers.route);
    });
    const distance = results.reduce((total, item) => total + item.route.distance, 0);
    const duration = results.reduce((total, item) => total + item.route.duration, 0);
    const legsByAddressId = {};
    results.forEach(({ group, route }) => {
      group.stops.forEach((stop, index) => {
        legsByAddressId[stop.id] = {
          distance: route.legs?.[index]?.distance,
          duration: route.legs?.[index]?.duration,
          routeLabel: group.label,
          stopOrder: index + 1,
        };
      });
    });
    currentRouteSummary = {
      distance,
      duration,
      groupCount: results.length,
      legsByAddressId,
    };
    elements.routeCardLabel.textContent = results.length === 1 ? "Rota estimada" : `${results.length} rotas · total`;
    elements.routeDistance.textContent = formatDistance(distance);
    elements.routeDuration.textContent = formatDuration(duration);
    elements.routeCard.hidden = false;
    void refreshRouteNeighborhoodHighlights(results, requestId);
  } catch {
    if (requestId !== routeRequestId) return;
    showToast("Os pontos estão no mapa, mas a rota não pôde ser calculada agora.", "error");
  }
}

async function refreshRouteNeighborhoodHighlights(results, requestId) {
  const samples = sampleRouteCoordinates(results);
  const activeStopAreas = getActiveStopNeighborhoodKeys();
  const discovered = new Map();

  for (const point of samples) {
    if (requestId !== routeRequestId) return;
    try {
      const details = await resolveRoutePointNeighborhood(point);
      const key = normalize(details?.name || "");
      if (key && !activeStopAreas.has(key) && !discovered.has(key)) discovered.set(key, details);
    } catch {
      // A rota continua útil mesmo quando um bairro intermediário não pode ser identificado.
    }
  }

  for (const details of discovered.values()) {
    if (requestId !== routeRequestId) return;
    try {
      const match = await resolveNeighborhoodGeometry(details.name, details.city);
      if (!match || requestId !== routeRequestId) continue;
      routeNeighborhoods.push({
        name: details.name,
        center: [Number(match.lat), Number(match.lon)],
        geojson: match.geojson || null,
      });
      renderRouteNeighborhoods();
    } catch {
      // Não desenha aproximações para bairros apenas atravessados, evitando falsos positivos.
    }
  }
}

function sampleRouteCoordinates(results) {
  const candidates = [];
  results.forEach(({ route }) => {
    const coordinates = route.geometry?.coordinates || [];
    if (coordinates.length < 2) return;
    let walked = 0;
    let nextSample = 0;
    for (let index = 1; index < coordinates.length; index += 1) {
      const start = coordinates[index - 1];
      const end = coordinates[index];
      const segmentLength = getDistance(
        { lat: start[1], lon: start[0] },
        { lat: end[1], lon: end[0] },
      );
      if (!segmentLength) continue;
      while (walked + segmentLength >= nextSample) {
        const ratio = Math.max(0, Math.min(1, (nextSample - walked) / segmentLength));
        candidates.push({
          lat: start[1] + (end[1] - start[1]) * ratio,
          lon: start[0] + (end[0] - start[0]) * ratio,
        });
        nextSample += ROUTE_AREA_SAMPLE_METERS;
      }
      walked += segmentLength;
    }
    if (walked < ROUTE_AREA_SAMPLE_METERS) {
      const middle = coordinates[Math.floor(coordinates.length / 2)];
      candidates.push({ lat: middle[1], lon: middle[0] });
    }
  });

  const unique = [...new Map(
    candidates.map((point) => [`${point.lat.toFixed(3)},${point.lon.toFixed(3)}`, point]),
  ).values()];
  if (unique.length <= ROUTE_AREA_MAX_SAMPLES) return unique;
  return Array.from({ length: ROUTE_AREA_MAX_SAMPLES }, (_, index) => (
    unique[Math.round(index * (unique.length - 1) / (ROUTE_AREA_MAX_SAMPLES - 1))]
  ));
}

async function resolveRoutePointNeighborhood(point) {
  const key = `${point.lat.toFixed(3)},${point.lon.toFixed(3)}`;
  if (routePointAreaCache.has(key)) return routePointAreaCache.get(key);
  const promise = reverseGeocode(point.lat, point.lon).then((result) => {
    const address = result.address || {};
    const name = address.neighbourhood
      || address.suburb
      || address.quarter
      || address.city_district
      || address.borough;
    const city = address.city || address.town || address.municipality || address.village || state.origin?.city || "";
    return name ? { name, city } : null;
  });
  routePointAreaCache.set(key, promise);
  try {
    const details = await promise;
    routePointAreaCache.set(key, details);
    return details;
  } catch (error) {
    routePointAreaCache.delete(key);
    throw error;
  }
}

function renderRouteNeighborhoods() {
  layers.routeAreas.clearLayers();
  routeNeighborhoods.forEach((item) => {
    if (!item.geojson || !["Polygon", "MultiPolygon"].includes(item.geojson.type)) return;
    const layer = L.geoJSON(item.geojson, {
      pane: "routeAreasPane",
      interactive: false,
      style: {
        color: "#8b9b96",
        weight: 1.25,
        opacity: 0.48,
        fillColor: "#8b9b96",
        fillOpacity: 0.045,
        dashArray: "3 8",
      },
    });
    layers.routeAreas.addLayer(layer);
  });
}

function fitAll() {
  const bounds = L.latLngBounds([]);
  if (state.origin) bounds.extend([state.origin.lat, state.origin.lon]);
  state.addresses.forEach((address) => {
    if (address.status === "ready") bounds.extend([address.lat, address.lon]);
  });
  layers.areas.eachLayer((layer) => {
    if (typeof layer.getBounds === "function") bounds.extend(layer.getBounds());
    else if (typeof layer.getLatLng === "function") bounds.extend(layer.getLatLng());
  });

  if (bounds.isValid()) map.fitBounds(bounds.pad(0.18), { maxZoom: 15, animate: true });
  else map.setView(DEFAULT_CENTER, 4);
}

function searchGeocode(query, options = {}) {
  return scheduleGeocode(async () => {
    const params = new URLSearchParams({
      q: query,
      format: "jsonv2",
      limit: "5",
      countrycodes: "br",
      "accept-language": "pt-BR",
    });
    if (options.polygon) {
      params.set("polygon_geojson", "1");
      params.set("polygon_threshold", "0.0008");
    }
    if (options.addressDetails) params.set("addressdetails", "1");
    if (state.origin) {
      const { lat, lon } = state.origin;
      params.set("viewbox", `${lon - 0.6},${lat + 0.6},${lon + 0.6},${lat - 0.6}`);
    }
    const response = await fetch(`${NOMINATIM_URL}/search?${params}`);
    if (!response.ok) throw new Error("geocode-error");
    return response.json();
  });
}

function reverseGeocode(lat, lon) {
  return scheduleGeocode(async () => {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      format: "jsonv2",
      addressdetails: "1",
      "accept-language": "pt-BR",
    });
    const response = await fetch(`${NOMINATIM_URL}/reverse?${params}`);
    if (!response.ok) throw new Error("reverse-error");
    return response.json();
  });
}

function lookupGeocode(osmId) {
  return scheduleGeocode(async () => {
    const params = new URLSearchParams({
      osm_ids: osmId,
      format: "jsonv2",
      addressdetails: "1",
      polygon_geojson: "1",
      polygon_threshold: "0.0008",
      "accept-language": "pt-BR",
    });
    const response = await fetch(`${NOMINATIM_URL}/lookup?${params}`);
    if (!response.ok) throw new Error("lookup-error");
    return response.json();
  });
}

function scheduleGeocode(task) {
  const run = geocodeQueue.then(async () => {
    const lastRequest = Number(sessionStorage.getItem("tumultuo-last-geocode") || 0);
    const wait = Math.max(0, 1050 - (Date.now() - lastRequest));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    sessionStorage.setItem("tumultuo-last-geocode", String(Date.now()));
    return task();
  });
  geocodeQueue = run.catch(() => undefined);
  return run;
}

function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  elements.toastRegion.appendChild(toast);
  setTimeout(() => toast.remove(), 4300);
}

function normalize(value) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function normalizeSearch(value) {
  return normalize(String(value || ""))
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function cryptoId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatDate(isoDate) {
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(isoDate));
  } catch {
    return "agora";
  }
}

function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} km`;
}

function formatDuration(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours}h${rest ? ` ${rest}min` : ""}`;
}
