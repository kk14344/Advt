using System;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace AandmAuto
{
    internal sealed class AssetPreloadDialog : Form
    {
        private readonly Uri gameOrigin;
        private readonly string cacheRoot;
        private readonly Label lblTitle;
        private readonly Label lblPhase;
        private readonly Label lblStats;
        private readonly ProgressBar progressBar;
        private readonly Button btnSkip;
        private readonly CancellationTokenSource cts = new CancellationTokenSource();

        private PreloadPlan activePlan;
        private bool finishedNormally;
        private bool backgroundStarted;
        internal bool SkippedToBackground { get; private set; }
        internal int TotalAssets { get; private set; }
        internal int CachedAssets { get; private set; }
        internal int DownloadedAssets { get; private set; }
        internal int FailedAssets { get; private set; }
        internal long BytesDownloaded { get; private set; }
        internal string ErrorMessage { get; private set; }

        internal AssetPreloadDialog(Uri gameOrigin, string cacheRoot)
        {
            this.gameOrigin = gameOrigin;
            this.cacheRoot = cacheRoot;

            Text = "游戏资源预加载";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = false;
            ClientSize = new Size(470, 178);
            BackColor = Color.FromArgb(24, 27, 34);
            ForeColor = Color.FromArgb(236, 240, 246);
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular);

            lblTitle = new Label
            {
                Text = "正在预加载游戏资源（首次下载，后续秒开）",
                Location = new Point(20, 16),
                Size = new Size(430, 24),
                Font = new Font("Microsoft YaHei UI", 10.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(244, 208, 120)
            };

            lblPhase = new Label
            {
                Text = "正在连接服务器获取资源清单…",
                Location = new Point(20, 46),
                Size = new Size(430, 22),
                ForeColor = Color.FromArgb(204, 214, 228)
            };

            progressBar = new ProgressBar
            {
                Location = new Point(20, 74),
                Size = new Size(430, 22),
                Style = ProgressBarStyle.Marquee,
                Minimum = 0,
                Maximum = 100
            };

            lblStats = new Label
            {
                Text = "检查本地已有缓存中…",
                Location = new Point(20, 104),
                Size = new Size(430, 20),
                ForeColor = Color.FromArgb(156, 170, 190)
            };

            btnSkip = new Button
            {
                Text = "跳过并进入游戏（后台继续缓存）",
                Location = new Point(214, 134),
                Size = new Size(236, 30),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(44, 52, 66),
                ForeColor = Color.FromArgb(230, 236, 244),
                Cursor = Cursors.Hand
            };
            btnSkip.FlatAppearance.BorderColor = Color.FromArgb(78, 92, 114);
            btnSkip.Click += delegate
            {
                SkippedToBackground = true;
                try { cts.Cancel(); } catch { }
                DialogResult = DialogResult.Ignore;
                Close();
            };

            Controls.Add(lblTitle);
            Controls.Add(lblPhase);
            Controls.Add(progressBar);
            Controls.Add(lblStats);
            Controls.Add(btnSkip);

            Shown += OnDialogShown;
            FormClosing += delegate
            {
                if (!finishedNormally && !cts.IsCancellationRequested)
                {
                    SkippedToBackground = true;
                    try { cts.Cancel(); } catch { }
                }
            };
        }

        private void StartBackgroundHandoff()
        {
            if (backgroundStarted || activePlan == null) return;
            backgroundStarted = true;
            PreloadPlan bgPlan = activePlan;
            Task.Run(async () =>
            {
                try { await CreatorAssetPreloader.RunPlanAsync(bgPlan, 4, null, CancellationToken.None); }
                catch { }
            });
        }

        private async void OnDialogShown(object sender, EventArgs e)
        {
            try
            {
                PreloadPlan plan = await CreatorAssetPreloader.DiscoverPlanAsync(
                    gameOrigin, cacheRoot,
                    phase => UpdateUi(delegate { lblPhase.Text = phase; }),
                    cts.Token);

                activePlan = plan;
                TotalAssets = plan.TotalCount;
                CachedAssets = plan.AlreadyCachedCount;

                if (plan.Pending.Count == 0)
                {
                    finishedNormally = true;
                    DialogResult = DialogResult.OK;
                    Close();
                    return;
                }

                UpdateUi(delegate
                {
                    progressBar.Style = ProgressBarStyle.Continuous;
                    progressBar.Maximum = Math.Max(1, plan.TotalCount);
                    progressBar.Value = Math.Min(plan.TotalCount, plan.AlreadyCachedCount);
                    lblStats.Text = string.Format("已完成 {0} / {1}（本地已有 {2} 个）",
                        plan.AlreadyCachedCount, plan.TotalCount, plan.AlreadyCachedCount);
                });

                await CreatorAssetPreloader.RunPlanAsync(plan, 16, OnProgress, cts.Token);

                if (SkippedToBackground || cts.IsCancellationRequested)
                {
                    StartBackgroundHandoff();
                    return;
                }

                finishedNormally = true;
                if (!IsDisposed)
                {
                    DialogResult = DialogResult.OK;
                    Close();
                }
            }
            catch (OperationCanceledException)
            {
                if (SkippedToBackground) StartBackgroundHandoff();
            }
            catch (Exception ex)
            {
                finishedNormally = true;
                ErrorMessage = ex.Message;
                if (!IsDisposed)
                {
                    DialogResult = DialogResult.Abort;
                    Close();
                }
            }
        }

        private void OnProgress(PreloadProgress p)
        {
            TotalAssets = p.Total;
            CachedAssets = p.Cached;
            DownloadedAssets = p.Downloaded;
            FailedAssets = p.Failed;
            BytesDownloaded = p.BytesDownloaded;

            UpdateUi(delegate
            {
                if (p.Total > 0)
                {
                    if (progressBar.Style != ProgressBarStyle.Continuous) progressBar.Style = ProgressBarStyle.Continuous;
                    progressBar.Maximum = p.Total;
                    progressBar.Value = Math.Max(0, Math.Min(p.Total, p.Completed));
                }
                lblPhase.Text = p.Phase;
                double mb = p.BytesDownloaded / (1024.0 * 1024.0);
                double speed = p.BytesPerSecond / (1024.0 * 1024.0);
                lblStats.Text = string.Format(
                    "进度 {0}/{1}（已缓存 {2} · 新下 {3} · {4:0.1} MB · {5:0.1} MB/s）",
                    p.Completed, p.Total, p.Cached, p.Downloaded, mb, speed);
            });
        }

        private void UpdateUi(Action action)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke(action); }
            catch { }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                try { cts.Dispose(); } catch { }
            }
            base.Dispose(disposing);
        }
    }
}
