'use strict';
// Pruebas de las reglas de negocio (RQNF-012: módulos probables de forma independiente).
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-reglas-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db/database');
const dates = require('../src/lib/dates');
const fmt = require('../src/lib/format');

db.open(':memory:');
const seed = require('../src/db/seed');
seed.seed();
const participacion = require('../src/services/participacion');
const salidas = require('../src/services/salidas');
const socios = require('../src/services/socios');
const cuotas = require('../src/services/cuotas');
const equipacion = require('../src/services/equipacion');
const junta = require('../src/services/junta');
const { ReglaError } = require('../src/lib/errors');

test('baremo de pruebas sociales (REGN-012)', () => {
  assert.equal(participacion.baremo(1), 120);
  assert.equal(participacion.baremo(2), 105);
  assert.equal(participacion.baremo(3), 90);
  assert.equal(participacion.baremo(4), 85);
  assert.equal(participacion.baremo(20), 5);
  assert.equal(participacion.baremo(35), 5);
});

test('clasificación por tiempos con empates', () => {
  const r = participacion.clasificarTiempos([
    { socio_id: 1, tiempo_segundos: 1900 }, { socio_id: 2, tiempo_segundos: 1800 },
    { socio_id: 3, tiempo_segundos: 1800 }, { socio_id: 4, tiempo_segundos: null },
  ]);
  assert.deepEqual(r.map((f) => [f.socio_id, f.posicion, f.puntos]), [[2, 1, 120], [3, 1, 120], [1, 3, 90], [4, null, null]]);
});

test('periodos de clasificación (REGN-013)', () => {
  assert.equal(dates.periodoDe('2026-06-30').clave, '2026-1');
  assert.equal(dates.periodoDe('2026-07-01').clave, '2026-2');
  assert.equal(dates.etiquetaPeriodo(dates.periodoDe('2026-11-15')), 'del 1 jul al 31 dic 2026');
});

test('formatos de fecha, euros y tiempos', () => {
  assert.equal(dates.corta('2026-11-15'), '15 nov 2026');
  assert.equal(dates.larga('2026-11-15'), 'Domingo, 15 de noviembre de 2026');
  assert.equal(dates.parseFecha('15/11/2026'), '2026-11-15');
  assert.equal(dates.parseFecha('31/02/2026'), null);
  assert.equal(dates.edad('1985-04-24', '2026-11-20'), 41);
  assert.equal(fmt.euros(30), '30,00 €');
  assert.equal(fmt.hmsASegundos('00:30:48'), 1848);
  assert.equal(fmt.segundosAHms(1848), '00:30:48');
});

test('clasificación del semestre a partir de las participaciones validadas', () => {
  const filas = participacion.clasificacion(dates.periodoPorClave('2026-2'));
  assert.equal(filas.length, 23);
  assert.deepEqual(filas.slice(0, 3).map((f) => [`${f.nombre} ${f.apellidos}`, f.puntos, f.puesto]), [
    ['Socio de ejemplo A', 24, 1], ['Socio de ejemplo B', 18, 2], ['Socio de ejemplo C', 12, 3],
  ]);
  const cuotasPrueba = cuotas.listarPorAnio(2026).filter((c) => c.email === null);
  assert.equal(cuotasPrueba.length, 20);
  assert.deepEqual(new Set(filas.slice(3).map((f) => f.socio_id)), new Set(cuotasPrueba.map((c) => c.socio_id)));
  assert.deepEqual(new Set(filas.slice(3).map((f) => f.puntos)), new Set([3, 6, 9]));
});

