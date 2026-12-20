let userLat = null, userLon = null;
let smoothHeading = null, anchorHeading = null;
let headingBuffer = [];

const BUFFER_SIZE = 50;      // Uśrednia ok. 1.7 sekundy odczytów
const SMOOTH_FACTOR = 0.03;  // Płynne podążanie za obrotem
const LOCK_THRESHOLD = 4.0;  // Zamraża okienka przy drganiach ręki poniżej 4°
const MAX_DIST_KM = 5.0, FOV = 65;
let markerElements = [];

const startBtn = document.getElementById('start-btn');
const statusEl = document.getElementById('status');
const gpsEl = document.getElementById('gps');
const countEl = document.getElementById('count');
const sensorInfoEl = document.getElementById('sensor-info');
const overlay = document.getElementById('ar-overlay');
const crosshair = document.getElementById('crosshair');
const azimuthBadge = document.getElementById('azimuth-badge');

function initMarkers() {
    if (typeof btsDatabase === 'undefined') return;
    overlay.innerHTML = '';
    markerElements = btsDatabase.map(bts => {
        const m = document.createElement('div');
        m.className = `bts-marker op-${bts.op.replace('-', '')}`;
        m.style.display = 'block';
        m.style.opacity = '0';
        m.style.transition = 'opacity 0.25s ease';
        m.innerHTML = `<div class="bts-op">${bts.op}</div>
                       <div class="bts-dist"></div>
                       <div class="bts-info">${bts.name}</div>
                       <div class="bts-info">${bts.bands}</div>`;
        overlay.appendChild(m);
        return { data: bts, el: m, distEl: m.querySelector('.bts-dist'), visible: false };
    });
}

startBtn.addEventListener('click', async () => {
    startBtn.style.display = 'none';
    crosshair.style.display = 'block';
    initMarkers();

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        document.getElementById('camera').srcObject = stream;
    } catch (err) {
        statusEl.textContent = "Błąd kamery: " + err.message;
        return;
    }

    if ("geolocation" in navigator) {
        navigator.geolocation.watchPosition(pos => {
            userLat = pos.coords.latitude;
            userLon = pos.coords.longitude;
            gpsEl.textContent = `${userLat.toFixed(4)}, ${userLon.toFixed(4)}`;
            statusEl.textContent = "Aktywny (zasięg 5 km)";
        }, err => {
            statusEl.textContent = "Błąd GPS: " + err.message;
        }, { enableHighAccuracy: true });
    }

    startSensors();
    requestAnimationFrame(renderLoop);
});

function angleDiff(a, b) {
    let d = a - b;
    while (d < -180) d += 360;
    while (d > 180) d -= 360;
    return d;
}

function pushHeadingSample(deg) {
    if (isNaN(deg)) return;
    // Odrzuca pojedyncze błędne piki czujnika (> 45° w ułamku sekundy)
    if (smoothHeading !== null && Math.abs(angleDiff(deg, smoothHeading)) > 45 && headingBuffer.length > 10) {
        return;
    }
    const rad = deg * (Math.PI / 180);
    headingBuffer.push({ x: Math.cos(rad), y: Math.sin(rad) });
    if (headingBuffer.length > BUFFER_SIZE) {
        headingBuffer.shift();
    }
}

function getFilteredTargetHeading() {
    if (headingBuffer.length === 0) return null;
    let sumX = 0, sumY = 0;
    for (let i = 0; i < headingBuffer.length; i++) {
        sumX += headingBuffer[i].x;
        sumY += headingBuffer[i].y;
    }
    return (Math.atan2(sumY, sumX) * (180 / Math.PI) + 360) % 360;
}

function startSensors() {
    if ('AbsoluteOrientationSensor' in window) {
        try {
            const sensor = new AbsoluteOrientationSensor({ frequency: 30, referenceFrame: 'device' });
            sensor.addEventListener('reading', () => {
                const [x, y, z, w] = sensor.quaternion;
                // Rzutowanie kierunku tylnej kamery (0, 0, -1) na płaszczyznę poziomą (odporne na zadzieranie telefonu w górę)
                const dirX = -2 * (x * z + w * y);
                const dirY = -2 * (y * z - w * x);
                const deg = (Math.atan2(dirX, dirY) * (180 / Math.PI) + 360) % 360;
                pushHeadingSample(deg);
                sensorInfoEl.textContent = "Stabilizator anty-migotaniowy (OK)";
            });
            sensor.addEventListener('error', () => fallbackCompass());
            sensor.start();
            return;
        } catch (e) { fallbackCompass(); }
    } else {
        fallbackCompass();
    }
}

