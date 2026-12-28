# Memory: the browser version (three.js) vs the Godot version

Measured on 28 Dec 2026 (results: `test/memory_high.json`, `test/memory_low.json`; tool: `tools/memory.mjs --baseline`).

## The short answer

- **The game itself is lighter in Godot.** On high quality the browser version's own data (its code, textures, shapes) takes about **330 MB**. The Godot version's takes about **210 MB** as a desktop app, and about **120 MB** in the browser. On low it is about **160 MB** against about **75–105 MB**.
- **In the browser, on high, they cost about the same overall: about 1 GB each** (three.js 1.08 GB, Godot 1.01 GB). Godot carries its whole engine into the page (about 90 MB before anything is drawn), which eats most of its saving.
- **In the browser, on low, the three.js version is lighter overall**: 0.70 GB against 0.93 GB. Godot's fixed engine cost stays the same when the quality drops.
- **The desktop numbers measured here are much bigger than you'll see**, because this test machine has no graphics card (see "Why the big numbers" below).

## Why Godot's own data is smaller

- **Textures:** Godot stores every texture compressed on the graphics card. The browser version builds some of its pictures (signs, windows, markings, leaves) in code and keeps them uncompressed. That is most of the 176 MB of textures it uses on high.
- **Code:** Godot's engine is compiled code. The browser version's game runs as JavaScript, whose objects take more memory.
- **What it costs:** Godot's scripting language runs the simulation about 3 times slower than the browser's JavaScript. That's about 3 thousandths of a second per step, roughly a fifth of a frame.

## The numbers

Each version played the same 40-second scripted walk on the same machine, in a 1280×720 window. Each was also measured with an empty scene, so the engine's or browser's own cost can be taken away.

### "Game's own memory": what the game adds

| Version | High | Low |
|---|---|---|
| Browser version (three.js) in Chromium | **329 MB** | **162 MB** |
| Godot desktop app, high-quality renderer (Forward+) | **207 MB** | **103 MB** |
| Godot desktop app, simple renderer (Compatibility) | **99 MB** | **72 MB** |
| Godot in Chromium (Compatibility) | **121 MB** | **76 MB** |

How each figure is made:

- **Browser version:** JavaScript memory plus three.js's own count of textures and shapes on the graphics card.
- **Godot:** the engine's own memory plus Godot's count of graphics memory, minus the same with an empty scene.
- The browser version's figure also includes the three.js and physics libraries themselves, a few MB, because its empty baseline is a blank page.

### Whole browser or app, as Task Manager would show it on this machine

| Version | High | Low | Empty scene |
|---|---|---|---|
| Browser version (three.js) in Chromium | 1.08 GB | 0.70 GB | 0.22 GB (empty tab) |
| Godot in Chromium | 1.01 GB | 0.93 GB | 0.45 GB |
| Godot desktop, simple renderer | 1.74 GB* | 1.43 GB* | 0.27 GB |
| Godot desktop, high-quality renderer | 3.79 GB* | 1.87 GB* | 0.51 GB |

\* Inflated by the missing graphics card; see below.

**Load time** (on this slow machine, high quality):

| Version | Load time |
|---|---|
| Godot desktop | 12–25 s |
| Browser version | 42 s |
| Godot in Chromium | 40 s |

## Why the big numbers on desktop

This test machine has no graphics card, so a software stand-in draws the pictures. For every drawing program the game uses, it keeps a compiled copy in normal memory: about 19 MB each. Godot's high-quality renderer uses about 170 of them, which comes to about 3 GB. On a real PC those live in the graphics driver and the graphics card, not in the game's memory.

The browser numbers include the same kind of cost from Chromium's own software graphics, which is why an empty tab already takes 0.22 GB here.

So:

- **Trust the "game's own memory" table** for comparing the games.
- **Measure on your own PC** for the real totals.

## How to measure on your own computer

### 1. Get both versions running

- **Browser version:** follow `southpark/README.md` and open http://localhost:8080 (add `?gl=1` for the same WebGL renderer the Godot web build uses).
- **Godot version:** follow `southpark-godot/README.md`. Either press F5 in the Godot editor, or run the exported app, or serve `export/web` and open http://localhost:8081.

Close other browser tabs and apps first, and use the same window size for both.

### 2. Play the same way

Start at the same quality (press Q until the message shows the one you want), walk for one minute, and press T once for fast time.

### 3. Read the memory

- **Windows:** press Ctrl+Shift+Esc to open Task Manager.
  1. On the **Processes** tab, find the game: "southpark2000" for the app, or your browser.
  2. For a browser, expand it and add up all its lines while only the game tab is open.
  3. Read the **Memory** column.
  4. For graphics memory: on the **Details** tab, right-click the column header, choose **Select columns**, and tick **Dedicated GPU memory**.
- **Mac:** open **Activity Monitor**, choose the **Memory** tab, and read the **Memory** column for "southpark2000" (or for your browser and its "Helper" processes). For graphics, **Window → GPU History** shows how busy the graphics card is, but not its memory.
- **In Chrome:** press Shift+Esc for Chrome's own Task Manager. It shows the memory of each tab, plus the "GPU Process" line.

### 4. Write down

For each version, note:

- memory after loading;
- memory after one minute of play;
- graphics memory, if you can see it.

Do it on high and on low.
