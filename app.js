let userLat = null, userLon = null;
let smoothHeading = null, anchorHeading = null;
let headingBuffer = [];

// Parametry maksymalnej stabilizacji (odporność na drgania ręki i zakłócenia)
const BUFFER_SIZE = 45;     // Uśrednia ok. 1.5 sekundy odczytów
const SMOOTH_FACTOR = 0.025;// Bardzo powolne, płynne podążanie za ruchem
const LOCK_THRESHOLD = 4.0; // Zamraża okienka, dopóki obrót nie przekroczy 3.5°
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
        m.innerHTML = `<div class="bts-op">${bts.op}</div>
                       <div class="bts-dist"></div>
                       <div class="bts-info">${bts.name}</div>
                       <div class="bts-info">${bts.bands}</div>`;
        overlay.appendChild(m);
        return { data: bts, el: m, distEl: m.querySelector('.bts-dist') };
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

// Dodaje odczyt do bufora i liczy średnią wektorową (wycina piki i drgania)
function pushHeadingSample(deg) {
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
                const q = sensor.quaternion;
                const vx = 2 * (q[0] * q[2] + q[3] * q[1]);
                const vy = 2 * (q[1] * q[2] - q[3] * q[0]);
                const deg = (Math.atan2(-vx, -vy) * (180 / Math.PI) + 360) % 360;
                pushHeadingSample(deg);
                sensorInfoEl.textContent = "Tryb statywu (bufor 1.5s)";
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
    sensorInfoEl.textContent = "Tryb zapasowy (bufor 1.5s)";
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
            // Powolne podążanie za uśrednionym kierunkiem
            smoothHeading = (smoothHeading + angleDiff(target, smoothHeading) * SMOOTH_FACTOR + 360) % 360;

            // Kotwica: odblokowuje ruch dopiero po przekroczeniu progu 3.5 stopnia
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

                    if (Math.abs(diff) <= (FOV / 2) + 8) {
                        let stackIndex = visibleBearings.filter(b => Math.abs(b - bearing) < 4).length;
                        visibleBearings.push(bearing);

                        const xPx = (0.5 + (diff / FOV)) * screenW;
                        const baseYPx = (0.32 - (dist / MAX_DIST_KM) * 0.12) * screenH;
                        const yPx = baseYPx + (stackIndex * 68);

                        item.distEl.textContent = `${dist.toFixed(2)} km (${Math.round(bearing)}°)`;
                        item.el.style.display = 'block';
                        item.el.style.transform = `translate3d(${xPx.toFixed(1)}px, ${yPx.toFixed(1)}px, 0) translate(-50%, -50%)`;
                    } else {
                        item.el.style.display = 'none';
                    }
                } else {
                    item.el.style.display = 'none';
                }
            });
            countEl.textContent = count;
        }
    }

    requestAnimationFrame(renderLoop);
}
