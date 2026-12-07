// Sunlo comment upvotes: B's phrase request, B's comment on it (top level
// or a reply under another comment of B's), A's and B's upvotes on B's
// comment, and whether the comment's upvote_count matches its live
// upvotes. A comment value says where it sits and whether it was removed:
// "replyGone" is a removed reply.
//
// Db guards are enforced by Postgres: row-level security, constraints and
// triggers. Untested guards exist only in the app's screens.
module CommentUpvotes {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		req: str, // "live" or "deleted"
		com: str, // "none", "top", "reply", "topGone" or "replyGone"
		upA: str, // "none", "on" or "off": A's upvote row and its deleted flag
		upB: str,
		count: str, // "right" while upvote_count matches the live upvotes, else "wrong"
		kindA: str, // "guest" or "member"
	}
	var s: State

	// The comment values that are not removed.
	pure val liveComments = Set("top", "reply")

	// ---- What the tables can hold ----

	// comment_upvote_comment_id_fkey: an upvote needs its comment.
	pure def upvoteNeedsComment(t: State): bool =
		t.com == "none" implies (t.upA == "none" and t.upB == "none")
	val UpvoteNeedsComment = upvoteNeedsComment(s)

	pure def countNeedsComment(t: State): bool =
		t.com == "none" implies t.count == "right"
	val CountNeedsComment = countNeedsComment(s)

	pure def dbOk(t: State): bool = and {
		upvoteNeedsComment(t),
		countNeedsComment(t),
	}
	val DBOk = dbOk(s)

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	// Store the next state, unless it breaks a constraint the tables enforce.
	action commit(t: State): bool = all {
		Off.contains("db") or dbOk(t),
		s' = t,
	}

	// ---- Actions ----

	action Init = s' = {
		req: "live",
		com: "none",
		upA: "none",
		upB: "none",
		count: "right",
		kindA: "guest",
	}

	// A's anonymous session for the coach, before A signs up, stands for a guest.
	action SignUpA = all {
		s.kindA == "guest",
		s' = { ...s, kindA: "member" },
	}

	action DeleteRequestB = all {
		s.req == "live",
		s' = { ...s, req: "deleted" },
	}

	// create_comment_with_phrases inserts the comment and B's own upvote.
	// B owns the request: the select policy returns the owner's removed rows,
	// and the request page does not check deleted, so B's comment box and
	// thumbs stay on a removed request. B's actions have no guard on req.
	action CommentB = all {
		s.com == "none",
		s' = { ...s, com: "top", upB: "on" },
	}

	action ReplyB = all {
		s.com == "none",
		s' = { ...s, com: "reply", upB: "on" },
	}

	// blank_removed_comment empties the content; the upvotes stay.
	action RemoveCommentB = all {
		liveComments.contains(s.com),
		s' = { ...s, com: if (s.com == "top") "topGone" else "replyGone" },
	}

	// The thumb on a comment A's client holds no upvote row for: an upsert,
	// which also revives a removed row the client has not loaded.
	action UpvoteA = all {
		Db(s.kindA == "member"), // Guests cannot add public content.
		Untested(s.req == "live"), // A's client drops a removed request once it refetches requests; phrase_request is not on realtime.
		Untested(s.com != "topGone"), // A removed top-level comment shows a notice and no thumb; a removed reply still shows one.
		Untested(s.upA == "none"), // The client upserts only when its copy has no row for the comment; otherwise it flips deleted.
		commit({ ...s, upA: "on" }),
	}

	// The thumb on a comment A has an upvote row for: flip deleted.
	action UnvoteA = all {
		s.upA == "on",
		Untested(s.req == "live"), // A's client drops a removed request once it refetches requests; phrase_request is not on realtime.
		Untested(s.com != "topGone"), // A removed top-level comment shows no thumb.
		s' = { ...s, upA: "off" },
	}

	action RevoteA = all {
		s.upA == "off",
		Untested(s.req == "live"), // A's client drops a removed request once it refetches requests; phrase_request is not on realtime.
		Untested(s.com != "topGone"), // A removed top-level comment shows no thumb.
		s' = { ...s, upA: "on" },
	}

	action UnvoteB = all {
		s.upB == "on",
		Untested(s.com != "topGone"), // A removed top-level comment shows no thumb.
		s' = { ...s, upB: "off" },
	}

	action RevoteB = all {
		s.upB == "off",
		Untested(s.com != "topGone"), // A removed top-level comment shows no thumb.
		s' = { ...s, upB: "on" },
	}

	action Next = any {
		SignUpA,
		DeleteRequestB,
		CommentB,
		ReplyB,
		RemoveCommentB,
		UpvoteA,
		UnvoteA,
		RevoteA,
		UnvoteB,
		RevoteB,
	}

	// ---- What we want to be true ----

	// upvote_count stays in step (checked Ideal item, docs/state-machines.md
	// section 9).
	val CountIsRight = s.count == "right"

	// A guest has never upvoted (docs/database.md: anonymous users write their
	// own user_ tables and nothing else).
	val GuestsStaySilent = s.kindA == "guest" implies s.upA == "none"
}
