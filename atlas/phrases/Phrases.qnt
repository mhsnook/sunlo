// Sunlo phrases: one phrase added by A, with its draft and archived flags,
// and A and B, each of whom can confirm a draft once they have declared the
// phrase's language at fluent. An admin is a third person who is always an
// admin, so the admin has no variable of their own.
// "final" is a phrase whose draft flag is false: one added as final and one
// confirmed look the same in the row.
// Db guards are enforced by Postgres: row-level security and the RPC.
// Untested guards exist only in the app's screens.
module Phrases {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		ph: str, // "none", "draft" or "final"
		arch: str, // "no" or "yes"
		fluentA: str, // "no" or "yes"
		kindB: str, // "guest" or "member"
		fluentB: str, // "no" or "yes"
	}
	var s: State

	// archived is a column of the phrase row.
	pure def archivedNeedsPhrase(t: State): bool = t.ph == "none" implies t.arch == "no"
	val ArchivedNeedsPhrase = archivedNeedsPhrase(s)

	pure def dbOk(t: State): bool = archivedNeedsPhrase(t)
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// No action here can produce a phrase-less archived flag, so every action
	// assigns s' directly and there is no commit.

	action Init = s' = { ph: "none", arch: "no", fluentA: "no", kindB: "guest", fluentB: "no" }

	action SignUpB = all {
		s.kindB == "guest",
		s' = { ...s, kindB: "member" },
	}

	// The new-phrase page sends draft = true for text read from a photo that
	// the creator did not mark as correct.
	action AddDraftA = all {
		s.ph == "none",
		s' = { ...s, ph: "draft" },
	}

	// The same page sends draft = false for typed text, and for photo text
	// only when the creator ticks "confirmed correct". The row does not record
	// where the text came from, so that app guard cannot be written over these
	// variables, and the Ideal item "a phrase cannot skip confirmation" is not
	// modelled.
	action AddFinalA = all {
		s.ph == "none",
		s' = { ...s, ph: "final" },
	}

	action ConfirmA = all {
		s.ph != "none",
		Untested(s.ph == "draft"), // The confirm button is in the draft notice, which the phrase card shows only on a draft.
		Db(s.fluentA == "yes"), // confirm_draft_phrase needs a caller who declared the language at fluent, or an admin.
		Db(s.arch == "no"), // confirm_draft_phrase looks only among phrases that are not archived.
		s' = { ...s, ph: "final" },
	}

	action ConfirmB = all {
		s.ph != "none",
		Untested(s.ph == "draft"), // The confirm button is in the draft notice, which the phrase card shows only on a draft.
		Db(s.kindB == "member"), // confirm_draft_phrase raises for an anonymous caller.
		Db(s.fluentB == "yes"), // confirm_draft_phrase needs a caller who declared the language at fluent, or an admin.
		Db(s.arch == "no"), // confirm_draft_phrase looks only among phrases that are not archived.
		s' = { ...s, ph: "final" },
	}

	action ConfirmAdmin = all {
		s.ph != "none",
		Untested(s.ph == "draft"), // The confirm button is in the draft notice, which the phrase card shows only on a draft.
		Db(s.arch == "no"), // confirm_draft_phrase looks only among phrases that are not archived.
		s' = { ...s, ph: "final" },
	}

	action ArchiveAdmin = all {
		s.ph != "none",
		s.arch == "no",
		s' = { ...s, arch: "yes" },
	}

	action UnarchiveAdmin = all {
		s.arch == "yes",
		s' = { ...s, arch: "no" },
	}

	action SetFluentA = all {
		s.fluentA == "no",
		s' = { ...s, fluentA: "yes" },
	}

	action UnsetFluentA = all {
		s.fluentA == "yes",
		s' = { ...s, fluentA: "no" },
	}

	action SetFluentB = all {
		s.fluentB == "no",
		Untested(s.kindB == "member"), // Only a member gets the languages field, on the profile page and getting-started. Both forms also send username, which guard_anonymous_profile refuses from a guest, so a guest gets through only with an update of languages_known alone.
		s' = { ...s, fluentB: "yes" },
	}

	action UnsetFluentB = all {
		s.fluentB == "yes",
		Untested(s.kindB == "member"), // Only a member gets the languages field, on the profile page and getting-started. Both forms also send username, which guard_anonymous_profile refuses from a guest, so a guest gets through only with an update of languages_known alone.
		s' = { ...s, fluentB: "no" },
	}

	action Next = any {
		SignUpB,
		AddDraftA,
		AddFinalA,
		ConfirmA,
		ConfirmB,
		ConfirmAdmin,
		ArchiveAdmin,
		UnarchiveAdmin,
		SetFluentA,
		UnsetFluentA,
		SetFluentB,
		UnsetFluentB,
	}

	// What we want to be true.

	// A guest has declared no fluency. Inferred from the screens; see meta.json.
	val GuestDeclaresNoFluency = s.kindB == "guest" implies s.fluentB == "no"
}
