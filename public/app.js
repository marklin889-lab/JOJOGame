const $ = (selector) => document.querySelector(selector);

const screens = {
  login: $("#loginScreen"),
  lobby: $("#lobbyScreen"),
  game: $("#gameScreen"),
};

let session = JSON.parse(localStorage.getItem("jojo-session") || "null");
let state = null;
let selectedCardId = null;
let stream = null;
let fetching = false;
let lastAnimatedEvent = 0;
let toastTimer = null;
let selectedAttackSource = null;
let selectedAttackTarget = null;
let attackSelectionKey = null;
let impactCleanupTimer = null;
let actionSending = false;

const targetedCPlayerCards = new Set(["轟炸空間", "收成者", "銀色戰車鎮魂曲"]);

function cardSetupFields(card) {
  if (card?.category === "D") return { source: false, player: true, character: true };
  if (card?.category !== "C") return { source: false, player: false, character: false };
  if (card.name === "黃金體驗") return { source: false, player: true, character: true };
  if (card.name === "緋紅之王") return { source: true, player: false, character: false };
  if (targetedCPlayerCards.has(card.name)) return { source: false, player: true, character: false };
  return { source: false, player: false, character: false };
}

function cardNeedsSetup(card) {
  const fields = cardSetupFields(card);
  return fields.source || fields.player || fields.character;
}

const medals = ["🏆", "🥈", "🥉", "🎖️"];

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showScreen(name) {
  for (const [key, element] of Object.entries(screens)) {
    element.classList.toggle("hidden", key !== name);
  }
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "連線失敗");
  return body;
}

function saveSession(roomId, playerId) {
  if (session?.roomId !== roomId) lastAnimatedEvent = 0;
  session = { roomId, playerId };
  localStorage.setItem("jojo-session", JSON.stringify(session));
}

function clearSession() {
  session = null;
  state = null;
  selectedCardId = null;
  lastAnimatedEvent = 0;
  localStorage.removeItem("jojo-session");
  stream?.close();
  stream = null;
}

function validateEntry() {
  const playerCode = $("#playerCode").value.trim();
  if (!/^[A-Za-z0-9]{2,12}$/.test(playerCode)) {
    throw new Error("請輸入 2 至 12 位英文字母或數字");
  }
  return playerCode;
}

async function createRoom() {
  try {
    const playerCode = validateEntry();
    const result = await api("/api/rooms", {
      method: "POST",
      body: JSON.stringify({ playerCode }),
    });
    saveSession(result.roomId, result.playerId);
    state = result.state;
    connectStream();
    render();
  } catch (error) {
    showToast(error.message);
  }
}

async function joinRoom() {
  try {
    const playerCode = validateEntry();
    const roomId = $("#roomCode").value.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(roomId)) throw new Error("請輸入 5 位房間碼");
    const result = await api(`/api/rooms/${roomId}/join`, {
      method: "POST",
      body: JSON.stringify({ playerCode }),
    });
    saveSession(result.roomId, result.playerId);
    state = result.state;
    connectStream();
    render();
  } catch (error) {
    showToast(error.message);
  }
}

async function fetchState() {
  if (!session || fetching) return;
  fetching = true;
  try {
    state = await api(`/api/rooms/${session.roomId}/state?playerId=${encodeURIComponent(session.playerId)}`);
    render();
  } catch (error) {
    if (/找不到房間|找不到玩家/.test(error.message)) {
      clearSession();
      showScreen("login");
    } else {
      showToast(error.message);
    }
  } finally {
    fetching = false;
  }
}

function connectStream() {
  stream?.close();
  if (!session) return;
  stream = new EventSource(
    `/api/rooms/${session.roomId}/events?playerId=${encodeURIComponent(session.playerId)}`,
  );
  stream.addEventListener("update", fetchState);
  stream.onerror = () => {
    // EventSource 會自動重連；輪詢仍會維持畫面。
  };
}

