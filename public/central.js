const el = id => document.getElementById(id);
const farms = new Map();
for (const area of globalThis.PREVINA_FAZENDAS) {
  if (!farms.has(area.codigo)) farms.set(area.codigo, []);
  farms.get(area.codigo).push(area);
}
const areaKey = area => [area.codigo, area.lat, area.lng].join(':');
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
let farmRoutes = new Set();
let farmMarker;
let savingRoute = false;
let dispatching = false;

function setOptions(select, prompt, options) {
  const previous = select.value;
  select.replaceChildren(new Option(prompt, ''), ...options);
  if (options.some(option => option.value === previous && !option.disabled)) select.value = previous;
}
function updateButtons() {
  const key = el('farmArea').value;
  const truck = el('truckChoice').value;
  el('dispatchTrip').disabled = dispatching || savingRoute || !key || !truck || !farmRoutes.has(key);
  el('saveFarmRoute').disabled = savingRoute || dispatching || !key || !el('tripGpx').files.length;
  el('farmRouteState').textContent = !key ? 'Selecione a área no cadastro do mapa.'
    : farmRoutes.has(key) ? 'Rotograma cadastrado. Você já pode enviar a rota.'
    : 'Cadastre o GPX da área uma vez para poder enviar a rota.';
}
function updateFarmMarker(zoom) {
  if (!map) return;
  if (farmMarker) {
    map.removeLayer(farmMarker);
    farmMarker = undefined;
  }
  const group = farms.get(el('farmChoice').value);
  const area = group?.find(entry => areaKey(entry) === el('farmArea').value);
  if (!area) return;
  const label = document.createElement('span');
  label.textContent = area.codigo + ' · ' + area.nome;
  farmMarker = L.circleMarker([area.lat, area.lng], { color: '#2267b3', radius: 8 })
    .bindTooltip(label).addTo(map);
  if (zoom) {
    map.setView([area.lat, area.lng], 15);
    farmMarker.openTooltip();
  }
}
function updateAreas(zoom) {
  const group = farms.get(el('farmChoice').value) || [];
  setOptions(el('farmArea'), 'Escolha a área', group.map((area, i) =>
    new Option(`${area.quadricula ? 'Quadrícula ' + area.quadricula : 'Área ' + (i + 1)} · ${area.lat.toFixed(5)}, ${area.lng.toFixed(5)}`, areaKey(area))));
  if (group.length === 1) el('farmArea').value = areaKey(group[0]);
  el('tripGpx').value = '';
  updateFarmMarker(zoom);
  updateButtons();
}
function updateFarms() {
  const query = normalize(el('farmSearch').value);
  const options = [...farms].flatMap(([code, [area]]) =>
    normalize(code + ' ' + area.nome).includes(query) ? [new Option(code + ' · ' + area.nome, code)] : []);
  setOptions(el('farmChoice'), 'Escolha a fazenda', options);
  if (query && options.length === 1) el('farmChoice').value = options[0].value;
  updateAreas(Boolean(query));
}
function updateCatalog(catalog) {
  farmRoutes = new Set(catalog.routes.map(route => route.farmKey));
  setOptions(el('truckChoice'), 'Escolha o caminhão', catalog.vehicles.map(truck => {
    const option = new Option(truck.vehicle + (truck.busy ? ' · em viagem' : ''), truck.vehicle);
    option.disabled = truck.busy;
    return option;
  }));
  updateButtons();
}
let token, map, markers, trail, planned, timer, selectedTrip, baseMap;
updateFarms();
el('farmSearch').addEventListener('input', updateFarms);
el('farmChoice').addEventListener('change', () => updateAreas(true));
el('farmArea').addEventListener('change', () => {
  el('tripGpx').value = '';
  updateFarmMarker(true);
  updateButtons();
});
el('tripGpx').addEventListener('change', updateButtons);
el('truckChoice').addEventListener('change', updateButtons);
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
  if (!response.ok) {
    const error = new Error(result.error || 'A central está indisponível.');
    error.status = response.status;
    throw error;
  }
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
    const [records, catalog] = await Promise.all([api('trips'), api('catalog')]);
    updateCatalog(catalog);
    el('operations').hidden = false;
    el('newTrip').hidden = false;
    el('vehicleSettings').hidden = false;
    el('logout').hidden = false;
    if (!map && window.L) {
      map = L.map('map').setView([-20.0871, -46.0399], 11);
      const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19, attribution: 'Esri, Maxar, Earthstar Geographics'
      });
      const streets = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'
      });
      baseMap = satellite.addTo(map);
      L.control.layers({ 'Satélite': baseMap, 'Ruas': streets }).addTo(map);
      markers = L.layerGroup().addTo(map);
      planned = L.featureGroup().addTo(map);
      trail = L.polyline([], { color: '#17523a', weight: 5 }).addTo(map);
      updateFarmMarker(false);
    }
    el('status').textContent = map ? 'Atualizado às ' + new Date().toLocaleTimeString('pt-BR') : 'Mapa indisponível. A lista de viagens continua disponível.';
    markers?.clearLayers();
    const cycles = records.map(trip => duration(trip.events, 'saida', 'descarga')).filter(value => value !== null);
    el('cycleSummary').textContent = cycles.length
      ? `${cycles.length} ciclo(s) completo(s) nesta lista · média de ${minutes(cycles.reduce((a,b) => a + b, 0) / cycles.length)}`
      : 'Nenhum ciclo completo nesta lista.';
    const fleet = new Map(catalog.vehicles.map(truck => [truck.vehicle, truck]));
    const addFuel = (row, vehicle) => {
      const truck = fleet.get(vehicle);
      const line = document.createElement('p');
      if (truck?.fuelPercent == null) line.textContent = 'Combustível: sem leitura informada';
      else {
        line.textContent = `Combustível informado: ${truck.fuelPercent}% · ${new Date(truck.fuelAt).toLocaleString('pt-BR')}`;
        if (truck.fuelPercent <= 20) line.classList.add('low-fuel');
      }
      row.append(line);
    };
    const lowFuel = catalog.vehicles.filter(truck => truck.fuelPercent != null && truck.fuelPercent <= 20);
    const moving = records.filter(trip => !trip.ended && trip.at && Date.now() - trip.at < 90000 && trip.speed >= 1.4);
    el('fleetSummary').textContent = `${catalog.vehicles.length} caminhão(ões) · ${moving.length} em movimento · ${lowFuel.length} com combustível baixo`;

    const rows = records.map(trip => {
      const row = document.createElement('article');
      const title = document.createElement('strong');
      title.textContent = trip.vehicle + ' · ' + trip.destination;
      const description = document.createElement('p');
      const age = Date.now() - trip.at;
      const status = trip.ended ? 'Encerrada' : !trip.at ? 'Aguardando GPS' : age > 90000 ? 'Posição desatualizada' : 'Em acompanhamento';
      const lastStage = trip.events.at(-1)?.stage;
      const direction = {
        saida: 'Indo para a fazenda',
        chegada_frente: 'Na frente de carregamento',
        carregado: 'Voltando para a usina',
        chegada_usina: 'Na usina',
        descarga: 'Descarga concluída'
      }[lastStage] || 'Aguardando saída';
      description.textContent = trip.driver + ' · ' + status + (trip.ended ? '' : ' · ' + direction);
      row.append(title, description);
      if (!trip.ended) addFuel(row, trip.vehicle);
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
          label.textContent = trip.vehicle + ' · ' + direction;
          const color = age > 90000 ? '#eab46a' : lastStage === 'carregado' ? '#73b4ff' : '#95dc83';
          L.circleMarker([trip.lat, trip.lng], { color, fillOpacity: .9, radius: 8 })
            .bindTooltip(label).on('click', () => {
              selectedTrip = trip.id;
              showPath(trip.id, true, trip.hasRoute).catch(showError);
            }).addTo(markers);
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
    const parked = catalog.vehicles.filter(truck => !truck.busy).map(truck => {
      const row = document.createElement('article');
      const title = document.createElement('strong');
      title.textContent = truck.vehicle;
      const status = document.createElement('p');
      status.textContent = truck.hasLogin ? 'Disponível para despacho' : 'Disponível · acesso antigo';
      row.append(title, status);
      addFuel(row, truck.vehicle);
      return row;
    });
    const active = rows.filter((_, i) => !records[i].ended);
    const history = rows.filter((_, i) => records[i].ended);
    el('trips').replaceChildren(...active, ...parked, ...history);
    if (!rows.length && !parked.length) el('trips').textContent = 'Nenhum caminhão cadastrado.';
    if (selectedTrip) await showPath(selectedTrip, false);
  } finally {
    refreshing = false;
  }
}
function showError(error) { el('status').textContent = error.message; }
function logout() {
  sessionStorage.removeItem('previna-central-session');
  window.location.reload();
}
el('logout').addEventListener('click', logout);
async function openDashboard(value) {
  token = value;
  await refresh();
  sessionStorage.setItem('previna-central-session', value);
  el('login').hidden = true;
  el('password').value = '';
  clearInterval(timer);
  timer = setInterval(() => refresh().catch(error => {
    if (error.status === 403 || error.status === 401) logout();
    else showError(error);
  }), 10000);
}
const savedSession = sessionStorage.getItem('previna-central-session');
if (savedSession) openDashboard(savedSession).catch(() => sessionStorage.removeItem('previna-central-session'));
el('login').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = el('login').querySelector('button');
  submit.disabled = true;
  try {
    const result = await api('login', { email: el('email').value, password: el('password').value });
    await openDashboard(result.token);
  } catch (error) { showError(error); }
  finally { submit.disabled = false; }
});
el('saveFarmRoute').addEventListener('click', async () => {
  const farmKey = el('farmArea').value;
  const file = el('tripGpx').files[0];
  if (!farmKey || !file || savingRoute || dispatching) return;
  if (farmRoutes.has(farmKey) && !confirm('Substituir a rota cadastrada para futuras viagens desta área?')) return;
  savingRoute = true;
  updateButtons();
  try {
    if (file.size > 5000000) throw new Error('O GPX pode ter até 5 MB.');
    await api('farm-routes', { farmKey, route: parseGpx(await file.text()) });
    farmRoutes.add(farmKey);
    if (el('farmArea').value === farmKey) el('tripGpx').value = '';
    el('code').textContent = 'Rotograma salvo para a área selecionada.';
  } catch (error) { showError(error); }
  finally { savingRoute = false; updateButtons(); }
});

el('newTrip').addEventListener('submit', async event => {
  event.preventDefault();
  if (dispatching || savingRoute) return;
  dispatching = true;
  updateButtons();
  try {
    const data = Object.fromEntries(new FormData(event.target));
    const result = await api('trips', data);
    el('code').textContent = 'Rota enviada ao caminhão ' + result.vehicle + ' · ' + result.destination;
    await refresh();
  } catch (error) { showError(error); }
  finally { dispatching = false; updateButtons(); }
});

el('pairDevice').addEventListener('submit', async event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target));
  if (el('truckChoice').options.length > 1 &&
      [...el('truckChoice').options].some(option => option.value === data.vehicle.trim().toUpperCase()) &&
      !confirm('Substituir a senha deste caminhão? O motorista deverá entrar de novo.')) return;
  const submit = event.target.querySelector('button');
  submit.disabled = true;
  try {
    const device = await api('devices', data);
    el('pairCode').textContent = 'Acesso salvo. Login no APK: ' + device.vehicle;
    event.target.reset();
    await refresh();
  } catch (error) { showError(error); }
  finally { submit.disabled = false; }
});
