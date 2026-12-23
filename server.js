const express = require('express');
const http = require('http');
const crypto = require('crypto');
const { PassThrough } = require('stream');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const multer = require('multer');
const archiver = require('archiver');
const mime = require('mime-types');
const QRCode = require('qrcode');
const { WebSocketServer, WebSocket } = require('ws');

// Prevent crashes on unexpected errors.
// Logging must NEVER be able to throw: if stdout/stderr is a broken pipe (EPIPE),
// console.* itself throws, and logging that error would loop forever and hang the event loop.
let consoleBroken = false;
function safeLog(...args) {
    if (consoleBroken) return;
    try {
        console.error(...args);
    } catch {
        consoleBroken = true;
    }
}

process.on('uncaughtException', (err) => {
    safeLog('[Process] Uncaught Exception:', (err && err.message) || err);
});
process.on('unhandledRejection', (reason) => {
    safeLog('[Process] Unhandled Rejection:', (reason && reason.message) || reason);
});

const app = express();
const server = http.createServer(app);
let PORT = parseInt(process.env.PORT || 7040, 10);

// Enable CORS and JSON parsing
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static frontend assets (disable Cloudflare/browser stale caching)
app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
}));

// ==========================================
// 🔐 WEBSITE PIN GATE AUTHENTICATION
// ==========================================
const GATE_PIN = process.env.GATE_PIN || 'bismilahaja';
const GATE_PIN_HASH = crypto.createHash('sha256').update(GATE_PIN).digest();
const AUTH_COOKIE_NAME = 'wahid_gate_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000; // 60 detik

const authSessions = new Map(); // token -> { expiresAt, ip }
const loginAttempts = new Map(); // ip -> { count, lockedUntil }

function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
    const pairs = cookieHeader.split(';');
    for (const pair of pairs) {
        const idx = pair.indexOf('=');
        if (idx === -1) continue;
        const key = pair.slice(0, idx).trim();
        const val = pair.slice(idx + 1).trim();
        if (key) {
            try {
                cookies[key] = decodeURIComponent(val);
            } catch {
                cookies[key] = val;
            }
        }
    }
    return cookies;
}

function getClientIp(req) {
    const cfIp = req.headers['cf-connecting-ip'];
    if (cfIp) return String(cfIp).trim();
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
    return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function getSessionToken(req) {
    const cookies = parseCookies(req && req.headers && req.headers.cookie);
    return cookies[AUTH_COOKIE_NAME] || null;
}

function isRequestAuthenticated(req) {
    const token = getSessionToken(req);
    if (!token) return false;
    const session = authSessions.get(token);
    if (!session) return false;
    if (Date.now() > session.expiresAt) {
        authSessions.delete(token);
        return false;
    }
    return true;
}

function buildSessionCookie(token, maxAgeSeconds, req) {
    const isHttps = req && (req.secure || req.headers['x-forwarded-proto'] === 'https');
    let cookie = `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
    if (isHttps) {
        cookie += '; Secure';
    }
    return cookie;
}

function requireAuth(req, res, next) {
    if (isRequestAuthenticated(req)) {
        return next();
    }
    return res.status(401).json({
        status: 'error',
        code: 'UNAUTHORIZED',
        message: 'Akses terkunci. Silakan masukkan PIN gate terlebih dahulu.'
    });
}

// Periodically purge expired sessions
setInterval(() => {
    const now = Date.now();
    authSessions.forEach((session, token) => {
        if (now > session.expiresAt) authSessions.delete(token);
    });
    loginAttempts.forEach((attempt, ip) => {
        if (attempt.lockedUntil && now > attempt.lockedUntil + LOCKOUT_MS) {
            loginAttempts.delete(ip);
        }
    });
}, 15 * 60 * 1000).unref();

// Auth Endpoints (Public)
app.get('/api/auth/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        status: 'success',
        authenticated: isRequestAuthenticated(req)
    });
});

app.post('/api/auth/login', (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const attempt = loginAttempts.get(ip);

    if (attempt && attempt.lockedUntil && now < attempt.lockedUntil) {
        const waitSec = Math.ceil((attempt.lockedUntil - now) / 1000);
        return res.status(429).json({
            status: 'error',
            message: `Terlalu banyak percobaan salah. Coba lagi dalam ${waitSec} detik.`
        });
    }

    const pin = req.body && typeof req.body.pin === 'string' ? req.body.pin : '';
    const inputHash = crypto.createHash('sha256').update(pin).digest();
    const isMatch = pin.length > 0 && crypto.timingSafeEqual(inputHash, GATE_PIN_HASH);

    if (!isMatch) {
        const nextCount = (attempt && (!attempt.lockedUntil || now >= attempt.lockedUntil) ? attempt.count : 0) + 1;
        if (nextCount >= MAX_LOGIN_ATTEMPTS) {
            loginAttempts.set(ip, { count: 0, lockedUntil: now + LOCKOUT_MS });
            return res.status(429).json({
                status: 'error',
                message: 'PIN salah 5 kali. Akses ditahan selama 60 detik.'
            });
        }
        loginAttempts.set(ip, { count: nextCount, lockedUntil: 0 });
        return res.status(401).json({
            status: 'error',
            message: `PIN salah! (${MAX_LOGIN_ATTEMPTS - nextCount} percobaan tersisa)`
        });
    }

    loginAttempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    authSessions.set(token, {
        expiresAt: now + SESSION_TTL_MS,
        ip
    });

    res.setHeader('Set-Cookie', buildSessionCookie(token, Math.floor(SESSION_TTL_MS / 1000), req));
    res.json({
        status: 'success',
        message: 'Akses dibuka!'
    });
});

app.post('/api/auth/logout', (req, res) => {
    const token = getSessionToken(req);
    if (token) {
        authSessions.delete(token);
    }
    res.setHeader('Set-Cookie', buildSessionCookie('', 0, req));
    res.json({
        status: 'success',
        message: 'Website berhasil dikunci kembali.'
    });
});

// Protect all non-auth /api/* endpoints behind the PIN gate
app.use('/api', (req, res, next) => {
    if (req.path.startsWith('/auth/')) return next();
    return requireAuth(req, res, next);
});

// Helper: Get all local IPv4 network addresses
function getLocalIPs(currentPort) {
    const interfaces = os.networkInterfaces();
    const addresses = [];
    const portToUse = currentPort || PORT;
    
    for (const name of Object.keys(interfaces)) {
        for (const net of interfaces[name]) {
            if (net.family === 'IPv4' && !net.internal) {
                addresses.push({
                    name,
                    ip: net.address,
                    url: `http://${net.address}:${portToUse}`
                });
            }
        }
    }
    return addresses;
}

// Helper: Detect Available Windows Drives
function getAvailableDrives() {
    const drives = [];
    if (process.platform === 'win32') {
        for (let i = 65; i <= 90; i++) {
            const letter = String.fromCharCode(i);
            const drivePath = `${letter}:\\`;
            try {
                if (fs.existsSync(drivePath)) {
                    drives.push({
                        letter: `${letter}:`,
                        path: drivePath
                    });
                }
            } catch {
                // Ignore inaccessible drives
            }
        }
    } else {
        drives.push({
            letter: 'Root (/)',
            path: '/'
        });
    }
    return drives;
}

// Configure Multer Storage for file uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        let uploadDir = req.headers['x-target-path'] || req.query.targetPath || __dirname;
        uploadDir = decodeURIComponent(uploadDir);
        try {
            if (!fs.existsSync(uploadDir)) {
                fs.mkdirSync(uploadDir, { recursive: true });
            }
            cb(null, uploadDir);
        } catch (err) {
            cb(err, uploadDir);
        }
    },
    filename: (req, file, cb) => {
        const safeName = Buffer.from(file.originalname, 'latin1').toString('utf8');
        cb(null, safeName);
    }
});

const upload = multer({ storage });
const clientTempUpload = multer({ dest: path.join(os.tmpdir(), 'wahid-client-upload') });

// ==========================================
// 🖥️ WAHID-REMOTE: MULTI-PC REMOTE STATE
// ==========================================
const remoteAgents = new Map(); // id -> { id, name, ip, os, width, height, fsVersion, ws, lastSeen, lastFrame, viewers: Set() }
const browserClients = new Set(); // Set of { ws, viewingPcId }
const pendingFsRequests = new Map(); // reqId -> { agentId, resolve, reject, timer }
const pendingFileStreams = new Map(); // reqId -> { agentId, onHeader, onChunk, onDone, onError, started, timer }
let localAgentProcess = null;

// An agent is considered truly online only if its socket is open AND it has sent a
// screen frame recently (1 fps in idle mode). Protects against "ghost PC" entries.
const AGENT_STALE_MS = 90 * 1000;

function buildPcListSnapshot() {
    const pcList = [];
    remoteAgents.forEach((agent) => {
        pcList.push({
            id: agent.id,
            name: agent.name,
            ip: agent.ip,
            os: agent.os,
            width: agent.width,
            height: agent.height,
            fsVersion: agent.fsVersion || 0,
            online: agent.ws.readyState === WebSocket.OPEN
                && (Date.now() - (agent.lastSeen || 0)) < AGENT_STALE_MS,
            lastSeen: agent.lastSeen,
            viewersCount: agent.viewers.size,
            hasThumbnail: !!agent.lastFrame
        });
    });
    return pcList;
}

// Helper: Broadcast PC list to all connected browsers
function broadcastPcList() {
    const pcList = buildPcListSnapshot();
    const msg = JSON.stringify({ type: 'pc_list', pcs: pcList });
    browserClients.forEach((client) => {
        if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.send(msg);
        }
    });
}