function playerInitial(code) {
  return code.slice(0, 2).toUpperCase();
}

function renderLobby() {
  showScreen("lobby");
  $("#lobbyRoomCode").textContent = state.roomId;
  const slots = Array.from({ length: 4 }, (_, index) => state.players[index] ?? null);
  $("#lobbyPlayers").innerHTML = slots.map((player, index) => {
    if (!player) {
      return `<article class="lobby-player empty"><span>座位 ${index + 1}</span><small>等待玩家</small></article>`;
    }
    const role = player.id === state.hostId ? "房主" : player.isBot ? "電腦玩家" : "連線玩家";
    return `
      <article class="lobby-player">
        <div class="player-avatar">${escapeHtml(playerInitial(player.code))}</div>
        <div>
          <strong>${escapeHtml(player.code)}</strong>
          <small>${role}</small>
        </div>
      </article>
    `;
  }).join("");
  $("#addBotButton").classList.toggle("hidden", !state.viewerIsHost || state.players.length >= 4);
  $("#startGameButton").classList.toggle("hidden", !state.viewerIsHost);
  $("#startGameButton").disabled = state.players.length < 2;
  $("#lobbyHint").textContent = state.viewerIsHost
    ? state.players.length < 2
      ? "可等待玩家加入，或加入一名電腦玩家。"
      : "玩家已就位，由你決定何時開始。"
    : "等待房主開始遊戲…";
}

function relativeSeatMap(players, viewerId) {
  const selfIndex = players.findIndex((player) => player.id === viewerId);
  const rotated = [...players.slice(selfIndex + 1), ...players.slice(0, selfIndex)];
  const positions = rotated.length === 1
    ? ["top"]
    : rotated.length === 2
      ? ["left", "top"]
      : ["left", "top", "right"];
  return Object.fromEntries(rotated.map((player, index) => [positions[index], player]));
}

function attachmentHtml(attachments) {
  if (!attachments?.length) return "";
  return `<span class="attachment-strip">${attachments.map((card) =>
    `<img src="${escapeHtml(card.imageUrl)}" alt="${escapeHtml(card.name)}" title="${escapeHtml(card.name)}" />`
  ).join("")}</span>`;
}

function characterHtml(character) {
  const displayedHp = state.dayPhase === "night"
    && character.attachments.some((card) => card.name === "吸血鬼")
    ? "∞"
    : character.currentHp;
  return `
    <article class="character-card ${character.defeated ? "defeated" : ""}">
      <img src="${escapeHtml(character.imageUrl)}" alt="${escapeHtml(character.name)}" draggable="false" />
      ${attachmentHtml(character.attachments)}
      <div class="character-stats">
        <span class="${character.lastStandUsed ? "last-stand" : ""}">HP ${escapeHtml(displayedHp)}</span>
        <span>X ${escapeHtml(character.currentX)}</span>
      </div>
    </article>
  `;
}

function opponentHandHtml(player) {
  if (player.handRevealed) {
    const previews = player.hand.slice(0, 5).map((card) =>
      `<img class="card-back revealed-card" src="${escapeHtml(card.imageUrl)}" alt="${escapeHtml(card.name)}" />`
    ).join("");
    return `<div class="opponent-hand">${previews}<strong>${player.handCount}</strong></div>`;
  }
  const count = Math.min(player.handCount, 5);
  const backs = Array.from({ length: count }, () =>
    `<span class="card-back" aria-hidden="true"></span>`
  ).join("");
  return `<div class="opponent-hand">${backs}<strong>${player.handCount}</strong></div>`;
}

