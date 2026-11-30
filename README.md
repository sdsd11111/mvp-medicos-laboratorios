# Demo MÉDCOS

Demo de atención para laboratorio clínico con datos, pagos y resultados ficticios. Usa Node.js, Express, SQLite integrado en Node y Socket.IO. Los recursos del navegador se sirven desde la laptop.

## Arranque

Con Node.js 24 o posterior, ejecuta desde esta carpeta:

```powershell
npm ci
npm test
npm start
```

| Pantalla | Dirección en la laptop |
| --- | --- |
| Índice de pantallas | http://localhost:3000/demo.html |
| Kiosco | http://localhost:3000/ |
| TV de sala de espera | http://localhost:3000/tv.html |
| Ventanilla 1 | http://localhost:3000/ventanilla.html?v=1 |
| Ventanilla 2 | http://localhost:3000/ventanilla.html?v=2 |
| Seguimiento móvil | Se abre al escanear el QR del turno |

Cada paso del kiosco tiene una dirección propia bajo `/kiosco/`: `cedula`, `registro`, `servicios`, `examenes`, `pago`, `retiro` y `turno`. El índice abre cada paso en una pestaña nueva con datos de muestra. Durante el recorrido normal, la pestaña conserva la sesión entre páginas y la borra al volver al inicio o tras 30 segundos de inactividad. El número y el QR aparecen cuando se emite un turno. El seguimiento móvil recibe actualizaciones en tiempo real y consulta el estado cada cinco segundos.

El servidor guarda la base en `data/medcos.sqlite` y numera los turnos por día en la zona horaria de Bogotá. La variable `PORT` permite cambiar el puerto.

## Acceso desde tablet y celular

**Red local.** Conecta los dispositivos a la misma red y abre el kiosco y las ventanillas usando la IPv4 de la laptop. Si abres el kiosco en la laptop con `localhost`, indica la dirección de la red al iniciar el servidor para que el QR pueda abrirse en otro dispositivo.

```powershell
$env:DEMO_BASE_URL = "http://192.168.1.10:3000"
npm start
```

Sustituye la IP del ejemplo por la IPv4 de tu laptop. Si la tablet no conecta, comprueba que la red permite comunicación entre dispositivos y que Windows permite el puerto de la demo en el perfil de red privada.

**Otras redes.** Con internet y un agente ngrok configurado, ejecuta `ngrok http 3000` en una segunda terminal. Usa la URL HTTPS de ngrok en los dispositivos externos. Para que el QR y los enlaces de WhatsApp del kiosco local usen la URL del túnel, inicia el servidor con esa URL en `DEMO_BASE_URL`. Cierra el túnel al terminar la demo.

En esta laptop, el ejecutable de ngrok está instalado en la carpeta de paquetes de WinGet. Si PowerShell no reconoce el comando, puedes iniciarlo con su ruta:

```powershell
$ngrokDir = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
$ngrokExe = Get-ChildItem -LiteralPath $ngrokDir -Filter ngrok.exe -Recurse | Select-Object -First 1
& $ngrokExe.FullName http 3000
```

## Guion de presentación

1. Abre la TV y las dos ventanillas. Deja la TV a pantalla completa.
2. En el kiosco, ingresa `9000000099` y registra un nombre inventado. Si ya usaste ese número durante un ensayo, usa otra cédula ficticia de diez dígitos.
3. Selecciona Glucosa y TSH, revisa el total y confirma un pago simulado. Comprueba que el turno aparece en la TV.
4. Escanea el QR desde el celular. Pulsa **Siguiente** en una ventanilla. La TV destaca el turno y el celular indica a cuál ventanilla acudir.
5. Finaliza la sesión del kiosco. Entra como **Andrea Demo** con `9000000001`. Abre **Retirar resultados** y muestra **Ver**, **Imprimir** y el enlace de **WhatsApp**.
6. Pulsa **Solicitar turno de retiro**. Llama este turno desde la misma ventanilla y comprueba que el seguimiento del turno anterior pasa a **Completado**.

Otros perfiles ficticios con resultados son `9000000002` y `9000000003`. El navegador controla el diálogo de impresión.

## Video de la TV

Copia tu archivo `.mp4` a `public/video/`. La TV lo detecta en unos segundos y lo reproduce en bucle y en silencio. Si hay varios archivos, prioriza `tv.mp4` y luego elige el primero por nombre. Usa MP4 con video H.264 para compatibilidad con el navegador de la TV. Mientras no haya un video reproducible, se muestra la portada. El último turno llamado y su ventanilla aparecen en el panel derecho.

## Envío interno por WhatsApp

Completa `.env` con la URL base de Evolution API v2, la API key, el nombre de la instancia vinculada al WhatsApp emisor y el número interno destinatario. Usa HTTPS para una instancia externa y escribe el número con código de país y solo dígitos. Configura `DEMO_BASE_URL` con una dirección que pueda abrir el destinatario y reinicia el servidor. El botón **Enviar por WhatsApp** solicita al servidor el envío de un enlace al resultado ficticio. El mensaje de éxito indica que Evolution aceptó la solicitud.
