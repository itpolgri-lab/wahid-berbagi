// Wahid Berbagi & Remote PC Hub - Client Application Logic

function getAppBasePath() {
    let p = window.location.pathname || '/';
    if (!p.endsWith('/')) {
        const lastSlash = p.lastIndexOf('/');
        p = lastSlash >= 0 ? p.slice(0, lastSlash + 1) : '/';
    }
    return p;
}

function appUrl(relPath) {
    const clean = String(relPath || '').replace(/^\/+/, '');
    return `${getAppBasePath()}${clean}`;
}

async function readJsonResponse(res) {
    const text = await res.text();
    try {
        return JSON.parse(text);
    } catch {
        throw new Error(`Server tidak merespons JSON (HTTP ${res.status}). Pastikan server terbaru sudah direstart.`);
    }
}

const state = {
    isAuthenticated: false,
    dashboardLoaded: false,
    wsReconnectTimer: null,
    activeTab: 'files', // 'files' | 'remote'
    
    // File Sharing state
    fileTargetPcId: 'server',
    fileTargetPcName: 'Server Utama',
    fileClipboard: null, // { mode: 'copy' | 'cut', sourcePcId, sourcePcName, paths: [] }
    currentPath: '',
    parentPath: null,
    items: [],
    selectedItems: new Set(),
    viewMode: localStorage.getItem('wahid_view_mode') || 'grid',
    serverInfo: null,
    activeEditingFilePath: null,

    // Remote PC state
    ws: null,
    pcs: [],
    activePc: null,
    isStreaming: false,
    qualityProfile: 'balanced', // 'ultra' (60fps) | 'balanced' (30fps) | 'eco' (15fps)
    keyboardEnabled: true,
    fpsCounter: 0,
    lastFrameTime: performance.now(),
    currentFps: 0,
    gridRefreshInterval: null
};

// ==========================================
// DOM ELEMENTS
// ==========================================

// Security Gate
const appContainer = document.getElementById('appContainer');
const gateDialog = document.getElementById('gateDialog');
const gateForm = document.getElementById('gateForm');
const gatePinInput = document.getElementById('gatePinInput');
const toggleGatePinBtn = document.getElementById('toggleGatePinBtn');
const gateErrorMsg = document.getElementById('gateErrorMsg');
const gateSubmitBtn = document.getElementById('gateSubmitBtn');
const lockGateBtn = document.getElementById('lockGateBtn');

// Tabs
const tabFilesBtn = document.getElementById('tabFilesBtn');
const tabRemoteBtn = document.getElementById('tabRemoteBtn');
const pcCountBadge = document.getElementById('pcCountBadge');
const fileViewContainer = document.getElementById('fileViewContainer');
const remoteViewContainer = document.getElementById('remoteViewContainer');
const navSearchWrapper = document.getElementById('navSearchWrapper');

// File Sharing DOM Elements
const fileTargetPills = document.getElementById('fileTargetPills');
const driveSelector = document.getElementById('driveSelector');
const breadcrumbList = document.getElementById('breadcrumbList');
const pathInputWrapper = document.getElementById('pathInputWrapper');
const pathDirectInput = document.getElementById('pathDirectInput');
const editPathBtn = document.getElementById('editPathBtn');
const upDirBtn = document.getElementById('upDirBtn');
const refreshBtn = document.getElementById('refreshBtn');

const fileContainer = document.getElementById('fileContainer');
const emptyState = document.getElementById('emptyState');
const dropOverlay = document.getElementById('dropOverlay');
const dropZone = document.getElementById('dropZone');

const searchInput = document.getElementById('searchInput');
const clearSearchBtn = document.getElementById('clearSearchBtn');

const fileUploadInput = document.getElementById('fileUploadInput');
const folderUploadInput = document.getElementById('folderUploadInput');
const newFolderBtn = document.getElementById('newFolderBtn');

const selectionActions = document.getElementById('selectionActions');
const selectedCountText = document.getElementById('selectedCountText');
const copySelectedBtn = document.getElementById('copySelectedBtn');
const cutSelectedBtn = document.getElementById('cutSelectedBtn');
const downloadZipBtn = document.getElementById('downloadZipBtn');
const deleteSelectedBtn = document.getElementById('deleteSelectedBtn');
const clipboardStatusText = document.getElementById('clipboardStatusText');
const pasteClipboardBtn = document.getElementById('pasteClipboardBtn');
const clearFileClipboardBtn = document.getElementById('clearFileClipboardBtn');
const fileContextMenu = document.getElementById('fileContextMenu');

const viewGridBtn = document.getElementById('viewGridBtn');
const viewListBtn = document.getElementById('viewListBtn');
const themeToggleBtn = document.getElementById('themeToggleBtn');
const qrModalBtn = document.getElementById('qrModalBtn');
const statusLeft = document.getElementById('statusLeft');
const statusRight = document.getElementById('statusRight');

// Remote PC DOM Elements
const remoteGridView = document.getElementById('remoteGridView');
const remoteSessionView = document.getElementById('remoteSessionView');
const pcGridCards = document.getElementById('pcGridCards');
const remoteEmptyState = document.getElementById('remoteEmptyState');
const startLocalAgentBtn = document.getElementById('startLocalAgentBtn');
const downloadAgentModalBtn = document.getElementById('downloadAgentModalBtn');
const refreshRemoteBtn = document.getElementById('refreshRemoteBtn');
const emptyStartLocalBtn = document.getElementById('emptyStartLocalBtn');
const emptyDownloadAgentBtn = document.getElementById('emptyDownloadAgentBtn');

// Remote Session DOM Elements
const exitSessionBtn = document.getElementById('exitSessionBtn');
const sessionPcName = document.getElementById('sessionPcName');
const sessionPcIp = document.getElementById('sessionPcIp');
const statFps = document.getElementById('statFps');
const statLatency = document.getElementById('statLatency');
const statRes = document.getElementById('statRes');
const remoteQualitySelect = document.getElementById('remoteQualitySelect');
const btnSendWin = document.getElementById('btnSendWin');
const btnSendDesktop = document.getElementById('btnSendDesktop');
const btnSendAltTab = document.getElementById('btnSendAltTab');
const btnSendTaskmgr = document.getElementById('btnSendTaskmgr');
const btnSendCad = document.getElementById('btnSendCad');
const btnSendClipboardModal = document.getElementById('btnSendClipboardModal');
const btnToggleKeyboard = document.getElementById('btnToggleKeyboard');
const btnFullscreen = document.getElementById('btnFullscreen');
const btnOpenClientFilesFromSession = document.getElementById('btnOpenClientFilesFromSession');
const remoteViewport = document.getElementById('remoteViewport');
const remoteCanvas = document.getElementById('remoteCanvas');
const remoteLoadingOverlay = document.getElementById('remoteLoadingOverlay');
const canvasCtx = remoteCanvas.getContext('2d');

// Modals
const qrModal = document.getElementById('qrModal');
const closeQrModalBtn = document.getElementById('closeQrModalBtn');
const ipListContainer = document.getElementById('ipListContainer');

const downloadAgentModal = document.getElementById('downloadAgentModal');
const closeDownloadAgentModalBtn = document.getElementById('closeDownloadAgentModalBtn');

const clipboardModal = document.getElementById('clipboardModal');
const closeClipboardModalBtn = document.getElementById('closeClipboardModalBtn');
const cancelClipboardBtn = document.getElementById('cancelClipboardBtn');
const confirmClipboardBtn = document.getElementById('confirmClipboardBtn');
const clipboardTextInput = document.getElementById('clipboardTextInput');

const previewModal = document.getElementById('previewModal');
const closePreviewModalBtn = document.getElementById('closePreviewModalBtn');
const previewIcon = document.getElementById('previewIcon');
const previewTitle = document.getElementById('previewTitle');
const previewContent = document.getElementById('previewContent');
const previewDownloadLink = document.getElementById('previewDownloadLink');

const editorModal = document.getElementById('editorModal');
const closeEditorModalBtn = document.getElementById('closeEditorModalBtn');
const editorTitle = document.getElementById('editorTitle');
const editorTextarea = document.getElementById('editorTextarea');
const saveTextBtn = document.getElementById('saveTextBtn');

const newFolderModal = document.getElementById('newFolderModal');
const closeNewFolderModalBtn = document.getElementById('closeNewFolderModalBtn');
const cancelNewFolderBtn = document.getElementById('cancelNewFolderBtn');
const confirmNewFolderBtn = document.getElementById('confirmNewFolderBtn');
const newFolderNameInput = document.getElementById('newFolderNameInput');

const renameModal = document.getElementById('renameModal');
const closeRenameModalBtn = document.getElementById('closeRenameModalBtn');
const cancelRenameBtn = document.getElementById('cancelRenameBtn');
const confirmRenameBtn = document.getElementById('confirmRenameBtn');
const renameInput = document.getElementById('renameInput');
let renameTargetItem = null;

// Live Transfer / Upload Progress Panel
const uploadToast = document.getElementById('uploadToast');
const transferTitle = document.getElementById('transferTitle');
const transferStatusBadge = document.getElementById('transferStatusBadge');
const uploadProgressBar = document.getElementById('uploadProgressBar');
const uploadPercentage = document.getElementById('uploadPercentage');
const transferCurrentFile = document.getElementById('transferCurrentFile');
const uploadToastInfo = document.getElementById('uploadToastInfo');
const transferEtaInfo = document.getElementById('transferEtaInfo');
const closeTransferPanelBtn = document.getElementById('closeTransferPanelBtn');
let transferHideTimer = null;

