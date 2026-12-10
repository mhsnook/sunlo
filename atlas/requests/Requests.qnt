// Sunlo phrase requests: one request by A, the two people's upvotes on it,
// one comment on it by B, and one phrase link on that comment.
// Db guards are enforced by Postgres: row-level security and triggers.
// Untested guards exist only in the app's screens.
module Requests {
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
		Untested(s.req != "deleted"), // The app does not stop this: the select policy still returns a removed request to its owner, and the request page does not check deleted.
		commit({ ...s, upA: "on" }),
	}

	action UpvoteB = all {
		Db(s.kindB == "member"), // Guests cannot add public content.
		Untested(s.req != "deleted"), // The app stops showing a removed request, so its upvote button is gone.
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
		Untested(s.req != "deleted"), // The app stops showing a removed request, so its comment box is gone.
		commit({ ...s, com: "live" }),
	}

	action CommentPhraseB = all {
		s.com == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Untested(s.req != "deleted"), // The app stops showing a removed request, so its comment box is gone.
		commit({ ...s, com: "live", link: "live" }),
	}

	action AttachB = all {
		s.link == "none",
		Db(s.kindB == "member"), // Guests cannot add public content.
		Untested(s.com != "deleted"), // The app offers no edit button on a removed comment.
		commit({ ...s, link: "live" }),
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
