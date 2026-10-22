import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

// 1) Sustituye estos valores por los de tu proyecto Supabase.
// La clave anon/publishable puede estar en el frontend SOLO con RLS bien configurado.
// Nunca pongas aquí la service_role key ni contraseñas privadas.
const SUPABASE_URL = 'https://pjsrskxgbmdriqjujakq.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ow3uBFjW_5VNuhQi5S7-_A_sZ_gsd1i';
const configured = SUPABASE_URL.startsWith('https://') && !SUPABASE_URL.includes('PEGA_AQUI') && !SUPABASE_ANON_KEY.includes('PEGA_AQUI');
const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const $ = (id) => document.getElementById(id);
let currentUser = null;
let profile = null;
let routes = [];

function message(id, text, error=false){ const el=$(id); if(el){el.textContent=text;el.style.color=error?'#ff7777':'#9ee6ad';} }
function escapeHtml(value=''){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function showApp(user){currentUser=user;$('authView').classList.add('hidden');$('appView').classList.remove('hidden');$('logoutBtn').classList.remove('hidden');}
function showAuth(){$('appView').classList.add('hidden');$('authView').classList.remove('hidden');$('logoutBtn').classList.add('hidden');}
function setTab(tab){document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));document.querySelectorAll('.tab-content').forEach(s=>s.classList.toggle('hidden',s.id!=='tab-'+tab));}
document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click',()=>setTab(b.dataset.tab)));

if(!configured){message('authMessage','Para empezar, crea el proyecto Supabase y pega la URL y la clave publicable en app.js.',true);}
$('authForm').addEventListener('submit',async e=>{e.preventDefault();if(!supabase)return message('authMessage','Falta configurar Supabase. Consulta LEEME.md.',true);const {data,error}=await supabase.auth.signInWithPassword({email:$('email').value.trim(),password:$('password').value});if(error)return message('authMessage',error.message,true);await boot(data.user);});
$('signupBtn').addEventListener('click',async()=>{if(!supabase)return message('authMessage','Falta configurar Supabase. Consulta LEEME.md.',true);const email=$('email').value.trim(),password=$('password').value;if(!email||password.length<6)return message('authMessage','Introduce un correo y una contraseña de al menos 6 caracteres.',true);const {data,error}=await supabase.auth.signUp({email,password});if(error)return message('authMessage',error.message,true);if(data.session)await boot(data.user);else message('authMessage','Cuenta creada. Revisa tu correo si Supabase solicita confirmar el registro.');});
$('logoutBtn').addEventListener('click',async()=>{if(supabase)await supabase.auth.signOut();currentUser=null;profile=null;showAuth();});
$('showRouteForm').addEventListener('click',()=>$('routeForm').classList.toggle('hidden'));
$('cancelRouteForm').addEventListener('click',()=>$('routeForm').classList.add('hidden'));

