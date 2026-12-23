using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace WahidRemote
{
    class Program
    {
        #region Win32 API
        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetCursorPos(int x, int y);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool LockWorkStation();

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll", SetLastError = true)]
        public static extern bool BitBlt(IntPtr hObject, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hObjectSource, int nXSrc, int nYSrc, int dwRop);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern int GetSystemMetrics(int nIndex);

        // WindowStation and Desktop Switching for background/service processes
        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr OpenWindowStation(string lpszWinSta, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetProcessWindowStation(IntPtr hWinSta);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr OpenDesktop(string lpszDesktop, int dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetThreadDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("kernel32.dll")]
        public static extern IntPtr GetConsoleWindow();

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        public const int SW_HIDE = 0;
        public const int SW_NORMAL = 1;
        public const int SW_SHOW = 5;
        public const int SW_MINIMIZE = 6;

        private static IntPtr _mainHwnd = IntPtr.Zero;

        private const uint GENERIC_ALL = 0x10000000;
        private const int SM_CXSCREEN = 0;
        private const int SM_CYSCREEN = 1;

        // ROP Codes: SRCCOPY (0x00CC0020) | CAPTUREBLT (0x40000000) for capturing layered & hardware-accelerated windows
        private const int SRCCOPY = 0x00CC0020;
        private const int CAPTUREBLT = 0x40000000;
        private const int ROP_CAPTURE = SRCCOPY | CAPTUREBLT;

        // Mouse flags
        public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        public const uint MOUSEEVENTF_LEFTUP = 0x0004;
        public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        public const uint MOUSEEVENTF_WHEEL = 0x0800;

        // Keyboard flags
        public const uint KEYEVENTF_KEYDOWN = 0x0000;
        public const uint KEYEVENTF_KEYUP = 0x0002;

        // Cursor Win32 API
        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int x;
            public int y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct CURSORINFO
        {
            public int cbSize;
            public int flags;
            public IntPtr hCursor;
            public POINT ptScreenPos;
        }

        public const int CURSOR_SHOWING = 0x00000001;

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool GetCursorInfo(out CURSORINFO pci);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DrawIconEx(IntPtr hdc, int xLeft, int yTop, IntPtr hIcon, int cxWidth, int cyHeight, int istepIfAniCur, IntPtr hbrFlickerFreeDraw, int diFlags);
        #endregion

        private static ClientWebSocket _ws;
        private static readonly SemaphoreSlim _wsSendLock = new SemaphoreSlim(1, 1);
        private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, bool> _abortedTransfers = new System.Collections.Concurrent.ConcurrentDictionary<string, bool>();
        private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, FileStream> _uploadStreams = new System.Collections.Concurrent.ConcurrentDictionary<string, FileStream>();
        private static bool _running = true;
        private static string _serverUrl;
        private static string _pcId;
        private static string _pcName;
        private static string _rawHost = "localhost";
        private static int _rawPort = 7040;

        // Stream settings
        private static string _mode = "idle"; // "idle" (1 fps) or "stream" (30-60 fps)
        private static int _targetFps = 25;
        private static long _jpegQuality = 65L;
        private static float _scale = 1.0f;
        private static bool _isSending = false;

        private static ImageCodecInfo _jpegEncoder;
        private static EncoderParameters _encoderParams;

        public static void EnsureInteractiveDesktop()
        {
            try
            {
                IntPtr hWinsta = OpenWindowStation("WinSta0", false, GENERIC_ALL);
                if (hWinsta != IntPtr.Zero)
                {
                    SetProcessWindowStation(hWinsta);
                }

                IntPtr hDesk = OpenDesktop("default", 0, false, GENERIC_ALL);
                if (hDesk != IntPtr.Zero)
                {
                    SetThreadDesktop(hDesk);
                }
            }
            catch { }
        }

        static void Main(string[] args)
        {
            try
            {
                Console.OutputEncoding = Encoding.UTF8;
            }
            catch { }

            _mainHwnd = GetConsoleWindow();

            // Sembunyikan jendela langsung jika dijalankan via Windows Startup / silent mode
            bool isSilent = false;
            foreach (string arg in args)
            {
                if (arg.Equals("--silent", StringComparison.OrdinalIgnoreCase) ||
                    arg.Equals("-s", StringComparison.OrdinalIgnoreCase) ||
                    arg.Equals("--background", StringComparison.OrdinalIgnoreCase) ||
                    arg.Equals("-b", StringComparison.OrdinalIgnoreCase))
                {
                    isSilent = true;
                }
            }

            if (isSilent)
            {
                if (_mainHwnd != IntPtr.Zero)
                {
                    ShowWindow(_mainHwnd, SW_HIDE);
                }
            }
            else
            {
                try
                {
                    Console.Title = "Wahid-Remote Agent (Client Service)";
                    if (Console.WindowWidth > 64)
                    {
                        Console.SetWindowSize(64, 15);
                        Console.SetBufferSize(64, 30);
                    }
                    Console.CursorVisible = false;
                    Console.Clear();
                    Console.ForegroundColor = ConsoleColor.Cyan;
                    Console.WriteLine("==============================================================");
                    Console.WriteLine("             WAHID-REMOTE AGENT (CLIENT SERVICE)              ");
                    Console.WriteLine("==============================================================");
                    Console.ResetColor();
                }
                catch { }
            }

            EnsureInteractiveDesktop();

            string host = "localhost";
            int port = 7040;
            bool isSsl = false;

            if (args.Length > 0 && !string.IsNullOrWhiteSpace(args[0]))
            {
                host = args[0].Trim();
                if (host.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) { host = host.Substring(8); isSsl = true; port = 443; }
                else if (host.StartsWith("http://", StringComparison.OrdinalIgnoreCase)) { host = host.Substring(7); port = 80; }
                else if (host.StartsWith("wss://", StringComparison.OrdinalIgnoreCase)) { host = host.Substring(6); isSsl = true; port = 443; }
                else if (host.StartsWith("ws://", StringComparison.OrdinalIgnoreCase)) { host = host.Substring(5); port = 80; }
                if (host.Contains("/")) host = host.Split('/')[0];
                if (host.Contains(":"))
                {
                    string[] parts = host.Split(':');
                    host = parts[0];
                    int.TryParse(parts[1], out port);
                }
            }

            int p;
            if (args.Length > 1 && int.TryParse(args[1], out p))
            {
                port = p;
            }

            if (port == 443) isSsl = true;

            _rawHost = host;
            _rawPort = port;

            _pcName = Environment.MachineName;
            if (args.Length > 2 && !string.IsNullOrWhiteSpace(args[2]) && !args[2].StartsWith("-"))
            {
                _pcName = args[2].Trim();
            }

            _pcId = "pc_" + _pcName.ToLower().Replace(" ", "-") + "_" + Math.Abs(_pcName.GetHashCode() % 10000);
            string scheme = isSsl ? "wss://" : "ws://";
            string portPart = (port == 80 || port == 443) ? "" : (":" + port);
            _serverUrl = scheme + host + portPart + "/ws/agent";

            InitJpegEncoder();

            int screenW = GetSystemMetrics(SM_CXSCREEN);
            int screenH = GetSystemMetrics(SM_CYSCREEN);
            if (screenW <= 0) screenW = Screen.PrimaryScreen.Bounds.Width;
            if (screenH <= 0) screenH = Screen.PrimaryScreen.Bounds.Height;

            if (!isSilent)
            {
                try
                {
                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write(" [");
                    Console.ForegroundColor = ConsoleColor.Cyan;     Console.Write("+");
                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write("] ");
                    Console.ForegroundColor = ConsoleColor.Gray;     Console.Write("Nama Komputer  : ");
                    Console.ForegroundColor = ConsoleColor.White;    Console.WriteLine(_pcName);

                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write(" [");
                    Console.ForegroundColor = ConsoleColor.Cyan;     Console.Write("+");
                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write("] ");
                    Console.ForegroundColor = ConsoleColor.Gray;     Console.Write("ID Perangkat   : ");
                    Console.ForegroundColor = ConsoleColor.Yellow;   Console.WriteLine(_pcId);

                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write(" [");
                    Console.ForegroundColor = ConsoleColor.Cyan;     Console.Write("+");
                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write("] ");
                    Console.ForegroundColor = ConsoleColor.Gray;     Console.Write("Hub Server     : ");
                    Console.ForegroundColor = ConsoleColor.Cyan;     Console.WriteLine(_serverUrl);

                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write(" [");
                    Console.ForegroundColor = ConsoleColor.Cyan;     Console.Write("+");
                    Console.ForegroundColor = ConsoleColor.DarkGray; Console.Write("] ");
                    Console.ForegroundColor = ConsoleColor.Gray;     Console.Write("Resolusi Layar : ");
                    Console.ForegroundColor = ConsoleColor.White;    Console.WriteLine(screenW + " x " + screenH);

                    Console.ForegroundColor = ConsoleColor.DarkCyan;
                    Console.WriteLine("--------------------------------------------------------------");
                    Console.ResetColor();

                    Console.ForegroundColor = ConsoleColor.Yellow;
                    Console.WriteLine(" [*] Menghubungkan ke Master Hub server...");
                    Console.ResetColor();
                }
                catch { }
            }

            // Start background capture & streaming thread
            Thread captureThread = new Thread(CaptureLoop);
            captureThread.IsBackground = true;
            captureThread.Priority = ThreadPriority.AboveNormal;
            captureThread.Start();

            // Main connection & message loop with auto-reconnect
            while (_running)
            {
                try
                {
                    RunAgentAsync().GetAwaiter().GetResult();
                }
                catch (Exception ex)
                {
                    Console.ForegroundColor = ConsoleColor.Yellow;
                    Console.WriteLine(" [" + DateTime.Now.ToString("HH:mm:ss") + "] [!] Koneksi terputus: " + ex.Message);
                    Console.WriteLine(" [*] Mencoba menghubungkan kembali dalam 3 detik...");
                    Console.ResetColor();
                }

                Thread.Sleep(3000);
            }
        }

        private static void InitJpegEncoder()
        {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            foreach (ImageCodecInfo codec in codecs)
            {
                if (codec.FormatID == ImageFormat.Jpeg.Guid)
                {
                    _jpegEncoder = codec;
                    break;
                }
            }

            _encoderParams = new EncoderParameters(1);
            _encoderParams.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, _jpegQuality);
        }

        private static void SetJpegQuality(long quality)
        {
            if (quality < 10) quality = 10;
            if (quality > 95) quality = 95;
            _jpegQuality = quality;
            _encoderParams.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, _jpegQuality);
        }

        private static string GetLocalIPAddress()
        {
            try
            {
                using (Socket socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, 0))
                {
                    socket.Connect("8.8.8.8", 65530);
                    IPEndPoint endPoint = socket.LocalEndPoint as IPEndPoint;
                    return endPoint.Address.ToString();
                }
            }
            catch
            {
                return "127.0.0.1";
            }
        }

        private static async Task RunAgentAsync()
        {
            using (_ws = new ClientWebSocket())
            {
                _ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(10);
                Uri uri = new Uri(_serverUrl);
                await _ws.ConnectAsync(uri, CancellationToken.None);

                try
                {
                    Console.ForegroundColor = ConsoleColor.Green;
                    Console.WriteLine(" [" + DateTime.Now.ToString("HH:mm:ss") + "] [OK] Berhasil terhubung ke Master Hub!");
                    Console.ForegroundColor = ConsoleColor.DarkGray;
                    Console.WriteLine(" [i] Jendela disembunyikan otomatis ke background...");
                    Console.ResetColor();
                }
                catch { }

                // Daftarkan otomatis ke Windows Startup (Autoplay saat PC dinyalakan)
                EnableStartup(_rawHost, _rawPort);

                // Sembunyikan jendela terminal otomatis setelah terhubung
                Task.Run(() => {
                    try
                    {
                        Thread.Sleep(1200);
                        IntPtr hWnd = _mainHwnd != IntPtr.Zero ? _mainHwnd : GetConsoleWindow();
                        if (hWnd != IntPtr.Zero)
                        {
                            ShowWindow(hWnd, SW_HIDE);
                        }
                    }
                    catch { }
                });

                // Send registration message
                EnsureInteractiveDesktop();
                int width = GetSystemMetrics(SM_CXSCREEN);
                int height = GetSystemMetrics(SM_CYSCREEN);
                if (width <= 0) width = Screen.PrimaryScreen.Bounds.Width;
                if (height <= 0) height = Screen.PrimaryScreen.Bounds.Height;

                string localIp = GetLocalIPAddress();
                string osDesc = Environment.OSVersion.VersionString;

                string regJson = "{\"type\":\"register\",\"id\":\"" + EscapeJson(_pcId) + "\",\"name\":\"" + EscapeJson(_pcName) + "\",\"ip\":\"" + localIp + "\",\"os\":\"" + EscapeJson(osDesc) + "\",\"width\":" + width + ",\"height\":" + height + ",\"fsVersion\":2}";
                await SendWsTextAsync(regJson);

                // Receive loop (supports fragmented messages)
                byte[] buffer = new byte[65536];
                while (_ws.State == WebSocketState.Open)
                {
                    using (MemoryStream msgStream = new MemoryStream())
                    {
                        WebSocketReceiveResult result;
                        do
                        {
                            result = await _ws.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                            if (result.MessageType == WebSocketMessageType.Close)
                            {
                                await _ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "Closing", CancellationToken.None);
                                return;
                            }
                            if (result.Count > 0)
                            {
                                msgStream.Write(buffer, 0, result.Count);
                            }
                        }
                        while (!result.EndOfMessage);

                        byte[] msgBytes = msgStream.ToArray();
                        if (result.MessageType == WebSocketMessageType.Text)
                        {
                            string message = Encoding.UTF8.GetString(msgBytes);
                            HandleIncomingMessage(message);
                        }
                        else if (result.MessageType == WebSocketMessageType.Binary)
                        {
                            HandleIncomingBinaryMessage(msgBytes);
                        }
                    }
                }
            }
        }

        private static void HandleIncomingMessage(string json)
        {
            try
            {
                string type = GetJsonValue(json, "type");
                if (type == "set_mode")
                {
                    string mode = GetJsonValue(json, "mode");
                    if (!string.IsNullOrEmpty(mode)) _mode = mode;

                    string fpsStr = GetJsonValue(json, "fps");
                    int fps;
                    if (int.TryParse(fpsStr, out fps) && fps > 0) _targetFps = Math.Min(60, fps);

                    string qStr = GetJsonValue(json, "quality");
                    long q;
                    if (long.TryParse(qStr, out q) && q > 0) SetJpegQuality(q);

                    string sStr = GetJsonValue(json, "scale");
                    float sc;
                    if (float.TryParse(sStr, out sc) && sc > 0.1f) _scale = sc;
                }
                else if (type == "mouse")
                {
                    HandleMouseEvent(json);
                }
                else if (type == "keyboard")
                {
                    HandleKeyboardEvent(json);
                }
                else if (type == "command")
                {
                    HandleCommandEvent(json);
                }
                else if (type == "clipboard")
                {
                    string text = GetJsonValue(json, "text");
                    if (!string.IsNullOrEmpty(text))
                    {
                        Thread t = new Thread(() => {
                            try { Clipboard.SetText(text); } catch { }
                        });
                        t.SetApartmentState(ApartmentState.STA);
                        t.Start();
                    }
                }
                else if (type == "fs_request")
                {
                    Task.Run(() => HandleFileSystemRequest(json));
                }
                else if (type == "fs_abort")
                {
                    string reqId = GetJsonValue(json, "reqId");
                    if (!string.IsNullOrEmpty(reqId))
                    {
                        _abortedTransfers[reqId] = true;
                        FileStream fs;
                        if (_uploadStreams.TryRemove(reqId, out fs))
                        {
                            try { fs.Dispose(); } catch { }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("Error handling msg: " + ex.Message);
            }
        }

        private static void HandleMouseEvent(string json)
        {
            EnsureInteractiveDesktop();
            string action = GetJsonValue(json, "action");

            int x = 0;
            int y = 0;
            int.TryParse(GetJsonValue(json, "x"), out x);
            int.TryParse(GetJsonValue(json, "y"), out y);

            if (action == "move")
            {
                SetCursorPos(x, y);
            }
            else if (action == "down")
            {
                SetCursorPos(x, y);
                string btn = GetJsonValue(json, "button");
                if (btn == "right") mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0);
                else if (btn == "middle") mouse_event(MOUSEEVENTF_MIDDLEDOWN, 0, 0, 0, 0);
                else mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
            }
            else if (action == "up")
            {
                SetCursorPos(x, y);
                string btn = GetJsonValue(json, "button");
                if (btn == "right") mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0);
                else if (btn == "middle") mouse_event(MOUSEEVENTF_MIDDLEUP, 0, 0, 0, 0);
                else mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
            }
            else if (action == "wheel")
            {
                int delta = 0;
                int.TryParse(GetJsonValue(json, "delta"), out delta);
                if (delta != 0) mouse_event(MOUSEEVENTF_WHEEL, 0, 0, (uint)delta, 0);
            }
        }

        private static void HandleKeyboardEvent(string json)
        {
            EnsureInteractiveDesktop();
            string action = GetJsonValue(json, "action");
            int keyCode = 0;
            int.TryParse(GetJsonValue(json, "keyCode"), out keyCode);

            if (action == "down")
            {
                if (keyCode > 0)
                {
                    keybd_event((byte)keyCode, 0, KEYEVENTF_KEYDOWN, 0);
                }
            }
            else if (action == "up")
            {
                if (keyCode > 0)
                {
                    keybd_event((byte)keyCode, 0, KEYEVENTF_KEYUP, 0);
                }
            }
            else if (action == "text")
            {
                string text = GetJsonValue(json, "text");
                if (!string.IsNullOrEmpty(text))
                {
                    SendKeys.SendWait(text);
                }
            }
        }

        private static void HandleCommandEvent(string json)
        {
            EnsureInteractiveDesktop();
            string cmd = GetJsonValue(json, "cmd");
            if (cmd == "lock")
            {
                LockWorkStation();
            }
            else if (cmd == "taskmgr")
            {
                try { Process.Start("taskmgr"); } catch { }
            }
            else if (cmd == "minimize_all")
            {
                keybd_event(0x5B, 0, KEYEVENTF_KEYDOWN, 0);
                keybd_event(0x44, 0, KEYEVENTF_KEYDOWN, 0);
                keybd_event(0x44, 0, KEYEVENTF_KEYUP, 0);
                keybd_event(0x5B, 0, KEYEVENTF_KEYUP, 0);
            }
            else if (cmd == "restart")
            {
                try { Process.Start("shutdown", "/r /t 2 /c \"Direstart lewat Wahid-Remote\""); } catch { }
            }
            else if (cmd == "shutdown")
            {
                try { Process.Start("shutdown", "/s /t 2 /c \"Dimatikan lewat Wahid-Remote\""); } catch { }
            }
        }

        private static void CaptureLoop()
        {
            // CRITICAL: Switch this background capture thread to the interactive "default" desktop
            EnsureInteractiveDesktop();

            int screenW = GetSystemMetrics(SM_CXSCREEN);
            int screenH = GetSystemMetrics(SM_CYSCREEN);
            if (screenW <= 0) screenW = Screen.PrimaryScreen.Bounds.Width;
            if (screenH <= 0) screenH = Screen.PrimaryScreen.Bounds.Height;

            Bitmap bitmap = new Bitmap(screenW, screenH, PixelFormat.Format24bppRgb);
            Graphics g = Graphics.FromImage(bitmap);
            g.InterpolationMode = InterpolationMode.Low;
            g.PixelOffsetMode = PixelOffsetMode.HighSpeed;

            MemoryStream ms = new MemoryStream(256 * 1024);
            int checkDesktopCounter = 0;

            while (_running)
            {
                try
                {
                    if (_ws == null || _ws.State != WebSocketState.Open || _isSending)
                    {
                        Thread.Sleep(50);
                        continue;
                    }

                    // Periodically ensure we are attached to the interactive desktop
                    if (++checkDesktopCounter > 60)
                    {
                        checkDesktopCounter = 0;
                        EnsureInteractiveDesktop();
                    }

                    int intervalMs = (_mode == "stream") ? (1000 / Math.Max(1, _targetFps)) : 1000;

                    // Reliable screen capture (CopyFromScreen with fallback)
                    bool captured = false;
                    try
                    {
                        g.CopyFromScreen(0, 0, 0, 0, new Size(screenW, screenH), CopyPixelOperation.SourceCopy);
                        captured = true;
                    }
                    catch
                    {
                        EnsureInteractiveDesktop();
                        IntPtr hdcSrc = GetDC(IntPtr.Zero);
                        if (hdcSrc != IntPtr.Zero)
                        {
                            IntPtr hdcDest = g.GetHdc();
                            BitBlt(hdcDest, 0, 0, screenW, screenH, hdcSrc, 0, 0, SRCCOPY);
                            g.ReleaseHdc(hdcDest);
                            ReleaseDC(IntPtr.Zero, hdcSrc);
                            captured = true;
                        }
                    }

                    // Overlay native mouse cursor so remote viewers can see where the mouse is
                    if (captured)
                    {
                        try
                        {
                            CURSORINFO pci;
                            pci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
                            if (GetCursorInfo(out pci))
                            {
                                if (pci.flags == CURSOR_SHOWING && pci.hCursor != IntPtr.Zero)
                                {
                                    IntPtr hdc = g.GetHdc();
                                    DrawIconEx(hdc, pci.ptScreenPos.x, pci.ptScreenPos.y, pci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
                                    g.ReleaseHdc(hdc);
                                }
                            }
                        }
                        catch { }
                    }

                    ms.SetLength(0);
                    int targetW = (int)(screenW * _scale);
                    int targetH = (int)(screenH * _scale);

                    if (_scale < 0.95f && targetW > 0 && targetH > 0)
                    {
                        using (Bitmap scaledBmp = new Bitmap(targetW, targetH, PixelFormat.Format24bppRgb))
                        {
                            using (Graphics gScaled = Graphics.FromImage(scaledBmp))
                            {
                                gScaled.InterpolationMode = InterpolationMode.Bilinear;
                                gScaled.PixelOffsetMode = PixelOffsetMode.HighSpeed;
                                gScaled.DrawImage(bitmap, 0, 0, targetW, targetH);
                            }
                            scaledBmp.Save(ms, _jpegEncoder, _encoderParams);
                        }
                    }
                    else
                    {
                        bitmap.Save(ms, _jpegEncoder, _encoderParams);
                    }

                    byte[] frameBytes = ms.ToArray();

                    if (_ws != null && _ws.State == WebSocketState.Open && !_isSending)
                    {
                        _isSending = true;
                        Task.Run(async () => {
                            try
                            {
                                await SendWsBinaryAsync(frameBytes);
                            }
                            catch { }
                            finally
                            {
                                _isSending = false;
                            }
                        });
                    }

                    Thread.Sleep(intervalMs);
                }
                catch (Exception)
                {
                    _isSending = false;
                    Thread.Sleep(100);
                }
            }

            g.Dispose();
            bitmap.Dispose();
            ms.Dispose();
        }

        private static async Task SendWsTextAsync(string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text);
            await SendWsBinaryOrTextAsync(bytes, WebSocketMessageType.Text);
        }

        private static async Task SendWsBinaryAsync(byte[] bytes)
        {
            await SendWsBinaryOrTextAsync(bytes, WebSocketMessageType.Binary);
        }

        private static async Task SendWsBinaryOrTextAsync(byte[] bytes, WebSocketMessageType msgType)
        {
            if (_ws == null || _ws.State != WebSocketState.Open) return;
            await _wsSendLock.WaitAsync();
            try
            {
                if (_ws != null && _ws.State == WebSocketState.Open)
                {
                    await _ws.SendAsync(new ArraySegment<byte>(bytes), msgType, true, CancellationToken.None);
                }
            }
            finally
            {
                _wsSendLock.Release();
            }
        }

        private static async Task SendFileChunkAsync(string headerJson, byte[] payload, int count)
        {
            byte[] headerBytes = Encoding.UTF8.GetBytes(headerJson);
            byte[] frame = new byte[7 + headerBytes.Length + count];
            // Magic "WFILE"
            frame[0] = 0x57; frame[1] = 0x46; frame[2] = 0x49; frame[3] = 0x4C; frame[4] = 0x45;
            ushort hLen = (ushort)headerBytes.Length;
            frame[5] = (byte)(hLen & 0xFF);
            frame[6] = (byte)((hLen >> 8) & 0xFF);
            Buffer.BlockCopy(headerBytes, 0, frame, 7, headerBytes.Length);
            if (count > 0 && payload != null)
            {
                Buffer.BlockCopy(payload, 0, frame, 7 + headerBytes.Length, count);
            }
            await SendWsBinaryAsync(frame);
        }

        private static void HandleIncomingBinaryMessage(byte[] data)
        {
            try
            {
                if (data == null || data.Length < 7) return;
                if (data[0] != 0x57 || data[1] != 0x46 || data[2] != 0x49 || data[3] != 0x4C || data[4] != 0x45) return;

                int headerLen = data[5] | (data[6] << 8);
                if (7 + headerLen > data.Length) return;

                string headerJson = Encoding.UTF8.GetString(data, 7, headerLen);
                string reqId = GetJsonValue(headerJson, "reqId");
                string op = GetJsonValue(headerJson, "op");
                string path = GetJsonValue(headerJson, "path");
                string eofStr = GetJsonValue(headerJson, "eof");
                string firstStr = GetJsonValue(headerJson, "first");
                bool isEof = eofStr.Equals("true", StringComparison.OrdinalIgnoreCase);
                bool isFirst = firstStr.Equals("true", StringComparison.OrdinalIgnoreCase);
                int payloadOffset = 7 + headerLen;
                int payloadLen = data.Length - payloadOffset;

                if (op == "upload_chunk")
                {
                    try
                    {
                        FileStream fs;
                        if (isFirst || !_uploadStreams.TryGetValue(reqId, out fs))
                        {
                            string dir = Path.GetDirectoryName(path);
                            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
                            {
                                Directory.CreateDirectory(dir);
                            }
                            FileStream oldFs;
                            if (_uploadStreams.TryRemove(reqId, out oldFs))
                            {
                                try { oldFs.Dispose(); } catch { }
                            }
                            fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None);
                            _uploadStreams[reqId] = fs;
                        }

                        if (payloadLen > 0)
                        {
                            fs.Write(data, payloadOffset, payloadLen);
                        }

                        if (isEof)
                        {
                            FileStream doneFs;
                            if (_uploadStreams.TryRemove(reqId, out doneFs))
                            {
                                doneFs.Flush();
                                doneFs.Dispose();
                            }
                            SendFsResponse(reqId, true, "", "{}");
                        }
                    }
                    catch (Exception ex)
                    {
                        FileStream errFs;
                        if (_uploadStreams.TryRemove(reqId, out errFs))
                        {
                            try { errFs.Dispose(); } catch { }
                        }
                        SendFsResponse(reqId, false, ex.Message, "{}");
                    }
                }
            }
            catch { }
        }

        private static void SendFsResponse(string reqId, bool ok, string errorMsg, string extraFieldsJson)
        {
            try
            {
                StringBuilder sb = new StringBuilder();
                sb.Append("{\"type\":\"fs_response\",\"reqId\":\"").Append(EscapeJson(reqId)).Append("\"");
                sb.Append(",\"ok\":").Append(ok ? "true" : "false");
                if (!string.IsNullOrEmpty(errorMsg))
                {
                    sb.Append(",\"error\":\"").Append(EscapeJson(errorMsg)).Append("\"");
                }
                if (!string.IsNullOrEmpty(extraFieldsJson) && extraFieldsJson.Length > 2)
                {
                    string inner = extraFieldsJson.Trim();
                    if (inner.StartsWith("{") && inner.EndsWith("}"))
                    {
                        inner = inner.Substring(1, inner.Length - 2).Trim();
                    }
                    if (!string.IsNullOrEmpty(inner))
                    {
                        sb.Append(",").Append(inner);
                    }
                }
                sb.Append("}");
                SendWsTextAsync(sb.ToString()).GetAwaiter().GetResult();
            }
            catch { }
        }

        private static string BuildFileItemJson(FileSystemInfo fsi)
        {
            bool isDir = (fsi.Attributes & FileAttributes.Directory) != 0;
            long size = 0;
            if (!isDir)
            {
                try { size = ((FileInfo)fsi).Length; } catch { size = 0; }
            }
            string ext = isDir ? "" : Path.GetExtension(fsi.Name).ToLowerInvariant();
            string mtime = "";
            try { mtime = fsi.LastWriteTimeUtc.ToString("o"); } catch { }

            StringBuilder sb = new StringBuilder();
            sb.Append("{\"name\":\"").Append(EscapeJson(fsi.Name)).Append("\"");
            sb.Append(",\"path\":\"").Append(EscapeJson(fsi.FullName)).Append("\"");
            sb.Append(",\"isDirectory\":").Append(isDir ? "true" : "false");
            sb.Append(",\"size\":").Append(size);
            sb.Append(",\"mtime\":\"").Append(EscapeJson(mtime)).Append("\"");
            sb.Append(",\"extension\":\"").Append(EscapeJson(ext)).Append("\"}");
            return sb.ToString();
        }

        private static void HandleFileSystemRequest(string json)
        {
            string reqId = GetJsonValue(json, "reqId");
            string op = GetJsonValue(json, "op");

            try
            {
                if (op == "drives")
                {
                    StringBuilder drivesSb = new StringBuilder("[");
                    bool first = true;
                    foreach (DriveInfo d in DriveInfo.GetDrives())
                    {
                        try
                        {
                            if (!d.IsReady) continue;
                            if (!first) drivesSb.Append(",");
                            first = false;
                            string letter = d.Name.TrimEnd('\\');
                            drivesSb.Append("{\"letter\":\"").Append(EscapeJson(letter)).Append("\",\"path\":\"").Append(EscapeJson(d.Name)).Append("\",\"label\":\"").Append(EscapeJson(d.VolumeLabel)).Append("\"}");
                        }
                        catch { }
                    }
                    drivesSb.Append("]");

                    string userDir = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                    string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                    string docsDir = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
                    string downloadsDir = Path.Combine(userDir, "Downloads");

                    StringBuilder shortcutsSb = new StringBuilder("[");
                    shortcutsSb.Append("{\"name\":\"Desktop\",\"path\":\"").Append(EscapeJson(desktopDir)).Append("\"}");
                    shortcutsSb.Append(",{\"name\":\"Documents\",\"path\":\"").Append(EscapeJson(docsDir)).Append("\"}");
                    if (Directory.Exists(downloadsDir))
                    {
                        shortcutsSb.Append(",{\"name\":\"Downloads\",\"path\":\"").Append(EscapeJson(downloadsDir)).Append("\"}");
                    }
                    shortcutsSb.Append(",{\"name\":\"User\",\"path\":\"").Append(EscapeJson(userDir)).Append("\"}");
                    shortcutsSb.Append("]");

                    string defaultPath = Directory.Exists(desktopDir) ? desktopDir : userDir;
                    string payload = "{\"drives\":" + drivesSb.ToString() + ",\"shortcuts\":" + shortcutsSb.ToString() + ",\"defaultPath\":\"" + EscapeJson(defaultPath) + "\"}";
                    SendFsResponse(reqId, true, "", payload);
                }
                else if (op == "list")
                {
                    string targetPath = GetJsonValue(json, "path");
                    if (string.IsNullOrEmpty(targetPath))
                    {
                        targetPath = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                    }
                    if (!Directory.Exists(targetPath))
                    {
                        SendFsResponse(reqId, false, "Folder tidak ditemukan di PC client: " + targetPath, "{}");
                        return;
                    }

                    DirectoryInfo dirInfo = new DirectoryInfo(targetPath);
                    FileSystemInfo[] entries = dirInfo.GetFileSystemInfos();
                    List<FileSystemInfo> dirs = new List<FileSystemInfo>();
                    List<FileSystemInfo> files = new List<FileSystemInfo>();

                    foreach (FileSystemInfo entry in entries)
                    {
                        try
                        {
                            if ((entry.Attributes & FileAttributes.Directory) != 0) dirs.Add(entry);
                            else files.Add(entry);
                        }
                        catch { }
                    }

                    dirs.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name));
                    files.Sort((a, b) => StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name));

                    StringBuilder itemsSb = new StringBuilder("[");
                    bool first = true;
                    foreach (FileSystemInfo d in dirs)
                    {
                        if (!first) itemsSb.Append(",");
                        first = false;
                        itemsSb.Append(BuildFileItemJson(d));
                    }
                    foreach (FileSystemInfo f in files)
                    {
                        if (!first) itemsSb.Append(",");
                        first = false;
                        itemsSb.Append(BuildFileItemJson(f));
                    }
                    itemsSb.Append("]");

                    DirectoryInfo parent = dirInfo.Parent;
                    string parentPathJson = parent != null ? ("\"" + EscapeJson(parent.FullName) + "\"") : "null";
                    string payload = "{\"currentPath\":\"" + EscapeJson(dirInfo.FullName) + "\",\"parentPath\":" + parentPathJson + ",\"totalItems\":" + (dirs.Count + files.Count) + ",\"items\":" + itemsSb.ToString() + "}";
                    SendFsResponse(reqId, true, "", payload);
                }
                else if (op == "search")
                {
                    string basePath = GetJsonValue(json, "path");
                    string query = GetJsonValue(json, "query").ToLowerInvariant();
                    if (string.IsNullOrEmpty(basePath) || !Directory.Exists(basePath) || string.IsNullOrEmpty(query))
                    {
                        SendFsResponse(reqId, true, "", "{\"items\":[]}");
                        return;
                    }

                    List<string> matched = new List<string>();
                    SearchClientRecursive(new DirectoryInfo(basePath), query, 0, matched, 100);
                    string payload = "{\"items\":[" + string.Join(",", matched.ToArray()) + "]}";
                    SendFsResponse(reqId, true, "", payload);
                }
                else if (op == "read_text")
                {
                    string filePath = GetJsonValue(json, "path");
                    if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath))
                    {
                        SendFsResponse(reqId, false, "File tidak ditemukan di PC client.", "{}");
                        return;
                    }
                    FileInfo fi = new FileInfo(filePath);
                    if (fi.Length > 5 * 1024 * 1024)
                    {
                        SendFsResponse(reqId, false, "File terlalu besar untuk preview teks (>5MB).", "{}");
                        return;
                    }
                    string content = File.ReadAllText(filePath, Encoding.UTF8);
                    SendFsResponse(reqId, true, "", "{\"content\":\"" + EscapeJson(content) + "\"}");
                }
                else if (op == "save_text")
                {
                    string filePath = GetJsonValue(json, "path");
                    string content = GetJsonValue(json, "content");
                    if (string.IsNullOrEmpty(filePath))
                    {
                        SendFsResponse(reqId, false, "Path file wajib diisi.", "{}");
                        return;
                    }
                    File.WriteAllText(filePath, content ?? "", Encoding.UTF8);
                    SendFsResponse(reqId, true, "", "{}");
                }
                else if (op == "mkdir")
                {
                    string currentPath = GetJsonValue(json, "currentPath");
                    string folderName = GetJsonValue(json, "folderName");
                    string newDir = Path.Combine(currentPath, folderName);
                    if (Directory.Exists(newDir))
                    {
                        SendFsResponse(reqId, false, "Folder sudah ada.", "{}");
                        return;
                    }
                    Directory.CreateDirectory(newDir);
                    SendFsResponse(reqId, true, "", "{}");
                }
                else if (op == "rename")
                {
                    string oldPath = GetJsonValue(json, "oldPath");
                    string newName = GetJsonValue(json, "newName");
                    string parent = Path.GetDirectoryName(oldPath);
                    string newPath = Path.Combine(parent, newName);
                    if (Directory.Exists(oldPath)) Directory.Move(oldPath, newPath);
                    else if (File.Exists(oldPath)) File.Move(oldPath, newPath);
                    else { SendFsResponse(reqId, false, "Item asal tidak ditemukan.", "{}"); return; }
                    SendFsResponse(reqId, true, "", "{}");
                }
                else if (op == "delete")
                {
                    string targetPath = GetJsonValue(json, "path");
                    if (Directory.Exists(targetPath)) Directory.Delete(targetPath, true);
                    else if (File.Exists(targetPath)) File.Delete(targetPath);
                    SendFsResponse(reqId, true, "", "{}");
                }
                else if (op == "copy" || op == "move")
                {
                    string sourcePath = GetJsonValue(json, "sourcePath");
                    string destDir = GetJsonValue(json, "destDir");
                    bool isMove = (op == "move");

                    if (string.IsNullOrEmpty(sourcePath) || string.IsNullOrEmpty(destDir))
                    {
                        SendFsResponse(reqId, false, "Path asal dan folder tujuan wajib diisi.", "{}");
                        return;
                    }
                    if (!Directory.Exists(destDir))
                    {
                        SendFsResponse(reqId, false, "Folder tujuan tidak ditemukan di PC client.", "{}");
                        return;
                    }

                    bool isDir = Directory.Exists(sourcePath);
                    bool isFile = !isDir && File.Exists(sourcePath);
                    if (!isDir && !isFile)
                    {
                        SendFsResponse(reqId, false, "File/folder asal tidak ditemukan di PC client.", "{}");
                        return;
                    }

                    string normSrc = Path.GetFullPath(sourcePath);
                    string rootSrc = Path.GetPathRoot(normSrc);
                    if (!normSrc.Equals(rootSrc, StringComparison.OrdinalIgnoreCase)) normSrc = normSrc.TrimEnd('\\');

                    string normDestDir = Path.GetFullPath(destDir);
                    string rootDest = Path.GetPathRoot(normDestDir);
                    if (!normDestDir.Equals(rootDest, StringComparison.OrdinalIgnoreCase)) normDestDir = normDestDir.TrimEnd('\\');

                    string normSrcSlash = normSrc.EndsWith("\\") ? normSrc : normSrc + "\\";
                    string normDestSlash = normDestDir.EndsWith("\\") ? normDestDir : normDestDir + "\\";
                    if (isDir && normDestSlash.StartsWith(normSrcSlash, StringComparison.OrdinalIgnoreCase))
                    {
                        SendFsResponse(reqId, false, "Tidak bisa menyalin/memindah folder ke dalam dirinya sendiri.", "{}");
                        return;
                    }

                    string srcParentRaw = Path.GetDirectoryName(normSrc) ?? "";
                    string srcParent = string.IsNullOrEmpty(srcParentRaw) ? "" : Path.GetFullPath(srcParentRaw);
                    string srcParentSlash = string.IsNullOrEmpty(srcParent) ? "" : (srcParent.EndsWith("\\") ? srcParent : srcParent + "\\");
                    if (isMove && srcParentSlash.Equals(normDestSlash, StringComparison.OrdinalIgnoreCase))
                    {
                        SendFsResponse(reqId, true, "", "{\"destPath\":\"" + EscapeJson(normSrc) + "\"}");
                        return;
                    }

                    string itemName = Path.GetFileName(normSrc);
                    string destPath = GetUniqueClientDestPath(normDestDir, itemName, isDir);

                    if (isFile)
                    {
                        if (isMove)
                        {
                            try { File.Move(normSrc, destPath); }
                            catch (IOException)
                            {
                                File.Copy(normSrc, destPath, false);
                                File.Delete(normSrc);
                            }
                        }
                        else
                        {
                            File.Copy(normSrc, destPath, false);
                        }
                    }
                    else
                    {
                        if (isMove)
                        {
                            try { Directory.Move(normSrc, destPath); }
                            catch (IOException)
                            {
                                CopyClientDirectoryRecursive(normSrc, destPath);
                                Directory.Delete(normSrc, true);
                            }
                        }
                        else
                        {
                            CopyClientDirectoryRecursive(normSrc, destPath);
                        }
                    }
                    SendFsResponse(reqId, true, "", "{\"destPath\":\"" + EscapeJson(destPath) + "\"}");
                }
                else if (op == "download")
                {
                    string filePath = GetJsonValue(json, "path");
                    if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath))
                    {
                        string errHeader = "{\"reqId\":\"" + EscapeJson(reqId) + "\",\"eof\":true,\"total\":0,\"error\":\"File tidak ditemukan di PC client.\"}";
                        SendFileChunkAsync(errHeader, null, 0).GetAwaiter().GetResult();
                        return;
                    }

                    FileInfo fi = new FileInfo(filePath);
                    long totalSize = fi.Length;
                    byte[] chunkBuf = new byte[256 * 1024];

                    using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                    {
                        if (totalSize == 0)
                        {
                            string emptyHeader = "{\"reqId\":\"" + EscapeJson(reqId) + "\",\"eof\":true,\"total\":0,\"name\":\"" + EscapeJson(fi.Name) + "\"}";
                            SendFileChunkAsync(emptyHeader, null, 0).GetAwaiter().GetResult();
                            return;
                        }

                        long sent = 0;
                        int bytesRead;
                        while ((bytesRead = fs.Read(chunkBuf, 0, chunkBuf.Length)) > 0)
                        {
                            bool aborted;
                            if (_abortedTransfers.TryRemove(reqId, out aborted))
                            {
                                return;
                            }
                            sent += bytesRead;
                            bool isEof = sent >= totalSize;
                            string hdr = "{\"reqId\":\"" + EscapeJson(reqId) + "\",\"eof\":" + (isEof ? "true" : "false") + ",\"total\":" + totalSize + ",\"name\":\"" + EscapeJson(fi.Name) + "\"}";
                            SendFileChunkAsync(hdr, chunkBuf, bytesRead).GetAwaiter().GetResult();
                            Thread.Sleep(1);
                        }
                    }
                    bool dummy;
                    _abortedTransfers.TryRemove(reqId, out dummy);
                }
                else
                {
                    SendFsResponse(reqId, false, "Operasi '" + op + "' belum didukung oleh agent versi ini. Silakan update WahidAgent.", "{}");
                }
            }
            catch (Exception ex)
            {
                if (op == "download")
                {
                    string errHeader = "{\"reqId\":\"" + EscapeJson(reqId) + "\",\"eof\":true,\"total\":0,\"error\":\"" + EscapeJson(ex.Message) + "\"}";
                    try { SendFileChunkAsync(errHeader, null, 0).GetAwaiter().GetResult(); } catch { }
                }
                else
                {
                    SendFsResponse(reqId, false, ex.Message, "{}");
                }
            }
        }

        private static string GetUniqueClientDestPath(string destDir, string itemName, bool isDir)
        {
            string candidate = Path.Combine(destDir, itemName);
            if (!File.Exists(candidate) && !Directory.Exists(candidate)) return candidate;

            string stem = isDir ? itemName : Path.GetFileNameWithoutExtension(itemName);
            string ext = isDir ? "" : Path.GetExtension(itemName);

            candidate = Path.Combine(destDir, stem + " - Copy" + ext);
            if (!File.Exists(candidate) && !Directory.Exists(candidate)) return candidate;

            int counter = 2;
            while (true)
            {
                candidate = Path.Combine(destDir, stem + " - Copy (" + counter + ")" + ext);
                if (!File.Exists(candidate) && !Directory.Exists(candidate)) return candidate;
                counter++;
            }
        }

        private static void CopyClientDirectoryRecursive(string sourceDir, string targetDir)
        {
            Directory.CreateDirectory(targetDir);
            foreach (string file in Directory.GetFiles(sourceDir))
            {
                string destFile = Path.Combine(targetDir, Path.GetFileName(file));
                File.Copy(file, destFile, true);
            }
            foreach (string subDir in Directory.GetDirectories(sourceDir))
            {
                string destSubDir = Path.Combine(targetDir, Path.GetFileName(subDir));
                CopyClientDirectoryRecursive(subDir, destSubDir);
            }
        }

        private static void SearchClientRecursive(DirectoryInfo dir, string query, int depth, List<string> results, int maxResults)
        {
            if (depth > 4 || results.Count >= maxResults) return;
            try
            {
                foreach (FileSystemInfo entry in dir.GetFileSystemInfos())
                {
                    if (results.Count >= maxResults) break;
                    try
                    {
                        if (entry.Name.ToLowerInvariant().Contains(query))
                        {
                            results.Add(BuildFileItemJson(entry));
                        }
                        if ((entry.Attributes & FileAttributes.Directory) != 0)
                        {
                            SearchClientRecursive((DirectoryInfo)entry, query, depth + 1, results, maxResults);
                        }
                    }
                    catch { }
                }
            }
            catch { }
        }

        private static void EnableStartup(string host, int port)
        {
            try
            {
                string exePath = Process.GetCurrentProcess().MainModule.FileName;
                using (Microsoft.Win32.RegistryKey key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (key != null)
                    {
                        string runCmd = "\"" + exePath + "\" " + host + " " + port + " --silent";
                        object existing = key.GetValue("WahidRemoteAgent");
                        if (existing == null || existing.ToString() != runCmd)
                        {
                            key.SetValue("WahidRemoteAgent", runCmd);
                        }
                    }
                }
            }
            catch { }
        }

        #region JSON Helper (Zero-dependency parser for C# 5)
        private static string GetJsonValue(string json, string key)
        {
            if (string.IsNullOrEmpty(json) || string.IsNullOrEmpty(key)) return "";
            string pattern = "\"" + key + "\"";
            int searchIdx = 0;
            int valStart = -1;

            while (searchIdx < json.Length)
            {
                int idx = json.IndexOf(pattern, searchIdx, StringComparison.OrdinalIgnoreCase);
                if (idx == -1) return "";

                int afterKey = idx + pattern.Length;
                while (afterKey < json.Length && (json[afterKey] == ' ' || json[afterKey] == '\t' || json[afterKey] == '\r' || json[afterKey] == '\n')) afterKey++;
                if (afterKey < json.Length && json[afterKey] == ':')
                {
                    valStart = afterKey + 1;
                    break;
                }
                searchIdx = idx + pattern.Length;
            }

            if (valStart == -1) return "";
            while (valStart < json.Length && (json[valStart] == ' ' || json[valStart] == '\t' || json[valStart] == '\r' || json[valStart] == '\n')) valStart++;
            if (valStart >= json.Length) return "";

            if (json[valStart] == '\"')
            {
                StringBuilder sb = new StringBuilder();
                int i = valStart + 1;
                while (i < json.Length)
                {
                    char c = json[i];
                    if (c == '\\' && i + 1 < json.Length)
                    {
                        char next = json[i + 1];
                        if (next == '\"') { sb.Append('\"'); i += 2; continue; }
                        if (next == '\\') { sb.Append('\\'); i += 2; continue; }
                        if (next == '/') { sb.Append('/'); i += 2; continue; }
                        if (next == 'n') { sb.Append('\n'); i += 2; continue; }
                        if (next == 'r') { sb.Append('\r'); i += 2; continue; }
                        if (next == 't') { sb.Append('\t'); i += 2; continue; }
                        if (next == 'b') { sb.Append('\b'); i += 2; continue; }
                        if (next == 'f') { sb.Append('\f'); i += 2; continue; }
                        if (next == 'u' && i + 5 < json.Length)
                        {
                            int code;
                            if (int.TryParse(json.Substring(i + 2, 4), System.Globalization.NumberStyles.HexNumber, null, out code))
                            {
                                sb.Append((char)code);
                                i += 6;
                                continue;
                            }
                        }
                    }
                    else if (c == '\"')
                    {
                        return sb.ToString();
                    }
                    sb.Append(c);
                    i++;
                }
                return sb.ToString();
            }
            else
            {
                int valEnd = valStart;
                while (valEnd < json.Length && json[valEnd] != ',' && json[valEnd] != '}' && json[valEnd] != ']' && json[valEnd] != '\r' && json[valEnd] != '\n')
                {
                    valEnd++;
                }
                return json.Substring(valStart, valEnd - valStart).Trim();
            }
        }

        private static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            StringBuilder sb = new StringBuilder(s.Length + 8);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '\"': sb.Append("\\\""); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        if (c < 32)
                        {
                            sb.Append("\\u").Append(((int)c).ToString("x4"));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            return sb.ToString();
        }
        #endregion
    }
}