function renderSeat(element, player, isSelf = false) {
  if (!player) {
    element.className = `${element.className.split(" ").filter((name) => name !== "active-seat").join(" ")} empty`;
    element.innerHTML = "";
    return;
  }
  element.classList.remove("empty");
  element.classList.toggle("active-seat", state.currentPlayerId === player.id);
  const tags = [
    state.currentPlayerId === player.id ? '<span class="seat-tag turn">行動中</span>' : "",
    state.priorityPlayerId === player.id ? '<span class="seat-tag">優先</span>' : "",
    player.isBot ? '<span class="seat-tag">CPU</span>' : "",
  ].join("");
  element.innerHTML = `
    <div class="seat-name">
      <strong>${escapeHtml(player.code)}${player.eliminated ? "・已淘汰" : ""}</strong>
      <span class="seat-tags">${tags}</span>
    </div>
    <div class="character-row">${player.characters.map(characterHtml).join("")}</div>
    ${isSelf ? "" : opponentHandHtml(player)}
  `;
}

function localBeats(challenger, previous) {
  if (challenger === "霸王拳") return previous !== "霸王拳";
  if (previous === "霸王拳") return false;
  return { 剪刀: "布", 石頭: "剪刀", 布: "石頭" }[challenger] === previous;
}

function playability(card) {
  const self = state.players.find((player) => player.id === state.viewerId);
  if (!self || self.eliminated || state.phase !== "playing") return { ok: false, reason: "你已無法行動" };
  if (card.category === "C") {
    if (!state.pendingEffect && !state.lead && !state.attackSelection) {
      return { ok: false, reason: "目前沒有可中止的前一張牌或效果" };
    }
    if (state.pendingEffect?.uninterruptible) return { ok: false, reason: "死神13的夜間攻擊無法停止" };
    if (state.lead) return { ok: true, reason: "可立即中止上一張A功能牌，並取得優先出牌權" };
    if (state.attackSelection) return { ok: true, reason: "可中止該局尚未發動的攻擊，並取得優先出牌權" };
    return { ok: true, reason: "可立即中止待結算效果，並取得優先出牌權" };
  }
  if (state.attackSelection) return { ok: false, reason: "請先完成本局勝方的角色攻擊選擇" };
  if (state.pendingEffect) return { ok: false, reason: "效果反應時間內只能使用C停止牌" };
  if (state.currentPlayerId !== state.viewerId) return { ok: false, reason: "尚未輪到你" };
  if (card.category === "A") {
    if (state.lead && !localBeats(card.gesture, state.lead.gesture)) {
      return { ok: false, reason: `${card.gesture} 無法勝過 ${state.lead.gesture}` };
    }
    return { ok: true, reason: state.lead ? "可以勝過上一張牌" : "可以開啟新的對決" };
  }
  if (["B", "D"].includes(card.category)) {
    if (state.lead) return { ok: false, reason: "A牌對決尚未結束" };
    if (state.priorityPlayerId !== state.viewerId) return { ok: false, reason: "這張牌需要優先出牌權" };
    return { ok: true, reason: "你擁有優先出牌權" };
  }
  return { ok: false, reason: "無法使用" };
}

function renderHand() {
  const self = state.players.find((player) => player.id === state.viewerId);
  if (!self) return;
  if (selectedCardId && !self.hand.some((card) => card.id === selectedCardId)) selectedCardId = null;
  $("#handCards").innerHTML = self.hand.map((card) => {
    const status = playability(card);
    return `
      <button class="battle-card-button ${selectedCardId === card.id ? "selected" : ""} ${status.ok ? "" : "unplayable"}"
        data-card-id="${escapeHtml(card.id)}" title="${escapeHtml(card.name)}">
        <img src="${escapeHtml(card.imageUrl)}" alt="${escapeHtml(card.name)}" draggable="false" />
        <span class="card-category-dot">${escapeHtml(card.category)}</span>
      </button>
    `;
  }).join("");
  for (const button of $("#handCards").querySelectorAll("[data-card-id]")) {
    button.addEventListener("click", () => {
      const card = self.hand.find((item) => item.id === button.dataset.cardId);
      const status = card ? playability(card) : { ok: false, reason: "找不到這張牌" };
      if (!status.ok) {
        if (canDiscardSelected(self)) {
          sendAction({ type: "discard-card", cardId: button.dataset.cardId });
        } else {
          showToast(status.reason);
        }
        return;
      }
      if (cardNeedsSetup(card)) {
        selectedCardId = card.id;
        renderHand();
        renderActionPanel();
        return;
      }
      selectedCardId = null;
      renderActionPanel();
      sendAction({ type: "play-card", cardId: card.id });
    });
  }
  $("#concedeButton").classList.toggle("hidden", !state.canConcede || Boolean(state.pendingEffect));
}

