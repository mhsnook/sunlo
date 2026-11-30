-- Give every realtime-published table that takes updates an updated_at that
-- the server stamps on every write.
--
-- The client skips a server row whose updated_at is older than the row it
-- already holds (src/lib/collections/synced-row.ts), because a realtime frame
-- can arrive after the HTTP response of a later write, and a slow response
-- can arrive after a later write's frame. That ordering only works if
-- updated_at changes on every write.
--
-- Append-only published tables (friend_request_action, user_review_session,
-- user_review_milestone) never overwrite a row, so they are left out.
--
-- 1. The trigger.
--
-- clock_timestamp(), not now(): now() is the transaction's start time, so a
-- write that waited on the row lock could stamp a time earlier than the
-- write it waited for. A row trigger fires after the row is locked.
--
-- On insert the given value stands, capped at the server's clock. Seeds keep
-- their dates in the past, and a client clock that runs ahead cannot stamp a
-- time that makes the next update look older.
create or replace function "public"."set_updated_at" () returns "trigger" language "plpgsql" as $$
begin
	if tg_op = 'INSERT' then
		new.updated_at := least(coalesce(new.updated_at, clock_timestamp()), clock_timestamp());
	else
		new.updated_at := clock_timestamp();
	end if;
	return new;
end;
$$;

alter function "public"."set_updated_at" () owner to "postgres";

grant all on function "public"."set_updated_at" () to "anon";

grant all on function "public"."set_updated_at" () to "authenticated";

grant all on function "public"."set_updated_at" () to "service_role";

-- 2. The column, on the published tables that take updates and lack it.
--
-- A constant default fills existing rows without rewriting them, so the
-- migration fires no UPDATE trigger (upvote counts, notifications) and sends
-- no realtime frame. Existing rows read the migration's time, not their
-- created_at; ordering only needs each row's next write to stamp a later one.
do $$
declare
	t text;
begin
	foreach t in array array[
		'chat_message',
		'comment_phrase_link',
		'comment_upvote',
		'notification',
		'phrase_playlist_upvote',
		'phrase_request_upvote',
		'phrase_tag',
		'playlist_phrase_link'
	] loop
		execute format(
			'alter table "public".%I add column if not exists "updated_at" timestamp with time zone default now() not null',
			t
		);
	end loop;
end;
$$;

-- 3. The soft-delete guard on the link and upvote tables rejects a change to
-- any column but `deleted`. It must also let set_updated_at's stamp through:
-- today it runs first only because its trigger names sort before
-- "set_updated_at".
create or replace function "public"."guard_soft_delete_only" () returns "trigger" language "plpgsql" as $$
begin
  if (to_jsonb(old) - 'deleted' - 'updated_at') is distinct from (to_jsonb(new) - 'deleted' - 'updated_at') then
    raise exception 'This row is immutable except for its deleted flag';
  end if;
  return new;
end;
$$;

-- 4. The trigger on every published table that takes updates.
--
-- user_deck and user_card_review had their own triggers, which stamped now();
-- they move to set_updated_at.
drop trigger if exists "update_user_deck_updated_at" on "public"."user_deck";

drop function if exists "public"."update_user_deck_updated_at" ();

drop trigger if exists "update_user_card_review_updated_at" on "public"."user_card_review";

drop function if exists "public"."update_user_card_review_updated_at" ();

do $$
declare
	t text;
begin
	foreach t in array array[
		'chat_message',
		'comment_phrase_link',
		'comment_upvote',
		'notification',
		'phrase_playlist_upvote',
		'phrase_request_upvote',
		'phrase_tag',
		'playlist_phrase_link',
		'request_comment',
		'user_card',
		'user_card_review',
		'user_deck',
		'user_profile'
	] loop
		execute format(
			'create or replace trigger "set_updated_at" before insert or update on "public".%I for each row execute function "public"."set_updated_at" ()',
			t
		);
	end loop;
end;
$$;
