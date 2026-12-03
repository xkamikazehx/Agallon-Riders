-- AGALLON RIDERS — esquema de Supabase (versión 2)
--
-- Ejecuta este archivo COMPLETO en Supabase > SQL Editor.
-- Sirve tanto para un proyecto nuevo como para actualizar uno que ya tenga
-- la versión 1: se puede ejecutar varias veces sin romper nada ni borrar datos.
--
-- Novedades de la versión 2:
--   * Administradores del club (columna profiles.is_admin).
--   * La fecha de nacimiento pasa a ser privada (tabla profile_private).
--   * Ranking protegido: solo cuentan asistencias de riders inscritos, en rutas
--     ya empezadas, y el organizador no puede confirmarse a sí mismo.
--   * Solo los administradores publican avisos generales; el aviso de
--     "Nueva ruta" lo crea la propia base de datos.
--   * Los administradores pueden editar o borrar cualquier ruta.
--   * Mantenimiento de motos (aceite y ruedas) con fecha de aviso.
--   * Chat del club y puntuaciones del minijuego.
--   * Tiempo real activado para las tablas que usa la aplicación.
--
-- Para nombrar al primer administrador, ejecuta (cambiando el correo):
--   update public.profiles set is_admin = true
--   where id = (select id from auth.users where email = 'tu-correo@ejemplo.com');
--
-- No compartas nunca la service_role key.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- TABLAS
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Rider' check (char_length(display_name) <= 80),
  bio text check (char_length(bio) <= 500),
  avatar_url text,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.profiles add column if not exists is_admin boolean not null default false;

-- Datos que solo ve su dueño.
create table if not exists public.profile_private (
  id uuid primary key references public.profiles(id) on delete cascade,
  birth_date date
);

-- Migración desde la versión 1: la fecha de nacimiento estaba en profiles y la
-- podía ver cualquier miembro. Se copia a profile_private y se elimina de profiles.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'profiles' and column_name = 'birth_date') then
    insert into public.profile_private (id, birth_date)
      select id, birth_date from public.profiles where birth_date is not null
      on conflict (id) do update set birth_date = excluded.birth_date;
    alter table public.profiles drop column birth_date;
  end if;
end $$;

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
  unique(route_id, user_id)
);

