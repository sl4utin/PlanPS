using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("План PS")]
[assembly: AssemblyProduct("План PS")]

namespace PlanDesktop
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var window = new EditorWindow()) Application.Run(window);
        }
    }

    internal sealed class EditorWindow : Form
    {
        private const string EditorUrl = "https://plan.appassets/index.html";
        private readonly WebView2 view = new WebView2();
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();
        private bool checkingClose;
        private bool allowClose;

        internal EditorWindow()
        {
            Text = "План PS";
            Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            var display = Screen.PrimaryScreen.WorkingArea;
            StartPosition = FormStartPosition.Manual;
            var width = Math.Min(1280, display.Width);
            var height = Math.Min(840, display.Height);
            Bounds = new Rectangle(display.Left + (display.Width - width) / 2,
                display.Top + (display.Height - height) / 2, width, height);
            MinimumSize = new Size(680, 460);
            BackColor = Color.FromArgb(23, 26, 30);
            view.Dock = DockStyle.Fill;
            view.DefaultBackgroundColor = BackColor;
            Controls.Add(view);
            Shown += InitializeEditor;
            FormClosing += CheckUnsavedChanges;
        }

        private async void InitializeEditor(object sender, EventArgs e)
        {
            try
            {
                var assets = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "editor");
                if (!File.Exists(Path.Combine(assets, "index.html")))
                    throw new DirectoryNotFoundException("Переместите папку editor рядом с PlanPS.exe.");

                var profile = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Plan", "WebView2");
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                if (IsDisposed) return;
                await view.EnsureCoreWebView2Async(environment);
                if (IsDisposed) return;

                var editor = view.CoreWebView2;
                editor.Settings.AreDevToolsEnabled = false;
                editor.Settings.AreDefaultContextMenusEnabled = false;
                editor.Settings.AreBrowserAcceleratorKeysEnabled = false;
                editor.Settings.IsStatusBarEnabled = false;
                editor.SetVirtualHostNameToFolderMapping("plan.appassets", assets, CoreWebView2HostResourceAccessKind.Deny);
                editor.NavigationStarting += (source, navigation) => { navigation.Cancel = navigation.Uri != EditorUrl; };
                editor.NewWindowRequested += (source, request) => { request.Handled = true; };
                editor.DownloadStarting += SaveLocally;
                editor.WebMessageReceived += (source, message) =>
                {
                    if (message.Source == EditorUrl && message.WebMessageAsJson == "\"print\"")
                        editor.ShowPrintUI(CoreWebView2PrintDialogKind.Browser);
                };
                editor.Navigate(EditorUrl);
            }
            catch (Exception error)
            {
                if (IsDisposed) return;
                MessageBox.Show(this, "Не удалось открыть редактор. Проверьте наличие Microsoft Edge WebView2 Runtime и файлов приложения.\n\n" +
                    error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
                allowClose = true;
                Close();
            }
        }

        private void SaveLocally(object sender, CoreWebView2DownloadStartingEventArgs args)
        {
            var deferral = args.GetDeferral();
            var operation = args.DownloadOperation;
            args.Handled = true;
            BeginInvoke((Action)(() =>
            {
                try
                {
                    string name = Path.GetFileName(args.ResultFilePath);
                    string extension = Path.GetExtension(name).ToLowerInvariant();
                    string filter;

                    switch (extension)
                    {
                        case ".plan": filter = "Проект План PS (*.plan)|*.plan"; break;
                        case ".png": filter = "Изображение PNG (*.png)|*.png"; break;
                        case ".jpg": filter = "Изображение JPEG (*.jpg)|*.jpg"; break;
                        case ".webp": filter = "Изображение WebP (*.webp)|*.webp"; break;
                        case ".tiff": filter = "Изображение TIFF (*.tiff)|*.tiff"; break;
                        case ".psd": filter = "Документ PSD (*.psd)|*.psd"; break;
                        case ".psb": filter = "Документ PSB (*.psb)|*.psb"; break;
                        case ".zip": filter = "Архив изображений ZIP (*.zip)|*.zip"; break;
                        default:
                            args.Cancel = true;
                            ReportFile(operation.Uri, "error");
                            return;
                    }

                    using (var dialog = new SaveFileDialog())
                    {
                        dialog.Title = extension == ".plan" ? "Сохранить проект План PS" : "Экспорт изображения";
                        dialog.FileName = name;
                        dialog.Filter = filter;
                        dialog.DefaultExt = extension.Substring(1);
                        dialog.OverwritePrompt = true;
                        if (dialog.ShowDialog(this) != DialogResult.OK)
                        {
                            args.Cancel = true;
                            ReportFile(operation.Uri, "cancelled");
                            return;
                        }
                        args.ResultFilePath = dialog.FileName;
                    }

                    EventHandler<object> onChange = null;
                    onChange = (source, e) =>
                    {
                        if (operation.State == CoreWebView2DownloadState.InProgress) return;
                        operation.StateChanged -= onChange;
                        ReportFile(operation.Uri, operation.State == CoreWebView2DownloadState.Completed ? "saved" : "error");
                    };
                    operation.StateChanged += onChange;
                    onChange(operation, null);
                }
                catch (Exception)
                {
                    args.Cancel = true;
                    ReportFile(operation.Uri, "error");
                }
                finally
                {
                    deferral.Complete();
                }
            }));
        }

        private void ReportFile(string url, string result)
        {
            if (IsDisposed || view.IsDisposed) return;
            view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type = "file-result", url, result }));
        }

        private async void CheckUnsavedChanges(object sender, FormClosingEventArgs e)
        {
            if (allowClose || view.CoreWebView2 == null || e.CloseReason == CloseReason.WindowsShutDown) return;
            e.Cancel = true;
            if (checkingClose) return;
            checkingClose = true;
            try
            {
                string dirty = await view.CoreWebView2.ExecuteScriptAsync(
                    "typeof window.planHasUnsavedChanges === 'function' && window.planHasUnsavedChanges()");
                if (dirty == "true" && MessageBox.Show(this, "Закрыть документ с несохранёнными изменениями?",
                    Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            }
            catch (InvalidOperationException)
            {
                // The editor process may already have stopped.
            }
            finally
            {
                checkingClose = false;
            }
            allowClose = true;
            Close();
        }
    }
}
