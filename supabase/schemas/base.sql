set
	statement_timeout = 0;

set
	lock_timeout = 0;

set
	idle_in_transaction_session_timeout = 0;

set
	client_encoding = 'UTF8';

set
	standard_conforming_strings = on;

select
	pg_catalog.set_config ('search_path', '', false);

set
	check_function_bodies = false;

set
	xmloption = content;

set
	client_min_messages = warning;

set
	row_security = off;

create extension if not exists "pg_cron"
with
	schema "pg_catalog";

create extension if not exists "pg_net"
with
	schema "extensions";

create extension if not exists "pgsodium";

create schema if not exists "admin";

alter schema "admin" owner to "postgres";

alter schema "public" owner to "postgres";

create extension if not exists "pg_graphql"
with
	schema "graphql";

create extension if not exists "pg_stat_statements"
with
	schema "extensions";

create extension if not exists "pg_trgm"
with
	schema "public";

create extension if not exists "pgcrypto"
with
	schema "extensions";

create extension if not exists "supabase_vault"
with
	schema "vault";

create extension if not exists "uuid-ossp"
with
	schema "extensions";

create extension if not exists "vector"
with
	schema "public";

create type "public"."card_direction" as enum('forward', 'reverse');

alter type "public"."card_direction" owner to "postgres";

create type "public"."card_status" as enum('active', 'learned', 'skipped');

alter type "public"."card_status" owner to "postgres";

comment on type "public"."card_status" is 'card status is either active, learned or skipped';

create type "public"."chat_message_type" as enum('recommendation', 'accepted', 'request', 'playlist');

alter type "public"."chat_message_type" owner to "postgres";

create type "public"."friend_request_response" as enum('accept', 'decline', 'cancel', 'remove', 'invite');

alter type "public"."friend_request_response" owner to "postgres";

create type "public"."language_proficiency" as enum('fluent', 'proficient', 'beginner');

alter type "public"."language_proficiency" owner to "postgres";

create type "public"."learning_goal" as enum('moving', 'family', 'visiting');

alter type "public"."learning_goal" owner to "postgres";

comment on type "public"."learning_goal" is 'why are you learning this language?';

create type "public"."notification_type" as enum('request_commented', 'comment_replied', 'phrase_translated', 'phrase_referenced', 'request_upvoted', 'change_suggested');

alter type "public"."notification_type" owner to "postgres";

create or replace function "public"."are_friends" ("uid1" "uuid", "uid2" "uuid") returns boolean language "sql" security definer as $$
  SELECT EXISTS (
    SELECT 1
    FROM public.friend_summary
    WHERE
      status = 'friends' AND
      (
        (uid_less = uid1 AND uid_more = uid2) OR
        (uid_less = uid2 AND uid_more = uid1)
      )
  );
$$;

alter function "public"."are_friends" ("uid1" "uuid", "uid2" "uuid") owner to "postgres";

create or replace function "public"."auto_upvote_new_request" () returns "trigger" language "plpgsql" as $$
BEGIN
  INSERT INTO phrase_request_upvote (request_id, uid)
  VALUES (NEW.id, NEW.requester_uid)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

alter function "public"."auto_upvote_new_request" () owner to "postgres";

create or replace function "public"."blank_removed_comment" () returns "trigger" language "plpgsql" as $$
begin
  new.content = '';
  return new;
end;
$$;

alter function "public"."blank_removed_comment" () owner to "postgres";

create or replace function "public"."bump_phrase_updated_at" () returns "trigger" language "plpgsql" as $$
begin
	new.updated_at := clock_timestamp();
	return new;
end;
$$;

alter function "public"."bump_phrase_updated_at" () owner to "postgres";

create or replace function "public"."cascade_soft_delete_comment" () returns "trigger" language "plpgsql" security definer as $$
begin
  update public.comment_phrase_link
  set deleted = true
  where comment_id = new.id and deleted = false;

  return null;
end;
$$;

alter function "public"."cascade_soft_delete_comment" () owner to "postgres";

create or replace function "public"."cap_friend_request_action_created_at" () returns "trigger" language "plpgsql" as $$
begin
	new.created_at := least(coalesce(new.created_at, clock_timestamp()), clock_timestamp());
	return new;
end;
$$;

alter function "public"."cap_friend_request_action_created_at" () owner to "postgres";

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

create or replace function "public"."create_comment_with_phrases" (
	"p_request_id" "uuid",
	"p_content" "text",
	"p_parent_comment_id" "uuid" default null::"uuid",
	"p_phrase_ids" "uuid" [] default array[]::"uuid" []
) returns "json" language "plpgsql" as $$
DECLARE
  v_comment_id uuid;
  v_new_comment request_comment;
BEGIN
  -- Validate that either content or phrases are provided
  IF (p_content IS NULL OR trim(p_content) = '') AND (p_phrase_ids IS NULL OR array_length(p_phrase_ids, 1) IS NULL) THEN
    RAISE EXCEPTION 'Comment must have either content or attached phrases';
  END IF;

  -- Insert the comment (works for both top-level and replies)
  INSERT INTO request_comment (request_id, parent_comment_id, content)
  VALUES (p_request_id, p_parent_comment_id, p_content)
  RETURNING * INTO v_new_comment;

  v_comment_id := v_new_comment.id;

  -- Auto-upvote by creator
  INSERT INTO comment_upvote (comment_id, uid)
  VALUES (v_comment_id, auth.uid())
  ON CONFLICT DO NOTHING;

  -- Re-read to get updated upvote_count after trigger fires
  SELECT * INTO v_new_comment FROM request_comment WHERE id = v_comment_id;

  -- Link phrases to comment (max 4)
  IF p_phrase_ids IS NOT NULL AND array_length(p_phrase_ids, 1) > 0 THEN
    IF array_length(p_phrase_ids, 1) > 4 THEN
      RAISE EXCEPTION 'Cannot attach more than 4 phrases to a comment';
    END IF;

    INSERT INTO comment_phrase_link (request_id, comment_id, phrase_id)
    SELECT p_request_id, v_comment_id, unnest(p_phrase_ids);
  END IF;

  -- Return the comment and links
  RETURN json_build_object(
    'request_comment', row_to_json(v_new_comment),
    'comment_phrase_links', (
      SELECT coalesce(json_agg(l), '[]'::json)
      FROM comment_phrase_link l
      WHERE l.comment_id = v_comment_id
    )
  );
END;
$$;

alter function "public"."create_comment_with_phrases" ("p_request_id" "uuid", "p_content" "text", "p_parent_comment_id" "uuid", "p_phrase_ids" "uuid" []) owner to "postgres";

create or replace function "public"."create_orphan_message" () returns "uuid" language "plpgsql" security definer as $$
declare
  new_id uuid;
begin
  insert into public.message default values returning id into new_id;
  return new_id;
end;
$$;

alter function "public"."create_orphan_message" () owner to "postgres";

create or replace function "public"."create_playlist_with_links" (
	"lang" "text",
	"title" "text",
	"description" "text" default null::"text",
	"href" "text" default null::"text",
	"cover_image_path" "text" default null::"text",
	"phrases" "jsonb" default '[]'::"jsonb"
) returns "json" language "plpgsql" as $$
DECLARE
  v_playlist_id uuid;
  v_new_playlist phrase_playlist;
  v_phrase_item jsonb;
  v_link_record playlist_phrase_link;
  v_links playlist_phrase_link[] := '{}';
BEGIN
  -- Insert the playlist
  INSERT INTO phrase_playlist (title, description, href, cover_image_path, lang)
  VALUES (title, description, href, cover_image_path, lang)
  RETURNING * INTO v_new_playlist;

  v_playlist_id := v_new_playlist.id;

  -- Auto-upvote by creator
  INSERT INTO phrase_playlist_upvote (playlist_id, uid)
  VALUES (v_playlist_id, auth.uid())
  ON CONFLICT DO NOTHING;

  -- Re-read to get updated upvote_count after trigger fires
  SELECT * INTO v_new_playlist FROM phrase_playlist WHERE id = v_playlist_id;

  -- Insert phrase links
  IF phrases IS NOT NULL AND jsonb_array_length(phrases) > 0 THEN
    FOR v_phrase_item IN SELECT * FROM jsonb_array_elements(phrases)
    LOOP
      INSERT INTO playlist_phrase_link (
        playlist_id,
        phrase_id,
        href,
        "order"
      ) VALUES (
        v_playlist_id,
        (v_phrase_item->>'phrase_id')::uuid,
        v_phrase_item->>'href',
        (v_phrase_item->>'order')::double precision
      )
      RETURNING * INTO v_link_record;

      v_links := array_append(v_links, v_link_record);
    END LOOP;
  END IF;

  -- Return the playlist and links
  RETURN json_build_object(
    'playlist', row_to_json(v_new_playlist),
    'links', (
      SELECT coalesce(json_agg(l), '[]'::json)
      FROM unnest(v_links) AS l
    )
  );
END;
$$;

alter function "public"."create_playlist_with_links" ("lang" "text", "title" "text", "description" "text", "href" "text", "cover_image_path" "text", "phrases" "jsonb") owner to "postgres";

create or replace function "public"."guard_anonymous_profile" () returns "trigger" language "plpgsql" as $$
begin
	if public.is_anonymous()
		and (
			new.username is distinct from old.username
			or new.avatar_path is distinct from old.avatar_path
		)
	then
		raise exception 'Sign up to choose a username or a photo' using errcode = '42501';
	end if;
	return new;
end;
$$;

alter function "public"."guard_anonymous_profile" () owner to "postgres";

create or replace function "public"."guard_soft_delete_only" () returns "trigger" language "plpgsql" as $$
begin
  if (to_jsonb(old) - 'deleted' - 'updated_at') is distinct from (to_jsonb(new) - 'deleted' - 'updated_at') then
    raise exception 'This row is immutable except for its deleted flag';
  end if;
  return new;
end;
$$;

alter function "public"."guard_soft_delete_only" () owner to "postgres";

create or replace function "public"."handle_new_user" () returns "trigger" language "plpgsql" security definer as $$
begin
	insert into "public"."user_profile" ("uid", "flags")
	values (new.id, '{"needs-onboarding": true}'::jsonb)
	on conflict ("uid") do nothing;
	return new;
end;
$$;

alter function "public"."handle_new_user" () owner to "postgres";

create or replace function "public"."is_admin" () returns boolean language "sql" stable security definer as $$
  select exists (
    select 1 from public.admin_user where uid = auth.uid()
  );
$$;

alter function "public"."is_admin" () owner to "postgres";

create or replace function "public"."is_anonymous" () returns boolean language "sql" stable as $$
	select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
$$;

alter function "public"."is_anonymous" () owner to "postgres";

create or replace function "public"."mark_meta_language_changed" () returns "trigger" language "plpgsql" security definer
set
	"search_path" to '' as $$
begin
	insert into public.meta_language_change default values;
	return null;
end;
$$;

alter function "public"."mark_meta_language_changed" () owner to "postgres";

create or replace function "public"."notify_on_comment" () returns "trigger" language "plpgsql" security definer as $$
declare
  v_requester_uid uuid;
  v_parent_uid uuid;
begin
  -- Notify request owner
  select requester_uid into v_requester_uid
    from phrase_request where id = NEW.request_id;

  if v_requester_uid is not null and v_requester_uid <> NEW.uid then
    insert into notification (uid, type, actor_uid, request_id, comment_id)
    values (v_requester_uid, 'request_commented', NEW.uid, NEW.request_id, NEW.id);
  end if;

  -- Notify parent comment author (if this is a reply)
  if NEW.parent_comment_id is not null then
    select uid into v_parent_uid
      from request_comment where id = NEW.parent_comment_id;

    -- Skip if parent author is same as request owner (already notified above)
    -- or same as comment author (self-reply)
    if v_parent_uid is not null
       and v_parent_uid <> NEW.uid
       and v_parent_uid is distinct from v_requester_uid then
      insert into notification (uid, type, actor_uid, request_id, comment_id)
      values (v_parent_uid, 'comment_replied', NEW.uid, NEW.request_id, NEW.id);
    end if;
  end if;

  return NEW;
end;
$$;

alter function "public"."notify_on_comment" () owner to "postgres";

create or replace function "public"."notify_on_phrase_reference" () returns "trigger" language "plpgsql" security definer as $$
declare
  v_phrase_owner uuid;
begin
  select added_by into v_phrase_owner from phrase where id = NEW.phrase_id;

  if v_phrase_owner is not null and v_phrase_owner <> NEW.uid then
    insert into notification (uid, type, actor_uid, phrase_id, request_id, comment_id)
    values (v_phrase_owner, 'phrase_referenced', NEW.uid, NEW.phrase_id, NEW.request_id, NEW.comment_id);
  end if;

  return NEW;
end;
$$;

alter function "public"."notify_on_phrase_reference" () owner to "postgres";

create or replace function "public"."notify_on_request_upvote" () returns "trigger" language "plpgsql" security definer as $$
declare
  v_requester_uid uuid;
begin
  select requester_uid into v_requester_uid
    from phrase_request where id = NEW.request_id;

  if v_requester_uid is not null and v_requester_uid <> NEW.uid then
    insert into notification (uid, type, actor_uid, request_id)
    values (v_requester_uid, 'request_upvoted', NEW.uid, NEW.request_id);
  end if;

  return NEW;
end;
$$;

alter function "public"."notify_on_request_upvote" () owner to "postgres";

create or replace function "public"."notify_on_translation" () returns "trigger" language "plpgsql" security definer as $$
declare
  v_phrase_owner uuid;
begin
  select added_by into v_phrase_owner from phrase where id = NEW.phrase_id;

  if v_phrase_owner is not null and v_phrase_owner <> NEW.added_by then
    insert into notification (uid, type, actor_uid, phrase_id)
    values (v_phrase_owner, 'phrase_translated', NEW.added_by, NEW.phrase_id);
  end if;

  return NEW;
end;
$$;

alter function "public"."notify_on_translation" () owner to "postgres";

create or replace function "public"."recount_all_upvotes" () returns "void" language "plpgsql" security definer as $$
DECLARE
  v_since timestamptz := now() - interval '2 days';
BEGIN
  -- Only recount items that had upvote activity in the last 2 days.
  -- The "IS DISTINCT FROM" check avoids locking rows already correct.

  -- Recount phrase_request upvotes (only recently active)
  UPDATE phrase_request pr
  SET upvote_count = sub.cnt
  FROM (
    SELECT pru.request_id, count(*) filter (where pru.deleted = false) as cnt
    FROM phrase_request_upvote pru
    WHERE pru.request_id IN (
      SELECT DISTINCT request_id FROM phrase_request_upvote
      WHERE created_at >= v_since
    )
    GROUP BY pru.request_id
  ) sub
  WHERE pr.id = sub.request_id
    AND pr.upvote_count IS DISTINCT FROM sub.cnt;

  -- Recount phrase_playlist upvotes (only recently active)
  UPDATE phrase_playlist pp
  SET upvote_count = sub.cnt
  FROM (
    SELECT ppu.playlist_id, count(*) filter (where ppu.deleted = false) as cnt
    FROM phrase_playlist_upvote ppu
    WHERE ppu.playlist_id IN (
      SELECT DISTINCT playlist_id FROM phrase_playlist_upvote
      WHERE created_at >= v_since
    )
    GROUP BY ppu.playlist_id
  ) sub
  WHERE pp.id = sub.playlist_id
    AND pp.upvote_count IS DISTINCT FROM sub.cnt;

  -- Recount comment upvotes (only recently active)
  UPDATE request_comment rc
  SET upvote_count = sub.cnt
  FROM (
    SELECT cu.comment_id, count(*) filter (where cu.deleted = false) as cnt
    FROM comment_upvote cu
    WHERE cu.comment_id IN (
      SELECT DISTINCT comment_id FROM comment_upvote
      WHERE created_at >= v_since
    )
    GROUP BY cu.comment_id
  ) sub
  WHERE rc.id = sub.comment_id
    AND rc.upvote_count IS DISTINCT FROM sub.cnt;
END;
$$;

alter function "public"."recount_all_upvotes" () owner to "postgres";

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

alter function "public"."refresh_meta_language" () owner to "postgres";

create or replace function "public"."search_by_anchors" (
	"anchor_ids" "uuid" [],
	"target_langs" "text" [] default null::"text" [],
	"exclude_ids" "uuid" [] default '{}'::"uuid" [],
	"match_limit" integer default 20
) returns table (
	"entity_type" "text",
	"entity_id" "uuid",
	"matched_via" "text",
	"matched_text" "text",
	"matched_lang" "text",
	"similarity" real
) language "plpgsql" stable as $$
declare
	avg_embedding vector(1024);
begin
	-- Average over primary rows (phrase + request + playlist), not
	-- translations. Translations capture the entity's meaning in another
	-- language; including them in the centroid would smear the semantic
	-- anchor toward whatever target language the translations happen to
	-- be in.
	--
	-- search_corpus.entity_id is qualified because PL/pgSQL with RETURNS
	-- TABLE creates implicit OUT parameters for each return column; an
	-- unqualified `entity_id` would clash with the OUT parameter and
	-- raise "column reference 'entity_id' is ambiguous" at call time.
	select avg(embedding) into avg_embedding
	from search_corpus
	where source_type in ('phrase', 'request', 'playlist')
		and search_corpus.entity_id = any(anchor_ids);

	if avg_embedding is null then
		return;
	end if;

	return query
	select * from search_by_query(
		avg_embedding,
		target_langs,
		exclude_ids,
		match_limit
	);
end;
$$;

