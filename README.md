# agentes-clientes-backend

Un backend para todos los clientes. Los datos de cada negocio viven en el
Google Sheet "Diego Caride IA - Seguimiento de Leads" (pestañas "Clientes"
y "Datos"), no en el código.

## Añadir un cliente nuevo
1. En la pestaña **Clientes**, añade una fila: `id_cliente | nombre | si`
2. En la pestaña **Datos**, añade una fila por cada dato que el agente deba
   saber: `id_cliente | campo | valor` (horario, especialidades, precios,
   lo que haga falta — no hay límite de campos).
3. Listo. No hay que tocar código ni volver a desplegar nada.

## Cambiar algo de un cliente existente
Edita la celda correspondiente en la pestaña "Datos". El cambio se aplica
solo (hasta 5 minutos de caché).

## Variables de entorno necesarias en Render
- `ANTHROPIC_API_KEY`: tu clave de Anthropic.
- `SHEET_ID`: el ID del Google Sheet (la parte larga de la URL, entre
  `/d/` y `/edit`).
- `ALLOWED_ORIGIN`: el dominio desde el que se llamará (ej.
  `https://diegocaridemusic.com`). Usa `*` mientras pruebas.

## Requisito importante del Sheet
El Sheet debe estar compartido como **"Cualquier persona con el enlace –
Lector"** (Compartir → Acceso general). El backend lo lee como CSV público,
sin necesitar credenciales de Google adicionales.

## Cómo lo llama el widget
```js
fetch(BACKEND_URL + '/api/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id_cliente: 'churrasqueira-vila', messages: history })
})
```
