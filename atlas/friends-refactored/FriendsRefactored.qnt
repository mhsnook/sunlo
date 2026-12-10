// This is the intended design, from the owner's answers of 7 and 9 Dec on #914.
// Friend requests work as they do today. Only friends can message each other,
// and only friends send read receipts. Removing a friend does not hide the
// messages they already exchanged.
module FriendsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		yesA: str, // "yes" while A's yes counts
		yesB: str,
		kindA: str, // "guest" or "member"
		kindB: str,
		msg: str, // A's message to B: "none", "unread" or "read"
	}
	var s: State

	val friends = s.yesA == "yes" and s.yesB == "yes"

	val DBOk = true

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	action Init = s' = { yesA: "no", yesB: "no", kindA: "guest", kindB: "guest", msg: "none" }

	action SignUpA = all {
		s.kindA == "guest",
		s' = { ...s, kindA: "member" },
	}

	action SignUpB = all {
		s.kindB == "guest",
		s' = { ...s, kindB: "member" },
	}

	// Invite, or accept if the other person already said yes.
	action YesA = all {
		Db(s.kindA == "member"), // Guests cannot send friend actions.
		s' = { ...s, yesA: "yes" },
	}

	action YesB = all {
		Db(s.kindB == "member"), // Guests cannot send friend actions.
		s' = { ...s, yesB: "yes" },
	}

	// Decline, cancel or unfriend. The messages stay where they are.
	action NoA = all {
		Db(s.kindA == "member"), // Guests cannot send friend actions.
		s' = { ...s, yesA: "no", yesB: "no" },
	}

	action NoB = all {
		Db(s.kindB == "member"), // Guests cannot send friend actions.
		s' = { ...s, yesA: "no", yesB: "no" },
	}

	action SendA = all {
		s.msg == "none",
		Db(s.kindA == "member"), // Guests cannot send messages.
		Db(friends), // Only friends can message each other.
		s' = { ...s, msg: "unread" },
	}

	action ReadB = all {
		s.msg == "unread",
		Db(friends), // No read receipt while the two are not friends.
		s' = { ...s, msg: "read" },
	}

	action Next = any {
		SignUpA,
		SignUpB,
		YesA,
		YesB,
		NoA,
		NoB,
		SendA,
		ReadB,
	}

	// A guest has never said yes to anyone, or sent a message.
	val GuestsStaySilent = and {
		s.kindA == "guest" implies (s.yesA == "no" and s.msg == "none"),
		s.kindB == "guest" implies s.yesB == "no",
	}
}
