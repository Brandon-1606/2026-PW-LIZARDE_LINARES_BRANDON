function crearModeloTokens(pool) {
  async function estaRevocado(jti) {
    if (!jti) return false;
    const [filas] = await pool.execute(
      'SELECT jti FROM tokens_revocados WHERE jti = ?',
      [jti]
    );
    return filas.length > 0;
  }

  async function revocar(jti, usuario, exp) {
    if (!jti) throw new Error('El token no tiene identificador jti');
    await pool.execute(
      `INSERT INTO tokens_revocados (jti, usuario, expira)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE usuario = VALUES(usuario), expira = VALUES(expira)`,
      [jti, usuario, exp]
    );
  }

  async function listarRevocados() {
    const [filas] = await pool.execute(
      'SELECT jti, usuario, expira FROM tokens_revocados ORDER BY expira DESC'
    );
    return filas;
  }

  return { estaRevocado, revocar, listarRevocados };
}

module.exports = { crearModeloTokens };