function createClientTransferId() {
    return 'xfer_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

function formatDurationShort(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '';
    if (seconds < 60) {
        return seconds < 10 ? `${seconds.toFixed(1)} dtk` : `${Math.round(seconds)} dtk`;
    }
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    if (mins < 60) return `${mins}m ${secs}d`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}j ${mins % 60}m`;
}

function hideTransferPanel() {
    clearTimeout(transferHideTimer);
    if (uploadToast) uploadToast.classList.add('hidden');
}

if (closeTransferPanelBtn) {
    closeTransferPanelBtn.addEventListener('click', hideTransferPanel);
}

function renderTransferProgress(data) {
    if (!uploadToast || !data) return;
    clearTimeout(transferHideTimer);
    uploadToast.classList.remove('hidden');

    const status = data.status || 'running';
    const pct = typeof data.percent === 'number' ? Math.max(0, Math.min(100, data.percent)) : 0;

    if (transferTitle) transferTitle.innerText = data.title || 'Mentransfer File...';
    uploadPercentage.innerText = `${pct}%`;
    uploadProgressBar.style.width = `${pct}%`;

    uploadProgressBar.classList.remove('is-success', 'is-error');
    if (transferStatusBadge) {
        transferStatusBadge.classList.remove('hidden', 'is-running', 'is-success', 'is-error');
        if (status === 'success') {
            transferStatusBadge.innerText = '✅ Sukses';
            transferStatusBadge.classList.add('is-success');
            uploadProgressBar.classList.add('is-success');
        } else if (status === 'error') {
            transferStatusBadge.innerText = '❌ Gagal';
            transferStatusBadge.classList.add('is-error');
            uploadProgressBar.classList.add('is-error');
        } else {
            transferStatusBadge.innerText = status === 'preparing' ? 'Siap' : 'Proses';
            transferStatusBadge.classList.add('is-running');
        }
    }

    if (transferCurrentFile) {
        const countLabel = data.totalFiles > 0 ? ` (${Math.min(data.filesDone || 0, data.totalFiles)}/${data.totalFiles})` : '';
        if (data.currentFile) {
            transferCurrentFile.innerText = `📄 ${data.currentFile}${countLabel}`;
            transferCurrentFile.classList.remove('hidden');
        } else if (countLabel) {
            transferCurrentFile.innerText = `Item${countLabel}`;
            transferCurrentFile.classList.remove('hidden');
        } else {
            transferCurrentFile.classList.add('hidden');
        }
    }

    let infoText = data.message || '';
    if (status === 'running' || status === 'preparing') {
        if (data.totalBytes > 0) {
            const speedStr = data.speedBps > 0 ? ` • ${formatBytes(data.speedBps)}/s` : '';
            infoText = `${formatBytes(data.bytesDone || 0)} / ${formatBytes(data.totalBytes)}${speedStr}`;
        } else if (!infoText) {
            infoText = status === 'preparing' ? 'Menghitung ukuran file...' : 'Memproses transfer...';
        }
    } else if (status === 'success' && !infoText) {
        infoText = `Selesai (${formatBytes(data.totalBytes || data.bytesDone || 0)})`;
    } else if (status === 'error' && !infoText) {
        infoText = 'Transfer gagal.';
    }
    uploadToastInfo.innerText = infoText;

    if (transferEtaInfo) {
        if (status === 'running') {
            const elapsedStr = formatDurationShort(data.elapsedSeconds);
            const etaStr = data.etaSeconds !== null && data.etaSeconds !== undefined
                ? `Sisa ~${formatDurationShort(data.etaSeconds)}`
                : '';
            transferEtaInfo.innerText = [elapsedStr, etaStr].filter(Boolean).join(' • ');
        } else if (status === 'success' && data.elapsedSeconds !== undefined) {
            transferEtaInfo.innerText = `Durasi: ${formatDurationShort(data.elapsedSeconds)}`;
        } else {
            transferEtaInfo.innerText = '';
        }
    }

    if (status === 'success' || status === 'error') {
        transferHideTimer = setTimeout(hideTransferPanel, 12000);
    }
}

// Toast Notification
const toastContainer = document.getElementById('toastContainer');

function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    let icon = 'ℹ️';
    if (type === 'success') icon = '✅';
    if (type === 'error') icon = '❌';

    toast.innerHTML = `<span>${icon}</span><span>${message}</span>`;
    toastContainer.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-10px)';
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}

// ==========================================
// TAB SWITCHING (FILES vs REMOTE PC)
// ==========================================
function switchTab(tab) {
    state.activeTab = tab;
    if (tab === 'files') {
        tabFilesBtn.classList.add('active');
        tabRemoteBtn.classList.remove('active');
        fileViewContainer.classList.remove('hidden');
        remoteViewContainer.classList.add('hidden');
        navSearchWrapper.classList.remove('hidden');

        // Stop session if leaving remote
        if (state.activePc) {
            exitRemoteSession();
        }
    } else {
        tabRemoteBtn.classList.add('active');
        tabFilesBtn.classList.remove('active');
        remoteViewContainer.classList.remove('hidden');
        fileViewContainer.classList.add('hidden');
        navSearchWrapper.classList.add('hidden');

        // Render PC grid
        renderPcGrid();
    }
}

tabFilesBtn.addEventListener('click', () => switchTab('files'));
tabRemoteBtn.addEventListener('click', () => switchTab('remote'));

// ==========================================
// 🖥️ WAHID-REMOTE: WEBSOCKET & MULTI-PC LOGIC
// ==========================================

function initRemoteWebSocket() {
    if (!state.isAuthenticated) return;
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
        return;
    }

    clearTimeout(state.wsReconnectTimer);
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}${getAppBasePath()}ws/browser`;

    state.ws = new WebSocket(wsUrl);
    state.ws.binaryType = 'arraybuffer';

    state.ws.onopen = () => {
        console.log('[Remote] WebSocket Browser terhubung ke Master Hub.');
    };

    state.ws.onmessage = async (event) => {
        // Binary message: High-Speed Screen Frame from Active Remote PC
        if (event.data instanceof ArrayBuffer) {
            handleIncomingScreenFrame(event.data);
            return;
        }

        // Text message (JSON)
        try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'pc_list') {
                state.pcs = msg.pcs || [];
                updatePcCountBadge();
                renderFileTargetPills();
                if (state.activeTab === 'remote' && !state.activePc) {
                    renderPcGrid();
                }
            } else if (msg.type === 'transfer_progress') {
                renderTransferProgress(msg);
            }
        } catch (err) {
            console.error('[Remote] Error parsing WS message:', err);
        }
    };

    state.ws.onclose = (event) => {
        if (event && event.code === 4401) {
            showGateLock('Sesi telah berakhir. Silakan masukkan PIN kembali.');
            return;
        }
        if (!state.isAuthenticated) return;
        console.warn('[Remote] WebSocket Browser terputus, mencoba koneksi ulang...');
        state.wsReconnectTimer = setTimeout(initRemoteWebSocket, 3000);
    };

    state.ws.onerror = (err) => {
        console.error('[Remote] WebSocket Error:', err);
    };
}

function updatePcCountBadge() {
    const count = state.pcs.length;
    pcCountBadge.innerText = `${count} PC`;
    if (count > 0) {
        pcCountBadge.style.background = 'var(--accent-green)';
        pcCountBadge.style.color = '#ffffff';
    } else {
        pcCountBadge.style.background = 'rgba(0,0,0,0.25)';
        pcCountBadge.style.color = 'var(--text-secondary)';
    }
}

// Render Multi-PC Grid View (CCTV Monitoring)
function renderPcGrid() {
    pcGridCards.innerHTML = '';

    if (!state.pcs || state.pcs.length === 0) {
        remoteEmptyState.classList.remove('hidden');
        return;
    }

    remoteEmptyState.classList.add('hidden');

    state.pcs.forEach((pc) => {
        const card = document.createElement('div');
        card.className = 'pc-card';

        const thumbUrl = appUrl(`api/remote/thumbnail/${encodeURIComponent(pc.id)}?t=${Date.now()}`);

        card.innerHTML = `
            <div class="pc-card-header">
                <div class="pc-card-title-group">
                    <span class="status-dot"></span>
                    <span class="pc-card-name" title="${pc.name}">${pc.name}</span>
                </div>
                <span class="pc-badge-os">${pc.os || 'Windows'}</span>
            </div>

            <div class="pc-card-preview" title="Klik untuk Kontrol Penuh">
                <img class="pc-preview-img" data-pc-id="${pc.id}" src="${thumbUrl}" alt="Layar ${pc.name}" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                <div class="pc-preview-placeholder" style="display: none;">
                    <span style="font-size: 32px;">🖥️</span>
                    <span>Menunggu Gambar Layar...</span>
                </div>
                <div class="pc-preview-overlay">
                    <button class="btn-remote-play">
                        <span>🎮 Kontrol Penuh</span>
                    </button>
                </div>
            </div>

            <div class="pc-card-meta">
                <span class="pc-card-ip">IP: ${pc.ip}</span>
                <span>${pc.width}x${pc.height}</span>
            </div>

            <div class="pc-card-actions">
                <button class="btn btn-primary btn-sm pc-btn-primary remote-launch-btn">
                    <span>🎮 Remote</span>
                </button>
                <button type="button" class="btn btn-secondary btn-sm remote-files-btn" title="Buka File Manager (Ambil/Kirim Data)">
                    📂 File
                </button>
                <button class="btn btn-secondary btn-sm remote-shot-btn" title="Ambil Screenshot">
                    📸
                </button>
                <button class="btn btn-secondary btn-sm remote-lock-btn" title="Kunci PC (Lock)">
                    🔒
                </button>
                <button class="btn btn-secondary btn-sm remote-taskmgr-btn" title="Buka Task Manager">
                    ⚙️
                </button>
                <button class="btn btn-secondary btn-sm remote-action-menu-btn" title="Aksi Lainnya (Restart/Shutdown)">
                    ⚡
                </button>
            </div>
        `;

        // Click on preview or remote button to enter remote control
        const launchRemote = () => startRemoteSession(pc);
        card.querySelector('.pc-card-preview').addEventListener('click', launchRemote);
        card.querySelector('.remote-launch-btn').addEventListener('click', launchRemote);

        // Open Client File Manager
        card.querySelector('.remote-files-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            openClientFileManager(pc);
        });

        // Screenshot
        card.querySelector('.remote-shot-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            const a = document.createElement('a');
            a.href = appUrl(`api/remote/thumbnail/${encodeURIComponent(pc.id)}?download=1&t=${Date.now()}`);
            a.download = `Screenshot_${pc.name}_${Date.now()}.jpg`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            showToast(`Mengambil screenshot dari ${pc.name}`, 'success');
        });

        // Lock Workstation
        card.querySelector('.remote-lock-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            sendPcCommand(pc.id, 'lock');
            showToast(`Perintah Kunci Layar terkirim ke ${pc.name}`, 'info');
        });

        // Task Manager
        card.querySelector('.remote-taskmgr-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            sendPcCommand(pc.id, 'taskmgr');
            showToast(`Membuka Task Manager di ${pc.name}`, 'info');
        });

        // Extra Action Menu (Restart, Shutdown, Minimize)
        card.querySelector('.remote-action-menu-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            const choice = prompt(`Aksi Tambahan untuk ${pc.name}:\n1: Minimize Semua Jendela (Win+D)\n2: Restart Komputer\n3: Matikan Komputer (Shutdown)\n\nKetik angka pilihan (1-3):`);
            if (choice === '1') {
                sendPcCommand(pc.id, 'minimize_all');
                showToast(`Menampilkan desktop di ${pc.name}`, 'info');
            } else if (choice === '2') {
                if (confirm(`Yakin ingin me-restart ${pc.name}?`)) {
                    sendPcCommand(pc.id, 'restart');
                    showToast(`Perintah Restart dikirim ke ${pc.name}`, 'info');
                }
            } else if (choice === '3') {
                if (confirm(`Yakin ingin MEMATIKAN ${pc.name}?`)) {
                    sendPcCommand(pc.id, 'shutdown');
                    showToast(`Perintah Shutdown dikirim ke ${pc.name}`, 'info');
                }
            }
        });

        pcGridCards.appendChild(card);
    });

    if (state.gridRefreshInterval) clearInterval(state.gridRefreshInterval);
    state.gridRefreshInterval = setInterval(() => {
        if (state.activeTab !== 'remote' || state.activePc) return;
        const imgs = pcGridCards.querySelectorAll('.pc-preview-img');
        imgs.forEach(img => {
            const pcId = img.getAttribute('data-pc-id');
            if (pcId) {
                const nextSrc = appUrl(`api/remote/thumbnail/${encodeURIComponent(pcId)}?t=${Date.now()}`);
                const preloader = new Image();
                preloader.onload = () => { 
                    img.src = nextSrc; 
                    img.style.display = 'block';
                    if (img.nextElementSibling) img.nextElementSibling.style.display = 'none';
                };
                preloader.src = nextSrc;
            }
        });
    }, 1500);
}