test('antelación de 14 días y opciones de vuelta en salidas semanales (REGN-007, REGN-008)', () => {
  const hoy = '2026-11-20';
  const ruta = salidas.rutas().find((r) => r.nombre === 'Caminos y olivares');
  assert.throws(() => salidas.publicar({ fecha: '27/11/2026', hora: '09:00', tipo: 'SEMANAL', ruta_id: ruta.id }, 1, hoy),
    (e) => e instanceof ReglaError && /14 días/.test(e.errores.fecha));
  const mel = salidas.rutas().find((r) => r.nombre === 'Melonares');
  assert.throws(() => salidas.publicar({ fecha: '20/12/2026', hora: '09:00', tipo: 'SEMANAL', ruta_id: mel.id }, 1, hoy),
    (e) => /vuelta A y B/.test(e.errores.ruta_id));
  const id = salidas.publicar({ fecha: '06/12/2026', hora: '09:00', tipo: 'SEMANAL', ruta_id: ruta.id }, 1, hoy);
  assert.equal(salidas.obtener(id).fecha_publicacion, hoy);
});

test('el nombre de ruta es único (CU-001)', () => {
  assert.throws(() => salidas.crearRuta({ nombre: 'caminos y olivares', kilometros: '40', recorrido: 'x' }), ReglaError);
});

test('las salidas de prueba se cargan una sola vez y conservan sus cambios', () => {
  seed.cargarSalidasPrueba();
  const calendario = salidas.calendario({ hoy: '2026-12-19' });
  const reyes = calendario.find((s) => s.ruta_nombre === 'Ruta de Reyes (prueba)');
  const vega = calendario.find((s) => s.ruta_nombre === 'Caminos de la Vega (prueba)');
  const especial = calendario.find((s) => s.ruta_nombre === 'Especial de invierno (prueba)');
  assert.equal(especial.tipo, 'ESPECIAL');
  assert.equal(especial.num_inscritos, 2);
  assert.equal(reyes.fecha, '2027-01-06');
  assert.equal(vega.fecha, '2027-01-17');
  assert.equal(vega.hora, '09:00');
  assert.equal(vega.estado, 'PUBLICADA');
  const inscritos = salidas.inscritos(vega.id);
  assert.deepEqual(inscritos.map((s) => `${s.nombre} ${s.apellidos}`), ['Juan Manuel Canseco Abato', 'Andrés Espino Suárez']);

  db.run("UPDATE salidas SET estado='CANCELADA' WHERE id=?", reyes.id);
  db.run('DELETE FROM inscripciones WHERE salida_id=? AND socio_id=?', vega.id, inscritos[0].socio_id);
  seed.cargarSalidasPrueba();
  const filas = salidas.listarGestion().filter((s) => [reyes.ruta_nombre, vega.ruta_nombre].includes(s.ruta_nombre));
  assert.deepEqual(filas.map((s) => [s.id, s.estado]), [[vega.id, 'PUBLICADA'], [reyes.id, 'CANCELADA']]);
  assert.deepEqual(salidas.inscritos(vega.id), inscritos.slice(1));
});

test('plazo de consulta de salidas especiales (REGN-009)', () => {
  const s = { tipo: 'ESPECIAL', fecha: '2026-12-20' };
  assert.equal(salidas.plazoConsulta(s, '2026-12-05').abierto, false);
  assert.equal(salidas.plazoConsulta(s, '2026-12-06').abierto, true);
  assert.equal(salidas.plazoConsulta(s, '2026-12-13').abierto, false);
});

test('una sola declaración por socio y salida (REGN-010)', () => {
  const s15 = salidas.calendario({ hoy: '2026-11-20' }).find((s) => s.fecha === '2026-11-15');
  const a = socios.porEmail('socioa@example.com');
  assert.throws(() => participacion.declarar(s15.id, a.id, { hoy: '2026-11-20' }), /No puedes enviarla otra vez/);
  const c = socios.porEmail('socioc@example.com');
  participacion.declarar(s15.id, c.id, { hoy: '2026-11-20' });
  assert.equal(participacion.deSocio(s15.id, c.id).estado_validacion, 'PENDIENTE');
});

