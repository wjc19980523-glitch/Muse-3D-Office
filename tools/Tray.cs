using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Windows.Forms;
using System.Text;
using System.Reflection;

[assembly: AssemblyTitle("数茧自部署工作台")]
[assembly: AssemblyDescription("数茧 · Muse 接单状态和本机控制")]
[assembly: AssemblyVersion("2.1.0.0")]

internal static class Desktop {
    internal const string Title = "数茧自部署工作台";
    internal static string Runtime {get{return Path.Combine(State,"runtime","node.exe");}}
    internal static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    internal static readonly string State = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MuseOffice-Selfhost");
    internal static readonly string Entry = Path.Combine(Root,"worker","main.mjs");
    internal static string StartupFile {get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),Title+".lnk");}}
    internal static void RequireUser() {
        var who=WindowsIdentity.GetCurrent();
        if(!Environment.UserInteractive || who.IsSystem || new WindowsPrincipal(who).IsInRole(WindowsBuiltInRole.Administrator))
            throw new InvalidOperationException("请用当前普通 Windows 用户运行。");
        if(!File.Exists(Runtime)||!File.Exists(Entry)||!File.Exists(Path.Combine(State,"dispatch.sqlite")))
            throw new InvalidOperationException("未找到原工作台、运行时或配对数据库。请使用启动工作台.cmd 检查。");
        var dir=new DirectoryInfo(State);
        var acl=dir.GetAccessControl();
        var entries=acl.GetAccessRules(true,true,typeof(SecurityIdentifier));
        if((dir.Attributes&FileAttributes.ReparsePoint)!=0 || !acl.AreAccessRulesProtected||entries.Count==0)
            throw new InvalidOperationException("本机私有存储不符合权限要求。");
        foreach(System.Security.AccessControl.FileSystemAccessRule rule in entries)
            if(!rule.IdentityReference.Equals(who.User))throw new InvalidOperationException("请检查本机目录权限。");
    }
    internal static bool Registered() {
        if(!File.Exists(StartupFile))return false;
        if((File.GetAttributes(StartupFile)&FileAttributes.ReparsePoint)!=0)throw new IOException();
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link=shell.CreateShortcut(StartupFile);
        if(!String.Equals((string)link.TargetPath,Application.ExecutablePath,StringComparison.OrdinalIgnoreCase)
           ||(string)link.Arguments!="--login")throw new IOException();
        return true;
    }
    internal static void SetLogin(bool value) {
        if(value==Registered())return;
        if(!value) {File.Delete(StartupFile);return;}
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link=shell.CreateShortcut(StartupFile);
        link.TargetPath=Application.ExecutablePath;
        link.WorkingDirectory=Root;
        link.Arguments="--login";
        link.Description="登录 Windows 后在通知区域打开数茧工作台，使用已有配对接单";
        link.IconLocation=Application.ExecutablePath+",0";
        link.Save();
        if(!Registered())throw new IOException();
    }
    internal static ProcessStartInfo WorkerInfo() {
        var p=new ProcessStartInfo(Runtime,"--disable-warning=ExperimentalWarning \""+Entry+"\" tray");
        p.WorkingDirectory=Root;
        p.UseShellExecute=false;p.CreateNoWindow=true;
        p.RedirectStandardInput=true;p.RedirectStandardOutput=true;p.RedirectStandardError=true;
        p.StandardOutputEncoding=new UTF8Encoding(false);p.StandardErrorEncoding=new UTF8Encoding(false);
        foreach(string key in new[]{"NODE_OPTIONS","NODE_PATH"})
            p.EnvironmentVariables.Remove(key);
        p.EnvironmentVariables["SHUJIAN_TRAY"]="1";
        return p;
    }
    [STAThread]
    private static int Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if(args.Length>1||args.Length==1&&args[0]!="--login")return 2;
        bool login=args.Length>0;
        try{
            RequireUser();
            bool fresh;
            using(var guard=new Mutex(true,@"Local\ShujianMuse.Selfhost.Tray."+WindowsIdentity.GetCurrent().User.Value,out fresh)){
                if(!fresh){
                    if(!login)MessageBox.Show("已在运行。请看右下角通知区域的数茧图标，图标也可能在折叠菜单中。",Title);
                    return 0;
                }
                try{using(var tray=new ReceiverTray()){Application.Run(tray);}}
                finally{guard.ReleaseMutex();}
            }
            return 0;
        }catch(Exception e){
            MessageBox.Show(e is InvalidOperationException?e.Message:"工作台未能启动。请检查本机环境或使用启动工作台.cmd 查看提示。",Title,MessageBoxButtons.OK,MessageBoxIcon.Warning);
            return 1;
        }
    }
}

