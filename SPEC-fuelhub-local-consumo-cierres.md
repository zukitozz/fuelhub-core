# Spec: consumo desde `fuelhub-local` — consulta de cierres de turno y de día

Este documento es autocontenido: se puede abrir una sesión nueva en el repo
`fuelhub-local`, pegarle este archivo y pedirle que lo implemente, sin
depender de ninguna otra conversación. Complementa a
`SPEC-fuelhub-local-consumo-endpoints.md` (comprobantes y top-facturas).

Validado contra el código de `fuelhub-core` (servicios `consulta-cierres` y
`consulta-cierre-detalle`, `openapi.yaml`, `api-stack.ts`) en v1.91. Los
elementos marcados **v1.91** están implementados pero requieren despliegue.

## 1. Qué endpoints hay

Son de **solo lectura**. Los cierres se *registran*
con `POST /cierres-turno` y `POST /cierres-dia` (eso `fuelhub-local` ya lo
hace); acá se cubre solo leerlos de vuelta.

| Método y ruta | Para qué | Lambda |
|---|---|---|
| `GET /v1/cierres-turno` | Listado paginado de cierres de turno (resumen) | `consulta-cierres` |
| `GET /v1/cierres-turno/{id}` | Detalle completo de UN cierre de turno (`pagos[]` + `detalle[]`) | `consulta-cierre-detalle` |
| `GET /v1/cierres-dia` | Listado paginado de cierres de día (resumen) | `consulta-cierres` |
| `GET /v1/cierres-dia/{id}` | **Nuevo (v1.91).** Detalle de UN cierre de día con sus turnos vinculados (cada uno con `pagos[]` y `detalle[]`), más `sumaTurnosActivos` y `diferencia` | `consulta-cierre-detalle` |

**Regla del vínculo (importante):** un turno pertenece a un cierre de día
**solo** por su `cierreDiaId`. La `fechaNegocio` de un turno es la fecha con
la que se envió y **puede no coincidir** con la del cierre de día al que
pertenece (p. ej. un turno de noche que empezó el día anterior: caso real
CHANCAYLLO, turno `4ce7dcc7-…` con `fechaNegocio` 2026-11-24 vinculado al
cierre de día del 2026-11-25). Por eso **no** se debe reconstruir un día
filtrando turnos por fecha.

Para minimizar llamadas (la base corre a demanda, cada consulta la enciende):

- **1 llamada por cierre de día:** `GET /cierres-dia/{id}` (sección 5.1) ya
  trae `turnos[]` con pagos y detalle, `sumaTurnosActivos` y `diferencia`.
- **Solo resúmenes:** `GET /cierres-turno?cierreDiaId={id}` (sección 3) y el
  resumen del listado incluye `cierreDiaId`.
- Un turno con `cierreDiaId = null` es uno que aún no tiene cierre de día
  (p. ej. el TURNO1 del 25 hasta que se haga el cierre del 26); no es un
  defecto.

## 2. Autenticación y autorización

- `Authorization: Bearer <token>` con el mismo `FUELHUB_CORE_CLIENT_ID` /
  `FUELHUB_CORE_CLIENT_SECRET` M2M (`client_credentials`) que ya usa
  `fuelhub-local`.
- Scope requerido: **`fuelhub-api/cierres.read`** (distinto del
  `cierres.write` que usan los POST). Si el App Client de `fuelhub-local` no
  tiene este scope habilitado en Cognito, los GET responden 403 aunque el
  token sea válido — verificar antes de implementar.
- Autorización por estación (`custom:station_scope` del token):
  - Token de **una sola estación**: `estacionCodigo` es opcional, se usa la
    del token por defecto.
  - Token **multi-estación o wildcard `*`**: no hay estación por defecto; si
    no se manda `estacionCodigo`, el código no aplica ningún filtro de
    estación (lista todas las estaciones). Ver sección 6: mandar siempre
    `estacionCodigo` explícito.
  - Mandar `estacionCodigo` de una estación fuera del token → `403`.
  - En el detalle por `id`, la autorización se evalúa sobre la estación del
    cierre encontrado: un `id` de otra estación responde `403` (no `404`).

## 3. `GET /v1/cierres-turno`

### Query params (todos opcionales)

