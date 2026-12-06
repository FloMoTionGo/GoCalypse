// Shared set-up for the outside-bot room tests (tasks/2026-12-01_bot-api): a private
// correspondence table with people at it, and a bot that sits down over "HTTP" (the room's
// seatOutside), which is how the API's join arrives at the room.
import crypto from "crypto";
import { BoardEffect } from "../state/GoState";
import { FakeClient, makeRoom, seatHumans } from "./room.testkit";

/** Unique per run, so keys of earlier tests (rooms stay indexed for the process) never meet. */
export const uid = (name: string) => `${name}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** A bot's id as bots.json makes it. */
export const newBotId = () => crypto.randomBytes(16).toString("hex");

/** The seat colour that is not `color` and plays on the other side of it in turn order. */
export const rival = (color: number) => (color % 4) + 1;

export const botOf = (name = "ClaudeGoing") => ({ id: newBotId(), name });

/** People at a private correspondence table, with the keys their browsers would keep. */
export function peopleAt(room: any, ids: string[]): { clients: FakeClient[]; keys: Record<string, string> } {
  const keys = Object.fromEntries(ids.map((id) => [id, uid(id)]));
  return { clients: seatHumans(room, ids, keys), keys };
}

/**
 * A private 9x9 (pure Go) correspondence table with `humans` people (three by default, a started
 * game once the bot has sat down) and one outside bot, ClaudeGoing.
 */
export function outsideTable(opts: { humans?: number; size?: number } = {}) {
  const room = makeRoom({ roomName: "go_corr", private: true, size: opts.size ?? 9 });
  const { clients, keys } = peopleAt(room, ["a", "b", "c"].slice(0, opts.humans ?? 3));
  const bot = botOf();
  const refused = room.seatOutside(bot);
  const seat = room.outsideSeatFor(bot.id);
  return { room, clients, keys, bot, seat, refused };
}

/** Hands the turn to this seat, as the turn order would at some point. */
export function giveTurn(room: any, seat: any) {
  room.state.turnIndex = room.state.players.indexOf(seat);
}

/** A timed marker on the board, as an item would leave it, for this many more turns. */
export function effect(room: any, kind: string, x: number, y: number, owner: number, turns: number) {
  const e = new BoardEffect();
  Object.assign(e, { kind, x, y, owner, until: room.state.turnCount + turns });
  room.state.effects.push(e);
}
