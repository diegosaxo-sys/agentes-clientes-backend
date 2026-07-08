// server.js — Backend multi-cliente
// Un solo servidor sirve a todos los clientes. Los datos de cada uno
// viven en el Google Sheet. Además, el agente puede crear pedidos de
// verdad: avisa al negocio por email, y cuando el negocio confirma
// (un clic, sin login), se le manda un email de confirmación al cliente.

const express = require('express');
const cors = require('cors');
const Papa = require('papaparse');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

const app = express();
app.use(express.json({ limit: '1mb' }));

const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
app.use(cors({ origin: ALLOWED_ORIGIN }));

const SHEET_ID = process.env.SHEET_ID;
const CSV_URL = (tab) =>
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`;

let cache = { data: null, ts: 0 };
const CACHE_MS = 5 * 60 * 1000;

async function fetchCsv(tab) {
  const res = await fetch(CSV_URL(tab));
  if (!res.ok) throw new Error(`No se pudo leer la pestaña "${tab}" del Sheet`);
  const text = await res.text();
  return Papa.parse(text, { header: true, skipEmptyLines: true }).data;
}

async function getClientData(idCliente) {
  const now = Date.now();
  if (!cache.data || now - cache.ts > CACHE_MS) {
    const [clientes, datos] = await Promise.all([fetchCsv('Clientes'), fetchCsv('Datos')]);
    cache = { data: { clientes, datos }, ts: now };
  }
  const cliente = cache.data.clientes.find(
    (c) => c.id_cliente === idCliente && (c.activo || '').toLowerCase() === 'si'
  );
  if (!cliente) return null;
  const campos = cache.data.datos.filter((d) => d.id_cliente === idCliente);
  const campoValor = (nombre) => (campos.find((c) => c.campo === nombre) || {}).valor || '';
  return { nombre: cliente.nombre, campos, emailNegocio: campoValor('email_notificacion') };
}

function buildSystemPrompt(nombre, campos) {
  const lineas = campos
    .filter((c) => c.campo !== 'email_notificacion')
    .map((c) => `- ${c.campo}: ${c.valor}`)
    .join('\n');
  return `Eres el asistente virtual de "${nombre}". Responde de forma cálida, cercana y breve (2-4 frases), en el idioma en que te escriban.

Información oficial del negocio:
${lineas}