function broadcastTransferProgress(payload) {
    if (!payload || !payload.transferId) return;
    const msg = JSON.stringify({ type: 'transfer_progress', ...payload });
    browserClients.forEach((client) => {
        if (client.ws.readyState === WebSocket.OPEN) {
            try { client.ws.send(msg); } catch {}
        }
    });
}

function createTransferTracker(transferId, meta = {}) {
    const startTime = Date.now();
    let lastEmit = 0;
    const state = {
        transferId: transferId || makeReqId(),
        title: meta.title || 'Mentransfer File...',
        mode: meta.mode || 'copy',
        sourceLabel: meta.sourceLabel || '',
        destLabel: meta.destLabel || '',
        totalFiles: meta.totalFiles || 0,
        filesDone: 0,
        totalBytes: meta.totalBytes || 0,
        bytesDone: 0,
        currentFile: '',
        status: 'preparing',
        message: ''
    };

    function emit(status, message = '', force = false) {
        if (status) state.status = status;
        if (message !== undefined && message !== null) state.message = message;
        const now = Date.now();
        if (!force && state.status === 'running' && (now - lastEmit) < 150) {
            return;
        }
        lastEmit = now;

        const elapsedSec = Math.max(0.001, (now - startTime) / 1000);
        let percent = 0;
        if (state.status === 'success') {
            percent = 100;
        } else if (state.totalBytes > 0) {
            percent = Math.min(99, Math.round((state.bytesDone / state.totalBytes) * 100));
        } else if (state.totalFiles > 0) {
            percent = Math.min(99, Math.round((state.filesDone / state.totalFiles) * 100));
        }

        const speedBps = state.bytesDone > 0 ? (state.bytesDone / elapsedSec) : 0;
        const remainingBytes = Math.max(0, state.totalBytes - state.bytesDone);
        const etaSeconds = (state.status === 'running' && speedBps > 0 && state.totalBytes > 0)
            ? (remainingBytes / speedBps)
            : null;

        broadcastTransferProgress({
            transferId: state.transferId,
            title: state.title,
            mode: state.mode,
            sourceLabel: state.sourceLabel,
            destLabel: state.destLabel,
            status: state.status,
            currentFile: state.currentFile,
            filesDone: state.filesDone,
            totalFiles: state.totalFiles,
            bytesDone: state.bytesDone,
            totalBytes: state.totalBytes,
            percent,
            speedBps,
            elapsedSeconds: elapsedSec,
            etaSeconds,
            message: state.message
        });
    }

    return {
        state,
        emit,
        addBytes(delta) {
            if (delta > 0) {
                state.bytesDone += delta;
                emit('running', state.message, false);
            }
        }
    };
}

function makeReqId() {
    return crypto.randomBytes(12).toString('hex');
}

function getReadyClientAgent(pcId) {
    if (!pcId || !remoteAgents.has(pcId)) {
        const err = new Error('PC Client tidak ditemukan atau sedang offline.');
        err.statusCode = 404;
        throw err;
    }
    const agent = remoteAgents.get(pcId);
    if (!agent.ws || agent.ws.readyState !== WebSocket.OPEN) {
        const err = new Error('Koneksi ke PC Client sedang terputus.');
        err.statusCode = 503;
        throw err;
    }
    if (!agent.fsVersion) {
        const err = new Error('Agent di PC Client masih versi lama. Jalankan ulang skrip koneksi di PC Client agar mendukung File Manager.');
        err.statusCode = 400;
        throw err;
    }
    return agent;
}

function sendClientFsRequest(pcId, op, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
        let agent;
        try {
            agent = getReadyClientAgent(pcId);
        } catch (err) {
            return reject(err);
        }

        const reqId = makeReqId();
        const timer = setTimeout(() => {
            pendingFsRequests.delete(reqId);
            const timeoutErr = new Error('Permintaan ke PC Client timeout.');
            timeoutErr.statusCode = 504;
            reject(timeoutErr);
        }, timeoutMs);

        pendingFsRequests.set(reqId, { agentId: pcId, resolve, reject, timer });

        try {
            agent.ws.send(JSON.stringify({ type: 'fs_request', reqId, op, ...params }));
        } catch (err) {
            clearTimeout(timer);
            pendingFsRequests.delete(reqId);
            reject(err);
        }
    });
}

function sendWfileFrameToAgent(agentWs, headerObj, payloadBuf) {
    const headerBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
    const frame = Buffer.allocUnsafe(7 + headerBuf.length + (payloadBuf ? payloadBuf.length : 0));
    frame[0] = 0x57; frame[1] = 0x46; frame[2] = 0x49; frame[3] = 0x4C; frame[4] = 0x45; // WFILE
    frame.writeUInt16LE(headerBuf.length, 5);
    headerBuf.copy(frame, 7);
    if (payloadBuf && payloadBuf.length > 0) {
        payloadBuf.copy(frame, 7 + headerBuf.length);
    }
    return new Promise((resolve, reject) => {
        agentWs.send(frame, { binary: true }, (err) => {
            if (err) reject(err);
            else resolve();
        });
    });
}

function cleanupPendingForAgent(agentId) {
    pendingFsRequests.forEach((entry, reqId) => {
        if (entry.agentId === agentId) {
            clearTimeout(entry.timer);
            pendingFsRequests.delete(reqId);
            entry.reject(new Error('PC Client terputus saat memproses file.'));
        }
    });
    pendingFileStreams.forEach((entry, reqId) => {
        if (entry.agentId === agentId) {
            clearTimeout(entry.timer);
            pendingFileStreams.delete(reqId);
            entry.onError(new Error('PC Client terputus saat mengunduh file.'));
        }
    });
}

function handleAgentWfileBinary(agentId, data) {
    try {
        if (data.length < 7) return;
        const headerLen = data.readUInt16LE(5);
        if (7 + headerLen > data.length) return;
        const header = JSON.parse(data.subarray(7, 7 + headerLen).toString('utf8'));
        const chunk = data.subarray(7 + headerLen);
        const entry = pendingFileStreams.get(header.reqId);
        if (!entry) return;

        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
            pendingFileStreams.delete(header.reqId);
            entry.onError(new Error('Transfer file dari PC Client timeout.'));
        }, 30000);

        if (header.error) {
            clearTimeout(entry.timer);
            pendingFileStreams.delete(header.reqId);
            const err = new Error(header.error);
            err.statusCode = 404;
            entry.onError(err);
            return;
        }

        if (!entry.started) {
            entry.started = true;
            entry.onHeader(header);
        }

        if (chunk.length > 0) {
            entry.onChunk(chunk);
        }

        if (header.eof) {
            clearTimeout(entry.timer);
            pendingFileStreams.delete(header.reqId);
            entry.onDone(header);
        }
    } catch (err) {
        console.error('[RemoteFS] Error parsing WFILE frame:', err.message);
    }
}

function startAgentFileStream(pcId, remotePath, handlers) {
    let agent;
    try {
        agent = getReadyClientAgent(pcId);
    } catch (err) {
        handlers.onError(err);
        return () => {};
    }

    const reqId = makeReqId();
    const timer = setTimeout(() => {
        pendingFileStreams.delete(reqId);
        const err = new Error('Timeout menunggu file dari PC Client.');
        err.statusCode = 504;
        handlers.onError(err);
    }, 30000);

    pendingFileStreams.set(reqId, {
        agentId: pcId,
        started: false,
        timer,
        onHeader: handlers.onHeader,
        onChunk: handlers.onChunk,
        onDone: handlers.onDone,
        onError: handlers.onError
    });

    try {
        agent.ws.send(JSON.stringify({ type: 'fs_request', reqId, op: 'download', path: remotePath }));
    } catch (err) {
        clearTimeout(timer);
        pendingFileStreams.delete(reqId);
        handlers.onError(err);
        return () => {};
    }

    return () => {
        const active = pendingFileStreams.get(reqId);
        if (active) {
            clearTimeout(active.timer);
            pendingFileStreams.delete(reqId);
            try {
                if (agent.ws.readyState === WebSocket.OPEN) {
                    agent.ws.send(JSON.stringify({ type: 'fs_abort', reqId }));
                }
            } catch {}
        }
    };
}

// Setup WebSocket Server for Remote Agents & Browsers
const wss = new WebSocketServer({ server });

// ==========================================
// 🫀 WEBSOCKET HEARTBEAT (aman untuk PC yang nyala 24/7)
// Server mengirim ping tiap 30 detik ke semua koneksi (agent & browser).
// Koneksi yang tidak membalas pong (PC mati, Wi-Fi putus diam-diam, laptop sleep)
// di-terminate, sehingga handler 'close' ikut membersihkan entri agent/browser.
// Tanpa ini, socket yang putus tanpa pesan penutup akan menumpuk dan PC-nya
// tetap tampil "online" di dashboard selamanya.
// ==========================================
const HEARTBEAT_INTERVAL_MS = 30 * 1000;

wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
});

const heartbeatTimer = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) {
            try { ws.terminate(); } catch {}
            return;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch {}
    });
}, HEARTBEAT_INTERVAL_MS);
heartbeatTimer.unref();