create table if not exists public.attendance (
  id uuid primary key default gen_random_uuid(),
  route_id uuid not null references public.routes(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  confirmed_by uuid not null references public.profiles(id),
  confirmed_at timestamptz not null default now(),
  unique(route_id, user_id)
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid references public.profiles(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  route_id uuid references public.routes(id) on delete cascade,
  title text not null check (char_length(title) <= 120),
  body text check (char_length(body) <= 1000),
  created_at timestamptz not null default now()
);

create index if not exists routes_starts_at_idx on public.routes (starts_at);
create index if not exists attendance_user_idx on public.attendance (user_id);
create index if not exists notifications_created_at_idx on public.notifications (created_at desc);

-- ---------------------------------------------------------------------------
-- FUNCIONES Y DISPARADORES
-- ---------------------------------------------------------------------------

-- ¿El usuario actual es administrador? (security definer para evitar recursión de RLS)
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false);
$$;

-- Nadie puede hacerse administrador desde la app: solo desde el SQL Editor.
create or replace function public.protect_is_admin()
returns trigger
language plpgsql
as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' and new.is_admin then
      raise exception 'No puedes crear un perfil de administrador.';
    elsif tg_op = 'UPDATE' and new.is_admin is distinct from old.is_admin then
      raise exception 'No puedes cambiar el rol de administrador desde la aplicación.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_protect_is_admin on public.profiles;
create trigger profiles_protect_is_admin
  before insert or update on public.profiles
  for each row execute function public.protect_is_admin();

-- Aviso automático cuando se publica una ruta.
create or replace function public.notify_new_route()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (recipient_id, created_by, route_id, title, body)
  values (null, new.created_by, new.id, 'Nueva ruta publicada',
          left(new.title || ' · ' || new.location, 1000));
  return new;
end;
$$;

drop trigger if exists routes_notify_new on public.routes;
create trigger routes_notify_new
  after insert on public.routes
  for each row execute function public.notify_new_route();

-- ---------------------------------------------------------------------------
-- SEGURIDAD (RLS)
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.profile_private enable row level security;
alter table public.bikes enable row level security;
alter table public.routes enable row level security;
alter table public.route_signups enable row level security;
alter table public.attendance enable row level security;
alter table public.notifications enable row level security;

-- Perfiles: visibles para miembros; cada uno edita el suyo.
drop policy if exists "profiles readable by signed-in users" on public.profiles;
drop policy if exists "users insert own profile" on public.profiles;
drop policy if exists "users update own profile" on public.profiles;
create policy "profiles readable by signed-in users" on public.profiles
  for select to authenticated using (true);
create policy "users insert own profile" on public.profiles
  for insert to authenticated with check (auth.uid() = id);
create policy "users update own profile" on public.profiles
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

-- Datos privados: solo su dueño.
drop policy if exists "owner reads private profile" on public.profile_private;
drop policy if exists "owner inserts private profile" on public.profile_private;
drop policy if exists "owner updates private profile" on public.profile_private;
create policy "owner reads private profile" on public.profile_private
  for select to authenticated using (auth.uid() = id);
create policy "owner inserts private profile" on public.profile_private
  for insert to authenticated with check (auth.uid() = id);
create policy "owner updates private profile" on public.profile_private
  for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

-- Motos: visibles para miembros; solo el propietario las gestiona.
drop policy if exists "bikes readable by signed-in users" on public.bikes;
drop policy if exists "owners insert bikes" on public.bikes;
drop policy if exists "owners update bikes" on public.bikes;
drop policy if exists "owners delete bikes" on public.bikes;
create policy "bikes readable by signed-in users" on public.bikes
  for select to authenticated using (true);
create policy "owners insert bikes" on public.bikes
  for insert to authenticated with check (auth.uid() = owner_id);
create policy "owners update bikes" on public.bikes
  for update to authenticated using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "owners delete bikes" on public.bikes
  for delete to authenticated using (auth.uid() = owner_id);

-- Rutas: cualquiera propone; el creador o un administrador edita/borra.
drop policy if exists "routes readable by signed-in users" on public.routes;
drop policy if exists "signed-in users create routes" on public.routes;
drop policy if exists "route creator updates route" on public.routes;
drop policy if exists "route creator deletes route" on public.routes;
create policy "routes readable by signed-in users" on public.routes
  for select to authenticated using (true);
create policy "signed-in users create routes" on public.routes
  for insert to authenticated with check (auth.uid() = created_by);
create policy "route creator updates route" on public.routes
  for update to authenticated
  using (auth.uid() = created_by or public.is_admin())
  with check (auth.uid() = created_by or public.is_admin());
create policy "route creator deletes route" on public.routes
  for delete to authenticated using (auth.uid() = created_by or public.is_admin());

-- Inscripciones: cada miembro gestiona la suya; solo en rutas que no han empezado.
drop policy if exists "signups readable by signed-in users" on public.route_signups;
drop policy if exists "users sign up as themselves" on public.route_signups;
drop policy if exists "users cancel own signup" on public.route_signups;
create policy "signups readable by signed-in users" on public.route_signups
  for select to authenticated using (true);
create policy "users sign up as themselves" on public.route_signups
  for insert to authenticated with check (
    auth.uid() = user_id
    and exists (select 1 from public.routes r
                where r.id = route_signups.route_id and r.starts_at > now())
  );
create policy "users cancel own signup" on public.route_signups
  for delete to authenticated using (
    auth.uid() = user_id
    and exists (select 1 from public.routes r
                where r.id = route_signups.route_id and r.starts_at > now())
  );

-- Asistencias (= puntos del ranking). Reglas:
--   * La ruta ya ha empezado.
--   * El rider estaba inscrito.
--   * Confirma el organizador (pero no a sí mismo) o un administrador.
drop policy if exists "attendance readable by signed-in users" on public.attendance;
drop policy if exists "route creator confirms attendance" on public.attendance;
drop policy if exists "route creator updates attendance" on public.attendance;
drop policy if exists "route creator removes attendance" on public.attendance;
create policy "attendance readable by signed-in users" on public.attendance
  for select to authenticated using (true);
create policy "route creator confirms attendance" on public.attendance
  for insert to authenticated with check (
    auth.uid() = confirmed_by
    and exists (select 1 from public.route_signups s
                where s.route_id = attendance.route_id and s.user_id = attendance.user_id)
    and exists (select 1 from public.routes r
                where r.id = attendance.route_id
                  and r.starts_at <= now()
                  and ((r.created_by = auth.uid() and attendance.user_id <> auth.uid())
                       or public.is_admin()))
  );
create policy "route creator removes attendance" on public.attendance
  for delete to authenticated using (
    exists (select 1 from public.routes r
            where r.id = attendance.route_id
              and ((r.created_by = auth.uid() and attendance.user_id <> auth.uid())
                   or public.is_admin()))
  );

-- Avisos: cada uno ve los generales y los suyos; solo administradores publican.
drop policy if exists "read own or club notifications" on public.notifications;
drop policy if exists "signed-in users create club notifications" on public.notifications;
drop policy if exists "admins create notifications" on public.notifications;
drop policy if exists "creator deletes notifications" on public.notifications;
drop policy if exists "admins delete notifications" on public.notifications;
create policy "read own or club notifications" on public.notifications
  for select to authenticated using (recipient_id is null or recipient_id = auth.uid());
create policy "admins create notifications" on public.notifications
  for insert to authenticated with check (public.is_admin() and auth.uid() = created_by);
create policy "admins delete notifications" on public.notifications
  for delete to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- MANTENIMIENTO DE MOTOS (aceite y ruedas)
-- ---------------------------------------------------------------------------
-- Cada fila es un cambio hecho. El aviso salta cuando pasan interval_months
-- desde done_on (si remind = true). Solo lo ve el dueño de la moto.

create table if not exists public.bike_maintenance (
  id uuid primary key default gen_random_uuid(),
  bike_id uuid not null references public.bikes(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('aceite','rueda_delantera','rueda_trasera')),
  done_on date not null,
  km integer check (km between 0 and 2000000),
  interval_months integer not null default 12 check (interval_months between 1 and 120),
  remind boolean not null default true,
  notes text check (char_length(notes) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists bike_maintenance_bike_idx on public.bike_maintenance (bike_id, kind, done_on desc);

alter table public.bike_maintenance enable row level security;
drop policy if exists "owner manages maintenance" on public.bike_maintenance;
create policy "owner manages maintenance" on public.bike_maintenance
  for all to authenticated
  using (auth.uid() = owner_id)
  with check (
    auth.uid() = owner_id
    and exists (select 1 from public.bikes b where b.id = bike_maintenance.bike_id and b.owner_id = auth.uid())
  );

-- ---------------------------------------------------------------------------
-- CHAT DEL CLUB
-- ---------------------------------------------------------------------------

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_created_idx on public.chat_messages (created_at desc);

alter table public.chat_messages enable row level security;
drop policy if exists "members read chat" on public.chat_messages;
drop policy if exists "members write chat" on public.chat_messages;
drop policy if exists "author or admin deletes chat" on public.chat_messages;
create policy "members read chat" on public.chat_messages
  for select to authenticated using (true);
create policy "members write chat" on public.chat_messages
  for insert to authenticated with check (
    auth.uid() = user_id
    -- antispam: como mucho 10 mensajes por minuto
    and (select count(*) from public.chat_messages m
         where m.user_id = auth.uid() and m.created_at > now() - interval '1 minute') < 10
  );
create policy "author or admin deletes chat" on public.chat_messages
  for delete to authenticated using (auth.uid() = user_id or public.is_admin());

-- ---------------------------------------------------------------------------
-- MINIJUEGO: mejor puntuación de cada rider
-- ---------------------------------------------------------------------------

create table if not exists public.game_scores (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  best integer not null default 0 check (best between 0 and 1000000),
  updated_at timestamptz not null default now()
);

alter table public.game_scores enable row level security;
drop policy if exists "members read scores" on public.game_scores;
drop policy if exists "users insert own score" on public.game_scores;
drop policy if exists "users update own score" on public.game_scores;
create policy "members read scores" on public.game_scores
  for select to authenticated using (true);
create policy "users insert own score" on public.game_scores
  for insert to authenticated with check (auth.uid() = user_id);
create policy "users update own score" on public.game_scores
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- La puntuación solo puede subir.
create or replace function public.keep_best_score()
returns trigger
language plpgsql
as $$
begin
  new.best := greatest(new.best, old.best);
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists game_scores_keep_best on public.game_scores;
create trigger game_scores_keep_best
  before update on public.game_scores
  for each row execute function public.keep_best_score();

-- ---------------------------------------------------------------------------
-- FOTOS (Storage)
-- ---------------------------------------------------------------------------
-- Buckets públicos: cualquiera con la URL puede ver la foto. No subas imágenes privadas.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-photos', 'profile-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bike-photos', 'bike-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "signed-in users upload profile photos in own folder" on storage.objects;
drop policy if exists "signed-in users upload bike photos in own folder" on storage.objects;
drop policy if exists "public read profile and bike photos" on storage.objects;
drop policy if exists "users delete own profile photos" on storage.objects;
create policy "signed-in users upload profile photos in own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'profile-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "signed-in users upload bike photos in own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'bike-photos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "public read profile and bike photos" on storage.objects
  for select to public
  using (bucket_id in ('profile-photos','bike-photos'));
create policy "users delete own profile photos" on storage.objects
  for delete to authenticated
  using (bucket_id in ('profile-photos','bike-photos') and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------------
-- TIEMPO REAL
-- ---------------------------------------------------------------------------

do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['routes','route_signups','attendance','notifications','chat_messages','game_scores'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
