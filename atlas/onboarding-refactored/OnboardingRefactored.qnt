// Sunlo profile onboarding, as it should work: A's user_profile row and the
// needs-onboarding flag in its flags column, and whether A is a guest or
// has an account. handle_new_user creates the row with the flag set when
// the auth user is created, guest or not, and nothing else creates or
// deletes it.
//
// The flag is a nudge. An account that has not finished onboarding uses the
// rest of the app, and the flag may be set back to true.
//
// Db guards are enforced by Postgres: row-level security and triggers.
// Tested guards are in the app and checked by a scene. Untested guards
// exist only in the app's screens.
module OnboardingRefactored {
	// The defenses switched off: a subset of "db", "tested", "untested".
	const Off: Set[str]

	type State = {
		profile: str, // "none", "needs" while the flag is true, "done" once it is false
		kindA: str, // "guest" or "member"
	}
	var s: State

	val DBOk = true

	pure def Db(p: bool): bool = Off.contains("db") or p
	pure def Tested(p: bool): bool = Off.contains("tested") or p
	pure def Untested(p: bool): bool = Off.contains("untested") or p

	action Init = s' = { profile: "needs", kindA: "guest" }

	// The guest converts by email; the uid and the profile row stay.
	action SignUpA = all {
		s.kindA == "guest",
		s' = { ...s, kindA: "member" },
	}

	// /getting-started: username, languages and the flag in one update.
	action FinishA = all {
		s.profile != "none",
		Db(s.kindA == "member"), // A guest cannot choose a username or a photo.
		Tested(s.profile == "needs"), // The page redirects away once the flag is false (onboarding.spec.md, new user follows the nudge).
		s' = { ...s, profile: "done" },
	}

	// The sidebar nudge's dismiss button: the flag only.
	action DismissA = all {
		s.profile != "none",
		Untested(s.kindA == "member"), // The nudge shows only to someone with an account.
		Tested(s.profile == "needs"), // The nudge shows only while the flag is true (onboarding.spec.md and auth.spec.md, new user follows the nudge).
		s' = { ...s, profile: "done" },
	}

	// Setting the flag back to true needs no rule.
	action ReflagA = all {
		s.profile == "done",
		s' = { ...s, profile: "needs" },
	}

	action Next = any {
		SignUpA,
		FinishA,
		DismissA,
		ReflagA,
	}

	// ---- What we want to be true ----

	// Only handle_new_user creates a profile, and nothing deletes one.
	val ProfileStays = s.profile != "none"
}
