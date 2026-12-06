/* global FARMS, activePlotId, L, map, infoPanel */
(() => {
  const element = id => document.getElementById(id);
  const dialog = element('routeSetup');
  const fileInput = element('routeFile');
  const feedback = element('routeFeedback');
  const monitor = element('routeMonitor');
  const state = element('monitorState');
  const alertText = element('monitorAlert');
  const previewButton = element('previewRoute');
  const startButton = element('startRoute');
  const radius = 120;
  const maxFileSize = 5 * 1024 * 1024;
  let farm;
  let route;
  let importVersion = 0;
  let watchId;
  let session = 0;
  const routeLayer = L.featureGroup();
  const positionLayer = L.layerGroup();

  function routeKey(area) {
    return `previna-rotograma-v1:${area.codigo}:${area.lat}:${area.lng}`;
  }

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

  function renderSetup() {
    element('routeDetails').textContent = route
      ? `${route.lines.length} trecho(s) · ${route.hazards.length} ponto(s) de atenção`
      : 'Importe o GPX do trajeto autorizado para esta área.';
    previewButton.disabled = !route;
    startButton.disabled = !route;
  }

  element('openRotograma').addEventListener('click', () => {
    farm = FARMS[activePlotId];
    if (!farm) return;
    importVersion++;
    fileInput.value = '';
    feedback.textContent = '';
    element('routeFarm').textContent = `${farm.codigo} · ${farm.nome}${farm.quadricula ? ' · ' + farm.quadricula : ''}`;
    try {
      route = JSON.parse(localStorage.getItem(routeKey(farm)));
    } catch {
      route = null;
      feedback.textContent = 'Não foi possível ler o trajeto salvo neste aparelho.';
    }
    renderSetup();
    dialog.showModal();
  });

  element('closeRouteSetup').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { importVersion++; });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    const version = ++importVersion;
    const key = routeKey(farm);
    feedback.textContent = 'Lendo trajeto…';
    previewButton.disabled = true;
    startButton.disabled = true;
    try {
      if (file.size > maxFileSize) throw new Error('O GPX pode ter até 5 MB.');
      const updatedRoute = parseGpx(await file.text());
      if (version !== importVersion || !dialog.open) return;
      try {
        localStorage.setItem(key, JSON.stringify(updatedRoute));
      } catch {
        throw new Error('Sem espaço ou permissão para salvar o trajeto neste aparelho.');
      }
      route = updatedRoute;
      feedback.textContent = 'Trajeto salvo neste aparelho.';
    } catch (error) {
      if (version !== importVersion || !dialog.open) return;
      feedback.textContent = error.message;
    }
    renderSetup();
  });

  function stopTracking() {
    session++;
    if (watchId !== undefined) navigator.geolocation.clearWatch(watchId);
    watchId = undefined;
    map.removeLayer(routeLayer);
    map.removeLayer(positionLayer);
    routeLayer.clearLayers();
    positionLayer.clearLayers();
    monitor.hidden = true;
    alertText.textContent = '';
  }

  function drawRoute() {
    stopTracking();
    dialog.close();
    infoPanel.classList.remove('show');
    route.lines.forEach(line => L.polyline(line, { color: '#30d4b2', weight: 5 }).addTo(routeLayer));
    for (const hazard of route.hazards) {
      const label = document.createElement('span');
      label.textContent = hazard.name;
      L.circleMarker(hazard.coords, { radius: 7, color: '#ffca64', fillOpacity: .9 })
        .bindTooltip(label).addTo(routeLayer);
    }
    routeLayer.addTo(map);
    map.fitBounds(routeLayer.getBounds(), { padding: [40, 90], maxZoom: 17 });
    element('monitorFarm').textContent = `Trajeto · ${farm.nome}`;
    monitor.hidden = false;
  }

  previewButton.addEventListener('click', () => {
    drawRoute();
    state.textContent = 'Visualização do trajeto';
  });

  startButton.addEventListener('click', () => {
    drawRoute();
    if (!navigator.geolocation) {
      state.textContent = 'GPS indisponível neste navegador.';
      return;
    }
    const currentSession = session;
    const activeRoute = route;
    const warned = new Set();
    const marker = L.circleMarker([0, 0], { radius: 8, color: '#48aaff', fillOpacity: .8 });
    positionLayer.addTo(map);
    state.textContent = 'Aguardando sinal do GPS…';

    watchId = navigator.geolocation.watchPosition(({ coords, timestamp }) => {
      if (currentSession !== session) return;
      const position = L.latLng(coords.latitude, coords.longitude);
      marker.setLatLng(position).addTo(positionLayer);
      if (coords.accuracy > 60 || Date.now() - timestamp > 30000) {
        state.textContent = 'Sinal do GPS impreciso ou desatualizado.';
        alertText.textContent = '';
        return;
      }
      state.textContent = `GPS ativo · precisão aproximada de ${Math.round(coords.accuracy)} m`;
      const nearby = [];
      activeRoute.hazards.forEach((hazard, index) => {
        const distance = position.distanceTo(hazard.coords);
        if (distance > radius + 40) warned.delete(index);
        if (distance > radius) return;
        nearby.push({ name: hazard.name, distance, fresh: !warned.has(index) });
        warned.add(index);
      });
      nearby.sort((first, second) => first.distance - second.distance);
      const message = nearby.map(point => `${point.name} (${Math.round(point.distance)} m)`).join(' · ');
      alertText.textContent = message ? `Atenção: ${message}` : '';
      const newPoints = nearby.filter(point => point.fresh);
      if (newPoints.length && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
        const speech = new SpeechSynthesisUtterance('Atenção. ' + newPoints.map(point => point.name).join('. '));
        speech.lang = 'pt-BR';
        window.speechSynthesis.speak(speech);
      }
    }, error => {
      if (currentSession !== session) return;
      state.textContent = error.code === 1 ? 'Permita o acesso à localização para usar o GPS.' : 'GPS sem posição atual.';
      alertText.textContent = '';
      positionLayer.clearLayers();
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });

  element('stopRoute').addEventListener('click', stopTracking);
  window.addEventListener('pagehide', stopTracking);
})();
