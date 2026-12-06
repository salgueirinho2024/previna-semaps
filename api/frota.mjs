import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import pg from 'pg';

const hash = value => createHash('sha256').update(value).digest('hex');
const secret = process.env.CENTRAL_TOKEN || '';
const db = process.env.DATABASE_URL ? new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 4,
  connectionTimeoutMillis: 8000,
  idleTimeoutMillis: 10000
}) : null;
db?.on('error', error => console.error('Conexão da central:', error.code || error.name));
const stages = ['saida', 'chegada_frente', 'carregado', 'chegada_usina', 'descarga'];
function validPoint(p, started, now) {
  return p && typeof p.id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(p.id) &&
    Number.isSafeInteger(p.at) && p.at >= started - 300000 && p.at <= now + 120000 &&
    Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
    Number.isFinite(p.lng) && Math.abs(p.lng) <= 180 &&
    Number.isFinite(p.accuracy) && p.accuracy >= 0 && p.accuracy <= 500 &&
    (p.speed == null || (Number.isFinite(p.speed) && p.speed >= 0));
}

function validRoute(route) {
  if (!route || !Array.isArray(route.lines) || !route.lines.length || !Array.isArray(route.hazards)) return false;
  const coord = value => Array.isArray(value) && value.length === 2 &&
    Number.isFinite(value[0]) && Math.abs(value[0]) <= 90 &&
    Number.isFinite(value[1]) && Math.abs(value[1]) <= 180;
  return route.lines.length <= 1000 && route.hazards.length <= 2000 &&
    route.lines.every(line => Array.isArray(line) && line.length >= 2 && line.every(coord)) &&
    route.lines.reduce((count, line) => count + line.length, 0) <= 25000 &&
    route.hazards.every(point => coord(point?.coords) && typeof point.name === 'string' && point.name.length > 0 && point.name.length <= 100);
}
function validEvent(event, trip) {
  return event && stages.includes(event.stage) && Number.isSafeInteger(event.at) &&
    event.at >= trip.started - 300000 && event.at <= Date.now() + 120000;
}
function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' });
  res.end(JSON.stringify(value));
}
async function readJson(req) {
  if (req.body !== undefined) {
    return Buffer.isBuffer(req.body) || typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 2000000) throw Object.assign(new Error('Dados acima do limite.'), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}
async function saveBatch(token, batch) {
  const connection = await db.connect();
  try {
    await connection.query('BEGIN');
    const { rows: [trip] } = await connection.query(
      'SELECT id, started, ended FROM previna_frota.trips WHERE token=$1 FOR UPDATE', [token]);
    if (!trip || trip.ended !== null) {
      await connection.query('ROLLBACK');
      return trip ? [410, { error: 'Viagem encerrada.' }] : [401, { error: 'Código de viagem inválido.' }];
    }
    if (!Array.isArray(batch) || !batch.length || batch.length > 200 ||
        !batch.every(p => p?.stage !== undefined ? validEvent(p, trip) : validPoint(p, trip.started, Date.now()))) {
      await connection.query('ROLLBACK');
      return [422, { error: 'Lote de posições inválido.' }];
    }
    const events = batch.filter(p => p.stage !== undefined);
    const points = batch.filter(p => p.stage === undefined);
    if (events.length) await connection.query(`
      INSERT INTO previna_frota.events(trip,stage,at)
      SELECT $1, stage, at FROM jsonb_to_recordset($2::jsonb) AS data(stage text, at double precision)
      ON CONFLICT DO NOTHING`, [trip.id, JSON.stringify(events)]);
    if (points.length) await connection.query(`
      INSERT INTO previna_frota.points(trip,id,at,lat,lng,accuracy,speed)
      SELECT $1,id,at,lat,lng,accuracy,speed
      FROM jsonb_to_recordset($2::jsonb) AS data(id uuid, at double precision, lat double precision,
        lng double precision, accuracy double precision, speed double precision)
      ON CONFLICT DO NOTHING`, [trip.id, JSON.stringify(points)]);
    await connection.query('COMMIT');
    return [200, { received: batch.length }];
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}
const eventList = `COALESCE((SELECT jsonb_agg(jsonb_build_object('stage',e.stage,'at',e.at) ORDER BY e.at)
  FROM previna_frota.events e WHERE e.trip=t.id), '[]'::jsonb) AS events`;
export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const op = req.query?.op ?? url.searchParams.get('op');
  const id = Number(req.query?.id ?? url.searchParams.get('id'));
  const bearer = /^Bearer ([^\s]{1,256})$/.exec(req.headers.authorization || '')?.[1];
  if (!bearer) return send(res, 401, { error: 'Informe a credencial.' });
  if (!db || secret.length < 24) return send(res, 503, { error: 'Configure DATABASE_URL e CENTRAL_TOKEN na Vercel.' });
  const central = timingSafeEqual(Buffer.from(hash(secret), 'hex'), Buffer.from(hash(bearer), 'hex'));
  try {
    if (op === 'driver' && req.method === 'GET') {
      const { rows: [trip] } = await db.query(`SELECT t.id,t.vehicle,t.driver,t.destination,t.ended,t.route,${eventList}
        FROM previna_frota.trips t WHERE t.token=$1`, [hash(bearer)]);
      if (!trip) return send(res, 401, { error: 'Código de viagem inválido.' });
      if (trip.ended !== null) return send(res, 410, { error: 'Viagem encerrada.' });
      return send(res, 200, trip);
    }
    if (op === 'gps' && req.method === 'POST') {
      const [status, body] = await saveBatch(hash(bearer), await readJson(req));
      return send(res, status, body);
    }
    if (!central) return send(res, 403, { error: 'Credencial da central inválida.' });
    if (op === 'trips' && req.method === 'GET') {
      const { rows } = await db.query(`SELECT t.id,t.vehicle,t.driver,t.destination,t.started,t.ended,
        t.route IS NOT NULL AS "hasRoute",p.lat,p.lng,p.at,p.speed,p.accuracy,${eventList}
        FROM previna_frota.trips t
        LEFT JOIN LATERAL (SELECT lat,lng,at,speed,accuracy FROM previna_frota.points
          WHERE trip=t.id ORDER BY at DESC,id DESC LIMIT 1) p ON true
        ORDER BY t.ended IS NOT NULL,t.started DESC,t.id DESC LIMIT 300`);
      return send(res, 200, rows);
    }
    if (op === 'trips' && req.method === 'POST') {
      const body = await readJson(req);
      const fields = ['vehicle','driver','destination'].map(key => typeof body?.[key] === 'string' ? body[key].trim() : '');
      if (fields.some(value => !value || value.length > 120)) return send(res, 400, { error: 'Preencha veículo, motorista e destino.' });
      if (body.route != null && !validRoute(body.route)) return send(res, 422, { error: 'Rotograma inválido ou acima do limite.' });
      const [vehicle, driver, destination] = fields;
      const code = randomBytes(24).toString('base64url');
      const { rows: [row] } = await db.query(`INSERT INTO previna_frota.trips(vehicle,driver,destination,token,started,route)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [vehicle.toUpperCase(),driver,destination,hash(code),Date.now(),body.route ?? null]);
      return send(res, 201, { id: row.id, code });
    }
    if (Number.isInteger(id) && id > 0 && id <= 2147483647) {
      if (op === 'route' && req.method === 'GET') {
        const { rows: [row] } = await db.query('SELECT route FROM previna_frota.trips WHERE id=$1', [id]);
        return send(res, 200, row?.route ?? null);
      }
      if (op === 'path' && req.method === 'GET') {
        const { rows } = await db.query(`SELECT at,lat,lng,speed,accuracy FROM previna_frota.points
          WHERE trip=$1 ORDER BY at DESC,id DESC LIMIT 5000`, [id]);
        return send(res, 200, rows.reverse());
      }
      if (op === 'end' && req.method === 'POST') {
        const { rows: [row] } = await db.query('UPDATE previna_frota.trips SET ended=COALESCE(ended,$2) WHERE id=$1 RETURNING ended', [id, Date.now()]);
        return row ? send(res, 200, row) : send(res, 404, { error: 'Viagem não encontrada.' });
      }
    }
    return send(res, 404, { error: 'Endereço não encontrado.' });
  } catch (error) {
    if (error.code === '23505' && error.constraint === 'current_vehicle') return send(res, 409, { error: 'Já existe uma viagem aberta para esse veículo.' });
    if (error instanceof SyntaxError) return send(res, 400, { error: 'Dados inválidos.' });
    if (error.code === '42P01') return send(res, 503, { error: 'Execute db/frota.sql no banco configurado.' });
    console.error('Falha na central:', error.code || error.name);
    return send(res, error.status || 500, { error: error.status ? error.message : 'Falha no servidor da central.' });
  }
}
