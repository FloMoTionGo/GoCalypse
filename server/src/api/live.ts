import express from "express";
import { matchMaker } from "colyseus";
import { gamesForOutsideBot, GoRoom } from "../rooms/GoRoom";
import { botStore } from "./bots";
import { AuthFailures, BotLimiter } from "./limiter";
import { botApi, RoomDirectory } from "./routes";

/**
 * The API on this server's own tables (index.ts mounts it at /api/v1): a handler finds the room in
 * this process, with no socket and no matchmaking, and calls the room's own outside-bot methods.
 */
export const liveRooms: RoomDirectory = {
  table(roomId) {
    try {
      const room = matchMaker.getLocalRoomById(roomId);
      return room instanceof GoRoom ? room : undefined;
    } catch {
      return undefined; // an id no room has
    }
  },
  gamesFor: (botId) => gamesForOutsideBot(botId).map((g) => g.room),
};

export function liveBotApi(addressOf: (req: express.Request) => string): express.Router {
  return botApi({ store: botStore(), limiter: new BotLimiter(), failures: new AuthFailures(), rooms: liveRooms, addressOf });
}
