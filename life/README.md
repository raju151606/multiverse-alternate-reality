# life: the shared life simulation core (M0, "Groundwork")

This folder is the part of the game that decides what is true: who is where, who holds what,
who knows what, who saw what, and what history has happened. The street views (`southpark/`,
`southpark-godot/`) will read from it and send it requests. They never change it directly.

It is plain JavaScript (ES modules) with no dependencies. It gives the same results in Node,
browsers, Bun and QuickJS, so every engine can host the same core.

## Run the tests

```
node --test life/test/
```

You need Node 20 or newer. No `npm install` is required. On Node 22 a folder argument is resolved
through `life/test/package.json`, which loads `life/run-tests.cjs`. `node --test life/test/*.test.mjs`
also works.

## What is in here

| Path | What it is |
|---|---|
| `schema/` | JSON Schemas (draft 2020-12) for every record, plus Action, Event, World (initial data) and Save |
| `src/world.mjs` | `createWorld(initialData, seed)`, `propose(world, action)`, `advance(world, minutes)`, `hash(world)` |
| `src/save.mjs` | `save`, `load`, `replay`, `branch` |
| `src/rules.mjs`, `src/rules-m0.mjs` | The rule engine and the M0 rules (data) |
| `src/actions.mjs` | Outcomes of the M0 verbs: `wait`, `move`, `pay`, `talk`, `take` |
| `src/history.mjs` | Scheduled historical events with preconditions |
| `src/rng.mjs`, `src/clock.mjs`, `src/ids.mjs`, `src/store.mjs`, `src/log.mjs`, `src/canon.mjs` | Building blocks |
| `src/validate.mjs` | A small JSON Schema checker (enough for our schemas) |
| `src/contract.mjs` | Runs a contract replay file |
| `fixtures/m0-tiny.json` | A tiny world: 5 fictional people, 3 places on South Park, 1 café, 1 historical event |
| `test/contract/m0-replay.json` | Seed, inputs and the expected hash. Every engine must reproduce it |

## How a change happens

Every change takes the same path:

1. **An action is proposed.** The player, a person, an institution or the wider world can propose one,
   or an AI adviser can propose one on their behalf (`by: { kind: 'adviser' }`). An action is plain data,
   for example `{ verb: 'pay', actor: 'person:ines-calder', to: 'org:oval-park-cafe', cents: 125 }`.
2. **The rules check it.** The rule for the verb lists its checks in order: is the actor present,
   free and able? Is the target here? Does the actor have the money, the knowledge or the authority?
   The first check that fails refuses the action, with a code and a plain reason.
3. **Legality is checked separately.** A law never refuses an action. Taking something without
   consent still happens. The event records which laws were broken, and the consequences follow.
4. **Fixed rules settle the outcome.** Chance comes only from the seeded random streams.
5. **An event is appended to the log**, naming its causes. Refused actions are logged too.
6. **People who saw it store memories.** For an unlawful take, each person present may notice.
   Those who notice remember it and share an evidence item. One of them may report it to the
   police, which adds a report event caused by the take.

`advance(world, minutes)` moves the clock. On the way it fires scheduled historical events whose
preconditions still hold. If a consequence broke a precondition (for example, the café's television
was stolen before the game was shown), the event does not fire. A `history-broken` event names
the event that caused this, and the timeline counts as diverged from that point. Everything the sim
generates after it is marked `alternate`.

Actions take game time. The actor is busy until the action ends, but the clock moves only through
`advance()`. This lets several people act in the same minute.

## Facts and where they come from

Every record and event has a `provenance`:

- `verified`: checked against a source. It must cite a `src:` record, which may still say `status: "todo"`.
- `fiction`: plausible and authored by us.
- `generated`: made by the simulation (or, later, by an AI).
- `alternate`: made after this timeline diverged from history.

## Saving, loading and branching

The log is the save. A save holds the seed, the initial data (including its rules), every event,
and a snapshot of the state every 25 inputs. Each save has a schema version.

- **Load** takes the last snapshot and replays the inputs after it. It checks that every regenerated
  event matches the saved one, and throws an error if any differs.
- **Branch** starts a new timeline from any event and shares the history before it. An action and
  its consequences count as one step, so a branch keeps the whole step. The parent is not changed.
- **AI answers** (from later milestones) will be stored inside the action that used them
  (`ai: { model, answer }`). Replays then never call an AI. The core runs fully without AI.

## Determinism rules for contributors

The same seed and the same inputs must give the same hash in every engine. To keep it that way:

- **Integers only.** Time is whole minutes since 2000-01-01 00:00 Pacific. Money is whole cents.
  Chances are integer fractions such as `[1, 2]`. `canonicalJSON` throws an error on fractions.
- **No `Math.random`.** Use `nextInt` or `chance` from `rng.mjs` with a named stream. Use a new
  stream name for a new system, so that it does not shift existing results.
