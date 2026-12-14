# Médicos derivantes

En **Admin → Profesionales** la pestaña inicial sigue siendo **Kinesiólogos**.
**Médicos** muestra las identidades obtenidas de las recetas, consultas y
tratamientos confirmados, y el importe recaudado atribuible a cada médico.
Los tres valores abren un detalle paginado con fecha del turno, paciente,
servicio, acuerdo e importe cobrado. El médico también aparece en Turnos.

## Extracción y revisión

- Usa `OPENAI_API_KEY`, la misma credencial del bot. El modelo se toma de
  `OPENAI_MEDICAL_ORDER_MODEL`, luego `OPENAI_BOT_MODEL`, y por defecto
  `gpt-4.1-mini`. Requiere un modelo con visión y entradas PDF en Responses.
- `MEDICAL_ORDER_OCR_ENABLED=false` desactiva el worker. Sin credencial tampoco
  hace llamadas; admin informa que la lectura no está disponible.
- Las recetas PDF/JPG/PNG/WebP se envían al proveedor de IA ya configurado,
  como datos base64 privados, con `store:false`. Son llamadas adicionales a la
  API, sujetas a la facturación de esa cuenta. No se publican URLs de archivos.
- No se procesa una receta hasta que está vinculada a una reserva. Se extraen
  sólo nombre del prescriptor, confianza y su rol de emisor; no se guarda una
  transcripción clínica. La receta original conserva su almacenamiento privado.
- La cola se revisa al arrancar y cada 30 segundos, con hasta tres recetas por
  pasada, timeout de 45 segundos por lectura y máximo tres intentos. Un error no
  bloquea ni cancela la reserva. Los procesos recuperan leases vencidos.
- Se normalizan títulos, tildes, espacios y el orden nombre/apellido para
  reutilizar identidades. Los nombres similares ayudan a una segunda lectura de
  la receta; si compiten varias identidades o persiste la duda, se requiere revisión.
- **Recetas por revisar** muestra casos ambiguos o fallidos ya vinculados a
  turnos. Desde allí o desde el detalle de un turno, un admin puede abrir el
  documento, elegir un médico existente, ingresar un nombre nuevo o marcar que
  no se identifica. Las correcciones quedan auditadas y prevalecen sobre el OCR.
- Cada archivo guardado tiene una sola extracción, compartida por los turnos
  que lo utilizan. Una corrección actualiza la atribución de todos esos turnos.
  Sin receta se muestra **Sin receta**; nunca se inventa una derivación.

Desde la sala de espera o la gestión del turno, el paciente puede usar **Subir receta**
o **Cambiar receta**. Al guardar el archivo, el turno pasa a la nueva receta y queda
pendiente de lectura. Si el nombre es dudoso, pasa a revisión. Los reportes atribuyen
el turno y su recaudación al médico de la receta vigente. Los estudios se cargan por separado.

## Estadísticas

- Consultas/tratamientos cuentan reservas con estado `confirmed`, separadas por
  el tipo de servicio conservado al crear el turno. Una reprogramación conserva
  el mismo turno y no duplica el conteo.
- El tipo se configura en **Servicios → Tipo de servicio**. La migración marca
  como tratamiento los servicios usados por acuerdos de tratamiento directo;
  los restantes empiezan como consulta. Cambiarlo afecta reservas nuevas.
- Recaudación suma `approved` y `agreement_api_paid`, deduciendo devoluciones
  aprobadas. Los pagos simulados, de sandbox, pendientes, rechazados, devueltos
  por completo y contracargos aportan cero. Nómina/gratuitos también aportan cero.
- Un turno cancelado que aún conserva un cobro se incluye en recaudación hasta
  que se apruebe la devolución, pero no en los conteos de reservas confirmadas.
- Es recaudación bruta menos devoluciones, antes de comisiones del procesador.
  Se limita a pagos registrados en Reku; los enlaces de pago externos sin una
  confirmación registrada no permiten atribuir recaudación automáticamente.

## Migración y pruebas

`032_referring_doctors.sql` crea las identidades y la cola, vincula las recetas
existentes y agrega triggers para altas web y API. Las recetas históricas con
reserva entran en la misma cola al desplegar. No se vuelve a procesar un archivo
ya resuelto. No modifica los datos originales de turnos, recetas o pagos.

Las pruebas unitarias cubren nombres, ambigüedades, datos del paciente, formato
del proveedor y la UI. `integration/referring-doctors.test.mjs` verifica en
PostgreSQL la atribución compartida, correcciones concurrentes, reintentos,
permisos, clasificación, paginación y conciliación de totales/detalle.
Las pruebas automáticas utilizan recetas y respuestas OCR sintéticas, sin
enviar documentación real al proveedor.

Documentación del proveedor para entradas
[PDF](https://developers.openai.com/api/docs/guides/file-inputs) e
[imágenes](https://developers.openai.com/api/docs/guides/images-vision).
