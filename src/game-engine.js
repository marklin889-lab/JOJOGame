import crypto from "node:crypto";
import {
  battleCards,
  cardById,
  characterCards,
  publicCard,
  tableCards,
} from "./cards.js";

export const REACTION_MS = 5000;
export const ATTACK_REACTION_MS = 1800;
export const GESTURE_BEATS = {
  剪刀: "布",
  石頭: "剪刀",
  布: "石頭",
  霸王拳: "剪刀石頭布",
};

export function beats(challenger, previous) {
  if (challenger === "霸王拳") return previous !== "霸王拳";
  if (previous === "霸王拳") return false;
  return GESTURE_BEATS[challenger] === previous;
}

function randomId(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function shuffled(items, rng = Math.random) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(rng() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

function randomItem(items, rng = Math.random) {
  if (!items.length) return null;
  return items[Math.floor(rng() * items.length)];
}

function addLog(game, message, kind = "info") {
  game.eventSeq += 1;
  const event = {
    id: game.eventSeq,
    message,
    kind,
    at: Date.now(),
  };
  game.lastEvent = event;
  game.log.push(event);
  if (game.log.length > 80) game.log.shift();
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function createRoom({ roomId, hostCode, hostId = randomId("player") }) {
  const player = {
    id: hostId,
    code: hostCode,
    isBot: false,
    connected: true,
    hand: [],
    characters: [],
    eliminated: false,
  };
  return {
    roomId,
    hostId,
    phase: "lobby",
    players: [player],
    createdAt: Date.now(),
    backgroundId: null,
    dayPhase: "day",
    deck: [],
    discard: [],
    removed: [],
    round: 0,
    turnIndex: 0,
    priorityPlayerId: null,
    lead: null,
    attackSelection: null,
    pendingEffect: null,
    actionCounter: 0,
    revealUntilAction: 0,
    eliminationOrder: [],
    rankings: [],
    eventSeq: 0,
    lastEvent: null,
    log: [],
  };
}

export function addHumanPlayer(game, code, id = randomId("player")) {
  assert(game.phase === "lobby", "遊戲已開始");
  assert(game.players.length < 4, "房間已滿");
  assert(!game.players.some((player) => player.code.toLowerCase() === code.toLowerCase()), "玩家代號已被使用");
  const player = {
    id,
    code,
    isBot: false,
    connected: true,
    hand: [],
    characters: [],
    eliminated: false,
  };
  game.players.push(player);
  addLog(game, `${code} 加入房間`);
  return player;
}

export function addBotPlayer(game) {
  assert(game.phase === "lobby", "遊戲已開始");
  assert(game.players.length < 4, "房間已滿");
  const used = new Set(game.players.map((player) => player.code));
  let number = 1;
  while (used.has(`CPU${number}`)) number += 1;
  const player = {
    id: randomId("bot"),
    code: `CPU${number}`,
    isBot: true,
    connected: true,
    hand: [],
    characters: [],
    eliminated: false,
  };
  game.players.push(player);
  addLog(game, `${player.code} 加入房間`);
  return player;
}

function makeCharacter(cardId) {
  const card = cardById.get(cardId);
  return {
    cardId,
    name: card.display_name,
    hp: Number(card.hp),
    maxHp: Number(card.hp),
    x: Number(card.attack_x),
    baseX: Number(card.attack_x),
    defeated: false,
    lastStandUsed: false,
    attachments: [],
  };
}

function aliveCharacters(player) {
  return player.characters
    .map((character, index) => ({ character, index }))
    .filter(({ character }) => !character.defeated);
}

function activePlayers(game) {
  return game.players.filter((player) => !player.eliminated);
}

function playerIndex(game, playerId) {
  return game.players.findIndex((player) => player.id === playerId);
}

function nextActiveIndex(game, fromIndex) {
  for (let offset = 1; offset <= game.players.length; offset += 1) {
    const index = (fromIndex + offset) % game.players.length;
    if (!game.players[index].eliminated) return index;
  }
  return fromIndex;
}

function chooseAliveCharacter(player, requestedIndex, rng = Math.random) {
  const alive = aliveCharacters(player);
  assert(alive.length, `${player.code} 沒有存活角色`);
  if (Number.isInteger(requestedIndex)) {
    const found = alive.find(({ index }) => index === requestedIndex);
    if (found) return found;
  }
  return randomItem(alive, rng);
}

function highestAttackCharacter(player) {
  return aliveCharacters(player).sort((a, b) => b.character.x - a.character.x)[0] ?? null;
}

function occupiedBattleCards(game) {
  const occupied = new Set();
  for (const player of game.players) {
    for (const cardId of player.hand) occupied.add(cardId);
    for (const character of player.characters) {
      for (const attachment of character.attachments) occupied.add(attachment.cardId);
    }
  }
  if (game.lead?.cardId) occupied.add(game.lead.cardId);
  if (game.attackSelection?.cardId) occupied.add(game.attackSelection.cardId);
  if (game.pendingEffect?.cardId) occupied.add(game.pendingEffect.cardId);
  return occupied;
}

function rebuildDeck(game, rng = Math.random) {
  const occupied = occupiedBattleCards(game);
  game.deck = shuffled(
    battleCards.map((card) => card.asset_id).filter((cardId) => !occupied.has(cardId)),
    rng,
  );
  game.discard = [];
  game.removed = [];
  game.round += 1;
  addLog(game, `戰鬥牌池進入第 ${game.round} 輪`, "round");
}

function checkGameOver(game) {
  const survivors = activePlayers(game);
  if (game.phase !== "playing" || survivors.length > 1) return;
  game.phase = "finished";
  const winnerIds = survivors.map((player) => player.id);
  game.rankings = [...winnerIds, ...[...game.eliminationOrder].reverse()];
  game.pendingEffect = null;
  game.lead = null;
  game.attackSelection = null;
  addLog(game, `${survivors[0]?.code ?? "無人"} 獲得最後勝利！`, "victory");
}

function markDefeated(game, player, character) {
  if (character.defeated) return;
  character.defeated = true;
  character.hp = 0;
  for (const attachment of character.attachments) game.discard.push(attachment.cardId);
  character.attachments = [];
  addLog(game, `${player.code} 的「${character.name}」失去戰鬥能力`, "defeat");
  if (player.characters.every((item) => item.defeated) && !player.eliminated) {
    player.eliminated = true;
    game.eliminationOrder.push(player.id);
    addLog(game, `${player.code} 已被淘汰`, "eliminated");
  }
  checkGameOver(game);
}

export function applyDamage(game, targetPlayerId, targetCharacterIndex, damage, options = {}) {
  const targetPlayer = game.players.find((player) => player.id === targetPlayerId);
  assert(targetPlayer && !targetPlayer.eliminated, "攻擊目標不存在或已淘汰");
  const picked = chooseAliveCharacter(targetPlayer, targetCharacterIndex, options.rng);
  const target = picked.character;
  const vampire = target.attachments.some((attachment) => attachment.name === "吸血鬼");
  if (game.dayPhase === "night" && vampire) {
    addLog(game, `${targetPlayer.code} 的「${target.name}」在夜晚受到吸血鬼保護，傷害無效`, "shield");
    return { prevented: true, characterIndex: picked.index };
  }
  const amount = Math.max(0, Math.round(Number(damage) || 0));
  if (target.hp === amount && !target.lastStandUsed) {
    target.hp = 1;
    target.lastStandUsed = true;
    addLog(game, `${targetPlayer.code} 的「${target.name}」發動瀕死反抗，HP 留在 1`, "last-stand");
    return { lastStand: true, characterIndex: picked.index };
  }
  target.hp = Math.max(0, target.hp - amount);
  addLog(game, `${targetPlayer.code} 的「${target.name}」受到 ${amount} 傷害，HP ${target.hp}`, "attack");
  if (target.hp === 0) markDefeated(game, targetPlayer, target);
  return { damage: amount, characterIndex: picked.index };
}

function adjustCharacter(game, player, characterIndex, { hp = 0, x = 0 }) {
  const picked = chooseAliveCharacter(player, characterIndex);
  const character = picked.character;
  if (hp > 0) {
    character.hp += hp;
    character.maxHp += hp;
  } else if (hp < 0) {
    character.hp = Math.max(0, character.hp + hp);
  }
  character.x = Math.max(0, character.x + x);
  if (character.hp === 0) markDefeated(game, player, character);
  return picked;
}

function setDayPhase(game, phase) {
  game.dayPhase = phase;
  addLog(game, phase === "day" ? "太陽升起，牌桌變成白天" : "月亮升起，牌桌進入夜晚", "day-phase");
  if (phase === "day") {
    for (const player of game.players) {
      for (const character of player.characters) {
        const vampires = character.attachments.filter((attachment) => attachment.name === "吸血鬼");
        if (vampires.length) {
          for (const attachment of vampires) game.discard.push(attachment.cardId);
          character.attachments = character.attachments.filter((attachment) => attachment.name !== "吸血鬼");
          addLog(game, `${player.code} 的「${character.name}」失去吸血鬼附屬效果`, "day-phase");
        }
      }
    }
  }
}

function drawCards(game, player, count, rng = Math.random) {
  for (let draw = 0; draw < count; draw += 1) {
    if (!game.deck.length) rebuildDeck(game, rng);
    const cardId = game.deck.pop();
    if (!cardId) break;
    const card = cardById.get(cardId);
    if (card?.display_name === "殺手皇后第一種炸彈") {
      game.discard.push(cardId);
      const target = chooseAliveCharacter(player, null, rng);
      applyDamage(game, player.id, target.index, 500, { rng });
      addLog(
        game,
        `${player.code} 抽到「殺手皇后第一種炸彈」！炸彈在「${target.character.name}」身上立即爆炸，HP ${target.character.hp}`,
        "bomb",
      );
      continue;
    }
    player.hand.push(cardId);
  }
}

function maybeRefill(game, player, rng = Math.random) {
  if (!player.eliminated && player.hand.length <= 1) {
    addLog(game, `${player.code} 手牌不足，自動補充 2 張`, "draw");
    drawCards(game, player, 2, rng);
  }
}

function removeCardFromHand(game, player, cardId) {
  const index = player.hand.indexOf(cardId);
  assert(index >= 0, "手上沒有這張牌");
  player.hand.splice(index, 1);
  game.discard.push(cardId);
  return cardById.get(cardId);
}

function setPriority(game, playerId) {
  const index = playerIndex(game, playerId);
  if (index < 0 || game.players[index].eliminated) {
    const fallback = nextActiveIndex(game, Math.max(0, index));
    game.turnIndex = fallback;
    game.priorityPlayerId = game.players[fallback]?.id ?? null;
  } else {
    game.turnIndex = index;
    game.priorityPlayerId = playerId;
  }
}

export function startGame(game, rng = Math.random) {
  assert(game.phase === "lobby", "遊戲已開始");
  assert(game.players.length >= 2, "至少需要兩位玩家；單人時請先加入電腦玩家");
  assert(game.players.length <= 4, "最多四位玩家");
  const characters = shuffled(characterCards.map((card) => card.asset_id), rng);
  game.backgroundId = randomItem(tableCards, rng).asset_id;
  game.dayPhase = "day";
  game.deck = shuffled(battleCards.map((card) => card.asset_id), rng);
  game.discard = [];
  game.removed = [];
  game.round = 1;
  for (const player of game.players) {
    player.hand = [];
    player.characters = [makeCharacter(characters.pop()), makeCharacter(characters.pop())];
    player.eliminated = false;
  }
  game.turnIndex = Math.floor(rng() * game.players.length);
  game.priorityPlayerId = game.players[game.turnIndex].id;
  game.lead = null;
  game.attackSelection = null;
  game.pendingEffect = null;
  game.actionCounter = 0;
  game.revealUntilAction = 0;
  game.eliminationOrder = [];
  game.rankings = [];
  game.phase = "playing";
  addLog(game, `遊戲開始，${game.players[game.turnIndex].code} 取得第一優先出牌權`, "start");
  for (const player of game.players) {
    drawCards(game, player, 5, rng);
  }
}

function queueEffect(game, effect, now = Date.now()) {
  const reactionMs = effect.type === "attack" ? ATTACK_REACTION_MS : REACTION_MS;
  game.pendingEffect = {
    id: randomId("effect"),
    createdAt: now,
    resolveAt: now + reactionMs,
    ...effect,
  };
  addLog(game, `${effect.label} 等待停止牌反應`, "pending");
}

function validateDTarget(game, card, actor, targetPlayer, targetCharacter) {
  const selfOnly = new Set(["石鬼面", "恩嘉紅寶石", "幸運與勇氣之劍", "吃了會噴血的麵", "SPW財團", "吸血鬼", "死神13"]);
  const opponentOnly = new Set(["隱者之紫", "達比哥哥籌碼", "迪奧的棺材"]);
  if (selfOnly.has(card.display_name)) assert(targetPlayer.id === actor.id, "這張牌只能附屬在自己的角色");
  if (opponentOnly.has(card.display_name)) assert(targetPlayer.id !== actor.id, "這張牌只能附屬在對手角色");
  if (card.display_name === "恩嘉紅寶石") {
    assert(targetCharacter.attachments.some((attachment) => attachment.name === "石鬼面"), "恩嘉紅寶石必須疊在石鬼面上");
  }
}

function playA(game, actor, card, rng, now) {
  assert(card.gesture, "A牌缺少剪刀石頭布屬性");
  if (game.lead) assert(beats(card.gesture, game.lead.gesture), `${card.gesture} 無法勝過 ${game.lead.gesture}`);
  const actorIndex = playerIndex(game, actor.id);
  const targetIndex = nextActiveIndex(game, actorIndex);
  const targetPlayer = game.players[targetIndex];
  removeCardFromHand(game, actor, card.asset_id);
  game.lead = {
    playerId: actor.id,
    cardId: card.asset_id,
    gesture: card.gesture,
    playedAt: now,
  };
  game.turnIndex = targetIndex;
  game.priorityPlayerId = actor.id;
  game.actionCounter += 1;
  addLog(game, `${actor.code} 打出「${card.display_name}」(${card.gesture})，等待 ${targetPlayer.code} 回應`, "play-a");
  maybeRefill(game, actor, rng);
  if (game.phase === "playing" && actor.eliminated) {
    game.lead = null;
    setPriority(game, targetPlayer.id);
    addLog(game, `${actor.code} 在補牌時被淘汰，本次A牌接龍中止`, "attack-cancelled");
  }
}

function requireAliveCharacter(player, requestedIndex, label) {
  assert(Number.isInteger(requestedIndex), `請選擇${label}`);
  const picked = aliveCharacters(player).find(({ index }) => index === requestedIndex);
  assert(picked, `${label}不存在或已失去戰鬥能力`);
  return picked;
}

function selectAttack(game, actor, action, rng, now) {
  const selection = game.attackSelection;
  assert(selection, "目前沒有待選擇的攻擊");
  assert(selection.attackerPlayerId === actor.id, "只有該局勝方可以選擇攻擊角色");
  assert(game.players[game.turnIndex]?.id === actor.id, "尚未輪到這位玩家");
  const defender = game.players.find((player) => player.id === selection.defenderPlayerId);
  assert(defender && !defender.eliminated, "攻擊目標不存在或已淘汰");
  const source = requireAliveCharacter(actor, action.sourceCharacterIndex, "自己的攻擊角色");
  const target = requireAliveCharacter(defender, action.targetCharacterIndex, "對手的受擊角色");
  const card = cardById.get(selection.cardId);
  assert(card?.game_category === "A", "待攻擊的A功能牌不存在");

  let damage = card.subtype === "角色攻擊牌" ? Number(card.attack_x) : source.character.x;
  let uninterruptible = false;
  const death13 = source.character.attachments.some((attachment) => attachment.name === "死神13");
  if (game.dayPhase === "night" && death13) {
    damage = source.character.x;
    uninterruptible = true;
  }

  game.attackSelection = null;
  const pending = {
    type: "attack",
    cardId: card.asset_id,
    sourcePlayerId: actor.id,
    sourceCharacterIndex: source.index,
    targetPlayerId: defender.id,
    targetCharacterIndex: target.index,
    damage,
    uninterruptible,
    priorityAfter: actor.id,
    label: `${actor.code} 的「${source.character.name}」攻擊 ${defender.code} 的「${target.character.name}」`,
  };
  addLog(
    game,
    `${actor.code} 選擇「${source.character.name}」攻擊 ${defender.code} 的「${target.character.name}」，威力 ${damage}`,
    "attack-selected",
  );
  if (uninterruptible) {
    game.pendingEffect = { ...pending, id: randomId("effect"), createdAt: now, resolveAt: now };
    addLog(game, "死神13在夜晚發動無法阻止的攻擊", "death13");
    resolvePendingInternal(game, rng);
  } else {
    queueEffect(game, pending, now);
  }
}

function playBOrD(game, actor, card, action, rng, now) {
  assert(game.priorityPlayerId === actor.id, "只有優先玩家可以使用這種牌");
  assert(!game.lead, "剪刀石頭布對決中不能使用這種牌");
  const actorIndex = playerIndex(game, actor.id);
  const nextIndex = nextActiveIndex(game, actorIndex);
  if (card.game_category === "D") {
    const targetPlayer = game.players.find((player) => player.id === action.targetPlayerId) ?? actor;
    assert(!targetPlayer.eliminated, "附屬目標已淘汰");
    const target = chooseAliveCharacter(targetPlayer, action.targetCharacterIndex, rng);
    validateDTarget(game, card, actor, targetPlayer, target.character);
    removeCardFromHand(game, actor, card.asset_id);
    queueEffect(game, {
      type: "attachment",
      cardId: card.asset_id,
      sourcePlayerId: actor.id,
      targetPlayerId: targetPlayer.id,
      targetCharacterIndex: target.index,
      priorityAfter: game.players[nextIndex].id,
      label: `${actor.code} 的「${card.display_name}」`,
    }, now);
  } else {
    removeCardFromHand(game, actor, card.asset_id);
    queueEffect(game, {
      type: "special",
      cardId: card.asset_id,
      sourcePlayerId: actor.id,
      targetPlayerId: action.targetPlayerId ?? null,
      targetCharacterIndex: action.targetCharacterIndex ?? null,
      priorityAfter: game.players[nextIndex].id,
      label: `${actor.code} 的「${card.display_name}」`,
    }, now);
  }
  game.actionCounter += 1;
  maybeRefill(game, actor, rng);
}

function burnCards(game, count, rng) {
  let burned = 0;
  while (burned < count) {
    if (!game.deck.length) rebuildDeck(game, rng);
    const cardId = game.deck.pop();
    if (!cardId) break;
    game.removed.push(cardId);
    burned += 1;
  }
  return burned;
}

function randomOpponent(game, actorId, rng) {
  return randomItem(activePlayers(game).filter((player) => player.id !== actorId), rng);
}

function resolveJankenBoy(game, rng) {
  const gestures = ["剪刀", "石頭", "布"];
  const participants = activePlayers(game);
  const choices = new Map(participants.map((player) => [player.id, randomItem(gestures, rng)]));
  const scores = new Map(participants.map((player) => [player.id, 0]));
  for (let left = 0; left < participants.length; left += 1) {
    for (let right = left + 1; right < participants.length; right += 1) {
      const a = participants[left];
      const b = participants[right];
      if (beats(choices.get(a.id), choices.get(b.id))) {
        scores.set(a.id, scores.get(a.id) + 1);
        scores.set(b.id, scores.get(b.id) - 1);
      } else if (beats(choices.get(b.id), choices.get(a.id))) {
        scores.set(b.id, scores.get(b.id) + 1);
        scores.set(a.id, scores.get(a.id) - 1);
      }
    }
  }
  const values = [...scores.values()];
  const max = Math.max(...values);
  const min = Math.min(...values);
  const choiceText = participants.map((player) => `${player.code}:${choices.get(player.id)}`).join("、");
  addLog(game, `猜拳小子：${choiceText}`, "janken");
  if (max === min) {
    addLog(game, "猜拳結果完全平手，無人增減 HP", "janken");
    return;
  }
  for (const player of participants) {
    const score = scores.get(player.id);
    const picked = chooseAliveCharacter(player, null, rng);
    if (score === max) {
      picked.character.hp += 500;
      picked.character.maxHp = Math.max(picked.character.maxHp, picked.character.hp);
      addLog(game, `${player.code} 猜拳最勝，${picked.character.name} HP +500`, "heal");
    }
    if (score === min) applyDamage(game, player.id, picked.index, 500, { rng });
  }
}

function applyC(game, actor, card, action, rng, stoppedEffect = game.pendingEffect) {
  const pending = stoppedEffect;
  assert(pending, "目前沒有可停止的效果");
  assert(!pending.uninterruptible, "死神13的夜間攻擊無法被停止");
  game.pendingEffect = null;
  const name = card.display_name;
  if (name === "黃金體驗" && pending.type === "attack") {
    const source = game.players.find((player) => player.id === pending.sourcePlayerId);
    if (source && !source.eliminated) {
      const target = chooseAliveCharacter(source, action.targetCharacterIndex, rng);
      applyDamage(game, source.id, target.index, Math.ceil(pending.damage / 2), { rng });
    }
  } else if (name.includes("殺手皇后手下敗將")) {
    const count = 1 + Math.floor(rng() * 5);
    const burned = burnCards(game, count, rng);
    addLog(game, `手下敗將倒轉並移除 ${burned} 張牌`, "special");
  } else if (name === "轟炸空間") {
    const target = game.players.find((player) => player.id === action.targetPlayerId)
      ?? randomOpponent(game, actor.id, rng);
    if (target) {
      const discarded = shuffled(target.hand, rng).slice(0, 2);
      target.hand = target.hand.filter((cardId) => !discarded.includes(cardId));
      game.discard.push(...discarded);
      addLog(game, `${target.code} 因轟炸空間放棄 ${discarded.length} 張牌`, "special");
      maybeRefill(game, target, rng);
    }
  } else if (name === "收成者") {
    const target = game.players.find((player) => player.id === action.targetPlayerId)
      ?? randomOpponent(game, actor.id, rng);
    if (target?.hand.length) {
      const stolen = randomItem(target.hand, rng);
      target.hand.splice(target.hand.indexOf(stolen), 1);
      actor.hand.push(stolen);
      addLog(game, `${actor.code} 從 ${target.code} 收成一張牌`, "special");
      maybeRefill(game, target, rng);
    }
  } else if (name === "猜拳小子") {
    resolveJankenBoy(game, rng);
  } else if (name === "緋紅之王" && pending.type === "attack") {
    const source = game.players.find((player) => player.id === pending.sourcePlayerId);
    if (source && !source.eliminated) {
      const sourceCharacter = chooseAliveCharacter(source, action.sourceCharacterIndex, rng);
      applyDamage(game, pending.targetPlayerId, pending.targetCharacterIndex, sourceCharacter.character.x, { rng });
    }
  } else if (name === "銀色戰車鎮魂曲") {
    const target = game.players.find((player) => player.id === action.targetPlayerId)
      ?? randomOpponent(game, actor.id, rng);
    if (target) {
      [actor.hand, target.hand] = [target.hand, actor.hand];
      addLog(game, `${actor.code} 與 ${target.code} 交換全部手牌`, "special");
    }
  }
  const stoppedName = cardById.get(pending.cardId)?.display_name ?? "前一效果";
  addLog(game, `${actor.code} 使用「${name}」中止「${stoppedName}」，並取得新的優先出牌權`, "stop");
  setPriority(game, actor.id);
}

function playC(game, actor, card, action, rng) {
  let stoppedEffect = game.pendingEffect;
  if (stoppedEffect) {
    assert(!stoppedEffect.uninterruptible, "這次攻擊無法被停止");
  } else if (game.lead) {
    stoppedEffect = {
      type: "lead",
      cardId: game.lead.cardId,
      sourcePlayerId: game.lead.playerId,
      targetPlayerId: game.players[game.turnIndex]?.id ?? actor.id,
      label: "A功能牌接龍",
    };
  } else if (game.attackSelection) {
    stoppedEffect = {
      type: "attack-selection",
      cardId: game.attackSelection.cardId,
      sourcePlayerId: game.attackSelection.attackerPlayerId,
      targetPlayerId: game.attackSelection.defenderPlayerId,
      label: "待選擇的攻擊",
    };
  }
  assert(stoppedEffect, "目前沒有可供C停止牌中止的前一張牌或效果");
  game.pendingEffect = null;
  game.lead = null;
  game.attackSelection = null;
  removeCardFromHand(game, actor, card.asset_id);
  game.actionCounter += 1;
  applyC(game, actor, card, action, rng, stoppedEffect);
  maybeRefill(game, actor, rng);
}

function resolveSpecial(game, pending, rng) {
  const card = cardById.get(pending.cardId);
  const actor = game.players.find((player) => player.id === pending.sourcePlayerId);
  if (!card || !actor) return;
  const name = card.display_name;
  if (name === "月亮") {
    setDayPhase(game, "night");
  } else if (name === "太陽") {
    setDayPhase(game, "day");
  } else if (name === "殺手皇后第一種炸彈") {
    const target = chooseAliveCharacter(actor, null, rng);
    applyDamage(game, actor.id, target.index, 500, { rng });
  } else if (name === "弓與箭") {
    for (const player of activePlayers(game)) {
      const rockId = player.hand.find((cardId) => cardById.get(cardId)?.gesture === "石頭");
      if (rockId) {
        player.hand.splice(player.hand.indexOf(rockId), 1);
        game.discard.push(rockId);
        addLog(game, `${player.code} 響應弓與箭並打出石頭`, "special");
        maybeRefill(game, player, rng);
      } else {
        const target = chooseAliveCharacter(player, null, rng);
        applyDamage(game, player.id, target.index, 1000, { rng });
      }
    }
  } else if (name.includes("達比弟弟")) {
    game.revealUntilAction = game.actionCounter + 3;
    addLog(game, "達比弟弟使所有戰鬥牌公開三次行動", "reveal");
  }
}

function resolveAttachment(game, pending, rng) {
  const card = cardById.get(pending.cardId);
  const targetPlayer = game.players.find((player) => player.id === pending.targetPlayerId);
  if (!card || !targetPlayer || targetPlayer.eliminated) return;
  const picked = chooseAliveCharacter(targetPlayer, pending.targetCharacterIndex, rng);
  const character = picked.character;
  const persistent = new Set(["石鬼面", "恩嘉紅寶石", "吸血鬼", "死神13"]);
  const stats = {
    石鬼面: { hp: 500, x: 0 },
    恩嘉紅寶石: { hp: 700, x: 100 },
    隱者之紫: { hp: 0, x: -100 },
    幸運與勇氣之劍: { hp: 200, x: 100 },
    吃了會噴血的麵: { hp: 100, x: 0 },
    SPW財團: { hp: 100, x: 100 },
    達比哥哥籌碼: { hp: 0, x: -200 },
    迪奧的棺材: { hp: -100, x: 0 },
  };
  if (card.display_name === "吸血鬼") {
    if (game.dayPhase === "night") {
      character.attachments.push({ cardId: card.asset_id, name: card.display_name });
      addLog(game, `${targetPlayer.code} 的「${character.name}」成為夜晚不死的吸血鬼`, "attach");
    } else {
      addLog(game, "吸血鬼在白天立即消失", "day-phase");
    }
    return;
  }
  if (card.display_name === "死神13") {
    character.attachments.push({ cardId: card.asset_id, name: card.display_name });
    addLog(game, `死神13附屬在 ${targetPlayer.code} 的「${character.name}」`, "attach");
    return;
  }
  const change = stats[card.display_name] ?? { hp: 0, x: 0 };
  adjustCharacter(game, targetPlayer, picked.index, change);
  if (persistent.has(card.display_name)) {
    character.attachments.push({ cardId: card.asset_id, name: card.display_name });
  }
  addLog(
    game,
    `${card.display_name} 作用於 ${targetPlayer.code} 的「${character.name}」：HP ${change.hp >= 0 ? "+" : ""}${change.hp}、X ${change.x >= 0 ? "+" : ""}${change.x}`,
    "attach",
  );
}

function resolvePendingInternal(game, rng = Math.random) {
  const pending = game.pendingEffect;
  if (!pending) return false;
  game.pendingEffect = null;
  if (pending.type === "attack") {
    applyDamage(game, pending.targetPlayerId, pending.targetCharacterIndex, pending.damage, { rng });
  } else if (pending.type === "special") {
    resolveSpecial(game, pending, rng);
  } else if (pending.type === "attachment") {
    resolveAttachment(game, pending, rng);
  }
  if (game.phase === "playing") setPriority(game, pending.priorityAfter);
  return true;
}

export function forceResolvePending(game, rng = Math.random) {
  return resolvePendingInternal(game, rng);
}

export function tick(game, now = Date.now(), rng = Math.random) {
  if (game.pendingEffect && now >= game.pendingEffect.resolveAt) {
    return resolvePendingInternal(game, rng);
  }
  return false;
}

function proactiveCards(game, player) {
  return player.hand.filter((cardId) => {
    const card = cardById.get(cardId);
    if (card?.game_category === "A" || card?.game_category === "B") return true;
    if (card?.game_category !== "D") return false;
    if (card.display_name !== "恩嘉紅寶石") return true;
    return player.characters.some((character) =>
      !character.defeated && character.attachments.some((attachment) => attachment.name === "石鬼面"));
  });
}

export function performAction(game, actorId, action, rng = Math.random, now = Date.now()) {
  tick(game, now, rng);
  assert(game.phase === "playing", "目前不是遊戲進行階段");
  const actor = game.players.find((player) => player.id === actorId);
  assert(actor && !actor.eliminated, "玩家不存在或已淘汰");
  assert(action && typeof action.type === "string", "缺少行動類型");
  if (action.type === "select-attack") {
    assert(!game.pendingEffect, "攻擊已進入停止牌反應階段");
    selectAttack(game, actor, action, rng, now);
    return;
  }
  if (action.type === "play-card") {
    const card = cardById.get(action.cardId);
    assert(card, "找不到卡牌");
    assert(actor.hand.includes(card.asset_id), "手上沒有這張牌");
    if (card.game_category === "C") {
      playC(game, actor, card, action, rng);
      return;
    }
    assert(!game.attackSelection, "等待該局勝方選擇攻擊與受擊角色");
    assert(!game.pendingEffect, "效果等待結算中，只能使用C停止牌");
    assert(game.players[game.turnIndex]?.id === actor.id, "尚未輪到這位玩家");
    if (card.game_category === "A") {
      playA(game, actor, card, rng, now);
      return;
    }
    assert(["B", "D"].includes(card.game_category), "這張牌不能在遊戲中使用");
    playBOrD(game, actor, card, action, rng, now);
    return;
  }
  assert(game.players[game.turnIndex]?.id === actor.id, "尚未輪到這位玩家");
  if (action.type === "concede") {
    assert(game.lead, "目前沒有需要回應的A牌");
    const winning = actor.hand.filter((cardId) => {
      const card = cardById.get(cardId);
      return card?.game_category === "A" && beats(card.gesture, game.lead.gesture);
    });
    assert(winning.length === 0, "手上仍有可以勝過上一家的牌");
    assert(
      !actor.hand.some((cardId) => cardById.get(cardId)?.game_category === "C"),
      "手上仍有C停止牌，可直接中止上一張A功能牌",
    );
    const lead = game.lead;
    game.lead = null;
    game.actionCounter += 1;
    const winner = game.players.find((player) => player.id === lead.playerId);
    if (!winner || winner.eliminated || !aliveCharacters(winner).length) {
      game.attackSelection = null;
      setPriority(game, actor.id);
      addLog(game, "該局勝方已淘汰，攻擊取消", "attack-cancelled");
      return;
    }
    game.attackSelection = {
      cardId: lead.cardId,
      attackerPlayerId: lead.playerId,
      defenderPlayerId: actor.id,
      createdAt: now,
    };
    setPriority(game, lead.playerId);
    addLog(game, `${actor.code} 無牌可勝，${winner?.code ?? "上一家"} 開始選擇攻擊與受擊角色`, "attack-selection");
    return;
  }
  if (action.type === "discard-card") {
    assert(!game.pendingEffect && !game.lead, "目前不能棄牌");
    assert(game.priorityPlayerId === actor.id, "只有優先玩家能執行無牌棄置");
    assert(proactiveCards(game, actor).length === 0, "仍有可主動使用的牌");
    removeCardFromHand(game, actor, action.cardId);
    maybeRefill(game, actor, rng);
    const next = nextActiveIndex(game, playerIndex(game, actor.id));
    setPriority(game, game.players[next].id);
    game.actionCounter += 1;
    addLog(game, `${actor.code} 無主動牌可用，棄一張牌並交棒`, "discard");
    return;
  }
  throw new Error("未知的行動");
}

function botTargetForD(game, bot, card, rng) {
  const selfOnly = new Set(["石鬼面", "恩嘉紅寶石", "幸運與勇氣之劍", "吃了會噴血的麵", "SPW財團", "吸血鬼", "死神13"]);
  const targetPlayer = selfOnly.has(card.display_name)
    ? bot
    : randomOpponent(game, bot.id, rng);
  if (!targetPlayer) return null;
  let choices = aliveCharacters(targetPlayer);
  if (card.display_name === "恩嘉紅寶石") {
    choices = choices.filter(({ character }) =>
      character.attachments.some((attachment) => attachment.name === "石鬼面"));
  }
  const target = randomItem(choices, rng);
  return target ? { targetPlayerId: targetPlayer.id, targetCharacterIndex: target.index } : null;
}

export function chooseBotAction(game, botId, rng = Math.random) {
  const bot = game.players.find((player) => player.id === botId);
  if (!bot?.isBot || bot.eliminated || game.phase !== "playing") return null;
  if (game.attackSelection) {
    if (game.attackSelection.attackerPlayerId !== bot.id) return null;
    const defender = game.players.find((player) => player.id === game.attackSelection.defenderPlayerId);
    const source = highestAttackCharacter(bot);
    const target = defender
      ? aliveCharacters(defender).sort((a, b) => a.character.hp - b.character.hp)[0]
      : null;
    if (!source || !target) return null;
    return {
      type: "select-attack",
      sourceCharacterIndex: source.index,
      targetCharacterIndex: target.index,
    };
  }
  if (game.pendingEffect) {
    if (!game.pendingEffect.uninterruptible && rng() < 0.12) {
      const stopId = bot.hand.find((cardId) => cardById.get(cardId)?.game_category === "C");
      if (stopId) {
        const target = randomOpponent(game, bot.id, rng);
        return {
          type: "play-card",
          cardId: stopId,
          targetPlayerId: target?.id,
          targetCharacterIndex: 0,
          sourceCharacterIndex: 0,
        };
      }
    }
    return null;
  }
  if (game.players[game.turnIndex]?.id !== bot.id) return null;
  if (game.lead) {
    const winning = bot.hand.filter((cardId) => {
      const card = cardById.get(cardId);
      return card?.game_category === "A" && beats(card.gesture, game.lead.gesture);
    });
    if (!winning.length) {
      const stopId = bot.hand.find((cardId) => cardById.get(cardId)?.game_category === "C");
      if (stopId) {
        const target = randomOpponent(game, bot.id, rng);
        return {
          type: "play-card",
          cardId: stopId,
          targetPlayerId: target?.id,
          targetCharacterIndex: 0,
          sourceCharacterIndex: 0,
        };
      }
      return { type: "concede" };
    }
    const cardId = randomItem(winning, rng);
    return {
      type: "play-card",
      cardId,
    };
  }
  const playable = proactiveCards(game, bot);
  if (!playable.length) return { type: "discard-card", cardId: bot.hand[0] };
  const aCards = playable.filter((cardId) => cardById.get(cardId)?.game_category === "A");
  const otherCards = playable.filter((cardId) => cardById.get(cardId)?.game_category !== "A");
  let cardId = aCards.length && (rng() < 0.72 || !otherCards.length)
    ? randomItem(aCards, rng)
    : randomItem(otherCards, rng);
  let card = cardById.get(cardId);
  if (card?.game_category === "D") {
    const target = botTargetForD(game, bot, card, rng);
    if (!target) {
      cardId = randomItem(aCards, rng);
      card = cardById.get(cardId);
    } else {
      return { type: "play-card", cardId, ...target };
    }
  }
  if (!card) return { type: "discard-card", cardId: bot.hand[0] };
  const target = randomOpponent(game, bot.id, rng);
  const action = {
    type: "play-card",
    cardId,
    targetPlayerId: target?.id,
    targetCharacterIndex: 0,
  };
  if (card.game_category === "A") {
    delete action.targetPlayerId;
    delete action.targetCharacterIndex;
  }
  return action;
}

function publicCharacter(character) {
  const base = publicCard(character.cardId);
  return {
    ...base,
    currentHp: character.hp,
    maxHp: character.maxHp,
    currentX: character.x,
    defeated: character.defeated,
    lastStandUsed: character.lastStandUsed,
    attachments: character.attachments.map((attachment) => publicCard(attachment.cardId)),
  };
}

export function getPublicState(game, viewerId, now = Date.now()) {
  const reveal = game.revealUntilAction > game.actionCounter;
  const viewer = game.players.find((player) => player.id === viewerId);
  return {
    roomId: game.roomId,
    phase: game.phase,
    hostId: game.hostId,
    viewerId,
    viewerIsHost: game.hostId === viewerId,
    background: game.backgroundId ? publicCard(game.backgroundId) : null,
    dayPhase: game.dayPhase,
    round: game.round,
    deckCount: game.deck.length,
    discardCount: game.discard.length,
    currentPlayerId: game.players[game.turnIndex]?.id ?? null,
    priorityPlayerId: game.priorityPlayerId,
    lead: game.lead
      ? {
          ...game.lead,
          card: publicCard(game.lead.cardId),
        }
      : null,
    attackSelection: game.attackSelection
      ? {
          attackerPlayerId: game.attackSelection.attackerPlayerId,
          defenderPlayerId: game.attackSelection.defenderPlayerId,
          card: publicCard(game.attackSelection.cardId),
        }
      : null,
    pendingEffect: game.pendingEffect
      ? {
          type: game.pendingEffect.type,
          label: game.pendingEffect.label,
          card: publicCard(game.pendingEffect.cardId),
          sourcePlayerId: game.pendingEffect.sourcePlayerId,
          targetPlayerId: game.pendingEffect.targetPlayerId,
          targetCharacterIndex: game.pendingEffect.targetCharacterIndex,
          damage: game.pendingEffect.damage ?? null,
          uninterruptible: Boolean(game.pendingEffect.uninterruptible),
          remainingMs: Math.max(0, game.pendingEffect.resolveAt - now),
        }
      : null,
    players: game.players.map((player) => {
      const showHand = player.id === viewerId || reveal;
      return {
        id: player.id,
        code: player.code,
        isBot: player.isBot,
        connected: player.connected,
        eliminated: player.eliminated,
        handCount: player.hand.length,
        hand: showHand ? player.hand.map(publicCard) : [],
        handRevealed: showHand,
        characters: player.characters.map(publicCharacter),
      };
    }),
    canConcede: Boolean(
      viewer
      && game.lead
      && game.players[game.turnIndex]?.id === viewerId
      && !viewer.hand.some((cardId) => {
        const card = cardById.get(cardId);
        return card?.game_category === "C"
          || (card?.game_category === "A" && beats(card.gesture, game.lead.gesture));
      }),
    ),
    canSelectAttack: Boolean(
      viewer
      && game.attackSelection
      && game.attackSelection.attackerPlayerId === viewerId
      && game.players[game.turnIndex]?.id === viewerId,
    ),
    rankings: game.rankings.map((playerId, index) => ({
      rank: index + 1,
      playerId,
      code: game.players.find((player) => player.id === playerId)?.code ?? "未知",
    })),
    actionCounter: game.actionCounter,
    eventSeq: game.eventSeq,
    lastEvent: game.lastEvent,
    log: game.log.slice(-36),
  };
}
