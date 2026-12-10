// Sunlo phrase tags, as they should work: one tag in a language, one phrase by
// a third person, and the phrase_tag rows that link the two. At most one
// link of the pair is live, so live names who added it. goneA and goneB say
// whether A or B has a removed link of the pair. An admin is a fourth person
// who is always an admin, so the admin has no variable.
// Only an admin removes a link. Removing is cleanup, not moderation, so anyone
// may add the tag again; adding it brings back the pair's removed row, with
// the person who first added it, so a pair has one row at most.
// Db guards are the database's to enforce. Untested guards are the app's.
module PhraseTagsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		tag: str, // "none" or "made"
		live: str, // "none", "A" or "B"
		goneA: str, // "no" or "yes"
		goneB: str, // "no" or "yes"
		kindB: str, // "guest" or "member"
	}
	var s: State

	// phrase_tag_tag_id_fkey: a link needs its tag.
	pure def linkNeedsTag(t: State): bool =
		t.tag == "none" implies (t.live == "none" and t.goneA == "no" and t.goneB == "no")
	val LinkNeedsTag = linkNeedsTag(s)

	pure def dbOk(t: State): bool = linkNeedsTag(t)
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	action Init = s' = { tag: "none", live: "none", goneA: "no", goneB: "no", kindB: "guest" }

	action SignUpB = all {
		s.kindB == "guest",
		s' = { ...s, kindB: "member" },
	}

	// The tags dialog: a name the client does not know is inserted as a new tag,
	// then linked. If the tag insert fails, the client sends no link.
	action AddNewTagA = all {
		Db(s.tag == "none"), // tag_name_lang_key allows one tag of a name per language.
		s' = { ...s, tag: "made", live: "A" },
	}

	action AddNewTagB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.tag == "none"), // tag_name_lang_key allows one tag of a name per language.
		s' = { ...s, tag: "made", live: "B" },
	}

	// A creates the tag on another phrase, so it exists with no link to this one.
	action AddNewTagElsewhereA = all {
		Db(s.tag == "none"), // tag_name_lang_key allows one tag of a name per language.
		s' = { ...s, tag: "made" },
	}

	// The link a person's add leaves: the pair's removed row, back with its
	// tagger, or else a new row of theirs.
	pure def added(t: State, who: str): State = {
		...t,
		live: if (t.goneA == "yes") "A" else if (t.goneB == "yes") "B" else who,
		goneA: "no",
		goneB: "no",
	}

	// The tags dialog offers an existing tag the phrase has no live link to.
	action AddA = all {
		Db(s.live == "none"), // phrase_tag_phrase_id_tag_id_live_idx allows one live link per phrase and tag.
		commit(added(s, "A")),
	}

	action AddB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.live == "none"), // phrase_tag_phrase_id_tag_id_live_idx allows one live link per phrase and tag.
		commit(added(s, "B")),
	}

	// The admin phrase page.
	action RemoveAdmin = all {
		s.live != "none",
		s' = {
			...s,
			live: "none",
			goneA: if (s.live == "A") "yes" else s.goneA,
			goneB: if (s.live == "B") "yes" else s.goneB,
		},
	}

	// The admin phrase page lists removed tags with a restore button.
	action RestoreAdmin = all {
		s.live == "none",
		s.goneA == "yes" or s.goneB == "yes",
		s' = {
			...s,
			live: if (s.goneA == "yes") "A" else "B",
			goneA: "no",
			goneB: if (s.goneA == "yes") s.goneB else "no",
		},
	}

	action Next = any {
		SignUpB,
		AddNewTagA,
		AddNewTagB,
		AddNewTagElsewhereA,
		AddA,
		AddB,
		RemoveAdmin,
		RestoreAdmin,
	}

	// What we want to be true.

	// A guest has never tagged a phrase.
	val GuestsStaySilent = s.kindB == "guest" implies (s.live != "B" and s.goneB == "no")

	// A phrase and a tag have one link at most, live or removed.
	val OneRowPerPair = and {
		s.live != "none" implies (s.goneA == "no" and s.goneB == "no"),
		not(s.goneA == "yes" and s.goneB == "yes"),
	}
}