| Param | Tipo | Notas |
|---|---|---|
| `estacionCodigo` | string | Ej. `CHANCAYLLO`. Ver sección 2. |
| `fechaDesde` | `YYYY-MM-DD` | Sobre **fecha de negocio**, inclusive. |
| `fechaHasta` | `YYYY-MM-DD` | Sobre **fecha de negocio**, inclusive. |
| `turno` | `TURNO1` \| `TURNO2` \| `TURNO3` | Otro valor → `400`. |
| `cierreDiaId` | UUID | **v1.91.** Solo los turnos vinculados a ese cierre de día — no necesita ventana de fechas. UUID inválido → `400`. |
| `usuarioCodigo` | string | Código del empleado (`empleado.codigo`) — para «quién trabajó el día X». |
| `estado` | `ACTIVO` \| `ANULADO` | **Default `ACTIVO`**: los anulados no aparecen salvo que se pida `ANULADO` explícito. Otro valor → `400`. |
| `page` | entero ≥ 1 | Default 1. |
| `pageSize` | entero 1–100 | Default 20, tope 100 (valores mayores se recortan a 100, no dan error). |

Orden fijo: `fecha` descendente (el cierre más reciente primero).

### Respuesta `200`

```json
{
  "data": [
    {
      "id": "b3f1c2a4-6e8d-4a3b-9c1e-2f5a7d9b0c3e",
      "codigoEstacion": "CHANCAYLLO",
      "isla": "ISLA-1",
      "turno": "TURNO1",
      "fechaNegocio": "2026-10-12",
      "fechaInicio": "2026-10-12T06:00:00-05:00",
      "fecha": "2026-10-12T14:05:00-05:00",
      "total": 4820.5,
      "estado": "ACTIVO",
      "empleado": { "codigo": "EMP-014", "nombre": "Juan Pérez" },
      "recibidoEn": "2026-10-12T19:06:12.000Z",
      "cierreDiaId": "e032f8dc-af1e-44a2-851d-e0e6be27a223"
    }
  ],
  "pagination": { "page": 1, "pageSize": 20, "totalItems": 37, "totalPages": 2 }
}
```

- `isla` puede ser `null`.
- `cierreDiaId` (v1.91) es `null` si el turno aún no tiene cierre de día.
- El resumen **no** trae `pagos`, `detalle` ni `facturasEmitidas` — para eso,
  el detalle (sección 4) o `GET /cierres-dia/{id}`.
- Formato de fechas: `fechaNegocio` es fecha; `fechaInicio`/`fecha` y
  `recibidoEn` son timestamps — parsear con tolerancia a zona horaria, no
  asumir un offset fijo.
- Sin resultados: `data: []`, `totalItems: 0`, `totalPages: 1`.

## 4. `GET /v1/cierres-turno/{id}`

`id` = UUID del cierre (el mismo que devolvió el `POST /cierres-turno` o que
aparece en el listado).

### Respuesta `200`

Todos los campos del resumen, más:

```json
{
  "cierreDiaId": "e032f8dc-af1e-44a2-851d-e0e6be27a223",
  "facturasEmitidas": 12,
  "clienteOrigen": "1abc2defghijk3lmnopqrs4tuv",
  "pagos": [
    { "medio": "EFECTIVO", "monto": 3100.0 },
    { "medio": "TARJETA", "monto": 1720.5 }
  ],
  "detalle": [
    {
      "productoId": "e032f8dc-af1e-44a2-851d-e0e6be27a223",
      "codigoLocal": "GAS90",
      "producto": "Gasohol 90 (Regular)",
      "medida": "GAL",
      "totalCantidad": 420.5,
      "totalSoles": 3153.75,
      "calibracionCantidad": null,
      "calibracionSoles": null,
      "despachoCantidad": null,
      "despachoSoles": null,
      "categoria": "COMBUSTIBLE"
    }
  ]
}
```

- `cierreDiaId`: `null` mientras el turno no esté vinculado a un cierre de
  día (desde v1.76 el `POST /cierres-dia` exige `cierresTurnoIds`, así que
  se llena cuando se registra el cierre de día que lo incluye).
- `productoId`, `codigoLocal`, `medida` y `categoria` pueden ser `null`
  (productos fuera del catálogo cruzado: balón de gas, mercadito, etc.).
- `pagos[].medio` es texto extensible; hoy: `EFECTIVO`, `TARJETA`, `YAPE`.
  No hacer un `switch` cerrado: tolerar valores nuevos.
- **`despachoCantidad`/`despachoSoles` son notas de despacho
  (facturación mensual), NO la venta real.** Para totales de venta usar
  `totalCantidad`/`totalSoles`.
- `clienteOrigen` es el `client_id` de Cognito que envió el cierre; es
  informativo, no hace falta mostrarlo.

### Errores

`404` si el `id` no existe; `403` si existe pero es de una estación fuera
del `station_scope` del token; `401` token ausente/inválido.

## 5. `GET /v1/cierres-dia`

### Query params (todos opcionales)

`estacionCodigo`, `fechaDesde`, `fechaHasta`, `estado`, `page`, `pageSize` —
mismas reglas que en la sección 3. **No** tiene `turno` ni `usuarioCodigo`.
Orden: `fecha` descendente.

