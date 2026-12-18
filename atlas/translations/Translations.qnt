// Sunlo translations: one phrase by a third person, A's translation of it,
// and B's. An admin is a fourth person who is always an admin, so the admin
// has no variable of their own.
// Db guards are enforced by Postgres: row-level security.
// Untested guards exist only in the app's screens.
module Translations {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		ph: str, // "live" or "archived"
		trA: str, // "none", "live" or "archived"
		trB: str, // "none", "live" or "archived"
		kindB: str, // "guest" or "member"
	}
	var s: State

	// No constraint of the tables reads these variables. The unique index
	// unique_text_phrase_lang on (text, lang, phrase_id) covers archived rows
	// too, but A's and B's translations here have different texts, so it never
	// applies to them; a probe tests it.
	val DBOk = true

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	action Init = s' = { ph: "live", trA: "none", trB: "none", kindB: "guest" }

	action SignUpB = all {
		s.kindB == "guest",
		s' = { ...s, kindB: "member" },
	}

	action AddA = all {
		s.trA == "none",
		Untested(s.ph == "live"), // The read policy hides an archived phrase from all but admins, so A's client drops it on its next fetch. phrase is not on realtime, so a copy A already loaded still shows the dialog.
		s' = { ...s, trA: "live" },
	}

	action AddB = all {
		s.trB == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Untested(s.ph == "live"), // The read policy hides an archived phrase from all but admins, so B's client drops it on its next fetch. phrase is not on realtime, so a copy B already loaded still shows the dialog.
		s' = { ...s, trB: "live" },
	}

	action ArchiveA = all {
		s.trA == "live",
		Untested(s.ph == "live"), // The archive button is in the same dialog, on the phrase's page.
		s' = { ...s, trA: "archived" },
	}

	action UnarchiveA = all {
		s.trA == "archived",
		Untested(s.ph == "live"), // The restore button is in the same dialog, on the phrase's page.
		s' = { ...s, trA: "live" },
	}

	action ArchiveB = all {
		s.trB == "live",
		Untested(s.ph == "live"), // The archive button is in the same dialog, on the phrase's page.
		s' = { ...s, trB: "archived" },
	}

	action UnarchiveB = all {
		s.trB == "archived",
		Untested(s.ph == "live"), // The restore button is in the same dialog, on the phrase's page.
		s' = { ...s, trB: "live" },
	}

	// The admin's phrase page lists archived phrases too, so the admin's
	// actions have no app guard on ph.
	action AdminArchiveA = all {
		s.trA == "live",
		s' = { ...s, trA: "archived" },
	}

	action AdminUnarchiveA = all {
		s.trA == "archived",
		s' = { ...s, trA: "live" },
	}

	action ArchivePhraseAdmin = all {
		s.ph == "live",
		s' = { ...s, ph: "archived" },
	}

	action UnarchivePhraseAdmin = all {
		s.ph == "archived",
		s' = { ...s, ph: "live" },
	}

	action Next = any {
		SignUpB,
		AddA,
		AddB,
		ArchiveA,
		UnarchiveA,
		ArchiveB,
		UnarchiveB,
		AdminArchiveA,
		AdminUnarchiveA,
		ArchivePhraseAdmin,
		UnarchivePhraseAdmin,
	}

	// What we want to be true.

	// A guest has never added a translation.
	val GuestsStaySilent = s.kindB == "guest" implies s.trB == "none"
}
