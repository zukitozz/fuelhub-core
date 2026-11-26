// infra/lib/stacks/api-stack.ts
//
// API Gateway + las 7 integraciones Lambda reales del inventario (sección
// 4.1), usando el Construct reutilizable `AuthenticatedEndpoint` (sección
// 6.1, implementación real en `../constructs/authenticated-endpoint.ts`).
// Reemplaza a `api-stack.snippet.ts` (que se deja igual, como referencia de
// "solo el bloque de wiring" para copiar/pegar en discusiones — este archivo
// es el que de verdad se despliega).
//
// Último en el orden de despliegue (sección 12.2): depende de `DataStack`
// (Aurora + tabla de idempotencia) y de `AuthStack` (el authorizer de
// Cognito, sobre el User Pool ya existente — ver la nota grande en
// `auth-stack.ts`).

import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import { Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import type { Construct } from 'constructs';
import * as path from 'node:path';
import { AuthenticatedEndpoint } from '../constructs/authenticated-endpoint';
import type { DataStack } from './data-stack';

// Dos problemas de rutas encontrados corriendo `cdk synth` DE VERDAD (no
// solo `tsc --noEmit` — ver changelog de esta versión), ambos con la misma
// causa raíz: varias piezas de CDK/esbuild resuelven rutas relativas al
// directorio de trabajo del proceso (`process.cwd()`, que es `infra/` según
// `infra/package.json`), no relativas a este archivo ni a `entry`:
//
//   1. `entry: 'services/.../handler.ts'` (ruta relativa a secas) fallaba
//      con `CannotFindEntryFile` al invocar `cdk` desde `infra/` — el
//      microservicio vive en `../services/`, no en `infra/services/`.
//   2. Ya con `entry` absoluto, `NodejsFunction` seguía fallando con
//      `PathNotUnderRoot`: por defecto busca el lockfile/`package.json` más
//      cercano subiendo desde `process.cwd()` (`infra/`, que tiene su propio
//      `package.json`/`package-lock.json`) para fijar el `projectRoot` del
//      bundling con esbuild — y como `entry` (bajo `services/`) queda FUERA
//      de `infra/`, esa raíz detectada automáticamente no lo contenía.
//
// Se resuelven ambos anclando todo con `__dirname` (independiente del cwd
// desde el que se invoque `cdk`) y pasando `projectRoot`/`depsLockFilePath`
// explícitos apuntando a la raíz real del monorepo (`fuelhub-services/`,
// sección 6.3), no a `infra/`.
const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SERVICES_ROOT = path.join(REPO_ROOT, 'services');
const DEPS_LOCK_FILE_PATH = path.join(REPO_ROOT, 'package-lock.json');
function entryDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler.ts');
}
// entryDocumentoDe -- v1.60, GET /reportes/dia/documento: Lambda separado con
// su propio entry (handler-documento.ts, no handler.ts) -- ver la nota
// grande junto a `ConsultaReportesDiaDocumento` más abajo sobre por qué.
function entryDocumentoDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-documento.ts');
}
// entryGenerarDocumentoDe -- v1.78, Lambda disparado por EventBridge
// (CierreDiaRegistrado) que genera y sube a S3 los PDFs de reporte de día --
// mismo criterio de separar el entry que entryDocumentoDe de arriba (ver la
// nota grande junto a `generarReporteDiaDocumento` más abajo).
function entryGenerarDocumentoDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-generar-documento.ts');
}
// entryPeriodoDe -- v1.79, GET /comprobantes/consulta (descarga masiva por
// periodo): mismo criterio que entryDocumentoDe arriba -- Lambda separado
// con su propio entry (handler-periodo.ts, no handler.ts).
function entryPeriodoDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-periodo.ts');
}
// entryTurnoDocumentoDe / entryGenerarTurnoDocumentoDe -- v1.85, GET
// /reportes/turno/documento + su Lambda de generación -- mismo criterio que
// entryDocumentoDe/entryGenerarDocumentoDe arriba (día), pares separados.
function entryTurnoDocumentoDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-turno-documento.ts');
}
function entryGenerarTurnoDocumentoDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-generar-turno-documento.ts');
}
// entryComprasSemanalDocumentoDe / entryGenerarComprasSemanalDocumentoDe --
// v1.86, GET /reportes/compras-semanal/documento + su Lambda de cron
// semanal -- mismo criterio que entryTurnoDocumentoDe/entryGenerarTurnoDocumentoDe
// arriba, pares separados.
function entryComprasSemanalDocumentoDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-compras-semanal-documento.ts');
}
function entryGenerarComprasSemanalDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-generar-compras-semanal.ts');
}
// entryTopFacturasDocumentoDe -- v1.89, GET /reportes/top-facturas/documento
// -- mismo criterio que entryComprasSemanalDocumentoDe arriba, pero SIN un
// "entryGenerar..." propio: acá no hay Lambda de generación aparte, el
// Excel se genera en ingest-reporte-top-facturas (otro servicio, dentro del
// mismo POST que recibe el reporte) -- ver RegistrarReporteTopFacturas.ts.
function entryTopFacturasDocumentoDe(servicio: string): string {
  return path.join(SERVICES_ROOT, servicio, 'src', 'handler-top-facturas-documento.ts');
}

export interface ApiStackProps extends StackProps {
  readonly grupoId: string;
  readonly ambiente: string;
  readonly dataStack: DataStack;
  /** User Pool importado de `AuthStack` — el `CognitoUserPoolsAuthorizer` se construye acá mismo, no en `AuthStack` (ver la nota grande en `auth-stack.ts` sobre por qué, si no, se produce un `DependencyCycle`). */
  readonly userPool: cognito.IUserPool;
}

