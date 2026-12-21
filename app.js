const WORKER_URL = "https://tiny-wildflower-43c1" + ".boguslaw-gutomski.workers.dev";


let userLat = null, userLon = null;
let smoothHeading = null, anchorHeading = null;
let headingBuffer = [];
let manualOffset = 0;
let startTime = 0;

const BUFFER_SIZE = 20;
const SMOOTH_FACTOR = 0.04;
const LOCK_THRESHOLD = 4.0;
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

const calibBar = document.createElement('div');
calibBar.style.cssText = 'position:fixed;bottom:15px;left:10px;right:10px;z-index:4;background:rgba(0,0,0,0.85);padding:8px 12px;border-radius:8px;display:none;text-align:center;font-size:12px;';
calibBar.innerHTML = `
    <div style="margin-bottom:6px;">
        Korekta: <strong id="offset-val">0°</strong>
        <button id="reset-buf-btn" style="margin-left:6px;padding:4px 8px;background:#007bff;color:#fff;border:none;border-radius:4px;">Kompas</button>
        <button id="update-bts-btn" style="margin-left:6px;padding:4px 8px;background:#009900;color:#fff;border:none;border-radius:4px;font-weight:bold;">Plus 5 km (GPS)</button>
    </div>
    <input type="range" id="offset-slider" min="-180" max="180" value="0" style="width:90%;">
`;
document.body.appendChild(calibBar);

const offsetSlider = document.getElementById('offset-slider');
const offsetVal = document.getElementById('offset-val');
const resetBufBtn = document.getElementById('reset-buf-btn');
const updateBtsBtn = document.getElementById('update-bts-btn');

offsetSlider.addEventListener('input', (e) => {
    manualOffset = parseInt(e.target.value, 10);
    offsetVal.textContent = `${manualOffset > 0 ? '+' : ''}${manualOffset}°`;
});

resetBufBtn.addEventListener('click', () => {
    headingBuffer = [];
    smoothHeading = null;
    anchorHeading = null;
    startTime = performance.now();
});

updateBtsBtn.addEventListener('click', async () => {
    if (userLat === null || userLon === null) {
        statusEl.textContent = "Poczekaj na złapanie sygnału GPS!";
        return;
    }
    updateBtsBtn.textContent = "Pobieranie...";
    try {
        const res = await fetch(`${WORKER_URL}?lat=${userLat}&lon=${userLon}&r=5`);
        const newStations = await res.json();
        if (Array.isArray(newStations) && newStations.length > 0) {
            window.btsDatabase = newStations;
            initMarkers();
            statusEl.textContent = `Pobrano ${newStations.length} stacji Plus!`;
        } else {
            statusEl.textContent = "Brak stacji Plus w promieniu 5 km.";
        }
    } catch (e) {
        statusEl.textContent = "Błąd połączenia z Workerem.";
    }
    updateBtsBtn.textContent = "Plus 5 km (GPS)";
});

function initMarkers() {
    const db = window.btsDatabase || (typeof btsDatabase !== 'undefined' ? btsDatabase : []);
    overlay.innerHTML = '';
    const plusOnly = db.filter(bts => bts.op.toLowerCase().includes('plus'));
    markerElements = plusOnly.map(bts => {
        const m = document.createElement('div');
        m.className = 'bts-marker op-Plus';
        m.style.display = 'block';
        m.style.opacity = '0';
        m.style.transition = 'opacity 0.25s ease';
        const codeLabel = bts.btId ? ` ${bts.btId}` : '';
        m.innerHTML = `<div class="bts-op">Plus${codeLabel}</div>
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
    calibBar.style.display = 'block';
    startTime = performance.now();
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
            const acc = Math.round(pos.coords.accuracy);
            gpsEl.textContent = `${userLat.toFixed(4)}, ${userLon.toFixed(4)} (±${acc}m)`;
            statusEl.textContent = "Aktywny (tylko Plus 5 km)";
        }, err => {
            statusEl.textContent = "Błąd GPS: " + err.message;
        }, { enableHighAccuracy: true, maximumAge: 0 });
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
                const east = -2 * (x * z + w * y);
                const north = -2 * (y * z - w * x);
                const deg = (Math.atan2(east, north) * (180 / Math.PI) + 360) % 360;
                pushHeadingSample(deg);
                sensorInfoEl.textContent = "Kompas 3D (OK)";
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
    sensorInfoEl.textContent = "Tryb zapasowy";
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

        const finalHeading = (anchorHeading + manualOffset + 360) % 360;
        const displayDeg = Math.round(finalHeading) % 360;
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
                    const diff = angleDiff(bearing, finalHeading);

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
const radioHud = document.createElement('div');
radioHud.style.cssText = 'margin-top:4px;padding-top:4px;border-top:1px solid #444;color:#ffd700;font-weight:bold;display:none;';
document.getElementById('hud').appendChild(radioHud);

window.onAndroidRadioData = function(data) {
    if (!data || !data.tech) return;
    radioHud.style.display = 'block';
    const enbText = data.enb && data.enb > 0 ? ` | eNB: ${data.enb}` : '';
    const rssiText = (data.rssi && data.rssi !== 2147483647 && data.rssi !== -1) ? ` | RSSI: ${data.rssi} dBm` : '';
    radioHud.textContent = `${data.tech}${enbText} | PCI: ${data.pci} | RSRP: ${data.rsrp} dBm | RSRQ: ${data.rsrq} dB${rssiText} | SNR: ${data.snr} dB`;

    const activeEnb = data.enb ? String(data.enb) : "";
    markerElements.forEach(item => {
        const stationCode = (item.data.btId || "").replace(/\D/g, "");
        const opHeader = item.el.querySelector('.bts-op');
        if (activeEnb && stationCode && activeEnb === stationCode) {
            item.el.style.borderColor = "#ffd700";
            item.el.style.boxShadow = "0 0 15px rgba(255, 215, 0, 0.8)";
            opHeader.style.color = "#ffd700";
            opHeader.textContent = `Plus ${item.data.btId} [POŁĄCZONO]`;
        } else {
            item.el.style.borderColor = "#009900";
            item.el.style.boxShadow = "none";
            opHeader.style.color = "#4dff4d";
            opHeader.textContent = `Plus${item.data.btId ? ' ' + item.data.btId : ''}`;
        }
    });
};
