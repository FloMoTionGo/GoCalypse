# GoCalypse rules

Every rule, item and bot. The game's own *How to play* covers the same ground
with pictures. [Back to the README](../README.md)

## Stones and colours

**Four stones:** black, white, gray and transparent. Black and white are
solid, gray is solid slate, and transparent is an ink ring with a glint and
nothing inside, so the board and its grid lines show through it. Each player
holds two of them, one of black/white and one of gray/transparent. The player
boxes beside the board show both at full board size with their names.

Not standard Go rules — this is a free-for-all variant with four kinds of
stone (black, white, gray and transparent), and powerups bought at a
Night Market with fireflies earned in play (see below). Guests get a random
display name if not registered.

Each player holds one of four combos of two colours, so every colour is held
by two players. The combos
are dealt at random each game (never twice in one room), and turns go in
combo order, so black and white alternate and whoever gets combo 1 starts:

| Combo | Left click | Right click |
|-------|------------|-------------|
| 1     | black      | gray        |
| 2     | white      | gray        |
| 3     | black      | transparent |
| 4     | white      | transparent |

But a stone shows only one colour — each move, the player picks which:

- **Left click** — a stone of their **first colour**, black or white (the
  code calls it the **base** axis or view).
- **Right click** — a stone of their **second colour**, gray or transparent
  (**pattern** in the code).

The four colours share one board, and **every colour is its own side**.
Stones of one colour merge into one group whoever placed them — a black
stone from player 1 and a black stone from player 3 stand together. Any two
different colours are rivals, **a player's own two included**: your black
and your gray do not merge and can capture each other. The only wall is
driftwood: it belongs to no one and can't be captured.

**Liberties are liberties, whoever fills them.** The colour of a stone
decides who it *merges* with and who it can be captured *with* — not who
can suffocate it. A stone of any colour kills a group of any other colour
by taking its last free point; a wall of white stones kills a gray group
as well as a black one. The one exception is the group the new stone
joins: that isn't a capture but suicide, checked on the colour the stone
shows. See `server/src/rules/goRules.test.ts` for the exact
mechanics.

## Ko

No move may **bring back a board position that has stood before** (positional
superko). Plain ko is not enough with four seats: a capture can be answered two
or three stones later by someone else, and the same board comes round again. Only the
stones count, not whose turn it is. A refused move says so (`rules/ko.ts`,
checked in `GoRoom.applyMove`); bots never offer such a move. Positions are not
part of a saved snapshot, so after a server restart the rule remembers from the
restored board on.

Superko alone still lets a ko go round the table: the seats in between put
stones down elsewhere, so the retake is never quite a repeat. So **a ko is held
for a full round**: once a single stone is taken by a lone stone left on one
liberty, nobody may take that stone straight back until the player who took it
has moved again, which gives them the turn to fill the ko. Bots price the same
thing: a capture that leaves their stone in atari counts as a self-atari, unless
it is a held ko they can fill.

## Ending the game & scoring

On your turn you can **pass** (the *Pass* button in the header) instead of
placing a stone. When **all four players pass in a row** the game ends; a stone
or an item played in between starts the count again.

The board is then counted the **Japanese way — territory only**, once over the
whole board:

- **a stone is worth nothing in itself**, only the ground it surrounds,
- every **empty** point whose empty region touches stones of only one colour
  counts one point for that colour.

Ground walled in by two colours is no one's, even when one player holds both.
Driftwood counts for no one and doesn't spoil a region for
anyone, like the edge of the board. A twin stone (Twin Wick) shows both its
owner's colours, so it fits a wall of either. Nothing is removed as dead first, since
nobody is there to agree what is dead: **capture what should go before you
pass**, or it lives and keeps its ground. Stones standing on a burning point
still wall a region in.

On top of its colours' territory each player counts its own **prisoners**: the
stones *it* captured over the match, each on the total of the colour of the
stone that took it (a left-click stone books on your first colour, a
right-click stone on your second, a twin on the first). Territory belongs to a colour,
so the two seats holding it share it; prisoners belong to whoever played the
capturing move, the same way fireflies do — so take the capture rather than
leave it to the ally who shares your colour. Stones the storm burns or a river
creature takes are not prisoners: their owner is already paid consolation
fireflies, and nobody surrounded them. Nor are stones you **smother**: a captured stone of a colour
you hold, your own or your colour-partner's, leaves the
board and still pays the capture fireflies, but scores no prisoner; Results shows
how many each player smothered.