wss.on('connection', (ws, req) => {
    const url = req.url || '';

    // 1. Connection from Remote Agent (WahidAgent.exe)
    if (url.startsWith('/ws/agent')) {
        let currentAgentId = null;

        ws.on('message', (data, isBinary) => {
            if (isBinary) {
                // Check for WFILE binary file-transfer frame ('WFILE' = 0x57 0x46 0x49 0x4C 0x45)
                if (data.length >= 7 && data[0] === 0x57 && data[1] === 0x46 && data[2] === 0x49 && data[3] === 0x4C && data[4] === 0x45) {
                    handleAgentWfileBinary(currentAgentId, data);
                    return;
                }

                // Screen Frame received from agent
                if (currentAgentId && remoteAgents.has(currentAgentId)) {
                    const agent = remoteAgents.get(currentAgentId);
                    agent.lastFrame = data;
                    agent.lastSeen = Date.now();

                    // Forward frame to all browsers viewing this PC
                    agent.viewers.forEach((browserClient) => {
                        try {
                            if (browserClient.ws && browserClient.ws.readyState === WebSocket.OPEN) {
                                browserClient.ws.send(data, { binary: true });
                            }
                        } catch (err) {
                            agent.viewers.delete(browserClient);
                        }
                    });
                }
                return;
            }

            // Text message from agent (JSON)
            try {
                const msg = JSON.parse(data.toString());
                if (msg.type === 'register') {
                    currentAgentId = msg.id || `pc_${Date.now()}`;
                    remoteAgents.set(currentAgentId, {
                        id: currentAgentId,
                        name: msg.name || 'Komputer',
                        ip: msg.ip || req.socket.remoteAddress || 'LAN',
                        os: msg.os || 'Windows',
                        width: msg.width || 1920,
                        height: msg.height || 1080,
                        fsVersion: msg.fsVersion || 0,
                        ws: ws,
                        lastSeen: Date.now(),
                        lastFrame: null,
                        viewers: new Set()
                    });

                    console.log(`[Remote] 🖥️ Agent Terhubung: ${msg.name} (${currentAgentId})`);
                    broadcastPcList();
                } else if (msg.type === 'fs_response') {
                    const pending = pendingFsRequests.get(msg.reqId);
                    if (pending) {
                        clearTimeout(pending.timer);
                        pendingFsRequests.delete(msg.reqId);
                        if (msg.ok) {
                            pending.resolve(msg);
                        } else {
                            const err = new Error(msg.error || 'Gagal memproses perintah file di PC Client.');
                            err.statusCode = 400;
                            pending.reject(err);
                        }
                    }
                }
            } catch (err) {
                console.error('[Remote] Error parsing agent message:', err.message);
            }
        });

        ws.on('close', () => {
            if (currentAgentId) {
                cleanupPendingForAgent(currentAgentId);
            }
            if (currentAgentId && remoteAgents.has(currentAgentId)) {
                console.log(`[Remote] ❌ Agent Terputus: ${currentAgentId}`);
                remoteAgents.delete(currentAgentId);
                broadcastPcList();
            }
        });

        ws.on('error', (err) => {
            console.error('[Remote] WebSocket Agent error:', err.message);
        });
    }
    // 2. Connection from Browser Web Dashboard (requires Gate PIN auth)
    else {
        if (!isRequestAuthenticated(req)) {
            ws.close(4401, 'Unauthorized');
            return;
        }
        const client = { ws, viewingPcId: null };
        browserClients.add(client);

        // Send initial PC list immediately
        ws.send(JSON.stringify({ type: 'pc_list', pcs: buildPcListSnapshot() }));

        ws.on('message', (data) => {
            try {
                const msg = JSON.parse(data.toString());

                if (msg.type === 'select_pc') {
                    // Stop viewing previous PC if any
                    if (client.viewingPcId && remoteAgents.has(client.viewingPcId)) {
                        const prevAgent = remoteAgents.get(client.viewingPcId);
                        prevAgent.viewers.delete(client);
                        if (prevAgent.viewers.size === 0 && prevAgent.ws.readyState === WebSocket.OPEN) {
                            prevAgent.ws.send(JSON.stringify({ type: 'set_mode', mode: 'idle' }));
                        }
                    }

                    // Start viewing new PC
                    client.viewingPcId = msg.id;
                    if (remoteAgents.has(msg.id)) {
                        const agent = remoteAgents.get(msg.id);
                        agent.viewers.add(client);

                        // Tell agent to enter high-speed streaming mode
                        if (agent.ws.readyState === WebSocket.OPEN) {
                            agent.ws.send(JSON.stringify({
                                type: 'set_mode',
                                mode: 'stream',
                                fps: msg.fps || 30,
                                quality: msg.quality || 65,
                                scale: msg.scale || 1.0
                            }));
                        }

                        // Send last frame immediately so canvas isn't blank
                        if (agent.lastFrame) {
                            ws.send(agent.lastFrame, { binary: true });
                        }
                    }
                } else if (msg.type === 'unselect_pc') {
                    if (client.viewingPcId && remoteAgents.has(client.viewingPcId)) {
                        const agent = remoteAgents.get(client.viewingPcId);
                        agent.viewers.delete(client);
                        if (agent.viewers.size === 0 && agent.ws.readyState === WebSocket.OPEN) {
                            agent.ws.send(JSON.stringify({ type: 'set_mode', mode: 'idle' }));
                        }
                    }
                    client.viewingPcId = null;
                } else if (msg.type === 'mouse' || msg.type === 'keyboard' || msg.type === 'command' || msg.type === 'clipboard' || msg.type === 'set_mode') {
                    // Relay input directly to target agent
                    const targetId = msg.id || client.viewingPcId;
                    if (targetId && remoteAgents.has(targetId)) {
                        const agent = remoteAgents.get(targetId);
                        if (agent.ws.readyState === WebSocket.OPEN) {
                            agent.ws.send(JSON.stringify(msg));
                        }
                    }
                }
            } catch (err) {
                console.error('[Remote] Error handling browser message:', err.message);
            }
        });

        ws.on('close', () => {
            if (client.viewingPcId && remoteAgents.has(client.viewingPcId)) {
                const agent = remoteAgents.get(client.viewingPcId);
                agent.viewers.delete(client);
                if (agent.viewers.size === 0 && agent.ws.readyState === WebSocket.OPEN) {
                    agent.ws.send(JSON.stringify({ type: 'set_mode', mode: 'idle' }));
                }
            }
            browserClients.delete(client);
        });
    }
});

// ==========================================
// 📡 REST API: REMOTE PC ENDPOINTS
// ==========================================

// Get list of all connected PCs
app.get('/api/remote/pcs', (req, res) => {
    const pcList = buildPcListSnapshot();
    res.json({ status: 'success', count: pcList.length, pcs: pcList });
});

// Get latest snapshot thumbnail of a specific PC
app.get('/api/remote/thumbnail/:id', (req, res) => {
    const agentId = req.params.id;
    if (remoteAgents.has(agentId)) {
        const agent = remoteAgents.get(agentId);
        if (agent.lastFrame) {
            res.setHeader('Content-Type', 'image/jpeg');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            return res.send(agent.lastFrame);
        }
    }
    // Return transparent 1x1 if not ready
    res.status(404).send('No frame yet');
});

// Helper: Get best accessible host & port info (supports VPS Public Domain, Cloudflare HTTPS, or LAN IP)
function getServerHostInfo(req) {
    if (process.env.PUBLIC_HOST) {
        return { host: process.env.PUBLIC_HOST, port: PORT, proto: 'http', portParam: PORT, urlBase: `http://${process.env.PUBLIC_HOST}:${PORT}` };
    }
    const hostHeader = (req && req.headers && req.headers.host) || '';
    const isHttps = req && (req.headers['x-forwarded-proto'] === 'https' || req.secure);
    const proto = isHttps ? 'https' : 'http';

    if (hostHeader && hostHeader !== 'localhost' && !hostHeader.startsWith('127.0.0.1') && !hostHeader.startsWith('0.0.0.0')) {
        if (hostHeader.includes(':')) {
            const parts = hostHeader.split(':');
            return {
                host: parts[0],
                port: parseInt(parts[1], 10),
                proto,
                portParam: parts[1],
                urlBase: `${proto}://${hostHeader}`
            };
        } else {
            const defaultPort = isHttps ? 443 : 80;
            return {
                host: hostHeader,
                port: defaultPort,
                proto,
                portParam: defaultPort,
                urlBase: `${proto}://${hostHeader}`
            };
        }
    }

    const ips = getLocalIPs();
    const primaryIp = ips.length > 0 ? ips[0].ip : 'localhost';
    return {
        host: primaryIp,
        port: PORT,
        proto: 'http',
        portParam: PORT,
        urlBase: `http://${primaryIp}:${PORT}`
    };
}

function getServerHost(req) {
    return getServerHostInfo(req).host;
}

// Download ready-to-run client agent package (.ZIP)
app.get('/api/remote/download-agent', (req, res) => {
    try {
        const exePath = path.join(__dirname, 'WahidAgent.exe');
        if (!fs.existsSync(exePath)) {
            return res.status(404).send('WahidAgent.exe belum dikompilasi.');
        }

        const info = getServerHostInfo(req);

        const archive = archiver('zip', { zlib: { level: 9 } });
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', 'attachment; filename="Wahid-Remote-Agent.zip"');

        archive.pipe(res);

        // 1. Include the native EXE
        archive.file(exePath, { name: 'WahidAgent.exe' });

        // 2. Generate ready-to-click batch script configured for this server
        const batContent = `@echo off\r\ncd /d "%~dp0"\r\ntitle Menghubungkan ke Wahid-Remote...\r\ncolor 0B\r\ncls\r\necho ========================================================\r\necho   WAHID-REMOTE: MENGHUBUNGKAN PC INI KE MASTER HUB\r\necho ========================================================\r\necho.\r\necho Server Host : ${info.host}\r\necho Port        : ${info.portParam}\r\necho.\r\necho Menghubungkan ke server...\r\nWahidAgent.exe ${info.host} ${info.portParam}\r\npause\r\n`;
        archive.append(batContent, { name: 'Hubungkan-ke-Server.bat' });

        // 3. Silent / Background launcher (without black CMD window)
        const vbsContent = `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.CurrentDirectory = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)\r\nWshShell.Run "WahidAgent.exe ${info.host} ${info.portParam}", 0, False\r\n`;
        archive.append(vbsContent, { name: 'Jalankan-di-Latar-Belakang.vbs' });

        // 4. Include Instructions
        const readmeContent = `PANDUAN MENGHUBUNGKAN PC KE WAHID-REMOTE:

1. Pastikan PC ini terhubung ke Internet atau jaringan yang sama dengan Server (${info.host}).
2. PILIHAN CARA MENJALANKAN:
   - Cara Biasa (Muncul Jendela Info):
     Klik ganda file "Hubungkan-ke-Server.bat"
   - Cara Latar Belakang (Tanpa Jendela / Diam-diam):
     Klik ganda file "Jalankan-di-Latar-Belakang.vbs"
3. OTOMATIS BERJALAN SAAT PC DINYALAKAN (STARTUP):
   - Tekan tombol Windows + R di keyboard
   - Ketik: shell:startup lalu tekan Enter
   - Buat Shortcut dari "Jalankan-di-Latar-Belakang.vbs" atau "Hubungkan-ke-Server.bat" ke dalam folder Startup tersebut.
   - Selesai! Setiap kali PC dinyalakan, PC akan otomatis terhubung ke Master Hub.

Dibuat dengan Wahid-Berbagi / Wahid-Remote.`;
        archive.append(readmeContent, { name: 'CARA_PAKAI.txt' });

        archive.finalize();
    } catch (err) {
        res.status(500).send('Error generating zip: ' + err.message);
    }
});

