/* =========================================================
   BIDWAR — interactive IPL-style mock auction prototype
   ========================================================= */

let TEAMS = [];
let PLAYERS = [];

const ROLE_ICON = {
  bat: "icon-bat",
  all: "icon-sparkles",
  pace: "icon-ball",
  spin: "icon-ball",
};

const DIFFICULTY = {
  Casual: { aggression: 0.48, multiplier: 0.8 },
  Sharp: { aggression: 0.7, multiplier: 1 },
  Ruthless: { aggression: 0.92, multiplier: 1.18 },
};

const state = {
  roomName: "Friday Night Cricket",
  roomCode: localStorage.getItem("auctionRoomCode") || "",
  selectedTeamId: null,
  startingPurse: 100,
  squadSize: 11,
  timer: 12,
  cpuDifficulty: "Sharp",
  fillCpu: true,
  teams: [],
  lotIndex: 0,
  totalLots: 0,
  lotsOffset: 0,
  currentBid: 0,
  currentBidderId: null,
  bidPending: false,
  bidHistory: [],
  phase: "idle",
  timeLeft: 12,
  paused: false,
  userPassed: false,
  timerInterval: null,
  cpuTimeout: null,
  autoNextTimeout: null,
  soundOn: false,
  audioContext: null,
  toastTimeout: null,
  socket: null,
  token: localStorage.getItem("auctionAccessToken") || "",
  currentUser: null,
  serverState: null,
  squadLoadedRoomId: null,
  squadLoadedCount: -1,
  champion: null,
  pendingAuthAction: null,
  serverTimeOffsetMs: 0,
};

const ENV_API_BASE = typeof process !== "undefined" && process.env ? process.env.REACT_APP_API_BASE : "";
const API_BASE = (localStorage.getItem("auctionApiBase") || ENV_API_BASE || `${window.location.protocol}//${window.location.hostname}:5003`).replace(/\/$/, "");

/* ---------- Helpers ---------- */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/* ---------- Room URLs / sharing ---------- */
function roomUrl(code) {
  return `${window.location.origin}/room/${encodeURIComponent(String(code).toUpperCase())}`;
}

function roomCodeFromUrl() {
  const match = (window.location.pathname || "").match(/\/room\/([^/?#]+)/i);
  if (match) return decodeURIComponent(match[1]).trim().toUpperCase();
  const queryCode = new URLSearchParams(window.location.search).get("room");
  return queryCode ? queryCode.trim().toUpperCase() : "";
}

function setRoomUrl(code) {
  const target = code ? `/room/${encodeURIComponent(String(code).toUpperCase())}` : "/";
  const current = `${window.location.pathname}${window.location.search}`;
  if (current === target) return;
  window.history.pushState({ roomCode: code || null }, "", target);
}

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(message);
  } catch {
    showToast(text);
  }
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function formatCr(value) {
  return `₹${round2(value).toFixed(2)} Cr`;
}

function formatPurse(value) {
  return `₹${round2(value).toFixed(2)} Cr`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function teamById(id) {
  return state.teams.find((team) => team.id === id) || TEAMS.find((team) => team.id === id);
}

function userTeam() {
  return teamById(state.selectedTeamId);
}

function teamPurse(team) {
  const value = Number(team?.purse ?? team?.purseRemainingCr ?? state.startingPurse);
  return Number.isFinite(value) ? value : 0;
}

function squadPlayerCount(team) {
  return Number(team?.playerCount ?? team?.players?.length ?? 0) || 0;
}

function playerAt(index) {
  const pageIndex = index - state.lotsOffset;
  return PLAYERS[pageIndex] || null;
}

function currentPlayer() {
  return playerAt(state.lotIndex);
}

function isUserLeading() {
  return state.currentBidderId === state.selectedTeamId;
}

function bidIncrementFor(current) {
  const value = Number(current) || 0;
  if (value < 1) return 0.1;
  if (value < 3) return 0.25;
  if (value < 6) return 0.5;
  if (value < 10) return 0.75;
  return 1;
}

function nextBidAmount() {
  return round2(state.currentBid + bidIncrementFor(state.currentBid));
}

function maxBidFor(team) {
  const slotsLeft = Math.max(1, state.squadSize - squadPlayerCount(team));
  return Math.max(0, round2(team.purse - (slotsLeft - 1) * 0.75));
}

function computeRating() {
  const team = userTeam();
  if (!team) return null;
  return Number(team.points) || Number(team.squadPoints) || 0;
}

function makeRoomCode() {
  return `BID-${Math.floor(1000 + Math.random() * 9000)}`;
}

function franchiseFromServer(team) {
  const words = String(team.name || team.shortCode).split(/\s+/);
  return {
    id: team.id,
    code: team.shortCode,
    name: team.name,
    city: words.shift() || team.shortCode,
    shortName: words.join(" ") || team.shortCode,
    short: team.shortCode,
    crest: team.crest,
    color: team.color,
    aggression: Number(team.aggression) || 0.7,
    purseRemainingCr: Number(team.purseRemainingCr) || 0,
    purseSpentOrCommittedCr: Number(team.purseSpentOrCommittedCr) || 0,
  };
}

function setFranchises(franchises) {
  TEAMS = (franchises || []).map(franchiseFromServer);
  // Keep the selected team if it already points at a live room team (UUID).
  const inRoom = state.teams.some((team) => team.id === state.selectedTeamId);
  if (!inRoom && !TEAMS.some((team) => team.id === state.selectedTeamId)) {
    state.selectedTeamId = TEAMS[0]?.id || null;
  }
  const selectedTeam = TEAMS.find((team) => team.id === state.selectedTeamId);
  if (selectedTeam) state.startingPurse = selectedTeam.purseRemainingCr;
  renderLandingTeams();
  renderFranchisePicker();
  updateCreateSummary();
  // Re-render the auction shell in case the room was joined before the
  // franchise list finished loading.
  if (state.serverState && !$("#auctionView")?.hidden) renderServerAuction();
}

function socketRequest(event, payload = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const socket = state.socket;
    if (!socket?.connected) {
      reject(new Error("Not connected to the auction server. Sign in and retry."));
      return;
    }
    const timeout = setTimeout(
      () => reject(new Error(`The server did not finish ${event} within ${Math.round(timeoutMs / 1000)} seconds.`)),
      timeoutMs,
    );
    socket.emit(event, payload, (response) => {
      clearTimeout(timeout);
      if (!response?.ok) reject(new Error(response?.error?.message || "Auction request failed."));
      else resolve(response);
    });
  });
}

async function auctionApi(path, { method = "GET", body } = {}) {
  if (!state.token) throw new Error("Sign in to use the auction.");
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${state.token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = Array.isArray(result.message)
      ? result.message.join(", ")
      : result.message || result.error || `Auction API failed (${response.status}).`;
    throw new Error(message);
  }
  return result;
}

/** Create a new auction room via API */
async function createRoom(payload) {
  if (!state.token) throw new Error("Sign in to create a room.");
  const response = await auctionApi("/auction/rooms", {
    method: "POST",
    body: {
      name: payload.roomName,
      selectedTeamId: payload.selectedTeamId,
      startingPurse: payload.startingPurse,
      squadSize: payload.squadSize,
      timer: payload.timer,
      cpuDifficulty: payload.cpuDifficulty,
      fillCpu: payload.fillCpu,
    },
  });
  applyServerState(response.state);
  await connectAuctionSocket();
  await socketRequest("auction:subscribe", { code: state.roomCode });
  showToast(`Room created: ${state.roomCode}. Copy this code to share with players.`);
  closeAllModals();
  return response;
}

function ensureSocketLibrary() {
  if (window.io) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.dataset.auctionSocketClient = "true";
    script.src = `${API_BASE}/socket.io/socket.io.js`;
    const timeout = setTimeout(() => {
      script.remove();
      reject(new Error(`Socket.IO did not load from ${API_BASE}. Check that the auction server is running.`));
    }, 10000);
    script.onload = () => {
      clearTimeout(timeout);
      if (window.io) resolve();
      else {
        script.remove();
        reject(new Error("Socket.IO loaded without its client library."));
      }
    };
    script.onerror = () => {
      clearTimeout(timeout);
      script.remove();
      reject(new Error(`Could not load Socket.IO from ${API_BASE}. Check that the auction server is running.`));
    };
    document.head.appendChild(script);
  });
}

async function connectAuctionSocket() {
  if (!state.token) throw new Error("Sign in to connect to the auction.");
  if (state.socket?.connected) return state.socket;
  await ensureSocketLibrary();

  if (!state.socket) {
    state.socket = window.io(`${API_BASE}/auction`, {
      auth: { token: state.token },
      transports: ["websocket", "polling"],
      reconnection: true,
    });
    bindAuctionSocketEvents(state.socket);
  } else {
    state.socket.auth = { token: state.token };
    state.socket.connect();
  }

  if (state.socket.connected) return state.socket;
  await new Promise((resolve, reject) => {
    let lastError = null;
    const cleanUp = () => {
      clearTimeout(timeout);
      state.socket.off("connect", onConnect);
      state.socket.off("connect_error", onConnectError);
    };
    const onConnect = () => {
      cleanUp();
      resolve();
    };
    const onConnectError = (error) => {
      // Socket.IO will retry transient failures. Keep waiting for its connect
      // event instead of failing on the first handshake error.
      lastError = error;
    };
    const timeout = setTimeout(() => {
      cleanUp();
      reject(new Error(lastError?.message || "Could not connect to the auction server after several retries."));
    }, 30000);
    state.socket.on("connect", onConnect);
    state.socket.on("connect_error", onConnectError);
  });

  const result = await auctionApi("/auction-data/teams");
  setFranchises(result.teams);
  return state.socket;
}