**Never more prisoners than territory:** on each colour, prisoners count only up
to the territory that colour holds. With 4 points of ground and 9 stones
taken with a colour, 4 of them count; with no ground, none do. A colour is
worth at most twice its ground, so fighting pays only as far as you also hold
land (`countedPrisoners` in `rules/endgame.ts`).

That gives every player two totals, territory + counted prisoners on each of its two
colours. **A player's final score is the lower of the two; the higher one only
breaks ties.** Players level on both numbers share a place. The welcome screen
explains this too, and a *Results* window opens when the game ends, showing each
colour as its total over `territory + captured` (`4 territory + 4 of 9 captured`
when some prisoners did not count). The room and bot self-play count a finished
board with one function, `countGame` in `rules/endgame.ts`.

## Scoring modes

A table picks how it counts on the lobby board (GC, JP, CN), default GoCalypse. Every mode
counts per colour, the lower of your two totals is your score and the higher breaks ties.
**GoCalypse**: territory plus your prisoners, never more prisoners than
territory; whatever stands is alive. **Japanese**: territory plus your
prisoners, never more prisoners than territory, as GoCalypse; only on 9x9 does
every prisoner count. **Chinese**: territory plus that colour's stones on the board, no prisoners. Japanese
and Chinese take dead groups off first (`server/src/rules/deadStones.ts`). Life and
death are read across **all four colours** at once: an eye is
an empty region walled only by the group's own stones (and driftwood), so stones of
another colour make no eyes for it, and a stone dies in the
ground of any colour that lives there, or between two such colours (a black stone inside transparent's ground
goes like one inside white's). A group goes when it has too few eyes, lies in
ground no wider than a settled one, and is nearer to living stones of other
colours than to living stones of its own. A group with no eye and two liberties
or fewer is judged first, beside the other weak groups, so that two weak groups
side by side do not save each other. A stone cut off from its living group goes
too: one that touches none of the group's eyes and touches a living rival, when
no empty point joins it to the rest and it has two liberties or fewer, or one
point joins it and it is on its last liberty. When in doubt, a group stands. On a
Japanese table each dead stone goes to every colour around it. Each colour's dead
stones, counted over the whole board, are then split evenly between the players
who hold that colour (two at a full table), rounded down: 5 dead stones for
black give 2 each. A player who holds a colour the dead stone shows takes no
part of it, and the other holder still gets only half. A stone that died between
two colours goes to both. Captures made during the game are never split. On a
Chinese table dead stones count for nothing and their ground opens up.

A 9x9 table starts on Japanese scoring: picking 9x9 on the lobby board picks
Japanese with it. On so small a board one of the four colours is usually taken
off, and the prisoner cap then leaves its two players on nothing: that is why
a 9x9 Japanese table counts every prisoner, with no cap.
GoCalypse can still be picked for it, and a scoring picked by hand is kept when
the board changes.

## How bots play it out

Bots play the board out and then stop. A move is worth a turn when it takes
stones that still count under the cap, or saves stones, when it raises the bot's score (the lower of its two totals), or
when it is simply still open or contested ground. That last one is what fills
every dame: a bot keeps playing to the very end rather than passing on a board
that still has something on it.

What it won't do is spend a turn on **settled territory** — a small region
walled in by a single colour. Its own, because under this count filling your own
ground just hands the point back; anyone else's, because a stone dropped into a
surrounded region is a gift, and a prisoner for them on top.

"Small" is doing real work there. By the letter of the rule a single stone on an
empty board walls in every point it faces, so a bot reading the count literally
believes the game is already decided and passes on move two. A region only
counts as territory once it is no bigger than two rows (`isSettled` in
`rules/endgame.ts`). It's the one number in the endgame not derived from the
rules — nothing in the scoring depends on it, only a bot's decision to stop.

And whatever is still legal, a bot that comes to a table where every other seat
has passed in a row **passes too**, so the game ends there — the drifter, the
fallback that keeps a stalled table moving, included (`everyoneElsePassed` in
`bots/index.ts`).

## Fireflies & the Night Market

Placing a stone earns **3 fireflies**, capturing earns **5 per stone**, and
losing a stone to a lightning fire or a river creature pays you **3** as
consolation. The **Night Market** opens for everyone at the **start of round 6**.
Buying never takes your turn; using an item does. Items that fail (bad
target) aren't used up.

Items come in three **tiers**, and the market stocks **six per match: 3 of
tier 1, 2 of tier 2 and 1 of tier 3**, drawn fresh each match, and beside them
the **Bait**'s stall, there every match (the answer to the river creatures,
below). The market is one per room, so every player and bot at the table shops
from the same stalls. **No item takes another player's stones off the board**:
the game stays cozy, and the only things that lift a stone are a capture by the
rules, the storm's fire and the river creatures. Your **hand holds five
cards**; a purchase past that is refused with a notice. The hand is a row of
portrait cards under the board: a bought item flies in from its stall as a
card, and on your turn you pick a card to use it.

