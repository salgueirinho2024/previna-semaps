import http from 'node:http';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const secret = process.env.CENTRAL_TOKEN || '';
if (secret.length < 24) throw new Error('Defina CENTRAL_TOKEN com pelo menos 24 caracteres.');
const hash = value => createHash('sha256').update(value).digest('hex');
const secretHash = Buffer.from(hash(secret), 'hex');
const db = new DatabaseSync(process.env.DB_PATH || 'frota.sqlite');
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS trips (
    id INTEGER PRIMARY KEY, vehicle TEXT NOT NULL, driver TEXT NOT NULL, destination TEXT NOT NULL,
    token TEXT UNIQUE NOT NULL, started INTEGER NOT NULL, ended INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS current_vehicle ON trips(vehicle) WHERE ended IS NULL;
  CREATE TABLE IF NOT EXISTS points (
    trip INTEGER NOT NULL REFERENCES trips(id), id TEXT NOT NULL, at INTEGER NOT NULL,
    lat REAL NOT NULL, lng REAL NOT NULL, accuracy REAL NOT NULL, speed REAL,
    PRIMARY KEY (trip,id)
  );
  CREATE TABLE IF NOT EXISTS trip_routes (trip INTEGER PRIMARY KEY REFERENCES trips(id), route TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS trip_events (
    trip INTEGER NOT NULL REFERENCES trips(id), stage TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY(trip,stage)
  );
  CREATE INDEX IF NOT EXISTS point_time ON points(trip, at DESC);
`);

const dashboard = readFileSync(new URL('./index.html', import.meta.url));
const ui = readFileSync(new URL('./central.js', import.meta.url));
function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function readJson(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2000000) throw Object.assign(new Error('Dados acima do limite.'), { status: 413 });
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts));
  } catch {
    throw Object.assign(new Error('Dados inválidos.'), { status: 400 });
  }
}
function validPoint(p, started, now) {
  return p && typeof p.id === 'string' && /^[a-f0-9-]{36}$/i.test(p.id) &&
    Number.isSafeInteger(p.at) && p.at >= started - 300000 && p.at <= now + 120000 &&
    Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
    Number.isFinite(p.lng) && Math.abs(p.lng) <= 180 &&
    Number.isFinite(p.accuracy) && p.accuracy >= 0 && p.accuracy <= 500 &&
    (p.speed == null || (Number.isFinite(p.speed) && p.speed >= 0));
}

const stages = ['saida', 'chegada_frente', 'carregado', 'chegada_usina', 'descarga'];
const eventsFor = db.prepare('SELECT stage,at FROM trip_events WHERE trip=? ORDER BY at');
const routeFor = db.prepare('SELECT route FROM trip_routes WHERE trip=?');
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
const eventInsert = db.prepare('INSERT OR IGNORE INTO trip_events VALUES (?,?,?)');
const insert = db.prepare('INSERT OR IGNORE INTO points VALUES (?, ?, ?, ?, ?, ?, ?)');
const trips = db.prepare(`
  SELECT t.id,t.vehicle,t.driver,t.destination,t.started,t.ended,p.lat,p.lng,p.at,p.speed,p.accuracy
  FROM trips t LEFT JOIN points p ON p.rowid=(
    SELECT rowid FROM points WHERE trip=t.id ORDER BY at DESC,rowid DESC LIMIT 1
  ) ORDER BY t.ended IS NOT NULL,t.started DESC,t.id DESC LIMIT 300
`);
const path = db.prepare('SELECT at,lat,lng,speed,accuracy FROM points WHERE trip=? ORDER BY at DESC,rowid DESC LIMIT 5000');
const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const bearer = /^Bearer ([^\s]{1,256})$/.exec(req.headers.authorization || '')?.[1];
  try {
    if (req.method === 'GET' && (pathname === '/' || pathname === '/central.js')) {
      res.writeHead(200, { 'Content-Type': pathname === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' });
      return res.end(pathname === '/' ? dashboard : ui);
    }
    if (!bearer) return send(res, 401, { error: 'Informe a credencial.' });

    if (pathname === '/api/driver/trip' && req.method === 'GET') {
      const trip = db.prepare('SELECT id,vehicle,driver,destination,ended FROM trips WHERE token=?').get(hash(bearer));
      if (!trip) return send(res, 401, { error: 'Código de viagem inválido.' });
      if (trip.ended !== null) return send(res, 410, { error: 'Viagem encerrada.' });
      const stored = routeFor.get(trip.id);
      return send(res, 200, { ...trip, route: stored ? JSON.parse(stored.route) : null, events: eventsFor.all(trip.id) });
    }
    if (pathname === '/api/gps' && req.method === 'POST') {
      const token = hash(bearer);
      if (!db.prepare('SELECT id FROM trips WHERE token=?').get(token)) {
        return send(res, 401, { error: 'Código de viagem inválido.' });
      }
      const batch = await readJson(req);
      const trip = db.prepare('SELECT id,started,ended FROM trips WHERE token=?').get(token);
      if (trip.ended !== null) return send(res, 410, { error: 'Viagem encerrada.' });
      if (!Array.isArray(batch) || batch.length === 0 || batch.length > 200 ||
          !batch.every(p => p?.stage !== undefined ? validEvent(p, trip) : validPoint(p, trip.started, Date.now()))) {
        return send(res, 422, { error: 'Lote de posições inválido.' });
      }
      db.exec('BEGIN');
      try {
        for (const p of batch) {
          if (p.stage !== undefined) eventInsert.run(trip.id, p.stage, p.at);
          else insert.run(trip.id, p.id, p.at, p.lat, p.lng, p.accuracy, p.speed ?? null);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return send(res, 200, { received: batch.length });
    }

    if (!timingSafeEqual(secretHash, Buffer.from(hash(bearer), 'hex'))) {
      return send(res, 403, { error: 'Credencial da central inválida.' });
    }
    if (pathname === '/api/trips' && req.method === 'GET') return send(res, 200, trips.all().map(trip => ({
      ...trip, events: eventsFor.all(trip.id), hasRoute: Boolean(routeFor.get(trip.id))
    })));
    if (pathname === '/api/trips' && req.method === 'POST') {
      const body = await readJson(req);
      const fields = ['vehicle', 'driver', 'destination'].map(key => typeof body?.[key] === 'string' ? body[key].trim() : '');
      if (fields.some(value => !value || value.length > 120)) return send(res, 400, { error: 'Preencha veículo, motorista e destino.' });
      if (body.route != null && !validRoute(body.route)) return send(res, 422, { error: 'Rotograma inválido ou acima do limite.' });
      const [vehicle, driver, destination] = fields;
      const normalizedVehicle = vehicle.toUpperCase();
      if (db.prepare('SELECT id FROM trips WHERE vehicle=? AND ended IS NULL').get(normalizedVehicle)) {
        return send(res, 409, { error: 'Já existe uma viagem aberta para esse veículo.' });
      }
      const code = randomBytes(24).toString('base64url');
      db.exec('BEGIN');
      let id;
      try {
        const row = db.prepare('INSERT INTO trips(vehicle,driver,destination,token,started) VALUES(?,?,?,?,?)')
          .run(normalizedVehicle, driver, destination, hash(code), Date.now());
        id = Number(row.lastInsertRowid);
        if (body.route) db.prepare('INSERT INTO trip_routes VALUES (?,?)').run(id, JSON.stringify(body.route));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return send(res, 201, { id, code });
    }
    const match = /^\/api\/trips\/(\d+)\/(end|path|route)$/.exec(pathname);
    if (match?.[2] === 'route' && req.method === 'GET') {
      const stored = routeFor.get(Number(match[1]));
      return send(res, 200, stored ? JSON.parse(stored.route) : null);
    }
    if (match?.[2] === 'path' && req.method === 'GET') return send(res, 200, path.all(Number(match[1])).reverse());
    if (match?.[2] === 'end' && req.method === 'POST') {
      const trip = db.prepare('SELECT ended FROM trips WHERE id=?').get(Number(match[1]));
      if (!trip) return send(res, 404, { error: 'Viagem não encontrada.' });
      const ended = trip.ended ?? Date.now();
      db.prepare('UPDATE trips SET ended=? WHERE id=?').run(ended, Number(match[1]));
      return send(res, 200, { ended });
    }
    return send(res, 404, { error: 'Endereço não encontrado.' });
  } catch (error) {
    return send(res, error.status || 500, { error: error.status ? error.message : 'Falha no servidor.' });
  }
});
server.listen(Number(process.env.PORT || 8080), process.env.HOST || '127.0.0.1', () => {
  console.log('Central Previna-Se Maps pronta.');
});
