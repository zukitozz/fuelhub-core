# Revisión en `fuelhub-local`: el total del cierre de día no coincide con los turnos

Este documento es autocontenido: se puede abrir una sesión nueva en el repo
`fuelhub-local`, pegarle este archivo y pedirle que haga la revisión, sin
depender de ninguna otra conversación.

## 1. Qué pasó

Al consolidar la fecha de negocio **2026-11-25** (consultado el 2026-11-26)
en 4 estaciones de prod, el `total` del cierre de día es **mayor** que la
suma de los `total` de los turnos vinculados a él, y cada estación tiene
turnos ACTIVOS de esa fecha con `cierreDiaId = null`:

| Estación | Total cierre de día | Suma turnos vinculados | Diferencia | Turnos activos sin vincular |
|---|---|---|---|---|
| CHANCAYLLO | S/ 26,022.70 | S/ 19,186.14 | S/ 6,836.56 | 1 |
| MALA | S/ 89,281.85 | S/ 65,968.45 | S/ 23,313.40 | 2 |
| ANDAHUASI | S/ 28,365.51 | S/ 25,295.94 | S/ 3,069.57 | 1 |
| PACHACUTEC | S/ 74,507.78 | S/ 62,240.39 | S/ 12,267.39 | 3 |

Cierres de día afectados: CHANCAYLLO `a9bd6925-4ff1-46c5-98a8-ee2e72ef0f4b`,
MALA `bb5d1a77-99d7-4d52-badc-251062014129`, ANDAHUASI
`0a2bbd92-35bb-4056-ab98-71023036a9e5`, PACHACUTEC
`09ed8ec0-d2db-4e9b-820f-61213fcded8c`.

Caso mejor documentado, CHANCAYLLO: turnos vinculados = S/ 19,186.14; el
TURNO1 sin vincular = S/ 3,470.26; incluso sumando todos los turnos activos
(S/ 22,656.40) **faltan S/ 3,366.30** para llegar al total del cierre de día.
Hay dos TURNO2 y dos TURNO3 en la misma fecha, todos con `isla = null`. Dentro
de cada turno, `detalle[].totalSoles` suma exactamente el `total` del turno.

## 2. Qué hace `fuelhub-core` (para que no se busque ahí)

- `cierres_dia.total` **lo manda `fuelhub-local`** en `POST /cierres-dia`; el
  servidor lo guarda tal cual y solo valida que sea un número ≥ 0. No lo
  recalcula ni lo compara con los turnos.
- El vínculo día↔turnos es **solo** la lista `cierresTurnoIds` de ese POST. El
  servidor no infiere nada por fecha o estación. Si un turno no viaja en esa
  lista (o se envía después), queda con `cierre_dia_id = NULL` para siempre.
- Un id que no pueda vincular (no existe, otra estación, no ACTIVO, o ya
  vinculado) hace fallar TODO el cierre de día con `400`.
- No hay unicidad de `(estación, fecha, turno, isla)` en `cierres_turno`: dos
  turnos con el mismo nombre en la misma fecha son aceptados. Lo único que
  evita un duplicado es reusar el mismo `Idempotency-Key`.

Por lo tanto el origen del descuadre está en **qué calcula y qué envía
`fuelhub-local`**.

## 3. Qué revisar en `fuelhub-local`

Resolver las preguntas en este orden:

1. **¿Cómo se calcula el `total` que se manda en `POST /cierres-dia`?**
   Localizar el código que arma ese campo. Anotar exactamente qué suma:
   ¿todas las ventas del día en la base local, o la suma de los `total` de los
   turnos enviados? ¿Incluye ventas al crédito, calibraciones, notas de
   despacho, ventas de otras islas u otros conceptos que NO viajan dentro de
   ningún `POST /cierres-turno`? Esto explica el faltante de S/ 3,366.30 de
   CHANCAYLLO que ni siquiera está en un turno sin vincular.
2. **¿Cómo arma `cierresTurnoIds`?** Localizar dónde guarda el `id` que
   devuelve cada `POST /cierres-turno` y cómo se arma la lista del cierre de
   día. Verificar si:
   - Solo incluye los turnos enviados hasta ese momento y los turnos
     posteriores nunca se vuelven a enviar a un cierre de día.
   - Excluye turnos cuyo `POST` se reintentó, falló o devolvió `200`
     (respuesta cacheada por idempotencia: ¿se guardó el `id` de esa respuesta?).
   - Filtra por turno/isla/fecha de una forma que descarta alguno (por ejemplo
     un turno que cruzó la medianoche o con fecha de negocio distinta).
