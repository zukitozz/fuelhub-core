// application/ports/CierreDiaDetalleRepository.ts
//
// v1.91 -- GET /cierres-dia/{id}: un cierre de día con los cierres de turno
// que tiene vinculados (cierres_turno.cierre_dia_id, ver v1.76). Pedido tras
// el reporte de descuadre de 2026-11-25: el consumidor tenía que inferir
// el cruce día<->turnos listando por fecha.

import type { CierreDiaResumenDTO, CierreTurnoDetalleDTO } from '@fuelhub/shared-kernel';

export interface CierreDiaDetalleDTO extends CierreDiaResumenDTO {
  /** Turnos con `cierre_dia_id` = este cierre (cualquier estado), con pagos y detalle completos. */
  readonly turnos: readonly CierreTurnoDetalleDTO[];
  /** Suma de `total` de los turnos vinculados en estado ACTIVO. */
  readonly sumaTurnosActivos: number;
  /** `total` del cierre de día menos `sumaTurnosActivos` (redondeado a 2 decimales). */
  readonly diferencia: number;
}

export interface CierreDiaDetalleRepository {
  /** Devuelve `undefined` si no existe — el caso de uso decide si eso es un 404. */
  obtenerPorId(id: string): Promise<CierreDiaDetalleDTO | undefined>;
}