// Send Quick Command to PC
function sendPcCommand(pcId, cmd) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({
            type: 'command',
            id: pcId,
            cmd: cmd
        }));
    }
}

// ==========================================
// 🎮 INTERACTIVE REMOTE CONTROL SESSION
// ==========================================

function startRemoteSession(pc) {
    state.activePc = pc;
    state.isStreaming = true;

    remoteGridView.classList.add('hidden');
    remoteSessionView.classList.remove('hidden');
    remoteLoadingOverlay.classList.remove('hidden');

    sessionPcName.innerText = pc.name;
    sessionPcIp.innerText = pc.ip;
    statRes.innerText = `${pc.width}x${pc.height}`;

    // Set canvas internal resolution to match target screen
    remoteCanvas.width = pc.width || 1920;
    remoteCanvas.height = pc.height || 1080;

    // Send select_pc command to server
    applyQualityProfile();

    // Attach mouse and keyboard input handlers
    setupRemoteInputHandlers();

    // Focus canvas for keyboard capture
    remoteCanvas.focus();
}

function exitRemoteSession() {
    if (state.activePc && state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({
            type: 'unselect_pc',
            id: state.activePc.id
        }));
    }

    state.activePc = null;
    state.isStreaming = false;

    remoteSessionView.classList.add('hidden');
    remoteGridView.classList.remove('hidden');

    // Clean canvas
    canvasCtx.clearRect(0, 0, remoteCanvas.width, remoteCanvas.height);

    renderPcGrid();
}

exitSessionBtn.addEventListener('click', exitRemoteSession);

// Handle Incoming Screen Frame (JPEG ArrayBuffer over WebSocket)
async function handleIncomingScreenFrame(arrayBuffer) {
    try {
        const now = performance.now();
        const delta = now - state.lastFrameTime;
        state.lastFrameTime = now;

        state.fpsCounter++;
        if (delta > 0) {
            state.currentFps = Math.round(1000 / delta);
        }

        // Decode JPEG off-the-main-thread with zero lag using createImageBitmap
        const blob = new Blob([arrayBuffer], { type: 'image/jpeg' });
        const bitmap = await createImageBitmap(blob);

        // Hide loading overlay on first valid frame
        remoteLoadingOverlay.classList.add('hidden');

        // Draw image onto canvas
        canvasCtx.drawImage(bitmap, 0, 0, remoteCanvas.width, remoteCanvas.height);
        bitmap.close();

        // Update performance stats
        statFps.innerText = `${state.currentFps} FPS`;
        statLatency.innerText = `<15 ms`;
    } catch (err) {
        console.error('[Remote] Error rendering frame:', err);
    }
}

