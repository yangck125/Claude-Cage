using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Cage.Windows;

internal sealed record SavedAppearance(
    string Background,
    string? Foreground,
    bool Dark,
    string? MenuBackground,
    string? MenuForeground,
    string? Muted,
    string? Border,
    string? Hover,
    string? Selected,
    string? Danger);

internal sealed class MainWindow : Form
{
    private WebView2 web = new() { Dock = DockStyle.Fill, Visible = false };
    private readonly NativeInput nativeInput;
    private readonly Label message = new() { AutoSize = true, MaximumSize = new Size(720, 0), Text = InterfaceLanguage.Text("正在启动 Cage 工作台…"), Margin = new Padding(12) };
    private readonly FlowLayoutPanel status = new() { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, Padding = new Padding(48), WrapContents = false };
    private readonly Button retry = new() { Text = InterfaceLanguage.Text("重试连接"), AutoSize = true, Visible = false };
    private readonly Button existing = new() { Text = InterfaceLanguage.Text("打开现有环境保存文件"), AutoSize = true, Visible = false };
    private readonly Button complete = new() { Text = InterfaceLanguage.Text("保存后停止环境并完成更新"), AutoSize = true, Visible = false };
    private readonly NotifyIcon tray;
    private readonly Icon? windowIcon;
    private Icon? trayIcon;
    private readonly ToolStripMenuItem completeUpdateTrayItem;
    private readonly AppUpdater updater;
    private int expectedPort;
    private bool controllerNeedsUpdate, allowQuit, bootstrapping, initializing, webFailed, quitProbeInFlight, pickerOpen;
    private bool? lastPublishedVisible, lastPublishedFocused, lastPublishedMaximized;
    private bool completingSmoke;
    // Bridge requests still running on the UI thread, such as refreshSession's "desktop".
    private int nativeRequests;
    private string smokePhase = "starting";
    private readonly CancellationTokenSource lifetime = new();
    private readonly Dictionary<string, (string[] Paths, DateTime Expires)> fileSelections = new();
    private (string TerminalID, string ConnectionID)? pendingNotification;
    // The tray balloon reports clicks without saying which balloon was clicked.
    // Once two targets are outstanding, a click only brings Cage forward.
    private bool pendingNotificationAmbiguous;