function aliveOptions(player) {
  return player.characters
    .map((character, index) => ({ character, index }))
    .filter(({ character }) => !character.defeated);
}

function nextActivePlayer() {
  const index = state.players.findIndex((player) => player.id === state.viewerId);
  for (let offset = 1; offset <= state.players.length; offset += 1) {
    const player = state.players[(index + offset) % state.players.length];
    if (!player.eliminated) return player;
  }
  return state.players[index];
}

function targetCandidates(card) {
  const self = state.players.find((player) => player.id === state.viewerId);
  if (card.category === "C" && card.name === "黃金體驗" && state.pendingEffect?.sourcePlayerId) {
    const source = state.players.find((player) => player.id === state.pendingEffect.sourcePlayerId);
    if (source && !source.eliminated) return [source];
  }
  if (card.category === "D") {
    const selfOnly = ["石鬼面", "恩嘉紅寶石", "幸運與勇氣之劍", "吃了會噴血的麵", "SPW財團", "吸血鬼", "死神13"];
    const opponentOnly = ["隱者之紫", "達比哥哥籌碼", "迪奧的棺材"];
    if (selfOnly.includes(card.name)) return [self];
    if (opponentOnly.includes(card.name)) return state.players.filter((player) => player.id !== self.id && !player.eliminated);
  }
  return state.players.filter((player) => !player.eliminated && player.id !== state.viewerId);
}

function populateTargets(card) {
  const self = state.players.find((player) => player.id === state.viewerId);
  $("#sourceCharacter").innerHTML = aliveOptions(self).map(({ character, index }) =>
    `<option value="${index}">${escapeHtml(character.name)}・X ${character.currentX}</option>`
  ).join("");
  const targets = targetCandidates(card);
  $("#targetPlayer").innerHTML = targets.map((player) =>
    `<option value="${escapeHtml(player.id)}">${escapeHtml(player.code)}</option>`
  ).join("");
  updateTargetCharacters();
}

function updateTargetCharacters() {
  const player = state.players.find((item) => item.id === $("#targetPlayer").value);
  $("#targetCharacter").innerHTML = player
    ? aliveOptions(player).map(({ character, index }) =>
      `<option value="${index}">${escapeHtml(character.name)}・HP ${character.currentHp}</option>`
    ).join("")
    : "";
}

function canDiscardSelected(self) {
  if (state.pendingEffect || state.lead || state.attackSelection) return false;
  if (state.currentPlayerId !== self.id || state.priorityPlayerId !== self.id) return false;
  return !self.hand.some((card) => ["A", "B", "D"].includes(card.category));
}

function renderActionPanel() {
  const panel = $("#actionPanel");
  const self = state?.players.find((player) => player.id === state.viewerId);
  const card = self?.hand.find((item) => item.id === selectedCardId);
  if (!card || (state.attackSelection && card.category !== "C")) {
    panel.classList.add("hidden");
    return;
  }
  if (!cardNeedsSetup(card) && !canDiscardSelected(self)) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  $("#selectedCategory").textContent = `${card.category}・${card.categoryLabel}`;
  $("#selectedName").textContent = card.name;
  populateTargets(card);
  const status = playability(card);
  $("#actionReason").textContent = status.reason;
  $("#playCardButton").disabled = !status.ok;
  $("#playCardButton").textContent = "確認目標並使用";
  const fields = cardSetupFields(card);
  $("#sourceField").classList.toggle("hidden", !fields.source);
  $("#targetPlayerField").classList.toggle("hidden", !fields.player);
  $("#targetCharacterField").classList.toggle("hidden", !fields.character);
  $("#discardCardButton").classList.toggle("hidden", !canDiscardSelected(self));
}