alter function "public"."search_by_anchors" ("anchor_ids" "uuid" [], "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) owner to "postgres";

create or replace function "public"."search_by_query" (
	"query_embedding" "public"."vector",
	"target_langs" "text" [] default null::"text" [],
	"exclude_ids" "uuid" [] default '{}'::"uuid" [],
	"match_limit" integer default 20
) returns table (
	"entity_type" "text",
	"entity_id" "uuid",
	"matched_via" "text",
	"matched_text" "text",
	"matched_lang" "text",
	"similarity" real
) language "sql" stable as $$
	with match_pool as (
		select
			cc.entity_id,
			cc.entity_type,
			cc.source_type,
			cc.text as matched_text,
			cc.text_lang as matched_lang,
			1 - (cc.embedding <=> query_embedding) as similarity
		from search_corpus cc
		where (target_langs is null or cc.entity_lang = any(target_langs))
			and cc.entity_id <> all(exclude_ids)
		order by cc.embedding <=> query_embedding
		limit match_limit * 5
	),
	live_pool as (
		select mp.* from match_pool mp
		where (
			mp.entity_type = 'phrase'
			and exists (
				select 1 from phrase
				where id = mp.entity_id and archived = false
			)
		) or (
			mp.entity_type = 'request'
			and exists (
				select 1 from phrase_request
				where id = mp.entity_id and deleted = false
			)
		) or (
			mp.entity_type = 'playlist'
			and exists (
				select 1 from phrase_playlist
				where id = mp.entity_id and deleted = false
			)
		)
	),
	deduped as (
		select distinct on (entity_id)
			entity_id, entity_type, source_type, matched_text, matched_lang, similarity
		from live_pool
		order by entity_id, similarity desc
	)
	select
		entity_type,
		entity_id,
		source_type as matched_via,
		matched_text,
		matched_lang,
		similarity::real
	from deduped
	order by similarity desc
	limit match_limit;
$$;

alter function "public"."search_by_query" ("query_embedding" "public"."vector", "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) owner to "postgres";

create or replace function "public"."search_by_trigram" (
	"query" "text",
	"target_langs" "text" [] default null::"text" [],
	"exclude_ids" "uuid" [] default '{}'::"uuid" [],
	"match_limit" integer default 20,
	"cursor_created_at" timestamp with time zone default null::timestamp with time zone,
	"cursor_id" "uuid" default null::"uuid"
) returns table (
	"entity_type" "text",
	"entity_id" "uuid",
	"matched_via" "text",
	"matched_text" "text",
	"matched_lang" "text",
	"similarity" real,
	"created_at" timestamp with time zone
) language "plpgsql" stable as $$
declare
	normalized_query text;
begin
	normalized_query := lower(trim(query));
	if length(normalized_query) < 2 then
		return;
	end if;

	return query
	with match_pool as (
		select
			sti.entity_id,
			sti.entity_type,
			sti.source_type,
			sti.text as matched_text,
			sti.text_lang as matched_lang,
			sti.entity_created_at,
			greatest(
				similarity(sti.text_normalized, normalized_query),
				case when sti.text_normalized ilike '%' || normalized_query || '%' then 0.4 else 0 end,
				case when sti.text_normalized ilike normalized_query || '%' then 0.6 else 0 end,
				case when sti.text_normalized ilike '% ' || normalized_query || '%' then 0.5 else 0 end
			) as sim_score
		from search_text_index sti
		where (target_langs is null or sti.entity_lang = any(target_langs))
			and sti.entity_id <> all(exclude_ids)
			and (
				sti.text_normalized ilike '%' || normalized_query || '%'
				or similarity(sti.text_normalized, normalized_query) > 0.1
			)
	),
	deduped as (
		select distinct on (mp.entity_id)
			mp.entity_id,
			mp.entity_type,
			mp.source_type,
			mp.matched_text,
			mp.matched_lang,
			mp.sim_score,
			mp.entity_created_at
		from match_pool mp
		order by mp.entity_id, mp.sim_score desc
	)
	select
		d.entity_type,
		d.entity_id,
		d.source_type as matched_via,
		d.matched_text,
		d.matched_lang,
		d.sim_score::real as similarity,
		d.entity_created_at as created_at
	from deduped d
	where (cursor_created_at is null and cursor_id is null)
		or (d.entity_created_at, d.entity_id) < (cursor_created_at, cursor_id)
	order by d.sim_score desc, d.entity_created_at desc, d.entity_id desc
	limit match_limit;
end;
$$;

alter function "public"."search_by_trigram" (
	"query" "text",
	"target_langs" "text" [],
	"exclude_ids" "uuid" [],
	"match_limit" integer,
	"cursor_created_at" timestamp with time zone,
	"cursor_id" "uuid"
) owner to "postgres";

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

create or replace function "public"."skip_stale_corpus_upsert" () returns "trigger" language "plpgsql" as $$
begin
	if tg_op = 'UPDATE' and new.vectorized_at < old.vectorized_at then
		return null;
	end if;
	return new;
end;
$$;

alter function "public"."skip_stale_corpus_upsert" () owner to "postgres";

create or replace function "public"."trigger_notify_corpus_embed_change" () returns "trigger" language "plpgsql" security definer as $$
declare
	source_type_arg text := tg_argv[0];
	affected_id uuid;
	project_url text;
	headers_raw text;
	auth_header text;
begin
	headers_raw := current_setting('request.headers', true);
	if headers_raw is null
		or (headers_raw::json->>'authorization') is null
	then
		-- No PostgREST session = direct DB edit (Studio admin, psql).
		-- Skip the dispatch; the next app-driven edit or backfill run
		-- will re-sync.
		return null;
	end if;
	auth_header := headers_raw::json->>'authorization';

	-- For phrase_tag rows, the entity that needs re-embedding is the
	-- parent phrase. Other tables: the row itself.
	if tg_table_name = 'phrase_tag' then
		affected_id := coalesce((new).phrase_id, (old).phrase_id);
	else
		affected_id := coalesce((new).id, (old).id);
	end if;

	select decrypted_secret into project_url
	from vault.decrypted_secrets
	where name = 'project_url';

	perform net.http_post(
		url := project_url || '/functions/v1/embed-corpus-row',
		headers := jsonb_build_object(
			'Content-Type', 'application/json',
			'Authorization', auth_header
		),
		body := jsonb_build_object(
			'source_type', source_type_arg,
			'source_id', affected_id
		)
	);
	return null;
end;
$$;

alter function "public"."trigger_notify_corpus_embed_change" () owner to "postgres";

create or replace function "public"."trigger_refresh_search_text_index" () returns "trigger" language "plpgsql" security definer as $$
begin
	if exists (
		select 1 from pg_matviews
		where matviewname = 'search_text_index' and ispopulated
	) then
		refresh materialized view concurrently search_text_index;
	else
		refresh materialized view search_text_index;
	end if;
	return null;
end;
$$;

alter function "public"."trigger_refresh_search_text_index" () owner to "postgres";

create or replace function "public"."update_comment_upvote_count" () returns "trigger" language "plpgsql" security definer as $$
begin
  if (TG_OP = 'INSERT' and NEW.deleted = false) then
    update request_comment
    set upvote_count = upvote_count + 1
    where id = NEW.comment_id;
  elsif (TG_OP = 'UPDATE' and OLD.deleted is distinct from NEW.deleted) then
    update request_comment
    set upvote_count = upvote_count + (case when NEW.deleted then -1 else 1 end)
    where id = NEW.comment_id;
  elsif (TG_OP = 'DELETE' and OLD.deleted = false) then
    update request_comment
    set upvote_count = upvote_count - 1
    where id = OLD.comment_id;
  end if;
  return null;
end;
$$;

alter function "public"."update_comment_upvote_count" () owner to "postgres";

create or replace function "public"."update_parent_playlist_timestamp" () returns "trigger" language "plpgsql" security definer as $$
begin
  -- Update the parent playlist's updated_at timestamp
  -- Works for both INSERT/UPDATE (NEW) and DELETE (OLD) operations
  update public.phrase_playlist
  set updated_at = now()
  where id = coalesce(NEW.playlist_id, OLD.playlist_id);

  return coalesce(NEW, OLD);
end;
$$;

alter function "public"."update_parent_playlist_timestamp" () owner to "postgres";

create or replace function "public"."update_phrase_playlist_timestamp" () returns "trigger" language "plpgsql" as $$
begin
  NEW.updated_at = now();
  return NEW;
end;
$$;

alter function "public"."update_phrase_playlist_timestamp" () owner to "postgres";

create or replace function "public"."update_phrase_playlist_upvote_count" () returns "trigger" language "plpgsql" security definer as $$
begin
  if (TG_OP = 'INSERT' and NEW.deleted = false) then
    update phrase_playlist
    set upvote_count = upvote_count + 1
    where id = NEW.playlist_id;
  elsif (TG_OP = 'UPDATE' and OLD.deleted is distinct from NEW.deleted) then
    update phrase_playlist
    set upvote_count = upvote_count + (case when NEW.deleted then -1 else 1 end)
    where id = NEW.playlist_id;
  elsif (TG_OP = 'DELETE' and OLD.deleted = false) then
    update phrase_playlist
    set upvote_count = upvote_count - 1
    where id = OLD.playlist_id;
  end if;
  return null;
end;
$$;

alter function "public"."update_phrase_playlist_upvote_count" () owner to "postgres";

create or replace function "public"."update_phrase_request_timestamp" () returns "trigger" language "plpgsql" as $$
begin
  NEW.updated_at = now();
  return NEW;
end;
$$;

alter function "public"."update_phrase_request_timestamp" () owner to "postgres";

create or replace function "public"."update_phrase_request_upvote_count" () returns "trigger" language "plpgsql" security definer as $$
begin
  if (TG_OP = 'INSERT' and NEW.deleted = false) then
    update phrase_request
    set upvote_count = upvote_count + 1
    where id = NEW.request_id;
  elsif (TG_OP = 'UPDATE' and OLD.deleted is distinct from NEW.deleted) then
    update phrase_request
    set upvote_count = upvote_count + (case when NEW.deleted then -1 else 1 end)
    where id = NEW.request_id;
  elsif (TG_OP = 'DELETE' and OLD.deleted = false) then
    update phrase_request
    set upvote_count = upvote_count - 1
    where id = OLD.request_id;
  end if;
  return null;
end;
$$;

alter function "public"."update_phrase_request_upvote_count" () owner to "postgres";

create or replace function "public"."update_phrase_translation_updated_at" () returns "trigger" language "plpgsql" as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

alter function "public"."update_phrase_translation_updated_at" () owner to "postgres";

set
	default_tablespace = '';

create or replace view "admin"."user_account" as
select
	"id",
	"email",
	"created_at",
	"last_sign_in_at"
from
	"auth"."users";

alter table "admin"."user_account" owner to "postgres";

set
	default_table_access_method = "heap";

create table if not exists "public"."admin_user" ("uid" "uuid" not null, "created_at" timestamp with time zone default "now" () not null);

alter table "public"."admin_user" owner to "postgres";

create table if not exists "public"."chat_message" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"sender_uid" "uuid" default "auth"."uid" () not null,
	"recipient_uid" "uuid" not null,
	"message_type" "public"."chat_message_type" not null,
	"phrase_id" "uuid",
	"related_message_id" "uuid",
	"content" "jsonb",
	"lang" character varying not null,
	"request_id" "uuid",
	"playlist_id" "uuid",
	"read_at" timestamp with time zone,
	"updated_at" timestamp with time zone default "now" () not null,
	constraint "uids_are_different" check (("sender_uid" <> "recipient_uid"))
);

alter table "public"."chat_message" owner to "postgres";

comment on column "public"."chat_message"."sender_uid" is 'The user who sent the message.';

comment on column "public"."chat_message"."recipient_uid" is 'The user who received the message.';

comment on column "public"."chat_message"."message_type" is 'The type of message, e.g., a phrase recommendation.';

comment on column "public"."chat_message"."phrase_id" is 'If it''s a recommendation, this links to the phrase.';

comment on column "public"."chat_message"."related_message_id" is 'If this message is a reply/reaction to another (e.g. accepting a recommendation).';

comment on column "public"."chat_message"."content" is 'Flexible JSONB for extra data, like the text of an accepted phrase.';

comment on column "public"."chat_message"."read_at" is 'Timestamp when the recipient read the message. Null means unread.';

create table if not exists "public"."comment_phrase_link" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"request_id" "uuid" not null,
	"comment_id" "uuid" not null,
	"phrase_id" "uuid" not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"deleted" boolean default false not null,
	"updated_at" timestamp with time zone default "now" () not null
);

alter table "public"."comment_phrase_link" owner to "postgres";

create table if not exists "public"."comment_upvote" (
	"comment_id" "uuid" not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"deleted" boolean default false not null,
	"updated_at" timestamp with time zone default "now" () not null
);

alter table "public"."comment_upvote" owner to "postgres";

create table if not exists "public"."db_meta" ("key" "text" not null, "value" "text" not null);

alter table "public"."db_meta" owner to "postgres";

create table if not exists "public"."feedback" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"uid" "uuid" default "auth"."uid" (),
	"kind" "text" not null,
	"message" "text" not null,
	"lang" character varying,
	"page_url" "text",
	"contact_email" "text",
	"source" "text" default 'person'::"text" not null,
	constraint "feedback_contact_email_length" check (("char_length" ("contact_email") <= 320)),
	constraint "feedback_kind_check" check (("kind" = any (array['bug'::"text", 'feature'::"text", 'library'::"text"]))),
	constraint "feedback_lang_length" check (("char_length" (("lang")::"text") = 3)),
	constraint "feedback_message_length" check (
		(
			("char_length" ("btrim" ("message")) >= 1)
			and ("char_length" ("btrim" ("message")) <= 4000)
		)
	),
	constraint "feedback_page_url_length" check (("char_length" ("page_url") <= 2000)),
	constraint "feedback_source_check" check (("source" = any (array['person'::"text", 'agent'::"text"])))
);

alter table "public"."feedback" owner to "postgres";

create table if not exists "public"."phrase" (
	"text" "text" not null,
	"id" "uuid" default "extensions"."uuid_generate_v4" () not null,
	"added_by" "uuid" default "auth"."uid" () not null,
	"lang" character varying not null,
	"created_at" timestamp with time zone default "now" () not null,
	"text_script" "text",
	"only_reverse" boolean default false not null,
	"archived" boolean default false not null,
	"updated_at" timestamp with time zone default "now" () not null,
	"draft" boolean default false not null
);

alter table "public"."phrase" owner to "postgres";

comment on column "public"."phrase"."added_by" is 'User who added this card';

comment on column "public"."phrase"."lang" is 'The 3-letter code for the language (iso-369-3)';

comment on column "public"."phrase"."only_reverse" is 'When true, this phrase should only be reviewed in reverse direction (translation -> phrase). Useful for phrases like numbers where the target language is obvious but recalling it is the challenge.';

comment on column "public"."phrase"."draft" is 'True until a person confirms the text and its first translation. Set when the content came from a machine (e.g. photo extraction) and the creator did not confirm it. Cleared by confirm_draft_phrase.';

create or replace function "public"."confirm_draft_phrase" ("p_phrase_id" "uuid") returns "public"."phrase" language "plpgsql" security definer
set
	"search_path" to '' as $$
declare
	v_phrase public.phrase;
begin
	if public.is_anonymous() then
		raise exception 'Sign up to confirm a draft phrase' using errcode = '42501';
	end if;

	select * into v_phrase from public.phrase where id = p_phrase_id and archived = false;
	if not found then
		raise exception 'Phrase % not found', p_phrase_id using errcode = 'P0002';
	end if;

	if not (
		public.is_admin()
		or exists (
			select 1
			from public.user_profile profile,
				jsonb_array_elements(profile.languages_known) as known
			where profile.uid = auth.uid()
				and known ->> 'lang' = v_phrase.lang
				and known ->> 'level' = 'fluent'
		)
	) then
		raise exception 'Only fluent speakers of this language can confirm a draft phrase'
			using errcode = '42501';
	end if;

	update public.phrase set draft = false where id = p_phrase_id
	returning * into v_phrase;
	return v_phrase;
end;
$$;

alter function "public"."confirm_draft_phrase" ("p_phrase_id" "uuid") owner to "postgres";

create table if not exists "public"."phrase_playlist" (
	"id" "uuid" default "extensions"."uuid_generate_v4" () not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"title" "text" not null,
	"description" "text",
	"href" "text",
	"created_at" timestamp with time zone default "now" () not null,
	"lang" character varying not null,
	"upvote_count" integer default 0 not null,
	"deleted" boolean default false not null,
	"updated_at" timestamp with time zone default "now" (),
	"cover_image_path" "text"
);

alter table "public"."phrase_playlist" owner to "postgres";

create table if not exists "public"."phrase_request" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"requester_uid" "uuid" not null,
	"lang" character varying not null,
	"prompt" "text" not null,
	"upvote_count" integer default 0 not null,
	"deleted" boolean default false not null,
	"updated_at" timestamp with time zone default "now" (),
	"message_id" "uuid" default "public"."create_orphan_message" () not null
);

alter table "public"."phrase_request" owner to "postgres";

create table if not exists "public"."user_card" (
	"uid" "uuid" default "auth"."uid" () not null,
	"id" "uuid" default "extensions"."uuid_generate_v4" () not null,
	"phrase_id" "uuid" not null,
	"updated_at" timestamp with time zone default "now" (),
	"created_at" timestamp with time zone default "now" (),
	"status" "public"."card_status" default 'active'::"public"."card_status",
	"lang" character varying not null,
	"direction" "public"."card_direction" default 'forward'::"public"."card_direction" not null
);

alter table "public"."user_card" owner to "postgres";

comment on table "public"."user_card" is 'Which card is in which deck, and its status';

comment on column "public"."user_card"."uid" is 'The owner user''s ID';

create table if not exists "public"."user_card_review" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"score" smallint not null,
	"difficulty" numeric,
	"stability" numeric,
	"review_time_retrievability" numeric,
	"created_at" timestamp with time zone default "now" () not null,
	"updated_at" timestamp with time zone default "now" () not null,
	"day_session" "date" not null,
	"lang" character varying not null,
	"phrase_id" "uuid" not null,
	"direction" "public"."card_direction" default 'forward'::"public"."card_direction" not null,
	"stage" smallint not null,
	constraint "user_card_review_difficulty_check" check (
		(
			("difficulty" >= 1.0)
			and ("difficulty" <= 10.0)
		)
	),
	constraint "user_card_review_retrievability_check" check (
		(
			("review_time_retrievability" is null)
			or (
				("review_time_retrievability" >= 0.0)
				and ("review_time_retrievability" <= 1.0)
			)
		)
	),
	constraint "user_card_review_score_check" check (("score" = any (array[1, 2, 3, 4]))),
	constraint "user_card_review_stability_check" check (("stability" >= 0.0)),
	constraint "user_card_review_stability_max_check" check (("stability" <= 36500.0)),
	constraint "user_card_review_stage_check" check (("stage" = any (array[1, 2, 3])))
);

alter table "public"."user_card_review" owner to "postgres";

create or replace view "public"."phrase_stats" as
with
	"latest_reviews" as (
		select distinct
			on ("rev"."uid", "rev"."phrase_id") "rev"."uid",
			"rev"."phrase_id",
			"rev"."difficulty",
			"rev"."stability"
		from
			"public"."user_card_review" "rev"
		where
			("rev"."stage" = any (array[1, 2]))
		order by
			"rev"."uid",
			"rev"."phrase_id",
			"rev"."created_at" desc
	)
select
	"card"."phrase_id",
	"count" (*) as "count_learners",
	"avg" ("lr"."difficulty") as "avg_difficulty",
	"avg" ("lr"."stability") as "avg_stability"
from
	(
		"public"."user_card" "card"
		left join "latest_reviews" "lr" on (
			(
				("lr"."phrase_id" = "card"."phrase_id")
				and ("lr"."uid" = "card"."uid")
			)
		)
	)
where
	("card"."status" = any (array['active'::"public"."card_status", 'learned'::"public"."card_status"]))
group by
	"card"."phrase_id";

alter table "public"."phrase_stats" owner to "postgres";

create table if not exists "public"."playlist_phrase_link" (
	"id" "uuid" default "extensions"."uuid_generate_v4" () not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"phrase_id" "uuid" not null,
	"playlist_id" "uuid" not null,
	"order" double precision,
	"href" "text",
	"created_at" timestamp with time zone default "now" () not null,
	"deleted" boolean default false not null,
	"updated_at" timestamp with time zone default "now" () not null
);

alter table "public"."playlist_phrase_link" owner to "postgres";

create or replace view "public"."feed_activities" as
select
	"pr"."id",
	'request'::"text" as "type",
	"pr"."created_at",
	"pr"."lang",
	"pr"."requester_uid" as "uid",
	coalesce("pr"."upvote_count", 0) as "popularity",
	"jsonb_build_object" ('prompt', "pr"."prompt", 'upvote_count', "pr"."upvote_count") as "payload"
from
	"public"."phrase_request" "pr"
where
	("pr"."deleted" = false)
union all
select
	"pp"."id",
	'playlist'::"text" as "type",
	"pp"."created_at",
	"pp"."lang",
	"pp"."uid",
	coalesce("pp"."upvote_count", 0) as "popularity",
	"jsonb_build_object" (
		'title',
		"pp"."title",
		'description',
		"pp"."description",
		'upvote_count',
		"pp"."upvote_count",
		'phrase_count',
		(
			select
				"count" (*) as "count"
			from
				"public"."playlist_phrase_link"
			where
				(
					("playlist_phrase_link"."playlist_id" = "pp"."id")
					and ("playlist_phrase_link"."deleted" = false)
				)
		)
	) as "payload"
