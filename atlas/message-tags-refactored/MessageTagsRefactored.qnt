// Sunlo message tags, as they should work: one message_tag, one message,
// and the message_tag_link rows that join them. The message is a request's
// message; only admins write these tables, from the admin messages pages
// and the admin request page. gone says whether a removed link exists.
//
// A removed link is restored, not added again as a new row, so a message
// and a tag have at most one link row. An archived tag takes no new or
// restored links; a link to it can still be removed.
//
// Db guards are enforced by Postgres: row-level security and constraints.
// Untested guards exist only in the app's screens.
module MessageTagsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		tag: str, // "none", "live" or "archived"
		live: str, // "yes" while a live link joins the message and the tag
		gone: str, // "yes" while a removed link exists
	}
	var s: State

	// ---- What the tables can hold ----

	// message_tag_link_tag_slug_fkey: a link needs its tag.
	pure def linkNeedsTag(t: State): bool =
		t.tag == "none" implies (t.live == "no" and t.gone == "no")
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

	// ---- Actions, all by the admin ----

	action Init = s' = { tag: "none", live: "no", gone: "no" }

	action CreateTagAdmin = all {
		Db(s.tag == "none"), // message_tag_pkey allows one tag per slug.
		s' = { ...s, tag: "live" },
	}

	action ArchiveTagAdmin = all {
		s.tag == "live",
		s' = { ...s, tag: "archived" },
	}

	action RestoreTagAdmin = all {
		s.tag == "archived",
		s' = { ...s, tag: "live" },
	}

	// A new link row, for a pair that has never had one.
	action AttachAdmin = all {
		Db(s.tag == "live"), // An archived message_tag cannot be linked.
		Db(s.live == "no"), // message_tag_link_message_id_tag_slug_live_idx allows one live link per message and tag.
		Untested(s.gone == "no"), // A removed link is restored, not added again as a new row.
		commit({ ...s, live: "yes" }),
	}

	// The removed link comes back.
	action RestoreLinkAdmin = all {
		s.gone == "yes",
		Db(s.tag == "live"), // An archived message_tag cannot be linked.
		Db(s.live == "no"), // message_tag_link_message_id_tag_slug_live_idx allows one live link per message and tag.
		commit({ ...s, live: "yes", gone: "no" }),
	}

	// Flag the live link deleted, whether or not its tag is archived.
	action DetachAdmin = all {
		s.live == "yes",
		s' = { ...s, live: "no", gone: "yes" },
	}

	action Next = any {
		CreateTagAdmin,
		ArchiveTagAdmin,
		RestoreTagAdmin,
		AttachAdmin,
		RestoreLinkAdmin,
		DetachAdmin,
	}

	// ---- What we want to be true ----

	// A message and a tag have at most one link row (answer 22).
	val OneRowPerPair = not(s.live == "yes" and s.gone == "yes")
}
