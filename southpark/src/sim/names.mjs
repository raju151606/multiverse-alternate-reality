// Every real-world name the South Park scene shows lives here, looked up by key (Multiverse rulebook, Rule 5).
// Early versions use real names from January 2000 so players recognise them; later versions switch to `alt`.
// Entries marked verified:false still need checking against the history research before they are trusted.
export const USE_REAL_NAMES = true;

export const names = {
  // Businesses on and around South Park. `real` = name in Jan 2000, `alt` = made-up stand-in for later versions.
  cafe:        { real: 'South Park Cafe', alt: 'Oval Park Café', kind: 'cafe', verified: false },
  cafe2:       { real: 'Caffe Centro', alt: 'Centrale Coffee', kind: 'cafe', verified: false },
  deli:        { real: null, alt: 'Second Street Liquor & Deli', kind: 'corner-store' },
  printshop:   { real: null, alt: 'Brannan Copy & Print', kind: 'print' },
  autobody:    { real: null, alt: 'Bryant Auto Body', kind: 'garage' },
  // Startups with offices on the block: filled in from the user's history research (real names, then alt).
  startupA:    { real: null, alt: 'Pixelvault.com', kind: 'startup' },
  startupB:    { real: null, alt: 'Fogline Networks', kind: 'startup' },
  startupC:    { real: null, alt: 'Loftware Labs', kind: 'startup' },
};

/** Display name for a key: the real name when enabled and known, otherwise the stand-in. */
export function nameOf(key) {
  const n = names[key];
  if (!n) return key;
  return USE_REAL_NAMES && n.real ? n.real : n.alt;
}
