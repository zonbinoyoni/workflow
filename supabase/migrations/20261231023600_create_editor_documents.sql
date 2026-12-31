create table if not exists public.editor_documents (
  section_key text primary key
    check (section_key in ('primary', 'second')),
  data jsonb not null default '{"blocks":[],"visualLinks":[]}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.editor_documents enable row level security;

create policy "Anyone can read editor documents"
on public.editor_documents
for select
to anon, authenticated
using (true);

create policy "Anyone can insert editor documents"
on public.editor_documents
for insert
to anon, authenticated
with check (true);

create policy "Anyone can update editor documents"
on public.editor_documents
for update
to anon, authenticated
using (true)
with check (true);

grant select, insert, update on table public.editor_documents to anon, authenticated;

create or replace function public.set_editor_documents_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger set_editor_documents_updated_at
before update on public.editor_documents
for each row
execute function public.set_editor_documents_updated_at();