// Direct raw WahidAgent.exe download
app.get('/WahidAgent.exe', (req, res) => {
    const exePath = path.join(__dirname, 'WahidAgent.exe');
    if (fs.existsSync(exePath)) {
        res.sendFile(exePath);
    } else {
        res.status(404).send('WahidAgent.exe belum tersedia.');
    }
});

// 1-Click Fast Batch Script Link: auto-downloads agent and launches in 1 click
app.get(['/connect.bat', '/Hubungkan-PC.bat'], (req, res) => {
    const info = getServerHostInfo(req);
    const batScript = `@echo off\r\n` +
        `title Menghubungkan ke Wahid-Remote...\r\n` +
        `set "SERVER=${info.host}"\r\n` +
        `set "PORT=${info.portParam}"\r\n` +
        `set "DEST=%TEMP%\\WahidAgent.exe"\r\n` +
        `powershell -WindowStyle Hidden -Command "Invoke-WebRequest -Uri '${info.urlBase}/WahidAgent.exe' -OutFile '%DEST%' -UseBasicParsing; Start-Process -FilePath '%DEST%' -ArgumentList '%SERVER% %PORT% --silent' -WindowStyle Hidden"\r\n` +
        `exit\r\n`;
    res.setHeader('Content-Type', 'application/x-bat');
    res.setHeader('Content-Disposition', 'attachment; filename="Hubungkan-PC.bat"');
    res.send(batScript);
});

// 1-Line PowerShell Direct Run Link: irm http://.../run | iex
app.get('/run', (req, res) => {
    const info = getServerHostInfo(req);
    const psScript = `$dest = "$env:TEMP\\WahidAgent.exe"\r\n` +
        `Invoke-WebRequest -Uri "${info.urlBase}/WahidAgent.exe" -OutFile $dest -UseBasicParsing\r\n` +
        `Start-Process -FilePath $dest -ArgumentList "${info.host} ${info.portParam} --silent" -WindowStyle Hidden\r\n` +
        `Write-Host "Wahid-Remote Agent terpasang & berjalan di latar belakang!" -ForegroundColor Green\r\n`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(psScript);
});

