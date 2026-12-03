# Multiverse — Delhi, 2007

A browser-playable interaction prototype for an alternate-history life simulation. The playable week spans January 1–7, 2007, in Delhi. All three playable characters and most local developments are fictional. Historical anchors are identified in the World panel.

## Play

Serve the static files with any local HTTP server:

```sh
python3 -m http.server 8000 --directory dist
```

Open http://localhost:8000. No build step, account, backend, or AI inference is required. The browser saves lives and branches locally.

Choose a district to travel, open an activity to see its time and costs, and use World, People, or Journal to find information. **Advance time** waits in place. The fast-forward control can schedule your daily work and stops for meaningful developments. **Timelines** creates, resumes, compares, or archives branches.

Try asking Neha for a referral as Arjun, preparing the drivers' rota before taking a client shipment as Kavita, or documenting complaints before an engineer's inspection as Dev. You can spend the week elsewhere and let each opportunity pass.

## Structure

- `dist/world.mjs` contains the week, player actions, persistent simulation state, and conditional outcomes.
- `dist/game.mjs` connects the simulation to the interface and implements browser-local timelines.
- `dist/index.html` and `dist/style.css` provide the game shell and responsive layout.

This slice uses authored events and deterministic rules to explore the interaction model. Additional periods, character creation, a persistent server simulation, and Living Present updates are beyond this slice.
