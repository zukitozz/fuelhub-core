// infrastructure/adapters/PostgresCierreDiaDetalleRepository.ts
//
// Cabecera del cierre de día + los ids de sus turnos vinculados; el detalle
// de cada turno (pagos + líneas) se resuelve reusando
// PostgresCierreTurnoDetalleRepository para no duplicar esas consultas. Un
// día tiene pocos turnos (típicamente 3-8), así que N lecturas por turno es
// aceptable y mantiene un solo lugar donde se mapea el detalle de turno.

import { ExecuteStatementCommand, RDSDataClient, type SqlParameter } from '@aws-sdk/client-rds-data';
import { conReintentoSiDbEstaResumiendo } from '@fuelhub/shared-kernel';
import type { CierreDiaResumenDTO, CierreTurnoDetalleDTO } from '@fuelhub/shared-kernel';
import type { CierreDiaDetalleDTO, CierreDiaDetalleRepository } from '../../application/ports/CierreDiaDetalleRepository';
import type { CierreTurnoDetalleRepository } from '../../application/ports/CierreTurnoDetalleRepository';
import type { AuroraDataApiConfig } from './PostgresCierreTurnoDetalleRepository';

export class PostgresCierreDiaDetalleRepository implements CierreDiaDetalleRepository {
  constructor(
    private readonly client: RDSDataClient,
    private readonly config: AuroraDataApiConfig,
    private readonly turnos: CierreTurnoDetalleRepository
  ) {}

  async obtenerPorId(id: string): Promise<CierreDiaDetalleDTO | undefined> {
    const filasCabecera = await this.ejecutar(
      `SELECT cd.id, e.codigo AS codigo_estacion, cd.isla, cd.fecha_negocio, cd.fecha, cd.total, cd.estado,
              u.usuario AS administrador_codigo, u.nombre AS administrador_nombre, cd.recibido_en
       FROM cierres_dia cd
       JOIN estaciones e ON e.id = cd.estacion_id
       LEFT JOIN usuarios u ON u.id = cd.usuario_id
       WHERE cd.id = CAST(:id AS uuid)`,
      [{ name: 'id', value: { stringValue: id } }]
    );
    const fila = filasCabecera[0];
    if (!fila) return undefined;

    const filasTurnos = await this.ejecutar(
      `SELECT id FROM cierres_turno WHERE cierre_dia_id = CAST(:id AS uuid) ORDER BY fecha_inicio, fecha`,
      [{ name: 'id', value: { stringValue: id } }]
    );

    const turnos: CierreTurnoDetalleDTO[] = [];
    for (const filaTurno of filasTurnos) {
      const turno = await this.turnos.obtenerPorId(String(filaTurno.id));
      if (turno) turnos.push(turno);
    }

    const cabecera: CierreDiaResumenDTO = {
      id: String(fila.id),
      codigoEstacion: String(fila.codigo_estacion),
      isla: fila.isla === null || fila.isla === undefined ? null : String(fila.isla),
      fechaNegocio: String(fila.fecha_negocio),
      fecha: String(fila.fecha),
      total: Number(fila.total),
      estado: fila.estado as CierreDiaResumenDTO['estado'],
      administrador: { codigo: String(fila.administrador_codigo ?? ''), nombre: String(fila.administrador_nombre ?? '') },
      recibidoEn: String(fila.recibido_en),
    };

    const sumaTurnosActivos = redondear2(turnos.filter((t) => t.estado === 'ACTIVO').reduce((acc, t) => acc + t.total, 0));

    return { ...cabecera, turnos, sumaTurnosActivos, diferencia: redondear2(cabecera.total - sumaTurnosActivos) };
  }

  private async ejecutar(sql: string, parameters: SqlParameter[]): Promise<Record<string, unknown>[]> {
    const resultado = await conReintentoSiDbEstaResumiendo(() => this.client.send(
      new ExecuteStatementCommand({
        resourceArn: this.config.resourceArn,
        secretArn: this.config.secretArn,
        database: this.config.database,
        sql,
        parameters,
        formatRecordsAs: 'JSON',
      })
    ));
    return resultado.formattedRecords ? (JSON.parse(resultado.formattedRecords) as Record<string, unknown>[]) : [];
  }
}

function redondear2(valor: number): number {
  return Math.round(valor * 100) / 100;
}
