// Hands out the tokens of the outside bots that play over the HTTP API (docs/deploying.md, "Outside
// bots"). Nothing over HTTP can make a token; this is the only way:
//
//   DATA_DIR=/data node build/tools/botToken.js create <name>    a new bot; its token is printed ONCE
//   DATA_DIR=/data node build/tools/botToken.js list             the bots, never a token
//   DATA_DIR=/data node build/tools/botToken.js disable <name>   its token stops working at once
//   DATA_DIR=/data node build/tools/botToken.js enable <name>
//   DATA_DIR=/data node build/tools/botToken.js rotate <name>    a new token; the old one stops
//
// Run where the data lives (fly ssh console on the machine). A running server reads bots.json on
// every call, so a disabled or rotated token is refused from the next request, with no restart.
import { BotError, BotStore, botsFile } from "../api/bots";

const USAGE = [
  "usage: node build/tools/botToken.js create <name>",
  "       node build/tools/botToken.js list",
  "       node build/tools/botToken.js disable <name>",
  "       node build/tools/botToken.js enable <name>",
  "       node build/tools/botToken.js rotate <name>",
].join("\n");

function shown(name: string, token: string, what: string) {
  console.log(`${what} the outside bot ${name}.`);
  console.log("");
  console.log("  Token, shown this once (only its hash is kept); give it to the bot:");
  console.log(`  ${token}`);
  console.log("");
  console.log("  The bot sends it as   Authorization: Bearer <token>   to /api/v1 (docs: API.md).");
}

function main(argv: string[]): number {
  const [command, name, ...rest] = argv;
  const expected = command === "list" ? 0 : ["create", "disable", "enable", "rotate"].includes(command ?? "") ? 1 : -1;
  if (expected === -1 || argv.length - 1 !== expected || rest.length > 0) {
    console.error(USAGE);
    return 2;
  }
  const store = new BotStore();
  try {
    switch (command) {
      case "list": {
        const bots = store.list();
        if (bots.length === 0) console.log(`No bots yet (${botsFile()}).`);
        for (const b of bots) console.log(`${b.name.padEnd(22)}${(b.enabled ? "enabled" : "disabled").padEnd(10)}created ${b.createdAt}`);
        return 0;
      }
      case "create": {
        const { bot, token } = store.create(name);
        shown(bot.name, token, "Created");
        return 0;
      }
      case "rotate": {
        const { bot, token } = store.rotate(name);
        shown(bot.name, token, "New token for");
        return 0;
      }
      default: {
        const bot = store.setEnabled(name, command === "enable");
        console.log(`${bot.name} is ${bot.enabled ? "enabled" : "disabled"}.`);
        return 0;
      }
    }
  } catch (err) {
    console.error(err instanceof BotError ? err.message : `Failed: ${err instanceof Error ? err.message : err}`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2)); // not process.exit: a pipe may still hold what was printed