Some items are **free**: they don't take your turn, you still move afterwards.
Prices grow with the tier: tier 1 costs 25-40, tier 2 45-80, tier 3 130-400. (Within a tier the tables below read in the order the stall shows them, cheap to dear.)

**Tier 1**

| Item | Price | Effect |
|---|---|---|
| Firefly Jar | 25 | Free. Your captures earn double fireflies for the rest of this turn and your next 3. |
| Seedling | 30 | Plant a seed on an empty point; it grows into your stone after 3 rounds, as a seed, a sprout and a sapling. In its first round anyone's stone tramples it; after that only you may play there. Left click plants a solid seed, right click a gray or transparent one (Esc cancels). |
| Mist | 30 | Free. Your next stone is hidden in a mist until the end of the round: the others can't see which of your two colours it is. (The server doesn't send the others that stone at all, only you get it.) |
| Bait | 30 | Free, and on sale every match. Toss it onto an edge point: the river crab or spirit nearer to it along the edge walks over and takes its stones from there when its timer runs out. Only defensive: refused (and kept) when the new reach holds another player's stone, with no creature out, or on the point it already faces. |
| Fog | 35 | Rolls a fog over a 3x3 area for 2 rounds: stones inside can't be captured or removed (like a ward over the whole area), and nobody can see them, the caster and the stones' owners included, and the move recall strip leaves them out too (the server sends nobody the stones under it). No stone can be placed inside it (moves, Ferry, Skiff, Echo Chime and growing seeds are all refused there). |
| Driftwood | 30 | Drop a log on an empty point with at least one empty point beside it: a wall that no one owns or can capture, and that counts as no one's border. Floats away after 3 rounds. Can't take a group's last liberty. |
| Lily Pad | 40 | Reserves an empty point for 3 rounds: only you may play there. |

**Tier 2**

| Item | Price | Effect |
|---|---|---|
| Kite | 45 | Free. Fly it over an enemy stone: only you see what its player is holding and how many fireflies they have. |
| Ferry | 50 | Move one of your stones one step to an empty point beside it (pick the stone, then the point). Captures are judged as if you had played it there. |
| Skiff | 65 | Send one of your stones gliding along its row or column to an empty point, as far as the way is clear (pick the stone, then the point). |
| Lantern Ward | 60 | One of your groups can't be captured or removed until the end of your next turn. If it has no liberties when the ward lapses, it's removed. |
| Twin Wick | 70 | Free. Your next stone is **both** of your colours at once: it joins your groups of both colours, but is lost if either of them runs out of liberties. Can't be turned over. |
| Turn the Lantern | 80 | Turns one of your stones to your other colour (black/white <-> gray/transparent); captures are judged with its new colour, and a former group-mate left with no liberties is captured too. Refused only if the flipped stone itself would have none. |