function bindAuctionSocketEvents(socket) {
  let hasConnectedOnce = false;
  const sync = (payload) => {
    const serverState = payload?.state || payload;
    if (serverState?.room) applyServerState(serverState);
  };

  socket.on("connect", async () => {
    if (!hasConnectedOnce) {
      hasConnectedOnce = true;
      return;
    }
    try {
      if (state.roomCode) {
        await socketRequest("auction:subscribe", { code: state.roomCode });
        const snapshot = await auctionApi(`/auction/rooms/${encodeURIComponent(state.roomCode)}`);
        applyServerState(snapshot.state);
      }
    } catch (error) {
      showToast(error.message);
    }
  });
  ["room:member-joined", "auction:started", "auction:lot-started"].forEach((event) => {
    socket.on(event, sync);
  });
  socket.on("auction:bid", (payload) => {
    if (payload?.state?.room) {
      applyServerState(payload.state);
      return;
    }
    const serverState = state.serverState;
    if (!serverState?.auction || payload?.auction?.id !== serverState.auction.id) return;

    Object.assign(serverState.auction, payload.auction);
    if (payload.duelState) serverState.auction.duelState = payload.duelState;
    const bid = payload.bid;
    if (bid) {
      const amount = Number(bid.amount) || 0;
      if (bid.teamId === state.selectedTeamId) state.bidPending = false;
      // Replace the optimistic copy of this bid with the confirmed one.
      state.bidHistory = state.bidHistory.filter(
        (entry) =>
          !(entry.pending && entry.teamId === bid.teamId && entry.amount === amount),
      );
      serverState.bids = [bid, ...(serverState.bids || [])].slice(0, 20);
      state.bidHistory.unshift({
        teamId: bid.teamId,
        amount,
        stamp: new Date(bid.createdAt || payload.serverTime || Date.now()).getTime(),
      });
      state.bidHistory = state.bidHistory.slice(0, 20);
    }
    state.currentBid = Number(payload.auction.currentBid) || 0;
    state.currentBidderId = payload.auction.currentBidderTeamId || null;
    if (payload.auction.lotEndsAt) {
      state.timeLeft = Math.max(
        0,
        (new Date(payload.auction.lotEndsAt).getTime() - Date.now()) / 1000,
      );
    }
    renderBidSummary();
    renderBidFeed();
    renderDuel();
    updateTimerUI();
  });
  socket.on("auction:timer", (timer) => {
    if (!state.serverState?.auction || timer.auctionId !== state.serverState.auction.id) return;
    // Don't let a stale timer tick clobber the optimistic bid currently being
    // confirmed; the auction:bid event carries the authoritative values.
    if (!state.bidPending) {
      Object.assign(state.serverState.auction, {
        currentBid: timer.currentBid,
        currentBidderTeamId: timer.currentBidderTeamId,
        currentLotIndex: timer.currentLotIndex,
        lotEndsAt: timer.lotEndsAt,
        phase: timer.phase,
      });
      state.currentBid = Number(timer.currentBid) || state.currentBid;
      state.currentBidderId = timer.currentBidderTeamId;
      state.timeLeft = Math.max(0, Number(timer.timeLeftMs) / 1000);
    }
    state.phase = timer.phase === "completed" ? "finished" : timer.phase;
    state.lotIndex = timer.currentLotIndex;
    updateTimerUI();
    renderDuel();
    renderBidSummary();
  });
  socket.on("auction:duel", (payload) => {
    if (payload?.auctionId !== state.serverState?.auction?.id) return;
    state.serverState.auction.duelState = payload.duelState;
    if (payload.lotEndsAt) state.serverState.auction.lotEndsAt = payload.lotEndsAt;
    renderDuel();
    renderBidSummary();
  });
  socket.on("auction:lot-result", (result) => {
    if (result?.state?.room) {
      applyServerState(result.state);
    } else if (state.serverState?.auction) {
      state.phase = result.result;
      state.serverState.auction.phase = result.result;
      state.serverState.auction.lotEndsAt = null;
      const liveLot = (state.serverState.lots || []).find(
        (lot) => lot.lotNumber === result.lot?.lotNumber,
      );
      if (liveLot && result.lot) Object.assign(liveLot, result.lot);
      const localLot = PLAYERS.find(
        (lot) => lot.lotNumber === result.lot?.lotNumber,
      );
      if (localLot && result.lot) Object.assign(localLot, mapServerLot(result.lot));
      let winner = null;
      if (result.team?.id) {
        winner = state.teams.find((team) => team.id === result.team.id);
        if (winner) {
          winner.name = result.team.name || winner.name;
          winner.shortCode = result.team.shortCode || winner.shortCode;
          winner.color = result.team.color || winner.color;
          winner.crest = result.team.crest || winner.crest;
          winner.purse = result.team.purse !== undefined ? result.team.purse : winner.purse;
          winner.spent = result.team.spent !== undefined ? result.team.spent : winner.spent;
        }
      }
      // Reload squad so the newly won player appears in the team's squad
      const myTeam = state.teams.find((t) => t.userId === state.currentUser?.id);
      if (myTeam && myTeam.id === winner?.id) {
        loadMySquad(state.serverState?.room?.id || state.roomCode);
      }
      renderServerAuction();
    }
    showSoldBanner(result.team, currentPlayer(), result.lot?.soldPrice);
    $("#footerNextLot").hidden = !isHost();
    $("#nextLotBtn").hidden = !isHost();
    updateTimerUI();
  });
  socket.on("auction:completed", (result) => {
    sync(result);
    state.champion = result.champion || null;
    finishAuction();
  });
  socket.on("auction:error", (error) => showToast(error?.message || "Auction server error."));
  socket.on("disconnect", () => showToast("Connection lost. Reconnecting to the auction…"));
}

function isHost() {
  return Boolean(state.serverState?.room?.hostId && state.serverState.room.hostId === state.currentUser?.id);
}

function mapServerLot(lot) {
  return {
    id: lot.id,
    playerId: lot.playerId,
    name: lot.playerName,
    initials: lot.initials,
    number: lot.shirtNumber || "",
    role: lot.role,
    roleGroup: lot.roleGroup,
    country: lot.country || "Unknown",
    flag: lot.flag || "",
    age: lot.age || 0,
    hand: lot.hand || "Unknown",
    style: lot.style || "",
    base: Number(lot.basePrice) || 0,
    tier: lot.tier || "Player",
    note: lot.note || "",
    points: Number(lot.points) || 0,
    lotNumber: Number(lot.lotNumber) || 0,
    stats: Array.isArray(lot.stats) ? lot.stats : [],
    status: lot.status,
    soldToTeamId: lot.soldToTeamId,
    price: Number(lot.soldPrice) || 0,
    imageUrl: lot.player?.imageUrl || null,
  };
}