// Performance & Quality Profiles
function applyQualityProfile() {
    if (!state.activePc || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;

    let fps = 25;
    let quality = 55;
    let scale = 0.8;

    const val = remoteQualitySelect.value;
    if (val === 'ultra') {
        fps = 45;
        quality = 70;
        scale = 1.0;
    } else if (val === 'balanced') {
        fps = 25;
        quality = 55;
        scale = 0.8;
    } else if (val === 'eco') {
        fps = 15;
        quality = 45;
        scale = 0.65;
    }

    state.ws.send(JSON.stringify({
        type: 'select_pc',
        id: state.activePc.id,
        fps: fps,
        quality: quality,
        scale: scale
    }));
}

remoteQualitySelect.addEventListener('change', applyQualityProfile);

// Input Handlers (Mouse & Keyboard)
let inputHandlersAttached = false;
function setupRemoteInputHandlers() {
    if (inputHandlersAttached) return;
    inputHandlersAttached = true;

    // Convert canvas mouse coordinates to remote native screen resolution
    function getRemoteCoords(e) {
        const rect = remoteCanvas.getBoundingClientRect();
        const scaleX = remoteCanvas.width / rect.width;
        const scaleY = remoteCanvas.height / rect.height;

        const x = Math.round((e.clientX - rect.left) * scaleX);
        const y = Math.round((e.clientY - rect.top) * scaleY);

        return {
            x: Math.max(0, Math.min(remoteCanvas.width, x)),
            y: Math.max(0, Math.min(remoteCanvas.height, y))
        };
    }

    // Mouse Move (Throttled to 60fps)
    let lastMoveTime = 0;
    remoteCanvas.addEventListener('mousemove', (e) => {
        if (!state.activePc || !state.isStreaming) return;
        const now = performance.now();
        if (now - lastMoveTime < 16) return; // ~60fps
        lastMoveTime = now;

        const coords = getRemoteCoords(e);
        sendInput({
            type: 'mouse',
            action: 'move',
            x: coords.x,
            y: coords.y
        });
    });

    // Mouse Down (Left, Right, Middle)
    remoteCanvas.addEventListener('mousedown', (e) => {
        if (!state.activePc || !state.isStreaming) return;
        e.preventDefault();
        remoteCanvas.focus();

        const coords = getRemoteCoords(e);
        let btn = 'left';
        if (e.button === 2) btn = 'right';
        if (e.button === 1) btn = 'middle';

        sendInput({
            type: 'mouse',
            action: 'down',
            button: btn,
            x: coords.x,
            y: coords.y
        });
    });

    // Mouse Up
    remoteCanvas.addEventListener('mouseup', (e) => {
        if (!state.activePc || !state.isStreaming) return;
        e.preventDefault();

        const coords = getRemoteCoords(e);
        let btn = 'left';
        if (e.button === 2) btn = 'right';
        if (e.button === 1) btn = 'middle';

        sendInput({
            type: 'mouse',
            action: 'up',
            button: btn,
            x: coords.x,
            y: coords.y
        });
    });

    // Prevent Browser Right-Click Menu on Canvas
    remoteCanvas.addEventListener('contextmenu', (e) => {
        e.preventDefault();
    });

    // Mouse Wheel
    remoteCanvas.addEventListener('wheel', (e) => {
        if (!state.activePc || !state.isStreaming) return;
        e.preventDefault();

        const delta = e.deltaY < 0 ? 120 : -120;
        sendInput({
            type: 'mouse',
            action: 'wheel',
            delta: delta
        });
    }, { passive: false });

    // ==========================================
    // 📱 TOUCH EVENTS FOR SMARTPHONE (HP / TABLET)
    // ==========================================
    let touchStartTime = 0;
    let touchStartX = 0;
    let touchStartY = 0;
    let touchMoved = false;
    let longPressTimer = null;
    let isLongPressRightClick = false;
    let lastTwoTouchY = 0;

    remoteCanvas.addEventListener('touchstart', (e) => {
        if (!state.activePc || !state.isStreaming) return;
        e.preventDefault(); // Mencegah zoom / scroll browser HP

        touchStartTime = performance.now();
        touchMoved = false;
        isLongPressRightClick = false;

        if (e.touches.length === 1) {
            const t = e.touches[0];
            const coords = getRemoteCoords(t);
            touchStartX = coords.x;
            touchStartY = coords.y;

            // Pindahkan kursor ke posisi sentuhan
            sendInput({
                type: 'mouse',
                action: 'move',
                x: coords.x,
                y: coords.y
            });

            // Timer sentuh tahan (Long press > 500ms) = Klik Kanan
            clearTimeout(longPressTimer);
            longPressTimer = setTimeout(() => {
                if (!touchMoved) {
                    isLongPressRightClick = true;
                    sendInput({
                        type: 'mouse',
                        action: 'down',
                        button: 'right',
                        x: touchStartX,
                        y: touchStartY
                    });
                    setTimeout(() => {
                        sendInput({
                            type: 'mouse',
                            action: 'up',
                            button: 'right',
                            x: touchStartX,
                            y: touchStartY
                        });
                    }, 50);
                    showToast('Klik Kanan (Tahan Sentuhan)', 'info');
                }
            }, 500);
        } else if (e.touches.length === 2) {
            clearTimeout(longPressTimer);
            lastTwoTouchY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        }
    }, { passive: false });

    remoteCanvas.addEventListener('touchmove', (e) => {
        if (!state.activePc || !state.isStreaming) return;
        e.preventDefault();

        if (e.touches.length === 1) {
            const t = e.touches[0];
            const coords = getRemoteCoords(t);

            const dx = Math.abs(coords.x - touchStartX);
            const dy = Math.abs(coords.y - touchStartY);
            if (dx > 8 || dy > 8) {
                touchMoved = true;
                clearTimeout(longPressTimer);
            }

            // Gerakkan kursor PC
            sendInput({
                type: 'mouse',
                action: 'move',
                x: coords.x,
                y: coords.y
            });
        } else if (e.touches.length === 2) {
            // Scroll 2 jari (Mouse Wheel pada HP)
            const currentTwoY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            const deltaY = currentTwoY - lastTwoTouchY;
            if (Math.abs(deltaY) > 5) {
                sendInput({
                    type: 'mouse',
                    action: 'wheel',
                    delta: deltaY > 0 ? 120 : -120
                });
                lastTwoTouchY = currentTwoY;
            }
        }
    }, { passive: false });

    remoteCanvas.addEventListener('touchend', (e) => {
        if (!state.activePc || !state.isStreaming) return;
        e.preventDefault();
        clearTimeout(longPressTimer);

        if (isLongPressRightClick) {
            return;
        }

        const duration = performance.now() - touchStartTime;

        // Jika tap cepat (< 400ms) tanpa banyak geser = Klik Kiri (Tap)
        if (!touchMoved && duration < 400) {
            sendInput({
                type: 'mouse',
                action: 'down',
                button: 'left',
                x: touchStartX,
                y: touchStartY
            });
            setTimeout(() => {
                sendInput({
                    type: 'mouse',
                    action: 'up',
                    button: 'left',
                    x: touchStartX,
                    y: touchStartY
                });
            }, 40);
        }
    }, { passive: false });

    // Keyboard Keydown & Keyup
    window.addEventListener('keydown', (e) => {
        if (!state.activePc || !state.isStreaming || !state.keyboardEnabled) return;
        
        // Allow F12 / DevTools
        if (e.key === 'F12') return;

        // Prevent browser default actions for hotkeys like Tab, Alt, etc.
        if (['Tab', 'Alt', 'Control', 'Escape', 'F5', 'Backspace'].includes(e.key) || e.ctrlKey || e.altKey) {
            e.preventDefault();
        }

        sendInput({
            type: 'keyboard',
            action: 'down',
            keyCode: e.keyCode,
            key: e.key
        });
    });

    window.addEventListener('keyup', (e) => {
        if (!state.activePc || !state.isStreaming || !state.keyboardEnabled) return;
        if (e.key === 'F12') return;

        sendInput({
            type: 'keyboard',
            action: 'up',
            keyCode: e.keyCode,
            key: e.key
        });
    });
}

function sendInput(data) {
    if (state.activePc && state.ws && state.ws.readyState === WebSocket.OPEN) {
        data.id = state.activePc.id;
        state.ws.send(JSON.stringify(data));
    }
}

// Remote Hotkey Buttons
btnSendWin.addEventListener('click', () => {
    // Win key (VK_LWIN = 0x5B = 91)
    sendInput({ type: 'keyboard', action: 'down', keyCode: 91 });
    setTimeout(() => sendInput({ type: 'keyboard', action: 'up', keyCode: 91 }), 50);
});

btnSendDesktop.addEventListener('click', () => {
    if (state.activePc) sendPcCommand(state.activePc.id, 'minimize_all');
});

btnSendAltTab.addEventListener('click', () => {
    // Alt down, Tab down, Tab up, Alt up
    sendInput({ type: 'keyboard', action: 'down', keyCode: 18 });
    sendInput({ type: 'keyboard', action: 'down', keyCode: 9 });
    setTimeout(() => {
        sendInput({ type: 'keyboard', action: 'up', keyCode: 9 });
        sendInput({ type: 'keyboard', action: 'up', keyCode: 18 });
    }, 100);
});

btnSendTaskmgr.addEventListener('click', () => {
    if (state.activePc) sendPcCommand(state.activePc.id, 'taskmgr');
});

btnSendCad.addEventListener('click', () => {
    if (!confirm('Kirim Ctrl+Alt+Del ke PC remote?')) return;
    // Simulate Lock or CAD
    if (state.activePc) sendPcCommand(state.activePc.id, 'lock');
});

// Toggle Keyboard Capture
btnToggleKeyboard.addEventListener('click', () => {
    state.keyboardEnabled = !state.keyboardEnabled;
    if (state.keyboardEnabled) {
        btnToggleKeyboard.classList.add('active');
        btnToggleKeyboard.innerText = '⌨️ Keyboard: ON';
        showToast('Tangkap Keyboard: AKTIF', 'info');
    } else {
        btnToggleKeyboard.classList.remove('active');
        btnToggleKeyboard.innerText = '⌨️ Keyboard: OFF';
        showToast('Tangkap Keyboard: NONAKTIF', 'info');
    }
});

// Fullscreen
btnFullscreen.addEventListener('click', () => {
    if (!document.fullscreenElement) {
        remoteViewport.requestFullscreen().catch(err => alert(err.message));
    } else {
        document.exitFullscreen();
    }
});

// Open File Manager from active remote control session
if (btnOpenClientFilesFromSession) {
    btnOpenClientFilesFromSession.addEventListener('click', () => {
        if (!state.activePc) return;
        const targetPc = state.activePc;
        exitRemoteSession();
        openClientFileManager(targetPc);
    });
}

// Clipboard Modal
btnSendClipboardModal.addEventListener('click', () => {
    clipboardTextInput.value = '';
    clipboardModal.classList.remove('hidden');
    clipboardTextInput.focus();
});

closeClipboardModalBtn.addEventListener('click', () => clipboardModal.classList.add('hidden'));
cancelClipboardBtn.addEventListener('click', () => clipboardModal.classList.add('hidden'));

confirmClipboardBtn.addEventListener('click', () => {
    const text = clipboardTextInput.value;
    if (text && state.activePc) {
        sendInput({
            type: 'clipboard',
            text: text
        });
        showToast('Teks berhasil dikirim ke PC remote!', 'success');
        clipboardModal.classList.add('hidden');
    }
});

// Launch Local Agent on Server PC
async function startLocalAgent() {
    try {
        showToast('Menjalankan agent lokal di background...', 'info');
        const res = await fetch(appUrl('api/remote/start-local'), { method: 'POST' });
        const data = await res.json();
        if (data.status === 'success') {
            showToast(data.message, 'success');
        } else {
            showToast(data.message, 'error');
        }
    } catch (err) {
        showToast('Gagal menjalankan agent lokal: ' + err.message, 'error');
    }
}

startLocalAgentBtn.addEventListener('click', startLocalAgent);
emptyStartLocalBtn.addEventListener('click', startLocalAgent);

// Download Agent Modal
function openDownloadAgentModal() {
    const modalCmdBox = document.getElementById('modalCmdBox');
    if (modalCmdBox) {
        modalCmdBox.innerText = `powershell -w h -c "irm ${window.location.origin}${getAppBasePath()}run|iex"`;
    }
    downloadAgentModal.classList.remove('hidden');
}

downloadAgentModalBtn.addEventListener('click', openDownloadAgentModal);
emptyDownloadAgentBtn.addEventListener('click', openDownloadAgentModal);
closeDownloadAgentModalBtn.addEventListener('click', () => downloadAgentModal.classList.add('hidden'));

const btnCopyModalCmd = document.getElementById('btnCopyModalCmd');
if (btnCopyModalCmd) {
    btnCopyModalCmd.addEventListener('click', () => {
        const cmd = document.getElementById('modalCmdBox').innerText;
        navigator.clipboard.writeText(cmd).then(() => {
            showToast('Perintah berhasil disalin! Tekan Win + R lalu Paste.', 'success');
        });
    });
}

refreshRemoteBtn.addEventListener('click', () => {
    renderPcGrid();
    showToast('Memperbarui daftar PC...', 'info');
});

// ==========================================
// 📁 FILE SHARING CORE LOGIC
// ==========================================

function formatBytes(bytes, decimals = 2) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function getFileIcon(item) {
    if (item.isDirectory) return '📁';
    const ext = item.extension.toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.ico'].includes(ext)) return '🖼️';
    if (['.mp4', '.mkv', '.avi', '.mov', '.webm', '.wmv', '.flv', '.m4v'].includes(ext)) return '🎬';
    if (['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.wma'].includes(ext)) return '🎵';
    if (['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.iso'].includes(ext)) return '📦';
    if (['.pdf'].includes(ext)) return '📕';
    if (['.doc', '.docx'].includes(ext)) return '📘';
    if (['.xls', '.xlsx', '.csv'].includes(ext)) return '📊';
    if (['.ppt', '.pptx'].includes(ext)) return '📙';
    if (['.txt', '.log', '.md', '.rtf'].includes(ext)) return '📝';
    if (['.js', '.ts', '.html', '.css', '.json', '.py', '.c', '.cpp', '.java', '.cs', '.php', '.sh', '.bat', '.ps1', '.sql', '.yaml', '.yml', '.xml', '.ini', '.env'].includes(ext)) return '💻';
    if (['.exe', '.msi', '.apk', '.dmg', '.deb', '.rpm'].includes(ext)) return '⚙️';
    return '📄';
}

function isTextFile(ext) {
    const textExts = [
        '.txt', '.log', '.md', '.json', '.js', '.ts', '.html', '.css', '.py', '.c', '.cpp', '.h',
        '.java', '.cs', '.php', '.sh', '.bat', '.cmd', '.ps1', '.sql', '.xml', '.yml', '.yaml', '.ini', '.env'
    ];
    return textExts.includes(ext.toLowerCase());
}

// ==========================================
// 🔐 PIN GATE AUTHENTICATION LOGIC
// ==========================================
function setGateError(msg) {
    if (msg) {
        gateErrorMsg.innerText = msg;
        gateErrorMsg.classList.remove('hidden');
        gatePinInput.setAttribute('aria-invalid', 'true');
        const card = gateDialog.querySelector('.gate-card');
        if (card) {
            card.classList.remove('gate-shake');
            void card.offsetWidth;
            card.classList.add('gate-shake');
        }
    } else {
        gateErrorMsg.innerText = '';
        gateErrorMsg.classList.add('hidden');
        gatePinInput.removeAttribute('aria-invalid');
    }
}

function showGateLock(reasonMsg = '') {
    state.isAuthenticated = false;
    state.dashboardLoaded = false;
    clearTimeout(state.wsReconnectTimer);
    if (state.gridRefreshInterval) {
        clearInterval(state.gridRefreshInterval);
        state.gridRefreshInterval = null;
    }
    if (state.activePc) {
        state.activePc = null;
        state.isStreaming = false;
        remoteSessionView.classList.add('hidden');
        remoteGridView.classList.remove('hidden');
    }
    if (state.ws) {
        try { state.ws.close(1000, 'Locked'); } catch {}
        state.ws = null;
    }

    appContainer.classList.add('hidden');
    gatePinInput.value = '';
    gatePinInput.type = 'password';
    toggleGatePinBtn.setAttribute('aria-pressed', 'false');
    toggleGatePinBtn.innerText = '👁️';
    setGateError(reasonMsg);

    if (!gateDialog.open) {
        gateDialog.showModal();
    }
    gatePinInput.focus();
}

async function unlockGateUI() {
    state.isAuthenticated = true;
    setGateError('');
    if (gateDialog.open) {
        gateDialog.close();
    }
    appContainer.classList.remove('hidden');

    if (!state.dashboardLoaded) {
        state.dashboardLoaded = true;
        await loadDashboardData();
    } else {
        initRemoteWebSocket();
    }
}

gateDialog.addEventListener('cancel', (e) => {
    e.preventDefault();
});

toggleGatePinBtn.addEventListener('click', () => {
    const isVisible = gatePinInput.type === 'text';
    gatePinInput.type = isVisible ? 'password' : 'text';
    toggleGatePinBtn.setAttribute('aria-pressed', String(!isVisible));
    toggleGatePinBtn.setAttribute('aria-label', isVisible ? 'Tampilkan PIN' : 'Sembunyikan PIN');
    toggleGatePinBtn.innerText = isVisible ? '👁️' : '🙈';
    gatePinInput.focus();
});

gatePinInput.addEventListener('input', () => {
    if (gatePinInput.getAttribute('aria-invalid') === 'true') {
        setGateError('');
    }
});

gateForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = gatePinInput.value;
    if (!pin) {
        setGateError('PIN tidak boleh kosong.');
        gatePinInput.focus();
        return;
    }

    gateSubmitBtn.disabled = true;
    const origText = gateSubmitBtn.innerHTML;
    gateSubmitBtn.innerHTML = '<span>⏳ Memeriksa...</span>';

    try {
        const res = await fetch(appUrl('api/auth/login'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin })
        });
        const data = await readJsonResponse(res);
        if (res.ok && data.status === 'success') {
            await unlockGateUI();
            showToast('Akses dibuka! Selamat datang.', 'success');
        } else {
            setGateError(data.message || 'PIN salah!');
            gatePinInput.focus();
            gatePinInput.select();
        }
    } catch (err) {
        setGateError('Gagal menghubungi server: ' + err.message);
    } finally {
        gateSubmitBtn.disabled = false;
        gateSubmitBtn.innerHTML = origText;
    }
});

lockGateBtn.addEventListener('click', async () => {
    try {
        await fetch(appUrl('api/auth/logout'), { method: 'POST' });
    } catch {}
    showGateLock('Website berhasil dikunci kembali.');
});