A stone the Ferry, the Skiff or the 川 haiku moves **crosses the board on a
raft**: it never vanishes and reappears, which used to read as a stone killed by
its own colour. A raft slides out under it, the ferryman's lantern lights, the
raft sails from the old point to the new with a wake of foam behind it, and the
stone settles with a ripple as the raft sinks away. The event line names the
crossing and what it took, `Ko used Ferry, moving a stone from (9, 7) to (9, 6),
captured 1`, and so does the event log (see *Reading the board*).

**Tier 3**

| Item | Price | Effect |
|---|---|---|
| Echo Chime | 160 | Place a stone, and the chime places another for you on the opposite side of the centre point, if that point is free and legal. |
| Stepping Stones | 200 | Free. Place two stones this turn: your next move doesn't end your turn. |

The bots don't use the new items yet: they shop from their own lists, which only
name the older ones, so they simply skip what isn't on sale.

## The Kata (型)

Every player starts with an empty **Kata** (型, "a set form"; it was called the
Stone Card, and is still `stone_card` on the wire and in saved games) in their hand, taking one of
its five places: a 3x3 go board. The mouse buttons are fixed: **left click**
puts your solid stone on a point, **right click** your gray or transparent one;
hovering an empty point shows both, see-through and split down the middle. The
**first stone is free**, the next costs **100**, each one after it **25 more**
(100, 125 … 275; 1,500 for all nine). Clicking a stone with **its own button**
again **takes it off** (no refund: the next stone then costs what that one did);
the **other button switches** it to your other stone for free. None of this takes
your turn, and it works while others move too. The card is small in the hand,
so hovering it shows a **400% copy** standing on it that you can click just the
same. While you can pay for the next stone the card glows, with *UPGRADABLE*
under it.

Playing the card takes your turn: pick it, and a see-through copy of its stones
follows the pointer over the board (never rotated). The point you click takes
the centre stone. The stones then land centre first, then the ring clockwise
from its top-left, each like a stone of its own: captures count and pay. A stone
that cannot land yet is **tried again** after the others, for as long as any of
them still lands, so the card works as one play: two stones that fill a group's
last two liberties take it, whichever of them is the centre. A stone whose point
is still taken then, or burning, fogged, under someone else's lily pad, off
the board or without liberties is simply **not placed**, and whatever stands
there is left alone. A card that would land nothing, or bring back an earlier
board (ko), or an empty card, is refused and kept. Everyone can see everyone's card beside their
name. Every bot takes the free first stone; after that bots add only their solid
stone, on a random point, as their purse habits allow (Honte pays for the second
stone only; Atsumi keeps as much again in reserve), up to **5 stones of 9**
(a full 3x3 block is a clump, not a shape). No bot plays a card of one stone. They
play the card once it has those 5, or if it pays for no more (Honte plays its two),
or once the table starts passing, and always only where it beats their best stone. A card still growing is played
early from **2 stones** on, when the shape earns it: all its stones land, and
landing together they are worth more to the bot than the same stones are one by
one (two stones that fill a group's last two liberties at once, say)
(`rules/stoneCard.ts`, `bots/card.ts`).

## Thunderstorms

Every **20 turns** the room rolls a **D20** out of sight and adds **1 for
every calm roll** since the last storm. At **20 or more** a storm breaks: the
night darkens, rain sweeps the board for about ten seconds, and
**up to three bolts** (six on 19×19, eleven on 25×25) come down on random points (never on a warded point or
one already alight). Whatever stands there catches fire and **burns away
three rounds later** — its owner gets the usual 3-firefly consolation — and
**nobody may play on a burning point** until the fire goes out. Fires don't
take liberties: a burning point counts as empty for the purposes of staying
alive, it just can't be filled.

The chance of a storm at each roll starts at **5%** and grows **5% with every
calm roll**, then starts over after a storm. The **sky over the far bank** is
the forecast: it clouds over and darkens as the odds climb, and its name stands
beside the moon. The **garland** counts the turns, a lantern for each turn
between rolls, going out one by one until the next.

The storm also **lasts for its full 3 rounds**, not just the ten-second
cloudburst: behind it a much weaker copy of the same weather (a faint dusk,
thin cloud, sparse rain) hangs over the river and banks and eases out through
the last round; the board gets a lighter share of it. For the storm's full three
rounds **every player stone is drawn the same slate grey**, so nobody can see whose
is whose. The rules do not change: captures and suicide still run on the real
colours, and players have to remember what they cannot see. The grey comes in with the
cloudburst and eases out through the last round. It is driven by `GoState.storm.until` versus `GoState.turnCount`, so
a client joining mid-storm sees it too (`stormLinger` in `web/pixelScene.js`).
Nothing else gives the colours away while it lasts: stones still moving (placed,
flipped, captured, carried on a raft, blown or burnt away) are grey too, the boards you step back
to with the recall arrows are grey, the owner marks on wards, lily pads and seeds
are hidden, and an item that targets your own stone no longer marks your stones
with embers -- you pick yours from memory. The server keeps this too: while the
grey lasts it sends every client each player stone as one grey code, so the
colours aren't in the browser to be read.

`go_debug` rooms roll every **6** turns instead, so a storm can actually be
watched in a test session (`src/rules/storm.ts`, `GoDebugRoom`).

## The river crab and the river spirit

Once the Night Market is open for the whole table (turn 20 at four seats), the
room rolls a **D6 every 5 turns**. On a **5 or 6** a creature climbs out of the
river onto the board's wooden frame, in front of a random edge point (any of
the 52, on all four sides): the **river crab** two times in three, the **river
spirit** one time in three. At most one of each is out at a time: a roll for
one already out brings nothing, and a second creature only comes up where its
reach doesn't touch the first one's. A 1 to 4 brings nothing, and the next roll
has the same odds (no build-up, unlike the storm).