test('la declaración se habilita desde la fecha y hora exactas de inicio', () => {
  const s29 = salidas.calendario({ hoy: '2026-11-20' }).find((s) => s.fecha === '2026-11-29');
  db.run("UPDATE salidas SET hora='09:00' WHERE id=?", s29.id);
  s29.hora = '09:00';
  const b = socios.porEmail('sociob@example.com');
  salidas.inscribir(s29.id, b.id, { hoy: '2026-11-20' });
  assert.throws(() => participacion.declarar(s29.id, b.id, { hoy: '2026-11-28', hora: '23:59' }), /a las 09:00/);
  assert.equal(participacion.estadoDeclaracion(s29, b.id, '2026-11-29', '08:59').estado, 'ANTES');
  assert.throws(() => participacion.declarar(s29.id, b.id, { hoy: '2026-11-29', hora: '08:59' }), /a las 09:00/);
  assert.ok(!participacion.deSocio(s29.id, b.id));
  assert.equal(participacion.estadoDeclaracion(s29, b.id, '2026-11-29', '09:00').estado, 'DISPONIBLE');
  participacion.declarar(s29.id, b.id, { hoy: '2026-11-29', hora: '09:00' });
  const p = participacion.deSocio(s29.id, b.id);
  assert.equal(p.fecha_declaracion, '2026-11-29 09:00');
  assert.equal(p.estado_validacion, 'PENDIENTE');
  assert.equal(p.puntos_asignados, null);
  assert.throws(() => participacion.declarar(s29.id, b.id, { hoy: '2026-11-29', hora: '10:00' }), /No puedes enviarla otra vez/);
});

test('la disponibilidad considera días posteriores y mantiene bloqueadas las salidas canceladas', () => {
  const s29 = salidas.calendario({ hoy: '2026-11-20' }).find((s) => s.fecha === '2026-11-29');
  const c = socios.porEmail('socioc@example.com');
  db.run("INSERT OR IGNORE INTO inscripciones (salida_id,socio_id,origen,fecha) VALUES (?,?,'APP',?)", s29.id, c.id, '2026-11-20');
  assert.equal(participacion.estadoDeclaracion(s29, c.id, '2026-11-30', '00:00').estado, 'DISPONIBLE');
  assert.equal(participacion.estadoDeclaracion({ ...s29, estado: 'CANCELADA' }, c.id, '2026-11-30', '00:00').estado, 'CANCELADA');
});

test('números de socio únicos y reingreso con número nuevo (REGN-003, REGN-004)', () => {
  const b = socios.porEmail('sociob@example.com');
  socios.darDeBaja(b.id, '2026-11-20');
  assert.equal(socios.obtener(b.id).numero, null);
  const n = socios.reingresar(b.id, '2026-11-21');
  assert.equal(n, 63);
  assert.deepEqual(socios.historialAltas(b.id).map((h) => h.numero), [63, 60]);
});

test('descuento de equipación según cuotas pagadas (REGN-014)', () => {
  const ej = socios.porEmail('socio@example.com');
  const maillot = equipacion.articulos().find((x) => x.nombre === 'Maillot');
  const culote = equipacion.articulos().find((x) => x.nombre === 'Culote');
  const c = equipacion.calcular(ej.id, [{ articulo_id: maillot.id, talla: 'L', cantidad: 1 }, { articulo_id: culote.id, talla: 'M', cantidad: 1 }], '2026-11-20');
  assert.equal(c.importe, 50);
  assert.equal(c.descuento, 10);
  assert.equal(c.tipo, 'COMPLETO');
  const el = socios.porEmail('elena@example.com');
  assert.equal(equipacion.tipoDescuento(el.id, '2026-11-20'), 'REDUCIDO');
});

test('registrar el pago emite un comprobante (RQF-007)', () => {
  const c = cuotas.listarPorAnio(2026).find((x) => x.estado === 'PENDIENTE');
  const r = cuotas.registrarPago(c.id, { fecha: '12/11/2026', forma: 'EFECTIVO' }, 1);
  assert.equal(r.estado, 'PAGADA');
  assert.ok(r.comprobante_id);
  assert.throws(() => cuotas.registrarPago(c.id, { fecha: '12/11/2026', forma: 'EFECTIVO' }, 1), /ya está registrada/);
});