internal sealed class ReceiverTray : ApplicationContext {
    private readonly NotifyIcon icon=new NotifyIcon();
    private readonly ContextMenuStrip menu=new ContextMenuStrip();
    private readonly System.Windows.Forms.Timer tick=new System.Windows.Forms.Timer();
    private readonly Queue<string> events=new Queue<string>();
    private readonly Process worker=new Process();
    private readonly Dictionary<string,Icon> icons=new Dictionary<string,Icon>();
    private readonly ToolStripMenuItem status,control,startup,quit;
    private string state="";private bool done,closing,pipeEnded;
    private static readonly Dictionary<string,string> labels=new Dictionary<string,string>{
       {"checking","正在核对登录与配对"},{"online","在线 · 正在接单"},{"paused","已暂停 · 查看记录可查原因"},
       {"busy","正在处理任务"},{"offline","连接中断 · 正在重连"},{"limit","已达当日接单上限"},
       {"stopped","已停止接单"},{"unpaired","需在前台核对配对"},{"duplicate","已有工作台正在运行"},
       {"error","接单程序异常退出"},{"closing","正在退出并保留配对"}
    };
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr value);
    internal static Icon MakeIcon(Color dot){
        using(var b=new Bitmap(48,48)){
            using(var g=Graphics.FromImage(b)){
                g.SmoothingMode=SmoothingMode.AntiAlias;
                using(var bg=new SolidBrush(Color.FromArgb(13,51,66)))g.FillEllipse(bg,1,1,45,45);
                using(var pen=new Pen(Color.FromArgb(134,243,213),4.4f)){
                    pen.StartCap=pen.EndCap=LineCap.Round;
                    g.DrawBezier(pen,12,25,12,6,35,6,35,20);
                    g.DrawBezier(pen,35,20,35,37,17,38,17,25);
                    g.DrawBezier(pen,17,25,17,17,27,16,27,23);
                }
                using(var border=new SolidBrush(Color.White))g.FillEllipse(border,26,26,22,22);
                using(var fill=new SolidBrush(dot))g.FillEllipse(fill,29,29,16,16);
            }
            IntPtr h=b.GetHicon();
            try{using(var icon=Icon.FromHandle(h))return (Icon)icon.Clone();}
            finally{DestroyIcon(h);}
        }
    }
    private ToolStripMenuItem Item(string name,Action action){
        var item=new ToolStripMenuItem(name);menu.Items.Add(item);
        if(action==null)item.Enabled=false;
        else item.Click+=delegate{try{action();}catch{Alert("未完成该操作，请检查工作台路径、运行状态和当前用户权限。");}};
        return item;
    }
    private static void Alert(string text){
        MessageBox.Show(text,Desktop.Title,MessageBoxButtons.OK,MessageBoxIcon.Information);
    }
    private void Launch(string name){
        var start=new ProcessStartInfo(Path.Combine(Desktop.Root,name));
        start.UseShellExecute=true;start.WorkingDirectory=Desktop.Root;
        using(Process child=Process.Start(start)){}
    }
    private void RefreshLogin(){
        try{startup.Checked=Desktop.Registered();startup.Enabled=true;}
        catch{startup.Checked=false;startup.Enabled=false;startup.Text="登录启动项需要手动核对";}
    }
    private void ToggleLogin(){
        bool on=Desktop.Registered();
        string prompt=on?"关闭登录自启？本次接单会继续运行。":"允许当前用户登录 Windows 后自动接单？原配对可继续派单并使用会员额度。";
        if(MessageBox.Show(prompt,Desktop.Title,MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
        Desktop.SetLogin(!on);RefreshLogin();
    }
    private void ShowState(string key){
        if(!labels.ContainsKey(key)||key==state)return;
        state=key;
        status.Text=Desktop.Title+"    "+labels[key];
        icon.Text=Desktop.Title+" · "+labels[key];
        icon.Icon=icons[key=="online"?"ok":key=="busy"?"busy":key=="offline"||key=="error"?"bad":"wait"];
        control.Text=key=="paused"?"恢复接单并重新检查":"暂停接单";
        control.Enabled=key=="online"||key=="paused"||key=="busy";
        quit.Enabled=key!="closing";
    }
    private void Send(string cmd){
        if(worker.HasExited)return;
        worker.StandardInput.WriteLine(cmd);worker.StandardInput.Flush();
    }
    private void Stop(){
        if(closing)return;
        if(MessageBox.Show("退出会停止接单，可能中断执行中的任务并取消排队。已配对浏览器和历史记录保留。确定退出？",
           Desktop.Title,MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        closing=true;ShowState("closing");Send("Q");
    }
    internal ReceiverTray() {
        icons["ok"]=MakeIcon(Color.FromArgb(10,173,106));icons["busy"]=MakeIcon(Color.FromArgb(27,126,240));
        icons["bad"]=MakeIcon(Color.FromArgb(209,64,64));icons["wait"]=MakeIcon(Color.FromArgb(232,157,25));
        status=Item("",null);menu.Items.Add(new ToolStripSeparator());
        control=Item("暂停接单",delegate{Send("P");control.Enabled=false;});
        Item("查看工作台记录",delegate{Launch("查看记录.cmd");});
        Item("打开任务成果",delegate{Launch("查看成果.cmd");});
        Item("管理开发项目",delegate{Launch("管理开发项目.cmd");});
        menu.Items.Add(new ToolStripSeparator());
        startup=Item("登录 Windows 后自动接单",ToggleLogin);
        menu.Opening+=delegate{RefreshLogin();};
        quit=Item("退出并保留配对",Stop);
        icon.ContextMenuStrip=menu;
        icon.DoubleClick+=delegate{try{Launch("查看记录.cmd");}catch{Alert("暂时无法打开本机记录。");}};
        ShowState("checking");icon.Visible=true;
        worker.StartInfo=Desktop.WorkerInfo();
        worker.OutputDataReceived+=delegate(object sender,DataReceivedEventArgs e){
            lock(events){
                if(e.Data==null)pipeEnded=true;
                else if(e.Data.StartsWith("SJ_TRAY:",StringComparison.Ordinal))events.Enqueue(e.Data.Substring(8));
            }
        };
        worker.ErrorDataReceived+=delegate{};
        worker.Start();worker.BeginOutputReadLine();worker.BeginErrorReadLine();
        tick.Interval=350;tick.Tick+=delegate{Observe();};tick.Start();
    }
    private void Observe(){
        bool ended;
        lock(events){
            while(events.Count>0){string next=events.Dequeue();if(!closing)ShowState(next);}
            ended=pipeEnded;
        }
        if(!ended||!worker.HasExited||done)return;
        done=true;tick.Stop();
        if(!closing){
            if(state=="unpaired")Alert("未找到一致且有效的配对。请双击启动工作台.cmd，在前台核对配对。");
            else if(state=="duplicate")Alert("已有接单窗口运行。请在原窗口按 Q 保留配对并退出，再打开托盘版。");
            else if(worker.ExitCode!=0||state!="stopped")Alert("接单已停止。请查看工作台记录或用启动工作台.cmd 核对原因。");
        }
        ExitThread();
    }
    protected override void Dispose(bool disposing){
        if(disposing){
            tick.Dispose();
            try{if(!done&&!worker.HasExited){Send("Q");worker.StandardInput.Close();}}catch{}
            worker.Dispose();icon.Visible=false;icon.Dispose();menu.Dispose();
            foreach(var i in icons.Values)i.Dispose();
        }
        base.Dispose(disposing);
    }
}