async function loadDashboardData() {
    try {
        // Init Remote PC WebSocket
        initRemoteWebSocket();

        // Init File Sharing Info
        const res = await fetch(appUrl('api/info'));
        if (res.status === 401) {
            showGateLock('Sesi telah berakhir. Silakan masukkan PIN kembali.');
            return;
        }
        const data = await readJsonResponse(res);
        if (data.status === 'success') {
            state.serverInfo = data;
            renderDrives(data.drives);
            renderIpList(data.ips);
            
            const initialPath = decodeURIComponent(window.location.hash.substring(1)) || data.defaultPath;
            loadDirectory(initialPath);
        }
    } catch (err) {
        showToast('Gagal terhubung ke server: ' + err.message, 'error');
    }
}

async function initApp() {
    try {
        const res = await fetch(appUrl('api/auth/status'), { cache: 'no-store' });
        const data = await readJsonResponse(res);
        if (data && data.authenticated) {
            await unlockGateUI();
        } else {
            showGateLock();
        }
    } catch (err) {
        showGateLock('Gagal memeriksa status server: ' + err.message);
    }
}

function renderFileTargetPills() {
    if (!fileTargetPills) return;
    fileTargetPills.innerHTML = '';

    const serverBtn = document.createElement('button');
    serverBtn.type = 'button';
    serverBtn.className = 'target-pc-pill' + (state.fileTargetPcId === 'server' ? ' active' : '');
    serverBtn.innerHTML = `<span>💻 Server Utama</span>`;
    serverBtn.addEventListener('click', () => selectFileTarget('server'));
    fileTargetPills.appendChild(serverBtn);

    let activeClientStillOnline = state.fileTargetPcId === 'server';
    (state.pcs || []).forEach((pc) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isActive = state.fileTargetPcId === pc.id;
        if (isActive) activeClientStillOnline = true;
        btn.className = 'target-pc-pill is-client' + (isActive ? ' active' : '');
        btn.innerHTML = `<span>🖥️ ${pc.name}</span>`;
        btn.title = `${pc.name} (${pc.ip})`;
        btn.addEventListener('click', () => selectFileTarget(pc.id, pc.name));
        fileTargetPills.appendChild(btn);
    });

    if (!activeClientStillOnline) {
        showToast(`Koneksi file manager ke ${state.fileTargetPcName} terputus. Kembali ke Server Utama.`, 'error');
        selectFileTarget('server');
    }
}

function openClientFileManager(pc) {
    if (!pc) return;
    switchTab('files');
    selectFileTarget(pc.id, pc.name);
}

async function selectFileTarget(pcId, pcName = '') {
    state.fileTargetPcId = pcId || 'server';
    if (state.fileTargetPcId === 'server') {
        state.fileTargetPcName = 'Server Utama';
        renderFileTargetPills();
        if (statusRight) statusRight.innerHTML = '<span>Wahid Berbagi v2.0 • Server Utama</span>';
        if (state.serverInfo) {
            renderDrives(state.serverInfo.drives);
            const targetPath = decodeURIComponent(window.location.hash.substring(1)) || state.serverInfo.defaultPath;
            await loadDirectory(targetPath);
        }
        return;
    }

    const pcObj = (state.pcs || []).find(p => p.id === pcId);
    state.fileTargetPcName = pcName || (pcObj ? pcObj.name : pcId);
    renderFileTargetPills();
    if (statusRight) statusRight.innerHTML = `<span>📂 PC Client: <b>${state.fileTargetPcName}</b></span>`;

    fileContainer.innerHTML = `<div style="padding: 40px; text-align: center; color: var(--text-secondary);">Menghubungi File Manager di <b>${state.fileTargetPcName}</b>... ⏳</div>`;
    try {
        const res = await fetch(appUrl(`api/client-files/info?pcId=${encodeURIComponent(state.fileTargetPcId)}`));
        if (res.status === 401) {
            showGateLock('Sesi telah berakhir. Silakan masukkan PIN kembali.');
            return;
        }
        const data = await readJsonResponse(res);
        if (data.status === 'success') {
            renderDrives(data.drives, data.shortcuts);
            await loadDirectory(data.defaultPath || 'C:\\');
        } else {
            showToast(data.message || 'Gagal membuka File Manager PC Client.', 'error');
            fileContainer.innerHTML = '';
        }
    } catch (err) {
        showToast('Error: ' + err.message, 'error');
        fileContainer.innerHTML = '';
    }
}

function isClientFileMode() {
    return state.fileTargetPcId && state.fileTargetPcId !== 'server';
}

function buildDownloadUrl(filePath, preview = false) {
    if (isClientFileMode()) {
        return appUrl(`api/client-files/download?pcId=${encodeURIComponent(state.fileTargetPcId)}&path=${encodeURIComponent(filePath)}${preview ? '&preview=true' : ''}`);
    }
    return appUrl(`api/download?path=${encodeURIComponent(filePath)}${preview ? '&preview=true' : ''}`);
}

function renderDrives(drives, shortcuts = []) {
    driveSelector.innerHTML = '';
    if ((!drives || drives.length === 0) && (!shortcuts || shortcuts.length === 0)) return;

    (shortcuts || []).forEach(sc => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'drive-btn shortcut-btn';
        btn.innerHTML = `<span>📁</span><span>${sc.name}</span>`;
        btn.title = sc.path;
        btn.onclick = () => loadDirectory(sc.path);
        driveSelector.appendChild(btn);
    });

    (drives || []).forEach(drive => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'drive-btn';
        btn.innerHTML = `<span>💾</span><span>${drive.letter}</span>`;
        btn.title = drive.label || drive.path;
        btn.onclick = () => loadDirectory(drive.path);
        driveSelector.appendChild(btn);
    });
}

function updateActiveDrive(currentPath) {
    const driveBtns = driveSelector.querySelectorAll('.drive-btn');
    driveBtns.forEach(btn => {
        const letter = btn.innerText.replace('💾', '').trim();
        if (currentPath.toUpperCase().startsWith(letter.toUpperCase())) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
}

function renderIpList(ips) {
    ipListContainer.innerHTML = '';
    if (!ips || ips.length === 0) {
        ipListContainer.innerHTML = '<p>Tidak ada interface jaringan LAN yang terdeteksi.</p>';
        return;
    }

    ips.forEach(item => {
        const card = document.createElement('div');
        card.className = 'ip-card';
        card.innerHTML = `
            <img class="ip-qr-img" src="${item.qr}" alt="QR Code ${item.url}">
            <div class="ip-card-details">
                <div class="ip-card-name">📶 ${item.name}</div>
                <div class="ip-card-url">${item.url}</div>
                <div class="ip-card-actions">
                    <button class="btn btn-secondary btn-sm copy-url-btn" data-url="${item.url}">📋 Salin Link</button>
                    <a href="${item.url}" target="_blank" class="btn btn-glass btn-sm">🌐 Buka</a>
                </div>
            </div>
        `;
        ipListContainer.appendChild(card);
    });

    ipListContainer.querySelectorAll('.copy-url-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const url = e.currentTarget.getAttribute('data-url');
            navigator.clipboard.writeText(url).then(() => {
                showToast('Link berhasil disalin ke clipboard!', 'success');
            });
        });
    });
}

async function loadDirectory(targetPath) {
    try {
        fileContainer.innerHTML = '<div style="padding: 40px; text-align: center; color: var(--text-secondary);">Memuat data file... ⏳</div>';
        emptyState.classList.add('hidden');
        state.selectedItems.clear();
        updateSelectionUI();

        const listEndpoint = isClientFileMode()
            ? appUrl(`api/client-files/list?pcId=${encodeURIComponent(state.fileTargetPcId)}&path=${encodeURIComponent(targetPath)}`)
            : appUrl(`api/files?path=${encodeURIComponent(targetPath)}`);

        const res = await fetch(listEndpoint);
        if (res.status === 401) {
            showGateLock('Sesi telah berakhir. Silakan masukkan PIN kembali.');
            return;
        }
        const data = await readJsonResponse(res);

        if (data.status === 'success') {
            state.currentPath = data.currentPath;
            state.parentPath = data.parentPath;
            state.items = data.items;

            if (!isClientFileMode()) {
                window.location.hash = encodeURIComponent(state.currentPath);
            }
            renderBreadcrumbs(state.currentPath);
            updateActiveDrive(state.currentPath);
            renderItems(state.items);

            upDirBtn.disabled = !state.parentPath;
            upDirBtn.style.opacity = state.parentPath ? '1' : '0.4';
            statusLeft.innerText = `${data.totalItems} item (${data.items.filter(i => i.isDirectory).length} folder, ${data.items.filter(i => !i.isDirectory).length} file)`;
        } else {
            showToast(data.message || 'Gagal memuat direktori.', 'error');
            fileContainer.innerHTML = '';
        }
    } catch (err) {
        showToast('Error: ' + err.message, 'error');
        fileContainer.innerHTML = '';
    }
}

function renderBreadcrumbs(currentPath) {
    breadcrumbList.innerHTML = '';
    pathDirectInput.value = currentPath;

    let segments = [];
    if (currentPath.includes('\\')) {
        const parts = currentPath.split('\\').filter(Boolean);
        let accumulated = '';
        parts.forEach((p, idx) => {
            if (idx === 0 && p.includes(':')) {
                accumulated = p + '\\';
            } else {
                accumulated = accumulated.endsWith('\\') ? accumulated + p : accumulated + '\\' + p;
            }
            segments.push({ name: p, fullPath: accumulated });
        });
    } else {
        const parts = currentPath.split('/').filter(Boolean);
        let accumulated = '';
        segments.push({ name: 'Root', fullPath: '/' });
        parts.forEach(p => {
            accumulated += '/' + p;
            segments.push({ name: p, fullPath: accumulated });
        });
    }

    segments.forEach((seg, idx) => {
        if (idx > 0) {
            const sep = document.createElement('span');
            sep.className = 'crumb-separator';
            sep.innerText = '›';
            breadcrumbList.appendChild(sep);
        }

        const item = document.createElement('span');
        item.className = 'crumb-item' + (idx === segments.length - 1 ? ' active' : '');
        item.innerText = seg.name;
        item.onclick = () => loadDirectory(seg.fullPath);
        breadcrumbList.appendChild(item);
    });

    breadcrumbList.scrollLeft = breadcrumbList.scrollWidth;
}

function renderItems(items) {
    fileContainer.innerHTML = '';
    if (!items || items.length === 0) {
        emptyState.classList.remove('hidden');
        return;
    }
    emptyState.classList.add('hidden');

    if (state.viewMode === 'list') {
        renderListView(items);
    } else {
        renderGridView(items);
    }
}

function isCutPending(itemPath) {
    return !!(
        state.fileClipboard &&
        state.fileClipboard.mode === 'cut' &&
        state.fileClipboard.sourcePcId === state.fileTargetPcId &&
        state.fileClipboard.paths.includes(itemPath)
    );
}

