(() => {
  const state = {
    socket: null,
    gatewayTagData: new Map(),
    tagPositionMap: new Map(),
    tagHistoryMap: new Map(),
    tagOptions: new Set(),
    gatewayMap: new Map(),

    latestTags: [],
    selectedTagHistory: [],
    selectedTagEvents: [],
    selectedTagSessions: [],

    selectedTag: null,
    selectedFloor: 'all',
    selectedRange: 'today',
    sortBy: 'activity_desc',
    searchTerm: '',
    messageCount: 0,
    autoRefresh: true,
    lastRefreshAt: 0,
    pendingRefresh: false,
  };

  const els = {
    connectionStatus: document.getElementById('connectionStatus'),
    topFloorSelect: document.getElementById('topFloorSelect'),
    autoRefreshBtn: document.getElementById('autoRefreshBtn'),
    refreshDashboardBtn: document.getElementById('refreshDashboardBtn'),
    searchInput: document.getElementById('searchInput'),
    tagSelect: document.getElementById('tagSelect'),
    sortSelect: document.getElementById('sortSelect'),
    startDateInput: document.getElementById('startDateInput'),
    endDateInput: document.getElementById('endDateInput'),
    floorSelect: document.getElementById('floorSelect'),
    quickRangeGroup: document.getElementById('quickRangeGroup'),
    applyFiltersBtn: document.getElementById('applyFiltersBtn'),
    clearFiltersBtn: document.getElementById('clearFiltersBtn'),
    usageChartArea: document.getElementById('usageChartArea'),
    timelineArea: document.getElementById('timelineArea'),
    floorDwellArea: document.getElementById('floorDwellArea'),
    heatmapGrid: document.getElementById('heatmapGrid'),
    usageTableBody: document.getElementById('usageTableBody'),
    selectedTagInfo: document.getElementById('selectedTagInfo'),
    selectedGatewaysList: document.getElementById('selectedGatewaysList'),
    recentActivityList: document.getElementById('recentActivityList'),
    localHistoryList: document.getElementById('localHistoryList'),
    tableMeta: document.getElementById('tableMeta'),
    statActiveTags: document.getElementById('statActiveTags'),
    statSessions: document.getElementById('statSessions'),
    statDwellTime: document.getElementById('statDwellTime'),
    statTopFloor: document.getElementById('statTopFloor'),
    statMessages: document.getElementById('statMessages'),
    statRows: document.getElementById('statRows'),
    statActiveTagsHint: document.getElementById('statActiveTagsHint'),
    statSessionsHint: document.getElementById('statSessionsHint'),
    statDwellTimeHint: document.getElementById('statDwellTimeHint'),
    statTopFloorHint: document.getElementById('statTopFloorHint'),
    statMessagesHint: document.getElementById('statMessagesHint'),
    statRowsHint: document.getElementById('statRowsHint'),
  };

  function normalizeMac(value) {
    return String(value || '').replace(/:/g, '').trim().toUpperCase();
  }

  function getNow() {
    return Date.now();
  }

  function getTodayIso() {
    const d = new Date();
    return d.toISOString().slice(0, 10);
  }

  function dateFromNow(daysBack) {
    const d = new Date();
    d.setDate(d.getDate() - daysBack);
    return d.toISOString().slice(0, 10);
  }

  function setDateRangeByPreset(range) {
    state.selectedRange = range;
    const end = getTodayIso();
    let start = end;
    if (range === '3d') start = dateFromNow(2);
    if (range === '7d') start = dateFromNow(6);
    if (range === '30d') start = dateFromNow(29);
    if (range === 'today') start = end;
    els.startDateInput.value = start;
    els.endDateInput.value = end;
    document.querySelectorAll('#quickRangeGroup .chipBtn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.range === range);
    });
  }

  function ensureSelectedTagExists(rows) {
    if (!rows.length) {
      state.selectedTag = null;
      return;
    }

    const hasSelected = state.selectedTag && rows.some(row => row.tag_mac === state.selectedTag);
    if (!hasSelected) {
      state.selectedTag = rows[0].tag_mac;
    }
  }

  function formatTimeAgo(ts) {
    if (!ts) return '-';
    const diffSec = Math.max(0, Math.floor((getNow() - ts) / 1000));
    if (diffSec < 5) return 'เมื่อสักครู่';
    if (diffSec < 60) return `${diffSec}s`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
    return `${Math.floor(diffSec / 86400)}d`;
  }

  function formatDateTime(ts) {
    if (!ts) return '-';
    return new Date(ts).toLocaleString('th-TH', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
  }

  function formatMinutes(value) {
    const minutes = Math.max(0, Math.round(Number(value) || 0));
    if (minutes < 60) return `${minutes}m`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }

  function updateConnectionStatus(status) {
    if (!els.connectionStatus) return;

    const textMap = {
      connected: 'Connected',
      connecting: 'Connecting...',
      disconnected: 'Disconnected',
    };

    els.connectionStatus.textContent = textMap[status] || 'Unknown';
    els.connectionStatus.classList.remove('connected', 'connecting', 'disconnected');
    els.connectionStatus.classList.add(status || 'disconnected');
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function getRssiClass(rssi) {
    const value = Number(rssi);
    if (!Number.isFinite(value)) return 'very-poor';
    if (value >= -50) return 'excellent';
    if (value >= -60) return 'good';
    if (value >= -70) return 'fair';
    if (value >= -80) return 'poor';
    return 'very-poor';
  }

  function getRssiColor(rssi) {
    const cls = getRssiClass(rssi);
    if (cls === 'excellent') return 'var(--excellent)';
    if (cls === 'good') return 'var(--good)';
    if (cls === 'fair') return 'var(--fair)';
    if (cls === 'poor') return 'var(--poor)';
    return 'var(--very-poor)';
  }

  function getRssiPercent(rssi) {
    const value = Number(rssi);
    if (!Number.isFinite(value)) return 0;
    return clamp(((value + 100) / 70) * 100, 0, 100);
  }

  function safeArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function safeNumber(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function getSafeTagsPayload(json) {
    return Array.isArray(json?.tags) ? json.tags : [];
  }

  function getSafeHistoryPayload(json) {
    return Array.isArray(json?.history) ? json.history : [];
  }

  function getSafeEventsPayload(json) {
    return Array.isArray(json?.events) ? json.events : [];
  }

  function getSafeSessionsPayload(json) {
    return Array.isArray(json?.sessions) ? json.sessions : [];
  }

  function parseRssiMap(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value;
    }

    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch (_) {
        return {};
      }
    }

    return {};
  }  

  function setConnectionStatus(isConnected, text) {
    if (!els.connectionStatus) return;
    els.connectionStatus.textContent = text || (isConnected ? 'Connected' : 'Disconnected');
    els.connectionStatus.classList.remove('connected', 'connecting', 'disconnected');
    els.connectionStatus.classList.add(isConnected ? 'connected' : 'disconnected');
  }

  function toTimestamp(value) {
    if (!value) return 0;
    const ts = new Date(value).getTime();
    return Number.isFinite(ts) ? ts : 0;
  }

  function formatFloor(value) {
    return value == null || value === '' ? 'Unknown' : `Floor ${value}`;
  }

  function summarizeSessionsMinutes(sessions) {
    return safeArray(sessions).reduce((sum, row) => {
      return sum + (safeNumber(row.duration_seconds) / 60);
    }, 0);
  }

  async function fetchJson(url) {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });

    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }

    if (!response.ok) {
      const message =
        data?.error ||
        data?.message ||
        `HTTP ${response.status}`;
      throw new Error(message);
    }

    return data || {};
  }

  async function loadGateways() {
    try {
      const floor = state.selectedFloor !== 'all' && state.selectedFloor !== 'unknown'
        ? `?floor=${encodeURIComponent(state.selectedFloor)}`
        : '';
      const json = await fetchJson(`/api/gateways${floor}`);
      if (json && json.success && Array.isArray(json.gateways)) {
        state.gatewayMap.clear();
        json.gateways.forEach(gw => {
          state.gatewayMap.set(normalizeMac(gw.mac_address), gw);
        });
      }
    } catch (error) {
      console.warn('โหลด /api/gateways ไม่สำเร็จ', error);
    }
  }

  async function loadDashboardData() {
    await loadGateways();

    const params = new URLSearchParams();

    if (state.selectedFloor !== 'all' && state.selectedFloor !== 'unknown') {
      params.set('floor', state.selectedFloor);
    }

    if (els.startDateInput?.value) {
      params.set('start', els.startDateInput.value);
    }

    if (els.endDateInput?.value) {
      params.set('end', els.endDateInput.value);
    }

    const floorQuery = params.toString() ? `?${params.toString()}` : '';

    const selectedTag = state.selectedTag && state.selectedTag !== 'all'
      ? normalizeMac(state.selectedTag)
      : '';

    const historyParams = new URLSearchParams();
    if (els.startDateInput?.value) historyParams.set('start', els.startDateInput.value);
    if (els.endDateInput?.value) historyParams.set('end', els.endDateInput.value);
    historyParams.set('limit', '300');

    const eventParams = new URLSearchParams();
    if (els.startDateInput?.value) eventParams.set('start', els.startDateInput.value);
    if (els.endDateInput?.value) eventParams.set('end', els.endDateInput.value);
    eventParams.set('limit', '100');

    const sessionParams = new URLSearchParams();
    if (els.startDateInput?.value) sessionParams.set('start', els.startDateInput.value);
    if (els.endDateInput?.value) sessionParams.set('end', els.endDateInput.value);
    sessionParams.set('limit', '100');

    const queries = [
      fetchJson(`/api/tags/latest${floorQuery}`),
      selectedTag
        ? fetchJson(`/api/tag/${encodeURIComponent(selectedTag)}/history?${historyParams.toString()}`)
        : Promise.resolve({ success: true, history: [] }),
      selectedTag
        ? fetchJson(`/api/tag/${encodeURIComponent(selectedTag)}/floor-events?${eventParams.toString()}`)
        : Promise.resolve({ success: true, events: [] }),
      selectedTag
        ? fetchJson(`/api/tag/${encodeURIComponent(selectedTag)}/floor-sessions?${sessionParams.toString()}`)
        : Promise.resolve({ success: true, sessions: [] }),
    ];

    try {
      const [
        latestTagsJson,
        tagHistoryJson,
        floorEventsJson,
        floorSessionsJson,
      ] = await Promise.all(queries);

      state.latestTags = getSafeTagsPayload(latestTagsJson);
      state.selectedTagHistory = getSafeHistoryPayload(tagHistoryJson);
      state.selectedTagEvents = getSafeEventsPayload(floorEventsJson);
      state.selectedTagSessions = getSafeSessionsPayload(floorSessionsJson);

      console.debug('latestTags:', state.latestTags);
      console.debug('selectedTagHistory:', state.selectedTagHistory);
      console.debug('selectedTagEvents:', state.selectedTagEvents);
      console.debug('selectedTagSessions:', state.selectedTagSessions);

      rebuildTagHistoryMapFromBackend();
      renderAll();
    } catch (error) {
      console.error('loadDashboardData failed:', error);
    }
  }

  function connectSocket() {
    updateConnectionStatus('connecting');

    try {
      state.socket = io(window.location.origin, {
        transports: ['websocket', 'polling'],
      });

      state.socket.on('connect', () => {
        updateConnectionStatus('connected');
        console.log('dashboard socket connected:', state.socket.id);
      });

      state.socket.on('disconnect', () => {
        updateConnectionStatus('disconnected');
        console.warn('dashboard socket disconnected');
      });

      state.socket.on('connect_error', (error) => {
        updateConnectionStatus('disconnected');
        console.error('dashboard socket connect_error:', error);
      });

      state.socket.on('beacon_data', (data) => {
        handleBeaconData(data);
      });

      state.socket.on('tag_position', (data) => {
        handleTagPosition(data);
      });
    } catch (error) {
      console.error('socket error', error);
      updateConnectionStatus('disconnected');
    }
  }

  function handleBeaconData(data) {
    state.messageCount += 1;

    if (Array.isArray(data)) {
      data.forEach(item => {
        if (item && item.tag_mac && item.gateway_mac) {
          ingestBeaconRecord(item.tag_mac, item.gateway_mac, item);
        }
      });
    } else if (data && Array.isArray(data.beacons)) {
      const gatewayMac = normalizeMac(data.gateway_mac || 'UNKNOWN');
      const fallbackTimestamp = data.gateway_timestamp ? Number(data.gateway_timestamp) * 1000 : getNow();
      data.beacons.forEach(beacon => {
        if (beacon && beacon.tag_mac) {
          ingestBeaconRecord(beacon.tag_mac, gatewayMac, {
            ...beacon,
            timestamp: beacon.timestamp ? Number(beacon.timestamp) * 1000 : fallbackTimestamp,
          });
        }
      });
    } else if (data && data.tag_mac && data.gateway_mac) {
      ingestBeaconRecord(data.tag_mac, data.gateway_mac, data);
    } else if (data && typeof data === 'object') {
      Object.keys(data).forEach(key => {
        if (!key.includes('_')) return;
        const [gatewayMac, tagMac] = key.split('_');
        if (gatewayMac && tagMac) {
          ingestBeaconRecord(tagMac, gatewayMac, data[key]);
        }
      });
    }

    state.pendingRefresh = true;
  }

  function ingestBeaconRecord(tagMac, gatewayMac, payload) {
    const tag = normalizeMac(tagMac);
    const gateway = normalizeMac(gatewayMac);
    const key = `${gateway}_${tag}`;
    const rssi = Number(payload?.rssi ?? payload?.rssi_avg ?? null);
    const timestampMs = payload?.timestamp ? Number(payload.timestamp) * (String(payload.timestamp).length <= 10 ? 1000 : 1) : getNow();

    state.gatewayTagData.set(key, {
      gateway_mac: gateway,
      tag_mac: tag,
      rssi: Number.isFinite(rssi) ? rssi : null,
      timestamp: timestampMs,
      last_update: getNow(),
      raw: payload || {},
    });

    state.tagOptions.add(tag);

    const history = ensureTagHistory(tag);
    history.last_seen_ms = getNow();
    history.hits += 1;
    history.message_count += 1;
    history.session_estimate = Math.max(history.session_estimate, Math.ceil(history.hits / 6));
    history.best_rssi = history.best_rssi == null ? rssi : Math.max(history.best_rssi, rssi);
    history.last_rssi = Number.isFinite(rssi) ? rssi : history.last_rssi;
    history.top_gateway = gateway;
    history.active_gateway_count = computeGatewayCountForTag(tag);
    history.dwell_minutes = Math.max(history.dwell_minutes, Math.round((history.hits * 5) / 60));
    history.first_seen_ms = history.first_seen_ms || getNow();

    if (!history.gateway_summary[gateway]) {
      history.gateway_summary[gateway] = { hits: 0, best_rssi: null, last_rssi: null, last_seen_ms: 0 };
    }
    const gw = history.gateway_summary[gateway];
    gw.hits += 1;
    gw.last_rssi = Number.isFinite(rssi) ? rssi : gw.last_rssi;
    gw.best_rssi = gw.best_rssi == null ? rssi : Math.max(gw.best_rssi, rssi);
    gw.last_seen_ms = getNow();

    history.activity.unshift({
      type: 'beacon',
      timestamp_ms: getNow(),
      gateway_mac: gateway,
      rssi,
      floor: history.floor ?? null,
      note: `RSSI ${Number.isFinite(rssi) ? rssi : '--'} dBm จาก ${gateway}`,
    });
    history.activity = history.activity.slice(0, 30);
  }

  function handleTagPosition(position) {
    if (!position || !position.tag_mac) return;
    const tag = normalizeMac(position.tag_mac);
    state.tagPositionMap.set(tag, position);
    state.tagOptions.add(tag);

    const history = ensureTagHistory(tag);
    history.floor = position.floor ?? history.floor ?? null;
    history.detected_floor = position.detected_floor ?? history.detected_floor ?? history.floor ?? null;
    history.accuracy = position.accuracy ?? history.accuracy ?? null;
    history.confidence = position.confidence ?? history.confidence ?? null;
    history.state = position.state ?? history.state ?? '-';
    history.gateway_count = position.gateway_count ?? history.gateway_count ?? 0;
    history.selected_gateways = safeArray(position.selected_gateways);
    history.selected_gateway_debug = safeArray(position.selected_gateway_debug);
    history.raw_rssi_map = position.raw_rssi_map || history.raw_rssi_map || {};
    history.geometry_score = position.geometry_score ?? history.geometry_score ?? null;
    history.held = Boolean(position.is_held ?? history.held);
    history.xyz = { x: position.x ?? null, y: position.y ?? null, z: position.z ?? null };
    history.last_seen_ms = getNow();

    history.activity.unshift({
      type: 'position',
      timestamp_ms: getNow(),
      floor: position.floor ?? null,
      gateway_count: position.gateway_count ?? 0,
      accuracy: position.accuracy ?? null,
      confidence: position.confidence ?? null,
      note: `Floor ${position.floor ?? '-'} · Acc ${position.accuracy ?? '-'} · Conf ${position.confidence ?? '-'}`,
    });
    history.activity = history.activity.slice(0, 30);

    state.pendingRefresh = true;
  }

  function ensureTagHistory(tag) {
    if (!state.tagHistoryMap.has(tag)) {
      state.tagHistoryMap.set(tag, {
        tag_mac: tag,
        hits: 0,
        dwell_minutes: 0,
        message_count: 0,
        session_estimate: 0,
        floor: null,
        detected_floor: null,
        best_rssi: null,
        last_rssi: null,
        top_gateway: '-',
        first_seen_ms: null,
        last_seen_ms: null,
        gateway_count: 0,
        active_gateway_count: 0,
        confidence: null,
        accuracy: null,
        state: '-',
        held: false,
        geometry_score: null,
        xyz: { x: null, y: null, z: null },
        gateway_summary: {},
        selected_gateways: [],
        selected_gateway_debug: [],
        raw_rssi_map: {},
        activity: [],
      });
    }
    return state.tagHistoryMap.get(tag);
  }

  function computeGatewayCountForTag(tag) {
    let count = 0;
    state.gatewayTagData.forEach(item => {
      if (item.tag_mac === tag) count += 1;
    });
    return count;
  }

  function rebuildTagHistoryMapFromBackend() {
    state.tagHistoryMap.clear();
    state.tagOptions.clear();

    const selectedHistory = safeArray(state.selectedTagHistory);
    const selectedEvents = safeArray(state.selectedTagEvents);
    const selectedSessions = safeArray(state.selectedTagSessions);

    const historyByTag = new Map();
    selectedHistory.forEach(row => {
      const tag = normalizeMac(row.tag_mac);
      if (!tag) return;
      if (!historyByTag.has(tag)) historyByTag.set(tag, []);
      historyByTag.get(tag).push(row);
    });

    const eventsByTag = new Map();
    selectedEvents.forEach(row => {
      const tag = normalizeMac(row.tag_mac);
      if (!tag) return;
      if (!eventsByTag.has(tag)) eventsByTag.set(tag, []);
      eventsByTag.get(tag).push(row);
    });

    const sessionsByTag = new Map();
    selectedSessions.forEach(row => {
      const tag = normalizeMac(row.tag_mac);
      if (!tag) return;
      if (!sessionsByTag.has(tag)) sessionsByTag.set(tag, []);
      sessionsByTag.get(tag).push(row);
    });

    safeArray(state.latestTags).forEach(item => {
      const tag = normalizeMac(item.tag_mac);
      if (!tag) return;

      state.tagOptions.add(tag);

      const tagHistory = historyByTag.get(tag) || [];
      const tagEvents = eventsByTag.get(tag) || [];
      const tagSessions = sessionsByTag.get(tag) || [];

      const lastSeenMs = toTimestamp(item.last_seen_at || item.updated_at);
      const firstSeenMs = tagHistory.length
        ? Math.min(...tagHistory.map(row => toTimestamp(row.timestamp)).filter(Boolean))
        : lastSeenMs;

      const dwellMinutes = summarizeSessionsMinutes(tagSessions);
      const latestHistoryRow = tagHistory.length
        ? [...tagHistory].sort((a, b) => toTimestamp(b.timestamp) - toTimestamp(a.timestamp))[0]
        : null;

      const gatewaySummary = {};
      tagHistory.forEach(row => {
      const rawMap = parseRssiMap(row.rssi_data);
        Object.entries(rawMap).forEach(([gatewayMac, rssi]) => {
          const mac = normalizeMac(gatewayMac);
          if (!mac) return;
          if (!gatewaySummary[mac]) {
            gatewaySummary[mac] = {
              hits: 0,
              best_rssi: null,
              last_rssi: null,
            };
          }
          gatewaySummary[mac].hits += 1;
          gatewaySummary[mac].last_rssi = rssi;
          if (gatewaySummary[mac].best_rssi == null || safeNumber(rssi, -999) > safeNumber(gatewaySummary[mac].best_rssi, -999)) {
            gatewaySummary[mac].best_rssi = rssi;
          }
        });
      });

      let topGateway = '-';
      let bestRssi = null;
      const gatewayEntries = Object.entries(gatewaySummary).sort((a, b) => (b[1]?.hits || 0) - (a[1]?.hits || 0));
      if (gatewayEntries.length) {
        topGateway = gatewayEntries[0][0];
        bestRssi = gatewayEntries[0][1]?.best_rssi ?? null;
      }

      state.tagHistoryMap.set(tag, {
        tag_mac: tag,
        floor: item.floor,
        detected_floor: item.floor,
        x: item.x,
        y: item.y,
        z: item.z,
        xyz: { x: item.x, y: item.y, z: item.z },

        hits: tagHistory.length,
        dwell_minutes: dwellMinutes,
        session_estimate: tagSessions.length,
        last_seen_ms: lastSeenMs,
        first_seen_ms: firstSeenMs,

        accuracy: item.accuracy,
        confidence: item.confidence,
        state: item.state || '-',
        held: !!item.is_held,
        geometry_score: item.geometry_score,

        best_rssi: bestRssi,
        top_gateway: topGateway,
        active_gateway_count: safeNumber(item.gateway_count),

        gateway_summary: gatewaySummary,
        selected_gateway_debug: [],

        activity: tagEvents.map(event => ({
          type: event.event_type || 'event',
          note:
            event.event_type === 'floor_change'
              ? `${formatFloor(event.from_floor)} → ${formatFloor(event.to_floor)}`
              : event.event_type === 'tag_found'
                ? `พบสัญญาณอีกครั้งที่ ${formatFloor(event.to_floor)}`
                : event.event_type === 'tag_lost'
                  ? `หายสัญญาณจาก ${formatFloor(event.from_floor)}`
                  : (event.event_type || '-'),
          timestamp_ms: toTimestamp(event.timestamp),
        })),
      });
    });
  }

  function mergeLiveTagIntoLatestTags(payload) {
    const tagMac = normalizeMac(payload?.tag_mac);
    if (!tagMac) return;

    const current = safeArray(state.latestTags);
    const idx = current.findIndex(row => normalizeMac(row.tag_mac) === tagMac);

    const merged = {
      ...(idx >= 0 ? current[idx] : {}),
      tag_mac: tagMac,
      x: payload.x,
      y: payload.y,
      z: payload.z,
      floor: payload.floor,
      accuracy: payload.accuracy,
      confidence: payload.confidence,
      gateway_count: payload.gateway_count,
      state: payload.state,
      is_held: payload.held ? 1 : 0,
      geometry_score: payload.geometry_score,
      updated_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(),
    };

    if (idx >= 0) {
      current[idx] = merged;
    } else {
      current.push(merged);
    }

    state.latestTags = current;
  }
  
  function handleTagPosition(data) {
    state.messageCount += 1;

    if (!data || !data.tag_mac) return;

    mergeLiveTagIntoLatestTags(data);

    const tagMac = normalizeMac(data.tag_mac);
    state.tagOptions.add(tagMac);

    if (state.autoRefresh) {
      rebuildTagHistoryMapFromBackend();
      renderAll();
    } else {
      state.pendingRefresh = true;
    }
  }  

  function getFilteredRows() {
    const selectedTag = state.selectedTag && state.selectedTag !== 'all' ? state.selectedTag : null;
    const floorFilter = state.selectedFloor;
    const term = state.searchTerm.trim().toUpperCase();

    let rows = Array.from(state.tagHistoryMap.values()).filter(item => {
      if (selectedTag && item.tag_mac !== selectedTag) return false;
      if (term && !item.tag_mac.includes(term)) return false;
      if (floorFilter !== 'all') {
        const itemFloor = item.floor == null ? 'unknown' : String(item.floor);
        if (itemFloor !== String(floorFilter)) return false;
      }
      return true;
    });

    rows.sort((a, b) => {
      switch (state.sortBy) {
        case 'tag_asc':
          return a.tag_mac.localeCompare(b.tag_mac);
        case 'rssi_desc':
          return (b.best_rssi ?? -999) - (a.best_rssi ?? -999);
        case 'dwell_desc':
          return (b.dwell_minutes ?? 0) - (a.dwell_minutes ?? 0);
        case 'last_seen_desc':
          return (b.last_seen_ms ?? 0) - (a.last_seen_ms ?? 0);
        case 'activity_desc':
        default:
          return (b.hits ?? 0) - (a.hits ?? 0);
      }
    });

    return rows;
  }

  function updateTagSelectOptions() {
    const values = Array.from(state.tagOptions).sort();
    const current = els.tagSelect.value;
    els.tagSelect.innerHTML = '<option value="all">ทุก Tag</option>' + values.map(tag => `<option value="${tag}">${tag}</option>`).join('');
    if (values.includes(current)) els.tagSelect.value = current;
    else els.tagSelect.value = state.selectedTag || 'all';
  }

  function renderSummary(rows) {
    const totalDwell = rows.reduce((sum, item) => sum + (item.dwell_minutes || 0), 0);

    const topFloorMap = {};
    rows.forEach(item => {
      const floor = item.floor == null ? 'Unknown' : `F${item.floor}`;
      topFloorMap[floor] = (topFloorMap[floor] || 0) + (item.hits || 0);
    });

    const topFloor = Object.entries(topFloorMap).sort((a, b) => b[1] - a[1])[0]?.[0] || '-';
    const sessions = rows.reduce((sum, item) => sum + (item.session_estimate || 0), 0);

    els.statActiveTags.textContent = rows.length;
    els.statSessions.textContent = sessions;
    els.statDwellTime.textContent = formatMinutes(totalDwell);
    els.statTopFloor.textContent = topFloor;
    els.statMessages.textContent = state.messageCount;
    els.statRows.textContent = rows.reduce((sum, item) => sum + (item.hits || 0), 0);

    els.statActiveTagsHint.textContent = 'แท็กที่มีสถานะล่าสุดจาก latest_tag_state';
    els.statSessionsHint.textContent = 'รวม floor sessions จาก backend';
    els.statDwellTimeHint.textContent = 'เวลารวมจาก tag_floor_sessions';
    els.statTopFloorHint.textContent = 'ชั้นที่มี usage มากสุดในข้อมูลปัจจุบัน';
    els.statMessagesHint.textContent = 'จำนวน socket / beacon updates ที่ dashboard ได้รับ';
    els.statRowsHint.textContent = 'จำนวน history snapshots ที่ backend ส่งกลับมา';
  }

  function renderUsageChart(rows) {
    const top = [...rows]
      .sort((a, b) => (b.hits || 0) - (a.hits || 0))
      .slice(0, 6);

    if (!top.length) {
      els.usageChartArea.innerHTML = '<div class="emptyState">ยังไม่มีข้อมูล usage chart</div>';
      return;
    }

    const maxValue = Math.max(...top.map(item => item.hits || 0), 1);

    els.usageChartArea.innerHTML = top.map(item => `
      <div class="barRow">
        <div class="mono">${item.tag_mac.slice(-6)}</div>
        <div class="barTrack">
          <div class="barFill" style="width:${((item.hits || 0) / maxValue) * 100}%"></div>
        </div>
        <div>${item.hits || 0}</div>
      </div>
    `).join('');
  }

  function renderFloorDwell(rows) {
    const floorMap = new Map();

    rows.forEach(item => {
      const floor = item.floor == null ? 'Unknown' : `Floor ${item.floor}`;
      floorMap.set(floor, (floorMap.get(floor) || 0) + (item.dwell_minutes || 0));
    });

    const items = Array.from(floorMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);

    if (!items.length) {
      els.floorDwellArea.innerHTML = '<div class="emptyState">ยังไม่มีข้อมูล dwell ต่อชั้น</div>';
      return;
    }

    const maxValue = Math.max(...items.map(([, value]) => value), 1);

    els.floorDwellArea.innerHTML = items.map(([label, value]) => `
      <div class="barRow">
        <div>${label}</div>
        <div class="barTrack">
          <div class="barFill" style="width:${(value / maxValue) * 100}%"></div>
        </div>
        <div>${formatMinutes(value)}</div>
      </div>
    `).join('');
  }

  function renderTimeline(rows) {
    const events = rows
      .flatMap(item =>
        safeArray(item.activity).map(event => ({
          ...event,
          tag_mac: item.tag_mac,
        }))
      )
      .sort((a, b) => (b.timestamp_ms || 0) - (a.timestamp_ms || 0))
      .slice(0, 12);

    if (!events.length) {
      els.timelineArea.innerHTML = '<div class="emptyState">ยังไม่มี timeline</div>';
      return;
    }

    els.timelineArea.innerHTML = `
      <div class="timelineList">
        ${events.map(event => `
          <div class="timelineItem">
            <div class="timelineTime">${formatTimeAgo(event.timestamp_ms)}</div>
            <div class="timelineDot"></div>
            <div class="timelineContent">
              <span class="mono">${event.tag_mac}</span> · ${event.note || event.type || '-'}
              <span class="timelineMuted">${formatDateTime(event.timestamp_ms)}</span>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  function renderHeatmap(rows) {
    const source = rows
      .filter(item => item.xyz && item.xyz.x != null && item.xyz.z != null)
      .slice(0, 24);

    if (!source.length) {
      els.heatmapGrid.innerHTML = '<div class="emptyState" style="grid-column: 1 / -1;">ยังไม่มีข้อมูล heatmap</div>';
      return;
    }

    const maxHits = Math.max(...source.map(item => item.hits || 0), 1);

    els.heatmapGrid.innerHTML = source.map(item => {
      const intensity = Math.max(0.12, (item.hits || 0) / maxHits);
      const floorText = item.floor == null ? 'Unknown' : `F${item.floor}`;

      return `
        <div class="heatCell" style="background: rgba(79,140,255,${Math.min(0.92, intensity)});">
          <div class="heatCellLabel mono">${item.tag_mac.slice(-4)}</div>
          <div class="heatCellMeta">${floorText}</div>
          <div class="heatCellMeta">x: ${item.xyz.x == null ? '-' : Number(item.xyz.x).toFixed(1)}</div>
          <div class="heatCellMeta">z: ${item.xyz.z == null ? '-' : Number(item.xyz.z).toFixed(1)}</div>
          <div class="heatCellMeta">hits: ${item.hits || 0}</div>
        </div>
      `;
    }).join('');
  }

  function renderTable(rows) {
    els.tableMeta.textContent = `${rows.length} rows`;

    if (!rows.length) {
      els.usageTableBody.innerHTML = '<tr><td colspan="7"><div class="emptyState">ไม่พบข้อมูล</div></td></tr>';
      return;
    }

    els.usageTableBody.innerHTML = rows.map(row => `
      <tr class="${state.selectedTag === row.tag_mac ? 'active' : ''}" data-tag="${row.tag_mac}">
        <td class="mono">${row.tag_mac}</td>
        <td>${row.floor == null ? 'Unknown' : `Floor ${row.floor}`}</td>
        <td>${row.hits || 0}</td>
        <td>${formatMinutes(row.dwell_minutes || 0)}</td>
        <td>${row.best_rssi ?? '-'}</td>
        <td>${formatDateTime(row.last_seen_ms)}</td>
        <td class="mono">${row.top_gateway || '-'}</td>
      </tr>
    `).join('');

    els.usageTableBody.querySelectorAll('tr[data-tag]').forEach(tr => {
      tr.addEventListener('click', () => {
        state.selectedTag = tr.dataset.tag;
        renderAll();
        loadDashboardData();
      });
    });
  }

  function renderSelectedTag(rows) {
    const selected = rows.find(item => item.tag_mac === state.selectedTag) || rows[0];

    if (!selected) {
      els.selectedTagInfo.innerHTML = '<div class="emptyState" style="padding: 8px 0;">ยังไม่ได้เลือก tag</div>';
      els.selectedGatewaysList.innerHTML = '<div class="emptyState" style="padding: 8px 0;">ยังไม่มี gateway data</div>';
      els.recentActivityList.innerHTML = '<div class="emptyState" style="padding: 8px 0;">ยังไม่มี activity</div>';
      els.localHistoryList.innerHTML = '<div class="emptyState" style="padding: 8px 0;">ยังไม่มี history</div>';
      return;
    }

    state.selectedTag = selected.tag_mac;
    els.tagSelect.value = selected.tag_mac;

    const infoRows = [
      ['MAC', selected.tag_mac],
      ['Floor', formatFloor(selected.floor)],
      ['Last Seen', formatDateTime(selected.last_seen_ms)],
      ['Hits', selected.hits || 0],
      ['Dwell', formatMinutes(selected.dwell_minutes || 0)],
      ['Accuracy', selected.accuracy ?? '-'],
      ['Confidence', selected.confidence ?? '-'],
      ['State', selected.state || '-'],
      ['Held', selected.held ? 'Yes' : 'No'],
      ['Geometry', selected.geometry_score ?? '-'],
      [
        'Position',
        [selected.xyz?.x, selected.xyz?.y, selected.xyz?.z]
          .map(v => v == null ? '-' : Number(v).toFixed(2))
          .join(' , ')
      ],
    ];

    els.selectedTagInfo.innerHTML = infoRows.map(([label, value]) => `
      <div class="infoRow">
        <div class="infoLabel">${label}</div>
        <div class="infoValue ${label === 'MAC' ? 'mono' : ''}">${value}</div>
      </div>
    `).join('');

    const gatewayCards = buildGatewayCards(selected);
    els.selectedGatewaysList.innerHTML = gatewayCards.length
      ? gatewayCards.join('')
      : '<div class="emptyState" style="padding: 8px 0; color: rgba(255,255,255,0.72);">ยังไม่มี gateway data</div>';

    const activities = safeArray(selected.activity)
      .sort((a, b) => (b.timestamp_ms || 0) - (a.timestamp_ms || 0))
      .slice(0, 8);

    els.recentActivityList.innerHTML = activities.length
      ? activities.map(activity => `
          <div class="activityCard">
            <div class="activityCardTitle">${activity.type || 'Event'}</div>
            <div class="activityMeta">${activity.note || '-'}<br>${formatDateTime(activity.timestamp_ms)}</div>
          </div>
        `).join('')
      : '<div class="emptyState" style="padding: 8px 0; color: rgba(255,255,255,0.72);">ยังไม่มี activity</div>';

    const historyCards = [
      {
        title: 'Sessions',
        body: `${selected.session_estimate || 0} sessions`,
      },
      {
        title: 'First Seen',
        body: selected.first_seen_ms ? formatDateTime(selected.first_seen_ms) : '-',
      },
      {
        title: 'Gateway Count',
        body: `${selected.active_gateway_count || 0} gateways`,
      },
      {
        title: 'Top Gateway',
        body: selected.top_gateway || '-',
      },
    ];

    els.localHistoryList.innerHTML = historyCards.map(card => `
      <div class="historyCard">
        <div class="historyCardTitle">${card.title}</div>
        <div class="historyMeta">${card.body}</div>
      </div>
    `).join('');
  } 

  function buildGatewayCards(selected) {
    const cards = [];
    const debugRows = safeArray(selected.selected_gateway_debug);

    if (debugRows.length) {
      debugRows.forEach(row => {
        const gatewayMac = normalizeMac(row.gateway_mac);
        cards.push(`
          <div class="gatewayCard">
            <div class="gatewayCardTitle mono">${gatewayMac}</div>
            <div class="gatewayMeta">
              RSSI: ${row.rssi ?? row.smoothed_rssi ?? '-'} ·
              Score: ${row.score ?? '-'} ·
              Selected: ${row.selected ? 'Yes' : 'No'}
            </div>
          </div>
        `);
      });
      return cards;
    }

    const gatewaySummary = selected.gateway_summary || {};
    Object.entries(gatewaySummary)
      .sort((a, b) => (b[1]?.hits || 0) - (a[1]?.hits || 0))
      .slice(0, 8)
      .forEach(([gatewayMac, summary]) => {
        cards.push(`
          <div class="gatewayCard">
            <div class="gatewayCardTitle mono">${gatewayMac}</div>
            <div class="gatewayMeta">
              Hits: ${summary.hits || 0} ·
              Last RSSI: ${summary.last_rssi ?? '-'} ·
              Best RSSI: ${summary.best_rssi ?? '-'}
            </div>
          </div>
        `);
      });

    return cards;
  }

  function renderAll() {
    updateTagSelectOptions();
    const rows = getFilteredRows();
    ensureSelectedTagExists(rows);
    renderSummary(rows);
    renderUsageChart(rows);
    renderFloorDwell(rows);
    renderTimeline(rows);
    renderHeatmap(rows);
    renderTable(rows);
    renderSelectedTag(rows);
    state.lastRefreshAt = getNow();
    state.pendingRefresh = false;
  }

  function applyFiltersFromUI() {
    state.searchTerm = els.searchInput.value || '';
    state.selectedTag = els.tagSelect.value === 'all' ? null : normalizeMac(els.tagSelect.value);
    state.sortBy = els.sortSelect.value;
    state.selectedFloor = els.floorSelect.value;
    els.topFloorSelect.value = els.floorSelect.value;
  }

  function clearFilters() {
    state.searchTerm = '';
    state.selectedTag = null;
    state.selectedFloor = 'all';
    state.sortBy = 'activity_desc';

    state.selectedTagHistory = [];
    state.selectedTagEvents = [];
    state.selectedTagSessions = [];

    els.searchInput.value = '';
    els.tagSelect.value = 'all';
    els.sortSelect.value = 'activity_desc';
    els.floorSelect.value = 'all';
    els.topFloorSelect.value = 'all';

    setDateRangeByPreset('today');
  }

  function bindEvents() {
    els.searchInput.addEventListener('input', () => {
      state.searchTerm = els.searchInput.value || '';
      renderAll();
    });

    els.tagSelect.addEventListener('change', () => {
      state.selectedTag = els.tagSelect.value === 'all' ? null : normalizeMac(els.tagSelect.value);
      loadDashboardData();
    });

    els.sortSelect.addEventListener('change', () => {
      state.sortBy = els.sortSelect.value;
      renderAll();
    });

    els.floorSelect.addEventListener('change', () => {
      state.selectedFloor = els.floorSelect.value;
      els.topFloorSelect.value = els.floorSelect.value;
      loadDashboardData();
    });

    els.topFloorSelect.addEventListener('change', () => {
      state.selectedFloor = els.topFloorSelect.value;
      els.floorSelect.value = els.topFloorSelect.value;
      loadDashboardData();
    });

    els.applyFiltersBtn.addEventListener('click', () => {
      applyFiltersFromUI();
      loadDashboardData();
    });

    els.clearFiltersBtn.addEventListener('click', () => {
      clearFilters();
      loadDashboardData();
    });

    els.usageTableBody.addEventListener('click', event => {
      const row = event.target.closest('tr[data-tag]');
      if (!row) return;

      state.selectedTag = normalizeMac(row.dataset.tag);
      els.tagSelect.value = state.selectedTag;
      loadDashboardData();
    });

    els.quickRangeGroup.addEventListener('click', event => {
      const button = event.target.closest('.chipBtn');
      if (!button) return;

      safeArray(els.quickRangeGroup.querySelectorAll('.chipBtn')).forEach(node => {
        node.classList.remove('active');
      });
      button.classList.add('active');

      setDateRangeByPreset(button.dataset.range || 'today');
      loadDashboardData();
    });

    els.refreshDashboardBtn?.addEventListener('click', () => {
      loadDashboardData();
    });

    els.autoRefreshBtn?.addEventListener('click', () => {
      state.autoRefresh = !state.autoRefresh;
      els.autoRefreshBtn.classList.toggle('active', state.autoRefresh);
      els.autoRefreshBtn.textContent = state.autoRefresh ? 'Auto Refresh' : 'Manual Refresh';
    });
  }

  function startIntervals() {
    setInterval(() => {
      if (!state.autoRefresh) return;

      // refresh backend data เป็นช่วง ๆ
      loadDashboardData().catch(error => {
        console.warn('periodic loadDashboardData failed:', error);
      });
    }, 10000);

    setInterval(() => {
      if (state.autoRefresh && state.pendingRefresh) {
        rebuildTagHistoryMapFromBackend();
        renderAll();
      }
    }, 1500);
  }

  async function init() {
    try {
      setDateRangeByPreset('today');
      bindEvents();
      connectSocket();

      await loadDashboardData();
      rebuildTagHistoryMapFromBackend();
      renderAll();
      startIntervals();
    } catch (error) {
      console.error('dashboard init failed:', error);
      updateConnectionStatus('disconnected');
    }
  }

  init();
})();
