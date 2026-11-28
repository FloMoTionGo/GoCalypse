# Benching the bots

Answers three questions about a bot change in one run: is it stronger, what
does it cost per turn, and does it churn kos. It plays whole matches between
four bots with no room and no market, the way `src/bots/selfplay.ts` does.

**Nothing here ships and nothing here learns.** It runs on a developer's
machine and prints tables.

```sh
npm run build        # the bench plays the compiled server

# four bots, every seat rotation
node tools/bench/bench.js --lineup careful,balanced,items,pattern --matches 200

# one bot from this build against the same bot from an older build, same seeds
node tools/bench/bench.js --candidate pure --against careful,balanced,items --base ../some/older/build

# a changed weight, or a new way of choosing, against the plain bot of this build
node tools/bench/bench.js --candidate pure --set axisBias=0 --against careful,balanced,items
node tools/bench/bench.js --candidate pure --brain ./my-brain.js --against careful,balanced,items
```

Bot ids are the recruit ids of `src/bots/styles.ts` (`pure`, `careful`,
`pattern`, `balanced`, `items`, `shark`) and `drifter`.

## The two modes

**`--lineup a,b,c,d`** seats the four bots in each of the four rotations, so
every bot sits in every seat. `--matches` is per rotation: 200 means 800 games. With
`--brain file.js` every seat chooses by that brain: a whole table of the new
idea, to compare with the same lineup and `--seed0` without it.

**`--candidate id --against a,b,c`** plays the candidate in each of the four
seats against the three others, and then replays **the same seed, seat and
field** with the reference in its place. The last lines of the output are the
paired difference, which is the number to quote: pairing cancels most of the
spread between games. `--matches` is per seat, twice over: 200 means 1600 games.

What the candidate is paired with:

| Given | Candidate | Reference and field |
|---|---|---|
| `--base <build dir>` | the bot from this build | the same bot, and the field, from the base build |
| `--set weight=n,...` | this build's bot with those weights changed | this build's plain bot |
| `--brain file.js` | this build's style, moves chosen by the brain | this build's plain bot |
| `--versus id` | as above | bot `id` in place of the candidate's own |

A brain is a module that exports `(build) => (view, style, rng) => action`,
where `build` holds the compiled `goRules`, `endgame`, `ko`, `bots`, `styles`
and `selfplay` modules and the action is what `chooseAction` returns. It is how
a spike tries a new idea without touching the server.

With `--base`, each seat is played by its own build's `chooseAction`; the rules
of the table (captures, ko, the count) are always this build's.

## Options

| Option | Default | |
|---|---|---|
| `--matches n` | 100 | per rotation, or per seat |
| `--size n` | 13 | |
| `--scoring mode` | `gocalypse` | or `japanese`, `chinese` |
| `--seed0 n` | 1000 | the first seed; every game takes the next one. A different `--seed0`, further apart than the number of games, is a disjoint block |
| `--workers n` | cores − 2, at most 12 | |
| `--low-priority` | | runs below normal priority, so a long run leaves the machine usable. With fewer `--workers` it also leaves cores free |
| `--build dir` | `../../build` | |
| `--out file.json` | | the summary as JSON |

## The columns

| Column | Meaning |
|---|---|
| score | the bot's final score, the lower of its two fronts |
| margin | its score less the mean of the other three at its table (the tuner's fitness) |
| win % | its share of first places; a shared first place is split |
| place | mean place, 1 to 4 |
| gap | the mean distance between its two fronts. Ground on the higher front is wasted |
| ms p50, p95 | time inside `chooseAction` per turn. With several workers it reads high: use `--workers 1` for a cost claim |
| ko retakes | per match: a capturing stone on a point a stone was lifted from within the last 8 turns, any seat. The same count every bot bench has used since the ko fix, so old numbers compare |
| unfinished | matches that hit the turn cap instead of ending on four passes. Should be 0 |
| contact | share of stones placed touching a stone that fights them on their front |

`+-` is one standard error. A difference under two of them is not a result.

## Reading it honestly

- **Always report ko retakes next to a score.** A pick that took only the best
  move once raised them from 15 to 40 a match while the scores looked fine.
- **One block is not evidence.** Repeat a result on two more disjoint blocks
  (`--seed0`) before believing it. `../tune/README.md` has the cautionary tale
  and the spread to expect.
- **No market here.** A match is stones only, so `itemBias` and `shopping` are
  not exercised: Tenuki and Ko are judged by their board weights alone.
- **Unchanged bots must come out identical.** A candidate from a build that
  did not change that bot, against `--base`, gives a paired difference of
  exactly 0.00. Anything else means the change leaked.

## How it stays true to the real match

The match loop in `bench.js` is `playMatch` written out again, so it can count
move by move and seat two builds at one table. Each worker replays its first
match and every 25th through the build's own `playMatch` and stops with an
error if the final boards differ. If that error appears after a change to
`selfplay.ts`, bring the loop in `bench.js` back in line with it.
