import express from "express";
import { matchMaker } from "colyseus";
import { CORRESPONDENCE_ROOM, CORRESPONDENCE_TABLES_MAX, correspondenceTables, gamesForOutsideBot, GoRoom, outsideOpenRefusal } from "../rooms/GoRoom";
import { botTableSettings } from "../rooms/tables";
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
  async open(bot, options) {
    // The limits first, so a bot over them makes no room only to throw it away.
    const refused = outsideOpenRefusal(bot.id);
    if (refused) return refused;
    if (correspondenceTables() >= CORRESPONDENCE_TABLES_MAX) {
      return { code: "river_full", message: "The river holds as many correspondence tables as it can right now. Try again later." };
    }
    // The size and scoring are named outright, as the lobby's quick join names them, so that a visitor's
    // "Play by correspondence" at the same board and scoring finds this table. What the bot left out is drawn.
    const listing = await matchMaker.createRoom(CORRESPONDENCE_ROOM, botTableSettings(options));
    const room = matchMaker.getLocalRoomById(listing.roomId);
    if (!(room instanceof GoRoom)) throw new Error(`the table ${listing.roomId} that was just opened is not a GoRoom`);
    const failed = room.seatOutsideHost(bot, { bots: options.bots });
    if (failed) {
      await room.disconnect(); // an empty table is nobody's
      return failed;
    }
    return room;
  },
};

export function liveBotApi(addressOf: (req: express.Request) => string): express.Router {
  return botApi({ store: botStore(), limiter: new BotLimiter(), failures: new AuthFailures(), rooms: liveRooms, addressOf });
}
