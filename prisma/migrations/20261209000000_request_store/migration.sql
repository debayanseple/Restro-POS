begin;

create schema if not exists restro_private;
revoke all on schema restro_private from public, anon, authenticated;
grant usage on schema restro_private to service_role;

create table restro_private.store_documents (
  scope text not null check (scope = 'platform' or scope ~ '^tenant:[A-Za-z0-9_-]+$'),
  filename text not null check (filename ~ '^[A-Za-z0-9_-]+\.json$'),
  value jsonb not null,
  version bigint not null default 1 check (version > 0),
  primary key (scope, filename)
);
create index store_documents_team_directory on restro_private.store_documents (scope)
  where filename = 'team.json';
alter table restro_private.store_documents enable row level security;
revoke all on restro_private.store_documents from public, anon, authenticated;
grant select, insert, update on restro_private.store_documents to service_role;

-- One MVCC snapshot and one scalar result (independent of PostgREST's row cap).
create function public.restro_store_snapshot(tenant_scope text, team_directory boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('scope', d.scope, 'filename', d.filename,
    'value', d.value, 'version', d.version::text)), '[]'::jsonb)
  from restro_private.store_documents d
  where d.scope in ('platform', tenant_scope) or (team_directory and d.filename = 'team.json');
$$;

-- Each entry records the observed version. Presence of `value` marks a write,
-- including a JSON null. Read dependencies are checked in the same transaction.
create function public.restro_store_commit(entries jsonb)
returns void language plpgsql volatile security invoker set search_path = '' as $$
declare
  entry jsonb;
  current_version bigint;
  lock_key bigint;
begin
  -- Lock absent keys too. Sort the actual lock IDs to keep lock acquisition ordered.
  for lock_key in select distinct pg_catalog.hashtextextended(
    (e->>'scope') || '/' || (e->>'filename'), 0) from jsonb_array_elements(entries) e order by 1
  loop
    perform pg_catalog.pg_advisory_xact_lock(lock_key);
  end loop;

  for entry in select * from jsonb_array_elements(entries) loop
    select d.version into current_version from restro_private.store_documents d
      where d.scope = entry->>'scope' and d.filename = entry->>'filename' for update;
    if coalesce(current_version, 0) is distinct from (entry->>'version')::bigint then
      raise sqlstate 'PT409' using message = 'Store version conflict';
    end if;
    if entry ? 'value' then
      if current_version is null then
        insert into restro_private.store_documents (scope, filename, value)
          values (entry->>'scope', entry->>'filename', entry->'value') on conflict do nothing;
        if not found then raise sqlstate 'PT409' using message = 'Store version conflict'; end if;
      else
        update restro_private.store_documents set value = entry->'value', version = version + 1
          where scope = entry->>'scope' and filename = entry->>'filename';
      end if;
    end if;
  end loop;
end;
$$;

revoke all on function public.restro_store_snapshot(text, boolean), public.restro_store_commit(jsonb)
  from public, anon, authenticated;
grant execute on function public.restro_store_snapshot(text, boolean), public.restro_store_commit(jsonb)
  to service_role;
notify pgrst, 'reload schema';
commit;
