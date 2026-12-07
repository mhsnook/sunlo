// Sunlo message tags: one message_tag, one message, and the
// message_tag_link rows that join them. Only admins write these tables,
// from the admin messages pages and the admin request page, which share
// the same hooks. At most one link of the pair is live; gone says whether
// a removed one exists.
//
// Db guards are enforced by Postgres: row-level security and constraints.
// Untested guards exist only in the app's screens.
module MessageTags {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		tag: str, // "none", "live" or "archived"
		live: str, // "yes" while a live link joins the message and the tag
		gone: str, // "yes" once a removed link exists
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

	// The tag list's archive button sends the flag its copy of the tag implies.
	action ArchiveTagAdmin = all {
		s.tag == "live",
		s' = { ...s, tag: "archived" },
	}

	action RestoreTagAdmin = all {
		s.tag == "archived",
		s' = { ...s, tag: "live" },
	}

	// attachMessageTag: a new link row, never a restore.
	action AttachAdmin = all {
		Untested(s.tag == "live"), // The tag picker lists only tags that are not archived.
		Db(s.live == "no"), // message_tag_link_message_id_tag_slug_live_idx allows one live link per message and tag.
		commit({ ...s, live: "yes" }),
	}

	// detachMessageTag: flag the live link deleted.
	action DetachAdmin = all {
		s.live == "yes",
		Untested(s.tag == "live"), // Badges and the picker show only tags that are not archived, so a link to an archived tag has no remove control.
		s' = { ...s, live: "no", gone: "yes" },
	}

	action Next = any {
		CreateTagAdmin,
		ArchiveTagAdmin,
		RestoreTagAdmin,
		AttachAdmin,
		DetachAdmin,
	}
}