async function boot(user){showApp(user);message('authMessage','');await loadProfile();await Promise.all([loadRoutes(),loadBikes(),loadNotifications(),loadRanking()]);startRealtime();}
async function loadProfile(){const {data,error}=await supabase.from('profiles').select('*').eq('id',currentUser.id).maybeSingle();if(error){message('appMessage',error.message,true);return;}profile=data;if(!data){const {data:created,error:createError}=await supabase.from('profiles').insert({id:currentUser.id,display_name:currentUser.email?.split('@')[0]||'Rider'}).select().single();if(createError){message('appMessage','No se pudo crear el perfil: '+createError.message,true);return;}profile=created;}$('welcomeName').textContent=profile.display_name||'rider';$('profileName').value=profile.display_name||'';$('profileBio').value=profile.bio||'';$('profileBirth').value=profile.birth_date||'';}
async function uploadImage(file,bucket){if(!file)return null;if(file.size>5*1024*1024)throw new Error('La imagen no puede superar 5 MB.');if(!file.type.startsWith('image/'))throw new Error('El archivo debe ser una imagen.');const ext=(file.name.split('.').pop()||'jpg').replace(/[^a-zA-Z0-9]/g,'');const path=`${currentUser.id}/${crypto.randomUUID()}.${ext}`;const {error}=await supabase.storage.from(bucket).upload(path,file,{upsert:false,contentType:file.type});if(error)throw error;const {data}=supabase.storage.from(bucket).getPublicUrl(path);return data.publicUrl;}
$('profileForm').addEventListener('submit',async e=>{e.preventDefault();try{const file=$('profilePhoto').files[0];const avatar_url=file?await uploadImage(file,'profile-photos'):profile?.avatar_url;const payload={id:currentUser.id,display_name:$('profileName').value.trim(),bio:$('profileBio').value.trim()||null,birth_date:$('profileBirth').value||null,avatar_url};const {data,error}=await supabase.from('profiles').upsert(payload).select().single();if(error)throw error;profile=data;$('welcomeName').textContent=data.display_name;message('appMessage','Perfil guardado.');}catch(err){message('appMessage',err.message,true);}});
$('bikeForm').addEventListener('submit',async e=>{e.preventDefault();try{let photo_url=null;const file=$('bikePhoto').files[0];if(file)photo_url=await uploadImage(file,'bike-photos');const payload={owner_id:currentUser.id,brand:$('bikeBrand').value.trim(),model:$('bikeModel').value.trim(),cc:$('bikeCc').value?Number($('bikeCc').value):null,year:$('bikeYear').value?Number($('bikeYear').value):null,description:$('bikeDescription').value.trim()||null,photo_url};const {error}=await supabase.from('bikes').insert(payload);if(error)throw error;e.target.reset();await loadBikes();message('appMessage','Moto añadida al garaje.');}catch(err){message('appMessage',err.message,true);}});
async function loadBikes(){const {data,error}=await supabase.from('bikes').select('*,profiles(display_name)').order('created_at',{ascending:false}).eq('owner_id',currentUser.id);if(error)return message('appMessage',error.message,true);$('bikesList').innerHTML=(data||[]).map(b=>`<article class="item-card">${b.photo_url?`<img src="${escapeHtml(b.photo_url)}" alt="Foto de moto">`:''}<h3>${escapeHtml(b.brand)} ${escapeHtml(b.model)}</h3><p class="muted">${b.cc?escapeHtml(b.cc)+' cc · ':''}${b.year?escapeHtml(b.year):'Año no indicado'}</p><p>${escapeHtml(b.description||'')}</p><button class="secondary" data-delete-bike="${b.id}">Eliminar</button></article>`).join('')||'<div class="panel muted">Todavía no has añadido ninguna moto.</div>';document.querySelectorAll('[data-delete-bike]').forEach(btn=>btn.addEventListener('click',async()=>{if(!confirm('¿Eliminar esta moto?'))return;const {error}=await supabase.from('bikes').delete().eq('id',btn.dataset.deleteBike);if(error)message('appMessage',error.message,true);else await loadBikes();}));}
$('routeForm').addEventListener('submit',async e=>{e.preventDefault();try{const payload={created_by:currentUser.id,title:$('routeTitle').value.trim(),starts_at:new Date($('routeDate').value).toISOString(),location:$('routeLocation').value.trim(),destination:$('routeDestination').value.trim()||null,difficulty:$('routeDifficulty').value,description:$('routeDescription').value.trim()||null};const {data,error}=await supabase.from('routes').insert(payload).select().single();if(error)throw error;await supabase.from('notifications').insert({recipient_id:null,created_by:currentUser.id,route_id:data.id,title:'Nueva ruta publicada',body:`${payload.title} · ${payload.location}`});e.target.reset();e.target.classList.add('hidden');await loadRoutes();await loadNotifications();message('appMessage','Ruta publicada y añadida al calendario.');}catch(err){message('appMessage',err.message,true);}});
async function loadRoutes(){const {data,error}=await supabase.from('routes').select('*,profiles:created_by(display_name),route_signups(user_id)').gte('starts_at',new Date(Date.now()-86400000).toISOString()).order('starts_at');if(error)return message('appMessage',error.message,true);routes=data||[];$('routesList').innerHTML=routes.map(r=>{const signed=(r.route_signups||[]).some(s=>s.user_id===currentUser.id);const date=new Date(r.starts_at);return `<article class="route-card"><span class="pill">${escapeHtml(r.difficulty)}</span><h3>${escapeHtml(r.title)}</h3><div class="route-meta"><span>📅 ${date.toLocaleString('es-ES',{dateStyle:'medium',timeStyle:'short'})}</span><span>📍 ${escapeHtml(r.location)}</span></div>${r.destination?`<p><b>Destino:</b> ${escapeHtml(r.destination)}</p>`:''}<p>${escapeHtml(r.description||'')}</p><p class="muted tiny">Organiza: ${escapeHtml(r.profiles?.display_name||'Rider')}</p><button data-signup="${r.id}" class="${signed?'secondary':''}">${signed?'Cancelar inscripción':'Apuntarme'}</button>${r.created_by===currentUser.id?` <button class="secondary" data-finish="${r.id}">Confirmar asistencia</button>`:''}</article>`}).join('')||'<div class="panel muted">Todavía no hay rutas próximas. ¡Sé el primero en proponer una!</div>';document.querySelectorAll('[data-signup]').forEach(btn=>btn.addEventListener('click',()=>toggleSignup(btn.dataset.signup)));document.querySelectorAll('[data-finish]').forEach(btn=>btn.addEventListener('click',()=>confirmAttendance(btn.dataset.finish)));}
async function toggleSignup(routeId){const {data:existing,error:findError}=await supabase.from('route_signups').select('id').eq('route_id',routeId).eq('user_id',currentUser.id).maybeSingle();if(findError)return message('appMessage',findError.message,true);const result=existing?await supabase.from('route_signups').delete().eq('id',existing.id):await supabase.from('route_signups').insert({route_id:routeId,user_id:currentUser.id});if(result.error)return message('appMessage',result.error.message,true);await loadRoutes();message('appMessage',existing?'Inscripción cancelada.':'¡Ya estás apuntado a la ruta!');}
async function confirmAttendance(routeId){const {data:signups,error}=await supabase.from('route_signups').select('user_id,profiles(display_name)').eq('route_id',routeId);if(error)return message('appMessage',error.message,true);if(!signups?.length)return message('appMessage','Todavía no hay inscritos en esta ruta.',true);const chosen=prompt('Introduce los números de los asistentes separados por comas:\n'+signups.map((s,i)=>`${i+1}. ${s.profiles?.display_name||'Rider'}`).join('\n'));if(chosen===null)return;const indexes=[...new Set(chosen.split(',').map(x=>Number(x.trim())-1).filter(n=>Number.isInteger(n)&&n>=0&&n<signups.length))];for(const i of indexes){const {error:insertError}=await supabase.from('attendance').upsert({route_id:routeId,user_id:signups[i].user_id,confirmed_by:currentUser.id},{onConflict:'route_id,user_id'});if(insertError)return message('appMessage',insertError.message,true);}await loadRanking();message('appMessage',`${indexes.length} asistencias confirmadas. Cada ruta suma un punto por persona.`);}

