-- A guest picks a display name when they sign up (GuestSignupForm), but
-- guard_anonymous_profile refuses it while they are a guest, so the client
-- stores it in the auth user's metadata. Confirming the email copies it to the
-- profile in the same transaction, whichever tab or device opens the link.
--
-- Undo: drop trigger "on_auth_user_confirmed_claim_username" on "auth"."users";
-- drop function "public"."claim_guest_username" ();
create or replace function "public"."claim_guest_username" () returns "trigger" language "plpgsql" security definer as $$
declare
	pending text := nullif(btrim(new.raw_user_meta_data ->> 'username'), '');
begin
	if pending is not null then
		update "public"."user_profile"
		set "username" = pending
		where "uid" = new.id and "username" is null;
	end if;
	return new;
exception
	-- An error here would also fail the email confirmation. If someone took the
	-- name first, the profile keeps no name, and onboarding asks for one.
	when unique_violation or check_violation then
		return new;
end;
$$;

alter function "public"."claim_guest_username" () owner to "postgres";

-- Named to sort after "on_auth_user_confirmed": Postgres fires triggers on
-- the same event in name order, and that one creates the profile row for an
-- email signup.
create or replace trigger "on_auth_user_confirmed_claim_username"
after update of "email_confirmed_at" on "auth"."users" for each row when (
	old."email_confirmed_at" is null
	and new."email_confirmed_at" is not null
)
execute function "public"."claim_guest_username" ();
