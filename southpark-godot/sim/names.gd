## Every real-world name the South Park scene shows lives here, looked up by key (Multiverse rulebook, Rule 5).
## Port of ../southpark/src/sim/names.mjs. Early versions use real names from January 2000 so players
## recognise them; later versions switch to `alt`. Entries marked verified:false still need checking against
## the history research before they are trusted.
##   const Names = preload("res://sim/names.gd"); Names.nameOf("paperA")
extends RefCounted

const USE_REAL_NAMES := true

const names := {
	# Businesses on and around South Park. `real` = name in Jan 2000, `alt` = made-up stand-in for later versions.
	"cafe": {"real": "South Park Cafe", "alt": "Oval Park Café", "kind": "cafe", "verified": false},
	"cafe2": {"real": "Caffe Centro", "alt": "Centrale Coffee", "kind": "cafe", "verified": false},
	"deli": {"real": null, "alt": "Second Street Liquor & Deli", "kind": "corner-store"},
	"printshop": {"real": null, "alt": "Brannan Copy & Print", "kind": "print"},
	"autobody": {"real": null, "alt": "Bryant Auto Body", "kind": "garage"},
	# Startups with offices on the block: filled in from the user's history research (real names, then alt).
	"startupA": {"real": null, "alt": "Pixelvault.com", "kind": "startup"},
	"startupB": {"real": null, "alt": "Fogline Networks", "kind": "startup"},
	"startupC": {"real": null, "alt": "Loftware Labs", "kind": "startup"},
	"cabCompany": {"real": "Yellow Cab", "alt": "Bay Cab", "kind": "taxi", "verified": false},  # SF's Yellow Cab Cooperative ran in 2000; check against the history research
	# Newspaper boxes (roads builder reads these for mastheads). All four papers were sold in SF in 2000; dates not yet checked against the history research.
	"paperA": {"real": "San Francisco Chronicle", "alt": "Bay City Chronicle", "kind": "newspaper", "verified": false},
	"paperB": {"real": "San Francisco Examiner", "alt": "Golden Gate Examiner", "kind": "newspaper", "verified": false},
	"paperC": {"real": "SF Bay Guardian", "alt": "Bay Sentinel", "kind": "newspaper", "verified": false},
	"paperD": {"real": "SF Weekly", "alt": "City Weekly", "kind": "newspaper", "verified": false},
}

## Display name for a key: the real name when enabled and known, otherwise the stand-in.
static func nameOf(key: String) -> String:
	var n = names.get(key)
	if n == null: return key
	return n.real if USE_REAL_NAMES and n.real != null else n.alt