Its **reach** is three points of the outer ring: the one it faces and that
point's two neighbours along the ring (turning the corner at a corner), ringed
with turning dots. A **timer over its head** counts down **3 rounds** (12 turns
at four seats). When it runs out the creature acts and goes back into the water:
the **crab pinches one** stone in its reach, picked at random; the **spirit
steals every one**. Warded and fogged stones are safe, it can't see a stone
under a mist, and driftwood isn't a stone. Owners get the usual 3-firefly
consolation per stone, and nobody gets a prisoner. A **Bait** tossed onto an
edge point lures the nearer creature there, its timer unchanged. The crab can be lured onto
anyone's stones, the spirit only away from other players'; a game that ends while one is out sends it back.

The scene animates each one climbing out of the water onto the frame, idling
there (the crab snapping its claws and shuffling, the spirit bobbing with its
wisps swaying), taking its stones (the crab's claw, the spirit's tendrils of
mist), walking along the frame to a Bait and catching it, and going back into
the water. Bots buy a Bait when a creature has one of their stones in reach,
lure it away to a clear edge point when its timer runs out before their next
turn, and rank points in a reach a capture lower.

`go_debug` rooms roll the river's D6 every **2** turns instead
(`src/rules/river.ts`, `GoDebugRoom`). `GoState.river` carries the last roll,
what it brought (`came`) and both creatures: where each faces, its reach, the
turn its timer runs out (`by`), and as it leaves the stones it took and whether
it was fed.

## Board sizes and haiku

The lobby board's Size line, two under Start, picks a 9×9,
13×13 (the default), 19×19 or 25×25 table; Quick join only finds tables of that
size. A 9×9 table is pure Go: no Night Market, Kata, haiku, river creatures or
storm. Every other match lays three haiku (月 moon, 川 river, 木 tree) line by line on the
least played points; a stone on a line collects it, the haiku's card comes to
the hand and levels up with each line, and is played once at its level (see
*How to play*, Haiku). Each power is a Night Market item's, and the market stocks
only some items a night: with the pointer on a haiku card, a small box beside
its enlarged copy shows that item (月 the Lantern Ward, 川 the Ferry at level 1
and the Skiff after, 木 the Seedling) and whether a boat sells it tonight.

Every point of the lobby board wears its own stone, one of the 16 two-look combinations (black, white, gray and transparent, left | right, in both orders), drawn fresh at each page load from the centre point outwards: a stone that shares a colour with the one it grew from is 50 % more likely, and no two alike sit side by side or above each other. An empty point shows its stone as the game's hover stone; a placed stone shows nothing on hover. The board is 7 × 7: the six bots' columns, three on each side of a free middle one, and Start on the centre point, with the scoring modes and the sizes mirrored round the centre column under it. The middle column's seat points, the points beside Start and the last row are free: stones played there change nothing.

