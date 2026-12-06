const el = id => document.getElementById(id);
let token, map, markers, trail, planned, timer, selectedTrip;
let refreshing = false;
  function readCoordinate(point) {
    const lat = point.getAttribute('lat');
    const lng = point.getAttribute('lon');
    if (!lat?.trim() || !lng?.trim() || !Number.isFinite(Number(lat)) ||
        !Number.isFinite(Number(lng)) || Math.abs(Number(lat)) > 90 || Math.abs(Number(lng)) > 180) {
      throw new Error('O GPX contém coordenadas inválidas.');
    }
    return [Number(lat), Number(lng)];
  }

  function parseGpx(content) {
    const doc = new DOMParser().parseFromString(content, 'application/xml');
    if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'gpx') {
      throw new Error('Selecione um arquivo GPX válido.');
    }
    const children = (parent, name) => Array.from(parent.children).filter(node => node.localName === name);
    const root = doc.documentElement;
    const tracks = children(root, 'trk').flatMap(track => children(track, 'trkseg'));
    const segments = tracks.length
      ? tracks.map(segment => children(segment, 'trkpt'))
      : children(root, 'rte').map(line => children(line, 'rtept'));
    const lines = segments.filter(segment => segment.length >= 2)
      .map(segment => segment.map(readCoordinate));
    if (!lines.length) throw new Error('O GPX precisa conter um trajeto com pelo menos dois pontos.');
    const hazards = children(root, 'wpt').map((point, index) => ({
      coords: readCoordinate(point),
      name: children(point, 'name')[0]?.textContent.trim().slice(0, 100) || `Ponto de atenção ${index + 1}`
    }));
    return { lines, hazards };
  }

const labels = {
  saida: 'Saída', chegada_frente: 'Chegada à frente', carregado: 'Carregamento concluído',
  chegada_usina: 'Chegada à usina', descarga: 'Descarga concluída'
};
const intervals = [
  ['Ida', 'saida', 'chegada_frente'],
  ['Carregamento', 'chegada_frente', 'carregado'],
  ['Retorno', 'carregado', 'chegada_usina'],
  ['Descarga', 'chegada_usina', 'descarga'],
  ['Ciclo total', 'saida', 'descarga']
];
function duration(events, first, last) {
  const a = events.find(event => event.stage === first)?.at;
  const b = events.find(event => event.stage === last)?.at;
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
}
function minutes(ms) {
  const total = Math.round(ms / 60000);
  return total < 60 ? total + ' min' : Math.floor(total / 60) + ' h ' + total % 60 + ' min';
}

