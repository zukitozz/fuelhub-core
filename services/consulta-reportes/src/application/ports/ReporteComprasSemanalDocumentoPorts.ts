// application/ports/ReporteComprasSemanalDocumentoPorts.ts
//
// Puerto de renderizado para el Excel del reporte semanal de compras
// (v1.86) -- reusa `DocumentoStoragePort`/`DocumentoNoEncontradoError`/
// `DocumentoSubidoDTO` de `ReporteDiaDocumentoPorts.ts` tal cual (mismo
// bucket/abstracción de S3, no hay nada día-específico en esos tipos --
// mismo criterio que ya aplica `ReporteTurnoDocumentoPorts.ts`).
//
// v1.90 -- `items` pasa a ser el detalle de cada compra individual (ver
// `ReporteComprasSemanalCompraDTO`, `ReporteComprasSemanalQueryRepository.ts`),
// no un agregado por producto.

import type { ReporteComprasSemanalCompraDTO } from './ReporteComprasSemanalQueryRepository';

export interface ReporteComprasSemanalRendererPort {
  /**
   * Arma el Excel, listo para subir tal cual a S3 -- una fila por COMPRA
   * (v1.90, antes era una fila por producto con el volumen sumado de toda
   * la semana), `fechaInicio`/`fechaFin` repetidos en cada fila (son el
   * rango de la semana reportada -- la fecha de CADA compra individual ya
   * viene en `items[].fecha`). `items` puede venir vacío (semana sin
   * compras de combustible) -- igual se genera el Excel, solo con cabecera.
   */
  renderizarExcel(params: {
    readonly estacionCodigo: string;
    readonly fechaInicio: string;
    readonly fechaFin: string;
    readonly items: readonly ReporteComprasSemanalCompraDTO[];
  }): Promise<Buffer>;
}
