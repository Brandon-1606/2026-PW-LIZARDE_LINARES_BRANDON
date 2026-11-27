const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const jwt = require('jsonwebtoken');
const { crearModeloUsuarios } = require('./modelos/usuarios.modelo');
const { crearModeloTokens } = require('./modelos/tokens.modelo');

const NOMBRE_COOKIE = 'connect.sid';

function todasLasSesiones(almacen) {
  return new Promise((resolve, reject) => {
    const resultado = almacen.all((error, sesiones) =>
      error ? reject(error) : resolve(sesiones)
    );
    if (resultado && typeof resultado.then === 'function') {
      resultado.then(resolve, reject);
    }
  });
}

function crearApp(configuracion, pool) {
  const app = express();
  app.use(express.json());

  const usuarios = crearModeloUsuarios(pool);
  const tokens = crearModeloTokens(pool);
  const almacen = configuracion.almacen === 'memoria'
    ? new session.MemoryStore()
    : new MySQLStore({ createDatabaseTable: false, clearExpired: false }, pool);
  app.locals.almacen = almacen;

  const maxAge = configuracion.maxAgeMs || configuracion.maxAge || 10 * 60 * 1000;
  app.use(session({
    name: NOMBRE_COOKIE,
    secret: process.env.SESSION_SECRET || 'secreto-solo-para-la-demo',
    store: almacen,
    resave: false,
    saveUninitialized: false,
    rolling: configuracion.rolling || false,
    cookie: {
      maxAge,
      httpOnly: configuracion.httpOnly !== undefined ? configuracion.httpOnly : true,
      sameSite: configuracion.sameSite || 'lax',
      secure: configuracion.secure || false,
    },
  }));

  const idCorto = (id) => (id ? `${id.slice(0, 8)}...` : null);

  function vencida(sesion) {
    const desde = configuracion.rolling ? sesion.ultimoUso : sesion.creada;
    return !desde || Date.now() - desde > maxAge;
  }

  function requiereSesion(req, res, next) {
    if (req.session.usuario && vencida(req.session)) {
      return req.session.destroy(() => {
        res.clearCookie(NOMBRE_COOKIE);
        res.status(401).json({ error: '401 Tu sesión ya expiró, vuelve a iniciar sesión' });
      });
    }
    if (!req.session.usuario) {
      return res.status(401).json({ error: '401 No has iniciado sesión con la cuenta correcta' });
    }
    req.session.ultimoUso = Date.now();
    next();
  }

  function requiereRol(rol) {
    return (req, res, next) => {
      if (!req.session.usuario || req.session.usuario.rol !== rol) {
        const usuario = req.session.usuario ? req.session.usuario.usuario : 'anónimo';
        return res.status(403).json({
          error: `403. Eres ${usuario}, pero esta ruta es solo para ${rol}`,
        });
      }
      next();
    };
  }

  app.get('/api/config', (req, res) => {
    const { jwtSecreto, ...configuracionPublica } = configuracion;
    res.json(configuracionPublica);
  });

  app.post('/api/visita', (req, res) => {
    req.session.visitas = (req.session.visitas || 0) + 1;
    res.json({ visitas: req.session.visitas, sesion: idCorto(req.sessionID) });
  });

  app.post('/api/login', async (req, res, next) => {
    try {
      const { usuario, contrasena } = req.body || {};
      const datos = await usuarios.verificar(usuario, contrasena);
      if (!datos) {
        return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
      }

      const antes = req.session.visitas !== undefined ? idCorto(req.sessionID) : null;
      const visitas = req.session.visitas || 0;

      const guardar = () => {
        req.session.usuario = datos;
        req.session.visitas = visitas;
        req.session.creada = Date.now();
        req.session.ultimoUso = Date.now();
        req.session.save((error) => {
          if (error) return next(error);
          res.json({
            usuario: datos,
            sesionAntes: antes,
            sesionDespues: idCorto(req.sessionID),
          });
        });
      };

      if (configuracion.regenerarAlEntrar) {
        req.session.regenerate((error) => (error ? next(error) : guardar()));
      } else {
        guardar();
      }
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/logout', (req, res) => {
    req.session.destroy(() => {
      res.clearCookie(NOMBRE_COOKIE);
      res.json({ mensaje: 'Sesión cerrada' });
    });
  });

  app.get('/api/sesion', requiereSesion, (req, res) => {
    const desde = configuracion.rolling ? req.session.ultimoUso : req.session.creada;
    res.json({
      usuario: req.session.usuario,
      sesion: idCorto(req.sessionID),
      expiraEnSegundos: Math.max(
        0,
        Math.round((desde + maxAge - Date.now()) / 1000)
      ),
    });
  });

  app.get('/api/perfil', requiereSesion, (req, res) => {
    req.session.visitas = (req.session.visitas || 0) + 1;
    res.json({
      mensaje: `Hola ${req.session.usuario.nombre}, rol ${req.session.usuario.rol}, visitas: ${req.session.visitas}`,
      visitas: req.session.visitas,
    });
  });

  app.get('/api/admin/reporte', requiereSesion, requiereRol('admin'), (req, res) => {
    res.json({ reporte: 'Talleres: 3' });
  });

  app.get('/api/diagnostico/sesiones', async (req, res, next) => {
    try {
      const sesiones = await todasLasSesiones(almacen);
      const lista = Object.entries(sesiones || {}).map(([id, sesion]) => ({
        sesion: idCorto(id),
        esLaTuya: id === req.sessionID,
        usuario: sesion.usuario ? sesion.usuario.usuario : 'sin iniciar sesión',
        visitas: sesion.visitas || 0,
        expira: sesion.cookie && sesion.cookie.expires,
      }));
      res.json({ almacen: configuracion.almacen, sesiones: lista });
    } catch (error) {
      next(error);
    }
  });

  const secretoJWT = configuracion.jwtSecreto ||
    process.env.JWT_SECRET ||
    'secreto-jwt-solo-para-esta-demo';
  const expiracionJWT = configuracion.jwtExpiraSeg || '30m';

  function firmarToken(usuario) {
    return jwt.sign(
      {
        sub: String(usuario.id),
        usuario: usuario.usuario,
        nombre: usuario.nombre,
        rol: usuario.rol,
      },
      secretoJWT,
      {
        algorithm: 'HS256',
        expiresIn: expiracionJWT,
        jwtid: crypto.randomUUID(),
      }
    );
  }

  async function requiereJWT(req, res, next) {
    const encabezado = req.headers.authorization || '';
    if (!encabezado.startsWith('Bearer ')) {
      return res.status(401).json({ error: '401 Falta el token' });
    }
    const token = encabezado.slice('Bearer '.length);

    let datos;
    try {
      datos = jwt.verify(token, secretoJWT, { algorithms: ['HS256'] });
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        return res.status(401).json({ error: '401 Token expirado, por favor renuévalo' });
      }
      return res.status(401).json({ error: '401 Token inválido' });
    }

    try {
      if (configuracion.jwtRevocar && await tokens.estaRevocado(datos.jti)) {
        return res.status(401).json({ error: '401 Token revocado y sesión cerrada' });
      }
    } catch (error) {
      return next(error);
    }

    req.jwt = datos;
    next();
  }

  function requiereRolJWT(rol) {
    return (req, res, next) => {
      if (req.jwt.rol !== rol) {
        return res.status(403).json({
          error: `403 Eres ${req.jwt.usuario}, pero esta ruta le pertenece a ${rol}`,
        });
      }
      next();
    };
  }

  app.post('/api/jwt/login', async (req, res, next) => {
    try {
      const { usuario, contrasena } = req.body || {};
      const datos = await usuarios.verificar(usuario, contrasena);
      if (!datos) {
        return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
      }
      res.json({ token: firmarToken(datos), usuario: datos });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/jwt/perfil', requiereJWT, (req, res) => {
    res.json({
      mensaje: `Hola ${req.jwt.nombre}`,
      rol: req.jwt.rol,
      expiraEnSegundos: Math.max(0, req.jwt.exp - Math.floor(Date.now() / 1000)),
    });
  });

  app.get('/api/jwt/sesion', requiereJWT, (req, res) => {
    res.json({
      usuario: req.jwt.usuario,
      nombre: req.jwt.nombre,
      rol: req.jwt.rol,
      jti: req.jwt.jti ? `${req.jwt.jti.slice(0, 8)}...` : null,
      emitido: req.jwt.iat ? new Date(req.jwt.iat * 1000).toISOString() : null,
      expira: req.jwt.exp ? new Date(req.jwt.exp * 1000).toISOString() : null,
      expiraEnSegundos: Math.max(0, req.jwt.exp - Math.floor(Date.now() / 1000)),
    });
  });

  app.get('/api/diagnostico/tokens-revocados', async (req, res, next) => {
    try {
      const revocados = await tokens.listarRevocados();
      res.json({
        tokens: revocados.map((token) => ({
          jti: `${token.jti.slice(0, 8)}...`,
          usuario: token.usuario,
          expira: new Date(token.expira * 1000).toISOString(),
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/jwt/admin/reporte',
    requiereJWT,
    requiereRolJWT('admin'),
    (req, res) => res.json({ reporte: 'Talleres: 3' })
  );

  app.post('/api/jwt/logout', requiereJWT, async (req, res, next) => {
    try {
      if (configuracion.jwtRevocar) {
        await tokens.revocar(req.jwt.jti, req.jwt.usuario, req.jwt.exp);
        return res.json({ mensaje: 'Token revocado', revocado: true });
      }
      res.json({ mensaje: 'El servidor no guarda el token', revocado: false });
    } catch (error) {
      next(error);
    }
  });

  app.use(express.static(path.join(__dirname, 'public')));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

  app.use((error, req, res, next) => {
    console.error(error);
    res.status(500).json({ error: 'Error en el servidor' });
  });

  return app;
}

module.exports = { crearApp, NOMBRE_COOKIE };
