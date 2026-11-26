// application/use-cases/ObtenerCierreDiaDetalle.ts
//
// Misma regla de autorización que ObtenerCierreTurnoDetalle: se resuelve el
// recurso por id y recién después se valida la estación del registro
// encontrado (sección 5.4) -- un id de otra estación responde 403.

import { AuthContext, hasAccessToStation } from '@fuelhub/shared-kernel';
import { AccesoDenegadoEstacionError, RecursoNoEncontradoError } from '@fuelhub/shared-kernel';
import type { CierreDiaDetalleDTO, CierreDiaDetalleRepository } from '../ports/CierreDiaDetalleRepository';

export class ObtenerCierreDiaDetalle {
  constructor(private readonly repo: CierreDiaDetalleRepository) {}

  async ejecutar(auth: AuthContext, id: string): Promise<CierreDiaDetalleDTO> {
    const cierre = await this.repo.obtenerPorId(id);

    if (cierre === undefined) {
      throw new RecursoNoEncontradoError('Cierre de día', id);
    }

    if (!hasAccessToStation(auth, cierre.codigoEstacion)) {
      throw new AccesoDenegadoEstacionError(cierre.codigoEstacion);
    }

    return cierre;
  }
}