Si el cliente quiere reservar o hacer un pedido, recoge estos datos uno a uno de forma natural: nombre, email de contacto, qué quiere pedir/reservar, y día/hora. En cuanto tengas los 4 datos, usa la herramienta "crear_pedido". No inventes precios ni datos que no aparezcan arriba. Después de usar la herramienta, dile al cliente que el negocio ya ha sido avisado y que recibirá la confirmación (aceptada o no) por email en breve — no prometas una respuesta inmediata aquí en el chat.`;
}

// ---- Email (Gmail SMTP con contraseña de aplicación) ----
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_APP_PASSWORD }
});

const TOKEN_SECRET = process.env.TOKEN_SECRET || 'cambia-esto';

function firmarToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const firma = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('hex');
  return `${data}.${firma}`;
}
function verificarToken(token) {
  const [data, firma] = String(token).split('.');
  if (!data || !firma) return null;
  const esperada = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('hex');
  if (esperada !== firma) return null;
  return JSON.parse(Buffer.from(data, 'base64url').toString());
}

async function crearPedido({ id_cliente, nombre_negocio, email_negocio, nombre_cliente, email_cliente, detalle_pedido, hora }) {
  const backendUrl = process.env.BACKEND_URL || '';
  const token = firmarToken({ id_cliente, nombre_negocio, email_negocio, nombre_cliente, email_cliente, detalle_pedido, hora, ts: Date.now() });
  const aceptarUrl = `${backendUrl}/api/confirmar?token=${token}&accion=aceptar`;
  const rechazarUrl = `${backendUrl}/api/confirmar?token=${token}&accion=rechazar`;

  await transporter.sendMail({
    from: `"${nombre_negocio}" <${process.env.EMAIL_USER}>`,
    to: email_negocio,
    replyTo: email_cliente,
    subject: `Nuevo pedido — ${nombre_cliente}`,
    html: `
      <p><strong>Nuevo pedido/reserva desde el asistente de ${nombre_negocio}</strong></p>
      <p>Cliente: ${nombre_cliente} (${email_cliente})<br>
      Pedido: ${detalle_pedido}<br>
      Hora: ${hora}</p>
      <p>
        <a href="${aceptarUrl}" style="background:#2e7d32;color:white;padding:10px 18px;border-radius:6px;text-decoration:none;margin-right:10px;">✓ Aceptar</a>
        <a href="${rechazarUrl}" style="background:#8a1f1f;color:white;padding:10px 18px;border-radius:6px;text-decoration:none;">✗ Rechazar</a>
      </p>
    `
  });
  return { ok: true };
}

// ---- Definición de la herramienta que el agente puede usar ----
const TOOLS = [{
  name: 'crear_pedido',
  description: 'Registra un pedido o reserva y avisa al negocio por email para que lo confirme.',
  input_schema: {
    type: 'object',
    properties: {
      nombre_cliente: { type: 'string' },
      email_cliente: { type: 'string' },
      detalle_pedido: { type: 'string', description: 'qué pide/reserva, cantidad, etc.' },
      hora: { type: 'string', description: 'día y hora deseada' }
    },
    required: ['nombre_cliente', 'email_cliente', 'detalle_pedido', 'hora']
  }
}];

app.post('/api/chat', async (req, res) => {
  try {
    const { id_cliente, messages } = req.body;
    if (!id_cliente) return res.status(400).json({ error: 'Falta id_cliente.' });
    if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ error: 'Falta el historial de mensajes.' });
    if (messages.length > 30) return res.status(400).json({ error: 'Conversación demasiado larga.' });

    const cliente = await getClientData(id_cliente);
    if (!cliente) return res.status(404).json({ error: `Cliente "${id_cliente}" no encontrado o inactivo.` });

    const systemPrompt = buildSystemPrompt(cliente.nombre, cliente.campos);
    const callAnthropic = (msgs) =>
      fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 1000, system: systemPrompt, tools: TOOLS, messages: msgs })
      }).then((r) => r.json());

    let working = [...messages];
    let data = await callAnthropic(working);

    // Si el modelo quiere usar la herramienta, la ejecutamos y le devolvemos el resultado
    if (data.stop_reason === 'tool_use') {
      const toolUse = data.content.find((b) => b.type === 'tool_use');
      let resultado;
      try {
        await crearPedido({
          id_cliente,
          nombre_negocio: cliente.nombre,
          email_negocio: cliente.emailNegocio,
          ...toolUse.input
        });
        resultado = { ok: true };
      } catch (err) {
        console.error('Error creando pedido:', err);
        resultado = { ok: false };
      }
      working.push({ role: 'assistant', content: data.content });
      working.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolUse.id, content: JSON.stringify(resultado) }]
      });
      data = await callAnthropic(working);
    }

    if (data.error) {
      console.error('Error de Anthropic:', data);
      return res.status(502).json({ error: 'Error al contactar con el asistente.' });
    }
    res.json(data);
  } catch (err) {
    console.error('Error interno:', err);
    res.status(500).json({ error: 'Error interno del servidor.' });
  }
});

app.get('/api/confirmar', async (req, res) => {
  const datos = verificarToken(req.query.token);
  const accion = req.query.accion === 'rechazar' ? 'rechazar' : 'aceptar';
  if (!datos) return res.status(400).send('Enlace no válido.');
  try {
    const asunto = accion === 'aceptar'
      ? `Tu pedido en ${datos.nombre_negocio} está confirmado`
      : `Tu pedido en ${datos.nombre_negocio} no ha podido confirmarse`;
    const cuerpo = accion === 'aceptar'
      ? `<p>Hola ${datos.nombre_cliente},</p><p>Tu pedido (${datos.detalle_pedido}) para ${datos.hora} está confirmado. ¡Te esperamos!</p>`
      : `<p>Hola ${datos.nombre_cliente},</p><p>Sentimos decirte que no podemos confirmar tu pedido (${datos.detalle_pedido}) para ${datos.hora}. Escríbenos si quieres proponer otro horario.</p>`;

    await transporter.sendMail({
      from: `"${datos.nombre_negocio}" <${process.env.EMAIL_USER}>`,
      to: datos.email_cliente,
      replyTo: datos.email_negocio,
      subject: asunto,
      html: cuerpo
    });

    const mensajePanel = accion === 'aceptar'
      ? '<h2>✓ Pedido aceptado</h2><p>Se ha avisado al cliente por email.</p>'
      : '<h2>✗ Pedido rechazado</h2><p>Se ha avisado al cliente por email.</p>';
    res.send(mensajePanel);
  } catch (err) {
    console.error(err);
    res.status(500).send('Error al procesar la respuesta.');
  }
});

app.get('/', (req, res) => res.send('Backend multi-cliente de Diego Caride — funcionando.'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor escuchando en el puerto ${PORT}`));