## Reading the board

Anything that doesn't last shows a small **timer**: the rounds it has left (a
lily pad, driftwood, a ward or a fire; a ward covers a whole group, but only
its first stone carries the tag). It turns amber in the last round. A lily pad
or ward also carries its **owner's mark**, their two stones side by side, so you
can see whose it is. In the scene a little **boat** drifts along the river with
a sign showing the round being played ("R3", one round = every seat has moved once): scenery on its own clock, there
only for orientation.

The line under the board says what just happened (`Seme played (9, 5), captured
1`). The **event log** keeps the last ten of those lines: open it with the LOG
plank in the header, by clicking the line itself, or with the L key; Esc or its
x closes it. Each entry carries the round it happened in ("R19"), the newest
first. Like the move recall strip it lives in the browser, so it starts afresh
when the page is reloaded.

## Playing with bots

Bots can be brought along from the **home screen** (a *Play with bots* menu
above the Join button; bringing bots starts a table of your own instead of
matching you with strangers), or added while a room is still waiting for its
fourth player: the welcome screen (it opens by itself on a first visit;
**Add bots** in the header reopens it) has the same menu. Pick up to **three of
each kind**, but **no more than three bots in all** (the server enforces this
too). Two of a kind are numbered ("Honte", "Honte 2"). The lanterns beside each
name show how much of the Night Market it uses.

A live table opened from the page has a **host**: the first person to sit down
(when they leave, the next one to have sat down). The fourth seat does not start
the game. The host presses **Start** in the header once all four seats are taken,
people and bots alike; until then a guest reads "Waiting for <host> to start" under
the hand. A correspondence table and the debug table have no host: they start as
soon as the fourth seat fills.

While the table waits, the **TABLE** plank in the header opens the **waiting room**
for everyone at it: the board and scoring, and one row per seat in turn order (seat 1
moves first; each later seat starts with 5 more fireflies). Only the host changes
anything there:

- **Seats**: move a seat up or down the turn order (onto a free seat, or swapping
  with whoever sits there), change a bot's kind in its row, or send a bot away
  (its seat is free again for a person). The host seats bots; the usual three-bot
  limit holds.
- **Board and scoring**: pick 9×9, 13×13, 19×19 or 25×25 and GoCalypse, Japanese
  or Chinese scoring. Picking 9×9 from GoCalypse scoring picks Japanese with it (on
  so small a board the cap leaves players on nothing). The table is then the table
  a fresh one of that size would have been: pure Go on 9×9, with the night's stalls,
  storm, river and Kata back on the others. Quick join and the home screen list it
  by its new size and scoring, so a "?" table turns into the size picked.
- **Start** once all four seats hold someone.

Every bot move takes the same **ten seconds**, whichever bot and whichever turn, so
the game can be followed: with three bots at a table that is about half a minute
between your turns. There is no sign that a bot is "thinking". A bot that takes over
a seat from someone who left waits the same ten seconds. (The debug table's bots stay
quick, at 0.7 to 1.4 seconds, and a test server sets the wait with `BOT_THINK_MS`.)

The ten seconds have a **switch**: under the Bots row of "This table" (the box at the
top of How to play), the table's **creator** (the first person seated, who also kicks
bots) picks **Instant** or **10 s**, in any game that is not finished. At Instant every
server bot plays the moment its turn comes, whatever `BOT_THINK_MS` or the debug table
say; a bot that is waiting when the switch is flipped answers at once, or waits its
ten seconds anew. The pace is `GoState.botPace` (`"think"` or `"instant"`, `"think"`
for an older snapshot), it is saved with the table, everyone at the table reads it in
the Bots row ("instant moves" or "10 seconds a move"), and anyone else who sends
`setBotPace` is told only the creator sets it. The box itself stands in three groups:
the game (board, scoring, prisoners), the table (play, open to, bots) and the night
(Night Market, storm, river, hand).