function attackChoiceHtml(character, index, selected, role) {
  return `
    <button class="attack-character-choice ${selected === index ? "selected" : ""}"
      data-attack-role="${role}" data-character-index="${index}">
      <img src="${escapeHtml(character.imageUrl)}" alt="${escapeHtml(character.name)}" />
      <span><strong>${escapeHtml(character.name)}</strong><small>HP ${escapeHtml(character.currentHp)}・X ${escapeHtml(character.currentX)}</small></span>
    </button>
  `;
}

function renderAttackPanel() {
  const panel = $("#attackPanel");
  const selection = state.attackSelection;
  if (!selection || !state.canSelectAttack) {
    panel.classList.add("hidden");
    if (!selection) {
      attackSelectionKey = null;
      selectedAttackSource = null;
      selectedAttackTarget = null;
    }
    return;
  }
  const attacker = state.players.find((player) => player.id === selection.attackerPlayerId);
  const defender = state.players.find((player) => player.id === selection.defenderPlayerId);
  if (!attacker || !defender) {
    panel.classList.add("hidden");
    return;
  }
  const key = `${selection.attackerPlayerId}:${selection.defenderPlayerId}:${selection.card?.id ?? "A"}`;
  const sources = aliveOptions(attacker);
  const targets = aliveOptions(defender);
  if (attackSelectionKey !== key) {
    attackSelectionKey = key;
    selectedAttackSource = sources[0]?.index ?? null;
    selectedAttackTarget = targets[0]?.index ?? null;
  }
  panel.classList.remove("hidden");
  $("#attackSummary").textContent = `${attacker.code} 已贏得「${selection.card?.name ?? "A牌"}」對決，現在才決定由誰攻擊 ${defender.code}。`;
  $("#attackSourceChoices").innerHTML = sources.map(({ character, index }) =>
    attackChoiceHtml(character, index, selectedAttackSource, "source")
  ).join("");
  $("#attackTargetChoices").innerHTML = targets.map(({ character, index }) =>
    attackChoiceHtml(character, index, selectedAttackTarget, "target")
  ).join("");
  const source = sources.find(({ index }) => index === selectedAttackSource)?.character;
  const cardX = selection.card?.subtype === "角色攻擊牌" ? selection.card.attackX : null;
  $("#attackPowerHint").textContent = Number.isFinite(cardX)
    ? `本次使用牌面 X ${cardX}`
    : source
      ? `本次使用角色 X ${source.currentX}`
      : "";
  $("#confirmAttackButton").disabled = selectedAttackSource === null || selectedAttackTarget === null;
  for (const button of panel.querySelectorAll("[data-attack-role]")) {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.characterIndex);
      if (button.dataset.attackRole === "source") selectedAttackSource = index;
      else selectedAttackTarget = index;
      renderAttackPanel();
    });
  }
}