function applyServerState(serverState) {
  if (!serverState?.room) return;
  state.serverState = serverState;
  state.roomName = serverState.room.name;
  state.roomCode = serverState.room.code;
  localStorage.setItem("auctionRoomCode", state.roomCode);
  setRoomUrl(state.roomCode);
  state.startingPurse = Number(serverState.room.settings?.startingPurse) || 100;
  state.squadSize = Number(serverState.room.settings?.squadSize) || 11;
  state.timer = Number(serverState.room.settings?.bidTimer) || 12;
  state.cpuDifficulty = String(serverState.room.settings?.cpuDifficulty || "sharp").replace(/^./, (c) => c.toUpperCase());
  state.fillCpu = Boolean(serverState.room.settings?.fillCpu);
  state.totalLots = serverState.auction?.totalLots || serverState.lots?.length || 0;
  state.lotIndex = serverState.auction?.currentLotIndex || 0;
  state.lotsOffset = Number(serverState.lotsOffset) || 0;
  state.currentBid = Number(serverState.auction?.currentBid) || 0;
  state.currentBidderId = serverState.auction?.currentBidderTeamId || null;
  state.phase = serverState.auction?.phase === "completed"
    ? "finished"
    : (serverState.auction?.phase || "waiting");
  if (serverState.auction?.lotEndsAt) {
    state.timeLeft = Math.max(0, (new Date(serverState.auction.lotEndsAt).getTime() - Date.now()) / 1000);
  }
  if (state.phase === "bidding" && !state.timerInterval) {
    state.timerInterval = setInterval(tickTimer, 100);
  } else if (state.phase !== "bidding" && state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }

  const teamMetadata = new Map(TEAMS.map((team) => [team.id, team]));
  const cachedPlayers = new Map(state.teams.map((team) => [team.id, team.players || []]));
  state.teams = (serverState.teams || []).map((team) => {
    const metadata = teamMetadata.get(team.shortCode.toLowerCase()) || franchiseFromServer(team);
    const squad = (team.squad || []).map((player) => ({
      ...player,
      country: player.country || "",
      tier: player.tier || "",
      price: Number(player.price) || 0,
    }));
    const cachedSquad = cachedPlayers.get(team.id) || [];
    const players = squad.length
      ? squad
      : cachedSquad.length === Number(team.playerCount)
        ? cachedSquad
        : [];
    return {
      ...metadata,
      ...team,
      city: metadata.city,
      shortName: metadata.shortName,
      short: team.shortCode,
      players,
    };
  });
  if (!state.currentUser && state.token) {
    try {
      state.currentUser = JSON.parse(localStorage.getItem("auctionUser") || "null");
    } catch {
      state.currentUser = null;
    }
  }
  const myTeam = state.teams.find((team) => team.userId === state.currentUser?.id);
  if (myTeam) state.selectedTeamId = myTeam.id;

  PLAYERS = (serverState.lots || []).map(mapServerLot);
  const confirmedBids = (serverState.bids || []).map((bid) => ({
    teamId: bid.teamId,
    amount: Number(bid.amount) || 0,
    stamp: new Date(bid.createdAt).getTime(),
  }));
  // Keep an optimistic bid visible until the server's snapshot includes it.
  const stillPending = state.bidHistory.filter(
    (entry) =>
      entry.pending &&
      !confirmedBids.some(
        (bid) => bid.teamId === entry.teamId && bid.amount === entry.amount,
      ),
  );
  state.bidHistory = [...stillPending, ...confirmedBids].slice(0, 20);
  state.userPassed = false;
  renderServerAuction();
  renderDuel();
  if (myTeam) {
    const squadCount = Number(myTeam.playerCount) || 0;
    if (
      state.squadLoadedRoomId !== serverState.room.id ||
      state.squadLoadedCount !== squadCount
    ) {
      state.squadLoadedRoomId = serverState.room.id;
      state.squadLoadedCount = squadCount;
      if (squadCount > 0) loadMySquad(serverState.room.id);
    }
  }
}