| Bot | Plays | Night Market |
|---|---|---|
| Honte | Pure Go: stones only | Never buys, never uses an item |
| Atsumi | Careful builder: keeps its stones together, fights only for something real | Few: spends slowly and keeps a reserve |
| Moyo | Pattern fighter: reaches for its gray or transparent stones first, builds with walls | Some |
| Seme | A fighter that goes looking for contact | Some: buys a trick when it pays |
| Tenuki | Item player: plays the market as much as the board | Many: logs, lily pads, seeds, the odd chime |
| Ko | Market shark | Max: spends turns on items whenever one can do anything, and shops down the whole list |

Every bot except Honte may buy any of the fifteen items, whatever the night stocks.
What tells them apart is the order they reach for first (the lists above are each
one's own taste, and the rest of the market follows them) and how readily they
spend a turn on an item at all: Atsumi rarely, and with a reserve in hand, Ko
whenever one can do anything. Honte never buys.

Bots are strictly opt-in: nobody is ever seated at a table that didn't ask for
one. The one other time a bot plays is a seat whose player never came back
within the 60 s grace period, so the table doesn't stall. A table with no
humans left closes itself.

**Kicking bots.** The table's creator, the first person seated, has a *Kick* button on every bot's plate, the
server's bots and an outside one (ClaudeGoing) alike. While the table waits, the seat is simply free again. Once
the game has started the button stays for the first rounds only:

| Board | 9×9 | 13×13 | 14×14 to 18×18 | 19×19 | 25×25 |
|---|---|---|---|---|---|
| Rounds | 1 | 3 | 4 | 5 | 9 |

The kicked bot's seat stays in the turn order as an **open seat**, with its colour, stones, prisoners and items.
The table shows on the home screen again (a private table is reached by its invitation link, as before), and the
next person to sit down takes the seat over. When its turn comes first, the game waits there.

They are not AI in the machine-learning sense: nothing is trained and nothing
learns. Each is a hand-written scorer over the board (capture, saving stones,
ataris, cuts, shape, ground) with different weights, taken from GoSequencer's classic
player, whose list of things to look at comes from Leela, Gian-Carlo
Pascutto's Go engine (https://github.com/gcp/Leela, MIT). No Leela source or
data is copied, and its search and neural networks are left out.

All six also read ahead. Before each stone a bot takes its best four moves,
plays each of them out a few hundred times with random stones for every seat,
and keeps the move after which it stands best against its strongest rival. That
is hand-written rules and dice, with nothing trained. Which moves it reads, what
it buys and when it spends a turn on an item instead is still each bot's own. The
bot that keeps a seat whose player never came back reads too.

The bots build rather than brawl. A capture is paid only for the stones that
still fit under the prisoner cap, judged against the ground the bot can expect
to hold in that colour. A rival, to a bot, is any stone showing no colour it
holds. Every move is paid for the ground it claims: a rough
estimate walks all four colours at once and gives each empty point to the
colour whose stones are nearest, within three steps (`estimateArea` in
`bots/scoring.ts`), capped at 10 points a move; a point equally near two
colours, the bot's own two included, is no one's. A second weight, `ground`,
pays for real one-colour ground a move walls in and charges for ground it
spoils, so a bot does not wall its black ground with its gray. Bots lean to
the lower of their two totals, since that is their score. A stone that leaves its group on two liberties is penalised:
three seats move before its owner does again, and any stone fills a liberty.
In 280 self-play matches on 13x13 this cut the stones captured per match from
120 to about 57, ko retakes from 22 to 4, and raised the territory held at the
end by about 6%.

## Replays

Every game of 50 turns or more is saved by the server when it ends, with no action needed from
anyone: played to the end, or abandoned after that many turns (everyone
left). **Replays** on the home screen lists them, newest first, with who
finished where. From / To dates (or *Today*, *7 days*, *30 days*, *All*)
narrow the list to the days the games ended. Pick one to play it back:
step with the buttons or the arrow keys, jump with Home / End or the slider,
or press Play (Space). A replay shows the whole board, fog and mist included,
so a game appears there only once it is over.

Finished games stay on the server with the names at the table, the newest
500 (`HISTORY_MAX`); the Replays dialog and the welcome screen say so.
