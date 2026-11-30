-- Make the database the only authority on the order of a pair's friend
-- request actions, so the friend_summary fold reads the same on every device.
--
-- 1. The trigger stamps created_at itself. A client could send any time, and
--    one in the future stayed the newest action for good.
-- 2. The trigger locks the pair before it reads the current state, so two
--    concurrent actions are checked one after the other, not against the same
--    snapshot.
-- 3. The view breaks a tie in created_at by id, the same way the client fold
--    (src/features/social/friend-summary-fold.ts) does.
-- 4. Check constraints keep each row on its canonical pair key and stop a user
--    acting on themselves. They are NOT VALID, so existing rows are not checked.
create or replace function "public"."validate_friend_request_action" () returns "trigger" language "plpgsql" security definer
set
	"search_path" to 'public' as $$
declare
  v_current_status text;
  v_pending_by_me boolean;
begin
  -- Held until the transaction ends. The select below runs after the lock is
  -- granted, so it sees an action that another transaction committed meanwhile.
  perform pg_advisory_xact_lock(
    hashtextextended(NEW.uid_less::text || NEW.uid_more::text, 0)
  );

  -- clock_timestamp, not now(): two actions in one transaction stay ordered.
  NEW.created_at := clock_timestamp();

  -- Get current relationship state
  select
    status,
    (most_recent_uid_by = NEW.uid_by)
  into v_current_status, v_pending_by_me
  from friend_summary
  where uid_less = NEW.uid_less and uid_more = NEW.uid_more;

  -- Default if no relationship exists
  v_current_status := coalesce(v_current_status, 'unconnected');
  v_pending_by_me := coalesce(v_pending_by_me, false);

  -- Validate and potentially transform action based on current state.
  -- src/features/social/friendship.ts mirrors these rules for the client.
  case NEW.action_type
    when 'invite' then
      if v_current_status = 'friends' then
        raise exception 'Already friends';
      elsif v_current_status = 'pending' and v_pending_by_me then
        raise exception 'Friend request already sent';
      elsif v_current_status = 'pending' and not v_pending_by_me then
        -- Mutual invite: they already invited me, so my invite = mutual consent → accept
        NEW.action_type := 'accept';
      end if;

    when 'accept' then
      if v_current_status != 'pending' then
        raise exception 'Cannot accept: no pending friend request';
      elsif v_pending_by_me then
        raise exception 'Cannot accept your own friend request';
      end if;

    when 'decline' then
      if v_current_status != 'pending' then
        raise exception 'Cannot decline: no pending friend request';
      elsif v_pending_by_me then
        raise exception 'Cannot decline your own friend request (use cancel instead)';
      end if;

    when 'cancel' then
      if v_current_status != 'pending' then
        raise exception 'Cannot cancel: no pending friend request';
      elsif not v_pending_by_me then
        raise exception 'Cannot cancel a request you did not send (use decline instead)';
      end if;

    when 'remove' then
      if v_current_status != 'friends' then
        raise exception 'Cannot remove: not currently friends';
      end if;

    else
      raise exception 'Invalid action type: %', NEW.action_type;
  end case;

  return NEW;
end;
$$;

create or replace view "public"."friend_summary"
with
	("security_invoker" = 'true') as
select distinct
	on ("a"."uid_less", "a"."uid_more") "a"."uid_less",
	"a"."uid_more",
	case
		when ("a"."action_type" = 'accept'::"public"."friend_request_response") then 'friends'::"text"
		when ("a"."action_type" = 'invite'::"public"."friend_request_response") then 'pending'::"text"
		when (
			"a"."action_type" = any (
				array[
					'decline'::"public"."friend_request_response",
					'cancel'::"public"."friend_request_response",
					'remove'::"public"."friend_request_response"
				]
			)
		) then 'unconnected'::"text"
		else null::"text"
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
order by
	"a"."uid_less",
	"a"."uid_more",
	"a"."created_at" desc,
	"a"."id" desc;

alter table "public"."friend_request_action"
add constraint "friend_request_action_canonical_pair" check (
	"uid_less" is not null
	and "uid_more" is not null
	and "uid_less" < "uid_more"
) not valid,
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
