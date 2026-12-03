# Fotografías de la JnJ Guatemala

Aplicación web en español para recibir fotografías desde un único QR. React y Vite sirven la interfaz. La API NestJS usa PostgreSQL con Prisma y almacena las fotos y miniaturas en disco privado o en un bucket compatible con S3. Un proceso trabajador usa PostgreSQL como cola de exportaciones y limpieza.

## Desarrollo en Windows

Abre la carpeta en Visual Studio Code y usa una terminal PowerShell. Requisitos: Node.js 24, npm y PostgreSQL 17. Puedes utilizar PostgreSQL instalado o Docker Desktop con el motor de contenedores Linux activo. Si ya hay un PostgreSQL en el puerto 5432, usa ese servicio con una base propia o cambia el puerto de Compose y `DATABASE_URL`.

```powershell
Copy-Item .env.example .env
code .env
npm.cmd ci
docker compose up -d db
npm.cmd run db:deploy
npm.cmd run organizer -- coordinacion
npm.cmd run dev
```

Antes de iniciar PostgreSQL, cambia el valor de ejemplo de `POSTGRES_PASSWORD` y usa el mismo valor en `DATABASE_URL`. Codifica caracteres reservados de la contraseña si los incluyes en la URL. Con PostgreSQL instalado, omite Docker y crea una base y un rol propios desde tu administración de PostgreSQL. La creación del organizador solicita dos veces la contraseña sin mostrarla ni guardarla en el historial. Cada organizador debe tener su propia cuenta y contraseña. Para revocar una cuenta, pide a un administrador autorizado que retire su cuenta de la tabla Organizer. Antes de eliminar una cuenta con exportaciones, deja que sus trabajos caduquen o registra sus claves en `Garbage` dentro de la misma transacción para limpiar los archivos.