from
	"public"."phrase_playlist" "pp"
where
	("pp"."deleted" = false)
union all
select distinct
	on ("p"."id") "p"."id",
	'phrase'::"text" as "type",
	"p"."created_at",
	"p"."lang",
	"p"."added_by" as "uid",
	coalesce("ps"."count_learners", (0)::bigint) as "popularity",
	"jsonb_build_object" (
		'text',
		"p"."text",
		'source',
		case
			when ("cpl"."request_id" is not null) then "jsonb_build_object" ('type', 'request', 'id', "cpl"."request_id", 'comment_id', "cpl"."comment_id")
			when ("ppl"."playlist_id" is not null) then "jsonb_build_object" (
				'type',
				'playlist',
				'id',
				"ppl"."playlist_id",
				'title',
				"playlist"."title",
				'follows',
				(coalesce("ps"."count_learners", (0)::bigint))::integer
			)
			else null::"jsonb"
		end
	) as "payload"
from
	(
		(
			(
				(
					"public"."phrase" "p"
					left join "public"."phrase_stats" "ps" on (("ps"."phrase_id" = "p"."id"))
				)
				left join "public"."comment_phrase_link" "cpl" on (
					(
						("p"."id" = "cpl"."phrase_id")
						and ("cpl"."deleted" = false)
					)
				)
			)
			left join "public"."playlist_phrase_link" "ppl" on (
				(
					("p"."id" = "ppl"."phrase_id")
					and ("ppl"."deleted" = false)
				)
			)
		)
		left join "public"."phrase_playlist" "playlist" on (("ppl"."playlist_id" = "playlist"."id"))
	)
where
	(
		("p"."added_by" is not null)
		and ("p"."archived" = false)
		and ("cpl"."id" is null)
		and ("ppl"."id" is null)
	);

alter table "public"."feed_activities" owner to "postgres";

create table if not exists "public"."friend_request_action" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"uid_by" "uuid" not null,
	"uid_for" "uuid" not null,
	"created_at" timestamp with time zone default "clock_timestamp" () not null,
	"action_type" "public"."friend_request_response",
	"uid_less" "uuid",
	"uid_more" "uuid"
);

alter table "public"."friend_request_action" owner to "postgres";

comment on column "public"."friend_request_action"."uid_less" is 'The lesser of the two UIDs (to prevent cases where B-A duplicates A-B)';

comment on column "public"."friend_request_action"."uid_more" is 'The greater of the two UIDs (to prevent cases where B-A duplicates A-B)';

create or replace view "public"."friend_summary"
with
	("security_invoker" = 'true') as
select distinct
	on ("a"."uid_less", "a"."uid_more") "a"."uid_less",
	"a"."uid_more",
	case
		when (
			"a"."action_type" = any (
				array[
					'decline'::"public"."friend_request_response",
					'cancel'::"public"."friend_request_response",
					'remove'::"public"."friend_request_response"
				]
			)
		) then 'unconnected'::"text"
		when (
			exists (
				select
					1
				from
					"public"."friend_request_action" "y"
				where
					(
						("y"."uid_less" = "a"."uid_less")
						and ("y"."uid_more" = "a"."uid_more")
						and ("y"."uid_by" = "a"."uid_for")
						and (
							"y"."action_type" = any (array['invite'::"public"."friend_request_response", 'accept'::"public"."friend_request_response"])
						)
						and (
							not (
								exists (
									select
										1
									from
										"public"."friend_request_action" "n"
									where
										(
											("n"."uid_less" = "a"."uid_less")
											and ("n"."uid_more" = "a"."uid_more")
											and (
												"n"."action_type" = any (
													array[
														'decline'::"public"."friend_request_response",
														'cancel'::"public"."friend_request_response",
														'remove'::"public"."friend_request_response"
													]
												)
											)
											and (row ("n"."created_at", "n"."id") > row ("y"."created_at", "y"."id"))
										)
								)
							)
						)
					)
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
	("a"."action_type" is not null)
order by
	"a"."uid_less",
	"a"."uid_more",
	"a"."created_at" desc,
	"a"."id" desc;

alter table "public"."friend_summary" owner to "postgres";

create table if not exists "public"."language" ("name" "text" not null, "lang" character varying not null, "alias_of" character varying);

alter table "public"."language" owner to "postgres";

comment on table "public"."language" is 'The languages that people are trying to learn';

create table if not exists "public"."message" ("id" "uuid" default "gen_random_uuid" () not null, "created_at" timestamp with time zone default "now" () not null);

alter table "public"."message" owner to "postgres";

create table if not exists "public"."message_tag" (
	"slug" "text" not null,
	"label" "text" not null,
	"description" "text",
	"sort_order" integer default 0 not null,
	"created_at" timestamp with time zone default "now" () not null,
	"archived" boolean default false not null
);

alter table "public"."message_tag" owner to "postgres";

create table if not exists "public"."message_tag_link" (
	"message_id" "uuid" not null,
	"tag_slug" "text" not null,
	"created_at" timestamp with time zone default "now" () not null,
	"deleted" boolean default false not null,
	"id" "uuid" default "gen_random_uuid" () not null
);

alter table "public"."message_tag_link" owner to "postgres";

create table if not exists "public"."user_deck" (
	"id" "uuid" default "extensions"."uuid_generate_v4" () not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"lang" character varying not null,
	"created_at" timestamp with time zone default "now" () not null,
	"learning_goal" "public"."learning_goal" default 'moving'::"public"."learning_goal" not null,
	"archived" boolean default false not null,
	"daily_review_goal" smallint default 15 not null,
	"preferred_translation_lang" character varying(3) default null::character varying,
	"review_answer_mode" "text",
	"updated_at" timestamp with time zone default "now" () not null,
	"intention" "text",
	constraint "daily_review_goal_valid_values" check (("daily_review_goal" = any (array[10, 15, 20]))),
	constraint "user_deck_intention_length" check (("char_length" ("intention") <= 1000)),
	constraint "user_deck_review_answer_mode_check" check (
		(
			("review_answer_mode" is null)
			or ("review_answer_mode" = any (array['4-buttons'::"text", '2-buttons'::"text"]))
		)
	)
);

alter table "public"."user_deck" owner to "postgres";

comment on table "public"."user_deck" is 'A set of cards in one language which user intends to learn @graphql({"name": "UserDeck"})';

comment on column "public"."user_deck"."uid" is 'The owner user''s ID';

comment on column "public"."user_deck"."lang" is 'The 3-letter code for the language (iso-369-3)';

comment on column "public"."user_deck"."created_at" is 'the moment the deck was created';

comment on column "public"."user_deck"."learning_goal" is 'why are you learning this language?';

comment on column "public"."user_deck"."archived" is 'is the deck archived or active';

comment on column "public"."user_deck"."intention" is 'What the learner wants to learn and how much they already know, as the coach wrote it down';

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
	"second"
with
	no data;

alter table "public"."meta_language" owner to "postgres";

create table if not exists "public"."meta_language_change" ("id" "uuid" default "gen_random_uuid" () not null, "created_at" timestamp with time zone default "now" () not null);

alter table "public"."meta_language_change" owner to "postgres";

create table if not exists "public"."notification" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"uid" "uuid" not null,
	"type" "public"."notification_type" not null,
	"actor_uid" "uuid" not null,
	"request_id" "uuid",
	"comment_id" "uuid",
	"phrase_id" "uuid",
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone default "now" () not null,
	"updated_at" timestamp with time zone default "now" () not null,
	constraint "notification_no_self_notify" check (("uid" <> "actor_uid"))
);

alter table "public"."notification" owner to "postgres";

create table if not exists "public"."phrase_tag" (
	"phrase_id" "uuid" not null,
	"tag_id" "uuid" not null,
	"created_at" timestamp with time zone default "now" () not null,
	"added_by" "uuid" default "auth"."uid" () not null,
	"deleted" boolean default false not null,
	"id" "uuid" default "gen_random_uuid" () not null,
	"updated_at" timestamp with time zone default "now" () not null
);

alter table "public"."phrase_tag" owner to "postgres";

create table if not exists "public"."tag" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"name" "text" not null,
	"lang" character varying not null,
	"added_by" "uuid" default "auth"."uid" ()
);

alter table "public"."tag" owner to "postgres";

create or replace view "public"."phrase_meta"
with
	("security_invoker" = 'true') as
with
	"tags" as (
		select
			"pt"."phrase_id" as "t_phrase_id",
			(
				"json_agg" (distinct "jsonb_build_object" ('id', "tag"."id", 'name', "tag"."name")) filter (
					where
						("tag"."id" is not null)
				)
			)::"jsonb" as "tags"
		from
			(
				"public"."phrase_tag" "pt"
				left join "public"."tag" "tag" on (("tag"."id" = "pt"."tag_id"))
			)
		where
			("pt"."deleted" = false)
		group by
			"pt"."phrase_id"
	)
select
	"phrase"."id",
	"phrase"."lang",
	"phrase"."text",
	"phrase"."created_at",
	"phrase"."added_by",
	"phrase"."only_reverse",
	"phrase"."archived",
	coalesce("stats"."count_learners", (0)::bigint) as "count_learners",
	"stats"."avg_difficulty",
	"stats"."avg_stability",
	coalesce("tags"."tags", '[]'::"jsonb") as "tags",
	"phrase"."updated_at",
	"phrase"."draft"
from
	(
		(
			"public"."phrase" "phrase"
			left join "public"."phrase_stats" "stats" on (("stats"."phrase_id" = "phrase"."id"))
		)
		left join "tags" on (("tags"."t_phrase_id" = "phrase"."id"))
	);

alter table "public"."phrase_meta" owner to "postgres";

create table if not exists "public"."phrase_playlist_upvote" (
	"playlist_id" "uuid" not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"deleted" boolean default false not null,
	"updated_at" timestamp with time zone default "now" () not null
);

alter table "public"."phrase_playlist_upvote" owner to "postgres";

create table if not exists "public"."phrase_relation" (
	"from_phrase_id" "uuid",
	"to_phrase_id" "uuid",
	"id" "uuid" default "extensions"."uuid_generate_v4" () not null,
	"added_by" "uuid" default "auth"."uid" () not null
);

alter table "public"."phrase_relation" owner to "postgres";

comment on column "public"."phrase_relation"."added_by" is 'User who added this association';

create table if not exists "public"."phrase_request_upvote" (
	"request_id" "uuid" not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"deleted" boolean default false not null,
	"updated_at" timestamp with time zone default "now" () not null
);

alter table "public"."phrase_request_upvote" owner to "postgres";

create table if not exists "public"."phrase_translation" (
	"text" "text" not null,
	"literal" "text",
	"id" "uuid" default "extensions"."uuid_generate_v4" () not null,
	"phrase_id" "uuid" not null,
	"added_by" "uuid" default "auth"."uid" () not null,
	"lang" character varying not null,
	"text_script" "text",
	"created_at" timestamp with time zone default "now" () not null,
	"archived" boolean default false not null,
	"updated_at" timestamp with time zone default "now" ()
);

alter table "public"."phrase_translation" owner to "postgres";

comment on table "public"."phrase_translation" is 'A translation of one phrase into another language';

comment on column "public"."phrase_translation"."added_by" is 'User who added this translation';

comment on column "public"."phrase_translation"."lang" is 'The 3-letter code for the language (iso-369-3)';

create table if not exists "public"."user_profile" (
	"uid" "uuid" default "auth"."uid" () not null,
	"username" "text",
	"updated_at" timestamp with time zone,
	"created_at" timestamp with time zone default "now" () not null,
	"avatar_path" "text",
	"languages_known" "jsonb" default '[]'::"jsonb" not null,
	"font_preference" "text" default 'default'::"text",
	"review_answer_mode" "text" default '2-buttons'::"text",
	"sound_enabled" boolean default true not null,
	"flags" "jsonb" default '{}'::"jsonb" not null,
	constraint "user_profile_font_preference_check" check (("font_preference" = any (array['default'::"text", 'dyslexic'::"text"]))),
	constraint "user_profile_review_answer_mode_check" check (("review_answer_mode" = any (array['4-buttons'::"text", '2-buttons'::"text"]))),
	constraint "username_length" check (("char_length" ("username") >= 3))
);

alter table "public"."user_profile" owner to "postgres";

comment on column "public"."user_profile"."uid" is 'Primary key (same as auth.users.id and uid())';

create or replace view "public"."public_profile" as
select
	"user_profile"."uid",
	"user_profile"."username",
	"user_profile"."avatar_path"
from
	"public"."user_profile";

alter table "public"."public_profile" owner to "postgres";

create table if not exists "public"."request_comment" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"request_id" "uuid" not null,
	"parent_comment_id" "uuid",
	"uid" "uuid" default "auth"."uid" () not null,
	"content" "text" not null,
	"created_at" timestamp with time zone default "now" () not null,
	"updated_at" timestamp with time zone default "now" () not null,
	"upvote_count" integer default 0 not null,
	"deleted" boolean default false not null
);

alter table "public"."request_comment" owner to "postgres";

create table if not exists "public"."search_corpus" (
	"source_type" "text" not null,
	"source_id" "uuid" not null,
	"entity_id" "uuid" not null,
	"entity_type" "text" not null,
	"entity_lang" "text" not null,
	"text_lang" "text" not null,
	"text" "text" not null,
	"text_normalized" "text" not null,
	"embedding" "public"."vector" (1024) not null,
	"created_at" timestamp with time zone default "now" () not null,
	"vectorized_at" timestamp with time zone default "now" () not null,
	constraint "search_corpus_entity_type_check" check (("entity_type" = any (array['phrase'::"text", 'request'::"text", 'playlist'::"text"]))),
	constraint "search_corpus_source_type_check" check (("source_type" = any (array['phrase'::"text", 'translation'::"text", 'request'::"text", 'playlist'::"text"])))
);

alter table "public"."search_corpus" owner to "postgres";

create materialized view "public"."search_text_index" as
with
	"phrase_tags" as (
		select
			"pt"."phrase_id",
			"string_agg" ("t"."name", ' '::"text") as "tag_names"
		from
			(
				"public"."phrase_tag" "pt"
				join "public"."tag" "t" on (("t"."id" = "pt"."tag_id"))
			)
		where
			("pt"."deleted" = false)
		group by
			"pt"."phrase_id"
	)
select
	'phrase'::"text" as "source_type",
	"p"."id" as "source_id",
	"p"."id" as "entity_id",
	'phrase'::"text" as "entity_type",
	("p"."lang")::"text" as "entity_lang",
	("p"."lang")::"text" as "text_lang",
	"p"."text",
	"lower" (("p"."text" || coalesce((' '::"text" || "ptags"."tag_names"), ''::"text"))) as "text_normalized",
	"p"."created_at" as "entity_created_at"
from
	(
		"public"."phrase" "p"
		left join "phrase_tags" "ptags" on (("ptags"."phrase_id" = "p"."id"))
	)
where
	("p"."archived" = false)
union all
select
	'translation'::"text" as "source_type",
	"t"."id" as "source_id",
	"t"."phrase_id" as "entity_id",
	'phrase'::"text" as "entity_type",
	("p"."lang")::"text" as "entity_lang",
	("t"."lang")::"text" as "text_lang",
	"t"."text",
	"lower" ("t"."text") as "text_normalized",
	"p"."created_at" as "entity_created_at"
from
	(
		"public"."phrase_translation" "t"
		join "public"."phrase" "p" on (("p"."id" = "t"."phrase_id"))
	)
where
	(
		("t"."archived" = false)
		and ("p"."archived" = false)
	)
union all
select
	'request'::"text" as "source_type",
	"r"."id" as "source_id",
	"r"."id" as "entity_id",
	'request'::"text" as "entity_type",
	("r"."lang")::"text" as "entity_lang",
	("r"."lang")::"text" as "text_lang",
	"r"."prompt" as "text",
	"lower" ("r"."prompt") as "text_normalized",
	"r"."created_at" as "entity_created_at"
from
	"public"."phrase_request" "r"
where
	("r"."deleted" = false)
