// Sunlo message tags, as they should work: one message_tag, one message,
// and the message_tag_link row that joins them, if any. The message is a
// request's message; only admins write these tables, from the admin
// messages pages and the admin request page.
//
// Removing a link deletes it: a link carries no metadata worth keeping, so
// there is no removed state and nothing to restore. Tagging the message
// again is an ordinary insert. An archived tag takes no new link; a link to
// it can still be removed.
//
// Db guards are enforced by Postgres: row-level security and constraints.
module MessageTagsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		tag: str, // "none", "live" or "archived"
		link: str, // "yes" while a link joins the message and the tag
	}
	var s: State

	// ---- What the tables can hold ----

	// message_tag_link_tag_slug_fkey: a link needs its tag.
	pure def linkNeedsTag(t: State): bool = t.tag == "none" implies t.link == "no"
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

	action Init = s' = { tag: "none", link: "no" }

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

	action AttachAdmin = all {
		Db(s.tag == "live"), // An archived message_tag cannot be linked.
		Db(s.link == "no"), // A unique index allows one link per message and tag.
		commit({ ...s, link: "yes" }),
	}

	// Deletes the link, whether or not its tag is archived.
	action DetachAdmin = all {
		s.link == "yes",
		s' = { ...s, link: "no" },
	}

	action Next = any {
		CreateTagAdmin,
		ArchiveTagAdmin,
		RestoreTagAdmin,
		AttachAdmin,
		DetachAdmin,
	}
}