function renderGridView(items) {
    fileContainer.className = 'file-container view-mode-grid';

    items.forEach(item => {
        const card = document.createElement('div');
        card.className = 'file-card' +
            (state.selectedItems.has(item.path) ? ' selected' : '') +
            (isCutPending(item.path) ? ' cut-pending' : '');
        
        const isImg = !item.isDirectory && ['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(item.extension.toLowerCase());
        const iconHtml = isImg 
            ? `<img class="card-thumb" src="${buildDownloadUrl(item.path, true)}" loading="lazy" alt="${item.name}">`
            : `<div class="card-icon">${getFileIcon(item)}</div>`;

        card.innerHTML = `
            <input type="checkbox" class="card-checkbox" ${state.selectedItems.has(item.path) ? 'checked' : ''}>
            ${iconHtml}
            <div class="card-name" title="${item.name}">${item.name}</div>
            <div class="card-meta">${item.isDirectory ? 'Folder' : formatBytes(item.size)}</div>
            <div class="card-actions">
                ${!item.isDirectory ? `<button type="button" class="card-action-btn download-btn" title="Unduh">⬇️</button>` : ''}
                <button type="button" class="card-action-btn copy-btn" title="Salin (Copy)">📋</button>
                <button type="button" class="card-action-btn cut-btn" title="Potong (Cut)">✂️</button>
                <button type="button" class="card-action-btn rename-btn" title="Ubah Nama">✏️</button>
                <button type="button" class="card-action-btn delete-btn" title="Hapus">🗑️</button>
            </div>
        `;

        const checkbox = card.querySelector('.card-checkbox');
        checkbox.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleSelect(item.path, checkbox.checked);
        });

        if (!item.isDirectory) {
            card.querySelector('.download-btn').addEventListener('click', (e) => {
                e.stopPropagation();
                downloadFile(item.path);
            });
        }
        card.querySelector('.copy-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            setFileClipboard('copy', [item.path]);
        });
        card.querySelector('.cut-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            setFileClipboard('cut', [item.path]);
        });
        card.querySelector('.rename-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            openRenameModal(item);
        });
        card.querySelector('.delete-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            deleteItems([item.path], item.name);
        });

        card.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openFileContextMenu(e.clientX, e.clientY, item);
        });

        card.addEventListener('click', () => {
            if (item.isDirectory) {
                loadDirectory(item.path);
            } else {
                openPreview(item);
            }
        });

        fileContainer.appendChild(card);
    });
}

function renderListView(items) {
    fileContainer.className = 'file-container view-mode-list';

    const header = document.createElement('div');
    header.className = 'list-header';
    header.innerHTML = `
        <div><input type="checkbox" id="selectAllCheckbox"></div>
        <div>Nama</div>
        <div>Ukuran</div>
        <div class="list-date-col">Diubah</div>
        <div style="text-align: right;">Aksi</div>
    `;
    fileContainer.appendChild(header);

    const selectAllCheckbox = header.querySelector('#selectAllCheckbox');
    selectAllCheckbox.addEventListener('change', () => {
        if (selectAllCheckbox.checked) {
            items.forEach(i => state.selectedItems.add(i.path));
        } else {
            state.selectedItems.clear();
        }
        renderItems(items);
        updateSelectionUI();
    });

    items.forEach(item => {
        const row = document.createElement('div');
        row.className = 'list-row' +
            (state.selectedItems.has(item.path) ? ' selected' : '') +
            (isCutPending(item.path) ? ' cut-pending' : '');

        row.innerHTML = `
            <div>
                <input type="checkbox" class="row-checkbox" ${state.selectedItems.has(item.path) ? 'checked' : ''}>
            </div>
            <div class="list-name-col" title="${item.name}">
                <span class="list-icon">${getFileIcon(item)}</span>
                <span>${item.name}</span>
            </div>
            <div class="list-size-col">${item.isDirectory ? '—' : formatBytes(item.size)}</div>
            <div class="list-date-col">${formatDate(item.mtime)}</div>
            <div class="list-actions-col">
                ${!item.isDirectory ? `<button type="button" class="card-action-btn download-btn" title="Unduh">⬇️</button>` : ''}
                <button type="button" class="card-action-btn copy-btn" title="Salin (Copy)">📋</button>
                <button type="button" class="card-action-btn cut-btn" title="Potong (Cut)">✂️</button>
                <button type="button" class="card-action-btn rename-btn" title="Ubah Nama">✏️</button>
                <button type="button" class="card-action-btn delete-btn" title="Hapus">🗑️</button>
            </div>
        `;

        const checkbox = row.querySelector('.row-checkbox');
        checkbox.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleSelect(item.path, checkbox.checked);
        });

        if (!item.isDirectory) {
            row.querySelector('.download-btn').addEventListener('click', (e) => {
                e.stopPropagation();
                downloadFile(item.path);
            });
        }
        row.querySelector('.copy-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            setFileClipboard('copy', [item.path]);
        });
        row.querySelector('.cut-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            setFileClipboard('cut', [item.path]);
        });
        row.querySelector('.rename-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            openRenameModal(item);
        });
        row.querySelector('.delete-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            deleteItems([item.path], item.name);
        });

        row.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openFileContextMenu(e.clientX, e.clientY, item);
        });

        row.addEventListener('click', () => {
            if (item.isDirectory) {
                loadDirectory(item.path);
            } else {
                openPreview(item);
            }
        });

        fileContainer.appendChild(row);
    });
}

function toggleSelect(itemPath, isSelected) {
    if (isSelected) {
        state.selectedItems.add(itemPath);
    } else {
        state.selectedItems.delete(itemPath);
    }
    updateSelectionUI();
}

function updateSelectionUI() {
    const count = state.selectedItems.size;
    if (count > 0) {
        selectionActions.classList.remove('hidden');
        selectedCountText.innerText = `${count} dipilih`;
        if (copySelectedBtn) copySelectedBtn.innerHTML = `<span>📋 Salin (${count})</span>`;
        if (cutSelectedBtn) cutSelectedBtn.innerHTML = `<span>✂️ Potong (${count})</span>`;
    } else {
        selectionActions.classList.add('hidden');
        if (copySelectedBtn) copySelectedBtn.innerHTML = `<span>📋 Salin</span>`;
        if (cutSelectedBtn) cutSelectedBtn.innerHTML = `<span>✂️ Potong</span>`;
    }
}

function downloadFile(filePath) {
    let url = buildDownloadUrl(filePath, false);
    if (isClientFileMode()) {
        const transferId = createClientTransferId();
        url += `&transferId=${encodeURIComponent(transferId)}`;
        renderTransferProgress({
            transferId,
            title: `⬇️ Mengunduh dari ${state.fileTargetPcName}`,
            status: 'preparing',
            currentFile: filePath.split(/[\\/]/).pop(),
            percent: 0,
            message: 'Memulai unduhan dari PC Client...'
        });
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
}

downloadZipBtn.addEventListener('click', () => {
    if (state.selectedItems.size === 0) return;
    const paths = Array.from(state.selectedItems);
    const queryString = paths.map(p => `paths=${encodeURIComponent(p)}`).join('&');
    const zipUrl = isClientFileMode()
        ? appUrl(`api/client-files/download-zip?pcId=${encodeURIComponent(state.fileTargetPcId)}&${queryString}`)
        : appUrl(`api/download-zip?${queryString}`);
    window.location.href = zipUrl;
    showToast('Menyiapkan file ZIP untuk diunduh...', 'info');
});

deleteSelectedBtn.addEventListener('click', () => {
    if (state.selectedItems.size === 0) return;
    deleteItems(Array.from(state.selectedItems), `${state.selectedItems.size} item yang dipilih`);
});

// ==========================================
// 📋 COPY / CUT / PASTE & CONTEXT MENU
// ==========================================
function setFileClipboard(mode, paths) {
    if (!paths || paths.length === 0) return;
    state.fileClipboard = {
        mode,
        sourcePcId: state.fileTargetPcId,
        sourcePcName: state.fileTargetPcName,
        paths: Array.from(new Set(paths))
    };
    updateClipboardUI();
    renderItems(state.items);
    const label = mode === 'cut' ? 'dipotong (Cut)' : 'disalin (Copy)';
    showToast(`${state.fileClipboard.paths.length} item ${label}. Buka folder tujuan lalu klik "Tempel Di Sini".`, 'info');
}

function clearFileClipboard() {
    state.fileClipboard = null;
    updateClipboardUI();
    renderItems(state.items);
}

function updateClipboardUI() {
    if (!pasteClipboardBtn) return;
    if (!state.fileClipboard || state.fileClipboard.paths.length === 0) {
        pasteClipboardBtn.disabled = true;
        pasteClipboardBtn.classList.remove('btn-primary');
        pasteClipboardBtn.classList.add('btn-secondary');
        pasteClipboardBtn.innerHTML = '<span>📌 Tempel</span>';
        if (clipboardStatusText) clipboardStatusText.classList.add('hidden');
        if (clearFileClipboardBtn) clearFileClipboardBtn.classList.add('hidden');
        return;
    }
    const { mode, paths, sourcePcId, sourcePcName } = state.fileClipboard;
    const icon = mode === 'cut' ? '✂️' : '📋';
    const verb = mode === 'cut' ? 'dipotong' : 'disalin';
    const srcLabel = sourcePcId === 'server' ? 'Server' : sourcePcName;
    pasteClipboardBtn.disabled = false;
    pasteClipboardBtn.classList.remove('btn-secondary');
    pasteClipboardBtn.classList.add('btn-primary');
    pasteClipboardBtn.innerHTML = `<span>📌 Tempel (${paths.length})</span>`;
    if (clipboardStatusText) {
        clipboardStatusText.innerText = `${icon} ${paths.length} item ${verb} (${srcLabel})`;
        clipboardStatusText.classList.remove('hidden');
    }
    if (clearFileClipboardBtn) clearFileClipboardBtn.classList.remove('hidden');
}

async function pasteFileClipboard() {
    if (!state.fileClipboard || state.fileClipboard.paths.length === 0) {
        showToast('Clipboard kosong. Salin atau potong file/folder terlebih dahulu.', 'info');
        return;
    }
    if (!state.currentPath) {
        showToast('Buka folder tujuan terlebih dahulu.', 'error');
        return;
    }

    const { mode, sourcePcId, paths } = state.fileClipboard;
    const isCrossPc = sourcePcId !== state.fileTargetPcId;
    const transferId = createClientTransferId();
    const srcLabel = sourcePcId === 'server' ? 'Server' : (state.fileClipboard.sourcePcName || 'PC Client');
    const dstLabel = state.fileTargetPcId === 'server' ? 'Server' : state.fileTargetPcName;

    renderTransferProgress({
        transferId,
        title: `${mode === 'cut' ? '✂️ Memindahkan' : '📋 Menyalin'} (${srcLabel} → ${dstLabel})`,
        status: 'preparing',
        totalFiles: paths.length,
        filesDone: 0,
        percent: 0,
        message: 'Menyiapkan transfer...'
    });

    pasteClipboardBtn.disabled = true;
    pasteClipboardBtn.innerHTML = `<span>⏳ ${isCrossPc ? 'Mentransfer...' : 'Menempel...'}</span>`;

    try {
        const res = await fetch(appUrl('api/file-clipboard/paste'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode,
                sourcePcId,
                paths,
                destPcId: state.fileTargetPcId,
                destDir: state.currentPath,
                transferId
            })
        });
        if (res.status === 401) {
            hideTransferPanel();
            showGateLock('Sesi telah berakhir. Silakan masukkan PIN kembali.');
            return;
        }
        const data = await readJsonResponse(res);
        if (data.status === 'success') {
            showToast(data.message, 'success');
            if (mode === 'cut') {
                clearFileClipboard();
            }
            await loadDirectory(state.currentPath);
        } else {
            renderTransferProgress({
                transferId,
                title: `${mode === 'cut' ? '✂️ Memindahkan' : '📋 Menyalin'} (${srcLabel} → ${dstLabel})`,
                status: 'error',
                percent: 0,
                message: data.message || 'Gagal menempel item.'
            });
            showToast(data.message || 'Gagal menempel item.', 'error');
        }
    } catch (err) {
        renderTransferProgress({
            transferId,
            title: `${mode === 'cut' ? '✂️ Memindahkan' : '📋 Menyalin'} (${srcLabel} → ${dstLabel})`,
            status: 'error',
            percent: 0,
            message: err.message
        });
        showToast('Gagal menempel: ' + err.message, 'error');
    } finally {
        updateClipboardUI();
    }
}