    public MainWindow()
    {
        nativeInput = new NativeInput(value => Script("window.dispatchEvent(new CustomEvent('cage-native-input',{detail:" + JsonSerializer.Serialize(value) + "}));"));
        Activated += (_, _) => {
            PublishFocus(true);
            // The page can release the native field while the window is inactive.
            if (ActiveControl == nativeInput && !nativeInput.Visible) web.Focus();
        };
        Deactivate += (_, _) => { PublishFocus(false); Script("window.dispatchEvent(new Event('cage-window-deactivated'));"); };
        AutoScaleMode = AutoScaleMode.Dpi; AutoScaleDimensions = new SizeF(96, 96);
        Text = "Cage";
        chrome = LoadSavedAppearance() ?? WindowChrome.SystemDefault();
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = chrome.Background;
        web.DefaultBackgroundColor = chrome.Background;
        message.ForeColor = chrome.Foreground;
        windowIcon = LoadEmbeddedIcon(SystemInformation.IconSize);
        trayIcon = LoadEmbeddedIcon(SystemInformation.SmallIconSize);
        Icon = windowIcon ?? Icon.ExtractAssociatedIcon(Environment.ProcessPath!) ?? SystemIcons.Application;
        status.Controls.AddRange([message, retry, existing, complete]);
        status.MouseDown += OnStatusSurfaceMouseDown;
        message.MouseDown += OnStatusSurfaceMouseDown;
        Controls.Add(web); Controls.Add(status);
        Controls.Add(nativeInput);
        retry.Click += async (_, _) => {
            if (webFailed || web.CoreWebView2 == null) await Initialize(true); else await Bootstrap();
        };
        existing.Click += async (_, _) => await Bootstrap("--existing");
        complete.Click += async (_, _) => {
            if (ConfirmStop()) await Bootstrap("--complete-update");
        };
        var trayMenu = new TrayMenu();
        AddTrayItem("打开 Cage", TrayIconKind.Open, (_, _) => RestoreWindow());
        AddTrayItem("重新加载界面", TrayIconKind.CheckUpdates, async (_, _) => await ReloadWorkbench());
        AddTrayItem("检查应用更新…", TrayIconKind.CheckUpdates, (_, _) => updater!.Handle("check"));
        completeUpdateTrayItem = (ToolStripMenuItem)AddTrayItem("完成待安装更新…", TrayIconKind.CheckUpdates, async (_, _) => {
            RestoreWindow();
            if (ConfirmStop()) await Bootstrap("--complete-update");
        });
        completeUpdateTrayItem.Visible = false;
        AddTrayItem("关于 Cage", TrayIconKind.About, (_, _) => MessageBox.Show(this,
            $"Cage {AppUpdater.Version}\n" + InterfaceLanguage.Text("本机隔离编码工作区"),
            InterfaceLanguage.Text("关于 Cage")));
        trayMenu.Items.Add(new ToolStripSeparator());
        AddTrayItem("退出 Cage…", TrayIconKind.Quit, async (_, _) => await RequestQuit(), destructive: true);
        trayMenu.Opening += (_, _) => {
            completeUpdateTrayItem.Visible = controllerNeedsUpdate;
            foreach (ToolStripItem item in trayMenu.Items)
                if (item.Tag is TrayItemMetadata meta) item.Text = InterfaceLanguage.Text(meta.SourceKey);
            (chrome ?? WindowChrome.SystemDefault()).ApplyMenu(trayMenu);
        };
        tray = new NotifyIcon { Icon = trayIcon ?? Icon, Text = "Cage", Visible = true, ContextMenuStrip = trayMenu };
        tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) RestoreWindow(); };
        tray.DoubleClick += (_, _) => RestoreWindow();
        tray.BalloonTipClicked += (_, _) => {
            RestoreWindow();
            var target = pendingNotification;
            var ambiguous = pendingNotificationAmbiguous;
            pendingNotification = null;
            pendingNotificationAmbiguous = false;
            if (!ambiguous && target != null && target.Value.TerminalID.Length > 0)
                Script("window.dispatchEvent(new CustomEvent('cage-notification-click',{detail:" + JsonSerializer.Serialize(new { terminal_id = target.Value.TerminalID, connection_id = target.Value.ConnectionID }) + "}));");
        };
        updater = new AppUpdater(PublishUpdate, () => { allowQuit = true; Close(); }, () => _ = Bootstrap(), report: message => _ = Backend.Report(message));
        Shown += async (_, _) => {
            if (Program.SmokeOutput != null) _ = SmokeDeadline();
            await Initialize();
        };
        Resize += (_, _) => { PublishVisibility(); PublishWindowState(); }; VisibleChanged += (_, _) => PublishVisibility();
        FormClosing += (_, e) => {
            SaveWindowPlacement();
            if (!allowQuit && web.Visible && !webFailed && e.CloseReason is not (CloseReason.WindowsShutDown or CloseReason.TaskManagerClosing)) { e.Cancel = true; Hide(); }
        };
        FormClosed += (_, _) => { lifetime.Cancel(); updater.Dispose(); tray.Dispose(); trayMenu.Dispose(); web.Dispose(); windowIcon?.Dispose(); trayIcon?.Dispose(); };
        ToolStripItem AddTrayItem(string source, TrayIconKind icon, EventHandler action, bool destructive = false)
        {
            var item = trayMenu.Items.Add(InterfaceLanguage.Text(source), null, action);
            item.Tag = new TrayItemMetadata(source, icon, destructive);
            return item;
        }
    }

    private WindowChrome? LoadSavedAppearance()
    {
        try
        {
            var saved = JsonSerializer.Deserialize<SavedAppearance>(File.ReadAllText(Path.Combine(Backend.Root, "window-appearance.json")));
            if (saved == null || !WindowChrome.TryParseHexColor(saved.Background, out var bg)) return null;
            var fg = WindowChrome.TryParseHexColor(saved.Foreground, out var parsedFg) ? parsedFg : WindowChrome.ContrastingText(bg);
            hasWorkbenchAppearance = true;
            return WindowChrome.FromAppearance(
                bg, fg, saved.Dark,
                menuBackground: saved.MenuBackground, menuForeground: saved.MenuForeground,
                muted: saved.Muted, border: saved.Border, hover: saved.Hover,
                selected: saved.Selected, danger: saved.Danger);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    private static void SaveAppearance(SavedAppearance appearance)
    {
        try
        {
            Directory.CreateDirectory(Backend.Root);
            File.WriteAllText(Path.Combine(Backend.Root, "window-appearance.json"), JsonSerializer.Serialize(appearance));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        WindowPlacement? saved = null;
        try { saved = JsonSerializer.Deserialize<WindowPlacement>(File.ReadAllText(Path.Combine(Backend.Root, "window-placement.json"))); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { }
        var targetScreen = saved is { Width: > 0, Height: > 0 }
            ? Screen.FromRectangle(new Rectangle(saved.X, saved.Y, saved.Width, saved.Height))
            : Screen.FromHandle(Handle);
        var work = targetScreen.WorkingArea;
        MinimumSize = WindowLayout.Minimum(work, DeviceDpi);
        StartPosition = FormStartPosition.Manual;
        Bounds = WindowLayout.Bounds(work, DeviceDpi, saved);
        if (saved?.Maximized == true) WindowState = FormWindowState.Maximized;
    }

    protected override void OnDpiChanged(DpiChangedEventArgs e)
    {
        base.OnDpiChanged(e);
        MinimumSize = WindowLayout.Minimum(Screen.FromHandle(Handle).WorkingArea, e.DeviceDpiNew);
        var smallPx = Math.Max(16, (int)Math.Round(16.0 * e.DeviceDpiNew / 96.0));
        var refreshedTray = LoadEmbeddedIcon(new Size(smallPx, smallPx));
        if (refreshedTray != null)
        {
            var previous = trayIcon;
            trayIcon = refreshedTray;
            tray.Icon = refreshedTray;
            previous?.Dispose();
        }
    }

    private static Icon? LoadEmbeddedIcon(Size desiredSize)
    {
        try
        {
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Cage.AppIcon.ico");
            if (stream == null) return null;
            return new Icon(stream, desiredSize);
        }
        catch (Exception error) when (error is ArgumentException or IOException or InvalidOperationException)
        {
            return null;
        }
    }

    private void OnStatusSurfaceMouseDown(object? sender, MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) return;
        if (e.Clicks == 2) ToggleMaximize();
        else BeginNonClientHit(HtCaption);
    }

    private const int WmNcCalcSize = 0x0083;
    private const int WmNcHitTest = 0x0084;
    private const int WmNcLButtonDown = 0x00A1;
    private const int WmSysCommand = 0x0112;
    private const int HtClient = 1;
    private const int HtCaption = 2;
    private const int HtTop = 12;
    private const int HtTopLeft = 13;
    private const int HtTopRight = 14;
    private const int SmCxSizeFrame = 32;
    private const int SmCySizeFrame = 33;
    private const int SmCxPaddedBorder = 92;
    private const uint SwpNoSize = 0x0001;
    private const uint SwpNoMove = 0x0002;
    private const uint SwpNoZOrder = 0x0004;
    private const uint SwpNoActivate = 0x0010;
    private const uint SwpFrameChanged = 0x0020;
    private const uint TpmReturnCmd = 0x0100;
    private const uint TpmRightButton = 0x0002;
    private const uint AbmGetState = 0x00000004;
    private const uint AbsAutoHide = 0x0000001;
    private const uint ScRestore = 0xF120;
    private const uint ScMaximize = 0xF030;
    private const uint ScSize = 0xF000;
    private const uint ScMove = 0xF010;
    private const uint MfByCommand = 0x00000000;
    private const uint MfEnabled = 0x00000000;
    private const uint MfGrayed = 0x00000001;

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct AppBarData
    {
        public int cbSize;
        public IntPtr hWnd;
        public uint uCallbackMessage;
        public uint uEdge;
        public NativeRect rc;
        public IntPtr lParam;
    }

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetricsForDpi(int nIndex, uint dpi);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    private static extern IntPtr GetSystemMenu(IntPtr hWnd, bool revert);

    [DllImport("user32.dll")]
    private static extern bool EnableMenuItem(IntPtr hMenu, uint uIDEnableItem, uint uEnable);

    [DllImport("user32.dll")]
    private static extern uint TrackPopupMenu(IntPtr hMenu, uint uFlags, int x, int y, int nReserved, IntPtr hWnd, IntPtr prcRect);

    [DllImport("shell32.dll")]
    private static extern IntPtr SHAppBarMessage(uint dwMessage, ref AppBarData pData);

    private (int X, int Y) FrameThickness()
    {
        var dpi = (uint)(DeviceDpi > 0 ? DeviceDpi : 96);
        var padded = GetSystemMetricsForDpi(SmCxPaddedBorder, dpi);
        return (GetSystemMetricsForDpi(SmCxSizeFrame, dpi) + padded,
                GetSystemMetricsForDpi(SmCySizeFrame, dpi) + padded);
    }

    private static bool IsTaskbarAutoHidden()
    {
        var data = new AppBarData { cbSize = Marshal.SizeOf<AppBarData>() };
        return ((uint)SHAppBarMessage(AbmGetState, ref data) & AbsAutoHide) != 0;
    }

    private void BeginNonClientHit(int hitTest)
    {
        if (IsDisposed || !IsHandleCreated) return;
        ReleaseCapture();
        SendMessage(Handle, WmNcLButtonDown, (IntPtr)hitTest, IntPtr.Zero);
    }

    private void ToggleMaximize()
    {
        if (IsDisposed) return;
        WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
    }

    private void ShowSystemMenuAtCursor()
    {
        if (IsDisposed || !IsHandleCreated) return;
        var menu = GetSystemMenu(Handle, false);
        if (menu == IntPtr.Zero) return;
        var maximized = WindowState == FormWindowState.Maximized;
        EnableMenuItem(menu, ScRestore, MfByCommand | (maximized ? MfEnabled : MfGrayed));
        EnableMenuItem(menu, ScMaximize, MfByCommand | (maximized ? MfGrayed : MfEnabled));
        EnableMenuItem(menu, ScSize, MfByCommand | (maximized ? MfGrayed : MfEnabled));
        EnableMenuItem(menu, ScMove, MfByCommand | (maximized ? MfGrayed : MfEnabled));
        var pos = Cursor.Position;
        var command = TrackPopupMenu(menu, TpmReturnCmd | TpmRightButton, pos.X, pos.Y, 0, Handle, IntPtr.Zero);
        if (command != 0) PostMessage(Handle, WmSysCommand, (IntPtr)command, IntPtr.Zero);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WmNcCalcSize && m.WParam != IntPtr.Zero && IsHandleCreated)
        {
            var rect = Marshal.PtrToStructure<NativeRect>(m.LParam);
            var (frameX, frameY) = FrameThickness();
            rect.Left += frameX;
            rect.Right -= frameX;
            rect.Bottom -= frameY;
            if (IsZoomed(Handle))
            {
                rect.Top += frameY;
                if (IsTaskbarAutoHidden()) rect.Bottom -= 1;
            }
            Marshal.StructureToPtr(rect, m.LParam, false);
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WmNcHitTest)
        {
            base.WndProc(ref m);
            if ((int)m.Result == HtClient && !IsZoomed(Handle))
            {
                var lParam = m.LParam.ToInt64();
                var screen = new Point(unchecked((short)(lParam & 0xFFFF)), unchecked((short)((lParam >> 16) & 0xFFFF)));
                var pt = PointToClient(screen);
                var edge = Math.Max(5, (int)Math.Round(6.0 * (DeviceDpi > 0 ? DeviceDpi : 96) / 96.0));
                if (pt.Y <= edge)
                {
                    if (pt.X <= edge) m.Result = (IntPtr)HtTopLeft;
                    else if (pt.X >= ClientSize.Width - edge) m.Result = (IntPtr)HtTopRight;
                    else m.Result = (IntPtr)HtTop;
                }
            }
            return;
        }
        base.WndProc(ref m);
    }

    private void SaveWindowPlacement()
    {
        var bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        if (bounds.Width <= 0 || bounds.Height <= 0) return;
        try
        {
            Directory.CreateDirectory(Backend.Root);
            File.WriteAllText(Path.Combine(Backend.Root, "window-placement.json"),
                JsonSerializer.Serialize(new WindowPlacement(bounds.X, bounds.Y, bounds.Width, bounds.Height, DeviceDpi,
                    WindowState == FormWindowState.Maximized)));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        // Workbench shortcuts stay in JavaScript so terminal/browser/desktop focus rules apply.
        if (keyData == (Keys.Control | Keys.Q))
        {
            _ = RequestQuit();
            return true;
        }
        return base.ProcessCmdKey(ref msg, keyData);
    }

    private WindowChrome? chrome;
    private bool hasWorkbenchAppearance;

    private void ApplyWindowChrome()
    {
        if (IsHandleCreated)
            chrome?.Apply(Handle, MainMenuStrip);
        if (tray?.ContextMenuStrip != null)
            chrome?.ApplyMenu(tray.ContextMenuStrip);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyWindowChrome();
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, SwpFrameChanged | SwpNoMove | SwpNoSize | SwpNoZOrder | SwpNoActivate);
    }

    protected override void OnSystemColorsChanged(EventArgs e)
    {
        base.OnSystemColorsChanged(e);
        if (!hasWorkbenchAppearance)
        {
            chrome = WindowChrome.SystemDefault();
            BackColor = chrome.Background;
            message.ForeColor = chrome.Foreground;
        }
        ApplyWindowChrome();
    }

    private bool ConfirmStop() => MessageBox.Show(this,
        InterfaceLanguage.Text("请先保存编辑器中的文件并结束正在运行的工作。继续后 Cage 会停止环境、安装已验证的更新并重新启动。"),
        InterfaceLanguage.Text("保存并停止环境后安装重启"), MessageBoxButtons.OKCancel, MessageBoxIcon.Information) == DialogResult.OK;

    public void RestoreWindow() { Show(); if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal; Activate(); PublishVisibility(); }
    // Closes this window for a launch on another Win32 desktop, where this one
    // cannot be shown. The control service and the environment keep running;
    // an installation in progress keeps its window.
    public void HandOver() { if (bootstrapping) return; allowQuit = true; Close(); }
    private async Task ReloadWorkbench()
    {
        RestoreWindow();
        if (initializing || bootstrapping) return;
        _ = Backend.Report("Reloading workbench WebView");
        if (controllerNeedsUpdate) await Initialize(true, "--existing");
        else await Initialize(true);
    }
    private async Task RequestQuit()
    {
        RestoreWindow();
        if (!web.Visible || web.IsDisposed || web.CoreWebView2 == null || webFailed)
        {
            allowQuit = true; Close(); return;
        }
        if (quitProbeInFlight) return;
        quitProbeInFlight = true;
        var probedWeb = web;
        try
        {
            var probe = probedWeb.ExecuteScriptAsync("typeof window.cageNativeAction === 'function' ? (window.cageNativeAction('quit'), true) : false");
            _ = probe.ContinueWith(static t => _ = t.Exception, TaskContinuationOptions.OnlyOnFaulted);
            var completed = await Task.WhenAny(probe, Task.Delay(TimeSpan.FromMilliseconds(1500), lifetime.Token));
            if (allowQuit || IsDisposed || !ReferenceEquals(web, probedWeb)) return;
            if (completed == probe)
            {
                var result = await probe;
                if (result == "true") return;
                _ = Backend.Report("Workbench quit handoff returned " + result + "; closing desktop window");
            }
            else
            {
                _ = Backend.Report("Workbench did not respond to quit request within 1.5s; closing desktop window");
            }
        }
        catch (Exception error) when (error is InvalidOperationException or System.Runtime.InteropServices.COMException or OperationCanceledException)
        {
            if (allowQuit || IsDisposed || !ReferenceEquals(web, probedWeb)) return;
            _ = Backend.Report("Workbench quit handoff failed: " + error.Message);
        }
        finally { quitProbeInFlight = false; }
        allowQuit = true;
        Close();
    }
    private void Action(string name) => Script("window.cageNativeAction?.(" + JsonSerializer.Serialize(name) + ")");
    private void PublishFocus(bool focused, bool force = false)
    {
        if (!force && lastPublishedFocused == focused) return;
        lastPublishedFocused = focused;
        Script($"window.cageWindowFocused = {(focused ? "true" : "false")}; window.dispatchEvent(new Event('cage-window-focus'));");
    }
    private void PublishVisibility(bool force = false)
    {
        var visible = Visible && WindowState != FormWindowState.Minimized;
        if (force || lastPublishedVisible != visible)
        {
            lastPublishedVisible = visible;
            Script($"window.cageWindowVisible = {(visible ? "true" : "false")}; window.dispatchEvent(new Event('cage-window-visibility'));");
        }
        PublishFocus(visible && Form.ActiveForm == this, force);
    }

    private void PublishWindowState(bool force = false)
    {
        var maximized = WindowState == FormWindowState.Maximized;
        if (!force && lastPublishedMaximized == maximized) return;
        lastPublishedMaximized = maximized;
        Script($"window.cageWindowMaximized = {(maximized ? "true" : "false")}; window.dispatchEvent(new Event('cage-window-state'));");
    }
    internal Task<int> RunCLIUpdate(Stream stream, UpdateClients clients, CancellationToken lifetime) =>
        InvokeAsync<int>(async token => await updater.RunCLI(stream, stream, clients, token), lifetime);

    private void PublishUpdate(Dictionary<string, object?> state) {
        if (state.TryGetValue("phase", out var phase) && phase as string == "failed") _ = Backend.Report("App update failed: " + state.GetValueOrDefault("message"));
        Script("window.dispatchEvent(new CustomEvent('cage-app-update',{detail:" + JsonSerializer.Serialize(state) + "}));");
    }
    private async void Script(string script)
    {
        if (web.IsDisposed || web.CoreWebView2 == null || IsDisposed) return;
        try { await web.ExecuteScriptAsync(script); }
        catch (InvalidOperationException) { }
        catch (System.Runtime.InteropServices.COMException) { }
    }

    // One reply path for the success post and the catch. WebMessageReply drops
    // the message unless !IsDisposed, !web.IsDisposed, and CoreWebView2 != null:
    // a reload leaves the replacement control undisposed with a null core.
    private void PostWebMessage(object payload) =>
        WebMessageReply.Post(web, IsDisposed, JsonSerializer.Serialize(payload));

    private void Error(string text)
    {
        _ = Backend.Report(text);
        DisplayError(text);
    }

    private void DisplayError(string text)
    {
        message.Text = text; status.Show(); status.BringToFront(); retry.Show(); web.Hide();
    }

    private async Task Initialize(bool recreate = false, params string[] bootstrapOptions)
    {
        if (initializing) return;
        initializing = true;
        smokePhase = "initializing_webview";
        retry.Enabled = false;
        try
        {
            if (recreate)
            {
                message.Text = InterfaceLanguage.Text("正在启动 Cage 工作台…");
                status.Show(); status.BringToFront();
                retry.Hide(); existing.Hide(); complete.Hide();
                Controls.Remove(web); web.Dispose();
                web = new WebView2 { Dock = DockStyle.Fill, Visible = false, DefaultBackgroundColor = (chrome ?? WindowChrome.SystemDefault()).Background };
                Controls.Add(web); status.BringToFront();
            }
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Backend.Root, "webview2"));
            await web.EnsureCoreWebView2Async(environment);
            web.DefaultBackgroundColor = (chrome ?? WindowChrome.SystemDefault()).Background;
            smokePhase = "webview_initialized";
            var core = web.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false; core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false; core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsPinchZoomEnabled = false; core.Settings.IsSwipeNavigationEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false; core.Settings.IsGeneralAutofillEnabled = false;
            core.NavigationStarting += (_, e) => { if (!UpdatePolicy.IsWorkbench(e.Uri, expectedPort)) e.Cancel = true; };
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.PermissionRequested += (_, e) => {
                e.State = e.PermissionKind == CoreWebView2PermissionKind.Microphone &&
                    UpdatePolicy.AllowMicrophonePermission(e.Uri, expectedPort)
                    ? CoreWebView2PermissionState.Allow
                    : CoreWebView2PermissionState.Deny;
            };
            core.WebMessageReceived += Receive;
            core.ProcessFailed += (_, e) => {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited
                    or CoreWebView2ProcessFailedKind.RenderProcessExited
                    or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                {
                    webFailed = true;
                    Error(InterfaceLanguage.Text("工作台显示进程已退出。后台任务保留，可重试连接。"));
                }
            };
            core.NavigationCompleted += (_, e) => {
                if (!e.IsSuccess) {
                    if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                    Error(e.WebErrorStatus.ToString() switch {
                        "Timeout" => InterfaceLanguage.Text("打开工作台失败：等待本机后台响应超时。请点击“重试连接”；仍失败时请保留此错误提示并反馈给维护者。后台任务不会因此自动结束。"),
                        "CannotConnect" => InterfaceLanguage.Text("打开工作台失败：本机后台没有接受连接，可能尚未启动或已经退出。请点击“重试连接”；仍失败时请保留此错误提示并反馈给维护者。后台任务不会因此自动结束。"),
                        "ConnectionAborted" or "ConnectionReset" => InterfaceLanguage.Text("打开工作台失败：本机工作台连接在加载完成前中断。请点击“重试连接”；仍失败时请保留此错误提示并反馈给维护者。后台任务不会因此自动结束。"),
                        _ => InterfaceLanguage.Format("打开工作台失败：内置网页组件未能加载本机工作台（错误代码 {0}）。请点击“重试连接”；仍失败时请保留此错误提示并反馈给维护者。后台任务不会因此自动结束。", e.WebErrorStatus.ToString()),
                    }); return;
                }
                status.Hide(); web.Show(); web.Focus(); PublishVisibility(force: true); PublishWindowState(force: true);
            };
            await core.AddScriptToExecuteOnDocumentCreatedAsync(BridgeScript);
            if (Program.SmokeOutput != null) await core.AddScriptToExecuteOnDocumentCreatedAsync(SmokeDiagnosticsScript);
            webFailed = false;
            await Bootstrap(bootstrapOptions);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            Error(InterfaceLanguage.Text("缺少 Microsoft Edge WebView2 Runtime。请运行 Cage 安装程序安装随附运行时后重试。"));
            webFailed = true;
        }
        catch (Exception error) { webFailed = true; Error(InterfaceLanguage.Format("无法初始化工作台：{0}", error.Message)); }
        finally { initializing = false; retry.Enabled = true; }
    }

    private async Task SmokeDeadline()
    {
        try { await Task.Delay(TimeSpan.FromSeconds(120), lifetime.Token); await CompleteSmoke(false, "工作台未在自检期限内确认就绪"); }
        catch (OperationCanceledException) { }
    }

    private async Task CompleteSmoke(bool nativeBridgeReady = true, string? failure = null)
    {
        if (Program.SmokeOutput == null || completingSmoke) return;
        completingSmoke = true;
        // Navigation hides the status panel but keeps its last text. Report it
        // only while visible, so a recovered error never enters a success report.
        // A hidden window hides every child, so keep the old text there.
        var nativeStatus = status.Visible || !Visible ? message.Text : "";
        JsonElement? page = null;
        var pageURL = web.Source?.GetLeftPart(UriPartial.Path);
        var environment = web.CoreWebView2?.Environment;
        var webviewVersion = environment?.BrowserVersionString;
        using var shutdown = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        shutdown.CancelAfter(TimeSpan.FromSeconds(20));
        var errors = new List<string>();
        int? prepareExit = null;
        string? prepareStatus = null;
        string? prepareMessage = null;
        if (failure != null) errors.Add(failure);
        try
        {
            if (!nativeBridgeReady && web.CoreWebView2 != null)
            {
                try
                {
                    var snapshot = await web.CoreWebView2.ExecuteScriptAsync("({title:document.title,ready:document.readyState,text:(document.body?.innerText||'').slice(0,4096),errors:window.__cageSmokeErrors||[]})");
                    page = JsonDocument.Parse(snapshot).RootElement.Clone();
                    await using var capture = File.Create(Path.ChangeExtension(Program.SmokeOutput, ".png"));
                    await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, capture);
                }
                catch (Exception error) { errors.Add("无法保存工作台画面：" + error.Message); }
            }
            // The page can still refresh its session through the bridge, which runs
            // "desktop" and may start a new connection service while prepare-update
            // retires the old one. New requests are refused once completingSmoke is
            // set; let the ones already running finish first.
            if (nativeBridgeReady) smokePhase = "waiting_native_requests";
            while (nativeRequests > 0) await Task.Delay(50, shutdown.Token);
            var controllers = Backend.CaptureSmokeControllers();
            try
            {
                if (nativeBridgeReady) smokePhase = "stopping_backend";
                var (exit, data) = await Backend.Json(["prepare-update", "--json"], shutdown.Token, TimeSpan.FromSeconds(20));
                prepareExit = exit;
                prepareStatus = data.Text("status") is "prepared" or "stop_required" or "error" ? data.Text("status") : "unexpected";
                // This report is uploaded by CI. Keep the shutdown error but
                // remove URL queries/fragments and bound its size.
                prepareMessage = System.Text.RegularExpressions.Regex.Replace(data.Text("message"), @"[?#][^\s""'<>)]*", "[redacted]");
                if (prepareMessage.Length > 768) prepareMessage = prepareMessage[..768];
                if (exit != 0 || data.Text("status") != "prepared") throw new IOException("自检结束时无法确认后台已停止");
                await Task.WhenAll(controllers.Select(process => process.WaitForExitAsync(shutdown.Token)));
            }
            finally { foreach (var process in controllers) process.Dispose(); }
        }
        catch (Exception error) { errors.Add(error.Message); }
        // WebView2 releases its processes asynchronously after Dispose. Its
        // browser can retain the app's working directory until this event,
        // though the exit event can race with Dispose() or be missed if the
        // browser process already exited. Wait on both the event and the OS
        // process handle so an already-exited browser never fails the smoke run.
        if (environment != null)
        {
            var browserPid = web.CoreWebView2?.BrowserProcessId ?? 0u;
            var exited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            void BrowserExited(object? sender, CoreWebView2BrowserProcessExitedEventArgs args) => exited.TrySetResult();
            environment.BrowserProcessExited += BrowserExited;
            try
            {
                if (nativeBridgeReady && errors.Count == 0) smokePhase = "stopping_browser";
                web.Dispose();
                Process? browserProcess = null;
                if (browserPid != 0)
                {
                    try { browserProcess = Process.GetProcessById((int)browserPid); }
                    catch (ArgumentException) { exited.TrySetResult(); }
                    catch (InvalidOperationException) { exited.TrySetResult(); }
                }
                try
                {
                    if (browserProcess == null)
                    {
                        await exited.Task.WaitAsync(shutdown.Token);
                    }
                    else if (!browserProcess.HasExited)
                    {
                        var completed = await Task.WhenAny(exited.Task, browserProcess.WaitForExitAsync(shutdown.Token)).WaitAsync(shutdown.Token);
                        await completed;
                    }
                }
                finally { browserProcess?.Dispose(); }
            }
            catch (Exception error) { errors.Add("自检浏览器尚未退出：" + error.Message); }
            finally { environment.BrowserProcessExited -= BrowserExited; }
        }
        try
        {
            if (nativeBridgeReady && errors.Count == 0) smokePhase = "completed";
            File.WriteAllText(Program.SmokeOutput, JsonSerializer.Serialize(new {
                success = nativeBridgeReady && errors.Count == 0, nativeBridgeReady, version = AppUpdater.Version,
                phase = smokePhase, nativeStatus, prepareExit, prepareStatus, prepareMessage, errors, page,
                pageURL, webviewVersion,
                windowBounds = Bounds, workingArea = Screen.FromHandle(Handle).WorkingArea, deviceDpi = DeviceDpi,
                nativeMenuBar = MainMenuStrip != null,
            }));
        }
        catch (Exception error) { Error(error.Message); }
        finally { allowQuit = true; BeginInvoke(Close); }
    }

    private async Task Bootstrap(params string[] options)
    {
        if (bootstrapping || web.CoreWebView2 == null || updater.Installing) return;
        bootstrapping = true;
        message.Text = InterfaceLanguage.Text("正在连接 Cage 工作台…"); status.Show(); status.BringToFront();
        retry.Hide(); existing.Hide(); complete.Hide();
        try
        {
            smokePhase = "starting_backend";
            TimeSpan? deadline = options.Contains("--complete-update") ? Backend.UpdateStopDeadline : null;
            var (exit, data) = await Backend.Json(["desktop", "--json", ..options], lifetime.Token, deadline);
            smokePhase = "backend_returned";
            if (exit != 0 || data.Text("status") == "error")
            {
                DisplayError(data.Text("message"));
                return;
            }
            controllerNeedsUpdate = data.Text("status") != "ready";
            if (data.Text("status") == "upgrade_pending")
            {
                message.Text = data.Text("message"); existing.Show(); complete.Show(); return;
            }
            var entry = UpdatePolicy.Entry(data.Text("url")); expectedPort = entry.Port;
            if (Program.SmokeOutput == null && !Backend.ClientOnly && data.Text("status") == "ready" &&
                !options.Contains("--complete-update") && !options.Contains("--existing"))
            {
                if (LoadLastRemoteTarget() is { } savedHost)
                {
                    message.Text = string.IsNullOrWhiteSpace(savedHost.Name)
                        ? InterfaceLanguage.Text("正在连接 Cage 工作台…")
                        : InterfaceLanguage.Text("正在连接 Cage 工作台…") + $" ({savedHost.Name})";
                    await SelectStartupHostAsync(savedHost.HostId, lifetime.Token);
                }
            }
            smokePhase = "loading_workbench";
            Text = controllerNeedsUpdate ? InterfaceLanguage.Text("Cage（更新待完成）") : "Cage";
            web.CoreWebView2.Navigate(entry.AbsoluteUri);
        }
        catch (OperationCanceledException) { if (!lifetime.IsCancellationRequested) Error(InterfaceLanguage.Text("启动工作台失败：等待本机后台响应超时。请点击“重试连接”；仍失败时请保留此提示并反馈给维护者。")); }
        catch (Exception error) {
            var code = error is Backend.DesktopFailure ? error.Message : error.GetType().Name;
            Error(InterfaceLanguage.Format("启动工作台失败：本机后台未返回可识别的原因（错误代码 {0}）。请点击“重试连接”；仍失败时请保留此提示并反馈给维护者。", code));
        }
        finally { bootstrapping = false; }
    }

    private static (string HostId, string Name)? LoadLastRemoteTarget()
    {
        try
        {
            var entryRoot = Path.Combine(Backend.Root, "desktop-entry");
            var lastPath = Path.Combine(entryRoot, "last-target.json");
            if (!File.Exists(lastPath)) return null;
            using var doc = JsonDocument.Parse(File.ReadAllText(lastPath));
            var root = doc.RootElement;
            if (!string.Equals(root.Text("mode"), "remote", StringComparison.Ordinal)) return null;
            var hostId = root.Text("host_id");
            if (!Guid.TryParse(hostId, out _)) return null;
            var hostsPath = Path.Combine(entryRoot, "remote-hosts.json");
            if (!File.Exists(hostsPath)) return null;
            using var hostsDoc = JsonDocument.Parse(File.ReadAllText(hostsPath));
            if (!hostsDoc.RootElement.TryGetProperty("hosts", out var hosts) || hosts.ValueKind != JsonValueKind.Array)
                return null;
            foreach (var item in hosts.EnumerateArray())
            {
                if (string.Equals(item.Text("id"), hostId, StringComparison.OrdinalIgnoreCase))
                    return (hostId, item.Text("name"));
            }
            return null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    private static async Task SelectStartupHostAsync(string hostId, CancellationToken cancellation)
    {
        var context = await Backend.AgentRequestAsync("GET", "/api/client/context", null, cancellation);
        if (context is not { ValueKind: JsonValueKind.Object } ctx) return;
        if (string.Equals(ctx.Text("mode"), "remote", StringComparison.Ordinal)) return;
        if (ctx.TryGetProperty("candidate", out var existingCandidate) && existingCandidate.ValueKind == JsonValueKind.Object) return;
        var generation = ctx.Text("connection_id");
        if (generation.Length == 0) return;

        async Task<string?> PrepareAsync()
        {
            var candidate = await Backend.AgentRequestAsync("POST", "/api/client/candidate",
                new { mode = "remote", host_id = hostId, connection_id = generation }, cancellation);
            var id = candidate?.Text("id") ?? "";
            return id.Length > 0 ? id : null;
        }

        async Task CancelAsync(string id) =>
            await Backend.AgentRequestAsync("POST", "/api/client/cancel",
                new { connection_id = generation, candidate_id = id }, cancellation);

        var candidateId = await PrepareAsync();
        if (candidateId == null) return;

        var retryDelays = new Queue<TimeSpan>([TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(4)]);
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(15);
        try
        {
            while (DateTime.UtcNow < deadline && !cancellation.IsCancellationRequested)
            {
                var state = await Backend.AgentRequestAsync("GET", "/api/client/context", null, cancellation);
                if (state is not { ValueKind: JsonValueKind.Object } current ||
                    !current.TryGetProperty("candidate", out var pending) || pending.ValueKind != JsonValueKind.Object ||
                    !string.Equals(pending.Text("id"), candidateId, StringComparison.Ordinal) ||
                    !pending.TryGetProperty("connection", out var connection) || connection.ValueKind != JsonValueKind.Object)
                    return;

                switch (connection.Text("state"))
                {
                    case "connected":
                        await Backend.AgentRequestAsync("POST", "/api/client/commit",
                            new { connection_id = generation, candidate_id = candidateId, local_action = "keep" }, cancellation);
                        return;
                    case "connecting":
                        await Task.Delay(250, cancellation);
                        break;
                    case "failed":
                        if (string.Equals(connection.Text("error_code"), "ssh_connect_failed", StringComparison.Ordinal) &&
                            retryDelays.Count > 0)
                        {
                            var delay = retryDelays.Dequeue();
                            if (DateTime.UtcNow + delay < deadline)
                            {
                                await Task.Delay(delay, cancellation);
                                await CancelAsync(candidateId);
                                candidateId = await PrepareAsync();
                                if (candidateId == null) return;
                                break;
                            }
                        }
                        await CancelAsync(candidateId);
                        return;
                    default:
                        await CancelAsync(candidateId);
                        return;
                }
            }
            await CancelAsync(candidateId);
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { _ = Backend.Report("Startup SSH selection failed: " + error.Message); }
    }

    private DialogResult ShowPickerDialog(CommonDialog picker)
    {
        if (pickerOpen) throw new InvalidOperationException("已有文件选择窗口打开，请先完成或取消当前操作");
        pickerOpen = true;
        try { return picker.ShowDialog(this); }
        finally { pickerOpen = false; }
    }

    private static void RestrictFileToCurrentUser(string path)
    {
        var user = WindowsIdentity.GetCurrent().User;
        if (user == null) return;
        var fileInfo = new FileInfo(path);
        var security = fileInfo.GetAccessControl();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        foreach (FileSystemAccessRule existing in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            security.RemoveAccessRuleSpecific(existing);
        security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl, AccessControlType.Allow));
        fileInfo.SetAccessControl(security);
    }

    private object RememberFiles(string[] paths)
    {
        if (paths.Length is 0 or > 100) throw new InvalidDataException(InterfaceLanguage.Text("请选择 1 至 100 个文件"));
        foreach (var path in paths)
        {
            if (!Path.IsPathFullyQualified(path) || path.StartsWith(@"\\", StringComparison.Ordinal)) throw new InvalidDataException(InterfaceLanguage.Text("请选择本机文件"));
            var file = new FileInfo(path);
            if (!file.Exists || (file.Attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                throw new InvalidDataException(InterfaceLanguage.Text("请选择普通文件，暂不支持文件夹或链接"));
            if (file.Length > 2L * 1024 * 1024 * 1024) throw new InvalidDataException(InterfaceLanguage.Text("每个文件不能超过 2 GB"));
        }
        var now = DateTime.UtcNow;
        foreach (var key in fileSelections.Where(item => item.Value.Expires <= now).Select(item => item.Key).ToArray()) fileSelections.Remove(key);
        if (fileSelections.Count >= 16) fileSelections.Remove(fileSelections.MinBy(item => item.Value.Expires).Key);
        var selection = Guid.NewGuid().ToString();
        fileSelections[selection] = (paths, now.AddMinutes(10));
        return new { fileSelection = selection, count = paths.Length };
    }

    private async void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        // CoreWebView2.WebMessageReceived is top-document only. Frame messages
        // have a separate CoreWebView2Frame event, which this host never handles.
        if (!UpdatePolicy.IsWorkbench(e.Source, expectedPort)) return;
        string id = "";
        var counted = false;
        try
        {
            var message = e.WebMessageAsJson;
            using var envelope = JsonDocument.Parse(message);
            var body = envelope.RootElement;
            id = body.Text("id");
            if (!Guid.TryParse(id, out _)) return;
            if (completingSmoke)
            {
                PostWebMessage(new { id, error = "自检正在结束，未执行新的原生操作" });
                return;
            }
            nativeRequests++; counted = true;
            // Match the Linux bridge envelope limit. A 20 MiB PNG needs about
            // 27 MiB after Base64 encoding; retain the ID to reply on rejection.
            if (message.Length > 30 * 1024 * 1024) throw new InvalidDataException("请求内容过大，请减少图片或文本内容后重试");
            var request = body.GetProperty("request");
            object? result;
            switch (request.Text("action"))
            {
                case "remoteInput":
                    var accepted = nativeInput.ProcessRequest(request, web, web.ZoomFactor, out var returnedFocus);
                    result = request.TryGetProperty("returnFocus", out var restore) && restore.ValueKind == JsonValueKind.True
                        ? new { returnedFocus = accepted && returnedFocus } : accepted;
                    break;
                case "exportDiagnostics":
                    using (var picker = new SaveFileDialog { Title = InterfaceLanguage.Text("导出诊断包"), Filter = InterfaceLanguage.Text("诊断包 (*.zip)") + "|*.zip", FileName = "cage-diagnostics.zip", DefaultExt = "zip", AddExtension = true })
                    {
                        if (ShowPickerDialog(picker) != DialogResult.OK) { result = new { canceled = true }; break; }
                        var connection = request.Text("connection_id");
                        var exported = await Backend.Json(["diagnostics", "--json", "--connection", string.IsNullOrEmpty(connection) ? "local" : connection, picker.FileName], lifetime.Token, TimeSpan.FromSeconds(60));
                        if (exported.Exit != 0) throw new IOException(exported.Data.Text("message"));
                        result = exported.Data;
                    }
                    break;
                case "workbenchReady":
                    if (controllerNeedsUpdate) throw new IOException("后台版本尚未同步，更新未完成");
                    updater.MarkReady(); result = true; _ = CompleteSmoke(); break;
                case "appUpdate": result = updater.Handle(request.Text("operation")); break;
                case "importTheme":
                    using (var picker = new OpenFileDialog { Filter = InterfaceLanguage.Text("Cage 主题 (*.json)") + "|*.json", Title = InterfaceLanguage.Text("导入主题"), Multiselect = false })
                    {
                        if (ShowPickerDialog(picker) != DialogResult.OK) { result = ""; break; }
                        using var stream = File.OpenRead(picker.FileName);
                        if (stream.Length > 256 * 1024) throw new InvalidDataException("主题文件不能超过 256 KB");
                        using var reader = new StreamReader(stream, new System.Text.UTF8Encoding(false, true));
                        result = reader.ReadToEnd();
                    }
                    break;
                case "saveRecoveryKey":
                {
                    var key = request.Text("key");
                    if (key.Length != 71 || !System.Text.RegularExpressions.Regex.IsMatch(key, "^[A-F0-9]{8}(-[A-F0-9]{8}){7}$")) throw new InvalidDataException("恢复密钥格式无效");
                    using var picker = new SaveFileDialog { Filter = InterfaceLanguage.Text("文本文件 (*.txt)") + "|*.txt", Title = InterfaceLanguage.Text("保存账户恢复密钥"), FileName = "账户恢复密钥.txt", DefaultExt = "txt", AddExtension = true };
                    if (ShowPickerDialog(picker) != DialogResult.OK) { result = false; break; }
                    try
                    {
                        File.WriteAllText(picker.FileName, key + "\n", new System.Text.UTF8Encoding(false));
                        RestrictFileToCurrentUser(picker.FileName);
                        result = true;
                    }
                    catch { throw new IOException("恢复密钥未能保存，请检查保存位置的权限"); }
                    break;
                }
                case "exportTheme":
                    var themeText = request.Text("text");
                    if (System.Text.Encoding.UTF8.GetByteCount(themeText) > 256 * 1024) throw new InvalidDataException("主题文件不能超过 256 KB");
                    var themeDocument = JsonDocument.Parse(themeText).RootElement;
                    if (themeDocument.Text("format") != "cage-theme" || themeDocument.GetProperty("version").GetInt32() != 1) throw new InvalidDataException("主题文件格式无效");
                    using (var picker = new SaveFileDialog { Filter = InterfaceLanguage.Text("Cage 主题 (*.json)") + "|*.json", Title = InterfaceLanguage.Text("导出主题"), FileName = Path.GetFileName(request.Text("filename")), DefaultExt = "json", AddExtension = true })
                    {
                        if (ShowPickerDialog(picker) != DialogResult.OK) { result = false; break; }
                        File.WriteAllText(picker.FileName, themeText, new System.Text.UTF8Encoding(false)); result = true;
                    }
                    break;
                case "shareLocalProject":
                {
                    var connection = request.Text("connection_id");
                    var accessMode = request.Text("mode");
                    if (connection.Length == 0 || accessMode is not ("read" or "write")) throw new InvalidDataException("请在云端工作台重新选择项目");
                    using var picker = new FolderBrowserDialog {
                        Description = InterfaceLanguage.Text(accessMode == "write" ? "云端 Cage 可以读取、修改和删除所选项目中的文件。" : "云端 Cage 可以读取所选项目中的文件。"),
                        UseDescriptionForTitle = true, ShowNewFolderButton = false
                    };
                    if (ShowPickerDialog(picker) != DialogResult.OK) { result = new { canceled = true }; break; }
                    var response = await Backend.Json(["share-project", "--json", "--connection", connection, accessMode, picker.SelectedPath], lifetime.Token, TimeSpan.FromSeconds(90));
                    if (response.Exit != 0) throw new IOException(response.Data.Text("message"));
                    result = response.Data; break;
                }
                case "chooseFolder":
                    using (var picker = new FolderBrowserDialog { Description = InterfaceLanguage.Text(request.Text("purpose") == "environmentStorage" ? "请选择用于保存镜像和虚拟磁盘的空文件夹。" : "仅此文件夹会与 Cage 共享。请选择具体项目。"), UseDescriptionForTitle = true, ShowNewFolderButton = true })
                        result = ShowPickerDialog(picker) == DialogResult.OK ? picker.SelectedPath : "";
                    break;
                case "clipboardRead": result = await SharedClipboard.ReadOnSta(Clipboard.GetText, lifetime.Token); break;
                case "clipboardRevision": result = SharedClipboard.Revision; break;
                case "clipboardSyncCancel": SharedClipboard.Cancel(); result = true; break;
                case "clipboardSyncRead": result = await SharedClipboard.Read(request, lifetime.Token); break;
                case "clipboardSyncWrite": result = await SharedClipboard.Write(request, lifetime.Token); break;
                case "clipboardSyncRelease": result = await SharedClipboard.Release(request, lifetime.Token); break;
                case "desktopFileAction":
                {
                    var fileRequestID = request.Text("id");
                    if (!Guid.TryParse(fileRequestID, out _)) throw new InvalidDataException("文件打开标识无效");
                    var connection = request.Text("connection_id");
                    var response = await Backend.Json(["desktop-file", "--json", "--connection", string.IsNullOrEmpty(connection) ? "local" : connection, fileRequestID], lifetime.Token, TimeSpan.FromMinutes(30));
                    if (response.Exit != 0)
                    {
                        var failure = response.Data.Text("message");
                        throw new IOException(string.IsNullOrWhiteSpace(failure) ? "打开本机文件失败" : failure);
                    }
                    result = response.Data; break;
                }
                case "saveBrowserDownload":
                case "browserDownloadAction":
                {
                    var downloadID = request.Text("id");
                    if (!Guid.TryParse(downloadID, out _)) throw new InvalidDataException("下载标识无效");
                    var operation = request.Text("action") == "saveBrowserDownload" ? "save" : request.Text("operation");
                    if (operation is not ("save" or "open" or "reveal")) throw new InvalidDataException("下载操作无效");
                    var connection = request.Text("connection_id");
                    var arguments = new List<string> { "browser-file", "--json", "--connection", string.IsNullOrEmpty(connection) ? "local" : connection, operation, downloadID };
                    if (operation == "save")
                    {
                        var fileName = Path.GetFileName(request.Text("name"));
                        foreach (var character in Path.GetInvalidFileNameChars()) fileName = fileName.Replace(character, '_');
                        using var picker = new SaveFileDialog { Title = InterfaceLanguage.Text("将下载另存为到本机"), FileName = fileName, OverwritePrompt = true, AddExtension = false };
                        if (ShowPickerDialog(picker) != DialogResult.OK) { result = new { canceled = true }; break; }
                        arguments.Add(picker.FileName);
                    }
                    var response = await Backend.Json(arguments.ToArray(), lifetime.Token, TimeSpan.FromMinutes(30));
                    if (response.Exit != 0) throw new IOException(response.Data.Text("message"));
                    result = response.Data; break;
                }
                case "clipboardReadContent":
                    var selection = await SharedClipboard.ReadContent(Clipboard.GetDataObject, lifetime.Token)
                        ?? throw new IOException("剪贴板尚未同步，请重新复制后重试");
                    if (selection.Files is { } selectedFiles) result = RememberFiles(selectedFiles);
                    else if (selection.Png is { } png) result = new { png };
                    else result = new { text = selection.Text };
                    break;
                case "appReference":
                    var appReference = request.Text("kind") switch {
                        "source" => "https://github.com/Lee-xeo/Claude-Cage/commits/main",
                        "releases" => "https://github.com/Lee-xeo/Claude-Cage/releases",
                        "proxy-migration" => "https://github.com/Lee-xeo/Claude-Cage/blob/main/docs/guide/network.md#%E4%BB%8E%E6%9C%AC%E6%9C%BA%E4%BB%A3%E7%90%86%E8%BD%AF%E4%BB%B6%E5%AF%BC%E5%85%A5",
                        _ => throw new InvalidDataException("未知的项目页面")
                    };
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(appReference) { UseShellExecute = true });
                    result = true; break;
                case "chooseUploadFiles":
                    using (var picker = new OpenFileDialog { Title = InterfaceLanguage.Text("选择本机文件"), Multiselect = request.TryGetProperty("multiple", out var multiple) && multiple.ValueKind == JsonValueKind.True, CheckFileExists = true })
                        result = ShowPickerDialog(picker) == DialogResult.OK ? RememberFiles(picker.FileNames) : new { canceled = true };
                    break;
                case "uploadHostFiles":
                {
                    var target = request.Text("target");
                    var uploadID = request.Text("id");
                    if (target is not ("browser" or "desktop" or "terminal") || !(target == "terminal" ? System.Text.RegularExpressions.Regex.IsMatch(uploadID, "^[a-f0-9]{16}$") : Guid.TryParse(uploadID, out _))) throw new InvalidDataException("文件上传目标无效");
                    if (!fileSelections.Remove(request.Text("selection"), out var selected) || selected.Expires <= DateTime.UtcNow)
                        throw new InvalidDataException("文件选择已过期，请重新复制或选择文件");
                    var connection = request.Text("connection_id");
                    var arguments = new List<string> { "upload-files", "--json", "--connection", string.IsNullOrEmpty(connection) ? "local" : connection, target, uploadID };
                    arguments.AddRange(selected.Paths);
                    var response = await Backend.Json(arguments.ToArray(), lifetime.Token, TimeSpan.FromMinutes(30));
                    if (response.Exit != 0) throw new IOException(response.Data.Text("message"));
                    result = response.Data;
                    break;
                }
                case "clipboardWrite":
                    SharedClipboard.WithRetry(() => { if (request.Text("text") is { Length: > 0 } text) Clipboard.SetText(text); else Clipboard.Clear(); });
                    result = true; break;
                case "refreshLanguage":
                    await InterfaceLanguage.Refresh();
                    retry.Text = InterfaceLanguage.Text("重试连接");
                    existing.Text = InterfaceLanguage.Text("打开现有环境保存文件");
                    complete.Text = InterfaceLanguage.Text("保存后停止环境并完成更新");
                    Text = controllerNeedsUpdate ? InterfaceLanguage.Text("Cage（更新待完成）") : "Cage";
                    result = true; break;
                case "appearance":
                    var mode = request.Text("mode"); var background = request.Text("background");
                    if (mode is not ("system" or "light" or "dark") || !WindowChrome.TryParseHexColor(background, out var bgColor))
                        throw new InvalidDataException("外观参数无效");
                    var foreground = request.Text("foreground");
                    BackColor = bgColor; web.DefaultBackgroundColor = BackColor;
                    var ink = WindowChrome.TryParseHexColor(foreground, out var fgColor)
                        ? fgColor : WindowChrome.ContrastingText(BackColor);
                    this.message.ForeColor = ink;
                    hasWorkbenchAppearance = true;
                    var darkVariant = request.Text("variant") == "dark";
                    var menuBackground = request.Text("menuBackground");
                    var menuForeground = request.Text("menuForeground");
                    var muted = request.Text("muted");
                    var border = request.Text("border");
                    var hover = request.Text("hover");
                    var selectedColor = request.Text("selected");
                    var danger = request.Text("danger");
                    chrome = WindowChrome.FromAppearance(
                        BackColor,
                        ink,
                        darkVariant,
                        menuBackground: menuBackground,
                        menuForeground: menuForeground,
                        muted: muted,
                        border: border,
                        hover: hover,
                        selected: selectedColor,
                        danger: danger);
                    SaveAppearance(new SavedAppearance(
                        background, foreground, darkVariant,
                        menuBackground, menuForeground, muted, border, hover, selectedColor, danger));
                    ApplyWindowChrome();
                    web.CoreWebView2.Profile.PreferredColorScheme = mode == "dark" ? CoreWebView2PreferredColorScheme.Dark : mode == "light" ? CoreWebView2PreferredColorScheme.Light : CoreWebView2PreferredColorScheme.Auto;
                    result = true; break;
                case "accountDevice":
                    if (request.Text("operation") != "status") throw new InvalidDataException("此平台暂不支持快捷登录");
                    result = new { supported = false }; break;
                case "notificationStatus":
                case "requestNotificationPermission":
                    // Balloon sounds follow Windows' own notification settings.
                    result = new { supported = true, permission = "authorized", canOpenSettings = true, sound = false }; break;
                case "showNotification":
                {
                    var notifTitle = request.Text("title");
                    var notifBody = request.Text("body");
                    var terminalID = request.Text("terminal_id");
                    var connectionID = request.Text("connection_id");
                    if (notifTitle.Length is 0 or > 200) throw new InvalidDataException("通知标题无效");
                    if (notifBody.Length > 500) throw new InvalidDataException("通知内容过长");
                    if (terminalID.Length > 0 && !System.Text.RegularExpressions.Regex.IsMatch(terminalID, "^[a-f0-9]{16}$"))
                        throw new InvalidDataException("通知目标终端无效");
                    if (connectionID.Length > 128) throw new InvalidDataException("通知连接标识无效");
                    if (pendingNotification != null && pendingNotification.Value != (terminalID, connectionID))
                        pendingNotificationAmbiguous = true;
                    pendingNotification = (terminalID, connectionID);
                    tray.ShowBalloonTip(5000, notifTitle, notifBody.Length > 0 ? notifBody : notifTitle, ToolTipIcon.None);
                    result = new { delivered = true, permission = "authorized" };
                    break;
                }
                case "focusWindow":
                    RestoreWindow();
                    if (!TopMost) { TopMost = true; TopMost = false; }
                    BringToFront();
                    Activate();
                    PublishVisibility();
                    result = true;
                    break;
                case "openNotificationSettings":
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("ms-settings:notifications") { UseShellExecute = true });
                    result = true; break;
                case "refreshSession":
                    if (updater.Installing) throw new IOException("正在安装更新，Cage 将自动重新启动");
                    var (exit, data) = await Backend.Json(controllerNeedsUpdate ? ["desktop", "--json", "--existing"] : ["desktop", "--json"], lifetime.Token);
                    if (exit != 0) throw new IOException("工作台会话恢复失败");
                    result = new { url = UpdatePolicy.Entry(data.Text("url")).AbsoluteUri }; break;
                case "reconnect": result = true; _ = Bootstrap(); break;
                case "windowDrag":
                    result = true;
                    BeginInvoke(() => BeginNonClientHit(HtCaption));
                    break;
                case "windowResize":
                {
                    var hit = request.Text("edge") switch {
                        "top" => HtTop,
                        "top-left" => HtTopLeft,
                        "top-right" => HtTopRight,
                        _ => throw new InvalidDataException("窗口缩放边缘无效"),
                    };
                    result = true;
                    BeginInvoke(() => { if (!IsDisposed && WindowState == FormWindowState.Normal) BeginNonClientHit(hit); });
                    break;
                }
                case "windowMinimize":
                    result = true;
                    BeginInvoke(() => { if (!IsDisposed) WindowState = FormWindowState.Minimized; });
                    break;
                case "windowToggleMaximize":
                    result = true;
                    BeginInvoke(ToggleMaximize);
                    break;
                case "windowClose":
                    result = true;
                    BeginInvoke(() => { if (!IsDisposed) Close(); });
                    break;
                case "windowSystemMenu":
                    result = true;
                    BeginInvoke(ShowSystemMenuAtCursor);
                    break;
                case "quitNow": result = true; allowQuit = true; BeginInvoke(Close); break;
                default: throw new InvalidDataException("未知原生操作");
            }
            PostWebMessage(new { id, result });
        }
        catch (Exception error)
        {
            _ = Backend.Report(error.ToString());
            if (id.Length == 0) return;
            // Do not touch CoreWebView2 here. A throw from this catch leaves
            // async void and exits the process; PostWebMessage drops the reply
            // when the reloaded control has no core, and still must not rethrow.
            try { PostWebMessage(new { id, error = error.Message }); }
            catch (Exception nested) { _ = Backend.Report(nested.ToString()); }
        }
        finally { if (counted) nativeRequests--; }
    }

    private const string SmokeDiagnosticsScript = """
        (() => {
          if (window !== window.top || location.protocol !== 'http:' || location.hostname !== 'localhost') return;
          const errors = [];
          Object.defineProperty(window, '__cageSmokeErrors', { value: errors });
          const ownPath = value => {
            try { const url = new URL(value, location.href); return url.origin === location.origin ? url.pathname : ''; }
            catch { return ''; }
          };
          const scrub = value => {
            let text = String(value || '');
            for (const input of document.querySelectorAll('input,textarea'))
              if (input.value) text = text.split(input.value).join('[form-value]');
            return text.replace(/https?:\/\/[^\s"'<>`]+/g, value => ownPath(value) || '[external]')
              .replace(/[?#][^\s"'<>)]*/g, '[redacted]').slice(0, 768);
          };
          const stack = error => String(error?.stack || '').split('\n').slice(1)
            .filter(line => line.includes(location.origin + '/')).slice(0, 6).map(scrub);
          const record = value => { if (errors.length < 8) errors.push(value); };
          addEventListener('error', event => {
            if (event.target instanceof HTMLScriptElement || event.target instanceof HTMLLinkElement) {
              const source = ownPath(event.target.src || event.target.href);
              if (source) record({ type: 'module-load', source });
              return;
            }
            const source = ownPath(event.filename || location.href);
            if (source) record({ type: 'error', source, message: scrub(event.message), stack: stack(event.error) });
          }, true);
          addEventListener('unhandledrejection', event => {
            const frames = stack(event.reason);
            // Primitive/cross-origin rejections are counted without exporting arbitrary values.
            record({ type: 'unhandledrejection', message: frames.length ? scrub(event.reason?.message) : 'Unhandled rejection', stack: frames });
          });
        })();
        """;

    private const string BridgeScript = """
        (() => {
          if (window !== window.top || location.protocol !== 'http:' || location.hostname !== 'localhost') return;
          window.cageNativeIMEAvailable = true;
          window.cageWindowsTitlebar = true;
          const pending = new Map();
          const fileActions = new Set([
            'uploadHostFiles', 'chooseUploadFiles', 'clipboardSyncRead', 'clipboardSyncWrite',
            'saveBrowserDownload', 'browserDownloadAction', 'desktopFileAction', 'exportDiagnostics',
            'importTheme', 'exportTheme', 'saveRecoveryKey', 'shareLocalProject', 'chooseFolder',
          ]);
          chrome.webview.addEventListener('message', ({data}) => {
            const item = pending.get(data.id); if (!item) return;
            pending.delete(data.id); clearTimeout(item.timer);
            data.error ? item.reject(new Error(data.error)) : item.resolve(data.result);
          });
          const cage = {postMessage(request) { return new Promise((resolve, reject) => {
            const id = crypto.randomUUID();
            // File commands have a 30-minute backend deadline. Leave time for
            // the native file dialog and the final subprocess response.
            const timer = setTimeout(() => { pending.delete(id); reject(new Error('原生操作超时，请重试')); }, fileActions.has(request.action) ? 3600000 : 240000);
            pending.set(id, {resolve, reject, timer}); chrome.webview.postMessage({id, request});
          }); }};
          Object.defineProperty(window, 'webkit', {value: {messageHandlers: {cage}}, writable: false});
          const resizeEdgeAt = event => {
            if (window.cageWindowMaximized || event.clientY > 5) return '';
            if (event.clientX <= 8) return 'top-left';
            if (event.clientX >= window.innerWidth - 8) return 'top-right';
            return 'top';
          };
          const interactiveSelector = 'button, a, input, select, textarea, [role="tab"], [role="button"], [role="menuitem"], .win-window-controls, .strip-item';
          const isDragTarget = event => {
            if (event.clientY > 40) return false;
            const target = event.target instanceof Element ? event.target : null;
            if (!target || target.closest(interactiveSelector)) return false;
            return Boolean(target.closest('.win-titlebar-drag, .terminal-strip, .sidebar-top, .client-toolbar, .settings-page')) ||
              target.matches('.client-shell, .workbench-shell, .workbench-main, .workspace-sidebar, .workspace-sidebar-stack');
          };
          window.addEventListener('mousemove', event => {
            const edge = resizeEdgeAt(event);
            const root = document.documentElement;
            if (edge) root.dataset.winResizeEdge = edge;
            else if (root.dataset.winResizeEdge) delete root.dataset.winResizeEdge;
          }, { passive: true });
          let lastTitlebarDown = { time: 0, x: 0, y: 0 };
          window.addEventListener('mousedown', event => {
            if (!event.isTrusted || event.button !== 0) return;
            const edge = resizeEdgeAt(event);
            if (edge) {
              event.preventDefault();
              void cage.postMessage({ action: 'windowResize', edge });
              return;
            }
            if (!isDragTarget(event)) return;
            event.preventDefault();
            const now = Date.now();
            const isDouble = event.detail === 2 ||
              (now - lastTitlebarDown.time < 420 && Math.hypot(event.clientX - lastTitlebarDown.x, event.clientY - lastTitlebarDown.y) <= 6);
            if (isDouble) {
              lastTitlebarDown = { time: 0, x: 0, y: 0 };
              void cage.postMessage({ action: 'windowToggleMaximize' });
            } else {
              lastTitlebarDown = { time: now, x: event.clientX, y: event.clientY };
              void cage.postMessage({ action: 'windowDrag' });
            }
          });
          window.addEventListener('contextmenu', event => {
            if (!event.isTrusted || !isDragTarget(event)) return;
            event.preventDefault();
            void cage.postMessage({ action: 'windowSystemMenu' });
          });
        })();
        """;
}