union all
select
	'playlist'::"text" as "source_type",
	"pl"."id" as "source_id",
	"pl"."id" as "entity_id",
	'playlist'::"text" as "entity_type",
	("pl"."lang")::"text" as "entity_lang",
	("pl"."lang")::"text" as "text_lang",
	case
		when (coalesce("pl"."description", ''::"text") <> ''::"text") then (("pl"."title" || '
'::"text") || "pl"."description")
		else "pl"."title"
	end as "text",
	"lower" (
		case
			when (coalesce("pl"."description", ''::"text") <> ''::"text") then (("pl"."title" || ' '::"text") || "pl"."description")
			else "pl"."title"
		end
	) as "text_normalized",
	"pl"."created_at" as "entity_created_at"
from
	"public"."phrase_playlist" "pl"
where
	("pl"."deleted" = false)
with
	no data;

alter table "public"."search_text_index" owner to "postgres";

create table if not exists "public"."user_client_event" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"created_at" timestamp with time zone default "now" () not null,
	"uid" "uuid" default "auth"."uid" (),
	"message" "text",
	"context" "jsonb",
	"url" "text"
);

alter table "public"."user_client_event" owner to "postgres";

create table if not exists "public"."user_review_milestone" (
	"id" "uuid" default "gen_random_uuid" () not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"lang" character varying not null,
	"day_session" "date" not null,
	"created_at" timestamp with time zone default "now" () not null,
	"event" "text" not null,
	"stage" smallint,
	constraint "user_review_milestone_event_check" check (("event" = any (array['session_started'::"text", 'stage_advanced'::"text", 'session_completed'::"text"]))),
	constraint "user_review_milestone_stage_check" check (
		(
			("stage" is null)
			or (
				("stage" >= 0)
				and ("stage" <= 5)
			)
		)
	)
);

alter table "public"."user_review_milestone" owner to "postgres";

create table if not exists "public"."user_review_session" (
	"lang" character varying not null,
	"uid" "uuid" default "auth"."uid" () not null,
	"day_session" "date" not null,
	"created_at" timestamp with time zone default "now" () not null,
	"manifest" "jsonb"
);

alter table "public"."user_review_session" owner to "postgres";

alter table only "public"."admin_user"
add constraint "admin_user_pkey" primary key ("uid");

alter table only "public"."phrase"
add constraint "card_phrase_id_int_key" unique ("id");

alter table only "public"."phrase"
add constraint "card_phrase_pkey" primary key ("id");

alter table only "public"."phrase_relation"
add constraint "card_see_also_pkey" primary key ("id");

alter table only "public"."phrase_relation"
add constraint "card_see_also_uuid_key" unique ("id");

alter table only "public"."phrase_translation"
add constraint "card_translation_pkey" primary key ("id");

alter table only "public"."phrase_translation"
add constraint "card_translation_uuid_key" unique ("id");

alter table only "public"."chat_message"
add constraint "chat_message_pkey" primary key ("id");

alter table only "public"."comment_phrase_link"
add constraint "comment_phrase_link_pkey" primary key ("id");

alter table only "public"."comment_upvote"
add constraint "comment_upvote_pkey" primary key ("comment_id", "uid");

alter table only "public"."db_meta"
add constraint "db_meta_pkey" primary key ("key");

alter table only "public"."feedback"
add constraint "feedback_pkey" primary key ("id");

alter table only "public"."friend_request_action"
add constraint "friend_request_action_pkey" primary key ("id");

alter table "public"."friend_request_action"
add constraint "friend_request_action_canonical_pair" check (
	(
		("uid_less" is not null)
		and ("uid_more" is not null)
		and ("uid_less" < "uid_more")
	)
) not valid;

alter table "public"."friend_request_action"
add constraint "friend_request_action_has_type" check (("action_type" is not null)) not valid;

alter table "public"."friend_request_action"
add constraint "friend_request_action_parties" check (
	(
		(
			("uid_by" = "uid_less")
			and ("uid_for" = "uid_more")
		)
		or (
			("uid_by" = "uid_more")
			and ("uid_for" = "uid_less")
		)
	)
) not valid;

alter table only "public"."language"
add constraint "language_code2_key" unique ("lang");

alter table only "public"."language"
add constraint "language_pkey" primary key ("lang");

alter table only "public"."message"
add constraint "message_pkey" primary key ("id");

alter table only "public"."message_tag_link"
add constraint "message_tag_link_pkey" primary key ("id");

alter table only "public"."message_tag"
add constraint "message_tag_pkey" primary key ("slug");

alter table only "public"."meta_language_change"
add constraint "meta_language_change_pkey" primary key ("id");

alter table only "public"."notification"
add constraint "notification_pkey" primary key ("id");

alter table only "public"."user_deck"
add constraint "one_deck_per_language_per_user" unique ("uid", "lang");

alter table only "public"."phrase_playlist"
add constraint "phrase_playlist_pkey" primary key ("id");

alter table only "public"."phrase_playlist_upvote"
add constraint "phrase_playlist_upvote_pkey" primary key ("playlist_id", "uid");

alter table only "public"."phrase_request"
add constraint "phrase_request_pkey" primary key ("id");

alter table only "public"."phrase_request_upvote"
add constraint "phrase_request_upvote_pkey" primary key ("request_id", "uid");

alter table only "public"."phrase_tag"
add constraint "phrase_tag_pkey" primary key ("id");

alter table only "public"."playlist_phrase_link"
add constraint "playlist_phrase_link_pkey" primary key ("id");

alter table only "public"."user_profile"
add constraint "profile_old_id_key" unique ("uid");

alter table only "public"."user_profile"
add constraint "profiles_pkey" primary key ("uid");

alter table only "public"."user_profile"
add constraint "profiles_username_key" unique ("username");

alter table only "public"."request_comment"
add constraint "request_comment_pkey" primary key ("id");

alter table only "public"."search_corpus"
add constraint "search_corpus_pkey" primary key ("source_type", "source_id");

alter table only "public"."tag"
add constraint "tag_name_lang_key" unique ("name", "lang");

alter table only "public"."tag"
add constraint "tag_pkey" primary key ("id");

alter table only "public"."comment_upvote"
add constraint "unique_user_comment_upvote" unique ("comment_id", "uid");

alter table only "public"."user_card_review"
add constraint "user_card_review_pkey" primary key ("id");

alter table only "public"."user_card"
add constraint "user_card_uid_phrase_id_direction_key" unique ("uid", "phrase_id", "direction");

alter table only "public"."user_client_event"
add constraint "user_client_event_pkey" primary key ("id");

alter table only "public"."user_card"
add constraint "user_deck_card_membership_pkey" primary key ("id");

alter table only "public"."user_card"
add constraint "user_deck_card_membership_uuid_key" unique ("id");

alter table only "public"."user_deck"
add constraint "user_deck_pkey" primary key ("id");

alter table only "public"."user_deck"
add constraint "user_deck_uuid_key" unique ("id");

alter table only "public"."user_review_milestone"
add constraint "user_review_milestone_pkey" primary key ("id");

alter table only "public"."user_review_session"
add constraint "user_review_session_pkey" primary key ("lang", "uid", "day_session");

create index "chat_message_playlist_id_idx" on "public"."chat_message" using "btree" ("playlist_id");

create index "chat_message_recipient_uid_sender_uid_created_at_idx" on "public"."chat_message" using "btree" ("recipient_uid", "sender_uid", "created_at" desc);

create index "chat_message_sender_uid_recipient_uid_created_at_idx" on "public"."chat_message" using "btree" ("sender_uid", "recipient_uid", "created_at" desc);

create index "chat_message_unread_idx" on "public"."chat_message" using "btree" ("recipient_uid", "read_at")
where
	("read_at" is null);

create index "feedback_created_at_idx" on "public"."feedback" using "btree" ("created_at" desc);

create index "idx_comment_created_at" on "public"."request_comment" using "btree" ("parent_comment_id", "created_at");

create index "idx_comment_parent" on "public"."request_comment" using "btree" ("parent_comment_id");

create index "idx_comment_phrase_link_comment" on "public"."comment_phrase_link" using "btree" ("comment_id");

create index "idx_comment_phrase_link_phrase" on "public"."comment_phrase_link" using "btree" ("phrase_id");

create index "idx_comment_phrase_link_request" on "public"."comment_phrase_link" using "btree" ("request_id");

create index "idx_comment_request_id" on "public"."request_comment" using "btree" ("request_id");

create index "idx_comment_upvotes" on "public"."request_comment" using "btree" ("request_id", "upvote_count" desc);

create unique index "idx_meta_language_lang" on "public"."meta_language" using "btree" ("lang");

create index "idx_notification_uid_created" on "public"."notification" using "btree" ("uid", "created_at" desc);

create index "idx_notification_uid_unread" on "public"."notification" using "btree" ("uid")
where
	("read_at" is null);

create index "idx_upvote_comment" on "public"."comment_upvote" using "btree" ("comment_id");

create index "idx_upvote_user" on "public"."comment_upvote" using "btree" ("uid");

create index "idx_user_review_milestone_session_created" on "public"."user_review_milestone" using "btree" ("uid", "lang", "day_session", "created_at" desc);

create index "message_tag_link_message_id_idx" on "public"."message_tag_link" using "btree" ("message_id");

create unique index "message_tag_link_message_id_tag_slug_live_idx" on "public"."message_tag_link" using "btree" ("message_id", "tag_slug")
where
	("deleted" = false);

create index "message_tag_link_tag_slug_idx" on "public"."message_tag_link" using "btree" ("tag_slug");

create index "phrase_playlist_uid_idx" on "public"."phrase_playlist" using "btree" ("uid");

create index "phrase_tag_phrase_id_idx" on "public"."phrase_tag" using "btree" ("phrase_id");

create unique index "phrase_tag_phrase_id_tag_id_live_idx" on "public"."phrase_tag" using "btree" ("phrase_id", "tag_id")
where
	("deleted" = false);

create index "playlist_phrase_link_phrase_id_idx" on "public"."playlist_phrase_link" using "btree" ("phrase_id");

create index "playlist_phrase_link_playlist_id_idx" on "public"."playlist_phrase_link" using "btree" ("playlist_id");

create index "search_corpus_embedding_hnsw_idx" on "public"."search_corpus" using "hnsw" ("embedding" "public"."vector_cosine_ops");

create index "search_corpus_entity_id_idx" on "public"."search_corpus" using "btree" ("entity_id");

create index "search_corpus_entity_lang_idx" on "public"."search_corpus" using "btree" ("entity_lang");

create index "search_corpus_entity_type_idx" on "public"."search_corpus" using "btree" ("entity_type");

create index "search_corpus_text_normalized_idx" on "public"."search_corpus" using "btree" ("text_normalized");

create index "search_corpus_vectorized_at_idx" on "public"."search_corpus" using "btree" ("vectorized_at");

create index "search_text_index_entity_id_idx" on "public"."search_text_index" using "btree" ("entity_id");

create index "search_text_index_entity_lang_idx" on "public"."search_text_index" using "btree" ("entity_lang");

create unique index "search_text_index_source_idx" on "public"."search_text_index" using "btree" ("source_type", "source_id");

create index "search_text_index_text_normalized_trgm_idx" on "public"."search_text_index" using "gin" ("text_normalized" "public"."gin_trgm_ops");

create unique index "uid_deck" on "public"."user_deck" using "btree" ("uid", "lang");

create unique index "unique_text_phrase_lang" on "public"."phrase_translation" using "btree" ("text", "lang", "phrase_id");

create or replace trigger "blank_removed_comment"
before update on "public"."request_comment" for each row when (
	(
		("old"."deleted" = false)
		and ("new"."deleted" = true)
	)
)
execute function "public"."blank_removed_comment" ();

create or replace trigger "bump_phrase_updated_at"
before update on "public"."phrase" for each row
execute function "public"."bump_phrase_updated_at" ();

create or replace trigger "cascade_soft_delete_comment"
after update on "public"."request_comment" for each row when (
	(
		("old"."deleted" = false)
		and ("new"."deleted" = true)
	)
)
execute function "public"."cascade_soft_delete_comment" ();

create or replace trigger "embed_corpus_on_phrase_change"
after insert or delete or update of "text",
"lang",
"archived" on "public"."phrase" for each row
execute function "public"."trigger_notify_corpus_embed_change" ('phrase');

create or replace trigger "embed_corpus_on_playlist_change"
after insert or delete or update of "title",
"description",
"lang",
"deleted" on "public"."phrase_playlist" for each row
execute function "public"."trigger_notify_corpus_embed_change" ('playlist');

create or replace trigger "embed_corpus_on_request_change"
after insert or delete or update of "prompt",
"lang",
"deleted" on "public"."phrase_request" for each row
execute function "public"."trigger_notify_corpus_embed_change" ('request');

create or replace trigger "embed_corpus_on_tag_change"
after insert or delete or update of "deleted" on "public"."phrase_tag" for each row
execute function "public"."trigger_notify_corpus_embed_change" ('phrase');

create or replace trigger "embed_corpus_on_translation_change"
after insert or delete or update of "text",
"lang",
"archived",
"phrase_id" on "public"."phrase_translation" for each row
execute function "public"."trigger_notify_corpus_embed_change" ('translation');

create or replace trigger "guard_anonymous_profile"
before update on "public"."user_profile" for each row
execute function "public"."guard_anonymous_profile" ();

create or replace trigger "guard_comment_phrase_link_update"
before update on "public"."comment_phrase_link" for each row
execute function "public"."guard_soft_delete_only" ();

create or replace trigger "guard_comment_upvote_update"
before update on "public"."comment_upvote" for each row
execute function "public"."guard_soft_delete_only" ();

create or replace trigger "guard_message_tag_link_update"
before update on "public"."message_tag_link" for each row
execute function "public"."guard_soft_delete_only" ();

create or replace trigger "guard_phrase_playlist_upvote_update"
before update on "public"."phrase_playlist_upvote" for each row
execute function "public"."guard_soft_delete_only" ();

create or replace trigger "guard_phrase_request_upvote_update"
before update on "public"."phrase_request_upvote" for each row
execute function "public"."guard_soft_delete_only" ();

create or replace trigger "guard_phrase_tag_update"
before update on "public"."phrase_tag" for each row
execute function "public"."guard_soft_delete_only" ();

create or replace trigger "mark_meta_language_on_deck_archive"
after update of "archived" on "public"."user_deck" for each row when (("old"."archived" is distinct from "new"."archived"))
execute function "public"."mark_meta_language_changed" ();

create or replace trigger "mark_meta_language_on_deck_change"
after insert or delete on "public"."user_deck" for each statement
execute function "public"."mark_meta_language_changed" ();

create or replace trigger "mark_meta_language_on_phrase_change"
after insert or delete on "public"."phrase" for each statement
execute function "public"."mark_meta_language_changed" ();

create or replace trigger "on_comment_upvote_changed"
after insert or delete or update on "public"."comment_upvote" for each row
execute function "public"."update_comment_upvote_count" ();

create or replace trigger "on_phrase_playlist_updated"
before update on "public"."phrase_playlist" for each row
execute function "public"."update_phrase_playlist_timestamp" ();

create or replace trigger "on_phrase_playlist_upvote_changed"
after insert or delete or update on "public"."phrase_playlist_upvote" for each row
execute function "public"."update_phrase_playlist_upvote_count" ();

create or replace trigger "on_phrase_request_auto_upvote"
after insert on "public"."phrase_request" for each row
execute function "public"."auto_upvote_new_request" ();

create or replace trigger "on_phrase_request_updated"
before update on "public"."phrase_request" for each row
execute function "public"."update_phrase_request_timestamp" ();

create or replace trigger "on_phrase_request_upvote_changed"
after insert or delete or update on "public"."phrase_request_upvote" for each row
execute function "public"."update_phrase_request_upvote_count" ();

create or replace trigger "on_playlist_phrase_link_changed"
after insert or delete on "public"."playlist_phrase_link" for each row
execute function "public"."update_parent_playlist_timestamp" ();

create or replace trigger "on_playlist_phrase_link_updated"
after update on "public"."playlist_phrase_link" for each row
execute function "public"."update_parent_playlist_timestamp" ();

create or replace trigger "refresh_text_index_on_phrase_change"
after insert or delete or update of "text",
"lang",
"archived" on "public"."phrase" for each statement
execute function "public"."trigger_refresh_search_text_index" ();

create or replace trigger "refresh_text_index_on_playlist_change"
after insert or delete or update of "title",
"description",
"lang",
"deleted" on "public"."phrase_playlist" for each statement
execute function "public"."trigger_refresh_search_text_index" ();

create or replace trigger "refresh_text_index_on_request_change"
after insert or delete or update of "prompt",
"lang",
"deleted" on "public"."phrase_request" for each statement
execute function "public"."trigger_refresh_search_text_index" ();

create or replace trigger "refresh_text_index_on_tag_change"
after insert or delete or update of "deleted" on "public"."phrase_tag" for each statement
execute function "public"."trigger_refresh_search_text_index" ();

create or replace trigger "refresh_text_index_on_translation_change"
after insert or delete or update of "text",
"lang",
"archived",
"phrase_id" on "public"."phrase_translation" for each statement
execute function "public"."trigger_refresh_search_text_index" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."chat_message" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."comment_phrase_link" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."comment_upvote" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."notification" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."phrase_playlist_upvote" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."phrase_request_upvote" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."phrase_tag" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."playlist_phrase_link" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."request_comment" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."user_card" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."user_card_review" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."user_deck" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "set_updated_at"
before insert or update on "public"."user_profile" for each row
execute function "public"."set_updated_at" ();

create or replace trigger "skip_stale_corpus_upsert"
before update on "public"."search_corpus" for each row
execute function "public"."skip_stale_corpus_upsert" ();

create or replace trigger "trg_notify_on_comment"
after insert on "public"."request_comment" for each row
execute function "public"."notify_on_comment" ();

create or replace trigger "trg_notify_on_phrase_reference"
after insert on "public"."comment_phrase_link" for each row
execute function "public"."notify_on_phrase_reference" ();

create or replace trigger "trg_notify_on_request_reupvote"
after update on "public"."phrase_request_upvote" for each row when (
	(
		("old"."deleted" = true)
		and ("new"."deleted" = false)
	)
)
execute function "public"."notify_on_request_upvote" ();

create or replace trigger "trg_notify_on_request_upvote"
after insert on "public"."phrase_request_upvote" for each row when (("new"."deleted" = false))
execute function "public"."notify_on_request_upvote" ();

create or replace trigger "trg_notify_on_translation"
after insert on "public"."phrase_translation" for each row
execute function "public"."notify_on_translation" ();

create or replace trigger "trigger_update_phrase_translation_updated_at"
before update on "public"."phrase_translation" for each row
execute function "public"."update_phrase_translation_updated_at" ();

create or replace trigger "trigger_cap_friend_request_action_created_at"
before insert on "public"."friend_request_action" for each row
execute function "public"."cap_friend_request_action_created_at" ();

alter table only "public"."admin_user"
add constraint "admin_user_uid_fkey" foreign key ("uid") references "auth"."users" ("id") on delete cascade;

alter table only "public"."chat_message"
add constraint "chat_message_lang_fkey" foreign key ("lang") references "public"."language" ("lang") on update cascade on delete set null;

alter table only "public"."chat_message"
add constraint "chat_message_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on delete set null;

alter table only "public"."chat_message"
add constraint "chat_message_playlist_id_fkey" foreign key ("playlist_id") references "public"."phrase_playlist" ("id") on delete set null;

alter table only "public"."chat_message"
add constraint "chat_message_recipient_uid_fkey" foreign key ("recipient_uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."chat_message"
add constraint "chat_message_related_message_id_fkey" foreign key ("related_message_id") references "public"."chat_message" ("id") on delete set null;

alter table only "public"."chat_message"
add constraint "chat_message_request_id_fkey" foreign key ("request_id") references "public"."phrase_request" ("id") on delete set null;

alter table only "public"."chat_message"
add constraint "chat_message_sender_uid_fkey" foreign key ("sender_uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."comment_phrase_link"
add constraint "comment_phrase_link_comment_id_fkey" foreign key ("comment_id") references "public"."request_comment" ("id") on delete cascade;

alter table only "public"."comment_phrase_link"
add constraint "comment_phrase_link_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on delete cascade;

alter table only "public"."comment_phrase_link"
add constraint "comment_phrase_link_request_id_fkey" foreign key ("request_id") references "public"."phrase_request" ("id") on delete cascade;

alter table only "public"."comment_upvote"
add constraint "comment_upvote_comment_id_fkey" foreign key ("comment_id") references "public"."request_comment" ("id") on delete cascade;

alter table only "public"."comment_upvote"
add constraint "comment_upvote_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."friend_request_action"
add constraint "friend_request_action_uid_by_fkey" foreign key ("uid_by") references "public"."user_profile" ("uid") on update cascade on delete cascade;

alter table only "public"."friend_request_action"
add constraint "friend_request_action_uid_for_fkey" foreign key ("uid_for") references "public"."user_profile" ("uid") on update cascade on delete cascade;

alter table only "public"."feedback"
add constraint "feedback_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on update cascade on delete set null;

alter table only "public"."friend_request_action"
add constraint "friend_request_action_uid_less_fkey" foreign key ("uid_less") references "public"."user_profile" ("uid") on update cascade on delete cascade;

alter table only "public"."friend_request_action"
add constraint "friend_request_action_uid_more_fkey" foreign key ("uid_more") references "public"."user_profile" ("uid") on update cascade on delete cascade;

alter table only "public"."message_tag_link"
add constraint "message_tag_link_message_id_fkey" foreign key ("message_id") references "public"."message" ("id") on delete cascade;

alter table only "public"."message_tag_link"
add constraint "message_tag_link_tag_slug_fkey" foreign key ("tag_slug") references "public"."message_tag" ("slug") on delete cascade;

alter table only "public"."notification"
add constraint "notification_actor_uid_fkey" foreign key ("actor_uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."notification"
add constraint "notification_comment_id_fkey" foreign key ("comment_id") references "public"."request_comment" ("id") on delete cascade;

alter table only "public"."notification"
add constraint "notification_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on delete cascade;

alter table only "public"."notification"
add constraint "notification_request_id_fkey" foreign key ("request_id") references "public"."phrase_request" ("id") on delete cascade;

alter table only "public"."notification"
add constraint "notification_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."phrase"
add constraint "phrase_added_by_fkey" foreign key ("added_by") references "public"."user_profile" ("uid") on delete set null;

alter table only "public"."phrase"
add constraint "phrase_lang_fkey" foreign key ("lang") references "public"."language" ("lang");

alter table only "public"."phrase_playlist"
add constraint "phrase_playlist_lang_fkey" foreign key ("lang") references "public"."language" ("lang") on update cascade on delete set null;

alter table only "public"."phrase_playlist_upvote"
add constraint "phrase_playlist_upvote_playlist_id_fkey" foreign key ("playlist_id") references "public"."phrase_playlist" ("id") on delete cascade;

alter table only "public"."phrase_playlist_upvote"
add constraint "phrase_playlist_upvote_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."phrase_request"
add constraint "phrase_request_lang_fkey" foreign key ("lang") references "public"."language" ("lang") on delete cascade;

alter table only "public"."phrase_request"
add constraint "phrase_request_message_id_fkey" foreign key ("message_id") references "public"."message" ("id") on delete restrict;

alter table only "public"."phrase_request"
add constraint "phrase_request_requester_uid_fkey" foreign key ("requester_uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."phrase_request_upvote"
add constraint "phrase_request_upvote_request_id_fkey" foreign key ("request_id") references "public"."phrase_request" ("id") on delete cascade;

alter table only "public"."phrase_request_upvote"
add constraint "phrase_request_upvote_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."phrase_relation"
add constraint "phrase_see_also_added_by_fkey" foreign key ("added_by") references "public"."user_profile" ("uid") on delete set null;

alter table only "public"."phrase_relation"
add constraint "phrase_see_also_from_phrase_id_fkey" foreign key ("from_phrase_id") references "public"."phrase" ("id");

alter table only "public"."phrase_relation"
add constraint "phrase_see_also_to_phrase_id_fkey" foreign key ("to_phrase_id") references "public"."phrase" ("id");

alter table only "public"."phrase_tag"
add constraint "phrase_tag_added_by_fkey" foreign key ("added_by") references "public"."user_profile" ("uid") on delete set null;

alter table only "public"."phrase_tag"
add constraint "phrase_tag_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on delete cascade;

alter table only "public"."phrase_tag"
add constraint "phrase_tag_tag_id_fkey" foreign key ("tag_id") references "public"."tag" ("id") on delete cascade;

alter table only "public"."phrase_translation"
add constraint "phrase_translation_added_by_fkey" foreign key ("added_by") references "public"."user_profile" ("uid") on delete set null;

alter table only "public"."phrase_translation"
add constraint "phrase_translation_lang_fkey" foreign key ("lang") references "public"."language" ("lang");

alter table only "public"."phrase_translation"
add constraint "phrase_translation_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on delete cascade;

alter table only "public"."playlist_phrase_link"
add constraint "playlist_phrase_link_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on delete cascade;

alter table only "public"."playlist_phrase_link"
add constraint "playlist_phrase_link_playlist_id_fkey" foreign key ("playlist_id") references "public"."phrase_playlist" ("id") on delete cascade;

alter table only "public"."request_comment"
add constraint "request_comment_parent_comment_id_fkey" foreign key ("parent_comment_id") references "public"."request_comment" ("id") on delete cascade;

alter table only "public"."request_comment"
add constraint "request_comment_request_id_fkey" foreign key ("request_id") references "public"."phrase_request" ("id") on delete cascade;

alter table only "public"."request_comment"
add constraint "request_comment_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on delete cascade;

alter table only "public"."tag"
add constraint "tag_added_by_fkey" foreign key ("added_by") references "public"."user_profile" ("uid") on delete set null;

alter table only "public"."tag"
add constraint "tag_lang_fkey" foreign key ("lang") references "public"."language" ("lang") on update cascade on delete cascade;

alter table only "public"."user_card"
add constraint "user_card_lang_fkey" foreign key ("lang") references "public"."language" ("lang") on update cascade on delete cascade;

alter table only "public"."user_card"
add constraint "user_card_lang_uid_fkey" foreign key ("uid", "lang") references "public"."user_deck" ("uid", "lang");

alter table only "public"."user_card"
add constraint "user_card_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on delete cascade;

alter table only "public"."user_card_review"
add constraint "user_card_review_lang_uid_fkey" foreign key ("uid", "lang") references "public"."user_deck" ("uid", "lang");

alter table only "public"."user_card_review"
add constraint "user_card_review_phrase_id_fkey" foreign key ("phrase_id") references "public"."phrase" ("id") on update cascade on delete set null;

alter table only "public"."user_card_review"
add constraint "user_card_review_phrase_id_uid_fkey" foreign key ("uid", "phrase_id", "direction") references "public"."user_card" ("uid", "phrase_id", "direction");

alter table only "public"."user_card_review"
add constraint "user_card_review_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on update cascade on delete cascade;

alter table only "public"."user_card_review"
add constraint "user_card_review_uid_lang_day_session_fkey" foreign key ("uid", "lang", "day_session") references "public"."user_review_session" ("uid", "lang", "day_session") on update cascade on delete set null;

alter table only "public"."user_card"
add constraint "user_card_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on update cascade on delete cascade;

alter table only "public"."user_client_event"
add constraint "user_client_event_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on update cascade on delete set null;

alter table only "public"."user_deck"
add constraint "user_deck_lang_fkey" foreign key ("lang") references "public"."language" ("lang");

alter table only "public"."user_deck"
add constraint "user_deck_uid_fkey" foreign key ("uid") references "public"."user_profile" ("uid") on update cascade on delete cascade;

alter table only "public"."user_review_milestone"
add constraint "user_review_milestone_session_fkey" foreign key ("uid", "lang", "day_session") references "public"."user_review_session" ("uid", "lang", "day_session") on update cascade on delete cascade;

alter table only "public"."user_review_session"
add constraint "user_review_session_lang_uid_fkey" foreign key ("lang", "uid") references "public"."user_deck" ("lang", "uid") on update cascade on delete cascade;

create policy "Admins can delete message tag links" on "public"."message_tag_link" for delete to "authenticated" using ("public"."is_admin" ());

create policy "Admins can delete message tags" on "public"."message_tag" for delete to "authenticated" using ("public"."is_admin" ());

create policy "Admins can delete phrase tags" on "public"."phrase_tag" for delete to "authenticated" using ("public"."is_admin" ());

create policy "Admins can insert message tag links" on "public"."message_tag_link" for insert to "authenticated"
with
	check ("public"."is_admin" ());

create policy "Admins can insert message tags" on "public"."message_tag" for insert to "authenticated"
with
	check ("public"."is_admin" ());

create policy "Admins can read all feedback" on "public"."feedback" for
select
	to "authenticated" using ("public"."is_admin" ());

create policy "Admins can update message tag links" on "public"."message_tag_link"
for update
	to "authenticated" using ("public"."is_admin" ())
with
	check ("public"."is_admin" ());

create policy "Admins can update message tags" on "public"."message_tag"
for update
	to "authenticated" using ("public"."is_admin" ())
with
	check ("public"."is_admin" ());

create policy "Admins can update messages" on "public"."message"
for update
	to "authenticated" using ("public"."is_admin" ())
with
	check ("public"."is_admin" ());

create policy "Admins can update phrases" on "public"."phrase"
for update
	to "authenticated" using ("public"."is_admin" ())
with
	check ("public"."is_admin" ());

create policy "Admins can update requests" on "public"."phrase_request"
for update
	to "authenticated" using ("public"."is_admin" ())
with
	check ("public"."is_admin" ());

create policy "Admins can update translations" on "public"."phrase_translation"
for update
	to "authenticated" using ("public"."is_admin" ())
with
	check ("public"."is_admin" ());

create policy "Anonymous users cannot add public content" on "public"."chat_message" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."comment_phrase_link" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."comment_upvote" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."friend_request_action" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."message_tag" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."message_tag_link" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase_playlist" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase_playlist_upvote" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase_relation" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase_request" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase_request_upvote" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase_tag" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."phrase_translation" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."playlist_phrase_link" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."request_comment" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anonymous users cannot add public content" on "public"."tag" as restrictive for insert to "authenticated"
with
	check (
		(
			not (
				select
					"public"."is_anonymous" () as "is_anonymous"
			)
		)
	);

create policy "Anyone can send feedback as themselves" on "public"."feedback" for insert to "authenticated",
"anon"
with
	check ((not ("uid" is distinct from "auth"."uid" ())));

create policy "Authenticated users can add phrase relations" on "public"."phrase_relation" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "added_by"
		)
	);

create policy "Authenticated users can add phrases" on "public"."phrase" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "added_by"
		)
	);

create policy "Authenticated users can add translations" on "public"."phrase_translation" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "added_by"
		)
	);