- **No `Date`**, no wall clock and no time zones. Use `clock.mjs`.
- **Never depend on iteration order.** Use `list()` from `store.mjs` (sorted by id), or sort with
  `compareStrings`. Do not use `localeCompare`, because it differs between engines.
- **Keep state as plain JSON data**: objects, arrays, strings, integers, booleans and null. Do not
  store `Map`, `Set`, `undefined`, functions or class instances in the state. Use `clone()`, not
  `structuredClone` (QuickJS lacks it).
- **Avoid APIs some engines lack**, such as `TextEncoder`, `structuredClone` and `Intl`.
- **Every state change goes through `propose()` or `advance()`.** Views read state with
  `view.get` and `view.list`.
- **If you change behaviour on purpose,** regenerate the expected values in
  `test/contract/m0-replay.json` and say why in `phase2/DECISIONS.md`. If the hash changes and you
  did not mean it to, there is a bug.

## Not in M0

This milestone has no daily routines, no offers or contracts in action (their schemas exist), no
enforcement beyond the report, no AI, and no connection to the 3D views.

## Slice 1: the café lease (rule set `life-1`)

`scenarios/cafe-lease.json` is the first playable slice (phase2/slice1-cafe/DESIGN.md): Luis Delgado, his
mother's café, the lease renewal, Pixelvault's bid, the Errandly job, Celia, Frank and the rest. It is data
only. A world with `"ruleset": "life-1"` gets the M0 rules plus the life verbs (`rules-life.mjs`,
`life-actions.mjs`, `life-checks.mjs`), and `"systems"` turns on the general systems that run every
5 game minutes (`systems.mjs`): mail, routines, bodies, business, offers, minds. People act through
`enact()`, the same pipeline as the player, so a save is still just the inputs.

| Module | What it does |
|---|---|
| `calendar.mjs` | weekdays, opening hours, time and money text |
| `people.mjs` | trust and liking, mood, traits, pressure, knowledge, belief and lies, memories |
| `routines.mjs` | where people mean to be (appointments, shifts, routine, home) and walking there |
| `business.mjs` | opening, staff at their posts, cash-up, wages, rent, loans, the monthly books |
| `trade.mjs` | customers one visit at a time (queue, order, server, ready, seat), the one sales ledger every till, takings and HUD reads, overheard table talk, the lines people say |
| `prelude.mjs` | the café's past: 28 summarised days and the start day simulated up to 16:30 with the everyday systems |
| `reactions.mjs` | short lines people say after a consequence (a covered customer, a short till, a theft or a forced door seen) |
| `offers.mjs` | leases, jobs, loans: weighing, countering, accepting, deadlines, an overseer stepping in |
| `mail.mjs` | letters by the next morning post |
| `talk.mjs`, `lines.mjs` | conversation acts and the replies built from templates |
| `minds.mjs`, `adviser.mjs` | what people do on their own; the seam for an optional AI adviser |
| `play.mjs` | the player's acts, the journal, `perform` and `goTo` (used by the HUD and the tests) |

`node life/tools/playthrough.mjs [seed] [days]` prints how the slice ends under seven player strategies
(`test/strategies.mjs`). `node life/tools/make-slice-contract.mjs` rewrites the slice's contract replay;
run it only when the rules change on purpose. `saveCompact` / `loadCompact` (save.mjs) are the small
browser save: seed + initial data + inputs, checked by hash on load.

## Interiors (phase2, DECISIONS rows 61–96)

Places can have insides: `site: { building, unit, facts, hints }` on a place. `interiors/generate.mjs` makes rooms,
doors, stairs and furniture from the building's facts (seeded, integer, cached, never stored); hints tag or own
generated fixtures. The catalog (`interiors/catalog.mjs`) holds working kinds (with uses and spots: chairs, the banquette,
beds, desks, counters) and `decor` kinds (lights, pictures, boards, props) that the generator's dressing passes add by
room purpose and that play never sees. Generated interiors carry `provenance: 'generated'`. `interiors/index.mjs` answers who may go where (`access`, `doorState`, plain refusal reasons,
`strangerDoor` for buildings with no place), who is where (`placements`), and who can see whom (`witnessesOf`, by room,
doorway and shop window). `interiors/verbs.mjs` adds buy, serve, sit, stand, use, open, close, lock, unlock, force and
put; `go` takes a `room`. Only changes are kept (`state.interiors`), all made by events, so saves and replays carry them.
`stationOf` / `atStation` say where a job is done (work and serve are refused elsewhere). `interiors/nav.mjs` gives indoor paths for any view. `play.mjs` adds `fixtureActs` and `doorActs` for views that walk.
`node life/tools/bench-step.mjs` times the life step with and without sites. See phase2/slice1-cafe/INTERIORS.md.
