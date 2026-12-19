using System.Collections.ObjectModel;
using System.Globalization;
using System.Text.Json;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Graphics;

namespace GitHubDeliveryAuthority;

internal sealed partial class ControlCenterWindow : Window
{
    private sealed record GrantListItem(string Kind, string Id, string Display)
    {
        public override string ToString() => Display;
    }

    private sealed record RepositoryListItem(string Repo, string Display)
    {
        public override string ToString() => Display;
    }

    private sealed record HostVersionInfo(string Version, string SourceCommit);

    private readonly StateStore _store;
    private readonly AppWindow _appWindow;
    private readonly DispatcherTimer _overviewRefresh = new();
    private readonly ObservableCollection<ActivityListItem> _activityItems = new();
    private string? _activitySnapshot;
    private string? _storedMode;
    private bool _allowClose;
    private bool _refreshingAutostart;

    public ControlCenterWindow(StateStore store)
    {
        InitializeComponent();
        _appWindow = ResolveAppWindow();
        TrySetMinimumWindowSize(720, 620);
        TrySetWindowIcon();
        _appWindow.Closing += OnAppWindowClosing;
        _store = store;
        ActivityList.ItemsSource = _activityItems;
        _overviewRefresh.Tick += (_, _) =>
        {
            _overviewRefresh.Stop();
            if (_appWindow.IsVisible && OverviewPage.Visibility == Visibility.Visible) Refresh();
        };
        RootLayout.Loaded += (_, _) => QueueEdgeSpacingUpdate(RootLayout.ActualWidth);
        RootLayout.SizeChanged += (_, args) => QueueEdgeSpacingUpdate(args.NewSize.Width);
        Activated += (_, args) =>
        {
            if (args.WindowActivationState != WindowActivationState.Deactivated)
                Refresh(keepPendingMode: SettingsPage.Visibility == Visibility.Visible);
        };
        TryResize(1080, 760);
    }

    public void ShowControlCenter()
    {
        Refresh();
        _appWindow.Show();
        Activate();
    }

    public void PrepareForExit()
    {
        _allowClose = true;
    }

