// handler.ts — composición raíz del Lambda `consulta-cierre-detalle`
// (sección 4.1). Lambda separado de consulta-cierres a propósito, decidido
// por Jorge para trazabilidad independiente (logs/métricas/IAM propios).
// v1.91: también sirve GET /cierres-dia/{id} (mismo patrón de "un Lambda,
// dos rutas" que consulta-cierres).

import { RDSDataClient } from '@aws-sdk/client-rds-data';
import { parseAuthContext } from '@fuelhub/shared-kernel';
import { jsonResponse, mapErrorToResponse, errorBody, type ApiResponse } from '@fuelhub/shared-kernel';
import { ObtenerCierreTurnoDetalle } from './application/use-cases/ObtenerCierreTurnoDetalle';
import { ObtenerCierreDiaDetalle } from './application/use-cases/ObtenerCierreDiaDetalle';
import { PostgresCierreTurnoDetalleRepository, type AuroraDataApiConfig } from './infrastructure/adapters/PostgresCierreTurnoDetalleRepository';
import { PostgresCierreDiaDetalleRepository } from './infrastructure/adapters/PostgresCierreDiaDetalleRepository';
import { extraerId, resolverOperacion, type ApiGatewayEventLike } from './infrastructure/http/ApiGatewayRequestMapper';

const config: AuroraDataApiConfig = {
  resourceArn: requiredEnv('AURORA_CLUSTER_ARN'),
  secretArn: requiredEnv('AURORA_SECRET_ARN'),
  database: requiredEnv('AURORA_DATABASE_NAME'),
};

const rdsClient = new RDSDataClient({});
const detalleRepo = new PostgresCierreTurnoDetalleRepository(rdsClient, config);
const obtenerCierreTurnoDetalle = new ObtenerCierreTurnoDetalle(detalleRepo);
const obtenerCierreDiaDetalle = new ObtenerCierreDiaDetalle(new PostgresCierreDiaDetalleRepository(rdsClient, config, detalleRepo));

export const handler = async (event: ApiGatewayEventLike): Promise<ApiResponse> => {
  try {
    const auth = parseAuthContext(event);
    const id = extraerId(event);

    if (!id) {
      return jsonResponse(400, errorBody('PARAMETROS_INVALIDOS', 'Falta el parámetro de ruta "id".'));
    }

    if (resolverOperacion(event) === 'cierre-dia') {
      return jsonResponse(200, await obtenerCierreDiaDetalle.ejecutar(auth, id));
    }

    const resultado = await obtenerCierreTurnoDetalle.ejecutar(auth, id);
    return jsonResponse(200, resultado);
  } catch (err) {
    return mapErrorToResponse(err);
  }
};

function requiredEnv(nombre: string): string {
  const valor = process.env[nombre];
  if (!valor) {
    throw new Error(`Variable de entorno requerida no configurada: ${nombre}`);
  }
  return valor;
}
