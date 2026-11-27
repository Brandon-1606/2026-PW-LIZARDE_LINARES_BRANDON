// La página solo hace fetch a la API. El navegador manda la cookie solo (misma página, mismo servidor).
const $ = (id) => document.getElementById(id);
let tokenJWT = null;

async function llamar(metodo, url, cuerpo) {
  const opciones = { method: metodo, headers: {} };
  if (cuerpo) {
    opciones.headers['Content-Type'] = 'application/json';
    opciones.body = JSON.stringify(cuerpo);
  }
  const respuesta = await fetch(url, opciones);
  let datos = null;
  try { datos = await respuesta.json(); } catch { datos = null; }
  return { status: respuesta.status, datos };
}

async function llamarJWT(metodo, url) {
  const headers = tokenJWT ? { Authorization: `Bearer ${tokenJWT}` } : {};
  const respuesta = await fetch(url, { method: metodo, headers });
  let datos = null;
  try { datos = await respuesta.json(); } catch { datos = null; }
  return { status: respuesta.status, datos };
}

function anotar(metodo, url, status, datos) {
  const li = document.createElement('li');
  const clase = status < 300 ? 'ok' : status === 401 ? 'e401' : status === 403 ? 'e403' : 'error';
  li.innerHTML = `<span class="codigo ${clase}">${status}</span> <code>${metodo} ${url}</code>`;
  const cuerpo = document.createElement('pre');
  cuerpo.textContent = JSON.stringify(datos, null, 2);
  li.appendChild(cuerpo);
  $('bitacora').prepend(li);
}

async function refrescarEstado() {
  const { status, datos } = await llamar('GET', '/api/sesion');
  const estado = $('estado');
  if (status === 200) {
    estado.textContent = `${datos.usuario.nombre} · rol ${datos.usuario.rol} · sesión ${datos.sesion} · vence en ${datos.expiraEnSegundos} s`;
    estado.className = 'estado con-sesion';
  } else {
    estado.textContent = 'Sin sesión (el servidor responde 401)';
    estado.className = 'estado sin-sesion';
  }
  $('cookie-js').textContent = document.cookie || '(vacío)';
}

async function refrescarSesiones() {
  const { datos: respuesta } = await llamar('GET', '/api/diagnostico/sesiones');
  const datos = respuesta ? respuesta.sesiones : [];
  if (respuesta) {
    $('donde').textContent = respuesta.almacen === 'memoria'
      ? 'En la MEMORIA del servidor: se borra al reiniciarlo.'
      : 'En MySQL, tabla sessions. En Workbench: SELECT * FROM demo_sesiones.sessions;';
  }
  const cuerpo = $('tabla-sesiones');
  cuerpo.innerHTML = '';
  if (!datos || datos.length === 0) {
    cuerpo.innerHTML = '<tr><td colspan="4">(sin sesiones)</td></tr>';
    return;
  }
  for (const s of datos) {
    const fila = document.createElement('tr');
    if (s.esLaTuya) fila.className = 'tuya';
    const vence = s.expira ? new Date(s.expira).toLocaleTimeString() : '—';
    for (const valor of [s.sesion + (s.esLaTuya ? ' (la tuya)' : ''), s.usuario, s.visitas, vence]) {
      const celda = document.createElement('td');
      celda.textContent = valor;
      fila.appendChild(celda);
    }
    cuerpo.appendChild(fila);
  }
}

async function refrescarTodo() {
  await refrescarEstado();
  await refrescarSesiones();
}

