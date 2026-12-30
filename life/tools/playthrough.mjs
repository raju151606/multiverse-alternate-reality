// Prints how the café-lease slice ends under each player strategy: node life/tools/playthrough.mjs [seed] [days]
import { STRATEGIES, play, ending, summaryLine } from '../test/strategies.mjs';
const seed = Number(process.argv[2] ?? 7), days = Number(process.argv[3] ?? 22);
const only = process.argv[4];
for (const name of Object.keys(STRATEGIES)) {
  if (only && !name.includes(only)) continue;
  const t0 = Date.now();
  const { world, acts, refused } = play(name, { seed, days });
  console.log(summaryLine(name, ending(world)) + `  [${acts} acts, ${refused} refused, ${world.log.length} events, ${Date.now() - t0} ms]`);
}
