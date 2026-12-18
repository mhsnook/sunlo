-- Language counts live on language, recounted by triggers, and stream over
-- realtime. They replace the materialized view meta_language.
drop trigger if exists "refresh_meta_language_on_deck_change" on "public"."user_deck";

drop trigger if exists "refresh_meta_language_on_phrase_change" on "public"."phrase";

drop function if exists "public"."trigger_refresh_meta_language" ();

drop function if exists "public"."refresh_meta_language" ();

drop materialized view if exists "public"."meta_language";

alter table "public"."language"
add column if not exists "learners" integer default 0 not null,
add column if not exists "phrases_to_learn" integer default 0 not null,
add column if not exists "updated_at" timestamp with time zone default "now" () not null;

comment on column "public"."language"."learners" is 'People with an active deck in the language. Triggers keep it; an alias language holds 0';

comment on column "public"."language"."phrases_to_learn" is 'Phrases in the language, archived ones included. Triggers keep it; an alias language holds 0';

create or replace trigger "set_updated_at"
before insert or update on "public"."language" for each row
execute function "public"."set_updated_at" ();

-- The lock comes first, in its own statement: a writer that waited for it
-- then counts with a snapshot that includes the rows of the writer it
-- waited for.
create or replace function "public"."recount_language" ("langs" character varying[]) returns "void" language "plpgsql"
set
	"search_path" to '' as $$
begin
	perform 1 from public.language
	where lang = any(langs) and alias_of is null
	order by lang
	for no key update;

	update public.language l
	set
		learners = c.learners,
		phrases_to_learn = c.phrases_to_learn
	from (
		select
			x.lang,
			(select count(*) from public.user_deck d where d.lang = x.lang and not d.archived)::integer as learners,
			(select count(*) from public.phrase p where p.lang = x.lang)::integer as phrases_to_learn
		from public.language x
		where x.lang = any(langs) and x.alias_of is null
	) c
	where l.lang = c.lang
		and (l.learners, l.phrases_to_learn) is distinct from (c.learners, c.phrases_to_learn);
end;
$$;

alter function "public"."recount_language" ("langs" character varying[]) owner to "postgres";

revoke all on function "public"."recount_language" ("langs" character varying[])
from
	public,
	"anon",
	"authenticated";

create or replace function "public"."recount_language_after_change" () returns "trigger" language "plpgsql" security definer
set
	"search_path" to '' as $$
begin
	if tg_op = 'INSERT' then
		perform public.recount_language(array(select distinct lang from new_rows));
	elsif tg_op = 'DELETE' then
		perform public.recount_language(array(select distinct lang from old_rows));
	else
		perform public.recount_language(array(
			select distinct n.lang
			from new_rows n
			join old_rows o on o.id = n.id
			where n.archived is distinct from o.archived
		));
	end if;
	return null;
end;
$$;

alter function "public"."recount_language_after_change" () owner to "postgres";

create or replace trigger "recount_language_on_deck_insert"
after insert on "public"."user_deck" referencing new table as "new_rows" for each statement
execute function "public"."recount_language_after_change" ();

create or replace trigger "recount_language_on_deck_delete"
after delete on "public"."user_deck" referencing old table as "old_rows" for each statement
execute function "public"."recount_language_after_change" ();

create or replace trigger "recount_language_on_deck_update"
after update on "public"."user_deck" referencing old table as "old_rows" new table as "new_rows" for each statement
execute function "public"."recount_language_after_change" ();

create or replace trigger "recount_language_on_phrase_insert"
after insert on "public"."phrase" referencing new table as "new_rows" for each statement
execute function "public"."recount_language_after_change" ();

create or replace trigger "recount_language_on_phrase_delete"
after delete on "public"."phrase" referencing old table as "old_rows" for each statement
execute function "public"."recount_language_after_change" ();

select
	public.recount_language (
		array(
			select
				lang
			from
				public.language
		)
	);

do $$
begin
	if not exists (
		select 1 from pg_publication_tables
		where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'language'
	) then
		alter publication supabase_realtime add table only public.language;
	end if;
end $$;