create policy "Authenticated users can create tags" on "public"."tag" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "added_by"
		)
	);

create policy "Authenticated users can link tags to phrases" on "public"."phrase_tag" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "added_by"
		)
	);

create policy "Enable delete for users based on uid" on "public"."phrase_playlist" for delete to "authenticated" using (
	(
		(
			select
				"auth"."uid" () as "uid"
		) = "uid"
	)
);

create policy "Enable delete for users based on uid" on "public"."playlist_phrase_link" for delete to "authenticated" using (
	(
		(
			select
				"auth"."uid" () as "uid"
		) = "uid"
	)
);

create policy "Enable insert for authenticated users only" on "public"."user_card_review" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable insert for authenticated users only" on "public"."user_review_milestone" for insert to "authenticated"
with
	check (("uid" = "auth"."uid" ()));

create policy "Enable insert for authenticated users only" on "public"."user_review_session" for insert to "authenticated"
with
	check (("uid" = "auth"."uid" ()));

create policy "Enable insert for users based on uid" on "public"."phrase_playlist" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable insert for users based on uid" on "public"."playlist_phrase_link" for insert to "authenticated"
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable read access for all users" on "public"."comment_phrase_link" for
select
	using (true);

create policy "Enable read access for all users" on "public"."language" for
select
	using (true);

create policy "Enable read access for all users" on "public"."message" for
select
	using (true);

create policy "Enable read access for all users" on "public"."message_tag" for
select
	using (true);

create policy "Enable read access for all users" on "public"."message_tag_link" for
select
	using (
		(
			("deleted" = false)
			or "public"."is_admin" ()
		)
	);

create policy "Enable read access for all users" on "public"."phrase" for
select
	using (
		case
			when (not "archived") then true
			else "public"."is_admin" ()
		end
	);

create policy "Enable read access for all users" on "public"."phrase_playlist" for
select
	using (
		(
			("deleted" = false)
			or ("uid" = "auth"."uid" ())
			or "public"."is_admin" ()
		)
	);

create policy "Enable read access for all users" on "public"."phrase_relation" for
select
	using (true);

create policy "Enable read access for all users" on "public"."phrase_request" for
select
	using (
		(
			("deleted" = false)
			or ("requester_uid" = "auth"."uid" ())
			or "public"."is_admin" ()
		)
	);

create policy "Enable read access for all users" on "public"."phrase_tag" for
select
	using (true);

create policy "Enable read access for all users" on "public"."phrase_translation" for
select
	using (
		case
			when (not "archived") then true
			when (
				"added_by" = (
					select
						"auth"."uid" () as "uid"
				)
			) then true
			else "public"."is_admin" ()
		end
	);

create policy "Enable read access for all users" on "public"."playlist_phrase_link" for
select
	using (true);

create policy "Enable read access for all users" on "public"."request_comment" for
select
	using (true);

create policy "Enable read access for all users" on "public"."tag" for
select
	using (true);

create policy "Enable update for users based on uid" on "public"."playlist_phrase_link"
for update
	to "authenticated" using (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	)
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable users to update their own data" on "public"."user_review_session"
for update
	to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Enable users to update their own data only" on "public"."user_card_review"
for update
	to "authenticated" using (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	)
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable users to view their own data only" on "public"."comment_upvote" for
select
	to "authenticated" using (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable users to view their own data only" on "public"."friend_request_action" for
select
	to "authenticated" using (
		(
			(
				(
					select
						"auth"."uid" () as "uid"
				) = "uid_by"
			)
			or (
				(
					select
						"auth"."uid" () as "uid"
				) = "uid_for"
			)
		)
	);

create policy "Enable users to view their own data only" on "public"."user_card_review" for
select
	to "authenticated" using (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable users to view their own data only" on "public"."user_review_milestone" for
select
	to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Enable users to view their own data only" on "public"."user_review_session" for
select
	to "authenticated" using (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "uid"
		)
	);

create policy "Enable users to view their own upvotes" on "public"."phrase_playlist_upvote" for
select
	to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Enable users to view their own upvotes" on "public"."phrase_request_upvote" for
select
	to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Policy with table joins" on "public"."friend_request_action" for insert to "authenticated"
with
	check (
		(
			(
				(
					select
						"auth"."uid" () as "uid"
				) = "uid_by"
			)
			and (
				(
					(
						(
							select
								"auth"."uid" () as "uid"
						) = "uid_less"
					)
					and ("uid_for" = "uid_more")
				)
				or (
					(
						(
							select
								"auth"."uid" () as "uid"
						) = "uid_more"
					)
					and ("uid_for" = "uid_less")
				)
			)
		)
	);

create policy "Recipients can mark messages as read" on "public"."chat_message"
for update
	using (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "recipient_uid"
		)
	)
with
	check (
		(
			(
				select
					"auth"."uid" () as "uid"
			) = "recipient_uid"
		)
	);

create policy "Taggers and admins can soft-delete phrase tags" on "public"."phrase_tag"
for update
	to "authenticated" using (
		(
			(
				"added_by" = (
					select
						"auth"."uid" () as "uid"
				)
			)
			or "public"."is_admin" ()
		)
	)
with
	check (
		(
			(
				"added_by" = (
					select
						"auth"."uid" () as "uid"
				)
			)
			or "public"."is_admin" ()
		)
	);

create policy "User can view and update their own profile" on "public"."user_profile" to "authenticated" using (("uid" = "auth"."uid" ()))
with
	check (("uid" = "auth"."uid" ()));

create policy "User data only for this user" on "public"."user_card" using (("auth"."uid" () = "uid"))
with
	check (("auth"."uid" () = "uid"));

create policy "User data only for this user" on "public"."user_deck" using (("auth"."uid" () = "uid"))
with
	check (("auth"."uid" () = "uid"));

create policy "Users can create comments" on "public"."request_comment" for insert to "authenticated"
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can create their own requests" on "public"."phrase_request" for insert to "authenticated"
with
	check (("requester_uid" = "auth"."uid" ()));

create policy "Users can create upvotes" on "public"."comment_upvote" for insert to "authenticated"
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can create upvotes" on "public"."phrase_playlist_upvote" for insert to "authenticated"
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can create upvotes" on "public"."phrase_request_upvote" for insert to "authenticated"
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can delete own comments" on "public"."request_comment" for delete to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Users can delete own upvotes" on "public"."comment_upvote" for delete to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Users can delete own upvotes" on "public"."phrase_playlist_upvote" for delete to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Users can delete own upvotes" on "public"."phrase_request_upvote" for delete to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Users can delete phrase links for their own comments" on "public"."comment_phrase_link" for delete to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Users can insert phrase links for their own comments" on "public"."comment_phrase_link" for insert to "authenticated"
with
	check (
		(
			("uid" = "auth"."uid" ())
			and (
				exists (
					select
						1
					from
						"public"."request_comment"
					where
						(
							("request_comment"."id" = "comment_phrase_link"."comment_id")
							and ("request_comment"."uid" = "auth"."uid" ())
						)
				)
			)
		)
	);

create policy "Users can log their own events" on "public"."user_client_event" for insert to "authenticated",
"anon"
with
	check ((not ("uid" is distinct from "auth"."uid" ())));

create policy "Users can read own admin status" on "public"."admin_user" for
select
	to "authenticated" using (("auth"."uid" () = "uid"));

create policy "Users can read own notifications" on "public"."notification" for
select
	using (("uid" = "auth"."uid" ()));

create policy "Users can read their own feedback" on "public"."feedback" for
select
	to "authenticated" using (("uid" = "auth"."uid" ()));

create policy "Users can send messages to friends" on "public"."chat_message" for insert
with
	check (
		(
			(
				(
					select
						"auth"."uid" () as "uid"
				) = "sender_uid"
			)
			and "public"."are_friends" ("sender_uid", "recipient_uid")
		)
	);

create policy "Users can soft-delete phrase links for their own comments" on "public"."comment_phrase_link"
for update
	to "authenticated" using (
		(
			"uid" = (
				select
					"auth"."uid" () as "uid"
			)
		)
	)
with
	check (
		(
			"uid" = (
				select
					"auth"."uid" () as "uid"
			)
		)
	);

create policy "Users can update own comments" on "public"."request_comment"
for update
	to "authenticated" using (("uid" = "auth"."uid" ()))
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can update own notifications" on "public"."notification"
for update
	using (("uid" = "auth"."uid" ()));

create policy "Users can update own upvotes" on "public"."comment_upvote"
for update
	to "authenticated" using (("uid" = "auth"."uid" ()))
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can update own upvotes" on "public"."phrase_playlist_upvote"
for update
	to "authenticated" using (("uid" = "auth"."uid" ()))
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can update own upvotes" on "public"."phrase_request_upvote"
for update
	to "authenticated" using (("uid" = "auth"."uid" ()))
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can update their own playlists" on "public"."phrase_playlist"
for update
	to "authenticated" using (
		(
			("uid" = "auth"."uid" ())
			and ("deleted" = false)
		)
	)
with
	check (("uid" = "auth"."uid" ()));

create policy "Users can update their own requests" on "public"."phrase_request"
for update
	to "authenticated" using (
		(
			("requester_uid" = "auth"."uid" ())
			and ("deleted" = false)
		)
	)
with
	check (("requester_uid" = "auth"."uid" ()));

create policy "Users can update their own translations" on "public"."phrase_translation"
for update
	to "authenticated" using (
		(
			"added_by" = (
				select
					"auth"."uid" () as "uid"
			)
		)
	)
with
	check (
		(
			"added_by" = (
				select
					"auth"."uid" () as "uid"
			)
		)
	);

create policy "Users can view their own chat messages" on "public"."chat_message" for
select
	using (
		(
			(
				(
					select
						"auth"."uid" () as "uid"
				) = "sender_uid"
			)
			or (
				(
					select
						"auth"."uid" () as "uid"
				) = "recipient_uid"
			)
		)
	);

alter table "public"."admin_user" enable row level security;

alter table "public"."chat_message" enable row level security;

alter table "public"."comment_phrase_link" enable row level security;

alter table "public"."comment_upvote" enable row level security;

alter table "public"."feedback" enable row level security;

alter table "public"."friend_request_action" enable row level security;

alter table "public"."language" enable row level security;

alter table "public"."message" enable row level security;

alter table "public"."message_tag" enable row level security;

alter table "public"."message_tag_link" enable row level security;

alter table "public"."meta_language_change" enable row level security;

alter table "public"."notification" enable row level security;

alter table "public"."phrase" enable row level security;

alter table "public"."phrase_playlist" enable row level security;

alter table "public"."phrase_playlist_upvote" enable row level security;

alter table "public"."phrase_relation" enable row level security;

alter table "public"."phrase_request" enable row level security;

alter table "public"."phrase_request_upvote" enable row level security;

alter table "public"."phrase_tag" enable row level security;

alter table "public"."phrase_translation" enable row level security;

alter table "public"."playlist_phrase_link" enable row level security;

alter table "public"."request_comment" enable row level security;

alter table "public"."search_corpus" enable row level security;

create policy "corpus_writer_all" on "public"."search_corpus" to "corpus_writer" using (true)
with
	check (true);

create policy "search_corpus_public_read" on "public"."search_corpus" for
select
	to "authenticated",
	"anon" using (true);

alter table "public"."tag" enable row level security;

alter table "public"."user_card" enable row level security;

alter table "public"."user_card_review" enable row level security;

alter table "public"."user_client_event" enable row level security;

alter table "public"."user_deck" enable row level security;

alter table "public"."user_profile" enable row level security;

alter table "public"."user_review_milestone" enable row level security;

alter table "public"."user_review_session" enable row level security;

