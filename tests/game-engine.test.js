import test from "node:test";
import assert from "node:assert/strict";
import {
  ATTACK_REACTION_MS,
  addBotPlayer,
  addHumanPlayer,
  applyDamage,
  beats,
  chooseBotAction,
  createRoom,
  forceResolvePending,
  getPublicState,
  performAction,
  startGame,
} from "../src/game-engine.js";
import { battleCards, cardById, characterCards, tableCards } from "../src/cards.js";

function seeded(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0;
    return value / 0x100000000;
  };
}

function twoPlayerGame(seed = 1) {
  const game = createRoom({ roomId: "TEST1", hostCode: "P1", hostId: "p1" });
  addHumanPlayer(game, "P2", "p2");
  startGame(game, seeded(seed));
  game.turnIndex = 0;
  game.priorityPlayerId = "p1";
  return game;
}

test("素材資料庫張數與正式分類正確", () => {
  assert.equal(characterCards.length, 9);
  assert.equal(tableCards.length, 6);
  assert.equal(battleCards.length, 96);
  assert.deepEqual(
    battleCards.reduce((counts, card) => {
      counts[card.game_category] = (counts[card.game_category] || 0) + 1;
      return counts;
    }, {}),
    { A: 68, B: 7, C: 11, D: 10 },
  );
  assert.equal(cardById.get("D-010").display_name, "死神13");
});

test("剪刀石頭布與霸王拳判定", () => {
  assert.equal(beats("剪刀", "布"), true);
  assert.equal(beats("布", "石頭"), true);
  assert.equal(beats("石頭", "剪刀"), true);
  assert.equal(beats("霸王拳", "剪刀"), true);
  assert.equal(beats("霸王拳", "霸王拳"), false);
  assert.equal(beats("布", "剪刀"), false);
});

test("四人開局角色、戰鬥牌與牌桌均不重複", () => {
  const game = createRoom({ roomId: "FULL4", hostCode: "P1", hostId: "p1" });
  addHumanPlayer(game, "P2", "p2");
  addHumanPlayer(game, "P3", "p3");
  addHumanPlayer(game, "P4", "p4");
  startGame(game, seeded(42));
  const characterIds = game.players.flatMap((player) => player.characters.map((card) => card.cardId));
  const handIds = game.players.flatMap((player) => player.hand);
  assert.equal(characterIds.length, 8);
  assert.equal(new Set(characterIds).size, 8);
  assert.equal(handIds.length, 20);
  assert.equal(new Set(handIds).size, 20);
  assert.ok(game.backgroundId);
  assert.equal(game.dayPhase, "day");
});

test("公開狀態只讓玩家看到自己的手牌", () => {
  const game = twoPlayerGame(7);
  const publicState = getPublicState(game, "p1");
  assert.equal(publicState.players[0].hand.length, 5);
  assert.equal(publicState.players[1].hand.length, 0);
  assert.equal(publicState.players[1].handCount, 5);
});

test("開局隨機發到第一種炸彈時立即爆炸，不會留在手牌", () => {
  const bomb = cardById.get("B-005");
  assert.equal(bomb.display_name, "殺手皇后第一種炸彈");
  let witnessed = null;
  for (let seed = 1; seed <= 400 && !witnessed; seed += 1) {
    const game = createRoom({ roomId: `BOMB${seed}`, hostCode: "P1", hostId: "p1" });
    addHumanPlayer(game, "P2", "p2");
    startGame(game, seeded(seed));
    if (game.log.some((event) => event.kind === "bomb")) witnessed = game;
  }
  assert.ok(witnessed, "測試種子範圍內應至少有一次開局抽到炸彈");
  assert.equal(witnessed.players.some((player) => player.hand.includes(bomb.asset_id)), false);
  assert.equal(witnessed.discard.includes(bomb.asset_id), true);
  const hpLoss = witnessed.players.flatMap((player) => player.characters)
    .reduce((total, character) => total + character.maxHp - character.hp, 0);
  assert.equal(hpLoss, 500);
  assert.equal(witnessed.lastEvent.kind, "bomb");
});

