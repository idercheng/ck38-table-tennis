(() => {
  const API_URL = 'https://script.google.com/macros/s/AKfycbxbZpYA9KtGj1TMOitDlQfLGtrVDjMNcmlept1T9lXNHDjviNw_Ml0zd65TNu0ZB2spxA/exec';
  const SYNC_TIMEOUT_MS = 15000;
  const STORE = {
    state: 'ckttc38_appState',
    lastSyncedAt: 'ckttc38_lastSyncedAt',
    pending: 'ckttc38_pendingMatches',
    admin: 'ckttc38_adminSession'
  };

  const FALLBACK_USATT = [
    { minDiff: 0, rangeLabel: '0 - 12', expectedWin: 8, upsetWin: 8 },
    { minDiff: 13, rangeLabel: '13 - 37', expectedWin: 7, upsetWin: 10 },
    { minDiff: 38, rangeLabel: '38 - 62', expectedWin: 6, upsetWin: 13 },
    { minDiff: 63, rangeLabel: '63 - 87', expectedWin: 5, upsetWin: 16 },
    { minDiff: 88, rangeLabel: '88 - 112', expectedWin: 4, upsetWin: 20 },
    { minDiff: 113, rangeLabel: '113 - 137', expectedWin: 3, upsetWin: 25 },
    { minDiff: 138, rangeLabel: '138 - 162', expectedWin: 2, upsetWin: 30 },
    { minDiff: 163, rangeLabel: '163 - 187', expectedWin: 2, upsetWin: 35 },
    { minDiff: 188, rangeLabel: '188 - 212', expectedWin: 1, upsetWin: 40 },
    { minDiff: 213, rangeLabel: '213 - 237', expectedWin: 1, upsetWin: 45 },
    { minDiff: 238, rangeLabel: '238 以上', expectedWin: 0, upsetWin: 50 }
  ];

  const TIER_BASE = {
    '1650': 1650,
    '1500': 1500,
    '1350': 1350,
    '進階組1650': 1650,
    '一般組1500': 1500,
    '休閒組1350': 1350
  };

  let serverState = emptyState();
  let viewState = emptyState();
  let pendingMatches = [];
  let lastSyncedAt = '';
  let adminPassword = '';
  let isAdmin = false;
  let adminViewStats = null;
  let hasCountedView = false;
  let isOnline = navigator.onLine;
  let isSyncing = false;
  let syncLock = false;
  let authBlocked = false;
  let toastTimer = 0;

  const $ = (id) => document.getElementById(id);

  function emptyState() {
    return {
      standings: [],
      matches: [],
      players: [],
      usattTable: FALLBACK_USATT.slice(),
      updatedAt: '',
      summary: {}
    };
  }

  function todayLocal() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function formatSyncTime(iso) {
    if (!iso) return '尚未同步';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(d);
    const get = (type) => parts.find((p) => p.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function winRateText(p) {
    if (typeof p.winRate === 'number' && !Number.isNaN(p.winRate)) {
      return p.winRate.toFixed(1) + '%';
    }
    if (p.played > 0) {
      return ((p.wins / p.played) * 100).toFixed(1) + '%';
    }
    return '-';
  }

  function signed(n) {
    const num = Number(n) || 0;
    return num > 0 ? '+' + num : String(num);
  }

  function normalizeTable(rows) {
    if (!Array.isArray(rows) || !rows.length) return FALLBACK_USATT.slice();
    return rows.map((r, idx) => ({
      minDiff: Number(r.minDiff ?? FALLBACK_USATT[idx]?.minDiff ?? 0),
      rangeLabel: r.rangeLabel || r.range || FALLBACK_USATT[idx]?.rangeLabel || '',
      expectedWin: Number(r.expectedWin ?? r.expected ?? 0),
      upsetWin: Number(r.upsetWin ?? r.upset ?? 0)
    }));
  }

  function normalizeData(payload) {
    const data = payload && payload.data ? payload.data : payload || {};
    const standings = Array.isArray(data.standings) ? data.standings : [];
    const players = Array.isArray(data.players) && data.players.length
      ? data.players
      : standings.map((p) => ({
          name: p.name,
          tier: p.tier,
          adjustment: p.adjustment,
          baseScore: p.baseScore
        }));
    return {
      standings,
      matches: Array.isArray(data.matches) ? data.matches : [],
      players,
      usattTable: normalizeTable(data.usattTable || data.lookupTable),
      updatedAt: data.updatedAt || '',
      summary: data.summary || {}
    };
  }

  function playerNames() {
    const names = [];
    const seen = new Set();
    (viewState.standings || []).forEach((p) => {
      if (p.name && !seen.has(p.name)) {
        seen.add(p.name);
        names.push(p.name);
      }
    });
    (viewState.players || []).forEach((p) => {
      const name = typeof p === 'string' ? p : p.name;
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    });
    return names;
  }

  function lookupRow(diff, table) {
    const rows = table && table.length ? table : FALLBACK_USATT;
    let chosen = rows[0];
    rows.forEach((row) => {
      if (diff >= Number(row.minDiff || 0)) chosen = row;
    });
    return chosen;
  }

  function ratingDelta(winnerRating, loserRating, table) {
    const diff = Math.abs(winnerRating - loserRating);
    const row = lookupRow(diff, table);
    const upset = winnerRating < loserRating;
    const delta = upset ? row.upsetWin : row.expectedWin;
    return {
      diff,
      isUpset: upset,
      resultType: upset ? '爆冷勝出' : '預期勝出',
      deltaWin: delta,
      deltaLoss: -delta
    };
  }

  function startingRating(player) {
    const base = Number(player.baseScore ?? TIER_BASE[player.tier] ?? 1500);
    const adj = Number(player.adjustment) || 0;
    return base + adj;
  }

  function recomputeLocal(base, pending) {
    const table = normalizeTable(base.usattTable);
    const roster = {};
    (base.players || []).forEach((p) => {
      if (!p || !p.name) return;
      roster[p.name] = {
        name: p.name,
        tier: p.tier || '1500',
        adjustment: Number(p.adjustment) || 0,
        baseScore: Number(p.baseScore ?? TIER_BASE[p.tier] ?? 1500)
      };
    });
    (base.standings || []).forEach((p) => {
      if (!p || !p.name) return;
      roster[p.name] = {
        name: p.name,
        tier: p.tier || roster[p.name]?.tier || '1500',
        adjustment: Number(p.adjustment ?? roster[p.name]?.adjustment ?? 0),
        baseScore: Number(p.baseScore ?? roster[p.name]?.baseScore ?? TIER_BASE[p.tier] ?? 1500)
      };
    });

    const ratings = {};
    Object.values(roster).forEach((p) => {
      ratings[p.name] = startingRating(p);
    });

    const stats = {};
    Object.keys(roster).forEach((name) => {
      stats[name] = { played: 0, wins: 0, losses: 0, deltaSum: 0 };
    });

    const annotated = [];
    const applyMatch = (match, pendingFlag) => {
      const winner = match.winner;
      const loser = match.loser;
      if (!winner || !loser) return;
      if (ratings[winner] == null) ratings[winner] = 1500;
      if (ratings[loser] == null) ratings[loser] = 1500;
      if (!stats[winner]) stats[winner] = { played: 0, wins: 0, losses: 0, deltaSum: 0 };
      if (!stats[loser]) stats[loser] = { played: 0, wins: 0, losses: 0, deltaSum: 0 };
      if (!roster[winner]) roster[winner] = { name: winner, tier: '1500', adjustment: 0, baseScore: 1500 };
      if (!roster[loser]) roster[loser] = { name: loser, tier: '1500', adjustment: 0, baseScore: 1500 };

      const ratingA = ratings[winner];
      const ratingB = ratings[loser];
      const info = ratingDelta(ratingA, ratingB, table);
      ratings[winner] += info.deltaWin;
      ratings[loser] += info.deltaLoss;
      stats[winner].played += 1;
      stats[winner].wins += 1;
      stats[winner].deltaSum += info.deltaWin;
      stats[loser].played += 1;
      stats[loser].losses += 1;
      stats[loser].deltaSum += info.deltaLoss;

      annotated.push({
        ...match,
        pending: !!pendingFlag,
        ratingA,
        ratingB,
        diff: info.diff,
        isUpset: info.isUpset,
        resultType: info.resultType,
        deltaWin: info.deltaWin,
        deltaLoss: info.deltaLoss
      });
    };

    (base.matches || []).forEach((m) => applyMatch(m, false));
    (pending || []).forEach((m) => applyMatch(m, true));

    const standings = Object.values(roster).map((p) => {
      const s = stats[p.name] || { played: 0, wins: 0, losses: 0, deltaSum: 0 };
      const currentScore = ratings[p.name] ?? startingRating(p);
      return {
        ...p,
        currentScore,
        deltaSum: s.deltaSum,
        played: s.played,
        wins: s.wins,
        losses: s.losses,
        winRate: s.played ? (s.wins / s.played) * 100 : null
      };
    }).sort((a, b) => b.currentScore - a.currentScore || a.name.localeCompare(b.name, 'zh-Hant'));

    let lastScore = null;
    let lastRank = 0;
    standings.forEach((p, idx) => {
      if (lastScore === null || p.currentScore !== lastScore) {
        lastRank = idx + 1;
        lastScore = p.currentScore;
      }
      p.rank = lastRank;
    });

    const scores = standings.map((p) => p.currentScore);
    const avgScore = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 1500;
    const top = standings[0];

    return {
      standings,
      matches: annotated,
      players: Object.values(roster),
      usattTable: table,
      updatedAt: base.updatedAt,
      summary: {
        totalPlayers: standings.length,
        totalMatches: annotated.length,
        avgScore,
        topPlayerText: top ? `${top.name} (${top.currentScore})` : '-'
      }
    };
  }

  function refreshViewState() {
    if (pendingMatches.length) {
      viewState = recomputeLocal(serverState, pendingMatches);
    } else if ((serverState.standings || []).length) {
      viewState = {
        ...serverState,
        usattTable: normalizeTable(serverState.usattTable),
        summary: serverState.summary && serverState.summary.totalPlayers != null
          ? serverState.summary
          : recomputeLocal(serverState, []).summary
      };
    } else {
      viewState = recomputeLocal(serverState, []);
    }
  }

  function persistServerState() {
    writeJson(STORE.state, serverState);
    if (lastSyncedAt) localStorage.setItem(STORE.lastSyncedAt, lastSyncedAt);
  }

  function persistPending() {
    writeJson(STORE.pending, pendingMatches);
  }

  function persistAdmin() {
    if (isAdmin && adminPassword) {
      writeJson(STORE.admin, { password: adminPassword, verifiedAt: new Date().toISOString() });
    } else {
      localStorage.removeItem(STORE.admin);
    }
  }

  function loadLocalCache() {
    const cached = readJson(STORE.state, null);
    if (cached) serverState = normalizeData(cached);
    pendingMatches = readJson(STORE.pending, []) || [];
    lastSyncedAt = localStorage.getItem(STORE.lastSyncedAt) || '';
    const session = readJson(STORE.admin, null);
    if (session && session.password) {
      adminPassword = session.password;
      isAdmin = true;
    }
    refreshViewState();
  }

  async function parseApiResponse(res) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new Error('雲端目前未回傳 JSON 資料');
    }
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = SYNC_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal, redirect: 'follow' });
    } finally {
      clearTimeout(timer);
    }
  }

  async function apiGetData() {
    const countParam = !hasCountedView ? '&countView=1' : '';
    hasCountedView = true;
    const res = await fetchWithTimeout(API_URL + '?api=data' + countParam, { method: 'GET', redirect: 'follow' });
    const json = await parseApiResponse(res);
    if (!json || json.ok === false) {
      throw new Error((json && json.message) || '讀取資料失敗');
    }
    return normalizeData(json);
  }

  async function apiPost(payload, timeoutMs = SYNC_TIMEOUT_MS) {
    const res = await fetchWithTimeout(API_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    }, timeoutMs);
    return parseApiResponse(res);
  }

  async function fetchFreshData() {
    try {
      return await apiGetData();
    } catch (getErr) {
      const json = await apiPost({ action: 'getData' });
      if (!json || json.ok === false) {
        throw new Error((json && json.message) || getErr.message || '讀取資料失敗');
      }
      return normalizeData(json);
    }
  }

  function applyServerData(data) {
    serverState = normalizeData(data);
    lastSyncedAt = new Date().toISOString();
    persistServerState();
    if (isAdmin && adminPassword && navigator.onLine) fetchAdminViewStats();
    refreshViewState();
    renderAll();
  }

  function updateStatusBar() {
    const bar = $('statusBar');
    const pendingBtn = $('pendingToggleBtn');
    bar.classList.remove('offline', 'syncing', 'pending');
    pendingBtn.hidden = pendingMatches.length === 0;
    pendingBtn.textContent = `待上傳 ${pendingMatches.length} 筆`;

    if (isSyncing) {
      bar.classList.add('syncing');
      $('statusDot').textContent = '🔄';
      $('statusText').textContent = '同步中…';
      return;
    }
    if (!isOnline && pendingMatches.length) {
      bar.classList.add('offline');
      $('statusDot').textContent = '🟠';
      $('statusText').textContent = `離線模式（待上傳 ${pendingMatches.length} 筆，連網後上傳）`;
      return;
    }
    if (pendingMatches.length) {
      bar.classList.add('pending');
      $('statusDot').textContent = '⏳';
      $('statusText').textContent = `待上傳 ${pendingMatches.length} 筆`;
      return;
    }
    if (isOnline) {
      $('statusDot').textContent = '🟢';
      $('statusText').textContent = `已連線（上次同步 ${formatSyncTime(lastSyncedAt)}）`;
      return;
    }
    bar.classList.add('offline');
    $('statusDot').textContent = '🟠';
    $('statusText').textContent = '離線模式（可繼續記分，連網後上傳）';
  }

  function renderPendingList() {
    const list = $('pendingList');
    if (!pendingMatches.length) {
      list.innerHTML = '<div class="empty-note">目前沒有待上傳場次</div>';
      return;
    }
    list.innerHTML = pendingMatches.map((m) => `
      <div class="pending-item">
        <div>
          <div><strong>${escapeHtml(m.winner)}</strong> 勝 ${escapeHtml(m.loser)}</div>
          <div class="hint">${escapeHtml(m.date)} · ${escapeHtml(m.score || '未填比分')} · ${escapeHtml(m.note || '')}</div>
          <div><span class="tag tag-pending">待上傳</span></div>
        </div>
        <button class="btn-danger" type="button" data-delete-pending="${escapeHtml(m.clientId)}">刪除</button>
      </div>
    `).join('');
  }

  function switchTab(tabName) {
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    const panel = $('tab-' + tabName);
    if (panel) panel.classList.add('active');
  }

  function updateAdminUI() {
    $('adminMatchBox').hidden = !isAdmin;
    $('recordGuestHint').hidden = isAdmin;
    $('adminPlayerBox').hidden = !isAdmin;
    $('playersGuestHint').hidden = isAdmin;
    $('thAction').hidden = !isAdmin;
    $('thPlayerAction').hidden = !isAdmin;
    $('loginBtn').hidden = isAdmin;
    $('logoutBtn').hidden = !isAdmin;
    if ($('adminViewCard')) $('adminViewCard').hidden = !isAdmin;
    const badge = $('roleBadge');
    if (isAdmin) {
      badge.textContent = '管理員已登入';
      badge.classList.add('badge-admin');
    } else {
      badge.textContent = '訪客瀏覽模式';
      badge.classList.remove('badge-admin');
    }
    $('playerOfflineNote').hidden = isOnline;
  }

  function fillSelect(select, placeholder, names, keepValue) {
    const current = keepValue ? select.value : '';
    select.innerHTML = `<option value="">${placeholder}</option>` +
      names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
    if (names.includes(current)) select.value = current;
  }

  function populatePlayerSelects() {
    const names = playerNames();
    fillSelect($('mWinner'), '-- 選勝方 --', names, true);
    fillSelect($('mLoser'), '-- 選敗方 --', names, true);
    fillSelect($('filterPlayer'), '全部場次', names, true);
    document.querySelectorAll('.p3-select, .p4-select, .p5-select').forEach((sel, idx) => {
      const n = (idx % 5) + 1;
      fillSelect(sel, `-- 選擇選手 --`, names, true);
      if (!sel.value) sel.options[0].textContent = `-- 選擇選手 --`;
    });
  }

  function renderStats() {
    const s = viewState.summary || {};
    $('statPlayers').textContent = s.totalPlayers ?? (viewState.standings || []).length ?? 0;
    $('statMatches').textContent = s.totalMatches ?? (viewState.matches || []).length ?? 0;
    $('statAvg').textContent = s.avgScore ?? 1500;
    if ($('statViews')) {
      if (isAdmin && adminViewStats) {
        $('statViews').textContent = adminViewStats.total ?? 0;
        $('statViewsDetail').textContent = `今日 ${adminViewStats.today ?? 0}｜PWA ${adminViewStats.pwa ?? 0}・網頁 ${adminViewStats.web ?? 0}`;
      } else {
        $('statViews').textContent = '-';
        $('statViewsDetail').textContent = '';
      }
    }
    if (viewState.updatedAt) {
      $('updatedAtText').textContent = '最後更新：' + viewState.updatedAt + '（一般人免登入瀏覽）';
    }
  }

  function renderStandings() {
    const tbody = $('standingsBody');
    const q = ($('standingsSearch').value || '').trim();
    const list = (viewState.standings || []).filter((p) => !q || String(p.name).includes(q));
    const cols = isAdmin ? 11 : 10;
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="${cols}" class="center">${q ? '找不到符合的社員' : '尚無社員資料，請連線同步或請管理員新增'}</td></tr>`;
      return;
    }
    tbody.innerHTML = list.map((p) => {
      const deltaClass = p.deltaSum > 0 ? 'pos' : (p.deltaSum < 0 ? 'neg' : '');
      const actionCell = isAdmin
        ? `<td class="center"><button class="btn-danger" type="button" data-delete-player="${escapeHtml(p.name)}">刪除</button></td>`
        : '';
      return `
        <tr>
          <td class="center"><strong>${p.rank ?? '-'}</strong></td>
          <td><button class="player-link" type="button" data-filter-player="${escapeHtml(p.name)}">${escapeHtml(p.name)}</button></td>
          <td class="num">${p.baseScore ?? '-'}</td>
          <td class="num">${signed(p.adjustment)}</td>
          <td class="num ${deltaClass}">${signed(p.deltaSum)}</td>
          <td class="num score-pill">${p.currentScore ?? '-'}</td>
          <td class="num">${p.played ?? 0}</td>
          <td class="num">${p.wins ?? 0}</td>
          <td class="num">${p.losses ?? 0}</td>
          <td class="num">${winRateText(p)}</td>
          ${actionCell}
        </tr>
      `;
    }).join('');
  }

  function renderPlayers() {
    const tbody = $('playersBody');
    const list = viewState.standings || [];
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="center">尚無社員資料</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((p) => `
      <tr>
        <td>${escapeHtml(p.name)}</td>
        <td class="num">${p.baseScore ?? '-'}</td>
        <td class="num">${signed(p.adjustment)}</td>
        <td class="num score-pill">${p.currentScore ?? '-'}</td>
      </tr>
    `).join('');
  }

  function renderMatches() {
    const tbody = $('matchesBody');
    const filterName = $('filterPlayer').value;
    const pending = pendingMatches.filter((m) => !filterName || m.winner === filterName || m.loser === filterName);
    const synced = (viewState.matches || []).filter((m) => !m.pending && (!filterName || m.winner === filterName || m.loser === filterName));
    const pendingAnnotated = (viewState.matches || []).filter((m) => m.pending && (!filterName || m.winner === filterName || m.loser === filterName));
    const cols = isAdmin ? 12 : 11;
    const banner = $('pendingHistoryBanner');
    if (pendingMatches.length) {
      banner.hidden = false;
      banner.innerHTML = `目前有 <strong>${pendingMatches.length}</strong> 筆本機待上傳場次，已一併列入下方對戰紀錄。`;
    } else {
      banner.hidden = true;
    }

    if (!pendingAnnotated.length && !synced.length) {
      tbody.innerHTML = `<tr><td colspan="${cols}" class="center">尚無對戰紀錄</td></tr>`;
      return;
    }

    const pendingRows = pendingAnnotated.map((m, idx) => {
      const tagClass = m.isUpset ? 'tag-upset' : 'tag-expected';
      const actionCell = isAdmin
        ? `<td class="center"><button class="btn-danger" type="button" data-delete-pending="${escapeHtml(m.clientId)}">刪除</button></td>`
        : '';
      return `
        <tr>
          <td class="center">待${idx + 1}</td>
          <td>${escapeHtml(m.date)}</td>
          <td><strong>${escapeHtml(m.winner)}</strong></td>
          <td>${escapeHtml(m.loser)}</td>
          <td class="center">${escapeHtml(m.score || '-')}</td>
          <td class="num">${m.ratingA} / ${m.ratingB}</td>
          <td class="num">${m.diff}</td>
          <td class="center"><span class="tag tag-pending">待上傳</span> <span class="tag ${tagClass}">${escapeHtml(m.resultType || '')}</span></td>
          <td class="num pos">+${m.deltaWin}</td>
          <td class="num neg">${m.deltaLoss}</td>
          <td>${escapeHtml(m.note || '-')}</td>
          ${actionCell}
        </tr>
      `;
    }).join('');

    const syncedRows = synced.map((m) => {
      const tagClass = m.isUpset ? 'tag-upset' : 'tag-expected';
      const actionCell = isAdmin
        ? `<td class="center"><button class="btn-danger" type="button" data-delete-match="${m.rowIndex}">刪除</button></td>`
        : '';
      return `
        <tr>
          <td class="center">${m.matchNo ?? '-'}</td>
          <td>${escapeHtml(m.date)}</td>
          <td><strong>${escapeHtml(m.winner)}</strong></td>
          <td>${escapeHtml(m.loser)}</td>
          <td class="center">${escapeHtml(m.score || '-')}</td>
          <td class="num">${m.ratingA ?? '-'} / ${m.ratingB ?? '-'}</td>
          <td class="num">${m.diff ?? '-'}</td>
          <td class="center"><span class="tag ${tagClass}">${escapeHtml(m.resultType || '-')}</span></td>
          <td class="num pos">${m.deltaWin != null ? '+' + m.deltaWin : '-'}</td>
          <td class="num neg">${m.deltaLoss ?? '-'}</td>
          <td>${escapeHtml(m.note || '-')}</td>
          ${actionCell}
        </tr>
      `;
    }).join('');

    tbody.innerHTML = pendingRows + syncedRows;
  }

  function selectedValues(selector) {
    return Array.from(document.querySelectorAll(selector)).map((s) => s.value);
  }

  function renderPairList(pairs, selectedNames) {
    return pairs.map((item, idx) => {
      const canQuickLog = isAdmin && selectedNames.includes(item.a) && selectedNames.includes(item.b);
      const quickButtons = canQuickLog
        ? `<div class="pair-actions">
             <button class="btn-primary" type="button" data-quick-winner="${escapeHtml(item.a)}" data-quick-loser="${escapeHtml(item.b)}">${escapeHtml(item.a)} 勝</button>
             <button class="btn-primary" type="button" style="background:#475569;" data-quick-winner="${escapeHtml(item.b)}" data-quick-loser="${escapeHtml(item.a)}">${escapeHtml(item.b)} 勝</button>
           </div>`
        : '';
      return `
        <div class="pair-row">
          <div><strong>第 ${idx + 1} 場：</strong>${escapeHtml(item.a)} vs ${escapeHtml(item.b)}</div>
          <div class="hint">輪空／計分：${escapeHtml(item.bye)}</div>
          ${quickButtons}
        </div>
      `;
    }).join('');
  }

  function render3Group() {
    const sels = selectedValues('.p3-select');
    const [p1, p2, p3] = [sels[0] || '1號', sels[1] || '2號', sels[2] || '3號'];
    $('group3Matches').innerHTML = renderPairList([
      { a: p1, b: p2, bye: p3 },
      { a: p1, b: p3, bye: p2 },
      { a: p2, b: p3, bye: p1 }
    ], sels);
  }

  function render4Group() {
    const sels = selectedValues('.p4-select');
    const [p1, p2, p3, p4] = [sels[0] || '1號', sels[1] || '2號', sels[2] || '3號', sels[3] || '4號'];
    $('group4Matches').innerHTML = renderPairList([
      { a: p1, b: p4, bye: `${p2}、${p3}` },
      { a: p2, b: p3, bye: `${p1}、${p4}` },
      { a: p1, b: p3, bye: `${p2}、${p4}` },
      { a: p2, b: p4, bye: `${p1}、${p3}` },
      { a: p1, b: p2, bye: `${p3}、${p4}` },
      { a: p3, b: p4, bye: `${p1}、${p2}` }
    ], sels);
  }

  function render5Group() {
    const sels = selectedValues('.p5-select');
    const [p1, p2, p3, p4, p5] = [sels[0] || '1號', sels[1] || '2號', sels[2] || '3號', sels[3] || '4號', sels[4] || '5號'];
    $('group5Matches').innerHTML = renderPairList([
      { a: p1, b: p4, bye: `${p2}、${p3}、${p5}` },
      { a: p2, b: p3, bye: `${p1}、${p4}、${p5}` },
      { a: p2, b: p5, bye: `${p1}、${p3}、${p4}` },
      { a: p3, b: p4, bye: `${p1}、${p2}、${p5}` },
      { a: p1, b: p3, bye: `${p2}、${p4}、${p5}` },
      { a: p4, b: p5, bye: `${p1}、${p2}、${p3}` },
      { a: p2, b: p4, bye: `${p1}、${p3}、${p5}` },
      { a: p1, b: p5, bye: `${p2}、${p3}、${p4}` },
      { a: p3, b: p5, bye: `${p1}、${p2}、${p4}` },
      { a: p1, b: p2, bye: `${p3}、${p4}、${p5}` }
    ], sels);
  }

  function renderLookup() {
    const rows = normalizeTable(viewState.usattTable);
    $('lookupBody').innerHTML = rows.map((r) => `
      <tr>
        <td>${escapeHtml(r.rangeLabel)}</td>
        <td class="num pos">+${r.expectedWin}</td>
        <td class="num">${'+' + r.upsetWin}</td>
      </tr>
    `).join('');
  }

  function renderAll() {
    renderStats();
    populatePlayerSelects();
    renderStandings();
    renderPlayers();
    renderMatches();
    render3Group();
    render4Group();
    render5Group();
    renderLookup();
    renderPendingList();
    updateAdminUI();
    updateStatusBar();
  }

  function currentScoreValue() {
    const preset = $('mScorePreset').value;
    if (preset === 'custom') return $('mScoreCustom').value.trim();
    return preset;
  }

  function resetMatchForm(keepNote) {
    $('mWinner').value = '';
    $('mLoser').value = '';
    $('mScorePreset').value = '';
    $('mScoreCustom').value = '';
    $('customScoreField').hidden = true;
    if (!keepNote) $('mNote').value = '社團積分賽';
  }

  function validateMatch(winner, loser) {
    if (!winner || !loser) {
      showToast('請選擇勝方與敗方');
      return false;
    }
    if (winner === loser) {
      showToast('勝方與敗方不可為同一人');
      return false;
    }
    return true;
  }

  async function queueMatch({ date, winner, loser, score, note }) {
    if (!isAdmin) {
      openLoginModal();
      return false;
    }
    if (!validateMatch(winner, loser)) return false;

    const match = {
      clientId: `m_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      date: date || todayLocal(),
      winner,
      loser,
      score: score || '',
      note: note || '社團積分賽',
      queuedAt: new Date().toISOString(),
      status: 'pending'
    };

    pendingMatches.push(match);
    persistPending();
    refreshViewState();
    renderAll();

    if (navigator.onLine) {
      const synced = await syncPendingMatches({ silentEmpty: true });
      if (synced) {
        showToast('比賽已上傳並完成算分');
        return true;
      }
    }

    showToast(`已暫存於手機（待上傳 ${pendingMatches.length} 筆），有網路時將自動同步`);
    return true;
  }

  async function syncPendingMatches(options = {}) {
    if (syncLock) return false;
    if (authBlocked) {
      if (!options.silentEmpty) {
        showToast('管理員密碼需要重新驗證後才能上傳');
        openLoginModal();
      }
      return false;
    }
    if (!pendingMatches.length) {
      if (!options.silentEmpty) showToast('目前沒有待上傳場次');
      return true;
    }
    if (!isAdmin || !adminPassword) {
      showToast('請先登入管理員再同步上傳');
      openLoginModal();
      return false;
    }
    if (!navigator.onLine) {
      isOnline = false;
      updateStatusBar();
      showToast('目前離線，待上傳場次已保留在手機');
      return false;
    }

    syncLock = true;
    isSyncing = true;
    updateStatusBar();
    try {
      const res = await apiPost({
        action: 'batchSyncMatches',
        password: adminPassword,
        matches: pendingMatches.map((m) => ({
          clientId: m.clientId,
          date: m.date,
          winner: m.winner,
          loser: m.loser,
          score: m.score,
          note: m.note
        }))
      }, SYNC_TIMEOUT_MS);

      if (res && res.ok === false && /密碼/.test(res.message || '')) {
        authBlocked = true;
        showToast(res.message || '管理員密碼錯誤，請重新登入');
        if (!options.silentEmpty) openLoginModal();
        return false;
      }

      if (res && res.ok) {
        const done = new Set([...(res.syncedIds || []), ...(res.skippedIds || [])]);
        pendingMatches = pendingMatches.filter((m) => !done.has(m.clientId));
        persistPending();
        if (res.data) applyServerData(res.data);
        else {
          refreshViewState();
          renderAll();
        }
        if (res.errors && res.errors.length) {
          showToast(res.message || `部分場次同步失敗，尚餘 ${pendingMatches.length} 筆`);
        } else if (!options.silentEmpty || pendingMatches.length === 0) {
          showToast(res.message || '待上傳場次已同步完成');
        }
        return pendingMatches.length === 0;
      }

      showToast((res && res.message) || '同步失敗，場次仍保留在手機');
      return false;
    } catch (err) {
      isOnline = navigator.onLine;
      showToast(`同步未完成，已暫存於手機（待上傳 ${pendingMatches.length} 筆）`);
      return false;
    } finally {
      isSyncing = false;
      syncLock = false;
      isOnline = navigator.onLine;
      updateStatusBar();
      renderPendingList();
    }
  }

  async function refreshFromNetwork(showSuccess) {
    if (!navigator.onLine) {
      isOnline = false;
      updateStatusBar();
      if (showSuccess) showToast('目前離線，已顯示手機快取資料');
      return;
    }
    isSyncing = true;
    updateStatusBar();
    try {
      const data = await fetchFreshData();
      applyServerData(data);
      isOnline = true;
      if (pendingMatches.length) await syncPendingMatches({ silentEmpty: true });
      if (showSuccess) showToast('已更新最新積分資料');
    } catch (err) {
      isOnline = navigator.onLine;
      if (!(serverState.standings || []).length) {
        showToast('暫時無法從雲端讀取資料，請稍後再試或改用離線快取');
      } else if (showSuccess) {
        showToast('雲端更新失敗，已保留手機快取資料');
      }
    } finally {
      isSyncing = false;
      updateStatusBar();
    }
  }

  function openLoginModal() {
    $('adminPasswordInput').value = '';
    $('loginModal').classList.add('open');
    setTimeout(() => $('adminPasswordInput').focus(), 50);
  }

  function closeLoginModal() {
    $('loginModal').classList.remove('open');
  }

  async function confirmAdminLogin() {
    const pw = $('adminPasswordInput').value;
    if (!pw) {
      showToast('請輸入管理員密碼');
      return;
    }
    if (!navigator.onLine) {
      if (isAdmin && adminPassword && pw === adminPassword) {
        closeLoginModal();
        showToast('已使用本機登入狀態');
        return;
      }
      showToast('離線時無法驗證新密碼，請先在有網路時登入');
      return;
    }
    try {
      const res = await apiPost({ action: 'verifyAdmin', password: pw });
      if (res && res.ok) {
        adminPassword = pw;
        isAdmin = true;
        authBlocked = false;
        if (res.viewStats) adminViewStats = res.viewStats;
        persistAdmin();
        closeLoginModal();
        renderAll();
        if (!res.viewStats) fetchAdminViewStats();
        showToast(res.message || '已切換為管理員模式');
        if (pendingMatches.length) syncPendingMatches({ silentEmpty: true });
      } else {
        showToast((res && res.message) || '密碼錯誤');
      }
    } catch (err) {
      showToast('驗證失敗，請確認網路後再試');
    }
  }

  async function fetchAdminViewStats() {
    if (!isAdmin || !adminPassword || !navigator.onLine) return;
    try {
      const res = await apiPost({ action: 'getAdminStats', password: adminPassword });
      if (res && res.ok && res.viewStats) {
        adminViewStats = res.viewStats;
        renderStats();
      }
    } catch (_) {}
  }

  function logoutAdmin() {
    adminPassword = '';
    isAdmin = false;
    adminViewStats = null;
    persistAdmin();
    renderAll();
    showToast('已登出管理員模式');
  }

  async function savePlayer(event) {
    event.preventDefault();
    if (!isAdmin) return openLoginModal();
    if (!navigator.onLine) {
      showToast('離線時無法儲存社員名單，請連網後再試');
      return;
    }
    const name = $('pName').value.trim();
    const tier = $('pTier').value;
    const adjustment = Number($('pAdj').value) || 0;
    if (!name) {
      showToast('請輸入社員姓名');
      return;
    }
    try {
      const res = await apiPost({ action: 'savePlayer', password: adminPassword, name, tier, adjustment });
      if (res && res.ok) {
        if (res.data) applyServerData(res.data);
        $('pName').value = '';
        $('pAdj').value = '0';
        showToast(res.message || '社員資料已儲存');
      } else {
        showToast((res && res.message) || '儲存失敗');
      }
    } catch (err) {
      showToast('儲存失敗，請確認網路後再試');
    }
  }

  async function deletePlayer(name) {
    if (!isAdmin) return openLoginModal();
    if (!navigator.onLine) {
      showToast('刪除社員需要網路連線');
      return;
    }
    if (!confirm(`確定要刪除社員「${name}」嗎？`)) return;
    try {
      const res = await apiPost({ action: 'deletePlayer', password: adminPassword, name });
      if (res && res.ok) {
        if (res.data) applyServerData(res.data);
        showToast(res.message || '已刪除社員');
      } else {
        showToast((res && res.message) || '刪除失敗');
      }
    } catch (err) {
      showToast('刪除失敗，請確認網路後再試');
    }
  }

  async function deleteMatch(rowIndex) {
    if (!isAdmin) return openLoginModal();
    if (!navigator.onLine) {
      showToast('刪除已上傳的對戰紀錄需要網路連線');
      return;
    }
    if (!confirm('確定要刪除這筆對戰紀錄並重新計算所有積分嗎？')) return;
    try {
      const res = await apiPost({ action: 'deleteMatch', password: adminPassword, rowIndex: Number(rowIndex) });
      if (res && res.ok) {
        if (res.data) applyServerData(res.data);
        showToast(res.message || '已刪除對戰紀錄');
      } else {
        showToast((res && res.message) || '刪除失敗');
      }
    } catch (err) {
      showToast('刪除失敗，請確認網路後再試');
    }
  }

  function deletePending(clientId) {
    pendingMatches = pendingMatches.filter((m) => m.clientId !== clientId);
    persistPending();
    refreshViewState();
    renderAll();
    showToast('已刪除本機待上傳場次');
  }

  function fillQuickRecord(winner, loser) {
    if (!isAdmin) return openLoginModal();
    $('mWinner').value = winner;
    $('mLoser').value = loser;
    $('mNote').value = '現場循環賽';
    switchTab('record');
    showToast(`已帶入 ${winner} 勝 ${loser}，確認比分後即可登錄`);
  }

  function bindEvents() {
    $('tabBar').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (btn && btn.dataset.tab) switchTab(btn.dataset.tab);
    });
    $('loginBtn').addEventListener('click', openLoginModal);
    $('recordLoginBtn').addEventListener('click', openLoginModal);
    $('playersLoginBtn').addEventListener('click', openLoginModal);
    $('logoutBtn').addEventListener('click', logoutAdmin);
    $('cancelLoginBtn').addEventListener('click', closeLoginModal);
    $('confirmLoginBtn').addEventListener('click', confirmAdminLogin);
    $('adminPasswordInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') confirmAdminLogin();
    });
    $('standingsSearch').addEventListener('input', renderStandings);
    $('filterPlayer').addEventListener('change', renderMatches);
    $('mScorePreset').addEventListener('change', () => {
      $('customScoreField').hidden = $('mScorePreset').value !== 'custom';
    });
    $('matchForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = await queueMatch({
        date: $('mDate').value,
        winner: $('mWinner').value,
        loser: $('mLoser').value,
        score: currentScoreValue(),
        note: $('mNote').value.trim() || '社團積分賽'
      });
      if (ok) resetMatchForm();
    });
    $('playerForm').addEventListener('submit', savePlayer);
    $('refreshBtn').addEventListener('click', () => refreshFromNetwork(true));
    const togglePendingDrawer = () => {
      if (!pendingMatches.length) return;
      $('pendingDrawer').classList.toggle('open');
    };
    $('pendingToggleBtn').addEventListener('click', togglePendingDrawer);
    $('statusText').addEventListener('click', togglePendingDrawer);
    $('statusDot').addEventListener('click', togglePendingDrawer);
    $('syncNowBtn').addEventListener('click', () => syncPendingMatches());
    document.querySelectorAll('.p3-select').forEach((sel) => sel.addEventListener('change', render3Group));
    document.querySelectorAll('.p4-select').forEach((sel) => sel.addEventListener('change', render4Group));
    document.querySelectorAll('.p5-select').forEach((sel) => sel.addEventListener('change', render5Group));

    document.body.addEventListener('click', (e) => {
      const filterBtn = e.target.closest('[data-filter-player]');
      if (filterBtn) {
        $('filterPlayer').value = filterBtn.getAttribute('data-filter-player');
        renderMatches();
        switchTab('matches');
        return;
      }
      const delPlayer = e.target.closest('[data-delete-player]');
      if (delPlayer) {
        deletePlayer(delPlayer.getAttribute('data-delete-player'));
        return;
      }
      const delMatch = e.target.closest('[data-delete-match]');
      if (delMatch) {
        deleteMatch(delMatch.getAttribute('data-delete-match'));
        return;
      }
      const delPending = e.target.closest('[data-delete-pending]');
      if (delPending) {
        deletePending(delPending.getAttribute('data-delete-pending'));
        return;
      }
      const quick = e.target.closest('[data-quick-winner]');
      if (quick) {
        fillQuickRecord(quick.getAttribute('data-quick-winner'), quick.getAttribute('data-quick-loser'));
      }
    });

    window.addEventListener('online', () => {
      isOnline = true;
      updateStatusBar();
      refreshFromNetwork(false);
    });
    window.addEventListener('offline', () => {
      isOnline = false;
      updateStatusBar();
      updateAdminUI();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine && pendingMatches.length) {
        syncPendingMatches({ silentEmpty: true });
      }
    });
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      await navigator.serviceWorker.register('./sw.js', { scope: './' });
    } catch (err) {
      // Keep the UI usable even if SW registration fails in unsupported contexts.
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('mDate').value = todayLocal();
    loadLocalCache();
    bindEvents();
    renderAll();
    registerServiceWorker();
    refreshFromNetwork(false);
  });
})();