alter publication "supabase_realtime" owner to "postgres";

alter publication "supabase_realtime"
add table only "public"."chat_message";

alter publication "supabase_realtime"
add table only "public"."comment_phrase_link";

alter publication "supabase_realtime"
add table only "public"."comment_upvote";

alter publication "supabase_realtime"
add table only "public"."friend_request_action";

alter publication "supabase_realtime"
add table only "public"."notification";

alter publication "supabase_realtime"
add table only "public"."phrase_playlist_upvote";

alter publication "supabase_realtime"
add table only "public"."phrase_request_upvote";

alter publication "supabase_realtime"
add table only "public"."phrase_tag";

alter publication "supabase_realtime"
add table only "public"."playlist_phrase_link";

alter publication "supabase_realtime"
add table only "public"."request_comment";

alter publication "supabase_realtime"
add table only "public"."user_card";

alter publication "supabase_realtime"
add table only "public"."user_card_review";

alter publication "supabase_realtime"
add table only "public"."user_deck";

alter publication "supabase_realtime"
add table only "public"."user_profile";

alter publication "supabase_realtime"
add table only "public"."user_review_milestone";

alter publication "supabase_realtime"
add table only "public"."user_review_session";

grant usage on schema "admin" to "admin_reader";

revoke usage on schema "public"
from
	public;

grant usage on schema "public" to "anon";

grant usage on schema "public" to "authenticated";

grant usage on schema "public" to "service_role";

grant usage on schema "public" to "admin_reader";

grant usage on schema "public" to "corpus_writer";

grant all on function "public"."gtrgm_in" ("cstring") to "postgres";

grant all on function "public"."gtrgm_in" ("cstring") to "anon";

grant all on function "public"."gtrgm_in" ("cstring") to "authenticated";

grant all on function "public"."gtrgm_in" ("cstring") to "service_role";

grant all on function "public"."gtrgm_out" ("public"."gtrgm") to "postgres";

grant all on function "public"."gtrgm_out" ("public"."gtrgm") to "anon";

grant all on function "public"."gtrgm_out" ("public"."gtrgm") to "authenticated";

grant all on function "public"."gtrgm_out" ("public"."gtrgm") to "service_role";

grant all on function "public"."halfvec_in" ("cstring", "oid", integer) to "postgres";

grant all on function "public"."halfvec_in" ("cstring", "oid", integer) to "anon";

grant all on function "public"."halfvec_in" ("cstring", "oid", integer) to "authenticated";

grant all on function "public"."halfvec_in" ("cstring", "oid", integer) to "service_role";

grant all on function "public"."halfvec_out" ("public"."halfvec") to "postgres";

grant all on function "public"."halfvec_out" ("public"."halfvec") to "anon";