async function refrescarSesionJWT() {
  if (!tokenJWT) {
    $('jwt-estado').textContent = 'Sin sesión JWT';
    $('jwt-estado').className = 'estado sin-sesion';
    $('jwt-sesion').textContent = '(sin sesión JWT)';
    return;
  }

  const { status, datos } = await llamarJWT('GET', '/api/jwt/sesion');
  if (status !== 200) {
    tokenJWT = null;
    $('jwt-estado').textContent = 'Sesión JWT inválida, expirada o revocada';
    $('jwt-estado').className = 'estado sin-sesion';
    $('jwt-sesion').textContent = JSON.stringify(datos, null, 2);
    return;
  }

  $('jwt-estado').textContent = `${datos.nombre} · rol ${datos.rol} · vence en ${datos.expiraEnSegundos} s`;
  $('jwt-estado').className = 'estado con-sesion';
  $('jwt-sesion').textContent = JSON.stringify(datos, null, 2);
}

async function refrescarTokensRevocados() {
  const { status, datos } = await llamar('GET', '/api/diagnostico/tokens-revocados');
  const cuerpo = $('tabla-tokens-revocados');
  cuerpo.replaceChildren();
  if (status !== 200) {
    cuerpo.innerHTML = '<tr><td colspan="3">No se pudo cargar la lista</td></tr>';
    return;
  }
  if (!datos.tokens.length) {
    cuerpo.innerHTML = '<tr><td colspan="3">(sin tokens revocados)</td></tr>';
    return;
  }
  for (const token of datos.tokens) {
    const fila = document.createElement('tr');
    for (const valor of [token.jti, token.usuario, new Date(token.expira).toLocaleString()]) {
      const celda = document.createElement('td');
      celda.textContent = valor;
      fila.appendChild(celda);
    }
    cuerpo.appendChild(fila);
  }
}

$('usuario').addEventListener('change', () => {
  $('contrasena').value = `${$('usuario').value}12345`;
});

$('jwt-usuario').addEventListener('change', () => {
  $('jwt-contrasena').value = `${$('jwt-usuario').value}12345`;
});

$('form-login').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const cuerpo = { usuario: $('usuario').value, contrasena: $('contrasena').value };
  const { status, datos } = await llamar('POST', '/api/login', cuerpo);
  anotar('POST', '/api/login', status, datos);
  await refrescarTodo();
});

 $('form-jwt-login').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const { status, datos } = await llamar('POST', '/api/jwt/login', {
    usuario: $('jwt-usuario').value,
    contrasena: $('jwt-contrasena').value,
  });
  anotar('POST', '/api/jwt/login', status, datos && { ...datos, token: datos.token ? '(JWT oculto)' : undefined });
  tokenJWT = status === 200 ? datos.token : null;
  await refrescarSesionJWT();
  await refrescarTokensRevocados();
});

for (const boton of document.querySelectorAll('[data-url]')) {
  boton.addEventListener('click', async () => {
    const { metodo, url } = boton.dataset;
    const { status, datos } = await llamar(metodo, url);
    anotar(metodo, url, status, datos);
    await refrescarTodo();
  });
}

$('btn-jwt-logout').addEventListener('click', async () => {
  if (!tokenJWT) {
    anotar('POST', '/api/jwt/logout', 401, { error: 'Inicia sesión con JWT primero' });
    return;
  }
  const { status, datos } = await llamarJWT('POST', '/api/jwt/logout');
  anotar('POST', '/api/jwt/logout', status, datos);
  tokenJWT = null;
  await refrescarSesionJWT();
  await refrescarTokensRevocados();
});

for (const boton of document.querySelectorAll('[data-jwt-url]')) {
  boton.addEventListener('click', async () => {
    const url = boton.dataset.jwtUrl;
    const { status, datos } = await llamarJWT('GET', url);
    anotar('GET', url, status, datos);
    if (url === '/api/jwt/perfil') await refrescarSesionJWT();
  });
}

$('btn-refrescar').addEventListener('click', refrescarTodo);
$('btn-sesiones').addEventListener('click', refrescarSesiones);
$('btn-tokens-revocados').addEventListener('click', refrescarTokensRevocados);

llamar('GET', '/api/config').then(({ datos }) => {
  $('config').textContent = JSON.stringify(datos, null, 2);
});
refrescarTodo();
refrescarTokensRevocados();