function fallbackCompass() {
    sensorInfoEl.textContent = "Tryb zapasowy (stabilizowany)";
    window.addEventListener('deviceorientationabsolute', (e) => {
        if (e.alpha !== null) pushHeadingSample((360 - e.alpha) % 360);
    }, true);
    window.addEventListener('deviceorientation', (e) => {
        if (e.webkitCompassHeading) pushHeadingSample(e.webkitCompassHeading);
        else if (e.alpha !== null && e.absolute) pushHeadingSample((360 - e.alpha) % 360);
    }, true);
}

function getCardinalDirection(deg) {
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    return dirs[Math.round(deg / 45) % 8];
}

function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371, p = Math.PI / 180;
    const a = Math.sin((lat2-lat1)*p/2)**2 + Math.cos(lat1*p)*Math.cos(lat2*p)*Math.sin((lon2-lon1)*p/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getBearing(lat1, lon1, lat2, lon2) {
    const p = Math.PI / 180, dLon = (lon2 - lon1) * p;
    const y = Math.sin(dLon) * Math.cos(lat2 * p);
    const x = Math.cos(lat1 * p) * Math.sin(lat2 * p) - Math.sin(lat1 * p) * Math.cos(lat2 * p) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function renderLoop() {
    const target = getFilteredTargetHeading();

    if (target !== null) {
        if (smoothHeading === null) {
            smoothHeading = target;
            anchorHeading = target;
        } else {
            smoothHeading = (smoothHeading + angleDiff(target, smoothHeading) * SMOOTH_FACTOR + 360) % 360;

            const diffFromAnchor = angleDiff(smoothHeading, anchorHeading);
            if (Math.abs(diffFromAnchor) > LOCK_THRESHOLD) {
                const excess = diffFromAnchor - Math.sign(diffFromAnchor) * LOCK_THRESHOLD;
                anchorHeading = (anchorHeading + excess + 360) % 360;
            }
        }

        const displayDeg = Math.round(anchorHeading) % 360;
        azimuthBadge.textContent = `${displayDeg}° ${getCardinalDirection(displayDeg)}`;

        if (userLat !== null && markerElements.length > 0) {
            let count = 0;
            let visibleBearings = [];
            const screenW = window.innerWidth;
            const screenH = window.innerHeight;

            markerElements.forEach(item => {
                const dist = getDistance(userLat, userLon, item.data.lat, item.data.lon);
                if (dist <= MAX_DIST_KM) {
                    count++;
                    const bearing = getBearing(userLat, userLon, item.data.lat, item.data.lon);
                    const diff = angleDiff(bearing, anchorHeading);

                    // Histereza widoczności: pojawia się przy 35°, znika dopiero przy 42° (zero migotania na krawędzi!)
                    const enterLimit = (FOV / 2) + 3;
                    const exitLimit = (FOV / 2) + 10;
                    const shouldShow = item.visible ? (Math.abs(diff) <= exitLimit) : (Math.abs(diff) <= enterLimit);

                    if (shouldShow) {
                        item.visible = true;
                        let stackIndex = visibleBearings.filter(b => Math.abs(b - bearing) < 4).length;
                        visibleBearings.push(bearing);

                        const xPx = (0.5 + (diff / FOV)) * screenW;
                        const baseYPx = (0.32 - (dist / MAX_DIST_KM) * 0.12) * screenH;
                        const yPx = baseYPx + (stackIndex * 68);

                        item.distEl.textContent = `${dist.toFixed(2)} km (${Math.round(bearing)}°)`;
                        item.el.style.opacity = '1';
                        item.el.style.transform = `translate3d(${xPx.toFixed(1)}px, ${yPx.toFixed(1)}px, 0) translate(-50%, -50%)`;
                    } else {
                        item.visible = false;
                        item.el.style.opacity = '0';
                    }
                } else {
                    item.visible = false;
                    item.el.style.opacity = '0';
                }
            });
            countEl.textContent = count;
        }
    }

    requestAnimationFrame(renderLoop);
}