function renderLeadAndTurn() {
  if (state.lead?.card) {
    $("#leadCard").className = "lead-card";
    $("#leadCard").innerHTML = `<img src="${escapeHtml(state.lead.card.imageUrl)}" alt="${escapeHtml(state.lead.card.name)}" />`;
  } else {
    $("#leadCard").className = "lead-card empty-card";
    $("#leadCard").textContent = "";
  }
  const current = state.players.find((player) => player.id === state.currentPlayerId);
  if (state.pendingEffect) {
    $("#turnEyebrow").textContent = "反應時間";
    $("#turnTitle").textContent = state.pendingEffect.label;
    $("#turnDetail").textContent = "";
  } else if (state.attackSelection) {
    const attacker = state.players.find((player) => player.id === state.attackSelection.attackerPlayerId);
    $("#turnEyebrow").textContent = "選擇攻擊";
    $("#turnTitle").textContent = `輪到 ${attacker?.code ?? "勝方"}`;
    $("#turnDetail").textContent = "";
  } else {
    $("#turnEyebrow").textContent = "";
    $("#turnTitle").textContent = `輪到 ${current?.code ?? "玩家"}`;
    $("#turnDetail").textContent = "";
  }
  const pending = $("#pendingPanel");
  pending.classList.toggle("hidden", !state.pendingEffect);
  if (state.pendingEffect) {
    $("#pendingTitle").textContent = state.pendingEffect.uninterruptible ? "無法停止的攻擊" : "效果等待結算";
    $("#pendingCountdown").textContent = state.pendingEffect.uninterruptible
      ? "立即結算"
      : `${(state.pendingEffect.remainingMs / 1000).toFixed(1)} 秒`;
  }
}

function renderLog() {
  $("#eventLog").innerHTML = state.log.map((event) =>
    `<li>${escapeHtml(event.message)}</li>`
  ).join("");
  $("#eventLog").scrollTop = $("#eventLog").scrollHeight;
}

function clearImpactEffect() {
  clearTimeout(impactCleanupTimer);
  impactCleanupTimer = null;
  $("#impactFlash")?.classList.remove("active", "bomb");
  $("#gameBoard")?.classList.remove("bomb-shake");
}

function animateEvent() {
  if (!state.lastEvent || state.lastEvent.id <= lastAnimatedEvent) return;
  lastAnimatedEvent = state.lastEvent.id;
  if (["attack", "bomb", "last-stand", "defeat"].includes(state.lastEvent.kind)) {
    const flash = $("#impactFlash");
    const board = $("#gameBoard");
    const isBomb = state.lastEvent.kind === "bomb";
    clearImpactEffect();
    void flash.offsetWidth;
    flash.classList.toggle("bomb", isBomb);
    requestAnimationFrame(() => {
      flash.classList.add("active");
      if (isBomb) board.classList.add("bomb-shake");
    });
    impactCleanupTimer = setTimeout(clearImpactEffect, isBomb ? 1350 : 700);
  }
}

$("#impactFlash").addEventListener("animationend", (event) => {
  if (!event.pseudoElement) clearImpactEffect();
});

window.addEventListener("pageshow", clearImpactEffect);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearImpactEffect();
});

function renderRanking() {
  if (state.phase !== "finished") {
    $("#rankingModal").classList.add("hidden");
    return;
  }
  $("#rankingModal").classList.remove("hidden");
  $("#rankingList").innerHTML = state.rankings.map((item, index) => `
    <div class="rank-row">
      <span class="rank-medal">${medals[index] ?? "•"}</span>
      <div><strong>第 ${item.rank} 名・${escapeHtml(item.code)}</strong></div>
    </div>
  `).join("");
}

function renderGame() {
  showScreen("game");
  const board = $("#gameBoard");
  if (state.background) board.style.setProperty("--table-image", `url("${state.background.imageUrl}")`);
  const isNight = state.dayPhase === "night";
  $("#dayBadge").classList.toggle("night", isNight);
  $("#dayBadge").classList.toggle("day", !isNight);
  $("#dayIcon").textContent = isNight ? "☾" : "☀";
  $("#dayText").textContent = isNight ? "夜晚" : "白天";
  const seats = relativeSeatMap(state.players, state.viewerId);
  renderSeat($("#seatTop"), seats.top);
  renderSeat($("#seatLeft"), seats.left);
  renderSeat($("#seatRight"), seats.right);
  const self = state.players.find((player) => player.id === state.viewerId);
  renderSeat($("#seatBottom"), self, true);
  renderHand();
  renderActionPanel();
  renderAttackPanel();
  renderLeadAndTurn();
  renderLog();
  renderRanking();
  animateEvent();
}

