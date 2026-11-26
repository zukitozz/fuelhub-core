#!/usr/bin/env node
// scripts/diagnostico-cierres-dia.mjs
//
// SOLO LECTURA. Diagnostica el descuadre entre `cierres_dia.total` y la suma
// de los `cierres_turno` de una fecha de negocio (reporte del 2026-11-26
// sobre la fecha 2026-11-25). Para cada cierre de día muestra:
//   - lo que `fuelhub-local` mandó (payload_original: total y cierresTurnoIds)
//   - los turnos realmente vinculados y su suma
//   - TODOS los turnos de esa fecha (cualquier estado), vinculados o no, con
//     recibido_en para ver si llegaron antes o después del cierre de día
//
// Uso:
//   node scripts/diagnostico-cierres-dia.mjs --grupo nonato --env prod --fecha 2026-11-25
//   node scripts/diagnostico-cierres-dia.mjs --grupo nonato --env prod --fecha 2026-11-25 --estacion CHANCAYLLO

import { ExecuteStatementCommand, RDSDataClient } from '@aws-sdk/client-rds-data';
import { conReintentoSiResuming } from './aurora-retry.mjs';
import { resolverConexionAuroraDataApi } from './resolver-outputs-datastack.mjs';

const REGION = 'us-east-2';

function leerArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--grupo') args.grupo = argv[++i];
    else if (argv[i] === '--env') args.env = argv[++i];
    else if (argv[i] === '--estacion') args.estacion = argv[++i];
    else if (argv[i] === '--fecha') args.fecha = argv[++i];
  }
  if (!args.grupo || !args.env || !args.fecha || !/^\d{4}-\d{2}-\d{2}$/.test(args.fecha)) {
    throw new Error('Uso: node scripts/diagnostico-cierres-dia.mjs --grupo <grupoId> --env <dev|prod> --fecha YYYY-MM-DD [--estacion <CODIGO>]');
  }
  if (args.env !== 'dev' && args.env !== 'prod') throw new Error('--env debe ser dev o prod.');
  return args;
}

const r2 = (n) => Math.round(n * 100) / 100;
const soles = (n) => `S/ ${r2(n).toFixed(2)}`;

async function main() {
  const { grupo, env, estacion, fecha } = leerArgs(process.argv.slice(2));
  const conexion = await resolverConexionAuroraDataApi(grupo, env, REGION);
  const rds = new RDSDataClient({ region: REGION });
  const { resourceArn, secretArn, database } = conexion;

  const consultar = async (sql, parameters) => {
    const res = await conReintentoSiResuming(() =>
      rds.send(new ExecuteStatementCommand({ resourceArn, secretArn, database, sql, parameters, formatRecordsAs: 'JSON' }))
    );
    return res.formattedRecords ? JSON.parse(res.formattedRecords) : [];
  };

  const params = [{ name: 'fecha', value: { stringValue: fecha } }];
  let filtroEstacion = '';
  if (estacion) {
    filtroEstacion = 'AND e.codigo = :estacion';
    params.push({ name: 'estacion', value: { stringValue: estacion } });
  }

  const dias = await consultar(
    `SELECT cd.id, e.codigo AS estacion, cd.estado, cd.total, cd.recibido_en, cd.cliente_origen,
            cd.payload_original::text AS payload
     FROM cierres_dia cd JOIN estaciones e ON e.id = cd.estacion_id
     WHERE cd.fecha_negocio = CAST(:fecha AS date) ${filtroEstacion}
     ORDER BY e.codigo, cd.recibido_en`,
    params
  );
  const turnos = await consultar(
    `SELECT ct.id, e.codigo AS estacion, ct.turno, ct.isla, ct.estado, ct.total, ct.cierre_dia_id,
            ct.recibido_en, ct.cliente_origen, u.usuario AS empleado
     FROM cierres_turno ct JOIN estaciones e ON e.id = ct.estacion_id
     LEFT JOIN usuarios u ON u.id = ct.usuario_id
     WHERE ct.fecha_negocio = CAST(:fecha AS date) ${filtroEstacion}
     ORDER BY e.codigo, ct.recibido_en`,
    params
  );

  const estaciones = [...new Set([...dias.map((d) => d.estacion), ...turnos.map((t) => t.estacion)])].sort();
  console.log(`Diagnóstico ${grupo}/${env} fecha ${fecha} -- ${estaciones.length} estación(es)\n`);

  for (const est of estaciones) {
    const diasEst = dias.filter((d) => d.estacion === est);
    const turnosEst = turnos.filter((t) => t.estacion === est);
    console.log(`=== ${est} ===`);
    console.log(`cierres de día: ${diasEst.length} | turnos (todos los estados): ${turnosEst.length}`);

    for (const dia of diasEst) {
      let enviados = [];
      let totalEnviado;
      try {
        const payload = JSON.parse(dia.payload ?? '{}');
        enviados = Array.isArray(payload.cierresTurnoIds) ? payload.cierresTurnoIds : [];
        totalEnviado = payload.total;
      } catch {
        /* payload ilegible: se reporta abajo como "(no legible)" */
      }

      const vinculados = turnosEst.filter((t) => t.cierre_dia_id === dia.id);
      const vinculadosActivos = vinculados.filter((t) => t.estado === 'ACTIVO');
      const sumaVinc = vinculadosActivos.reduce((a, t) => a + Number(t.total), 0);

      console.log(`\n  Cierre de día ${dia.id} [${dia.estado}] recibido ${dia.recibido_en} por ${dia.cliente_origen}`);
      console.log(`    total en BD: ${soles(Number(dia.total))} | total en payload original: ${totalEnviado === undefined ? '(no legible)' : soles(Number(totalEnviado))}`);
      console.log(`    cierresTurnoIds enviados por fuelhub-local: ${enviados.length}`);
      console.log(`    turnos vinculados ACTIVOS: ${vinculadosActivos.length}, suma ${soles(sumaVinc)} -> diferencia vs total: ${soles(Number(dia.total) - sumaVinc)}`);
      const enviadosNoVinculados = enviados.filter((id) => !vinculados.some((t) => t.id === id));
      if (enviadosNoVinculados.length) console.log(`    !! ids enviados que NO quedaron vinculados a este cierre: ${enviadosNoVinculados.join(', ')}`);
    }

    const sinVincular = turnosEst.filter((t) => t.cierre_dia_id === null);
    const totalActivosTodos = turnosEst.filter((t) => t.estado === 'ACTIVO').reduce((a, t) => a + Number(t.total), 0);
    console.log(`\n  Turnos de la fecha (vinculados y no), suma ACTIVOS = ${soles(totalActivosTodos)}:`);
    for (const t of turnosEst) {
      const momento =
        diasEst.length > 0
          ? new Date(t.recibido_en) <= new Date(diasEst[0].recibido_en)
            ? 'antes del cierre de día'
            : 'DESPUÉS del cierre de día'
          : 'sin cierre de día';
      console.log(
        `    ${t.id} ${t.turno} isla=${t.isla ?? 'null'} ${t.estado} ${soles(Number(t.total))} ` +
          `${t.cierre_dia_id ? `-> día ${String(t.cierre_dia_id).slice(0, 8)}…` : 'SIN VINCULAR'} ` +
          `emp=${t.empleado ?? '?'} recibido ${t.recibido_en} (${momento}) cliente=${t.cliente_origen}`
      );
    }
    if (sinVincular.length) console.log(`  -> ${sinVincular.length} turno(s) sin cierre_dia_id`);
    console.log('');
  }
}

main().catch((e) => {
  console.error('diagnostico-cierres-dia falló:', e);
  process.exitCode = 1;
});