    private void OnAppWindowClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        _overviewRefresh.Stop();
        if (_allowClose) return;
        args.Cancel = true;
        sender.Hide();
    }

    private void Refresh(bool keepPendingMode = false)
    {
        var localNow = DateTimeOffset.Now;
        _overviewRefresh.Stop();
        var modeAvailable = RefreshConfiguration(keepPendingMode);
        var versionAvailable = RefreshInstallationStatus();
        RefreshAutostart();
        var issue = !modeAvailable ? "Protection mode unavailable"
            : !versionAvailable ? "Version metadata unavailable"
            : !AutostartToggle.IsEnabled ? "Auto-start status unavailable" : null;
        SettingsReady.Visibility = issue is null ? Visibility.Visible : Visibility.Collapsed;
        SettingsWarning.Visibility = issue is null ? Visibility.Collapsed : Visibility.Visible;
        try
        {
            RefreshAudit(localNow);
        }
        catch (Microsoft.Data.Sqlite.SqliteException)
        {
            // A background refresh must never leave a stale revoke or remove action enabled.
            AllowlistList.ItemsSource = GrantList.ItemsSource = null;
            AllowlistEmpty.Visibility = GrantsEmpty.Visibility = Visibility.Collapsed;
            AllowlistedCount.Text = ActiveGrantCount.Text = "—";
            ApprovedTodayCount.Text = DeniedTodayCount.Text = ExpiredTodayCount.Text = "—";
            UpdateActivityList(Array.Empty<AuditEventRecord>(), localNow);
            ActivityEmpty.Text = "Audit data unavailable. Reopen Overview to try again.";
            DiagnosticsTitle.Text = "Could not read the audit database";
            DiagnosticsDetail.Text = "Reopen Overview to try again.";
            DiagnosticsUpdated.Text = string.Empty;
            return;
        }

        DiagnosticsTitle.Text = issue ?? "Local settings loaded";
        DiagnosticsDetail.Text = issue is null
            ? "Daily totals use local time. Activity shows the latest 50 events."
            : "Open Settings to review the problem.";
        DiagnosticsUpdated.Text = $"Updated {localNow:t}";
    }

    private void RefreshAudit(DateTimeOffset localNow)
    {
        var now = localNow.ToUnixTimeSeconds();
        _store.RecordExpiredBranchLeases(now);
        _store.RecordExpiredPrSessions(now);
        var repositories = _store.ListAllowedRepositories();
        AllowlistedCount.Text = repositories.Count.ToString(CultureInfo.InvariantCulture);
        var repositoryItems = repositories.Select(repo => new RepositoryListItem(repo, $"▣  {repo}")).ToArray();
        AllowlistEmpty.Visibility = repositories.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        if (AllowlistList.ItemsSource is not RepositoryListItem[] previous || !previous.SequenceEqual(repositoryItems))
        {
            var selected = AllowlistList.SelectedItem as RepositoryListItem;
            AllowlistList.ItemsSource = repositoryItems;
            AllowlistList.SelectedItem = repositoryItems.FirstOrDefault(item => item.Repo == selected?.Repo);
        }

        var events = _store.ListRecentAuditEvents(50);
        ActivityEmpty.Text = "No audit events recorded yet.";
        UpdateActivityList(events, localNow);

        var leases = _store.ListActiveBranchLeases(now);
        var sessions = _store.ListActivePrSessions(now);
        var grants = new List<GrantListItem>();
        grants.AddRange(leases.Select(lease => new GrantListItem("branch", lease.LeaseId, FormatBranchLease(lease, now))));
        grants.AddRange(sessions.Select(session => new GrantListItem("session", session.SessionId, FormatPrSession(session, now))));
        var grantItems = grants.ToArray();
        GrantsEmpty.Visibility = grants.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        if (GrantList.ItemsSource is not GrantListItem[] prior || !prior.SequenceEqual(grantItems))
        {
            var selected = GrantList.SelectedItem as GrantListItem;
            GrantList.ItemsSource = grantItems;
            GrantList.SelectedItem = grantItems.FirstOrDefault(item => item.Kind == selected?.Kind && item.Id == selected?.Id);
        }
        ActiveGrantCount.Text = grants.Count.ToString(CultureInfo.InvariantCulture);

        var (approved, denied, expired) = _store.CountAuditEventsForDay(localNow.Date);
        ApprovedTodayCount.Text = approved.ToString(CultureInfo.InvariantCulture);
        DeniedTodayCount.Text = denied.ToString(CultureInfo.InvariantCulture);
        ExpiredTodayCount.Text = expired.ToString(CultureInfo.InvariantCulture);

        if (OverviewPage.Visibility != Visibility.Visible) return;
        var expirations = leases.Select(x => x.ExpiresAt).Concat(sessions.Select(x => x.ExpiresAt));
        var next = NextOverviewUpdate(localNow, expirations);
        var delay = next - DateTimeOffset.UtcNow;
        _overviewRefresh.Interval = delay > TimeSpan.Zero ? delay : TimeSpan.FromMilliseconds(1);
        _overviewRefresh.Start();
    }

    internal static DateTimeOffset NextOverviewUpdate(DateTimeOffset localNow, IEnumerable<long> expirations)
    {
        var now = localNow.ToUnixTimeSeconds();
        var next = new DateTimeOffset(localNow.Date.AddDays(1)).ToUnixTimeSeconds();
        foreach (var expiry in expirations)
        {
            // Rounded-up minutes change at the next whole minute relative to this grant's expiry.
            if (expiry > now) next = Math.Min(next, now + 1 + (expiry - now - 1) % 60);
        }
        return DateTimeOffset.FromUnixTimeSeconds(next);
    }

    private bool RefreshConfiguration(bool keepPendingMode)
    {
        SettingsStatusText.Text = string.Empty;
        ModeNotice.Visibility = Visibility.Collapsed;
        try
        {
            ConfigPathText.Text = UserConfigStore.ConfigPath;
            var config = UserConfigStore.Read();
            var legacy = Environment.GetEnvironmentVariable("GITHUB_DELIVERY_REQUIRE_TRUSTED_AUTHORITY");
            var modeOverride = Environment.GetEnvironmentVariable("GITHUB_DELIVERY_AUTHORITY_MODE");
            var effective = UserConfigStore.ResolveEffectiveMode(config.AuthorityMode, legacy, modeOverride);
            var display = UserConfigStore.DisplayMode(effective);
            ProtectionModeText.Text = display;
            if (legacy == "1" || modeOverride is not null)
            {
                ModeNotice.Text = $"This host uses “{display}” from the environment. Apply saves your choice for when the override is removed.";
                ModeNotice.Visibility = Visibility.Visible;
            }
            if (!keepPendingMode || _storedMode != config.AuthorityMode) SetModeSelection(config.AuthorityMode);
            _storedMode = config.AuthorityMode;
            return true;
        }
        catch (Exception error)
        {
            _storedMode = null;
            SetModeSelection(null);
            ProtectionModeText.Text = "Configuration error";
            SettingsStatusText.Text = error.Message switch
            {
                "github_delivery_authority_mode_invalid" => "Check GITHUB_DELIVERY_AUTHORITY_MODE and restart the host.",
                "github_delivery_config_schema_version_unsupported" => "Unsupported config version. Update Delivery Authority before saving.",
                _ => "Cannot read the protection mode. Check the config file below, then reopen Settings.",
            };
            return false;
        }
    }

    private void SetModeSelection(string? mode)
    {
        OffModeRadio.IsChecked = mode == "off";
        SensitiveModeRadio.IsChecked = mode == "high-assurance";
        AllModeRadio.IsChecked = mode == "all";
        OffModeRadio.IsEnabled = SensitiveModeRadio.IsEnabled = AllModeRadio.IsEnabled =
            ApplyProtectionModeButton.IsEnabled = mode is not null;
    }

    private bool RefreshInstallationStatus()
    {
        try
        {
            var info = ReadHostVersionInfo();
            HostVersionText.Text = info?.Version ?? "Legacy / unversioned";
            HostSourceText.Text = info?.SourceCommit ?? "No release metadata found";
            return true;
        }
        catch (Exception error)
        {
            HostVersionText.Text = "Version metadata error";
            HostSourceText.Text = error.Message;
            return false;
        }
    }

    private void RefreshAutostart()
    {
        try
        {
            _refreshingAutostart = true;
            var state = AuthorityStartup.Read();
            AutostartToggle.IsEnabled = true;
            AutostartToggle.IsOn = state.Enabled;
            AutostartStatusText.Text = state.Enabled ? "Enabled" : "Disabled";
        }
        catch (Exception error)
        {
            AutostartToggle.IsEnabled = false;
            AutostartStatusText.Text = $"Could not read auto-start: {error.Message}";
        }
        finally
        {
            _refreshingAutostart = false;
        }
    }

    private void AutostartToggle_Toggled(object sender, RoutedEventArgs e)
    {
        if (_refreshingAutostart) return;
        try
        {
            var state = AuthorityStartup.Set(AutostartToggle.IsOn);
            AutostartStatusText.Text = state.Enabled ? "Enabled" : "Disabled";
        }
        catch (Exception error)
        {
            var message = $"Could not update auto-start: {error.Message}";
            RefreshAutostart();
            AutostartStatusText.Text = message;
        }
    }

    private static HostVersionInfo? ReadHostVersionInfo()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "authority-host-version.json");
        if (!File.Exists(path)) return null;
        using var document = JsonDocument.Parse(File.ReadAllText(path));
        var root = document.RootElement;
        if (root.GetProperty("schemaVersion").GetInt32() != 1 ||
            root.GetProperty("kind").GetString() != "github-delivery/authority-host-version")
            throw new InvalidOperationException("authority_host_version_metadata_invalid");
        var version = root.GetProperty("version").GetString();
        var sourceCommit = root.GetProperty("sourceCommit").GetString();
        if (string.IsNullOrWhiteSpace(version) || string.IsNullOrWhiteSpace(sourceCommit))
            throw new InvalidOperationException("authority_host_version_metadata_invalid");
        return new HostVersionInfo(version, sourceCommit);
    }

    private void UpdateActivityList(IReadOnlyList<AuditEventRecord> events, DateTimeOffset localNow)
    {
        var nextItems = ActivityListBuilder.Build(events, localNow);
        var snapshot = ActivityListBuilder.BuildSnapshot(nextItems);
        if (string.Equals(snapshot, _activitySnapshot, StringComparison.Ordinal))
        {
            return;
        }

        _activitySnapshot = snapshot;
        ActivityEmpty.Visibility = events.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        ActivityList.Visibility = events.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
        ActivityHeader.Visibility = events.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
        _activityItems.Clear();
        foreach (var item in nextItems)
        {
            _activityItems.Add(item);
        }
    }

    private static string FormatBranchLease(BranchLeaseRecord lease, long now)
    {
        var remaining = Math.Max(0, lease.ExpiresAt - now);
        var minutes = Math.Max(1, (int)Math.Ceiling(remaining / 60d));
        return $"{lease.Repo}  •  {lease.Branch}  •  {minutes} min remaining";
    }

    private static string FormatPrSession(PrSessionRecord session, long now)
    {
        var remaining = Math.Max(0, session.ExpiresAt - now);
        var minutes = Math.Max(1, (int)Math.Ceiling(remaining / 60d));
        return session.ExpectedBase is string expectedBase
            ? $"{session.Repo}  •  PR #{session.Pr}  •  {session.Branch}  •  base {expectedBase}  •  {minutes} min remaining"
            : $"{session.Repo}  •  PR #{session.Pr}  •  {session.Branch}  •  {minutes} min remaining";
    }

    private void Navigation_SelectionChanged(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        var showSettings = args.IsSettingsSelected;
        SettingsPage.Visibility = showSettings ? Visibility.Visible : Visibility.Collapsed;
        OverviewPage.Visibility = showSettings ? Visibility.Collapsed : Visibility.Visible;
        if (RootLayout?.IsLoaded == true) Refresh();
    }

    private void AllowlistList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        RemoveRepositoryButton.IsEnabled =
            AllowlistList.SelectedItem is RepositoryListItem item && !string.IsNullOrEmpty(item.Repo);
    }

    private async void AddRepository_Click(object sender, RoutedEventArgs e)
    {
        var input = new TextBox
        {
            Header = "Repository",
            PlaceholderText = "owner/repo",
        };
        var dialog = new ContentDialog
        {
            XamlRoot = RootLayout.XamlRoot,
            Title = "Add repository",
            Content = input,
            PrimaryButtonText = "Add",
            CloseButtonText = "Cancel",
            DefaultButton = ContentDialogButton.Primary,
        };

        if (await dialog.ShowAsync() != ContentDialogResult.Primary) return;
        var repo = input.Text.Trim();
        if (string.IsNullOrEmpty(repo))
        {
            AllowlistStatusText.Text = "Enter a repository as owner/repo.";
            return;
        }

        if (!await VerifyHelloAsync($"Add {repo} to Delivery Authority trusted grants?")) return;
        try
        {
            _store.SetRepositoryAllowed(repo, true, DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            AllowlistStatusText.Text = $"Added {repo}.";
            Refresh();
        }
        catch (Exception error)
        {
            AllowlistStatusText.Text = $"Could not add repository: {error.Message}";
        }
    }

    private async void RemoveRepository_Click(object sender, RoutedEventArgs e)
    {
        if (AllowlistList.SelectedItem is not RepositoryListItem item || string.IsNullOrEmpty(item.Repo)) return;
        var repo = item.Repo;
        if (!await VerifyHelloAsync($"Remove {repo} from the Delivery Authority allowlist?")) return;

        try
        {
            _store.SetRepositoryAllowed(repo, false, DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            AllowlistStatusText.Text = $"Removed {repo}.";
            Refresh();
        }
        catch (Exception error)
        {
            AllowlistStatusText.Text = $"Could not remove repository: {error.Message}";
        }
    }

    private async Task<bool> VerifyHelloAsync(string message)
    {
        var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        var verification = await HelloVerifier.VerifyAsync(hwnd, message);
        if (verification.Verified) return true;

        AllowlistStatusText.Text = verification.FailureMessage ?? "Windows Hello verification was cancelled.";
        if (verification.CanOpenSignInOptions) WindowsSettings.OpenSignInOptions();
        return false;
    }

    private void GrantList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        RevokeGrantButton.IsEnabled = GrantList.SelectedItem is GrantListItem item && !string.IsNullOrEmpty(item.Id);
    }

    private void RevokeGrant_Click(object sender, RoutedEventArgs e)
    {
        if (GrantList.SelectedItem is not GrantListItem item || string.IsNullOrEmpty(item.Id)) return;
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if (item.Kind == "session") _store.RevokePrSession(item.Id, now);
        else _store.RevokeBranchLease(item.Id, now);
        Refresh();
    }

    private void ApplyProtectionMode_Click(object sender, RoutedEventArgs e)
    {
        var mode = SensitiveModeRadio.IsChecked == true ? "high-assurance"
            : AllModeRadio.IsChecked == true ? "all"
            : OffModeRadio.IsChecked == true ? "off" : null;
        if (mode is null || !ApplyProtectionModeButton.IsEnabled) return;
        try
        {
            UserConfigStore.WriteAuthorityMode(mode);
            Refresh();
            if (ApplyProtectionModeButton.IsEnabled)
                SettingsStatusText.Text = $"Saved: {UserConfigStore.DisplayMode(mode)}";
        }
        catch (Exception error)
        {
            Refresh(keepPendingMode: true);
            if (ApplyProtectionModeButton.IsEnabled)
                SettingsStatusText.Text = error.Message == "github_delivery_config_locked"
                    ? "Another process is saving settings. Try again in a moment."
                    : $"Could not save: {error.Message}";
        }
    }

    private void OpenSettings_Click(object sender, RoutedEventArgs e)
    {
        Navigation.SelectedItem = Navigation.SettingsItem;
    }

    private void QueueEdgeSpacingUpdate(double width)
    {
        if (width <= 0) return;
        RootLayout.DispatcherQueue.TryEnqueue(() => ApplyEdgeSpacing(width));
    }

    private void ApplyEdgeSpacing(double width)
    {
        var horizontal = Math.Clamp(Math.Round(width * 0.05), 28, 64);
        var (top, bottom) = width >= 1360
            ? (24d, 28d)
            : width >= 900
                ? (20d, 24d)
                : (16d, 20d);
        var padding = new Thickness(horizontal, top, horizontal, bottom);
        OverviewContent.Padding = padding;
        SettingsContent.Padding = padding;
    }

    private AppWindow ResolveAppWindow()
    {
        var hwnd = WinRT.Interop.WindowNative.GetWindowHandle(this);
        var windowId = Microsoft.UI.Win32Interop.GetWindowIdFromWindow(hwnd);
        return AppWindow.GetFromWindowId(windowId)
            ?? throw new InvalidOperationException("control_center_app_window_unavailable");
    }

    private void TrySetWindowIcon()
    {
        try
        {
            var appWindow = _appWindow;
            var iconPath = Path.Combine(AppContext.BaseDirectory, "Assets", "DeliveryAuthority.ico");
            if (File.Exists(iconPath)) appWindow.SetIcon(iconPath);
        }
        catch
        {
            // Window icon setup is best effort.
        }
    }

    private void TrySetMinimumWindowSize(int width, int height)
    {
        try
        {
            if (_appWindow.Presenter is OverlappedPresenter presenter)
            {
                presenter.PreferredMinimumWidth = width;
                presenter.PreferredMinimumHeight = height;
            }
        }
        catch
        {
            // Minimum window sizing is best effort.
        }
    }

    private void TryResize(int width, int height)
    {
        try
        {
            _appWindow.Resize(new SizeInt32(width, height));
        }
        catch
        {
            // Sizing is best effort.
        }
    }
}