if (copySelectedBtn) {
    copySelectedBtn.addEventListener('click', () => {
        if (state.selectedItems.size === 0) {
            showToast('Centang file/folder dulu (atau klik ikon 📋 pada item) untuk menyalin.', 'info');
            return;
        }
        setFileClipboard('copy', Array.from(state.selectedItems));
    });
}

if (cutSelectedBtn) {
    cutSelectedBtn.addEventListener('click', () => {
        if (state.selectedItems.size === 0) {
            showToast('Centang file/folder dulu (atau klik ikon ✂️ pada item) untuk memotong.', 'info');
            return;
        }
        setFileClipboard('cut', Array.from(state.selectedItems));
    });
}

if (pasteClipboardBtn) {
    pasteClipboardBtn.addEventListener('click', pasteFileClipboard);
}

if (clearFileClipboardBtn) {
    clearFileClipboardBtn.addEventListener('click', clearFileClipboard);
}

function hideFileContextMenu() {
    if (fileContextMenu) {
        fileContextMenu.classList.add('hidden');
        fileContextMenu.innerHTML = '';
    }
}

function openFileContextMenu(x, y, item = null) {
    if (!fileContextMenu) return;
    hideFileContextMenu();

    const targetPaths = item
        ? (state.selectedItems.has(item.path) && state.selectedItems.size > 1 ? Array.from(state.selectedItems) : [item.path])
        : [];
    const hasPaste = !!(state.fileClipboard && state.fileClipboard.paths.length > 0);

    const actions = [];
    if (item) {
        if (item.isDirectory) {
            actions.push({ label: '📂 Buka Folder', onClick: () => loadDirectory(item.path) });
        } else {
            actions.push({ label: '👁️ Buka / Preview', onClick: () => openPreview(item) });
            actions.push({ label: '⬇️ Download', onClick: () => downloadFile(item.path) });
        }
        actions.push({ divider: true });
        actions.push({
            label: targetPaths.length > 1 ? `📋 Salin (${targetPaths.length} item)` : '📋 Salin',
            kbd: 'Ctrl+C',
            onClick: () => setFileClipboard('copy', targetPaths)
        });
        actions.push({
            label: targetPaths.length > 1 ? `✂️ Potong (${targetPaths.length} item)` : '✂️ Potong',
            kbd: 'Ctrl+X',
            onClick: () => setFileClipboard('cut', targetPaths)
        });
    }

    actions.push({
        label: hasPaste ? `📌 Tempel Di Sini (${state.fileClipboard.paths.length})` : '📌 Tempel Di Sini',
        kbd: 'Ctrl+V',
        disabled: !hasPaste,
        onClick: pasteFileClipboard
    });

    if (item && targetPaths.length === 1) {
        actions.push({ divider: true });
        actions.push({ label: '✏️ Ubah Nama', onClick: () => openRenameModal(item) });
        actions.push({
            label: '🗑️ Hapus',
            danger: true,
            onClick: () => deleteItems([item.path], item.name)
        });
    } else if (item && targetPaths.length > 1) {
        actions.push({ divider: true });
        actions.push({
            label: `🗑️ Hapus (${targetPaths.length} item)`,
            danger: true,
            onClick: () => deleteItems(targetPaths, `${targetPaths.length} item yang dipilih`)
        });
    } else {
        actions.push({ divider: true });
        actions.push({ label: '➕ Folder Baru', onClick: () => newFolderBtn.click() });
        actions.push({ label: '🔄 Refresh', onClick: () => refreshBtn.click() });
    }

    actions.forEach((act) => {
        if (act.divider) {
            const div = document.createElement('div');
            div.className = 'context-menu-divider';
            fileContextMenu.appendChild(div);
            return;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'context-menu-item' + (act.danger ? ' danger' : '');
        if (act.disabled) btn.disabled = true;
        btn.innerHTML = `<span>${act.label}</span>${act.kbd ? `<span class="context-menu-kbd">${act.kbd}</span>` : ''}`;
        btn.addEventListener('click', () => {
            hideFileContextMenu();
            act.onClick();
        });
        fileContextMenu.appendChild(btn);
    });

    fileContextMenu.classList.remove('hidden');
    const rect = fileContextMenu.getBoundingClientRect();
    const posX = Math.min(x, window.innerWidth - rect.width - 8);
    const posY = Math.min(y, window.innerHeight - rect.height - 8);
    fileContextMenu.style.left = `${Math.max(8, posX)}px`;
    fileContextMenu.style.top = `${Math.max(8, posY)}px`;
}

if (dropZone) {
    dropZone.addEventListener('contextmenu', (e) => {
        if (!state.isAuthenticated || state.activeTab !== 'files') return;
        e.preventDefault();
        openFileContextMenu(e.clientX, e.clientY, null);
    });
}

document.addEventListener('click', (e) => {
    if (fileContextMenu && !fileContextMenu.contains(e.target)) {
        hideFileContextMenu();
    }
});

window.addEventListener('keydown', (e) => {
    if (!state.isAuthenticated || state.activeTab !== 'files') return;
    if (e.key === 'Escape') {
        hideFileContextMenu();
        return;
    }
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;

    const k = e.key.toLowerCase();
    if (k === 'c' && state.selectedItems.size > 0) {
        const selText = window.getSelection ? window.getSelection().toString() : '';
        if (!selText) {
            e.preventDefault();
            setFileClipboard('copy', Array.from(state.selectedItems));
        }
    } else if (k === 'x' && state.selectedItems.size > 0) {
        e.preventDefault();
        setFileClipboard('cut', Array.from(state.selectedItems));
    } else if (k === 'v' && state.fileClipboard && state.fileClipboard.paths.length > 0) {
        e.preventDefault();
        pasteFileClipboard();
    }
});

async function deleteItems(paths, label = 'item') {
    if (!confirm(`Apakah Anda yakin ingin menghapus ${label}?`)) return;

    try {
        const endpoint = isClientFileMode() ? appUrl('api/client-files/delete') : appUrl('api/delete');
        const payload = isClientFileMode() ? { pcId: state.fileTargetPcId, paths } : { paths };
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await readJsonResponse(res);
        if (data.status === 'success') {
            showToast(data.message, 'success');
            loadDirectory(state.currentPath);
        } else {
            showToast(data.message, 'error');
        }
    } catch (err) {
        showToast('Gagal menghapus: ' + err.message, 'error');
    }
}

async function uploadFiles(files) {
    if (!files || files.length === 0) return;

    const formData = new FormData();
    let totalBytes = 0;
    for (let i = 0; i < files.length; i++) {
        formData.append('files', files[i]);
        totalBytes += files[i].size || 0;
    }

    const transferId = createClientTransferId();
    const uploadStart = Date.now();
    const targetTitle = isClientFileMode() ? `📤 Mengunggah ke ${state.fileTargetPcName}` : '📤 Mengunggah ke Server';

    renderTransferProgress({
        transferId,
        title: targetTitle,
        status: 'preparing',
        totalFiles: files.length,
        filesDone: 0,
        totalBytes,
        bytesDone: 0,
        percent: 0,
        message: `Mengunggah ${files.length} file...`
    });

    const xhr = new XMLHttpRequest();
    xhr.open('POST', isClientFileMode() ? appUrl('api/client-files/upload') : appUrl('api/upload'));
    xhr.setRequestHeader('x-target-path', encodeURIComponent(state.currentPath));
    if (isClientFileMode()) {
        xhr.setRequestHeader('x-pc-id', state.fileTargetPcId);
        xhr.setRequestHeader('x-transfer-id', transferId);
    }

    xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
            const elapsedSec = Math.max(0.001, (Date.now() - uploadStart) / 1000);
            const speedBps = e.loaded / elapsedSec;
            const etaSeconds = speedBps > 0 ? Math.max(0, (e.total - e.loaded) / speedBps) : null;
            const pct = Math.round((e.loaded / e.total) * 100);
            renderTransferProgress({
                transferId,
                title: targetTitle,
                status: 'running',
                totalFiles: files.length,
                filesDone: 0,
                totalBytes: e.total,
                bytesDone: e.loaded,
                percent: isClientFileMode() ? Math.min(99, pct) : pct,
                speedBps,
                elapsedSeconds: elapsedSec,
                etaSeconds
            });
        }
    };

    xhr.onload = () => {
        const elapsedSec = Math.max(0.001, (Date.now() - uploadStart) / 1000);
        if (xhr.status === 200) {
            renderTransferProgress({
                transferId,
                title: targetTitle,
                status: 'success',
                totalFiles: files.length,
                filesDone: files.length,
                totalBytes,
                bytesDone: totalBytes,
                percent: 100,
                elapsedSeconds: elapsedSec,
                message: `Berhasil mengunggah ${files.length} file!`
            });
            showToast(`Berhasil mengunggah ${files.length} file!`, 'success');
            loadDirectory(state.currentPath);
        } else {
            let errMsg = `Gagal mengunggah file (HTTP ${xhr.status}).`;
            try {
                const parsed = JSON.parse(xhr.responseText);
                if (parsed && parsed.message) errMsg = parsed.message;
            } catch {}
            renderTransferProgress({
                transferId,
                title: targetTitle,
                status: 'error',
                percent: 0,
                elapsedSeconds: elapsedSec,
                message: errMsg
            });
            showToast(errMsg, 'error');
        }
    };

    xhr.onerror = () => {
        const elapsedSec = Math.max(0.001, (Date.now() - uploadStart) / 1000);
        renderTransferProgress({
            transferId,
            title: targetTitle,
            status: 'error',
            percent: 0,
            elapsedSeconds: elapsedSec,
            message: 'Kesalahan jaringan saat mengunggah file.'
        });
        showToast('Kesalahan jaringan saat mengunggah file.', 'error');
    };

    xhr.send(formData);
}