export class ApiStack extends Stack {
  public readonly api: apigateway.RestApi;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);

    const { dataStack } = props;

    this.api = new apigateway.RestApi(this, 'Api', {
      restApiName: `fuelhub-api-${props.grupoId}-${props.ambiente}`,
      deployOptions: { stageName: props.ambiente },
    });
    const api = this.api;

    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, 'Authorizer', {
      cognitoUserPools: [props.userPool],
      authorizerName: `fuelhub-authorizer-${props.grupoId}-${props.ambiente}`,
    });

    // `notificaciones-bus`: recurso COMPARTIDO con el servicio independiente
    // de notificaciones (`specs-notificaciones-whatsapp.md`, fuera de
    // alcance de este documento — ver nota en `ingest-cierre-dia`, sección
    // 4.1).
    //
    // v1.60 -- se había cambiado esto por un momento a CREAR el bus acá
    // (`new events.EventBus`), tras confirmar en la consola de EventBridge
    // que 'notificaciones-bus' no existía todavía (ni en dev ni en prod) —
    // hallazgo real en vivo, 2026-09-04. Se revierte a `fromEventBusName`
    // (import por referencia, no creación) porque el intento de `cdk deploy`
    // con la versión que lo creaba falló de inmediato con "Resource of type
    // 'AWS::Events::EventBus' with identifier notificaciones-bus already
    // exists" — el bus ya existe en la cuenta (se ve que se creó fuera de
    // este stack, a mano en la consola, entre el hallazgo y este deploy), así
    // que "crearlo" ya no es lo correcto: `fromEventBusName` es exactamente
    // lo que hace falta para un recurso que ya existe y no es dueño este
    // stack. `grantPutEventsTo` funciona igual sobre un bus importado que
    // sobre uno creado acá, así que el resto del wiring no cambia.
    const notificacionesBusName = (this.node.tryGetContext('notificacionesBusName') as string | undefined) ?? 'notificaciones-bus';
    const notificacionesBus = events.EventBus.fromEventBusName(this, 'NotificacionesBus', notificacionesBusName);
    new CfnOutput(this, 'NotificacionesBusArn', { value: notificacionesBus.eventBusArn });

    const AURORA_ENV = {
      AURORA_CLUSTER_ARN: dataStack.clusterArn,
      AURORA_SECRET_ARN: dataStack.secretArn,
      AURORA_DATABASE_NAME: dataStack.databaseName,
    };

    // --- Resources compartidos entre los 3 Lambdas de /cierres-turno -----------

    const cierresTurno = api.root.addResource('v1').addResource('cierres-turno');
    const cierresDia = api.root.getResource('v1')!.addResource('cierres-dia');

    // --- ingest-cierre-turno: POST /cierres-turno --------------------------------

    // v1.85 -- agrega EVENTBRIDGE_BUS_NAME (publica CierreTurnoRegistrado,
    // mismo bus/mecanismo que ingestCierreDia más abajo con CierreDiaRegistrado
    // -- ver EventBridgeCierreTurnoPublisher.ts).
    const ingestCierreTurno = new AuthenticatedEndpoint(this, 'IngestCierreTurno', {
      api,
      authorizer,
      resource: cierresTurno,
      method: 'POST',
      entry: entryDe('ingest-cierre-turno'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.write',
      environment: {
        ...AURORA_ENV,
        IDEMPOTENCY_TABLE_NAME: dataStack.idempotencyTable.tableName,
        EVENTBRIDGE_BUS_NAME: notificacionesBus.eventBusName,
        AMBIENTE: props.ambiente,
      },
    });

    // --- ingest-cierre-dia: POST /cierres-dia ------------------------------------

    const ingestCierreDia = new AuthenticatedEndpoint(this, 'IngestCierreDia', {
      api,
      authorizer,
      resource: cierresDia,
      method: 'POST',
      entry: entryDe('ingest-cierre-dia'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.write',
      environment: {
        ...AURORA_ENV,
        IDEMPOTENCY_TABLE_NAME: dataStack.idempotencyTable.tableName,
        EVENTBRIDGE_BUS_NAME: notificacionesBus.eventBusName,
        AMBIENTE: props.ambiente,
      },
    });

    // --- ingest-compra: POST/GET /compras + PUT/GET /compras/{id} --------------
    // v1.66: PUT /compras/{id} agrega edición parcial + anulación (estado,
    // sección 3.8.6) -- reusa el mismo Lambda que POST /compras (mismo
    // criterio que admin-tanques: GET /tanques + PUT /tanques/{id}
    // comparten `fn` porque operan sobre el mismo agregado y bajo volumen).
    // v1.67: se agregan GET /compras (listado) y GET /compras/{id} (detalle)
    // -- gap identificado al construir specs-frontend-fuelhub-web.md
    // (sección 8.1/8.2): el CRUD del frontend nuevo no tenía forma de leer
    // compras. Ambas reusan el mismo `fn`, mismo criterio que las de arriba.

    const compras = api.root.getResource('v1')!.addResource('compras');
    const compraId = compras.addResource('{id}');

    const ingestCompra = new AuthenticatedEndpoint(this, 'IngestCompra', {
      api,
      authorizer,
      resource: compras,
      method: 'POST',
      entry: entryDe('ingest-compra'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.write',
      environment: AURORA_ENV,
    });

    new AuthenticatedEndpoint(this, 'IngestCompraActualizar', {
      api,
      authorizer,
      resource: compraId,
      method: 'PUT',
      fn: ingestCompra.fn,
      requiredScope: 'fuelhub-api/cierres.write',
    });

    new AuthenticatedEndpoint(this, 'IngestCompraListar', {
      api,
      authorizer,
      resource: compras,
      method: 'GET',
      fn: ingestCompra.fn,
      requiredScope: 'fuelhub-api/cierres.read',
    });

    new AuthenticatedEndpoint(this, 'IngestCompraObtener', {
      api,
      authorizer,
      resource: compraId,
      method: 'GET',
      fn: ingestCompra.fn,
      requiredScope: 'fuelhub-api/cierres.read',
    });

    // --- ingest-comprobante-pdf: PUT /comprobantes/{numeracion}/pdf -----------
    // Sube el PDF ya generado por fuelhub-facturador a S3 (spec pegado por
    // Jorge, ver specs-cierres-grifo-backend.md sección 3.8.9). A diferencia
    // de ReportesDocumentosBucket (que hasta v1.77 era scratch de 1 día de
    // vida, regenerado en cada request -- desde v1.78 también persiste
    // indefinidamente, ver la nota grande junto a su definición), este bucket
    // es el almacenamiento REAL y
    // persistente de los comprobantes de un grifo: SIN autoDeleteObjects,
    // SIN lifecycleRules de expiración. RemovalPolicy por defecto es RETAIN
    // -- si el stack se destruye, estos documentos no se van con él.
    // v1.79: `lifecycleRules` acotada al prefijo `_zips/` -- los .zip que
    // arma `S3ComprobantePeriodoLecturaRepository` (descarga masiva por
    // periodo, ver ese archivo) son generados, no el documento SUNAT
    // original, así que no les aplica el `RemovalPolicy.RETAIN` del resto
    // del bucket -- se borran solos a los 2 días. El resto del bucket
    // (los PDFs reales) queda sin regla de expiración, sin cambios.
    const comprobantesPdfBucket = new s3.Bucket(this, 'ComprobantesPdfBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      lifecycleRules: [{ prefix: '_zips/', expiration: Duration.days(2) }],
    });

    const comprobantes = api.root.getResource('v1')!.addResource('comprobantes');
    const comprobanteNumeracion = comprobantes.addResource('{numeracion}');
    const comprobantePdf = comprobanteNumeracion.addResource('pdf');

    // requiredScope: reusa cierres.write a propósito (mismo criterio que
    // ConsultaReportesDia con cierres.read) -- el FUELHUB_CORE_CLIENT_ID que
    // fuelhub-facturador ya tiene en su .env de producción ya trae
    // fuelhub-api/cierres.write, así que el endpoint funciona apenas se
    // despliega, sin coordinar un cambio de scopes en consola de Cognito
    // primero. No toca AURORA_ENV/dataStack/idempotencyTable -- este Lambda
    // no toca Aurora ni DynamoDB (ver nota de idempotencia en el handler).
    const ingestComprobantePdf = new AuthenticatedEndpoint(this, 'IngestComprobantePdf', {
      api,
      authorizer,
      resource: comprobantePdf,
      method: 'PUT',
      entry: entryDe('ingest-comprobante-pdf'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.write',
      environment: { COMPROBANTES_PDF_BUCKET_NAME: comprobantesPdfBucket.bucketName },
    });

    comprobantesPdfBucket.grantWrite(ingestComprobantePdf.fn);

    // --- consulta-comprobante: GET /comprobantes/{numeracion}?ruc=... --------
    // Lectura publica de cara al cliente final (seccion 7 del spec original
    // de ingest-comprobante-pdf, v1.72): busca {ruc}/{numeracion}.pdf (y
    // opcionalmente .xml/-cdr.xml) en el mismo bucket, sin tocar Aurora.
    // Scope NUEVO y acotado (fuelhub-api/comprobantes.read) -- a proposito
    // NO reusa cierres.read/write: el cliente M2M de fuelhub-comprobantes no
    // necesita (ni deberia poder) leer cierres/compras, principio de minimo
    // privilegio (seccion 6.2). Falta que Jorge registre este scope nuevo en
    // el Resource Server de Cognito y cree el App Client -- ver specs doc.
    const consultaComprobante = new AuthenticatedEndpoint(this, 'ConsultaComprobante', {
      api,
      authorizer,
      resource: comprobanteNumeracion,
      method: 'GET',
      entry: entryDe('consulta-comprobante'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/comprobantes.read',
      environment: { COMPROBANTES_PDF_BUCKET_NAME: comprobantesPdfBucket.bucketName },
    });

    comprobantesPdfBucket.grantRead(consultaComprobante.fn);

    // --- consulta-comprobante: GET /comprobantes/consulta (v1.79) -------------
    // Descarga masiva por RUC emisor + documento del receptor + periodo
    // (año+mes siempre requeridos -- nunca se expone "todo el año", ver la
    // nota de cabecera de ConsultaComprobantePeriodoInput.ts). Mismo scope
    // que el lookup individual (comprobantes.read) y mismo bucket -- necesita
    // grantReadWrite (lee los PDFs originales, escribe el .zip generado bajo
    // `_zips/`, ver la lifecycleRule junto a la definición del bucket).
    const comprobantesConsultaPeriodo = comprobantes.addResource('consulta');
    const consultaComprobantesPeriodo = new AuthenticatedEndpoint(this, 'ConsultaComprobantesPeriodo', {
      api,
      authorizer,
      resource: comprobantesConsultaPeriodo,
      method: 'GET',
      entry: entryPeriodoDe('consulta-comprobante'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/comprobantes.read',
      environment: { COMPROBANTES_PDF_BUCKET_NAME: comprobantesPdfBucket.bucketName },
      timeout: Duration.seconds(28), // ver nota de cabecera del bucket -- 29s es el límite duro de API Gateway REST, 28s deja 1s de margen
    });

    comprobantesPdfBucket.grantReadWrite(consultaComprobantesPeriodo.fn);

    // --- consulta-cierres: GET /cierres-turno + GET /cierres-dia ---------------
    // Un solo Lambda para las 2 rutas de listado (sección 4.1) — la segunda
    // reusa el `fn` de la primera (ver `authenticated-endpoint.ts`).

    const consultaCierresTurno = new AuthenticatedEndpoint(this, 'ConsultaCierresTurno', {
      api,
      authorizer,
      resource: cierresTurno,
      method: 'GET',
      entry: entryDe('consulta-cierres'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read',
      environment: AURORA_ENV,
    });

    new AuthenticatedEndpoint(this, 'ConsultaCierresDia', {
      api,
      authorizer,
      resource: cierresDia,
      method: 'GET',
      fn: consultaCierresTurno.fn,
      requiredScope: 'fuelhub-api/cierres.read',
    });

    // --- consulta-cierre-detalle: GET /cierres-turno/{id} -----------------------
    // Lambda separado a propósito (trazabilidad: log group/rol IAM propios).

    const cierreTurnoDetalle = cierresTurno.addResource('{id}');

    const consultaCierreTurnoDetalle = new AuthenticatedEndpoint(this, 'ConsultaCierreTurnoDetalle', {
      api,
      authorizer,
      resource: cierreTurnoDetalle,
      method: 'GET',
      entry: entryDe('consulta-cierre-detalle'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read',
      environment: AURORA_ENV,
    });

    // v1.91 -- GET /cierres-dia/{id}: mismo Lambda (reusa `fn`), segunda ruta.
    new AuthenticatedEndpoint(this, 'ConsultaCierreDiaDetalle', {
      api,
      authorizer,
      resource: cierresDia.addResource('{id}'),
      method: 'GET',
      fn: consultaCierreTurnoDetalle.fn,
      requiredScope: 'fuelhub-api/cierres.read',
    });

    // --- admin-tanques: GET /tanques + PUT /tanques/{id} ------------------------
    // Sin alta vía API (sección 3.8.4) — solo consulta y reasignación.

    const tanques = api.root.getResource('v1')!.addResource('tanques');
    const tanqueId = tanques.addResource('{id}');

    const adminTanquesListar = new AuthenticatedEndpoint(this, 'AdminTanquesListar', {
      api,
      authorizer,
      resource: tanques,
      method: 'GET',
      entry: entryDe('admin-tanques'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read',
      environment: AURORA_ENV,
    });

    new AuthenticatedEndpoint(this, 'AdminTanquesActualizar', {
      api,
      authorizer,
      resource: tanqueId,
      method: 'PUT',
      fn: adminTanquesListar.fn,
      requiredScope: 'fuelhub-api/cierres.write',
    });

    // --- consulta-reportes: GET /reportes/margen + GET /reportes/abastecimiento + GET /reportes/dia ---
    // Reportes cross-estación (3.8.2). `/reportes/dia` se agrega en v1.58
    // (gap identificado en el contrato con `notificaciones-whatsapp`, v1.57).

    const reportes = api.root.getResource('v1')!.addResource('reportes');
    const reportesMargen = reportes.addResource('margen');
    const reportesAbastecimiento = reportes.addResource('abastecimiento');
    const reportesDia = reportes.addResource('dia');

    const consultaReportesMargen = new AuthenticatedEndpoint(this, 'ConsultaReportesMargen', {
      api,
      authorizer,
      resource: reportesMargen,
      method: 'GET',
      entry: entryDe('consulta-reportes'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read',
      environment: AURORA_ENV,
    });

    new AuthenticatedEndpoint(this, 'ConsultaReportesAbastecimiento', {
      api,
      authorizer,
      resource: reportesAbastecimiento,
      method: 'GET',
      fn: consultaReportesMargen.fn,
      requiredScope: 'fuelhub-api/cierres.read',
    });

    // NOTA (v1.60, corrige un supuesto del TODO de v1.58 de abajo): ese TODO
    // decía que el App Client `notificaciones-whatsapp` se crearía "sin
    // `station.*`" -- eso NO es viable con el Pre Token Generation Lambda
    // real (`services/auth-pre-token-generation/src/handler.ts`, 9.2.2): ese
    // trigger EXIGE que el App Client pida al menos un scope
    // `fuelhub-api/station.<algo>` en la solicitud de token y hace `throw`
    // si no encuentra ninguno -- ningún App Client sin scope de estación
    // puede obtener token, sea cual sea su intención de solo-lectura.
    //
    // Camino verificado (no aplicado todavía -- decisión de Jorge pendiente,
    // ver también la nota de scopes en `auth-stack.ts`): si se opta por un
    // único App Client "admin" de solo lectura para `notificaciones-whatsapp`
    // en vez de reusar las 4 credenciales por estación que ya existen, se
    // resuelve SOLO con configuración de Cognito, sin tocar el Lambda ni
    // este archivo: agregar el scope `fuelhub-api/station.*` (wildcard) al
    // Resource Server, y darle ese scope + `cierres.read` al App Client
    // nuevo. El Lambda ya toma "lo que sigue después de `station.`" como
    // `custom:station_scope` sin ningún caso especial -- con `station.*`
    // eso da literalmente `custom:station_scope: '*'`, que
    // `hasAccessToStation`/`estacionUnicaDelToken`
    // (`packages/shared-kernel/src/AuthContext.ts`) ya interpretan como
    // acceso a cualquier estación. La alternativa (usar directo las 4
    // credenciales por estación ya existentes desde el lado de
    // `notificaciones-whatsapp`, sin crear ningún cliente nuevo) no requiere
    // ningún cambio acá ni en Cognito -- sigue evaluándose cuál conviene.
    //
    // TODO (v1.58, pendiente de v1.57 punto 4): si en algún momento se crea
    // el scope Cognito `fuelhub-api/reportes.read`, migrar este
    // `requiredScope` de `cierres.read` a `reportes.read` -- hoy se deja en
    // `cierres.read` a propósito para que sea probable de inmediato con
    // credenciales ya existentes (p. ej. `fuelhub-smoketest`) sin bloquear
    // esta entrega a que el trabajo de Cognito en consola esté listo primero.
    // OJO: migrar esto rompería a los 4 App Clients reales ya en producción
    // (CHANCAYLLO, MALA, ANDAHUASI, PACHACUTEC) a menos que también se les
    // agregue el scope nuevo primero -- cambio de mayor alcance, no atado a
    // esta entrega.
    new AuthenticatedEndpoint(this, 'ConsultaReportesDia', {
      api,
      authorizer,
      resource: reportesDia,
      method: 'GET',
      fn: consultaReportesMargen.fn,
      requiredScope: 'fuelhub-api/cierres.read',
    });

    // --- consulta-reportes: GET /reportes/dia/documento (v1.60) ----------------
    // Variante de /reportes/dia que en vez de JSON devuelve una URL firmada
    // de S3 a un PDF -- contrato acordado con Jorge para que
    // `notificaciones-whatsapp` lo mande directo como adjunto por WhatsApp
    // Cloud API (que pide la URL sin poder mandar headers custom, de ahí que
    // sea una URL PRESIGNADA, no un endpoint autenticado).
    //
    // v1.78 -- a pedido de Jorge, este Lambda deja de GENERAR el PDF (eso
    // ahora lo hace `generarReporteDiaDocumento` más abajo, disparado por el
    // evento `CierreDiaRegistrado` apenas se registra el cierre de día) y
    // pasa a servir SOLO lectura desde S3 -- pierde por completo pdfkit y
    // Aurora como dependencias (ver `handler-documento.ts`), Lambda más
    // liviano y sin el timeout largo que necesitaba antes.
    //
    // Bucket dedicado, sin acceso público (BLOCK_ALL -- la URL firmada es lo
    // que da acceso, no el bucket).
    //
    // v1.86 -- decisión de Jorge: estos PDFs no tienen valor pasado un mes
    // (se mandan por WhatsApp en el momento del cierre; nadie los vuelve a
    // pedir semanas después, y el cambio de formato de key de v1.85 ya dejó
    // huérfanos a todos los anteriores a esa fecha -- ver DocumentoReporteKey.ts).
    // En vez de mantenerlos indefinidamente (como se decidió en v1.78,
    // cuando pasaron de vivir 1 día a vivir para siempre), ahora expiran
    // solos a los 30 días vía lifecycle rule de S3 -- cubre tanto los de
    // día (`cierre_dia_...`) como los de turno (`cierre_turno_...`), ambos
    // bajo el mismo prefijo `reportes-dia/`. Sigue con RemovalPolicy.DESTROY
    // + autoDeleteObjects (recurso propio de este stack, no compartido como
    // `notificaciones-bus`) -- destruir el stack sigue destruyendo estos
    // PDFs, son regenerables re-disparando `GenerarReporteDiaDocumento`/
    // `GenerarReporteTurnoDocumento` a mano si hiciera falta.
    const reportesDocumentosBucket = new s3.Bucket(this, 'ReportesDocumentosBucket', {
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      lifecycleRules: [
        {
          prefix: 'reportes-dia/',
          expiration: Duration.days(30),
        },
        // v1.86 -- reporte semanal de compras: retención corta a propósito
        // ("una vez enviado debería desaparecer", decisión de Jorge) --
        // prefijo propio `reportes-semanal/`, sin afectar la regla de
        // arriba. Ver DocumentoReporteKey.ts.
        {
          prefix: 'reportes-semanal/',
          expiration: Duration.days(2),
        },
        // v1.89 -- reporte top-facturas (control antifraude, ver
        // ReporteTopFacturasKey.ts): 30 días, NO 2 como reportes-semanal --
        // a diferencia de ese reporte operativo, este es un registro que
        // puede hacer falta revisar después de la semana en que se generó
        // (seguimiento de un despachador, no "una vez visto se descarta").
        {
          prefix: 'top-facturas/',
          expiration: Duration.days(30),
        },
      ],
    });

    const reportesDiaDocumento = reportesDia.addResource('documento');

    // v1.61 -- bug real de producción, reportado por Jorge al probar este
    // endpoint recién desplegado: `ENOENT: no such file or directory, open
    // '/var/task/data/Helvetica.afm'`. Causa: `pdfkit` NO embebe las 14
    // fuentes estándar de PDF como JS -- son archivos `.afm` (métricas de
    // texto) que carga en tiempo de ejecución desde `<módulo>/data/*.afm`
    // (ruta relativa a su propio `__dirname`). `esbuild` (lo que usa
    // `NodejsFunction` para empaquetar) solo sigue `require`/`import` de
    // JS -- nunca copia archivos no-JS referenciados así, así que el ZIP
    // final tenía `index.js` pero ningún `data/`. Pasaba inadvertido en
    // `cdk synth`/`tsc`/`jest` (los tests unitarios usan fakes, nunca
    // llaman a pdfkit de verdad) -- solo se manifestaba invocando el Lambda
    // real. Fix estándar documentado por CDK para este caso exacto:
    // `bundling.commandHooks.afterBundling` copia `node_modules/pdfkit/js/data`
    // (con los 14 `.afm`) al bundle de salida, sin depender de que esbuild
    // lo entienda.
    const consultaReportesDiaDocumento = new AuthenticatedEndpoint(this, 'ConsultaReportesDiaDocumento', {
      api,
      authorizer,
      resource: reportesDiaDocumento,
      method: 'GET',
      entry: entryDocumentoDe('consulta-reportes'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read',
      environment: {
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
      },
    });

    reportesDocumentosBucket.grantRead(consultaReportesDiaDocumento.fn);

    // --- generarReporteDiaDocumento: Lambda disparado por EventBridge (v1.78) --
    // Genera y sube a S3 los 2 PDFs (individual + CONSOLIDADO) apenas se
    // registra un cierre de día -- ver GenerarReporteDiaDocumento.ts y
    // handler-generar-documento.ts. Distinto de todos los demás Lambdas de
    // este archivo: no tiene ruta de API Gateway ni Cognito Authorizer (no
    // se crea con `AuthenticatedEndpoint`, que asume un método HTTP), su
    // trigger es la `events.Rule` de abajo. SÍ necesita pdfkit (con el mismo
    // hook de `.afm` que este endpoint ya no necesita, ver arriba) y Aurora
    // (para leer el cierre de día recién grabado + los turnos del día).
    const generarReporteDiaDocumento = new NodejsFunction(this, 'GenerarReporteDiaDocumentoFn', {
      entry: entryGenerarDocumentoDe('consulta-reportes'),
      runtime: Runtime.NODEJS_22_X,
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      timeout: Duration.seconds(20),
      environment: {
        ...AURORA_ENV,
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
      },
      bundling: {
        minify: true,
        sourceMap: true,
        commandHooks: {
          beforeBundling(): string[] {
            return [];
          },
          beforeInstall(): string[] {
            return [];
          },
          afterBundling(inputDir: string, outputDir: string): string[] {
            return [`cp -r "${inputDir}/node_modules/pdfkit/js/data" "${outputDir}/data"`];
          },
        },
      },
    });

    reportesDocumentosBucket.grantWrite(generarReporteDiaDocumento);
    dataStack.cluster.grantDataApiAccess(generarReporteDiaDocumento);

    // Regla de EventBridge: filtra el evento `CierreDiaRegistrado` (mismo
    // `Source`/`DetailType` que ya publica `EventBridgeCierreDiaPublisher.ts`
    // en ingest-cierre-dia, best effort) desde `notificacionesBus` hacia este
    // Lambda. `addTarget` ya deja el permiso de invocación de EventBridge ->
    // Lambda resuelto -- no hace falta un `fn.addPermission` a mano.
    new events.Rule(this, 'CierreDiaRegistradoParaReporteDocumento', {
      eventBus: notificacionesBus,
      eventPattern: {
        source: ['FuelHubCloud'],
        detailType: ['CierreDiaRegistrado'],
      },
      targets: [new targets.LambdaFunction(generarReporteDiaDocumento)],
    });

    // --- consulta-reportes: GET /reportes/turno/documento (v1.85) --------------
    // Mismo contrato que /reportes/dia/documento (URL firmada de S3, mismo
    // scope, mismo bucket) -- pedido nuevo de notificaciones-whatsapp: aviso
    // por turno, no solo por día. `estacionCodigo` es SIEMPRE obligatorio acá
    // (ver ObtenerReporteTurnoDocumento.ts) -- no hay modo consolidado, el
    // dueño del grupo no recibe cierres de turno.
    const reportesTurno = reportes.addResource('turno');
    const reportesTurnoDocumento = reportesTurno.addResource('documento');

    const consultaReportesTurnoDocumento = new AuthenticatedEndpoint(this, 'ConsultaReportesTurnoDocumento', {
      api,
      authorizer,
      resource: reportesTurnoDocumento,
      method: 'GET',
      entry: entryTurnoDocumentoDe('consulta-reportes'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read', // mismo scope que el de día -- mismo cliente M2M de notificaciones-whatsapp ya lo tiene
      environment: {
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
      },
    });

    reportesDocumentosBucket.grantRead(consultaReportesTurnoDocumento.fn);

    // --- generarReporteTurnoDocumento: Lambda disparado por EventBridge (v1.85) --
    // Genera y sube a S3 el PDF del turno apenas se registra el cierre --
    // ver GenerarReporteTurnoDocumento.ts y handler-generar-turno-documento.ts.
    // Mismo criterio que generarReporteDiaDocumento arriba (pdfkit + el hook
    // de `.afm` + Aurora), disparado por `CierreTurnoRegistrado` en vez de
    // `CierreDiaRegistrado`.
    const generarReporteTurnoDocumento = new NodejsFunction(this, 'GenerarReporteTurnoDocumentoFn', {
      entry: entryGenerarTurnoDocumentoDe('consulta-reportes'),
      runtime: Runtime.NODEJS_22_X,
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      timeout: Duration.seconds(20),
      environment: {
        ...AURORA_ENV,
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
      },
      bundling: {
        minify: true,
        sourceMap: true,
        commandHooks: {
          beforeBundling(): string[] {
            return [];
          },
          beforeInstall(): string[] {
            return [];
          },
          afterBundling(inputDir: string, outputDir: string): string[] {
            return [`cp -r "${inputDir}/node_modules/pdfkit/js/data" "${outputDir}/data"`];
          },
        },
      },
    });

    reportesDocumentosBucket.grantWrite(generarReporteTurnoDocumento);
    dataStack.cluster.grantDataApiAccess(generarReporteTurnoDocumento);

    new events.Rule(this, 'CierreTurnoRegistradoParaReporteDocumento', {
      eventBus: notificacionesBus,
      eventPattern: {
        source: ['FuelHubCloud'],
        detailType: ['CierreTurnoRegistrado'],
      },
      targets: [new targets.LambdaFunction(generarReporteTurnoDocumento)],
    });

    // --- consulta-reportes: GET /reportes/compras-semanal/documento (v1.86) ----
    // Mismo contrato que /reportes/dia|turno/documento (URL firmada de S3,
    // mismo scope) -- `estacionCodigo` + `fechaInicio` (el lunes); `fechaFin`
    // se calcula del lado del Lambda (+6 días), no es un parámetro -- ver
    // ObtenerReporteComprasSemanalDocumento.ts.
    const reportesComprasSemanal = reportes.addResource('compras-semanal');
    const reportesComprasSemanalDocumento = reportesComprasSemanal.addResource('documento');

    const consultaReportesComprasSemanalDocumento = new AuthenticatedEndpoint(this, 'ConsultaReportesComprasSemanalDocumento', {
      api,
      authorizer,
      resource: reportesComprasSemanalDocumento,
      method: 'GET',
      entry: entryComprasSemanalDocumentoDe('consulta-reportes'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read', // mismo scope que día/turno
      environment: {
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
      },
    });

    reportesDocumentosBucket.grantRead(consultaReportesComprasSemanalDocumento.fn);

    // --- generarReporteComprasSemanal: Lambda por cron (v1.86) -----------------
    // A diferencia de generarReporteDiaDocumento/generarReporteTurnoDocumento
    // (disparados por un evento de negocio), este corre por `schedule` --
    // todos los lunes, genera el Excel de TODAS las estaciones activas y
    // publica `ReporteComprasSemanalRegistrado` por cada una -- ver
    // GenerarReporteComprasSemanalDocumento.ts. Sin el `afterBundling` hook
    // de pdfkit (`exceljs` es JS puro, no carga archivos `.afm` en runtime).
    const generarReporteComprasSemanal = new NodejsFunction(this, 'GenerarReporteComprasSemanalFn', {
      entry: entryGenerarComprasSemanalDe('consulta-reportes'),
      runtime: Runtime.NODEJS_22_X,
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      timeout: Duration.seconds(60), // todas las estaciones activas en una sola corrida, no una por invocación
      environment: {
        ...AURORA_ENV,
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
        EVENTBRIDGE_BUS_NAME: notificacionesBus.eventBusName,
        AMBIENTE: props.ambiente,
      },
    });

    reportesDocumentosBucket.grantWrite(generarReporteComprasSemanal);
    dataStack.cluster.grantDataApiAccess(generarReporteComprasSemanal);
    notificacionesBus.grantPutEventsTo(generarReporteComprasSemanal);

    // Lunes 13:00 UTC = 8:00 hora Perú (UTC-5) -- mismo horario en dev y
    // prod.
    //
    // v1.88 -- `enabled: props.ambiente === 'prod'` agregado tras bug real
    // reportado por notificaciones-whatsapp el 12 oct: el razonamiento
    // original de este comentario ("cada ambiente lee su propia Aurora, no
    // hay riesgo de dos ambientes compitiendo por el mismo recurso
    // externo") solo miraba el lado de los DATOS -- sí, cada ambiente lee
    // su propia Aurora, eso nunca fue el problema. El problema es que
    // ambos ambientes PUBLICAN al mismo `notificaciones-bus` compartido
    // (ver `notificacionesBus` arriba) -- el cron corrió en dev Y en prod
    // el mismo lunes 8am, publicando dos juegos de `estacionId` distintos
    // bajo el mismo `Source` literal, indistinguibles para las reglas de
    // notificaciones-whatsapp. Ahora solo corre en prod; el fix de
    // `fuenteEventBridgePara` (`@fuelhub/shared-kernel`, ver
    // EventBridgeReporteComprasSemanalPublisher.ts) queda como segunda
    // barrera por si este Lambda se invoca a mano en dev para debugging.
    new events.Rule(this, 'GenerarReporteComprasSemanalSchedule', {
      schedule: events.Schedule.cron({ weekDay: 'MON', hour: '13', minute: '0' }),
      enabled: props.ambiente === 'prod',
      targets: [new targets.LambdaFunction(generarReporteComprasSemanal)],
    });

    // --- ingest-reporte-top-facturas: POST /reportes/top-facturas (v1.89) ------
    // Control antifraude pedido por Jorge: `fuelhub-local` calcula, con su
    // propia base local, el top-20 semanal de clientes por facturación y
    // qué despachador generó cada factura -- fuelhub-core no tiene (ni
    // necesita) visibilidad de los datos de venta de fuelhub-local para
    // calcular esto, solo recibe el resultado ya armado.
    //
    // A diferencia de GenerarReporteComprasSemanal (cron de este lado), acá
    // NO hay cron propio -- es push-based, igual que cierres-dia/turno: el
    // propio POST de fuelhub-local dispara el guardado y la notificación.
    // Esto evita a propósito el problema de sincronización "¿el cron de acá
    // corre antes de que el job de allá haya terminado?" (discutido con
    // Jorge) -- no hay nada de este lado adivinando una hora fija.
    //
    // Idempotente por `Idempotency-Key` (igual que cierres-dia/turno, NO
    // como ingest-comprobante-pdf): el PUT a S3 ya sería idempotente por sí
    // solo, pero publicar el evento es un efecto secundario que SÍ se
    // duplicaría con un reintento HTTP sin esto -- ver la nota de cabecera
    // de RegistrarReporteTopFacturas.ts.
    const reportesTopFacturas = reportes.addResource('top-facturas');

    const ingestReporteTopFacturas = new AuthenticatedEndpoint(this, 'IngestReporteTopFacturas', {
      api,
      authorizer,
      resource: reportesTopFacturas,
      method: 'POST',
      entry: entryDe('ingest-reporte-top-facturas'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      // Reusa cierres.write a propósito, mismo criterio documentado en
      // SPEC-ingest-comprobante-pdf.md sección 3: funciona de inmediato con
      // las credenciales M2M que fuelhub-local ya tiene en producción.
      requiredScope: 'fuelhub-api/cierres.write',
      environment: {
        ...AURORA_ENV,
        IDEMPOTENCY_TABLE_NAME: dataStack.idempotencyTable.tableName,
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
        EVENTBRIDGE_BUS_NAME: notificacionesBus.eventBusName,
        AMBIENTE: props.ambiente,
      },
    });

    reportesDocumentosBucket.grantWrite(ingestReporteTopFacturas.fn);
    dataStack.cluster.grantDataApiAccess(ingestReporteTopFacturas.fn);
    dataStack.idempotencyTable.grantReadWriteData(ingestReporteTopFacturas.fn);
    notificacionesBus.grantPutEventsTo(ingestReporteTopFacturas.fn);

    // --- consulta-reportes: GET /reportes/top-facturas/documento (v1.89) -------
    // Botón "Ver reporte" de notificaciones-whatsapp -- mismo criterio que
    // día/turno/compras-semanal (comentario de Jorge: el Excel lo genera y
    // guarda fuelhub-core, notificaciones-whatsapp solo pide la URL firmada,
    // no arma su propio reporte a partir del resumen del evento). Sin
    // Lambda de generación propio en este servicio (a diferencia de
    // dia/turno) -- el Excel ya lo generó y subió ingest-reporte-top-facturas
    // en el mismo POST, ver RegistrarReporteTopFacturas.ts.
    const reportesTopFacturasDocumento = reportesTopFacturas.addResource('documento');

    const consultaReportesTopFacturasDocumento = new AuthenticatedEndpoint(this, 'ConsultaReportesTopFacturasDocumento', {
      api,
      authorizer,
      resource: reportesTopFacturasDocumento,
      method: 'GET',
      entry: entryTopFacturasDocumentoDe('consulta-reportes'),
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      requiredScope: 'fuelhub-api/cierres.read', // mismo scope que día/turno/compras-semanal
      environment: {
        REPORTES_BUCKET_NAME: reportesDocumentosBucket.bucketName,
      },
    });

    reportesDocumentosBucket.grantRead(consultaReportesTopFacturasDocumento.fn);

    // --- ingestCompraCorreo: Lambda por cron (v1.81, sin ruta de API) ----------
    // Lee facturas de proveedores de un buzón de Gmail (etiqueta
    // "FuelHub/Proveedores", creada a mano por Jorge) y registra la compra
    // sola -- ver ProcesarFacturaProveedorCorreo.ts (ingest-compra-correo).
    // Mismo criterio que generarReporteDiaDocumento arriba: no es un
    // AuthenticatedEndpoint (no tiene ruta HTTP), su trigger es un
    // events.Rule -- acá con `schedule` (EventBridge Scheduler / cron) en
    // vez de un eventPattern de negocio.
    //
    // v1.82 -- multiempresa real: ya NO hay un único secreto de Gmail por
    // grupo/ambiente. Cada estación (o grupo de estaciones que comparten
    // buzón) tiene el suyo. CDK no puede otorgar permisos a secretos que
    // todavía no existen ni conoce en tiempo de síntesis, así que en vez de
    // importar un secreto puntual y darle `grantRead`, se le da al Lambda
    // un permiso de IAM con un patrón de ARN -- cualquier secreto bajo el
    // prefijo `fuelhubcore/<grupo>/<ambiente>/gmail-proveedores/*` (uno por
    // buzón, creado por `scripts/gmail-oauth-setup.mjs --buzon <slug>`).
    //
    // v1.84 -- qué (secreto, etiqueta) sondear por estación YA NO sale de
    // una tabla Postgres (`estaciones_correo_proveedores`, migración
    // 1788800000000, borrada por 1789000000000) -- vive como código
    // versionado en `services/ingest-compra-correo/src/config/estacionesCorreoProveedores.ts`
    // (hallazgo real de Jorge: leer esa tabla en Aurora INCONDICIONALMENTE
    // en cada corrida del cron, antes de mirar Gmail, despertaba Aurora
    // Serverless v2 -- `minCapacity 0` -- cada 30 min aunque no hubiera
    // correo nuevo). Alta de una empresa/buzón nuevo pasa a ser: correr el
    // script con su `--buzon`, agregar la entrada en ese archivo de config,
    // commit + push -- ya NO es "cero redeploy" como con la tabla (el
    // pipeline despliega solo a dev y pide aprobación para prod, igual que
    // cualquier otro cambio de código).
    const ingestCompraCorreo = new NodejsFunction(this, 'IngestCompraCorreoFn', {
      entry: entryDe('ingest-compra-correo'),
      runtime: Runtime.NODEJS_22_X,
      projectRoot: REPO_ROOT,
      depsLockFilePath: DEPS_LOCK_FILE_PATH,
      timeout: Duration.seconds(60),
      environment: AURORA_ENV,
    });

    dataStack.cluster.grantDataApiAccess(ingestCompraCorreo);
    ingestCompraCorreo.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['secretsmanager:GetSecretValue'],
        resources: [
          `arn:aws:secretsmanager:${this.region}:${this.account}:secret:fuelhubcore/${props.grupoId}/${props.ambiente}/gmail-proveedores/*`,
        ],
      })
    );

    // Cada 30 minutos en prod -- suficiente para una capacidad que
    // reemplaza digitación manual (no hay urgencia de segundos/minutos como
    // sí la tendría, por ejemplo, alertar sobre un cierre). En dev, cada 3
    // minutos cuando está prendido -- pedido explícito de Jorge para poder
    // probar el flujo completo (etiquetar un correo -> ver la compra
    // aparecer) sin esperar media hora por vuelta.
    //
    // `cronCorreoHabilitadoEnDev = false` -- APAGADO por defecto (pedido
    // explícito de Jorge, v1.81, tras la primera prueba end-to-end
    // exitosa). Dos motivos: (1) con un cron cada 3 minutos, Aurora dev
    // (modo scale-to-zero, sección 2.5/18) nunca llega a apagarse -- queda
    // encendida 24h al piso mínimo, que es la parte más cara de la factura
    // de AWS según la sección 10; (2) dev y prod leen el MISMO buzón real
    // de Gmail (un solo buzón compartido para todo el grupo, no uno por
    // ambiente) -- con ambos crones activos compiten por el mismo correo,
    // y el que gane la carrera puede terminar registrando una factura real
    // en la base de dev en vez de la de prod. Para una próxima sesión de
    // pruebas: cambiar esta constante a `true`, hacer push, probar, y
    // volver a ponerla en `false` al terminar.
    const cronCorreoHabilitadoEnDev = false;

    new events.Rule(this, 'IngestCompraCorreoSchedule', {
      schedule: events.Schedule.rate(
        Duration.minutes(props.ambiente === 'prod' ? 30 : 3)
      ),
      enabled: props.ambiente === 'prod' || cronCorreoHabilitadoEnDev,
      targets: [new targets.LambdaFunction(ingestCompraCorreo)],
    });

    // --- Grants IAM (sección 6.2, principio de mínimo privilegio) --------------
    // v1.66 agrega IngestCompraActualizar (PUT /compras/{id}), y v1.67 agrega
    // IngestCompraListar/IngestCompraObtener (GET /compras, GET
    // /compras/{id}) -- las tres reusan `ingestCompra.fn`, ninguna suma un
    // Lambda nuevo a la lista de abajo. v1.69 agrega `ingestComprobantePdf`
    // (PUT /comprobantes/{numeracion}/pdf) -- deliberadamente AFUERA de este
    // loop: no toca Aurora, así que no necesita `grantDataApiAccess`. Su
    // único grant es `comprobantesPdfBucket.grantWrite(...)`, ya hecho junto
    // a su definición más arriba. v1.72 agrega `consultaComprobante`
    // (GET /comprobantes/{numeracion}) con el mismo criterio -- tampoco toca
    // Aurora, su unico grant es `comprobantesPdfBucket.grantRead(...)`, ya
    // hecho junto a su definicion mas arriba. v1.78 saca a
    // `consultaReportesDiaDocumento` de este loop (dejó de tocar Aurora, ver
    // la nota grande de arriba) y agrega `generarReporteDiaDocumento` --
    // ese SÍ necesita `grantDataApiAccess`, pero se le da directo junto a su
    // definición más arriba (no es un `AuthenticatedEndpoint`, no calza en
    // este loop que itera `.fn` de ese Construct). v1.79 agrega
    // `consultaComprobantesPeriodo` (GET /comprobantes/consulta) con el
    // mismo criterio que ingestComprobantePdf/consultaComprobante -- tampoco
    // toca Aurora, su único grant es `comprobantesPdfBucket.grantReadWrite(...)`,
    // ya hecho junto a su definición más arriba.

    for (const endpoint of [
      ingestCierreTurno,
      ingestCierreDia,
      ingestCompra, // cubre también IngestCompraActualizar/IngestCompraListar/IngestCompraObtener (mismo fn)
      consultaCierresTurno, // cubre también ConsultaCierresDia (mismo fn)
      consultaCierreTurnoDetalle,
      adminTanquesListar, // cubre también AdminTanquesActualizar (mismo fn)
      consultaReportesMargen, // cubre también ConsultaReportesAbastecimiento y ConsultaReportesDia (mismo fn)
    ]) {
      dataStack.cluster.grantDataApiAccess(endpoint.fn);
    }

    dataStack.idempotencyTable.grantReadWriteData(ingestCierreTurno.fn);
    dataStack.idempotencyTable.grantReadWriteData(ingestCierreDia.fn);

    notificacionesBus.grantPutEventsTo(ingestCierreDia.fn);
    notificacionesBus.grantPutEventsTo(ingestCierreTurno.fn); // v1.85 -- CierreTurnoRegistrado

    // ApiUrl -- v1.51, agregado para que `scripts/smoke-test.mjs` (12.3/12.6)
    // pueda descubrir la URL real del API Gateway por CloudFormation en vez
    // de necesitar que alguien la pegue a mano — mismo criterio que
    // `ClusterArn`/`SecretArn`/`DatabaseName` de `data-stack.ts` (v1.50).
    // `this.api.url` ya incluye el stage (`.../dev/` o `.../prod/`) con "/"
    // final.
    new CfnOutput(this, 'ApiUrl', { value: this.api.url });
  }
}