function renderDuel() {
  const duel = state.serverState?.auction?.duelState;
  const participants = $("#duelParticipants");
  const queue = $("#duelQueue");
  if (!participants || !queue) return;
  const entries = duel?.participants || [];
  const seats = entries.filter((p) => ["active", "pending_response"].includes(p.status));
  participants.innerHTML = [0, 1].map((index) => {
    const player = seats[index];
    return `<div class="duel-participant"><strong>Slot ${index + 1}</strong><br>${player ? `${String(player.teamName).replace(/[&<>"]/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))} · ${player.status.replace("_", " ")}` : "Open"}</div>`;
  }).join("");
  const waiting = entries.filter((p) => ["waiting", "claiming"].includes(p.status));
  queue.textContent = waiting.length
    ? `Waiting: ${waiting.map((p) => p.teamName).join(", ")}${duel?.claimEndsAt ? ` · ${duel.participants.find((p) => p.teamId === duel.claimTeamId)?.teamName || "Next team"} has ${Math.max(0, Math.ceil((duel.claimEndsAt - Date.now()) / 1000))}s to bid` : ""}`
    : "No teams waiting";
  $("#duelStatus").textContent = duel?.status || "Open slots";
  const me = entries.find((p) => p.teamId === state.selectedTeamId);
  const canTakeSeat = (duel?.participants || []).filter((p) => ["active", "pending_response"].includes(p.status)).length < 2;
  $("#duelAvailability").textContent = me?.status === "timed_out"
    ? "Your response window expired. Bid the next amount to re-enter the duel."
    : ["active", "pending_response"].includes(me?.status)
      ? (me.status === "pending_response" ? "Your 10-second response window is open." : "You’re in the duel.")
      : canTakeSeat
        ? "An open slot is available—your first bid enters the duel."
        : "Both duel slots are occupied. Your bids are disabled until a slot opens.";
}

async function loadMySquad(roomId) {
  try {
    const result = await auctionApi(
      `/auction/rooms/${encodeURIComponent(state.roomCode)}/squad`,
    );
    if (state.serverState?.room?.id !== roomId) return;
    const team = state.teams.find((item) => item.id === result.teamId);
    if (!team) return;
    team.players = (result.squad || []).map((player) => ({
      ...player,
      price: Number(player.price) || 0,
    }));
    renderSquad();
    if (!$("#squadModal").hidden) renderSquadModal();
    if (!$("#resultModal").hidden) renderResults();
  } catch (error) {
    if (state.serverState?.room?.id === roomId) state.squadLoadedCount = -1;
    showToast(`Could not load your squad: ${error.message}`);
  }
}

function renderServerAuction() {
  if (!state.serverState) return;
  $("#landingView").hidden = true;
  $("#auctionView").hidden = false;
  renderAuctionShell();
  const status = $(".auction-status");
  $("#passLot").hidden = true;
  $("#skipAuction").hidden = true;
  if (status) {
    const label = state.phase === "waiting"
      ? "WAITING"
      : state.phase === "finished"
        ? "COMPLETE"
        : state.phase === "sold"
          ? "LOT SOLD"
          : state.phase === "unsold"
            ? "LOT UNSOLD"
            : "LIVE";
    status.innerHTML = `<span class="live-dot"></span> ${label}`;
  }
  const canAdvance = isHost() && (state.phase === "sold" || state.phase === "unsold");
  $("#nextLotBtn").hidden = !canAdvance;
  $("#footerNextLot").hidden = !canAdvance;
  const player = currentPlayer();
  if (player) {
    if (state.phase === "bidding") {
      const soldBanner = $("#soldBanner");
      if (soldBanner) soldBanner.hidden = true;
    }
    renderPlayerStage(player);
    renderBidSummary();
    renderBidFeed();
    updateHeaderLotStatus();
    updateTimerUI();
    $("#activityText").textContent = state.phase === "waiting"
      ? `Waiting for ${state.serverState.room.hostName} to start the auction.`
      : `${player.name} is on the block at ${formatCr(player.base)}`;
  } else {
    $("#auctionLotStatus").textContent = "Waiting for auction start";
    $("#stageLotLabel").textContent = "IPL 2027 AUCTION";
    $("#stageRound").textContent = "PLAYER POOL LOADS WHEN THE HOST STARTS";
    $(".stage-topline__live").textContent = "WAITING FOR HOST";
    $("#playerInitials").textContent = "—";
    $("#playerNumber").textContent = "";
    $("#playerName").textContent = "Waiting for the host to start";
    $("#playerMeta").textContent = "The real IPL 2027 player pool will appear when the auction begins.";
    $("#playerTier").textContent = "WAITING";
    $("#playerRole").textContent = "No live lot";
    $("#playerCountry").textContent = "";
    $("#playerStats").innerHTML = "";
    $("#basePrice").textContent = "—";
    $("#playerNote").textContent = "No player is currently on the block";
    $("#currentBid").textContent = "—";
    $("#leadingBidder").innerHTML = `<div><small>Status</small><span>Waiting for host</span></div>`;
    $("#activityText").textContent = `Waiting for ${state.serverState.room.hostName} to start the auction.`;
    $("#lotRailCount").textContent = "Awaiting start";
    $("#lotList").innerHTML = `<div class="bid-feed__empty">The 282-player auction shortlist loads when the host starts.</div>`;
    $("#bidFeed").innerHTML = `<div class="bid-feed__empty">No bids yet. The auction has not started.</div>`;
    $("#pulseBidders").textContent = `${state.teams.filter((team) => !team.isCpu).length} bidders`;
    $("#pulseTeams").textContent = `${state.teams.length} teams in the room`;
    $("#timerText").textContent = "—";
    $("#timerNumber").textContent = "—";
    $("#timerLabel").textContent = "Waiting for host";
    $("#bidHint").textContent = "Bidding opens when the auction starts";
    $("#maxBidLabel").textContent = "";
    $$(".quick-bid").forEach((button) => (button.disabled = true));
    $("#passLot").disabled = true;
    $("#skipAuction").disabled = true;
    $("#nextLotBtn").hidden = true;
    $("#footerNextLot").hidden = true;
    updatePauseButton();
  }
}

async function authenticate(mode) {
  const email = $("#authEmail")?.value.trim();
  const password = $("#authPassword")?.value;
  const name = $("#authName")?.value.trim();
  if (!email || !password || (mode === "register" && !name)) {
    showToast(mode === "register" ? "Enter your name, email, and password." : "Enter your email and password.");
    return;
  }
  const response = await fetch(`${API_BASE}/auth/${mode}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, ...(mode === "register" ? { name } : {}) }),
  });
  const result = await response.json();
  if (!response.ok || !result.success || !result.token) throw new Error(result.error || "Sign in failed.");
  state.token = result.token;
  state.currentUser = result.user;
  localStorage.setItem("auctionAccessToken", result.token);
  localStorage.setItem("auctionUser", JSON.stringify(result.user));
  closeModal("auth");
  showToast(`Signed in as ${result.user?.name || email}.`);
  const action = state.pendingAuthAction;
  state.pendingAuthAction = null;
  if (action) await action();
}

function requireAuthentication(action) {
  if (state.token) {
    action().catch((error) => showToast(error.message));
    return;
  }
  state.pendingAuthAction = action;
  $("#authNameField").hidden = true;
  $("#authSubmit").dataset.mode = "login";
  $("#authSubmit").textContent = "Sign in";
  $("#authModeToggle").textContent = "Need an account? Create one";
  openModal("auth");
}

async function runButtonAction(button, busyText, action) {
  if (!button || button.disabled) return;
  const original = button.innerHTML;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = busyText;
  try {
    await action();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.innerHTML = original;
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}

/* ---------- Toast + sound ---------- */
function showToast(message) {
  const toast = $("#toast");
  const text = $("#toastText");
  if (!toast || !text) return;
  text.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(state.toastTimeout);
  state.toastTimeout = setTimeout(() => toast.classList.remove("is-visible"), 2800);
}

function playTone(frequency = 720, duration = 0.055, type = "sine", volume = 0.035) {
  if (!state.soundOn) return;
  try {
    if (!state.audioContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      state.audioContext = new AudioCtx();
    }
    const context = state.audioContext;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(volume, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + duration);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + duration);
  } catch {
    /* Audio is a nice-to-have. */
  }
}

/* ---------- Landing rendering ---------- */
function renderLandingTeams() {
  const grid = $("#landingTeamGrid");
  if (!grid) return;
  grid.innerHTML = TEAMS.map(
    (team) => `
      <button class="team-card" data-team="${team.id}" style="--team:${team.color}">
        <span class="team-card__crest">${team.crest}</span>
        <span class="team-card__info">
          <strong>${team.city}</strong>
          <span>${team.shortName}</span>
        </span>
        <span class="team-card__arrow">↗</span>
        <span class="team-card__meta">
          <span>${team.short} · <b>IPL 2027</b></span>
          <span>Pick side</span>
        </span>
      </button>
    `,
  ).join("");
}

function renderFranchisePicker() {
  const picker = $("#franchisePicker");
  if (!picker) return;
  picker.innerHTML = TEAMS.map(
    (team) => `
      <button class="franchise-option ${team.id === state.selectedTeamId ? "is-active" : ""}" data-team="${team.id}" style="--team:${team.color}">
        <span class="franchise-option__crest">${team.crest}</span>
        <span class="franchise-option__text">
          <strong>${team.city}</strong>
          <span>${team.shortName}</span>
        </span>
      </button>
    `,
  ).join("");
}

function updateCreateSummary() {
  const team = TEAMS.find((item) => item.id === state.selectedTeamId) || TEAMS[0];
  if (team) state.startingPurse = Number(team.purseRemainingCr) || 0;
  const nameInput = $("#roomNameInput");
  const roomName = nameInput && nameInput.value.trim() ? nameInput.value.trim() : "Friday Night Cricket";
  const summaryRoomName = $("#summaryRoomName");
  const summaryTeam = $("#summaryTeam");
  const summaryCode = $("#summaryCode");
  const summaryPurse = $("#summaryPurse");
  const franchisePurse = $("#franchisePurseSummary");
  const summarySquad = $("#summarySquad");
  const summaryTimer = $("#summaryTimer");
  const people = $(".summary-people p");

  if (summaryRoomName) summaryRoomName.textContent = roomName;
  if (summaryTeam && team) {
    summaryTeam.innerHTML = `
      <span class="summary-crest" style="--team:${team.color}">${team.crest}</span>
        <div><strong>${team.name}</strong><span>Your franchise</span></div>
    `;
  } else if (summaryTeam) {
    summaryTeam.textContent = "Loading IPL franchises…";
  }
  if (summaryCode) summaryCode.textContent = state.roomCode || "Generated on create";
  if (summaryPurse) summaryPurse.textContent = team
    ? `${formatCr(team.purseRemainingCr)} · ${team.short}`
    : "Loading franchise purse…";
  if (franchisePurse) franchisePurse.textContent = team
    ? `${formatCr(team.purseRemainingCr)} available · ${team.short}`
    : "Loading franchise purse…";
  if (summarySquad) summarySquad.textContent = String(state.squadSize);
  if (summaryTimer) summaryTimer.textContent = `${state.timer}s`;
  if (people) {
    people.innerHTML = state.fillCpu
      ? `<strong>${Math.max(0, TEAMS.length - 1)} CPU rivals</strong><br />one for every remaining IPL franchise`
      : `<strong>${Math.max(0, TEAMS.length - 1)} seats open</strong><br />invite friends to fill the franchises`;
  }
  const stackLast = $(".summary-people .avatar-stack > span:last-child");
  if (stackLast) stackLast.textContent = state.fillCpu
    ? `+${Math.max(0, TEAMS.length - 3)}`
    : `+${Math.max(0, TEAMS.length - 1)}`;
}

function updateFranchisePicker() {
  $$(".franchise-option").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.team === state.selectedTeamId);
  });
  updateCreateSummary();
}

/* ---------- Modal helpers ---------- */
const MODAL_NAMES = ["auth", "create", "join", "squad", "result"];

function openModal(name) {
  MODAL_NAMES.forEach((modalName) => {
    const modal = $(`#${modalName}Modal`);
    if (modal) modal.hidden = modalName !== name;
  });
  document.body.style.overflow = "hidden";
  const active = $(`#${name}Modal`);
  if (active) {
    const focusable =
      active.querySelector("input:not([type='checkbox'])") || active.querySelector("button");
    if (focusable && name !== "result") {
      setTimeout(() => focusable.focus({ preventScroll: true }), 120);
    }
  }
}

function closeModal(name) {
  const modal = $(`#${name}Modal`);
  if (modal) modal.hidden = true;
  if (!MODAL_NAMES.some((modalName) => !$(`#${modalName}Modal`)?.hidden)) {
    document.body.style.overflow = "";
  }
}

function closeAllModals() {
  MODAL_NAMES.forEach((name) => {
    const modal = $(`#${name}Modal`);
    if (modal) modal.hidden = true;
  });
  document.body.style.overflow = "";
}

function openCreateModal(teamId) {
  if (teamId) state.selectedTeamId = teamId;
  renderFranchisePicker();
  updateCreateSummary();
  openModal("create");
}

/* ---------- Auction setup ---------- */
async function startAuction(config = {}) {
  closeAllModals();
  const selected = TEAMS.find((team) => team.id === state.selectedTeamId) || TEAMS[0];
  if (!selected) throw new Error("No IPL franchises were returned by the server.");
  state.startingPurse = Number(selected.purseRemainingCr) || 0;
  const response = await auctionApi("/auction/rooms", {
    method: "POST",
    body: {
      name: (config.roomName || "Friday Night Cricket").trim(),
      team: { shortCode: selected.short },
      settings: {
        squadSize: Number(config.squadSize ?? state.squadSize),
        bidTimer: Number(config.timer ?? state.timer),
        maxTeams: TEAMS.length,
        cpuDifficulty: String(config.cpuDifficulty || state.cpuDifficulty).toLowerCase(),
      },
      fillCpu: config.fillCpu ?? state.fillCpu,
    },
  });
  applyServerState(response.state);
  // Room is created in 'waiting' status; do NOT auto-start.
  // Show the room code in a toast so the host can share it with players.
  showToast(`Room created: ${response.state.roomCode}. Copy this code to share with players.`);
}

async function joinAuction(code) {
  const selected = TEAMS.find((team) => team.id === state.selectedTeamId) || TEAMS[0];
  const response = await auctionApi("/auction/rooms/join", {
    method: "POST",
    body: {
      code: String(code || "").trim().toUpperCase(),
      team: selected ? { shortCode: selected.short } : undefined,
    },
  });
  applyServerState(response.state);
  await connectAuctionSocket();
  await socketRequest("auction:subscribe", { code: response.state.room.code });
  closeAllModals();
  window.scrollTo({ top: 0, behavior: "instant" });
  if (state.serverState?.auction?.status === "live") {
    showToast(`Joined live auction ${response.state.room.code}.`);
  } else {
    showToast("Joined. Waiting for the host to start the auction.");
  }
}

async function startWaitingAuction() {
  const result = await auctionApi(
    `/auction/rooms/${encodeURIComponent(state.roomCode)}/start`,
    { method: "POST" },
  );
  applyServerState(result.state);
  showToast("Auction started.");
}

function renderAuctionShell() {
  $("#auctionRoomName").textContent = state.roomName;
  $("#auctionRoomCode").textContent = `ROOM · ${state.roomCode}`;
  $("#headerPurse").textContent = formatCr(teamPurse(userTeam()));
  $("#teamCount").textContent = `${state.teams.length} teams`;
  $("#lotRailCount").textContent = `${state.totalLots} lots`;
  $("#soundToggle").classList.toggle("is-on", state.soundOn);
  renderLotRail();
  renderAuctionTeams();
  renderSquad();
  updatePauseButton();
}

function clearAuctionTimers() {
  clearInterval(state.timerInterval);
  clearTimeout(state.cpuTimeout);
  clearTimeout(state.autoNextTimeout);
  state.timerInterval = null;
  state.cpuTimeout = null;
  state.autoNextTimeout = null;
}

/* ---------- Lot lifecycle ---------- */
function loadLot(index) {
  clearAuctionTimers();
  const player = playerAt(index);
  state.lotIndex = index;
  state.phase = "bidding";
  state.paused = false;
  state.userPassed = false;
  state.currentBid = player.base;
  state.currentBidderId = null;
  state.bidHistory = [];
  state.timeLeft = state.timer;

  const banner = $("#soldBanner");
  if (banner) banner.hidden = true;
  $("#footerNextLot").hidden = true;
  $("#soldConfetti").innerHTML = "";

  renderPlayerStage(player);
  renderLotRail();
  renderAuctionTeams();
  renderSquad();
  renderBidSummary();
  renderBidFeed();
  updateHeaderLotStatus();
  updatePauseButton();
  updateTimerUI();

  state.timerInterval = setInterval(tickTimer, 100);
  scheduleCpuBid(1800 + Math.random() * 1100);
  $("#activityText").textContent = `${player.name} is on the block at ${formatCr(player.base)}`;
}

function renderPlayerStage(player) {
  if (!player) return;
  $("#playerInitials").textContent = player.initials;
  $("#playerNumber").textContent = player.number;
  $("#playerName").textContent = player.name;
  $("#playerMeta").textContent = `${player.age} years · ${player.hand} · ${player.style}`;
  $("#playerTier").textContent = player.tier;
  $("#playerRole").textContent = player.role;
  $("#playerCountry").textContent = `${player.flag} ${player.country}`;
  $("#basePrice").textContent = formatCr(player.base);
  $("#playerNote").textContent = player.note;
  const img = $("#playerImage");
  if (img) {
    img.src = player.imageUrl || "";
    img.alt = player.name;
    img.style.display = player.imageUrl ? "block" : "none";
    img.classList.toggle("visible", !!player.imageUrl);
    $(".portrait-initials")?.classList.toggle("visible", !player.imageUrl);
  }
  $("#playerRoleIcon").innerHTML = `<svg><use href="#${ROLE_ICON[player.roleGroup] || "icon-bat"}"></use></svg>`;
  $("#playerStats").innerHTML = player.stats
    .map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
}

function updateHeaderLotStatus() {
  const index = state.lotIndex;
  $("#stageLotLabel").textContent = `LOT ${pad(index + 1)} / ${pad(state.totalLots)}`;
  $("#stageRound").textContent = `${currentPlayer()?.tier || "IPL 2027 AUCTION"} · ${currentPlayer()?.points?.toFixed(2) || "0"} PTS`;
  $("#auctionLotStatus").textContent = `Lot ${pad(index + 1)} of ${state.totalLots}`;
  $("#railRound").textContent = currentPlayer()?.note || "Real player pool";
}

function renderLotRail() {
  const list = $("#lotList");
  if (!list) return;
  list.innerHTML = PLAYERS.slice(0, state.totalLots)
    .map((player, index) => {
      const lotIndex = player.lotNumber ? player.lotNumber - 1 : state.lotsOffset + index;
      const classes = [
        "lot-item",
        lotIndex === state.lotIndex ? "is-active" : "",
        player.status === "sold" || player.status === "unsold" ? "is-past" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `
        <div class="${classes}">
          <span class="lot-item__num">${pad(lotIndex + 1)}</span>
          <span class="lot-item__info">
            <strong>${player.name}</strong>
            <span>${player.role} · ${player.country}</span>
          </span>
          <span class="lot-item__base">${player.base.toFixed(2)}</span>
        </div>
      `;
    })
    .join("");
}

function renderAuctionTeams() {
  const list = $("#auctionTeamList");
  if (!list) return;
  list.innerHTML = state.teams
    .map((team) => {
      const isYou = team.id === state.selectedTeamId;
      const isLeading = team.id === state.currentBidderId && state.phase === "bidding";
      const initialPurse = Number(team.purse) + Number(team.spent);
      const percentage = initialPurse > 0
        ? Math.max(0, Math.min(100, (team.purse / initialPurse) * 100))
        : 0;
      return `
        <div class="team-row ${isYou ? "is-you" : ""} ${isLeading ? "is-leading" : ""}">
          <span class="mini-crest" style="--team:${team.color}">${team.crest}</span>
          <div class="team-row__info">
            <div class="team-row__name">${team.name} ${isYou ? "<em>YOU</em>" : ""}</div>
            <div class="team-row__bar" style="--team:${team.color};--pct:${percentage}%"><span></span></div>
          </div>
          <div class="team-row__meta">
            <strong>${formatCr(team.purse)}</strong>
          <span>${Number(team.playerCount) || 0}/${state.squadSize} players</span>
          </div>
        </div>
      `;
    })
    .join("");
  $("#teamCount").textContent = `${state.teams.length} teams`;
  $("#headerPurse").textContent = formatCr(teamPurse(userTeam()));
}

function renderSquad() {
  const team = userTeam();
  if (!team) return;
  const rating = computeRating();
  $("#squadCount").textContent = `${squadPlayerCount(team)} / ${state.squadSize}`;
  $("#squadRating").textContent = rating ?? "—";
  $("#headerPurse").textContent = formatCr(team.purse);

  const slots = $("#squadSlots");
  if (slots) {
    slots.innerHTML = Array.from({ length: state.squadSize }, (_, index) => {
      const player = team.players[index];
      if (!player) return `<span class="squad-slot">+</span>`;
      return `<span class="squad-slot is-filled" title="${player.name}">${player.initials}</span>`;
    }).join("");
  }

  renderPulse();
  if (!$("#squadModal").hidden) renderSquadModal();
}

function renderPulse() {
  const team = userTeam();
  if (!team) return;
  const slotsLeft = Math.max(0, state.squadSize - squadPlayerCount(team));
  const uniqueBidders = new Set(state.bidHistory.map((entry) => entry.teamId)).size;
  const counts = team.departmentCounts || { bat: 0, bowl: 0, all: 0 };
  const requirements = team.requirements || { bat: 0, bowl: 0, all: 0 };
  const needs = [];
  if (counts.bat < requirements.bat) needs.push(`${requirements.bat - counts.bat} bat`);
  if (counts.bowl < requirements.bowl) needs.push(`${requirements.bowl - counts.bowl} bowl`);
  if (counts.all < requirements.all) needs.push(`${requirements.all - counts.all} all-rounder`);

  $("#pulseBidders").textContent = `${uniqueBidders} bidder${uniqueBidders === 1 ? "" : "s"}`;
  $("#pulseTeams").textContent = `${state.teams.length} teams in the room`;
  $("#pulseNeeds").textContent = slotsLeft ? `${slotsLeft} slot${slotsLeft === 1 ? "" : "s"} open` : "Squad complete";
  $("#pulseRoles").textContent = needs.length ? `Need ${needs.join(" · ")}` : (team.compositionMet ? "Department minimums met" : "Composition pending");
  $("#pulseBudget").textContent = formatCr(team.purse);
  $("#pulseAvg").textContent = slotsLeft
    ? `${formatCr(team.purse / slotsLeft)} avg / slot`
    : "Ready for the final";
}


function renderBidSummary() {
  const player = currentPlayer();
  const bidder = state.currentBidderId ? teamById(state.currentBidderId) : null;
  const team = userTeam();
  const rating = computeRating();

  $("#currentBid").textContent = formatCr(state.currentBid || player?.base || 0);

  if (bidder) {
    $("#leadingBidder").innerHTML = `
      <span class="mini-crest" style="--team:${bidder.color}">${bidder.crest}</span>
      <div><small>Leading</small><span>${bidder.name}</span></div>
    `;
  } else {
    $("#leadingBidder").innerHTML = `
      <span class="mini-crest" style="--team:#334155">?</span>
      <div><small>Status</small><span>No bids yet</span></div>
    `;
  }

  if (rating) {
    $("#squadRating").textContent = rating;
  }

  const hint = $("#bidHint");
  if (hint) {
    if (state.phase === "sold" || state.phase === "unsold") hint.textContent = "Lot closed";
    else if (state.phase === "finished") hint.textContent = "Auction complete";
    else if (state.paused) hint.textContent = "Auction paused";
    else if (state.userPassed) hint.textContent = "You passed this lot";
    else if (isUserLeading()) hint.textContent = "You’re leading — hold";
    else if (!bidder) hint.textContent = `Open at ${formatCr(state.currentBid)}`;
    else hint.textContent = `Next bid ${formatCr(nextBidAmount())}`;
  }

  if (team) {
    const max = Number(team.maxBid) || maxBidFor(team);
    $("#maxBidLabel").textContent = `Max bid ${formatCr(max)}`;
    const squadFull = squadPlayerCount(team) >= state.squadSize;
    const noBidYet = !state.currentBidderId;
    const quickButtons = $$(".quick-bid");
    // Match the server's tiered increments so every button sends a legal bid.
    const step = bidIncrementFor(state.currentBid);
    const multipliers = [1, 2, 4];

    quickButtons.forEach((button, index) => {
      const increment = round2(step * (multipliers[index] || 1));
      button.dataset.increment = String(increment);
      const amount = noBidYet ? state.currentBid : round2(state.currentBid + increment);
      const isPrimary = noBidYet ? index === 0 : index === 2;
      button.classList.toggle("quick-bid--primary", isPrimary);
      button.innerHTML = noBidYet
        ? index === 0
          ? `Open ${formatCrShort(amount)}`
          : `<span>+</span>${formatBidShort(increment)}`
        : `<span>+</span>${formatBidShort(increment)}`;
      button.disabled =
        state.bidPending ||
        state.phase !== "bidding" ||
        state.paused ||
        state.userPassed ||
        isUserLeading() ||
        !canUserBidDuel() ||
        squadFull ||
        amount > max ||
        (noBidYet && index > 0);
    });
  }
}

function canUserBidDuel() {
  const duel = state.serverState?.auction?.duelState;
  if (!duel) return true;
  const participants = duel.participants || [];
  const me = participants.find((participant) => participant.teamId === state.selectedTeamId);
  if (["active", "pending_response"].includes(me?.status)) return true;
  const seated = participants.filter((participant) => ["active", "pending_response"].includes(participant.status)).length;
  return seated < 2;
}

function formatCrShort(value) {
  if (value < 1) return `₹${Math.round(value * 100)}L`;
  return `₹${round2(value).toFixed(2)} Cr`;
}

function formatBidShort(value) {
  if (value < 1) return `₹${Math.round(value * 100)}L`;
  return `₹${round2(value).toFixed(2)} Cr`;
}

function renderBidFeed() {
  const feed = $("#bidFeed");
  if (!feed) return;
  if (state.bidHistory.length === 0) {
    feed.innerHTML = `
      <div class="bid-feed__empty">
        <span class="empty-paddle"><svg><use href="#icon-gavel"></use></svg></span>
        <strong>The room is waiting.</strong>
        <span>Open the bidding or let the CPUs make the first move.</span>
      </div>
    `;
    return;
  }
  feed.innerHTML = state.bidHistory
    .slice(0, 8)
    .map((entry) => {
      const team = teamById(entry.teamId);
      if (!team) return "";
      const isYou = entry.teamId === state.selectedTeamId;
      const seconds = Math.max(0, Math.round((Date.now() - entry.stamp) / 1000));
      return `
        <div class="bid-entry ${isYou ? "bid-entry--you" : ""}">
          <span class="mini-crest" style="--team:${team.color}">${team.crest}</span>
          <span class="bid-entry__team">${team.name}${isYou ? " · you" : ""}</span>
          <strong>${formatCr(entry.amount)}</strong>
          <span class="bid-entry__time">${seconds === 0 ? "now" : `${seconds}s`}</span>
        </div>
      `;
    })
    .join("");
}

function updateTimerUI() {
  const seconds = Math.max(0, Math.ceil(state.timeLeft));
  const circumference = 2 * Math.PI * 52;
  const fraction = state.timer > 0 ? Math.max(0, Math.min(1, state.timeLeft / state.timer)) : 0;
  const circle = $("#timerCircle");
  const number = $("#timerNumber");
  const label = $("#timerLabel");
  const summaryTimer = $("#timerText");

  if (number) number.textContent = pad(seconds);
  if (summaryTimer) summaryTimer.textContent = `${seconds}s`;
  if (circle) {
    circle.style.strokeDashoffset = String(circumference * (1 - fraction));
    circle.style.stroke = seconds <= 3 && state.phase === "bidding" ? "#ff7da0" : "#c8ff3d";
  }
  if (label) {
    if (state.paused) label.textContent = "Auction paused";
    else if (state.phase === "sold") label.textContent = "Sold";
    else if (state.phase === "unsold") label.textContent = "Unsold";
    else if (state.phase === "finished") label.textContent = "Auction complete";
    else if (state.phase === "waiting") label.textContent = "Waiting for host";
    else if (seconds <= 3) label.textContent = "Going once…";
    else label.textContent = "Bidding open";
  }
}

function tickTimer() {
  if (state.phase !== "bidding" || state.paused || !state.serverState) return;
  const lotEndsAt = state.serverState.auction?.lotEndsAt;
  state.timeLeft = lotEndsAt
    ? Math.max(0, (new Date(lotEndsAt).getTime() - Date.now()) / 1000)
    : round2(state.timeLeft - 0.1);
  if (state.timeLeft <= 0) state.timeLeft = 0;
  updateTimerUI();
}

/* ---------- Bidding engine ---------- */
function scheduleCpuBid(delay) {
  clearTimeout(state.cpuTimeout);
  if (state.phase !== "bidding" || state.paused) return;
  const wait = delay ?? 1300 + Math.random() * 1500;
  state.cpuTimeout = setTimeout(cpuBid, wait);
}

function cpuMaxPrice(team) {
  const player = currentPlayer();
  const difficulty = DIFFICULTY[state.cpuDifficulty] || DIFFICULTY.Sharp;
  const tierMultiplier = player.tier === "Marquee" ? 1.25 : player.tier === "Overseas" ? 1.08 : 1;
  const max = player.base * (3 + team.aggression * 4.8) * difficulty.multiplier * tierMultiplier;
  return Math.min(maxBidFor(team), round2(max));
}

function cpuBid() {
  // CPU bidders run on the server; the browser never chooses bids.
}

// Show the bid immediately while the server confirms it in the background.
function applyOptimisticBid(team, amount) {
  const auction = state.serverState?.auction;
  const previous = {
    currentBid: state.currentBid,
    currentBidderId: state.currentBidderId,
    timeLeft: state.timeLeft,
    lotEndsAt: auction?.lotEndsAt || null,
  };
  const value = round2(amount);

  state.currentBid = value;
  state.currentBidderId = team.id;
  state.bidHistory = [
    { teamId: team.id, amount: value, stamp: Date.now(), pending: true },
    ...state.bidHistory,
  ].slice(0, 20);

  if (auction) {
    auction.currentBid = value;
    auction.currentBidderTeamId = team.id;
    // The server resets the response window to 10s on every accepted bid.
    auction.lotEndsAt = new Date(Date.now() + 10000);
  }
  state.timeLeft = 10;

  renderBidSummary();
  renderBidFeed();
  updateTimerUI();
  return previous;
}

function rollbackOptimisticBid(previous, teamId, amount) {
  const value = round2(amount);
  state.bidHistory = state.bidHistory.filter(
    (entry) => !(entry.pending && entry.teamId === teamId && entry.amount === value),
  );
  // Only revert the headline if our optimistic values are still on screen;
  // a newer server bid should win.
  if (state.currentBidderId === teamId && state.currentBid === value) {
    state.currentBid = previous.currentBid;
    state.currentBidderId = previous.currentBidderId;
    state.timeLeft = previous.timeLeft;
    if (state.serverState?.auction) {
      state.serverState.auction.currentBid = previous.currentBid;
      state.serverState.auction.currentBidderTeamId = previous.currentBidderId;
      state.serverState.auction.lotEndsAt = previous.lotEndsAt;
    }
  }
  renderBidSummary();
  renderBidFeed();
  updateTimerUI();
}

async function placeBid(teamId, amount) {
  if (
    state.phase !== "bidding" ||
    teamId !== state.selectedTeamId ||
    state.bidPending
  ) return;
  const team = teamById(teamId);
  state.bidPending = true;
  const previous = team ? applyOptimisticBid(team, amount) : null;
  $$(".quick-bid").forEach((button) => (button.disabled = true));
  try {
    await socketRequest("auction:bid", { code: state.roomCode, amount }, 8000);
    playTone(980, 0.06, "sine");
  } catch (error) {
    if (previous) rollbackOptimisticBid(previous, teamId, amount);
    showToast(error.message);
  } finally {
    state.bidPending = false;
    $$(".quick-bid").forEach((button) => (button.disabled = false));
    renderBidSummary();
  }
}

/* ---------- Close a lot ---------- */
function concludeLot() {
  // Lot settlement and auto-advance are authoritative server-side operations.
}

function showSoldBanner(team, player, soldPrice) {
  const banner = $("#soldBanner");
  if (!banner) return;
  if (!player) return;
  const winningTeam = team ? teamById(team.id) || team : null;
  const sold = Boolean(team);
  $("#soldEyebrow").textContent = sold ? "SOLD" : "UNSOLD";
  $("#soldHeadline").textContent = player.name;
  $("#soldSubline").textContent = sold
    ? `goes to ${winningTeam.name} for ${formatCr(Number(soldPrice) || state.currentBid)}`
    : "finds no takers in the room today";

  const soldTeam = $("#soldTeam");
  soldTeam.hidden = !sold;
  if (sold) {
    soldTeam.innerHTML = `
      <span class="mini-crest" style="--team:${winningTeam.color}">${winningTeam.crest}</span>
      <span>${winningTeam.name}</span>
    `;
  }

  const confetti = $("#soldConfetti");
  confetti.innerHTML = sold
    ? Array.from({ length: 26 }, (_, index) => {
        const left = Math.random() * 100;
        const delay = Math.random() * 1.2;
        const duration = 1.5 + Math.random() * 1.3;
        return `<span style="left:${left}%;animation-delay:${delay}s;animation-duration:${duration}s"></span>`;
      }).join("")
    : "";

  banner.hidden = false;
}

async function nextLot() {
  if (state.phase !== "sold" && state.phase !== "unsold") return;
  if (!isHost()) return showToast("The host controls lot advancement.");
  try {
    const result = await auctionApi(
      `/auction/rooms/${encodeURIComponent(state.roomCode)}/next`,
      { method: "POST" },
    );
    applyServerState(result.state);
  } catch (error) {
    showToast(error.message);
  }
}

function finishAuction() {
  clearAuctionTimers();
  state.phase = "finished";
  const banner = $("#soldBanner");
  if (banner) banner.hidden = true;
  $("#footerNextLot").hidden = true;
  $("#auctionLotStatus").textContent = "Auction complete";
  $("#activityText").textContent = "Auction complete. The group chat has gone quiet.";
  updateTimerUI();
  renderAuctionTeams();
  renderSquad();
  renderResults();
  openModal("result");
}

function renderResults() {
  const team = userTeam();
  const rating = Number(team?.points) || Number(team?.squadPoints) || 0;
  const players = team ? team.players : [];

  $("#resultRating").textContent = rating.toFixed(2);
  $("#resultPlayers").textContent = String(players.length);
  $("#resultSpent").textContent = formatCr(team?.spent ?? 0);
  $("#resultPurse").textContent = formatCr(team?.purse ?? 0);
  const champion = state.champion;
  $("#resultTitle").textContent = champion?.id === team?.id ? "You won the auction." : (champion ? `${champion.short} takes it.` : "No champion.");
  $("#resultLede").textContent = champion
    ? `${champion.name} finished with ${Number(champion.points).toFixed(2)} counted points${champion.compositionMet ? " and met the squad minimums" : ""}.`
    : "No team met the department minimums. The next auction is yours.";

  $("#resultSquad").innerHTML = players.length
    ? players
        .map(
          (player) =>
            `<span class="result-player">${player.initials} · ${player.name} <b>${formatCr(player.price)}</b></span>`,
        )
        .join("")
    : `<div class="squad-modal-empty">No players bought. Run it back and trust the process.</div>`;

  const simulate = $("#simulateMatchBtn");
  simulate.disabled = players.length === 0;
  simulate.innerHTML =
    players.length > 0
      ? `<svg><use href="#icon-play"></use></svg> Simulate the final`
      : `<svg><use href="#icon-bat"></use></svg> Build an XI first`;
}

function simulateFinal() {
  showToast("Match simulation is not part of the server auction.");
}

/* ---------- Squad modal ---------- */
function renderSquadModal() {
  const team = userTeam();
  if (!team) return;
  const rating = computeRating();
  $("#modalSquadCount").textContent = `${squadPlayerCount(team)} / ${state.squadSize}`;
  $("#modalSquadSpent").textContent = formatCr(team.spent);
  $("#modalSquadPurse").textContent = formatCr(team.purse);
  $("#modalSquadRating").textContent = rating ?? "—";
  $("#squadLede").textContent =
    squadPlayerCount(team) === 0
      ? "Every winning XI starts with one bid."
      : `${team.city} ${team.name} · ${squadPlayerCount(team)} player${squadPlayerCount(team) === 1 ? "" : "s"} locked in.`;

  const list = $("#squadModalList");
  if (squadPlayerCount(team) === 0) {
    list.innerHTML = `<div class="squad-modal-empty">No players yet. Your first winning bid will show up here.</div>`;
    return;
  }
  if (team.players.length === 0) {
    list.innerHTML = `<div class="squad-modal-empty">Loading your squad details…</div>`;
    return;
  }
  list.innerHTML = team.players
    .map(
      (player) => `
        <div class="squad-player">
          <span class="squad-player__avatar">${player.initials}</span>
          <span class="squad-player__name"><strong>${player.name}</strong><span>${player.role} · ${player.country || "Country unavailable"}</span></span>
          <span class="squad-player__price">${formatCr(player.price)}</span>
          <span class="squad-player__role">${player.tier}</span>
        </div>
      `,
    )
    .join("");
}

/* ---------- Navigation / reset ---------- */
async function leaveAuction(showMessage = true, updateUrl = true) {
  const code = state.roomCode;
  const previousFranchiseCode = userTeam()?.shortCode?.toLowerCase();
  if (code && state.token && state.phase === "waiting" && !isHost()) {
    try {
      await auctionApi(`/auction/rooms/${encodeURIComponent(code)}/leave`, {
        method: "POST",
      });
    } catch (error) {
      showToast(`Could not leave the room: ${error.message}`);
      return;
    }
  }
  clearAuctionTimers();
  if (state.socket) {
    state.socket.disconnect();
    state.socket = null;
  }
  state.serverState = null;
  state.roomCode = "";
  localStorage.removeItem("auctionRoomCode");
  if (updateUrl) setRoomUrl("");
  state.teams = [];
  PLAYERS = [];
  state.totalLots = 0;
  state.lotIndex = 0;
  state.lotsOffset = 0;
  state.squadLoadedRoomId = null;
  state.squadLoadedCount = -1;
  state.champion = null;
  state.selectedTeamId =
    TEAMS.find((team) => team.id === previousFranchiseCode)?.id ||
    TEAMS[0]?.id ||
    null;
  closeAllModals();
  state.phase = "idle";
  $("#auctionView").hidden = true;
  $("#landingView").hidden = false;
  window.scrollTo({ top: 0, behavior: "instant" });
  if (showMessage) showToast("Back in the lobby. The room will keep your seat warm.");
}

function updatePauseButton() {
  const button = $("#pauseAuction");
  if (!button) return;
  if (state.phase === "waiting" && isHost()) {
    button.disabled = false;
    button.innerHTML = `<svg><use href="#icon-play"></use></svg> Start auction`;
    return;
  }
  button.disabled = true;
  button.title = "The server owns the auction timer.";
  button.innerHTML = `<svg><use href="#icon-pause"></use></svg> Server timed`;
}

function togglePause() {
  if (state.phase === "waiting" && isHost()) {
    startWaitingAuction().catch((error) => showToast(error.message));
    return;
  }
  showToast("The server controls the auction timer; pausing is unavailable.");
}

function skipCurrentLot() {
  if (state.phase === "sold" || state.phase === "unsold") {
    nextLot();
    return;
  }
  showToast("The server settles each lot when its timer expires.");
}

function passLot() {
  showToast("Passing does not affect server bidding. Use the bid controls or wait for the lot to close.");
}

function placeUserBid(increment) {
  const team = userTeam();
  if (!team) return;
  if (state.phase !== "bidding" || state.paused) {
    showToast("Bidding is closed for this lot.");
    return;
  }
  if (state.userPassed) {
    showToast("You passed this lot. Wait for the next one.");
    return;
  }
  if (isUserLeading()) {
    showToast("You’re already leading. Let them come to you.");
    return;
  }
  if (squadPlayerCount(team) >= state.squadSize) {
    showToast("Your squad is full.");
    return;
  }

  const max = Number(team.maxBid) || maxBidFor(team);
  const amount = state.currentBidderId ? round2(state.currentBid + increment) : state.currentBid;
  if (amount > max) {
    showToast(`That bid breaks your purse. Max is ${formatCr(max)}.`);
    return;
  }

  placeBid(team.id, amount);
}

/* ---------- Room code / invite UI ---------- */
function setupRoomCodeCopy() {
  const codeEl = $("#auctionRoomCode");
  if (!codeEl || $("#copyRoomCodeBtn")) return;

  const row = document.createElement("div");
  row.className = "room-code-row";
  codeEl.parentNode.insertBefore(row, codeEl);
  row.appendChild(codeEl);

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.id = "copyRoomCodeBtn";
  copyBtn.className = "copy-btn copy-btn--room";
  copyBtn.title = "Copy room code";
  copyBtn.setAttribute("aria-label", "Copy room code");
  copyBtn.innerHTML = '<svg><use href="#icon-check"></use></svg><span>Copy code</span>';
  copyBtn.addEventListener("click", () => {
    if (!state.roomCode) return;
    copyText(state.roomCode, `Room code ${state.roomCode} copied.`);
  });

  const linkBtn = document.createElement("button");
  linkBtn.type = "button";
  linkBtn.id = "copyRoomLinkBtn";
  linkBtn.className = "copy-btn copy-btn--room copy-btn--link";
  linkBtn.title = "Copy invite link";
  linkBtn.setAttribute("aria-label", "Copy invite link");
  linkBtn.innerHTML = '<svg><use href="#icon-arrow-up-right"></use></svg><span>Invite link</span>';
  linkBtn.addEventListener("click", () => {
    if (!state.roomCode) return;
    copyText(roomUrl(state.roomCode), "Invite link copied.");
  });

  row.appendChild(copyBtn);
  row.appendChild(linkBtn);
}

let __urlJoinAttempted = false;
function maybeJoinFromUrl() {
  if (__urlJoinAttempted) return;
  const code = roomCodeFromUrl();
  if (!code) return;
  __urlJoinAttempted = true;
  state.roomCode = code;
  const input = $("#joinCodeInput");
  if (input) input.value = code;

  if (!state.token) {
    openModal("join");
    return;
  }
  joinAuction(code).catch((error) => {
    showToast(error.message);
    openModal("join");
  });
}

/* ---------- Event wiring ---------- */
function setupEventListeners() {
  document.addEventListener("click", (event) => {
    const openTrigger = event.target.closest("[data-open]");
    if (openTrigger) {
      const modal = openTrigger.dataset.open;
      if (modal === "create") openCreateModal();
      else if (modal === "join") openModal("join");
      return;
    }

    const closeTrigger = event.target.closest("[data-close-modal]");
    if (closeTrigger) {
      const modal = closeTrigger.dataset.closeModal;
      if (modal === "result") {
        leaveAuction(false);
      } else {
        closeModal(modal);
      }
      return;
    }

    const teamButton = event.target.closest("[data-team]");
    if (teamButton) {
      const teamId = teamButton.dataset.team;
      if (teamButton.closest("#franchisePicker")) {
        state.selectedTeamId = teamId;
        updateFranchisePicker();
        playTone(620, 0.035, "sine", 0.015);
      } else if (teamButton.closest("#landingTeamGrid")) {
        openCreateModal(teamId);
      }
      return;
    }

    const quickBid = event.target.closest(".quick-bid");
    if (quickBid) {
      placeUserBid(Number(quickBid.dataset.increment));
      return;
    }
  });

  $("#createRoomBtn")?.addEventListener("click", () => {
    const button = $("#createRoomBtn");
    const roomName = $("#roomNameInput")?.value.trim() || "Friday Night Cricket";
    const fillCpu = Boolean($("#fillCpuToggle")?.checked);
    requireAuthentication(() => runButtonAction(button, "Creating room…", () => createRoom({
      roomName,
      selectedTeamId: state.selectedTeamId,
      startingPurse: state.startingPurse,
      squadSize: state.squadSize,
      timer: state.timer,
      cpuDifficulty: state.cpuDifficulty,
      fillCpu,
    })));
  });

  $("#joinRoomBtn")?.addEventListener("click", () => {
    const button = $("#joinRoomBtn");
    const input = $("#joinCodeInput");
    const code = input?.value.trim();
    if (!code) {
      showToast("Enter a room code to join.");
      input?.focus();
      return;
    }
    requireAuthentication(() => runButtonAction(button, "Joining room…", () => joinAuction(code)));
  });

  $("#joinCodeInput")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") $("#joinRoomBtn")?.click();
  });

  $("#demoCodeBtn")?.addEventListener("click", () => {
    $("#joinCodeInput")?.focus();
  });

  $("#authSubmit")?.addEventListener("click", () => {
    authenticate($("#authSubmit").dataset.mode || "login").catch((error) => showToast(error.message));
  });

  $("#authModeToggle")?.addEventListener("click", () => {
    const registering = $("#authSubmit").dataset.mode !== "register";
    $("#authSubmit").dataset.mode = registering ? "register" : "login";
    $("#authSubmit").textContent = registering ? "Create account" : "Sign in";
    $("#authNameField").hidden = !registering;
    $("#authPassword").autocomplete = registering ? "new-password" : "current-password";
    $("#authModeToggle").textContent = registering
      ? "Already have an account? Sign in"
      : "Need an account? Create one";
  });

  $("#authPassword")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") $("#authSubmit")?.click();
  });

  $("#copyCodeBtn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(state.roomCode);
      showToast(`Room code ${state.roomCode} copied.`);
    } catch {
      showToast(`Your room code is ${state.roomCode}.`);
    }
  });

  $("#roomNameInput")?.addEventListener("input", updateCreateSummary);
  $("#fillCpuToggle")?.addEventListener("change", updateCreateSummary);

  $$("#purseOptions button").forEach((button) => {
    button.addEventListener("click", () => {
      state.startingPurse = Number(button.dataset.purse);
      $$("#purseOptions button").forEach((item) => item.classList.toggle("is-active", item === button));
      updateCreateSummary();
    });
  });

  $$("#squadOptions button").forEach((button) => {
    button.addEventListener("click", () => {
      state.squadSize = Number(button.dataset.squad);
      $$("#squadOptions button").forEach((item) => item.classList.toggle("is-active", item === button));
      updateCreateSummary();
    });
  });

  $$("#timerOptions button").forEach((button) => {
    button.addEventListener("click", () => {
      state.timer = Number(button.dataset.timer);
      $$("#timerOptions button").forEach((item) => item.classList.toggle("is-active", item === button));
      updateCreateSummary();
    });
  });

  $$("#cpuOptions button").forEach((button) => {
    button.addEventListener("click", () => {
      state.cpuDifficulty = button.dataset.cpu;
      $$("#cpuOptions button").forEach((item) => item.classList.toggle("is-active", item === button));
      updateCreateSummary();
    });
  });

  $("#navToggle")?.addEventListener("click", () => {
    const header = $(".site-header");
    const isOpen = header?.classList.toggle("nav-open");
    $("#navToggle")?.setAttribute("aria-expanded", String(Boolean(isOpen)));
  });

  $$(".site-nav a").forEach((link) => {
    link.addEventListener("click", () => {
      $(".site-header")?.classList.remove("nav-open");
      $("#navToggle")?.setAttribute("aria-expanded", "false");
    });
  });

  $("#soundToggle")?.addEventListener("click", () => {
    state.soundOn = !state.soundOn;
    $("#soundToggle")?.classList.toggle("is-on", state.soundOn);
    if (state.soundOn) {
      playTone(760, 0.06, "sine");
      showToast("Auction sound on.");
    } else {
      showToast("Auction sound off.");
    }
  });

  $("#settingsToggle")?.addEventListener("click", () => {
    showToast("Room settings are locked while the auction is live.");
  });

  $("#passLot")?.addEventListener("click", passLot);
  $("#pauseAuction")?.addEventListener("click", togglePause);
  $("#skipAuction")?.addEventListener("click", skipCurrentLot);
  $("#nextLotBtn")?.addEventListener("click", nextLot);
  $("#footerNextLot")?.addEventListener("click", nextLot);

  $("#viewSquadBtn")?.addEventListener("click", () => {
    renderSquadModal();
    openModal("squad");
  });

  $("#exitAuction")?.addEventListener("click", (event) => {
    event.preventDefault();
    leaveAuction();
  });
  $("#exitAuctionBtn")?.addEventListener("click", () => leaveAuction());

  $("#simulateMatchBtn")?.addEventListener("click", simulateFinal);
  $("#backToLobbyBtn")?.addEventListener("click", () => leaveAuction(false));

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const open = MODAL_NAMES.find((name) => !$(`#${name}Modal`)?.hidden);
      if (open) {
        if (open === "result") leaveAuction(false);
        else closeModal(open);
      }
    }
  });

  window.addEventListener("popstate", () => {
    const code = roomCodeFromUrl();
    const inAuction = !$("#auctionView")?.hidden;
    if (!code) {
      if (inAuction) leaveAuction(false, false);
      return;
    }
    if (inAuction && state.roomCode === code) return;

    const enterRoom = () => {
      state.roomCode = code;
      const input = $("#joinCodeInput");
      if (input) input.value = code;
      if (!state.token) {
        openModal("join");
        return;
      }
      joinAuction(code).catch((error) => {
        showToast(error.message);
        openModal("join");
      });
    };

    if (inAuction) leaveAuction(false, false).then(enterRoom);
    else enterRoom();
  });
}

function init() {
  renderLandingTeams();
  renderFranchisePicker();
  updateCreateSummary();
  setupEventListeners();
  setupRoomCodeCopy();
  // Join only after the franchise list is loaded so the room team can be
  // matched to the correct franchise/purse.
  fetch(`${API_BASE}/auction-data/teams`)
    .then((response) => {
      if (!response.ok) throw new Error("Could not load IPL franchises.");
      return response.json();
    })
    .then((data) => {
      setFranchises(data.teams);
      maybeJoinFromUrl();
    })
    .catch((error) => {
      showToast(error.message);
      maybeJoinFromUrl();
    });

  const demo = new URLSearchParams(window.location.search).get("demo");
  if (demo === "create") {
    openCreateModal();
  }
}

let __auctionAppInitialized = false;

/**
 * Mounts the original BIDWAR controller against the exact original DOM that
 * React renders. Safe to call more than once (React StrictMode, HMR).
 */
export function initAuctionApp() {
  if (__auctionAppInitialized) return;
  if (!document.getElementById("landingView")) return;
  __auctionAppInitialized = true;
  init();
}
