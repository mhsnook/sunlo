// Sunlo phrase requests: one request by A, the two people's upvotes on it,
// one comment on it by B, and one phrase link on that comment.
// This is the intended design, from the owner's answers of 7, 9 and 10 Dec
// on #914. Every guard is the database's to enforce. A removed request is
// closed to everyone, its owner included: no new upvotes, comments or
// phrases. A removed comment stays removed, keeps its replies, and its
// phrase links stay removed. A removed phrase link comes back by being
// restored, not added again as a new row.
module RequestsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		req: str, // "none", "live" or "deleted"
		upA: str, // "none", "on" or "off"
		upB: str, // "none", "on" or "off"
		count: str, // "right" or "wrong"
		com: str, // "none", "live" or "deleted"
		link: str, // "none", "live" or "deleted"
		kindB: str, // "guest" or "member"
	}
	var s: State

	// Foreign keys.
	pure def upvoteNeedsRequest(t: State): bool =
		t.req == "none" implies (t.upA == "none" and t.upB == "none")
	pure def commentNeedsRequest(t: State): bool = t.req == "none" implies t.com == "none"
	pure def linkNeedsComment(t: State): bool = t.com == "none" implies t.link == "none"
	pure def countNeedsRequest(t: State): bool = t.req == "none" implies t.count == "right"
	val UpvoteNeedsRequest = upvoteNeedsRequest(s)
	val CommentNeedsRequest = commentNeedsRequest(s)
	val LinkNeedsComment = linkNeedsComment(s)
	val CountNeedsRequest = countNeedsRequest(s)

	pure def dbOk(t: State): bool = and {
		upvoteNeedsRequest(t),
		commentNeedsRequest(t),
		linkNeedsComment(t),
		countNeedsRequest(t),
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

	action Init = s' = {
		req: "none",
		upA: "none",
		upB: "none",
		count: "right",
		com: "none",
		link: "none",
		kindB: "guest",
	}

	action SignUpB = all {
		s.kindB == "guest",
		s' = { ...s, kindB: "member" },
	}

	// The auto-upvote trigger gives the requester the first vote.
	action PostA = all {
		s.req == "none",
		s' = { ...s, req: "live", upA: "on" },
	}

	action DeleteRequestA = all {
		s.req != "none",
		Db(s.req == "live"), // A removed request can no longer be changed by its owner.
		s' = { ...s, req: "deleted" },
	}

	action UpvoteA = all {
		Db(s.req != "deleted"), // A removed request takes no new upvotes.
		commit({ ...s, upA: "on" }),
	}

	action UpvoteB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.req != "deleted"), // A removed request takes no new upvotes.
		commit({ ...s, upB: "on" }),
	}

	action UnvoteA = all {
		s.upA == "on",
		s' = { ...s, upA: "off" },
	}

	action UnvoteB = all {
		s.upB == "on",
		s' = { ...s, upB: "off" },
	}

	action CommentB = all {
		s.com == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.req != "deleted"), // A removed request takes no new comments.
		commit({ ...s, com: "live" }),
	}

	action CommentPhraseB = all {
		s.com == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.req != "deleted"), // A removed request takes no new comments.
		commit({ ...s, com: "live", link: "live" }),
	}

	action AttachB = all {
		s.link == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Db(s.req != "deleted"), // A removed request takes no new phrases.
		Db(s.com != "deleted"), // A removed comment takes no new phrases.
		commit({ ...s, link: "live" }),
	}

	// Adding a phrase whose link was removed restores that link.
	action RestoreLinkB = all {
		s.link == "deleted",
		Db(s.req != "deleted"), // A removed request takes no new phrases.
		Db(s.com != "deleted"), // A removed comment takes no new phrases.
		s' = { ...s, link: "live" },
	}

	action DetachB = all {
		s.link == "live",
		s' = { ...s, link: "deleted" },
	}

	// The cascade trigger flags the comment's links in the same statement.
	action DeleteCommentB = all {
		s.com == "live",
		s' = { ...s, com: "deleted", link: if (s.link == "live") "deleted" else s.link },
	}

	action Next = any {
		SignUpB,
		PostA,
		DeleteRequestA,
		UpvoteA,
		UpvoteB,
		UnvoteA,
		UnvoteB,
		CommentB,
		CommentPhraseB,
		AttachB,
		RestoreLinkB,
		DetachB,
		DeleteCommentB,
	}

	// What we want to be true.

	// The number shown on a request is the number of people upvoting it.
	val CountIsRight = s.count == "right"

	// A removed comment shows no phrases.
	val LinksDieWithComment = s.com == "deleted" implies s.link != "live"

	// A guest has never voted or commented.
	val GuestsStaySilent = s.kindB == "guest" implies (s.upB == "none" and s.com == "none")
}
