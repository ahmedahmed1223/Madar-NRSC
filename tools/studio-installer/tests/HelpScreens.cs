using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

// Build only with the two control projects in this disposable fixture.
// Do not run either product entry point, open the browser, or enable an output.
internal static class HelpScreens
{
    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (typeof(HelpScreens).Assembly.GetManifestResourceStream("StudioHelp.png") == null)
            throw new Exception("Offline screenshot missing");
#if PROMPTER
        var state = new MadarPrompter.Controller(() => 0);
        using (var host = new MadarPrompter.LocalHost(state, args[0]))
        using (var window = new MadarPrompter.ControlWindow(host, state))
        using (var image = new Bitmap(window.ClientSize.Width, window.ClientSize.Height))
        {
            using (Graphics g = Graphics.FromImage(image)) g.Clear(window.BackColor);
            foreach (Control item in window.Controls) item.DrawToBitmap(image, item.Bounds);
            image.Save(Path.Combine(args[0], "prompter.png"), System.Drawing.Imaging.ImageFormat.Png);
        }
#else
        using (var window = new MadarGraphics.ControlWindow { Opacity = 0, ShowInTaskbar = false })
        {
            window.Show();
            window.Size = new Size(1366, 868);
            window.LoadShow(MadarGraphics.Show.Read(args[1]));
            Application.DoEvents();
            using (var image = new Bitmap(window.Width, window.Height))
            {
                window.DrawToBitmap(image, new Rectangle(Point.Empty, window.Size));
                image.Save(Path.Combine(args[0], "graphics.png"), System.Drawing.Imaging.ImageFormat.Png);
            }
        }
#endif
    }
}