### Respuesta `200`

```json
{
  "data": [
    {
      "id": "…uuid…",
      "codigoEstacion": "CHANCAYLLO",
      "isla": null,
      "fechaNegocio": "2026-10-12",
      "fecha": "2026-10-12T22:30:00-05:00",
      "total": 14210.8,
      "estado": "ACTIVO",
      "administrador": { "codigo": "ADM-001", "nombre": "María Gómez" },
      "recibidoEn": "2026-10-13T03:31:00.000Z"
    }
  ],
  "pagination": { "page": 1, "pageSize": 20, "totalItems": 1, "totalPages": 1 }
}
```

### 5.1 `GET /v1/cierres-dia/{id}` (v1.91)

Mismo contrato de errores que el detalle de turno (`401`, `403` si el cierre
es de una estación fuera del token, `404` si no existe). Respuesta `200`: los
campos del resumen de la sección 5 más:

```json
{
  "turnos": [ { "…": "mismo schema que GET /cierres-turno/{id}, con pagos[] y detalle[]" } ],
  "sumaTurnosActivos": 19186.14,
  "diferencia": 6836.56
}
```

- `turnos[]` incluye los vinculados en **cualquier** estado, ordenados por
  hora de inicio; `sumaTurnosActivos` suma solo los `ACTIVO`.
- `diferencia = total − sumaTurnosActivos` (2 decimales). Distinto de `0`
  indica descuadre: el `total` del día lo manda el cliente en `POST
  /cierres-dia` y `fuelhub-core` no lo valida contra los turnos.
- Los turnos sin vincular **no** están en `turnos[]` (ver sección 1).

Cómo armar «el día completo» (v1.91, sin ventana de fechas):

1. `GET /cierres-dia?estacionCodigo=X&fechaDesde=D&fechaHasta=D` → el/los
   cierres de día de esa fecha de negocio (**puede haber más de uno** por
   estación+fecha).
2. `GET /cierres-dia/{id}` por cada uno → `turnos[]` completos, con
   `sumaTurnosActivos` y `diferencia`. Total: 1 + (n° de cierres de día)
   llamadas por estación.

Si solo necesita resúmenes, en el paso 2 use
`GET /cierres-turno?cierreDiaId={id}&pageSize=100`.

## 6. Notas y trampas

- **Fechas del filtro sin validación de formato en el servidor**: mandar
  algo que no sea `YYYY-MM-DD` real (p. ej. `2026-13-45`) no pasa por
  ninguna validación en el caso de uso: el valor llega directo al
  `CAST(... AS date)` de Postgres, así que lo esperable es un error de
  servidor (`5xx`) y no un `400` limpio (no lo probé en vivo). Validar el
  formato en `fuelhub-local` antes de llamar.
- **Siempre mandar `estacionCodigo` explícito** aunque el token sea de una
  sola estación: si el token cambia a multi-estación/wildcard, un request sin
  `estacionCodigo` pasa a ser un listado sin filtro de estación.
- `estado` por defecto es `ACTIVO`. Para conciliar contra lo que el grifo
  envió, un cierre anulado desaparece del listado — si se necesita detectarlo,
  consultar también con `estado=ANULADO`.
- Paginar hasta `page == totalPages`; no asumir que todo cabe en una página
  (tope 100 por página).
- Fechas de negocio ≠ fechas de recepción: filtrar siempre por
  `fechaNegocio`; `recibidoEn` solo indica cuándo llegó a `fuelhub-core`.
- Errores: todos tienen forma `{ "error": "CODIGO", "message": "...",
  "details": [{ "field", "issue" }] }` (`details` solo en `400`). Loguear
  `error` y `message`; no traducirlos.
- Ruteo: los códigos esperados son `200`, `400` (`turno`/`estado` inválidos),
  `401`, `403` y, solo en el detalle, `404`. No hay `Idempotency-Key` en
  ningún GET.

## 7. Sugerencia de implementación en `fuelhub-local`

- Reusar el cliente HTTP/autenticación OAuth2 que ya existe (el de
  `fuelhub_core/api.py`); solo agregar métodos de consulta:
  `listar_cierres_turno(...)`, `obtener_cierre_turno(id)`,
  `listar_cierres_dia(...)`.
- Un helper que recorra todas las páginas y devuelva la lista completa.
- Reintento con backoff solo ante `5xx`/timeouts de red; los `4xx` no se
  reintentan (no se arreglan solos).
- Tests con respuestas simuladas para: página vacía, paginación de 2+
  páginas, `403` por estación ajena, `404` de detalle y `null` en campos
  opcionales de `detalle[]`.
