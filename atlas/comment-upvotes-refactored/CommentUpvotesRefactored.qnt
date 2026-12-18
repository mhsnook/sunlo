// Sunlo comment upvotes, as they should work: B's phrase request, B's
// comment on it, A's upvote on B's comment, and whether the comment's
// upvote_count is right: the other people's upvotes plus the author's one.
//
// An upvote is there or not: unvoting deletes the row. The author's upvote
// is implicit: it counts, but no row is written for it, and the author does
// not vote or unvote their own comment, so a new comment's count is 1.
// upvote_count is kept beside the rows because other
// people's upvotes are private and show only as a count.
//
// A removed request takes no new comments or upvotes. A removed comment
// stays removed and shows no thumb. An upvote can always be taken back.
//
// Db guards are enforced by Postgres: row-level security, constraints and
// triggers. Untested guards exist only in the app's screens.
module CommentUpvotesRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		req: str, // "live" or "deleted"
		com: str, // "none", "live" or "removed"
		upA: str, // "none" or "on": A's upvote row
		count: str, // "right" while upvote_count is the other people's upvote rows plus one, else "wrong"
		kindA: str, // "guest" or "member"
	}
	var s: State

	// ---- What the tables can hold ----

	// comment_upvote_comment_id_fkey: an upvote needs its comment.
	pure def upvoteNeedsComment(t: State): bool = t.com == "none" implies t.upA == "none"
	val UpvoteNeedsComment = upvoteNeedsComment(s)

	pure def countNeedsComment(t: State): bool = t.com == "none" implies t.count == "right"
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

	// create_comment_with_phrases inserts the comment, and no upvote.
	action CommentB = all {
		s.com == "none",
		Db(s.req == "live"), // A removed request takes no new comments.
		commit({ ...s, com: "live" }),
	}

	// blank_removed_comment empties the content; the upvotes stay. There is
	// no way back.
	action RemoveCommentB = all {
		s.com == "live",
		s' = { ...s, com: "removed" },
	}

	action UpvoteA = all {
		Db(s.kindA == "member"), // Guests cannot add public content.
		Db(s.req == "live"), // A removed request takes no new upvotes.
		Db(s.upA == "none"), // comment_upvote_pkey allows one upvote per person and comment.
		Untested(s.com == "live"), // A removed comment shows no thumb.
		commit({ ...s, upA: "on" }),
	}

	// Deletes the row. Never refused.
	action UnvoteA = all {
		s.upA == "on",
		s' = { ...s, upA: "none" },
	}

	action Next = any {
		SignUpA,
		DeleteRequestB,
		CommentB,
		RemoveCommentB,
		UpvoteA,
		UnvoteA,
	}

	// ---- What we want to be true ----

	// upvote_count is the other people's upvotes plus the author's implicit
	// one (section 9).
	val CountIsRight = s.count == "right"

	// A guest has never upvoted (docs/database.md: anonymous users write their
	// own user_ tables and nothing else).
	val GuestsStaySilent = s.kindA == "guest" implies s.upA == "none"
}
