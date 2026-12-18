// Sunlo read receipts, refactored: one chat message from A to B, one
// notification for B about something A did, and whether A and B are friends.
// The notification comes from the trigger notify_on_translation: A adds a
// translation to a phrase B added. Clients cannot insert notifications.
// This is the intended design. No read receipt is sent or stored while the
// two are not friends; that is the database's to enforce. If they become
// friends again, opening the thread marks the messages then.
module ReadReceiptsRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		fr: str, // "friends", "apart" or "pending"
		msg: str, // "none", "unread" or "read"
		nt: str, // "none", "unread" or "read"
	}
	var s: State

	// No constraint of the tables reads these variables. The checks that a
	// message has two different people and that nobody notifies themselves
	// hold for every row the model follows.
	val DBOk = true

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	action Init = s' = { fr: "friends", msg: "none", nt: "none" }

	action UnfriendA = all {
		s.fr == "friends",
		s' = { ...s, fr: "apart" },
	}

	// Becoming friends again, as the friends machine does it: A invites and
	// B accepts. Their own guards belong to that machine.
	action InviteA = all {
		s.fr == "apart",
		s' = { ...s, fr: "pending" },
	}

	action AcceptB = all {
		s.fr == "pending",
		s' = { ...s, fr: "friends" },
	}

	action SendA = all {
		s.msg == "none",
		Db(s.fr == "friends"), // The insert policy calls are_friends.
		s' = { ...s, msg: "unread" },
	}

	action ReadB = all {
		s.msg != "none",
		Untested(s.msg == "unread"), // markChatRead sends only the friend's messages whose read_at is null; the update policy would stamp a read message again.
		Db(s.fr == "friends"), // No read receipt is stored while the two are not friends.
		s' = { ...s, msg: "read" },
	}

	action TranslateA = all {
		s.nt == "none",
		s' = { ...s, nt: "unread" },
	}

	// A notification is not between friends, so reading one has no guard on fr.
	action ReadNoticeB = all {
		s.nt != "none",
		Untested(s.nt == "unread"), // The notification list marks a notification read only while it is unread; the update policy would stamp a read one again.
		s' = { ...s, nt: "read" },
	}

	action Next = any {
		UnfriendA,
		InviteA,
		AcceptB,
		SendA,
		ReadB,
		TranslateA,
		ReadNoticeB,
	}
}
