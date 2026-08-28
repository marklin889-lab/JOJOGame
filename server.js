import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  addBotPlayer,
  addHumanPlayer,
  chooseBotAction,
  createRoom,
  getPublicState,
  performAction,
  startGame,
  tick,
} from "./src/game-engine.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");
const port = Number(process.env.PORT || 4173);
const rooms = new Map();
const streams = new Map();
const botCooldown = new Map();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 64 * 1024) throw new Error("請求內容過大");
  }
  return body ? JSON.parse(body) : {};
}

function validPlayerCode(value) {
  return typeof value === "string" && /^[A-Za-z0-9]{2,12}$/.test(value);
}

function makeRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function broadcast(roomId) {
  for (const response of streams.get(roomId) ?? []) {
    response.write(`event: update\ndata: {"at":${Date.now()}}\n\n`);
  }
}

function findRoom(roomCode) {
  return rooms.get(String(roomCode || "").toUpperCase());
}

function ensurePlayer(game, playerId) {
  const player = game.players.find((item) => item.id === playerId);
  if (!player) throw new Error("找不到玩家");
  return player;
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") {
    return sendJson(response, 200, { ok: true, rooms: rooms.size });
  }
  if (request.method === "POST" && url.pathname === "/api/rooms") {
    const body = await readJson(request);
    if (!validPlayerCode(body.playerCode)) throw new Error("玩家代號需為 2 至 12 個英文字母或數字");
    const roomId = makeRoomCode();
    const game = createRoom({ roomId, hostCode: body.playerCode });
    rooms.set(roomId, game);
    return sendJson(response, 201, {
      roomId,
      playerId: game.hostId,
      state: getPublicState(game, game.hostId),
    });
  }
  const joinMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/join$/i);
  if (request.method === "POST" && joinMatch) {
    const game = findRoom(joinMatch[1]);
    if (!game) return sendJson(response, 404, { error: "找不到房間" });
    const body = await readJson(request);
    if (!validPlayerCode(body.playerCode)) throw new Error("玩家代號需為 2 至 12 個英文字母或數字");
    const player = addHumanPlayer(game, body.playerCode);
    broadcast(game.roomId);
    return sendJson(response, 200, {
      roomId: game.roomId,
      playerId: player.id,
      state: getPublicState(game, player.id),
    });
  }
  const stateMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/state$/i);
  if (request.method === "GET" && stateMatch) {
    const game = findRoom(stateMatch[1]);
    if (!game) return sendJson(response, 404, { error: "找不到房間" });
    const playerId = url.searchParams.get("playerId");
    ensurePlayer(game, playerId);
    const changed = tick(game);
    if (changed) broadcast(game.roomId);
    return sendJson(response, 200, getPublicState(game, playerId));
  }
  const eventMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/events$/i);
  if (request.method === "GET" && eventMatch) {
    const game = findRoom(eventMatch[1]);
    if (!game) return sendJson(response, 404, { error: "找不到房間" });
    const playerId = url.searchParams.get("playerId");
    const player = ensurePlayer(game, playerId);
    player.connected = true;
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    response.write(`event: connected\ndata: {"roomId":"${game.roomId}"}\n\n`);
    if (!streams.has(game.roomId)) streams.set(game.roomId, new Set());
    streams.get(game.roomId).add(response);
    request.on("close", () => {
      streams.get(game.roomId)?.delete(response);
      player.connected = false;
      broadcast(game.roomId);
    });
    return;
  }
  const botMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/bots$/i);
  if (request.method === "POST" && botMatch) {
    const game = findRoom(botMatch[1]);
    if (!game) return sendJson(response, 404, { error: "找不到房間" });
    const body = await readJson(request);
    if (game.hostId !== body.playerId) throw new Error("只有房主可以加入電腦玩家");
    addBotPlayer(game);
    broadcast(game.roomId);
    return sendJson(response, 200, getPublicState(game, body.playerId));
  }
  const startMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/start$/i);
  if (request.method === "POST" && startMatch) {
    const game = findRoom(startMatch[1]);
    if (!game) return sendJson(response, 404, { error: "找不到房間" });
    const body = await readJson(request);
    if (game.hostId !== body.playerId) throw new Error("只有房主可以開始遊戲");
    startGame(game);
    broadcast(game.roomId);
    return sendJson(response, 200, getPublicState(game, body.playerId));
  }
  const actionMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/action$/i);
  if (request.method === "POST" && actionMatch) {
    const game = findRoom(actionMatch[1]);
    if (!game) return sendJson(response, 404, { error: "找不到房間" });
    const body = await readJson(request);
    ensurePlayer(game, body.playerId);
    performAction(game, body.playerId, body.action);
    botCooldown.set(game.roomId, Date.now() + 850);
    broadcast(game.roomId);
    return sendJson(response, 200, getPublicState(game, body.playerId));
  }
  return sendJson(response, 404, { error: "找不到 API" });
}

function serveStatic(request, response, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";
  const requested = path.resolve(publicDir, `.${pathname}`);
  if (!requested.startsWith(publicDir)) {
    response.writeHead(403);
    return response.end("Forbidden");
  }
  fs.stat(requested, (error, stats) => {
    if (error || !stats.isFile()) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return response.end("Not found");
    }
    response.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(requested).toLowerCase()] || "application/octet-stream",
      "Cache-Control": pathname.startsWith("/assets/") ? "public, max-age=3600" : "no-cache",
    });
    fs.createReadStream(requested).pipe(response);
  });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
    } else {
      serveStatic(request, response, url);
    }
  } catch (error) {
    sendJson(response, 400, { error: error.message || "操作失敗" });
  }
});

setInterval(() => {
  const now = Date.now();
  for (const game of rooms.values()) {
    if (game.phase !== "playing") continue;
    let changed = tick(game, now);
    if (now < (botCooldown.get(game.roomId) || 0)) {
      if (changed) broadcast(game.roomId);
      continue;
    }
    const candidate = game.pendingEffect
      ? game.players.find((player) => player.isBot && !player.eliminated)
      : game.players[game.turnIndex];
    if (candidate?.isBot) {
      const action = chooseBotAction(game, candidate.id);
      if (action) {
        try {
          performAction(game, candidate.id, action);
          changed = true;
        } catch (error) {
          console.warn("Bot action skipped:", error.message);
        }
      }
      botCooldown.set(game.roomId, now + 900);
    }
    if (changed) broadcast(game.roomId);
  }
}, 350).unref();

setInterval(() => {
  const now = Date.now();
  for (const [roomId, game] of rooms) {
    if (now - game.createdAt > 12 * 60 * 60 * 1000 && !(streams.get(roomId)?.size)) {
      rooms.delete(roomId);
      streams.delete(roomId);
      botCooldown.delete(roomId);
    }
  }
}, 30 * 60 * 1000).unref();

server.listen(port, "0.0.0.0", () => {
  const addresses = [];
  for (const network of Object.values(os.networkInterfaces())) {
    for (const address of network ?? []) {
      if (address.family === "IPv4" && !address.internal) addresses.push(address.address);
    }
  }
  console.log(`JOJO牌已啟動：http://localhost:${port}`);
  for (const address of addresses) console.log(`區域網路：http://${address}:${port}`);
});
