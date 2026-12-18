// Sunlo translations, refactored: one phrase by a third person, A's
// translation of it, and B's. An admin is a fourth person who is always an
// admin, so the admin has no variable of their own.
// This is the intended design. No new translation points at an archived
// phrase, and a translation an admin archived stays archived until an admin
// restores it; both are the database's to enforce. The Untested guards are
// left to the app.
module TranslationsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		ph: str, // "live" or "archived"
		trA: str, // "none", "live", "archived" or "adminArchived"
		trB: str, // "none", "live" or "archived"
		kindB: str, // "guest" or "member"
	}
	var s: State

	// The unique index unique_text_phrase_lang on (text, lang, phrase_id)
	// covers archived rows too, but A's and B's translations here have
	// different texts, so it never applies to them; a probe tests it.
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
		Db(s.ph == "live"), // No new row references an archived phrase.
		s' = { ...s, trA: "live" },
	}

	action AddB = all {
		s.trB == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.ph == "live"), // No new row references an archived phrase.
		s' = { ...s, trB: "live" },
	}

	// Archiving and restoring change an existing row, so they are not new
	// references, and the archived phrase's page still shows its
	// translations. Whether the owner can still do either there is a question.
	action ArchiveA = all {
		s.trA == "live",
		Untested(s.ph == "live"), // The archive button is in the translations dialog, on the phrase's page.
		s' = { ...s, trA: "archived" },
	}

	action UnarchiveA = all {
		s.trA == "archived" or s.trA == "adminArchived",
		Db(s.trA != "adminArchived"), // An admin's archive sticks.
		Untested(s.ph == "live"), // The restore button is in the translations dialog, on the phrase's page.
		s' = { ...s, trA: "live" },
	}

	action ArchiveB = all {
		s.trB == "live",
		Untested(s.ph == "live"), // The archive button is in the translations dialog, on the phrase's page.
		s' = { ...s, trB: "archived" },
	}

	action UnarchiveB = all {
		s.trB == "archived",
		Untested(s.ph == "live"), // The restore button is in the translations dialog, on the phrase's page.
		s' = { ...s, trB: "live" },
	}

	// The admin's phrase page lists archived phrases too, so the admin's
	// actions have no guard on ph. They are modelled on A's translation only;
	// on B's they are the same.
	action AdminArchiveA = all {
		s.trA == "live",
		s' = { ...s, trA: "adminArchived" },
	}

	action AdminUnarchiveA = all {
		s.trA == "archived" or s.trA == "adminArchived",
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