grant all on function "public"."halfvec_out" ("public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_out" ("public"."halfvec") to "service_role";

grant all on function "public"."halfvec_recv" ("internal", "oid", integer) to "postgres";

grant all on function "public"."halfvec_recv" ("internal", "oid", integer) to "anon";

grant all on function "public"."halfvec_recv" ("internal", "oid", integer) to "authenticated";

grant all on function "public"."halfvec_recv" ("internal", "oid", integer) to "service_role";

grant all on function "public"."halfvec_send" ("public"."halfvec") to "postgres";

grant all on function "public"."halfvec_send" ("public"."halfvec") to "anon";

grant all on function "public"."halfvec_send" ("public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_send" ("public"."halfvec") to "service_role";

grant all on function "public"."halfvec_typmod_in" ("cstring" []) to "postgres";

grant all on function "public"."halfvec_typmod_in" ("cstring" []) to "anon";

grant all on function "public"."halfvec_typmod_in" ("cstring" []) to "authenticated";

grant all on function "public"."halfvec_typmod_in" ("cstring" []) to "service_role";

grant all on function "public"."set_updated_at" () to "anon";

grant all on function "public"."set_updated_at" () to "authenticated";

grant all on function "public"."set_updated_at" () to "service_role";

grant all on function "public"."sparsevec_in" ("cstring", "oid", integer) to "postgres";

grant all on function "public"."sparsevec_in" ("cstring", "oid", integer) to "anon";

grant all on function "public"."sparsevec_in" ("cstring", "oid", integer) to "authenticated";

grant all on function "public"."sparsevec_in" ("cstring", "oid", integer) to "service_role";

grant all on function "public"."sparsevec_out" ("public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_out" ("public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_out" ("public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_out" ("public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_recv" ("internal", "oid", integer) to "postgres";

grant all on function "public"."sparsevec_recv" ("internal", "oid", integer) to "anon";

grant all on function "public"."sparsevec_recv" ("internal", "oid", integer) to "authenticated";

grant all on function "public"."sparsevec_recv" ("internal", "oid", integer) to "service_role";

grant all on function "public"."sparsevec_send" ("public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_send" ("public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_send" ("public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_send" ("public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_typmod_in" ("cstring" []) to "postgres";

grant all on function "public"."sparsevec_typmod_in" ("cstring" []) to "anon";

grant all on function "public"."sparsevec_typmod_in" ("cstring" []) to "authenticated";

grant all on function "public"."sparsevec_typmod_in" ("cstring" []) to "service_role";

grant all on function "public"."vector_in" ("cstring", "oid", integer) to "postgres";

grant all on function "public"."vector_in" ("cstring", "oid", integer) to "anon";

grant all on function "public"."vector_in" ("cstring", "oid", integer) to "authenticated";

grant all on function "public"."vector_in" ("cstring", "oid", integer) to "service_role";

grant all on function "public"."vector_out" ("public"."vector") to "postgres";

grant all on function "public"."vector_out" ("public"."vector") to "anon";

grant all on function "public"."vector_out" ("public"."vector") to "authenticated";

grant all on function "public"."vector_out" ("public"."vector") to "service_role";

grant all on function "public"."vector_recv" ("internal", "oid", integer) to "postgres";

grant all on function "public"."vector_recv" ("internal", "oid", integer) to "anon";

grant all on function "public"."vector_recv" ("internal", "oid", integer) to "authenticated";

grant all on function "public"."vector_recv" ("internal", "oid", integer) to "service_role";

grant all on function "public"."vector_send" ("public"."vector") to "postgres";

grant all on function "public"."vector_send" ("public"."vector") to "anon";

grant all on function "public"."vector_send" ("public"."vector") to "authenticated";

grant all on function "public"."vector_send" ("public"."vector") to "service_role";

grant all on function "public"."vector_typmod_in" ("cstring" []) to "postgres";

grant all on function "public"."vector_typmod_in" ("cstring" []) to "anon";

grant all on function "public"."vector_typmod_in" ("cstring" []) to "authenticated";

grant all on function "public"."vector_typmod_in" ("cstring" []) to "service_role";

grant all on function "public"."array_to_halfvec" (real[], integer, boolean) to "postgres";

grant all on function "public"."array_to_halfvec" (real[], integer, boolean) to "anon";

grant all on function "public"."array_to_halfvec" (real[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_halfvec" (real[], integer, boolean) to "service_role";

grant all on function "public"."array_to_sparsevec" (real[], integer, boolean) to "postgres";

grant all on function "public"."array_to_sparsevec" (real[], integer, boolean) to "anon";

grant all on function "public"."array_to_sparsevec" (real[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_sparsevec" (real[], integer, boolean) to "service_role";

grant all on function "public"."array_to_vector" (real[], integer, boolean) to "postgres";

grant all on function "public"."array_to_vector" (real[], integer, boolean) to "anon";

grant all on function "public"."array_to_vector" (real[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_vector" (real[], integer, boolean) to "service_role";

grant all on function "public"."array_to_halfvec" (double precision[], integer, boolean) to "postgres";

grant all on function "public"."array_to_halfvec" (double precision[], integer, boolean) to "anon";

grant all on function "public"."array_to_halfvec" (double precision[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_halfvec" (double precision[], integer, boolean) to "service_role";

grant all on function "public"."array_to_sparsevec" (double precision[], integer, boolean) to "postgres";

grant all on function "public"."array_to_sparsevec" (double precision[], integer, boolean) to "anon";

grant all on function "public"."array_to_sparsevec" (double precision[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_sparsevec" (double precision[], integer, boolean) to "service_role";

grant all on function "public"."array_to_vector" (double precision[], integer, boolean) to "postgres";

grant all on function "public"."array_to_vector" (double precision[], integer, boolean) to "anon";

grant all on function "public"."array_to_vector" (double precision[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_vector" (double precision[], integer, boolean) to "service_role";

grant all on function "public"."array_to_halfvec" (integer[], integer, boolean) to "postgres";

grant all on function "public"."array_to_halfvec" (integer[], integer, boolean) to "anon";

grant all on function "public"."array_to_halfvec" (integer[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_halfvec" (integer[], integer, boolean) to "service_role";

grant all on function "public"."array_to_sparsevec" (integer[], integer, boolean) to "postgres";

grant all on function "public"."array_to_sparsevec" (integer[], integer, boolean) to "anon";

grant all on function "public"."array_to_sparsevec" (integer[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_sparsevec" (integer[], integer, boolean) to "service_role";

grant all on function "public"."array_to_vector" (integer[], integer, boolean) to "postgres";

grant all on function "public"."array_to_vector" (integer[], integer, boolean) to "anon";

grant all on function "public"."array_to_vector" (integer[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_vector" (integer[], integer, boolean) to "service_role";

grant all on function "public"."array_to_halfvec" (numeric[], integer, boolean) to "postgres";

grant all on function "public"."array_to_halfvec" (numeric[], integer, boolean) to "anon";

grant all on function "public"."array_to_halfvec" (numeric[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_halfvec" (numeric[], integer, boolean) to "service_role";

grant all on function "public"."array_to_sparsevec" (numeric[], integer, boolean) to "postgres";

grant all on function "public"."array_to_sparsevec" (numeric[], integer, boolean) to "anon";

grant all on function "public"."array_to_sparsevec" (numeric[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_sparsevec" (numeric[], integer, boolean) to "service_role";

grant all on function "public"."array_to_vector" (numeric[], integer, boolean) to "postgres";

grant all on function "public"."array_to_vector" (numeric[], integer, boolean) to "anon";

grant all on function "public"."array_to_vector" (numeric[], integer, boolean) to "authenticated";

grant all on function "public"."array_to_vector" (numeric[], integer, boolean) to "service_role";

grant all on function "public"."halfvec_to_float4" ("public"."halfvec", integer, boolean) to "postgres";

grant all on function "public"."halfvec_to_float4" ("public"."halfvec", integer, boolean) to "anon";

grant all on function "public"."halfvec_to_float4" ("public"."halfvec", integer, boolean) to "authenticated";

grant all on function "public"."halfvec_to_float4" ("public"."halfvec", integer, boolean) to "service_role";

grant all on function "public"."halfvec" ("public"."halfvec", integer, boolean) to "postgres";

grant all on function "public"."halfvec" ("public"."halfvec", integer, boolean) to "anon";

grant all on function "public"."halfvec" ("public"."halfvec", integer, boolean) to "authenticated";

grant all on function "public"."halfvec" ("public"."halfvec", integer, boolean) to "service_role";

grant all on function "public"."halfvec_to_sparsevec" ("public"."halfvec", integer, boolean) to "postgres";

grant all on function "public"."halfvec_to_sparsevec" ("public"."halfvec", integer, boolean) to "anon";

grant all on function "public"."halfvec_to_sparsevec" ("public"."halfvec", integer, boolean) to "authenticated";

grant all on function "public"."halfvec_to_sparsevec" ("public"."halfvec", integer, boolean) to "service_role";

grant all on function "public"."halfvec_to_vector" ("public"."halfvec", integer, boolean) to "postgres";

grant all on function "public"."halfvec_to_vector" ("public"."halfvec", integer, boolean) to "anon";

grant all on function "public"."halfvec_to_vector" ("public"."halfvec", integer, boolean) to "authenticated";

grant all on function "public"."halfvec_to_vector" ("public"."halfvec", integer, boolean) to "service_role";

grant all on function "public"."sparsevec_to_halfvec" ("public"."sparsevec", integer, boolean) to "postgres";

grant all on function "public"."sparsevec_to_halfvec" ("public"."sparsevec", integer, boolean) to "anon";

grant all on function "public"."sparsevec_to_halfvec" ("public"."sparsevec", integer, boolean) to "authenticated";

grant all on function "public"."sparsevec_to_halfvec" ("public"."sparsevec", integer, boolean) to "service_role";

grant all on function "public"."sparsevec" ("public"."sparsevec", integer, boolean) to "postgres";

grant all on function "public"."sparsevec" ("public"."sparsevec", integer, boolean) to "anon";

grant all on function "public"."sparsevec" ("public"."sparsevec", integer, boolean) to "authenticated";

grant all on function "public"."sparsevec" ("public"."sparsevec", integer, boolean) to "service_role";

grant all on function "public"."sparsevec_to_vector" ("public"."sparsevec", integer, boolean) to "postgres";

grant all on function "public"."sparsevec_to_vector" ("public"."sparsevec", integer, boolean) to "anon";

grant all on function "public"."sparsevec_to_vector" ("public"."sparsevec", integer, boolean) to "authenticated";

grant all on function "public"."sparsevec_to_vector" ("public"."sparsevec", integer, boolean) to "service_role";

grant all on function "public"."vector_to_float4" ("public"."vector", integer, boolean) to "postgres";

grant all on function "public"."vector_to_float4" ("public"."vector", integer, boolean) to "anon";

grant all on function "public"."vector_to_float4" ("public"."vector", integer, boolean) to "authenticated";

grant all on function "public"."vector_to_float4" ("public"."vector", integer, boolean) to "service_role";

grant all on function "public"."vector_to_halfvec" ("public"."vector", integer, boolean) to "postgres";

grant all on function "public"."vector_to_halfvec" ("public"."vector", integer, boolean) to "anon";

grant all on function "public"."vector_to_halfvec" ("public"."vector", integer, boolean) to "authenticated";

grant all on function "public"."vector_to_halfvec" ("public"."vector", integer, boolean) to "service_role";

grant all on function "public"."vector_to_sparsevec" ("public"."vector", integer, boolean) to "postgres";

grant all on function "public"."vector_to_sparsevec" ("public"."vector", integer, boolean) to "anon";

grant all on function "public"."vector_to_sparsevec" ("public"."vector", integer, boolean) to "authenticated";

grant all on function "public"."vector_to_sparsevec" ("public"."vector", integer, boolean) to "service_role";

grant all on function "public"."vector" ("public"."vector", integer, boolean) to "postgres";

grant all on function "public"."vector" ("public"."vector", integer, boolean) to "anon";

grant all on function "public"."vector" ("public"."vector", integer, boolean) to "authenticated";

grant all on function "public"."vector" ("public"."vector", integer, boolean) to "service_role";

grant all on function "public"."are_friends" ("uid1" "uuid", "uid2" "uuid") to "anon";

grant all on function "public"."are_friends" ("uid1" "uuid", "uid2" "uuid") to "authenticated";

grant all on function "public"."are_friends" ("uid1" "uuid", "uid2" "uuid") to "service_role";

grant all on function "public"."auto_upvote_new_request" () to "anon";

grant all on function "public"."auto_upvote_new_request" () to "authenticated";

grant all on function "public"."auto_upvote_new_request" () to "service_role";

grant all on function "public"."binary_quantize" ("public"."halfvec") to "postgres";

grant all on function "public"."binary_quantize" ("public"."halfvec") to "anon";

grant all on function "public"."binary_quantize" ("public"."halfvec") to "authenticated";

grant all on function "public"."binary_quantize" ("public"."halfvec") to "service_role";

grant all on function "public"."binary_quantize" ("public"."vector") to "postgres";

grant all on function "public"."binary_quantize" ("public"."vector") to "anon";

grant all on function "public"."binary_quantize" ("public"."vector") to "authenticated";

grant all on function "public"."binary_quantize" ("public"."vector") to "service_role";

grant all on function "public"."blank_removed_comment" () to "anon";

grant all on function "public"."blank_removed_comment" () to "authenticated";

grant all on function "public"."blank_removed_comment" () to "service_role";

grant all on function "public"."bump_phrase_updated_at" () to "anon";

grant all on function "public"."bump_phrase_updated_at" () to "authenticated";

grant all on function "public"."bump_phrase_updated_at" () to "service_role";

grant all on function "public"."cap_friend_request_action_created_at" () to "anon";

grant all on function "public"."cap_friend_request_action_created_at" () to "authenticated";

grant all on function "public"."cap_friend_request_action_created_at" () to "service_role";

grant all on function "public"."cascade_soft_delete_comment" () to "anon";

grant all on function "public"."cascade_soft_delete_comment" () to "authenticated";

grant all on function "public"."cascade_soft_delete_comment" () to "service_role";

grant all on function "public"."claim_guest_username" () to "anon";

grant all on function "public"."claim_guest_username" () to "authenticated";

grant all on function "public"."claim_guest_username" () to "service_role";

grant all on function "public"."cosine_distance" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."cosine_distance" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."cosine_distance" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."cosine_distance" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."cosine_distance" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."cosine_distance" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."cosine_distance" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."cosine_distance" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."cosine_distance" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."cosine_distance" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."cosine_distance" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."cosine_distance" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."confirm_draft_phrase" ("p_phrase_id" "uuid") to "authenticated";

grant all on function "public"."confirm_draft_phrase" ("p_phrase_id" "uuid") to "service_role";

grant all on function "public"."create_comment_with_phrases" ("p_request_id" "uuid", "p_content" "text", "p_parent_comment_id" "uuid", "p_phrase_ids" "uuid" []) to "anon";

grant all on function "public"."create_comment_with_phrases" ("p_request_id" "uuid", "p_content" "text", "p_parent_comment_id" "uuid", "p_phrase_ids" "uuid" []) to "authenticated";

grant all on function "public"."create_comment_with_phrases" ("p_request_id" "uuid", "p_content" "text", "p_parent_comment_id" "uuid", "p_phrase_ids" "uuid" []) to "service_role";

grant all on function "public"."create_orphan_message" () to "anon";

grant all on function "public"."create_orphan_message" () to "authenticated";

grant all on function "public"."create_orphan_message" () to "service_role";

grant all on function "public"."create_playlist_with_links" ("lang" "text", "title" "text", "description" "text", "href" "text", "cover_image_path" "text", "phrases" "jsonb") to "anon";

grant all on function "public"."create_playlist_with_links" ("lang" "text", "title" "text", "description" "text", "href" "text", "cover_image_path" "text", "phrases" "jsonb") to "authenticated";

grant all on function "public"."create_playlist_with_links" ("lang" "text", "title" "text", "description" "text", "href" "text", "cover_image_path" "text", "phrases" "jsonb") to "service_role";

grant all on function "public"."gin_extract_query_trgm" ("text", "internal", smallint, "internal", "internal", "internal", "internal") to "postgres";

grant all on function "public"."gin_extract_query_trgm" ("text", "internal", smallint, "internal", "internal", "internal", "internal") to "anon";

grant all on function "public"."gin_extract_query_trgm" ("text", "internal", smallint, "internal", "internal", "internal", "internal") to "authenticated";

grant all on function "public"."gin_extract_query_trgm" ("text", "internal", smallint, "internal", "internal", "internal", "internal") to "service_role";

grant all on function "public"."gin_extract_value_trgm" ("text", "internal") to "postgres";

grant all on function "public"."gin_extract_value_trgm" ("text", "internal") to "anon";

grant all on function "public"."gin_extract_value_trgm" ("text", "internal") to "authenticated";

grant all on function "public"."gin_extract_value_trgm" ("text", "internal") to "service_role";

grant all on function "public"."gin_trgm_consistent" ("internal", smallint, "text", integer, "internal", "internal", "internal", "internal") to "postgres";

grant all on function "public"."gin_trgm_consistent" ("internal", smallint, "text", integer, "internal", "internal", "internal", "internal") to "anon";

grant all on function "public"."gin_trgm_consistent" ("internal", smallint, "text", integer, "internal", "internal", "internal", "internal") to "authenticated";

grant all on function "public"."gin_trgm_consistent" ("internal", smallint, "text", integer, "internal", "internal", "internal", "internal") to "service_role";

grant all on function "public"."gin_trgm_triconsistent" ("internal", smallint, "text", integer, "internal", "internal", "internal") to "postgres";

grant all on function "public"."gin_trgm_triconsistent" ("internal", smallint, "text", integer, "internal", "internal", "internal") to "anon";

grant all on function "public"."gin_trgm_triconsistent" ("internal", smallint, "text", integer, "internal", "internal", "internal") to "authenticated";

grant all on function "public"."gin_trgm_triconsistent" ("internal", smallint, "text", integer, "internal", "internal", "internal") to "service_role";

grant all on function "public"."gtrgm_compress" ("internal") to "postgres";

grant all on function "public"."gtrgm_compress" ("internal") to "anon";

grant all on function "public"."gtrgm_compress" ("internal") to "authenticated";

grant all on function "public"."gtrgm_compress" ("internal") to "service_role";

grant all on function "public"."gtrgm_consistent" ("internal", "text", smallint, "oid", "internal") to "postgres";

grant all on function "public"."gtrgm_consistent" ("internal", "text", smallint, "oid", "internal") to "anon";

grant all on function "public"."gtrgm_consistent" ("internal", "text", smallint, "oid", "internal") to "authenticated";

grant all on function "public"."gtrgm_consistent" ("internal", "text", smallint, "oid", "internal") to "service_role";

grant all on function "public"."gtrgm_decompress" ("internal") to "postgres";

grant all on function "public"."gtrgm_decompress" ("internal") to "anon";

grant all on function "public"."gtrgm_decompress" ("internal") to "authenticated";

grant all on function "public"."gtrgm_decompress" ("internal") to "service_role";

grant all on function "public"."gtrgm_distance" ("internal", "text", smallint, "oid", "internal") to "postgres";

grant all on function "public"."gtrgm_distance" ("internal", "text", smallint, "oid", "internal") to "anon";

grant all on function "public"."gtrgm_distance" ("internal", "text", smallint, "oid", "internal") to "authenticated";

grant all on function "public"."gtrgm_distance" ("internal", "text", smallint, "oid", "internal") to "service_role";

grant all on function "public"."gtrgm_options" ("internal") to "postgres";

grant all on function "public"."gtrgm_options" ("internal") to "anon";

grant all on function "public"."gtrgm_options" ("internal") to "authenticated";

grant all on function "public"."gtrgm_options" ("internal") to "service_role";

grant all on function "public"."gtrgm_penalty" ("internal", "internal", "internal") to "postgres";

grant all on function "public"."gtrgm_penalty" ("internal", "internal", "internal") to "anon";

grant all on function "public"."gtrgm_penalty" ("internal", "internal", "internal") to "authenticated";

grant all on function "public"."gtrgm_penalty" ("internal", "internal", "internal") to "service_role";

grant all on function "public"."gtrgm_picksplit" ("internal", "internal") to "postgres";

grant all on function "public"."gtrgm_picksplit" ("internal", "internal") to "anon";

grant all on function "public"."gtrgm_picksplit" ("internal", "internal") to "authenticated";

grant all on function "public"."gtrgm_picksplit" ("internal", "internal") to "service_role";

grant all on function "public"."gtrgm_same" ("public"."gtrgm", "public"."gtrgm", "internal") to "postgres";

grant all on function "public"."gtrgm_same" ("public"."gtrgm", "public"."gtrgm", "internal") to "anon";

grant all on function "public"."gtrgm_same" ("public"."gtrgm", "public"."gtrgm", "internal") to "authenticated";

grant all on function "public"."gtrgm_same" ("public"."gtrgm", "public"."gtrgm", "internal") to "service_role";

grant all on function "public"."gtrgm_union" ("internal", "internal") to "postgres";

grant all on function "public"."gtrgm_union" ("internal", "internal") to "anon";

grant all on function "public"."gtrgm_union" ("internal", "internal") to "authenticated";

grant all on function "public"."gtrgm_union" ("internal", "internal") to "service_role";

grant all on function "public"."guard_anonymous_profile" () to "anon";

grant all on function "public"."guard_anonymous_profile" () to "authenticated";

grant all on function "public"."guard_anonymous_profile" () to "service_role";

grant all on function "public"."guard_soft_delete_only" () to "anon";

grant all on function "public"."guard_soft_delete_only" () to "authenticated";

grant all on function "public"."guard_soft_delete_only" () to "service_role";

grant all on function "public"."halfvec_accum" (double precision[], "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_accum" (double precision[], "public"."halfvec") to "anon";

grant all on function "public"."halfvec_accum" (double precision[], "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_accum" (double precision[], "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_add" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_add" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_add" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_add" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_avg" (double precision[]) to "postgres";

grant all on function "public"."halfvec_avg" (double precision[]) to "anon";

grant all on function "public"."halfvec_avg" (double precision[]) to "authenticated";

grant all on function "public"."halfvec_avg" (double precision[]) to "service_role";

grant all on function "public"."halfvec_cmp" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_cmp" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_cmp" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_cmp" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_combine" (double precision[], double precision[]) to "postgres";

grant all on function "public"."halfvec_combine" (double precision[], double precision[]) to "anon";

grant all on function "public"."halfvec_combine" (double precision[], double precision[]) to "authenticated";

grant all on function "public"."halfvec_combine" (double precision[], double precision[]) to "service_role";

grant all on function "public"."halfvec_concat" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_concat" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_concat" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_concat" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_eq" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_eq" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_eq" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_eq" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_ge" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_ge" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_ge" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_ge" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_gt" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_gt" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_gt" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_gt" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_l2_squared_distance" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_l2_squared_distance" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_l2_squared_distance" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_l2_squared_distance" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_le" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_le" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_le" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_le" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_lt" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_lt" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_lt" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_lt" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_mul" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_mul" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_mul" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_mul" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_ne" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_ne" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_ne" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_ne" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_negative_inner_product" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_negative_inner_product" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_negative_inner_product" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_negative_inner_product" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_spherical_distance" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_spherical_distance" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_spherical_distance" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_spherical_distance" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."halfvec_sub" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."halfvec_sub" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."halfvec_sub" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."halfvec_sub" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."hamming_distance" (bit, bit) to "postgres";

grant all on function "public"."hamming_distance" (bit, bit) to "anon";

grant all on function "public"."hamming_distance" (bit, bit) to "authenticated";

grant all on function "public"."hamming_distance" (bit, bit) to "service_role";

grant all on function "public"."handle_new_user" () to "anon";

grant all on function "public"."handle_new_user" () to "authenticated";

grant all on function "public"."handle_new_user" () to "service_role";

grant all on function "public"."hnsw_bit_support" ("internal") to "postgres";

grant all on function "public"."hnsw_bit_support" ("internal") to "anon";

grant all on function "public"."hnsw_bit_support" ("internal") to "authenticated";

grant all on function "public"."hnsw_bit_support" ("internal") to "service_role";

grant all on function "public"."hnsw_halfvec_support" ("internal") to "postgres";

grant all on function "public"."hnsw_halfvec_support" ("internal") to "anon";

grant all on function "public"."hnsw_halfvec_support" ("internal") to "authenticated";

grant all on function "public"."hnsw_halfvec_support" ("internal") to "service_role";

grant all on function "public"."hnsw_sparsevec_support" ("internal") to "postgres";

grant all on function "public"."hnsw_sparsevec_support" ("internal") to "anon";

grant all on function "public"."hnsw_sparsevec_support" ("internal") to "authenticated";

grant all on function "public"."hnsw_sparsevec_support" ("internal") to "service_role";

grant all on function "public"."hnswhandler" ("internal") to "postgres";

grant all on function "public"."hnswhandler" ("internal") to "anon";

grant all on function "public"."hnswhandler" ("internal") to "authenticated";

grant all on function "public"."hnswhandler" ("internal") to "service_role";

grant all on function "public"."inner_product" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."inner_product" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."inner_product" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."inner_product" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."inner_product" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."inner_product" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."inner_product" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."inner_product" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."inner_product" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."inner_product" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."inner_product" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."inner_product" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."is_admin" () to "anon";

grant all on function "public"."is_admin" () to "authenticated";

grant all on function "public"."is_admin" () to "service_role";

grant all on function "public"."is_anonymous" () to "anon";

grant all on function "public"."is_anonymous" () to "authenticated";

grant all on function "public"."is_anonymous" () to "service_role";

grant all on function "public"."mark_meta_language_changed" () to "anon";

grant all on function "public"."mark_meta_language_changed" () to "authenticated";

grant all on function "public"."mark_meta_language_changed" () to "service_role";

grant all on function "public"."ivfflat_bit_support" ("internal") to "postgres";

grant all on function "public"."ivfflat_bit_support" ("internal") to "anon";

grant all on function "public"."ivfflat_bit_support" ("internal") to "authenticated";

grant all on function "public"."ivfflat_bit_support" ("internal") to "service_role";

grant all on function "public"."ivfflat_halfvec_support" ("internal") to "postgres";

grant all on function "public"."ivfflat_halfvec_support" ("internal") to "anon";

grant all on function "public"."ivfflat_halfvec_support" ("internal") to "authenticated";

grant all on function "public"."ivfflat_halfvec_support" ("internal") to "service_role";

grant all on function "public"."ivfflathandler" ("internal") to "postgres";

grant all on function "public"."ivfflathandler" ("internal") to "anon";

grant all on function "public"."ivfflathandler" ("internal") to "authenticated";

grant all on function "public"."ivfflathandler" ("internal") to "service_role";

grant all on function "public"."jaccard_distance" (bit, bit) to "postgres";

grant all on function "public"."jaccard_distance" (bit, bit) to "anon";

grant all on function "public"."jaccard_distance" (bit, bit) to "authenticated";

grant all on function "public"."jaccard_distance" (bit, bit) to "service_role";

grant all on function "public"."l1_distance" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."l1_distance" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."l1_distance" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."l1_distance" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."l1_distance" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."l1_distance" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."l1_distance" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."l1_distance" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."l1_distance" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."l1_distance" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."l1_distance" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."l1_distance" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."l2_distance" ("public"."halfvec", "public"."halfvec") to "postgres";

grant all on function "public"."l2_distance" ("public"."halfvec", "public"."halfvec") to "anon";

grant all on function "public"."l2_distance" ("public"."halfvec", "public"."halfvec") to "authenticated";

grant all on function "public"."l2_distance" ("public"."halfvec", "public"."halfvec") to "service_role";

grant all on function "public"."l2_distance" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."l2_distance" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."l2_distance" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."l2_distance" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."l2_distance" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."l2_distance" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."l2_distance" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."l2_distance" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."l2_norm" ("public"."halfvec") to "postgres";

grant all on function "public"."l2_norm" ("public"."halfvec") to "anon";

grant all on function "public"."l2_norm" ("public"."halfvec") to "authenticated";

grant all on function "public"."l2_norm" ("public"."halfvec") to "service_role";

grant all on function "public"."l2_norm" ("public"."sparsevec") to "postgres";

grant all on function "public"."l2_norm" ("public"."sparsevec") to "anon";

grant all on function "public"."l2_norm" ("public"."sparsevec") to "authenticated";

grant all on function "public"."l2_norm" ("public"."sparsevec") to "service_role";

grant all on function "public"."l2_normalize" ("public"."halfvec") to "postgres";

grant all on function "public"."l2_normalize" ("public"."halfvec") to "anon";

grant all on function "public"."l2_normalize" ("public"."halfvec") to "authenticated";

grant all on function "public"."l2_normalize" ("public"."halfvec") to "service_role";

grant all on function "public"."l2_normalize" ("public"."sparsevec") to "postgres";

grant all on function "public"."l2_normalize" ("public"."sparsevec") to "anon";

grant all on function "public"."l2_normalize" ("public"."sparsevec") to "authenticated";

grant all on function "public"."l2_normalize" ("public"."sparsevec") to "service_role";

grant all on function "public"."l2_normalize" ("public"."vector") to "postgres";

grant all on function "public"."l2_normalize" ("public"."vector") to "anon";

grant all on function "public"."l2_normalize" ("public"."vector") to "authenticated";

grant all on function "public"."l2_normalize" ("public"."vector") to "service_role";

grant all on function "public"."notify_on_comment" () to "anon";

grant all on function "public"."notify_on_comment" () to "authenticated";

grant all on function "public"."notify_on_comment" () to "service_role";

grant all on function "public"."notify_on_phrase_reference" () to "anon";

grant all on function "public"."notify_on_phrase_reference" () to "authenticated";

grant all on function "public"."notify_on_phrase_reference" () to "service_role";

grant all on function "public"."notify_on_request_upvote" () to "anon";

grant all on function "public"."notify_on_request_upvote" () to "authenticated";

grant all on function "public"."notify_on_request_upvote" () to "service_role";

grant all on function "public"."notify_on_translation" () to "anon";

grant all on function "public"."notify_on_translation" () to "authenticated";

grant all on function "public"."notify_on_translation" () to "service_role";

grant all on function "public"."recount_all_upvotes" () to "anon";

grant all on function "public"."recount_all_upvotes" () to "authenticated";

grant all on function "public"."recount_all_upvotes" () to "service_role";

revoke all on function "public"."refresh_meta_language" ()
from
	public;

grant all on function "public"."refresh_meta_language" () to "service_role";

grant all on function "public"."search_by_anchors" ("anchor_ids" "uuid" [], "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) to "anon";

grant all on function "public"."search_by_anchors" ("anchor_ids" "uuid" [], "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) to "authenticated";

grant all on function "public"."search_by_anchors" ("anchor_ids" "uuid" [], "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) to "service_role";

grant all on function "public"."search_by_query" ("query_embedding" "public"."vector", "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) to "anon";

grant all on function "public"."search_by_query" ("query_embedding" "public"."vector", "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) to "authenticated";

grant all on function "public"."search_by_query" ("query_embedding" "public"."vector", "target_langs" "text" [], "exclude_ids" "uuid" [], "match_limit" integer) to "service_role";

grant all on function "public"."search_by_trigram" (
	"query" "text",
	"target_langs" "text" [],
	"exclude_ids" "uuid" [],
	"match_limit" integer,
	"cursor_created_at" timestamp with time zone,
	"cursor_id" "uuid"
) to "anon";

grant all on function "public"."search_by_trigram" (
	"query" "text",
	"target_langs" "text" [],
	"exclude_ids" "uuid" [],
	"match_limit" integer,
	"cursor_created_at" timestamp with time zone,
	"cursor_id" "uuid"
) to "authenticated";

grant all on function "public"."search_by_trigram" (
	"query" "text",
	"target_langs" "text" [],
	"exclude_ids" "uuid" [],
	"match_limit" integer,
	"cursor_created_at" timestamp with time zone,
	"cursor_id" "uuid"
) to "service_role";

grant all on function "public"."set_limit" (real) to "postgres";

grant all on function "public"."set_limit" (real) to "anon";

grant all on function "public"."set_limit" (real) to "authenticated";

grant all on function "public"."set_limit" (real) to "service_role";

grant all on function "public"."show_limit" () to "postgres";

grant all on function "public"."show_limit" () to "anon";

grant all on function "public"."show_limit" () to "authenticated";

grant all on function "public"."show_limit" () to "service_role";

grant all on function "public"."show_trgm" ("text") to "postgres";

grant all on function "public"."show_trgm" ("text") to "anon";

grant all on function "public"."show_trgm" ("text") to "authenticated";

grant all on function "public"."show_trgm" ("text") to "service_role";

grant all on function "public"."similarity" ("text", "text") to "postgres";

grant all on function "public"."similarity" ("text", "text") to "anon";

grant all on function "public"."similarity" ("text", "text") to "authenticated";

grant all on function "public"."similarity" ("text", "text") to "service_role";

grant all on function "public"."similarity_dist" ("text", "text") to "postgres";

grant all on function "public"."similarity_dist" ("text", "text") to "anon";

grant all on function "public"."similarity_dist" ("text", "text") to "authenticated";

grant all on function "public"."similarity_dist" ("text", "text") to "service_role";

grant all on function "public"."similarity_op" ("text", "text") to "postgres";

grant all on function "public"."similarity_op" ("text", "text") to "anon";

grant all on function "public"."similarity_op" ("text", "text") to "authenticated";

grant all on function "public"."similarity_op" ("text", "text") to "service_role";

grant all on function "public"."skip_stale_corpus_upsert" () to "anon";

grant all on function "public"."skip_stale_corpus_upsert" () to "authenticated";

grant all on function "public"."skip_stale_corpus_upsert" () to "service_role";

grant all on function "public"."sparsevec_cmp" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_cmp" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_cmp" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_cmp" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_eq" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_eq" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_eq" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_eq" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_ge" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_ge" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_ge" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_ge" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_gt" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_gt" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_gt" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_gt" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_l2_squared_distance" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_l2_squared_distance" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_l2_squared_distance" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_l2_squared_distance" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_le" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_le" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_le" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_le" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_lt" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_lt" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_lt" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_lt" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_ne" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_ne" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_ne" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_ne" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."sparsevec_negative_inner_product" ("public"."sparsevec", "public"."sparsevec") to "postgres";

grant all on function "public"."sparsevec_negative_inner_product" ("public"."sparsevec", "public"."sparsevec") to "anon";

grant all on function "public"."sparsevec_negative_inner_product" ("public"."sparsevec", "public"."sparsevec") to "authenticated";

grant all on function "public"."sparsevec_negative_inner_product" ("public"."sparsevec", "public"."sparsevec") to "service_role";

grant all on function "public"."strict_word_similarity" ("text", "text") to "postgres";

grant all on function "public"."strict_word_similarity" ("text", "text") to "anon";

grant all on function "public"."strict_word_similarity" ("text", "text") to "authenticated";

grant all on function "public"."strict_word_similarity" ("text", "text") to "service_role";

grant all on function "public"."strict_word_similarity_commutator_op" ("text", "text") to "postgres";

grant all on function "public"."strict_word_similarity_commutator_op" ("text", "text") to "anon";

grant all on function "public"."strict_word_similarity_commutator_op" ("text", "text") to "authenticated";

grant all on function "public"."strict_word_similarity_commutator_op" ("text", "text") to "service_role";

grant all on function "public"."strict_word_similarity_dist_commutator_op" ("text", "text") to "postgres";

grant all on function "public"."strict_word_similarity_dist_commutator_op" ("text", "text") to "anon";

grant all on function "public"."strict_word_similarity_dist_commutator_op" ("text", "text") to "authenticated";

grant all on function "public"."strict_word_similarity_dist_commutator_op" ("text", "text") to "service_role";

grant all on function "public"."strict_word_similarity_dist_op" ("text", "text") to "postgres";

grant all on function "public"."strict_word_similarity_dist_op" ("text", "text") to "anon";

grant all on function "public"."strict_word_similarity_dist_op" ("text", "text") to "authenticated";

grant all on function "public"."strict_word_similarity_dist_op" ("text", "text") to "service_role";

grant all on function "public"."strict_word_similarity_op" ("text", "text") to "postgres";

grant all on function "public"."strict_word_similarity_op" ("text", "text") to "anon";

grant all on function "public"."strict_word_similarity_op" ("text", "text") to "authenticated";

grant all on function "public"."strict_word_similarity_op" ("text", "text") to "service_role";

grant all on function "public"."subvector" ("public"."halfvec", integer, integer) to "postgres";

grant all on function "public"."subvector" ("public"."halfvec", integer, integer) to "anon";

grant all on function "public"."subvector" ("public"."halfvec", integer, integer) to "authenticated";

grant all on function "public"."subvector" ("public"."halfvec", integer, integer) to "service_role";

grant all on function "public"."subvector" ("public"."vector", integer, integer) to "postgres";

grant all on function "public"."subvector" ("public"."vector", integer, integer) to "anon";

grant all on function "public"."subvector" ("public"."vector", integer, integer) to "authenticated";

grant all on function "public"."subvector" ("public"."vector", integer, integer) to "service_role";

grant all on function "public"."trigger_notify_corpus_embed_change" () to "anon";

grant all on function "public"."trigger_notify_corpus_embed_change" () to "authenticated";

grant all on function "public"."trigger_notify_corpus_embed_change" () to "service_role";

grant all on function "public"."trigger_refresh_search_text_index" () to "anon";

grant all on function "public"."trigger_refresh_search_text_index" () to "authenticated";

grant all on function "public"."trigger_refresh_search_text_index" () to "service_role";

grant all on function "public"."update_comment_upvote_count" () to "anon";

grant all on function "public"."update_comment_upvote_count" () to "authenticated";

grant all on function "public"."update_comment_upvote_count" () to "service_role";

grant all on function "public"."update_parent_playlist_timestamp" () to "anon";

grant all on function "public"."update_parent_playlist_timestamp" () to "authenticated";

grant all on function "public"."update_parent_playlist_timestamp" () to "service_role";

grant all on function "public"."update_phrase_playlist_timestamp" () to "anon";

grant all on function "public"."update_phrase_playlist_timestamp" () to "authenticated";

grant all on function "public"."update_phrase_playlist_timestamp" () to "service_role";

grant all on function "public"."update_phrase_playlist_upvote_count" () to "anon";

grant all on function "public"."update_phrase_playlist_upvote_count" () to "authenticated";

grant all on function "public"."update_phrase_playlist_upvote_count" () to "service_role";

grant all on function "public"."update_phrase_request_timestamp" () to "anon";

grant all on function "public"."update_phrase_request_timestamp" () to "authenticated";

grant all on function "public"."update_phrase_request_timestamp" () to "service_role";

grant all on function "public"."update_phrase_request_upvote_count" () to "anon";

grant all on function "public"."update_phrase_request_upvote_count" () to "authenticated";

grant all on function "public"."update_phrase_request_upvote_count" () to "service_role";

grant all on function "public"."update_phrase_translation_updated_at" () to "anon";

grant all on function "public"."update_phrase_translation_updated_at" () to "authenticated";

grant all on function "public"."update_phrase_translation_updated_at" () to "service_role";

grant all on function "public"."vector_accum" (double precision[], "public"."vector") to "postgres";

grant all on function "public"."vector_accum" (double precision[], "public"."vector") to "anon";

grant all on function "public"."vector_accum" (double precision[], "public"."vector") to "authenticated";

grant all on function "public"."vector_accum" (double precision[], "public"."vector") to "service_role";

grant all on function "public"."vector_add" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_add" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_add" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_add" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_avg" (double precision[]) to "postgres";

grant all on function "public"."vector_avg" (double precision[]) to "anon";

grant all on function "public"."vector_avg" (double precision[]) to "authenticated";

grant all on function "public"."vector_avg" (double precision[]) to "service_role";

grant all on function "public"."vector_cmp" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_cmp" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_cmp" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_cmp" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_combine" (double precision[], double precision[]) to "postgres";

grant all on function "public"."vector_combine" (double precision[], double precision[]) to "anon";

grant all on function "public"."vector_combine" (double precision[], double precision[]) to "authenticated";

grant all on function "public"."vector_combine" (double precision[], double precision[]) to "service_role";

grant all on function "public"."vector_concat" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_concat" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_concat" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_concat" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_dims" ("public"."halfvec") to "postgres";

grant all on function "public"."vector_dims" ("public"."halfvec") to "anon";

grant all on function "public"."vector_dims" ("public"."halfvec") to "authenticated";

grant all on function "public"."vector_dims" ("public"."halfvec") to "service_role";

grant all on function "public"."vector_dims" ("public"."vector") to "postgres";

grant all on function "public"."vector_dims" ("public"."vector") to "anon";

grant all on function "public"."vector_dims" ("public"."vector") to "authenticated";

grant all on function "public"."vector_dims" ("public"."vector") to "service_role";

grant all on function "public"."vector_eq" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_eq" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_eq" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_eq" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_ge" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_ge" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_ge" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_ge" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_gt" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_gt" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_gt" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_gt" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_l2_squared_distance" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_l2_squared_distance" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_l2_squared_distance" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_l2_squared_distance" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_le" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_le" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_le" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_le" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_lt" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_lt" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_lt" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_lt" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_mul" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_mul" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_mul" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_mul" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_ne" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_ne" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_ne" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_ne" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_negative_inner_product" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_negative_inner_product" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_negative_inner_product" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_negative_inner_product" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_norm" ("public"."vector") to "postgres";

grant all on function "public"."vector_norm" ("public"."vector") to "anon";

grant all on function "public"."vector_norm" ("public"."vector") to "authenticated";

grant all on function "public"."vector_norm" ("public"."vector") to "service_role";

grant all on function "public"."vector_spherical_distance" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_spherical_distance" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_spherical_distance" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_spherical_distance" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."vector_sub" ("public"."vector", "public"."vector") to "postgres";

grant all on function "public"."vector_sub" ("public"."vector", "public"."vector") to "anon";

grant all on function "public"."vector_sub" ("public"."vector", "public"."vector") to "authenticated";

grant all on function "public"."vector_sub" ("public"."vector", "public"."vector") to "service_role";

grant all on function "public"."word_similarity" ("text", "text") to "postgres";

grant all on function "public"."word_similarity" ("text", "text") to "anon";

grant all on function "public"."word_similarity" ("text", "text") to "authenticated";

grant all on function "public"."word_similarity" ("text", "text") to "service_role";

grant all on function "public"."word_similarity_commutator_op" ("text", "text") to "postgres";

grant all on function "public"."word_similarity_commutator_op" ("text", "text") to "anon";

grant all on function "public"."word_similarity_commutator_op" ("text", "text") to "authenticated";

grant all on function "public"."word_similarity_commutator_op" ("text", "text") to "service_role";

grant all on function "public"."word_similarity_dist_commutator_op" ("text", "text") to "postgres";

grant all on function "public"."word_similarity_dist_commutator_op" ("text", "text") to "anon";

grant all on function "public"."word_similarity_dist_commutator_op" ("text", "text") to "authenticated";

grant all on function "public"."word_similarity_dist_commutator_op" ("text", "text") to "service_role";

grant all on function "public"."word_similarity_dist_op" ("text", "text") to "postgres";

grant all on function "public"."word_similarity_dist_op" ("text", "text") to "anon";

grant all on function "public"."word_similarity_dist_op" ("text", "text") to "authenticated";

grant all on function "public"."word_similarity_dist_op" ("text", "text") to "service_role";

grant all on function "public"."word_similarity_op" ("text", "text") to "postgres";

grant all on function "public"."word_similarity_op" ("text", "text") to "anon";

grant all on function "public"."word_similarity_op" ("text", "text") to "authenticated";

grant all on function "public"."word_similarity_op" ("text", "text") to "service_role";

grant all on function "public"."avg" ("public"."halfvec") to "postgres";

grant all on function "public"."avg" ("public"."halfvec") to "anon";

grant all on function "public"."avg" ("public"."halfvec") to "authenticated";

grant all on function "public"."avg" ("public"."halfvec") to "service_role";

grant all on function "public"."avg" ("public"."vector") to "postgres";

grant all on function "public"."avg" ("public"."vector") to "anon";

grant all on function "public"."avg" ("public"."vector") to "authenticated";

grant all on function "public"."avg" ("public"."vector") to "service_role";

grant all on function "public"."sum" ("public"."halfvec") to "postgres";

grant all on function "public"."sum" ("public"."halfvec") to "anon";

grant all on function "public"."sum" ("public"."halfvec") to "authenticated";

grant all on function "public"."sum" ("public"."halfvec") to "service_role";

grant all on function "public"."sum" ("public"."vector") to "postgres";

grant all on function "public"."sum" ("public"."vector") to "anon";

grant all on function "public"."sum" ("public"."vector") to "authenticated";

grant all on function "public"."sum" ("public"."vector") to "service_role";

grant
select
	on table "admin"."user_account" to "admin_reader";

grant all on table "public"."admin_user" to "service_role";

grant
select
	on table "public"."admin_user" to "authenticated";

grant
select
	on table "public"."admin_user" to "admin_reader";

grant all on table "public"."chat_message" to "anon";

grant all on table "public"."chat_message" to "authenticated";

grant all on table "public"."chat_message" to "service_role";

grant
select
	("id") on table "public"."chat_message" to "admin_reader";

grant
select
	("created_at") on table "public"."chat_message" to "admin_reader";

grant
select
	("sender_uid") on table "public"."chat_message" to "admin_reader";

grant all on table "public"."comment_phrase_link" to "anon";

grant all on table "public"."comment_phrase_link" to "authenticated";

grant all on table "public"."comment_phrase_link" to "service_role";

grant
select
	on table "public"."comment_phrase_link" to "admin_reader";

grant all on table "public"."comment_upvote" to "anon";

grant all on table "public"."comment_upvote" to "authenticated";

grant all on table "public"."comment_upvote" to "service_role";

grant
select
	on table "public"."comment_upvote" to "admin_reader";

grant all on table "public"."db_meta" to "anon";

grant all on table "public"."db_meta" to "authenticated";

grant all on table "public"."db_meta" to "service_role";

grant insert on table "public"."feedback" to "anon";

grant
select
,
	insert on table "public"."feedback" to "authenticated";

grant all on table "public"."feedback" to "service_role";

grant
select
	("id") on table "public"."feedback" to "admin_reader";

grant
select
	("created_at") on table "public"."feedback" to "admin_reader";

grant
select
	("uid") on table "public"."feedback" to "admin_reader";

grant
select
	("kind") on table "public"."feedback" to "admin_reader";

grant
select
	("lang") on table "public"."feedback" to "admin_reader";

grant
select
	("source") on table "public"."feedback" to "admin_reader";

grant all on table "public"."phrase" to "anon";

grant all on table "public"."phrase" to "authenticated";

grant all on table "public"."phrase" to "service_role";

grant
select
	on table "public"."phrase" to "admin_reader";

grant all on table "public"."phrase_playlist" to "anon";

grant all on table "public"."phrase_playlist" to "authenticated";

grant all on table "public"."phrase_playlist" to "service_role";

grant
select
	on table "public"."phrase_playlist" to "admin_reader";

grant all on table "public"."phrase_request" to "anon";

grant all on table "public"."phrase_request" to "authenticated";

grant all on table "public"."phrase_request" to "service_role";

grant
select
	on table "public"."phrase_request" to "admin_reader";

grant all on table "public"."user_card" to "anon";

grant all on table "public"."user_card" to "authenticated";

grant all on table "public"."user_card" to "service_role";

grant
select
	on table "public"."user_card" to "admin_reader";

grant all on table "public"."user_card_review" to "authenticated";

grant all on table "public"."user_card_review" to "service_role";

grant all on table "public"."user_card_review" to "anon";

grant
select
	on table "public"."user_card_review" to "admin_reader";

grant all on table "public"."phrase_stats" to "anon";

grant all on table "public"."phrase_stats" to "authenticated";

grant all on table "public"."phrase_stats" to "service_role";

grant
select
	on table "public"."phrase_stats" to "admin_reader";

grant all on table "public"."playlist_phrase_link" to "anon";

grant all on table "public"."playlist_phrase_link" to "authenticated";

grant all on table "public"."playlist_phrase_link" to "service_role";

grant
select
	on table "public"."playlist_phrase_link" to "admin_reader";

grant all on table "public"."feed_activities" to "anon";

grant all on table "public"."feed_activities" to "authenticated";

grant all on table "public"."feed_activities" to "service_role";

grant
select
	on table "public"."feed_activities" to "admin_reader";

grant all on table "public"."friend_request_action" to "anon";

grant all on table "public"."friend_request_action" to "authenticated";

grant all on table "public"."friend_request_action" to "service_role";

grant
select
	on table "public"."friend_request_action" to "admin_reader";

grant all on table "public"."friend_summary" to "anon";

grant all on table "public"."friend_summary" to "authenticated";

grant all on table "public"."friend_summary" to "service_role";

grant
select
	on table "public"."friend_summary" to "admin_reader";

grant all on table "public"."language" to "anon";

grant all on table "public"."language" to "authenticated";

grant all on table "public"."language" to "service_role";

grant
select
	on table "public"."language" to "admin_reader";

grant all on table "public"."message" to "anon";

grant all on table "public"."message" to "authenticated";

grant all on table "public"."message" to "service_role";

grant
select
	on table "public"."message" to "admin_reader";

grant all on table "public"."message_tag" to "anon";

grant all on table "public"."message_tag" to "authenticated";

grant all on table "public"."message_tag" to "service_role";

grant
select
	on table "public"."message_tag" to "admin_reader";

grant all on table "public"."message_tag_link" to "anon";

grant all on table "public"."message_tag_link" to "authenticated";

grant all on table "public"."message_tag_link" to "service_role";

grant
select
	on table "public"."message_tag_link" to "admin_reader";

grant all on table "public"."user_deck" to "anon";

grant all on table "public"."user_deck" to "authenticated";

grant all on table "public"."user_deck" to "service_role";

grant
select
	on table "public"."user_deck" to "admin_reader";

grant all on table "public"."meta_language" to "anon";

grant all on table "public"."meta_language" to "authenticated";

grant all on table "public"."meta_language" to "service_role";

grant
select
	on table "public"."meta_language" to "admin_reader";

grant all on table "public"."meta_language_change" to "service_role";

grant
select
	on table "public"."meta_language_change" to "admin_reader";

grant all on table "public"."notification" to "anon";

grant all on table "public"."notification" to "authenticated";

grant all on table "public"."notification" to "service_role";

grant
select
	("id") on table "public"."notification" to "admin_reader";

grant
select
	("uid") on table "public"."notification" to "admin_reader";

grant
select
	("type") on table "public"."notification" to "admin_reader";

grant
select
	("created_at") on table "public"."notification" to "admin_reader";

grant all on table "public"."phrase_tag" to "anon";

grant all on table "public"."phrase_tag" to "authenticated";

grant all on table "public"."phrase_tag" to "service_role";

grant
select
	on table "public"."phrase_tag" to "admin_reader";

grant all on table "public"."tag" to "anon";

grant all on table "public"."tag" to "authenticated";

grant all on table "public"."tag" to "service_role";

grant
select
	on table "public"."tag" to "admin_reader";

grant all on table "public"."phrase_meta" to "anon";

grant all on table "public"."phrase_meta" to "authenticated";

grant all on table "public"."phrase_meta" to "service_role";

grant
select
	on table "public"."phrase_meta" to "admin_reader";

grant all on table "public"."phrase_playlist_upvote" to "anon";

grant all on table "public"."phrase_playlist_upvote" to "authenticated";

grant all on table "public"."phrase_playlist_upvote" to "service_role";

grant
select
	on table "public"."phrase_playlist_upvote" to "admin_reader";

grant all on table "public"."phrase_relation" to "anon";

grant all on table "public"."phrase_relation" to "authenticated";

grant all on table "public"."phrase_relation" to "service_role";

grant
select
	on table "public"."phrase_relation" to "admin_reader";

grant all on table "public"."phrase_request_upvote" to "anon";

grant all on table "public"."phrase_request_upvote" to "authenticated";

grant all on table "public"."phrase_request_upvote" to "service_role";

grant
select
	on table "public"."phrase_request_upvote" to "admin_reader";

grant all on table "public"."phrase_translation" to "anon";

grant all on table "public"."phrase_translation" to "authenticated";

grant all on table "public"."phrase_translation" to "service_role";

grant
select
	on table "public"."phrase_translation" to "admin_reader";

grant all on table "public"."user_profile" to "anon";

grant all on table "public"."user_profile" to "authenticated";

grant all on table "public"."user_profile" to "service_role";

grant
select
	on table "public"."user_profile" to "admin_reader";

grant all on table "public"."public_profile" to "anon";

grant all on table "public"."public_profile" to "authenticated";

grant all on table "public"."public_profile" to "service_role";

grant
select
	on table "public"."public_profile" to "admin_reader";

grant all on table "public"."request_comment" to "anon";

grant all on table "public"."request_comment" to "authenticated";

grant all on table "public"."request_comment" to "service_role";

grant
select
	on table "public"."request_comment" to "admin_reader";

grant all on table "public"."search_corpus" to "anon";

grant all on table "public"."search_corpus" to "authenticated";

grant all on table "public"."search_corpus" to "service_role";

grant
select
	on table "public"."search_corpus" to "admin_reader";

grant
select
,
	insert,
update on table "public"."search_corpus" to "corpus_writer";

grant all on table "public"."search_text_index" to "anon";

grant all on table "public"."search_text_index" to "authenticated";

grant all on table "public"."search_text_index" to "service_role";

grant
select
	on table "public"."search_text_index" to "admin_reader";

grant all on table "public"."user_client_event" to "anon";

grant all on table "public"."user_client_event" to "authenticated";

grant all on table "public"."user_client_event" to "service_role";

grant
select
	("id") on table "public"."user_client_event" to "admin_reader";

grant
select
	("created_at") on table "public"."user_client_event" to "admin_reader";

grant
select
	("uid") on table "public"."user_client_event" to "admin_reader";

grant all on table "public"."user_review_milestone" to "anon";

grant all on table "public"."user_review_milestone" to "authenticated";

grant all on table "public"."user_review_milestone" to "service_role";

grant
select
	on table "public"."user_review_milestone" to "admin_reader";

grant all on table "public"."user_review_session" to "anon";

grant all on table "public"."user_review_session" to "authenticated";

grant all on table "public"."user_review_session" to "service_role";

grant
select
	on table "public"."user_review_session" to "admin_reader";

alter default privileges for role "postgres" in schema "public"
grant all on sequences to "postgres";

alter default privileges for role "postgres" in schema "public"
grant all on sequences to "anon";

alter default privileges for role "postgres" in schema "public"
grant all on sequences to "authenticated";

alter default privileges for role "postgres" in schema "public"
grant all on sequences to "service_role";

alter default privileges for role "postgres" in schema "public"
grant all on functions to "postgres";

alter default privileges for role "postgres" in schema "public"
grant all on functions to "anon";

alter default privileges for role "postgres" in schema "public"
grant all on functions to "authenticated";

alter default privileges for role "postgres" in schema "public"
grant all on functions to "service_role";

alter default privileges for role "postgres" in schema "public"
grant all on tables to "postgres";

alter default privileges for role "postgres" in schema "public"
grant all on tables to "anon";

alter default privileges for role "postgres" in schema "public"
grant all on tables to "authenticated";

alter default privileges for role "postgres" in schema "public"
grant all on tables to "service_role";

alter default privileges for role "postgres" in schema "public"
grant
select
	on tables to "admin_reader";