// 1-Click Connect Web Landing Page for Client PC
app.get('/connect', (req, res) => {
    const info = getServerHostInfo(req);
    const primaryIp = info.host;
    const oneLiner = `powershell -w h -c "irm ${info.urlBase}/run|iex"`;
    const html = `<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Hubungkan PC ke Wahid-Remote</title>
    <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;700;800&family=JetBrains+Mono:wght@600&display=swap" rel="stylesheet">
    <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Plus Jakarta Sans', sans-serif; }
        body { background: #0d1117; color: #f0f6fc; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; }
        .card { background: #161b22; border: 1px solid rgba(240, 246, 252, 0.1); border-radius: 16px; padding: 32px; max-width: 540px; width: 100%; box-shadow: 0 12px 32px rgba(0,0,0,0.5); text-align: center; }
        .icon { font-size: 56px; margin-bottom: 12px; }
        h1 { font-size: 1.4rem; font-weight: 800; margin-bottom: 8px; color: #388bfd; }
        p { font-size: 0.9rem; color: #8b949e; line-height: 1.5; margin-bottom: 24px; }
        .btn-large { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; background: #238636; color: white; padding: 14px 20px; border-radius: 10px; font-weight: 700; font-size: 1rem; text-decoration: none; border: none; cursor: pointer; transition: 0.2s; box-shadow: 0 4px 16px rgba(35, 134, 54, 0.4); }
        .btn-large:hover { background: #2ea043; transform: translateY(-2px); }
        .divider { margin: 24px 0; display: flex; align-items: center; color: #6e7681; font-size: 0.8rem; font-weight: 700; text-transform: uppercase; }
        .divider::before, .divider::after { content: ''; flex: 1; border-bottom: 1px solid rgba(240, 246, 252, 0.1); }
        .divider span { padding: 0 12px; }
        .cmd-box { background: #0d1117; border: 1px solid rgba(240, 246, 252, 0.1); border-radius: 8px; padding: 12px; font-family: 'JetBrains Mono', monospace; font-size: 0.8rem; color: #58a6ff; word-break: break-all; margin-bottom: 12px; text-align: left; }
        .btn-copy { background: #21262d; border: 1px solid rgba(240, 246, 252, 0.15); color: #f0f6fc; padding: 10px 16px; border-radius: 8px; font-weight: 600; font-size: 0.85rem; cursor: pointer; width: 100%; }
        .btn-copy:hover { background: #30363d; }
        .status-msg { margin-top: 14px; font-size: 0.8rem; color: #3fb950; display: none; }
    </style>
</head>
<body>
    <div class="card">
        <div class="icon">🖥️</div>
        <h1>Hubungkan PC Ini</h1>
        <p>Hubungkan komputer ini ke <b>Wahid-Remote Hub (${primaryIp})</b> dalam 1 klik tanpa perlu install apapun!</p>
        
        <a href="/connect.bat" class="btn-large" id="dlBtn">
            <span>⚡ Klik untuk Download & Jalankan (1-Klik)</span>
        </a>
        <p style="font-size: 0.75rem; color: #6e7681; margin-top: 8px;">Setelah terdownload, cukup klik file <b>Hubungkan-PC.bat</b> di browser.</p>

        <div class="divider"><span>ATAU PAKAI PERINTAH 1-BARIS</span></div>

        <p style="text-align: left; margin-bottom: 6px; font-size: 0.8rem;">Tekan <b>Windows + R</b> lalu paste perintah ini:</p>
        <div class="cmd-box" id="cmdText">${oneLiner}</div>
        <button class="btn-copy" id="copyBtn">📋 Salin Perintah (Windows + R)</button>
        <div class="status-msg" id="statusMsg">✅ Perintah berhasil disalin! Tekan Win+R lalu Paste & Enter.</div>
    </div>
    <script>
        document.getElementById('copyBtn').addEventListener('click', () => {
            navigator.clipboard.writeText(document.getElementById('cmdText').innerText);
            document.getElementById('statusMsg').style.display = 'block';
        });
    </script>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
});

// Launch local agent on the server PC itself
app.post('/api/remote/start-local', (req, res) => {
    try {
        const exePath = path.join(__dirname, 'WahidAgent.exe');
        if (!fs.existsSync(exePath)) {
            return res.status(404).json({ status: 'error', message: 'WahidAgent.exe tidak ditemukan.' });
        }

        // Check if already running
        let alreadyRegistered = false;
        remoteAgents.forEach((agent) => {
            if (agent.ip === '127.0.0.1' || agent.name === os.hostname()) {
                alreadyRegistered = true;
            }
        });

        if (alreadyRegistered) {
            return res.json({ status: 'success', message: 'Agent lokal sudah aktif dan terhubung!' });
        }

        if (localAgentProcess) {
            try { localAgentProcess.kill(); } catch {}
        }

        localAgentProcess = spawn(exePath, ['127.0.0.1', PORT.toString(), os.hostname()], {
            detached: true,
            stdio: 'ignore'
        });
        localAgentProcess.unref();

        res.json({ status: 'success', message: 'Agent lokal berhasil dijalankan! PC ini akan segera muncul di dashboard.' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// ==========================================
// 📂 REST API: CLIENT PC FILE MANAGER
// ==========================================

function enrichClientItems(items) {
    return (items || []).map(item => ({
        ...item,
        mimeType: item.isDirectory ? 'directory' : (mime.lookup(item.name || item.path || '') || 'application/octet-stream')
    }));
}

app.get('/api/client-files/info', async (req, res) => {
    try {
        const pcId = req.query.pcId;
        const data = await sendClientFsRequest(pcId, 'drives');
        res.json({
            status: 'success',
            pcId,
            drives: data.drives || [],
            shortcuts: data.shortcuts || [],
            defaultPath: data.defaultPath || 'C:\\'
        });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/client-files/list', async (req, res) => {
    try {
        const pcId = req.query.pcId;
        const targetPath = req.query.path || '';
        const data = await sendClientFsRequest(pcId, 'list', { path: targetPath });
        res.json({
            status: 'success',
            currentPath: data.currentPath,
            parentPath: data.parentPath,
            totalItems: data.totalItems || 0,
            items: enrichClientItems(data.items)
        });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/client-files/search', async (req, res) => {
    try {
        const pcId = req.query.pcId;
        const targetPath = req.query.path || '';
        const query = (req.query.q || '').trim();
        if (!query) return res.json({ status: 'success', items: [] });

        const data = await sendClientFsRequest(pcId, 'search', { path: targetPath, query }, 25000);
        res.json({
            status: 'success',
            items: enrichClientItems(data.items)
        });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/client-files/read-text', async (req, res) => {
    try {
        const pcId = req.query.pcId;
        const filePath = req.query.path;
        const data = await sendClientFsRequest(pcId, 'read_text', { path: filePath });
        res.json({ status: 'success', content: data.content || '' });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/client-files/save-text', async (req, res) => {
    try {
        const { pcId, path: filePath, content } = req.body;
        await sendClientFsRequest(pcId, 'save_text', { path: filePath, content: content || '' });
        res.json({ status: 'success', message: 'File di PC client berhasil disimpan.' });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/client-files/mkdir', async (req, res) => {
    try {
        const { pcId, currentPath, folderName } = req.body;
        await sendClientFsRequest(pcId, 'mkdir', { currentPath, folderName });
        res.json({ status: 'success', message: 'Folder di PC client berhasil dibuat!' });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/client-files/rename', async (req, res) => {
    try {
        const { pcId, oldPath, newName } = req.body;
        await sendClientFsRequest(pcId, 'rename', { oldPath, newName });
        res.json({ status: 'success', message: 'Berhasil mengubah nama di PC client.' });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.post('/api/client-files/delete', async (req, res) => {
    try {
        const { pcId, paths } = req.body;
        if (!Array.isArray(paths) || paths.length === 0) {
            return res.status(400).json({ status: 'error', message: 'Daftar path tidak valid.' });
        }
        let deletedCount = 0;
        for (const p of paths) {
            await sendClientFsRequest(pcId, 'delete', { path: p });
            deletedCount++;
        }
        res.json({ status: 'success', message: `Berhasil menghapus ${deletedCount} item di PC client.` });
    } catch (err) {
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

app.get('/api/client-files/download', (req, res) => {
    const pcId = req.query.pcId;
    const filePath = req.query.path;
    const isPreview = req.query.preview === 'true';
    const transferId = req.query.transferId || '';

    if (!pcId || !filePath) {
        return res.status(400).send('Parameter pcId dan path wajib diisi.');
    }

    const fileName = path.basename(filePath);
    const mimeType = mime.lookup(fileName) || 'application/octet-stream';
    const agentObj = remoteAgents.get(pcId);
    const tracker = transferId ? createTransferTracker(transferId, {
        title: `Mengunduh dari ${agentObj ? agentObj.name : 'PC Client'}`,
        mode: 'download',
        totalFiles: 1
    }) : null;
    if (tracker) {
        tracker.state.currentFile = fileName;
        tracker.emit('preparing', `Menyiapkan unduhan ${fileName}...`, true);
    }

    let finished = false;
    let headersSent = false;

    const abortTransfer = startAgentFileStream(pcId, filePath, {
        onHeader: (header) => {
            if (finished) return;
            headersSent = true;
            if (tracker) {
                tracker.state.totalBytes = typeof header.total === 'number' ? header.total : 0;
                tracker.state.currentFile = header.name || fileName;
                tracker.emit('running', `Mengunduh ${tracker.state.currentFile}...`, true);
            }
            const disp = isPreview ? 'inline' : 'attachment';
            const head = {
                'Content-Type': mimeType,
                'Content-Disposition': `${disp}; filename="${encodeURIComponent(header.name || fileName)}"`,
                'Cache-Control': 'no-cache'
            };
            if (typeof header.total === 'number' && header.total >= 0) {
                head['Content-Length'] = header.total;
            }
            res.writeHead(200, head);
        },
        onChunk: (chunk) => {
            if (!finished && !res.writableEnded) {
                res.write(chunk);
                if (tracker) tracker.addBytes(chunk.length);
            }
        },
        onDone: () => {
            finished = true;
            if (tracker) {
                tracker.state.filesDone = 1;
                tracker.state.bytesDone = Math.max(tracker.state.bytesDone, tracker.state.totalBytes);
                tracker.emit('success', `Berhasil mengunduh ${tracker.state.currentFile}!`, true);
            }
            if (!res.writableEnded) {
                res.end();
            }
        },
        onError: (err) => {
            finished = true;
            if (tracker) {
                tracker.emit('error', `Gagal mengunduh: ${err.message}`, true);
            }
            if (!headersSent && !res.headersSent) {
                res.status(err.statusCode || 500).send(err.message);
            } else if (!res.writableEnded) {
                res.destroy();
            }
        }
    });

    res.on('close', () => {
        if (!finished) {
            finished = true;
            if (tracker) tracker.emit('error', 'Unduhan dibatalkan.', true);
            abortTransfer();
        }
    });
});

app.get('/api/client-files/download-zip', async (req, res) => {
    const pcId = req.query.pcId;
    let paths = req.query.paths;
    if (!pcId || !paths) {
        return res.status(400).send('Parameter pcId dan paths wajib diisi.');
    }
    if (!Array.isArray(paths)) paths = [paths];

    let aborted = false;
    res.on('close', () => { aborted = true; });

    try {
        getReadyClientAgent(pcId);

        // Expand selected items into a flat list of { remotePath, zipName }
        const filesToZip = [];
        async function collectEntries(targetPath, zipPrefix) {
            if (aborted) return;
            const parentDir = path.win32.dirname(targetPath);
            let isDir = false;
            try {
                const listData = await sendClientFsRequest(pcId, 'list', { path: targetPath });
                isDir = true;
                for (const item of (listData.items || [])) {
                    const entryName = zipPrefix ? `${zipPrefix}/${item.name}` : item.name;
                    if (item.isDirectory) {
                        await collectEntries(item.path, entryName);
                    } else {
                        filesToZip.push({ remotePath: item.path, zipName: entryName });
                    }
                }
            } catch {
                // Target is likely a file rather than directory
                if (!isDir) {
                    filesToZip.push({
                        remotePath: targetPath,
                        zipName: zipPrefix || path.win32.basename(targetPath)
                    });
                }
            }
        }

        for (const p of paths) {
            await collectEntries(p, path.win32.basename(p));
        }

        if (aborted) return;

        const archive = archiver('zip', { zlib: { level: 6 } });
        const zipFileName = `Wahid-Client_${Date.now()}.zip`;
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${zipFileName}"`);
        archive.pipe(res);

        for (const fileEntry of filesToZip) {
            if (aborted) break;
            await new Promise((resolve) => {
                const pass = new PassThrough();
                let streamStarted = false;
                const abortFn = startAgentFileStream(pcId, fileEntry.remotePath, {
                    onHeader: () => {
                        streamStarted = true;
                        archive.append(pass, { name: fileEntry.zipName });
                    },
                    onChunk: (chunk) => pass.write(chunk),
                    onDone: () => {
                        pass.end();
                        resolve();
                    },
                    onError: () => {
                        if (streamStarted) pass.end();
                        resolve();
                    }
                });
                if (aborted) {
                    abortFn();
                    pass.end();
                    resolve();
                }
            });
        }

        if (!aborted) {
            await archive.finalize();
        }
    } catch (err) {
        if (!res.headersSent) {
            res.status(err.statusCode || 500).send('Error zip client files: ' + err.message);
        }
    }
});

async function uploadLocalFileToClientAgent(pcId, localFilePath, remoteDestPath, onBytes = null) {
    const agent = getReadyClientAgent(pcId);
    const reqId = makeReqId();
    const fileSize = fs.statSync(localFilePath).size;

    const waitAck = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pendingFsRequests.delete(reqId);
            reject(new Error('Upload ke PC client timeout.'));
        }, 60000);
        pendingFsRequests.set(reqId, { agentId: pcId, resolve, reject, timer });
    });

    if (fileSize === 0) {
        await sendWfileFrameToAgent(agent.ws, {
            reqId, op: 'upload_chunk', path: remoteDestPath, first: true, eof: true
        }, Buffer.alloc(0));
    } else {
        const chunkBuf = Buffer.allocUnsafe(128 * 1024);
        const fd = fs.openSync(localFilePath, 'r');
        try {
            let offset = 0;
            let isFirst = true;
            while (offset < fileSize) {
                const bytesRead = fs.readSync(fd, chunkBuf, 0, chunkBuf.length, offset);
                if (bytesRead <= 0) break;
                offset += bytesRead;
                const isEof = offset >= fileSize;
                await sendWfileFrameToAgent(agent.ws, {
                    reqId,
                    op: 'upload_chunk',
                    path: remoteDestPath,
                    first: isFirst,
                    eof: isEof
                }, chunkBuf.subarray(0, bytesRead));
                if (onBytes) onBytes(bytesRead);
                isFirst = false;
            }
        } finally {
            fs.closeSync(fd);
        }
    }

    await waitAck;
}

function getUniqueLocalDestPath(destDir, itemName, isDir) {
    let candidate = path.join(destDir, itemName);
    if (!fs.existsSync(candidate)) return candidate;

    const ext = isDir ? '' : path.extname(itemName);
    const stem = ext ? itemName.slice(0, -ext.length) : itemName;
    candidate = path.join(destDir, `${stem} - Copy${ext}`);
    if (!fs.existsSync(candidate)) return candidate;

    let counter = 2;
    while (true) {
        candidate = path.join(destDir, `${stem} - Copy (${counter})${ext}`);
        if (!fs.existsSync(candidate)) return candidate;
        counter++;
    }
}

function getUniqueNameFromSet(existingNamesLower, itemName, isDir) {
    if (!existingNamesLower.has(itemName.toLowerCase())) {
        existingNamesLower.add(itemName.toLowerCase());
        return itemName;
    }
    const ext = isDir ? '' : path.extname(itemName);
    const stem = ext ? itemName.slice(0, -ext.length) : itemName;
    let candidate = `${stem} - Copy${ext}`;
    if (!existingNamesLower.has(candidate.toLowerCase())) {
        existingNamesLower.add(candidate.toLowerCase());
        return candidate;
    }
    let counter = 2;
    while (true) {
        candidate = `${stem} - Copy (${counter})${ext}`;
        if (!existingNamesLower.has(candidate.toLowerCase())) {
            existingNamesLower.add(candidate.toLowerCase());
            return candidate;
        }
        counter++;
    }
}

