'use strict';
// Pruebas de extremo a extremo sobre HTTP: navegación, permisos y flujos de los mockups.
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-flujos-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db/database');
const dates = require('../src/lib/dates');

db.open();
require('../src/db/seed').seed();
const { crearApp } = require('../src/server');

let base; let server;
test.before(async () => {
  server = crearApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function cliente() {
  const jar = {};
  const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(ruta, { method = 'GET', form, body } = {}) {
    const headers = { cookie: cookie() };
    let payload = body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    const r = await fetch(base + ruta, { method, headers, body: payload, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  }
  return {
    req,
    async login(email, password = 'socio1234') { return req('/acceso', { method: 'POST', form: { email, password, next: '' } }); },
    async gestion(email, password = 'socio1234') { return req('/gestion/acceso', { method: 'POST', form: { email, password, next: '' } }); },
  };
}

test('el área pública muestra las salidas y pide sesión para inscribirse', async (t) => {
  t.mock.method(dates, 'today', () => '2026-11-20');
  t.mock.method(dates, 'now', () => '2026-11-20 12:00');
  const c = cliente();
  const r = await c.req('/');
  assert.equal(r.status, 200);
  assert.match(r.text, /Salidas semanales/);
  assert.match(r.text, /Caminos y olivares/);
  assert.match(r.text, /Necesitas iniciar sesión/);
  const p = await c.req('/salidas');
  assert.equal(p.status, 302);
  assert.match(p.location, /^\/acceso\?next=/);
});

test('registro en tres pasos: pago rechazado, pago aprobado, revisión y alta por la directiva', async () => {
  const nuevo = cliente();
  const datos = { nombre: 'Lucía', apellidos: 'Romero Díaz', fecha_nacimiento: '03/05/1990', telefono: '600 111 222', direccion: 'Calle Nueva, 4, Brenes 41310', email: 'lucia@example.com', password: 'clave-segura', password2: 'clave-segura' };
  const mal = await nuevo.req('/registro', { method: 'POST', form: { ...datos, password2: 'otra' } });
  assert.equal(mal.status, 400);
  assert.match(mal.text, /Las contraseñas no coinciden/);
  assert.equal((await nuevo.req('/registro', { method: 'POST', form: datos })).location, '/registro/pago');
  const rechazado = await nuevo.req('/registro/pago', { method: 'POST', form: { titular: 'LUCIA', numero: '4000 0000 0000 0002', caducidad: '12/29', cvc: '123' } });
  assert.equal(rechazado.location, '/registro/pago/rechazado');
  const ok = await nuevo.req('/registro/pago', { method: 'POST', form: { titular: 'LUCIA', numero: '4242 4242 4242 4242', caducidad: '12/29', cvc: '123' } });
  assert.equal(ok.location, '/registro/confirmacion');
  assert.match((await nuevo.req('/registro/confirmacion')).text, /Tarjeta de prueba terminada en 4242/);

  const pendiente = await nuevo.login('lucia@example.com', 'clave-segura');
  assert.equal(pendiente.status, 400);
  assert.match(pendiente.text, /pendiente de revisión/);

  const pres = cliente();
  await pres.login('socio@example.com');
  await pres.gestion('socio@example.com');
  const lista = await pres.req('/gestion/socios');
  assert.match(lista.text, /1 solicitud pendiente/);
  const id = db.get("SELECT id FROM socios WHERE email='lucia@example.com'").id;
  await pres.req(`/gestion/socios/${id}/aprobar`, { method: 'POST', form: {} });
  const ficha = await pres.req(`/gestion/socios/${id}`);
  assert.match(ficha.text, /Alta registrada con el número de socio 63/);

  assert.equal((await nuevo.login('lucia@example.com', 'clave-segura')).location, '/salidas');
  const cuota = await nuevo.req('/cuota');
  assert.match(cuota.text, /Abonada/);
  assert.match(cuota.text, /Tarjeta/);
});

test('guardar y reutilizar la tarjeta de prueba en pagos de cuotas', async () => {
  const c = cliente();
  await c.login('socioa@example.com');
  const socio = db.get("SELECT id FROM socios WHERE email='socioa@example.com'");
  db.run("INSERT INTO cuotas (socio_id, anio, importe, estado) VALUES (?, 2031, 30, 'PENDIENTE')", socio.id);
  db.run("INSERT INTO cuotas (socio_id, anio, importe, estado) VALUES (?, 2032, 30, 'PENDIENTE')", socio.id);
  const pago = await c.req('/cuota/pago', { method: 'POST', form: {
    anio: '2031', titular: 'SOCIO A', numero: '4242424242424242', caducidad: '12/30', cvc: '123', guardar_tarjeta: '1',
  } });
  assert.equal(pago.location, '/cuota/pago/confirmacion');
  assert.match((await c.req('/cuota?anio=2031')).text, /•••• •••• •••• 4242/);
  assert.match((await c.req('/cuota/pago?anio=2032')).text, /Pagar con tarjeta guardada/);
  assert.equal((await c.req('/cuota/pago', { method: 'POST', form: { anio: '2032', usar_guardada: '1' } })).location, '/cuota/pago/confirmacion');
  assert.equal(db.get('SELECT estado FROM cuotas WHERE socio_id=? AND anio=2032', socio.id).estado, 'PAGADA');
});

test('desapuntarse está disponible dentro de las 24 horas anteriores', async (t) => {
  const limite = Date.parse('2026-11-21T08:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: limite });
  const a = cliente();
  await a.login('socioa@example.com');
  const salida = db.get("SELECT id FROM salidas WHERE fecha='2026-11-22'");
  const detalle = `/salidas/${salida.id}`;
  const accion = `${detalle}/desapuntarme`;
  const inscripciones = () => db.get('SELECT COUNT(*) AS total FROM inscripciones WHERE salida_id=?', salida.id).total;
  const totalInicial = inscripciones();
  t.mock.timers.setTime(limite + 60 * 60 * 1000);
  for (const pagina of ['/salidas', detalle]) {
    const { text } = await a.req(pagina);
    assert.match(text, /<div class="[^"]*inscripcion-acciones">\s*<[^>]+>Apuntado<\/[^>]+>\s*<button class="btn btn-danger"[^>]*>Cancelar<\/button>/);
    assert.ok(text.includes(`data-inscripcion-url="${accion}"`));
  }
  const cancelada = await a.req(accion, { method: 'POST', form: { volver: 'listado', socio_id: 3 } });
  assert.equal(cancelada.location, '/salidas');
  assert.match((await a.req('/salidas')).text, /Has cancelado tu inscripción/);
  assert.equal(inscripciones(), totalInicial - 1);
  assert.equal(db.get('SELECT socio_id FROM inscripciones WHERE salida_id=?', salida.id).socio_id, 3);
  assert.equal((await a.req(accion, { method: 'POST', form: {} })).location, detalle);
  assert.equal(inscripciones(), totalInicial - 1);
});

test('una salida pasada impide apuntarse y cancelar con la fecha de prueba', async () => {
  const salida = db.get("SELECT id FROM salidas WHERE fecha='2026-11-22'").id;
  const detalle = `/salidas/${salida}`;
  const inscrito = cliente();
  await inscrito.login('sociob@example.com');
  await inscrito.req(`${detalle}/fecha-prueba`, { method: 'POST', form: { modo: 'despues' } });
  assert.doesNotMatch((await inscrito.req(detalle)).text, /data-inscripcion-url="[^"]+\/desapuntarme"/);
  await inscrito.req(`${detalle}/desapuntarme`, { method: 'POST', form: {} });
  assert.match((await inscrito.req(detalle)).text, /Esta salida ya ha tenido lugar/);

  const nuevo = cliente();
  await nuevo.login('socioc@example.com');
  await nuevo.req(`${detalle}/fecha-prueba`, { method: 'POST', form: { modo: 'despues' } });
  assert.match((await nuevo.req(detalle)).text, /Salida realizada/);
  await nuevo.req(`${detalle}/apuntarme`, { method: 'POST', form: {} });
  assert.match((await nuevo.req(detalle)).text, /Esta salida ya ha tenido lugar/);
});

test('socio: apuntarse, declarar con foto y la directiva valida (puntos y clasificación)', async (t) => {
  let hora = '08:59';
  t.mock.method(dates, 'nowTime', () => hora);
  const ej = cliente();
  await ej.login('socio@example.com');
  const s15 = db.get("SELECT id FROM salidas WHERE fecha='2026-11-15'").id;
  await ej.req(`/salidas/${s15}/fecha-prueba`, { method: 'POST', form: { modo: 'antes' } });
  assert.equal((await ej.req(`/salidas/${s15}/apuntarme`, { method: 'POST', form: {} })).location, `/salidas/${s15}/inscripcion`);
  assert.match((await ej.req(`/salidas/${s15}/inscripcion`)).text, /Inscripción registrada/);

  // "Probar fechas": antes del domingo no se puede declarar
  await ej.req(`/salidas/${s15}/fecha-prueba`, { method: 'POST', form: { modo: 'antes', volver: `/salidas/${s15}` } });
  assert.match((await ej.req(`/salidas/${s15}`)).text, /Disponible el domingo/);
  await ej.req(`/salidas/${s15}/fecha-prueba`, { method: 'POST', form: { modo: 'domingo', volver: `/salidas/${s15}` } });
  const antes = await ej.req(`/salidas/${s15}/declarar`);
  assert.match(antes.text, /Disponible el domingo a las 09:00/);
  assert.doesNotMatch(antes.text, /type="submit">Enviar declaración/);
  const prematura = await ej.req(`/salidas/${s15}/declarar`, { method: 'POST', form: {} });
  assert.equal(prematura.location, `/salidas/${s15}/declarar`);
  const socio = db.get("SELECT id FROM socios WHERE email='socio@example.com'");
  assert.ok(!db.get('SELECT id FROM participaciones WHERE salida_id=? AND socio_id=?', s15, socio.id));
  hora = '09:00';
  assert.match((await ej.req(`/salidas/${s15}`)).text, /Declarar asistencia/);

  const fd = new FormData();
  fd.append('evidencia', new Blob([fs.readFileSync(path.join(__dirname, '../seed-assets/foto-socio-a.jpg'))], { type: 'image/jpeg' }), 'mi-foto.jpg');
  const dec = await ej.req(`/salidas/${s15}/declarar`, { method: 'POST', body: fd });
  assert.equal(dec.location, `/salidas/${s15}/participacion`);
  const part = await ej.req(`/salidas/${s15}/participacion`);
  assert.match(part.text, /Pendiente de validación/);
  assert.match(part.text, /mi-foto\.jpg/);
  const otra = await ej.req(`/salidas/${s15}/declarar`);
  assert.equal(otra.location, `/salidas/${s15}/participacion`);

  // La foto solo la ve el propio socio o la directiva
  const archivo = db.get('SELECT evidencia_archivo FROM participaciones WHERE salida_id=? AND socio_id=1', s15).evidencia_archivo;
  const a = cliente(); await a.login('socioa@example.com');
  assert.equal((await a.req(`/evidencias/${archivo}`)).status, 403);
  assert.equal((await ej.req(`/evidencias/${archivo}`)).status, 200);

  await ej.gestion('socio@example.com');
  const lista = await ej.req(`/gestion/participacion?salida=${s15}`);
  assert.match(lista.text, /Socio de ejemplo C/);
  await ej.req(`/gestion/participacion/${s15}/socio/1/confirmar`, { method: 'POST', form: { volver: 'lista' } });
  await ej.req(`/gestion/participacion/${s15}/socio/4/confirmar`, { method: 'POST', form: { volver: 'lista' } });
  const ranking = await ej.req('/clasificacion');
  assert.match(ranking.text, /Socio de ejemplo C<\/td>|Socio de ejemplo C/);
  const p = db.get('SELECT puntos_asignados, estado_validacion FROM participaciones WHERE salida_id=? AND socio_id=4', s15);
  assert.deepEqual({ ...p }, { puntos_asignados: 3, estado_validacion: 'APROBADA' });
});

test('permisos: socio sin cargo no entra en gestión y la tesorera solo ve sus funciones', async () => {
  const a = cliente();
  await a.login('socioa@example.com');
  assert.doesNotMatch((await a.req('/salidas')).text, /Ir a gestión/);
  assert.equal((await a.gestion('socioa@example.com')).location, '/gestion/sin-permisos');
  assert.equal((await a.req('/gestion/socios')).location, '/gestion/acceso?next=%2Fgestion%2Fsocios');

  const el = cliente();
  await el.login('elena@example.com');
  assert.equal((await el.gestion('elena@example.com', 'mala')).status, 400);
  await el.gestion('elena@example.com');
  const cuotas = await el.req('/gestion/cuotas');
  assert.equal(cuotas.status, 200);
  assert.doesNotMatch(cuotas.text, /href="\/gestion\/salidas"/);
  assert.equal((await el.req('/gestion/salidas')).status, 403);

  // Otra cuenta no puede verificar la sesión de un socio distinto
  const c = cliente();
  await c.login('socioc@example.com');
  assert.match((await c.gestion('socio@example.com')).text, /misma cuenta/);
});

test('gestión: crear ruta, publicar salida con 14 días y registrar el pago de una cuota', async (t) => {
  t.mock.method(dates, 'today', () => '2026-12-13');
  t.mock.method(dates, 'now', () => '2026-12-13 12:00');
  const g = cliente();
  await g.login('socio@example.com');
  await g.gestion('socio@example.com');
  const ruta = await g.req('/gestion/rutas', { method: 'POST', form: { nombre: 'Vega del Guadalquivir', kilometros: '51,5', recorrido: 'Brenes → Tocina → Brenes', puntos_intermedios: 'Tocina', vuelta_a: 'Por la vega', vuelta_b: 'Por Cantillana' } });
  assert.match(ruta.location, /^\/gestion\/salidas\?ruta=\d+$/);
  const rutaId = ruta.location.split('=')[1];
  const corta = await g.req('/gestion/salidas', { method: 'POST', form: { fecha: '26/12/2026', hora: '09:00', tipo: 'SEMANAL', ruta_id: rutaId } });
  assert.equal(corta.status, 400);
  assert.match(corta.text, /14 días de antelación/);
  const pub = await g.req('/gestion/salidas', { method: 'POST', form: { fecha: '27/12/2026', hora: '09:00', tipo: 'SEMANAL', ruta_id: rutaId } });
  assert.match(pub.location, /\/publicada$/);
  assert.match((await g.req(pub.location)).text, /Vega del Guadalquivir/);
  assert.ok(db.get("SELECT COUNT(*) n FROM comunicaciones WHERE canal='WHATSAPP'").n >= 1);

  const cuota = db.get("SELECT c.id FROM cuotas c JOIN socios s ON s.id=c.socio_id WHERE s.email='sociob@example.com' AND c.anio=2026");
  if (cuota) {
    await g.req(`/gestion/cuotas/${cuota.id}/pago`, { method: 'POST', form: { fecha: '12/11/2026', forma: 'EFECTIVO' } });
    const fila = db.get('SELECT estado, forma_pago FROM cuotas WHERE id=?', cuota.id);
    assert.equal(fila.estado, 'PAGADA');
    assert.equal(fila.forma_pago, 'EFECTIVO');
  }
  const csv = await g.req('/gestion/cuotas/informe.csv?anio=2026');
  assert.match(csv.text, /Total recaudado/);
});

test('equipación: confirmar pedido con descuento', async () => {
  const ej = cliente();
  await ej.login('socio@example.com');
  const r = await ej.req('/equipacion/pedido', { method: 'POST', form: {} });
  assert.match(r.location, /^\/equipacion\/pedidos\/\d+$/);
  const p = await ej.req(r.location);
  assert.match(p.text, /Maillot · Talla L · 1 unidad/);
  assert.match(p.text, /50,00 €/);
  assert.match(p.text, /10,00 €/);
});

test('alta directa: exige el primer pago y activa al socio con cuota pagada y comprobante', async () => {
  const g = cliente();
  await g.login('socio@example.com');
  await g.gestion('socio@example.com');
  const formulario = await g.req('/gestion/socios/nuevo');
  assert.equal(formulario.status, 200);
  assert.match(formulario.text, /name="pago_confirmado"/);
  assert.match(formulario.text, /option value="BANCO"/);
  const datos = {
    nombre: 'Alta', apellidos: 'Presencial de prueba', fecha_nacimiento: '01/01/1990',
    direccion: 'Calle de prueba, Brenes', telefono: '600111222', email: 'alta-directa@example.com',
    password: 'socio1234', password2: 'socio1234',
  };
  const sinPago = await g.req('/gestion/socios/nuevo', { method: 'POST', form: datos });
  assert.equal(sinPago.status, 400);
  assert.match(sinPago.text, /Confirma que se ha recibido el primer pago/);
  assert.ok(!db.get('SELECT id FROM socios WHERE email=?', datos.email));
  const creada = await g.req('/gestion/socios/nuevo', { method: 'POST', form: {
    ...datos, pago_confirmado: '1', fecha_pago: dates.isoToDmy(dates.today()), forma_pago: 'BANCO',
  } });
  assert.equal(creada.status, 302);
  assert.match(creada.location, /^\/gestion\/socios\/\d+$/);
  const s = db.get('SELECT id,estado FROM socios WHERE email=?', datos.email);
  assert.equal(s.estado, 'ACTIVO');
  assert.ok(db.get('SELECT numero FROM asignaciones_numero WHERE socio_id=? AND fecha_fin IS NULL', s.id));
  const cuota = db.get('SELECT id,estado,forma_pago FROM cuotas WHERE socio_id=? AND anio=?', s.id, dates.anio(dates.today()));
  assert.equal(cuota.estado, 'PAGADA');
  assert.equal(cuota.forma_pago, 'BANCO');
  assert.ok(db.get('SELECT id FROM comprobantes WHERE cuota_id=?', cuota.id));
  assert.match((await g.req(creada.location)).text, /primera cuota queda pagada/);
});

test('la directiva revisa y confirma participantes de una especial después del cierre automático', async (t) => {
  let fecha = '2026-12-06';
  t.mock.method(dates, 'today', () => fecha);
  t.mock.method(dates, 'now', () => `${fecha} 12:00`);
  t.mock.method(dates, 'nowTime', () => '12:00');
  const salidas = require('../src/services/salidas');
  const ruta = salidas.rutas().find((r) => r.nombre === 'Caminos y olivares');
  const g = cliente();
  await g.login('socio@example.com');
  await g.gestion('socio@example.com');
  const preparar = await g.req(`/gestion/salidas?ruta=${ruta.id}`);
  assert.match(preparar.text, /<div class="prep-tipo">\s*<label[^>]*>Tipo de salida<\/label>/);
  const publicar = (hora) => g.req('/gestion/salidas', { method: 'POST', form: { fecha: '20/12/2026', hora, tipo: 'ESPECIAL', ruta_id: ruta.id } });
  const publicada = await publicar('09:00');
  const vacia = await publicar('10:00');
  assert.match(publicada.location, /\/publicada$/);
  assert.match(vacia.location, /\/publicada$/);
  const url = publicada.location.replace(/publicada$/, 'participantes');
  const urlVacia = vacia.location.replace(/publicada$/, 'participantes');
  assert.ok((await g.req(publicada.location)).text.includes(`href="${url}"`));
  const id = Number(url.split('/')[3]);
  for (const email of ['socioa@example.com', 'sociob@example.com']) {
    const socio = cliente();
    await socio.login(email);
    assert.equal((await socio.req(`/salidas/${id}/apuntarme`, { method: 'POST', form: {} })).location, `/salidas/${id}/inscripcion`);
  }
  const actorId = db.get("SELECT id FROM socios WHERE email='sociob@example.com'").id;
  require('../src/services/junta').asignarCargo(actorId, 'VOCAL');
  const vocal = cliente();
  await vocal.login('sociob@example.com');
  await vocal.gestion('sociob@example.com');
  const confirmar = (participantes) => vocal.req(url, { method: 'POST', form: { participantes } });
  fecha = '2026-12-12';
  const antes = await vocal.req(url);
  assert.equal(antes.status, 200);
  assert.doesNotMatch(antes.text, /Socio de ejemplo A/);
  assert.match(antes.text, /desde el 13 dic 2026/);
  assert.doesNotMatch(antes.text, />Confirmar participantes y avisar</);
  await confirmar(2);
  assert.ok(!db.get('SELECT * FROM confirmaciones_salida WHERE salida_id=?', id));
  fecha = '2026-12-13';
  const revision = await vocal.req(url);
  assert.match(revision.text, /<td>59<\/td><td>Socio de ejemplo A<\/td>/);
  assert.match(revision.text, /Socios apuntados · 2/);
  assert.match(revision.text, />Confirmar participantes y avisar</);
  await confirmar(1);
  assert.match((await vocal.req(url)).text, /El total de inscritos ha cambiado/);
  assert.ok(!db.get('SELECT * FROM confirmaciones_salida WHERE salida_id=?', id));
  const cantidadAvisos = () => db.get("SELECT COUNT(*) n FROM comunicaciones WHERE asunto LIKE 'Participación confirmada:%'").n;
  const previos = cantidadAvisos();
  assert.equal((await confirmar(2)).location, url);
  const confirmada = db.get('SELECT * FROM confirmaciones_salida WHERE salida_id=?', id);
  assert.equal(confirmada.participantes, 2);
  assert.equal(confirmada.confirmada_por, actorId);
  assert.equal(confirmada.confirmada_en, '2026-12-13 12:00');
  const resultado = (await vocal.req(url)).text;
  assert.match(resultado, /Participantes confirmados: 2/);
  assert.match(resultado, /Responsable: Socio de ejemplo B/);
  assert.match(resultado, /Fecha y hora de confirmación: 13 dic 2026 · 12:00/);
  assert.equal(cantidadAvisos(), previos + 2);
  assert.deepEqual(db.all("SELECT destinatario FROM comunicaciones WHERE asunto LIKE 'Participación confirmada:%' ORDER BY id DESC LIMIT 2").map((r) => r.destinatario).sort(),
    ['socioa@example.com', 'sociob@example.com']);
  await confirmar(2);
  assert.equal(cantidadAvisos(), previos + 2);
  const sinPermiso = cliente();
  await sinPermiso.login('elena@example.com');
  await sinPermiso.gestion('elena@example.com');
  assert.equal((await sinPermiso.req(url, { method: 'POST', form: { participantes: 2 } })).status, 403);

  const sinInscritos = (await vocal.req(urlVacia)).text;
  assert.match(sinInscritos, /No hay socios apuntados/);
  assert.match(sinInscritos, />Cancelar salida</);
  const cancelar = await vocal.req(urlVacia.replace(/participantes$/, 'cancelar'), { method: 'POST', form: { volver: 'participantes' } });
  assert.equal(cancelar.location, urlVacia);
  assert.match((await vocal.req(urlVacia)).text, /La salida está cancelada/);
  fecha = '2026-12-21';
  assert.ok((await vocal.req('/gestion/salidas')).text.includes(`href="${url}"`));
});
