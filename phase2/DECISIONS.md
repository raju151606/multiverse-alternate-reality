# Phase 2 decision log

Every development decision for Phase 2 (the living world) is recorded here, newest last. Each entry gives the date (IST), the decision, who made it, and why.

Plan: "Multiverse Phase 2: Living World plan" (Claude Doc). Starting world: "South Park, January 2000: starting world" (Claude Doc).

| # | Date (IST) | Decision | By | Why |
|---|---|---|---|---|
| 1 | 28 Dec 2026, 23:36 | Phase 2 plan approved in principle, with 10 amendments and the eight milestones | Raju | Plan review |
| 2 | 28 Dec 2026, 23:36 | One authoritative simulation core; the JavaScript route must be proven on Windows, macOS, Linux and both browser builds before the architecture is final | Raju | Amendment 1 |
| 3 | 28 Dec 2026, 23:36 | AI: many online and local models behind one interface; fully playable offline with no AI; AI is allocated per decision by complexity and importance | Raju | Amendments 2 and 3 |
| 4 | 28 Dec 2026, 23:36 | Real people and companies are not limited to background; all three ways in stay; first scenario uses fictional private individuals; verified history marked apart from alternate outcomes | Raju | Amendment 4 |
| 5 | 28 Dec 2026, 23:36 | Initial population 30 core and 120 supporting; identities persistent and expandable | Raju | Amendment 5 |
| 6 | 28 Dec 2026, 23:36 | Controls: menus, typed intentions and direct physical interaction in 3D; voice later | Raju | Amendment 6 |
| 7 | 28 Dec 2026, 23:36 | Open-ended play; two-week functional tests plus long accelerated runs for stability, economic consistency and historical progression | Raju | Amendment 7 |
| 8 | 28 Dec 2026, 23:36 | Unlawful acts are possible, never blocked for being illegal; consequences come from circumstances, witnesses, evidence and enforcement; laws can be made, amended and repealed by proper authority | Raju | Amendment 8 |
| 9 | 28 Dec 2026, 23:36 | Use our research buckets and datasets; prototype keeps 14 Jan 2000 start, architecture supports the 1 Jan 2000 baseline | Raju | Amendment 9 |
| 10 | 28 Dec 2026, 23:36 | Both Godot bugs (car through player, black block at the street's end) fixed in the first milestone | Raju | Amendment 10 |
| 11 | 28 Dec 2026, 23:36 | History continues where the player has no causal effect; timelines diverge only through consequences | Raju | Addition |
| 12 | 28 Dec 2026, 23:37 | Start M0 and the starting-world document at the same time | Raju | "Start both now" |
| 13 | 28 Dec 2026, 23:45 | The shared life simulation lives in a new top-level folder `life/`, separate from both views; the street sims stay where they are | Claude | Keeps the prototype untouched while the core is built |
| 14 | 29 Dec 2026, 00:16 | Cross-platform check approved: download the open-source Godot JavaScript add-on only from its official repository (name, version, licence, dependencies recorded); Wine only if needed and permitted; isolated folder; exported builds kept apart from natively tested ones; no architecture change until viability is shown; macOS build for Raju to test; alternatives compared if unsuitable | Raju | Answer to the auto-mode block |
| 15 | 28 Dec 2026 | Game time in the core is whole minutes since Sat 1 Jan 2000 00:00 local San Francisco time; every day is 1440 minutes (daylight-saving jumps are a display matter, not the core's); both the 1 Jan 2000 baseline and the 14 Jan 2000 16:30 prototype start are supported | Claude | M0: integers are identical in every engine; one epoch for all timelines |
| 16 | 28 Dec 2026 | All money is whole US cents; the core holds no fractional numbers at all, and canonical JSON refuses them | Claude | M0: no rounding drift, money can be checked for conservation exactly |
| 17 | 28 Dec 2026 | World hash = FNV-1a 64-bit over canonical JSON (keys sorted, UTF-8) of the state and the log, 16 hex digits; for checking determinism, not security | Claude | M0: tiny, dependency-free, easy to re-implement in GDScript or C# |
| 18 | 28 Dec 2026 | Randomness = mulberry32 (as in the street sim), one named sub-stream per system ("witness", "report", ...) seeded from FNV-1a of "seed/name"; stream states live in the world state; chances are integer fractions and draws use rejection sampling | Claude | M0: adding draws in one system never shifts another; snapshots carry RNG state |
| 19 | 28 Dec 2026 | Ids are stable strings "kind:name" (e.g. person:marla-quint); generated ids use per-kind counters (ev:000001, mem:000001) | Claude | M0: readable in logs, stable across saves and branches |
| 20 | 28 Dec 2026 | Data formats are JSON Schema draft 2020-12, one file per record type in life/schema/, shared definitions in common.schema.json, version 1 in every World and Save; checked by our own small validator, no npm packages | Claude | M0: standard format others can read; no runtime dependencies |
| 21 | 28 Dec 2026 | Provenance on every record and event: verified (must cite a source record; a source may be marked TODO), fiction, generated, alternate | Claude | M0: implements amendment 4 and the history/alternate split |
| 22 | 28 Dec 2026 | The log has input events (an action proposal or a clock advance) and derived events; a save is seed + initial data (with its rules) + log + a snapshot every 25 inputs; load replays the inputs after the last snapshot and checks every regenerated event against the saved one | Claude | M0: the log is the save; tampering or engine drift is caught on load |
| 23 | 28 Dec 2026 | An action and its consequences are one step: a branch keeps whole steps, and the new timeline records its parent and branch point | Claude | M0: never splits a cause from its effects |
| 24 | 28 Dec 2026 | Actions take game time: the actor is busy until the action ends; the clock moves only through advance(), which also runs scheduled history | Claude | M0: several people can act in the same minute; views decide pacing |
| 25 | 28 Dec 2026 | Rules (verb, ordered checks, costs, outcome name) are data records in the world state and travel in saves; the check and outcome functions themselves are code | Claude | M0: rules can be amended later by authority; old saves replay under their own rules |
| 26 | 28 Dec 2026 | Theft changes who holds a thing, not who owns it; legality lists the laws an action breaches and never refuses it; in M0 consent means taking one's own thing or one's own organisation's | Claude | M0: implements amendment 8 at the smallest scale |
| 27 | 28 Dec 2026 | Witnesses each notice a theft by chance (victim 3/4, bystander 1/2); those who notice remember it and share an evidence item; the first who decides to report (victim always, bystander 1/2) creates one police report event; police is a stand-in institution | Claude | M0 placeholders, to be tuned with research |
| 28 | 28 Dec 2026 | Scheduled historical events carry data preconditions (exists, heldBy) and effects; a broken one logs a "history-broken" event naming the event that broke it, and the timeline is marked diverged from then on (later generated records are "alternate") | Claude | M0: implements addition 11 |
| 29 | 28 Dec 2026 | Test fixture anchor: the AFC divisional playoff, Titans at Colts, Sunday 16 Jan 2000, marked verified with a TODO source and a placeholder kick-off time; the local consequence is the café showing it on its TV | Claude | M0 needs one historical event; source and time still to be checked |
