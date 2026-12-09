-- meta_language: writes mark it dirty, and a pg_cron job rebuilds it every
-- five minutes when it is dirty. It counts active decks only.
create table if not exists "public"."meta_language_change" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	constraint "meta_language_change_pkey" primary key ("id")
);

alter table "public"."meta_language_change" owner to "postgres";

alter table "public"."meta_language_change" enable row level security;

revoke all on table "public"."meta_language_change"
from
	"anon",
	"authenticated";

drop trigger if exists "refresh_meta_language_on_deck_change" on "public"."user_deck";

drop trigger if exists "refresh_meta_language_on_phrase_change" on "public"."phrase";

drop function if exists "public"."trigger_refresh_meta_language" ();

create or replace function "public"."mark_meta_language_changed" () returns "trigger" language "plpgsql" security definer
set
	"search_path" to '' as $$
begin
	insert into public.meta_language_change default values;
	return null;
end;
$$;

alter function "public"."mark_meta_language_changed" () owner to "postgres";

create or replace trigger "mark_meta_language_on_deck_change"
after insert or delete on "public"."user_deck" for each statement
execute function "public"."mark_meta_language_changed" ();

create or replace trigger "mark_meta_language_on_deck_archive"
after update of "archived" on "public"."user_deck" for each row when ("old"."archived" is distinct from "new"."archived")
execute function "public"."mark_meta_language_changed" ();

create or replace trigger "mark_meta_language_on_phrase_change"
after insert or delete on "public"."phrase" for each statement
execute function "public"."mark_meta_language_changed" ();

-- Same columns as before; learners now skips archived decks.
drop materialized view if exists "public"."meta_language";

create materialized view "public"."meta_language" as
with
	"first" as (
		select
			"l"."lang",
			"l"."name",
			"l"."alias_of",
			(
				select
					"count" (distinct "d"."uid") as "count"
				from
					"public"."user_deck" "d"
				where
					(
						(("l"."lang")::"text" = ("d"."lang")::"text")
						and ("d"."archived" = false)
					)
			) as "learners",
			(
				select
					"count" (distinct "p"."id") as "count"
				from
					"public"."phrase" "p"
				where
					(("l"."lang")::"text" = ("p"."lang")::"text")
			) as "phrases_to_learn"
		from
			"public"."language" "l"
		group by
			"l"."lang",
			"l"."name",
			"l"."alias_of"
	),
	"second" as (
		select
			"first"."lang",
			"first"."name",
			"first"."alias_of",
			"first"."learners",
			"first"."phrases_to_learn",
			("first"."learners" * "first"."phrases_to_learn") as "display_score"
		from
			"first"
		order by
			("first"."learners" * "first"."phrases_to_learn") desc
	)
select
	"second"."lang",
	"second"."name",
	"second"."alias_of",
	"second"."learners",
	"second"."phrases_to_learn",
	"rank" () over (
		order by
			"second"."display_score" desc
	) as "rank",
	"rank" () over (
		order by
			"second"."display_score" desc,
			"second"."name"
	) as "display_order"
from
	"second";

alter table "public"."meta_language" owner to "postgres";

create unique index "idx_meta_language_lang" on "public"."meta_language" using "btree" ("lang");

grant all on table "public"."meta_language" to "anon";

grant all on table "public"."meta_language" to "authenticated";

grant all on table "public"."meta_language" to "service_role";

grant
select
	on table "public"."meta_language" to "admin_reader";

-- The delete comes first: a change that commits after it keeps its row, so
-- the next run rebuilds for it even if this rebuild missed it.
create or replace function "public"."refresh_meta_language" () returns "void" language "plpgsql" security definer
set
	"search_path" to '' as $$
declare
	pending bigint;
begin
	delete from public.meta_language_change;
	get diagnostics pending = row_count;
	if not exists (
		select from pg_catalog.pg_matviews
		where schemaname = 'public' and matviewname = 'meta_language' and ispopulated
	) then
		refresh materialized view public.meta_language;
	elsif pending > 0 then
		refresh materialized view concurrently public.meta_language;
	end if;
end;
$$;

revoke all on function "public"."refresh_meta_language" ()
from
	public,
	"anon",
	"authenticated";

select
	cron.schedule ('refresh-meta-language', '*/5 * * * *', 'select public.refresh_meta_language()');