test('la junta debe tener presidente, secretario y tesorero (REGN-005)', () => {
  const el = socios.porEmail('elena@example.com');
  assert.throws(() => junta.asignarCargo(el.id, null), /tesorero/);
  assert.deepEqual(junta.permisos(el.id), ['socios', 'cuotas']);
  const a = socios.porEmail('socioa@example.com');
  assert.deepEqual(junta.permisos(a.id), []);
});

test('guardar el resultado de una prueba social asigna puntos y actualiza la clasificación', () => {
  const mel = salidas.pruebasSociales().find((p) => p.ruta_nombre === 'Melonares');
  const filas = participacion.resultadosPrueba(mel.id);
  const tiempos = Object.fromEntries(filas.filter((f) => f.tiempo_segundos).map((f) => [f.socio_id, f.tiempo_segundos]));
  assert.equal(participacion.guardarResultados(mel.id, tiempos, 1), 3);
  const a = socios.porEmail('socioa@example.com');
  const fila = participacion.clasificacion(dates.periodoPorClave('2026-2')).find((f) => f.socio_id === a.id);
  assert.equal(fila.puntos, 24 + 105);
});

const datosAlta = (email) => ({
  nombre: 'Nuevo', apellidos: 'Socio de prueba', fecha_nacimiento: '01/01/1990',
  direccion: 'Calle de prueba, Brenes', telefono: '600111222', email,
  password: 'socio1234', password2: 'socio1234',
});

test('el alta directa sin pago no crea socio, cuota ni número', () => {
  const numero = socios.siguienteNumero();
  const datos = datosAlta('alta-sin-pago@example.com');
  assert.throws(() => socios.crearDirecto(datos, 1, '2026-12-12'),
    (e) => e instanceof ReglaError && Boolean(e.errores.pago_confirmado));
  assert.ok(!socios.porEmail(datos.email));
  assert.equal(socios.siguienteNumero(), numero);
  assert.throws(() => socios.crearDirecto({ ...datos, pago_confirmado: '1', fecha_pago: '13/12/2026', forma_pago: 'BANCO' }, 1, '2026-12-12'),
    (e) => e instanceof ReglaError && Boolean(e.errores.fecha_pago));
  assert.throws(() => socios.crearDirecto({ ...datos, pago_confirmado: '1', fecha_pago: '12/12/2026', forma_pago: 'OTRA' }, 1, '2026-12-12'),
    (e) => e instanceof ReglaError && Boolean(e.errores.forma_pago));
  assert.ok(!socios.porEmail(datos.email));
  assert.equal(socios.siguienteNumero(), numero);
});

test('el alta inicial registra banco o efectivo, número y comprobante también fuera del plazo de renovación', () => {
  for (const forma of ['BANCO', 'EFECTIVO']) {
    const datos = { ...datosAlta(`alta-${forma.toLowerCase()}@example.com`), pago_confirmado: '1', fecha_pago: '12/12/2026', forma_pago: forma };
    const { id, numero } = socios.crearDirecto(datos, 1, '2026-12-12');
    assert.equal(socios.obtener(id).estado, 'ACTIVO');
    assert.equal(socios.obtener(id).numero, numero);
    const cuota = cuotas.deSocioAnio(id, 2026);
    assert.equal(cuota.estado, 'PAGADA');
    assert.equal(cuota.fecha_pago, '2026-12-12');
    assert.equal(cuota.forma_pago, forma);
    assert.ok(cuota.comprobante_id);
  }
});

test('una solicitud sin primer pago no se activa al aprobarla', () => {
  const id = socios.crearSolicitud(datosAlta('solicitud-sin-pago@example.com'), null);
  const numero = socios.siguienteNumero();
  assert.throws(() => socios.aprobarSolicitud(id, 1, '2026-12-12'), /primer pago/);
  assert.equal(socios.obtener(id).estado, 'PENDIENTE');
  assert.equal(socios.obtener(id).numero, null);
  assert.equal(socios.historialAltas(id).length, 0);
  assert.equal(cuotas.deSocio(id).length, 0);
  assert.equal(socios.siguienteNumero(), numero);
});