fileUploadInput.addEventListener('change', (e) => {
    uploadFiles(e.target.files);
    e.target.value = '';
});

folderUploadInput.addEventListener('change', (e) => {
    uploadFiles(e.target.files);
    e.target.value = '';
});

let dragCounter = 0;
dropZone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    dropOverlay.classList.remove('hidden');
});

dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) {
        dropOverlay.classList.add('hidden');
        dragCounter = 0;
    }
});

dropZone.addEventListener('dragover', (e) => e.preventDefault());

dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropOverlay.classList.add('hidden');
    dragCounter = 0;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        uploadFiles(e.dataTransfer.files);
    }
});

newFolderBtn.addEventListener('click', () => {
    newFolderNameInput.value = '';
    newFolderModal.classList.remove('hidden');
    newFolderNameInput.focus();
});

closeNewFolderModalBtn.addEventListener('click', () => newFolderModal.classList.add('hidden'));
cancelNewFolderBtn.addEventListener('click', () => newFolderModal.classList.add('hidden'));

confirmNewFolderBtn.addEventListener('click', async () => {
    const folderName = newFolderNameInput.value.trim();
    if (!folderName) {
        showToast('Nama folder tidak boleh kosong.', 'error');
        return;
    }

    try {
        const endpoint = isClientFileMode() ? appUrl('api/client-files/mkdir') : appUrl('api/mkdir');
        const payload = isClientFileMode()
            ? { pcId: state.fileTargetPcId, currentPath: state.currentPath, folderName }
            : { currentPath: state.currentPath, folderName };
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await readJsonResponse(res);
        if (data.status === 'success') {
            newFolderModal.classList.add('hidden');
            showToast(data.message, 'success');
            loadDirectory(state.currentPath);
        } else {
            showToast(data.message, 'error');
        }
    } catch (err) {
        showToast('Gagal membuat folder: ' + err.message, 'error');
    }
});

function openRenameModal(item) {
    renameTargetItem = item;
    renameInput.value = item.name;
    renameModal.classList.remove('hidden');
    renameInput.focus();
}

closeRenameModalBtn.addEventListener('click', () => renameModal.classList.add('hidden'));
cancelRenameBtn.addEventListener('click', () => renameModal.classList.add('hidden'));

confirmRenameBtn.addEventListener('click', async () => {
    const newName = renameInput.value.trim();
    if (!newName || !renameTargetItem) return;

    try {
        const endpoint = isClientFileMode() ? appUrl('api/client-files/rename') : appUrl('api/rename');
        const payload = isClientFileMode()
            ? { pcId: state.fileTargetPcId, oldPath: renameTargetItem.path, newName }
            : { oldPath: renameTargetItem.path, newName };
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await readJsonResponse(res);
        if (data.status === 'success') {
            renameModal.classList.add('hidden');
            showToast(data.message, 'success');
            loadDirectory(state.currentPath);
        } else {
            showToast(data.message, 'error');
        }
    } catch (err) {
        showToast('Gagal mengubah nama: ' + err.message, 'error');
    }
});

async function openPreview(item) {
    const ext = item.extension.toLowerCase();
    const downloadUrl = buildDownloadUrl(item.path, false);
    const previewUrl = buildDownloadUrl(item.path, true);

    previewTitle.innerText = item.name;
    previewIcon.innerText = getFileIcon(item);
    previewDownloadLink.href = downloadUrl;

    if (isTextFile(ext)) {
        try {
            const readUrl = isClientFileMode()
                ? appUrl(`api/client-files/read-text?pcId=${encodeURIComponent(state.fileTargetPcId)}&path=${encodeURIComponent(item.path)}`)
                : appUrl(`api/read-text?path=${encodeURIComponent(item.path)}`);
            const res = await fetch(readUrl);
            const data = await readJsonResponse(res);
            if (data.status === 'success') {
                state.activeEditingFilePath = item.path;
                editorTitle.innerText = `Edit: ${item.name}`;
                editorTextarea.value = data.content;
                editorModal.classList.remove('hidden');
            } else {
                showToast(data.message, 'error');
            }
        } catch (err) {
            showToast('Gagal membuka editor: ' + err.message, 'error');
        }
        return;
    }

    if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.bmp', '.ico'].includes(ext)) {
        previewContent.innerHTML = `<img class="preview-media-img" src="${previewUrl}" alt="${item.name}">`;
        previewModal.classList.remove('hidden');
        return;
    }

    if (['.mp4', '.webm', '.ogg', '.mov'].includes(ext)) {
        previewContent.innerHTML = `<video class="preview-media-video" controls autoplay><source src="${previewUrl}">Browser tidak mendukung video ini.</video>`;
        previewModal.classList.remove('hidden');
        return;
    }

    if (['.mp3', '.wav', '.ogg', '.aac', '.flac', '.m4a'].includes(ext)) {
        previewContent.innerHTML = `<div style="padding: 40px; text-align: center;"><audio class="preview-media-audio" controls autoplay><source src="${previewUrl}">Browser tidak mendukung audio ini.</audio></div>`;
        previewModal.classList.remove('hidden');
        return;
    }

    if (['.pdf'].includes(ext)) {
        previewContent.innerHTML = `<iframe class="preview-iframe" src="${previewUrl}"></iframe>`;
        previewModal.classList.remove('hidden');
        return;
    }

    downloadFile(item.path);
}

closePreviewModalBtn.addEventListener('click', () => {
    previewModal.classList.add('hidden');
    previewContent.innerHTML = '';
});

closeEditorModalBtn.addEventListener('click', () => editorModal.classList.add('hidden'));

saveTextBtn.addEventListener('click', async () => {
    if (!state.activeEditingFilePath) return;
    try {
        const endpoint = isClientFileMode() ? appUrl('api/client-files/save-text') : appUrl('api/save-text');
        const payload = isClientFileMode()
            ? { pcId: state.fileTargetPcId, path: state.activeEditingFilePath, content: editorTextarea.value }
            : { path: state.activeEditingFilePath, content: editorTextarea.value };
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await readJsonResponse(res);
        if (data.status === 'success') {
            showToast('Perubahan file berhasil disimpan! 💾', 'success');
            editorModal.classList.add('hidden');
            loadDirectory(state.currentPath);
        } else {
            showToast(data.message, 'error');
        }
    } catch (err) {
        showToast('Gagal menyimpan file: ' + err.message, 'error');
    }
});

qrModalBtn.addEventListener('click', () => qrModal.classList.remove('hidden'));
closeQrModalBtn.addEventListener('click', () => qrModal.classList.add('hidden'));

[qrModal, previewModal, editorModal, newFolderModal, renameModal, downloadAgentModal, clipboardModal].forEach(modal => {
    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            modal.classList.add('hidden');
            if (modal === previewModal) previewContent.innerHTML = '';
        }
    });
});

upDirBtn.addEventListener('click', () => {
    if (state.parentPath) loadDirectory(state.parentPath);
});

refreshBtn.addEventListener('click', () => {
    loadDirectory(state.currentPath);
    showToast('Memperbarui daftar file...', 'info');
});

editPathBtn.addEventListener('click', () => {
    if (pathInputWrapper.classList.contains('hidden')) {
        pathInputWrapper.classList.remove('hidden');
        breadcrumbList.classList.add('hidden');
        pathDirectInput.focus();
        pathDirectInput.select();
    } else {
        pathInputWrapper.classList.add('hidden');
        breadcrumbList.classList.remove('hidden');
    }
});

pathDirectInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        const enteredPath = pathDirectInput.value.trim();
        if (enteredPath) {
            loadDirectory(enteredPath);
        }
        pathInputWrapper.classList.add('hidden');
        breadcrumbList.classList.remove('hidden');
    } else if (e.key === 'Escape') {
        pathInputWrapper.classList.add('hidden');
        breadcrumbList.classList.remove('hidden');
    }
});

viewGridBtn.addEventListener('click', () => {
    state.viewMode = 'grid';
    localStorage.setItem('wahid_view_mode', 'grid');
    viewGridBtn.classList.add('active');
    viewListBtn.classList.remove('active');
    renderItems(state.items);
});

viewListBtn.addEventListener('click', () => {
    state.viewMode = 'list';
    localStorage.setItem('wahid_view_mode', 'list');
    viewListBtn.classList.add('active');
    viewGridBtn.classList.remove('active');
    renderItems(state.items);
});

let searchTimeout = null;
searchInput.addEventListener('input', () => {
    const query = searchInput.value.trim();
    if (query) {
        clearSearchBtn.classList.remove('hidden');
    } else {
        clearSearchBtn.classList.add('hidden');
    }

    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(async () => {
        if (!query) {
            renderItems(state.items);
            return;
        }

        try {
            const searchUrl = isClientFileMode()
                ? appUrl(`api/client-files/search?pcId=${encodeURIComponent(state.fileTargetPcId)}&path=${encodeURIComponent(state.currentPath)}&q=${encodeURIComponent(query)}`)
                : appUrl(`api/search?path=${encodeURIComponent(state.currentPath)}&q=${encodeURIComponent(query)}`);
            const res = await fetch(searchUrl);
            const data = await readJsonResponse(res);
            if (data.status === 'success') {
                renderItems(data.items);
                statusLeft.innerText = `Ditemukan ${data.items.length} hasil pencarian untuk "${query}"`;
            }
        } catch (err) {
            showToast('Gagal mencari file: ' + err.message, 'error');
        }
    }, 300);
});

clearSearchBtn.addEventListener('click', () => {
    searchInput.value = '';
    clearSearchBtn.classList.add('hidden');
    renderItems(state.items);
});

themeToggleBtn.addEventListener('click', () => {
    const isDark = document.body.classList.contains('theme-dark');
    if (isDark) {
        document.body.classList.remove('theme-dark');
        document.body.classList.add('theme-light');
        themeToggleBtn.innerText = '☀️';
        localStorage.setItem('wahid_theme', 'light');
    } else {
        document.body.classList.remove('theme-light');
        document.body.classList.add('theme-dark');
        themeToggleBtn.innerText = '🌙';
        localStorage.setItem('wahid_theme', 'dark');
    }
});

if (localStorage.getItem('wahid_theme') === 'light') {
    document.body.classList.remove('theme-dark');
    document.body.classList.add('theme-light');
    themeToggleBtn.innerText = '☀️';
}

if (state.viewMode === 'list') {
    viewListBtn.classList.add('active');
    viewGridBtn.classList.remove('active');
}

window.addEventListener('DOMContentLoaded', initApp);
window.addEventListener('hashchange', () => {
    if (!state.isAuthenticated || isClientFileMode()) return;
    const hashPath = decodeURIComponent(window.location.hash.substring(1));
    if (hashPath && hashPath !== state.currentPath && state.activeTab === 'files') {
        loadDirectory(hashPath);
    }
});
