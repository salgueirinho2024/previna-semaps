import { randomBytes, createHash, createHmac, timingSafeEqual, scrypt } from 'node:crypto';
import pg from 'pg';
import { promisify } from 'node:util';
import '../public/fazendas.js';

const farmKey = farm => [farm.codigo, farm.lat, farm.lng].join(':');
const farmCatalog = new Map(globalThis.PREVINA_FAZENDAS.map(farm => [farmKey(farm), farm]));

const hash = value => createHash('sha256').update(value).digest('hex');
const secret = process.env.CENTRAL_TOKEN || '';
const tripCode = nonce => createHmac('sha256', secret).update('dispatch:' + nonce).digest().subarray(0, 24).toString('base64url');
const db = process.env.DATABASE_URL ? new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 4,
  connectionTimeoutMillis: 8000,
  idleTimeoutMillis: 10000
}) : null;
db?.on('error', error => console.error('Conexão da central:', error.code || error.name));
const derivePassword = promisify(scrypt);
const equal = (a, b) => timingSafeEqual(Buffer.from(hash(a), 'hex'), Buffer.from(hash(b), 'hex'));
const adminEmail = (process.env.CENTRAL_EMAIL || '').trim().toLowerCase();
const adminPassword = process.env.CENTRAL_PASSWORD || '';
const signature = payload => createHmac('sha256', secret).update('central-session:' + payload).digest('base64url');
function adminSession() {
  const payload = String(Date.now() + 8 * 3600000) + '.' + randomBytes(16).toString('hex');
  return payload + '.' + signature(payload);
}
function validSession(value) {
  const parts = /^(\d{13})\.([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/.exec(value);
  return parts && Number(parts[1]) > Date.now() && equal(signature(parts[1] + '.' + parts[2]), parts[3]);
}
const deviceCode = nonce => createHmac('sha256', secret).update('device:' + nonce).digest().subarray(0, 24).toString('base64url');

async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  const key = await derivePassword(password, salt, 64);
  return salt + ':' + key.toString('hex');
}
async function allowLogin(scope) {
  const { rows } = await db.query(`
    INSERT INTO previna_frota.login_limits(scope,attempts,reset_at)
    VALUES ($1,1,now()+interval '15 minutes')
    ON CONFLICT(scope) DO UPDATE SET
      attempts=CASE WHEN previna_frota.login_limits.reset_at<=now() THEN 1 ELSE previna_frota.login_limits.attempts+1 END,
      reset_at=CASE WHEN previna_frota.login_limits.reset_at<=now() THEN excluded.reset_at ELSE previna_frota.login_limits.reset_at END
    RETURNING attempts`, [scope]);
  return rows[0].attempts <= 12;
}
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
  if (!bearer && op !== 'login' && op !== 'driverLogin') return send(res, 401, { error: 'Informe a credencial.' });
  if (!db || secret.length < 24) return send(res, 503, { error: 'Configure DATABASE_URL e CENTRAL_TOKEN na Vercel.' });
  const central = bearer && (equal(secret, bearer) || validSession(bearer));
  try {
    if (op === 'login' && req.method === 'POST') {
      if (!adminEmail || adminPassword.length < 12) return send(res, 503, { error: 'Configure CENTRAL_EMAIL e CENTRAL_PASSWORD (mínimo 12 caracteres) na Vercel.' });
      const body = await readJson(req);
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!email || email.length > 254 || !password || password.length > 256) return send(res, 400, { error: 'Informe e-mail e senha.' });
      const ip = String(req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'local').slice(0, 100);
      const scope = 'central:' + hash(ip);
      if (!await allowLogin(scope)) return send(res, 429, { error: 'Muitas tentativas. Aguarde 15 minutos.' });
      if (!equal(adminEmail, email) || !equal(adminPassword, password)) return send(res, 401, { error: 'E-mail ou senha inválidos.' });
      await db.query('DELETE FROM previna_frota.login_limits WHERE scope=$1', [scope]);
      return send(res, 200, { token: adminSession() });
    }
    if (op === 'driverLogin' && req.method === 'POST') {
      const body = await readJson(req);
      const vehicle = typeof body?.vehicle === 'string' ? body.vehicle.trim().toUpperCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!vehicle || vehicle.length > 120 || !password || password.length > 128) return send(res, 400, { error: 'Informe login e senha do caminhão.' });
      const { rows: [device] } = await db.query('SELECT vehicle,password_hash,login_nonce FROM previna_frota.devices WHERE vehicle=$1', [vehicle]);
      if (!device?.password_hash || !device.login_nonce) return send(res, 401, { error: 'Login ou senha do caminhão inválidos.' });
      const scope = 'vehicle:' + hash(vehicle);
      if (!await allowLogin(scope)) return send(res, 429, { error: 'Muitas tentativas. Aguarde 15 minutos.' });
      if (!equal(device.password_hash, await passwordHash(password, device.password_hash.split(':')[0]))) {
        return send(res, 401, { error: 'Login ou senha do caminhão inválidos.' });
      }
      const token = deviceCode(device.login_nonce);
      await db.query('DELETE FROM previna_frota.login_limits WHERE scope=$1', [scope]);
      return send(res, 200, { vehicle: device.vehicle, token });
    }
    if (op === 'fuel' && req.method === 'POST') {
      const body = await readJson(req);
      if (!Number.isInteger(body?.percent) || body.percent < 0 || body.percent > 100) {
        return send(res, 400, { error: 'Informe combustível entre 0% e 100%.' });
      }
      const { rows: [row] } = await db.query(`UPDATE previna_frota.devices
        SET fuel_percent=$2,fuel_at=now() WHERE token=$1
        RETURNING fuel_percent AS "fuelPercent",fuel_at AS "fuelAt"`, [hash(bearer),body.percent]);
      return row ? send(res, 200, row) : send(res, 401, { error: 'Sessão do caminhão inválida.' });
    }
    if (op === 'assignment' && req.method === 'GET') {
      const { rows: [device] } = await db.query(`
        SELECT d.vehicle, d.fuel_percent, t.id, t.destination, t.dispatch_nonce, t.route
        FROM previna_frota.devices d LEFT JOIN previna_frota.trips t
          ON t.vehicle=d.vehicle AND t.ended IS NULL AND t.route IS NOT NULL AND t.dispatch_nonce IS NOT NULL
        WHERE d.token=$1`, [hash(bearer)]);
      if (!device) return send(res, 401, { error: 'Vínculo do celular inválido ou substituído.' });
      return send(res, 200, {
        vehicle: device.vehicle, fuelPercent: device.fuel_percent,
        trip: device.id === null ? null : {
          id: device.id, destination: device.destination, route: device.route, code: tripCode(device.dispatch_nonce)
        }
      });
    }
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
    if (op === 'catalog' && req.method === 'GET') {
      const [vehicles, routes] = await Promise.all([
        db.query(`SELECT d.vehicle,d.fuel_percent AS "fuelPercent",d.fuel_at AS "fuelAt",
          d.password_hash IS NOT NULL AS "hasLogin", EXISTS(SELECT 1 FROM previna_frota.trips t
          WHERE t.vehicle=d.vehicle AND t.ended IS NULL) AS busy
          FROM previna_frota.devices d ORDER BY vehicle`),
        db.query('SELECT farm_key AS "farmKey", updated_at AS "updatedAt" FROM previna_frota.farm_routes')
      ]);
      return send(res, 200, { vehicles: vehicles.rows, routes: routes.rows });
    }
    if (op === 'farmRoutes' && req.method === 'POST') {
      const body = await readJson(req);
      if (!farmCatalog.has(body?.farmKey)) return send(res, 400, { error: 'Selecione uma área cadastrada.' });
      if (!validRoute(body.route)) return send(res, 422, { error: 'Rotograma inválido ou acima do limite.' });
      await db.query(`INSERT INTO previna_frota.farm_routes(farm_key,route) VALUES ($1,$2)
        ON CONFLICT(farm_key) DO UPDATE SET route=excluded.route,updated_at=now()`, [body.farmKey, body.route]);
      return send(res, 200, { farmKey: body.farmKey });
    }
    if (op === 'devices' && req.method === 'POST') {
      const body = await readJson(req);
      const vehicle = typeof body?.vehicle === 'string' ? body.vehicle.trim().toUpperCase() : '';
      if (!vehicle || vehicle.length > 120) return send(res, 400, { error: 'Informe o identificador do canavieiro.' });
      if (body.password !== undefined) {
        if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) {
          return send(res, 400, { error: 'Use uma senha do caminhão de 8 a 128 caracteres.' });
        }
        const nonce = randomBytes(24).toString('hex');
        await db.query(`INSERT INTO previna_frota.devices(vehicle,token,password_hash,login_nonce) VALUES ($1,$2,$3,$4)
          ON CONFLICT(vehicle) DO UPDATE SET token=excluded.token,password_hash=excluded.password_hash,login_nonce=excluded.login_nonce`,
          [vehicle,hash(deviceCode(nonce)),await passwordHash(body.password),nonce]);
        return send(res, 201, { vehicle });
      }
      const code = randomBytes(24).toString('base64url');
      await db.query(`INSERT INTO previna_frota.devices(vehicle,token) VALUES ($1,$2)
        ON CONFLICT(vehicle) DO UPDATE SET token=excluded.token,password_hash=NULL,login_nonce=NULL`, [vehicle, hash(code)]);
      return send(res, 201, { vehicle, code });
    }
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
      if (body?.farmKey !== undefined) {
        const farm = farmCatalog.get(body.farmKey);
        const vehicle = typeof body.vehicle === 'string' ? body.vehicle.trim().toUpperCase() : '';
        const driver = typeof body.driver === 'string' ? body.driver.trim() : '';
        if (!farm || !vehicle || vehicle.length > 120 || !driver || driver.length > 120) {
          return send(res, 400, { error: 'Selecione a área e o caminhão e informe o motorista.' });
        }
        const destination = [farm.codigo + ' · ' + farm.nome, farm.quadricula && 'Quadrícula ' + farm.quadricula,
          farm.lat.toFixed(5) + ', ' + farm.lng.toFixed(5)].filter(Boolean).join(' · ');
        const nonce = randomBytes(24).toString('hex');
        const code = tripCode(nonce);
        const { rows: [trip] } = await db.query(`INSERT INTO previna_frota.trips
          (vehicle,driver,destination,token,started,route,dispatch_nonce,farm_key)
          SELECT d.vehicle,$2,$3,$4,$5,r.route,$6,r.farm_key
          FROM previna_frota.devices d CROSS JOIN previna_frota.farm_routes r
          WHERE d.vehicle=$1 AND r.farm_key=$7 RETURNING id`,
        [vehicle, driver, destination, hash(code), Date.now(), nonce, body.farmKey]);
        if (!trip) return send(res, 422, { error: 'Vincule o caminhão e cadastre o rotograma da área antes de enviar.' });
        return send(res, 201, { id: trip.id, vehicle, destination });
      }
      const fields = ['vehicle','driver','destination'].map(key => typeof body?.[key] === 'string' ? body[key].trim() : '');
      if (fields.some(value => !value || value.length > 120)) return send(res, 400, { error: 'Preencha veículo, motorista e destino.' });
      if (body.route != null && !validRoute(body.route)) return send(res, 422, { error: 'Rotograma inválido ou acima do limite.' });
      const [vehicle, driver, destination] = fields;
      const nonce = randomBytes(24).toString('hex');
      const code = tripCode(nonce);
      const { rows: [row] } = await db.query(`INSERT INTO previna_frota.trips(vehicle,driver,destination,token,started,route,dispatch_nonce)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [vehicle.toUpperCase(),driver,destination,hash(code),Date.now(),body.route ?? null,nonce]);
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
    if (error.code === '28P01') return send(res, 503, { error: 'O banco recusou a credencial. Confira DATABASE_URL no deploy de produção.' });
    return send(res, error.status || 500, { error: error.status ? error.message : 'Falha no servidor da central.' });
  }
}