async function loadRanking() {
  const rankingElement = $('rankingList');
  rankingElement.innerHTML =
    '<p class="muted">Cargando clasificación...</p>';

  try {
    // Obtener todos los integrantes registrados.
    const { data: members, error: membersError } = await supabase
      .from('profiles')
      .select('id, display_name');

    if (membersError) throw membersError;

    // Obtener las asistencias confirmadas.
    const { data: attendance, error: attendanceError } = await supabase
      .from('attendance')
      .select('user_id');

    if (attendanceError) throw attendanceError;

    // Contar los puntos de cada integrante.
    const pointsByUser = {};

    for (const record of attendance || []) {
      pointsByUser[record.user_id] =
        (pointsByUser[record.user_id] || 0) + 1;
    }

    // Incluir también a los integrantes con cero puntos.
    const list = (members || []).map(member => ({
      id: member.id,
      name: member.display_name || 'Rider',
      points: pointsByUser[member.id] || 0
    }));

    // Ordenar por puntos y después alfabéticamente.
    list.sort((a, b) =>
      b.points - a.points ||
      a.name.localeCompare(b.name, 'es')
    );

    // Mostrar la clasificación completa.
    rankingElement.innerHTML = list.map((rider, index) => `
      <div class="ranking-row">
        <div class="rank-number">${index + 1}</div>
        <div class="rank-name">
          ${escapeHtml(rider.name)}
          ${rider.id === currentUser.id
            ? ' <span class="pill">Tú</span>'
            : ''}
        </div>
        <div class="rank-points">
          ${rider.points} ${rider.points === 1 ? 'punto' : 'puntos'}
        </div>
      </div>
    `).join('') ||
      '<p class="muted">Todavía no hay integrantes registrados.</p>';

    // Actualizar los puntos personales.
    $('myPoints').textContent = pointsByUser[currentUser.id] || 0;

  } catch (error) {
    rankingElement.innerHTML =
      '<p class="muted">No se pudo cargar el ranking.</p>';
    message('appMessage', error.message, true);
  }
}

async function loadNotifications(){const {data,error}=await supabase.from('notifications').select('id,title,body,created_at,route_id').or(`recipient_id.is.null,recipient_id.eq.${currentUser.id}`).order('created_at',{ascending:false}).limit(50);if(error)return message('appMessage',error.message,true);$('notificationsList').innerHTML=(data||[]).map(n=>`<article class="item-card"><h3>${escapeHtml(n.title)}</h3><p>${escapeHtml(n.body||'')}</p><p class="muted tiny">${new Date(n.created_at).toLocaleString('es-ES')}</p></article>`).join('')||'<p class="muted">Todavía no hay notificaciones.</p>';$('unreadCount').textContent=(data||[]).length;}
let realtimeStarted=false;function startRealtime(){if(realtimeStarted)return;realtimeStarted=true;supabase.channel('agallon-live').on('postgres_changes',{event:'*',schema:'public'},()=>{loadRoutes();loadRanking();loadNotifications();}).subscribe();}
if(supabase){supabase.auth.getSession().then(async({data})=>{if(data.session)await boot(data.session.user);});supabase.auth.onAuthStateChange(async(event,session)=>{if(event==='SIGNED_IN'&&session&&!currentUser)await boot(session.user);if(event==='SIGNED_OUT'){currentUser=null;showAuth();}});}
