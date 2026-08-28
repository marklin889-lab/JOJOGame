import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(here, "..", "public", "data", "assets.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

function localUrl(drivePath) {
  return `/assets/${drivePath.split("/").map(encodeURIComponent).join("/")}`;
}

export const cards = manifest.assets.map((asset) => ({
  ...asset,
  image_url: localUrl(asset.drive_path),
}));

export const cardById = new Map(cards.map((card) => [card.asset_id, card]));
export const characterCards = cards.filter((card) => card.game_category === "character");
export const tableCards = cards.filter((card) => card.game_category === "table");
export const battleCards = cards.filter((card) => ["A", "B", "C", "D"].includes(card.game_category));

if (characterCards.length !== 9 || tableCards.length !== 6 || battleCards.length !== 96) {
  throw new Error(`素材數量錯誤：角色 ${characterCards.length}、牌桌 ${tableCards.length}、戰鬥 ${battleCards.length}`);
}

export function publicCard(cardId) {
  const card = cardById.get(cardId);
  if (!card) return null;
  return {
    id: card.asset_id,
    category: card.game_category,
    categoryLabel: card.game_category_label,
    subtype: card.subtype,
    name: card.display_name,
    gesture: card.gesture,
    hp: card.hp,
    attackX: card.attack_x,
    effect: card.effect,
    imageUrl: card.image_url,
  };
}
