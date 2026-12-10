// Sunlo phrase tags, as they should work: one tag in a language, one phrase by
// a third person, and the phrase_tag row that links the two, if any, with
// who added it. An admin is a fourth person who is always an admin, so the
// admin has no variable.
// An admin, or the person who added a link, removes it, and removing deletes
// it: a link carries no metadata worth keeping, so there is no removed state
// and nothing to restore. Adding the tag again is an ordinary insert.
// Db guards are the database's to enforce. Untested guards are the app's.
module PhraseTagsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		tag: str, // "none" or "made"
		link: str, // "none", "A" or "B"
		kindB: str, // "guest" or "member"
	}
	var s: State

	// phrase_tag_tag_id_fkey: a link needs its tag.
	pure def linkNeedsTag(t: State): bool = t.tag == "none" implies t.link == "none"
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

	action Init = s' = { tag: "none", link: "none", kindB: "guest" }

	action SignUpB = all {
		s.kindB == "guest",
		s' = { ...s, kindB: "member" },
	}

	// The tags dialog: a name the client does not know is inserted as a new tag,
	// then linked. If the tag insert fails, the client sends no link.
	action AddNewTagA = all {
		Db(s.tag == "none"), // tag_name_lang_key allows one tag of a name per language.
		s' = { ...s, tag: "made", link: "A" },
	}

	action AddNewTagB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.tag == "none"), // tag_name_lang_key allows one tag of a name per language.
		s' = { ...s, tag: "made", link: "B" },
	}

	// A creates the tag on another phrase, so it exists with no link to this one.
	action AddNewTagElsewhereA = all {
		Db(s.tag == "none"), // tag_name_lang_key allows one tag of a name per language.
		s' = { ...s, tag: "made" },
	}

	// The tags dialog offers an existing tag the phrase has no link to.
	action AddA = all {
		Db(s.link == "none"), // A unique index allows one link per phrase and tag.
		commit({ ...s, link: "A" }),
	}

	action AddB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.link == "none"), // A unique index allows one link per phrase and tag.
		commit({ ...s, link: "B" }),
	}

	// The admin phrase page deletes the link.
	action RemoveAdmin = all {
		s.link != "none",
		s' = { ...s, link: "none" },
	}

	// The tags dialog lets the person who added a link remove it.
	action RemoveOwnA = all {
		s.link == "A",
		s' = { ...s, link: "none" },
	}

	action RemoveOwnB = all {
		s.link == "B",
		s' = { ...s, link: "none" },
	}

	action Next = any {
		SignUpB,
		AddNewTagA,
		AddNewTagB,
		AddNewTagElsewhereA,
		AddA,
		AddB,
		RemoveAdmin,
		RemoveOwnA,
		RemoveOwnB,
	}

	// What we want to be true.

	// A guest has never tagged a phrase.
	val GuestsStaySilent = s.kindB == "guest" implies s.link != "B"
}
