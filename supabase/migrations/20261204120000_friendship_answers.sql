-- Read a friendship from each person's answers, and stop refusing actions.
--
-- Each person owns one answer about the pair: "yes" (invite, accept) or "no"
-- (cancel, decline, remove). A "yes" counts while it is newer than every
-- "no" in the pair, and two people are friends when both have a "yes" that
-- counts.
--
-- 1. The validation trigger goes. The server stores every action, so the
--    client can show an action before the server stores it.
-- 2. A new trigger caps created_at at the server's clock. A stamp from the
--    future stayed the newest action for good; a stamp from the past only
--    weakens its writer's own answer, and seeds keep their dates. The column
--    default becomes clock_timestamp() too, because now() is the start of the
--    transaction: a later insert in the same transaction would stamp a time
--    before a capped one.
-- 3. Check constraints keep each row on its canonical pair key, stop a user
--    acting on themselves, and require an action type. They are NOT VALID,
--    so existing rows are not checked.
-- 4. friend_summary reads the status with the new rule. Its columns do not
--    change, so are_friends() and the chat policy keep working. A row with
--    no action type is not an answer, so the view skips it.
--
-- Every log the old trigger allowed reads the same under the new rule, as long
-- as its actions were inserted one at a time. The old trigger took no lock, so
-- two concurrent actions could both pass it, and such a log can read
-- differently. Production had no pair whose status changes.
-- 1.
drop trigger if exists "trigger_validate_friend_request_action" on "public"."friend_request_action";

drop function if exists "public"."validate_friend_request_action" ();

-- 2.
create or replace function "public"."cap_friend_request_action_created_at" () returns "trigger" language "plpgsql" as $$
begin
	new.created_at := least(coalesce(new.created_at, clock_timestamp()), clock_timestamp());
	return new;
end;
$$;

alter function "public"."cap_friend_request_action_created_at" () owner to "postgres";

grant all on function "public"."cap_friend_request_action_created_at" () to "anon";

grant all on function "public"."cap_friend_request_action_created_at" () to "authenticated";

grant all on function "public"."cap_friend_request_action_created_at" () to "service_role";

alter table "public"."friend_request_action"
alter column "created_at"
set default "clock_timestamp" ();

create or replace trigger "trigger_cap_friend_request_action_created_at"
before insert on "public"."friend_request_action" for each row
execute function "public"."cap_friend_request_action_created_at" ();

-- 3.
alter table "public"."friend_request_action"
add constraint "friend_request_action_canonical_pair" check (
	"uid_less" is not null
	and "uid_more" is not null
	and "uid_less" < "uid_more"
) not valid;

alter table "public"."friend_request_action"
add constraint "friend_request_action_parties" check (
	(
		"uid_by" = "uid_less"
		and "uid_for" = "uid_more"
	)
	or (
		"uid_by" = "uid_more"
		and "uid_for" = "uid_less"
	)
) not valid;

alter table "public"."friend_request_action"
add constraint "friend_request_action_has_type" check ("action_type" is not null) not valid;

-- 4.
create or replace view "public"."friend_summary"
with
	("security_invoker" = 'true') as
select distinct
	on ("a"."uid_less", "a"."uid_more") "a"."uid_less",
	"a"."uid_more",
	case
	-- The newest action is a "no": no "yes" is newer than it.
		when "a"."action_type" in ('decline', 'cancel', 'remove') then 'unconnected'::"text"
		-- The newest action is a "yes", so its writer is asking. The other
		-- person is asking too if they have a "yes" newer than every "no".
		when exists (
			select
				1
			from
				"public"."friend_request_action" "y"
			where
				"y"."uid_less" = "a"."uid_less"
				and "y"."uid_more" = "a"."uid_more"
				and "y"."uid_by" = "a"."uid_for"
				and "y"."action_type" in ('invite', 'accept')
				and not exists (
					select
						1
					from
						"public"."friend_request_action" "n"
					where
						"n"."uid_less" = "a"."uid_less"
						and "n"."uid_more" = "a"."uid_more"
						and "n"."action_type" in ('decline', 'cancel', 'remove')
						and ("n"."created_at", "n"."id") > ("y"."created_at", "y"."id")
				)
		) then 'friends'::"text"
		else 'pending'::"text"
	end as "status",
	"a"."created_at" as "most_recent_created_at",
	"a"."uid_by" as "most_recent_uid_by",
	"a"."uid_for" as "most_recent_uid_for",
	"a"."action_type" as "most_recent_action_type",
	case
		when ("a"."uid_by" = "auth"."uid" ()) then "a"."uid_for"
		else "a"."uid_by"
	end as "uid"
from
	"public"."friend_request_action" "a"
where
	"a"."action_type" is not null
order by
	"a"."uid_less",
	"a"."uid_more",
	"a"."created_at" desc,
	"a"."id" desc;
