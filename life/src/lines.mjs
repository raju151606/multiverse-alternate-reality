// Reply templates. Built-in dialogue, no AI: a line is chosen by what happened (the outcome of an act),
// the speaker's tone toward the listener (from liking and mood), and a seeded draw for variety.
// Placeholders: {me} listener's short name, {addr} the speaker's warm form of address (if any),
// {who} a third person, {claim} a fact, {topic} a topic title, {amount} money.
// An AI adviser may later supply the words instead (stored in the action as `ai`); the outcome stays rule-made.
import { nextInt } from './rng.mjs';

export const LINES = {
  greet: {
    warm: ['{Addr}! There you are.', 'Hey, {me}. Good to see you.', 'Oh, {me}. Sit, sit.', '{me}! How are you holding up?'],
    neutral: ['Hello, {me}.', 'Hi.', '{me}.', 'Oh. Hi, {me}.'],
    cold: ['What is it?', 'Yes?', '{me}.', 'Make it quick.'],
  },
  chat: {
    warm: ['Long day. But it is nice to talk to you, {addr}.', 'Ah, you know. Busy. You look tired, {addr}.', 'Same as always. Tell me something good.', 'I was just thinking about you.'],
    neutral: ['Fine, thanks. Busy.', 'Not bad. You?', 'Getting by.', 'Same old.'],
    cold: ['Fine.', 'I am busy, {me}.', 'Not now.', 'I have nothing to say to you.'],
  },
  chatWorry: {
    warm: ['Honestly? I am worried. {claim}', 'Can I tell you something? {claim}', 'It has been on my mind all day. {claim}'],
    neutral: ['You might as well know. {claim}', 'Well. {claim}'],
    cold: ['{claim} There. Happy?'],
  },
  shareAsked: {
    warm: ['All right. Between us: {claim}', 'I trust you, so: {claim}', 'You did not hear it from me. {claim}', 'Okay. {claim}'],
    neutral: ['Since you ask: {claim}', 'What I know is this. {claim}', 'Fine. {claim}'],
    cold: ['If it gets you off my back: {claim}', '{claim} Now leave it.'],
  },
  refuseAsk: {
    warm: ['I can\'t talk about that, {addr}. Not yet.', 'Let me handle that, okay?', 'Some other time. Please.'],
    neutral: ['That is not something I talk about.', 'I would rather not say.', 'That stays with me.'],
    cold: ['Why would I tell you?', 'None of your business.', 'No.'],
  },
  knowNothing: {
    warm: ['I don\'t know any more than you do.', 'You know as much as I do, {addr}.'],
    neutral: ['No idea, sorry.', 'Nothing I know of.', 'Can\'t help you there.'],
    cold: ['No idea.', 'Ask someone else.'],
  },
  toldNew: {
    warm: ['I didn\'t know that. Thank you for telling me.', 'Really? ...Thank you, {addr}.', 'That changes things. Thank you.'],
    neutral: ['Huh. I did not know that.', 'Interesting. Thanks.', 'Is that so.'],
    cold: ['Hm. If that is true.', 'Why are you telling me this?'],
  },
  toldKnown: {
    warm: ['I know, {addr}. I know.', 'Yes, I heard.'],
    neutral: ['I know.', 'Old news.', 'Yes, I had heard.'],
    cold: ['I know. Anything else?', 'Everyone knows that.'],
  },
  toldOwnSecret: {
    warm: ['How do you know that? Who told you?', '...Who else knows?'],
    neutral: ['Where did you hear that?', 'That is nobody\'s business.'],
    cold: ['Who have you been talking to?', 'Keep your nose out of my affairs.'],
  },
  toldDoubt: {
    warm: ['Are you sure about that? It does not sound right.', 'Hmm. I don\'t think so, {addr}.'],
    neutral: ['I don\'t believe that.', 'That does not sound true.'],
    cold: ['You\'re lying.', 'Nice try.'],
  },
  persuadeYes: {
    warm: ['...Maybe you\'re right. Let me think about it.', 'You make a good point, {addr}.', 'All right. I\'ll keep that in mind.'],
    neutral: ['Hm. That is worth thinking about.', 'Fair point.', 'I\'ll consider it.'],
    cold: ['Perhaps. Don\'t push it.', 'I heard you.'],
  },
  persuadeNo: {
    warm: ['I know you mean well, {addr}. But no.', 'It is not that simple.', 'Let me decide this one.'],
    neutral: ['I am not convinced.', 'No, I don\'t see it that way.', 'That is not how it works.'],
    cold: ['Stop telling me what to do.', 'No.', 'Who asked you?'],
  },
  requestYes: {
    warm: ['For you? Yes.', 'All right, {addr}. Yes.', 'I\'d be glad to.'],
    neutral: ['All right.', 'I can do that.', 'Fine. Yes.'],
    cold: ['Fine. Just this once.', 'All right. Don\'t make me regret it.'],
  },
  requestMaybe: {
    warm: ['Let me think about it. I\'ll talk to {who} first.', 'Maybe. I want to hear it from {who}.'],
    neutral: ['I\'ll need to talk to {who} first.', 'Not without speaking to {who}.'],
    cold: ['I\'ll talk to {who}. Not to you.'],
  },
  requestNo: {
    warm: ['I\'m sorry, {addr}. I can\'t.', 'Not this time.', 'Ask me something else.'],
    neutral: ['No, I don\'t think so.', 'I can\'t do that.', 'That is not going to happen.'],
    cold: ['No.', 'Absolutely not.', 'You\'ve got some nerve.'],
  },
  lieBelieved: {
    warm: ['Really? Well. If you say so.', 'Oh! I had no idea.', 'That is good to know.'],
    neutral: ['I see.', 'Is that right. Hm.', 'Okay. Noted.'],
    cold: ['If you say so.', 'We\'ll see.'],
  },
  threatComply: {
    warm: ['You wouldn\'t. ...Fine. Fine.', 'I can\'t believe you would do this.'],
    neutral: ['...All right. What do you want?', 'Keep your voice down. All right.'],
    cold: ['You\'ll regret this. ...But all right.', 'Fine. Now get out.'],
  },
  threatDefy: {
    warm: ['Is that a threat? From you?', 'Go ahead, then.'],
    neutral: ['Do what you like.', 'You don\'t scare me.'],
    cold: ['Try it.', 'Get out before I call someone.'],
  },
  shown: {
    warm: ['Where did you get this? ...Oh.', 'Let me see. ...I remember this.'],
    neutral: ['What is this? ...I see.', 'Hm. Well.'],
    cold: ['Where did you get that?', 'That proves nothing.'],
  },
  giftYes: {
    warm: ['Oh, {addr}. You shouldn\'t have. ...Thank you.', 'I\'ll pay you back. I promise.'],
    neutral: ['That is generous. Thank you.', 'Thank you. I won\'t forget it.'],
    cold: ['Fine. I\'ll take it.'],
  },
  giftNo: {
    warm: ['Keep your money, {addr}. You\'ll need it.', 'No. That is your money for your own place.'],
    neutral: ['I can\'t take that.', 'Keep it.'],
    cold: ['I don\'t want your money.'],
  },
  interviewGood: {
    warm: ['That went well. We\'ll be in touch very soon.', 'Good. I like how you think.'],
    neutral: ['Thanks for coming in. We\'ll let you know.', 'Okay. I have what I need.'],
    cold: ['We\'ll let you know.'],
  },
  interviewBad: {
    warm: ['Thanks, {me}. We\'ll be in touch.', 'Okay. Let me talk to the team.'],
    neutral: ['Thanks for your time.', 'We\'ll let you know.'],
    cold: ['Right. Thanks for coming in.'],
  },
  confront: {
    warm: ['{me}, look at me. {claim} Tell me the truth.', 'I need to ask you something, {addr}. {claim}'],
    neutral: ['{claim} Was it you?', 'We need to talk. {claim}'],
    cold: ['{claim} I know it was you.', '{claim} Don\'t lie to me.'],
  },
  fired: {
    warm: ['I can\'t have you behind the counter any more, {addr}. I\'m sorry.'],
    neutral: ['Give me your apron. You\'re done here.'],
    cold: ['You\'re finished here. Get out.'],
  },
  quitAccepted: {
    warm: ['Then go. Go and do well, {addr}. ...I\'ll manage.', 'I always knew you\'d go. I\'m proud of you.'],
    neutral: ['All right. I\'ll find someone.', 'If that is what you want.'],
    cold: ['Fine. Go.', 'Don\'t expect me to beg.'],
  },
  excuse: {
    warm: ['All right. I\'ll ask Tomasz to cover.', 'Fine, fine. Just tell me earlier next time.'],
    neutral: ['Okay. Noted.', 'All right.'],
    cold: ['Again?', 'Fine.'],
  },
};

/** Picks and fills a line. `tone` is 'warm' | 'neutral' | 'cold'. */
export function line(state, key, tone, vars) {
  const set = LINES[key]?.[tone] ?? LINES[key]?.neutral ?? ['...'];
  const s = set[nextInt(state, 'lines', set.length)];
  const addr = vars.addr || vars.me || '';
  return s.replace(/\{Addr\}/g, addr.charAt(0).toUpperCase() + addr.slice(1)).replace(/\{(\w+)\}/g, (m, k) => k === 'addr' ? addr : (vars[k] ?? ''));
}

export function toneOf(f, mood) {
  const v = f.like + ((mood ?? 60) - 60) / 2;
  return v >= 58 ? 'warm' : v >= 32 ? 'neutral' : 'cold';
}
