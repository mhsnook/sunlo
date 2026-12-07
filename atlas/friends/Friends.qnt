// Sunlo friend requests between two people, A and B. Each person holds one
// answer about the other: yes (invite, accept) or no (cancel, decline,
// remove). The log keeps every answer, and a yes counts while it is newer
// than every no in the pair, so a no from either person clears both
// answers. They are friends when both say yes.
module Friends {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		yesA: str, // "yes" while A's yes counts
		yesB: str,
		kindA: str, // "guest" or "member"
		kindB: str,
	}
	var s: State

	// What the app shows, read straight off the two answers.
	val status =
		if (s.yesA == "yes" and s.yesB == "yes") "friends"
		else if (s.yesA == "yes" or s.yesB == "yes") "pending"
		else "unconnected"

	val DBOk = true

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	action Init = s' = { yesA: "no", yesB: "no", kindA: "guest", kindB: "guest" }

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

	// Decline, cancel or unfriend.
	action NoA = all {
		Db(s.kindA == "member"), // Guests cannot send friend actions.
		s' = { ...s, yesA: "no", yesB: "no" },
	}

	action NoB = all {
		Db(s.kindB == "member"), // Guests cannot send friend actions.
		s' = { ...s, yesA: "no", yesB: "no" },
	}

	action Next = any {
		SignUpA,
		SignUpB,
		YesA,
		YesB,
		NoA,
		NoB,
	}

	// A guest has never said yes to anyone.
	val GuestsStaySilent = and {
		s.kindA == "guest" implies s.yesA == "no",
		s.kindB == "guest" implies s.yesB == "no",
	}
}