function isLocalSubPath(srcPath, destDir) {
    const resolvedSrc = path.resolve(srcPath).toLowerCase();
    const resolvedDest = path.resolve(destDir).toLowerCase();
    const srcWithSep = resolvedSrc.endsWith(path.sep) ? resolvedSrc : resolvedSrc + path.sep;
    const destWithSep = resolvedDest.endsWith(path.sep) ? resolvedDest : resolvedDest + path.sep;
    return destWithSep.startsWith(srcWithSep);
}

function moveLocalItemSafe(srcPath, destPath) {
    try {
        fs.renameSync(srcPath, destPath);
    } catch (err) {
        if (err.code === 'EXDEV') {
            fs.cpSync(srcPath, destPath, { recursive: true });
            fs.rmSync(srcPath, { recursive: true, force: true });
        } else {
            throw err;
        }
    }
}

function downloadAgentFileToLocal(pcId, remotePath, localDestPath, onBytes = null) {
    return new Promise((resolve, reject) => {
        const dir = path.dirname(localDestPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const ws = fs.createWriteStream(localDestPath);
        let settled = false;
        const fail = (err) => {
            if (settled) return;
            settled = true;
            ws.destroy();
            try { fs.unlinkSync(localDestPath); } catch {}
            reject(err);
        };
        ws.on('error', fail);
        startAgentFileStream(pcId, remotePath, {
            onHeader: () => {},
            onChunk: (chunk) => {
                ws.write(chunk);
                if (onBytes) onBytes(chunk.length);
            },
            onDone: () => {
                ws.end(() => {
                    if (!settled) {
                        settled = true;
                        resolve();
                    }
                });
            },
            onError: fail
        });
    });
}

function copyLocalFileWithProgress(srcFile, destFile, onBytes = null) {
    return new Promise((resolve, reject) => {
        const rs = fs.createReadStream(srcFile, { highWaterMark: 256 * 1024 });
        const ws = fs.createWriteStream(destFile);
        rs.on('error', reject);
        ws.on('error', reject);
        rs.on('data', (chunk) => {
            if (onBytes) onBytes(chunk.length);
        });
        ws.on('finish', resolve);
        rs.pipe(ws);
    });
}

async function copyLocalTreeWithProgress(srcPath, destPath, onFileStart, onBytes, onFileDone) {
    const stat = fs.statSync(srcPath);
    if (stat.isDirectory()) {
        if (!fs.existsSync(destPath)) fs.mkdirSync(destPath, { recursive: true });
        for (const child of fs.readdirSync(srcPath)) {
            await copyLocalTreeWithProgress(path.join(srcPath, child), path.join(destPath, child), onFileStart, onBytes, onFileDone);
        }
    } else {
        if (onFileStart) onFileStart(path.basename(srcPath));
        await copyLocalFileWithProgress(srcPath, destPath, onBytes);
        if (onFileDone) onFileDone();
    }
}

function scanLocalTreeStats(targetPath) {
    let files = 0;
    let bytes = 0;
    if (!fs.existsSync(targetPath)) return { files, bytes };
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
        for (const child of fs.readdirSync(targetPath)) {
            const sub = scanLocalTreeStats(path.join(targetPath, child));
            files += sub.files;
            bytes += sub.bytes;
        }
    } else {
        files = 1;
        bytes = stat.size;
    }
    return { files, bytes };
}

app.post('/api/client-files/upload', clientTempUpload.array('files'), async (req, res) => {
    const uploadedTempFiles = req.files || [];
    const transferId = req.headers['x-transfer-id'] || '';
    let tracker = null;
    try {
        const pcId = req.headers['x-pc-id'] || req.query.pcId;
        const rawTarget = req.headers['x-target-path'] || req.query.targetPath || '';
        const targetDir = decodeURIComponent(rawTarget);
        const agent = getReadyClientAgent(pcId);

        if (uploadedTempFiles.length === 0) {
            return res.status(400).json({ status: 'error', message: 'Tidak ada file yang diunggah.' });
        }

        const totalBytes = uploadedTempFiles.reduce((acc, f) => acc + (f.size || 0), 0);
        if (transferId) {
            tracker = createTransferTracker(transferId, {
                title: `📤 Mengirim ke ${agent.name}`,
                mode: 'upload',
                totalFiles: uploadedTempFiles.length,
                totalBytes
            });
            tracker.emit('running', `Menyalurkan ${uploadedTempFiles.length} file ke ${agent.name}...`, true);
        }

        for (const f of uploadedTempFiles) {
            const safeName = Buffer.from(f.originalname, 'latin1').toString('utf8');
            const remoteDestPath = path.win32.join(targetDir, safeName);
            if (tracker) {
                tracker.state.currentFile = safeName;
                tracker.emit('running', `Mengirim ${safeName} ke ${agent.name}...`, true);
            }
            await uploadLocalFileToClientAgent(pcId, f.path, remoteDestPath, tracker ? (b) => tracker.addBytes(b) : null);
            if (tracker) tracker.state.filesDone++;
        }

        const okMsg = `Berhasil mengunggah ${uploadedTempFiles.length} file ke ${agent.name}.`;
        if (tracker) {
            tracker.state.filesDone = tracker.state.totalFiles;
            tracker.state.bytesDone = tracker.state.totalBytes;
            tracker.emit('success', okMsg, true);
        }
        res.json({ status: 'success', message: okMsg });
    } catch (err) {
        if (tracker) tracker.emit('error', err.message || 'Gagal mengunggah ke PC Client.', true);
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    } finally {
        for (const f of uploadedTempFiles) {
            try { fs.unlinkSync(f.path); } catch {}
        }
    }
});

