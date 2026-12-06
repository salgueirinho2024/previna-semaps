import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const port = process.env.TEST_PORT || '18729';
const central = randomBytes(24).toString('hex');
const child = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
  env: { ...process.env, PORT: port, HOST: '127.0.0.1', CENTRAL_TOKEN: central, DB_PATH: ':memory:' },
  stdio: ['ignore', 'ignore', 'inherit']
});
const done = once(child, 'exit');
const base = 'http://127.0.0.1:' + port;
async function call(path, token, body) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: token ? { Authorization: 'Bearer ' + token } : {},
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return [response.status, await response.json()];
}
try {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (child.exitCode !== null) throw new Error('A central de teste encerrou ao iniciar.');
    try {
      if ((await fetch(base)).ok) break;
    } catch (error) {
      if (attempt === 19) throw error;
    }
    await delay(150);
  }
  assert.equal((await call('/api/trips'))[0], 401);
  const route = { lines: [[[-20, -46], [-20.1, -46.1]]], hazards: [{ coords: [-20, -46], name: 'Ponte' }] };
  const [created, trip] = await call('/api/trips', central, {
    vehicle: 'SIM-01', driver: 'Motorista simulado', destination: 'Frente simulada', route
  });
  assert.equal(created, 201);
  assert.equal((await call('/api/trips', trip.code))[0], 403);
  assert.deepEqual((await call('/api/driver/trip', trip.code))[1].route, route);
  const now = Date.now();
  const point = { id: randomUUID(), at: now, lat: -20, lng: -46, accuracy: 8, speed: 12 };
  const stages = ['saida', 'chegada_frente', 'carregado', 'chegada_usina', 'descarga'];
  const events = stages.map((stage, index) => ({ stage, at: now + index * 1000 }));
  assert.equal((await call('/api/gps', trip.code, [point, ...events]))[0], 200);
  assert.equal((await call('/api/gps', trip.code, [point, ...events]))[0], 200);
  assert.equal((await call('/api/trips/' + trip.id + '/path', central))[1].length, 1);
  const [, trips] = await call('/api/trips', central);
  assert.equal(trips[0].lat, -20);
  assert.deepEqual(trips[0].events, events);
  assert.equal((await call('/api/trips/' + trip.id + '/end', central, {}))[0], 200);
  assert.equal((await call('/api/gps', trip.code, [point]))[0], 410);
  console.log('Central validada com viagem simulada, GPX, GPS, etapas, reenvio e encerramento.');
} finally {
  child.kill();
  await done;
}