test("自動補牌抽到第一種炸彈時隨機角色HP立即降低500並觸發爆炸事件", () => {
  const rng = seeded(505);
  const game = twoPlayerGame(505);
  const bomb = cardById.get("B-005");
  const leadCard = battleCards.find((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "剪刀");
  const normalDraw = battleCards.find((card) => card.game_category === "D");
  game.players[0].characters.forEach((character) => {
    character.hp = 2000;
    character.maxHp = 2000;
  });
  game.players[0].hand = [leadCard.asset_id];
  game.deck = [normalDraw.asset_id, bomb.asset_id];
  game.discard = [];

  performAction(game, "p1", { type: "play-card", cardId: leadCard.asset_id }, rng);

  const remainingHp = game.players[0].characters.reduce((total, character) => total + character.hp, 0);
  assert.equal(remainingHp, 3500);
  assert.equal(game.players[0].hand.includes(bomb.asset_id), false);
  assert.equal(game.discard.includes(bomb.asset_id), true);
  assert.equal(game.lastEvent.kind, "bomb");
  assert.match(game.lastEvent.message, /立即爆炸/);
});

test("精準致死只觸發一次瀕死反抗", () => {
  const game = twoPlayerGame(9);
  const target = game.players[1].characters[0];
  const exact = target.hp;
  applyDamage(game, "p2", 0, exact, { rng: seeded(1) });
  assert.equal(target.hp, 1);
  assert.equal(target.lastStandUsed, true);
  assert.equal(target.defeated, false);
  applyDamage(game, "p2", 0, 1, { rng: seeded(1) });
  assert.equal(target.hp, 0);
  assert.equal(target.defeated, true);
});

test("A牌接龍不預選攻擊目標，勝出後才選雙方角色", () => {
  const rng = seeded(11);
  const game = twoPlayerGame(11);
  const leadCard = battleCards.find((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "石頭");
  const nonResponseCard = battleCards.find((card) => card.game_category === "B");
  game.players[0].hand = [leadCard.asset_id, ...game.players[0].hand.slice(0, 2)];
  game.players[1].hand = [nonResponseCard.asset_id];
  game.players[0].characters[0].x = 321;
  const beforeFirst = game.players[1].characters[0].hp;
  const beforeSecond = game.players[1].characters[1].hp;
  performAction(game, "p1", {
    type: "play-card",
    cardId: leadCard.asset_id,
    sourceCharacterIndex: 999,
    targetCharacterIndex: 999,
  }, rng);
  assert.equal(game.turnIndex, 1);
  assert.equal("sourceCharacterIndex" in game.lead, false);
  assert.equal("targetCharacterIndex" in game.lead, false);
  assert.equal("attackX" in game.lead, false);
  performAction(game, "p2", { type: "concede" }, rng);
  assert.equal(game.pendingEffect, null);
  assert.deepEqual(
    {
      attackerPlayerId: game.attackSelection.attackerPlayerId,
      defenderPlayerId: game.attackSelection.defenderPlayerId,
      cardId: game.attackSelection.cardId,
    },
    { attackerPlayerId: "p1", defenderPlayerId: "p2", cardId: leadCard.asset_id },
  );
  assert.equal(game.turnIndex, 0);
  assert.equal(game.priorityPlayerId, "p1");
  const publicState = getPublicState(game, "p1");
  assert.equal(publicState.canSelectAttack, true);
  assert.equal(publicState.attackSelection.attackerPlayerId, "p1");
  assert.equal(getPublicState(game, "p2").canSelectAttack, false);
  assert.throws(
    () => performAction(game, "p1", { type: "select-attack", sourceCharacterIndex: 0 }, rng),
    /請選擇對手的受擊角色/,
  );
  performAction(game, "p1", {
    type: "select-attack",
    sourceCharacterIndex: 0,
    targetCharacterIndex: 1,
  }, rng);
  assert.equal(game.attackSelection, null);
  assert.ok(game.pendingEffect);
  assert.equal(game.pendingEffect.damage, 321);
  assert.equal(game.pendingEffect.targetCharacterIndex, 1);
  assert.equal(game.pendingEffect.resolveAt - game.pendingEffect.createdAt, ATTACK_REACTION_MS);
  forceResolvePending(game, rng);
  assert.equal(game.players[1].characters[0].hp, beforeFirst);
  assert.equal(game.players[1].characters[1].hp, Math.max(0, beforeSecond - 321));
  assert.equal(game.priorityPlayerId, "p1");
});

test("角色攻擊A牌在勝出後使用牌面X而非人物X", () => {
  const rng = seeded(111);
  const game = twoPlayerGame(111);
  const roleAttack = battleCards.find((card) =>
    card.game_category === "A" && card.subtype === "角色攻擊牌" && Number(card.attack_x) > 0);
  const nonResponseCard = battleCards.find((card) => card.game_category === "B");
  game.players[0].hand = [roleAttack.asset_id];
  game.players[1].hand = [nonResponseCard.asset_id];
  game.players[0].characters[0].x = Number(roleAttack.attack_x) + 137;
  performAction(game, "p1", { type: "play-card", cardId: roleAttack.asset_id }, rng);
  performAction(game, "p2", { type: "concede" }, rng);
  performAction(game, "p1", {
    type: "select-attack",
    sourceCharacterIndex: 0,
    targetCharacterIndex: 0,
  }, rng);
  assert.equal(game.pendingEffect.damage, Number(roleAttack.attack_x));
});

test("C停止牌可以取消待結算攻擊", () => {
  const rng = seeded(12);
  const game = twoPlayerGame(12);
  const leadCard = battleCards.find((card) => card.game_category === "A" && card.gesture === "剪刀");
  const nullifier = cardById.get("C-003");
  const nonResponseCard = battleCards.find((card) => card.game_category === "B");
  game.players[0].hand = [leadCard.asset_id, ...game.players[0].hand.slice(0, 2)];
  game.players[1].hand = [nonResponseCard.asset_id];
  const before = game.players[1].characters[0].hp;
  performAction(game, "p1", {
    type: "play-card",
    cardId: leadCard.asset_id,
  }, rng);
  performAction(game, "p2", { type: "concede" }, rng);
  performAction(game, "p1", {
    type: "select-attack",
    sourceCharacterIndex: 0,
    targetCharacterIndex: 0,
  }, rng);
  game.players[1].hand = [nullifier.asset_id, cardById.get("C-004").asset_id];
  performAction(game, "p2", {
    type: "play-card",
    cardId: nullifier.asset_id,
    targetCharacterIndex: 0,
  }, rng);
  assert.equal(game.pendingEffect, null);
  assert.equal(game.players[1].characters[0].hp, before);
  assert.equal(game.priorityPlayerId, "p2");
});

test("轟炸空間可直接中止無法蓋過的A牌，不顯示承受攻擊並取得優先權", () => {
  const rng = seeded(1205);
  const game = twoPlayerGame(1205);
  const leadCard = battleCards.find((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "石頭");
  const fillers = battleCards.filter((card) => ["B", "D"].includes(card.game_category)).slice(0, 4);
  const theHand = cardById.get("C-005");
  game.players[0].hand = [leadCard.asset_id, ...fillers.map((card) => card.asset_id)];
  game.players[1].hand = [theHand.asset_id];

  performAction(game, "p1", { type: "play-card", cardId: leadCard.asset_id }, rng);
  const beforeDiscard = game.players[0].hand.length;
  const responderState = getPublicState(game, "p2");
  assert.equal(responderState.canConcede, false);
  assert.throws(
    () => performAction(game, "p2", { type: "concede" }, rng),
    /仍有C停止牌/,
  );

  performAction(game, "p2", {
    type: "play-card",
    cardId: theHand.asset_id,
    targetPlayerId: "p1",
    targetCharacterIndex: 0,
    sourceCharacterIndex: 0,
  }, rng);

  assert.equal(game.lead, null);
  assert.equal(game.attackSelection, null);
  assert.equal(game.pendingEffect, null);
  assert.equal(game.players[0].hand.length, beforeDiscard - 2);
  assert.equal(game.turnIndex, 1);
  assert.equal(game.priorityPlayerId, "p2");
  assert.ok(game.log.some((event) => event.message.includes("轟炸空間") && event.message.includes("新的優先出牌權")));
});

test("全部C停止牌都能直接中止上一張A功能牌", () => {
  const cCards = battleCards.filter((card) => card.game_category === "C");
  assert.equal(cCards.length, 11);
  for (const [index, stopCard] of cCards.entries()) {
    const rng = seeded(1300 + index);
    const game = twoPlayerGame(1300 + index);
    const leadCard = battleCards.find((card) =>
      card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "剪刀");
    const fillers = battleCards.filter((card) => card.game_category === "B").slice(0, 2);
    game.players[0].hand = [leadCard.asset_id, ...fillers.map((card) => card.asset_id)];
    game.players[1].hand = [stopCard.asset_id];

    performAction(game, "p1", { type: "play-card", cardId: leadCard.asset_id }, rng);
    assert.equal(getPublicState(game, "p2").canConcede, false, stopCard.display_name);
    performAction(game, "p2", {
      type: "play-card",
      cardId: stopCard.asset_id,
      targetPlayerId: "p1",
      targetCharacterIndex: 0,
      sourceCharacterIndex: 0,
    }, rng);

    assert.equal(game.lead, null, stopCard.display_name);
    assert.equal(game.attackSelection, null, stopCard.display_name);
    assert.equal(game.pendingEffect, null, stopCard.display_name);
    assert.equal(game.priorityPlayerId, "p2", stopCard.display_name);
  }
});

test("C停止牌在勝方尚未選角色的攻擊階段仍可中止", () => {
  const rng = seeded(1404);
  const game = twoPlayerGame(1404);
  const leadCard = battleCards.find((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "布");
  const nonResponseCard = battleCards.find((card) => card.game_category === "B");
  const nullifier = cardById.get("C-004");
  game.players[0].hand = [leadCard.asset_id];
  game.players[1].hand = [nonResponseCard.asset_id];

  performAction(game, "p1", { type: "play-card", cardId: leadCard.asset_id }, rng);
  performAction(game, "p2", { type: "concede" }, rng);
  assert.ok(game.attackSelection);
  game.players[1].hand = [nullifier.asset_id];
  performAction(game, "p2", { type: "play-card", cardId: nullifier.asset_id }, rng);

  assert.equal(game.attackSelection, null);
  assert.equal(game.pendingEffect, null);
  assert.equal(game.priorityPlayerId, "p2");
});

test("電腦玩家無A牌可蓋但持有C牌時會優先中止，而非承受攻擊", () => {
  const rng = seeded(1505);
  const game = twoPlayerGame(1505);
  game.players[1].isBot = true;
  const leadCard = battleCards.find((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "石頭");
  const theHand = cardById.get("C-005");
  game.players[0].hand = [leadCard.asset_id];
  game.players[1].hand = [theHand.asset_id];
  performAction(game, "p1", { type: "play-card", cardId: leadCard.asset_id }, rng);

  const action = chooseBotAction(game, "p2", rng);
  assert.equal(action.type, "play-card");
  assert.equal(action.cardId, theHand.asset_id);
});

test("死神13在夜晚形成不可停止攻擊", () => {
  const rng = seeded(13);
  const game = twoPlayerGame(13);
  const death13 = cardById.get("D-010");
  game.players[0].hand = [death13.asset_id, ...game.players[0].hand.slice(0, 2)];
  game.dayPhase = "night";
  performAction(game, "p1", {
    type: "play-card",
    cardId: death13.asset_id,
    targetPlayerId: "p1",
    targetCharacterIndex: 0,
  }, rng);
  forceResolvePending(game, rng);
  game.turnIndex = 0;
  game.priorityPlayerId = "p1";
  const aCard = battleCards.find((card) => card.game_category === "A" && card.gesture === "布");
  game.players[0].hand = [aCard.asset_id, ...game.players[0].hand.slice(0, 2)];
  game.players[1].hand = [battleCards.find((card) => card.game_category === "B").asset_id];
  const before = game.players[1].characters[0].hp;
  performAction(game, "p1", {
    type: "play-card",
    cardId: aCard.asset_id,
  }, rng);
  assert.equal("uninterruptible" in game.lead, false);
  performAction(game, "p2", { type: "concede" }, rng);
  assert.ok(game.attackSelection);
  performAction(game, "p1", {
    type: "select-attack",
    sourceCharacterIndex: 0,
    targetCharacterIndex: 0,
  }, rng);
  assert.equal(game.pendingEffect, null);
  assert.ok(game.players[1].characters[0].hp < before);
});

test("四人座位陣列依 bottom→left→top→right 順時鐘，並跳過淘汰者", () => {
  const rng = seeded(88);
  const game = createRoom({ roomId: "CLOCK4", hostCode: "bottom", hostId: "bottom" });
  addHumanPlayer(game, "left", "left");
  addHumanPlayer(game, "top", "top");
  addHumanPlayer(game, "right", "right");
  startGame(game, rng);
  game.turnIndex = 0;
  game.priorityPlayerId = "bottom";
  const scissors = battleCards.filter((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "剪刀");
  const rocks = battleCards.filter((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "石頭");
  const papers = battleCards.filter((card) =>
    card.game_category === "A" && card.subtype === "基本牌" && card.gesture === "布");
  game.players[0].hand = [scissors[0].asset_id];
  game.players[1].hand = [rocks[0].asset_id];
  game.players[2].hand = [papers[0].asset_id];
  game.players[3].hand = [scissors[1].asset_id];

  performAction(game, "bottom", { type: "play-card", cardId: scissors[0].asset_id }, rng);
  assert.equal(game.players[game.turnIndex].id, "left");
  performAction(game, "left", { type: "play-card", cardId: rocks[0].asset_id }, rng);
  assert.equal(game.players[game.turnIndex].id, "top");
  performAction(game, "top", { type: "play-card", cardId: papers[0].asset_id }, rng);
  assert.equal(game.players[game.turnIndex].id, "right");
  performAction(game, "right", { type: "play-card", cardId: scissors[1].asset_id }, rng);
  assert.equal(game.players[game.turnIndex].id, "bottom");

  game.lead = null;
  game.attackSelection = null;
  game.pendingEffect = null;
  game.players[1].eliminated = true;
  game.turnIndex = 0;
  game.priorityPlayerId = "bottom";
  game.players[0].hand = [scissors[2].asset_id];
  performAction(game, "bottom", { type: "play-card", cardId: scissors[2].asset_id }, rng);
  assert.equal(game.players[game.turnIndex].id, "top");
});

test("多次電腦模擬可以完成整局且不陷入死循環", () => {
  for (let simulation = 1; simulation <= 40; simulation += 1) {
    const rng = seeded(simulation * 101);
    const game = createRoom({
      roomId: `S${simulation}`,
      hostCode: "CPU0",
      hostId: `bot-host-${simulation}`,
    });
    game.players[0].isBot = true;
    const playerCount = 2 + (simulation % 3);
    while (game.players.length < playerCount) addBotPlayer(game);
    startGame(game, rng);
    let steps = 0;
    while (game.phase === "playing" && steps < 3000) {
      if (game.pendingEffect) {
        const responder = game.players.find((player) => player.isBot && !player.eliminated);
        const reaction = responder ? chooseBotAction(game, responder.id, rng) : null;
        if (reaction) {
          try {
            performAction(game, responder.id, reaction, rng);
          } catch {
            forceResolvePending(game, rng);
          }
        } else {
          forceResolvePending(game, rng);
        }
      } else {
        const current = game.players[game.turnIndex];
        const action = chooseBotAction(game, current.id, rng);
        assert.ok(action, `模擬 ${simulation} 在步驟 ${steps} 無法產生行動`);
        performAction(game, current.id, action, rng);
      }
      steps += 1;
    }
    assert.equal(game.phase, "finished", `模擬 ${simulation} 超過步數上限`);
    assert.equal(game.rankings.length, playerCount);
    assert.equal(new Set(game.rankings).size, playerCount);
  }
});