// ==========================================
// 📋 REST API: COPY / CUT / PASTE (SAME-PC & CROSS-PC)
// ==========================================
app.post('/api/file-clipboard/paste', async (req, res) => {
    const { mode, sourcePcId, paths, destPcId, destDir, transferId } = req.body || {};
    if (!['copy', 'cut'].includes(mode) || !Array.isArray(paths) || paths.length === 0 || !destDir) {
        return res.status(400).json({ status: 'error', message: 'Parameter tempel (paste) tidak valid.' });
    }

    const srcTarget = sourcePcId || 'server';
    const dstTarget = destPcId || 'server';
    const isCut = mode === 'cut';
    const srcAgent = srcTarget !== 'server' ? remoteAgents.get(srcTarget) : null;
    const dstAgent = dstTarget !== 'server' ? remoteAgents.get(dstTarget) : null;
    const srcLabel = srcTarget === 'server' ? 'Server' : (srcAgent ? srcAgent.name : 'PC Client');
    const dstLabel = dstTarget === 'server' ? 'Server' : (dstAgent ? dstAgent.name : 'PC Client');

    const tracker = createTransferTracker(transferId || makeReqId(), {
        title: `${isCut ? '✂️ Memindahkan' : '📋 Menyalin'} (${srcLabel} → ${dstLabel})`,
        mode,
        sourceLabel: srcLabel,
        destLabel: dstLabel,
        totalFiles: paths.length
    });
    tracker.emit('preparing', 'Menghitung ukuran file...', true);

    try {
        // Case 1: Server -> Server
        if (srcTarget === 'server' && dstTarget === 'server') {
            if (!fs.existsSync(destDir) || !fs.statSync(destDir).isDirectory()) {
                tracker.emit('error', 'Folder tujuan tidak ditemukan.', true);
                return res.status(400).json({ status: 'error', message: 'Folder tujuan tidak ditemukan.' });
            }

            let totalFiles = 0;
            let totalBytes = 0;
            for (const srcPath of paths) {
                const st = scanLocalTreeStats(srcPath);
                totalFiles += st.files;
                totalBytes += st.bytes;
            }
            tracker.state.totalFiles = Math.max(1, totalFiles);
            tracker.state.totalBytes = totalBytes;
            tracker.emit('running', `${isCut ? 'Memindahkan' : 'Menyalin'} ${tracker.state.totalFiles} file...`, true);

            let count = 0;
            for (const srcPath of paths) {
                if (!fs.existsSync(srcPath)) continue;
                const isDir = fs.statSync(srcPath).isDirectory();
                if (isDir && isLocalSubPath(srcPath, destDir)) {
                    const msg = 'Tidak bisa menyalin/memindah folder ke dalam dirinya sendiri.';
                    tracker.emit('error', msg, true);
                    return res.status(400).json({ status: 'error', message: msg });
                }
                if (isCut && path.resolve(path.dirname(srcPath)).toLowerCase() === path.resolve(destDir).toLowerCase()) {
                    count++;
                    continue;
                }
                const destPath = getUniqueLocalDestPath(destDir, path.basename(srcPath), isDir);
                tracker.state.currentFile = path.basename(srcPath);
                if (isCut) {
                    const st = scanLocalTreeStats(srcPath);
                    moveLocalItemSafe(srcPath, destPath);
                    tracker.state.filesDone += st.files;
                    tracker.addBytes(st.bytes);
                } else {
                    await copyLocalTreeWithProgress(
                        srcPath,
                        destPath,
                        (name) => { tracker.state.currentFile = name; tracker.emit('running', '', true); },
                        (bytes) => tracker.addBytes(bytes),
                        () => { tracker.state.filesDone++; }
                    );
                }
                count++;
            }
            const okMsg = `Berhasil ${isCut ? 'memindahkan' : 'menyalin'} ${count} item.`;
            tracker.state.filesDone = tracker.state.totalFiles;
            tracker.state.bytesDone = tracker.state.totalBytes;
            tracker.emit('success', okMsg, true);
            return res.json({ status: 'success', message: okMsg });
        }

        // Case 2: Same Client PC -> Same Client PC
        if (srcTarget === dstTarget && srcTarget !== 'server') {
            tracker.state.totalFiles = paths.length;
            tracker.emit('running', `${isCut ? 'Memindahkan' : 'Menyalin'} item di ${srcLabel}...`, true);
            let count = 0;
            for (const srcPath of paths) {
                tracker.state.currentFile = path.win32.basename(srcPath);
                tracker.emit('running', `${isCut ? 'Memindahkan' : 'Menyalin'} ${tracker.state.currentFile}...`, true);
                await sendClientFsRequest(srcTarget, isCut ? 'move' : 'copy', { sourcePath: srcPath, destDir }, 60000);
                count++;
                tracker.state.filesDone = count;
                tracker.emit('running', '', true);
            }
            const okMsg = `Berhasil ${isCut ? 'memindahkan' : 'menyalin'} ${count} item di ${srcLabel}.`;
            tracker.emit('success', okMsg, true);
            return res.json({ status: 'success', message: okMsg });
        }

        // Case 3: Cross-PC (Server <-> Client, or Client A <-> Client B)
        let existingDestNames = new Set();
        if (dstTarget === 'server') {
            if (!fs.existsSync(destDir) || !fs.statSync(destDir).isDirectory()) {
                tracker.emit('error', 'Folder tujuan di server tidak ditemukan.', true);
                return res.status(400).json({ status: 'error', message: 'Folder tujuan di server tidak ditemukan.' });
            }
            for (const name of fs.readdirSync(destDir)) {
                existingDestNames.add(name.toLowerCase());
            }
        } else {
            const dstList = await sendClientFsRequest(dstTarget, 'list', { path: destDir });
            for (const it of (dstList.items || [])) {
                existingDestNames.add((it.name || '').toLowerCase());
            }
        }

        // Pre-build complete transfer plan so we know exact totalFiles & totalBytes upfront
        const fileOps = []; // { type: 'dir'|'file', srcPath, destPath, name, size }
        const parentCache = new Map();

        async function getClientItemSize(pcId, itemPath) {
            const parentDir = path.win32.dirname(itemPath);
            let list = parentCache.get(parentDir);
            if (!list) {
                const resList = await sendClientFsRequest(pcId, 'list', { path: parentDir });
                list = resList.items || [];
                parentCache.set(parentDir, list);
            }
            const found = list.find(i => (i.path || '').toLowerCase() === itemPath.toLowerCase());
            return found ? (found.size || 0) : 0;
        }

        async function planEntry(srcItemPath, destParentDir, topLevelName) {
            if (srcTarget === 'server') {
                if (!fs.existsSync(srcItemPath)) return;
                const stat = fs.statSync(srcItemPath);
                const finalName = topLevelName || path.basename(srcItemPath);
                const targetPath = path.win32.join(destParentDir, finalName);
                if (stat.isDirectory()) {
                    fileOps.push({ type: 'dir', destParentDir, folderName: finalName, targetPath });
                    for (const child of fs.readdirSync(srcItemPath)) {
                        await planEntry(path.join(srcItemPath, child), targetPath, child);
                    }
                } else {
                    fileOps.push({ type: 'file', srcPath: srcItemPath, destPath: targetPath, name: finalName, size: stat.size });
                }
                return;
            }

            let isDir = false;
            let dirItems = null;
            try {
                const listRes = await sendClientFsRequest(srcTarget, 'list', { path: srcItemPath });
                isDir = true;
                dirItems = listRes.items || [];
            } catch {
                isDir = false;
            }

            const finalName = topLevelName || path.win32.basename(srcItemPath);
            const targetPath = dstTarget === 'server'
                ? path.join(destParentDir, finalName)
                : path.win32.join(destParentDir, finalName);

            if (isDir) {
                fileOps.push({ type: 'dir', destParentDir, folderName: finalName, targetPath });
                for (const child of dirItems) {
                    if (child.isDirectory) {
                        await planEntry(child.path, targetPath, child.name);
                    } else {
                        const childTarget = dstTarget === 'server'
                            ? path.join(targetPath, child.name)
                            : path.win32.join(targetPath, child.name);
                        fileOps.push({ type: 'file', srcPath: child.path, destPath: childTarget, name: child.name, size: child.size || 0 });
                    }
                }
            } else {
                const sz = await getClientItemSize(srcTarget, srcItemPath).catch(() => 0);
                fileOps.push({ type: 'file', srcPath: srcItemPath, destPath: targetPath, name: finalName, size: sz });
            }
        }

        for (const srcItemPath of paths) {
            let isDir = false;
            if (srcTarget === 'server') {
                if (!fs.existsSync(srcItemPath)) continue;
                isDir = fs.statSync(srcItemPath).isDirectory();
            } else {
                try {
                    await sendClientFsRequest(srcTarget, 'list', { path: srcItemPath });
                    isDir = true;
                } catch {
                    isDir = false;
                }
            }
            const baseName = srcTarget === 'server' ? path.basename(srcItemPath) : path.win32.basename(srcItemPath);
            const uniqueTopName = getUniqueNameFromSet(existingDestNames, baseName, isDir);
            await planEntry(srcItemPath, destDir, uniqueTopName);
        }

        const plannedFiles = fileOps.filter(op => op.type === 'file');
        tracker.state.totalFiles = Math.max(1, plannedFiles.length);
        tracker.state.totalBytes = plannedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
        tracker.emit('running', `Mentransfer ${plannedFiles.length} file...`, true);

        const tmpTransferDir = path.join(os.tmpdir(), `wahid-xfer-${makeReqId()}`);
        try {
            for (const op of fileOps) {
                if (op.type === 'dir') {
                    if (dstTarget === 'server') {
                        if (!fs.existsSync(op.targetPath)) fs.mkdirSync(op.targetPath, { recursive: true });
                    } else {
                        await sendClientFsRequest(dstTarget, 'mkdir', { currentPath: op.destParentDir, folderName: op.folderName }).catch(() => {});
                    }
                    continue;
                }

                tracker.state.currentFile = op.name;
                tracker.emit('running', `Mentransfer ${op.name}...`, true);

                if (srcTarget === 'server') {
                    await uploadLocalFileToClientAgent(dstTarget, op.srcPath, op.destPath, (bytes) => tracker.addBytes(bytes));
                } else if (dstTarget === 'server') {
                    await downloadAgentFileToLocal(srcTarget, op.srcPath, op.destPath, (bytes) => tracker.addBytes(bytes));
                } else {
                    if (!fs.existsSync(tmpTransferDir)) fs.mkdirSync(tmpTransferDir, { recursive: true });
                    const tmpFile = path.join(tmpTransferDir, makeReqId() + '_' + op.name);
                    await downloadAgentFileToLocal(srcTarget, op.srcPath, tmpFile, (bytes) => tracker.addBytes(Math.round(bytes / 2)));
                    await uploadLocalFileToClientAgent(dstTarget, tmpFile, op.destPath, (bytes) => tracker.addBytes(Math.round(bytes / 2)));
                    try { fs.unlinkSync(tmpFile); } catch {}
                }

                tracker.state.filesDone++;
                tracker.emit('running', '', true);
            }

            if (isCut) {
                for (const srcItemPath of paths) {
                    if (srcTarget === 'server') {
                        if (fs.existsSync(srcItemPath)) fs.rmSync(srcItemPath, { recursive: true, force: true });
                    } else {
                        await sendClientFsRequest(srcTarget, 'delete', { path: srcItemPath });
                    }
                }
            }
        } finally {
            try { fs.rmSync(tmpTransferDir, { recursive: true, force: true }); } catch {}
        }

        const okMsg = `Berhasil ${isCut ? 'memindahkan' : 'menyalin'} ${paths.length} item lintas PC.`;
        tracker.state.filesDone = tracker.state.totalFiles;
        tracker.state.bytesDone = tracker.state.totalBytes;
        tracker.emit('success', okMsg, true);
        res.json({ status: 'success', message: okMsg });
    } catch (err) {
        tracker.emit('error', err.message || 'Transfer gagal.', true);
        res.status(err.statusCode || 500).json({ status: 'error', message: err.message });
    }
});

// ==========================================
// 📁 REST API: FILE SHARING ENDPOINTS
// ==========================================

