# Slice 1: the café lease (design brief)

The first playable slice of Phase 2. Approved order: Raju, 29 Dec 2026. Story choice: decision 38 in `phase2/DECISIONS.md`.

## What Raju asked for (his words, summarised faithfully)

- Gameplay in South Park as early as possible, in the **three.js browser version**, using the JS simulation core (`life/`) directly. Godot comes later.
- One of the seven starting stories, inside the existing 3D block, with **one playable person, several independent NPCs, a functional business, conversations, decisions and persistent consequences**.
- The player can **take part, ignore it, or do something else entirely**. NPCs keep acting on their own.
- **Not a scripted mission and not a mini-game.** Built on the shared simulation architecture so other characters, stories and capabilities can be added later.
- Speed of getting to a playable, enjoyable test matters more than breadth.

## Why this story

The café lease combines all four things Raju named:
- **employment:** Luis works shifts at his mother's café and has applied for a startup job;
- **business:** the café has real takings, costs, wages, rent and cash;
- **relationships:** mother and son, the morning regulars, the landlord's family;
- **conflicting interests:** the landlord's daughter wants double the rent, a startup wants the space, and the owner and regulars want the café kept.

It also happens on and around one spot of the block, so it fits the existing 3D street.

## Time

- The game starts Friday 14 January 2000, 16:30, as the prototype does.
- The story's natural horizon is 31 January, when Rosa's answer is due, and 30 April, when the lease ends. The world keeps running after either.
- The player can walk in real time, or skip time with "wait" and "sleep" actions. NPCs act on their own schedule while time passes, whether or not the player is near.

## The player: Luis Delgado, 23

- Barista at his mother's café. Has $1,800 saved. Lives with his mother. Paid $9 an hour plus tips.
- **Wants:** a startup job and his own place. **Fears:** letting his mother down.
- **Hides:** he has applied to Errandly.com.

## People in the slice

All are fictional private individuals.

| Id | Name, age | Role | Money | Wants | Fears | Hides |
|---|---|---|---|---|---|---|
| rosa | Rosa Delgado, 51 | Owner, Oval Park Café since 1988 | $31,000 saved; café account $18,400 | Keep the café | Losing everything she built | Has priced a smaller space in the Mission |
| monica | Monica Halloran, 39 | Property manager, Halloran Properties | $70,000 | Double the rental income this year | Her father changing his mind | Has asked a lawyer how to remove Eleanor |
| frank | Frank Halloran, 67 | Owner, Halloran Properties; Monica's father | Buildings worth about $9M | Retire rich; leave the buildings to Monica | Being seen as throwing out old neighbours | Promised Eleanor in writing that she'd never have to leave; likes Rosa |
| dana | Dana Whitfield, 34 | CEO, Pixelvault.com | $4,000 saved; paper wealth | Take Pixelvault public by spring; a staff lounge in the café space | Being replaced by her board | Growth figures are padded |
| kevin | Kevin Tran, 24 | Office manager, Pixelvault.com | $3,500 | Become a product manager | Being seen as "just admin" | Knows the exact terms Pixelvault offered: $9,000 a month for the café space |
| celia | Celia Huang, 52 | Private investor; at the café every morning | $3.4M, mostly shares | Back founders and people she believes in | That prices are a bubble | Quietly selling shares |
| eleanor | Eleanor Fitch, 79 | Retired teacher; Halloran tenant since 1961 | $14,000; pension | Stay in her home | Being forced out | Has Frank's old promise in a letter |
| andre | Andre Wallace, 28 | Head of sales, Errandly.com | $26,000 | Buy a flat | Prices rising faster than he can save | Has booked sales customers have not paid |
| tomasz-cook | (supporting) the café's cook | Employee of Rosa | wages | Steady hours | Losing the job | — |

The other 140 people of the full cast are not in this slice. The 150 walkers on the street stay anonymous. Named people take over a walker's body when they are on the street.

## The business: Oval Park Café

- Stands on a fictional lot on the park (see the starting-world doc, Places).
- Opening hours: 7:00 to 17:00 on weekdays, 8:00 to 15:00 on Saturdays, closed on Sundays.
- Takings come from customers. Most are simulated as numbers, depending on the hour, the weather of the day, staff on shift, and the café's reputation. Walkers who enter add visible custom.
- Starting money: about $46,000 a month in takings and about $41,000 a month in costs (rent $4,200, wages, food, utilities).
- Cash at the start is $18,400. All money is in integer cents.
- Staff: Rosa, Luis and the cook. A worker who is absent costs takings, and so does a bad day.

## Situations already in motion (not scripted outcomes)

Each is a record in the world with an owner, terms, a deadline, and people who know about it.

1. **The renewal letter.** Monica offers Rosa renewal at $8,500 a month from 1 May, against $4,200 now. She wants an answer by 31 January.
2. **Pixelvault's offer.** Dana has offered Monica $9,000 a month for the space as a staff lounge. Kevin knows the terms; Rosa does not.
3. **Luis's application.** Errandly (Andre) may invite Luis to interview. An offer depends on how the interview goes and on Errandly's own trouble.
4. **Money that could save the café.** Celia might lend or invest, if she trusts Rosa's plan or Luis. A bank loan is possible but slow.
5. **Frank's promise and soft spot.** Frank likes Rosa and Eleanor. He can overrule Monica, if he hears from the right people.
6. **Rosa's fallback.** She has quietly priced a smaller space in the Mission. If nothing changes, she will likely agree to leave.

## What the player can do (examples, not a list of missions)

- **Work:** take or skip shifts and earn wages and tips. How well and how reliably he works affects takings and his mother's trust.
- **Talk** to any named person when nearby: ask about something, tell something he knows, make a request or an offer, persuade, lie, or threaten. What people say comes from what they know, how they feel about him, and their goals.
- **Spend, lend, borrow or give money.**
- **Go to the Errandly interview and take the job, or not.**
- **Ignore all of it:** walk the block, sit in the park, sleep. The world goes on without him.
- **Break rules:** take money from the till, steal the letter, spread a false rumour. Illegal never means impossible: consequences depend on who saw, evidence and trust.

## What makes it a simulation, not a script

- Each named person decides from needs, goals, knowledge, relationships and memories, using built-in scoring. No AI is needed, though the design leaves room for AI later.
- Information moves only by conversation, overhearing, letters or the news, so people can be wrong.
- Outcomes come from rules and the seeded random numbers, and are recorded in the history log with their causes.
- Everything is saved: closing the browser and coming back resumes the same world, and people remember.

## Done when

- Raju can open the browser build, play as Luis, and see that:
  - the café's money and the lease situation develop whether he acts or not;
  - his choices change people's minds and the outcome;
  - people remember what he did.
- Automated play-throughs from the same start, with different strategies, end in clearly different places:
  - do nothing;
  - work hard;
  - take the startup job;
  - get Celia to invest;
  - persuade Frank;
  - steal from the till;
  - an unscripted mix.
- The existing prototype still works, and all old tests pass.
