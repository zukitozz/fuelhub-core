// infrastructure/http/ApiGatewayRequestMapper.ts
//
// Este Lambda resuelve `GET /cierres-turno/{id}` y (v1.91)
// `GET /cierres-dia/{id}` -- el único dato que necesita del evento crudo es
// el path param `id` y cuál de las dos rutas se invocó.

export interface ApiGatewayEventLike {
  readonly resource?: string;
  readonly path?: string;
  readonly pathParameters?: Record<string, string | undefined> | null;
  readonly requestContext?: { authorizer?: { claims?: Record<string, string> } };
}

export function extraerId(event: ApiGatewayEventLike): string | undefined {
  return event.pathParameters?.id ?? undefined;
}

export type OperacionDetalle = 'cierre-turno' | 'cierre-dia';

/** `cierres-dia` en el resource => cierre de día; cualquier otro caso mantiene el comportamiento histórico (cierre de turno). */
export function resolverOperacion(event: ApiGatewayEventLike): OperacionDetalle {
  const recurso = event.resource ?? event.path ?? '';
  return recurso.includes('cierres-dia') ? 'cierre-dia' : 'cierre-turno';
}
