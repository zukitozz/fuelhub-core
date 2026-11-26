import { ParametrosInvalidosError, type AuthContext } from '@fuelhub/shared-kernel';
import { ListarCierresTurno } from './ListarCierresTurno';
import type { CierreTurnoQueryRepository, FiltrosCierreTurno } from '../ports/CierreTurnoQueryRepository';

const auth: AuthContext = { clientId: 'c', role: 'SISTEMA_GRIFO', stationScope: 'CHANCAYLLO', scopes: [] };
const UUID = 'A9BD6925-4FF1-46C5-98A8-EE2E72EF0F4B';

function repoEspia() {
  const llamadas: FiltrosCierreTurno[] = [];
  const repo: CierreTurnoQueryRepository = {
    listar: async (filtros) => {
      llamadas.push(filtros);
      return { data: [], pagination: { page: 1, pageSize: 20, totalItems: 0, totalPages: 1 } };
    },
  };
  return { repo, llamadas };
}

describe('ListarCierresTurno -- filtro cierreDiaId (v1.91)', () => {
  it('pasa el UUID (normalizado a minúsculas) al repositorio', async () => {
    const { repo, llamadas } = repoEspia();
    await new ListarCierresTurno(repo).ejecutar(auth, { cierreDiaId: UUID });
    expect(llamadas[0]?.cierreDiaId).toBe(UUID.toLowerCase());
  });

  it('sin el parámetro no filtra por cierre de día', async () => {
    const { repo, llamadas } = repoEspia();
    await new ListarCierresTurno(repo).ejecutar(auth, {});
    expect(llamadas[0]?.cierreDiaId).toBeUndefined();
  });

  it('rechaza con 400 un valor que no es UUID', async () => {
    const { repo } = repoEspia();
    await expect(new ListarCierresTurno(repo).ejecutar(auth, { cierreDiaId: 'no-es-uuid' })).rejects.toBeInstanceOf(ParametrosInvalidosError);
  });
});
