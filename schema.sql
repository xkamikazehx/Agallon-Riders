-- AGALLON RIDERS — esquema inicial para Supabase
-- Ejecuta este archivo en Supabase > SQL Editor después de crear el proyecto.
-- Configura RLS antes de publicar. No compartas nunca la service_role key.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Rider' check (char_length(display_name) <= 80),
  bio text check (char_length(bio) <= 500),
  birth_date date,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.bikes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  brand text not null check (char_length(brand) <= 80),
  model text not null check (char_length(model) <= 100),
  cc integer check (cc between 1 and 3000),
  year integer check (year between 1950 and 2100),
  description text check (char_length(description) <= 1000),
  photo_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.routes (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  starts_at timestamptz not null,
  location text not null check (char_length(location) <= 160),
  destination text check (char_length(destination) <= 160),
  difficulty text not null default 'Media' check (difficulty in ('Fácil','Media','Alta')),
  description text check (char_length(description) <= 1500),
  created_at timestamptz not null default now()
);

create table if not exists public.route_signups (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references public.routes(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique(route_id,user_id)
);

create table if not exists public.attendance (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references public.routes(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  confirmed_by uuid not null references public.profiles(id),
  confirmed_at timestamptz not null default now(),
  unique(route_id,user_id)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid references public.profiles(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  route_id uuid references public.routes(id) on delete cascade,
  title text not null,
  body text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.bikes enable row level security;
alter table public.routes enable row level security;
alter table public.route_signups enable row level security;
alter table public.attendance enable row level security;
alter table public.notifications enable row level security;

-- Los perfiles son visibles para usuarios autenticados; cada usuario edita el suyo.
create policy "profiles readable by signed-in users" on public.profiles for select to authenticated using (true);
create policy "users insert own profile" on public.profiles for insert to authenticated with check (auth.uid() = id);
create policy "users update own profile" on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

-- Las motos son visibles para miembros; solo el propietario puede gestionarlas.
create policy "bikes readable by signed-in users" on public.bikes for select to authenticated using (true);
create policy "owners insert bikes" on public.bikes for insert to authenticated with check (auth.uid() = owner_id);
create policy "owners update bikes" on public.bikes for update to authenticated using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "owners delete bikes" on public.bikes for delete to authenticated using (auth.uid() = owner_id);

-- Cualquier usuario autenticado puede proponer rutas; solo su creador puede editarlas/borrarlas.
create policy "routes readable by signed-in users" on public.routes for select to authenticated using (true);
create policy "signed-in users create routes" on public.routes for insert to authenticated with check (auth.uid() = created_by);
create policy "route creator updates route" on public.routes for update to authenticated using (auth.uid() = created_by) with check (auth.uid() = created_by);
create policy "route creator deletes route" on public.routes for delete to authenticated using (auth.uid() = created_by);

-- Inscripciones: cada miembro gestiona su propia inscripción; la lista es visible al club.
create policy "signups readable by signed-in users" on public.route_signups for select to authenticated using (true);
create policy "users sign up as themselves" on public.route_signups for insert to authenticated with check (auth.uid() = user_id);
create policy "users cancel own signup" on public.route_signups for delete to authenticated using (auth.uid() = user_id);

-- Asistencias visibles para miembros. Solo el creador de la ruta puede confirmar asistentes.
create policy "attendance readable by signed-in users" on public.attendance for select to authenticated using (true);
create policy "route creator confirms attendance" on public.attendance for insert to authenticated
  with check (auth.uid() = confirmed_by and exists (select 1 from public.routes r where r.id = route_id and r.created_by = auth.uid()));
create policy "route creator updates attendance" on public.attendance for update to authenticated
  using (exists (select 1 from public.routes r where r.id = route_id and r.created_by = auth.uid()))
  with check (exists (select 1 from public.routes r where r.id = route_id and r.created_by = auth.uid()));

-- Notificaciones de club: lectura para usuarios autenticados. Los avisos globales usan recipient_id NULL.
create policy "read own or club notifications" on public.notifications for select to authenticated using (recipient_id is null or recipient_id = auth.uid());
create policy "signed-in users create club notifications" on public.notifications for insert to authenticated with check (auth.uid() = created_by);
create policy "creator deletes notifications" on public.notifications for delete to authenticated using (auth.uid() = created_by);

-- Storage buckets: fotos públicas para que los perfiles y motos puedan mostrarse a los miembros.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('profile-photos','profile-photos',true,5242880,array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('bike-photos','bike-photos',true,5242880,array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create policy "signed-in users upload profile photos in own folder" on storage.objects for insert to authenticated
with check (bucket_id = 'profile-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "signed-in users upload bike photos in own folder" on storage.objects for insert to authenticated
with check (bucket_id = 'bike-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "public read profile and bike photos" on storage.objects for select to public
using (bucket_id in ('profile-photos','bike-photos'));
create policy "users delete own profile photos" on storage.objects for delete to authenticated
using (bucket_id in ('profile-photos','bike-photos') and (storage.foldername(name))[1] = auth.uid()::text);

-- Realtime: en Dashboard > Database > Replication, activa las tablas que quieras emitir en tiempo real.
