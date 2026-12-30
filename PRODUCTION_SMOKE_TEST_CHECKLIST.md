# CRM Megagen - Smoke Test E2E (Multi-Instancia Supabase)

Ejecuta este checklist completo en **cada instancia** (Empresa A y Empresa B).

## 1) Pre-Flight (5 min)

1. Levanta frontend con el `.env` de la instancia a validar.
2. Inicia sesión con una cuenta Google Workspace de prueba por cada rol:
   - admin/manager
   - seller
   - driver
3. Verifica build local:
   - `npm run lint`
   - `npm run build`

Resultado esperado:
- Sin errores de compilación ni lint.

## 2) Agenda + Tareas (10 min)

1. Como supervisor/admin, abre `Agenda`.
2. Asigna una actividad interna para un vendedor desde `Asignar`.
3. Cierra y vuelve a abrir Agenda.
4. Verifica que:
   - aparece en calendario mensual
   - aparece en “Actividades Pendientes”
5. Repite con Google desconectado (o token no válido).

Resultado esperado:
- La actividad se guarda en CRM aunque falle Google.
- No se pierde el registro por falla de Google Calendar.

## 3) Visitas + Checkout + Dashboard (15 min)

1. Como seller, abre un cliente y registra visita.
2. Finaliza visita con notas desde:
   - barra global de visita
   - página de visita
3. Forzar cierre desde Dashboard (si hay visita en curso).

Resultado esperado:
- Solo navega/cierra si la visita quedó realmente en `completed`.
- Dashboard refleja visitas del día correctamente.
- No quedan “visitas fantasma” activas tras cierre exitoso.

## 4) Cotizaciones + GPS resiliente (15 min)

1. Como seller, crea cotización normal con GPS activo.
2. Crea otra cotización con GPS no disponible (sin ubicación manual).
3. Simula falla de red para inserción de ubicación (`seller_locations`) con DevTools:
   - bloquea request a `/rest/v1/seller_locations`
   - crea cotización
4. Restablece red y espera hasta 1 minuto.

Resultado esperado:
- La cotización se crea.
- Si falla ubicación, queda en cola local (`crm_location_queue_v1`).
- Al volver red, se vacía la cola y se inserta la ubicación pendiente.

## 5) Clientes + llamadas + importación (10 min)

1. Desde ficha de cliente, inicia llamada por botón teléfono.
2. Verifica creación de `call_logs` sin error de estado.
3. Importa clientes Excel con un RUT repetido.

Resultado esperado:
- Llamada se registra con estado válido.
- Duplicados por RUT se detectan sin romper importación masiva.

## 6) Despacho (20 min)

1. Como facturación, abre `/dispatch` y en **Carga** sube un Excel con un pedido inexistente.
2. Sube un Excel válido con al menos 4 pedidos, uno con dirección propia en la columna `direccion`.
3. En **Cola**, asigna repartidor, elige fecha y crea la ruta.
4. Abre la ruta: arrastra para reordenar, usa **Optimizar orden**, quita un pedido y vuelve a agregarlo.

Resultado esperado:
- El Excel con errores no carga ninguna fila y muestra el motivo de cada una.
- Las direcciones que Google no ubica quedan avisadas en la cola y se pueden corregir.
- El orden guardado es el mismo en la lista, el mapa y el teléfono del repartidor.
- El pedido quitado vuelve a la cola.

## 7) Repartidor y cierre de ruta (20 min)

1. Como repartidor, inicia la ruta en `/delivery`.
2. Entrega un pedido en la dirección y otro a más de 500 m.
3. Registra uno como **No se pudo entregar**.
4. Activa el modo avión, registra una entrega y vuelve a conectar.
5. Con el formulario abierto, recarga la página.
6. Como facturación, abre la ruta y usa **Cerrar y devolver pendientes**.

Resultado esperado:
- Se ve la dirección del Excel, la factura y los productos.
- La entrega lejana exige motivo y aparece como "Fuera de zona".
- El pedido no entregado vuelve a la cola con su motivo.
- La entrega sin señal aparece como "Por enviar" y se envía sola al reconectar, una sola vez.
- La recarga conserva la página y el texto escrito.
- El cliente recibe un solo correo por entrega y la oficina ve su estado en la ruta.
- El vendedor ve el resultado en `/my-deliveries`.

## 7b) Retiros en clientes (10 min)

1. Como repartidor, registra un retiro en `/pickups` con cliente, quien entrega, motivo y 2 fotos.
2. Como facturación, programa otro retiro y complétalo desde el teléfono del repartidor.
3. Como facturación, abre ambos y confirma la recepción.

Resultado esperado:
- El retiro queda "En tránsito" y pasa a "Finalizado" al confirmar la recepción.
- El stock no cambia.
- Un repartidor no ve los retiros de otro, y tesorería no puede confirmar la recepción.

## 8) TeamStats + contadores integrados (10 min)

1. Como manager/supervisor, abre TeamStats y cambia fecha.
2. Valida:
   - visitas del día
   - vendedores activos
   - ventas del mes (MTD)
   - pendientes de aprobación

Resultado esperado:
- Contadores coherentes con datos reales del día/mes.
- Sin inflación por histórico total.

## 9) Criterio de salida (Go/No-Go)

Marca **GO** solo si:
1. Ningún flujo crítico rompe navegación.
2. Rutas y entregas cierran en estado correcto.
3. Dashboard y TeamStats muestran cifras consistentes.
4. Ubicación de cotizaciones no se pierde en fallas de conexión (cola + reintento).

