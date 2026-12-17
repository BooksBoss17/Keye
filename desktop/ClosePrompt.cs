using System;
using System.Drawing;
using System.Windows.Forms;

internal sealed class ClosePrompt : Form
{
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr window);
    readonly CheckBox remember;
    internal bool Remember { get { return remember.Checked; } }

    static Button Choice(string text, int x, int width, DialogResult result, bool primary)
    {
        var blue = Color.FromArgb(36,99,206);
        var button = new Button {
            Text = text, DialogResult = result, Size = new Size(width,38), Location = new Point(x,148),
            BackColor = primary ? blue : Color.White, ForeColor = primary ? Color.White : Color.FromArgb(25,56,90),
            FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand, UseVisualStyleBackColor = false
        };
        button.FlatAppearance.BorderColor = primary ? blue : Color.FromArgb(191,210,235);
        button.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(25,79,174) : Color.FromArgb(238,245,255);
        return button;
    }

    internal ClosePrompt()
    {
        Text = "关闭可页";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        ShowInTaskbar = MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterParent;
        BackColor = Color.White;
        ForeColor = Color.FromArgb(23,45,73);
        Font = new Font("Microsoft YaHei UI",10);
        AutoScaleMode = AutoScaleMode.None;
        ClientSize = new Size(466,208);
        var heading = new Label {
            AutoSize = true, Text = "关闭最后一个窗口", Location = new Point(22,18),
            Font = new Font(Font.FontFamily,14,FontStyle.Bold)
        };
        var help = new Label {
            Text = "双击任务栏通知区域的可页图标，可返回主页。", AutoSize=true,
            Location = new Point(23,57), ForeColor = Color.FromArgb(68,91,119)
        };
        remember = new CheckBox {
            Text = "以后不再提醒", Location = new Point(26,100), AutoSize = true, TabIndex = 0
        };
        var hint = new Label {
            Text = "可在「设置 → 幻灯片库」里更改", AutoSize = true, Location = new Point(159,101),
            ForeColor = Color.FromArgb(81,106,135), Font = new Font(Font.FontFamily,9)
        };
        var tray = Choice("关闭窗口挂后台", 70,151,DialogResult.Yes,true);
        var exit = Choice("关闭可页",232,114,DialogResult.No,false);
        var cancel = Choice("取消",357,84,DialogResult.Cancel,false);
        tray.TabIndex=1; exit.TabIndex=2; cancel.TabIndex=3;
        Controls.AddRange(new Control[]{heading,help,remember,hint,tray,exit,cancel});
        CancelButton = cancel;
        AcceptButton = tray;
        ActiveControl = tray;
        var logical = new Rectangle[Controls.Count];
        for (int i=0; i<Controls.Count; ++i) logical[i]=Controls[i].Bounds;
        Load += delegate {
            var dpi = (int)GetDpiForWindow(Handle);
            LayoutForDpi(logical, dpi > 0 ? dpi : DeviceDpi);
            CenterToParent();
        };
        DpiChanged += (sender,e) => BeginInvoke(new Action(() => LayoutForDpi(logical,e.DeviceDpiNew)));
    }

    private void LayoutForDpi(Rectangle[] logical, int dpi)
    {
        Func<int,int> size = x => (x * dpi + 48) / 96;
        SuspendLayout();
        ClientSize = new Size(size(466),size(208));
        for (int i=0; i<logical.Length; ++i) {
            var box = logical[i];
            var control = Controls[i];
            control.Location = new Point(size(box.X),size(box.Y));
            if (!control.AutoSize) control.Size = new Size(size(box.Width),size(box.Height));
        }
        ResumeLayout(true);
    }
}