test('un socio existente sigue activo con la renovación pendiente', () => {
  const s = socios.porEmail('alta-banco@example.com');
  cuotas.generarCuotasAnio(2027);
  assert.equal(cuotas.deSocioAnio(s.id, 2027).estado, 'PENDIENTE');
  assert.equal(socios.obtener(s.id).estado, 'ACTIVO');
});

test('salida especial: cierre por fecha y confirmación de la directiva con avisos sin duplicados', () => {
  const ruta = salidas.rutas().find((r) => r.nombre === 'Caminos y olivares');
  const id = salidas.publicar({ fecha: '20/12/2026', hora: '09:00', tipo: 'ESPECIAL', ruta_id: ruta.id }, 1, '2026-12-01');
  for (const email of ['socioa@example.com', 'sociob@example.com']) {
    salidas.inscribir(id, socios.porEmail(email).id, { hoy: '2026-12-06' });
  }
  assert.throws(() => salidas.confirmarParticipantes(id, 1, '2026-12-12'), /desde el 13 dic 2026/);
  assert.equal(salidas.obtener(id).consulta_confirmada_en, null);
  assert.throws(() => salidas.inscribir(id, socios.porEmail('socioc@example.com').id, { hoy: '2026-12-13' }), /plazo/);
  const cantidadAvisos = () => db.get("SELECT COUNT(*) n FROM comunicaciones WHERE asunto LIKE 'Participación confirmada:%'").n;
  const antes = cantidadAvisos();
  assert.deepEqual(salidas.confirmarParticipantes(id, 1, '2026-12-13'), { participantes: 2, nueva: true });
  const s = salidas.obtener(id);
  assert.equal(s.participantes_confirmados, 2);
  assert.equal(s.consulta_confirmada_por, 1);
  assert.match(s.consulta_confirmada_en, /^2026-12-13 /);
  assert.equal(cantidadAvisos(), antes + 2);
  assert.deepEqual(salidas.confirmarParticipantes(id, 1, '2026-12-13'), { participantes: 2, nueva: false });
  assert.equal(cantidadAvisos(), antes + 2);
  const otro = socios.porEmail('socioc@example.com').id;
  assert.throws(() => salidas.inscribir(id, otro, { origen: 'MANUAL', hoy: '2026-12-13' }), /plazo de inscripción está cerrado/);
  assert.equal(salidas.plazoConsulta({ ...s, fecha: '2026-12-27' }, '2026-12-13').abierto, false);
});

test('confirmar participantes solo admite especiales con inscritos y no canceladas', () => {
  const ruta = salidas.rutas().find((r) => r.nombre === 'Caminos y olivares');
  const semanal = salidas.publicar({ fecha: '20/12/2026', hora: '09:00', tipo: 'SEMANAL', ruta_id: ruta.id }, 1, '2026-12-01');
  assert.equal(salidas.plazoConsulta(salidas.obtener(semanal), '2026-12-19').abierto, true);
  assert.throws(() => salidas.confirmarParticipantes(semanal, 1, '2026-12-13'), /salida especial/);
  const especial = salidas.publicar({ fecha: '21/12/2026', hora: '09:00', tipo: 'ESPECIAL', ruta_id: ruta.id }, 1, '2026-12-01');
  assert.throws(() => salidas.confirmarParticipantes(especial, 1, '2026-12-14'), /No hay socios apuntados/);
  db.run("UPDATE salidas SET estado='CANCELADA' WHERE id=?", especial);
  assert.throws(() => salidas.confirmarParticipantes(especial, 1, '2026-12-14'), /cancelada/);
  assert.equal(db.get('SELECT COUNT(*) n FROM confirmaciones_salida WHERE salida_id IN (?,?)', semanal, especial).n, 0);
});
