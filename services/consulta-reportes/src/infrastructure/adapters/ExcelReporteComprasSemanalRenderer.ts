// infrastructure/adapters/ExcelReporteComprasSemanalRenderer.ts
//
// Primer uso de `exceljs` en el repo (v1.86) -- hasta ahora todos los
// documentos de reporte eran PDF (`pdfkit`).
//
// v1.90 -- a pedido de Jorge, pasa de "1 fila por producto, volumen sumado
// de toda la semana" a "1 fila por COMPRA individual", con el detalle
// completo (proveedor, fecha de factura, costos, nº guía/comprobante,
// SCOP, placa, terminal) -- SIN `estado` (ya filtrado a ACTIVO del lado de
// la query, no aporta nada repetido en cada fila). Si la semana no tuvo
// compras, el Excel sale con cabecera y cero filas de datos (no se omite
// la generación, ver la nota de cabecera del puerto).

import ExcelJS from 'exceljs';
import type { ReporteComprasSemanalCompraDTO } from '../../application/ports/ReporteComprasSemanalQueryRepository';
import type { ReporteComprasSemanalRendererPort } from '../../application/ports/ReporteComprasSemanalDocumentoPorts';

export class ExcelReporteComprasSemanalRenderer implements ReporteComprasSemanalRendererPort {
  async renderizarExcel(params: {
    readonly estacionCodigo: string;
    readonly fechaInicio: string;
    readonly fechaFin: string;
    readonly items: readonly ReporteComprasSemanalCompraDTO[];
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const hoja = workbook.addWorksheet(`Compras ${params.estacionCodigo}`);

    hoja.columns = [
      { header: 'Producto', key: 'producto', width: 20 },
      { header: 'Proveedor', key: 'proveedor', width: 36 },
      { header: 'Fecha', key: 'fecha', width: 14 },
      { header: 'Cantidad', key: 'cantidad', width: 14 },
      { header: 'Costo Unitario', key: 'costoUnitario', width: 16 },
      { header: 'Costo Total', key: 'costoTotal', width: 16 },
      { header: 'Nº Guía', key: 'numeroGuia', width: 18 },
      { header: 'Nº Comprobante', key: 'numeroComprobante', width: 20 },
      { header: 'SCOP', key: 'numeroAutorizacionScop', width: 16 },
      { header: 'Placa', key: 'placa', width: 14 },
      { header: 'Terminal', key: 'terminalAbastecimiento', width: 28 },
    ];
    hoja.getRow(1).font = { bold: true };

    for (const compra of params.items) {
      hoja.addRow({
        producto: compra.producto,
        proveedor: compra.proveedor,
        fecha: compra.fecha,
        cantidad: compra.cantidad,
        costoUnitario: compra.costoUnitario,
        costoTotal: compra.costoTotal,
        numeroGuia: compra.numeroGuia ?? '',
        numeroComprobante: compra.numeroComprobante ?? '',
        numeroAutorizacionScop: compra.numeroAutorizacionScop ?? '',
        placa: compra.placa ?? '',
        terminalAbastecimiento: compra.terminalAbastecimiento ?? '',
      });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }
}