3. **¿Se envió algún turno DESPUÉS del cierre de día?** Comparar la hora del
   `POST /cierres-dia` con la de cada `POST /cierres-turno` de la fecha
   2026-11-25 (logs o tabla local de envíos). Un turno enviado tarde queda
   sin vincular.
4. **Los dos TURNO2 y los dos TURNO3 de CHANCAYLLO** (ids
   `9f2b6429-fb69-4315-92da-381b1f8c66ad` y
   `7421507d-cc34-41fc-8437-d9eeece33067` para TURNO3;
   `c22552c7-fe31-4535-a9e3-522cbb73932a` y
   `57091bad-f320-4be9-bcc6-39c0ed9ad4f7` para TURNO2): decidir si son dos
   islas distintas (en cuyo caso falta mandar `isla`, hoy llega `null`) o un
   reenvío del mismo turno con otro `Idempotency-Key` (en cuyo caso hay un
   duplicado real que suma de más). Mirar `fechaInicio`/`fecha` y el
   empleado de cada uno en la base local.
5. **¿Se reintenta un turno con un `Idempotency-Key` nuevo?** Verificar que
   cada turno lógico use UN `Idempotency-Key` y que lo reuse en cada reintento
   (ver `Idempotency-Key` en la sección 2.3 del contrato).

## 4. Comparar contra lo que `fuelhub-core` recibió

El payload exacto de cada cierre de día queda guardado (`payload_original`).
Para esta fecha, desde `fuelhub-core` se corre (solo lectura):

```
node scripts/diagnostico-cierres-dia.mjs --grupo nonato --env prod --fecha 2026-11-25
```

Muestra por estación: el `total` y la lista `cierresTurnoIds` que mandó
`fuelhub-local`, los turnos vinculados, todos los turnos de la fecha con su
hora de recepción (antes/después del cierre de día) y los ids enviados que no
quedaron vinculados. Con esa salida, `fuelhub-local` puede cruzar contra sus
propios registros: si un id **no** está en `cierresTurnoIds`, el bug está al
armar la lista; si **sí** está pero el turno aparece sin vincular, entonces el
bug sería del lado de `fuelhub-core` (no se espera, pero se verifica).

Además, desde la v1.91 existe **`GET /v1/cierres-dia/{id}`**, que devuelve el
cierre de día con sus turnos vinculados (con `pagos[]` y `detalle[]`),
`sumaTurnosActivos` y `diferencia`. Úsenlo para comprobar rápido, tras cada
cierre de día, que `diferencia == 0`.

## 5. Qué corregir

Según lo que se encuentre:

- **Regla de negocio definida por Jorge**: el `total` del cierre de día debe
  ser la **suma de los `total` de todos los cierres de turno** de esa fecha
  (combustibles y no combustibles). No representa la utilidad final, porque
  los gastos internos de cada grifo hoy no se registran de forma estricta.
  Por lo tanto, si el `total` que calcula `fuelhub-local` incluye otros
  conceptos, o no coincide con esa suma, hay que corregirlo para que
  `diferencia == 0` en `GET /cierres-dia/{id}`.
- **Si faltan ids en `cierresTurnoIds`**: corregir la lógica que arma la lista
  para que incluya TODOS los turnos ACTIVOS de la fecha de negocio de esa
  estación, y que un turno enviado después de un cierre de día obligue a
  reenviar el cierre de día (no hay endpoint para vincular a posteriori).
- **Si hay turnos duplicados**: dejar de reenviar con `Idempotency-Key`
  nuevo; los duplicados ya enviados se anulan del lado de `fuelhub-core`
  (hoy no hay endpoint, es una corrección manual en base).
- **Si son islas distintas**: mandar `isla` en `POST /cierres-turno`.
- Los turnos ya mal vinculados de 2026-11-25 no se arreglan solos: requieren
  reenviar el cierre de día (hoy implica borrar el cierre de día con
  `scripts/reset-cierre-dia.mjs`, que desvincula los turnos, y reenviar el
  `POST /cierres-dia` con la lista completa y un `Idempotency-Key` nuevo) o
  un `UPDATE` manual de `cierres_turno.cierre_dia_id`. Decidir con Jorge
  antes de tocar datos de prod.

## 6. Qué entregar al terminar

1. La fórmula exacta con la que se calcula el `total` del cierre de día.
2. La causa de cada turno sin vincular (enviado tarde, omitido de la lista,
   duplicado, etc.).
3. Qué son los dos TURNO2 y los dos TURNO3 de CHANCAYLLO.
4. El cambio propuesto en `fuelhub-local` y cómo se corregirán los datos del
   2026-11-25.
