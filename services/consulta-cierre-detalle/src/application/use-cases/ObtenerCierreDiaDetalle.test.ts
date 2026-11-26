import { AccesoDenegadoEstacionError, RecursoNoEncontradoError, type AuthContext } from '@fuelhub/shared-kernel';
import { ObtenerCierreDiaDetalle } from './ObtenerCierreDiaDetalle';
import type { CierreDiaDetalleDTO, CierreDiaDetalleRepository } from '../ports/CierreDiaDetalleRepository';

const auth = (stationScope: string): AuthContext => ({ clientId: 'c', role: 'SISTEMA_GRIFO', stationScope, scopes: [] });

const cierre: CierreDiaDetalleDTO = {
  id: 'd1',
  codigoEstacion: 'CHANCAYLLO',
  isla: null,
  fechaNegocio: '2026-11-25',
  fecha: '2026-11-25T22:00:00-05:00',
  total: 100,
  estado: 'ACTIVO',
  administrador: { codigo: 'A', nombre: 'Admin' },
  recibidoEn: '2026-11-26T03:00:00Z',
  turnos: [],
  sumaTurnosActivos: 0,
  diferencia: 100,
};

const repoCon = (resultado: CierreDiaDetalleDTO | undefined): CierreDiaDetalleRepository => ({ obtenerPorId: async () => resultado });

describe('ObtenerCierreDiaDetalle', () => {
  it('devuelve el cierre si el token tiene acceso a su estación', async () => {
    await expect(new ObtenerCierreDiaDetalle(repoCon(cierre)).ejecutar(auth('CHANCAYLLO'), 'd1')).resolves.toBe(cierre);
  });

  it('lanza 404 si no existe', async () => {
    await expect(new ObtenerCierreDiaDetalle(repoCon(undefined)).ejecutar(auth('*'), 'x')).rejects.toBeInstanceOf(RecursoNoEncontradoError);
  });

  it('lanza 403 si el cierre es de otra estación', async () => {
    await expect(new ObtenerCierreDiaDetalle(repoCon(cierre)).ejecutar(auth('MALA'), 'd1')).rejects.toBeInstanceOf(AccesoDenegadoEstacionError);
  });
});
