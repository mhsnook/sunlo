// Sunlo read receipts: one chat message from A to B, one notification for B
// about something A did, and whether A and B are friends.
// The notification comes from the trigger notify_on_translation: A adds a
// translation to a phrase B added. Clients cannot insert notifications.
// Db guards are enforced by Postgres: row-level security.
module ReadReceipts {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		fr: str, // "friends" or "apart"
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

	action SendA = all {
		s.msg == "none",
		Db(s.fr == "friends"), // The insert policy calls are_friends.
		s' = { ...s, msg: "unread" },
	}

	// The chat page marks the friend's unread messages read whatever the
	// friendship's status is, so ReadB has no guard on fr.
	action ReadB = all {
		s.msg != "none",
		Untested(s.msg == "unread"), // markChatRead sends only the friend's messages whose read_at is null; the update policy would stamp a read message again.
		s' = { ...s, msg: "read" },
	}

	action TranslateA = all {
		s.nt == "none",
		s' = { ...s, nt: "unread" },
	}

	action ReadNoticeB = all {
		s.nt != "none",
		Untested(s.nt == "unread"), // The notification list marks a notification read only while it is unread; the update policy would stamp a read one again.
		s' = { ...s, nt: "read" },
	}

	action Next = any {
		UnfriendA,
		SendA,
		ReadB,
		TranslateA,
		ReadNoticeB,
	}
}