Abre [el formulario local](http://localhost:5173/) y [el panel](http://localhost:5173/organizadores). En otra terminal ejecuta `npm.cmd run worker`. Verifica la conexión con `Invoke-RestMethod http://localhost:5173/api/health`. El endpoint comprueba la base y el almacenamiento. El trabajador debe estar activo para preparar y limpiar descargas.

Para servir la interfaz compilada desde NestJS, ejecuta `npm.cmd run build`, cambia `PUBLIC_URL` a `http://localhost:3000` y ejecuta `npm.cmd start`. El navegador y `PUBLIC_URL` deben usar el mismo origen, incluidos puerto y protocolo. Si se abre una URL distinta, el envío recibe un 403.

## QR y pruebas con celulares

Al elegir un turno, la proyección incluye sus fotos automáticamente. Puedes ocultar una foto desde la galería o desde la proyección y volver a incluirla desde la galería. Si la foto lleva una frase, revisa el texto y pulsa **Aprobar frase** si quieres incluirla.

Elige el turno en la barra de proyección. En **Configurar**, ajusta la duración por imagen y elige nombre completo, primer nombre o solo la foto. Usa **Editar horario y cupo** si necesitas cambiar un QR que ya imprimiste. El QR conserva su URL y las fotos recibidas siguen contando para el cupo actualizado.

Para el ensayo con el equipo, usa la URL HTTPS de prueba en Android y iPhone. Escanea el QR general, prueba la cámara frontal y trasera y envía una foto con frase. Usa además un QR de turno abierto para revisar su horario y cupo. Interrumpe la conexión durante la carga, restablécela y reintenta desde la misma pestaña. Confirma que solo se registre un envío y se descuente un cupo. En otra pestaña, aprueba la foto y la frase, proyéctalas en la pantalla del evento y comprueba que **Ocultar de la proyección** la retire mientras el carrusel está abierto.

En **Control de turnos y códigos QR → Crear código QR**, escribe un nombre, el inicio y el cierre en hora de Guatemala y un cupo de 1 a 15 fotos por navegador. Cada QR creado desde el panel lleva su propio cupo. Descarga el PNG desde ese mismo apartado. La URL codificada se toma de `PUBLIC_URL`; configura el dominio público antes de generar los QR destinados a teléfonos.

Los turnos acumulan el cupo por navegador. Los límites acumulados son 10, 20, 30 y 40 fotos respectivamente. Por ejemplo, si envías 6 en el primer turno, tendrás 14 disponibles durante el segundo, descontando siempre las fotos ya guardadas de los turnos del evento. El QR general tiene su propio cupo.

El panel privado tiene un carrusel aleatorio y permite guardar notas de organización desde el detalle de cada fotografía.

En **Control de turnos y códigos QR**, los organizadores pueden pausar o reanudar cada turno y agregar de 1 a 180 minutos al cierre. Si el turno ya cerró, la ampliación se cuenta desde el momento de guardar. Los QR existentes conservan su URL. El panel también permite activar o desactivar el QR general si `GENERAL_UPLOADS` lo permite.

En la galería, elige un turno y pulsa **Filtrar** antes de preparar el ZIP o exportar el CSV. **Sin turno registrado** permite consultar fotos guardadas antes de que se incorporara la clasificación por turno.

Con el dominio HTTPS definitivo, escanea un QR en Android y en iPhone. Revisa la hora de apertura, prueba ambas cámaras, desconecta y recupera la red durante un envío de prueba, y comprueba que el cupo solo se descuente una vez. Abre después el panel y verifica que esa foto aparezca al filtrar el turno y esté incluida en su ZIP.

Genera los cuatro QR con `npm.cmd run qr -- --turnos`. Cada QR abre una ruta `/turno/1` a `/turno/4` con 10 fotos por navegador durante su horario en Guatemala. Los QR 1 a 3 corresponden al 19 de diciembre de 2026 y el QR 4 al 20. La hora final anotada incluye ese minuto completo, salvo medianoche, que marca el inicio del día siguiente y el cierre del tercer turno. El QR general conserva su cupo configurable. Si necesitas que toda la recepción se limite a los horarios del evento, usa los QR de turno y deshabilita la recepción general con `GENERAL_UPLOADS=false`.

En el panel de organizadores, abre **Límite de fotografías por navegador**, elige un valor de 1 a 10 y guarda. Una instalación nueva empieza con 1. El límite es global y cuenta los envíos ya guardados, incluso si después se elimina una fotografía. Reducirlo conserva los registros existentes.

El formulario permite abrir la cámara frontal para selfies o la cámara trasera que el teléfono expone al navegador. También permite cambiar de cámara durante la vista previa y elegir un archivo.

El nombre, el departamento, el municipio y la parroquia se recuperan al recargar el formulario en la misma pestaña. El formulario lista solo los municipios del departamento seleccionado, según el [catálogo de MINFIN](https://github.com/minfin-bi/Mapas-TopoJSON-Guatemala). Cada carga nueva requiere seleccionar o tomar su foto.

```powershell
npm.cmd run qr
```

El comando codifica la URL completa de `PUBLIC_URL`. Para desarrollo escribe `jnj-qr-provisional.png` si la URL usa HTTP o una direcci?n local. Define QR_PROVISIONAL=true para identificar expl?citamente un QR de ensayo. Un teléfono que escanea un QR con `localhost` apunta a sí mismo. Para ensayar desde celulares, configura un hostname accesible por el teléfono y un proxy HTTPS con certificado de confianza para el dispositivo, actualiza `PUBLIC_URL` y vuelve a generar el QR. Usa la interfaz compilada desde la API para este ensayo. HTTP en `localhost` funciona para la cámara del equipo local por ser un contexto seguro. La selección manual de foto está disponible si se deniega el permiso de cámara o la cámara falla. Los formatos que el dispositivo no pueda decodificar deberán convertirse a JPEG o PNG antes de seleccionarlos.

El límite depende de una cookie persistente HttpOnly con un identificador aleatorio. El servidor almacena su huella y PostgreSQL aplica una restricción única. Abrir el formulario no utiliza el cupo. Un envío repetido con la misma clave recupera la confirmación si se guardó. La interfaz conserva los campos y la imagen en la pestaña mientras esta permanezca abierta. Borrar los datos del sitio o cambiar de navegador permite volver a enviar. Una red Wi‑Fi compartida admite navegadores distintos. El límite puede conservarse tras la eliminación de la foto con un registro reducido que retiene el identificador derivado, la clave de reintento, el ID y las fechas operativas.

## Pruebas reproducibles

Crea una base local desechable llamada **jnj_test**. Las pruebas borran todos sus registros antes y después. En esta sesión de PowerShell:

```powershell
$env:TEST_DATABASE_URL = 'postgresql://jnj:CONTRASEÑA@127.0.0.1:5432/jnj_test'
$env:DATABASE_URL = $env:TEST_DATABASE_URL
npm.cmd run db:deploy
Remove-Item Env:DATABASE_URL
npm.cmd test
```

La suite levanta su propia API y trabajador, usa almacenamiento aislado y verifica autenticación, CSRF, acceso privado, metadatos, simultaneidad, reintento tras fallo de almacenamiento, descargas y revocación por eliminación. Usa datos sintéticos y una base real.

### Escenario de carga

En terminales separadas, utiliza otra base local desechable, una ruta privada nueva y la versión de privacidad `carga-sintetica-1`. Ajusta `DATABASE_URL`, `STORAGE_PATH`, `PUBLIC_URL=http://127.0.0.1:3000` y `PRIVACY_VERSION` en el entorno de la API. Aplica las migraciones a esa base e inicia la API. El generador exige un destino local y una versión que empiece por `carga-`. Cada participante sintético tiene su propia cookie y clave de idempotencia. Las cargas escriben archivos y registros reales en el entorno de ensayo.

```powershell
npm.cmd run load -- http://127.0.0.1:3000 100 4
npm.cmd run load -- http://127.0.0.1:3000 1000 16
npm.cmd run load -- http://127.0.0.1:3000 10000 32
```

Los dos últimos argumentos representan participantes totales y concurrencia de usuarios virtuales. Compara la tasa de confirmaciones, los percentiles p95/p99, los reintentos y el máximo de solicitudes de carga en vuelo. Un 429 indica que actuó el límite de admisión de la API en esa configuración. Conviene observar también CPU, RAM, tamaño de las fotos, uso del disco, conexiones a PostgreSQL y latencia del almacenamiento. Compara las confirmaciones con los registros guardados y repite con fotos sintéticas del tamaño esperado y una red equivalente a la del evento. La imagen incluida en el escenario comprime mucho y el resultado de un ensayo local es específico de esa ejecución. Define los objetivos de latencia y éxito y mide con la infraestructura final equivalente antes de dimensionar el evento.

## Publicación

1. Configura PostgreSQL privado con credenciales nuevas, TLS según el proveedor y copias cifradas. Usa un rol de aplicación con acceso a las tablas necesarias y un rol separado para migraciones cuando sea posible. Configura `DATABASE_URL` y aplica `npm.cmd run db:deploy` en una instancia administrativa antes de actualizar los procesos.
2. Usa un bucket privado y `STORAGE_DRIVER=s3`. Configura `S3_BUCKET`, `S3_REGION` y, para proveedores compatibles, `S3_ENDPOINT` y `S3_FORCE_PATH_STYLE` según su documentación. Desactiva acceso público y usa rol de instancia o variables estándar del SDK de AWS para las credenciales. Concede lectura, escritura y borrado de los prefijos `photos/` y `exports/`, permisos de carga multiparte y permiso para comprobar el bucket. Añade una política para abortar multipartes incompletos. Si usas versionado, incluye las versiones antiguas en la política aprobada de conservación y borrado. Las imágenes se transmiten por la API después de verificar sesión.
3. Define `NODE_ENV=production` y `PUBLIC_URL` con el origen HTTPS definitivo. Instala y compila con `npm ci` y `npm run build` antes de iniciar el servicio. Ejecuta `npm start` y `npm run worker` como servicios separados con reinicio automático y el mismo entorno. El trabajador usa disco temporal para preparar archivos, por lo que necesita espacio privado suficiente para una descarga por lotes. Mantén API, DB y almacenamiento cercanos.
4. Termina TLS en el proxy inverso, conserva el encabezado `Origin`, limita el cuerpo a `MAX_UPLOAD_MB` más margen multipart y configura un tiempo de espera coherente con cinco minutos para cargas y con el tiempo esperado de descarga. Sirve la aplicación y `/api` con el mismo origen y excluye `/api` del caché del CDN. La API escucha en loopback por defecto. Si el proxy está en otra red privada, configura `BIND_HOST` y la red apropiada. El proxy es el único servicio expuesto. Usa `/api/health` para monitorizar disponibilidad y supervisa el proceso del trabajador y los errores genéricos sin registrar cookies ni formularios.
5. Crea organizadores autorizados, prueba su acceso, y genera el QR final solo después de verificar el dominio en teléfonos. Verifica HTTPS, cámara, archivo alternativo, envíos simultáneos, filtros, descarga y eliminación, tanto en Android como en iOS.

La API limita las cargas simultáneas por proceso y las tentativas por navegador. La cola limita las exportaciones por cuenta. El trabajador reintenta exportaciones fallidas hasta tres veces y conserva descargas listas 24 horas. Una eliminación retira inmediatamente el registro y revoca exportaciones activas o preparadas. El trabajador retira objetos borrados o reservados sin referencia después de un margen de 90 minutos, más el tiempo de procesamiento de la cola de limpieza. Una descarga ya iniciada o guardada por un organizador debe manejarse según el procedimiento del evento.

## Copias de seguridad y restauración

Coordina una ventana de mantenimiento para copias coherentes de base y archivos. Detén las escrituras de la API y el trabajador. Genera un dump en formato personalizado con herramientas PostgreSQL de la versión adecuada y copia el bucket privado o el directorio privado en la misma ventana.

```powershell
pg_dump --format=custom --file=jnj.dump --host=127.0.0.1 --username=ROL_RESPALDO jnj
pg_restore --exit-on-error --no-owner --host=127.0.0.1 --username=ROL_RESTAURACION --dbname=jnj_restaurada jnj.dump
```

Configura autenticación con el mecanismo del proveedor o el fichero de contraseñas protegido de PostgreSQL. Cifra y restringe las copias, registra la fecha y aplica el vencimiento aprobado. Restaura la base y los archivos a destinos privados aislados, conserva exactamente las claves de objeto y ejecuta `npm.cmd run db:deploy` si faltan migraciones. Revoca sesiones restauradas antes de habilitar el nuevo entorno. Verifica recuentos, consentimiento, visualización de fotos y miniaturas, y prueba un envío nuevo con datos sintéticos. Conserva un procedimiento para reconciliar eliminaciones ocurridas después del punto de restauración y verifica periódicamente una restauración completa.

## Configuraciones pendientes antes del evento

- Aprobar el aviso definitivo, incluyendo responsable, finalidad, plazo y correo o canal de contacto. Actualizar `PRIVACY_*`, la versión y el procedimiento para menores aprobado por la organización. Registrar el circuito de solicitudes de eliminación y definir quién ejecuta la purga de registros, archivos y copias según el plazo acordado. Cambiar `PRIVACY_APPROVED=true` solo después de esa aprobación. En producción el formulario de recepción queda deshabilitado mientras falte el visto bueno configurado.
- Revisar la identidad de la 8.ª JnJ en pantallas de distintos tamaños. El logotipo y Poppins se sirven desde `public/brand/`, y los colores de la interfaz se configuran en `src/style.css`.
- Confirmar dominio, TLS, bucket y roles, retención y copias, supervisión del trabajador, volumen esperado, pruebas de escala y QR final.

## Problemas comunes

| Síntoma | Qué revisar |
| --- | --- |
| `P1000` o fallo de conexión | Credenciales y puerto en `DATABASE_URL`, estado de PostgreSQL y contraseña del volumen de Docker. Cambiar la variable de Compose no cambia automáticamente la contraseña de un volumen inicializado. |
| Error de scripts de PowerShell | Ejecuta `npm.cmd` y `npx.cmd` desde la carpeta raíz del proyecto. |
| La cámara no aparece | Permisos del navegador y HTTPS de confianza en el teléfono. Puedes seleccionar una foto desde el formulario. |
| API devuelve 403 en un envío | El origen que abriste debe coincidir con `PUBLIC_URL`. |
| Descarga en cola | Verifica `npm.cmd run worker`, espacio temporal y permisos sobre almacenamiento. |
| Error tras una carga | Conserva la pestaña abierta y reintenta desde el mismo formulario. |
