// infrastructure/adapters/PostgresReporteComprasSemanalQueryRepository.ts
//
// Implementa el reporte semanal de compras (v1.86) -- lee `compras`
// directamente (no `cierres_turno_detalle`, que es venta/POS). Solo cuenta
// `estado = 'ACTIVO'` y `categoria = 'COMBUSTIBLE'` -- ver la nota de
// cabecera del puerto (`ReporteComprasSemanalQueryRepository.ts`) para el
// porqué.
//
// `c.fecha` es TIMESTAMPTZ (hora exacta de la compra, no DATE) -- mismo
// patrón de rango ya establecido en `PostgresCompraIngestaRepository.ts`
// (`listar`, filtro `fechaDesde`/`fechaHasta`): `>= CAST(fechaInicio AS
// date)` y `< CAST(fechaFin AS date) + INTERVAL '1 day'`, para que la
// comparación contra un TIMESTAMPTZ incluya TODO el día de `fechaFin`, no
// solo la medianoche.
//
// `producto_nombre` no necesita JOIN a `productos_maestro`: `compras` ya lo
// guarda denormalizado en la propia fila (lo pone
// `ProcesarFacturaProveedorCorreo.ts` al insertar, matcheado o no contra el
// catálogo) -- mismo criterio que ya usa `PostgresCompraIngestaRepository.ts`
// para listar/leer compras.
//
// v1.90 -- `obtenerComprasDetalle` reemplaza a `obtenerVolumenesPorProducto`:
// ya no agrega con `GROUP BY`/`SUM`, devuelve una fila por compra con el
// mismo set de columnas que `SELECT_COMPRA` (PostgresCompraIngestaRepository.ts)
// menos `id`/`categoria`/`producto_id`/`codigo_estacion`/`estado` (no le
// sirven a quien lee el Excel -- `estado` ya está filtrado a ACTIVO en el
// WHERE). Mapeo de fila idéntico al de `mapearFilaCompra` -- numeric de
// Postgres vuelve como string via RDS Data API `formatRecordsAs: 'JSON'`,
// hay que `Number(...)` cada campo numérico.

import { ExecuteStatementCommand, RDSDataClient, type SqlParameter } from '@aws-sdk/client-rds-data';
import { conReintentoSiDbEstaResumiendo } from '@fuelhub/shared-kernel';
import type {
  EstacionActivaDTO,
  ReporteComprasSemanalCompraDTO,
  ReporteComprasSemanalQueryRepository,
} from '../../application/ports/ReporteComprasSemanalQueryRepository';

export interface AuroraDataApiConfig {
  readonly resourceArn: string;
  readonly secretArn: string;
  readonly database: string;
}

function textoOpcional(valor: unknown): string | null {
  return valor === null || valor === undefined ? null : String(valor);
}

export class PostgresReporteComprasSemanalQueryRepository implements ReporteComprasSemanalQueryRepository {
  constructor(private readonly client: RDSDataClient, private readonly config: AuroraDataApiConfig) {}

  async obtenerComprasDetalle(
    estacionCodigo: string,
    fechaInicio: string,
    fechaFin: string
  ): Promise<readonly ReporteComprasSemanalCompraDTO[]> {
    const filas = await this.ejecutar(
      `SELECT c.producto_nombre, c.proveedor, c.fecha, c.cantidad, c.costo_unitario, c.costo_total,
              c.numero_guia, c.numero_comprobante, c.numero_autorizacion_scop, c.placa, c.terminal_abastecimiento
       FROM compras c
       JOIN estaciones e ON e.id = c.estacion_id
       WHERE e.codigo = :estacionCodigo
         AND c.estado = CAST(:estado AS estado_compra)
         AND c.categoria = CAST(:categoria AS categoria_producto)
         AND c.fecha >= CAST(:fechaInicio AS date)
         AND c.fecha < CAST(:fechaFin AS date) + INTERVAL '1 day'
       ORDER BY c.fecha`,
      [
        { name: 'estacionCodigo', value: { stringValue: estacionCodigo } },
        { name: 'estado', value: { stringValue: 'ACTIVO' } },
        { name: 'categoria', value: { stringValue: 'COMBUSTIBLE' } },
        { name: 'fechaInicio', value: { stringValue: fechaInicio } },
        { name: 'fechaFin', value: { stringValue: fechaFin } },
      ]
    );
    return filas.map((fila) => ({
      producto: String(fila.producto_nombre),
      proveedor: String(fila.proveedor),
      fecha: String(fila.fecha).slice(0, 10),
      cantidad: Number(fila.cantidad),
      costoUnitario: Number(fila.costo_unitario),
      costoTotal: Number(fila.costo_total),
      numeroGuia: textoOpcional(fila.numero_guia),
      numeroComprobante: textoOpcional(fila.numero_comprobante),
      numeroAutorizacionScop: textoOpcional(fila.numero_autorizacion_scop),
      placa: textoOpcional(fila.placa),
      terminalAbastecimiento: textoOpcional(fila.terminal_abastecimiento),
    }));
  }

  async listarEstacionesActivas(): Promise<readonly EstacionActivaDTO[]> {
    const filas = await this.ejecutar('SELECT id, codigo FROM estaciones WHERE activo = TRUE ORDER BY codigo', []);
    return filas.map((fila) => ({ id: String(fila.id), codigo: String(fila.codigo) }));
  }

  private async ejecutar(sql: string, parameters: SqlParameter[]): Promise<Record<string, unknown>[]> {
    const resultado = await conReintentoSiDbEstaResumiendo(() =>
      this.client.send(
        new ExecuteStatementCommand({
          resourceArn: this.config.resourceArn,
          secretArn: this.config.secretArn,
          database: this.config.database,
          sql,
          parameters,
          formatRecordsAs: 'JSON',
        })
      )
    );
    return resultado.formattedRecords ? (JSON.parse(resultado.formattedRecords) as Record<string, unknown>[]) : [];
  }
}
