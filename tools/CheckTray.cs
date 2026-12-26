// 与桌面程序分开编译。只校验本机前置条件、编译资源和进程参数，绝不启动接单或模型。
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Text;

internal class CheckTray {
    [STAThread]
    static void Main(string[] args) {
        Desktop.RequireUser();
        var p=Desktop.WorkerInfo();
        if(!p.RedirectStandardInput || !p.RedirectStandardOutput || !p.RedirectStandardError ||
            p.UseShellExecute || !p.CreateNoWindow || p.EnvironmentVariables["SHUJIAN_TRAY"]!="1" ||
            p.EnvironmentVariables.ContainsKey("NODE_OPTIONS") || p.EnvironmentVariables.ContainsKey("NODE_PATH") ||
            !p.Arguments.EndsWith("\" tray") || !p.Arguments.Contains(Desktop.Entry) || p.FileName!=Desktop.Runtime)
            throw new Exception("启动参数不符合预期");
        using(var stream=new MemoryStream())
        using(var icon=ReceiverTray.MakeIcon(Color.FromArgb(10,173,106)))
        using(var bitmap=icon.ToBitmap()){
            bitmap.Save(stream,ImageFormat.Png);
            using(var w=new BinaryWriter(new FileStream(args[0],FileMode.CreateNew,FileAccess.Write))){
                w.Write((ushort)0);w.Write((ushort)1);w.Write((ushort)1);
                w.Write((byte)bitmap.Width);w.Write((byte)bitmap.Height);w.Write((byte)0);w.Write((byte)0);
                w.Write((ushort)1);w.Write((ushort)32);w.Write((int)stream.Length);w.Write(22);
                w.Write(stream.ToArray());
            }
        }
        Console.WriteLine("Tray launch checks passed");
    }
}
