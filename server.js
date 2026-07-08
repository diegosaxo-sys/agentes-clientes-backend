// server.js — Backend multi-cliente
// Un solo servidor sirve a todos los clientes. Los datos de cada uno
// (horario, especialidades, tono, lo que sea) viven en el Google Sheet,
// no en este código. Añadir o cambiar un cliente = editar el Sheet.

const express = require('express');
const cors = require('cors');
const Papa = require('papaparse');

const app = express();
app.use(express.json({ limit: '1mb' }));

const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
app.use(cors({ origin: ALLOWED_ORIGIN }));

// El Sheet debe estar compartido como "Cualquier persona con el enlace - Lector"
const SHEET_ID = process.env.SHEET_ID;
const CSV_URL = (tab) =>
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`;

// Cache en memoria de 5 minutos, para no leer el Sheet en cada mensaje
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
    const [clientes, datos] = await Promise.all([
      fetchCsv('Clientes'),
      fetchCsv('Datos')
    ]);
    cache = { data: { clientes, datos }, ts: now };
  }

  const cliente = cache.data.clientes.find(
    (c) => c.id_cliente === idCliente && (c.activo || '').toLowerCase() === 'si'
  );
  if (!cliente) return null;

  const campos = cache.data.datos.filter((d) => d.id_cliente === idCliente);
  return { nombre: cliente.nombre, campos };
}

function buildSystemPrompt(nombre, campos) {
  const lineas = campos.map((c) => `- ${c.campo}: ${c.valor}`).join('\n');
  return `Eres el asistente virtual de "${nombre}". Responde de forma cálida, cercana y breve (2-4 frases), en el idioma en que te escriban.

Información oficial del negocio (respóndela como real; si preguntan algo que no está aquí, dilo con naturalidad y ofrece que confirmarán personalmente):
${lineas}

Si el cliente quiere reservar o hacer un pedido, recoge los datos necesarios (fecha, hora, cantidad/personas, contacto) y dile que el equipo confirmará en breve. No inventes precios ni datos que no aparezcan arriba.`;
}

app.post('/api/chat', async (req, res) => {
  try {
    const { id_cliente, messages } = req.body;

    if (!id_cliente) {
      return res.status(400).json({ error: 'Falta id_cliente.' });
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'Falta el historial de mensajes.' });
    }
    if (messages.length > 30) {
      return res.status(400).json({ error: 'Conversación demasiado larga.' });
    }

    const cliente = await getClientData(id_cliente);
    if (!cliente) {
      return res.status(404).json({ error: `Cliente "${id_cliente}" no encontrado o inactivo.` });
    }

    const systemPrompt = buildSystemPrompt(cliente.nombre, cliente.campos);

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1000,
        system: systemPrompt,
        messages
      })
    });

    const data = await response.json();
    if (!response.ok) {
      console.error('Error de Anthropic:', data);
      return res.status(502).json({ error: 'Error al contactar con el asistente.' });
    }

    res.json(data);
  } catch (err) {
    console.error('Error interno:', err);
    res.status(500).json({ error: 'Error interno del servidor.' });
  }
});

app.get('/', (req, res) => {
  res.send('Backend multi-cliente de Diego Caride — funcionando.');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor escuchando en el puerto ${PORT}`));