// API: Get Server Information & Network IPs
app.get('/api/info', async (req, res) => {
    try {
        const ips = getLocalIPs();
        const drives = getAvailableDrives();
        
        const ipsWithQR = await Promise.all(
            ips.map(async (item) => {
                const qrDataUrl = await QRCode.toDataURL(item.url, { width: 220, margin: 1 });
                return {
                    ...item,
                    qr: qrDataUrl
                };
            })
        );

        const defaultPath = __dirname;

        res.json({
            status: 'success',
            hostname: os.hostname(),
            platform: os.platform(),
            port: PORT,
            ips: ipsWithQR,
            drives,
            defaultPath
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: List files and folders in a directory
app.get('/api/files', (req, res) => {
    let targetPath = req.query.path;
    if (!targetPath) {
        targetPath = __dirname;
    }

    try {
        if (!fs.existsSync(targetPath)) {
            return res.status(404).json({ status: 'error', message: 'Path tidak ditemukan!' });
        }

        const stat = fs.statSync(targetPath);
        if (!stat.isDirectory()) {
            return res.status(400).json({ status: 'error', message: 'Path bukan merupakan direktori.' });
        }

        let items = [];
        try {
            items = fs.readdirSync(targetPath);
        } catch (readErr) {
            return res.status(403).json({ status: 'error', message: `Akses ditolak ke folder ini: ${readErr.message}` });
        }

        const fileList = [];

        for (const item of items) {
            const itemPath = path.join(targetPath, item);
            try {
                const itemStat = fs.statSync(itemPath);
                const isDir = itemStat.isDirectory();
                const ext = isDir ? '' : path.extname(item).toLowerCase();
                const mimeType = isDir ? 'directory' : (mime.lookup(itemPath) || 'application/octet-stream');

                fileList.push({
                    name: item,
                    path: itemPath,
                    isDirectory: isDir,
                    size: isDir ? 0 : itemStat.size,
                    mtime: itemStat.mtime,
                    extension: ext,
                    mimeType: mimeType
                });
            } catch {
                // Ignore system locked files without crashing
            }
        }

        // Sort: Folders first, then alphabetically
        fileList.sort((a, b) => {
            if (a.isDirectory && !b.isDirectory) return -1;
            if (!a.isDirectory && b.isDirectory) return 1;
            return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });

        const parentPath = path.dirname(targetPath) !== targetPath ? path.dirname(targetPath) : null;

        res.json({
            status: 'success',
            currentPath: targetPath,
            parentPath: parentPath,
            totalItems: fileList.length,
            items: fileList
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: `Gagal membaca direktori: ${err.message}` });
    }
});

// API: Stream or Download a single file
app.get('/api/download', (req, res) => {
    const filePath = req.query.path;
    const isPreview = req.query.preview === 'true';

    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).send('File tidak ditemukan.');
    }

    try {
        const stat = fs.statSync(filePath);
        if (stat.isDirectory()) {
            return res.status(400).send('Path adalah folder. Gunakan opsi download ZIP untuk folder.');
        }

        const fileName = path.basename(filePath);
        const mimeType = mime.lookup(filePath) || 'application/octet-stream';
        const fileSize = stat.size;
        const range = req.headers.range;

        // Support HTTP Range Requests (Video/Audio streaming seek)
        if (range) {
            const parts = range.replace(/bytes=/, "").split("-");
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
            const chunksize = (end - start) + 1;
            const fileStream = fs.createReadStream(filePath, { start, end });
            const head = {
                'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunksize,
                'Content-Type': mimeType,
            };
            res.writeHead(206, head);
            fileStream.pipe(res);
        } else {
            const head = {
                'Content-Length': fileSize,
                'Content-Type': mimeType,
                'Accept-Ranges': 'bytes'
            };
            if (!isPreview) {
                head['Content-Disposition'] = `attachment; filename="${encodeURIComponent(fileName)}"`;
            } else {
                head['Content-Disposition'] = `inline; filename="${encodeURIComponent(fileName)}"`;
            }
            res.writeHead(200, head);
            fs.createReadStream(filePath).pipe(res);
        }
    } catch (err) {
        res.status(500).send(`Error: ${err.message}`);
    }
});

// API: Download multiple files/folders as ZIP
app.get('/api/download-zip', (req, res) => {
    try {
        let paths = req.query.paths;
        if (!paths) {
            return res.status(400).send('Parameter paths wajib diisi.');
        }
        if (!Array.isArray(paths)) {
            paths = [paths];
        }

        const archive = archiver('zip', { zlib: { level: 6 } });
        const zipName = `Wahid-Berbagi_${Date.now()}.zip`;

        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

        archive.pipe(res);

        for (const itemPath of paths) {
            if (fs.existsSync(itemPath)) {
                const stat = fs.statSync(itemPath);
                const name = path.basename(itemPath);
                if (stat.isDirectory()) {
                    archive.directory(itemPath, name);
                } else {
                    archive.file(itemPath, { name });
                }
            }
        }

        archive.finalize();
    } catch (err) {
        res.status(500).send(`Error zip: ${err.message}`);
    }
});

// API: Upload Files
app.post('/api/upload', upload.array('files'), (req, res) => {
    try {
        if (!req.files || req.files.length === 0) {
            return res.status(400).json({ status: 'error', message: 'Tidak ada file yang diunggah.' });
        }

        res.json({
            status: 'success',
            message: `Berhasil mengunggah ${req.files.length} file.`,
            files: req.files.map(f => f.filename)
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: Create new folder
app.post('/api/mkdir', (req, res) => {
    try {
        const { currentPath, folderName } = req.body;
        if (!currentPath || !folderName) {
            return res.status(400).json({ status: 'error', message: 'Path dan nama folder wajib diisi.' });
        }

        const newDir = path.join(currentPath, folderName);
        if (fs.existsSync(newDir)) {
            return res.status(400).json({ status: 'error', message: 'Folder dengan nama tersebut sudah ada.' });
        }

        fs.mkdirSync(newDir, { recursive: true });
        res.json({ status: 'success', message: 'Folder berhasil dibuat!' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: Rename File or Folder
app.post('/api/rename', (req, res) => {
    try {
        const { oldPath, newName } = req.body;
        if (!oldPath || !newName) {
            return res.status(400).json({ status: 'error', message: 'Path lama dan nama baru wajib diisi.' });
        }

        if (!fs.existsSync(oldPath)) {
            return res.status(404).json({ status: 'error', message: 'File/folder asal tidak ditemukan.' });
        }

        const parent = path.dirname(oldPath);
        const newPath = path.join(parent, newName);

        if (fs.existsSync(newPath)) {
            return res.status(400).json({ status: 'error', message: 'Nama baru sudah digunakan oleh item lain.' });
        }

        fs.renameSync(oldPath, newPath);
        res.json({ status: 'success', message: 'Berhasil mengubah nama.' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: Delete File or Folder
app.post('/api/delete', (req, res) => {
    try {
        const { paths } = req.body;
        if (!paths || !Array.isArray(paths) || paths.length === 0) {
            return res.status(400).json({ status: 'error', message: 'Daftar path tidak valid.' });
        }

        let deletedCount = 0;
        for (const itemPath of paths) {
            if (fs.existsSync(itemPath)) {
                fs.rmSync(itemPath, { recursive: true, force: true });
                deletedCount++;
            }
        }

        res.json({ status: 'success', message: `Berhasil menghapus ${deletedCount} item.` });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: Read Text File for Preview/Edit
app.get('/api/read-text', (req, res) => {
    try {
        const filePath = req.query.path;
        if (!filePath || !fs.existsSync(filePath)) {
            return res.status(404).json({ status: 'error', message: 'File tidak ditemukan.' });
        }

        const stat = fs.statSync(filePath);
        if (stat.size > 5 * 1024 * 1024) {
            return res.status(400).json({ status: 'error', message: 'File terlalu besar untuk preview teks (>5MB).' });
        }

        const content = fs.readFileSync(filePath, 'utf8');
        res.json({ status: 'success', content });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: Save Text Content
app.post('/api/save-text', (req, res) => {
    try {
        const { path: filePath, content } = req.body;
        if (!filePath) {
            return res.status(400).json({ status: 'error', message: 'Path file wajib disertakan.' });
        }

        fs.writeFileSync(filePath, content || '', 'utf8');
        res.json({ status: 'success', message: 'File berhasil disimpan.' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// API: Search items inside current directory
app.get('/api/search', (req, res) => {
    const basePath = req.query.path || __dirname;
    const query = (req.query.q || '').toLowerCase().trim();

    if (!query) {
        return res.json({ status: 'success', items: [] });
    }

    const results = [];
    const maxResults = 100;

    function searchRecursive(dir, depth = 0) {
        if (depth > 4 || results.length >= maxResults) return;
        try {
            const files = fs.readdirSync(dir);
            for (const file of files) {
                if (results.length >= maxResults) break;
                const fullPath = path.join(dir, file);
                try {
                    const stat = fs.statSync(fullPath);
                    const isDir = stat.isDirectory();
                    if (file.toLowerCase().includes(query)) {
                        results.push({
                            name: file,
                            path: fullPath,
                            isDirectory: isDir,
                            size: isDir ? 0 : stat.size,
                            mtime: stat.mtime,
                            extension: isDir ? '' : path.extname(file).toLowerCase(),
                            mimeType: isDir ? 'directory' : (mime.lookup(fullPath) || 'application/octet-stream')
                        });
                    }
                    if (isDir) {
                        searchRecursive(fullPath, depth + 1);
                    }
                } catch {
                    // Skip inaccessible files
                }
            }
        } catch {
            // Inaccessible folder
        }
    }

    try {
        searchRecursive(basePath);
        res.json({ status: 'success', items: results });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Start Server with fallback port if in use
function startServer(portToTry) {
    server.listen(portToTry, '0.0.0.0', () => {
        PORT = portToTry;
        const ips = getLocalIPs(PORT);
        console.log('\n======================================================');
        console.log('   🚀 WAHID-BERBAGI & REMOTE PC SHARING SERVER       ');
        console.log('======================================================');
        console.log(`📡 Status: AKTIF (Port: ${PORT})`);
        console.log('\n🔗 Buka di Komputer Server:');
        console.log(`   👉 http://localhost:${PORT}`);
        console.log('\n📱 Buka di HP / Laptop Lain (Wi-Fi / LAN yang sama):');
        if (ips.length > 0) {
            ips.forEach(item => {
                console.log(`   👉 [${item.name}] http://${item.ip}:${PORT}`);
            });
        } else {
            console.log('   (Pastikan terhubung ke Wi-Fi / Hotspot / LAN)');
        }
        console.log('\n🖥️ Remote PC Hub: Aktif via WebSocket & Web Dashboard');
        console.log('💡 Tekan Ctrl+C untuk menghentikan server.');
        console.log('======================================================\n');
    });

    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.log(`⚠️ Port ${portToTry} sedang digunakan, mencoba port ${portToTry + 1}...`);
            startServer(portToTry + 1);
        } else {
            console.error('Server error:', err);
        }
    });
}

startServer(PORT);