function render() {
  if (!state) {
    showScreen("login");
    return;
  }
  if (state.phase === "lobby") renderLobby();
  else renderGame();
}

async function addBot() {
  try {
    state = await api(`/api/rooms/${session.roomId}/bots`, {
      method: "POST",
      body: JSON.stringify({ playerId: session.playerId }),
    });
    render();
  } catch (error) {
    showToast(error.message);
  }
}

async function start() {
  try {
    state = await api(`/api/rooms/${session.roomId}/start`, {
      method: "POST",
      body: JSON.stringify({ playerId: session.playerId }),
    });
    render();
  } catch (error) {
    showToast(error.message);
  }
}

async function sendAction(action) {
  if (actionSending) return;
  actionSending = true;
  try {
    state = await api(`/api/rooms/${session.roomId}/action`, {
      method: "POST",
      body: JSON.stringify({ playerId: session.playerId, action }),
    });
    selectedCardId = null;
    render();
  } catch (error) {
    showToast(error.message);
    await fetchState();
  } finally {
    actionSending = false;
  }
}

function selectedAction() {
  const self = state.players.find((player) => player.id === state.viewerId);
  const card = self?.hand.find((item) => item.id === selectedCardId);
  const action = {
    type: "play-card",
    cardId: selectedCardId,
  };
  const fields = cardSetupFields(card);
  if (fields.source) action.sourceCharacterIndex = Number($("#sourceCharacter").value || 0);
  if (fields.player) {
    action.targetPlayerId = $("#targetPlayer").value || null;
  }
  if (fields.character) {
    action.targetCharacterIndex = Number($("#targetCharacter").value || 0);
  }
  return action;
}

$("#createRoomButton").addEventListener("click", createRoom);
$("#joinRoomButton").addEventListener("click", joinRoom);
$("#playerCode").addEventListener("keydown", (event) => {
  if (event.key === "Enter") createRoom();
});
$("#roomCode").addEventListener("input", (event) => {
  event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
});
$("#copyRoomButton").addEventListener("click", async () => {
  await navigator.clipboard?.writeText(state.roomId);
  showToast("房間碼已複製");
});
$("#addBotButton").addEventListener("click", addBot);
$("#startGameButton").addEventListener("click", start);
$("#closeActionButton").addEventListener("click", () => {
  selectedCardId = null;
  renderHand();
  renderActionPanel();
});
$("#targetPlayer").addEventListener("change", updateTargetCharacters);
$("#playCardButton").addEventListener("click", () => sendAction(selectedAction()));
$("#discardCardButton").addEventListener("click", () =>
  sendAction({ type: "discard-card", cardId: selectedCardId }));
$("#concedeButton").addEventListener("click", () => sendAction({ type: "concede" }));
$("#confirmAttackButton").addEventListener("click", () => sendAction({
  type: "select-attack",
  sourceCharacterIndex: selectedAttackSource,
  targetCharacterIndex: selectedAttackTarget,
}));
$("#toggleLogButton").addEventListener("click", () => {
  const panel = $(".event-panel");
  panel.classList.toggle("collapsed");
  $("#toggleLogButton").textContent = panel.classList.contains("collapsed") ? "+" : "−";
});
$("#backToEntryButton").addEventListener("click", () => {
  clearSession();
  $("#rankingModal").classList.add("hidden");
  showScreen("login");
});

setInterval(() => {
  if (state?.pendingEffect) {
    state.pendingEffect.remainingMs = Math.max(0, state.pendingEffect.remainingMs - 100);
    renderLeadAndTurn();
  }
}, 100);

setInterval(fetchState, 1800);

if (session) {
  connectStream();
  fetchState();
} else {
  showScreen("login");
}