async function api(path, body) {
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
function button(label, fn) {
  const item = document.createElement('button');
  item.className = 'secondary';
  item.textContent = label;
  item.addEventListener('click', async () => {
    item.disabled = true;
    try { await fn(); }
    catch (error) { el('status').textContent = error.message; }
    finally { item.disabled = false; }
  });
  return item;
}
async function showPath(id, zoom, routeAssigned = false) {
  const [points, route] = await Promise.all([
    api(`trips/${id}/path`),
    zoom && routeAssigned ? api(`trips/${id}/route`) : null
  ]);
  if (id !== selectedTrip || !map) return;
  trail.setLatLngs(points.map(p => [p.lat, p.lng]));
  if (zoom) {
    planned.clearLayers();
    if (route) {
      L.polyline(route.lines, { color: '#9a6200', weight: 4, dashArray: '8 6' }).addTo(planned);
      for (const point of route.hazards) {
        const label = document.createElement('span');
        label.textContent = point.name;
        L.circleMarker(point.coords, { color: '#9a6200', radius: 6 }).bindTooltip(label).addTo(planned);
      }
    }
    const bounds = L.latLngBounds([]);
    if (points.length) bounds.extend(trail.getBounds());
    if (route) bounds.extend(planned.getBounds());
    if (bounds.isValid()) map.fitBounds(bounds, { maxZoom: 16, padding: [24, 24] });
  }
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const records = await api('trips');
    el('operations').hidden = false;
    el('newTrip').hidden = false;
    if (!map && window.L) {
      map = L.map('map').setView([-20.0871, -46.0399], 11);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'
      }).addTo(map);
      markers = L.layerGroup().addTo(map);
      planned = L.featureGroup().addTo(map);
      trail = L.polyline([], { color: '#17523a', weight: 5 }).addTo(map);
    }
    el('status').textContent = map ? 'Atualizado às ' + new Date().toLocaleTimeString('pt-BR') : 'Mapa indisponível. A lista de viagens continua disponível.';
    markers?.clearLayers();
    const cycles = records.map(trip => duration(trip.events, 'saida', 'descarga')).filter(value => value !== null);
    el('cycleSummary').textContent = cycles.length
      ? `${cycles.length} ciclo(s) completo(s) nesta lista · média de ${minutes(cycles.reduce((a,b) => a + b, 0) / cycles.length)}`
      : 'Nenhum ciclo completo nesta lista.';
    const rows = records.map(trip => {
      const row = document.createElement('article');
      const title = document.createElement('strong');
      title.textContent = trip.vehicle + ' · ' + trip.destination;
      const description = document.createElement('p');
      const age = Date.now() - trip.at;
      const status = trip.ended ? 'Encerrada' : !trip.at ? 'Aguardando GPS' : age > 90000 ? 'Posição desatualizada' : 'Em acompanhamento';
      description.textContent = trip.driver + ' · ' + status;
      row.append(title, description);
      if (trip.at) {
        const last = document.createElement('p');
        last.textContent = `Último GPS: ${new Date(trip.at).toLocaleString('pt-BR')} · ±${Math.round(trip.accuracy)} m`;
        if (trip.speed != null) last.textContent += ` · ${Math.round(trip.speed * 3.6)} km/h`;
        row.append(last);
      }
      if (trip.events.length) {
        const stages = document.createElement('p');
        stages.textContent = trip.events.map(event => `${labels[event.stage]} às ${new Date(event.at).toLocaleTimeString('pt-BR')}`).join(' · ');
        row.append(stages);
        const timings = intervals.flatMap(([name, first, last]) => {
          const value = duration(trip.events, first, last);
          return value === null ? [] : [`${name}: ${minutes(value)}`];
        });
        if (timings.length) {
          const line = document.createElement('p');
          line.textContent = timings.join(' · ');
          row.append(line);
        }
      }
      if (map && (trip.at || trip.hasRoute)) {
        if (!trip.ended && trip.at) {
          const label = document.createElement('span');
          label.textContent = title.textContent;
          L.circleMarker([trip.lat, trip.lng], { color: age > 90000 ? '#a55b00' : '#13835c', radius: 8 })
            .bindTooltip(label).addTo(markers);
        }
        row.append(button('Ver percurso e rotograma', async () => {
          selectedTrip = trip.id;
          await showPath(trip.id, true, trip.hasRoute);
        }));
      }
      if (!trip.ended) row.append(button('Encerrar viagem', async () => {
        if (confirm('O celular não poderá enviar novas posições após o encerramento. Encerrar viagem?')) {
          await api(`trips/${trip.id}/end`, {});
          await refresh();
        }
      }));
      return row;
    });
    el('trips').replaceChildren(...rows);
    if (!rows.length) el('trips').textContent = 'Nenhuma viagem registrada.';
    if (selectedTrip) await showPath(selectedTrip, false);
  } finally {
    refreshing = false;
  }
}
function showError(error) { el('status').textContent = error.message; }
el('login').addEventListener('submit', async event => {
  event.preventDefault();
  token = el('token').value.trim();
  try {
    await refresh();
    el('login').hidden = true;
    el('token').value = '';
    clearInterval(timer);
    timer = setInterval(() => refresh().catch(showError), 10000);
  } catch (error) { showError(error); }
});
el('newTrip').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = el('newTrip').querySelector('button');
  submit.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(event.target));
    const gpx = el('tripGpx').files[0];
    if (gpx) {
      if (gpx.size > 5000000) throw new Error('O GPX pode ter até 5 MB.');
      data.route = parseGpx(await gpx.text());
    }
    const result = await api('trips', data);
    el('code').textContent = 'Código para o motorista: ' + result.code;
    event.target.reset();
    await refresh();
  } catch (error) { showError(error); }
  finally { submit.disabled = false; }
});
